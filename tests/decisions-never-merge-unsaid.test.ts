// decisions-never-merge-unsaid. 2026-12-23, on 2.10.1: one card asked "Start a new workspace for ACME-12?" and the same
// about ACME-14, and only the first reached the developer; the agent wasn't told. The matcher read an ask's shape (most
// of its words) and not what it was about. Every string here is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { askQuestion, dismissQuestion, mergedDecisionsNote, needsYouQuestions } from "../server/questions";
import { compareQuestions, duplicateOpenQuestions, findTaskCover, isOpen, taskCardsFor, type QuestionShape } from "../shared/questions";
import { assistantRecord, type Workspace } from "../shared/model";
import { DEVELOPER } from "../shared/actor";
import { clock, workspace } from "./fixtures";

const MAIN = "main-agent";
const START = ["New workspace", "Skip"];
const shape = (question: string, labels: string[] = START, title = question): QuestionShape => ({ title, question, options: labels.map(label => ({ label })) });
const decision = (question: string, labels: string[] = START) => ({ question, options: labels.map(label => ({ label })), recommend: 0 });
const ask = (w: Workspace, question: string, labels: string[] = START, title = question) => askQuestion(w, MAIN, { title, question, options: labels.map((label, i) => ({ letter: "ABCD"[i]!, label })), recommend: "A" }, "work-around", clock);
const call = (w: Workspace, ...decisions: ReturnType<typeof decision>[]) => needsYouQuestions(w, w.mainAgentId!, { kind: "decision", ask: "Some calls", decisions }, "work-around", clock, null, null);
const open = (w: Workspace) => w.questions.filter(isOpen).map(q => q.id);

/** Pairs that read alike and are about different things. */
const APART: [string, string][] = [
  ["Start a new workspace for ACME-12?", "Start a new workspace for ACME-14?"],
  ["Merge #12 into the release branch now?", "Merge #14 into the release branch now?"],
  ["Merge acme/web#12 before the demo?", "Merge acme/api#12 before the demo?"],
  ["Deploy the billing service to staging tonight?", "Deploy the billing service to production tonight?"],
  ["Give Dana access to the shared drive?", "Give Robin access to the shared drive?"],
  ["Delete the branch `feat/menu` from the remote?", "Delete the branch `feat/footer` from the remote?"],
  ["Raise the retry limit of the importer to 3?", "Raise the retry limit of the importer to 5?"],
  ["Adopt plan B for the summer menu?", "Adopt plan C for the summer menu?"],
  ["Переименовать страницу меню?", "Удалить старую ветку импорта?"],
  ["למחוק את הענף הישן?", "לפרוס את השירות היום?"],
];

test("decisions-never-merge-unsaid: asks that differ only in what they are about stay apart, on every path", () => {
  for (const [a, b] of APART) {
    assert.equal(compareQuestions(shape(a), shape(b)), null, `${a} / ${b}`);
    const one = workspace(); const r = call(one, decision(a), decision(b));
    assert.deepEqual(r.questionIds, ["Q1", "Q2"], `one card: ${b}`); assert.deepEqual(r.merged, []);
    const each = workspace(); ask(each, a);
    assert.equal(ask(each, b).outcome, "asked", `asked one after the other: ${b}`); assert.deepEqual(open(each), ["Q1", "Q2"]);
    const gone = workspace(); ask(gone, a); dismissQuestion(gone, "Q1", DEVELOPER, clock);
    // Told apart by one plain word, it is said to be read as the dismissed one (the word-swap test below).
    assert.equal(ask(gone, b).outcome, /staging|Dana/.test(a) ? "dismissed" : "asked", `after the first was dismissed: ${b}`);
    for (const w of [one, each]) assert.deepEqual(duplicateOpenQuestions(w.questions), [], "the status check agrees");
  }
});

test("decisions-never-merge-unsaid: the Assistant's card with two issues asks about both", () => {
  const w = assistantRecord("assistant-agent", clock);
  assert.deepEqual(call(w, decision("Start a new workspace for ACME-12?"), decision("Start a new workspace for ACME-14?")).questionIds, ["Q1", "Q2"]);
});

test("decisions-never-merge-unsaid: the title or the body alone never says which ask it is", () => {
  assert.equal(compareQuestions(shape("The importer keeps its own cache. Ready?", ["Yes", "No"], "Merge it?"), shape("Mail goes out through a new queue. Ready?", ["Yes", "No"], "Merge it?")), null);
  assert.equal(compareQuestions(shape("OK to go ahead as described?", ["Yes", "No"], "Importer retries"), shape("OK to go ahead as described?", ["Yes", "No"], "Footer colours")), null);
});

test("decisions-never-merge-unsaid: the same ask again, or in other words, is still one question", () => {
  for (const [a, b] of [
    ["Start a new workspace for ACME-12?", "Start a new workspace for ACME-12?"],
    ["Start a new workspace for ACME-12?", "Should I start the new workspace for acme-12 now?"],
    ["Start a new workspace for the footer link?", "Start a new workspace for the footer link (ACME-12)?"],
    ["למחוק את הענף הישן?", "למחוק את הענף הישן?"],
  ] as const) assert.equal(compareQuestions(shape(a), shape(b)), "same", `${a} / ${b}`);
});

test("decisions-never-merge-unsaid: options that name other things are a changed ask, never the open one", () => {
  const w = workspace(); ask(w, "Which one goes first this week?", ["Merge #12 first", "Wait for review"]);
  assert.equal(ask(w, "Which one goes first this week?", ["Merge #14 first", "Wait for review"]).outcome, "superseded");
});

test("decisions-never-merge-unsaid: decisions of one call merge only when given twice, and the reply names each one", () => {
  const w = workspace();
  const first = call(w, decision("Which cache should the importer use for its menus?", ["In memory", "On disk"]), decision("Which cache should the importer use for its own menus?", ["None", "Shared"]), decision("Which cache should the importer use for its menus?", ["In memory", "On disk"]));
  assert.deepEqual(first.questionIds, ["Q1", "Q2"], "alike, with other options: neither closes the other");
  assert.deepEqual(open(w), ["Q1", "Q2"]); assert.deepEqual(duplicateOpenQuestions(w.questions), []);
  assert.match(mergedDecisionsNote(first.merged)!, /^"Which cache should the importer use for its menus\?" was in this call twice, so it is on the card once, as Q1\.$/);
  // Restated a turn later: each finds its own open question, and the reply says which.
  const again = call(w, decision("Which cache should the importer use for its menus?", ["In memory", "On disk"]), decision("Which cache should the importer use for its own menus?", ["None", "Shared"]));
  assert.deepEqual(again.questionIds, ["Q1", "Q2"]); assert.deepEqual(again.createdIds, []);
  const note = mergedDecisionsNote(again.merged)!;
  assert.match(note, /was read as Q1, already open, so it made no new card/); assert.match(note, /was read as Q2/); assert.match(note, /ask it again and name what it is about/);
  assert.equal(mergedDecisionsNote([]), null);
});

test("decisions-never-merge-unsaid: a decision that closes an open one says which", () => {
  const w = workspace(); ask(w, "Which cache should the importer use?", ["In memory", "On disk"]);
  const r = call(w, decision("Which cache should the importer use?", ["Shared", "None at all"]));
  assert.deepEqual(open(w), ["Q2"]);
  assert.match(mergedDecisionsNote(r.merged)!, /is Q2 and replaced Q1 \("Which cache should the importer use\?"\), which is closed/);
});

test("decisions-never-merge-unsaid: a blocked task's ask is never covered by, or folded into, a card about something else", () => {
  const w = workspace(); ask(w, "Start a new workspace for ACME-12?");
  Object.assign(w.questions[0]!, { taskId: "t1", answer: { choice: "A", at: new Date(clock).toISOString(), by: "developer", delivery: { state: "sent", to: MAIN, messageId: null, at: null, reason: null } } });
  assert.equal(findTaskCover({ id: "t1", title: "Start ACME-14", ask: "Start a new workspace for ACME-14?" }, w.questions, MAIN), null, "answered about ACME-12 only");
  assert.equal(findTaskCover({ id: "t1", title: "Start ACME-12", ask: "Start a new workspace for ACME-12?" }, w.questions, MAIN)?.id, "Q1");
  const card = { ...w.questions[0]!, answer: null, via: "task" as const, title: "Merge #12", question: "Merge #12 once the demo is over", options: [] };
  assert.deepEqual(taskCardsFor({ kind: "action", ask: "Merge #14 once the demo is over" }, [card], clock), []);
  assert.equal(taskCardsFor({ kind: "action", ask: "Merge #12 once the demo is over" }, [card], clock).length, 1);
});

/** The same names (or none), one word swapped: how agents repeat themselves, and also how two decisions differ. */
const SWAPPED: [string, string][] = [
  ["Delete the old import branch now?", "Remove the old import branch now?"],
  ["Can you approve the release notes for 3.1?", "Can you check the release notes for 3.1?"],
  ["Should the importer keep its own cache?", "Should the importer have its own cache?"],
  ["Start a new workspace for ACME-12?", "Create a new workspace for ACME-12?"],
  ["Which region should the staging cluster use?", "Which region should the staging cluster run in?"],
  // Why no rule on names or word order makes these one: the same shape, and never the same decision.
  ["Merge #12 before the demo?", "Close #12 before the demo?"],
  ["Deploy #12 to staging tonight?", "Deploy #12 to production tonight?"],
];
const YES = ["Yes", "No"];

test("decisions-never-merge-unsaid: a word swapped never brings back a dismissed question, and the reply says how to ask another", () => {
  for (const [first, second] of SWAPPED) for (const [a, b] of [[first, second], [second, first]] as const) {
    const w = workspace(); ask(w, a, YES); dismissQuestion(w, "Q1", DEVELOPER, clock);
    const again = ask(w, b, YES);
    assert.equal(again.outcome, "dismissed", b); assert.match(again.instruction, /or yours is a different decision, ask with ask_question and replaces=\["Q1"\]/);
    const card = call(w, decision(b, YES));
    assert.deepEqual([card.questionIds, card.dismissed], [[], ["Q1"]], b);
    const note = mergedDecisionsNote(card.merged)!;
    assert.ok(note.includes(`"${b}" was read as Q1 ("${a}"), which the developer dismissed.`), note); assert.match(note, /ask_question and replaces=\["Q1"\]/);
    assert.deepEqual(open(w), []);
    // The way the reply gives works, and what was dismissed stays so.
    const other = askQuestion(w, MAIN, { title: b, question: b, options: YES.map((label, i) => ({ letter: "AB"[i]!, label })), recommend: "A" }, "work-around", clock, { supersedes: "Q1" });
    assert.deepEqual(open(w), [other.question.id]); assert.ok(w.questions[0]!.closed?.dismissed);
    assert.equal(ask(w, b, YES).outcome, "duplicate", "and it is its own question from then on");
  }
});

test("decisions-never-merge-unsaid: a word swapped beside an open question is a second card, and the reply names the first", () => {
  for (const [a, b] of SWAPPED) {
    const w = workspace(); ask(w, a, YES);
    const r = ask(w, b, YES);
    assert.equal(r.outcome, "asked", b); assert.deepEqual(open(w), ["Q1", "Q2"]);
    assert.ok(r.instruction.includes(`Q2 reads almost like Q1 ("${a}"), still open. If they are the same decision, withdraw one`), r.instruction);
    const n = workspace(); ask(n, a, YES);
    const card = call(n, decision(b, YES));
    assert.deepEqual(card.questionIds, ["Q2"]); assert.ok(mergedDecisionsNote(card.merged)!.startsWith(`Q2 reads almost like Q1 ("${a}"), still open.`));
  }
  const names = workspace(); ask(names, "Start a new workspace for ACME-12?");
  assert.doesNotMatch(ask(names, "Start a new workspace for ACME-14?").instruction, /reads almost like/, "another name is another decision");
});

test("decisions-never-merge-unsaid: nothing is named when the agent put both on one card, or its later call took the first's place", () => {
  const w = workspace(), [a, b] = SWAPPED[0]!;
  const both = call(w, decision(a, YES), decision(b, YES)); assert.deepEqual([both.questionIds, both.merged], [["Q1", "Q2"], []]);
  const pointed = workspace(); ask(pointed, a, YES);
  assert.deepEqual(needsYouQuestions(pointed, MAIN, { kind: "decision", ask: "Two calls", questions: ["Q1"], decisions: [decision(b, YES)] }, "work-around", clock, null, null).merged, []);
  const turn = workspace(); const first = call(turn, decision(a, YES));
  const second = needsYouQuestions(turn, MAIN, { kind: "decision", ask: "Some calls", decisions: [decision(b, YES)] }, "work-around", clock, first, null);
  assert.deepEqual([open(turn), second.merged], [["Q2"], []]);
});

test("decisions-never-merge-unsaid: a dismissed decision stays off a card that also asks one like it, in either order", () => {
  const [staging, production] = SWAPPED.at(-1)!;
  for (const order of [[staging, production], [production, staging]]) {
    const w = workspace(); ask(w, staging, YES); dismissQuestion(w, "Q1", DEVELOPER, clock);
    const r = call(w, ...order.map(q => decision(q, YES)));
    assert.deepEqual(r.dismissed, ["Q1"]); assert.deepEqual(w.questions.filter(isOpen).map(q => q.question), [production], order.join(" / "));
  }
});

test("decisions-never-merge-unsaid: a blocked task's ask with a word swapped doesn't bring back its dismissed question", () => {
  const [a, b] = SWAPPED[0]!, w = workspace(); ask(w, a, YES); w.questions[0]!.taskId = "t1"; dismissQuestion(w, "Q1", DEVELOPER, clock);
  assert.equal(findTaskCover({ id: "t1", title: "Old branch", ask: b }, w.questions, MAIN)?.id, "Q1");
});

test("decisions-never-merge-unsaid: the needs_you reply says it beside any other note, never instead of it", async () => {
  const src = await readFile(new URL("../index.server.ts", import.meta.url), "utf8");
  const from = src.indexOf("handle(rpc.needsYouRpc,"), reply = src.slice(from, src.indexOf("\n  });", from));
  assert.match(reply, /mergedNote = mergedDecisionsNote\(linked\.merged\)/);
  assert.match(reply, /noteOf\(\[[\s\S]*dismissed\.length \?[\s\S]*mergedNote,[\s\S]*\]\)/);
});
