// a-dropped-connection-ends-its-calls: Paseo's client keeps a create open when its socket drops and answers it only
// after its own reconnect, which the worker's has off, or its close. So a dropped connection is closed at once, with
// its calls still open, and a start asks again. The real client against a small server that cuts the socket.
// 2026-12-28, the review of #1562: such a start stayed "creating" for good, and neither Undo nor Cancel took it back.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { sharedDaemon, socketModule, WORKER_CAPABILITIES, type Daemon } from "../server/daemon";
import { DispatchService, DispatchStore } from "../server/dispatch";
import { lastingApi } from "../server/lasting-api";
import { RETRY_MS } from "../shared/dispatch";
import { tempDir, testStore } from "./support/store-temp-dir";
import { until } from "./support/until";

type Args = Record<string, any>;
const load = createRequire(import.meta.url), entry = load.resolve("@getpaseo/client/internal/daemon-client");
const { DaemonClient } = load(entry) as { DaemonClient: new (o: object) => Daemon & { connect(): Promise<void> } };
const { WebSocketServer } = createRequire(entry)("ws") as { WebSocketServer: new (o: object) => Args };
const AT = "2026-12-28T10:00:00.000Z";

/** Paseo as its socket shows it. A key is worked once; `cut`: the socket is dropped at that request, once, the work done. */
async function paseoAt(t: TestContext, cut: string | null) {
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" }); await new Promise(r => wss.on("listening", r));
  const f = { asks: [] as string[], opens: 0, closes: 0, workspaces: new Map<string, Args>(), agents: new Map<string, Args>(), hold: null as Promise<void> | null };
  wss.on("connection", (ws: Args) => {
    f.opens++; ws.on("close", () => { f.closes++; });
    ws.on("message", async (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as Args, q = m.message as Args | undefined, page = { nextCursor: null, prevCursor: null, hasMore: false };
      const say = (type: string, payload: Args) => ws.send(JSON.stringify({ type: "session", message: { type, payload: { requestId: q?.requestId, ...payload } } }));
      if (m.type === "hello") return void ws.send(JSON.stringify({ type: "session", message: { type: "status", payload: { status: "server_info", serverId: "srv_test", hostname: "dev-box", version: "0.22.4", features: { creationLifecycle: true, workspaceMultiplicity: true } } } }));
      if (m.type === "ping") return void ws.send(JSON.stringify({ type: "pong" }));
      if (!q) return;
      f.asks.push(q.type);
      if (q.type === "workspace.create.request") f.workspaces.set(q.workspaceId, { id: q.workspaceId, projectId: "web", projectDisplayName: "acme-web", projectRootPath: "/work/web", workspaceDirectory: "/work/web", projectKind: "git", workspaceKind: "worktree", name: q.title ?? "start", archivingAt: null, status: "done", activityAt: null, diffStat: null, scripts: [], gitRuntime: null, githubRuntime: null });
      if (q.type === "agent.create.request") f.agents.set(q.agentId, { id: q.agentId, provider: "claude", cwd: "/work/web", workspaceId: q.workspaceId, model: null, createdAt: AT, updatedAt: AT, lastUserMessageAt: AT, status: "running", capabilities: { supportsStreaming: true, supportsSessionPersistence: true, supportsDynamicModes: true, supportsMcpServers: true, supportsReasoningStream: true, supportsToolInvocations: true }, currentModeId: null, availableModes: [], pendingPermissions: [], persistence: null, title: "start", labels: {}, words: q.initialPrompt });
      if (q.type === cut) { cut = null; return void ws.terminate(); }
      if (q.type === "workspace.create.request") { await f.hold; say("workspace.create.response", { workspace: f.workspaces.get(q.workspaceId)!, error: null, setupTerminalId: null }); }
      else if (q.type === "agent.create.request") { const { words: _words, ...agent } = f.agents.get(q.agentId)!; say("agent.create.response", { agent, error: null }); }
      else if (q.type === "fetch_workspaces_request") say("fetch_workspaces_response", { entries: [...f.workspaces.values()], pageInfo: page });
      else if (q.type === "fetch_agents_request") say("fetch_agents_response", { subscriptionId: null, entries: [], pageInfo: page });
      else say(q.type.replace(/request$/, "response"), { error: `this test serves no ${q.type}` });
    });
  });
  const open = async () => {
    const c = new DaemonClient({ url: `ws://127.0.0.1:${wss.address().port}/ws`, clientId: "follow-up-worker", clientType: "cli", reconnect: { enabled: false }, connectTimeoutMs: 10_000, suppressSendErrors: true, capabilities: WORKER_CAPABILITIES, webSocketFactory: (u: string, o: object) => new (socketModule(entry)!)(u, o) });
    await c.connect(); opened.push(c); return c;
  }, opened: Daemon[] = [];
  t.after(async () => { for (const c of opened) await c.close(); for (const c of wss.clients) c.terminate(); await new Promise(r => wss.close(r)); });
  return { ...f, f, open };
}
/** Paseo's own API over a client, as server/daemon.ts builds it (tsx has no bare `require`). */
const over = (client: Daemon) => (load("@getpaseo/client") as { createPaseoApi(c: unknown): object }).createPaseoApi(client);

for (const [kind, cut] of [["workspace", "workspace.create.request"], ["agent", "agent.create.request"]] as const)
  test(`the socket drops while the ${kind} is being created: the start waits, then goes on once`, { timeout: 60_000 }, async t => {
    const { f, open } = await paseoAt(t, cut), clock = { now: Date.parse(AT) }, dir = await tempDir(t, "dropped-");
    const paseo = lastingApi(sharedDaemon(open, { log: () => {} }), over);
    const s = new DispatchService({ store: testStore(DispatchStore, dir), linear: { list: async () => ({ status: "ok", issues: [], at: 0, more: false }), get: async () => null, search: async () => ({ status: "ok", issues: [], at: 0, more: false }) },
      projects: async () => [{ id: "web", name: "acme-web", repo: "acme/web", worktree: true, path: "/work/web" }], learned: async () => ({}), existing: async () => null, defaultBase: async () => "main",
      agent: async () => ({ config: { provider: "claude/opus-invented", cwd: "/work/web" }, label: "Claude" }), multiplicity: async () => true, paseo: async () => paseo, now: () => clock.now });
    t.after(() => s.stop());
    await s.dispatch({ source: "Rename the export button", projectId: "web" });
    const record = async () => (await s.records())[0]!;
    await until(async () => (await record()).step === "Waiting for Paseo", "it waits for Paseo instead of hanging", 10_000);
    await s.settle(); // the record says so while the attempt still runs, and a retry then is ignored
    assert.equal((await record()).leftBehind, null);
    clock.now += RETRY_MS.at(-1)! + 1; await s.retryDue(); await s.settle();
    const r = await record();
    assert.equal(r.state, "created", r.error ?? ""); assert.deepEqual([...f.workspaces.keys()], [r.workspaceId]); assert.deepEqual([...f.agents.keys()], [r.agentId]);
    assert.match([...f.agents.values()][0]!.words, /Rename the export button/); assert.equal(f.opens, 2, "the next call opened one connection");
  });

test("a planned replacement of the connection lets its open calls finish", { timeout: 60_000 }, async t => {
  const { f, open } = await paseoAt(t, null), clock = { now: 0 };
  let go = () => {}; f.hold = new Promise(r => { go = r; });
  const paseo = lastingApi(sharedDaemon(open, { maxMs: 1_000, now: () => clock.now, log: () => {} }), over);
  const out = paseo.workspaces.create({ title: "Export button", source: { kind: "directory", path: "/work/web", projectId: "web" }, idempotencyKey: "k-1", workspaceId: "wks_00000000000000a1" });
  await until(() => f.asks.includes("workspace.create.request"), "the create is out", 10_000);
  clock.now = 5_000; await paseo.workspaces.ref("wks_00000000000000a1").refresh();
  assert.deepEqual([f.opens, f.closes], [2, 0], "replaced, and the old one still open for its call");
  go(); assert.equal((await out).id, "wks_00000000000000a1");
  await until(() => f.closes === 1, "then the old one closes", 10_000);
});
