// a-stopped-prompt-is-not-a-failed-turn: "prompt_check: the turn was stopped before its prompt was checked" lands on the
// turn after the one it is about, and that turn goes on. It never reads as a failure; a message that never ran shows as
// "Stopped before it ran" with Resend, only when it is known which one. Every name and text here is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { Inbox, type AgentInfo, type Directory } from "../server/inbox";
import { undeliveredEntry } from "../server/message-queue";
import { StoppedPrompts, REPLACED_MS } from "../server/stopped-prompts";
import { Store } from "../server/store";
import { turnEnded, turnStarted } from "../server/turn-events";
import { DaemonDirectory } from "../server/directory";
import type { Agent, Daemon, withDaemon } from "../server/daemon";
import { collapsedLine, pickBrief, reportsStoppedPrompt } from "../shared/brief";
import { needsYou } from "../shared/attention";
import { workspaceHeadline } from "../shared/headline";
import { deliveryStatus, envelopeParts, envelopeText, queueItemStop, QUEUE_TEXT_MAX, type QueueItem } from "../shared/queue";
import { STOPPED_REASON } from "../shared/stopped-prompt";
import type { TurnEntry } from "../shared/turn-rows";
import { clock, workspace } from "./fixtures";
import { testQueue } from "./support/queue";
import { testStore, tempDir } from "./support/store-temp-dir";

const T0 = "2026-12-20T09:00:00.000Z";
const sources = { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false };
const FAILED = { kind: "failed" as const, error: { message: "prompt_check: the turn was stopped before its prompt was checked" } };
const agent = (patch: Partial<AgentInfo> & { id: string }): AgentInfo => ({ workspaceId: "w1", parentAgentId: null, title: "Ferry times", status: "idle", archivedAt: null, updatedAt: T0, lastUserMessageAt: null, requiresAttention: false, attentionReason: null, ...patch });

async function inboxOf(t: { after(fn: () => unknown): void }, agents: AgentInfo[]) {
  const dir = await tempDir(t, "stopped-inbox-");
  const directory: Directory = { agents: async () => agents, workspaces: async () => [{ id: "w1", name: "Ferry" }], agent: async id => agents.find(a => a.id === id) ?? null, tail: async () => [{ type: "user_message", text: "Check the winter timetable" }], clearAttention: async () => {} };
  const none = async () => false;
  const inbox = testStore(Inbox, dir, { enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), directory, briefs: { sink: async () => {}, call: async () => null, pr: async () => null }, sources: { ledger: async () => [], defer: none, session: none, schedule: none }, guard: async () => null, settleMs: 0, now: () => Date.parse(T0) });
  await inbox.store.mutate(s => { s.importedAt = T0; s.lastSeen = T0; s.primedAt = T0; s.notifiedAt = T0; });
  return inbox;
}

test("the turn goes on: no flag, no card, for a main agent and for a subagent; a real failure still shows", async t => {
  const inbox = await inboxOf(t, [agent({ id: "main" }), agent({ id: "helper", parentAgentId: "main" })]);
  const main = { id: "main", workspaceId: "w1", parentAgentId: null };
  await inbox.turnStarted(main, "t2");
  await inbox.turnEnded(main, FAILED, "t2");
  await inbox.turnEnded({ id: "helper", workspaceId: "w1", parentAgentId: "main" }, FAILED, "h2");
  const quiet = (await inbox.store.snapshot()).entries.main;
  assert.equal(quiet?.needs ?? null, null, "nothing needs the developer");
  assert.equal(quiet?.brief ?? null, null, "and no card says the turn failed");
  await inbox.turnEnded(main, { kind: "failed", error: { message: "Provider overloaded (529)" } }, "t3");
  const failed = (await inbox.store.snapshot()).entries.main!;
  assert.equal(failed.needs?.reasons[0]?.reason, "error");
  assert.match(failed.brief!.ask, /^The turn failed: Provider overloaded/);
});

test("a card an older version saved is dropped with its flag on start, and draws nothing", async t => {
  const inbox = await inboxOf(t, [agent({ id: "main" }), agent({ id: "other" })]);
  // Saved the way 2.10 did: through the failed branch, with a message this version still calls a failure.
  await inbox.turnEnded({ id: "main", workspaceId: "w1", parentAgentId: null }, { kind: "failed", error: { message: "placeholder" } }, "t2");
  await inbox.store.mutate(s => { const b = s.entries.main!.brief!; b.ask = `The turn failed: ${FAILED.error.message}`; b.mono = FAILED.error.message; });
  const old = (await inbox.store.snapshot()).entries.main!.brief!;
  assert.ok(reportsStoppedPrompt(old)); assert.ok(reportsStoppedPrompt({ ...old, state: "superseded" } as typeof old));
  assert.match(collapsedLine({ ...old, state: "superseded" }), /Earlier ask/, "why the card must not draw at all");
  await inbox.start();
  const e = (await inbox.store.snapshot()).entries.main!;
  assert.equal(e.brief, null); assert.equal(e.needs, null);
  const real = pickBrief({ error: { message: "Provider overloaded (529)" } } as Parameters<typeof pickBrief>[0]);
  assert.equal(reportsStoppedPrompt(real), false);
});

test("the shared agent list never leaves the agent in error over it", async () => {
  const row = { id: "main", workspaceId: "w1", status: "error", lastError: FAILED.error.message, requiresAttention: true, attentionReason: "error", labels: {}, pendingPermissions: [] } as unknown as Agent;
  const client = { fetchAgents: async () => ({ entries: [{ agent: structuredClone(row) }, { agent: { ...structuredClone(row), id: "broken", lastError: "Provider overloaded" } }], pageInfo: { hasMore: false, nextCursor: null } }), fetchWorkspaces: async () => ({ entries: [], pageInfo: { hasMore: false, nextCursor: null } }), listProjects: async () => ({ projects: [] }) } as unknown as Daemon;
  const directory = new DaemonDirectory((async work => work(client)) as typeof withDaemon);
  const { agents } = await directory.read();
  const by = (id: string) => agents.find(a => a.agent.id === id)!.agent as Agent & { attentionReason?: string | null };
  assert.equal(by("main").status, "idle"); assert.equal(by("main").attentionReason, null);
  assert.equal(by("broken").status, "error", "another error stays one");
  directory.turnStarted({ id: "main" } as never, "t3");
  directory.turnEnded({ id: "main" } as never, FAILED);
  assert.equal(directory.cached("main")!.status, "idle");
});

// ---------- the message that never ran ----------
const user = (turnId: string, text: string, messageId = `m-${turnId}`): TurnEntry => ({ turnId, item: { type: "user_message", text, messageId } });
const said = (turnId: string, text = "On it."): TurnEntry => ({ turnId, item: { type: "assistant_message", text } });
async function watcher(t: { after(fn: () => unknown): void }, entries: TurnEntry[], fails = false) {
  const dir = await tempDir(t, "stopped-queue-");
  const q = await testQueue(dir);
  const rows = new Map<string, ReturnType<typeof undeliveredEntry>>();
  q.queue.register("message", { resolve: async i => ({ target: { workspaceId: null, recipients: [i.ref.agentId!] } }), project: async i => { rows.set(i.id, undeliveredEntry(i, clock, "Ferry agent", null)); } });
  t.after(async () => { q.queue.stop(); await q.queue.flush(); });
  const time = { now: Date.parse(T0) };
  const lost: [string, string[]][] = [];
  const prompts = new StoppedPrompts({ entries: async () => entries, keyOf: () => "w1", park: i => q.queue.park(i), lost: async (id, items) => { if (fails) throw new Error("disk full"); lost.push([id, items.map(i => i.id)]); }, now: () => time.now });
  /** The incident: t1 is replaced by t2, whose end carries t1's error. */
  const replaced = async (gap = 200) => { prompts.turnStarted("main", "t1"); time.now += 3_000; await prompts.turnEnded("main", { kind: "canceled" }, "t1"); time.now += gap; prompts.turnStarted("main", "t2"); time.now += 9_000; return prompts.turnEnded("main", FAILED, "t2"); };
  return { ...q, dir, rows, lost, prompts, time, replaced };
}
const own = (patch: Partial<QueueItem>, at: string): QueueItem => ({ id: "answer:w1:Q4:m9", kind: "answer", key: "w1", ref: { agentId: "main" }, messageId: "m9", text: "Follow-up answer Q4: B, the night boat", by: "developer", priority: "now", state: "sent", images: [], envelope: { messageId: "m9", to: "main", at }, createdAt: at, ...patch } as QueueItem);

test("a developer's message with nothing after it: one row with its words, and Resend sends it under a new id", async t => {
  const f = await watcher(t, [user("t0", "Earlier work"), said("t0"), user("t1", "Add the night boat to the timetable"), user("t2", "Also check the winter fares"), said("t2")]);
  const [item] = await f.replaced();
  assert.equal(item!.text, "Add the night boat to the timetable"); assert.equal(item!.by, "developer");
  const row = f.rows.get(item!.id)!;
  const needs = needsYou(workspace({ undelivered: [row] }), clock).filter(i => i.kind === "message");
  assert.deepEqual(needs.map(i => [i.title, i.detail, i.stopped]), [["Stopped before it ran", "To Ferry agent: Add the night boat to the timetable", true]]);
  assert.equal(workspaceHeadline(needs)?.label, "Message not run");
  const parked = f.queue.get(item!.id)!;
  assert.equal(queueItemStop(parked), null, "a stopped message may stay Failed");
  assert.doesNotMatch(deliveryStatus({ state: "failed", reason: parked.reason }).detail, /fail|Retry/i);
  await f.queue.idle(); assert.equal(f.delivered.length, 0, "nothing sends it by itself");
  // A restart keeps it as it is.
  await f.queue.flush(); const again = await testQueue(f.dir); t.after(() => again.queue.stop());
  assert.equal(again.queue.get(item!.id)!.state, "failed"); again.queue.stop();
  await f.queue.retry(item!.id); await f.queue.idle();
  assert.deepEqual(f.delivered.map(d => [d.text, d.by, d.to]), [["Add the night boat to the timetable", "developer", "main"]]);
  assert.notEqual(f.delivered[0]!.messageId, "m-t1", "the chat already holds the id that never ran");
  assert.equal(f.rows.get(item!.id), null, "sent: the row goes");
});

test("Follow-up's own answer that Paseo never recorded is known from its send, with whose it was", async t => {
  const f = await watcher(t, [user("t2", "Also check the winter fares"), said("t2")]);
  f.prompts.sent([own({}, T0)], "main");
  const [item] = await f.replaced();
  assert.equal(item!.text, "Follow-up answer Q4: B, the night boat"); assert.equal(item!.by, "developer");
  assert.equal(f.prompts.held, 0, "its text is not kept once the turn ended");
});

for (const seen of ["recorded in the chat", "never recorded"] as const) test(`one send holding an answer and task updates, ${seen}: the answer gets the row, the updates go back to whoever sent them`, async t => {
  const answer = "Follow-up answer Q4: B, the night boat", update = "Follow-up: 1 task was updated since you last heard:\n- Done: aaaaaaaa \"Paint the pier\"";
  const f = await watcher(t, [...(seen === "never recorded" ? [] : [user("t1", envelopeText([answer, update]), "m9")]), user("t2", "Next"), said("t2")]);
  f.prompts.sent([own({ text: answer }, T0), own({ id: "updates:w1:m9", kind: "updates", text: update, by: undefined }, T0)], "main");
  const parked = await f.replaced();
  assert.deepEqual(parked.map(i => [i.text, i.by, i.ref.alone]), [[answer, "developer", "1"]], "without the updates' words");
  assert.deepEqual(f.lost, [["main", ["updates:w1:m9"]]]);
});

test("one send holding an answer and task updates: the answer keeps its row when the updates can't be given back", async t => {
  const f = await watcher(t, [user("t2", "Next"), said("t2")], true);
  f.prompts.sent([own({}, T0), own({ id: "updates:w1:m9", kind: "updates", text: "Follow-up: 1 task was updated", by: undefined }, T0)], "main");
  await assert.rejects(f.replaced(), /disk full/);
  assert.equal(f.rows.size, 1);
});

test("Resend goes out by itself: an answer due at the same time never turns a /command into plain words", async t => {
  const f = await watcher(t, [user("t1", "/review the harbour map"), user("t2", "Next"), said("t2")]);
  const [item] = await f.replaced();
  f.queue.register("answer", { resolve: async i => ({ target: { workspaceId: null, recipients: [i.ref.agentId!] } }), project: async () => undefined });
  f.queue.enqueue({ id: "answer:w1:Q7:m7", kind: "answer", key: "w1", ref: { agentId: "main" }, messageId: "m7", text: "Follow-up answer Q7: A", by: "developer", state: "queued" });
  await f.queue.retry(item!.id); await f.timers.fire(); await f.queue.idle();
  assert.deepEqual(f.delivered.map(d => d.text).sort(), ["/review the harbour map", "Follow-up answer Q7: A"]);
});

test("two answers in one send stay two parts, so each keeps its card", async t => {
  const f = await watcher(t, [user("t2", "Next"), said("t2")]);
  const texts = ["Follow-up answer Q4: B, the night boat", "Follow-up answer Q5: A, pier 7"];
  f.prompts.sent([own({ text: texts[0]! }, T0), own({ id: "answer:w1:Q5:m9", text: texts[1]! }, T0)], "main");
  const parked = await f.replaced();
  assert.deepEqual(parked.map(i => i.text), [envelopeText(texts)]); assert.deepEqual(envelopeParts(parked[0]!.text), texts);
});

test("a send too long for one row keeps a row per message; one message too long keeps its beginning and says so", async t => {
  const f = await watcher(t, [user("t2", "Next"), said("t2")]);
  const long = ["a", "b", "c"].map(c => c.repeat(14_000));
  f.prompts.sent(long.map((text, n) => own({ id: `message:${n}`, kind: "message", text }, T0)), "main");
  const parked = await f.replaced();
  assert.deepEqual(parked.map(i => i.text), long); assert.equal(f.rows.size, 3);
  assert.equal(new Set(parked.map(i => i.messageId)).size, 3);
  const one = await watcher(t, [{ turnId: "t1", item: { type: "user_message", text: "Harbour log.\n".repeat(4_000).trim(), messageId: "m1", images: [{ id: "i1" }] } }, user("t2", "Next")]);
  const [item] = await one.replaced();
  assert.ok(item!.text.length <= QUEUE_TEXT_MAX && item!.text.startsWith("Harbour log.")); assert.equal(one.rows.size, 1);
  assert.match(item!.text, /51,999 characters, too long to send again whole/); assert.match(item!.text, /An image sent with this message is no longer available/);
});

test("another agent's message is sent again as that agent", async t => {
  const note = { type: "tool_call", name: "agent_message", callId: "paseo-agent-message:n1", status: "completed", agentMessage: { event: "message", sender: { id: "pilot", title: "Pilot" }, text: "The harbour data is ready" } };
  const f = await watcher(t, [{ turnId: "t1", item: note }, user("t2", "Go on"), said("t2")]);
  const [item] = await f.replaced();
  assert.deepEqual([item!.text, item!.by, item!.from], ["The harbour data is ready", "agent:pilot", "pilot"]);
});

for (const [name, entries, gap] of [
  ["a message that ran", [user("t1", "Add the night boat"), said("t1"), user("t2", "Next")], 200],
  ["the developer's own Stop", [user("t1", "Add the night boat"), user("t2", "Something else")], REPLACED_MS + 1],
  ["a message sent again since", [user("t1", "Add the night boat"), user("t2", "Add the night boat"), said("t2")], 200],
  ["a /compact", [user("t1", "/compact Keep the fares"), user("t2", "Next")], 200],
  ["Follow-up's own batch", [user("t1", "Follow-up batch b-7\nFix the checks"), user("t2", "Next")], 200],
  ["a message nobody recorded", [user("t2", "Next"), said("t2")], 200],
] as [string, TurnEntry[], number][]) test(`shows nothing for ${name}`, async t => {
  const f = await watcher(t, entries);
  assert.deepEqual(await f.replaced(gap), []); assert.equal(f.rows.size, 0);
});

test("a repair or a turn-end check of Follow-up's own never asks the developer to send it", async t => {
  const f = await watcher(t, [user("t2", "Next"), said("t2")]);
  f.prompts.sent([own({ kind: "repair", id: "repair:w1:b7", by: undefined }, T0)], "main");
  assert.deepEqual(await f.replaced(), []);
  assert.equal(STOPPED_REASON, "Stopped before it ran");
});

test("an image that went with it is named as gone, never dropped silently", async t => {
  const f = await watcher(t, [{ turnId: "t1", item: { type: "user_message", text: "Match this map", messageId: "m1", images: [{ id: "i1" }] } }, user("t2", "Next")]);
  const [item] = await f.replaced();
  assert.match(item!.text, /^Match this map\n\n\(An image sent with this message is no longer available\.\)$/);
});

// The replacing turn can start while the canceled one's end is still being handled: before the hold is written, while
// it is written, or before the end was read at all. In every order Follow-up goes on; only the developer's Stop holds.
for (const starts of ["before the end is read", "just before the hold is written", "while the hold is written", "never"] as const) test(`a replaced message leaves no hold: the next turn starts ${starts}`, async t => {
  const store = testStore(Store, await tempDir(t, "stopped-hold-"));
  await store.mutate(s => { s.workspaces.push(workspace({ id: "w1", mainAgentId: "main" })); });
  let latest = "t1", asked = 0, started: Promise<unknown> = Promise.resolve();
  const start = () => { if (latest === "t2") return; latest = "t2"; started = turnStarted(store, { id: "main", workspaceId: "w1" }, "t2"); };
  if (starts === "before the end is read") start();
  const newerTurn = () => {
    asked++;
    if (starts === "just before the hold is written" && asked === 1) start();
    const newer = latest !== "t1";
    if (starts === "while the hold is written" && asked === 1) start();
    return newer;
  };
  await turnEnded(store, "main", { kind: "canceled", reason: "Interrupted" }, "t1", [], { interruption: { turnId: "t1", at: T0, kind: "canceled" }, guarded: false, newerTurn, sources });
  await started;
  const w = (await store.snapshot()).workspaces[0]!;
  assert.equal(!!w.hold, starts === "never"); assert.equal(!!w.interruption, starts === "never");
});

// An older turn's failure can be handled after the turn that followed it was already stopped.
for (const hold of ["the developer's Stop of the newer turn", "a hold that is already there"] as const) test(`a late failure of an older turn leaves ${hold} alone`, async t => {
  const store = testStore(Store, await tempDir(t, "stopped-late-"));
  await store.mutate(s => { s.workspaces.push(workspace({ id: "w1", mainAgentId: "main", ...(hold.startsWith("a hold") ? { hold: "Waiting for the new map" } : {}) })); });
  if (!hold.startsWith("a hold")) await turnEnded(store, "main", { kind: "canceled", reason: "Interrupted" }, "t2", [], { interruption: { turnId: "t2", at: T0, kind: "canceled" }, guarded: false, newerTurn: () => false, sources });
  const before = (await store.snapshot()).workspaces[0]!;
  assert.ok(before.hold);
  await turnEnded(store, "main", { kind: "failed", error: { message: "Provider overloaded (529)" } }, "t1", [], { interruption: { turnId: "t1", at: T0, kind: "failed" }, guarded: false, newerTurn: () => true, sources });
  const w = (await store.snapshot()).workspaces[0]!;
  assert.deepEqual([w.hold, w.interruption], [before.hold, before.interruption]);
});
