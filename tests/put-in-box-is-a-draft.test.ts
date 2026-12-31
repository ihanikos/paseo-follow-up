import { testStore, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Store } from "../server/store";
import { settleFromChat, settlePicks, turnEnded } from "../server/turn-events";
import { Inbox, type AgentInfo } from "../server/inbox";
import type { NeedsYouCall, NeedsYouRecord } from "../shared/brief";
import type { Ledger, Sources } from "../server/inbox-classifier";
import { needsYou } from "../shared/attention";
import { answerMessage, answeredInChat, chatPick, closeAsk, dropUnsentAnswers, questionSchema, type Question } from "../shared/questions";
import { answerQuestionRpc } from "../shared/contracts";
import { INVARIANTS } from "../shared/status-invariants";
import { ACTIVE_SCOPE_MIGRATION } from "../shared/settings";
import { clock, workspace } from "./fixtures";
import { questionHolders } from "../shared/model";
import { until } from "./support/until";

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

test("invariant 292: at a turn's start a message of the developer's settles it at once; any other leaves it open for the agent", async t => {
  const plain = "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55", text = answerMessage(question(), "A"), ME = "main-agent";
  const run = async (messageId: string, o: { before?: "developer" | `agent:${string}`; after?: "developer" } = {}) => {
    const s = await storeWith(t), replied: string[][] = [], no = async () => false;
    const main: AgentInfo = { id: ME, workspaceId: "w1", parentAgentId: null, title: "Main", status: "idle", archivedAt: null, updatedAt: new Date(clock).toISOString(), lastUserMessageAt: null, requiresAttention: false, attentionReason: null };
    let items: unknown[] = [{ type: "user_message", text: "Set up the export", messageId: APP }, { type: "assistant_message", text: "Which one?" }], call: NeedsYouRecord | null = null, now = clock;
    const sources: Sources = { ledger: async () => (await inbox.store.snapshot()).ledger, defer: no, session: no, schedule: no };
    const inbox: Inbox = testStore(Inbox, await tempDir(t, "follow-draft-inbox-"), {
      enabled: async () => ({ enable_inbox: true, enable_finish_flags: true }), sources, now: () => now, graceMs: 5, settleMs: 20, settleStepMs: 5,
      directory: { agents: async () => [main], agent: async () => main, tail: async () => items, workspaces: async () => new Map() },
      briefs: { sink: async () => undefined, call: async () => call, pr: async () => null, prs: async () => [], sentByDeveloper: async (id: string, words: string) => settleFromChat(s.store, "w1", id, [words]), replied: async (_id: string, ids: string[]) => { replied.push(ids); } },
    } as never);
    const choice = async () => (await s.q()).answer?.choice ?? null;
    await inbox.turnStarted(main, "t1");
    const ask: NeedsYouCall = { ask: "Pick a bucket", kind: "decision", decisions: [{ question: "Bucket", options: [{ label: "The cold archive" }, { label: "The shared reports bucket" }], recommend: 0 }] };
    call = { at: now, turnId: "t1", call: ask }; await inbox.turnEnded(main, { kind: "completed" }, "t1");
    now += 60_000; replied.length = 0;
    if (o.before) await inbox.noteDelivery(ME, messageId, o.before);
    items = [{ type: "user_message", text, messageId }];
    await inbox.turnStarted(main, "t2");
    const start = await choice(), asked = replied.length;
    if (o.after) await inbox.noteDelivery(ME, messageId, o.after);
    await turnEnded(s.store, ME, { kind: "completed" }, "t2", [...items, { type: "assistant_message", text: "On it." }], { interruption: null, guarded: false, sources });
    return { start, end: await choice(), asked };
  };
  assert.deepEqual(await run(APP), { start: "A", end: "A", asked: 0 }, "sent from the message box");
  assert.deepEqual(await run(plain, { before: "developer" }), { start: "A", end: "A", asked: 0 }, "delivered for them");
  assert.deepEqual(await run(plain, { after: "developer" }), { start: null, end: "A", asked: 1 }, "Follow-up's list knew it only later: nothing is lost");
  assert.deepEqual(await run(plain), { start: null, end: null, asked: 1 }, "nobody can say who sent it: the agent records it, and is told");
  assert.deepEqual(await run(plain, { before: "agent:a2" }), { start: null, end: null, asked: 0 });
});

test("invariant 292: a pick settled at the turn's end counts and ends the snooze, whichever of the end's two readers is slow", async t => {
  const text = answerMessage(question(), "A"), ME = "main-agent", no = async () => false, sources = sourcesWith();
  const run = async (first: "pick" | "card", { messageId = APP, sent = async () => ({ ids: [], texts: [] }), missed = false, outcome = { kind: "completed" } as Parameters<Inbox["turnEnded"]>[1] }: { messageId?: string; sent?: Sources["sent"]; missed?: boolean; outcome?: Parameters<Inbox["turnEnded"]>[1] } = {}) => {
    const s = await storeWith(t); let now = clock, call: NeedsYouRecord | null = null, items: unknown[] = [{ type: "user_message", text: "Set up the export", messageId: APP }, { type: "assistant_message", text: "Which one?" }];
    const main: AgentInfo = { id: ME, workspaceId: "w1", parentAgentId: null, title: "Main", status: "idle", archivedAt: null, updatedAt: new Date(clock).toISOString(), lastUserMessageAt: null, requiresAttention: false, attentionReason: null };
    const inbox: Inbox = testStore(Inbox, await tempDir(t, "follow-snoozed-pick-"), {
      enabled: async () => ({ enable_inbox: true, enable_finish_flags: true }), sources: { ledger: async () => (await inbox.store.snapshot()).ledger, defer: no, session: no, schedule: no }, now: () => now, graceMs: 5, settleMs: 20, settleStepMs: 5, guard: async () => [{ agentId: ME, turnId: "t2", phase: "attention", dismissed: false, note: "Usage limit" }],
      directory: { agents: async () => [main], agent: async () => main, tail: async () => items, turnItems: async () => items, workspaces: async () => new Map() },
      briefs: { sink: async () => undefined, call: async () => call, pr: async () => null, prs: async () => [], workspaceId: async () => "w1", sentByDeveloper: async (id: string, words: string) => settleFromChat(s.store, "w1", id, [words]),
        settlePicks: async (id: string, read: unknown[]) => { await settlePicks(s.store, id, read, { ...sources, sent }); await inbox.questionsChanged(questionHolders(await s.store.snapshot())); },
        // As the worker does it: a card that a newer one replaced closes its own questions, unless the newest needs_you still points at them.
        settled: async (_id: string, b: { state: string; questionIds: string[] }) => { if (b.state === "superseded" && b.questionIds.includes("Q4") && !call?.questionIds?.includes("Q4")) await s.store.mutate(state => { const q = state.workspaces[0].questions[0]; if (!q.answer) closeAsk(q, { at: new Date(now).toISOString(), reason: "The agent kept going past this brief.", by: null }); }); } },
    } as never);
    s.store.onChanged = async state => { void inbox.questionsChanged(questionHolders(state)); };
    const entry = async () => (await inbox.store.snapshot()).entries[ME]!;
    await inbox.turnStarted(main, "t1");
    call = { at: now, turnId: "t1", call: { ask: "Pick a bucket", kind: "decision", decisions: [{ question: "Bucket", options: [{ label: "The cold archive" }, { label: "The shared reports bucket" }], recommend: 0 }] }, questionIds: ["Q4"] };
    await inbox.turnEnded(main, { kind: "completed" }, "t1");
    await inbox.act({ action: "snooze", agentIds: [ME], until: new Date(clock + 86_400_000).toISOString() });
    // Follow-up wrote to the agent just before, so the start doesn't know the message for theirs and the end settles it.
    now += 60_000; await inbox.noteDelivery(ME, "check-1"); now += 2_000;
    items = [{ type: "user_message", text, messageId }]; if (!missed) await inbox.turnStarted(main, "t2");
    assert.deepEqual([(await s.q()).answer, !!(await entry()).snooze], [null, true]);
    items = [...items, { type: "assistant_message", text: "On it." }]; now += 1_000;
    if (missed) call = { at: now, turnId: "t2", call: { ask: "Read the draft", kind: "action" } };
    let open!: () => void, asked = false; const gate = new Promise<void>(done => { open = done; });
    const other = () => turnEnded(s.store, ME, outcome, "t2", items, { interruption: null, guarded: false, sources: { ...sources, sent: async () => { asked = true; await gate; return { ids: [], texts: [] }; } } });
    if (first === "pick") { open(); await other(); await until(async () => (await entry()).brief?.state !== "open", "the pick reached the card"); await inbox.turnEnded(main, outcome, "t2"); }
    else { const late = other(); if (messageId === APP) await until(() => asked, "the other reader waits"); await inbox.turnEnded(main, outcome, "t2"); open(); await late; }
    const e = await entry();
    return { answer: (await s.q()).answer?.choice ?? null, snoozed: !!e.snooze, flags: e.needs?.reasons.map(r => r.reason) ?? [] };
  };
  const settled = { answer: "A", snoozed: false, flags: ["finished"] };
  assert.deepEqual(await run("pick"), settled, "the pick first");
  assert.deepEqual(await run("card"), settled, "the finished card first");
  // The answer itself: a card that takes the old one's place closes its questions, unless the turn's start sealed it.
  for (const first of ["pick", "card"] as const) {
    assert.deepEqual(await run(first, { missed: true }), settled, `nobody saw the turn start and the agent asks something new in it, ${first} first`);
    assert.deepEqual(await run(first, { outcome: { kind: "failed", error: { message: "Provider overloaded" } } }), { ...settled, flags: ["error"] }, `the turn failed, ${first} first`);
    for (const missed of [false, true]) assert.deepEqual(await run(first, { missed, outcome: { kind: "canceled", reason: "limit" } as never }), { ...settled, flags: ["paused"] }, `paused at a usage limit, ${first} first${missed ? ", start not seen" : ""}`);
  }
  assert.equal((await run("card", { sent: async () => { throw new Error("a record that can't be read"); } })).flags.length, 1, "nobody can say whose it is: the card is still written");
  const other = await run("card", { messageId: "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55" });
  assert.deepEqual([other.answer, other.snoozed], [null, true], "a message that isn't theirs settles nothing and ends no snooze");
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
