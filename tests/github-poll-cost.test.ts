import { testStore, rm, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { Github, RULES_TTL_MS } from "../server/github";
import { accountFor, ghTokens, httpApi, DEAD_BUS, type GithubApi } from "../server/github-api";
import { Deployments } from "../server/deployments";
import { POLL_IDLE_MS, TICK_MS, RECENT_CHANGE_MS, movingReason } from "../shared/poll";
import { acmeDeploy, clock, pr } from "./fixtures";
import { until } from "./support/until";
import { checkedApi } from "./support/checked-graphql";

// 2026-11-11 cpu-load REPORT.md §5: the live worker made ~40 gh calls/min (+6 gcloud) for ~30 PRs. Root causes:
// ruleset checks were one REST call per base branch per minute (every stacked PR's base is a different branch), every
// read spawned the gh wrapper (~3 processes), settled PRs were re-read every 15 s tick, and the deploy probe described
// every serving revision each minute. These tests pin the cost per tick so it can't creep back.

type Row = { missingRequired?: boolean; optionalRunning?: boolean; checksPending?: boolean; queued?: boolean; autoMerge?: boolean; state?: string; base?: string; rules?: "ok" | "error" | "truncated"; missing?: boolean; updated?: number };
function fakeGithub(rows: Map<string, Row>, budget = { remaining: 5000, resetAt: "2026-01-01T11:00:00Z", limited: false }, o: { restFails?: boolean } = {}) {
  const calls = { points: 0, graphql: 0, rest: 0, failed: 0, restPaths: [] as string[], perRepo: new Map<string, number>() };
  const ruleNodes = { pageInfo: { hasNextPage: false }, nodes: [{ type: "REQUIRED_STATUS_CHECKS", repositoryRuleset: { enforcement: "ACTIVE" }, parameters: { requiredStatusChecks: [{ context: "ci" }] } }, { type: "REQUIRED_STATUS_CHECKS", repositoryRuleset: { enforcement: "EVALUATE" }, parameters: { requiredStatusChecks: [{ context: "trial" }] } }] };
  const api: GithubApi = checkedApi({
    async graphql(repo, query) {
      calls.graphql++; calls.perRepo.set(repo, (calls.perRepo.get(repo) ?? 0) + 1);
      const repository: Record<string, unknown> = { defaultBranchRef: { name: "main", branchProtectionRule: null, rules: ruleNodes } };
      const errors: unknown[] = [];
      if (budget.limited) return { data: null, errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] };
      const cost = [...query.matchAll(/pullRequest\(/g)].length || 1; budget.remaining -= cost; calls.points += cost;
      repository.__rate = { cost, remaining: budget.remaining, resetAt: budget.resetAt };
      for (const [, alias, number] of query.matchAll(/(p\d+):pullRequest\(number:(\d+)\)/g)) {
        const row = rows.get(`${repo}#${number}`) ?? {};
        if (row.missing) { repository[alias] = null; errors.push({ type: "NOT_FOUND", path: ["repository", alias] }); continue; }
        const base = row.base ?? "main";
        if (row.rules === "error") errors.push({ type: "FORBIDDEN", path: ["repository", alias, "baseRef", "rules", "nodes", 0, "repositoryRuleset"] });
        repository[alias] = {
          number: Number(number), title: `PR ${number}`, url: `https://github.com/${repo}/pull/${number}`, state: row.state ?? "OPEN", headRefOid: `head-${row.updated ?? 0}`, headRefName: `b${number}`, baseRefName: base,
          isDraft: false, isInMergeQueue: !!row.queued, autoMergeRequest: row.autoMerge ? { enabledAt: "now" } : null, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED", author: { login: "dev" },
          reviewRequests: { pageInfo: { hasNextPage: false }, nodes: [] }, latestReviews: { pageInfo: { hasNextPage: false }, nodes: [] },
          baseRef: { branchProtectionRule: null, rules: row.rules === "truncated" ? { ...ruleNodes, pageInfo: { hasNextPage: true } } : row.rules === "error" ? null : ruleNodes, associatedPullRequests: { nodes: base === "main" ? [] : [{ number: Number(number) - 1, headRefName: base, state: "OPEN", headRepository: { nameWithOwner: repo } }] } },
          reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
          commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes: [{ name: "ci", status: row.checksPending ? "IN_PROGRESS" : "COMPLETED", conclusion: row.checksPending ? null : "SUCCESS" }, { name: "optional-e2e", status: row.optionalRunning ? "IN_PROGRESS" : "COMPLETED", conclusion: row.optionalRunning ? null : "SUCCESS" }] } } } }] },
        };
      }
      const rateLimit = repository.__rate; delete repository.__rate;
      return { data: { rateLimit, repository }, ...(errors.length ? { errors } : {}) };
    },
    async rest(_repo, path) { calls.rest++; calls.restPaths.push(path); if (o.restFails) { calls.failed++; throw Object.assign(new Error("GitHub HTTP 502"), { status: 502 }); } return [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "ci" }] } }]; },
  });
  return { api, calls };
}
/** N PRs spread over M repositories, each one stacked on the previous PR's branch (distinct base branches). */
function fleet(n: number, m: number, patch: (i: number) => Row = () => ({})) {
  const rows = new Map<string, Row>(); const prs = [];
  for (let i = 0; i < n; i++) {
    const repo = `org${i % m}/repo${i % m}`; const number = i + 1;
    rows.set(`${repo}#${number}`, { base: i < m ? "main" : `b${number - 1}`, ...patch(i) });
    prs.push(pr({ key: `${repo}#${number}`, repo, number }));
  }
  return { rows, prs };
}

test("one aliased GraphQL query per repository per tick (chunked at 15), and no per-branch REST rule calls", async () => {
  const { rows, prs } = fleet(30, 3);
  const f = fakeGithub(rows);
  const github = new Github(undefined, undefined, undefined, f.api, () => clock);
  const observed = await github.observe(prs);
  assert.equal(observed.size, 30);
  assert.ok([...observed.values()].every(o => o.error === null && o.snapshot));
  assert.equal(f.calls.graphql, 3, "10 PRs in each of 3 repositories: one query each");
  assert.equal(f.calls.rest, 0, "ruleset checks ride the batched query (Ref.rules)");
  // Only ACTIVE rulesets count, like REST rules/branches.
  assert.deepEqual(observed.get(prs[0].key)!.snapshot!.failedChecks, []);
  const big = fleet(40, 1); const g = fakeGithub(big.rows);
  await new Github(undefined, undefined, undefined, g.api, () => clock).observe(big.prs);
  assert.equal(g.calls.graphql, 3, "40 PRs in one repository: ceil(40 / 15) queries");
});

test("settled repositories back off to one read per POLL_IDLE_MS; a minute of ticks costs a fraction of before", async () => {
  let now = clock;
  const { rows, prs } = fleet(30, 3);
  const f = fakeGithub(rows);
  const github = new Github(undefined, undefined, undefined, f.api, () => now);
  // Settle: the first reads count as a change, which keeps every-tick reads for RECENT_CHANGE_MS.
  await github.observe(prs, { background: true });
  now += RECENT_CHANGE_MS;
  await github.observe(prs, { background: true });
  f.calls.graphql = 0;
  const ticks = Math.round(10 * 60_000 / TICK_MS);
  for (let i = 0; i < ticks; i++) { now += TICK_MS; const o = await github.observe(prs, { background: true }); assert.equal(o.size, 30); }
  // Before: 3 queries + 27 branch-rule REST calls every minute at least. After: 3 queries per POLL_IDLE_MS.
  assert.equal(f.calls.graphql, 3 * Math.floor(10 * 60_000 / POLL_IDLE_MS));
  assert.equal(f.calls.rest, 0);
  // A backed-off tick still answers with the last observation, never older than the completion gate allows.
  const sample = (await github.observe(prs, { background: true })).get(prs[0].key)!.snapshot!;
  assert.ok(now - Date.parse(sample.observedAt) <= POLL_IDLE_MS + TICK_MS);
});

test("a PR with running checks is never backed off past RUNNING_POLL_MS (finishing checks don't bump updatedAt)", async () => {
  let now = clock;
  const { rows, prs } = fleet(30, 3, i => (i === 4 ? { checksPending: true } : {}));
  const f = fakeGithub(rows);
  const github = new Github(undefined, undefined, undefined, f.api, () => now);
  await github.observe(prs, { background: true }); now += RECENT_CHANGE_MS; await github.observe(prs, { background: true });
  const pendingRepo = prs[4].repo;
  f.calls.perRepo.clear();
  for (let i = 0; i < 8; i++) { now += TICK_MS; await github.observe(prs, { background: true }); }
  assert.equal(f.calls.perRepo.get(pendingRepo), 4, "the repository with running checks: every 30 s");
  for (const [repo, count] of f.calls.perRepo) if (repo !== pendingRepo) assert.ok(count <= 2, `${repo} backed off`);
  // The checks finish: seen within RUNNING_POLL_MS.
  rows.get(prs[4].key)!.checksPending = false;
  now += TICK_MS; await github.observe(prs, { background: true }); now += TICK_MS;
  assert.equal((await github.observe(prs, { background: true })).get(prs[4].key)!.snapshot!.checksPending, false);
});

test("merge queue, merge when ready, busy workspaces and fresh requests all read on this tick", async () => {
  let now = clock;
  const { rows, prs } = fleet(2, 1);
  const f = fakeGithub(rows);
  const github = new Github(undefined, undefined, undefined, f.api, () => now);
  await github.observe(prs, { background: true }); now += RECENT_CHANGE_MS; await github.observe(prs, { background: true });
  const read = async (o: Parameters<Github["observe"]>[1]) => { const before = f.calls.graphql; now += TICK_MS; await github.observe(prs, o); return f.calls.graphql - before; };
  assert.equal(await read({ background: true }), 0, "settled: backed off");
  assert.equal(await read({ background: true, hot: new Set([prs[1].key]) }), 1, "a busy workspace's PR");
  assert.equal(await read({ background: true, fresh: new Set([prs[0].key]) }), 1, "the developer opened or refreshed its workspace");
  assert.equal(await read({}), 1, "no options (actions, Done declarations): always fresh");
  // A PR in a merge queue: every tick from the read that sees it there.
  rows.get(prs[0].key)!.queued = true; assert.equal(await read({}), 1);
  for (let i = 0; i < 3; i++) assert.equal(await read({ background: true }), 1, "queued: every tick");
  now += RECENT_CHANGE_MS; assert.equal(await read({ background: true }), 1, "still queued long after its last change");
  rows.get(prs[0].key)!.queued = false; rows.get(prs[0].key)!.autoMerge = true;
  const other = new Github(undefined, undefined, undefined, f.api, () => now); other.workflow = async () => "github";
  await other.observe(prs); now += RECENT_CHANGE_MS; await other.observe(prs, { background: true });
  const before = f.calls.graphql; now += TICK_MS; await other.observe(prs, { background: true });
  assert.equal(f.calls.graphql - before, 1, "GitHub auto-merge on: every tick");
});

test("a changed PR keeps the every-tick cadence for RECENT_CHANGE_MS, then backs off", async () => {
  let now = clock;
  const { rows, prs } = fleet(1, 1);
  const f = fakeGithub(rows);
  const github = new Github(undefined, undefined, undefined, f.api, () => now);
  await github.observe(prs, { background: true }); now += RECENT_CHANGE_MS; await github.observe(prs, { background: true });
  now += POLL_IDLE_MS; rows.get(prs[0].key)!.updated = 1; await github.observe(prs, { background: true });
  const before = f.calls.graphql;
  for (let i = 0; i < 4; i++) { now += TICK_MS; await github.observe(prs, { background: true }); }
  assert.equal(f.calls.graphql - before, 4);
});

test("a partial GraphQL response fails only the PRs its errors point at", async () => {
  const { rows, prs } = fleet(3, 1, i => (i === 1 ? { missing: true } : {}));
  const f = fakeGithub(rows);
  const observed = await new Github(undefined, undefined, undefined, f.api, () => clock).observe(prs);
  assert.equal(observed.get(prs[0].key)!.error, null);
  assert.match(observed.get(prs[1].key)!.error!, /PR unavailable/);
  assert.equal(observed.get(prs[2].key)!.error, null);
});

test("rules that don't come back whole fall back to one REST read per branch per TTL", async () => {
  let now = clock;
  const { rows, prs } = fleet(3, 1, () => ({ base: "release", rules: "error" }));
  rows.get(prs[2].key)!.rules = "truncated";
  const f = fakeGithub(rows);
  const github = new Github(undefined, undefined, undefined, f.api, () => now);
  const observed = await github.observe(prs);
  assert.ok([...observed.values()].every(o => o.error === null));
  assert.deepEqual(f.calls.restPaths, ["repos/org0/repo0/rules/branches/release"]);
  now += RULES_TTL_MS - 1; await github.observe(prs); assert.equal(f.calls.rest, 1);
  now += 2; await github.observe(prs); assert.equal(f.calls.rest, 2);
});

test("tokens: one lookup per owner, the account map like the gh wrapper, a dead session bus, refresh on 401", async () => {
  assert.equal(accountFor("# comment\nacme  work\n*  personal\n", "acme"), "work");
  assert.equal(accountFor("acme work\n* personal\n", "other"), "personal");
  assert.equal(accountFor("", "other"), null);
  const lookups: { bin: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
  const tokens = ghTokens({ HOME: "/nonexistent", GH_ACCOUNT_MAP: "/nonexistent/map", PATH: "/usr/bin" }, async (bin, args, env) => { lookups.push({ bin, args, env }); return `token-${lookups.length}\n`; });
  let status = 200; const seen: string[] = [];
  const api = httpApi({ tokens, base: "https://github.test", request: (async (_url: string, init: RequestInit) => { seen.push((init.headers as Record<string, string>).authorization); const s = status; status = 200; return { status: s, ok: s < 400, text: async () => JSON.stringify({ data: { ok: true } }) }; }) as unknown as typeof fetch });
  for (let i = 0; i < 5; i++) await api.graphql("acme/app", "query{viewer{login}}", {});
  await api.rest("acme/other", "repos/acme/other");
  assert.equal(lookups.length, 1, "one token lookup for owner acme across six requests");
  assert.equal(lookups[0].env.DBUS_SESSION_BUS_ADDRESS, DEAD_BUS);
  assert.equal(lookups[0].env.GH_TOKEN, undefined);
  status = 401; await api.graphql("acme/app", "query{viewer{login}}", {});
  assert.equal(lookups.length, 2, "a 401 re-resolves the token once");
  assert.deepEqual(seen.slice(-2), ["bearer token-1", "bearer token-2"]);
  const explicit = ghTokens({ GH_TOKEN: "explicit" }, async () => { throw new Error("must not spawn"); });
  assert.equal(await explicit("acme"), "explicit");
});

test("the deploy probe reads the fleet once a minute in process, each serving revision once, and spawns no gh or gcloud run", async () => {
  let now = clock; const calls: string[] = []; const reads: string[] = []; const compares: string[] = [];
  const sha = "b".repeat(40);
  const deployments = new Deployments(async (command, args) => {
    calls.push(`${command} ${args.slice(0, 3).join(" ")}`);
    if (command === "gcloud" && args[0] === "auth") return "token";
    throw new Error(`unexpected ${command} ${args.join(" ")}`);
  }, (async (url: string) => { reads.push(String(url)); return { ok: true, status: 200, text: async () => JSON.stringify(
    url.includes("/services?") ? { items: ["backend", "etl", "interpretation", "public-api", "web"].map(role => ({ metadata: { name: `acme-service-app-${role}-x`, labels: { "cloud.googleapis.com/location": "us-central1" } }, status: { conditions: [{ type: "Ready", status: "True" }], traffic: [{ revisionName: `${role}-r1`, percent: 100 }] } })) }
    : url.includes("/revisions/") ? { spec: { containers: [{ name: "app", image: `us-central1-docker.pkg.dev/acme-prod/acme-docker/prod-app-backend@sha256:${"1".repeat(64)}` }] }, status: { conditions: [{ type: "Ready", status: "True" }] } }
    : url.includes("/manifests/") ? { config: { digest: `sha256:${"3".repeat(64)}` } } : { config: { Labels: { "org.opencontainers.image.revision": sha } } }) }; }) as unknown as typeof fetch, () => now, { rest: async (_repo: string, path: string) => { compares.push(path); return { status: "ahead" }; } } as any, acmeDeploy);
  const target = pr({ repo: "acme/acme-poc", key: "acme/acme-poc#1", snapshot: { ...pr().snapshot!, state: "MERGED", mergeCommit: "a".repeat(40) } });
  for (let minute = 0; minute < 10; minute++) { for (let t = 0; t < 4; t++) { await deployments.observe([target]); now += TICK_MS; } }
  assert.equal(reads.filter(u => u.includes("/services?")).length, 10, "one fleet read a minute");
  assert.equal(reads.filter(u => u.includes("/revisions/")).length, 5, "each serving revision read once, not every minute");
  // 2026-11-13 live: the fleet read spawned gcloud (~1 s CPU, ~97 MB) ~0.8 times a minute; now only the token does.
  assert.deepEqual(calls, ["gcloud auth print-access-token"], "one token in 10 minutes; no gcloud run, no gh");
  assert.equal(compares.length, 1, "one compare per (merge, serving commit), cached");
});

test("the engine's timer tick may back off; a refresh during it still gets a fresh read right after", async t => {
  const { join } = await import("node:path");
  const { Engine } = await import("../server/engine"); const { Store } = await import("../server/store"); const { workspace } = await import("./fixtures");
  const root = await tempDir(t, "follow-poll-");
  const store = testStore(Store, root); await store.mutate(s => { s.workspaces.push(workspace({ prs: [pr()] }), workspace({ id: "busy", mainAgentId: "busy-agent", runtimeBusy: true, prs: [pr({ key: "example/app#2", number: 2 })] })); });
  const seen: Parameters<Github["observe"]>[1][] = []; let release: () => void = () => {}; let gate: Promise<void> | null = null;
  const github = { observe: async (prs: any[], o?: Parameters<Github["observe"]>[1]) => { seen.push(o); if (gate) await gate; return new Map(prs.map(p => [p.key, { snapshot: p.snapshot, error: null }])); } };
  const engine = new Engine(store, github as any, { observe: async () => ({ busy: false, reason: null, archived: false }), send: async () => {}, prepareRecovery: async () => ({ agentId: "r", contextPath: "c" }), label: async () => {} } as any, () => clock);
  gate = new Promise(r => { release = r; });
  const background = engine.tick({ background: true });
  await until(() => seen.length === 1, "the background tick to reach GitHub");
  const refresh = engine.tick({ workspaceId: "workspace" });
  gate = null; release(); await background; await refresh;
  assert.equal(seen.length, 2, "the refresh ran its own read after the background tick");
  assert.equal(seen[0]!.background, true);
  assert.deepEqual([...seen[0]!.hot!], ["example/app#2"], "a busy workspace's PRs are hot");
  assert.deepEqual([...seen[1]!.fresh!], ["example/app#1"], "the refreshed workspace's PRs are read now");
  await engine.tick(); assert.deepEqual(seen[2], {}, "any other caller: a full fresh read");
});

test("a first read is not a change: a settled repository backs off right after the worker starts", async () => {
  let now = clock;
  const { rows, prs } = fleet(6, 2, i => (i === 0 ? { checksPending: true } : {}));
  const f = fakeGithub(rows);
  const github = new Github(undefined, undefined, undefined, f.api, () => now);
  await github.observe(prs, { background: true });
  f.calls.perRepo.clear();
  for (let i = 0; i < 4; i++) { now += TICK_MS; await github.observe(prs, { background: true }); }
  assert.equal(f.calls.perRepo.get(prs[0].repo), 2, "the repository with running checks: every 30 s");
  assert.equal(f.calls.perRepo.get(prs[1].repo), 1, "the settled one: once per POLL_IDLE_MS from the start");
});

test("a running non-required check also keeps 30 s reads: it can still fail and show", async () => {
  let now = clock;
  const { rows, prs } = fleet(4, 2, i => (i === 0 ? { optionalRunning: true } : {}));
  const f = fakeGithub(rows);
  const github = new Github(undefined, undefined, undefined, f.api, () => now);
  const first = await github.observe(prs, { background: true });
  assert.equal(first.get(prs[0].key)!.snapshot!.checksPending, false, "not required");
  assert.equal(first.get(prs[0].key)!.snapshot!.checksRunning, true);
  f.calls.perRepo.clear();
  for (let i = 0; i < 4; i++) { now += TICK_MS; await github.observe(prs, { background: true }); }
  assert.equal(f.calls.perRepo.get(prs[0].repo), 2);
  assert.equal(f.calls.perRepo.get(prs[1].repo), 1);
});

test("per-PR backoff: a PR with running checks doesn't drag its repository's merged PRs into every tick; merged PRs read every 30 min", async () => {
  let now = clock;
  const { rows, prs } = fleet(20, 1, i => (i === 0 ? { checksPending: true } : { state: "MERGED" }));
  const f = fakeGithub(rows);
  const github = new Github(undefined, undefined, undefined, f.api, () => now);
  await github.observe(prs, { background: true });
  const start = f.calls.points;
  for (let i = 0; i < 4 * 60; i++) { now += TICK_MS; await github.observe(prs, { background: true }); }
  // One hour: the running PR every 30 s for its first 10 minutes, then every 2 minutes (44 points), + 19 merged PRs
  // twice (38), instead of 20 × 240 = 4800.
  assert.equal(f.calls.points - start, 44 + 19 * 2);
});

test("a required check that never reported isn't running: the PR backs off like any settled PR", async () => {
  let now = clock;
  const { rows, prs } = fleet(1, 1);
  const f = fakeGithub(rows);
  const github = new Github(undefined, undefined, undefined, f.api, () => now);
  const s = (await github.observe(prs, { background: true })).get(prs[0].key)!.snapshot!;
  assert.equal(s.checksRunning, false);
  s.checksPending = true; // what a missing required context reads as
  assert.equal(movingReason(s, null), null);
  assert.equal(movingReason({ ...s, checksRunning: true }, null), "checks running");
  assert.equal(movingReason({ ...s, checksRunning: undefined }, null), "checks running", "older snapshots: pending counts");
});

test("GraphQL budget: low stretches settled reads and pauses merged and quiet repos; critical and RATE_LIMITED keep last observations until the reset", async () => {
  let now = clock;
  const budget = { remaining: 5000, resetAt: new Date(clock + 3_600_000).toISOString(), limited: false };
  const { rows, prs } = fleet(9, 3, i => (i === 0 ? { checksPending: true } : i === 3 ? { state: "MERGED" } : {}));
  const f = fakeGithub(rows, budget);
  const github = new Github(undefined, undefined, undefined, f.api, () => now);
  await github.observe(prs, { background: true });
  assert.equal(github.budget("org0")!.remaining, 5000 - 3);
  assert.equal(github.stats.points, 9);
  // Low (under 40% of the limit): only the repository with something moving is read; its settled PRs every 5 minutes, merged never.
  budget.remaining = 1500;
  now += POLL_IDLE_MS; await github.observe(prs, { background: true }); // learns the low budget
  const read = new Map<string, number>(); const api = f.api.graphql;
  f.api.graphql = async (repo, query, vars) => { for (const [, n] of query.matchAll(/pullRequest\(number:(\d+)\)/g)) read.set(`${repo}#${n}`, (read.get(`${repo}#${n}`) ?? 0) + 1); return api(repo, query, vars); };
  for (let i = 0; i < 20; i++) { now += TICK_MS; await github.observe(prs, { background: true }); }
  assert.equal(read.get(prs[0].key), 10, "the PR with running checks: every 30 s");
  assert.equal(read.get(prs[6].key), 1, "a settled PR in the same repository: every 5 minutes");
  assert.equal(read.get(prs[3].key), undefined, "a merged PR waits for the reset");
  assert.equal(read.get(prs[1].key), undefined, "a quiet repository waits for the reset");
  // Reserve (under 20%): Follow-up's background reads stop, the running PR's too, leaving the rest to agents. The
  // developer's Refresh (fresh) and a foreground read (an agent tool) still read their own PRs.
  budget.remaining = 800; now += TICK_MS; await github.observe(prs.slice(0, 3)); // a foreground read in each repository learns it
  read.clear();
  for (let i = 0; i < 8; i++) { now += TICK_MS; await github.observe(prs, { background: true, hot: new Set([prs[1].key]) }); }
  assert.equal(read.size, 0, "no background read under the reserve, not even a busy workspace's");
  assert.ok(github.waitUntil(prs[0].repo)! > now, "the workspace says when reads resume");
  await github.observe(prs, { background: true, fresh: new Set([prs[1].key]) });
  assert.equal(read.get(prs[1].key), 1, "the developer's Refresh still reads");
  // Critical, then the API refusing: nothing is read, not even fresh, nothing fails, the last observations stand in.
  budget.remaining = 50; await github.observe([prs[0]]); // a foreground read learns it
  const before = f.calls.graphql; now += TICK_MS;
  const held = await github.observe(prs, { background: true, fresh: new Set([prs[0].key]) });
  assert.equal(f.calls.graphql, before); assert.ok([...held.values()].every(o => o.error === null && o.snapshot));
  // The reset passes; the API is out of budget anyway (another agent used it): no errors, wait 10 more minutes.
  now = clock + 3_600_000 + 1; budget.limited = true;
  const refused = await github.observe(prs, { background: true });
  assert.ok([...refused.values()].every(o => o.error === null && o.snapshot));
  const unseen = pr({ key: "org0/repo0#99", repo: "org0/repo0", number: 99, snapshot: null });
  now += TICK_MS; assert.match((await github.observe([unseen])).get(unseen.key)!.error!, /API limit .* used up; Follow-up reads again after/);
  budget.limited = false; now += 10 * 60_000 + 1;
  await github.observe(prs, { background: true }); assert.ok(github.budget("org0")!.remaining > 0);
});

test("public-code-carries-no-host-identifiers: between the install and the seed, a repository without a deploy check is harmless", async () => {
  // The window: the new version runs before the private seed writes the deploy config. Nothing fires, errors or is lost.
  const { taskSchedule } = await import("../shared/task-trigger");
  const { workspace } = await import("./fixtures");
  const rows = new Map([["org0/repo0#1", { state: "MERGED" }]]);
  const f = fakeGithub(rows);
  let configured = true;
  const kept = { state: "deployed" as const, environment: "production", commits: ["c".repeat(40)], evidence: "Production serving revisions: app-1=ccc", observedAt: new Date(clock).toISOString() };
  const deployments = { observe: async (prs: Parameters<Deployments["observe"]>[0]) => new Map(configured ? prs.filter(p => p.snapshot?.state === "MERGED").map(p => [p.key, kept]) : []) };
  const github = new Github(undefined, undefined, deployments, f.api, () => clock);
  const first = (await github.observe([pr({ key: "org0/repo0#1", repo: "org0/repo0", number: 1 })])).get("org0/repo0#1")!;
  assert.equal(first.snapshot!.deployment!.state, "deployed");
  const task = (p: ReturnType<typeof pr>) => workspace({ prs: [p], obligations: [{ id: "verify", title: "Verify in production", status: "waiting", afterPrs: [p.key], enable_follow_up: true, revision: 3, evidence: "", trigger: { event: "deploy", delayDays: 0 } }] });

  configured = false;
  const stored = pr({ key: "org0/repo0#1", repo: "org0/repo0", number: 1, snapshot: first.snapshot! });
  const window = (await github.observe([stored])).get("org0/repo0#1")!;
  assert.equal(window.error, null, "no error");
  assert.deepEqual({ ...window.snapshot!.deployment, notSetUp: undefined }, { ...kept, notSetUp: undefined }, "the kept observation and its evidence are not erased");
  assert.equal(window.snapshot!.deployment!.notSetUp, true);
  const w = task(pr({ ...stored, snapshot: window.snapshot! }));
  const schedule = taskSchedule(w.obligations[0], w, clock);
  assert.deepEqual(schedule, { ready: false, dueAt: null, label: "Deploy check not set up for org0/repo0" }, "a deploy-triggered task waits and says why, never fires");
  assert.equal(w.obligations[0].status, "waiting"); assert.equal(w.obligations[0].revision, 3, "task state unchanged");

  const fresh = (await github.observe([pr({ key: "org0/repo0#1", repo: "org0/repo0", number: 1 })])).get("org0/repo0#1")!;
  assert.equal(fresh.snapshot!.deployment!.notSetUp, true, "even a PR read again keeps its last observation");

  const never = new Github(undefined, undefined, deployments, fakeGithub(new Map([["org1/repo1#2", { state: "MERGED" }]])).api, () => clock);
  const unseen = (await never.observe([pr({ key: "org1/repo1#2", repo: "org1/repo1", number: 2 })])).get("org1/repo1#2")!;
  assert.deepEqual([unseen.snapshot!.deployment!.state, unseen.snapshot!.deployment!.evidence, unseen.snapshot!.deployment!.notSetUp], ["unknown", "Deploy check not set up for org1/repo1.", true]);

  configured = true;
  const back = (await github.observe([stored])).get("org0/repo0#1")!;
  assert.equal(back.snapshot!.deployment!.notSetUp, undefined, "the check comes back with its config");
  const v = task(pr({ ...stored, snapshot: back.snapshot! }));
  assert.equal(taskSchedule(v.obligations[0], v, clock).ready, true);
});

/**
 * Invariant 439 (with 438): the poll's cost counts REST and failed requests too, so a retry loop fails here. One hour of
 * 15 s background ticks over 20 PRs whose rules need the REST fallback, which fails, and a merged PR whose deploy
 * compare fails: both rest (ReadBackoff), so the hour costs a handful of REST requests, not one per tick per key.
 * 2026-12-13 live: a failing compare retried every tick cost ~5,450 REST requests an hour.
 */
test("an hour of ticks with failing REST reads: REST and failed requests stay bounded", async () => {
  let now = clock;
  const { rows, prs } = fleet(20, 2, () => ({ base: "release", rules: "truncated" }));
  const f = fakeGithub(rows, undefined, { restFails: true });
  let compares = 0, compareFails = 0;
  const deployments = new Deployments(async () => "token", (async (url: string) => ({ ok: true, status: 200, text: async () => JSON.stringify(
    url.includes("/services?") ? { items: acmeDeploy("acme/acme-poc")!.roles.map((role: string) => ({ metadata: { name: `${acmeDeploy("acme/acme-poc")!.servicePrefix}${role}-x`, labels: { "cloud.googleapis.com/location": "us-central1" } }, status: { conditions: [{ type: "Ready", status: "True" }], traffic: [{ revisionName: "rev", percent: 100 }] } })) }
    : url.includes("/revisions/") ? { spec: { containers: [{ name: "app", image: `${acmeDeploy("acme/acme-poc")!.registry}/${acmeDeploy("acme/acme-poc")!.imagePath}/${acmeDeploy("acme/acme-poc")!.images[0]}@sha256:${"1".repeat(64)}` }] }, status: { conditions: [{ type: "Ready", status: "True" }] } }
    : url.includes("/manifests/") ? { config: { digest: `sha256:${"3".repeat(64)}` } } : { config: { Labels: { "org.opencontainers.image.revision": "b".repeat(40) } } }) })) as unknown as typeof fetch,
    () => now, { rest: async () => { compares++; compareFails++; throw new Error("GitHub response exceeds the read limit"); } } as any, acmeDeploy);
  const github = new Github(undefined, undefined, deployments, f.api, () => now);
  const done = pr({ repo: "acme/acme-poc", key: "acme/acme-poc#9", number: 9, snapshot: { ...pr().snapshot!, state: "MERGED", mergeCommit: "a".repeat(40), complete: true } });
  const ticks = 3_600_000 / TICK_MS;
  for (let i = 0; i < ticks; i++) { await github.observe([...prs, done], { background: true }); now += TICK_MS; }
  // Rules: one branch in each of two repositories, each resting 1, 2, 4, 8, 16, 30 minutes: ~7 each. Compare: ~7.
  assert.ok(f.calls.rest <= 16, `${f.calls.rest} REST rule reads in an hour (${ticks} ticks)`);
  assert.equal(f.calls.failed, f.calls.rest, "every one of them failed, and each is counted");
  assert.ok(compares <= 8, `${compares} deploy compares in an hour`);
  assert.equal(compareFails, compares);
  assert.ok(f.calls.graphql <= ticks * 2, "the GraphQL reads keep their cadence");
});

test("829: an observation a tick didn't re-read leaves with the merge queue the setting gives now, never the one it was read under", async () => {
  // The overlap CodeRabbit found on #829: a saved merge queue setting re-resolves the stored snapshots, but a backed-off
  // tick answers with its last observation (standIn), still carrying the old queue, and the engine wrote that back.
  let now = clock;
  const { rows, prs } = fleet(2, 1);
  const f = fakeGithub(rows);
  const github = new Github(undefined, undefined, undefined, f.api, () => now);
  let setting: { kind: "graphite"; label: string } | null = null;
  github.queueSetting = () => setting;
  await github.observe(prs, { background: true });
  now += RECENT_CHANGE_MS;
  await github.observe(prs, { background: true });
  const read = f.calls.graphql;
  now += TICK_MS;
  const before = (await github.observe(prs, { background: true })).get(prs[0].key)!.snapshot!;
  assert.equal(before.queue?.from, "none", "no queue found and none set");
  setting = { kind: "graphite", label: "ship-it" };
  now += TICK_MS;
  const after = (await github.observe(prs, { background: true })).get(prs[0].key)!.snapshot!;
  assert.equal(f.calls.graphql, read, "nothing was re-read: these are the remembered observations");
  assert.deepEqual(after.queue, { kind: "graphite", label: "ship-it", from: "setting" }, "the remembered observation carries the setting saved since");
  setting = null;
  now += TICK_MS;
  assert.equal((await github.observe(prs, { background: true })).get(prs[0].key)!.snapshot!.queue?.from, "none", "and clearing it is followed too");
});

test("a-map-by-id-forgets-what-is-gone: PRs no longer tracked leave the GitHub reader, and a tracked one costs no extra read", async () => {
  let now = clock;
  const { rows, prs } = fleet(40, 4);
  const f = fakeGithub(rows);
  const github = new Github(undefined, undefined, undefined, f.api, () => now);
  await github.observe(prs, { background: true });
  now += RECENT_CHANGE_MS; await github.observe(prs, { background: true });
  assert.equal(github.held(), 40);
  const kept = prs.slice(0, 5); const read = f.calls.graphql;
  github.keepTracked(() => new Set(kept.map(p => p.key)));
  assert.equal(github.held(), 5);
  now += TICK_MS;
  const seen = await github.observe(kept, { background: true });
  assert.equal(f.calls.graphql, read, "the tracked ones still stand on what was read");
  assert.ok(kept.every(p => seen.get(p.key)!.snapshot && github.quietSince(p.key) !== null));
  assert.equal(github.quietSince(prs[9]!.key), null, "nothing is left of one that went");
  assert.ok((await github.observe([prs[9]!], { background: true })).get(prs[9]!.key)!.snapshot, "one tracked again is read again");
});

test("a-map-by-id-forgets-what-is-gone: nothing is dropped while a read runs", async () => {
  const { rows, prs } = fleet(3, 1);
  const f = fakeGithub(rows);
  let hold: Promise<void> | null = null; let release!: () => void;
  const github = new Github(undefined, undefined, undefined, checkedApi({ ...f.api, async graphql(...args) { await hold; return f.api.graphql(...args); } }), () => clock);
  await github.observe(prs);
  hold = new Promise(resolve => { release = resolve; });
  const running = github.observe(prs);
  github.keepTracked(() => new Set());
  assert.equal(github.held(), 3);
  release();
  assert.ok([...(await running).values()].every(o => o.snapshot && !o.error));
  github.keepTracked(() => new Set());
  assert.equal(github.held(), 0, "the next pass drops them");
});
