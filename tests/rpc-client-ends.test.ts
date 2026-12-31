// an-rpc-s-client-ends-with-it: Paseo 0.23 gives every RPC a client of its own and closes it when the handler returns, or
// after 30 seconds while it still runs. What an RPC leaves running, and everything that runs on its own, keeps working.
// The real worker (index.server.ts) and Paseo's own API over a stand-in daemon. No hook ever fires here, as right after a
// worker's start: the only clients the worker is handed are the ones that close. Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, copyFile, mkdir, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import ts from "typescript-5";
import { refreshRpc } from "../shared/contracts";
import { OVERSEER_LABEL } from "../shared/overseer";
import type { Question } from "../shared/questions";
import { Governor } from "../server/governor";
import { workspace } from "./fixtures";
import { fakeTelegram } from "./support/fake-telegram";
import { fakeServer, hangingHost, HUNG_TOOLS, type Registered } from "./support/hanging-host";
import { until } from "./support/until";

type Args = Record<string, any>;
const { createPaseoApi } = createRequire(import.meta.url)("@getpaseo/client") as { createPaseoApi(client: unknown): object };
const ENDED = "Caller-scoped context.paseo cannot be used after its handler returned; use the current handler's context.paseo or server.paseo.";

test("work that outlives its RPC keeps a client that lasts", { timeout: 240_000 }, async t => {
  // First: the worker's folder is read as its files load, and the fixture's are the worker's own.
  const host = await hangingHost();
  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n");
  const { heldFixture } = await import("./support/held-plans");
  const f = await heldFixture(t), me = f.parts.assistant, plan = await f.plan({ title: "Refunds column", task: "The small one.", project: "acme/app" });
  const home = (await f.parts.overseer.state()).workspaceId!, card = await f.card("Start on the refunds column?", [{ label: "Yes", approves: [plan.askPlanId!] }, { label: "Leave it" }]);
  await f.parts.store.flush();
  for (const file of ["state.json", "overseer.json"]) await copyFile(join(f.root, file), join(host.directory, file));

  // A finished workspace the archive review found proven, and one at work whose Summary is asked for.
  const { gitFacts, seenNow } = await import("../server/archive-review-digest"), { readFinishGit } = await import("../server/finish-git");
  const at = new Date().toISOString(), long = new Date(Date.now() - 9 * 86_400_000).toISOString(), done = join(host.root, "done"), busy = join(host.root, "busy");
  await mkdir(done); await mkdir(busy);
  const finishGit = await readFinishGit([done], [], Date.now());
  const agents = new Map<string, Args>(), row = (id: string, workspaceId: string, more: Args = {}) => ({ id, workspaceId, provider: "claude", cwd: busy, title: id, labels: {}, status: "idle", createdAt: long, updatedAt: at, lastUserMessageAt: null, archivedAt: null, pendingPermissions: [], ...more });
  agents.set(me, row(me, home, { title: "Assistant", labels: { [OVERSEER_LABEL]: "1" }, activeTurn: null }));
  agents.set("main-done", row("main-done", "w-done", { status: "closed", cwd: done })); agents.set("main-busy", row("main-busy", "w-busy", { status: "running", activeTurn: { id: "t1" } }));
  const wDone = workspace({ id: "w-done", title: "Rounding fix", mainAgentId: "main-done", enable_tracking: true, updatedAt: long, prs: [], finishGit } as never), wBusy = workspace({ id: "w-busy", title: "Refunds page", mainAgentId: "main-busy", enable_tracking: true, prs: [], updatedAt: at });
  const state = JSON.parse(await readFile(join(host.directory, "state.json"), "utf8")) as Args;
  await writeFile(join(host.directory, "state.json"), JSON.stringify({ ...state, workspaces: [...state.workspaces, wDone, wBusy], archive_review: { day: "Mon", hour: 9 } }));
  const seen = await seenNow(wDone, [agents.get("main-done") as never], finishGit, await gitFacts([done]), async () => null);
  await writeFile(join(host.directory, "archive-review.json"), JSON.stringify({ version: 1, armed: { day: "Mon", hour: 9, at }, lastWeek: "9999-12-31", held: {}, leftover: [],
    run: { id: "r-1", by: "now", state: "done", startedAt: at, endedAt: at, reason: null, total: 1, later: 0, closed: false, todo: [], read: 1, failed: 0, error: null, held: null, waited: null },
    rows: [{ workspaceId: "w-done", title: "Rounding fix", verdict: "proven", line: "Merged", evidence: ["It is in"], judged: true, seen, mcp: null, pick: null, outcome: null, suggested: null, mcpHeld: null }] }));

  const tg = await fakeTelegram(); process.env.FOLLOW_UP_TELEGRAM_API = tg.base;
  await mkdir(join(host.directory, "telegram"), { recursive: true });
  for (const [file, value] of Object.entries({
    token: tg.token, "settings.json": { version: 1, redaction: { enable_redaction: true, rules: [] }, reactions: false, questions: false },
    "pairing.json": { version: 1, bot: { id: tg.bot.id, username: tg.bot.username, key: "k" }, paired: [{ userId: 7, chatId: 7, name: "Dana", at: 1 }], code: null },
  })) await writeFile(join(host.directory, "telegram", file), typeof value === "string" ? value : JSON.stringify(value));

  // ---- Paseo: one state behind every connection, the worker's own and each RPC's. ----
  const page = { hasMore: false, nextCursor: null }, calls: { who: "worker" | "rpc"; name: string; args: any[] }[] = [], late: string[] = [];
  const chats = new Map<string, Args[]>([[me, []], ["main-busy", [{ type: "user_message", text: "Build the refunds page", messageId: "b0" }]]]);
  /** When the host first had a message. */
  const came = new Map<Args, string>(), cameAt = (item: Args) => came.get(item) ?? came.set(item, new Date().toISOString()).get(item)!;
  const workspaces = new Map<string, Args>([[home, { name: "Assistant", workspaceDirectory: busy }], ["w-done", { name: "Rounding fix, renamed", workspaceDirectory: done }], ["w-busy", { name: "Refunds page, renamed", workspaceDirectory: busy }]].map(([id, w]) => [id as string, { id, projectId: "p", archivedAt: null, ...w as object }]));
  let hold: Promise<void> | null = null;
  const idOf = (x: unknown) => typeof x === "string" ? x : (x as { agentId: string }).agentId;
  const daemon: Record<string, (...a: any[]) => unknown> = {
    connect: async () => undefined, close: async () => undefined, ensureConnected: () => undefined, getLastServerInfoMessage: () => ({ version: "0.23.0", serverId: "srv", features: {} }),
    fetchWorkspaces: async () => ({ entries: [...workspaces.values()].filter(w => !w.archivedAt), pageInfo: page }), fetchAgents: async () => ({ entries: [...agents.values()].map(agent => ({ agent })), pageInfo: page }),
    fetchAgent: async x => agents.has(idOf(x)) ? { agent: agents.get(idOf(x)) } : null, findWorkspace: async id => workspaces.get(id) ?? null,
    listProjects: async () => ({ projects: [{ projectId: "p", projectDisplayName: "acme/app", projectKind: "git", projectKey: "remote:github.com/acme/app", projectRootPath: busy }], entries: [{ projectId: "p", projectName: "acme/app" }] }),
    createWorkspace: async o => { await hold; const id = o.workspaceId ?? `wks_${workspaces.size}`; workspaces.set(id, { id, projectId: "p", name: o.title, workspaceDirectory: busy, archivedAt: null }); return { workspace: workspaces.get(id), error: null }; },
    createAgent: async o => { const id = o.agentId ?? `agent-${agents.size}`; agents.set(id, row(id, o.workspaceId)); return agents.get(id); },
    archiveWorkspace: async id => { workspaces.get(id)!.archivedAt = new Date().toISOString(); return { archivedAt: workspaces.get(id)!.archivedAt }; },
    sendMessage: async (id, text, o) => { chats.get(id)?.push({ type: "user_message", text, messageId: o?.messageId }); return {}; },
    sendAgentMessage: async (id, text, o) => { chats.get(id)?.push({ type: "user_message", text, messageId: o?.messageId }); return {}; },
    fetchAgentTimeline: async (id, o) => { const rows = (chats.get(id) ?? []).map((item, i) => ({ seqStart: i + 1, seqEnd: i + 1, timestamp: cameAt(item), item })); return { entries: o?.direction === "after" && o.cursor ? rows.filter(r => r.seqStart > o.cursor.seq) : o?.direction === "before" ? [] : rows,
      startCursor: rows.length ? { epoch: "e", seq: 1 } : null, endCursor: rows.length ? { epoch: "e", seq: rows.length } : null, epoch: "e", reset: false, hasOlder: false, hasNewer: false, error: null, gap: false, staleCursor: false }; },
  };
  /** One connection. `open` false: what it is asked for fails as on 0.23, and is noted even if the caller swallows it. */
  const connection = (who: "worker" | "rpc", open: () => boolean) => new Proxy({ connectionState: { status: "connected" } } as Args, { get: (of, key) => key in of ? of[key as string] : key === "then" || typeof key === "symbol" ? undefined
    : (...args: any[]) => {
      if (!open()) { late.push(key); throw new Error(ENDED); }
      if (!daemon[key]) return Promise.reject(new Error(`no ${key} here`));
      calls.push({ who, name: key, args });
      return daemon[key](...args);
    } });
  class DaemonClient { constructor() { return connection("worker", () => true) as never; } }
  const g = globalThis as { require?: NodeJS.Require }, load = g.require!;
  g.require = Object.assign((name: string) => name === "@getpaseo/client/internal/daemon-client" ? { DaemonClient } : load(name), load); t.after(() => { g.require = load; });

  // The machine is busy from the worker's start, so nothing below waits for a pass of its own.
  let held = true; t.mock.method(Governor.prototype, "allowsBackground", () => !held);
  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer();
  const stop = contribute(server as never) as unknown as () => Promise<void>;
  t.after(async () => { await stop(); await tg.close(); await host.close(); });
  /** An RPC as Paseo 0.23 runs it. `timedOut`: its 30 seconds passed at once, and the handler runs on. */
  const call = async <T = Args>(name: string, input: unknown, o: { timedOut?: boolean } = {}) => {
    const rpc = handlers.get(name) as Registered; let open = !o.timedOut;
    try { return await rpc.run(await rpc.input.parseAsync(input), { paseo: createPaseoApi(connection("rpc", () => open)) }) as T; } finally { open = false; }
  };
  const made = () => calls.filter(c => c.name === "createWorkspace").map(c => c.args[0].title as string);
  const started = (title: string) => until(async () => { const id = [...workspaces.values()].find(w => w.name === title)?.id; return !!id && [...agents.values()].some(a => a.workspaceId === id); }, `${title} starts`, 15_000);
  const record = async (id: string) => (await call<{ records: Args[] }>("follow.dispatch-records", {})).records.find(r => r.id === id)!;

  await t.test("a dispatch creates its workspace and agent after the reply, whatever ends meanwhile; Undo archives it", async () => {
    let go = () => {}; hold = new Promise(done => { go = done; });
    const out = await call<{ dispatchId: string }>("follow.dispatch", { source: "Rename the export button", title: "Export button", projectId: "p" });
    await until(() => calls.some(c => c.name === "createWorkspace"), "the create is out", 15_000);
    // Another RPC begins and ends while that one's work is still going.
    await call("follow.overseer-status", {});
    go(); hold = null;
    await started("Export button");
    await until(async () => (await record(out.dispatchId)).state === "created", "its record says so", 15_000);
    await call("follow.dispatch-undo", { dispatchId: out.dispatchId });
    await until(() => !![...workspaces.values()].find(w => w.name === "Export button")!.archivedAt, "Undo archives it", 15_000);
  });
  await t.test("a start waits when Paseo goes away before saying which model: never a guess it would keep", async () => {
    daemon.listProviderModels = async () => { throw new Error("Transport not connected"); };
    const out = await call<{ dispatchId: string }>("follow.dispatch", { source: "Sort the refunds by date", title: "Refund order", projectId: "p" });
    await until(async () => !["creating", "starting"].includes((await record(out.dispatchId)).state) && made().includes("Refund order"), "it is put off", 15_000);
    const r = await record(out.dispatchId), w = [...workspaces.values()].find(x => x.name === "Refund order")!;
    assert.equal(r.state, "queued", r.error); assert.equal(w.archivedAt, null); assert.equal(r.workspaceId, w.id);
    assert.ok(![...agents.values()].some(a => a.workspaceId === w.id), "no agent on a guessed model");
    daemon.listProviderModels = async () => ({ models: [{ id: "opus-invented", isDefault: true }], error: null });
    // Undo: nothing of it is on its way, so its workspace goes too.
    await call("follow.dispatch-undo", { dispatchId: out.dispatchId }); assert.ok(workspaces.get(w.id)!.archivedAt);
  });

  // Before the line's message and the press: the gate reads the newest message in the Assistant's chat.
  await t.test("a plan of the Assistant is confirmed on the confirming call, also past its 30 seconds", async () => {
    const act = (args: Args, o?: { timedOut: boolean }) => call("follow.overseer-act", { agentId: me, tool: "start_workspace", args }, o);
    chats.get(me)!.push({ type: "user_message", text: "Compare the two csv parsers and fix the slower one.", messageId: `msg_${Date.now()}_csvparser` });
    const asked = "compare the two csv parsers";
    const dry = await act({ task: "Compare the two csv parsers", title: "Csv parsers", project: "acme/app", pr: false, asked });
    assert.ok(dry.planId, JSON.stringify(dry.blockers));
    // What it checks today it still checks: the plan runs once.
    assert.equal((await act({ confirm: true, planId: dry.planId, asked }, { timedOut: true })).started, true);
    await assert.rejects(act({ confirm: true, planId: dry.planId, asked }), /expired or was used/);
    await started("Csv parsers");
    assert.equal(made().filter(x => x === "Csv parsers").length, 1);
  });

  await t.test("a message on a line reaches the Assistant", async () => {
    await call("follow.telegram-status", {}); await call("follow.overseer-status", {});
    tg.push({ message: { message_id: 5, date: Math.floor(Date.now() / 1e3), chat: { id: 7, type: "private" }, from: { id: 7, is_bot: false, first_name: "Dana" }, text: "How far is the refunds page?" } as never });
    const sent = calls.length, began = Date.now(), kept = async (f: string): Promise<Args> => { try { return JSON.parse(await readFile(join(host.directory, f), "utf8")); } catch (e) { return { unread: (e as { code?: string }).code ?? "no JSON" }; } };
    // On a red, where the message was: with the poll, on the line, in the queue (why, and its next try) or with the Assistant.
    const where = async () => {
      const inbox = await kept("telegram/inbox.json"), line = await kept("telegram/inbound.json"), queue = await kept("queue.json"), a = agents.get(me)!;
      return JSON.stringify({ polls: tg.calls.filter(c => c.method === "getUpdates").length, open: tg.open(), state: (await call("follow.telegram-status", {})).transport,
        journal: inbox.unread ?? inbox.entries.map((e: Args) => [e.state, e.tries, e.error]), line: line.unread ?? line.chats.map((c: Args) => ({ collecting: c.items.length, handingOver: c.batches?.length ?? 0, for: Date.now() - c.lastAt })), delivered: line.delivered?.length,
        queue: queue.unread ?? queue.items.map((i: Args) => ({ kind: i.kind, state: i.state, attempts: i.attempts, reason: i.reason, nextInMs: i.nextAt && Date.parse(i.nextAt) - Date.now() })), assistant: [a.status, a.activeTurn], sends: calls.slice(sent).filter(c => /send/i.test(c.name)).length, afterMs: Date.now() - began });
    };
    await until(() => chats.get(me)!.some(m => /How far is the refunds page/.test(m.text)), "the Assistant has it", 15_000).catch(async error => { throw new Error(`${(error as Error).message}; the message: ${await where()}`); });
  });

  await t.test("a pressed card starts what it holds", async () => {
    const { asks } = await call<{ asks: Question[] }>("follow.overseer-status", {}), q = asks.find(q => q.id === card)!;
    await call("follow.answer-question", { workspaceId: "assistant", questionId: card, choice: "A", action: "send", starts: q.options[0]!.starts });
    await started("Refunds column");
  });

  await t.test("the archive review archives what was picked", async () => {
    // No pass has run (`review-rereads-before-archive`): the workspace still has the name it was saved with.
    assert.equal((await call("follow.get", { workspaceId: "w-done" })).workspace.title, "Rounding fix");
    await call("follow.archive-review-pick", { review: "r-1", workspaceIds: ["w-done"] });
    await until(async () => (await call("follow.archive-review", {})).review?.rows[0]?.state !== "archiving", "the pick is settled", 15_000);
    assert.ok(workspaces.get("w-done")!.archivedAt, JSON.stringify((await call("follow.archive-review", {})).review));
  });

  await t.test("an agent's Refresh of everything says that it waits and why; once the machine is calm it runs", async () => {
    const refresh = (args: Args) => call("follow.agent-act", { agentId: "main-busy", tool: "refresh", args });
    const waits = await refresh({});
    assert.equal(waits.ok, false); assert.match(waits.waits, /this computer is busy/);
    // A direct caller reads it through the contract; a host from before it answers without it.
    assert.deepEqual([refreshRpc.output.parse(waits), refreshRpc.output.parse({ ok: true })], [waits, { ok: true }]);
    assert.equal((await refresh({ workspaceId: "w-busy" })).ok, true, "one workspace's PRs are read at once");
    held = false;
    assert.deepEqual(await refresh({}), { ok: true });
    await until(async () => (await call("follow.get", { workspaceId: "w-busy" })).workspace.title === "Refunds page, renamed", "the worker has looked at it", 30_000);
  });

  await t.test("a Summary reads its agent's chat after the reply", async () => {
    const before = calls.length;
    await call("follow.workspace-about", { workspaceId: "w-busy", open: true }, { timedOut: true });
    await until(() => calls.slice(before).some(c => c.name === "fetchAgentTimeline" && c.args[0] === "main-busy" && c.args[1].direction === "tail"), "it reads the chat", 15_000);
  });

  assert.deepEqual(late, [], "no ended client was asked for anything");
});

// The class: a handler registered around `handle` is the one way to get hold of an RPC's own client.
test("no RPC handler is given, or keeps, the client Paseo made for its call", () => {
  const file = ts.createSourceFile("index.server.ts", readFileSync(new URL("../index.server.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true), wrong: string[] = [];
  let direct = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.getText() === "server.handle") {
      direct++;
      const said = node.getText(), line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      // `handle` itself hands on the lasting API; Follow-up's own call does its work before it returns.
      const fine = /\{ \.\.\.context, paseo: api \}/.test(said) || said === "server.handle(pluginCallRpc, (_input, { paseo }) => asPlugin.serve(paseo))";
      if (!fine && /paseo/.test(said)) wrong.push(`index.server.ts:${line} ${said.slice(0, 90)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  assert.ok(direct >= 2, "the handlers registered straight with Paseo were found");
  assert.deepEqual(wrong, [], "a handler registered straight with Paseo uses its own client: go through `handle`");
  assert.match(file.text, /const api = lastingApi\(\);/, "`api` is the lasting one, and const");
});
