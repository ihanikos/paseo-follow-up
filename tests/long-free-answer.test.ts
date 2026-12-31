// what-you-typed-is-what-gets-sent (invariant 53), its length: the field of a question without options takes 2,000
// characters, but the answer went out as `choice`, which allowed 200, so a longer one was refused everywhere. It is
// stored as `other` with the whole text in `words` (storedAnswer), a shape every version since 1.4 reads, and every
// surface reads it back as the answer itself (givenAnswer).
import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { fileTempDir, testStore } from "./support/store-temp-dir";
import { act, create, createElement, theme } from "./support/render";
import { clock, workspace } from "./fixtures";
import { answeredInChat, answerHeading, answerLabel, answerMessage, chatPick, parseAnswerMessage, questionSchema, replyText, type Question } from "../shared/questions";
import { answerQuestionRpc, recordAnswerRpc } from "../shared/contracts";
import { answerLanded } from "../shared/optimistic-answers";
import { seedDraft } from "../shared/question-draft";
import { imageLine } from "../shared/images";
import { liteHistory as liteWorkspace } from "../shared/lite-list";
import { momentView } from "../shared/moments";
import { INVARIANTS } from "../shared/status-invariants";
import { workspaceSchema } from "../shared/model";
import { developerAnswer, recordAnswer } from "../server/questions";
import { RPC_TOOLS } from "../server/agent-parity";
import { Engine } from "../server/engine";
import { Store } from "../server/store";

const { QuestionBody } = await import("../client/questions");
const { setPendingAnswer, failPendingAnswer, clearPendingAnswer, draftUnsent } = await import("../client/pending-answers");
const { forgetDrafts } = await import("../client/question-draft");
const temporary = fileTempDir("follow-long-answer-");

const W = workspace({}).id;
/** Exactly `n` characters over several lines, with a dash in it: what splits an option from its label. */
const long = (n: number) => `Start with the export — then the import.\nSecond line.\n${"The rest of the plan. ".repeat(120)}`.slice(0, n - 1) + "!";
const free = (over: Partial<Question> = {}): Question => questionSchema.parse({ id: "Q1", title: "Rollout plan", question: "How should we roll it out?", askedBy: "main-agent", askedAt: new Date(clock).toISOString(), mode: "stop", options: [], ...over });
const lettered = () => free({ options: [{ letter: "A", label: "x".repeat(200) }, { letter: "B", label: "Later" }] });
/** What 2.11.2 and earlier check a saved answer against; one failure there refuses the whole file. */
const OLD_ANSWER = z.object({ choice: z.string().trim().max(200), words: z.string().trim().max(2000).optional() });
const whole = (q: Question, text: string) => {
  OLD_ANSWER.parse(q.answer);
  questionSchema.parse(q);
  const a = q.answer!, message = answerMessage(q, a.choice, a.words);
  assert.ok(message.includes(text), "the agent gets the whole text");
  assert.doesNotMatch(message, /Something else|None of your options/);
  const card = parseAnswerMessage(message)!;
  assert.equal([card.choice, card.label].filter(Boolean).join(" — "), text, "the chat card shows it whole");
  const heading = answerHeading(q)!;
  assert.equal(heading.label, text); assert.equal(heading.words, undefined, "once, not twice"); assert.equal(heading.agentWords, true);
  assert.equal(answerLabel(q, a.choice, a.words).replace(/\s+/g, " "), text.replace(/\s+/g, " "));
  assert.ok(replyText(q, a.choice, a.words).endsWith(text));
};

for (const n of [200, 201, 2000]) {
  const text = long(n);
  test(`${n} characters on a question without options: every way in takes them, saved and read whole`, async () => {
    assert.equal(text.length, n);
    const w = workspace({ questions: [free()] });
    const sent = answerQuestionRpc.input.parse({ workspaceId: w.id, questionId: "Q1", choice: text, action: "send" });
    whole(developerAnswer(w, "Q1", sent.choice, sent.words, "send", clock), text);

    const r = workspace({ questions: [free()] });
    const recorded = recordAnswerRpc.input.parse({ agentId: "main-agent", id: "Q1", choice: text });
    whole(recordAnswer(r, "main-agent", "Q1", recorded.choice, recorded.words, clock), text);

    const tool = RPC_TOOLS.find(t => t.name === "answer_question")!;
    assert.equal((tool.input as z.ZodType<{ choice: string }>).parse({ workspaceId: w.id, questionId: "Q1", choice: text }).choice, text);

    // Put in chat, then sent from the message box.
    const chat = [free()];
    assert.deepEqual(answeredInChat(chat, "main-agent", [answerMessage(free(), text)], new Date(clock).toISOString()), ["Q1"]);
    whole(chat[0]!, text);
  });

  test(`${n} characters: the engine saves them, an answer survives a restart, and a lost reply reads as landed`, async () => {
    const path = `${temporary}/${n}`, store = testStore(Store, path);
    await store.mutate(state => { state.workspaces.push(workspace({ questions: [free()] })); });
    const engine = new Engine(store, { observe: async () => new Map() } as never, { observe: async () => ({ busy: false, reason: null, archived: false }), send: async () => undefined, label: async () => undefined } as never, () => clock);
    const { question } = await engine.answer(W, "Q1", text, undefined, "send");
    whole(question, text);
    await store.flush();
    const again = (await testStore(Store, path).snapshot()).workspaces.find(w => w.id === W)!.questions[0]!;
    whole(again, text);
    assert.equal(answerLanded(again, { choice: text }), "landed");
    assert.equal(answerLanded(again, { choice: `${text}?` }), "moot");
  });

  test(`${n} characters: the list and the chat moment name the answer, never Something else`, () => {
    const w = workspaceSchema.parse(workspace({ questions: [free()] })) as ReturnType<typeof workspace>;
    developerAnswer(w, "Q1", text, undefined, "send", clock);
    w.questions[0]!.answer!.delivery.state = "sent";
    for (const live of [w, liteWorkspace(w as never) as never as typeof w]) {
      const view = momentView({ kind: "question", id: "Q1", title: "Rollout plan" } as never, { workspace: live } as never);
      assert.match(view.meta, /^Q1 · Start with the export/); assert.equal(view.answer, null);
    }
    assert.equal(INVARIANTS.find(i => i.id === "answer-card-round-trip")!.check(w as never, clock as never), null);
  });
}

test("words added to a long answer go with it; together over 2,000 is refused in plain words, nothing recorded", () => {
  const w = workspace({ questions: [free()] });
  assert.throws(() => developerAnswer(w, "Q1", long(1990), "and one more", "send", clock), /longer than 2,000 characters/);
  assert.equal(w.questions[0]!.answer, null);
  const q = recordAnswer(w, "main-agent", "Q1", long(300), "and one more", clock);
  whole(q, `${long(300)}\nand one more`);
});

test("a message the developer typed longer than any answer still settles its question with a file that saves", () => {
  const qs = [free()], text = long(2000) + " and more".repeat(50);
  answeredInChat(qs, "main-agent", [answerMessage(free(), text)], new Date(clock).toISOString());
  questionSchema.parse(qs[0]); OLD_ANSWER.parse(qs[0]!.answer);
  assert.equal(qs[0]!.answer!.words, text.slice(0, 2000).trim());
});

test("a question with options: a long choice is still refused, its labels keep 200, Something else reads as before", () => {
  const w = workspace({ questions: [lettered()] });
  assert.throws(() => developerAnswer(w, "Q1", long(300), undefined, "send", clock), /Pick one of A, B/);
  assert.throws(() => recordAnswer(w, "main-agent", "Q1", long(300), undefined, clock), /Pick one of A, B/);
  assert.equal(w.questions[0]!.answer, null);
  assert.equal(questionSchema.safeParse({ ...lettered(), options: [{ letter: "A", label: "x".repeat(201) }] }).success, false);
  const q = developerAnswer(w, "Q1", "other", long(300), "send", clock);
  assert.equal(answerHeading(q)!.label, "Something else"); assert.equal(answerHeading(q)!.words, long(300));
  assert.match(answerMessage(q, "other", long(300)), /Something else — "/);
  // The list keeps only the picked option, so there Something else has no options either: still Something else.
  q.answer!.delivery.state = "sent";
  const lite = liteWorkspace(w as never) as never as typeof w;
  assert.match(momentView({ kind: "question", id: "Q1", title: "x" } as never, { workspace: lite } as never).meta, /^Q1 · other$/);
});

test("a short answer keeps the shape it always had, and a pasted one parses back the same", () => {
  const w = workspace({ questions: [free()] });
  assert.deepEqual({ ...developerAnswer(w, "Q1", "Slowly", undefined, "send", clock).answer, at: 0, delivery: 0 }, { choice: "Slowly", at: 0, by: "developer", delivery: 0 });
  assert.deepEqual(chatPick(free(), answerMessage(free(), "Slowly")), { choice: "Slowly" });
});

type Node = { type: unknown; props: Record<string, any> };
async function field(q: Question) {
  let r!: ReturnType<typeof create>;
  const orig = console.error; console.error = () => {};
  try { await act(() => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(QuestionBody, { workspace: workspace({ questions: [q] }), question: q, theme, now: clock }))); }); }
  finally { console.error = orig; }
  const node = r.root.findAll((n: Node) => typeof n.props.onChangeText === "function")[0];
  const value = node?.props.value; await act(() => { r.unmount(); });
  return value;
}
for (const text of ["B", "Slowly", long(2000)]) test(`refused: what was typed is in the field again (${text.length} characters)`, async () => {
  forgetDrafts();
  setPendingAnswer(W, "Q1", { choice: text });
  failPendingAnswer(W, "Q1", "Refused.");
  assert.ok(await field(free()) === text, "the field holds what was typed");
  if (text !== "B") { draftUnsent(W, "Q1"); assert.ok(await field(free()) === text, "as a draft too"); }
  clearPendingAnswer(W, "Q1"); forgetDrafts();
});
test("an answer that is saved already seeds the field with its text, long or short; an image alone seeds nothing", () => {
  for (const n of [20, 200, 201, 2000]) {
    const w = workspace({ questions: [free()] }), text = long(n), saved = developerAnswer(w, "Q1", text, undefined, "send", clock).answer!;
    assert.equal(saved.choice === "other", n > 200);
    assert.deepEqual(seedDraft(saved, true), { choice: null, words: text });
    assert.deepEqual(seedDraft({ ...saved, images: 1 }, true), { choice: null, words: text }, "words beside an image are theirs");
  }
  assert.deepEqual(seedDraft({ choice: imageLine("answer", 1), images: 1 }, true), { choice: null, words: "" });
  const own = { choice: "other", words: long(900) };
  assert.deepEqual(seedDraft(own, false), own, "Something else on a question with options stays that");
  assert.deepEqual(seedDraft(own), own);
});
test("a picked letter and Something else come back as they were", () => {
  assert.deepEqual(seedDraft({ choice: "B", words: "a note" }), { choice: "B", words: "a note" });
  assert.deepEqual(seedDraft({ choice: "other", words: "mine" }), { choice: "other", words: "mine" });
});
