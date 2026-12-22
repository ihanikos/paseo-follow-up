import test from "node:test";
import assert from "node:assert/strict";
import { Github } from "../server/github";
import { Forgejo } from "../server/forgejo";
import { Gitlab, parseMr } from "../server/gitlab";
import type { GithubApi } from "../server/github-api";
import { TICK_MS, RUNNING_FULL_MS, UNREAD_MAX_MS, unreadPace } from "../shared/poll";
import { WATCH_SETTLE_MS, WATCH_UNREAD_MS, watchVerdict, type CheckWatch, type WatchedPr } from "../shared/check-watch";
import { pr } from "./fixtures";
import { checkedApi } from "./support/checked-graphql";

// Invariant an-unread-pr-never-spins: a PR with any number of checks or threads is read whole, a merged one is final
// whatever is missing, and a read that fails or stays incomplete backs off and is told to whoever waits.

const clock = () => { let at = Date.parse("2026-01-15T10:00:00Z"); return { now: () => at, advance: (ms: number) => { at += ms; } }; };
type Row = { checks: { name: string; conclusion: string | null }[]; threads?: { id: string; isResolved: boolean }[]; state?: string; head?: string; mergeable?: string };
const passed = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ name: `check-${from + i}`, conclusion: "SUCCESS" as string | null }));
/** A fake GitHub that serves connections 100 at a time and follows `after`, as the real one does. */
function fakeGithub(rows: Record<number, Row>, o: { onPage?: (number: number) => unknown; onQuery?: () => void } = {}) {
  const calls = { queries: [] as string[], pages: 0 };
  const slice = <T,>(all: T[], query: string, connection: string) => {
    const m = new RegExp(`${connection}\\(first:(\\d+)(?:,after:"(\\d+)")?\\)`).exec(query);
    if (!m) return null;
    const from = Number(m[2] ?? 0), to = from + Number(m[1]);
    return { from, value: { totalCount: all.length, pageInfo: { hasNextPage: to < all.length, endCursor: String(Math.min(to, all.length)) }, nodes: all.slice(from, to) } };
  };
  const api: GithubApi = checkedApi({
    async graphql(_repo, query) {
      calls.queries.push(query); o.onQuery?.();
      const out: Record<string, unknown> = { defaultBranchRef: { name: "main", branchProtectionRule: null, rules: { pageInfo: { hasNextPage: false }, nodes: [] } } };
      const errors: unknown[] = [];
      for (const block of query.split(/(?=\b[pm]\d+:pullRequest\()/).slice(1)) {
        const [, alias, number] = /^([pm]\d+):pullRequest\(number:(\d+)\)/.exec(block)!;
        const wrong = alias.startsWith("m") ? (calls.pages++, o.onPage?.(Number(number))) : null;
        if (wrong) { errors.push({ ...(wrong as object), path: ["repository", alias] }); out[alias] = null; continue; }
        const row = rows[Number(number)];
        const counts = new Map<string, number>();
        for (const c of row.checks) { const s = c.conclusion ?? "IN_PROGRESS"; counts.set(s, (counts.get(s) ?? 0) + 1); }
        const checks = slice(row.checks.map(c => ({ __typename: "CheckRun", name: c.name, status: c.conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion: c.conclusion })), block, "contexts");
        const threads = slice((row.threads ?? []).map(t => ({ ...t, comments: { nodes: [{ updatedAt: "2026-01-01T09:00:00Z" }] } })), block, "reviewThreads");
        out[alias] = {
          number: Number(number), title: `PR ${number}`, url: `https://github.com/acme/app/pull/${number}`, state: row.state ?? "OPEN", headRefOid: row.head ?? "h1", headRefName: `b${number}`, updatedAt: "2026-01-01T09:00:00Z",
          baseRefName: "main", isDraft: false, mergeable: row.mergeable ?? "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED", isInMergeQueue: false, autoMergeRequest: null, author: { login: "alice" },
          baseRef: { branchProtectionRule: null, rules: { pageInfo: { hasNextPage: false }, nodes: [] }, associatedPullRequests: { nodes: [] } }, mergeCommit: null, mergedAt: null,
          reviewRequests: { pageInfo: { hasNextPage: false }, nodes: [] }, latestReviews: { pageInfo: { hasNextPage: false }, nodes: [] },
          ...(threads ? { reviewThreads: threads.value } : {}),
          commits: { nodes: [{ commit: { oid: row.head ?? "h1", ...(checks ? { statusCheckRollup: { contexts: { ...checks.value, checkRunCountsByState: [...counts].map(([state, count]) => ({ state, count })), statusContextCountsByState: [] } } } : {}) } }] },
        };
      }
      const rateLimit = { cost: 1, remaining: 4000, resetAt: "2099-01-01T00:00:00Z", limit: 5000 };
      return { data: query.includes("r0:repository") ? { rateLimit, r0: out } : { rateLimit, repository: out }, ...(errors.length ? { errors } : {}) };
    },
    async rest() { return []; },
  });
  return { api, calls };
}
const tracked = (n: number) => pr({ key: `acme/app#${n}`, repo: "acme/app", number: n, snapshot: null });
const setup = (rows: Record<number, Row>, o: Parameters<typeof fakeGithub>[1] = {}) => {
  const time = clock(); const fake = fakeGithub(rows, o);
  const github = new Github(undefined, undefined, undefined, fake.api, () => time.now());
  const prs = Object.keys(rows).map(n => tracked(Number(n)));
  /** One background tick, storing what it read as the engine does. */
  const tick = async (opts: { watched?: Map<string, number>; hot?: Set<string> } = {}) => {
    const before = fake.calls.queries.length;
    const seen = await github.observe(prs, { background: true, ...opts });
    for (const p of prs) { const v = seen.get(p.key)!; p.snapshot = v.snapshot; p.error = v.error; }
    return fake.calls.queries.length - before;
  };
  return { time, github, prs, tick, ...fake };
};

test("checks and threads past the first page are read to the end, every such PR in one query a page", async () => {
  const threads = Array.from({ length: 130 }, (_, i) => ({ id: `t${i}`, isResolved: i !== 125 }));
  const { prs, tick, calls } = setup({ 1: { checks: [...passed(240), { name: "last", conclusion: "FAILURE" }] }, 2: { checks: passed(101), threads }, 3: { checks: passed(5) } });
  await tick();
  assert.deepEqual(prs.map(p => [p.snapshot!.complete, p.snapshot!.checksSeen]), [[true, 241], [true, 101], [true, 5]]);
  assert.deepEqual(prs[0].snapshot!.otherFailedChecks, ["last"], "a failure on the third page counts");
  assert.deepEqual(prs[1].snapshot!.threads.map(t => t.id), ["t125"], "an unresolved thread on the second page counts");
  assert.equal(calls.queries.length, 3, "the read, then page 2 of both, then page 3 of one");
});

test("a PR with over 100 checks settles: no full read on later ticks, and its probe says when something moved", async () => {
  const rows = { 1: { checks: passed(150) } as Row };
  const { time, prs, tick, calls } = setup(rows);
  await tick();
  time.advance(10 * 60_000);
  for (let i = 0; i < 40; i++) { await tick(); time.advance(TICK_MS); }
  assert.equal(calls.pages, 1, "read whole once; the ticks since only probed it");
  rows[1].checks[149] = { name: "check-149", conclusion: "FAILURE" };
  time.advance(60_000); await tick();
  assert.deepEqual(prs[0].snapshot!.otherFailedChecks, ["check-149"]);
});

test("over 100 threads: probed like any other, and read whole again within minutes for one resolved past the first page", async () => {
  const rows = { 1: { checks: passed(1), threads: Array.from({ length: 120 }, (_, i) => ({ id: `t${i}`, isResolved: i !== 110 })) } as Row };
  const { time, prs, tick, calls } = setup(rows);
  await tick();
  assert.equal(prs[0].snapshot!.threads.length, 1);
  rows[1].threads![110].isResolved = true;
  for (let t = 0; t < RUNNING_FULL_MS + 2 * 60_000; t += TICK_MS) { time.advance(TICK_MS); await tick(); }
  assert.equal(prs[0].snapshot!.threads.length, 0);
  assert.ok(calls.pages <= 3, `full reads: ${calls.pages}`);
});

test("merged and closed are final whatever the read is missing, and never read again", async () => {
  for (const state of ["MERGED", "CLOSED"]) {
    const { time, prs, tick, calls } = setup({ 1: { state, mergeable: "UNKNOWN", checks: passed(151), threads: Array.from({ length: 101 }, (_, i) => ({ id: `t${i}`, isResolved: false })) } });
    await tick();
    assert.equal(prs[0].snapshot!.complete, true, state);
    for (let i = 0; i < 20; i++) { time.advance(TICK_MS); await tick({ hot: new Set([prs[0].key]) }); }
    assert.equal(calls.queries.length, 1, `${state}: one read, no pages`);
  }
});

test("a read that stays incomplete backs off to one in 5 minutes, even in a busy workspace, and recovers", async () => {
  const rows = { 1: { checks: passed(1), mergeable: "UNKNOWN" } as Row };
  const { time, github, prs, tick } = setup(rows);
  const hot = new Set([prs[0].key]);
  const start = time.now(); let reads = 0; const at: number[] = [];
  for (let t = 0; t < 3600_000; t += TICK_MS) { if (await tick({ hot })) { reads++; at.push((time.now() - start) / 1_000); } time.advance(TICK_MS); }
  assert.deepEqual(at.slice(0, 3), [0, 15, 45], "the first retries come at once: most gaps close in seconds");
  assert.ok(reads <= 18, `${reads} reads in an hour, not 240`);
  assert.equal(github.unreadSince(prs[0].key), start);
  rows[1].mergeable = "MERGEABLE"; time.advance(UNREAD_MAX_MS); await tick({ hot });
  assert.equal(prs[0].snapshot!.complete, true);
  assert.equal(github.unreadSince(prs[0].key), null);
});

test("a page that fails keeps the known status, backs off, and an agent's new wait gets one read at once", async () => {
  let broken = false;
  const rows = { 1: { checks: passed(150) } as Row };
  const { time, github, prs, tick } = setup(rows, { onPage: () => broken ? { type: "INTERNAL", message: "timed out" } : null });
  await tick(); const known = prs[0].snapshot!;
  broken = true; rows[1].checks = [...passed(149), { name: "check-149", conclusion: null }];
  time.advance(6 * 60_000); await tick();
  assert.equal(prs[0].snapshot!.observedAt, known.observedAt, "the last whole read stands");
  assert.notEqual(github.unreadSince(prs[0].key), null);
  for (let i = 0; i < 60; i++) { time.advance(TICK_MS); await tick(); }
  const watched = new Map([[prs[0].key, time.now() + 1]]); time.advance(2);
  assert.ok(await tick({ watched }), "read once for the new wait");
  time.advance(TICK_MS); assert.equal(await tick({ watched }), 0, "then it rests again");
});

test("a head that moves between two pages is read again, never half of each commit", async () => {
  const rows = { 1: { checks: passed(150) } as Row };
  const { time, prs, tick } = setup(rows, { onPage: () => { rows[1] = { head: "h2", checks: passed(120) }; return null; } });
  await tick();
  assert.equal(prs[0].snapshot, null, "page 1 of one commit and page 2 of another say nothing");
  time.advance(TICK_MS); await tick();
  assert.equal(prs[0].snapshot!.head, "h2"); assert.equal(prs[0].snapshot!.checksSeen, 120);
});

test("a refused page for the rate limit keeps what is known and isn't the PR's failure", async () => {
  let limited = false;
  const { time, github, prs, tick } = setup({ 1: { checks: passed(150) } }, { onPage: () => limited ? { type: "RATE_LIMITED" } : null });
  await tick(); limited = true;
  await github.observe(prs, { background: true, fresh: new Set([prs[0].key]) });
  assert.equal(prs[0].snapshot!.complete, true);
  assert.equal(github.unreadSince(prs[0].key), null);
  time.advance(TICK_MS); assert.equal(await tick(), 0, "nothing is read until the reset");
});

test("GitLab: merged is final with a list cut short; open is not", () => {
  const mr = (state: string) => ({ iid: 1, title: "MR", web_url: "https://gitlab.example.com/acme/app/-/merge_requests/1", state, sha: "h1", source_branch: "b", target_branch: "main", author: { username: "alice" }, detailed_merge_status: "mergeable", reviewers: [] });
  const complete = (state: string) => parseMr(mr(state), { trunk: "main", approvals: null, threads: [], jobs: [], whole: false, observedAt: "2026-01-01T09:00:00Z" }).complete;
  assert.deepEqual(["merged", "closed", "opened"].map(complete), [true, true, false]);
});

test("GitLab: an MR whose reads fail backs off, even in a busy workspace", async () => {
  const time = clock(); let calls = 0;
  const lab = new Gitlab(async () => { calls++; throw new Error("boom"); }, () => time.now());
  const mr = pr({ key: "gitlab.example.com/acme/app!1", repo: "gitlab.example.com/acme/app", number: 1, snapshot: null });
  for (let t = 0; t < 3600_000; t += TICK_MS) { await lab.observe([mr], { background: true, hot: new Set([mr.key]) }); time.advance(TICK_MS); }
  assert.ok(calls <= 18, `${calls} calls in an hour`);
});

test("unreadPace: rest, read when the wait is over or a newer wait asks, null when the last read worked", () => {
  assert.equal(unreadPace(null, 5, 10), null);
  assert.equal(unreadPace({ at: 5, until: 20 }, null, 10), "rest");
  assert.equal(unreadPace({ at: 5, until: 20 }, 4, 10), "rest");
  assert.equal(unreadPace({ at: 5, until: 20 }, 6, 10), "read");
  assert.equal(unreadPace({ at: 5, until: 10 }, null, 10), "read");
});

const T0 = Date.parse("2026-01-15T10:00:00Z");
const watch: CheckWatch = { id: "w", agentId: "a", workspaceId: "ws", prKey: "acme/app#1", url: "", createdAt: new Date(T0).toISOString(), until: new Date(T0 + 3 * 3600_000).toISOString(), answering: false, runningHead: null };
const seen = (snapshot: Partial<NonNullable<WatchedPr["snapshot"]>>, error: string | null = null): WatchedPr => ({ key: "acme/app#1", repo: "acme/app", number: 1, error,
  snapshot: { url: "https://github.com/acme/app/pull/1", state: "OPEN", head: "h1", conflict: false, complete: false, observedAt: new Date(T0 + 1_000).toISOString(), failedChecks: [], checksPending: false, checksRunning: false, checksSeen: 3, ...snapshot } });

test("whoever waits is told: merged from any read, unread after 10 minutes, and an expiry never claims running checks it didn't see", () => {
  assert.equal(watchVerdict(watch, seen({ state: "MERGED" }), T0 + 2000).fire?.kind, "merged", "an incomplete merged read");
  assert.equal(watchVerdict(watch, seen({ state: "MERGED", complete: true, observedAt: new Date(T0 - 3600_000).toISOString() }), T0 + 2000).fire?.kind, "merged", "a final PR isn't read again");
  assert.equal(watchVerdict(watch, seen({ state: "MERGED" }), T0 + 4 * 3600_000).fire?.kind, "merged", "never 'still running'");
  const since = T0 - 3600_000; // unread long before the wait: the wait's own clock counts
  assert.equal(watchVerdict(watch, seen({}), T0 + WATCH_UNREAD_MS - 1, null, since).fire, null);
  const told = watchVerdict(watch, seen({}), T0 + WATCH_UNREAD_MS, null, since).fire!;
  assert.equal(told.kind, "unread"); assert.match(told.text, /hasn't been able to read .* for 10 minutes/);
  assert.equal(watchVerdict(watch, seen({}), T0 + WATCH_UNREAD_MS, null, null).fire, null, "a rate limit's pause isn't a failed read");
  assert.doesNotMatch(watchVerdict(watch, seen({}), T0 + 4 * 3600_000).fire!.text, /still running/);
  assert.match(watchVerdict(watch, seen({ complete: true, checksRunning: true }), T0 + 4 * 3600_000).fire!.text, /still running/);
});

test("Rerun failed checks finds a failure past the first hundred", async () => {
  const runs = Array.from({ length: 130 }, (_, i) => ({ id: i + 1, name: `check-${i}`, status: "completed", conclusion: i === 129 ? "failure" : "success", details_url: `https://github.com/acme/app/actions/runs/${i}/job/1`, app: { slug: "github-actions" } }));
  const posts: string[] = [];
  const github = new Github(async args => {
    if (args.includes("POST")) { posts.push(args.at(-1)!); return ""; }
    const page = Number(/[?&]page=(\d+)/.exec(args.join(" "))?.[1] ?? 1);
    return JSON.stringify({ check_runs: runs.slice((page - 1) * 100, page * 100) });
  });
  assert.deepEqual((await github.rerunFailed({ repo: "acme/app", number: 1 }, "abcdef1234")).reran, ["check-129"]);
  assert.deepEqual(posts, ["repos/acme/app/actions/runs/129/rerun-failed-jobs"]);
});

/** An agent's wait beside the reads: ticks until the wait ends or `ms` passes; the verdict and when it came. */
async function waits(s: ReturnType<typeof setup>, ms: number, between: (at: number) => void = () => undefined) {
  const start = s.time.now(); const target = s.prs[0]!;
  let w: CheckWatch = { ...watch, createdAt: new Date(start).toISOString(), until: new Date(start + 3 * 3600_000).toISOString() };
  const watched = new Map([[target.key, start]]);
  let reads = 0;
  s.time.advance(1_000);
  for (; s.time.now() - start < ms; s.time.advance(TICK_MS)) {
    between(s.time.now() - start);
    reads += await s.tick({ watched });
    const r = watchVerdict(w, target as unknown as WatchedPr, s.time.now(), s.github.quietSince(target.key), s.github.unreadSince(target.key), s.github.askedAt(target.key));
    if (r.fire) return { kind: r.fire.kind, at: s.time.now() - start, reads };
    w = r.next;
  }
  return { kind: null, at: ms, reads };
}

test("quiet is what a read showed: a wait never passes on reads that failed or were held back", async () => {
  for (const [name, error] of [["a page that fails", { type: "INTERNAL" }], ["a page refused for the rate limit", { type: "RATE_LIMITED" }]] as const) {
    let broken = false; const rows = { 1: { checks: passed(150) } as Row };
    const r = await waits(setup(rows, { onPage: () => broken ? error : null }), 5 * 60_000, at => {
      if (at > TICK_MS && !broken) { broken = true; rows[1].checks = [...passed(150), { name: "deploy", conclusion: null }, { name: "e2e", conclusion: "FAILURE" }]; }
    });
    assert.equal(r.kind, null, name);
  }
  let down = false; // a small PR, GitHub failing altogether
  const r = await waits(setup({ 1: { checks: passed(20) } }, { onQuery: () => { if (down) throw new Error("HTTP 502"); } }), 30 * 60_000, at => { if (at > TICK_MS) down = true; });
  assert.equal(r.kind, "unread"); assert.ok(r.at >= WATCH_UNREAD_MS);
});

test("a normal wait still settles on time: a minute after the push's checks passed", async () => {
  for (const n of [20, 150]) {
    const r = await waits(setup({ 1: { checks: passed(n) } }), 5 * 60_000);
    assert.equal(r.kind, "passed"); assert.ok(r.at <= WATCH_SETTLE_MS + 2 * TICK_MS, `${n} checks: ${r.at} ms`);
  }
});

test("quiet counts from the read that worked, a few seconds between asking and answering aside", () => {
  const at = (asked: number, now: number, readAt: number | null = null) => watchVerdict(watch, seen({ complete: true, observedAt: new Date(T0 + asked).toISOString() }), T0 + now, T0 + 2_000, null, readAt === null ? null : T0 + readAt).fire?.kind ?? null;
  assert.equal(at(1_000, 3600_000), null, "an old read shows nothing about the hour since");
  assert.equal(at(WATCH_SETTLE_MS, WATCH_SETTLE_MS + 3_000), "passed");
  assert.equal(at(1_000, 70_000, WATCH_SETTLE_MS + 1_000), "passed", "a read the store hasn't recorded, since nothing changed");
});

test("a wait on a closed PR gets one check: reopened goes on, still closed ends it, and a failing check is told", async () => {
  const reopened = { 1: { checks: passed(3), state: "CLOSED" } as Row };
  const s = setup(reopened); await s.tick(); s.time.advance(3600_000);
  assert.equal(await s.tick(), 0, "nobody waits: final, not read");
  Object.assign(reopened[1], { state: "OPEN", checks: [{ name: "x", conclusion: null }] });
  assert.equal((await waits(s, 2 * 60_000)).kind, null); assert.equal(s.prs[0]!.snapshot!.state, "OPEN");
  reopened[1].checks = passed(1);
  assert.equal((await waits(s, 5 * 60_000)).kind, "passed");

  const closed = setup({ 1: { checks: passed(3), state: "CLOSED" } }); await closed.tick(); closed.time.advance(3600_000);
  const still = await waits(closed, 10 * 60_000);
  assert.deepEqual([still.kind, still.reads], ["closed", 1]);
  assert.equal(await closed.tick({ watched: new Map([[closed.prs[0]!.key, closed.time.now() - 60_000]]) }), 0, "checked once for that wait");

  let down = false;
  const failing = setup({ 1: { checks: passed(3), state: "CLOSED" } }, { onQuery: () => { if (down) throw new Error("HTTP 502"); } }); await failing.tick(); failing.time.advance(3600_000); down = true;
  const told = await waits(failing, 30 * 60_000);
  assert.equal(told.kind, "unread"); assert.ok(told.reads <= 9, `${told.reads} checks, not one a tick`);
});

test("GitLab: a wait on a closed MR reads it once more", async () => {
  const time = clock(); let calls = 0; let state = "closed";
  const lab = new Gitlab(async (_host, path) => { calls++; if (path.includes("/discussions")) return []; if (path.endsWith("/approvals")) return { approved_by: [] }; if (path === "user") return { username: "alice" }; if (path.endsWith("acme%2Fapp")) return { default_branch: "main" }; return { iid: 1, title: "MR", web_url: "https://gitlab.example.com/acme/app/-/merge_requests/1", state, sha: "h1", source_branch: "b", target_branch: "main", author: { username: "alice" }, detailed_merge_status: "mergeable", reviewers: [] }; }, () => time.now());
  const mr = pr({ key: "gitlab.example.com/acme/app!1", repo: "gitlab.example.com/acme/app", number: 1, snapshot: null });
  const read = async (watched?: Map<string, number>) => { const before = calls; const seen = (await lab.observe([mr], { background: true, ...(watched ? { watched } : {}) })).get(mr.key)!; mr.snapshot = seen.snapshot; return calls - before; };
  await read(); assert.equal(mr.snapshot!.state, "CLOSED"); time.advance(60_000);
  assert.equal(await read(), 0);
  const watched = new Map([[mr.key, time.now()]]); time.advance(1_000);
  assert.ok(await read(watched) > 0); time.advance(TICK_MS);
  assert.equal(await read(watched), 0, "once per wait");
  state = "opened"; time.advance(60_000); watched.set(mr.key, time.now()); time.advance(1_000);
  await read(watched); assert.equal(mr.snapshot!.state, "OPEN");
});

test("Forgejo: a wait on a closed PR reads it once more", async () => {
  const time = clock(); let state = "closed";
  const forge = new Forgejo(async () => true, async () => ({ status: "ok", value: { number: 1, title: "PR", state, url: "https://forge.example.com/acme/app/pulls/1", head: { ref: "b", sha: "h1" }, base: { ref: "main" } } }) as never, () => time.now());
  const target = pr({ key: "acme/app#1", repo: "acme/app", number: 1, snapshot: null });
  const read = async (watched?: Map<string, number>) => { const before = forge.calls; target.snapshot = (await forge.observe([target], { background: true, ...(watched ? { watched } : {}) }, () => ({ snapshot: null, error: null }))).get(target.key)!.snapshot; return forge.calls - before; };
  await read(); assert.equal(target.snapshot!.state, "CLOSED"); time.advance(3600_000);
  assert.equal(await read(), 0);
  state = "open"; const watched = new Map([[target.key, time.now()]]); time.advance(1_000);
  assert.equal(await read(watched), 1); assert.equal(target.snapshot!.state, "OPEN");
});

test("a-map-by-id-forgets-what-is-gone: a merge request no longer tracked leaves the GitLab reader, a tracked one costs no extra read", async () => {
  const time = clock(); let calls = 0;
  const lab = new Gitlab(async (_host, path) => {
    calls++;
    if (path.includes("/discussions") || path.includes("/jobs")) return [];
    if (path.endsWith("/approvals")) return { approved_by: [] };
    if (path === "user") return { username: "alice" };
    if (path.endsWith("acme%2Fapp")) return { default_branch: "main" };
    return { iid: 1, title: "MR", web_url: "https://gitlab.example.com/acme/app/-/merge_requests/1", state: "merged", sha: "h1", source_branch: "b", target_branch: "main", author: { username: "alice" }, detailed_merge_status: "mergeable", reviewers: [] };
  }, () => time.now());
  const github = new Github(undefined, undefined, undefined, fakeGithub({}).api, () => time.now());
  github.gitlab = async () => lab;
  const mrs = Array.from({ length: 12 }, (_, i) => pr({ key: `gitlab.example.com/acme/app!${i + 1}`, repo: "gitlab.example.com/acme/app", number: i + 1, snapshot: null }));
  const seen = await github.observe(mrs);
  for (const p of mrs) p.snapshot = seen.get(p.key)!.snapshot;
  assert.deepEqual([lab.held(), github.held()], [12, 12]);
  const read = calls;
  github.keepTracked(() => new Set([mrs[0]!.key]));
  assert.deepEqual([lab.held(), github.held()], [1, 1]);
  time.advance(TICK_MS);
  assert.equal((await github.observe([mrs[0]!], { background: true })).get(mrs[0]!.key)!.snapshot!.state, "MERGED");
  assert.equal(calls, read);
});
