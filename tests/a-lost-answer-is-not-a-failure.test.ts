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

test("Paseo itself can't tell what became of it: found, or said to be checked, never made again", async t => {
  const unsure = new Error("workspace_create_request_outcome_unknown: the daemon restarted");
  const f = await setup(t); f.p.next.workspace = { how: "refused", error: unsure };
  await f.start(); const r = await f.record();
  assert.equal(r.state, "failed"); assert.match(r.leftBehind!, /Check Paseo's sidebar/);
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
