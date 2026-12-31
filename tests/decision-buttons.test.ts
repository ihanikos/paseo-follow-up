import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ChannelDecisions, DECISIONS_FILE, type DecisionQuestion } from "../server/telegram-decisions";
import { messageBlocks, SlackInbound } from "../server/slack-inbound";
import { slackText } from "../server/slack-text";
import { SENT_DECISIONS_MAX, SENT_TEXT_MAX, sendRefused } from "../server/line-decision";
import { askAlbum, type OutPicture } from "../server/telegram-pictures";
import { tempDir } from "./support/store-temp-dir";

// buttons-under-the-assistants-message: the Assistant puts agents' decisions in its own words, and Follow-up puts a
// button per option under that message. Two agents (two workspaces, each with a "Q1"), two threads. All text invented.

const DM = "D0ACMEDM01", APP = "appkey1", A = "1700000001.000100", B = "1700000002.000200";
const EXPORT: DecisionQuestion = { id: "Q1", title: "Which export format?", question: "CSV (A) or JSON (B)?", options: [{ letter: "A", label: "CSV" }, { letter: "B", label: "JSON" }], recommend: "B" };
const BILLING: DecisionQuestion = { id: "Q1", title: "Resend the invoices", question: "Now (A) or tonight (B)?", options: [{ letter: "A", label: "Now" }, { letter: "B", label: "Tonight" }] };
test("send tools: decisions go with text only, up to three, on both lines", () => {
  const one = { workspaceId: "ws-export", questionId: "Q1" };
  assert.equal(sendRefused("telegram_send", { text: "x", decisions: [one] }), null);
  assert.match(sendRefused("telegram_send", { text: "x".repeat(SENT_TEXT_MAX + 1), decisions: [one] }) ?? "", new RegExp(`^telegram_send: arguments With decisions, send text of at most ${SENT_TEXT_MAX} characters and no images`), "room for how each ends");
  assert.match(sendRefused("telegram_send", { text: "x", decisions: [one], images: [{ hash: "h" }] }) ?? "", /no images/);
  assert.equal(SENT_DECISIONS_MAX, 3);
  assert.equal(sendRefused("slack_send", { text: "x", decisions: Array.from({ length: SENT_DECISIONS_MAX }, () => ({ ...one, text: "x" })) }), null);
  assert.match(sendRefused("slack_send", { text: "x", decisions: Array.from({ length: SENT_DECISIONS_MAX + 1 }, () => ({ ...one, text: "x" })) }) ?? "", /the most at once/);
});

test("slack: each decision's buttons start a row of their own", () => {
  const blocks = messageBlocks("Two things.", ["qa:t1:A", "qa:t1:B", "qa:t2:A"].map(data => ({ text: data, data })));
  assert.deepEqual(blocks.slice(1).map(b => (b as { elements: { action_id: string; value: string }[] }).elements.map(e => [e.action_id, e.value])), [[["follow-up-0", "qa:t1:A"], ["follow-up-1", "qa:t1:B"]], [["follow-up-2", "qa:t2:A"]]]);
});

const CARDS = [{ id: "c1", title: "Two layouts" }, { id: "c2", title: "Three headers" }, { id: "c3", title: "Not linked" }];
const CHAT = 5150, BOT = "4242";
type Sent<C> = { replyTo: C | null | undefined; text: string; key: string; agentId: string; buttons: { text: string; data: string }[][]; pictures: number };
type Edit<C> = { id: C; text: string; buttons: string[] };

async function line<C extends string | number>(t: { after(fn: () => unknown): void }, slack: boolean, over: { answer?: () => Promise<void>; send?: (key: string, pictures: number) => void; pictures?: OutPicture[]; directory?: string; now?: () => number } = {}) {
  const directory = over.directory ?? await tempDir(t, "decision-buttons-");
  const sent: Sent<C>[] = [], edits: Edit<C>[] = [], answers: string[] = [], keys = new Map<string, C>();
  const f = { newest: null as C | null, editFails: false };
  const make = () => new ChannelDecisions<C>({
    directory, bot: async () => slack ? APP : BOT, name: async () => "acme", ...(slack ? { text: slackText, channel: "slack", threadOf: (r, ts) => r.replyTo ?? ts, newest: async () => f.newest } : {}),
    ...(over.now ? { now: over.now } : {}),
    cards: async () => CARDS.map(c => ({ ...c, pictures: true })),
    // Every card holds the same pictures, cut as index.server.ts cuts them.
    ...(over.pictures ? { pictures: async (_ws, q, room) => {
      const media = [{ type: "media", items: over.pictures!.map((_, i) => ({ src: { hash: `${i}`, mime: "image/png" } })) }];
      const { pictures, left } = askAlbum(q, CARDS.map(c => ({ ...c, blocks: media })), room);
      return { pictures: pictures.map(p => over.pictures![Number(p.hash)]!), left };
    } } : {}),
    send: async (route, text, key, agentId, buttons, pictures) => {
      over.send?.(key, pictures.length);
      const before = keys.get(key); if (before !== undefined) return before;
      sent.push({ replyTo: route.replyTo, text, key, agentId, buttons, pictures: pictures.length });
      const id = (slack ? `1700000100.00000${sent.length}` : 31000 + sent.length) as C;
      keys.set(key, id); f.newest = id; return id;
    },
    edit: async (_chat, id, text, buttons) => { if (f.editFails) throw new Error("offline"); edits.push({ id, text, buttons: (buttons ?? []).flat().map(b => b.text) }); },
    answer: async (ws, q, l, words) => { await over.answer?.(); answers.push([ws, q, l, ...(words ? [words] : [])].join("/")); },
  });
  return { d: make(), make, sent, edits, answers, directory, f };
}
const slackLine = (t: { after(fn: () => unknown): void }, over = {}) => line<string>(t, true, over);
const telegramLine = (t: { after(fn: () => unknown): void }, over = {}) => line<number>(t, false, over);
const inA = { chatId: DM, bot: APP, replyTo: A }, inB = { chatId: DM, bot: APP, replyTo: B };
const chat = { chatId: CHAT, bot: BOT, replyTo: null };
const exp = (q: DecisionQuestion | null = EXPORT) => ({ workspaceId: "ws-export", questionId: q?.id ?? "Q1", question: q }), bill = (q: DecisionQuestion | null = BILLING) => ({ workspaceId: "ws-billing", questionId: q?.id ?? "Q1", question: q });
const data = (s: Sent<never> | Sent<string> | Sent<number>, i: number) => s.buttons.flat()[i]!.data;
/** A message as it is sent: what it asks in bold, the words, and the pick's line when the words name it only in passing. */
const asked = (words: string, q = EXPORT, b = ["*", "*"]) => `${b[0]}${q.title}${b[1]}\n\n${words}${q === EXPORT ? "\n\nA. CSV\nB. JSON (Recommended)" : ""}`, HTML = ["<b>", "</b>"];
const BOTH = [{ id: "ws-export", questions: [EXPORT] }, { id: "ws-billing", questions: [BILLING] }];

test("buttons: the Assistant's own words, with a button per option; the press is recorded and said under them", async t => {
  const { d, sent, edits, answers } = await slackLine(t);
  const r = await d.put(inA, "assistant-1", "The export can go out as CSV (A) or JSON (B).", "k1", [exp()]);
  assert.equal(r?.id, "1700000100.000001");
  assert.deepEqual(sent.map(s => [s.replyTo, s.text, s.agentId, s.buttons.flat().map(b => b.text)]), [[A, asked("The export can go out as CSV (A) or JSON (B)."), "assistant-1", ["A. CSV", "B. JSON"]]]);
  assert.deepEqual(sent[0]!.buttons.flat().map(b => "primary" in b), [false, true], "the recommended one is marked");
  assert.equal(await d.press(DM, data(sent[0]!, 1)), "Sent: B. JSON");
  assert.deepEqual(answers, ["ws-export/Q1/B"]);
  assert.deepEqual(edits, [{ id: r!.id, text: `${asked("The export can go out as CSV (A) or JSON (B).")}\n\nYou chose *B. JSON*.`, buttons: [] }]);
  assert.equal(await d.press(DM, data(sent[0]!, 0)), "Already answered.", "a second press records nothing");
  assert.equal(answers.length, 1);
});

test("buttons: two decisions with the same id go as two messages; settling one leaves the other as it is", async t => {
  const { d, sent, edits, answers } = await telegramLine(t);
  await d.put(chat, "assistant-1", "Two things.", "k1", [{ ...exp(), text: "Format: (A) or (B)?" }, { ...bill(), text: "Invoices: (A) or (B)?" }]);
  assert.deepEqual(sent.map(s => s.text), ["Two things.", asked("Format: (A) or (B)?", EXPORT, HTML), asked("Invoices: (A) or (B)?", BILLING, HTML)]);
  assert.deepEqual(sent.map(s => s.buttons.flat().map(b => b.text)), [[], ["A. CSV", "B. JSON"], ["A. Now", "B. Tonight"]]);
  await d.press(CHAT, data(sent[2]!, 1));
  assert.deepEqual(answers, ["ws-billing/Q1/B"]);
  assert.deepEqual(edits, [{ id: 31003, text: `${asked("Invoices: (A) or (B)?", BILLING, HTML)}\n\nYou chose <b>B. Tonight</b>.`, buttons: [] }]);
  await d.questionsChanged([{ id: "ws-export", questions: [{ ...EXPORT, closed: { reason: "not needed" } }] }, { id: "ws-billing", questions: [{ ...BILLING, answer: { choice: "B" } }] }]);
  assert.deepEqual(edits.slice(1), [{ id: 31002, text: `${asked("Format: (A) or (B)?", EXPORT, HTML)}\n\nClosed in Paseo.`, buttons: [] }]);
});

test("buttons: answered or withdrawn before the press: one line under the message, and the press isn't recorded", async t => {
  const { d, sent, edits, answers, f } = await slackLine(t);
  await d.put(inA, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp()]);
  await d.put(inB, "assistant-1", "Now (A) or tonight (B)?", "k2", [bill()]);
  f.editFails = true;
  await d.questionsChanged([{ id: "ws-export", questions: [{ ...EXPORT, answer: { choice: "A" } }] }, { id: "ws-billing", questions: [{ ...BILLING, closed: { reason: "withdrawn" } }] }]);
  f.editFails = false;
  assert.equal(edits.length, 0);
  assert.equal(await d.press(DM, data(sent[0]!, 1)), null, "the line under the message says it");
  assert.equal(await d.press(DM, data(sent[1]!, 1)), null);
  assert.deepEqual(edits.map(e => [e.text, e.buttons.length]), [[`${asked("CSV (A) or JSON (B)?")}\n\nAnswered in Paseo: *A. CSV*.`, 0], [`${asked("Now (A) or tonight (B)?", BILLING)}\n\nClosed in Paseo.`, 0]]);
  assert.deepEqual(answers, []);
});

test("buttons: Paseo already has another answer when the press arrives: it isn't recorded, and says so", async t => {
  const { d, sent, edits } = await slackLine(t, { answer: async () => { throw new Error("Q1 is already answered."); } });
  await d.put(inA, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp()]);
  assert.equal(await d.press(DM, data(sent[0]!, 1)), "Already answered.");
  assert.equal(edits.length, 0, "the store's change writes the line");
});

test("buttons: an answer the Assistant recorded from their words isn't said to be given in Paseo", async t => {
  const { d, edits } = await slackLine(t);
  await d.put(inA, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp()]);
  await d.questionsChanged([{ id: "ws-export", questions: [{ ...EXPORT, answer: { choice: "other", words: "both", by: "agent" } }] }]);
  assert.equal(edits[0]!.text, `${asked("CSV (A) or JSON (B)?")}\n\nAnswered: _both_`);
});

test("buttons (Telegram): a letter counts only as a reply that is just the letter, under a message with one decision", async t => {
  const { d, answers } = await telegramLine(t);
  await d.put(chat, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp()]);
  assert.equal(await d.claims(CHAT, null, "b"), false, "not a reply: the Assistant reads it");
  assert.equal(await d.claims(CHAT, 31001, "b, but only for March"), false);
  assert.equal(await d.claims(CHAT, 31001, "both please"), false);
  assert.equal(await d.claims(CHAT, 31001, "d"), false, "not an option");
  assert.equal(await d.claims(CHAT, 31001, " b. "), true);
  assert.equal(await d.typed(CHAT, 31001, "b"), null);
  assert.deepEqual(answers, ["ws-export/Q1/B"]);
  await d.put(chat, "assistant-1", "Two things.", "k2", [{ ...exp({ ...EXPORT, id: "Q2" }), text: "Format?" }, { ...bill(), text: "Invoices?" }]);
  assert.equal(await d.claims(CHAT, 31002, "a"), false, "the opening line asks nothing");
  assert.equal(await d.typed(CHAT, 31004, "a"), null);
  assert.deepEqual(answers, ["ws-export/Q1/B", "ws-billing/Q1/A"], "each message asks one, so a reply to it is clear");
});

test("buttons (Slack): a letter counts in a thread whose newest message asks that one decision, each in its own thread", async t => {
  const { d, answers, f } = await slackLine(t);
  await d.put(inA, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp()]);
  assert.equal(await d.claims(DM, A, "b"), true);
  assert.equal(await d.claims(DM, B, "b"), false, "another thread");
  assert.equal(await d.claims(DM, null, "b"), false, "a new message");
  assert.equal(await d.claims(DM, A, "b please"), false);
  f.newest = "1700000150.000001"; // the Assistant said something else there since
  assert.equal(await d.claims(DM, A, "b"), false, "it may answer what was said last");
  const second = await d.put(inA, "assistant-1", "Now (A) or tonight (B)?", "k2", [bill()]);
  assert.equal(await d.claims(DM, A, "b"), false, "two open in one thread");
  await d.questionsChanged([{ id: "ws-export", questions: [{ ...EXPORT, answer: { choice: "A" } }] }, BOTH[1]!]);
  f.newest = second!.id;
  assert.equal(await d.typed(DM, A, "b"), null);
  assert.deepEqual(answers, ["ws-billing/Q1/B"]);
});

test("buttons: a letter taken just before Paseo's own answer says so instead of vanishing", async t => {
  const { d, answers } = await telegramLine(t);
  await d.put(chat, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp()]);
  assert.equal(await d.claims(CHAT, 31001, "b"), true);
  await d.questionsChanged([{ id: "ws-export", questions: [{ ...EXPORT, answer: { choice: "A" } }] }]);
  assert.equal(await d.typed(CHAT, 31001, "b"), "Already answered.");
  assert.deepEqual(answers, []);
});

test("buttons (Slack): one the Assistant asked is over, and a decision sent there directly still takes its letter", async t => {
  const { d, answers } = await slackLine(t);
  await d.put(inA, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp()]);
  await d.questionsChanged([{ id: "ws-export", questions: [{ ...EXPORT, answer: { choice: "A" } }] }]);
  await d.forward(inA, "assistant-1", "ws-uploads", { ...BILLING, id: "Q7" });
  assert.equal(await d.claims(DM, A, "b"), true);
  assert.equal(await d.typed(DM, A, "b"), null);
  assert.deepEqual(answers, ["ws-uploads/Q7/B"]);
});

test("buttons (Slack): a letter overtaken by another message there is told, never called answered", async t => {
  const { d, answers, f } = await slackLine(t);
  await d.put(inA, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp()]);
  assert.equal(await d.claims(DM, A, "b"), true);
  f.newest = "1700000150.000001";
  assert.match(await d.typed(DM, A, "b") ?? "", /has changed since/);
  assert.deepEqual(answers, []);
});

/** One message with two decisions, as 2.12.0-beta.9 kept it. */
const asBefore = async (directory: string, settled: number | null) => writeFile(join(directory, DECISIONS_FILE), JSON.stringify({ version: 1, open: ([["tokexport", "ws-export", EXPORT], ["tokbilling", "ws-billing", BILLING]] as const).map(([token, workspaceId, q], i) =>
  ({ token, chatId: CHAT, bot: BOT, messageId: 30001, workspaceId, questionId: q.id, agentId: "assistant-1", text: "Two things.\n\n", options: q.options, at: 1, settled: i ? null : settled, put: "k-two", title: q.title, recommend: q.recommend ?? null, ...(!i && settled ? { outcome: "You chose <b>A. CSV</b>." } : {}) })) }));

test("buttons: a decision of an older message open for weeks keeps its number beside one settled long ago", async t => {
  const now = Date.now(), directory = await tempDir(t, "decision-buttons-weeks-"); await asBefore(directory, now - 8 * 24 * 3_600_000);
  const { d, edits } = await telegramLine(t, { directory, now: () => now });
  await d.put(chat, "assistant-1", "One more.", "k2", [exp({ ...EXPORT, id: "Q5" })]);
  await d.press(CHAT, "qa:tokbilling:A");
  assert.equal(edits.at(-1)!.text, "Two things.\n\n1. Which export format? You chose <b>A. CSV</b>.\n2. Resend the invoices: You chose <b>A. Now</b>.");
});

test("buttons: one that isn't open any more sends nothing and says which", async t => {
  const { d, sent } = await slackLine(t);
  await assert.rejects(d.put(inA, "assistant-1", "Two things.", "k1", [{ ...exp({ ...EXPORT, answer: { choice: "A" } }), text: "x" }, { ...bill(), text: "y" }]), /Q1 in ws-export is already answered \(A\. CSV\)/);
  await assert.rejects(d.put(inA, "assistant-1", "x", "k1", [bill({ ...BILLING, closed: { reason: "withdrawn" } })]), /Q1 in ws-billing is closed/);
  await assert.rejects(d.put(inA, "assistant-1", "x", "k1", [bill(null)]), /No question Q1 in ws-billing/);
  assert.equal(sent.length, 0);
});

test("buttons: the same key sends once, also when the worker died right after the send; its buttons still work", async t => {
  const one = await slackLine(t);
  const first = await one.d.put(inA, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp()]);
  await one.d.questionsChanged([{ id: "ws-export", questions: [{ ...EXPORT, answer: { choice: "A" } }] }]);
  assert.deepEqual(await one.d.put(inA, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp({ ...EXPORT, answer: { choice: "A" } })]), { id: first!.id, sent: true, messages: [], duplicate: true }, "answered since: still a repeat, not an error");
  assert.equal(one.sent.length, 1);
  const two = await slackLine(t);
  await two.d.put(inA, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp()]);
  await writeFile(join(two.directory, DECISIONS_FILE), JSON.stringify({ version: 1, open: [] })); // never saved
  const again = two.make();
  await again.put(inA, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp()]);
  assert.equal(two.sent.length, 1);
  assert.equal(await again.press(DM, data(two.sent[0]!, 0)), "Sent: A. CSV");
});

test("buttons: put again in a later message, one press settles both", async t => {
  const { d, sent, edits, answers } = await slackLine(t);
  await d.put(inA, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp()]);
  await d.put(inA, "assistant-1", "JSON (B) is what the importer reads, not CSV (A). So?", "k2", [exp()]);
  assert.equal(await d.claims(DM, A, "b"), true, "one decision, asked twice");
  await d.press(DM, data(sent[1]!, 1));
  await d.questionsChanged([{ id: "ws-export", questions: [{ ...EXPORT, answer: { choice: "B" } }] }]);
  assert.deepEqual(answers, ["ws-export/Q1/B"]);
  assert.deepEqual(edits.map(e => e.text.split("\n").at(-1)).sort(), ["You chose *B. JSON*.", "You chose *B. JSON*."]);
});

test("buttons: the card's pictures go before the question, its text stays behind a button; a failed album never drops the question", async t => {
  const album: OutPicture[] = [{ bytes: new Uint8Array([1]), name: "a.png", mime: "image/png" }];
  const q = { ...EXPORT, text: "Dear Dana, the export is ready.", links: [{ card: "c1" }] };
  const ok = await telegramLine(t, { pictures: album });
  await ok.d.put(chat, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp(q)]);
  assert.deepEqual(ok.sent.map(s => [s.text, s.pictures, s.buttons.length]), [[asked("CSV (A) or JSON (B)?", EXPORT, HTML), 1, 2]]);
  const bad = await telegramLine(t, { pictures: album, send: (_key: string, pictures: number) => { if (pictures) throw new Error("502"); } });
  const alone = await bad.d.put(chat, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp(q)]);
  assert.doesNotMatch(alone!.messages[0]!, /picture/, "the sender isn't told of a picture that didn't go");
  const unread = await telegramLine(t, { pictures: [...album, { missing: "gone.png can't be read", name: "gone.png" }] }), dry = await unread.d.put(chat, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp(q)], { dry: true });
  assert.ok(dry!.messages[0]!.startsWith("(1 picture just before it)\n\n(1 picture couldn't be sent: gone.png can't be read)\n\n"), dry!.messages[0]);
  assert.deepEqual(bad.sent.map(s => s.text), [asked("CSV (A) or JSON (B)?", EXPORT, HTML)]);
  const slack = await slackLine(t);
  await slack.d.put(inA, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp({ ...EXPORT, links: [{ card: "c1" }] })]);
  assert.equal(slack.sent[0]!.text, `${asked("CSV (A) or JSON (B)?")}\n\nIn Paseo: Two layouts`, "a line without pictures names the card");
});

test("buttons: pictures that don't fit the one album are said: the card they're on is named under the words", async t => {
  const six: OutPicture[] = Array.from({ length: 6 }, (_, i) => ({ bytes: new Uint8Array([1]), name: `p${i}.png`, mime: "image/png" as const }));
  const first = { ...exp({ ...EXPORT, links: [{ card: "c1" }] }), text: "(A) or (B)?" }, second = { ...bill({ ...BILLING, links: [{ card: "c2" }] }), text: "Now (A) or later (B)?" };
  const each = await telegramLine(t, { pictures: six });
  await each.d.put(chat, "assistant-1", "", "k1", [first, second]);
  assert.deepEqual(each.sent.map(s => [s.pictures, s.text]), [[6, asked("(A) or (B)?", EXPORT, HTML)], [6, asked("Now (A) or later (B)?", BILLING, HTML)]], "an album for each");
  const alone = await telegramLine(t, { pictures: six }), both = { ...EXPORT, links: [{ card: "c1" }, { card: "c2" }] };
  await alone.d.put(chat, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp(both)]);
  await alone.d.forward(chat, "agent-1", "ws-other", both);
  assert.deepEqual(alone.sent.map(s => s.pictures), [10, 10]);
  assert.equal(alone.sent[0]!.text, `${asked("CSV (A) or JSON (B)?", EXPORT, HTML)}\n\nIn Paseo: Three headers`, "one question's own two cards");
  assert.match(alone.sent[1]!.text, /In Paseo: .*Three headers/, "an agent's own card on the line too");
  assert.doesNotMatch(alone.sent[1]!.text, /Two layouts/, "a card whose pictures all went isn't named");
});

test("buttons: a message that can't go out throws, so the Assistant can send it again", async t => {
  const { d } = await slackLine(t, { send: () => { throw new Error("Slack isn't connected."); } });
  await assert.rejects(d.put(inA, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp()]), /isn't connected/);
});

test("buttons: a decision sent before the update, by an agent, keeps answering as it did", async t => {
  const directory = await tempDir(t, "decision-buttons-old-");
  // decisions.json as 2.11.0-beta.5 wrote it.
  const text = "<b>acme uploads</b> needs a decision: <b>Which retry policy?</b>\n\nThe upload job needs one.\n\nA. Retry twice\nB. Fail fast\n\nTap an option, or reply with its letter or your own answer.";
  await writeFile(join(directory, DECISIONS_FILE), JSON.stringify({ version: 1, open: [
    { token: "oldtok1", chatId: CHAT, bot: BOT, messageId: 30001, workspaceId: "ws-uploads", questionId: "Q7", agentId: "agent-uploads", text, options: [{ letter: "A", label: "Retry twice" }, { letter: "B", label: "Fail fast" }], at: Date.now(), settled: null },
    { token: "oldtok2", chatId: CHAT, bot: BOT, messageId: 30002, workspaceId: "ws-uploads", questionId: "Q8", agentId: "agent-uploads", text, options: [{ letter: "A", label: "Retry twice" }, { letter: "B", label: "Fail fast" }], at: Date.now(), settled: null },
  ] }));
  const { d, edits, answers } = await telegramLine(t, { directory });
  assert.equal(await d.claims(CHAT, 30001, "neither, wait"), true, "a reply in words answers it");
  await d.typed(CHAT, 30001, "neither, wait");
  assert.equal(await d.claims(CHAT, null, "a"), true, "the only open one takes a bare letter");
  assert.equal(await d.press(CHAT, "qa:oldtok2:A"), "Sent: A. Retry twice");
  assert.deepEqual(answers, ["ws-uploads/Q7/other/neither, wait", "ws-uploads/Q8/A"]);
  assert.deepEqual(edits.map(e => e.text.split("\n").at(-1)), ["You answered: <i>neither, wait</i>", "You chose <b>A. Retry twice</b>."]);
  await d.put(chat, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp()]);
  assert.equal(await d.claims(CHAT, null, "a"), false, "with one of the Assistant's open, a letter on its own goes to it");
});

test("a send that fails says so and leaves nothing behind: tried again, the decision goes once; one the filter drops is over", async t => {
  let fails = true;
  const { d, sent } = await telegramLine(t, { send: () => { if (fails) throw new Error("no network"); } });
  await assert.rejects(d.forward(chat, "agent-1", "ws-export", EXPORT), /no network/, "the caller keeps it (server/decision-bundle.ts)");
  fails = false;
  assert.deepEqual([await d.forward(chat, "agent-1", "ws-export", EXPORT), await d.forward(chat, "agent-1", "ws-export", EXPORT), sent.length], [true, false, 1]);
});

test("a message whose record couldn't be saved is sent again under its key, not taken for one that's there", async t => {
  const { d, sent, directory } = await telegramLine(t);
  await d.claims(CHAT, null, "hi"); // read before: only the save fails
  await mkdir(join(directory, DECISIONS_FILE)); // a folder in its place
  const put = () => d.put(chat, "assistant-1", "CSV (A) or JSON (B)?", "k1", [{ workspaceId: "ws-export", questionId: "Q1", question: EXPORT }]);
  await assert.rejects(put());
  await rmdir(join(directory, DECISIONS_FILE));
  const again = await put();
  assert.deepEqual([again?.duplicate, sent.length], [undefined, 1], "its key keeps it one message");
  assert.equal((await put())?.duplicate, true);
  assert.equal(JSON.parse(await readFile(join(directory, DECISIONS_FILE), "utf8")).open.length, 1);
});

test("a press between a save that failed and the next try is still recorded, and the next save keeps the message", async t => {
  const { d, make, sent, answers, directory } = await telegramLine(t);
  await d.claims(CHAT, null, "hi");
  await mkdir(join(directory, DECISIONS_FILE));
  await assert.rejects(d.put(chat, "assistant-1", "CSV (A) or JSON (B)?", "k1", [exp()]));
  await rmdir(join(directory, DECISIONS_FILE));
  assert.equal(await d.press(CHAT, data(sent[0]!, 0)), "Sent: A. CSV", "the message is there, so its buttons work");
  assert.deepEqual(answers, ["ws-export/Q1/A"]);
  assert.equal(await make().press(CHAT, data(sent[0]!, 0)), "Already answered.", "after a restart too");
});

test("with a full record, an older message is kept with every decision it asks", async t => {
  const directory = await tempDir(t, "decision-buttons-full-"); await asBefore(directory, null);
  const { d, edits } = await telegramLine(t, { directory });
  for (let i = 0; i < 199; i++) await d.forward(chat, "agent-1", `ws-${i}`, { ...EXPORT, id: `Q${i + 10}` });
  const open = JSON.parse(await readFile(join(directory, DECISIONS_FILE), "utf8")).open as { put?: string; workspaceId: string; token: string }[];
  assert.deepEqual(open.filter(x => x.put).map(x => x.workspaceId), ["ws-export", "ws-billing"]);
  await d.press(CHAT, `qa:${open.find(x => x.workspaceId === "ws-billing")!.token}:A`);
  assert.match(edits.at(-1)!.text, /1\. Which export format\?\n2\. Resend the invoices: /, "drawn from both");
  for (let i = 0; i < 2; i++) await d.forward(chat, "agent-1", `ws-late-${i}`, { ...EXPORT, id: `Q${i + 900}` });
  assert.equal((JSON.parse(await readFile(join(directory, DECISIONS_FILE), "utf8")).open as { put?: string }[]).filter(x => x.put).length, 0, "and goes with all of them");
});

test("slack: a rewrite while the line isn't connected is a failed one, so the message is told how it ended later", async t => {
  const inbound = new SlackInbound({ directory: await tempDir(t, "slack-in-"), app: async () => APP, withApi: async () => null, deliver: async () => undefined });
  t.after(() => inbound.stop());
  await assert.rejects(inbound.edit(DM, A, "You chose A."), /Slack isn't connected/);
});
