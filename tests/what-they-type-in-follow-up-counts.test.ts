import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileSources, type Ledger } from "../server/inbox-classifier";
import { coveredBy } from "../server/their-word";
import { theirMessages } from "../server/their-word-gate";
import { developerTurns, theirOwn } from "../server/start-workspace";
import { sendToAgent as workerSend } from "../server/worker-send";
import { startAsk } from "../shared/overseer";
import { replyMessage } from "../shared/item-reply";
import { briefAnswer, briefReply } from "../shared/brief";
import { answerMessage, type Question } from "../shared/questions";
import { channelInput } from "../shared/channel";
import { sendToAgent } from "../shared/send-behavior";
import { APP_MESSAGE_ID } from "../server/sent-records";
import { tempDir } from "./support/store-temp-dir";

// only-their-message-counts: what the developer types in any of Follow-up's own boxes counts as theirs in the chat it
// goes to, and the same words from an agent never do. Invented data only.

const ME = "agent-1", UUID = "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55", AT = Date.parse("2026-12-20T10:00:00.000Z"), WORDS = "Mark example/app#1 ready for review";
const row = (by?: string): Ledger => [{ agentId: ME, messageId: UUID, at: new Date(AT).toISOString(), ...(by ? { by } : {}) }] as Ledger;
const allows = (texts: { text: string; before: string }[], verb: "ready" | "merge" = "ready") => coveredBy(texts.map((x, i) => ({ id: `m${i}`, ...x })), { verb, targets: [{ kind: "pr", key: "example/app#1", name: "example/app#1" }] }, { workspaces: [], prs: ["example/app#1"], own: ["example/app#1"], ended: [] })[0]!.by !== null;

/** The text each box puts in the chat, by the function that words it. A box that sends the words alone has WORDS. */
const question = { id: "Q1", title: "Which name?", question: "Which name?", options: [{ letter: "A", label: "Menu" }, { letter: "B", label: "Card" }], answer: null } as unknown as Question;
const BOXES: Record<string, string> = {
  "Home's box to the Assistant (follow.overseer-ask)": WORDS,
  "Tell the agent in Catch up (follow.catch-up-note)": WORDS,
  "Reply under a row or a card (follow.reply-item)": replyMessage({ workspaceId: "w1", key: "task:o1" }, { title: "The login test fails", what: "a task", says: "It fails on Mondays" }, WORDS),
  "their own words on a question (follow.answer-question)": answerMessage(question, "other", WORDS),
  "their own words on a card of Needs you (follow.brief-action)": briefAnswer("D1", "Which name?", "other", "", WORDS),
  "Reply on a card of Needs you (follow.brief-action)": briefReply("Which name?", WORDS),
  "Reply about a question on a workspace's page": `About Q1: ${WORDS}`,
  "Slack": channelInput({ channel: "slack", name: "", items: [{ kind: "text", text: WORDS, at: AT }] }),
  "Telegram": channelInput({ channel: "telegram", name: "", items: [{ kind: "text", text: WORDS, at: AT }] }),
};
for (const [box, text] of Object.entries(BOXES)) test(`${box}: theirs when Follow-up delivered it for them, and never an agent's`, async t => {
  const dir = await tempDir(t, "their-boxes-");
  const read = async (by: string | undefined, id = UUID) => theirMessages(async () => ({ start: true, entries: [{ seqStart: 0, timestamp: new Date(AT).toISOString(), turnId: "t1", item: { type: "user_message", text, messageId: id } }] }) as never, ME, fileSources(dir, async () => row(by)), { id: "t1", at: null }, AT, () => null, true);
  assert.ok(allows(await read("developer")), text);
  assert.ok(!allows(await read("agent:agent-2")), "another agent's");
  assert.ok(!allows(await read("developer", "another-id")), "an id nobody noted");
});

test("a quoted row and the line above their words allow nothing, for a step and for a start", async t => {
  const dir = await tempDir(t, "their-boxes-"), sources = fileSources(dir, async () => row("developer"));
  const tail = (text: string) => async () => ({ start: true, entries: [{ seqStart: 0, timestamp: new Date(AT).toISOString(), turnId: "t0", item: { type: "assistant_message", text: "Shall I merge example/app#1?" } }, { seqStart: 1, timestamp: new Date(AT).toISOString(), turnId: "t1", item: { type: "user_message", text, messageId: UUID } }] }) as never;
  for (const order of ["merge it", "Merge example/app#1", WORDS, "Start a new workspace for the login test"]) for (const words of ["Thanks, looks good", "yes"]) for (const text of [
    replyMessage({ workspaceId: "w1", key: "task:o1" }, { title: order, what: "a task", says: order }, words), replyMessage({ workspaceId: "w1", card: "c1" }, { title: order, what: "a card", says: null }, words),
    replyMessage({ permission: "p1", agentId: ME } as never, { title: order, what: "a permission", says: null }, words), briefReply(order, words)]) {
    const own = await theirMessages(tail(text), ME, sources, { id: "t1", at: null }, AT, () => null, true);
    assert.deepEqual(own.map(m => [m.text, m.before]), [[words, ""]], text);
    for (const verb of ["merge", "ready"] as const) assert.equal(allows(own, verb), false, text);
    const turns = await developerTurns(tail(text), ME, sources, AT, 9, () => false);
    assert.deepEqual(turns.map(x => [x.message, x.proposal]), [[words, ""]], text);
    assert.equal(startAsk(turns), null, text);
  }
  const below = replyMessage({ workspaceId: "w1", key: "task:o1" }, { title: "The login test", what: "a task", says: null }, "Start a new workspace for the login test");
  assert.ok(startAsk(await developerTurns(tail(below), ME, sources, AT, 9, () => false)), "below the line it is theirs");
});

/** Every `sendToAgent(…)` call in a folder, whole. */
const calls = (dir: string) => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter(f => /\.tsx?$/.test(f)).flatMap(f => {
  const text = readFileSync(join(dir, f), "utf8");
  return [...text.matchAll(/(?<!function )\bsendToAgent\(/g)].map(m => { let i = m.index! + m[0].length, deep = 1; while (deep && i < text.length) { const c = text[i++]; if (c === "(") deep++; if (c === ")") deep--; } return `${f}: ${text.slice(m.index!, i)}`; });
});

test("a reply box in the app sends with the id Paseo's own box gives, so what they type there is theirs", async t => {
  const sent: { messageId: string }[] = [];
  const handle = { refresh: async () => ({ agent: { status: "idle" } }), timeline: { refetch: async () => ({ entries: [] }) }, send: async (_t: string, o?: never) => { sent.push(o as never); } };
  await sendToAgent(handle, WORDS); await sendToAgent(handle, WORDS); await sendToAgent(handle, WORDS, { messageId: UUID });
  assert.match(sent[0]!.messageId, APP_MESSAGE_ID); assert.notEqual(sent[0]!.messageId, sent[1]!.messageId);
  assert.equal(sent[2]!.messageId, UUID, "one the worker names stays");
  const dir = await tempDir(t, "their-boxes-");
  assert.equal(await theirOwn({ type: "user_message", text: WORDS, messageId: sent[0]!.messageId }, AT, ME, fileSources(dir, async () => [])), WORDS);
});

test("the worker's sends refuse to go without an id, and nothing in it uses the app's", async () => {
  const sent: unknown[] = [], handle = { refresh: async () => null, timeline: { refetch: async () => ({ entries: [] }) }, send: async (_t: string, o?: never) => { sent.push((o as unknown as { messageId?: string }).messageId); } };
  for (const options of [undefined, {}, { messageId: undefined }, { messageId: "" }]) await assert.rejects(workerSend(handle, WORDS, options as never), /has to name its id/);
  await workerSend(handle, WORDS, { messageId: UUID });
  assert.deepEqual(sent, [UUID]);
  const worker = ["index.server.ts", ...readdirSync("server", { recursive: true, encoding: "utf8" }).filter(f => /\.m?ts$/.test(f)).map(f => join("server", f))].filter(f => f !== join("server", "worker-send.ts"));
  assert.ok(worker.length > 60);
  assert.deepEqual(worker.filter(f => /import\s*\{[^}]*\bsendToAgent\b[^}]*\}\s*from\s*"[^"]*send-behavior"|import\s*\*[^;]*send-behavior"/.test(readFileSync(f, "utf8"))), [], "import it from server/worker-send.ts");
});

test("every box in the app sends that way, and only what was typed in it, never a text of ours", () => {
  const boxes = calls("client");
  assert.ok(boxes.length >= 6, String(boxes.length));
  assert.deepEqual(boxes.filter(c => /messageId/.test(c)), []);
  // A button with a fixed text would count as the developer's words. `about` is the item's own id ("About Q1: ...").
  assert.deepEqual(boxes.filter(c => !/^[^:]+: sendToAgent\((?:agent\.handle!|paseo\.agents\.ref\(agentId\)), (?:words|text|about \? `About \$\{about\}: \$\{words\}` : words), images/.test(c)), [], "send only a box's own words this way; a text of ours goes through the worker");
  const direct = readdirSync("client", { recursive: true, encoding: "utf8" }).filter(f => /\.tsx?$/.test(f) && /agents\.ref\([^)]*\)\.send\(|\bhandle!?\.send\(/.test(readFileSync(join("client", f), "utf8")));
  assert.deepEqual(direct, [], "send through sendToAgent (shared/send-behavior.ts)");
  const index = readFileSync("index.server.ts", "utf8"), ask = index.slice(index.indexOf("handle(rpc.overseerAskRpc"));
  assert.match(ask.slice(0, ask.indexOf("\n")), /ledgerBy\(actorOf\(context\)\)/, "an agent's overseer_ask comes the same way, and is noted as that agent's");
});
