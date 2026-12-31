import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OWED_AGAIN_MS, againText, AGAIN_LINE, chatOfKey, LineOwed, OWED_FILE, OWED_READ_MS, OWED_SETTLE_MS, OWED_START_MS, OWED_STRAIGHT_MS, type LineOwedOptions, type OwedItem, type OwedMessage, type OwedTurnEnd } from "../server/line-owed";
import { channelInput, isUnproven } from "../shared/channel";
import { answerReport } from "../shared/answer-report";
import { decisionReport } from "../shared/decision-report";
import { straightNotice } from "../shared/straight";
import { ownWords } from "../shared/agent-text.mjs";
import { ourSendCanceled } from "../shared/status";
import { tempDir } from "./support/store-temp-dir";

const START = Date.parse("2026-12-24T10:00:00.000Z"), MIN = 60_000;
const QUOTA = "Claude AI usage limit reached|1";

/** An Assistant, a queue and two lines on a clock of their own. Nothing waits for real: `pass` moves the clock and looks. */
async function fixture(t: any, over: Partial<LineOwedOptions> = {}, directory?: string) {
  const dir = directory ?? await tempDir(t, "owed-");
  const f = {
    dir, now: START, agent: "assistant-1" as string | null, turn: null as { at: number | null } | null, away: null as string | null,
    guard: null as { until: number | null } | null, resets: null as number | null, chats: { slack: "D1", telegram: "7" } as Record<string, string | null>,
    items: new Map<string, OwedItem>(), sent: [] as { key: string; text: string; notice: boolean }[], said: [] as { line: string; thread: string | null; text: string; key: string }[], postFails: false,
    straight: [] as { key: string; text: string }[], straightDoes: "sent" as "sent" | "nothing" | "refused" | "fails", stuck: false,
    /** What reading an ended turn once more finds, by its id; nothing: it still can't be read. */
    reads: new Map<string, "worked" | "compacted" | "missed">(), readAgain: [] as string[], joined: [] as (string | null)[], turns: 0,
  };
  const build = () => new LineOwed({
    directory: dir, now: () => f.now, agent: async () => f.agent, turn: () => f.turn, away: async () => f.away, guard: async () => f.guard, resets: async () => f.resets,
    send: async m => { if (f.away) throw new Error(f.away); if (f.items.has(m.key)) return; f.sent.push(m); f.items.set(m.key, { state: "waiting", reason: null, leftAt: null, behind: false, to: null }); },
    item: async key => f.items.get(key) ?? null,
    theirs: async (line, chat) => f.chats[line] === null ? null : f.chats[line] === chat,
    post: async (line, _chat, thread, text, key) => { if (f.postFails) throw new Error("no network"); if (!f.said.some(x => x.key === key)) f.said.push({ line, thread, text, key }); },
    straight: async o => { if (f.straightDoes === "fails") throw new Error("no network"); if (f.straightDoes !== "sent") return f.straightDoes; if (!f.straight.some(x => x.key === o.key)) f.straight.push({ key: o.key, text: o.text }); return "sent"; },
    withdraw: async key => { if (f.stuck) return false; const i = f.items.get(key); if (i?.state === "waiting") f.items.set(key, { ...i, state: "cancelled" }); return i?.state !== "sent"; },
    again: async (_agent, turnId, joined) => { f.readAgain.push(turnId); f.joined.push(joined); return f.reads.get(turnId) ?? null; },
    timeZone: () => "Europe/Paris", ...over,
  });
  let owed = build(); t.after(() => owed.stop());
  const message = (n: number, o: Partial<OwedMessage> = {}): OwedMessage => ({ key: `slack:A1:D1:170000000${n}.000100-170000000${n}.000100`, line: "slack", chat: "D1", thread: `170000000${n}.000100`, text: channelInput({ channel: "slack", name: "", items: [{ kind: "text", text: `question ${n}`, at: 0 }] }), images: [], ...o });
  const look = () => owed.settled();
  return {
    f, message, look,
    /** Hand one over, as the line does. */
    take: async (m: OwedMessage) => { await owed.took(m); if (!f.away) f.items.set(m.key, { state: "waiting", reason: null, leftAt: null, behind: false, to: null }); },
    /** The queue says it reached the chat; an idle Assistant starts its turn. */
    reach: async (key: string, o: Partial<OwedItem> = {}) => { f.items.set(key, { state: "sent", reason: null, leftAt: f.now, behind: false, to: f.agent, ...o }); f.turn ??= { at: f.now }; await look(); },
    end: async (kind: OwedTurnEnd["kind"], why: string | null = null, compacted: boolean | null = false) => { const startedAt = f.turn?.at ?? null, turnId = `turn-${++f.turns}`; f.turn = null; if (compacted === false && !f.reads.has(turnId)) f.reads.set(turnId, "worked"); await owed.turnEnded({ agent: f.agent!, startedAt, endedAt: f.now, kind, why, provider: "claude", turnId, compacted }); },
    /** An earlier turn is told ended while another one runs. */
    stoppedForIt: (startedAt: number) => owed.turnEnded({ agent: f.agent!, startedAt, endedAt: f.now, kind: "canceled", why: null, provider: "claude", turnId: null, compacted: false, forSend: true }),
    spoke: (thread: string | null, line: "slack" | "telegram" = "slack", chat = "D1") => owed.spoke(line, chat, thread),
    pass: async (ms: number) => { f.now += ms; await look(); },
    owns: (key: string) => owed.owns(key),
    restart: async () => { owed.stop(); owed = build(); await owed.start(); },
    kept: async () => (JSON.parse(await readFile(join(dir, OWED_FILE), "utf8")) as { owed: { key: string }[] }).owed.map(o => o.key),
    outage: async () => (JSON.parse(await readFile(join(dir, OWED_FILE), "utf8")) as { outage: unknown }).outage,
  };
}

test("out of usage: one plain line with why and until when, then the message goes again after the reset and is answered once", async t => {
  const { f, message, take, reach, end, pass, kept, spoke } = await fixture(t);
  const m = message(1);
  f.resets = START + 90 * MIN;
  await take(m); assert.deepEqual(await kept(), [m.key], "on disk before it is handed over");
  await reach(m.key); await pass(3_000); await end("failed", QUOTA);
  assert.equal(f.said.length, 0, "a turn that takes its place gets a moment");
  await pass(OWED_SETTLE_MS);
  assert.deepEqual(f.said.map(x => [x.line, x.thread, x.text]), [["slack", m.thread, "The Assistant is out of Claude usage until 12:30. Your message is kept, and it gets answered then. The same goes for anything you write meanwhile."]]);
  await pass(60 * MIN); assert.equal(f.sent.length, 0, "nothing is tried before the reset");
  // Another one while it's out: kept too, and no second line.
  const n = message(2);
  await take(n); await reach(n.key); await end("failed", QUOTA); await pass(OWED_SETTLE_MS); await pass(OWED_START_MS);
  assert.equal(f.said.length, 1);
  await pass(30 * MIN);
  assert.deepEqual(f.sent.map(x => [x.key, x.notice]), [[`${m.key}:again:1`, false], [`${n.key}:again:1`, false]]);
  assert.equal(f.sent[0]!.text, againText(m.text));
  await reach(`${m.key}:again:1`); await reach(`${n.key}:again:1`);
  await spoke(m.thread); await spoke(n.thread); await end("completed");
  assert.deepEqual(await kept(), []);
  await pass(24 * 60 * MIN);
  assert.equal(f.sent.length, 2); assert.equal(f.said.length, 1);
});

test("no reset time known: it goes again after 5, 15, 30 and then every 60 minutes, with one line for all of it", async t => {
  const { f, message, take, reach, end, pass } = await fixture(t);
  const m = message(1), at: number[] = [];
  await take(m); await reach(m.key); await end("failed", "API Error: Overloaded.");
  for (let i = 1; i <= 5; i++) {
    const from = f.now;
    while (f.sent.length < i) { await pass(MIN / 4); assert.ok(f.now - from < 90 * MIN); }
    at.push(Math.round((f.now - from) / MIN));
    await reach(`${m.key}:again:${i}`); await end("failed", "API Error: Overloaded.");
  }
  assert.deepEqual(at, [5, 15, 30, 60, 60]);
  assert.deepEqual(f.said.map(x => x.text), ["The Assistant stopped with an error before it answered (API Error: Overloaded). Your message is kept, and it gets answered once the Assistant can (next try at 11:05). The same goes for anything you write meanwhile."]);
});

test("stopped: its message goes again; one it had answered by then doesn't", async t => {
  const { f, message, take, reach, end, pass, kept, spoke } = await fixture(t);
  const answered = message(1), open = message(2);
  await take(answered); await take(open); await reach(answered.key); await reach(open.key);
  await spoke(answered.thread);
  await end("canceled"); await pass(OWED_SETTLE_MS);
  assert.deepEqual(await kept(), [open.key]);
  assert.match(f.said[0]!.text, /^The Assistant was stopped before it answered\. Your message is kept/);
  await pass(5 * MIN);
  assert.deepEqual(f.sent.map(x => x.key), [`${open.key}:again:1`]);
});

test("it wrote 'on it' and then its turn failed: the message stays owed, the line says it stopped before it finished, and it goes again", async t => {
  for (const [why, resets, line] of [
    [QUOTA, START + 90 * MIN, "The Assistant is out of Claude usage until 12:30, and stopped before it finished. Your message is kept, and it gets finished then. The same goes for anything you write meanwhile."],
    ["API Error: Overloaded.", null, "The Assistant stopped with an error before it finished (API Error: Overloaded). Your message is kept, and it gets finished once the Assistant can (next try at 11:05). The same goes for anything you write meanwhile."],
  ] as const) {
    const { f, message, take, reach, end, pass, kept, spoke } = await fixture(t);
    const m = message(1); f.resets = resets;
    await take(m); await reach(m.key); await spoke(m.thread); await end("failed", why); await pass(OWED_SETTLE_MS);
    assert.deepEqual([await kept(), f.said.map(x => [x.thread, x.text])], [[m.key], [[m.thread, line]]]);
    await pass(resets ? 91 * MIN : 5 * MIN);
    assert.deepEqual(f.sent.map(x => [x.key, x.text]), [[`${m.key}:again:1`, againText(m.text)]]);
    // It had said everything the first time: it writes nothing more, and its finished turn settles the message.
    await reach(`${m.key}:again:1`); await end("completed");
    assert.deepEqual([await kept(), f.said.length], [[], 1]);
  }
  assert.match(AGAIN_LINE, /before it finished\. Don't repeat what you already did or wrote; if you had already answered in full, write nothing more\.$/);
});

test("stopped a second time: it isn't sent again, and one line says so; the next message starts afresh", async t => {
  const { f, message, take, reach, end, pass, kept } = await fixture(t);
  const m = message(1), n = message(2);
  for (const x of [m, n]) { await take(x); await reach(x.key); }
  await end("canceled"); await pass(OWED_SETTLE_MS); await pass(5 * MIN); assert.equal(f.sent.length, 2);
  await reach(`${m.key}:again:1`); await reach(`${n.key}:again:1`); await end("canceled"); await pass(OWED_SETTLE_MS);
  assert.deepEqual(await kept(), []);
  assert.deepEqual(f.said.slice(1).map(x => [x.thread, x.text]), [m, n].map(x => [x.thread, "The Assistant was stopped again before it answered, so your message isn't sent to it again. Write again to have it answered."]));
  await pass(24 * 60 * MIN); assert.deepEqual([f.sent.length, f.said.length], [2, 3]);
  const next = message(3); await take(next); await reach(next.key); await end("canceled"); await pass(OWED_SETTLE_MS);
  assert.deepEqual([await kept(), f.said.length], [[next.key], 4], "a new message is kept, and its line is said");
});

test("stopped twice in one chat without threads: one line for both messages", async t => {
  const { f, message, take, reach, end, pass, kept } = await fixture(t);
  const two = [1, 2].map(i => message(i, { key: `telegram:9:7:4${i}-4${i}`, line: "telegram", chat: "7", thread: null }));
  for (const x of two) { await take(x); await reach(x.key); }
  await end("canceled"); await pass(OWED_SETTLE_MS); await pass(5 * MIN);
  for (const x of two) await reach(`${x.key}:again:1`);
  await end("canceled"); await pass(OWED_SETTLE_MS);
  assert.deepEqual([await kept(), f.said.length], [[], 2]);
});

test("the second stop counts when another turn follows it, and across a restart", async t => {
  const { f, message, take, reach, end, pass, restart, kept } = await fixture(t);
  const m = message(1);
  await take(m); await reach(m.key); await end("canceled"); f.turn = { at: f.now + 100 }; await pass(MIN); await end("completed");
  await restart(); await reach(`${m.key}:again:1`); await end("canceled"); f.turn = { at: f.now + 100 }; await pass(MIN);
  f.postFails = true; await end("completed"); await restart();
  assert.deepEqual([await kept(), f.sent.length, f.said.length], [[], 1, 0]);
  f.turn = { at: f.now }; await end("completed"); f.postFails = false; await pass(MIN); // a line that couldn't be posted still goes, after another good turn too
  assert.match(f.said.at(-1)!.text, /^The Assistant was stopped again before it answered/);
});

test("only a person's stop counts: Follow-up's own next message, Session Guard and an error don't", async t => {
  const { f, message, take, reach, end, stoppedForIt, pass, kept } = await fixture(t);
  const m = message(1); let i = 0;
  const again = async () => { i++; for (let k = 0; k < 90 && f.sent.length < i; k++) await pass(MIN); assert.equal(f.sent.length, i, "it goes again"); f.now += 5_000; await reach(`${m.key}:again:${i}`); };
  await take(m); await reach(m.key);
  for (let k = 0; k < 2; k++) { const at = f.turn!.at!; f.now += 1_000; f.turn = { at: f.now }; await stoppedForIt(at); await end("completed"); await again(); }
  f.guard = { until: null }; await end("canceled"); await pass(OWED_SETTLE_MS); f.guard = null; await again();
  await end("failed", "API Error: Overloaded."); await again();
  await end("canceled"); await pass(OWED_SETTLE_MS);
  assert.deepEqual(await kept(), [m.key], "the first real stop");
  await again(); await end("canceled"); await pass(OWED_SETTLE_MS);
  assert.deepEqual(await kept(), []);
});

test("a Stop just after Follow-up's send is the person's when that send started the turn", async () => {
  const sent = START, end = sent + 6_000;
  assert.equal(ourSendCanceled(sent, end, sent + 900), false, "it stopped the turn the send began");
  assert.equal(ourSendCanceled(sent, end, sent - MIN), true, "a send into a running turn");
  assert.equal(ourSendCanceled(sent, end, 0), true, "a newer turn took its place");
  assert.equal(ourSendCanceled(sent, end, null), true, "not known when it started");
  assert.match(await readFile(new URL("../index.server.ts", import.meta.url), "utf8"), /forSend: event\.outcome\.kind === "canceled" && ourSendCanceled\(queue\.lastSendTo\(event\.agent\.id\), endedAt, startedAt\)/);
});

test("an agent's answer stopped twice says what to do in its own words", async t => {
  const { f, message, take, reach, end, pass, kept } = await fixture(t);
  const m = message(1, { key: "answer:ctx-1", notice: true });
  await take(m); await reach(m.key); await end("canceled"); await pass(OWED_SETTLE_MS); await pass(5 * MIN);
  await reach("answer:ctx-1:again:1"); await end("canceled"); await pass(OWED_SETTLE_MS);
  assert.deepEqual([await kept(), f.said.at(-1)!.text], [[], "The Assistant was stopped again before it told you an answer you asked for, so the answer isn't sent to it again. Ask it again to get it."]);
});

test("a stopped turn another one follows says nothing, and what it left goes as soon as that one ends", async t => {
  const { f, message, take, reach, end, pass } = await fixture(t);
  const m = message(1);
  await take(m); await reach(m.key); await end("canceled");
  f.turn = { at: f.now + 100 }; await pass(10 * MIN);
  assert.deepEqual([f.said.length, f.sent.length], [0, 0]);
  await end("completed");
  assert.deepEqual([f.said.length, f.sent.map(x => x.key)], [0, [`${m.key}:again:1`]]);
});

test("off, or on another host: said after two minutes, and the line's own retry hands it over when it's back", async t => {
  const { f, message, take, reach, end, pass, kept } = await fixture(t);
  f.away = "The Assistant is off. Turn it on in Follow-up settings."; f.agent = null;
  const m = message(1), tg = message(2, { key: "telegram:9:7:41-41", line: "telegram", chat: "7", thread: null });
  await take(m); await take(tg);
  await pass(OWED_START_MS - 1); assert.equal(f.said.length, 0);
  await pass(1);
  assert.deepEqual(f.said.map(x => [x.line, x.thread]), [["slack", m.thread], ["telegram", null]], "once on each line");
  assert.equal(f.said[0]!.text, "The Assistant is off. Turn it on in Follow-up settings. Your message is kept, and it gets answered once the Assistant can. The same goes for anything you write meanwhile.");
  await pass(60 * MIN); assert.equal(f.said.length, 2); assert.equal(f.sent.length, 0);
  f.away = null; f.agent = "assistant-2";
  await take(m); await reach(m.key); await take(tg); await reach(tg.key); await end("completed");
  assert.deepEqual(await kept(), []);
});

test("busy with something else: once per turn that the message is next; its own long turn says nothing", async t => {
  const { f, message, take, reach, end, pass, kept } = await fixture(t);
  f.turn = { at: START - 5 * MIN };
  const a = message(1), b = message(2);
  await take(a); await reach(a.key); await pass(30_000); await take(b); await reach(b.key);
  await pass(OWED_START_MS);
  assert.deepEqual(f.said.map(x => [x.thread, x.text]), [[a.thread, "The Assistant is still busy with something else. Your message is next."]]);
  await end("completed"); assert.deepEqual(await kept(), []);
  const c = message(3); await take(c); await reach(c.key); await pass(40 * MIN);
  assert.equal(f.said.length, 1);
});

test("a message that joined a turn that only compacted still waits for its answer", async t => {
  const { f, message, take, reach, end, kept, pass } = await fixture(t);
  f.turn = { at: START - MIN };
  const m = message(1); await take(m); await reach(m.key); await pass(1_000);
  await end("completed", null, true); assert.deepEqual(await kept(), [m.key]);
  f.turn = { at: f.now + 5 }; await pass(1_000); await end("completed");
  assert.deepEqual(await kept(), []);
});

test("a finished turn that couldn't be read answers nothing by itself: the compaction it was leaves the message waiting for its answer", async t => {
  const { f, message, take, reach, end, kept, pass, restart } = await fixture(t);
  f.turn = { at: START - MIN };
  const m = message(1); await take(m); await reach(m.key); await pass(1_000);
  await end("completed", null, null); assert.deepEqual(await kept(), [m.key], "an unread turn proves nothing");
  await restart(); assert.deepEqual(await kept(), [m.key]);
  f.turn = { at: f.now + 5 }; await pass(1_000); await end("completed");
  assert.deepEqual(await kept(), []); await pass(24 * 60 * MIN);
  assert.equal(f.sent.length, 0); assert.equal(f.said.length, 0);
});

test("a finished turn that couldn't be read, with something written in that conversation: answered, and never sent again", async t => {
  const { f, message, take, reach, end, kept, pass, spoke } = await fixture(t);
  const m = message(1); await take(m); await reach(m.key); await spoke(m.thread); await pass(1_000);
  await end("completed", null, null); assert.deepEqual(await kept(), []);
  await pass(24 * 60 * MIN); assert.equal(f.sent.length, 0); assert.equal(f.said.length, 0);
});

test("a finished turn read a little later, also after a restart: work in it answers the message, and nothing is said or sent", async t => {
  const { f, message, take, reach, end, kept, pass, restart } = await fixture(t);
  const m = message(1); await take(m); await reach(m.key); await pass(5 * MIN);
  await end("completed", null, null); await pass(OWED_READ_MS); assert.deepEqual(f.readAgain, ["turn-1"]);
  await pass(1_000); assert.equal(f.readAgain.length, 1, "not on every look");
  await restart(); f.reads.set("turn-1", "worked"); await pass(OWED_READ_MS);
  assert.deepEqual(await kept(), []); await pass(24 * 60 * MIN);
  assert.equal(f.sent.length, 0); assert.equal(f.said.length, 0);
});

test("a turn read a little later that only compacted: the message goes again", async t => {
  const { f, message, take, reach, end, pass, kept } = await fixture(t);
  const m = message(1); await take(m); await reach(m.key); await pass(1_000);
  await end("completed", null, null); f.reads.set("turn-1", "compacted");
  for (let i = 0; i < 40 && !f.sent.length; i++) await pass(MIN / 4);
  assert.deepEqual(f.sent.map(x => x.key), [`${m.key}:again:1`]);
  await reach(`${m.key}:again:1`); await end("completed"); assert.deepEqual(await kept(), []);
});

test("a finished turn that never can be read: the message goes again once it's clear, with the line that keeps an answer from being repeated, and less often each time", async t => {
  const { f, message, take, reach, end, pass, kept } = await fixture(t);
  const m = message(1), after: number[] = []; let key = m.key;
  await take(m);
  for (let i = 1; i <= 3; i++) {
    await reach(key); await pass(1_000); await end("completed", null, null);
    const from = f.now;
    while (f.sent.length < i) { await pass(MIN / 4); assert.ok(f.now - from < 90 * MIN); }
    after.push(Math.round((f.now - from) / MIN)); key = `${m.key}:again:${i}`;
  }
  assert.deepEqual(after, [2, 17, 32]);
  assert.equal(f.sent[0]!.text, againText(m.text)); assert.equal(f.said.length, 0, "the Assistant is there: nothing to report");
  await reach(key); await end("completed"); assert.deepEqual(await kept(), []);
});

test("its turn couldn't be read and the next one fails: what the first one did still counts", async t => {
  const { f, message, take, reach, end, pass, kept } = await fixture(t);
  const m = message(1); await take(m); await reach(m.key); await pass(1_000); await end("completed", null, null);
  f.turn = { at: f.now + 5 }; await pass(1_000); await end("failed", "API Error: Overloaded.");
  f.reads.set("turn-1", "worked"); await pass(OWED_READ_MS);
  assert.deepEqual(await kept(), []); await pass(24 * 60 * MIN); assert.equal(f.sent.length, 0); assert.equal(f.said.length, 0);
});

test("a message Paseo queued behind the running turn isn't answered by that turn's end", async t => {
  const { f, message, take, reach, end, kept, pass } = await fixture(t);
  f.turn = { at: START - MIN };
  const m = message(1); await take(m); await reach(m.key, { behind: true }); await pass(1_000);
  await end("completed"); assert.deepEqual(await kept(), [m.key]);
  f.turn = { at: f.now + 5 }; await pass(1_000); await end("completed");
  assert.deepEqual(await kept(), []);
});

test("a message that joined a running turn is answered by that turn only if the Assistant read it there; else its own turn answers it", async t => {
  for (const read of ["worked", "missed"] as const) {
    const { f, message, take, reach, end, kept, pass, restart } = await fixture(t);
    f.turn = { at: START - 10 * MIN };
    const m = message(1); await take(m); await reach(m.key); await pass(5 * MIN); const said = f.said.length;
    f.reads.set("turn-1", read); await end("completed");
    assert.deepEqual([await kept(), f.joined], [read === "worked" ? [] : [m.key], [m.text]]);
    if (read === "worked") continue;
    await restart(); await pass(1_000);
    f.turn = { at: f.now }; await pass(MIN); await end("completed"); assert.deepEqual(await kept(), []);
    await pass(24 * 60 * MIN); assert.deepEqual([f.sent.length, f.said.length], [0, said], "nothing is said or sent about it");
  }
});

test("a message its turn never read, and no turn follows: it goes again, and nothing is said", async t => {
  const { f, message, take, reach, end, pass, restart, outage } = await fixture(t);
  f.turn = { at: START - 10 * MIN };
  const m = message(1); await take(m); await reach(m.key); await pass(MIN); f.reads.set("turn-1", "missed"); await end("completed");
  await pass(OWED_START_MS - 1_000); assert.equal(f.sent.length, 0, "its own turn gets a moment to start");
  await restart(); assert.equal(f.sent.length, 0, "a restart in between changes nothing");
  await pass(1_000); assert.deepEqual(f.sent.map(x => x.key), [`${m.key}:again:1`]);
  // Sent into another running turn: looked for by the words it has there. Missed each time, it goes less and less often.
  const after: number[] = [];
  for (let i = 1; i <= 3; i++) {
    f.turn = { at: f.now - MIN }; await reach(`${m.key}:again:${i}`); await pass(1_000); f.reads.set(`turn-${i + 1}`, "missed"); await end("completed");
    const from = f.now; assert.equal(f.joined.at(-1), againText(m.text));
    while (f.sent.length === i) { await pass(MIN / 4); assert.ok(f.now - from < 90 * MIN); }
    after.push(Math.round((f.now - from) / MIN));
  }
  assert.deepEqual(after, [17, 32, 62]);
  assert.deepEqual([f.said, await outage()], [[], null], "the Assistant is there: nothing is said, and no outage begins");
});

test("a message missed twice is answered by a turn that starts while it waits to go again", async t => {
  const { f, message, take, reach, end, pass, kept } = await fixture(t);
  const m = message(1); await take(m);
  for (const [i, key] of [m.key, `${m.key}:again:1`].entries()) {
    f.turn = { at: f.now - MIN }; await reach(key); await pass(1_000); f.reads.set(`turn-${i + 1}`, "missed"); await end("completed");
    if (!i) await pass(OWED_START_MS);
  }
  await pass(10 * MIN); f.turn = { at: f.now }; await pass(MIN); await end("completed");
  assert.deepEqual(await kept(), []); await pass(24 * 60 * MIN); assert.deepEqual([f.sent.length, f.said.length], [1, 0]);
});

test("a message that joined a turn that wrote in its conversation afterwards is answered without another read", async t => {
  const { f, message, take, reach, end, spoke, kept, pass } = await fixture(t);
  f.turn = { at: START - 10 * MIN };
  const m = message(1); await take(m); await reach(m.key); await pass(MIN); await spoke(m.thread); await end("completed");
  assert.deepEqual([await kept(), f.readAgain], [[], []]);
});

test("a message Paseo queued behind a long turn gets its moment to start when that one ends: no line, and it isn't sent again", async t => {
  const { f, message, take, reach, end, kept, pass } = await fixture(t);
  f.turn = { at: START - MIN };
  const m = message(1); await take(m); await reach(m.key, { behind: true }); await pass(10 * MIN); const said = f.said.length;
  await end("completed"); await pass(1_000); f.turn = { at: f.now }; await pass(MIN); await end("completed");
  assert.deepEqual([await kept(), f.sent.length, f.said.length], [[], 0, said]);
});

test("the end of a turn that is still being read isn't known yet: no line, and the message isn't sent again", async t => {
  for (const reading of [2_000, OWED_START_MS - 1_000]) {
    const { f, message, take, reach, end, kept, pass } = await fixture(t);
    f.turn = { at: START - 10 * MIN };
    const m = message(1); await take(m); await reach(m.key); await pass(5 * MIN); const said = f.said.length, at = f.turn.at;
    f.turn = null; await pass(0); await pass(reading); // Paseo says the turn is over; its rows aren't read yet
    assert.deepEqual([await kept(), f.sent.length, f.said.length], [[m.key], 0, said]);
    f.turn = { at }; await end("completed");
    await pass(24 * 60 * MIN); assert.deepEqual([await kept(), f.sent.length, f.said.length], [[], 0, said]);
  }
});

test("a turn whose end never comes: after two minutes the message goes again, also when the worker restarted in between", async t => {
  for (const restarted of [false, true]) {
    const { f, message, take, reach, kept, pass, restart } = await fixture(t);
    f.turn = { at: START - 10 * MIN };
    const m = message(1); await take(m); await reach(m.key); await pass(5 * MIN); const said = f.said.length;
    f.turn = null; await pass(0); // the read hangs, fails, or the agent is gone: nobody tells its end
    if (restarted) await restart();
    await pass(OWED_START_MS); await pass(OWED_AGAIN_MS[0]!);
    assert.deepEqual([f.sent.map(x => x.key), f.said.length, await kept()], [[`${m.key}:again:1`], said + 1, [m.key]]);
  }
});

test("an end told after those two minutes still counts: the message that turn answered isn't sent again", async t => {
  const { f, message, take, reach, end, kept, pass } = await fixture(t);
  const at = START - 10 * MIN; f.turn = { at };
  const m = message(1); await take(m); await reach(m.key); await pass(5 * MIN);
  f.turn = null; await pass(0); await pass(OWED_START_MS); const said = f.said.length;
  f.now -= OWED_START_MS; f.turn = { at }; const told = end("completed"); f.now += OWED_START_MS; await told;
  await pass(24 * 60 * MIN); assert.deepEqual([await kept(), f.sent.length, f.said.length], [[], 0, said]);
});

test("a turn Paseo stopped to make room for the message isn't the message's: nothing is said and it isn't sent again", async t => {
  for (const startedAt of [START - MIN, 0]) { // told ended before, or after, the message's own turn started
    const { f, message, take, reach, stoppedForIt, end, kept, pass } = await fixture(t);
    f.turn = { at: START - MIN };
    const m = message(1); await take(m); f.now += 1_000; await reach(m.key);
    f.turn = { at: f.now + 50 }; await stoppedForIt(startedAt); await pass(5 * MIN);
    assert.deepEqual([f.said.length, f.sent.length, await kept()], [0, 0, [m.key]]);
    await end("completed"); assert.deepEqual([await kept(), f.sent.length], [[], 0]);
  }
});

test("Session Guard holds it: until when, nothing is sent while it does, and the turn it resumes counts", async t => {
  const { f, message, take, reach, end, pass, kept } = await fixture(t);
  const m = message(1);
  await take(m); await reach(m.key); f.guard = { until: START + 3 * 60 * MIN }; await end("canceled"); await pass(OWED_SETTLE_MS);
  assert.equal(f.said[0]!.text, "The Assistant is paused at its usage limit until 14:00. Your message is kept, and it gets answered then. The same goes for anything you write meanwhile.");
  for (let i = 0; i < 36; i++) await pass(5 * MIN);
  assert.equal(f.sent.length, 0);
  f.guard = null; f.turn = { at: f.now }; await pass(10 * MIN); await end("completed");
  assert.deepEqual([await kept(), f.sent.length], [[], 0]);
});

test("Session Guard lets go and nothing resumes: it goes again", async t => {
  const { f, message, take, reach, end, pass } = await fixture(t);
  const m = message(1);
  await take(m); await reach(m.key); f.guard = { until: null }; await end("canceled"); await pass(OWED_SETTLE_MS);
  f.guard = null; await pass(5 * MIN); assert.equal(f.sent.length, 0); await pass(MIN);
  assert.deepEqual(f.sent.map(x => x.key), [`${m.key}:again:1`]);
});

test("a restart at any point keeps what is owed, says nothing twice and sends nothing twice", async t => {
  const x = await fixture(t), { f, message, take, reach, end, pass, restart, kept } = x;
  const m = message(1);
  await take(m); await restart(); await reach(m.key); await end("failed", QUOTA); await restart();
  await pass(OWED_SETTLE_MS); await restart(); await pass(MIN);
  assert.equal(f.said.length, 1);
  await pass(5 * MIN); await restart(); await pass(MIN);
  assert.deepEqual(f.sent.map(s => s.key), [`${m.key}:again:1`]);
  // The turn that had it ended while this worker didn't run: unseen, so it goes again rather than being forgotten.
  await reach(`${m.key}:again:1`); f.turn = null; await restart(); await pass(OWED_START_MS); await pass(15 * MIN);
  assert.deepEqual(f.sent.map(s => s.key), [`${m.key}:again:1`, `${m.key}:again:2`]);
  await reach(`${m.key}:again:2`); await end("completed"); await restart();
  assert.deepEqual(await kept(), []);
  await take(m); assert.deepEqual(await kept(), [], "a hand-over tried again after its answer isn't owed again");
});

test("a turn that ends before the queue says the message left still counts", async t => {
  const { f, message, take, end, pass, look, kept } = await fixture(t);
  const m = message(1);
  await take(m); f.now += 1_000; const left = f.now; f.turn = { at: f.now + 10 }; f.now += 500; await end("failed", QUOTA);
  f.items.set(m.key, { state: "sent", reason: null, leftAt: left, behind: false, to: f.agent }); await look();
  await pass(OWED_SETTLE_MS); assert.equal(f.said.length, 1); assert.deepEqual(await kept(), [m.key]);
});

test("a turn that fails at once, told ended before it's told started, still counts for a message Paseo had queued", async t => {
  const { f, message, take, end, pass } = await fixture(t);
  const m = message(1);
  await take(m); f.now += 100; f.turn = null;
  f.items.set(m.key, { state: "sent", reason: null, leftAt: f.now, behind: true, to: f.agent });
  f.now += 100; await end("failed", QUOTA); await pass(OWED_SETTLE_MS);
  assert.equal(f.said.length, 1); await pass(5 * MIN); assert.equal(f.sent.length, 1);
});

test("the Assistant was archived before it got the message: the next one gets it, without a line", async t => {
  const { f, message, take, look } = await fixture(t);
  const m = message(1);
  await take(m); f.items.set(m.key, { state: "gone", reason: "The agent was archived, so the message wasn't sent.", leftAt: null, behind: false, to: null });
  f.agent = null; await look();
  assert.deepEqual([f.sent.map(x => x.key), f.said.length], [[`${m.key}:again:1`], 0]);
});

test("a line that can't be posted goes later; a line that is someone else's now gets nothing and nothing goes again", async t => {
  const { f, message, take, reach, end, pass, kept } = await fixture(t);
  const m = message(1);
  await take(m); await reach(m.key); f.postFails = true; await end("failed", QUOTA); await pass(OWED_SETTLE_MS);
  assert.equal(f.said.length, 0); f.postFails = false; await pass(MIN); assert.equal(f.said.length, 1);
  f.chats.slack = null; await pass(60 * MIN); assert.deepEqual([await kept(), f.sent.length], [[m.key], 0], "not connected: it waits");
  f.chats.slack = "D2"; await pass(60 * MIN);
  assert.deepEqual([await kept(), f.sent.length, f.said.length], [[], 0, 1]);
});

test("an agent's answer for the line is kept the same way, and goes again as a notice", async t => {
  const { f, message, take, reach, end, pass } = await fixture(t);
  const m = message(1, { key: "answer:ctx-1", notice: true, text: "Follow-up notice: an answer for the developer, asked on Slack in thread 1700000001.000100:\n[thread] They asked: x" });
  await take(m); await reach(m.key); await end("failed", QUOTA); await pass(OWED_SETTLE_MS);
  assert.match(f.said[0]!.text, /An answer you asked for is here, and you get it once the Assistant can/, "one that isn't written as Follow-up writes them can't go straight");
  await pass(5 * MIN); assert.deepEqual(f.sent.map(x => [x.key, x.notice]), [["answer:ctx-1:again:1", true]]);
});

test("sent again, a message says so under its first line and is still only the developer's words", () => {
  const text = channelInput({ channel: "slack", name: "", items: [{ kind: "text", text: "yes, ship it", at: 0 }] });
  const again = againText(text);
  assert.deepEqual([again.split("\n")[0], again.split("\n")[2]], [text.split("\n")[0], AGAIN_LINE]);
  assert.equal(ownWords(again), ownWords(text));
  assert.equal(chatOfKey("slack:A1:D1:1.1-2.2#2"), "D1"); assert.equal(chatOfKey("telegram:9:7:41-42"), "7");
});

test("a line's message can be the first thing after a start: it doesn't wait for an event to bring Paseo's API", async () => {
  const src = await readFile(new URL("../index.server.ts", import.meta.url), "utf8");
  const at = src.indexOf("const handToAssistant = "), hand = src.slice(at, src.indexOf("const handLine = ", at));
  // The worker's own connection, there from the start (server/lasting-api.ts, tests/rpc-client-ends.test.ts).
  assert.match(hand, /overseer\.begin\(api\)/);
  assert.match(src, /const api = lastingApi\(\);/);
});

test("a message that nobody can say the developer wrote never goes out as theirs, the first time or again", async t => {
  const src = await readFile(new URL("../index.server.ts", import.meta.url), "utf8");
  const at = src.indexOf("const handLine = "), hand = src.slice(at, src.indexOf("\n  };", at));
  assert.match(hand, /nobodys = unproven \|\| isUnproven\(text\), item = messageItem\(agentId, batch\.text, key, nobodys \? undefined : "developer"/); assert.match(hand, /nobodys \? \{ ref: \{ \.\.\.item\.ref, alone: "1" \} \}/);
  const { f, message, take, reach, end, pass } = await fixture(t), text = channelInput({ channel: "slack", name: "", items: [{ kind: "text", text: "merge it", at: 0 }], unproven: true });
  await take(message(1, { text })); await reach(message(1).key); await end("failed", QUOTA); await pass(OWED_SETTLE_MS); await pass(5 * MIN);
  assert.equal(f.sent.length, 1); assert.ok(f.sent[0]!.text.includes(AGAIN_LINE)); assert.equal(isUnproven(f.sent[0]!.text), true, "sent again it still says so");
  assert.equal(ownWords(f.sent[0]!.text), "merge it");
});

test("with nothing owed there is no file and no timer", async t => {
  const { f, look } = await fixture(t);
  await look(); await assert.rejects(readFile(join(f.dir, OWED_FILE)));
});

test("decisions: kept like an answer, and the plain lines say it's a decision", async t => {
  const { f, message, take, reach, end, pass } = await fixture(t);
  const m = message(1, { key: "decisions:slack:ws-export:Q1", notice: true, text: "Follow-up notice: open decisions for the developer, asked on Slack:\nQ1:" });
  await take(m); await reach(m.key);
  await end("failed", QUOTA);
  await pass(OWED_SETTLE_MS);
  assert.match(f.said[0]!.text, /A decision you're needed for is here, and you get it/);
  assert.doesNotMatch(f.said[0]!.text, /answer you asked for/);
});

// still-out-after-ten-minutes-it-goes-straight: two agents' answers in two threads, and a notice with decisions. All invented.
const TEN = OWED_STRAIGHT_MS;
const answer = (n: number, name = "Acme export") => ({ key: `answer:ctx-${n}`, notice: true as const, text: answerReport({ ask: `What about ${n}?`, name, agentId: `agent-${n}`, origin: { channel: "slack", thread: `170000000${n}.000100` }, event: { kind: "answered", answer: `Answer ${n}.` } }) });
const decision = (thread: string) => ({ key: "decisions:slack:ws-export:Q1", notice: true as const, text: decisionReport({ line: "slack", items: [{ id: "Q1", workspaceId: "ws-export", name: "Acme export", agentId: "agent-1", thread, link: null, title: "Which format?", question: "CSV or JSON?", options: [{ letter: "A", label: "CSV" }], recommend: null, links: [], cards: [], hasText: false }] }) });

test("still out after ten minutes: each waiting answer goes straight once, and the Assistant is told so when it's back", async t => {
  const { f, message, take, reach, end, pass, kept } = await fixture(t);
  f.resets = START + 90 * MIN;
  const a = message(1, answer(1)), b = message(2, answer(2, "Acme billing")), own = message(3);
  for (const m of [a, b, own]) { await take(m); await reach(m.key); }
  await end("failed", QUOTA); await pass(OWED_SETTLE_MS);
  assert.equal(f.said[0]!.text, "The Assistant is out of Claude usage until 12:30. An answer you asked for is here, and you get it in about ten minutes at the latest. Anything you write meanwhile is kept, and gets answered then.");
  await pass(TEN - 1_000); assert.equal(f.straight.length, 0);
  await pass(1_000);
  assert.deepEqual(f.straight.map(x => x.key), [a.key, b.key], "their own message isn't an answer: it waits");
  await pass(20 * MIN); assert.deepEqual([f.straight.length, f.said.length, f.sent.length], [2, 1, 0]);
  assert.deepEqual(await kept(), [a.key, b.key, own.key], "the Assistant still hears of them");
  // An answer that comes during the same outage waits only until it's clear that it doesn't start.
  await pass(65 * MIN);
  assert.deepEqual(f.sent.map(x => x.key), [a, b, own].map(m => `${m.key}:again:1`));
  assert.equal(f.sent[0]!.text, straightNotice(a.text)); assert.equal(f.sent[2]!.text, againText(own.text));
  for (const m of [a, b, own]) await reach(`${m.key}:again:1`);
  await end("completed"); assert.deepEqual(await kept(), []);
  await pass(24 * 60 * MIN); assert.deepEqual([f.straight.length, f.sent.length], [2, 3]);
});

test("one that still waits in the queue is taken out before it goes straight, and what it's told replaces it", async t => {
  const { f, message, take, pass, reach, end, kept } = await fixture(t);
  const m = message(1, decision("1700000001.000100"));
  await take(m); await pass(OWED_START_MS); assert.match(f.said[0]!.text, /A decision you're needed for is here, and you get it in about ten minutes at the latest\./);
  f.stuck = true; await pass(TEN); assert.equal(f.straight.length, 0, "it is on its way this moment: not both");
  f.stuck = false; await pass(MIN);
  assert.deepEqual([f.straight.length, f.items.get(m.key)!.state, f.sent.map(x => [x.key, x.text, x.notice])], [1, "cancelled", [[`${m.key}:again:1`, straightNotice(m.text), true]]]);
  await pass(60 * MIN); assert.deepEqual([f.straight.length, f.sent.length, f.said.length], [1, 1, 1]);
  await reach(`${m.key}:again:1`); await end("completed"); assert.deepEqual(await kept(), []);
});

test("later in the same outage an answer goes straight as soon as the Assistant doesn't start on it", async t => {
  const { f, message, take, reach, end, pass } = await fixture(t);
  f.resets = START + 5 * 60 * MIN;
  const own = message(1), late = message(2, answer(2));
  await take(own); await reach(own.key); await end("failed", QUOTA); await pass(OWED_SETTLE_MS); await pass(60 * MIN);
  await take(late); await pass(OWED_START_MS - 1_000); assert.equal(f.straight.length, 0);
  await pass(1_000); assert.deepEqual(f.straight.map(x => x.key), [late.key]);
});

test("back within ten minutes, busy, or already telling them: nothing goes straight", async t => {
  { // back in time
    const { f, message, take, reach, end, pass, kept } = await fixture(t), m = message(1, answer(1));
    await take(m); await reach(m.key); await end("failed", "API Error: Overloaded."); await pass(OWED_SETTLE_MS); await pass(5 * MIN);
    await reach(`${m.key}:again:1`); await pass(30 * MIN); assert.equal(f.straight.length, 0, "its turn on it runs");
    await end("completed"); assert.deepEqual([await kept(), f.straight.length], [[], 0]);
  }
  { // a long turn on something else
    const { f, message, take, pass } = await fixture(t), m = message(1, answer(1));
    f.turn = { at: START - MIN }; await take(m); await pass(60 * MIN);
    assert.deepEqual([f.straight.length, f.said.length], [0, 0]);
  }
  { // it wrote there after it had the answer, then failed, and failed again
    const { f, message, take, reach, spoke, end, pass } = await fixture(t), m = message(1, answer(1));
    await take(m); await reach(m.key); await spoke(m.thread); await end("failed", "API Error: Overloaded."); await pass(OWED_SETTLE_MS); await pass(5 * MIN);
    await reach(`${m.key}:again:1`); await end("failed", "API Error: Overloaded."); await pass(OWED_SETTLE_MS); await pass(12 * MIN);
    assert.equal(f.straight.length, 0);
  }
});

test("nothing left to decide: nothing goes, and the Assistant isn't told either", async t => {
  const { f, message, take, pass, kept } = await fixture(t), m = message(1, decision("1700000001.000100"));
  f.straightDoes = "nothing"; await take(m); await pass(OWED_START_MS); await pass(TEN);
  assert.deepEqual([await kept(), f.straight.length, f.sent.length, f.items.get(m.key)!.state], [[], 0, 0, "cancelled"]);
});

test("the line's filter drops it: the Assistant still gets it as it was, and it isn't tried again", async t => {
  const { f, message, take, pass } = await fixture(t), m = message(1, answer(1));
  f.straightDoes = "refused"; await take(m); await pass(OWED_START_MS); await pass(TEN);
  assert.deepEqual(f.sent.map(x => [x.key, x.text]), [[`${m.key}:again:1`, againText(m.text)]]);
  f.straightDoes = "sent"; await pass(60 * MIN); assert.equal(f.straight.length, 0);
});

test("a restart or a failed send in between: it goes once, then the Assistant is told once", async t => {
  const { f, message, take, pass, restart, kept } = await fixture(t), m = message(1, answer(1));
  await take(m); await pass(OWED_START_MS); f.straightDoes = "fails"; await pass(TEN);
  assert.deepEqual([f.straight.length, f.sent.length, await kept()], [0, 0, [m.key]]);
  await restart(); assert.deepEqual(await kept(), [m.key], "taken out of the queue by Follow-up, not cancelled by the developer");
  f.straightDoes = "sent"; await pass(MIN); await restart(); await pass(30 * MIN);
  assert.deepEqual([f.straight.length, f.sent.map(x => x.key)], [1, [`${m.key}:again:1`]]);
});

test("off when the answer comes: it goes straight, and the hand-over tried again later doesn't bring it twice", async t => {
  const { f, message, take, pass, owns, look } = await fixture(t), m = message(1, answer(1));
  f.away = "The Assistant is off. Turn it on in Follow-up settings."; f.agent = null;
  await take(m); assert.equal(owns(m.key), false);
  await pass(OWED_START_MS); await pass(TEN);
  assert.deepEqual([f.straight.length, f.sent.length, owns(m.key)], [1, 0, true]);
  f.away = null; await pass(10 * MIN); assert.equal(f.sent.length, 0, "a notice never starts an Assistant");
  f.agent = "assistant-2"; await pass(5 * MIN); await look();
  assert.deepEqual(f.sent.map(x => [x.key, x.text]), [[`${m.key}:again:1`, straightNotice(m.text)]]);
});

test("a file saved by the version before: its waiting answer goes straight too", async t => {
  const dir = await tempDir(t, "owed-"), m = { line: "slack", chat: "D1", thread: "1700000009.000100", images: [], ...answer(9) };
  await writeFile(join(dir, OWED_FILE), JSON.stringify({ version: 1, owed: [{ ...m, since: START - 20 * MIN, left: START - 20 * MIN, agent: "assistant-1", stopped: { at: START - 19 * MIN, kind: "failed", why: QUOTA, provider: "claude", until: START + 60 * MIN, planned: true }, due: START + 61 * MIN, again: 0 }], outage: { at: START - 19 * MIN, told: ["slack"] }, busy: [], done: [], lines: [] }));
  const { f, look } = await fixture(t, {}, dir); await look();
  assert.deepEqual([f.straight.map(x => x.key), f.said.length], [["answer:ctx-9"], 0]);
});

test("a straight send that couldn't go isn't tried again while a turn runs, nor once the Assistant said the answer itself", async t => {
  { // it wrote the answer in the turn that came meanwhile
    const { f, message, take, reach, end, pass, spoke, kept } = await fixture(t), m = message(1, answer(1));
    f.resets = START + 5 * 60 * MIN; f.straightDoes = "fails";
    await take(m); await reach(m.key); await end("failed", QUOTA); await pass(OWED_SETTLE_MS); await pass(TEN);
    f.straightDoes = "sent"; f.turn = { at: f.now }; await pass(MIN);
    assert.equal(f.straight.length, 0, "a turn runs: it may say it");
    await spoke(m.thread); await end("completed"); await pass(5 * MIN);
    assert.equal(f.straight.length, 0, "they have it from the Assistant");
    assert.deepEqual(f.sent.map(x => x.text), [againText(m.text)], "and it is asked to write nothing more if it had answered in full");
    await reach(`${m.key}:again:1`); await end("completed"); assert.deepEqual(await kept(), []);
  }
  { // the turn was about something else and said nothing there
    const { f, message, take, end, pass } = await fixture(t), m = message(1, answer(1));
    f.straightDoes = "fails"; await take(m); await pass(OWED_START_MS); await pass(TEN);
    f.straightDoes = "sent"; f.turn = { at: f.now }; await pass(3 * MIN); assert.equal(f.straight.length, 0);
    await end("completed"); await pass(MIN);
    assert.deepEqual([f.straight.map(x => x.key), f.sent.map(x => x.text)], [[m.key], [straightNotice(m.text)]], "it goes, once, and the Assistant hears so");
  }
});

test("a turn that begins while the earlier one is read again decides: nothing goes into it, and the message goes after it if it hadn't that", async t => {
  for (const read of ["missed", null] as const) for (const had of ["worked", "missed"] as const) {
    let last = false; const later: string[] = [];
    const { f, message, take, reach, end, pass, kept } = await fixture(t, { again: async (_a, turnId, _w, began) => {
      if (turnId === "turn-2") { later.push(`${turnId}:${!!began}`); return had; }
      if (last) f.turn = { at: f.now };
      return last ? read : null;
    } });
    f.turn = { at: START - 10 * MIN };
    const m = message(1); await take(m); await reach(m.key); await pass(MIN); await end("completed", null, null);
    // Nobody can read it until its two minutes are over. The read that ends them takes a moment, and a turn begins.
    while (f.now + OWED_READ_MS < START + MIN + OWED_START_MS) await pass(OWED_READ_MS);
    last = true; await pass(OWED_READ_MS);
    assert.ok(f.turn); assert.deepEqual([f.sent.length, await kept()], [0, [m.key]], `${read}: nothing goes into that turn`);
    await pass(5 * MIN); assert.equal(f.sent.length, 0);
    await end("completed"); assert.deepEqual(later, ["turn-2:true"]);
    assert.deepEqual(await kept(), had === "worked" ? [] : [m.key]);
    await pass(OWED_START_MS); await pass(1_000);
    assert.deepEqual([f.sent.map(x => x.key), f.said], [had === "worked" ? [] : [`${m.key}:again:1`], []], `${read}, ${had}`);
  }
});
