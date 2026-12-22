import test from "node:test";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { askQuestion, needsYouLinks, needsYouQuestions, syncTaskQuestions } from "../server/questions";
import { updateObligation } from "../server/obligations";
import { TelegramDecisions } from "../server/telegram-decisions";
import { TEXT_MAX, checkedText } from "../shared/ask-text";
import { validateNeedsYou } from "../shared/brief";
import { listEntry, type ListWorkspace } from "../shared/list";
import { clock, workspace } from "./fixtures";
import { tempDir } from "./support/store-temp-dir";

/** Invariant an-ask-carries-its-text: what the developer sends or pastes is on the item, whole, with Copy. */
const MAIN = "main-agent";
const NOTE = "Hi Dana,\n\nThe menu is frozen from Monday.\n  - soups\n  - salads\n\nThanks!";
const noPr = (ref: string): string => { throw new Error(`no PR ${ref}`); };

test("the text is kept whole: line breaks and indents stay, only the blank lines around it go", () => {
  assert.equal(checkedText(`\n\n${NOTE.replace(/\n/g, "\r\n")}\n\n`), NOTE);
  assert.equal(checkedText("  indented first line"), "  indented first line");
  assert.equal(checkedText("x".repeat(TEXT_MAX))!.length, TEXT_MAX);
  assert.throws(() => checkedText("x".repeat(TEXT_MAX + 1)), /show_card/);
});

test("an action carries it, and an ask that says \"the note below\" is no pointer at nothing", () => {
  const call = validateNeedsYou({ kind: "action", ask: "Send Dana the note below", text: NOTE }, noPr);
  assert.equal(call.text, NOTE);
  assert.deepEqual(needsYouLinks(call, workspace({ prs: [] }), MAIN), {});
  assert.throws(() => needsYouLinks({ ...call, text: undefined }, workspace({ prs: [] }), MAIN), /goes in text/);
  assert.throws(() => validateNeedsYou({ kind: "done", ask: "Nothing needed.", text: NOTE }, noPr), /text is for an ask/);
  assert.throws(() => validateNeedsYou({ kind: "decision", ask: "Answer Q1", questions: ["Q1"], text: NOTE }, noPr), /show nowhere/);
});

test("a question and a needs_you decision carry it onto the card", () => {
  const w = workspace({ prs: [] });
  const options = [{ letter: "A", label: "Send it" }, { letter: "B", label: "Hold it" }];
  assert.equal(askQuestion(w, MAIN, { title: "Send this note?", question: "Is the draft below fine to send?", options, recommend: "A", text: NOTE }, "work-around", clock).question.text, NOTE);
  const r = needsYouQuestions(w, MAIN, { kind: "decision", ask: "Pick the greeting", text: NOTE, decisions: [{ question: "Which greeting?", options: [{ label: "Hi" }, { label: "Hello" }], recommend: 0 }] }, "work-around", clock, null);
  assert.equal(w.questions.find(q => q.id === r.createdIds[0])!.text, NOTE);
  // An open question's text reaches the list every surface draws from.
  assert.equal((listEntry(w) as ListWorkspace).questions.find(q => q.id === r.createdIds[0])!.text, NOTE);
});

test("a blocked task's card carries it, keeps it across status writes, and follows a change", () => {
  const w = workspace({ prs: [] });
  const o = updateObligation(w, { title: "Tell Dana the menu is frozen", status: "blocked", need: "action", ask: "Send Dana the note below", text: NOTE, caller: MAIN });
  syncTaskQuestions(w, clock);
  updateObligation(w, { id: o.id, status: "blocked", caller: MAIN });
  syncTaskQuestions(w, clock);
  assert.deepEqual(w.questions.map(q => q.text), [NOTE]);
  updateObligation(w, { id: o.id, status: "blocked", text: "Shorter.", caller: MAIN });
  syncTaskQuestions(w, clock);
  assert.deepEqual(w.questions.map(q => q.text), ["Shorter."]);
  updateObligation(w, { id: o.id, status: "done", evidence: "sent", caller: MAIN });
  assert.equal(w.obligations[0].text, undefined);
  assert.throws(() => updateObligation(w, { title: "Plain", status: "waiting", text: NOTE, caller: MAIN }), /text goes with/);
});

test("on Telegram it is its own message before the question; when it can't go, the question says where it is", async t => {
  for (const fails of [false, true]) {
    const directory = await tempDir(t, "ask-text-"); await mkdir(directory, { recursive: true });
    const sent: { text: string; key: string; buttons: number }[] = [];
    const d = new TelegramDecisions({ directory, cards: async () => [], bot: async () => "1", edit: async () => {}, answer: async () => {}, name: async () => "acme", now: () => clock,
      send: async (_route, text, key, _agent, buttons) => { if (fails && key.endsWith(":text")) throw new Error("offline"); sent.push({ text, key, buttons: buttons.length }); return sent.length; } });
    assert.equal(await d.forward({ chatId: 5, bot: "1" }, MAIN, "ws-1", { id: "Q1", title: "Send this?", question: "Fine to send?", options: [{ letter: "A", label: "Yes" }], text: "a < b\nc" }), true);
    if (fails) { assert.equal(sent.length, 1); assert.match(sent[0].text, /In Paseo: <b>The text to send<\/b>/); }
    else { assert.deepEqual(sent.map(s => [s.key, s.buttons]), [["decision:ws-1:Q1:text", 0], ["decision:ws-1:Q1", 1]]); assert.equal(sent[0].text, "a &lt; b\nc"); assert.doesNotMatch(sent[1].text, /In Paseo/); }
  }
});
