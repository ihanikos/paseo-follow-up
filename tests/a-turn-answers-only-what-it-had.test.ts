// a-turn-answers-only-what-it-had: the end of a turn is the answer to a message only when that turn had the message and
// the agent did something with it. A turn that began before the message came, or one that only compacted, answers nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileTempDir, rm, trackPersistence } from "./support/store-temp-dir";
import { AnswersBack } from "../server/answers-back";
import { ContextRequests } from "../server/context-requests";
import { compactionOnly } from "../server/inbox-classifier";
import { batchFor } from "../server/line-images";
import { comebacks } from "../server/outside-answers";
import { channelInput } from "../shared/channel";
import { envelopeText } from "../shared/queue";
import { capturedAnswer } from "../shared/your-questions";
import { readInTurn, tookUp } from "../server/turn-answer";
import { lookBack, readTurn } from "../server/turn-timeline";
import type { Daemon } from "../server/daemon";
import type { Workspace } from "../shared/model";
import { outsideRunSchema } from "../shared/outside-run";
import { workspace } from "./fixtures";

const T0 = Date.parse("2026-12-20T09:00:00.000Z"), iso = (s: number) => new Date(T0 + s * 1e3).toISOString();
const COMPACT = { type: "user_message", text: "/compact keep the ferry timetable" };
const LOADING = { type: "compaction", status: "loading" }, DONE = { type: "compaction", status: "completed" };
const said = (text: string) => ({ type: "assistant_message", text });
/** Another agent's message as Paseo keeps it in the chat: a tool call that carries its sender. */
const note = (id: string, text = `Question ${id}: when does the last ferry leave?`) => ({ type: "tool_call", name: "agent_message", callId: `paseo-agent-message:${id}`, status: "completed", agentMessage: { event: "message", sender: { id: "asker", title: "Asker" }, text }, detail: { type: "plain_text", text } });

type Entry = { item: unknown; seqStart: number; turnId?: string; timestamp?: string };
/** Rows of the chat: [second, turn, item]. */
const rows = (...list: [at: number, turn: string | undefined, item: unknown][]): Entry[] => list.map(([at, turnId, item], i) => ({ item, seqStart: i + 1, timestamp: iso(at), ...(turnId ? { turnId } : {}) }));
/** A daemon that hands these rows out from the tail back, as Paseo does, and counts its pages. */
const pages = (all: Entry[], count: { pages: number } = { pages: 0 }) => ({ fetchAgentTimeline: async (_: string, o: { cursor?: { seq: number }; limit: number }) => {
  count.pages++; const older = all.filter(e => !o.cursor || e.seqStart < o.cursor.seq), entries = older.slice(-o.limit);
  return { entries, startCursor: entries[0] ? { epoch: "e", seq: entries[0].seqStart } : null, hasOlder: older.length > entries.length, error: null, gap: false, staleCursor: false };
} }) as unknown as Daemon;

async function asked(t: { after(f: () => unknown): void }) {
  const dir = fileTempDir("turn-answers-"); t.after(() => rm(dir, { recursive: true, force: true }));
  let now = T0;
  const store = trackPersistence(dir, new ContextRequests(dir, () => now)), told: string[] = [];
  const back = new AnswersBack({ directory: dir, now: () => now, name: async () => "Harbour", tell: async text => { told.push(text); } });
  t.after(() => back.stop());
  const { id } = (await store.ask({ workspaceId: "w1", agentId: "pilot", cardKey: null, card: "", target: "agent", ask: "When does the last ferry leave?", via: "assistant" }, "developer", "pilot")).request;
  await back.changed(await store.list());
  /** Its chat, as a look back to the question reads it: null can't be read. `looks`: how many times it was read. */
  const chat: { rows: Entry[] | null; looks: number } = { rows: null, looks: 0 };
  store.look = async (agent, o) => { chat.looks++; return chat.rows && lookBack(pages(chat.rows), agent, o); };
  /** A turn of the asked agent ends at `to` (seconds). */
  const ends = async (to: number, items: unknown[] | null | (() => Promise<unknown[] | null>), { started, ...end }: { turnId?: string; finished?: boolean; /** When it started, in seconds; not given: not known. */ started?: number } = {}) => { now = T0 + to * 1e3; await store.turnEnded("pilot", items, { at: now, ...end, startedAt: started === undefined ? null : T0 + started * 1e3 }); await back.changed(await store.list()); return (await store.get(id))!; };
  return { store, id, told, ends, chat, clock: (s: number) => { now = T0 + s * 1e3; return back.changed([]).then(async () => back.changed(await store.list())); } };
}

test("a question that lands in a running /compact waits for the agent's own turn, and the asker hears only that answer", async t => {
  const { store, id, told, ends, chat } = await asked(t);
  await store.delivered(id, iso(13));
  assert.equal((await ends(33, [COMPACT, LOADING, note(id), DONE], { started: 0 })).state, "asking");
  assert.deepEqual([told, chat.looks], [[], 0], "nobody is told it answered, and nothing more was read");
  // The turn that takes it up doesn't repeat it: its message stands in the compaction's turn.
  chat.rows = rows([0, "t1", COMPACT], [1, "t1", LOADING], [13, "t1", note(id)], [33, "t1", DONE], [50, "t2", said("At ten past eleven.")]);
  const r = await ends(60, [said("At ten past eleven.")], { turnId: "t2" });
  assert.deepEqual([r.state, r.answer, told.length, chat.looks], ["chat", "At ten past eleven.", 1, 1]);
});

test("a turn that began before the question came is no answer to it, whatever its items show", async t => {
  for (const items of [[said("The timetable is printed.")], [COMPACT, DONE, said("Compaction failed · try again")], [{ type: "user_message", text: "Print the timetable" }, said("Printed."), note("ctx-other")]]) {
    const { store, id, told, ends } = await asked(t);
    await store.delivered(id, iso(13));
    assert.equal((await ends(33, items)).state, "asking", JSON.stringify(items));
    assert.equal((await ends(40, [note(id)])).state, "asking", "it came, and nothing was done after it");
    assert.equal((await ends(60, null)).state, "asking", "nor one that can't be read");
    assert.deepEqual(told, []);
  }
});

// A recovery batch's turn, and one of an agent Follow-up no longer follows: their end reads nothing unless a question is owed.
test("a question that joins a recovery batch and is worked on and answered there settles with that answer at the turn's end", async t => {
  const { store, id, told, ends } = await asked(t);
  await store.delivered(id, iso(13));
  let reads = 0;
  const r = await ends(33, async () => { reads++; return [{ type: "user_message", text: "Recover the timetable" }, said("On it."), note(id), { type: "tool_call", name: "read" }, said("At ten past eleven.")]; }, { started: 1 });
  assert.deepEqual([r.state, r.answer, reads], ["chat", "At ten past eleven.", 1]);
  assert.equal(told.length, 1, "the asker hears it now, though the agent stays idle");
});

test("a turn that can't be read is never 'answered': the question stays open, and the asker hears after ten minutes that it waits", async t => {
  const unread: (null | unknown[] | (() => Promise<unknown[] | null>))[] = [null, [], async () => null, async () => [], async () => { throw new Error("no answer in 10 s"); }];
  for (const [i, items] of unread.entries()) {
    const { store, id, told, ends, chat, clock } = await asked(t);
    await store.delivered(id, iso(13));
    const r = await ends(33, items);
    assert.deepEqual([r.state, r.answer, told], ["asking", null, []], `case ${i}`);
    await clock(13 + 600);
    assert.equal(told.length, 1); assert.match(told[0]!, /hasn't answered yet, 10 minutes/);
    // The next end that can be read has its answer, from the turn before too.
    chat.rows = rows([13, "t1", note(id)], [20, "t1", said("At ten past eleven.")], [700, "t2", { type: "tool_call", name: "read" }]);
    assert.deepEqual([(await ends(710, null, { turnId: "t2" })).answer, told.length], ["At ten past eleven.", 2]);
  }
});

test("the end of a compaction, handled late, never takes the next turn's work for its own", async t => {
  const { store, id, told, ends, chat } = await asked(t);
  await store.delivered(id, iso(13));
  chat.rows = rows([0, "t1", COMPACT], [13, "t1", note(id)], [33, "t1", DONE], [40, "t2", { type: "reasoning", text: "Looking it up." }]);
  assert.equal((await ends(43, null, { turnId: "t1" })).state, "asking", "its own read failed, and the next turn works on it already");
  assert.equal((await ends(44, null, { turnId: "t-empty" })).state, "asking", "nor a turn that left nothing in the chat");
  assert.deepEqual(told, []);
});

test("a turn that was stopped or failed is no answer; the next one that finishes is", async t => {
  const { store, id, told, ends, chat } = await asked(t);
  await store.delivered(id, iso(13));
  const first = [note(id), { type: "reasoning", text: "Looking it up." }];
  assert.equal((await ends(33, first, { turnId: "t1", finished: false })).state, "asking");
  assert.deepEqual([told, chat.looks], [[], 0]);
  chat.rows = rows([13, "t1", first[0]], [20, "t1", first[1]], [40, "t2", said("At ten past eleven.")]);
  assert.equal((await ends(60, [said("At ten past eleven.")], { turnId: "t2" })).answer, "At ten past eleven.");
});

test("an agent that is gone closes what it owes as failed at once, and one that is still there keeps it", async t => {
  const { store, id, told, ends, clock } = await asked(t), row = (archivedAt: string | null) => [{ agent: { id: "pilot", archivedAt } }];
  const never = async () => assert.fail("asked Paseo for nothing");
  await store.closeGone([], never);
  assert.equal((await store.get(id))!.state, "asking", "not sent yet: the queue ends that one");
  await store.delivered(id, iso(13));
  await ends(33, [note(id)], { finished: false });
  await store.closeGone(row(null), never);
  await store.closeGone([], async () => ({ archivedAt: null }));
  await store.closeGone([], async () => { throw new Error("Paseo unreachable"); });
  assert.equal((await store.get(id))!.state, "asking", "listed, there after all, or not known");
  await store.closeGone([], async () => null);
  const r = (await store.get(id))!;
  assert.deepEqual([r.state, r.error], ["failed", "The agent was deleted before it answered."]);
  await clock(34);
  assert.equal(told.length, 1); assert.match(told[0]!, /couldn't be asked: The agent was deleted before it answered\./);
  const other = await asked(t);
  await other.store.delivered(other.id, iso(13));
  await other.store.closeGone(row(iso(20)), never);
  assert.equal((await other.store.get(other.id))!.error, "The agent was archived before it answered.");
});

test("the worker closes it on the archive's own event, on a gone conversation, and on the next list without the agent", async () => {
  const source = await readFile("index.server.ts", "utf8");
  assert.match(source, /server\.on\("agent\.archived", async event => \{ await ready; if \(!stopped && !loadError\) await contextRequests\.gone\(event\.agent\.id, ASKED_ARCHIVED\)/);
  assert.match(source, /event\.outcome\.kind === "failed" && conversationGone\(event\.outcome\.error\)\) await contextRequests\.gone\(event\.agent\.id, GONE_REASON\)/);
  assert.match(source, /onWorkspacesRead = \(rows, startedAt, unknown\) => \{ void workspaceStates\.reconcile\(rows, startedAt, unknown\); void closeGoneAsks\(\); \}/);
  assert.match(source, /server\.on\("agent\.closed", async event => \{ await ready; if \(!stopped && !loadError && \(await contextRequests\.owing\(\)\)\.has\(event\.agent\.id\)\) gateway\.directory\.markDirty\(\)/);
});

test("Codex: a question behind its compaction, and an answer in pieces, read the same", async t => {
  const { store, id, ends, chat } = await asked(t);
  await store.delivered(id, iso(13));
  chat.rows = rows([0, "t1", LOADING], [13, "t1", note(id)], [33, "t1", DONE], [34, "t1", { type: "error", message: "conversation too long" }]);
  assert.equal((await ends(35, null, { turnId: "t1" })).state, "asking");
  chat.rows = [...chat.rows.slice(0, 3), ...rows([50, "t2", said("At ten past eleven.")], [51, "t2", said("\n\n---\n\nFrom pier two.")]).map(e => ({ ...e, seqStart: e.seqStart + 3 }))];
  assert.equal((await ends(60, null, { turnId: "t2" })).answer, "At ten past eleven.\n\nFrom pier two.");
});

test("after a restart a question at an idle agent settles only when the chat shows it was worked on", async t => {
  const idle = () => ({ sent: null, failed: null, idle: true });
  const { store, id, chat, ends } = await asked(t);
  await ends(12, null);
  await store.delivered(id, iso(12));
  await store.reconcile(idle);
  assert.equal((await store.get(id))!.state, "asking", "it can't be read");
  chat.rows = rows([0, "t1", COMPACT], [12, "t1", note(id)], [33, "t1", DONE]);
  await store.reconcile(idle);
  assert.equal((await store.get(id))!.state, "asking", "it only compacted");
  chat.rows.push(...rows([40, "t2", said("At ten past eleven.")]).map(e => ({ ...e, seqStart: 4 })));
  await store.reconcile(idle);
  assert.equal((await store.get(id))!.answer, "At ten past eleven.");
});

test("the chat is read only while a question is owed, back to when it left and no further", async t => {
  const { store, id, ends, chat } = await asked(t), never = async (): Promise<unknown[]> => assert.fail("read for nothing");
  assert.equal((await ends(10, never)).state, "asking", "still on its way");
  await store.delivered(id, iso(13));
  await store.turnEnded("someone-else", never);
  await ends(20, never, { finished: false });
  assert.equal(chat.looks, 0);
  await store.reply(id, "pilot", "At ten past eleven.");
  await ends(40, never);
  const typed = (await store.note({ workspaceId: "w1", agentId: "pilot", question: "Which pier?" })).request.id;
  await ends(50, never);
  assert.equal((await store.get(typed))!.state, "chat", "typed in the agent's own chat, in that turn");
  assert.equal(chat.looks, 0);
  // A long chat: page by page back to the question, or to a minute before it left.
  const count = { pages: 0 }, work = (n: number, from: number) => rows(...Array.from({ length: n }, (_, i): [number, string, unknown] => [from + i, "t1", { type: "tool_call", name: "read" }]));
  const long = work(1_000, 0);
  assert.deepEqual((await lookBack(pages(long, count), "pilot", { ids: ["ctx-1"], since: T0 + 850_000, turnId: "t1" }))!.missing, ["ctx-1"]);
  assert.equal(count.pages, 3);
  long.at(-50)!.item = note("ctx-1"); count.pages = 0;
  assert.deepEqual((await lookBack(pages(long, count), "pilot", { ids: ["ctx-1"], since: T0, turnId: "t1" }))!.missing, []);
  assert.equal(count.pages, 1);
  count.pages = 0;
  await lookBack(pages(work(5_000, 0), count), "pilot", { ids: ["ctx-1"], since: T0, turnId: "t1" });
  assert.equal(count.pages, 10, "never more than ten pages");
  // Stopped at its last page, short of when the question left: not found is not known to be missing.
  assert.deepEqual((await lookBack(pages(work(5_000, 0)), "pilot", { ids: ["ctx-1"], since: T0, turnId: "t1" })).missing, []);
  assert.deepEqual((await lookBack(pages(work(1_000, 0)), "pilot", { ids: ["ctx-1"], since: T0, turnId: "t1" })).missing, ["ctx-1"], "the start of the chat");
});

test("a finished turn is read once more by its id: only its own rows, and not further back than its start", async () => {
  const chat = rows([0, "t0", said("Printed.")], [1, undefined, said("Old words.")], [2, "t1", COMPACT], [3, undefined, LOADING], [4, "t1", DONE], [5, "t2", said("At ten past eleven.")]);
  const read = await readTurn(pages(chat), "pilot", "t1");
  assert.deepEqual(read, [COMPACT, LOADING, DONE]); assert.equal(compactionOnly(read), true);
  assert.deepEqual(await readTurn(pages(chat), "pilot", "t2"), [said("At ten past eleven.")]);
  assert.deepEqual(await readTurn(pages(chat), "pilot", "t9"), [], "not in the chat: nothing is known about it");
  const work = (n: number): Entry[] => rows(...Array.from({ length: n }, (_, i): [number, string, unknown] => [i, i < n - 150 ? "t0" : "t1", { type: "tool_call", name: "read" }])), count = { pages: 0 };
  assert.equal((await readTurn(pages(work(1_000), count), "pilot", "t1")).length, 150); assert.equal(count.pages, 2);
  count.pages = 0; await readTurn(pages(work(5_000), count), "pilot", "t9"); assert.equal(count.pages, 10, "never more than ten pages");
});

test("a question that isn't in the chat yet is looked for only in what came since", async t => {
  const { store, id, ends, chat } = await asked(t), since: number[] = [];
  const look = store.look!; store.look = (agent, o) => { since.push((o.since - T0) / 1e3); return look(agent, o); };
  await store.delivered(id, iso(13));
  chat.rows = rows([20, "t1", said("Printed.")]);
  await ends(33, [said("Printed.")], { turnId: "t1" });
  chat.rows = rows([20, "t1", said("Printed.")], [40, "t2", note(id)], [45, "t2", said("At ten past eleven.")]);
  assert.equal((await ends(60, null, { turnId: "t2" })).answer, "At ten past eleven.");
  assert.deepEqual(since, [13, 33]);
});

test("a look that stops short of the question goes back as far the next time", async t => {
  const { store, id, ends } = await asked(t), since: number[] = [];
  store.look = async (_, o) => { since.push((o.since - T0) / 1e3); return { items: [said("Printed.")], missing: [] }; };
  await store.delivered(id, iso(13));
  await ends(33, null); await ends(60, null);
  assert.deepEqual([since, (await store.get(id))!.state], [[13, 13], "asking"]);
});

test("a question noted in the turn that runs now isn't settled by the end of the one before", async t => {
  const { store, ends } = await asked(t);
  await ends(20, null);
  const { id } = (await store.note({ workspaceId: "w1", agentId: "pilot", question: "Which pier?" })).request;
  await store.turnEnded("pilot", null, { at: T0 + 15_000 });
  assert.equal((await store.get(id))!.state, "asking");
});

test("the turn ends that used to pass no items hand over the turn's one read", async () => {
  const source = await readFile("index.server.ts", "utf8");
  assert.equal(source.match(/await contextRequests\.turnEnded\(event\.agent\.id, turnRead, thisEnd\)\.catch\(\(\) => undefined\); return;/g)?.length, 2);
  assert.match(source, /contextRequests\.turnEnded\(event\.agent\.id, items, thisEnd\)/);
  assert.match(source, /const thisEnd = \{ turnId: event\.turnId \?\? null, finished: event\.outcome\.kind === "completed", at: endedAt, startedAt: startedAt \|\| null \};/);
  assert.match(source, /contextRequests\.look = \(agentId, o\) => inboxDirectory\.lookBack!\(agentId, o\);/);
  // A line's message: a read that failed or came back empty is told as unread, never as a finish.
  assert.match(source, /turnItems!\(event\.agent\.id, event\.turnId \?\? null\)\.then\(items => items\.length \? compactionOnly\(items\) : null, \(\) => null\)/);
  assert.doesNotMatch(source, /contextRequests\.turnEnded\(event\.agent\.id, null/);
});

test("a question that joined a running turn, was worked on and answered there counts, an agent's or the Assistant's message too", async t => {
  for (const row of [(id: string) => note(id), (id: string) => ({ type: "user_message", text: `Your question (${id})\nWhen does the last ferry leave?` })]) {
    const { store, id, told, ends } = await asked(t);
    await store.delivered(id, iso(13));
    const r = await ends(33, [{ type: "user_message", text: "Print the timetable" }, said("Printing."), row(id), { type: "tool_call", name: "read" }, said("At ten past eleven.")], { started: 1 });
    assert.deepEqual([r.state, r.answer], ["chat", "At ten past eleven."]);
    assert.match(told.join(), /At ten past eleven\./);
  }
  // Worked on it and said nothing: it was its turn, so the asker hears where to look.
  const quiet = await asked(t);
  await quiet.store.delivered(quiet.id, iso(13));
  assert.equal((await quiet.ends(33, [note(quiet.id), { type: "tool_call", name: "read" }], { started: 14 })).state, "chat");
  assert.match(quiet.told.join(), /answered only in its own chat/);
});

test("the question's own turn can begin before the queue has written that it went", async t => {
  const { store, id, ends } = await asked(t);
  await store.delivered(id, iso(13));
  assert.equal((await ends(20, [note(id), said("At ten past eleven.")], { started: 13 })).answer, "At ten past eleven.");
  const source = await readFile("index.server.ts", "utf8");
  assert.match(source, /contextRequests\.delivered\(item\.messageId, leftAt\(item\)/, "delivered when it left, not when that was written");
});

test("messages that came in during a compaction are not the agent's work", () => {
  assert.equal(compactionOnly([COMPACT, LOADING, note("ctx-1"), DONE]), true);
  assert.equal(compactionOnly([note("ctx-1"), DONE]), true);
  assert.equal(compactionOnly([COMPACT, LOADING, { type: "tool_call", name: "heartbeat", callId: "paseo-system:1" }, DONE]), true);
  assert.equal(compactionOnly([COMPACT, DONE, { type: "tool_call", name: "read", callId: "1" }]), false, "its own call still is");
  assert.equal(capturedAnswer([note("ctx-1"), said("Eleven.")], "ctx-1"), "Eleven.");
  assert.equal(capturedAnswer([note("ctx-12"), said("Eleven.")], "ctx-1"), null);
});

test("an answer sent to another plugin's ask comes back only after a turn that had it", () => {
  const w = (): Workspace => workspace({
    outsideRun: outsideRunSchema.parse({ plugin: "Progress", title: "Ferry map", done: 0, total: 1, startedAt: iso(0), updatedAt: iso(0), asks: [{ id: "Q1", title: "Which map?", question: "Which map?", options: [], askedBy: "main-agent", askedAt: iso(0) }] }),
    outsideAnswers: [{ questionId: "Progress Q1", askedAt: iso(0), comeback: null, answer: { choice: "other", words: "The small one", at: iso(10), by: "developer", delivery: { state: "sent", to: "main-agent", messageId: "m1", at: iso(13), reason: null } } }],
  } as never);
  assert.equal(comebacks(w(), "main-agent", T0 + 11_000), false, "it began after the click and before the answer left");
  assert.equal(comebacks(w(), "main-agent", T0 + 13_050), true, "the turn it started");
});

test("the turn after one that left a line's message unread had it when it began with it, or with nothing of its own", () => {
  const words = "When does the last ferry leave?", asks = { type: "user_message", text: `[thread]\n\n${words}\n` }, other = { type: "user_message", text: "And the first?" }, report = said("The timetable is up.");
  assert.equal(tookUp([asks, report], words), true);
  assert.equal(tookUp([report], words), true, "it took up what was left");
  assert.equal(tookUp([other, report], words), false, "another message's turn");
  assert.equal(tookUp([other, report, asks], words), false, "it came at the very end");
});

test("a line's message that joined a running turn was read there only when the agent called a tool after it", () => {
  const words = "When does the last ferry leave?", asks = { type: "user_message", text: `[thread]\n\n${words}\n` }, call = { type: "tool_call", name: "Bash", callId: "c1", status: "completed" };
  const report = said("The timetable is up.");
  assert.equal(readInTurn([call, asks, report], words), false, "the report was being written already");
  assert.equal(readInTurn([call, asks, call, report], words), true);
  assert.equal(readInTurn([asks, call, { type: "user_message", text: "And the first?" }, report], words), true, "before the next message too");
  assert.equal(readInTurn([asks, note("q1"), report], words), false, "another message isn't the agent's work");
  assert.equal(readInTurn([call, report], words), false, "it doesn't stand in that turn");
  // As it goes out: quotes and line breaks as written, joined with another message, and the line about an image after it.
  const quoted = channelInput({ channel: "slack", name: "", items: [{ kind: "text", text: 'Is it "Pier 4" & <b>not</b> 5?\n\nI\'m at the \'old\' one.', at: 0 }] } as never);
  const image = batchFor({ provider: "no-images" } as never, quoted, [{ id: "i1", name: "map.png", type: "image/png", bytes: 10 } as never]).text;
  for (const text of [quoted, quoted.trim(), image, envelopeText(["Another message", quoted])]) assert.equal(readInTurn([call, { type: "user_message", text }, call], quoted), true);
});
