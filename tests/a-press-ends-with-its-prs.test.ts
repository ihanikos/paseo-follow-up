import { testStore, rm, fileTempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { Engine, settleEndedPresses, type Gateway } from "../server/engine";
import { Store } from "../server/store";
import type { Workspace } from "../shared/model";
import { liveNeedItems } from "../shared/attention";
import { queueEngine } from "./support/queue";
import { clock, pr, snapshot, workspace } from "./fixtures";

/**
 * a-press-ends-with-its-prs (2026-12-30): a merge and a merge-when-ready press nobody could confirm stayed "Check the
 * merge" for two weeks and held Done, though their PRs had merged days later.
 */
type Press = Workspace["prActions"][number];
const press = (o: Partial<Press> = {}): Press => ({ id: "p1", kind: "enable_mwr", prs: ["example/app#1"], heads: { "example/app#1": "head" }, createdAt: "2026-12-10T09:00:00.000Z", state: "uncertain", result: "The result is still uncertain.", ...o });
const one = (n: number, state: string, o: object = {}) => pr({ key: `example/app#${n}`, number: n, snapshot: snapshot({ state: state as never, ...o }) } as never);
const settled = (action: Press, prs: Workspace["prs"]) => { const w = workspace({ prs, prActions: [action] }); settleEndedPresses(w); return w.prActions[0]!; };

test("a press whose PRs all merged or closed settles; one with an open or unread PR waits", () => {
  assert.equal(settled(press(), [one(1, "MERGED")]).state, "submitted");
  const merge = settled(press({ kind: "merge" }), [one(1, "MERGED")]);
  assert.deepEqual([merge.state, merge.merge], ["submitted", "merged"]);
  const closed = settled(press({ kind: "merge" }), [one(1, "CLOSED")]);
  assert.deepEqual([closed.state, closed.merge], ["failed", undefined], "a closed PR never reads as merged");
  assert.equal(settled(press({ kind: "request_reviewers" }), [one(1, "CLOSED")]).state, "submitted");
  const both = { kind: "merge" as const, prs: ["example/app#1", "example/app#2"] };
  assert.equal(settled(press(both), [one(1, "MERGED"), one(2, "OPEN")]).state, "uncertain");
  assert.equal(settled(press(both), [one(1, "MERGED"), one(2, "CLOSED")]).state, "failed");
  assert.equal(settled(press(both), [one(1, "MERGED")]).state, "uncertain", "#2 isn't listed: it could be open");
  assert.equal(settled(press(), [one(1, "MERGED", { complete: false })]).state, "uncertain");
  assert.equal(settled(press({ state: "sending" }), [one(1, "MERGED")]).state, "sending", "a press on its way reports for itself");
});

const gateway: Gateway = { prepareRecovery: async () => ({ agentId: "recovery", contextPath: "/fixture/recovery.json" }), observe: async () => ({ busy: false, reason: null, archived: false }),
  send: async () => {}, label: async () => {}, arrived: async () => null, recoveryRuntime: async () => ({ busy: false, reason: null }) };
async function engine(t: { after(fn: () => unknown): void }, w: Workspace) {
  const root = fileTempDir("follow-press-ends-"); t.after(() => rm(root, { recursive: true, force: true }));
  const store = testStore(Store, root); await store.mutate(s => { s.workspaces.push(w); });
  let now = clock; let state = w.prs[0]!.snapshot!;
  const github = { observe: async (prs: { key: string }[]) => new Map(prs.map(p => [p.key, { snapshot: { ...state, observedAt: new Date(now).toISOString() }, error: null }])) };
  const made = new Engine(store, github as never, gateway, () => now);
  await queueEngine(made, gateway, root);
  return { made, get: async () => (await store.snapshot()).workspaces[0]!, observe: (s: typeof state) => { state = s; now += 60_000; } };
}
const checks = (w: Workspace) => liveNeedItems(w, clock).filter(i => i.kind === "check").length;

test("an old one settles at start-up, in a workspace nobody follows any more too", async t => {
  for (const enable_tracking of [true, false]) {
    const f = await engine(t, workspace({ enable_tracking, prs: [one(1, "MERGED")], prActions: [press()] }));
    await f.made.recover();
    const w = await f.get();
    assert.equal(w.prActions[0]!.state, "submitted"); assert.equal(checks(w), 0);
  }
});

test("a press leaves Needs you on the pass that sees its PR merged", async t => {
  const f = await engine(t, workspace({ prs: [one(1, "OPEN")], prActions: [press()] }));
  await f.made.tick();
  assert.equal(checks(await f.get()), 1, "while the PR is open, somebody has to check");
  f.observe(snapshot({ state: "MERGED", mergedAt: new Date(clock).toISOString() }));
  await f.made.tick();
  const w = await f.get();
  assert.equal(w.prActions[0]!.state, "submitted"); assert.equal(checks(w), 0);
});

test("Refresh of a dormant workspace settles it too", async t => {
  const w0 = workspace({ dormant: true, prs: [one(1, "OPEN")], prActions: [press()] });
  const f = await engine(t, w0);
  f.observe(snapshot({ state: "MERGED", mergedAt: new Date(clock).toISOString() }));
  await f.made.tick({ workspaceId: w0.id });
  const w = await f.get();
  assert.equal(w.prs[0]!.snapshot!.state, "MERGED"); assert.equal(w.prActions[0]!.state, "submitted"); assert.equal(checks(w), 0);
});
