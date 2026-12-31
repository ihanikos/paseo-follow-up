import { testStore, tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { DiscoveredWorkspace } from "../server/discovery";
import { Engine, OBSERVE_FULL_MS, type Gateway } from "../server/engine";
import { ListCache } from "../server/list-cache";
import { compactHeap } from "../server/memory";
import { workspaceSchema } from "../shared/model";
import { ACTIVE_SCOPE_MIGRATION } from "../shared/settings";
import { Store } from "../server/store";
import { clock, pr, workspace } from "./fixtures";

/**
 * the-saved-state-is-not-kept. The store tells the state state.json holds by identity, and kept that whole state for it.
 * A tick that only refreshed read timestamps isn't written for minutes, so until then the worker held two full states:
 * 2.8 MB at 140 workspaces (2026-12-24). Beside it, what that identity is for: when and what is written stays the same.
 */
const IDS = ["a", "b", "c"];
async function saved(t: TestContext) {
  const dir = await tempDir(t, "follow-one-state-");
  const store = testStore(Store, dir, 20, 60_000); store.log = () => undefined; store.retryMs = () => 10;
  await store.mutate(s => { s.workspaces.push(...IDS.map(id => workspace({ id, prs: [pr()] }))); });
  await store.flush();
  return { store, path: join(dir, "state.json"), writes: store.writes };
}
/** A tick that found nothing new: every workspace's read time moves, nothing else. */
const refresh = (store: Store, at = "2026-01-01T10:05:00Z") => store.mutate(s => { for (const w of s.workspaces) w.prs[0].snapshot!.observedAt = at; });
/** Weak references only, made in a call of their own, so nothing here keeps the state. */
const weakly = async (store: Store) => { const s = await store.snapshot(); return [s, ...s.workspaces].map(o => new WeakRef<object>(o)); };
const collected = (refs: WeakRef<object>[]) => until(() => { compactHeap(); return refs.every(r => !r.deref()); }, "the state before the refresh is collected");

test("after a refresh of every workspace the state before it is let go, though nothing is written yet", async t => {
  const { store, path, writes } = await saved(t);
  const before = await weakly(store);
  await refresh(store);
  await collected(before);
  assert.equal(store.writes, writes, "the read times are still waiting to be written");
  await store.close(1000);
  assert.match(await readFile(path, "utf8"), /2026-01-01T10:05:00Z/, "and closing writes them");
});

test("an unchanged state is neither validated nor written again", async t => {
  const { store, writes } = await saved(t);
  const validate = t.mock.method(store as unknown as { validate(state: unknown): unknown }, "validate");
  compactHeap(); await store.flush(); await store.flush();
  assert.deepEqual([validate.mock.callCount(), store.writes], [0, writes]);
});

test("a write that failed is tried again, also once the state before it is gone", async t => {
  const { store, path, writes } = await saved(t);
  await unlink(path); await mkdir(path); // nothing can be renamed over a folder
  const before = await weakly(store);
  await store.mutate(s => { for (const w of s.workspaces) w.goal = "Changed for real"; });
  await until(() => store.attempts >= 2, "the write fails, and its retry");
  await collected(before);
  assert.equal(store.writes, writes);
  await rmdir(path);
  await until(() => store.writes === writes + 1, "written once it can be");
  assert.equal((JSON.parse(await readFile(path, "utf8")) as { workspaces: { goal: string }[] }).workspaces.filter(w => w.goal === "Changed for real").length, IDS.length);
  await until(() => store.attempts === 0, "and the trouble is over");
});

test("only a changed workspace is validated again, at its commit and never at the save", async t => {
  const { store, writes } = await saved(t);
  await refresh(store); compactHeap();
  const parse = t.mock.method(workspaceSchema, "parse");
  await store.mutateWorkspace("b", w => { w.goal = "Changed for real"; });
  await store.flush();
  assert.deepEqual([parse.mock.calls.map(c => (c.arguments[0] as { id: string }).id), store.writes], [["b"], writes + 1]);
});

/**
 * Who else tells the state by identity: the engine's last discovery and the list. A full pass moves every workspace's
 * read times after discovery ran, so each kept the whole state before it until its own next turn: up to three states at
 * rest, about 3 MB each at 140 workspaces (2026-12-30).
 */
async function passes(t: TestContext) {
  const { store } = await saved(t);
  await store.mutate(s => { s.migrations = [ACTIVE_SCOPE_MIGRATION]; });
  const at = { now: clock, rows: [] as DiscoveredWorkspace[] };
  const gateway: Gateway = { prepareRecovery: async () => ({ agentId: "r", contextPath: "/r.json" }), send: async () => {}, label: async () => {}, discover: async () => at.rows,
    observe: async () => ({ busy: false, reason: null, archived: false, mainLoaded: true, mainRecent: true }) };
  const github = { observe: async (prs: { key: string; snapshot: object; error: string | null }[]) => new Map(prs.map(p => [p.key, { snapshot: { ...p.snapshot, observedAt: new Date(at.now).toISOString() }, error: p.error }])) };
  const engine = new Engine(store, github as never, gateway, () => at.now);
  await engine.tick(); at.now += 15_000; await engine.tick();
  /** A full pass, and the state before it collected. */
  const pass = async () => { const before = await weakly(store); at.now += OBSERVE_FULL_MS + 1_000; await engine.tick(); await collected(before); };
  return { store, engine, at, pass };
}
test("a full pass lets the state before it go, though discovery ran on it", async t => {
  const { store, at, pass } = await passes(t);
  await pass();
  assert.equal((await store.snapshot()).workspaces[0]!.prs[0]!.snapshot!.observedAt, new Date(at.now).toISOString(), "the pass moved the read times");
});

test("with that state gone discovery is applied again, once, and never taken for unchanged", async t => {
  const { store, engine, at, pass } = await passes(t);
  // A counter, not a mock: a mock keeps each call's work, and that holds the state discovery ran on.
  let writes = 0; const mutate = store.mutate.bind(store);
  store.mutate = (work => { writes++; return mutate(work); }) as typeof store.mutate;
  await pass(); writes = 0;
  at.now += 15_000; await engine.tick();
  assert.equal(writes, 1, "the same rows, applied again to the new state");
  compactHeap(); at.now += 15_000; await engine.tick();
  assert.equal(writes, 1, "the state is the store's own now, so a clean-up can't take it: nothing to do");
  await pass(); at.rows = [{ id: "a", title: "A new name", mainAgentId: "main-agent", messageAt: null }]; at.now += 15_000; await engine.tick();
  assert.equal((await store.snapshot()).workspaces.find(w => w.id === "a")!.title, "A new name", "and a row that did change counts");
});

test("the list lets the state it was made from go, and still knows an unchanged workspace again", async t => {
  const { store } = await saved(t), list = new ListCache();
  const first = list.answer(await store.snapshot()), before = await weakly(store);
  await refresh(store);
  await collected(before);
  const stringify = t.mock.method(JSON, "stringify"), listed = () => stringify.mock.calls.filter(c => IDS.includes((c.arguments[0] as { id?: string } | null)?.id ?? "")).length;
  assert.deepEqual(list.answer(await store.snapshot(), first.revision).workspaces, [], "read times alone are no change");
  assert.equal(listed(), IDS.length);
  compactHeap();
  await store.mutateWorkspace("b", w => { w.goal = "Changed for real"; });
  const state = await store.snapshot(); stringify.mock.resetCalls();
  assert.deepEqual(list.answer(state, first.revision).workspaces.map(w => w.id), ["b"]);
  assert.equal(listed(), 1, "the other two are the same objects, so they aren't serialised again");
});

test("with that state gone the list is whole, and a change since shows", async t => {
  const { store } = await saved(t), list = new ListCache();
  const first = list.answer(await store.snapshot()); let before = await weakly(store);
  await refresh(store); await collected(before);
  const full = list.answer(await store.snapshot());
  assert.deepEqual([full.full, full.workspaces.map(w => w.id), full.removed], [true, IDS, []]);
  before = await weakly(store);
  await refresh(store, "2026-01-01T10:06:00Z"); await store.mutate(s => { s.workspaces[2]!.goal = "Changed for real"; s.workspaces.splice(0, 1); });
  await collected(before);
  const diff = list.answer(await store.snapshot(), first.revision);
  assert.deepEqual([diff.full, diff.workspaces.map(w => w.id), diff.removed], [false, ["c"], ["a"]]);
});
