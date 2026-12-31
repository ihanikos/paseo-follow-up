import test from "node:test";
import assert from "node:assert/strict";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { testQueue } from "./support/queue";
import { pr as fixture } from "./fixtures";
import { CheckWatches } from "../server/check-watches";
import type { GithubApi } from "../server/github-api";
import type { Observation } from "../server/github";
import { tellMeWhenAnswer } from "../server/tell-me-when";
import { OUTSIDE_LOOK_MS, OutsideReads } from "../server/tell-outside";
import type { Deployment, Pr, Snapshot } from "../shared/model";
import { parseBranchRef } from "../shared/forge";
import { TELL_BLIND_MS } from "../shared/tell-me";

// tell_me_when for a deploy, for PRs no workspace follows and for a branch's first PR. Invented repositories and people.
const T0 = Date.parse("2027-02-03T10:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();
const HEAD = "a1b2c3d400", MERGE = "e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5";
const snapshot = (number: number, at: number, s: Partial<Snapshot> = {}): Snapshot => ({ ...fixture().snapshot!, url: `https://github.com/example/app/pull/${number}`, state: "OPEN", head: HEAD, conflict: false, complete: true, observedAt: iso(at), failedChecks: [], checksPending: false, reviewDecision: "REVIEW_REQUIRED", ...s });
const followed = (number: number, s: Partial<Snapshot> = {}): Pr => ({ ...fixture(), key: `example/app#${number}`, repo: "example/app", number, error: null, snapshot: snapshot(number, T0 + MIN, s) });
const deploy = (at: number, state: Deployment["state"], more: Partial<Deployment> = {}): Deployment => ({ state, environment: "production", commits: [], evidence: "", observedAt: iso(at), ...more });
type Row = { number: number; url: string; state: string; createdAt: string; isCrossRepository: boolean; viewerDidAuthor: boolean };
const row = (number: number, state: string, at: number, more: Partial<Row> = {}): Row => ({ number, url: `https://github.com/example/app/pull/${number}`, state, createdAt: iso(at), isCrossRepository: false, viewerDidAuthor: false, ...more });

async function rig(t: Parameters<typeof tempDir>[0], prs: Pr[] = []) {
  const directory = await tempDir(t, "tell-live-");
  const clock = { now: T0 };
  const state = { workspaces: [{ id: "own", title: "The docs work", mainAgentId: "docs", contributorAgentIds: [], enable_tracking: true, archived: false, enable_auto_sends: false, batches: [], prs }] };
  /** What GitHub has outside the workspaces, and what was asked of it. */
  const world = { prs: {} as Record<string, () => Observation>, branches: {} as Record<string, Row[] | null>, reads: [] as string[][], queries: [] as string[], down: false, low: false };
  const readAt = new Map<string, number>();
  const api: GithubApi = checkedApi({
    async graphql(_repo, query) {
      world.queries.push(query);
      if (world.down) throw new Error("HTTP 502");
      const data: Record<string, unknown> = { rateLimit: { cost: 1, remaining: 4000, resetAt: "2099-01-01T00:00:00Z", limit: 5000 } };
      for (const [, r, owner, name, body] of query.matchAll(/(r\d+):repository\(owner:"([^"]+)",name:"([^"]+)"\)\{(.*?\}\})\}/g)) {
        const asked = [...body!.matchAll(/(b\d+):pullRequests\(headRefName:"([^"]+)"/g)].map(([, b, branch]) => [b, world.branches[`${owner}/${name}:${branch}`]] as const);
        data[r!] = asked.some(([, rows]) => rows === null) ? null : Object.fromEntries(asked.map(([b, rows]) => [b, { nodes: rows ?? [] }]));
      }
      return { data };
    },
    async rest() { return []; },
  });
  const make = () => {
    const outside = new OutsideReads({
      observe: async asked => { world.reads.push(asked.map(p => p.key)); return new Map(asked.flatMap(p => { const read = world.prs[p.key]?.(); if (read?.snapshot) readAt.set(p.key, Date.parse(read.snapshot.observedAt)); return read ? [[p.key, read] as const] : []; })); },
      api, off: async () => null, resting: () => world.low, spent: () => undefined,
    }, () => clock.now);
    return trackPersistence(directory, new CheckWatches(directory, { snapshot: async () => state as never, agent: async () => ({ status: "idle", archived: false, workspaceId: null }), quietSince: () => T0 - HOUR, readAt: key => readAt.get(key) ?? null, outside, now: () => clock.now }));
  };
  const store = make();
  const q = await testQueue(directory); store.attachQueue(q.queue); q.queue.start();
  (t as { after(f: () => void): void }).after(() => q.queue.stop());
  const ask = (input: Omit<Parameters<typeof tellMeWhenAnswer>[0], "agentId">, more: Partial<Parameters<typeof tellMeWhenAnswer>[1]> = {}) => tellMeWhenAnswer({ agentId: "docs", ...input }, { state: async () => state as never, watches: store, nudge: async () => undefined, hostVersion: async () => "0.21.5", readMs: 1_000, exists: async () => "found", cantSee: async () => null, ...more });
  const pass = async (at: number, watches = store, ids?: string[]) => {
    clock.now = at; const before = q.delivered.length;
    for (let i = 0; i < 3; i++) { await watches.evaluate(ids && new Set(ids)); await q.queue.idle(); }
    return q.delivered.slice(before).map(d => d.text);
  };
  return { clock, state, world, store, make, q, ask, pass };
}

test("live: a merge isn't the end, its deploy is, in one message", async t => {
  const a = followed(41); const r = await rig(t, [a]);
  const reply = await r.ask({ about: ["41"], events: ["merged", "live"], note: "check the login page" });
  assert.match(reply.text, /one message when example\/app#41 is merged and live, at once if something goes wrong, or after 1 day/);
  a.snapshot = snapshot(41, T0 + 2 * MIN, { state: "MERGED", mergeCommit: MERGE, deployment: deploy(T0 + 2 * MIN, "pending") });
  assert.deepEqual(await r.pass(T0 + 2 * MIN), [], "merged, and production still runs the old code");
  a.snapshot = { ...a.snapshot, deployment: deploy(T0 + 9 * MIN, "deployed") };
  assert.deepEqual(await r.pass(T0 + 9 * MIN), ["Follow-up: example/app#41: merged and live.\nYou wanted to: check the login page"]);
  assert.deepEqual(await r.pass(T0 + 10 * MIN), [], "once");
});

test("live at its limit says merged, not live yet; before the merge a failed check still ends it", async t => {
  const a = followed(41), b = followed(42); const r = await rig(t, [a, b]);
  await r.ask({ about: ["41"], events: ["live"], minutes: 30 }); await r.ask({ about: ["42"], events: ["live"] });
  a.snapshot = snapshot(41, T0 + 2 * MIN, { state: "MERGED", mergeCommit: MERGE, deployment: deploy(T0 + 30 * MIN, "partial") });
  b.snapshot = snapshot(42, T0 + 2 * MIN, { failedChecks: ["build"] });
  const [failed] = await r.pass(T0 + 2 * MIN); assert.match(failed!, /^Follow-up: example\/app#42: 1 check failed/);
  assert.match((await r.pass(T0 + 30 * MIN))[0]!, /^Follow-up: 30 minutes passed, so the wait is over\. example\/app#41: merged, not live yet\./);
});

test("a deploy nobody can see is said when the agent asks, and nothing is watched for it", async t => {
  const r = await rig(t, [followed(41), { ...followed(42), snapshot: snapshot(42, T0, { state: "MERGED", mergeCommit: MERGE }), deploymentAnchor: { mergeCommit: MERGE, at: iso(T0) } }]);
  const reply = await r.ask({ about: ["41"], events: ["live"] }, { cantSee: async () => "no deploy check is set up for its repository" });
  assert.equal(reply.text, "example/app#41: I can't see whether it is live, because no deploy check is set up for its repository, so nothing is watched for it. Ask for merged instead, and look at the deploy yourself after that.");
  assert.deepEqual([reply.waiting, await r.store.listTells()], [[], []]);
  assert.equal((await r.ask({ about: ["42"], events: ["live"] }, { cantSee: async () => "the token expired" })).text, "Follow-up: example/app#42: merged and live.", "one already seen live needs no look");
});

test("asked for the merge too, only live is left out, and the reply says so", async t => {
  const a = followed(41), b = followed(42); const r = await rig(t, [a, b]);
  const blind = { cantSee: async () => "the token expired" };
  const reply = await r.ask({ about: ["41"], events: ["merged", "live"], note: "close the task" }, blind);
  assert.equal(reply.text, "You get one message when example/app#41 is merged, at once if something goes wrong, or after 1 day if it hasn't happened. End your turn now; don't poll or sleep meanwhile.\nexample/app#41: I'll tell you when it merges. I can't see whether it is live, because the token expired.");
  a.snapshot = snapshot(41, T0 + 2 * MIN, { state: "MERGED", mergeCommit: MERGE });
  assert.deepEqual(await r.pass(T0 + 2 * MIN), ["Follow-up: example/app#41: merged.\nYou wanted to: close the task"]);
  assert.equal((await r.ask({ about: ["41"], events: ["merged", "live"] }, blind)).text, "Follow-up: example/app#41: merged.\nexample/app#41: I can't see whether it is live, because the token expired.", "merged already: no promise");
  // One repository can be seen, the other can't: each PR waits for what can be seen.
  r.world.prs["example/lib#7"] = () => ({ snapshot: snapshot(7, T0 + 3 * MIN), error: null }); r.clock.now = T0 + 3 * MIN;
  const both = await r.ask({ about: ["42", "example/lib#7"], events: ["merged", "live"] }, { cantSee: async repo => repo === "example/lib" ? "the token expired" : null });
  assert.match(both.text, /all of them are merged and live[^\n]*\nexample\/lib#7: I'll tell you when it merges\. I can't see/);
  await r.store.flush(); const again = r.make(); again.attachQueue(r.q.queue);
  r.world.prs["example/lib#7"] = () => ({ snapshot: snapshot(7, T0 + 6 * MIN, { state: "MERGED", mergeCommit: MERGE }), error: null });
  b.snapshot = snapshot(42, T0 + 6 * MIN, { state: "MERGED", mergeCommit: MERGE, deployment: deploy(T0 + 6 * MIN, "pending") });
  assert.deepEqual(await r.pass(T0 + 6 * MIN, again), []);
  b.snapshot = { ...b.snapshot, deployment: deploy(T0 + 9 * MIN, "deployed") };
  assert.deepEqual(await r.pass(T0 + 9 * MIN, again), ["Follow-up: all of it happened.\n- example/app#42: merged and live.\n- example/lib#7: merged."]);
});

test("a deploy check that stops working ends the wait after ten minutes in a row, never before", async t => {
  const a = followed(41); const r = await rig(t, [a]);
  await r.ask({ about: ["41"], events: ["live"] });
  const merged = (at: number, d: Deployment) => { a.snapshot = snapshot(41, at, { state: "MERGED", mergeCommit: MERGE, deployment: d }); };
  const broken = (at: number) => merged(at, deploy(at, "unknown", { failing: "the token expired" }));
  broken(T0 + 2 * MIN); assert.deepEqual(await r.pass(T0 + 2 * MIN), []);
  merged(T0 + 8 * MIN, deploy(T0 + 8 * MIN, "pending")); await r.pass(T0 + 8 * MIN);
  broken(T0 + 9 * MIN); await r.pass(T0 + 9 * MIN);
  assert.deepEqual(await r.pass(T0 + 9 * MIN + TELL_BLIND_MS - 1), [], "it worked in between, so the ten minutes began again");
  assert.match((await r.pass(T0 + 9 * MIN + TELL_BLIND_MS))[0]!, /^Follow-up: example\/app#41: merged\. I can't see whether it is live, because the token expired\.\nNothing is watched any more/);
});

test("a-wait-follows-nothing: a PR no workspace follows is read for the wait alone, every two minutes at most", async t => {
  const r = await rig(t); let s = snapshot(7, T0 + 1_000);
  r.world.prs["example/lib#7"] = () => ({ snapshot: s, error: null });
  const reply = await r.ask({ about: ["https://github.com/example/lib/pull/7"], events: ["approved"], note: "use it" });
  assert.deepEqual([reply.waiting, reply.notFollowed, r.world.reads], [["example/lib#7"], [], [["example/lib#7"]]], "read once for the reply");
  assert.deepEqual([[...r.store.awaited()], r.store.outsideKeys(), r.state.workspaces[0]!.prs], [[], ["example/lib#7"], []], "nothing registered");
  for (let at = 15_000; at <= 2 * OUTSIDE_LOOK_MS; at += 15_000) await r.pass(T0 + at);
  assert.equal(r.world.reads.length, 3, "one for the reply, then a look each two minutes");
  await r.pass(T0 + 4 * OUTSIDE_LOOK_MS, r.store, ["own"]);
  assert.equal(r.world.reads.length, 3, "a nudge of one workspace reads none of it");
  s = snapshot(7, T0 + 20 * MIN, { reviewDecision: "APPROVED", approvedBy: [{ by: "dana", commit: HEAD }] });
  assert.deepEqual(await r.pass(T0 + 20 * MIN), ["Follow-up: example/lib#7: approved by dana on a1b2c3d, its current commit.\nYou wanted to: use it"]);
  const reads = r.world.reads.length; await r.pass(T0 + 60 * MIN);
  assert.deepEqual([r.world.reads.length, r.store.outsideKeys()], [reads, []], "the wait is over, so nothing is read or kept");
});

test("an outside PR goes from open to merged to live, also over a restart", async t => {
  const r = await rig(t); let s = snapshot(7, T0 + 1_000);
  r.world.prs["example/lib#7"] = () => ({ snapshot: s, error: null });
  await r.ask({ about: ["example/lib#7"], events: ["live"] });
  s = snapshot(7, T0 + 3 * MIN, { state: "MERGED", mergeCommit: MERGE, deployment: deploy(T0 + 3 * MIN, "pending") });
  assert.deepEqual(await r.pass(T0 + 3 * MIN), []);
  await r.store.flush(); const again = r.make(); again.attachQueue(r.q.queue);
  assert.deepEqual(await r.pass(T0 + 4 * MIN, again, ["own"]), [], "not read since the restart: nothing is made up");
  s = { ...s, observedAt: iso(T0 + 6 * MIN), deployment: deploy(T0 + 6 * MIN, "deployed") };
  assert.deepEqual(await r.pass(T0 + 6 * MIN, again), ["Follow-up: example/lib#7: merged and live."]);
});

test("an outside PR's problem that was there when the agent asked is said in the reply and doesn't end the wait", async t => {
  const r = await rig(t); let s = snapshot(7, T0 + 1_000, { conflict: true });
  r.world.prs["example/lib#7"] = () => ({ snapshot: s, error: null });
  const reply = await r.ask({ about: ["example/lib#7"], events: ["merged"] });
  assert.deepEqual(reply.waiting, ["example/lib#7"]); assert.match(reply.text, /There already, so it doesn't end the wait: example\/lib#7: it has a merge conflict/);
  s = snapshot(7, T0 + 3 * MIN, { conflict: true }); assert.deepEqual(await r.pass(T0 + 3 * MIN), []);
  s = snapshot(7, T0 + 6 * MIN, { failedChecks: ["build"] }); assert.match((await r.pass(T0 + 6 * MIN))[0]!, /1 check failed/);
});

test("a PR that doesn't exist is said at once, and one a workspace takes over goes on there", async t => {
  const r = await rig(t);
  assert.equal((await r.ask({ about: ["example/lib#9"], events: ["merged"] }, { exists: async () => "no-pr" })).text, "Follow-up can't watch example/lib#9, so nothing is watched there. example/lib#9: its repository has no PR with that number.");
  r.world.prs["example/app#41"] = () => ({ snapshot: snapshot(41, T0 + 1_000), error: null });
  await r.ask({ about: ["example/app#41"], events: ["merged"] });
  r.state.workspaces[0]!.prs.push(followed(41)); await r.pass(T0 + MIN);
  assert.deepEqual([[...r.store.awaited()], r.store.outsideKeys()], [["example/app#41"], []]);
  r.state.workspaces[0]!.prs[0] = followed(41, { state: "MERGED" });
  assert.deepEqual(await r.pass(T0 + 2 * MIN), ["Follow-up: example/app#41: merged."]);
});

test("a branch's first PR: an old one is named and never taken, a fork's of the same name isn't it", async t => {
  const r = await rig(t); const key = "example/app:fix/login";
  r.world.branches[key] = [row(12, "MERGED", T0 - HOUR), row(13, "OPEN", T0 - MIN, { isCrossRepository: true })];
  const reply = await r.ask({ about: [key], note: "review it" });
  assert.match(reply.text, /^You get one message when example\/app:fix\/login has a PR, at once if something goes wrong, or after 1 day/);
  assert.match(reply.text, /There already, so it doesn't end the wait: example\/app#12 from example\/app:fix\/login is merged, so a new one is waited for\./);
  assert.deepEqual([r.store.watched().size, await r.store.forChecks(), r.world.reads], [0, [], []], "a branch is no PR to read");
  r.world.branches[key] = [row(14, "OPEN", T0 + 3 * MIN), ...r.world.branches[key]!];
  assert.deepEqual(await r.pass(T0 + 4 * MIN), ["Follow-up: example/app:fix/login: its PR is example/app#14 (https://github.com/example/app/pull/14).\nYou wanted to: review it"]);
  assert.equal(r.world.queries.length, 2);
});

test("a branch: one that has an open PR is answered at once, one already merged since counts, all in one query", async t => {
  const r = await rig(t);
  r.world.branches = { "example/app:a": [row(20, "OPEN", T0 - HOUR)], "example/app:b": [], "example/lib:c": [] };
  assert.equal((await r.ask({ about: ["example/app:a"] })).text, "Follow-up: example/app:a: its PR is example/app#20 (https://github.com/example/app/pull/20).");
  await r.ask({ about: ["example/app:b", "example/lib:c"] });
  r.world.branches["example/app:b"] = [row(21, "MERGED", T0 + MIN)]; r.world.branches["example/lib:c"] = [row(3, "OPEN", T0 + MIN, { isCrossRepository: true, viewerDidAuthor: true })];
  const before = r.world.queries.length;
  const [sent] = await r.pass(T0 + 3 * MIN);
  assert.equal(r.world.queries.length - before, 1);
  assert.match(sent!, /- example\/app:b: its PR is example\/app#21, merged already \(/); assert.match(sent!, /- example\/lib:c: its PR is example\/lib#3 \(/, "the reader's own fork counts");
});

test("a branch: a repository nobody can see is said now; one that stops answering is said at the limit", async t => {
  const r = await rig(t);
  r.world.branches = { "example/gone:a": null, "example/app:b": [] };
  const reply = await r.ask({ about: ["example/gone:a"] });
  assert.match(reply.text, /^Follow-up can't watch example\/gone:a, so nothing is watched there\. example\/gone:a: GitHub gave no answer about that repository; check its name, or ask again\.$/);
  assert.deepEqual(await r.store.listTells(), []);
  await r.ask({ about: ["example/app:b"], minutes: 60 });
  r.world.down = true; await r.pass(T0 + 3 * MIN);
  const before = r.world.queries.length; r.world.low = true; await r.pass(T0 + 30 * MIN);
  assert.equal(r.world.queries.length, before, "none while the budget is low");
  assert.match((await r.pass(T0 + HOUR))[0]!, /1 hour passed, so the wait is over\. example\/app:b: no PR yet, and Follow-up can't read it at the moment\./);
  assert.equal((await r.ask({ about: ["example/app:b"], cancel: true })).text, "You weren't waiting on any of those.");
});

test("a branch reference is one only when it can't be anything else", () => {
  assert.deepEqual(parseBranchRef(" example/app:feat/a#1 "), { repo: "example/app", branch: "feat/a#1" });
  for (const ref of ["https://github.com/example/app/pull/4", "example/app#4", "gitlab.example.com:8443/group/app!4", "gitlab.example.com:8443/group/app#4", "41", "example/app:", "example/app:a b"]) assert.equal(parseBranchRef(ref), null, ref);
});
