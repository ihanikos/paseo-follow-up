import { testStore, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Store } from "../server/store";
import { turnEnded } from "../server/turn-events";
import type { Ledger, Sources } from "../server/inbox-classifier";
import { needsYou } from "../shared/attention";
import { answerMessage, answeredInChat, chatPick, dropUnsentAnswers, questionSchema, type Question } from "../shared/questions";
import { answerQuestionRpc } from "../shared/contracts";
import { INVARIANTS } from "../shared/status-invariants";
import { ACTIVE_SCOPE_MIGRATION } from "../shared/settings";
import { clock, workspace } from "./fixtures";

/**
 * Invariant 292 (a-draft-is-not-an-answer). 2026-12-06: on a question card in the chat the developer pressed "Put in the
 * message box" on option A; the card at once read "In your message box · not sent yet" with A ticked as "Your answer".
 * They deleted the text from the composer and the card stayed that way. Root cause: Put in chat (and Copy) recorded the
 * answer on the server with a waiting delivery state, though nothing had reached the agent. A draft is not an answer:
 * the question stays open until a message carrying the pick is actually sent.
 */
const question = (patch: Partial<Question> = {}): Question => questionSchema.parse({
  id: "Q4", title: "Where should the nightly export land?", question: "Which bucket gets the nightly ledger export?", askedBy: "main-agent",
  askedAt: new Date(clock).toISOString(), mode: "stop", options: [{ letter: "A", label: "The cold archive" }, { letter: "B", label: "The shared reports bucket" }], ...patch,
});
const APP = "msg_1766000000000_ab";
const tail = (texts: string[], messageId = APP) => [...texts.map(text => ({ type: "user_message", text, messageId })), { type: "assistant_message", text: "On it." }];
const sourcesWith = (ledger: Ledger = []): Sources => { const no = async () => false; return { ledger: async () => ledger, defer: no, session: no, schedule: no }; };

async function storeWith(t: { after: (fn: () => unknown) => void }, q: Question = question()) {
  const root = await tempDir(t, "follow-draft-");
  const store = testStore(Store, root);
  await store.mutate(s => { s.migrations = [ACTIVE_SCOPE_MIGRATION]; s.workspaces.push(workspace({ id: "w1", questions: [q] })); });
  return { store, q: async () => (await store.snapshot()).workspaces[0].questions[0], w: async () => (await store.snapshot()).workspaces[0] };
}
const end = (s: { store: Store }, turnId: string, ...texts: string[]) => turnEnded(s.store, "main-agent", { kind: "completed" }, turnId, tail(texts), { interruption: null, guarded: false, sources: sourcesWith() });
const asksStill = (w: ReturnType<typeof workspace>) => needsYou(w, clock).some(i => i.kind === "question" && i.key.includes("Q4"));

test("invariant 292: Put in the message box and Copy record nothing on the server; the client only fills the box or the clipboard", () => {
  const base = { workspaceId: "w1", questionId: "Q4", choice: "A" };
  for (const action of ["chat", "copy"]) assert.equal(answerQuestionRpc.input.safeParse({ ...base, action }).success, false, `${action} is not an answer`);
  assert.equal(answerQuestionRpc.input.safeParse({ ...base, action: "send" }).success, true);
  const card = readFileSync(new URL("../client/questions.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(card, /quick\("chat"\)|quick\("copy"\)/, "the card never records a draft as an answer");
});

test("invariant 292: put in the box, nothing sent: the question stays open and keeps asking in Needs you", async t => {
  const s = await storeWith(t);
  await end(s, "t1");
  assert.equal((await s.q()).answer, null);
  assert.ok(asksStill(await s.w()), "still a question in Needs you, not an answer waiting");
});

test("invariant 292: put in the box, then sent: the message settles the question as the pick it carries", async t => {
  const s = await storeWith(t);
  await end(s, "t1", answerMessage(question(), "A", "Finance asks when they need a file"));
  const q = await s.q();
  assert.equal(q.answer?.choice, "A");
  assert.equal(q.answer?.words, "Finance asks when they need a file");
  assert.equal(q.answer?.by, "developer");
  assert.equal(q.answer?.delivery.state, "sent");
  assert.equal(q.answer?.delivery.to, "main-agent");
  assert.equal(asksStill(await s.w()), false);
});

test("invariant 292: at a turn's end only a message of the developer's settles a question", async t => {
  const plain = "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55", at = new Date(clock).toISOString(), text = answerMessage(question(), "A");
  const settled = async (messageId: string | undefined, sources: Sources) => {
    const s = await storeWith(t), items = messageId ? tail([text], messageId) : [{ type: "user_message", text }];
    await turnEnded(s.store, "main-agent", { kind: "completed" }, "t1", items, { interruption: null, guarded: false, sources });
    return (await s.q()).answer?.choice ?? null;
  };
  assert.equal(await settled(APP, sourcesWith()), "A", "typed in the app");
  assert.equal(await settled(plain, sourcesWith([{ agentId: "main-agent", messageId: plain, at, by: "developer" }])), "A", "delivered for them");
  assert.equal(await settled(plain, sourcesWith([{ agentId: "main-agent", messageId: plain, at, by: "agent" }])), null, "delivered for somebody else");
  assert.equal(await settled(plain, sourcesWith()), null, "nobody can say who sent it");
  assert.equal(await settled(undefined, sourcesWith()), null);
  assert.equal(await settled(APP, { ...sourcesWith(), sent: async () => ({ ids: [], texts: [text] }) }), null, "a record says that a program sent it");
});

test("invariant 292: the developer's own draft around it and an edited note still count; the note is what was sent", async t => {
  const s = await storeWith(t);
  const sent = answerMessage(question(), "B", "Weekly is enough").replace("Weekly is enough", "Weekly is enough, keep 90 days");
  await end(s, "t1", `Also rename the job to ledger-nightly.\n\n${sent}`);
  const q = await s.q();
  assert.equal(q.answer?.choice, "B");
  assert.equal(q.answer?.words, "Weekly is enough, keep 90 days");
});

test("invariant 292: put in the box, then something unrelated sent: the question stays open", async t => {
  const s = await storeWith(t);
  await end(s, "t1", "Unrelated: the onboarding email footer has a typo.");
  assert.equal((await s.q()).answer, null);
  assert.ok(asksStill(await s.w()));
});

test("invariant 292: a pick edited so it no longer names one option (another letter with A's words, an unknown letter) leaves it open", () => {
  const q = question();
  const original = answerMessage(q, "A");
  assert.deepEqual(chatPick(q, original), { choice: "A" });
  assert.equal(chatPick(q, original.replace("A — The cold archive", "B — The cold archive")), null, "B with A's label is ambiguous");
  assert.equal(chatPick(q, original.replace("A — The cold archive", "Z — Somewhere else")), null);
  assert.deepEqual(chatPick(q, original.replace("A — The cold archive", "B")), { choice: "B" }, "a bare letter names its option");
  assert.equal(chatPick(q, original.replace("Follow-up answer Q4", "Follow-up answer Q5")), null, "another question's marker");
  assert.equal(chatPick(q, `I said ${original}`), null, "the marker must start a line");
  const other = answerMessage(q, "other", "Both, mirrored");
  assert.deepEqual(chatPick(q, other), { choice: "other", words: "Both, mirrored" });
  const free = question({ options: [] });
  assert.deepEqual(chatPick(free, answerMessage(free, "Every night at 02:00 — UTC")), { choice: "Every night at 02:00 — UTC" });
});

test("invariant 292: answeredInChat settles only open questions, once", () => {
  const w = workspace({ questions: [question(), question({ id: "Q5", closed: { at: new Date(clock).toISOString(), reason: "Withdrawn", by: null } })] });
  const texts = [answerMessage(question(), "A"), answerMessage(question({ id: "Q5" }), "B")];
  assert.deepEqual(answeredInChat(w.questions, "main-agent", texts, "2026-01-01T10:05:00.000Z"), ["Q4"]);
  assert.deepEqual(answeredInChat(w.questions, "main-agent", texts, "2026-01-01T10:06:00.000Z"), [], "already answered");
});

test("invariant 292: the one-time repair reopens a question whose stored answer was only copied or put in the box", () => {
  const at = new Date(clock).toISOString();
  const inBox = question({ answer: { choice: "A", at, by: "developer", delivery: { state: "in-chat", to: "main-agent", messageId: null, at, reason: null } } as never });
  const copied = question({ id: "Q5", answer: { choice: "B", at, by: "developer", delivery: { state: "copied", to: null, messageId: null, at, reason: null } } as never });
  const sent = question({ id: "Q6", answer: { choice: "A", at, by: "developer", delivery: { state: "sent", to: "main-agent", messageId: null, at, reason: null } } as never });
  const w = workspace({ questions: [inBox, copied, sent] });
  assert.deepEqual(dropUnsentAnswers(w), ["Q4", "Q5"]);
  assert.deepEqual(w.questions.map(q => q.answer?.choice ?? null), [null, null, "A"]);
});

test("invariant 292 is registered", () => {
  const inv = INVARIANTS.find(i => i.id === "a-draft-is-not-an-answer");
  assert.ok(inv);
  assert.equal(inv.check(workspace({ questions: [question()] }), clock), null);
});
