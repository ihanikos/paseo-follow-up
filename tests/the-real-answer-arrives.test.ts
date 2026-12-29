// a-turn-answers-only-what-it-had and answers-come-back-to-the-assistant, for the answers that got lost: a turn that was
// already ending is no answer to a question that joins it, and a real context_reply always reaches the one who asked.
// Every name, id and text is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { fileTempDir, rm, trackPersistence } from "./support/store-temp-dir";
import { AnswersBack } from "../server/answers-back";
import { ContextRequests } from "../server/context-requests";
import { lookBack, TurnTimeline } from "../server/turn-timeline";
import type { Daemon } from "../server/daemon";
import { CORRECTION } from "../shared/answer-report";
import { straightAnswer } from "../shared/straight";
import { questionOutcome, unreadAnswer } from "../shared/your-questions";

const T0 = Date.parse("2026-12-20T09:00:00.000Z"), iso = (s: number) => new Date(T0 + s * 1e3).toISOString();
const DAY = 86_400;
const said = (text: string) => ({ type: "assistant_message", text }), typed = (text: string) => ({ type: "user_message", text });
const tool = (name = "read") => ({ type: "tool_call", name, status: "completed" });
const note = (id: string) => ({ type: "tool_call", name: "agent_message", callId: `paseo-agent-message:${id}`, status: "completed", agentMessage: { event: "message", sender: { id: "asker", title: "Asker" }, text: `Question ${id}: when does the last ferry leave?` }, detail: { type: "plain_text", text: "" } });
const REPORT = "The timetable is printed and filed.", REAL = "At ten past eleven.";

type Row = [at: number, turn: string | undefined, item: unknown];
type Entry = { item: unknown; seqStart: number; turnId?: string; timestamp: string };
/** The asked agent's chat as Paseo keeps it, read forwards and backwards. */
const daemon = (chat: Entry[]) => ({ fetchAgentTimeline: async (_: string, o: { direction: string; cursor?: { seq: number }; limit: number }) => {
  const c = o.cursor?.seq, all = o.direction === "after" ? chat.filter(e => e.seqStart > c!) : chat.filter(e => c === undefined || e.seqStart < c);
  const entries = o.direction === "after" ? all.slice(0, o.limit) : all.slice(-o.limit), at = (e?: Entry) => e ? { epoch: "e", seq: e.seqStart } : null;
  return { entries, epoch: "e", startCursor: at(entries[0]), endCursor: at(entries.at(-1)) ?? (o.cursor ? { epoch: "e", seq: c } : null), hasOlder: o.direction !== "after" && all.length > entries.length, hasNewer: o.direction === "after" && all.length > entries.length, error: null, gap: false, staleCursor: false, reset: false };
} }) as unknown as Daemon;

async function harbour(t: { after(f: () => unknown): void }) {
  const dir = fileTempDir("real-answer-"); t.after(() => rm(dir, { recursive: true, force: true }));
  const x = { now: T0, assistant: true };
  const chat: Entry[] = [], told: { key: string; text: string }[] = [];
  let timeline = new TurnTimeline(() => x.now), store!: ContextRequests, back!: AnswersBack;
  const client = daemon(chat);
  const start = () => {
    timeline = new TurnTimeline(() => x.now);
    store = trackPersistence(dir, new ContextRequests(dir, () => x.now));
    store.look = (agent, o) => lookBack(client, agent, o);
    back?.stop();
    back = new AnswersBack({ directory: dir, now: () => x.now, name: async () => "Harbour", tell: async (text, key) => { if (!x.assistant) throw new Error("No Assistant to tell."); if (!told.some(y => y.key === key)) told.push({ text, key }); } });
  };
  start(); t.after(() => back.stop());
  const swept = async () => back.changed(await store.list());
  const { id } = (await store.ask({ workspaceId: "w1", agentId: "pilot", cardKey: null, card: "", target: "agent", ask: "When does the last ferry leave?", via: "assistant" }, "developer", "pilot")).request;
  await swept();
  const add = (...rows: Row[]) => { for (const [at, turnId, item] of rows) chat.push({ item, seqStart: chat.length + 1, timestamp: iso(at), ...(turnId ? { turnId } : {}) }); };
  return {
    x, id, told, add, get store() { return store; },
    get: async () => (await store.get(id))!,
    begins: async (at: number, ...rows: Row[]) => { x.now = T0 + at * 1e3; add(...rows); await timeline.started(client, "pilot"); },
    /** The turn ends as the worker handles it: its own read, and when it started (null: this worker didn't see it start). */
    ends: async (at: number, turnId: string, startedAt: number | null, how: { finished?: boolean } = {}) => {
      x.now = T0 + at * 1e3;
      await store.turnEnded("pilot", await timeline.ended(client, "pilot", turnId), { turnId, at: x.now, startedAt: startedAt === null ? null : T0 + startedAt * 1e3, ...how });
      await swept();
    },
    withdraw: async (at: number) => { x.now = T0 + at * 1e3; await store.withdraw(id, "developer"); await swept(); },
    /** Withdrawn and answered before the Assistant's side looked at either. */
    withdrawnAndReplied: async (at: number, text: string) => { x.now = T0 + at * 1e3; await store.withdraw(id, "developer"); await store.reply(id, "pilot", text); await swept(); },
    reply: async (at: number, text: string) => { x.now = T0 + at * 1e3; await store.reply(id, "pilot", text); await swept(); },
    restart: async () => { await store.flush(); start(); await swept(); },
    sweep: async (at: number) => { x.now = T0 + at * 1e3; await swept(); },
  };
}

test("a question that joins a turn already writing its closing report isn't answered by it; the turn that takes it up is", async t => {
  for (const seenStarting of [true, false]) {
    const h = await harbour(t);
    if (seenStarting) await h.begins(1, [0, "t1", typed("Print the timetable")]); else h.add([0, "t1", typed("Print the timetable")]);
    await h.store.delivered(h.id, iso(13));
    h.add([5, "t1", tool()], [13, "t1", note(h.id)], [15, "t1", said(REPORT)]);
    await h.ends(16, "t1", seenStarting ? 1 : null);
    assert.deepEqual([(await h.get()).state, h.told], ["asking", []], `start seen: ${seenStarting}`);
    // Its own turn doesn't repeat the message, which stands in the turn before.
    await h.begins(17, [18, "t2", { type: "reasoning", text: "Looking it up." }]);
    h.add([20, "t2", said(REAL)]);
    await h.ends(21, "t2", seenStarting ? 17 : null);
    assert.deepEqual([(await h.get()).answer, h.told.length], [REAL, 1]);
    assert.ok(h.told[0]!.text.includes(REAL) && !h.told[0]!.text.includes(REPORT));
  }
});

test("a later turn about something else is no answer either, and the question stays open", async t => {
  const h = await harbour(t);
  await h.begins(1, [0, "t1", typed("Print the timetable")]);
  await h.store.delivered(h.id, iso(13));
  h.add([13, "t1", note(h.id)], [15, "t1", said(REPORT)]);
  await h.ends(16, "t1", 1);
  await h.begins(60, [60, "t2", typed("Now paint the pier")]);
  h.add([70, "t2", tool()], [80, "t2", said("The pier is blue.")]);
  await h.ends(81, "t2", 60);
  assert.deepEqual([(await h.get()).state, h.told], ["asking", []]);
});

test("steered into a running turn: its closing text counts once the agent went on working after the question came", async t => {
  for (const startedAt of [1, null]) {
    const h = await harbour(t);
    await h.begins(1, [0, "t1", typed("Print the timetable")]);
    await h.store.delivered(h.id, iso(13));
    h.add([5, "t1", tool()], [13, "t1", note(h.id)], [14, "t1", said("One moment.")], [16, "t1", tool()], [20, "t1", said(REAL)]);
    await h.ends(21, "t1", startedAt);
    assert.deepEqual([(await h.get()).answer, h.told.length], [REAL, 1]);
  }
});

test("queued for the next turn: the turn that begins with the question answers it, whether its start was seen or not", async t => {
  for (const startedAt of [31, null]) {
    const h = await harbour(t);
    await h.begins(1, [0, "t1", typed("Print the timetable")]);
    h.add([15, "t1", said(REPORT)]);
    await h.ends(16, "t1", 1);
    assert.equal((await h.get()).state, "asking", "not sent yet");
    await h.store.delivered(h.id, iso(30));
    await h.begins(31, [30, "t2", note(h.id)]);
    h.add([40, "t2", said(REAL)]);
    await h.ends(41, "t2", startedAt);
    assert.deepEqual([(await h.get()).answer, h.told.length], [REAL, 1]);
  }
});

/** The agent's chat was taken for its answer, wrongly: the turn began with the question and then spoke of something else. */
async function wronglyAnswered(t: { after(f: () => unknown): void }) {
  const h = await harbour(t);
  await h.store.delivered(h.id, iso(1));
  await h.begins(2, [1, "t1", note(h.id)]);
  h.add([3, "t1", said(REPORT)]);
  await h.ends(4, "t1", 2);
  assert.deepEqual([(await h.get()).state, h.told.length], ["chat", 1]);
  return h;
}

test("the real context_reply after a wrong answer reaches the asker as a correction, once", async t => {
  const h = await wronglyAnswered(t);
  await h.store.done(h.id, "developer");
  await h.reply(60, REAL);
  const r = await h.get();
  assert.deepEqual([r.state, r.answer, unreadAnswer(r), r.done, questionOutcome(r)], ["answered", REAL, true, null, "Answered · corrected"], "news again in Your questions too");
  assert.equal(h.told.length, 2);
  assert.match(h.told[1]!.text, /They asked: When does the last ferry leave\?\n\[thread\] Harbour \(agent pilot\) answered:\n\[thread\] Correction: [^\n]*\n\[thread\] At ten past eleven\./);
  assert.match(h.told[1]!.text, /what you told them before/);
  // With no Assistant to tell them, the same notice goes to their line as it is, marked too.
  assert.equal(straightAnswer(h.told[1]!.text.replace("asked in this chat:", "asked on Telegram:"))?.text, `${CORRECTION}\n${REAL}`);
  await h.reply(61, REAL); await h.sweep(62); await h.restart();
  assert.equal(h.told.length, 2, "the same answer twice is one message");
  await h.reply(90, "At five past eleven.");
  assert.equal(h.told.length, 3, "another correction is news");
});

test("it reaches them after a worker restart, and weeks after the first answer", async t => {
  for (const at of [60, 20 * DAY]) {
    const h = await wronglyAnswered(t);
    await h.restart();
    // Another question in between, whose save lets old entries go.
    h.x.now = T0 + (at - 1) * 1e3;
    await h.store.ask({ workspaceId: "w1", agentId: "pilot", cardKey: null, card: "", target: "agent", ask: "Which pier?", via: "assistant" }, "developer", "pilot"); await h.sweep(at - 1);
    await h.reply(at, REAL);
    assert.deepEqual([h.told.length, h.told[1]?.text.includes(REAL)], [2, true], `${at}`);
    await h.restart(); await h.sweep(at + 8 * DAY);
    assert.equal(h.told.length, 2, "once");
  }
});

test("a withdrawn question stays quiet: no reply to it goes out, not the first, not a different one, over restarts", async t => {
  for (const restarts of [false, true]) {
    const h = await harbour(t), restart = async () => { if (restarts) await h.restart(); };
    await h.store.delivered(h.id, iso(1));
    await h.withdraw(10); await restart();
    for (const [at, text] of [[60, REPORT], [61, REAL], [62, "At five past eleven."]] as const) {
      await h.reply(at, text); await restart();
      const r = await h.get();
      assert.deepEqual([h.told, r.state, r.answer, unreadAnswer(r), !!r.done], [[], "answered", text, false, true], `${text} (restarts: ${restarts})`);
    }
    await h.sweep(20 * DAY);
    assert.deepEqual(h.told, []);
  }
  const quick = await harbour(t);
  await quick.store.delivered(quick.id, iso(1));
  await quick.withdrawnAndReplied(10, REPORT); await quick.reply(60, REAL);
  assert.deepEqual(quick.told, [], "answered before the withdrawal was looked at");
});

test("an answer that went out can't be withdrawn any more, so a later correction still reaches the asker", async t => {
  const h = await harbour(t);
  await h.store.delivered(h.id, iso(1));
  await h.reply(10, REPORT);
  await assert.rejects(h.withdraw(20), /still asking/);
  await h.restart();
  await h.reply(60, REAL);
  assert.deepEqual([h.told.length, h.told[1]?.text.includes(CORRECTION), h.told[1]?.text.includes(REAL)], [2, true, true]);
});

test("saved but not told when the worker stopped, or no Assistant to tell: it goes when it can, and stays unread until then", async t => {
  const h = await wronglyAnswered(t);
  h.x.assistant = false;
  await h.reply(60, REAL);
  assert.deepEqual([h.told.length, unreadAnswer(await h.get())], [1, true], "it shows in Your questions");
  await h.restart();
  assert.equal(h.told.length, 1);
  h.x.assistant = true;
  await h.restart();
  assert.deepEqual([h.told.length, h.told[1]!.text.includes(REAL)], [2, true]);
});

test("a wrong answer nobody was told yet is replaced by the real one: one message", async t => {
  const h = await harbour(t);
  h.x.assistant = false;
  await h.store.delivered(h.id, iso(1));
  await h.begins(2, [1, "t1", note(h.id)]); h.add([3, "t1", said(REPORT)]); await h.ends(4, "t1", 2);
  await h.reply(60, REAL);
  h.x.assistant = true; await h.restart();
  assert.equal(h.told.length, 1); assert.ok(h.told[0]!.text.includes(REAL) && !h.told[0]!.text.includes(REPORT));
});

test("the answer the chat already gave, said again with context_reply, isn't told twice; one after a failed ask is", async t => {
  const h = await harbour(t);
  await h.store.delivered(h.id, iso(1));
  await h.begins(2, [1, "t1", note(h.id)]); h.add([3, "t1", said(REAL)]); await h.ends(4, "t1", 2);
  await h.reply(60, REAL);
  assert.deepEqual([h.told.length, (await h.get()).state], [1, "answered"]);
  const f = await harbour(t);
  await f.store.delivered(f.id, iso(1)); await f.store.gone("pilot", "The agent was archived before it answered."); await f.sweep(2);
  await f.reply(60, REAL);
  assert.deepEqual([f.told.length, f.told[1]?.text.includes(REAL)], [2, true]);
});

test("note_question's answer settles only the question it names, never another one that is open", async t => {
  const h = await harbour(t);
  await h.store.delivered(h.id, iso(1));
  const other = await h.store.note({ workspaceId: "w1", agentId: "pilot", question: "Is the pier painted?", answer: "Yes, blue." });
  assert.deepEqual([other.already, other.request.id === h.id, (await h.get()).state], [false, false, "asking"]);
  const same = await h.store.note({ workspaceId: "w1", agentId: "pilot", question: "when does the last ferry leave", answer: REAL });
  assert.deepEqual([same.already, same.request.id, (await h.get()).answer], [true, h.id, REAL]);
});

test("a short question is only the same in the same words; a longer one may have more around it", async t => {
  const h = await harbour(t);
  await h.store.delivered(h.id, iso(1));
  for (const question of ["When?", "The last ferry?", "leave the last ferry when does"]) {
    const other = await h.store.note({ workspaceId: "w1", agentId: "pilot", question, answer: "No idea." });
    assert.deepEqual([other.already, (await h.get()).state], [false, "asking"], question);
  }
  const longer = await h.store.note({ workspaceId: "w1", agentId: "pilot", question: "One more thing: when does the last ferry leave?", answer: REAL });
  assert.deepEqual([longer.request.id, (await h.get()).answer], [h.id, REAL]);
  const why = await harbour(t), short = (await why.store.ask({ workspaceId: "w1", agentId: "pilot", cardKey: null, card: "", target: "agent", ask: "Why?", via: "assistant" }, "developer", "pilot")).request.id;
  await why.store.delivered(short, iso(1));
  assert.equal((await why.store.note({ workspaceId: "w1", agentId: "pilot", question: "why", answer: "The tide." })).request.id, short, "equal words");
});
