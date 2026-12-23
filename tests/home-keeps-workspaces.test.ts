import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { buildHome } from "../shared/home";
import { steadyNow } from "../shared/status";
import { setReviewerConfig, reviewerConfig } from "../shared/reviewers";
import { pr, snapshot, workspace } from "./fixtures";
import { bundleStores, fakeHost, settle } from "./client-stores";

/**
 * home-keeps-an-unchanged-workspace. 2026-12-23, a big install (hundreds of workspaces, one with 1,300 PRs and 700
 * tasks): every agent update built Home's model again for the sidebar's count, and each build worked out every
 * workspace's needs, line, chip and due time from scratch, 2.0 s of CPU in 12 s with nobody touching the page. The
 * answers were already kept per frozen snapshot (perSnapshot), but the app's copies weren't frozen and each build asked
 * at a new clock reading, so nothing was ever answered from before.
 */
const T0 = Date.parse("2026-12-23T08:00:10.000Z"), MINUTE = Date.parse("2026-12-23T08:00:00.000Z");
const WORKSPACES = 60, TASKS = 40;
/** A workspace whose tasks count how often they are read. */
function counted(i: number, reads: { n: number }, title = `Billing ${i}`) {
  const obligations = Array.from({ length: TASKS }, (_, k) => Object.defineProperty({ id: `t${k}`, title: `Check ledger ${k}`, status: "waiting", afterPrs: [], evidence: "", revision: 0 }, "enable_follow_up", { enumerable: true, get: () => { reads.n++; return true; } }));
  return Object.freeze(workspace({ id: `w${i}`, title, obligations: obligations as never, prs: [pr({ key: `example/app#${i + 1}`, number: i + 1, snapshot: snapshot({ title: `Export ${i}` }) })] }));
}
const build = (tracked: ReturnType<typeof counted>[], now: number, minute: number | undefined) => buildHome({ rows: [], tracked, paseo: [], now, minute });

test("home-keeps-an-unchanged-workspace: a rebuild works out only the workspace that changed", () => {
  const reads = { n: 0 }; const one = { n: 0 };
  const tracked = Array.from({ length: WORKSPACES }, (_, i) => counted(i, reads));
  build(tracked, T0, MINUTE);
  assert.ok(reads.n >= WORKSPACES * TASKS, "the first build reads every task");
  reads.n = 0;
  build(tracked, T0 + 500, MINUTE);
  assert.equal(reads.n, 0, "a rebuild in the same minute reads no task of an unchanged workspace");
  const next = [counted(0, one, "Billing, renamed"), ...tracked.slice(1)];
  const model = build(next, T0 + 1_000, MINUTE);
  assert.equal(reads.n, 0); assert.ok(one.n > 0, "the changed one is read");
  assert.equal(model.byKey.get("ws:w0")!.title, "Billing, renamed");
});

test("home-keeps-an-unchanged-workspace: the next minute, and a caller without one, read the clock again", () => {
  const reads = { n: 0 }; const tracked = [counted(0, reads)];
  build(tracked, T0, MINUTE); reads.n = 0;
  build(tracked, T0 + 60_000, MINUTE + 60_000);
  assert.ok(reads.n > 0, "the minute's tick");
  reads.n = 0;
  build(tracked, T0 + 60_001, undefined);
  assert.ok(reads.n > 0, "no minute (the worker, agent tools)");
  const w = tracked[0]!;
  assert.equal(steadyNow(w, MINUTE + 120_000, 5), 5); assert.equal(steadyNow(w, MINUTE + 120_000, 9), 5); assert.equal(steadyNow({ ...w }, MINUTE + 120_000, 9), 9, "a changed copy is asked now");
});

test("home-keeps-an-unchanged-workspace: the model is the one a fresh build makes", () => {
  const plain = Array.from({ length: 12 }, (_, i) => Object.freeze(workspace({ id: `w${i}`, title: `W ${i}`, prs: [pr({ key: `example/app#${i + 1}`, number: i + 1, snapshot: snapshot({ failedChecks: i % 3 ? [] : ["test"], state: i % 4 ? "OPEN" : "MERGED" }) })] })));
  const strip = (m: ReturnType<typeof buildHome>) => m.groups.map(g => [g.id, g.items]);
  buildHome({ rows: [], tracked: plain, paseo: [], now: T0, minute: MINUTE });
  assert.deepEqual(strip(buildHome({ rows: [], tracked: plain, paseo: [], now: T0 + 500, minute: MINUTE })), strip(buildHome({ rows: [], tracked: plain.map(w => ({ ...w })), paseo: [], now: T0 + 500 })));
});

test("home-keeps-an-unchanged-workspace: a reviewer setting shows at once, whatever the clock says", () => {
  const w = Object.freeze(workspace({ id: "w1", prs: [pr({ key: "example/app#1", number: 1, agentMerges: false, snapshot: snapshot({ complete: true, state: "OPEN", reviewDecision: "REVIEW_REQUIRED", reviewers: { complete: true, author: "me", requested: [], teams: [], reviewed: [] } as never }) })] }));
  const before = JSON.stringify(buildHome({ rows: [], tracked: [w], paseo: [], now: T0, minute: MINUTE }).groups);
  const was = reviewerConfig();
  try {
    setReviewerConfig({ ...was, repos: { ...(was as { repos?: object }).repos, "example/app": [{ login: "dana", name: null }] } } as never);
    const after = JSON.stringify(buildHome({ rows: [], tracked: [w], paseo: [], now: T0, minute: MINUTE }).groups);
    const fresh = JSON.stringify(buildHome({ rows: [], tracked: [{ ...w }], paseo: [], now: T0 }).groups);
    assert.equal(after, fresh); assert.notEqual(after, before, "the setting changes this row");
  } finally { setReviewerConfig(was); }
});

test("home-keeps-an-unchanged-workspace: a workspace Paseo sends again with nothing new tells no list", async () => {
  const stores = await bundleStores(); mock.timers.enable({ apis: ["setTimeout"] });
  const host = fakeHost(true);
  let update: (u: unknown) => void = () => undefined;
  const row = (over: Record<string, unknown> = {}) => ({ id: "w1", name: "Billing", title: "Billing", projectDisplayName: "Orchard", activityAt: "2026-12-23T08:00:00.000Z", status: "idle", labels: ["billing"], ...over });
  const client = { ...host.client, paseo: { ...(host.client.paseo as object), workspaces: { subscribe: (fn: typeof update) => { update = fn; return () => undefined; }, list: async () => ({ entries: [row()], pageInfo: { nextCursor: null }, subscription: { release: async () => undefined } }) } } } as never;
  const paseo = stores.createPaseoWorkspaces(client) as unknown as { version(): number; subscribe(l: () => void): () => void; get(id: string): { name: string } | undefined; stop(): Promise<void> };
  // Past the store's own wait for a burst to end.
  const wait = async () => { await settle(); mock.timers.tick(100); };
  await wait();
  let told = 0; paseo.subscribe(() => { told++; });
  const held = paseo.get("w1");
  for (let i = 0; i < 5; i++) update({ kind: "upsert", workspace: row({ statusEnteredAt: `2026-12-23T08:00:0${i}.000Z` }) });
  await wait();
  assert.equal(told, 0); assert.equal(paseo.get("w1"), held, "the row held stays");
  update({ kind: "upsert", workspace: row({ title: "Billing, renamed" }) });
  await wait();
  assert.equal(told, 1, "the rename is told");
  assert.equal(paseo.get("w1")!.name, "Billing, renamed");
  await paseo.stop(); mock.timers.reset();
});
