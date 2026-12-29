import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AnswersBack, type AnswerRequest } from "../server/answers-back";
import { BUNDLE_FILE, BUNDLE_MS, DecisionBundle, type BundledDecision, type DecisionRow } from "../server/decision-bundle";
import { againText, LineOwed, OWED_SETTLE_MS, OWED_STRAIGHT_MS } from "../server/line-owed";
import { RELAY_FILE, RelayReturn, type RelayRequest } from "../server/relay-return";
import { askersChat, keptChat, personFor, whoAskedLine } from "../server/telegram-people";
import { channelInput } from "../shared/channel";
import { answerReport } from "../shared/answer-report";
import { decisionReport } from "../shared/decision-report";
import { noticeOrigin } from "../shared/relay";
import { straightAnswer, straightDecisions, straightNotice } from "../shared/straight";
import { tempDir } from "./support/store-temp-dir";

// a-line-answers-the-person-who-asked: Dana and Sam are both paired on Telegram. What Dana asked for goes to Dana, whoever
// wrote last, and with nobody known to have asked it goes to neither. Every name, id and text here is invented.

const T0 = 1_800_000_000_000, BOT = "42";
const DANA = { userId: 7001, chatId: 7001, name: "Dana", at: 1 }, SAM = { userId: 7002, chatId: 7002, name: "Sam", at: 2 };
const BOTH = [DANA, SAM];
const wrote = (who: typeof DANA, text: string) => ({ key: `telegram:${BOT}:${who.chatId}:${text.length}-${text.length}`, line: "telegram" as const, chat: String(who.chatId), thread: null, images: [], text: channelInput({ channel: "telegram", name: who.name, items: [{ kind: "text", text, at: 0 }] }) });
const ask = (over: Partial<RelayRequest> = {}): RelayRequest => ({ id: "ctx-0000000a", workspaceId: "ws-export", askedOf: "agent-export", state: "asking", answer: null, error: null, deliveredAt: new Date(T0).toISOString(), origin: { channel: "telegram" }, ...over });

async function owedLine(t: { after(fn: () => unknown): void }) {
  const f = { now: T0, straight: [] as { chat: string | null; key: string }[], said: [] as (string | null)[], sent: [] as string[], directory: await tempDir(t, "two-people-") };
  const owed = new LineOwed({
    directory: f.directory, now: () => f.now, agent: async () => "assistant-1", turn: () => null, again: async () => null, away: async () => null, guard: async () => null, resets: async () => T0 + 5 * 3_600_000,
    send: async m => { f.sent.push(m.key); }, item: async () => ({ state: "sent", reason: null, leftAt: T0, behind: false, to: "assistant-1" }),
    theirs: async (_line, chat) => chat === null || BOTH.some(u => String(u.chatId) === chat),
    post: async (_line, chat) => { f.said.push(chat); }, straight: async o => { f.straight.push({ chat: o.chat, key: o.key }); return "sent"; }, withdraw: async () => true,
  });
  t.after(() => owed.stop());
  return { f, owed, out: () => owed.turnEnded({ agent: "assistant-1", startedAt: T0, endedAt: f.now, kind: "failed", why: "Claude AI usage limit reached|1", provider: "claude", turnId: null, compacted: false }), pass: (ms: number) => { f.now += ms; return owed.settled(); } };
}
/** The relay as index.server.ts builds it for these people; `last` is whoever wrote last. */
const relayFor = (directory: string, paired = BOTH) => new RelayReturn({ directory, now: () => T0, route: async chat => { const chatId = askersChat(chat, paired); return { chatId, bot: BOT, replyTo: chatId && chatId + 90_000 }; } });

test("the Assistant answers Dana while Sam wrote last: the request is Dana's, from the message it is answering", async t => {
  const { owed } = await owedLine(t), dana = wrote(DANA, "Is the export ready?"), sam = wrote(SAM, "Morning!");
  await owed.took(dana); await owed.took(sam);
  assert.equal(await owed.askedBy("telegram", dana.text), "7001");
  assert.equal(await owed.askedBy("telegram", `${dana.text}\n<paseo-message kind="user-message"/>`), "7001", "with what Paseo adds");
  assert.equal(await owed.askedBy("telegram", againText(dana.text)), "7001", "sent again after a stop");
  assert.equal(await owed.askedBy("telegram", `${dana.text}\n\n---\n\n${sam.text}`), null, "two people's in one prompt: neither is picked");
  assert.equal(await owed.askedBy("telegram", "Telegram, from Kim (a message):\n\nHi"), null);
  assert.equal(await owed.askedBy("slack", dana.text), null);
});

test("an answer and a decision go to the person who asked, not to who wrote last", async t => {
  const { f, owed, out, pass } = await owedLine(t), directory = await tempDir(t, "two-people-relay-"), relay = relayFor(directory);
  t.after(() => relay.stop());
  // Both orders of the save's own look and the Assistant's word on who asked.
  await Promise.all([relay.changed([ask()]), relay.bind("ctx-0000000a", DANA.chatId)]);
  assert.deepEqual(JSON.parse(await readFile(join(directory, RELAY_FILE), "utf8")).bound.map((b: { chatId: number; replyTo: number }) => [b.chatId, b.replyTo]), [[7001, 97_001]]);
  await relay.changed([ask()]);
  assert.deepEqual(await relay.routeFor("agent-export", [ask()]), { chatId: 7001, bot: BOT, replyTo: 97_001 });
  const again = relayFor(directory); t.after(() => again.stop());
  assert.equal(await again.chatOf("ctx-0000000a"), 7001, "after a restart too");

  const tell = async (text: string, key: string, chat: number | null) => owed.took({ key, line: "telegram", chat: chat === null ? null : String(chat), thread: null, text: text + whoAskedLine(chat, BOTH), images: [], notice: true });
  const answers = new AnswersBack({ directory: f.directory, now: () => T0, name: async () => "Acme export", tell: async (text, key, id) => tell(text, key, await again.chatOf(id) ?? null) });
  t.after(() => answers.stop());
  const request = { ...ask(), ask: "Is the export ready?", via: "assistant" } as AnswerRequest;
  await answers.changed([request]); await answers.changed([{ ...request, state: "answered", answer: "Yes." }]);

  let now = T0; const row: DecisionRow = { id: "Q1", title: "Which format?", question: "CSV or JSON?", options: [{ letter: "A", label: "CSV" }], recommend: null, links: [], answer: null, closed: null };
  const bundle = new DecisionBundle({
    directory: f.directory, now: () => now, assistant: async () => "assistant-1", row: async () => row, direct: async () => assert.fail("the Assistant is there"),
    tell: async (line, items, key) => tell(decisionReport({ line, items: items.map(i => ({ id: i.questionId, workspaceId: i.workspaceId, agentId: i.agentId, name: "Acme", thread: null, link: null, title: row.title, question: row.question, options: row.options, recommend: null, links: [], cards: [], hasText: false })) }), key, items[0]!.route.chatId as number | null),
  });
  t.after(() => bundle.stop());
  const from = (workspaceId: string, chatId: number | null): BundledDecision => ({ line: "telegram", route: { chatId, bot: BOT }, agentId: "agent-export", workspaceId, questionId: "Q1" });
  await bundle.add([from("ws-export", 7001), from("ws-sams", 7002), from("ws-unknown", null)]); now += BUNDLE_MS; await bundle.look();

  await out(); await pass(OWED_SETTLE_MS); await pass(OWED_STRAIGHT_MS);
  assert.deepEqual(f.straight, [{ chat: "7001", key: "answer:ctx-0000000a" }, { chat: "7001", key: "decisions:telegram:ws-export:Q1" }, { chat: "7002", key: "decisions:telegram:ws-sams:Q1" }], "each person's own, and nobody gets the one nobody is known to have asked for");
});

test("nobody known to have asked: the Assistant hears of it, and nothing is said or sent to either of them", async t => {
  const { f, owed, out, pass } = await owedLine(t);
  const text = answerReport({ ask: "Is it done?", name: "Acme", agentId: "agent-1", origin: { channel: "telegram" }, event: { kind: "answered", answer: "Yes." } });
  await owed.took({ key: "answer:ctx-1", line: "telegram", chat: null, thread: null, text, images: [], notice: true });
  await out(); await pass(OWED_SETTLE_MS); await pass(OWED_STRAIGHT_MS); await pass(60 * 60_000);
  assert.deepEqual([f.straight, f.said], [[], []]);
  await pass(5 * 3_600_000); assert.deepEqual(f.sent, ["answer:ctx-1:again:1"], "it goes to the Assistant when that can work again");
});

test("one person: no doubt, as before; one who was unpaired since gets nothing and nobody else gets it", async t => {
  assert.equal(askersChat(undefined, [DANA]), 7001); assert.equal(askersChat("7001", BOTH), 7001);
  assert.equal(askersChat(undefined, BOTH), null); assert.equal(askersChat("7001", [SAM]), null); assert.equal(askersChat(undefined, []), null);
  const directory = await tempDir(t, "two-people-one-"), relay = relayFor(directory, [DANA]); t.after(() => relay.stop());
  await relay.changed([ask()]); assert.equal(await relay.chatOf("ctx-0000000a"), 7001);
  const several = relayFor(await tempDir(t, "two-people-both-")); t.after(() => several.stop());
  await several.changed([ask()]); assert.equal(await several.chatOf("ctx-0000000a"), null, "never the last one to write");
  assert.deepEqual(await several.routeFor("agent-export", [ask()]), { chatId: null, bot: BOT, replyTo: null });
  const late = relayFor(await tempDir(t, "two-people-gone-"), [SAM]); t.after(() => late.stop());
  await late.bind("ctx-0000000a", null); await late.changed([ask()]);
  assert.equal(await late.chatOf("ctx-0000000a"), null, "said by the Assistant's side before the first look, with one already gone");
  assert.equal(askersChat(await several.chatOf("ctx-0000000a"), [SAM]), null, "one of two leaves: the other still isn't known to have asked");
});

test("Dana's work opens a decision after Dana was unpaired: it never becomes Sam's, with or without an Assistant", async t => {
  const row: DecisionRow = { id: "Q1", title: "Which format?", question: "CSV or JSON?", options: [{ letter: "A", label: "CSV" }], recommend: null, links: [], answer: null, closed: null };
  // What index.server.ts does: the route when the decision opens, then the lookup when it is told or sent.
  for (const [asked, atOpen, atSend] of [["7001", [SAM], [SAM]], ["7001", BOTH, [SAM]], [undefined, BOTH, [SAM]]] as const) for (const assistant of [null, "assistant-1"]) {
    let now = T0; const direct: (number | null)[] = [], told: string[] = [], directory = await tempDir(t, "two-people-left-");
    const bundle = new DecisionBundle({
      directory, now: () => now, assistant: async () => assistant, row: async () => row,
      direct: async d => { direct.push(askersChat(d.route.chatId, atSend)); },
      tell: async (_line, items) => { told.push(whoAskedLine(askersChat(items[0]!.route.chatId, atSend), atSend)); },
    });
    t.after(() => bundle.stop());
    await bundle.add([{ line: "telegram", route: { chatId: keptChat(asked, atOpen), bot: BOT }, agentId: "agent-export", workspaceId: "ws-export", questionId: "Q1" }]);
    now += BUNDLE_MS; await bundle.look();
    if (assistant) { assert.equal(told.length, 1); assert.match(told[0]!, /write nothing there/); assert.doesNotMatch(told[0]!, /Sam|7002/); }
    else assert.deepEqual(direct, [null], "sent to nobody: it stays in Needs you");
  }
});

test("a bundle saved before this with two people's decisions under one key goes out as each person's own, once", async t => {
  const directory = await tempDir(t, "two-people-mixed-"), key = "decisions:telegram:ws-export:Q1";
  const saved = [["ws-export", 7001], ["ws-sams", 7002], ["ws-danas", 7001], ["ws-sams-2", 7002]].map(([workspaceId, chatId]) => ({ line: "telegram", route: { chatId, bot: BOT }, agentId: "agent-1", workspaceId, questionId: "Q1", at: T0, key }));
  await writeFile(join(directory, BUNDLE_FILE), JSON.stringify({ version: 1, waiting: saved }));
  const row: DecisionRow = { id: "Q1", title: "Which?", question: "A or B?", options: [], recommend: null, links: [], answer: null, closed: null };
  let now = T0, down = true; const told: [string, string[], unknown[]][] = [];
  const make = () => { const b = new DecisionBundle({ directory, now: () => now, assistant: async () => "assistant-1", row: async () => row, direct: async () => assert.fail("the Assistant is there"),
    tell: async (_line, items, k) => { told.push([k, items.map(i => i.workspaceId), [...new Set(items.map(i => i.route.chatId))]]); if (down) throw new Error("offline"); } }); t.after(() => b.stop()); return b; };
  const each = [[key, ["ws-export", "ws-danas"], [7001]], ["decisions:telegram:ws-sams:Q1", ["ws-sams", "ws-sams-2"], [7002]]];
  await make().look(); assert.deepEqual(told.splice(0), each);
  down = false; now += 60 * 60_000;
  await make().look(); assert.deepEqual(told, each, "the same keys on the next try, after a restart too");
});

test("Dana's question while Telegram can't be reached is still Dana's once it can", async t => {
  const directory = await tempDir(t, "two-people-late-"), f = { bot: null as string | null, paired: BOTH };
  const make = () => { const r = new RelayReturn({ directory, now: () => T0, route: async chat => { if (!f.bot) return null; const chatId = askersChat(chat, f.paired); return { chatId, bot: f.bot, replyTo: chatId && chatId + 90_000 }; } }); t.after(() => r.stop()); return r; };
  const relay = make(); await relay.bind("ctx-0000000a", DANA.chatId); await relay.changed([ask()]);
  assert.equal(await relay.chatOf("ctx-0000000a"), 7001);
  assert.equal(await relay.routeFor("agent-export", [ask()]), null, "nothing goes out without a bot");
  const later = make(); f.paired = [SAM]; f.bot = BOT; await later.changed([ask()]);
  assert.equal(await later.routeFor("agent-export", [ask()]), null, "a bot Dana isn't paired with doesn't become theirs");
  f.paired = BOTH; await later.changed([ask()]);
  assert.deepEqual(await later.routeFor("agent-export", [ask()]), { chatId: 7001, bot: BOT, replyTo: 97_001 });
  f.bot = "43"; assert.equal(await later.routeFor("agent-export", [ask()]), null, "another bot connected since: it stays in Paseo");
});

test("nobody known and Telegram not connected yet: the bot follows, the person never does", async t => {
  const directory = await tempDir(t, "two-people-nobody-"), f = { bot: null as string | null };
  const make = () => { const r = new RelayReturn({ directory, now: () => T0, route: async chat => { if (!f.bot) return null; const chatId = askersChat(chat, [SAM]); return { chatId, bot: f.bot, replyTo: chatId && chatId + 90_000 }; } }); t.after(() => r.stop()); return r; };
  const before = make(); await before.bind("ctx-0000000a", null); await before.changed([ask()]);
  assert.equal(await before.routeFor("agent-export", [ask()]), null);
  f.bot = BOT; const later = make(); await later.changed([ask()]);
  assert.deepEqual(await later.routeFor("agent-export", [ask()]), { chatId: null, bot: BOT, replyTo: null }, "as one kept while connected: the Assistant hears of it, Sam gets nothing");
});

test("what a notice passes as `to` always means that person: a name that reads as another's id, or that quoting changes, gives the id", () => {
  const odd = [{ ...DANA, name: "7002" }, SAM, { userId: 7003, chatId: 7003, name: "Kim  Lee", at: 3 }, { userId: 7004, chatId: 7004, name: "Al ".repeat(40), at: 4 }];
  for (const u of odd) assert.equal(personFor(JSON.parse(/pass to: ("[^"]+")/.exec(whoAskedLine(u.chatId, odd))![1]!) as string, odd), u);
  assert.throws(() => personFor(undefined, odd), /Pass to: 7001 \(7002\), Sam, 7003 \(Kim {2}Lee\), 7004/);
});

test("telegram_send with several people paired needs to know who: nothing goes to the last writer", () => {
  assert.equal(personFor(undefined, [DANA]), DANA);
  assert.throws(() => personFor(undefined, BOTH), /Nothing was sent: several people are paired, so say who it's for\. Pass to: Dana, Sam\./);
  assert.equal(personFor("Sam", BOTH), SAM); assert.equal(personFor("7001", BOTH), DANA);
  assert.throws(() => personFor("Kim", BOTH), /No paired person is called Kim\. Paired: Dana, Sam\./);
  assert.throws(() => personFor(undefined, []), /Nobody is paired/);
  const two = [DANA, { ...SAM, name: "Dana" }];
  assert.throws(() => personFor("Dana", two), /more than one paired person is called Dana\. Pass to: 7001 \(Dana\), 7002 \(Dana\)\./);
  assert.equal(personFor("7002", two), two[1]);
});

test("a notice says who asked, so the Assistant can name them, and still reads as the same notice", () => {
  const text = answerReport({ ask: "Is it done?", name: "Acme", agentId: "agent-1", origin: { channel: "telegram" }, event: { kind: "answered", answer: "Yes." } });
  assert.equal(whoAskedLine(7001, [DANA]), "");
  const named = text + whoAskedLine(7001, BOTH);
  assert.match(named, /\n\nSeveral people are on Telegram, and this is for one of them: pass to: "Dana" to telegram_send\.$/);
  assert.match(whoAskedLine(7001, [DANA, { ...SAM, name: "Dana" }]), /pass to: "7001"/);
  assert.match(whoAskedLine(null, BOTH), /doesn't know which of them asked/);
  assert.match(whoAskedLine(askersChat("7001", [SAM]), [SAM]), /isn't paired on Telegram any more, and someone else is: write nothing there/, "the only one left isn't who asked");
  assert.deepEqual([straightAnswer(named), noticeOrigin(named), straightNotice(named)], [straightAnswer(text), noticeOrigin(text), straightNotice(text)]);
  const decision = decisionReport({ line: "telegram", items: [{ id: "Q1", workspaceId: "ws-1", agentId: "agent-1", name: "Acme", thread: null, link: null, title: "Which?", question: "A or B?", options: [], recommend: null, links: [], cards: [], hasText: false }] });
  assert.deepEqual(straightDecisions(decision + whoAskedLine(7001, BOTH)), straightDecisions(decision));
});

test("wiring: who wrote last is read only for open questions while the developer is on Telegram", async () => {
  const src = await readFile(new URL("../index.server.ts", import.meta.url), "utf8");
  assert.equal([...src.matchAll(/\.lastChat\(\)/g)].length, 1);
  // One lookup, when it goes out: what a route or a notice carries is the chat as it was kept.
  assert.match(src, /chatId: \(await import\("\.\/server\/telegram-people"\)\)\.keptChat\(origin!\.chat, paired\)/);
  assert.match(src, /const telegramOpen = async \(\) => \{[^}]*\.lastChat\(\)/);
});
