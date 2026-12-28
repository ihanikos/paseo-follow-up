import test from "node:test";
import assert from "node:assert/strict";
import { askQuestion, dismissQuestion, needsYouQuestions, stillOpenNote } from "../server/questions";
import { askWorkspaceRefusal } from "../server/assistant-caller";
import { DEVELOPER } from "../shared/actor";
import { validateNeedsYou } from "../shared/brief";
import { isOpen } from "../shared/questions";
import { schemas, tools } from "../server/mcp.mjs";
import { checkArgs } from "../server/mcp.mjs";
import { clock, workspace } from "./fixtures";

// asks-say-what-they-replace: an ask names the ones whose place it takes, and its reply says what is still open. Invented data only.
const MAIN = "main-agent";
const two = [{ label: "Yes" }, { label: "Leave it" }];
const TITLES = ["Water the fern shelf?", "Order clay pots?", "Paint the greenhouse door?"];
const asked = () => { const w = workspace({ mainAgentId: MAIN, questions: [], obligations: [] }); for (const title of TITLES) askQuestion(w, MAIN, { title, question: title }, "work-around", clock); return w; };
const call = (w: ReturnType<typeof asked>, question: string, more: object = {}) => needsYouQuestions(w, MAIN, { kind: "decision", ask: question, decisions: [{ question, options: two, recommend: 0 }], ...more }, "work-around", clock, null);
const open = (w: ReturnType<typeof asked>) => w.questions.filter(isOpen).map(q => q.id);

test("one said again in the call that replaces it stays; the others close under the new card", () => {
  const w = asked();
  const r = call(w, "Tidy the greenhouse?", { replaces: ["Q1", "Q2", "Q1"] });
  assert.deepEqual([r.createdIds, open(w)], [["Q4"], ["Q3", "Q4"]]);
  assert.deepEqual(w.questions.slice(0, 2).map(q => q.closed?.reason), ["Superseded by Q4.", "Superseded by Q4."]);
  const again = call(w, "Tidy the greenhouse?", { replaces: ["Q4", "Q3"] });
  assert.deepEqual([again.questionIds, open(w)], [["Q4"], ["Q4"]], "itself isn't closed");
  const pointed = asked();
  needsYouQuestions(pointed, MAIN, { kind: "decision", ask: "Order clay pots?", questions: ["Q2"], replaces: ["Q1", "Q2"] }, "work-around", clock, null);
  assert.deepEqual(open(pointed), ["Q2", "Q3"], "one it points at stays");
});

test("nothing closes when no ask took its place", () => {
  const w = asked();
  const gone = call(w, "Tidy the greenhouse?").createdIds[0]!;
  dismissQuestion(w, gone, DEVELOPER, clock);
  const r = call(w, "Tidy the greenhouse?", { replaces: ["Q1"] });
  assert.deepEqual([r.questionIds, r.dismissed, open(w)], [[], [gone], ["Q1", "Q2", "Q3"]], "the developer dismissed the new one, so the old one still stands");
  assert.throws(() => validateNeedsYou({ kind: "done", ask: "Nothing needed.", replaces: ["Q1"] }, r => r), /a done turn asks nothing.*withdraw_question/);
});

test("the note names every other open ask, without the put-off ones", () => {
  const w = asked();
  assert.equal(stillOpenNote(w, ["Q1"], clock), 'Also still open: Q2 "Order clay pots?", Q3 "Paint the greenhouse door?". If one is answered, call record_answer; if one no longer matters, withdraw_question.');
  w.questions[1]!.later = { until: new Date(clock + 60_000).toISOString(), at: new Date(clock).toISOString(), by: null };
  assert.doesNotMatch(stillOpenNote(w, [], clock)!, /Q2/); assert.match(stillOpenNote(w, [], clock + 60_000)!, /Q2/);
  assert.equal(stillOpenNote(w, ["Q1", "Q2", "Q3"], clock), null);
});

test("both tools list replaces; the old name passes for ask_question only", () => {
  for (const name of ["needs_you", "ask_question"]) {
    const [schema] = schemas([tools.find(t => t[0] === name)!]) as { inputSchema: { properties: Record<string, unknown> } }[];
    assert.ok("replaces" in schema!.inputSchema.properties, name); assert.ok(!("supersedes" in schema!.inputSchema.properties), name);
  }
  const tool = (name: string) => tools.find(t => t[0] === name)!;
  const input = { title: "Water it?", question: "Water it today?", supersedes: "Q1" };
  checkArgs(tool("ask_question"), input); assert.equal(input.supersedes, "Q1", "it goes on to the RPC");
  assert.throws(() => checkArgs(tool("needs_you"), { ask: "Water it?", kind: "review", supersedes: "Q1" }), /Unknown argument.*supersedes/);
});

test("only a question under the Assistant's workspace is told the right id", () => {
  assert.match(askWorkspaceRefusal({ workspaceId: "wks-moss", key: "question:Q3" }, "wks-moss")!, /Use workspaceId "assistant" for Q3/);
  assert.equal(askWorkspaceRefusal({ workspaceId: "assistant", questionId: "Q3" }, "wks-moss"), null);
  assert.equal(askWorkspaceRefusal({ workspaceId: "wks-moss" }, "wks-moss"), null, "another action on that workspace goes on");
  assert.equal(askWorkspaceRefusal({ workspaceId: "wks-fern", questionId: "Q3" }, null), null);
});
