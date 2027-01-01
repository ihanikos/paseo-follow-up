import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import type { Inbox as InboxType } from "../server/inbox";
import type { HowTo as HowToType } from "../server/how-to";
import type { StoppedPrompts as StoppedPromptsType } from "../server/stopped-prompts";
import type { TaskUpdates as TaskUpdatesType } from "../server/task-updates";
import { fakeServer, hangingHost, HUNG_TOOLS, type Registered } from "./support/hanging-host";
import { until } from "./support/until";

/**
 * a-turn-start-is-recorded-before-anything-is-awaited. Paseo runs one event's handlers one after another, each awaited,
 * but a turn's start and its end apart, so the end of a short turn overtakes a start handler that waits behind a slow one.
 * 2026-12-24: a first turn's end was handled before the start that marked its agent busy, and its turn-end check waited
 * over a minute, then was dropped. The real worker runs here, on a stand-in daemon connection, and Paseo's order is kept.
 */
type Handler = (event: unknown, context: { paseo: unknown; signal: AbortSignal }) => Promise<void>;
type Row = { item: Record<string, unknown>; seqStart: number; seqEnd: number; turnId: string; timestamp: string };

async function worker(t: test.TestContext) {
  const host = await hangingHost(); t.after(() => host.close());
  for (const tool of HUNG_TOOLS) { await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n"); await chmod(join(host.root, "bin", tool), 0o755); }
  const page = { hasMore: false, nextCursor: null };
  const rows = new Map<string, Row[]>(); const sent: { to: string; text: string }[] = []; const ids: string[] = [];
  const agent = (id: string) => ({ id, workspaceId: `ws-${id}`, provider: "acme-acp", title: "Example", labels: {}, status: "idle", createdAt: "2026-01-05T00:00:00Z", archivedAt: null, lastUserMessageAt: null, pendingPermissions: [], cwd: host.root });
  const paseo: Record<string, unknown> = {
    connectionState: { status: "connected" }, async connect() {}, async close() {}, getLastServerInfoMessage: () => ({ version: "0.22.4", features: {} }),
    fetchWorkspaces: async () => ({ entries: ids.map(id => ({ id: `ws-${id}`, name: `Work ${id}`, projectId: "project-1" })), pageInfo: page }),
    fetchAgents: async () => ({ entries: ids.map(id => ({ agent: agent(id) })), pageInfo: page }),
    fetchAgent: async (id: string) => ids.includes(id) ? { agent: agent(id) } : null,
    listProjects: async () => ({ projects: [{ projectId: "project-1", projectKey: "acme", projectDisplayName: "Acme", projectRootPath: host.root, projectKind: "directory" }] }),
    fetchAgentTimeline: async (id: string, o: { direction?: string; cursor?: { seq: number } }) => {
      const all = rows.get(id) ?? []; const entries = o.direction === "after" && o.cursor ? all.filter(r => r.seqStart > o.cursor!.seq) : o.direction === "before" ? [] : all;
      return { entries, startCursor: all[0] ? { epoch: "e", seq: all[0].seqStart } : null, endCursor: all.length ? { epoch: "e", seq: all.at(-1)!.seqEnd } : null, epoch: "e", reset: false, hasOlder: false, hasNewer: false, error: null, gap: false, staleCursor: false };
    },
    sendMessage: async (to: string, text: string) => { sent.push({ to, text }); },
  };
  class DaemonClient { constructor() { return new Proxy(paseo, { get: (of, key) => key === "then" || typeof key === "symbol" ? undefined : key in of ? of[key] : () => Promise.reject(new Error(`no ${key} here`)) }) as never; } }
  const g = globalThis as { require?: NodeJS.Require }; const requires = g.require!;
  g.require = Object.assign((id: string) => id === "@getpaseo/client/internal/daemon-client" ? { DaemonClient } : requires(id), requires);
  t.after(() => { g.require = requires; });
  // Only now: the server reads its data folder's place at import.
  const { default: contribute } = await import("../index.server"); const { Store } = await import("../server/store");
  const store = Store.prototype as unknown as { load(): Promise<unknown>; lock(o?: object): Promise<unknown> };
  // The previous worker still holds the lock (invariant 37), until `unlock`.
  const holder = spawn(process.execPath, [join(import.meta.dirname, "fixtures/plugin-process.mjs"), join(host.directory, "worker.lock"), "120000"], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => { if (holder.exitCode === null) holder.kill("SIGKILL"); });
  await once(holder.stdout!, "data");
  let owned = false, readEarly = 0; const load = store.load, lock = store.lock;
  t.mock.method(store, "load", function (this: unknown) { if (!owned) readEarly++; return load.call(this); });
  t.mock.method(store, "lock", async function (this: unknown, o?: object) { const release = await lock.call(this, o); owned = true; return release; });
  const { HowTo } = await import("../server/how-to"); const { StoppedPrompts } = await import("../server/stopped-prompts");
  const { server, handlers } = fakeServer(); const on = new Map<string, Handler[]>();
  (server as { on: unknown }).on = (name: string, handler: Handler) => { on.set(name, [...on.get(name) ?? [], handler]); return () => undefined; };
  const stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const call = async (name: string, input: unknown) => { const rpc = handlers.get(name) as Registered; return rpc.run(await rpc.input.parseAsync(input), { paseo: {} }); };
  /** One event as Paseo tells it: its handlers in order, each awaited, apart from any other event's. */
  const tell = async (name: string, event: object) => { for (const handler of on.get(name) ?? []) await handler(structuredClone(event), { paseo: {}, signal: new AbortController().signal }).catch(() => undefined); };
  // The first start handler that waits (it reads the agents) is held for one agent: what comes after it runs late.
  let held = ""; let release = () => {}; let gate = Promise.resolve();
  const real = HowTo.prototype.turnStarted;
  t.mock.method(HowTo.prototype, "turnStarted", async function (this: HowToType, id: string) { if (id === held) await gate; return real.call(this, id); });
  // The end's own bookkeeping (the agent is no longer busy) is done just before this call.
  let noted = () => {}; let endNoted = Promise.resolve();
  const settle = StoppedPrompts.prototype.turnEnded;
  t.mock.method(StoppedPrompts.prototype, "turnEnded", function (this: StoppedPromptsType, ...args: Parameters<typeof settle>) { if (args[0] === held) noted(); return settle.apply(this, args); });
  // Which agents' task updates heard of a turn's start (a stopped turn's update is told again unless a new turn took it).
  const { TaskUpdates } = await import("../server/task-updates"); const updatesHeard: string[] = []; const heard = TaskUpdates.prototype.turnStarted;
  t.mock.method(TaskUpdates.prototype, "turnStarted", function (this: TaskUpdatesType, ...args: Parameters<typeof heard>) { updatesHeard.push(args[0]); return heard.apply(this, args); });
  // The order the worker tells the inbox in, and what the inbox keeps of an agent.
  const { Inbox } = await import("../server/inbox"); const told: string[] = [], inHand: Promise<void>[] = []; let inbox: InboxType | undefined;
  for (const name of ["turnStarted", "turnEnded"] as const) { const of = Inbox.prototype[name] as (...args: unknown[]) => Promise<void>; t.mock.method(Inbox.prototype, name, function (this: InboxType, ...args: unknown[]) { inbox = this; told.push(`${name} ${args.at(-1)}`); const work = of.apply(this, args); inHand.push(work); return work; }); }
  const directory = host.directory; await mkdir(join(directory, "hook-state"), { recursive: true });
  return {
    waiting: () => until(async () => /Waiting/.test((await Promise.race([call("follow.list", {}), new Promise<null>(r => setTimeout(() => r(null), 100))]) as { error?: string } | null)?.error ?? ""), "the worker waits for the lock", 60_000),
    readEarly: () => readEarly,
    updatesHeard: (id: string) => updatesHeard.filter(x => x === id).length,
    unlock: async () => { const gone = once(holder, "exit"); holder.kill("SIGKILL"); await gone; await until(() => owned, "the worker has the lock", 20_000); },
    said: (id: string) => sent.filter(s => s.to === id).map(s => s.text),
    checks: (id: string) => sent.filter(s => s.to === id && s.text.startsWith("Follow-up turn-end check:")).length,
    async follow(id: string) { ids.push(id); await until(async () => { try { await call("follow.activate", { workspaceId: `ws-${id}` }); return true; } catch { return false; } }, `${id} is followed`, 20_000); },
    /** A turn that changes a file and ends while its start is still held; `during` runs before the end. */
    async shortTurn(id: string, during?: () => Promise<void>) {
      held = id; gate = new Promise<void>(resolve => { release = resolve; }); endNoted = new Promise<void>(resolve => { noted = resolve; });
      const it = agent(id), turnId = `turn-${id}`, at = new Date().toISOString();
      const row = (seq: number, item: Record<string, unknown>): Row => ({ item, seqStart: seq, seqEnd: seq, turnId, timestamp: at });
      rows.set(id, [row(1, { type: "user_message", text: "Fix the example." }), row(2, { type: "tool_call", name: "Edit", callId: "c1", status: "completed", detail: { type: "edit", filePath: "/fixture/a.ts" } })]);
      const start = tell("agent.turn_started", { agent: it, turnId });
      await during?.();
      const end = tell("agent.turn_ended", { agent: it, turnId, outcome: { kind: "completed" } });
      return { end, noted: endNoted, start: async () => { release(); await start; } };
    },
    /** Two turns, the second told right after the first's end. Only the second is the developer's, and both end with a declared Done. */
    async followedByTheirs(id: string) {
      const it = agent(id), at = new Date().toISOString(), outcome = { kind: "completed" }; held = "";
      const item = (seq: number, turnId: string, item: Record<string, unknown>): Row => ({ item, seqStart: seq, seqEnd: seq, turnId, timestamp: at });
      const says = (turnId: string) => writeFile(join(directory, "hook-state", `needs-you-${id}.json`), JSON.stringify({ workspaceId: `ws-${id}`, at: Date.now(), turnId, call: { kind: "done", ask: "Nothing needed." } }));
      const shown = async () => { await Promise.all(inHand); return (await inbox!.store.snapshot()).entries[id]?.needs?.reasons.map(r => r.reason) ?? []; };
      rows.set(id, [item(1, "a1", { type: "assistant_message", text: "Done." })]);
      await tell("agent.turn_started", { agent: it, turnId: "a1" }); await shown(); await says("a1"); told.length = 0;
      const end = tell("agent.turn_ended", { agent: it, turnId: "a1", outcome });
      rows.get(id)!.push(item(2, "a2", { type: "user_message", text: "Is the build done?" }));
      await Promise.all([end, tell("agent.turn_started", { agent: it, turnId: "a2" })]);
      const before = await shown(); await says("a2"); rows.get(id)!.push(item(3, "a2", { type: "assistant_message", text: "Yes." }));
      await tell("agent.turn_ended", { agent: it, turnId: "a2", outcome });
      return { order: told.slice(0, 2), before, after: await shown() };
    },
    /** The agent synced its workspace and said what it needs, as its tools record it. */
    async synced(id: string) { for (const kind of ["sync", "needs-you"]) await writeFile(join(directory, "hook-state", `${kind}-${id}.json`), JSON.stringify({ workspaceId: `ws-${id}`, at: Date.now() })); },
  };
}

test("a turn whose end overtakes a slow start handler is checked like any other", { timeout: 120_000 }, async t => {
  const w = await worker(t);
  await w.waiting();
  await t.test("a turn that starts and ends while the previous worker holds the lock: the state isn't read yet", async () => {
    const turn = await w.shortTurn("early"); void turn.start();
    await w.waiting(); // the worker answered a call after both were told; a read at the start or end would have begun
    assert.equal(w.readEarly(), 0);
    await w.unlock(); await turn.end;
  });
  for (const id of ["before", "after", "synced", "later", "next"]) await w.follow(id);

  await t.test("its start handled just after its end: the check goes out", async () => {
    const turn = await w.shortTurn("before", async () => assert.equal(w.updatesHeard("before"), 1, "the task updates know of the start while a later handler still waits")); await turn.noted; await turn.start(); await turn.end;
    await until(() => w.checks("before") > 0, "the check of that turn is sent", 10_000);
  });
  await t.test("its start handled after the check was queued: it isn't taken for a newer turn's, so the check isn't dropped", async () => {
    const turn = await w.shortTurn("after"); await turn.end; await turn.start();
    await until(() => w.checks("after") > 0, "the check of that turn is sent", 10_000);
  });
  await t.test("it synced: no reminder", async () => {
    const turn = await w.shortTurn("synced", () => w.synced("synced")); await turn.noted; await turn.start(); await turn.end;
    // A later turn's check on another agent went through the same queue, so this one's would have been sent by then.
    const later = await w.shortTurn("later"); await later.start(); await later.end;
    await until(() => w.checks("later") > 0, "a later check is sent", 10_000);
    assert.deepEqual(w.said("synced"), []);
  });
  await t.test("the next turn's start, told to the inbox before this one's end: each end keeps its own start", async () => {
    assert.deepEqual(await w.followedByTheirs("next"), { order: ["turnStarted a2", "turnEnded a1"], before: [], after: ["finished"] });
  });
});
