// a-new-card-is-in-the-chat: the worker makes a new card after a press came to nothing, and the turn that hears of it ends
// with that card as its ask. The developer is told of it once: a chat line gets it as it is made, never again at the
// turn's end. The real worker (index.server.ts) over a stand-in Paseo and a local Telegram. Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OVERSEER_LABEL } from "../shared/overseer";
import type { Question } from "../shared/questions";
import { fakeTelegram } from "./support/fake-telegram";
import { fakeServer, hangingHost, HUNG_TOOLS, type Registered } from "./support/hanging-host";
import { until } from "./support/until";

type Handler = (event: object, context: object) => Promise<void>;

test("one new card is told once: on the line as it is made, and in the chat at the turn's end", { timeout: 120_000 }, async t => {
  // First: the worker's folder is read as its files load, and the fixture's are the worker's own.
  const host = await hangingHost();
  const { heldFixture } = await import("./support/held-plans");
  const f = await heldFixture(t), me = f.parts.assistant, plan = await f.plan({ title: "Refunds column", task: "The small one.", project: "acme/app" });
  const id = await f.card("Start on the refunds column?", [{ label: "Yes", approves: [plan.askPlanId!] }, { label: "Leave it" }]);
  await f.parts.store.flush();
  for (const file of ["state.json", "overseer.json"]) await copyFile(join(f.root, file), join(host.directory, file));

  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n");
  const tg = await fakeTelegram(); process.env.FOLLOW_UP_TELEGRAM_API = tg.base;
  await mkdir(join(host.directory, "telegram"), { recursive: true });
  // The developer wrote there a moment ago, and every question goes there.
  for (const [file, value] of Object.entries({
    token: tg.token, "settings.json": { version: 1, redaction: { enable_redaction: true, rules: [] }, reactions: false, questions: true },
    "pairing.json": { version: 1, bot: { id: tg.bot.id, username: tg.bot.username, key: "k" }, paired: [{ userId: 7, chatId: 7, name: "Dana", at: 1 }], code: null },
    "inbound.json": { version: 1, chats: [{ chatId: 7, name: "Dana", items: [], to: null, lastAt: Date.now() }], seen: [], delivered: [], posts: [], sent: [] },
  })) await writeFile(join(host.directory, "telegram", file), typeof value === "string" ? value : JSON.stringify(value));

  const page = { hasMore: false, nextCursor: null }, chat: { seqStart: number; seqEnd: number; item: object }[] = [], sent: string[] = [];
  const say = (item: object) => { const seq = chat.length + 1; chat.push({ seqStart: seq, seqEnd: seq, item }); };
  const agent = { id: me, workspaceId: "wa", provider: "claude", cwd: host.root, title: "Assistant", labels: { [OVERSEER_LABEL]: "1" }, status: "idle", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), archivedAt: null, pendingPermissions: [] };
  const daemon: Record<string, unknown> = {
    connectionState: { status: "connected" }, async connect() {}, async close() {}, getLastServerInfoMessage: () => ({ version: "0.22.4", features: {} }),
    fetchWorkspaces: async () => ({ entries: [{ id: "wa", name: "Assistant", projectId: "p" }], pageInfo: page }), fetchAgents: async () => ({ entries: [{ agent }], pageInfo: page }),
    fetchAgent: async (agentId: string) => agentId === me ? { agent } : null, listProjects: async () => ({ projects: [] }),
    fetchAgentTimeline: async (_id: string, o: { direction?: string; cursor?: { seq: number } }) => ({ entries: o.direction === "after" && o.cursor ? chat.filter(r => r.seqStart > o.cursor!.seq) : o.direction === "before" ? [] : [...chat],
      startCursor: chat.length ? { epoch: "e", seq: 1 } : null, endCursor: chat.length ? { epoch: "e", seq: chat.length } : null, epoch: "e", reset: false, hasOlder: false, hasNewer: false, error: null, gap: false, staleCursor: false }),
    sendMessage: async (_to: string, text: string) => { sent.push(text); return {}; },
  };
  class DaemonClient { constructor() { return new Proxy(daemon, { get: (of, key) => key === "then" || typeof key === "symbol" ? undefined : key in of ? of[key] : () => Promise.reject(new Error(`no ${key} here`)) }) as never; } }
  const g = globalThis as { require?: NodeJS.Require }, load = g.require!;
  g.require = Object.assign((name: string) => name === "@getpaseo/client/internal/daemon-client" ? { DaemonClient } : name === "@getpaseo/client" ? { createPaseoApi: () => paseo } : load(name), load); t.after(() => { g.require = load; });
  // Paseo's API, the worker's own as a handler's: it lists no project, so the start on the card can't be made any more.
  const paseo = { workspaces: { ref: () => ({ refresh: async () => null }) }, projects: { list: async () => ({ entries: [] }) },
    agents: { ref: () => ({ refresh: async () => ({ agent }), send: async (text: string) => { sent.push(text); }, timeline: { refetch: async () => ({ entries: [...chat] }) } }) } };

  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer(), on = new Map<string, Handler[]>();
  (server as { on: unknown }).on = (name: string, handler: Handler) => { on.set(name, [...on.get(name) ?? [], handler]); return () => undefined; };
  const stop = contribute(server as never) as unknown as () => Promise<void>;
  t.after(async () => { await stop(); await tg.close(); await host.close(); });
  const call = async <T>(name: string, input: unknown) => { const rpc = handlers.get(name) as Registered; return await rpc.run(await rpc.input.parseAsync(input), { paseo }) as T; };
  const tell = async (name: string, event: object) => { for (const handler of on.get(name) ?? []) await handler(structuredClone(event), { paseo, signal: new AbortController().signal }).catch(() => undefined); };
  const asks = async () => (await call<{ asks: Question[] }>("follow.overseer-status", {})).asks;

  // The turn that asked it: the worker knows Paseo from its first event.
  await tell("agent.turn_started", { agent, turnId: "t0" });
  say({ type: "user_message", text: "Anything for me?", messageId: "m0" }); say({ type: "assistant_message", text: "One question." });
  await tell("agent.turn_ended", { agent, turnId: "t0", outcome: { kind: "completed" } });

  const shown = (await asks()).find(q => q.id === id)!;
  await call("follow.answer-question", { workspaceId: "assistant", questionId: id, choice: "A", action: "send", starts: shown.options[0]!.starts });
  await until(async () => (await asks()).some(q => q.id !== id), "the worker makes a new card", 30_000);
  const card = (await asks()).find(q => q.id !== id)!;
  const told = () => tg.sent.filter(m => /didn't start/.test(m.text));
  await until(() => told().length > 0, "it goes to the line", 30_000);
  await until(() => sent.some(text => text.includes(card.id)), "the Assistant is told", 30_000);

  // The turn that message starts, and its end.
  await tell("agent.turn_started", { agent, turnId: "t1" });
  say({ type: "user_message", text: sent.find(text => text.includes(card.id)), messageId: "m1" }); say({ type: "assistant_message", text: "That didn't start. There is a new card about it." });
  await tell("agent.turn_ended", { agent, turnId: "t1", outcome: { kind: "completed" } });
  const row = () => call<{ overseer: { brief: { questionIds: string[] } | null } | null; rows: { agentId: string }[] }>("follow.inbox-list", {});
  await until(async () => (await row()).overseer?.brief?.questionIds.includes(card.id) ?? false, "the chat has the card", 30_000);
  assert.deepEqual((await row()).rows.map(r => r.agentId), [], "and no row of its own in Needs you");
  assert.deepEqual((await asks()).map(q => q.id), [card.id], "one card");

  // The Assistant's next question goes to the same line after it, so nothing about the card was still on its way.
  await call("follow.needs-you", { agentId: me, kind: "decision", ask: "Which colour for the footer?", decisions: [{ question: "Which colour for the footer?", recommend: 0, options: [{ label: "Grey" }, { label: "Blue" }] }] });
  await until(() => tg.sent.some(m => /colour for the footer/.test(m.text)), "the next question goes out", 30_000);
  assert.equal(told().length, 1, "told once on the line");
  assert.equal(sent.filter(text => text.includes(card.id)).length, 1, "and the Assistant heard of it once");
});
