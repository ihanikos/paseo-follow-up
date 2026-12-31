import test from "node:test";
import assert from "node:assert/strict";
import { TelegramDecisions, type DecisionQuestion, type DecisionRoute } from "../server/telegram-decisions";
import type { OutPicture } from "../server/telegram-pictures";
import { tempDir } from "./support/store-temp-dir";

// a-decision-asked-on-telegram-is-answered-there: a decision sent to Telegram has a button per option; a press or a
// typed letter answers it as Paseo's card does; answered or closed elsewhere, its message says so. Strings invented.

const CHAT = 5150, BOT = "4242";
const ROUTE: DecisionRoute = { chatId: CHAT, bot: BOT };
const Q: DecisionQuestion = { id: "Q7", title: "Which retry policy?", question: "The flaky upload job needs a policy before the rc.", options: [{ letter: "A", label: "Retry twice" }, { letter: "B", label: "Fail fast" }], recommend: "B" };

async function setup(t: { after(fn: () => unknown): void }, over: { bot?: string | null; answer?: (ws: string, q: string, l: string, words?: string) => Promise<void>; pictures?: (ws: string, q: DecisionQuestion) => Promise<{ pictures: readonly OutPicture[]; left: string[] }> } = {}) {
  const directory = await tempDir(t, "decisions-");
  const sent: { route: DecisionRoute; text: string; key: string; agentId: string; buttons: { text: string; data: string }[][]; pictures: readonly unknown[] }[] = [];
  const edits: { chatId: number; messageId: number; text: string }[] = [];
  const answers: [string, string, string, string | undefined][] = [];
  let tokens = 0;
  const make = () => new TelegramDecisions({
    directory, cards: async () => [], bot: async () => over.bot === undefined ? BOT : over.bot,
    send: async (route, text, key, agentId, buttons, pictures) => { sent.push({ route, text, key, agentId, buttons, pictures }); return 31000 + sent.length; },
    ...(over.pictures ? { pictures: over.pictures } : {}),
    edit: async (chatId, messageId, text) => { edits.push({ chatId, messageId, text }); },
    answer: over.answer ?? (async (ws, q, l, words) => { answers.push([ws, q, l, words]); }),
    name: async () => "acme uploads", token: () => `tok${++tokens}`,
  });
  return { d: make(), make, sent, edits, answers, directory };
}

const DECISION = "<b>acme uploads</b> needs a decision: <b>Which retry policy?</b>\n\nThe flaky upload job needs a policy before the rc.\n\nA. Retry twice\nB. Fail fast (Recommended)\n\nTap an option, or reply with its letter or your own answer.";

test("decisions: one message per question with a button per option, threaded to the agent", async t => {
  const { d, sent } = await setup(t);
  assert.equal(await d.forward(ROUTE, "agent-uploads", "ws-uploads", Q), true);
  assert.equal(await d.forward(ROUTE, "agent-uploads", "ws-uploads", Q), false, "once");
  assert.equal(await d.forward(ROUTE, "agent-uploads", "ws-uploads", { ...Q, id: "Q8", answer: { choice: "A" } }), false, "an answered one isn't sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, DECISION);
  assert.equal(sent[0].agentId, "agent-uploads");
  assert.deepEqual(sent[0].buttons, [[{ text: "A. Retry twice", data: "qa:tok1:A" }, { text: "B. Fail fast", data: "qa:tok1:B", primary: true }]], "the agent's pick is marked");
});

test("decisions: a press answers it as the card does, once; the message keeps the question and says what was chosen", async t => {
  const { d, edits, answers } = await setup(t);
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", Q);
  assert.equal(await d.press(CHAT, "qa:tok1:B"), "Sent: B. Fail fast");
  assert.equal(await d.press(CHAT, "qa:tok1:A"), "Already answered.");
  assert.deepEqual(answers, [["ws-uploads", "Q7", "B", undefined]]);
  assert.deepEqual(edits, [{ chatId: CHAT, messageId: 31001, text: DECISION.replace("Tap an option, or reply with its letter or your own answer.", "You chose <b>B. Fail fast</b>.") }]);
  assert.equal(await d.press(CHAT + 1, "qa:tok1:A"), null, "another chat's press does nothing");
  assert.equal(await d.press(CHAT, "qa:tok1:Z"), null, "not an option");
});

test("decisions: a typed letter answers the decision it replies to, or the chat's only open one; anything else is a message", async t => {
  const { d, answers } = await setup(t);
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", Q);
  assert.equal(await d.claims(CHAT, null, "ship it"), false);
  assert.equal(await d.claims(CHAT, null, "c"), false, "not an option");
  assert.equal(await d.claims(CHAT, 777, "a"), false, "a reply to another message");
  assert.equal(await d.claims(CHAT, null, " a. "), true, "the only open one");
  assert.equal(await d.claims(CHAT, 31001, "B)"), true);
  assert.equal(await d.claims(CHAT, 31001, "neither, wait for the infra fix"), true, "any reply to it is an answer");
  assert.equal(await d.typed(CHAT, 31001, "b"), null);
  assert.deepEqual(answers, [["ws-uploads", "Q7", "B", undefined]]);
  assert.equal(await d.claims(CHAT, null, "a"), false, "answered: nothing open");
});

test("decisions: a reply to a question without options is its answer, whatever its length, never Something else", async t => {
  for (const words of ["Slowly", "Start with the export. ".repeat(86).trim()]) {
    const { d, answers } = await setup(t);
    assert.equal(await d.forward(ROUTE, "agent-uploads", "ws-uploads", { ...Q, options: [], recommend: null }), true);
    assert.equal(await d.typed(CHAT, 31001, words), null);
    assert.deepEqual(answers, [["ws-uploads", "Q7", words, undefined]]);
  }
});

test("decisions: a reply that couldn't be taken is said so, with and without options, and the question stays open", async t => {
  for (const options of [Q.options, []]) {
    let full = true; const { d, edits } = await setup(t, { answer: async () => { if (full) throw new Error("The answer is longer than 2,000 characters, so nothing was sent. Make it shorter."); } });
    await d.forward(ROUTE, "agent-uploads", "ws-uploads", { ...Q, options, recommend: null });
    assert.match(await d.typed(CHAT, 31001, "y".repeat(2_300)) ?? "", /nothing was sent/);
    assert.equal(edits.length, 0);
    full = false;
    assert.equal(await d.typed(CHAT, 31001, "Shorter now"), null, "taken: its message says so, and the line adds nothing");
    assert.equal(edits.length, 1); assert.match(edits[0]!.text, /Shorter now/);
    assert.equal(await d.typed(CHAT, 31001, "And again"), null, "no longer open here"); assert.equal(edits.length, 1);
  }
});

test("decisions: a reply in the developer's own words records Something else with them; a wrong letter gets a hint", async t => {
  const { d, edits, answers } = await setup(t);
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", Q);
  assert.equal(await d.typed(CHAT, 31001, "z"), "That isn't one of its options (A, B). Reply with one of them, or with your own answer.");
  assert.deepEqual(answers, []);
  assert.equal(await d.typed(CHAT, 31001, "neither, wait for the infra fix"), null);
  assert.deepEqual(answers, [["ws-uploads", "Q7", "other", "neither, wait for the infra fix"]]);
  assert.equal(edits.at(-1)!.text.split("\n").at(-1), "You answered: <i>neither, wait for the infra fix</i>");
});

test("decisions: with two open, a bare letter answers neither and the bot asks which; a reply to one answers that one", async t => {
  const { d, answers } = await setup(t);
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", Q);
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", { ...Q, id: "Q9" });
  assert.equal(await d.claims(CHAT, null, "a"), true, "a letter of an open decision is never a message to an agent");
  assert.equal(await d.typed(CHAT, null, "a"), "Two decisions are open here. Reply to the one you're answering.");
  assert.deepEqual(answers, [], "neither is answered");
  assert.equal(await d.claims(CHAT, null, "ship it"), false, "free text without a reply stays a message");
  assert.equal(await d.claims(CHAT, 31002, "a"), true);
  assert.equal(await d.typed(CHAT, 31002, "a"), null);
  assert.deepEqual(answers, [["ws-uploads", "Q9", "A", undefined]]);
});

test("decisions: answered or closed in Paseo, the message says so once and loses its buttons", async t => {
  const { d, edits } = await setup(t);
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", Q);
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", { ...Q, id: "Q8" });
  await d.questionsChanged([{ id: "ws-uploads", questions: [Q, { ...Q, id: "Q8" }] }]);
  assert.equal(edits.length, 0, "still open");
  const changed = [{ id: "ws-uploads", questions: [{ ...Q, answer: { choice: "A" } }, { ...Q, id: "Q8", closed: { reason: "no longer needed" } }] }];
  await d.questionsChanged(changed);
  await d.questionsChanged(changed);
  assert.deepEqual(edits.map(e => [e.messageId, e.text.split("\n").at(-1)]), [[31001, "Answered in Paseo: <b>A. Retry twice</b>."], [31002, "Closed in Paseo."]]);
  assert.equal(await d.press(CHAT, "qa:tok1:B"), "Already answered.");
});

test("decisions: a refused answer (already answered in Paseo) records nothing twice; another bot answers nothing", async t => {
  const refused = await setup(t, { answer: async () => { throw new Error("Q7 is already answered."); } });
  await refused.d.forward(ROUTE, "agent-uploads", "ws-uploads", Q);
  assert.equal(await refused.d.press(CHAT, "qa:tok1:A"), "Already answered.");
  assert.equal(refused.edits.length, 0, "the store's change updates it, with what Paseo recorded");
  const other = await setup(t);
  await other.d.forward(ROUTE, "agent-uploads", "ws-uploads", Q);
  const later = new TelegramDecisions({ directory: other.directory, cards: async () => [], bot: async () => "9999", send: async () => 1, edit: async () => undefined, answer: async (ws, q, l, words) => { other.answers.push([ws, q, l, words]); }, name: async () => "x" });
  assert.equal(await later.press(CHAT, "qa:tok1:A"), null);
  assert.deepEqual(other.answers, []);
});

test("decisions: a restart keeps what was sent, so a press after it still answers", async t => {
  const { d, make, answers } = await setup(t);
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", Q);
  assert.equal(await make().press(CHAT, "qa:tok1:A"), "Sent: A. Retry twice");
  assert.deepEqual(answers, [["ws-uploads", "Q7", "A", undefined]]);
});

test("decisions (1077, #1076): a decision whose card has pictures sends them with the question; none, none asked for", async t => {
  const asked: [string, string][] = [];
  const album: OutPicture[] = [{ bytes: new Uint8Array([1, 2, 3]), name: "round.png", mime: "image/png", caption: "<b>A</b>" }, { bytes: new Uint8Array([4, 5, 6]), name: "square.png", mime: "image/png", caption: "<b>B</b>" }];
  const { d, sent } = await setup(t, { pictures: async (ws, q) => { asked.push([ws, q.id]); return { pictures: q.id === "Q7" ? album : [], left: [] }; } });
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", Q);
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", { ...Q, id: "Q9" });
  assert.deepEqual(asked, [["ws-uploads", "Q7"], ["ws-uploads", "Q9"]]);
  assert.deepEqual(sent[0].pictures, album, "the card's pictures go with the question");
  assert.equal(sent[0].text, DECISION, "the question's words are the same");
  assert.deepEqual(sent[1].pictures, []);
  const { d: bare, sent: plain } = await setup(t);
  await bare.forward(ROUTE, "agent-uploads", "ws-uploads", Q);
  assert.deepEqual(plain[0].pictures, [], "no pictures hook: text only, as before");
});

test("decisions (1077, #1076): when the album can't go (a retryable failure), the question still goes, alone, under the same key", async t => {
  const album: OutPicture[] = [{ bytes: new Uint8Array([1]), name: "a.png", mime: "image/png" }];
  const directory = await tempDir(t, "decisions-album-");
  const tries: { key: string; pictures: number }[] = [];
  const d = new TelegramDecisions({
    directory, cards: async () => [], bot: async () => BOT, token: () => "toka",
    send: async (_route, _text, key, _agentId, _buttons, pictures) => { tries.push({ key, pictures: pictures.length }); if (pictures.length) throw new Error("Telegram: 502 Bad Gateway"); return 41000; },
    edit: async () => undefined, answer: async () => undefined, name: async () => "acme uploads",
    pictures: async () => ({ pictures: album, left: [] }),
  });
  assert.equal(await d.forward(ROUTE, "agent-uploads", "ws-uploads", Q), true, "the question is on Telegram");
  assert.deepEqual(tries, [{ key: "decision:ws-uploads:Q7", pictures: 1 }, { key: "decision:ws-uploads:Q7", pictures: 0 }]);
  assert.equal(await d.press(CHAT, "qa:toka:A"), "Sent: A. Retry twice", "and it answers like any other");
});

test("decisions on a threaded line (Slack): a letter in the request's thread answers it; other words there stay a message", async t => {
  const directory = await tempDir(t, "decisions-");
  const answers: string[] = [];
  let n = 0;
  const ROOT = "1700000100.000100";
  const d = new TelegramDecisions<string>({
    directory, cards: async () => [], bot: async () => "appkey1", send: async () => `1700000200.00010${++n}`, edit: async () => undefined,
    answer: async (_ws, q, l) => { answers.push(`${q}:${l}`); }, name: async () => "acme uploads", token: () => `tok${n + 1}`,
    threadOf: (route, ts) => route.replyTo ?? ts,
  });
  const route = { chatId: "D0ACMEDM01", bot: "appkey1", replyTo: ROOT };
  await d.forward(route, "agent-uploads", "ws-uploads", Q);
  assert.equal(await d.claims("D0ACMEDM01", ROOT, "b"), true, "a letter in the thread is the answer");
  assert.equal(await d.claims("D0ACMEDM01", ROOT, "also check the staging logs"), false, "other words in the thread go to the agent");
  assert.equal(await d.typed("D0ACMEDM01", ROOT, "b"), null);
  assert.deepEqual(answers, ["Q7:B"]);
  await d.forward(route, "agent-uploads", "ws-uploads", { ...Q, id: "Q8" });
  await d.forward(route, "agent-uploads", "ws-uploads", { ...Q, id: "Q9" });
  assert.match(await d.typed("D0ACMEDM01", ROOT, "a") ?? "", /Two decisions/, "two in one thread: the line asks which");
  assert.deepEqual(answers, ["Q7:B"]);
});

test("decisions: what stands under a title is shortened when the message would be too long for Telegram; the rest stays whole", async t => {
  const long = Array.from({ length: 700 }, (_, i) => `menu${i}`).join(" ").slice(0, 3_990), title = "Mark acme/app#12 ready for review?", options = [{ letter: "A", label: "Do it" }, { letter: "B", label: "Not now" }];
  const { d, sent, edits } = await setup(t), plain = (s: string) => s.replace(/<[^>]+>/g, "");
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", { id: "Q7", title, question: title, background: long, options } as DecisionQuestion);
  const text = plain(sent[0]!.text);
  assert.ok(text.length <= 3_800 && text.length > 3_600, `${text.length} characters`);
  assert.match(text, /^acme uploads needs a decision: Mark acme\/app#12 ready for review\?\n\nmenu0 menu1 /);
  assert.match(text, / menu\d+\u2026\n\nA\. Do it\nB\. Not now\n\nTap an option, or reply with its letter or your own answer\.$/);
  const cut = /(menu\d+)\u2026/.exec(text)![1]!; assert.ok(long.split(" ").includes(cut), "it ends at a whole word");
  assert.equal(sent[0]!.buttons.flat().length, 2);
  await d.press(CHAT, "qa:tok1:A"); assert.ok(plain(edits[0]!.text).length <= 4_096, "also once it is answered");
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", { id: "Q8", title, question: title, background: "It is green.", options } as DecisionQuestion);
  assert.ok(sent[1]!.text.includes("\n\nIt is green.\n\n"), "a short one is whole");
});

test("decisions: a link that doesn't fit whole is left out of a shortened message, never cut to another address", async t => {
  const plain = (s: string) => s.replace(/<[^>]+>/g, ""), title = "Mark acme/app#12 ready for review?", options = [{ letter: "A", label: "Do it" }, { letter: "B", label: "Not now" }];
  const shown = async (background: string) => { const { d, sent } = await setup(t); await d.forward(ROUTE, "agent-uploads", "ws-uploads", { id: "Q7", title, question: title, background, options } as DecisionQuestion); return plain(sent[0]!.text).split("\n\n"); };
  const room = 3_800 - (await shown("x")).join("\n\n").length + 1, url = `https://ci.example.com/runs/${"a1b2/".repeat(430)}log`;
  // The link is longer than half the room: a cut goes back to a space only when that keeps more than half.
  const at = (before: number, after = " and more words".repeat(40)) => `${"y".repeat(9)} ${"z".repeat(before - 11)} ${url}${after}`;
  for (const [what, background, whole] of [
    ["it fits, with room after it", at(room - url.length - 200), true],
    ["the cut is inside it", at(room - 60), false],
    ["the cut is one character before its end", at(room - url.length), false],
    ["the cut is right after it", at(room - url.length - 1), true],
    ["the cut is right after it, and a full stop follows", at(room - url.length - 1, `. ${"more words ".repeat(40)}`), true],
  ] as const) {
    const parts = await shown(background), links = parts[1]!.match(/https?:[^\s\u2026]*/g) ?? [];
    assert.deepEqual(links, whole ? [url] : [], what);
    assert.ok(parts[1]!.startsWith("yyyyyyyyy z") && parts[1]!.endsWith("\u2026"), what); assert.ok(parts.join("\n\n").length <= 3_800, what);
  }
  const long = `https://ci.example.com/${"c3d4/".repeat(790)}`;
  assert.equal((await shown(`The log is at ${long}`))[1], "The log is at\u2026", "one link longer than the whole room");
  assert.equal((await shown(long))[1], "A. Do it\nB. Not now", "nothing but such a link: the title and the options");
});

test("decisions: an answer too long for the message is shown shorter there, and recorded whole", async t => {
  const title = "Mark acme/app#12 ready for review?", options = [{ letter: "A", label: "Do it" }], long = Array.from({ length: 700 }, (_, i) => `menu${i}`).join(" ").slice(0, 3_990);
  const family = "\u{1F469}\u200D\u{1F469}\u200D\u{1F467}", plain = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&amp;/g, "&");
  for (const words of ["not yet, ".repeat(220).trim().slice(0, 1_999), family.repeat(240), `a${family.repeat(240)}`, "<&".repeat(1_000)]) {
    const { d, edits, answers } = await setup(t);
    await d.forward(ROUTE, "agent-uploads", "ws-uploads", { id: "Q7", title, question: title, background: long, options } as DecisionQuestion);
    await d.typed(CHAT, 31001, words);
    assert.deepEqual(answers, [["ws-uploads", "Q7", "other", words]], "recorded whole");
    const text = plain(edits[0]!.text), said = text.slice(text.lastIndexOf("You answered: ") + 14);
    assert.ok(text.length <= 4_096 && text.length > 3_900, `${text.length} characters`);
    assert.ok(said.endsWith("\u2026") && words.startsWith(said.slice(0, -1)), said.slice(-20));
    if (words.includes(family)) assert.equal(said.slice(0, -1).replaceAll(family, "").replace(/^a/, ""), "", "never half an emoji");
    // Answered in Paseo the message says so the same way.
    const other = await setup(t), q = { id: "Q7", title, question: title, background: long, options } as DecisionQuestion;
    await other.d.forward(ROUTE, "agent-uploads", "ws-uploads", q);
    await other.d.questionsChanged([{ id: "ws-uploads", questions: [{ ...q, answer: { choice: "other", words } }] }]);
    assert.ok(plain(other.edits[0]!.text).length <= 4_096, "answered in Paseo");
  }
  const { d, edits } = await setup(t); await d.forward(ROUTE, "agent-uploads", "ws-uploads", Q); await d.typed(CHAT, 31001, "wait for the rc ".repeat(60).trim());
  assert.ok(edits[0]!.text.includes("wait for the rc ".repeat(60).trim()), "one that fits is whole");
});
