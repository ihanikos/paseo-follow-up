// a-lost-answer-is-not-a-failure: a start whose create Paseo never answered may be there all the same. It is looked for,
// asked again under its own key and never made twice, its words are kept, and "Nothing was created." is said only when
// Paseo says so. The stand-in runs creates as Paseo's creation service does (tests/support/keyed-paseo.ts). Invented data.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { DispatchService, DispatchStore, type DispatchDeps } from "../server/dispatch";
import { lastingApi } from "../server/lasting-api";
import { RETRY_MS } from "../shared/dispatch";
import { keyedPaseo } from "./support/keyed-paseo";
import { tempDir, testStore } from "./support/store-temp-dir";

const WORDS = "Rename the export button";
const ENDED = "Caller-scoped context.paseo cannot be used after its handler returned; use the current handler's context.paseo or server.paseo.";
const lost = () => Object.assign(new Error("Daemon connection lost"), { code: "DAEMON_CONNECTION_LOST" });

async function setup(t: TestContext, over: Partial<DispatchDeps> = {}) {
  const directory = await tempDir(t, "lost-answer-"), p = keyedPaseo(), clock = { now: Date.parse("2026-12-28T10:00:00.000Z") };
  const deps: DispatchDeps = {
    store: testStore(DispatchStore, directory), linear: { list: async () => ({ status: "ok", issues: [], at: clock.now, more: false }), get: async () => null, search: async () => ({ status: "ok", issues: [], at: clock.now, more: false }) },
    projects: async () => [{ id: "web", name: "acme-web", repo: "acme/web", worktree: true, path: "/work/web" }], learned: async () => ({}), existing: async () => null, defaultBase: async () => "main",
    agent: async () => ({ config: { provider: "claude" }, label: "Claude" }), multiplicity: async () => true, paseo: async () => p.paseo, now: () => clock.now, ...over,
  };
  const make = () => { const s = new DispatchService(deps); t.after(() => s.stop()); return s; };
  const f = { p, service: make(), clock, restart: async () => { f.service.stop(); f.service = make(); await f.service.start(); await f.service.settle(); },
    start: async () => { const { dispatchId } = await f.service.dispatch({ source: WORDS, projectId: "web" }); await f.service.settle(); return dispatchId; },
    /** Its next try, on its own schedule. */
    again: async () => { clock.now += RETRY_MS.at(-1)! + 1; await f.restart(); },
    record: async () => (await f.service.records())[0]!,
    /** One workspace, one agent in it, and its words once. */
    once: async () => { const r = await f.record(); assert.equal(r.state, "created", r.error ?? ""); assert.deepEqual([...p.workspaces.keys()], [r.workspaceId]); assert.deepEqual([...p.agents.keys()], [r.agentId]); assert.match([...p.agents.values()][0]!.prompt, new RegExp(WORDS)); assert.deepEqual(p.sent, []); } };
  return f;
}

for (const kind of ["workspace", "agent"] as const) for (const [name, error] of [["the connection went", lost], ["it timed out", () => new Error("Timed out waiting for Paseo")], ["the client was closed", () => new Error(ENDED)]] as const)
  test(`the ${kind}'s answer is lost (${name}): it waits, then finds what was made`, async t => {
    const f = await setup(t); f.p.next[kind] = { how: "lost", error: error() };
    const id = await f.start(), r = await f.record();
    assert.equal(r.state, "queued"); assert.equal(r.leftBehind, null, "nothing is said to be missing or there");
    await assert.rejects(f.service.cancel(id), /may be there/, "a cancel can't take back what may be made");
    await f.again(); await f.once();
  });

test("the connection was gone before the ask: it is asked once, and can be cancelled until then", async t => {
  // The lasting API's own refusal, before a connection: Paseo never heard of it.
  const down = lastingApi(async () => { throw new Error("connect ECONNREFUSED"); });
  const error = await down.workspaces.create({}).then(() => null, e => e as Error);
  const f = await setup(t); f.p.next.workspace = { how: "before", error: error! };
  const id = await f.start();
  assert.deepEqual(f.p.asks, []); assert.equal((await f.record()).state, "queued");
  await f.again(); await f.once(); assert.deepEqual(f.p.asks, ["workspace", "agent"]);
  await assert.rejects(f.service.cancel(id));
  const g = await setup(t); g.p.next.workspace = { how: "before", error: error! };
  assert.equal((await g.service.cancel(await g.start())).state, "cancelled"); assert.equal(g.p.workspaces.size, 0);
});

test("Paseo refuses it: nothing was created, also when its words say timed out; not when it can't be looked for", async t => {
  const f = await setup(t); f.p.next.workspace = { how: "refused", error: new Error("git fetch timed out") };
  await f.start(); const r = await f.record();
  assert.equal(r.state, "failed"); assert.equal(r.leftBehind, "Nothing was created."); assert.equal(f.p.workspaces.size, 0);
  const g = await setup(t); g.p.next.workspace = { how: "refused", error: new Error("branch exists") }; g.p.blind = true;
  await g.start();
  assert.equal((await g.record()).state, "queued", "Paseo doesn't say whether it is there: not failed yet");
  g.p.blind = false; await g.again();
  assert.equal((await g.record()).leftBehind, "Nothing was created.");
});

test("Paseo itself can't tell what became of it: found, or asked for anew once it says there is none", async t => {
  // Seen on Paseo 0.23.0, stopped while a start was out: its receipt keeps this answer, so the same key never works again.
  for (const kind of ["workspace", "agent"] as const) for (const words of [`${kind}_request_outcome_unknown`, "Agent manager is shutting down"]) {
    const f = await setup(t); f.p.next[kind] = { how: "refused", error: new Error(words) };
    await f.start(); let r = await f.record();
    assert.equal(r.state, "queued", `${kind}, ${words}: ${r.error}`); assert.ok([...f.p.workspaces.values()].every(w => !w.archivedAt));
    await f.again(); await f.once();
    // Again and again: it ends, and says so.
    const g = await setup(t); for (let i = 0; i < 8; i++) { g.p.next[kind] = { how: "refused", error: new Error(words) }; await (i ? g.again() : g.start()); }
    r = await g.record(); assert.equal(r.state, "failed", `${kind}, ${words}`);
  }
  // The key was another start's: never made again.
  const c = await setup(t); c.p.next.workspace = { how: "refused", error: new Error("workspace_request_key_conflict") };
  await c.start(); const conflict = await c.record(); assert.equal(conflict.state, "failed"); assert.match(conflict.leftBehind!, /Check Paseo's sidebar/);
  // The agent is there without its first message: it gets it, once.
  const g = await setup(t); g.p.next.agent = { how: "refused", error: new Error("agent_create_request_outcome_unknown: the daemon restarted") };
  const ref = g.p.paseo.agents.ref; g.p.paseo.agents.ref = id => ({ ...ref(id), refresh: async () => ({ agent: { lastUserMessageAt: null } }) });
  await g.start();
  assert.equal((await g.record()).state, "created"); assert.equal(g.p.sent.length, 1); assert.match(g.p.sent[0]!, new RegExp(WORDS));
});

test("the worker stops in the middle of a create: the next one finishes it, once", async t => {
  for (const kind of ["workspace", "agent"] as const) {
    const f = await setup(t), wait = { reached: () => {} }, reached = new Promise<void>(done => { wait.reached = done; });
    const real = f.p.paseo.workspaces.create, hang = async <T>(work: Promise<T>) => { await work; wait.reached(); return new Promise<T>(() => undefined); };
    // Paseo makes it, and this worker never hears.
    f.p.paseo.workspaces.create = o => kind === "workspace" ? hang(real(o)) : real(o).then(w => ({ ...w, agents: { create: a => hang(w.agents.create(a)) } }));
    void f.service.dispatch({ source: WORDS, projectId: "web" }); await reached;
    f.p.paseo.workspaces.create = real;
    await f.restart(); await f.once();
  }
});

// 2026-12-28, the review of #1562: the worker starts before Paseo listens, and a list that couldn't be read said the
// project was gone, so a start that waited lost its words.
const refused = () => new Error("can't connect to Paseo at ws://127.0.0.1:1/ws: connect ECONNREFUSED");
/** Everything of Paseo refuses the connection while `away` is set: its API as the worker has it, and every read beside it. */
async function awaySetup(t: TestContext) {
  const world = { away: false }, gone = async <T>(work: () => Promise<T>): Promise<T> => { if (world.away) throw refused(); return work(); };
  const p = keyedPaseo(), api = lastingApi(work => gone(() => work({} as never)), () => p.paseo);
  const f = await setup(t, { paseo: async () => api, agent: () => gone(async () => ({ config: { provider: "claude" }, label: "Claude" })),
    projects: () => gone(async () => [{ id: "web", name: "acme-web", repo: "acme/web", worktree: true, path: "/work/web" }]) });
  const only = async () => { const r = await f.record(); assert.equal(r.state, "created", r.error ?? ""); assert.deepEqual([...p.workspaces.keys()], [r.workspaceId]); assert.equal(p.workspaces.get(r.workspaceId!)!.archivedAt, null); assert.deepEqual([...p.agents.keys()], [r.agentId]); assert.match([...p.agents.values()][0]!.prompt, new RegExp(WORDS)); };
  const waits = async () => { const r = await f.record(); assert.equal(r.state, "queued", `${r.error} ${r.leftBehind}`); assert.equal(r.leftBehind, null); };
  return { ...f, p, world, only, waits, restart: () => f.restart(), start: () => f.start(), again: () => f.again(), cancel: (id: string) => f.service.cancel(id) };
}

test("a queued start tried while nothing of Paseo answers keeps its words, and starts once when it is back", async t => {
  const f = await awaySetup(t);
  // Refused before it was recorded as going out, so it waits.
  f.p.next.workspace = { how: "before", error: lost() }; await f.start(); await f.waits();
  f.world.away = true;
  for (let i = 0; i < 3; i++) { await f.again(); await f.waits(); }
  f.world.away = false; await f.again(); await f.only();
});

test("a start cut off in the middle, picked up before Paseo listens: it waits, and goes on once", async t => {
  for (const kind of ["workspace", "agent"] as const) {
    const f = await awaySetup(t), wait = { reached: () => {} }, reached = new Promise<void>(done => { wait.reached = done; });
    const real = f.p.paseo.workspaces.create, ref = f.p.paseo.workspaces.ref, hang = async <T>(work: Promise<T>) => { await work; wait.reached(); return new Promise<T>(() => undefined); };
    if (kind === "workspace") f.p.paseo.workspaces.create = o => hang(real(o));
    else f.p.paseo.workspaces.ref = id => { const w = ref(id); return { ...w, agents: { create: a => hang(w.agents.create(a)) } }; };
    void f.start(); await reached;
    Object.assign(f.p.paseo.workspaces, { create: real, ref }); f.world.away = true;
    await f.restart(); await f.waits(); await f.again(); await f.waits();
    f.world.away = false; await f.again(); await f.only();
  }
});

test("a list of projects that was read can say the project is gone; one that failed can't", async t => {
  let failing = false, gone = false;
  const h = await setup(t, { projects: async () => { if (failing) throw new Error("Incomplete workspace observation"); return gone ? [] : [{ id: "web", name: "acme-web", repo: "acme/web", worktree: true, path: "/work/web" }]; } });
  h.p.next.workspace = { how: "before", error: lost() }; await h.start();
  failing = true; await h.again(); assert.equal((await h.record()).state, "queued", "whatever the failure's words");
  failing = false; gone = true; await h.again(); const r = await h.record();
  assert.equal(r.state, "failed"); assert.match(r.error!, /isn't in Paseo any more/); assert.match(r.leftBehind!, /Check Paseo.s sidebar/, "its ask went unanswered, so it may be there");
});

test("Paseo goes away between the workspace and its agent: the workspace stays, the words wait, and it can be cancelled", async t => {
  for (const cancels of [false, true]) {
    const away = { now: true }, f = await setup(t, { agent: async (_action, starting) => { if (away.now && starting) throw refused(); return { config: { provider: "claude" }, label: "Claude" }; } });
    const id = await f.start(), r = await f.record();
    assert.equal(r.state, "queued", `${r.error} ${r.leftBehind}`); assert.equal(f.p.workspaces.size, 1); assert.equal(f.p.workspaces.get(r.workspaceId!)!.archivedAt, null);
    away.now = false;
    if (cancels) { assert.equal((await f.service.cancel(id)).state, "cancelled"); assert.ok(f.p.workspaces.get(r.workspaceId!)!.archivedAt, "its workspace goes too"); assert.equal(f.p.agents.size, 0); }
    else { await f.again(); await f.once(); }
  }
});

test("the agent is there without its words and the send isn't answered: nothing is archived, and it gets them once", async t => {
  const f = await setup(t); f.p.next.agent = { how: "refused", error: new Error("agent_create_request_outcome_unknown: the daemon restarted") };
  const ref = f.p.paseo.agents.ref; let fails = true;
  f.p.paseo.agents.ref = id => ({ ...ref(id), refresh: async () => ({ agent: { lastUserMessageAt: null } }), send: async (...a) => { if (fails) throw lost(); await ref(id).send(...a); } });
  const id = await f.start(); let r = await f.record();
  assert.equal(r.state, "queued", `${r.error} ${r.leftBehind}`); assert.equal([...f.p.workspaces.values()][0]!.archivedAt, null);
  await assert.rejects(f.service.cancel(id), /may be there/);
  fails = false; await f.again(); r = await f.record();
  assert.equal(r.state, "created"); assert.equal(f.p.sent.length, 1); assert.match(f.p.sent[0]!, new RegExp(WORDS)); assert.equal([...f.p.workspaces.values()][0]!.archivedAt, null);
});

test("a cancel is out when its retry comes due: no agent starts in the workspace being archived", async t => {
  const f = await setup(t, { agent: async (_action, starting) => { if (starting && down) throw refused(); return { config: { provider: "claude" }, label: "Claude" }; } }); let down = true;
  const id = await f.start(); assert.equal((await f.record()).state, "queued"); down = false;
  const real = f.p.paseo.workspaces.archive; let go = () => {}, asked = () => {}, archives = 0; const open = new Promise<void>(r => { go = r; }), out = new Promise<void>(r => { asked = r; });
  f.p.paseo.workspaces.archive = async w => { archives++; asked(); await open; return real(w); };
  const cancelled = f.service.cancel(id); await out;
  f.clock.now += RETRY_MS.at(-1)! + 1; await f.service.retryDue();
  const second = f.service.cancel(id);
  go(); assert.deepEqual([(await cancelled).state, (await second).state, archives], ["cancelled", "cancelled", 1], "a second press is the same cancel"); await f.service.settle();
  assert.equal((await f.record()).state, "cancelled"); assert.equal(f.p.agents.size, 0); assert.ok([...f.p.workspaces.values()].every(w => w.archivedAt));
});
