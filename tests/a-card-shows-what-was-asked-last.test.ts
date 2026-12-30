import test from "node:test";
import assert from "node:assert/strict";
import { askQuestion, dismissQuestion, mergedDecisionsNote, needsYouQuestions } from "../server/questions";
import { DEVELOPER } from "../shared/actor";
import { isOpen } from "../shared/questions";
import { clock, workspace } from "./fixtures";

// Invariant a-card-shows-what-was-asked-last: the developer never decides on facts the agent has replaced. The same
// question with other facts takes the old card's place when the ask says so, and otherwise the reply says what the card
// still shows. Invented data only.
const MAIN = "main-agent";
type W = ReturnType<typeof workspace>;
const fresh = () => workspace({ mainAgentId: MAIN, questions: [], obligations: [] });
const open = (w: W) => w.questions.filter(isOpen).map(q => q.id);
const ASK = "Move the pottery kiln tonight?";
const OLD = { yes: "The van is free until nine", no: "It waits a week", context: "The new room has no power yet." };
const NEW = { yes: "The van is gone, so it costs a second trip", no: "It waits until Friday", context: "The new room has power since noon." };
type Facts = { yes?: string; no?: string; context?: string };
const options = (f: Facts) => [{ label: "Move it", ...(f.yes ? { consequence: f.yes } : {}) }, { label: "Leave it", ...(f.no ? { consequence: f.no } : {}) }];
const call = (w: W, f: Facts, more: object = {}, previous: { createdIds?: string[]; questionIds?: string[] } | null = null, question = ASK) =>
  needsYouQuestions(w, MAIN, { kind: "decision", ask: question, decisions: [{ question, options: options(f), recommend: 0 }], ...(f.context ? { context: f.context } : {}), ...more }, "work-around", clock, previous);
const ask = (w: W, f: Facts, supersedes: string[] = []) =>
  askQuestion(w, MAIN, { title: ASK, question: ASK, options: options(f).map((o, i) => ({ letter: "AB"[i]!, ...o })), recommend: "A", ...(f.context ? { background: f.context } : {}) }, "work-around", clock, { via: "ask", supersedes });
const shows = (w: W, id: string) => { const q = w.questions.find(q => q.id === id)!; return { yes: q.options[0]!.consequence, no: q.options[1]!.consequence, context: q.background }; };

test("needs_you with replaces: the same question with other facts closes the old card and opens one with the new facts", () => {
  for (const change of [NEW, { ...OLD, context: NEW.context }, { ...OLD, yes: NEW.yes }]) {
    const w = fresh(); call(w, OLD);
    const r = call(w, change, { replaces: ["Q1"] });
    assert.deepEqual([r.questionIds, r.createdIds, open(w)], [["Q2"], ["Q2"], ["Q2"]]);
    assert.equal(w.questions[0]!.closed?.reason, "Superseded by Q2."); assert.deepEqual(shows(w, "Q2"), change);
    assert.equal(mergedDecisionsNote(r.merged), null, "it did what it was asked to, so there is nothing to explain");
  }
  // The very same ask again is still that card.
  const w = fresh(); call(w, OLD);
  assert.deepEqual([call(w, OLD, { replaces: ["Q1"] }).questionIds, open(w)], [["Q1"], ["Q1"]]);
});

test("needs_you with replaces: other options or another recommendation count too, and the other decisions stay as they are", () => {
  const w = fresh(); call(w, OLD);
  needsYouQuestions(w, MAIN, { kind: "decision", ask: ASK, replaces: ["Q1"], decisions: [{ question: ASK, options: options(OLD), recommend: 1 }, { question: "Order more glaze?", options: [{ label: "Order" }, { label: "Skip" }], recommend: 0 }] }, "work-around", clock, null);
  assert.deepEqual(open(w), ["Q2", "Q3"]); assert.equal(w.questions[1]!.recommend, "B"); assert.equal(w.questions[0]!.closed?.reason, "Superseded by Q2.");
});

test("without replaces the open card stays, and the reply says what it still shows and how to change it", () => {
  const w = fresh(); call(w, OLD);
  const r = call(w, NEW), note = mergedDecisionsNote(r.merged)!;
  assert.deepEqual([r.questionIds, open(w), shows(w, "Q1")], [["Q1"], ["Q1"], OLD]);
  assert.match(note, /already open/); assert.match(note, /still shows its earlier option consequences and background, not yours/); assert.match(note, /replaces=\["Q1"\]/);
  assert.doesNotMatch(mergedDecisionsNote(call(w, OLD).merged)!, /still shows/, "nothing differs");
  assert.doesNotMatch(mergedDecisionsNote(call(w, {}).merged)!, /still shows/, "what a repeat leaves out isn't a change");
  const again = ask(w, NEW);
  assert.equal(again.outcome, "duplicate"); assert.match(again.instruction, /still shows its earlier option consequences and background, not yours.*replaces=\["Q1"\]/s);
  assert.doesNotMatch(ask(w, OLD).instruction, /still shows/);
});

test("a card for an agent's own step is never the card an ask repeats: open or dismissed", () => {
  for (const dismissed of [false, true]) {
    const w = fresh(); call(w, OLD); w.questions[0]!.acts = [{ tool: "pr_step" }];
    if (dismissed) dismissQuestion(w, "Q1", DEVELOPER, clock);
    const before = structuredClone(w.questions[0]), left = dismissed ? [] : ["Q1"];
    const r = call(w, NEW);
    assert.deepEqual([r.createdIds, open(w), r.merged], [["Q2"], [...left, "Q2"], []]); assert.deepEqual(shows(w, "Q2"), NEW);
    assert.equal(ask(w, NEW).question.id, "Q2"); assert.deepEqual(w.questions[0], before);
  }
});

test("ask_question with replaces opens the new card with the new facts", () => {
  const w = fresh(); ask(w, OLD);
  assert.equal(ask(w, NEW, ["Q1"]).outcome, "superseded"); assert.deepEqual([open(w), shows(w, "Q2")], [["Q2"], NEW]);
});

test("called twice in one turn, the last call's facts are on the card", () => {
  const w = fresh(), first = call(w, OLD), second = call(w, NEW, {}, first);
  assert.deepEqual([second.createdIds, open(w), shows(w, "Q2")], [["Q2"], ["Q2"], NEW]);
  // One that was there before this turn is only linked, so it takes `replaces`.
  const asked = fresh(); ask(asked, OLD);
  const linked = call(asked, OLD); assert.deepEqual(linked.createdIds, []);
  assert.deepEqual([call(asked, NEW, {}, linked).questionIds, open(asked)], [["Q1"], ["Q1"]]);
});

test("needs_you with replaces asks a dismissed question again; without it, it stays dismissed", () => {
  const w = fresh(); call(w, OLD); dismissQuestion(w, "Q1", DEVELOPER, clock);
  assert.deepEqual([call(w, NEW).dismissed, open(w)], [["Q1"], []]);
  assert.deepEqual([call(w, NEW, { replaces: ["Q1"] }).createdIds, open(w)], [["Q2"], ["Q2"]]);
  assert.equal(w.questions[0]!.closed?.dismissed, true, "the first one stays dismissed");
});

test("the Assistant's action card follows the same rule", () => {
  const act = (w: W, context: string, more: object = {}, previous: { createdIds?: string[] } | null = null) => needsYouQuestions(w, MAIN, { kind: "action", ask: "Switch the kiln off", context, ...more }, "work-around", clock, previous, null, { actionCard: true });
  const w = fresh(); act(w, "The left switch.");
  const kept = act(w, "The right switch.");
  assert.deepEqual([kept.questionIds, w.questions[0]!.question], [["Q1"], "The left switch."]); assert.match(mergedDecisionsNote(kept.merged)!, /still shows its earlier text, not yours.*replaces=\["Q1"\]/);
  const r = act(w, "The right switch.", { replaces: ["Q1"] });
  assert.deepEqual([r.createdIds, open(w), w.questions[1]!.question], [["Q2"], ["Q2"], "The right switch."]);
  assert.deepEqual([act(w, "Both switches.", {}, r).createdIds, open(w)], [["Q3"], ["Q3"]], "twice in one turn");
  dismissQuestion(w, "Q3", DEVELOPER, clock);
  assert.deepEqual([act(w, "Both switches.").dismissed, act(w, "Both switches.", { replaces: ["Q3"] }).createdIds], [["Q3"], ["Q4"]]);
});

test("the Assistant's action card keeps its text to send when it is asked again without one; \"\" takes it off", () => {
  const act = (w: W, context: string, more: object = {}, previous: { createdIds?: string[] } | null = null) => needsYouQuestions(w, MAIN, { kind: "action", ask: "Send Dana the note", context, ...more }, "work-around", clock, previous, null, { actionCard: true });
  const text = (w: W, id: string) => w.questions.find(q => q.id === id)!.text, w = fresh(), first = act(w, "It is ready.", { text: "Hi Dana" });
  const second = act(w, "It is ready since noon.", {}, first); assert.deepEqual([second.createdIds, text(w, "Q2")], [["Q2"], "Hi Dana"], "twice in one turn");
  act(w, "It is ready since ten.", { replaces: ["Q2"] }); assert.deepEqual([open(w), text(w, "Q3")], [["Q3"], "Hi Dana"]);
  act(w, "It is ready since ten.", { text: "Hello Dana" }); assert.deepEqual([open(w), text(w, "Q4")], [["Q4"], "Hello Dana"]);
  act(w, "It is ready since nine.", { replaces: ["Q4"], text: "" }); assert.deepEqual([open(w), text(w, "Q5") ?? null], [["Q5"], null]);
});

test("the new card keeps what needs_you has no field for: its task, its PR, why it is big and until when it is put off", () => {
  const w = workspace({ mainAgentId: MAIN, questions: [] }), task = "T1", pr = w.prs[0]!.key, later = { until: new Date(clock + 60_000).toISOString(), at: new Date(clock).toISOString(), by: null };
  call(w, OLD); Object.assign(w.questions[0]!, { taskId: task, prKey: pr, later, big: "It publishes the page" });
  call(w, NEW, { replaces: ["Q1"] });
  assert.deepEqual(open(w), ["Q2"]); const { taskId, prKey, later: put, big } = w.questions[1]!; assert.deepEqual({ taskId, prKey, put, big }, { taskId: task, prKey: pr, put: later, big: "It publishes the page" });
});

test("a dismissed one named beside an open one that reads the same makes no second card", () => {
  const w = fresh(); call(w, OLD); dismissQuestion(w, "Q1", DEVELOPER, clock); call(w, OLD, { replaces: ["Q1"] });
  assert.deepEqual(open(w), ["Q2"]);
  assert.deepEqual([call(w, NEW, { replaces: ["Q1"] }).questionIds, open(w)], [["Q2"], ["Q2"]]);
  assert.deepEqual([call(w, NEW, { replaces: ["Q1", "Q2"] }).questionIds, open(w)], [["Q3"], ["Q3"]]);
});

test("the open card always comes before one that was dismissed: replacing it never loses the ask", () => {
  const act = (w: W, context: string, more: object = {}) => needsYouQuestions(w, MAIN, { kind: "action", ask: "Switch the kiln off", context, ...more }, "work-around", clock, null, null, { actionCard: true });
  const w = fresh(); act(w, "The left switch."); dismissQuestion(w, "Q1", DEVELOPER, clock); act(w, "Both switches.", { replaces: ["Q1"] });
  const again = act(w, "Both switches."); assert.deepEqual([again.dismissed, again.questionIds, open(w)], [[], ["Q2"], ["Q2"]]);
  const r = act(w, "All three.", { replaces: ["Q2"] }); assert.deepEqual([r.dismissed, r.createdIds, open(w)], [[], ["Q3"], ["Q3"]]);
  // A decision's too.
  const d = fresh(); call(d, OLD); dismissQuestion(d, "Q1", DEVELOPER, clock); call(d, OLD, { replaces: ["Q1"] });
  assert.deepEqual([call(d, OLD).questionIds, call(d, NEW, { replaces: ["Q2"] }).createdIds, open(d)], [["Q2"], ["Q3"], ["Q3"]]);
});

test("what a renewed card's call left out stays on it, after a dismissal too", () => {
  for (const dismissed of [false, true]) {
    const w = fresh(); call(w, OLD); const was = w.questions[0]!; was.big = "It is heavy."; was.prKey = "acme/app#12";
    if (dismissed) dismissQuestion(w, "Q1", DEVELOPER, clock);
    call(w, { context: NEW.context }, { replaces: ["Q1"] });
    assert.deepEqual([open(w), shows(w, "Q2"), w.questions[1]!.big, w.questions[1]!.prKey], [["Q2"], { ...OLD, context: NEW.context }, "It is heavy.", "acme/app#12"], `dismissed: ${dismissed}`);
    call(w, { yes: NEW.yes }, { replaces: ["Q2"] });
    assert.deepEqual([open(w), shows(w, "Q3")], [["Q3"], { yes: NEW.yes, no: OLD.no, context: NEW.context }]);
  }
});
