// a-send-never-replaces-a-turn: Paseo interrupts a running turn for a message that names no behaviour, and replaces one
// it can't steer (still starting, or a slash command). So every message Follow-up puts in an agent's chat goes through
// shared/send-behavior.ts. Every name and text here is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { cannotQueue, sendBehavior, sendToAgent, TurnBusy, type SendHandle } from "../shared/send-behavior";
import { PaseoGateway, type Agent, type Daemon, type withDaemon } from "../server/daemon";
import { SessionGuard } from "../server/session-guard";
import { DeliveryDeferred } from "../server/delivery";
import { clock } from "./fixtures";
import { APP_MESSAGE_ID } from "../server/sent-records";
import { tempDir } from "./support/store-temp-dir";

const TOO_OLD = "Update the Paseo host to queue a message behind a running turn without an agent sender.";
const prompt = (turnId: string) => ({ turnId, item: { type: "user_message", text: "Draw the harbour map" } });

test("which behaviour: queue unless the live turn shows something", () => {
  const live = { status: "running", turnId: "t2" };
  assert.equal(sendBehavior({ status: "idle", turnId: null }, [], "hello"), "queue");
  assert.equal(sendBehavior({ status: "closed", turnId: null }, [], "hello"), "queue");
  assert.equal(sendBehavior({ status: "initializing", turnId: "t2" }, [prompt("t2")], "hello"), "queue");
  assert.equal(sendBehavior(live, [prompt("t1")], "hello"), "queue", "announced, nothing under it yet");
  assert.equal(sendBehavior(live, [prompt("t1"), { turnId: "t2", item: { type: "plugin", pluginId: "follow-up" } }], "hello"), "queue", "a plugin's row isn't the agent's");
  assert.equal(sendBehavior(live, [prompt("t2")], "hello"), "steer");
  assert.equal(sendBehavior(live, [prompt("t2")], " /compact keep the map"), "queue", "Paseo replaces the turn for a command");
  assert.equal(sendBehavior(live, [{ item: { type: "assistant_message" } }], "hello"), "steer", "an older host names no turns");
  assert.equal(sendBehavior(live, [], "hello"), "queue", "a new agent's first turn, with nothing recorded yet");
});

function handle(agent: { status: string; activeTurn?: unknown } | Error, entries: unknown[], o: { old?: boolean } = {}) {
  const sent: Record<string, unknown>[] = []; let reads = 0;
  const h: SendHandle = {
    refresh: async () => { if (agent instanceof Error) throw agent; return { agent }; },
    timeline: { refetch: async () => { reads++; return { entries }; } },
    send: async (text, options) => { const b = (options as { activeTurnBehavior: string } | undefined)?.activeTurnBehavior; if (o.old && b === "queue") throw new Error(TOO_OLD); sent.push({ text, ...(options as object | undefined) }); },
  };
  return { h, sent, reads: () => reads };
}
test("a reply box: queued to an idle or closed agent without a timeline read, steered into a live turn", async () => {
  for (const status of ["idle", "closed"]) {
    const f = handle({ status }, []); await sendToAgent(f.h, "hello", { images: [1] });
    const [{ messageId, ...sent }] = f.sent as [Record<string, unknown>];
    assert.deepEqual([f.sent.length, sent], [1, { text: "hello", images: [1], activeTurnBehavior: "queue" }]); assert.match(String(messageId), APP_MESSAGE_ID, "as typed in the app"); assert.equal(f.reads(), 0, "never wakes it");
  }
  const live = handle({ status: "running", activeTurn: { turnId: "t2" } }, [prompt("t2")]); await sendToAgent(live.h, "hello");
  assert.equal(live.sent[0]!.activeTurnBehavior, "steer");
  const unknown = handle(new Error("read failed"), []); await sendToAgent(unknown.h, "hello");
  assert.equal(unknown.sent[0]!.activeTurnBehavior, "queue", "unknown waits, never replaces");
});
test("a host that can't queue: an idle agent gets the message, a turn it would replace doesn't", async () => {
  const idle = handle({ status: "idle" }, [], { old: true }); await sendToAgent(idle.h, "hello");
  assert.equal(idle.sent[0]!.activeTurnBehavior, "steer");
  const starting = handle({ status: "running", activeTurn: { turnId: "t2" } }, [prompt("t1")], { old: true });
  await assert.rejects(sendToAgent(starting.h, "hello"), TurnBusy); assert.equal(starting.sent.length, 0);
});

test("a client too old to know queue refuses it in its own schema: only that refusal counts", async () => {
  const refusal = (schema: z.ZodType, value: unknown) => { const r = schema.safeParse(value); assert.ok(!r.success); return r.error; };
  const old = z.object({ text: z.string(), activeTurnBehavior: z.enum(["interrupt", "steer"]).optional() });
  const refused = refusal(old, { text: "hello", activeTurnBehavior: "queue" });
  assert.equal(cannotQueue(refused), true);
  assert.equal(cannotQueue({ issues: [{ code: "invalid_enum_value", received: "queue", options: ["interrupt", "steer"], path: ["options", "activeTurnBehavior"] }] }), true, "Zod 3's words for it");
  assert.equal(cannotQueue(refusal(old, { text: 1 })), false, "another field");
  assert.equal(cannotQueue(refusal(old, { text: 1, activeTurnBehavior: "queue" })), false, "more than that is wrong");
  assert.equal(cannotQueue(refusal(z.object({ activeTurnBehavior: z.enum(["queue", "steer"]) }), { activeTurnBehavior: "later" })), false, "a client that knows queue");
  assert.equal(cannotQueue(new Error("activeTurnBehavior")), false);
  const f = handle({ status: "idle" }, []); const send = f.h.send;
  f.h.send = async (text, options) => { if ((options as { activeTurnBehavior?: string } | undefined)?.activeTurnBehavior === "queue") throw refused; await send(text, options); };
  await sendToAgent(f.h, "hello"); assert.equal(f.sent[0]!.activeTurnBehavior, "steer", "an idle agent still gets it");
});

async function gatewayFor(t: { after(fn: () => unknown): void }, agent: Partial<Agent>, entries: unknown[], old = false) {
  const guard = new SessionGuard(await tempDir(t, "send-turn-"), () => clock); const sent: [string, string][] = [];
  const client = { fetchAgent: async () => ({ agent: { id: "main", workspaceId: "w1", labels: {}, pendingPermissions: [], ...agent } }), fetchAgentTimeline: async () => ({ entries, error: null }),
    sendMessage: async (_id: string, text: string, o: { activeTurnBehavior: string }) => { if (old && o.activeTurnBehavior === "queue") throw new Error(TOO_OLD); sent.push([text, o.activeTurnBehavior]); } } as unknown as Daemon;
  const gateway = new PaseoGateway((async work => work(client)) as typeof withDaemon, guard, async () => false);
  return { sent, go: (text = "hello") => gateway.deliverTo({ workspaceId: "w1", recipients: ["main"] }, text, "m1") };
}
test("Follow-up's queue: waits while a turn starts, steers a live one, and queues a command", async t => {
  const running = { status: "running", activeTurn: { turnId: "t2" } };
  const starting = await gatewayFor(t, running, [prompt("t1")]);
  await assert.rejects(starting.go(), DeliveryDeferred); assert.deepEqual(starting.sent, []);
  const live = await gatewayFor(t, running, [prompt("t2")]); await live.go(); await live.go("/compact keep the map");
  assert.deepEqual(live.sent, [["hello", "steer"], ["/compact keep the map", "queue"]]);
  const idle = await gatewayFor(t, { status: "idle" }, []); await idle.go(); assert.deepEqual(idle.sent, [["hello", "queue"]]);
  const old = await gatewayFor(t, running, [prompt("t2")], true); await assert.rejects(old.go("/compact"), DeliveryDeferred); assert.deepEqual(old.sent, []);
});

test("every agent send in the code goes through it", async () => {
  const root = join(import.meta.dirname, ".."); const offenders: string[] = [];
  for (const dir of ["client", "server", "shared"]) for (const name of (await readdir(join(root, dir), { recursive: true })).filter(n => /\.tsx?$/.test(n))) {
    if (`${dir}/${name}` === "shared/send-behavior.ts") continue;
    const source = await readFile(join(root, dir, name), "utf8");
    // The worker's own API hands a send on with the options its caller gave (server/lasting-api.ts), and says so in one line.
    const passesOn = `${dir}/${name}` === "server/lasting-api.ts" ? "send: (text, options) => run(api => api.agents.ref(id).send(text, options))," : null;
    for (const [i, line] of source.split("\n").entries()) if (line.trim() !== passesOn && /agents\.ref\([^;]*?\)\s*\??\.(?:send|run)\(|\bhandle!?\??\.(?:send|run)\(|activeTurnBehavior: "/.test(line)) offenders.push(`${dir}/${name}:${i + 1}`);
  }
  assert.deepEqual(offenders, [], "use sendToAgent or sendWith (shared/send-behavior.ts)");
  const daemon = await readFile(join(root, "server/daemon.ts"), "utf8");
  assert.equal(daemon.match(/client\.sendMessage\(/g)?.length, daemon.match(/activeTurnBehavior => client\.sendMessage\(/g)?.length);
});

test("a reply box's message has the time of the press, however long the reads before it take", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_790_000_000_000 });
  const slow = (over: Partial<SendHandle>) => { const f = handle({ status: "running", activeTurn: { turnId: "t2" } }, [prompt("t2")]); const { refresh, timeline } = f.h;
    f.h.refresh = async () => { t.mock.timers.setTime(1_790_000_003_000); return refresh(); }; f.h.timeline = { refetch: async o => { t.mock.timers.setTime(1_790_000_006_000); return timeline.refetch(o); } }; Object.assign(f.h, over); return f; };
  const f = slow({}); await sendToAgent(f.h, "yes");
  assert.match(String(f.sent[0]!.messageId), /^msg_1790000000000_/);
  t.mock.timers.setTime(1_790_000_000_000);
  const own = slow({}); await sendToAgent(own.h, "yes", { messageId: "line-1" }); assert.equal(own.sent[0]!.messageId, "line-1", "one with an id keeps it");
});
