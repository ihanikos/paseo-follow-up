// follow-up.state (docs/workspace-state.md, invariant workspace-state-writes-only-a-change): each workspace's sidebar
// word as Paseo workspace metadata, written only when it changed and settled, reconciled against what the daemon holds,
// never on a host without entityMetadata; and the client's presence marker, there exactly while the bundle is loaded.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildHome } from "../shared/home";
import { parseWorkspaceState, rowState, workspaceStates, WORKSPACE_STATE_KEY, WORKSPACE_STATE_PRESENCE, type WorkspaceState } from "../shared/workspace-state";
import { SETTLE_MS, WorkspaceStatePublisher } from "../server/workspace-state";
import { announceWorkspaceState } from "../client/workspace-state";
import { clock, workspace, pr, snapshot } from "./fixtures";

const S = (label: string, tone: WorkspaceState["tone"] = "attention"): WorkspaceState => ({ v: 1, label, tone });

test("a row's state is its sidebar word, in the sidebar's tone; quiet and working rows say nothing", () => {
  assert.deepEqual(rowState({ group: "needs", word: "Permission", tone: "warning", readyToArchive: false }), S("Permission", "attention"));
  assert.deepEqual(rowState({ group: "needs", word: "Error", tone: "danger", readyToArchive: false }), S("Error", "danger"));
  assert.deepEqual(rowState({ group: "needs", word: "Merge", tone: "merged", readyToArchive: false }), S("Merge", "success"));
  assert.deepEqual(rowState({ group: "needs", word: null, tone: "warning", readyToArchive: false }), S("Needs you", "attention"));
  assert.deepEqual(rowState({ group: "sending", word: null, tone: "running", readyToArchive: false }), S("Sending", "accent"));
  assert.deepEqual(rowState({ group: "waiting", word: null, tone: "muted", readyToArchive: false }), S("Waiting on others", "muted"));
  assert.deepEqual(rowState({ group: "later", word: "Question", tone: "muted", readyToArchive: false }), S("Later", "muted"));
  assert.deepEqual(rowState({ group: "older", word: "Question", tone: "warning", readyToArchive: false }), S("Question", "muted"));
  assert.deepEqual(rowState({ group: "quiet", word: null, tone: "success", readyToArchive: true }), S("Finished", "success"));
  assert.equal(rowState({ group: "quiet", word: null, tone: "muted", readyToArchive: false }), null);
  assert.equal(rowState({ group: "running", word: null, tone: "running", readyToArchive: false }), null);
});

test("every label fits the contract (1-40 characters)", () => {
  const long = rowState({ group: "needs", word: "x".repeat(80), tone: "warning", readyToArchive: false })!;
  assert.equal(long.label.length, 40);
  assert.ok(parseWorkspaceState(long));
});

test("workspace states come from the Home model: Done, Waiting on others, and no key for an untracked one", () => {
  const done = workspace({ id: "w-done", prs: [pr({ snapshot: snapshot({ state: "MERGED" }) })], completion: { summary: "Shipped", declaredAt: new Date(clock).toISOString() } });
  const waiting = workspace({ id: "w-waiting" });
  const untracked = workspace({ id: "w-untracked", enable_tracking: false });
  const states = workspaceStates(buildHome({ rows: [], tracked: [done, waiting, untracked], paseo: [{ id: "w-paseo", name: "acme", project: null, activityAt: null } as never], now: clock }));
  assert.deepEqual(states.get("w-done"), S("Finished", "success"));
  assert.deepEqual(states.get("w-waiting"), S("Waiting on others", "muted"));
  assert.equal(states.has("w-untracked"), false);
  assert.equal(states.has("w-paseo"), false, "a workspace Follow-up doesn't follow is quiet: no key");
});

test("the first row of a workspace speaks for it (Needs you before Working)", () => {
  const row = (group: string, word: string | null) => ({ workspaceId: "w1", group, word, tone: "warning", readyToArchive: false });
  const states = workspaceStates({ groups: [{ id: "needs", title: "", items: [row("needs", "Merge")] }, { id: "running", title: "", items: [row("running", null)] }] as never });
  assert.deepEqual(states.get("w1"), S("Merge"));
});

test("parse accepts only the v1 shape", () => {
  assert.deepEqual(parseWorkspaceState({ v: 1, label: "Merge", tone: "success" }), S("Merge", "success"));
  for (const bad of [null, undefined, "Merge", { v: 2, label: "Merge", tone: "success" }, { v: 1, label: "", tone: "success" }, { v: 1, label: "Merge", tone: "pink" }]) assert.equal(parseWorkspaceState(bad), null);
});

/** A publisher on a manual clock: `advance` moves time and runs any due timer. */
function harness(opts: { enabled?: boolean; failing?: Set<string> } = {}) {
  let now = 1_000_000;
  let wanted = new Map<string, WorkspaceState>();
  const writes: [string, WorkspaceState | null][] = [];
  let timer: { fn: () => void; at: number } | null = null;
  const p = new WorkspaceStatePublisher({
    enabled: async () => opts.enabled ?? true,
    wanted: async () => wanted,
    write: async (id, value) => { if (opts.failing?.has(id)) throw new Error("Workspace not found"); writes.push([id, value]); },
    now: () => now,
    setTimer: (fn, ms) => { timer = { fn, at: now + ms }; return timer; },
    clearTimer: () => { timer = null; },
  });
  return {
    p, writes,
    want(entries: Record<string, WorkspaceState>) { wanted = new Map(Object.entries(entries)); },
    async advance(ms: number) {
      now += ms;
      for (let i = 0; i < 10 && timer && timer.at <= now; i++) { const t = timer; timer = null; t.fn(); await p.settle(); }
    },
    get now() { return now; },
  };
}
const row = (id: string, value?: unknown) => ({ id, metadata: value === undefined ? {} : { [WORKSPACE_STATE_KEY]: value } });

test("start: a key that already matches is never rewritten; a stale one is fixed and a leftover one removed", async () => {
  const h = harness();
  h.want({ a: S("Merge"), b: S("Question") });
  await h.p.reconcile([row("a", S("Merge")), row("b", S("Permission")), row("c", S("Sending", "accent")), row("d")], h.now - 1);
  await h.advance(SETTLE_MS + 1);
  assert.deepEqual(h.writes, [["b", S("Question")], ["c", null]]);
  await h.advance(SETTLE_MS * 3);
  assert.equal(h.writes.length, 2);
});

test("nothing is written before the first reconcile", async () => {
  const h = harness();
  h.want({ a: S("Merge") });
  h.p.changed();
  await h.advance(SETTLE_MS * 3);
  assert.deepEqual(h.writes, []);
});

test("a change is written once, after it settles; an unchanged build writes nothing", async () => {
  const h = harness();
  await h.p.reconcile([row("a"), row("b")], h.now - 1);
  h.want({ a: S("Merge") });
  h.p.changed();
  await h.advance(1_000);
  assert.deepEqual(h.writes, [], "not before it settles");
  await h.advance(SETTLE_MS);
  assert.deepEqual(h.writes, [["a", S("Merge")]]);
  for (let i = 0; i < 20; i++) { h.p.changed(); await h.advance(SETTLE_MS); }
  assert.equal(h.writes.length, 1, "the same word is never written twice");
});

test("a flap inside the settle window writes nothing", async () => {
  const h = harness();
  await h.p.reconcile([row("a", S("Merge"))], h.now - 1);
  h.want({ a: S("Question") }); h.p.changed(); await h.advance(1_000);
  h.want({ a: S("Merge") }); h.p.changed(); await h.advance(SETTLE_MS * 2);
  assert.deepEqual(h.writes, []);
});

test("a workspace that goes quiet or is unfollowed loses its key (null)", async () => {
  const h = harness();
  await h.p.reconcile([row("a", S("Merge")), row("b", S("Done", "success"))], h.now - 1);
  h.want({ b: S("Done", "success") });
  h.p.changed(); await h.advance(SETTLE_MS * 2);
  assert.deepEqual(h.writes, [["a", null]]);
});

test("a host without entityMetadata gets no write at all", async () => {
  const h = harness({ enabled: false });
  h.want({ a: S("Merge") });
  await h.p.reconcile([row("a", S("Permission")), row("b", S("Sending", "accent"))], h.now - 1);
  h.p.changed(); await h.advance(SETTLE_MS * 3);
  assert.deepEqual(h.writes, []);
});

test("a workspace a Transfer brings in with a key that doesn't match is fixed on the next list read", async () => {
  const h = harness();
  h.want({ a: S("Merge") });
  await h.p.reconcile([row("a", S("Merge"))], h.now - 1);
  await h.advance(SETTLE_MS * 2);
  assert.deepEqual(h.writes, []);
  // Arrives from another host carrying that host's word (or a shape this version doesn't know).
  await h.p.reconcile([row("a", S("Merge")), row("moved", S("Permission")), row("odd", { v: 2, text: "?" })], h.now - 1);
  await h.advance(SETTLE_MS * 2);
  assert.deepEqual(h.writes, [["moved", null], ["odd", null]]);
});

test("a list read older than this worker's own write keeps the written value", async () => {
  const h = harness();
  await h.p.reconcile([row("a")], h.now - 1);
  const before = h.now;
  h.want({ a: S("Merge") }); h.p.changed(); await h.advance(1_000); await h.advance(SETTLE_MS);
  assert.deepEqual(h.writes, [["a", S("Merge")]]);
  await h.p.reconcile([row("a")], before); // started before the write landed
  await h.advance(SETTLE_MS * 2);
  assert.equal(h.writes.length, 1);
});

test("a workspace the read can't speak for keeps what it carries: no second write, and its key still comes off", async () => {
  const h = harness(); h.want({ a: S("Question") });
  await h.p.reconcile([row("a", S("Question"))], h.now - 1);
  await h.p.reconcile([], h.now - 1, ["a"]);
  await h.advance(SETTLE_MS); await h.advance(SETTLE_MS);
  assert.deepEqual(h.writes, []);
  h.want({}); h.p.changed();
  await h.p.reconcile([], h.now - 1, ["a"]); // unfollowed, and two full reads land before the change settled
  await h.p.reconcile([], h.now - 1);
  await h.advance(SETTLE_MS); await h.advance(SETTLE_MS);
  assert.deepEqual(h.writes, [["a", null]]);
});

test("a key that can't come off a workspace nobody lists is tried once, not after every read", async () => {
  const h = harness({ failing: new Set(["a"]) }); h.want({ a: S("Question") });
  await h.p.reconcile([row("a", S("Question"))], h.now - 1);
  h.want({});
  for (let read = 0; read < 4; read++) { await h.p.reconcile([], h.now - 1, read ? [] : ["a"]); await h.advance(SETTLE_MS + 1); }
  assert.equal(h.p.stats.failures, 1);
});

test("a failed write isn't retried on every change, only after the next list read", async () => {
  const failing = new Set(["gone"]);
  const h = harness({ failing });
  await h.p.reconcile([row("gone", S("Merge"))], h.now - 1);
  h.want({}); h.p.changed(); await h.advance(SETTLE_MS * 2);
  for (let i = 0; i < 5; i++) { h.p.changed(); await h.advance(SETTLE_MS * 2); }
  assert.equal(h.p.stats.failures, 1);
  failing.clear();
  await h.p.reconcile([row("gone", S("Merge"))], h.now - 1);
  await h.advance(SETTLE_MS * 2);
  assert.deepEqual(h.writes, [["gone", null]]);
});

test("the presence marker is set while the client is loaded and removed by its cleanup", () => {
  const key = Symbol.for(WORKSPACE_STATE_PRESENCE);
  const g = globalThis as Record<symbol, unknown>;
  assert.equal(g[key], undefined);
  const end = announceWorkspaceState();
  assert.deepEqual(g[key], { v: 1 });
  end();
  assert.equal(key in g, false);
  // A reload: the new bundle's marker survives the old bundle's late cleanup.
  const endOld = announceWorkspaceState(); const endNew = announceWorkspaceState();
  endOld();
  assert.deepEqual(g[key], { v: 1 });
  endNew();
  assert.equal(key in g, false);
});

test("the client sets the marker when it starts and removes it in its cleanup", () => {
  const src = readFileSync(new URL("../index.client.tsx", import.meta.url), "utf8");
  const start = src.indexOf("export default function contribute(");
  const cleanup = src.indexOf("return async () => {", start);
  const set = src.indexOf("announceWorkspaceState()", start);
  assert.ok(set > start && set < cleanup, "announced inside contribute, before the cleanup");
  assert.ok(src.indexOf("endPresence()", cleanup) > cleanup, "removed in the cleanup");
});
