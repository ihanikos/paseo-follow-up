import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { agentActor } from "../shared/actor";
import { isOpen, type Question } from "../shared/questions";
import { ASSISTANT_KEY } from "../shared/model";
import { newCards, recordAnswer, undoDismiss, dismissQuestion } from "../server/questions";
import { onALine, startsOf, withoutPlans } from "../server/held-plans";
import { actsOf, ON_A_CARD, wholeInChat, type CardTool } from "../server/card-acts";
import { chipActs, rowChips } from "../shared/row-chips";
import { ChannelDecisions, type DecisionText } from "../server/telegram-decisions";
import { botText } from "../server/telegram-text";
import { slackText } from "../server/slack-text";
import { ALL_READERS, applyCompassChange, type CompassChange, type CompassSource } from "../shared/compass";
import { Overseer } from "../server/overseer";
import { until } from "./support/until";
import { heldFixture, NOW } from "./support/held-plans";
import { fileTempDir } from "./support/store-temp-dir";

// a-press-runs-any-plan: one press on the Assistant's card does what it says, once, and says what became of it. Invented data only.
type F = Awaited<ReturnType<typeof heldFixture>>;
const SKIP = { label: "Leave it" }, PRS = ["acme/app#12", "acme/app#13", "acme/app#14"];
/** A dry run the Assistant made. */
const planned = (f: F, tool: CardTool, args: Record<string, unknown>) => { const id = randomUUID(); f.tools.plans.set(id, { tool, args }); return id; };
/** The reviewers' tool: `has` has them already, so it leaves those out, as the real one does. */
function reviewers(f: F) {
  const failing = new Set<string>(), who = { now: ["dana", "lee"] };
  /** Who GitHub says is asked, as the store holds it. */
  const prs: { key: string; snapshot: object }[] = [], has = new class extends Set<string> { override add(pr: string) { prs.push({ key: pr, snapshot: { state: "OPEN", reviewers: { requested: [...who.now], teams: [], reviewed: [] } } }); return super.add(pr); } }();
  f.tools.world = { ...f.tools.world, state: { version: 1, workspaces: [{ id: "w1", title: "Refunds", prs, questions: [], obligations: [], batches: [] }] } as never };
  f.tools.dry.add_reviewers = a => ({ dryRun: true, rows: (a.prs as string[]).map(pr => ({ pr, title: "Refunds", reviewers: who.now, blockers: has.has(pr) ? ["Reviewers already assigned."] : [] })) });
  f.tools.run.add_reviewers = a => ({ results: (a.prs as string[]).map(pr => { if (failing.has(pr)) return { pr, state: "failed", result: "GitHub said no" }; has.add(pr); return { pr, state: "submitted", result: "Asked." }; }) });
  return { has, failing, who };
}
function messages(f: F) { f.tools.dry.send_to_agent = a => ({ agentId: a.agentId, to: "Login page (Page agent)", text: a.text }); }
const reviewCard = async (f: F, prs = PRS) => f.card("Three pull requests have no reviewers", [{ label: "Yes", approves: [planned(f, "add_reviewers", { prs })] }, SKIP]);
const sendCard = async (f: F, text: string) => f.card("Who should fix the login page?", [{ label: "The page agent", approves: [planned(f, "send_to_agent", { agentId: "a-9", text })] }, SKIP]);
const state = async (f: F, id: string) => actsOf(await f.question(id)).map(a => a.state);

test("the card says what the worker would do, in its words, and one press does it once", async t => {
  const f = await heldFixture(t); reviewers(f);
  const id = await reviewCard(f), q = await f.question(id);
  assert.equal(q.options[0]!.label, "Ask dana and lee to review 3 PRs");
  assert.equal(q.options[0]!.consequence, "dana and lee: acme/app#12, acme/app#13, acme/app#14.");
  const both = await Promise.allSettled([f.press(id), f.press(id)]);
  assert.deepEqual(both.map(r => r.status).sort(), ["fulfilled", "rejected"]);
  await f.settle();
  assert.deepEqual(f.tools.ran, [{ tool: "add_reviewers", args: { prs: PRS } }]);
  assert.match(f.told().at(-1)!, /What this press did: done: asking dana and lee to review acme\/app#12, .* Don't do it again\./);
  assert.equal(f.told().length, 1);
  assert.deepEqual([await state(f, id), f.made.length], [["spent"], 0]);
});

test("what leaves the worker holds no arguments, and names what a press does", async t => {
  const f = await heldFixture(t); reviewers(f); messages(f);
  const q = withoutPlans(await f.question(await sendCard(f, "Please fix the login page.")));
  assert.equal("acts" in q, false);
  assert.deepEqual(q.options[0]!.sends, { to: "Login page (Page agent)", text: "Please fix the login page." });
  assert.match(q.options[0]!.starts!, /^do:/);
  assert.equal(q.options[1]!.starts, undefined);
});

test("only the developer's own press does it, and a note does nothing by itself", async t => {
  const f = await heldFixture(t); reviewers(f);
  const a = await reviewCard(f), b = await f.card("And #20?", [{ label: "Yes", approves: [planned(f, "add_reviewers", { prs: ["acme/app#20"] })] }, SKIP]);
  await f.press(a, "A", undefined, agentActor("release-agent", "Release captain")); await f.settle();
  assert.match(f.told().at(-1)!, /nothing was done: only the developer's own press does it/);
  await f.press(b, "A", "but not lee"); await f.settle();
  assert.match(f.told().at(-1)!, /nothing was done, because the developer added something\. Read it first\./);
  const c = await f.card("And #21?", [{ label: "Yes", approves: [planned(f, "add_reviewers", { prs: ["acme/app#21"] })] }, SKIP]);
  await f.parts.store.mutateWorkspace(ASSISTANT_KEY, w => { recordAnswer(w, f.parts.assistant, c, "A", undefined, NOW); });
  await f.settle();
  const d = await f.card("And #22?", [{ label: "Yes", approves: [planned(f, "add_reviewers", { prs: ["acme/app#22"] })] }, SKIP]);
  await f.press(d, "B"); await f.settle();
  assert.deepEqual(f.tools.ran, []);
});

test("a plan that would do something else now doesn't run, and the new card says what it would do", async t => {
  const f = await heldFixture(t), r = reviewers(f);
  const id = await reviewCard(f);
  r.who.now = ["dana", "sam"];
  await f.press(id); await f.settle();
  assert.deepEqual(f.tools.ran, []);
  const next = f.asked.at(-1)!;
  assert.equal(next.options[0]!.label, "Ask dana and sam to review 3 PRs");
  assert.match(next.background!, /It would do something else now/);
  assert.match(f.told().at(-1)!, new RegExp(`Not done: .* The developer has a new card about it, ${next.id}\\.`));
  // a-new-card-is-in-the-chat: the turn that hears of it draws it there.
  assert.deepEqual(newCards((await f.parts.store.snapshot()).assistant!, f.parts.assistant, [f.told().at(-1)!]).map(q => q.id), [next.id]);
  await f.press(next.id); await f.settle();
  assert.equal(f.tools.ran.length, 1);
});

test("one that is that way already isn't done again, and what moves by itself is no difference", async t => {
  const f = await heldFixture(t), r = reviewers(f);
  let checked = 0; const dry = f.tools.dry.add_reviewers!; f.tools.dry.add_reviewers = a => ({ ...dry(a), checkedAt: ++checked });
  const id = await reviewCard(f);
  await f.press(id); await f.settle();
  assert.equal(f.tools.ran.length, 1, "another reading of the same plan");
  assert.equal(r.has.size, 3);
  await assert.rejects(reviewCard(f), /nothing left to do in this plan.*Nothing was asked/i);
});

test("a set that goes partly says which, and the new card holds only the rest", async t => {
  const f = await heldFixture(t), r = reviewers(f); r.failing.add(PRS[1]!);
  await f.press(await reviewCard(f)); await f.settle();
  const said = f.told().at(-1)!, next = f.asked.at(-1)!;
  assert.match(said, /done: asking dana and lee to review acme\/app#12 and asking dana and lee to review acme\/app#14\./);
  assert.match(said, /Not done: asking dana and lee to review acme\/app#13\. GitHub said no\./);
  assert.equal(next.options[0]!.label, "Ask dana and lee to review acme/app#13");
  assert.match(next.background!, /^Done: .*acme\/app#12.*\nNot done: .*acme\/app#13/);
  r.failing.clear();
  await f.press(next.id); await f.settle();
  assert.deepEqual(f.tools.ran.at(-1)!.args, { prs: [PRS[1]] });
});

test("two on one option: all are checked before any runs", async t => {
  const f = await heldFixture(t), r = reviewers(f), snoozed: string[] = [];
  let until = "2026-11-24T09:00:00.000Z";
  f.tools.world = { ...f.tools.world, state: { version: 1, workspaces: [{ id: "w1", title: "Menu", prs: [], questions: [], obligations: [], batches: [] }] } as never };
  f.tools.dry.mark_important = a => ({ workspaceId: a.workspace, title: until ? "Menu" : "Menu 2", important: { from: false, to: true } });
  f.tools.run.mark_important = a => { snoozed.push(String(a.workspace)); return {}; };
  const id = await f.card("Two things", [{ label: "Yes", approves: [planned(f, "add_reviewers", { prs: [PRS[0]] }), planned(f, "mark_important", { workspace: "w1", important: true })] }, SKIP]);
  assert.equal((await f.question(id)).options[0]!.label, 'Ask dana and lee to review acme/app#12, and mark "Menu" as important');
  r.has.add(PRS[0]!); until = "";
  await f.press(id); await f.settle();
  assert.deepEqual([f.tools.ran, snoozed], [[], []], "the first can't, so the second waits");
  assert.match(f.told().at(-1)!, /It waited for the others on that option/);
});

// ---------- a restart ----------

test("a restart after the press does it once; one in the middle looks before it asks", async t => {
  const f = await heldFixture(t), r = reviewers(f);
  f.world.up = false;
  const a = await reviewCard(f, [PRS[0]!]);
  await f.press(a); await f.parts.acts.settle();
  assert.match((await f.question(a)).answer!.delivery.reason!, /Paseo can't be reached/);
  f.world.up = true; await f.restart(); await f.settle();
  assert.equal(f.tools.ran.length, 1);
  // It was asked on GitHub, and Follow-up stopped before it could write that.
  const b = await reviewCard(f, PRS.slice(1));
  const run = f.tools.run.add_reviewers!;
  f.tools.run.add_reviewers = async () => { r.has.add(PRS[1]!); return new Promise(() => undefined); };
  await f.press(b);
  while ((await state(f, b))[0] !== "begun" || !r.has.has(PRS[1]!)) await new Promise(done => setImmediate(done));
  f.tools.run.add_reviewers = run;
  await f.restart(); await f.settle();
  assert.match(f.told().at(-1)!, /done: asking dana and lee to review acme\/app#13\. Don't do it again\. Not done: asking dana and lee to review acme\/app#14\. Follow-up restarted before it was done\./);
  assert.equal(f.asked.at(-1)!.options[0]!.label, "Ask dana and lee to review acme/app#14");
  assert.equal(f.asked.at(-1)!.recommend, "A");
});

test("a message cut off by a restart may have gone, so it is never sent again by itself", async t => {
  const f = await heldFixture(t); messages(f);
  const id = await sendCard(f, "Please fix the login page.");
  f.tools.run.send_to_agent = () => new Promise(() => undefined);
  await f.press(id, "A", undefined, undefined, [], { starts: startsOf(await f.question(id), "A"), whole: true });
  await until(() => f.tools.ran.length === 1, "the message going out"); assert.deepEqual(await state(f, id), ["begun"]);
  f.tools.run.send_to_agent = () => ({ sent: true });
  await f.restart(); await f.settle();
  assert.equal(f.tools.ran.length, 1);
  const next = f.asked.at(-1)!;
  assert.match(next.title, /^Nobody knows whether this was done/);
  assert.deepEqual([next.question, next.background], [next.title, "Follow-up restarted in the middle of it. Look there first."], "beside its buttons it says what they are about");
  assert.deepEqual([next.recommend, next.options.map(o => o.label)], ["B", ["Again: Send this to Login page (Page agent)", "Leave it"]]);
  assert.match(f.told().at(-1)!, /Nobody knows whether this was done: sending the message to Login page .* Look before anything else\./);
});

test("an end that can't be written yet is never done again for that", async t => {
  const f = await heldFixture(t); reviewers(f);
  const id = await reviewCard(f), store = f.parts.store, write = store.mutateWorkspace.bind(store);
  let broken = false;
  f.tools.run.add_reviewers = (run => a => { broken = true; return run(a); })(f.tools.run.add_reviewers!);
  store.mutateWorkspace = (async (...a: Parameters<typeof write>) => { if (broken) { broken = false; throw new Error("disk full"); } return write(...a); }) as typeof write;
  await f.press(id); await f.settle();
  assert.equal(f.tools.ran.length, 1);
  assert.match(f.told().at(-1)!, /What this press did: done:/);
});

// ---------- it started, and then? ----------

const pins = (f: F) => { f.tools.dry.pin_workspace = a => ({ workspaceId: a.workspaceId, workspace: `Menu ${a.workspaceId}`, pinned: { from: false, to: true } }); };
const pinCard = (f: F, workspaceId: string) => f.card(`Pin ${workspaceId}?`, [{ label: "Yes", approves: [planned(f, "pin_workspace", { workspaceId })] }, SKIP]);
const pressWhole = async (f: F, id: string) => f.press(id, "A", undefined, undefined, [], { starts: startsOf(await f.question(id), "A"), whole: true });

test("a message that throws after it started may have gone; one refused before that wasn't sent", async t => {
  const f = await heldFixture(t); messages(f);
  f.tools.run.send_to_agent = () => { throw new Error("socket closed"); };
  await pressWhole(f, await sendCard(f, "Please fix the login page.")); await f.settle();
  const said = f.told().at(-1)!, next = f.asked.at(-1)!;
  assert.match(said, /Nobody knows whether this was done: sending the message to Login page/);
  assert.doesNotMatch(said, /Not done/);
  assert.match(next.title, /^Nobody knows whether this was done/);
  assert.match(next.background!, /^It broke off: socket closed\. Look there first\./);
  assert.equal(next.recommend, "B");
  f.tools.refuses = "Agent a-9 is gone or archived.";
  await pressWhole(f, await f.card("And the menu?", [{ label: "Yes", approves: [planned(f, "send_to_agent", { agentId: "a-9", text: "Fix the menu." })] }, SKIP])); await f.settle();
  assert.match(f.told().at(-1)!, /Not done: sending the message .* Agent a-9 is gone or archived\./);
});

test("one that throws after it started is looked at where that can be read", async t => {
  const f = await heldFixture(t), r = reviewers(f);
  f.tools.run.add_reviewers = () => { r.has.add(PRS[0]!); throw new Error("GitHub timed out"); };
  await f.press(await reviewCard(f, PRS.slice(0, 2))); await f.settle();
  assert.match(f.told().at(-1)!, /done: asking dana and lee to review acme\/app#12\. Don't do it again\. Not done: asking dana and lee to review acme\/app#13\. GitHub timed out\./);
});

test("one that ran nothing and says why isn't done", async t => {
  const f = await heldFixture(t); pins(f);
  f.tools.run.pin_workspace = () => ({ ran: false, why: "Paseo refused it." });
  await f.press(await pinCard(f, "w1")); await f.settle();
  assert.match(f.told().at(-1)!, /Not done: .*Paseo refused it\./);
});

test("one that never answers lets the next press through, and isn't run again by itself", async t => {
  const f = await heldFixture(t); pins(f); f.tools.runMs = 1_000;
  let late = () => {};
  f.tools.run.pin_workspace = a => a.workspaceId === "w1" ? new Promise(done => { late = () => done({}); }) : {};
  const one = await pinCard(f, "w1"), two = await pinCard(f, "w2");
  await f.press(one); await f.press(two); await f.settle();
  assert.deepEqual(f.tools.ran.map(r => r.args.workspaceId), ["w1", "w2"]);
  assert.match(f.told()[0]!, /Nobody knows whether this was done: pin "Menu w1"/);
  assert.match(f.asked.at(-1)!.background!, /^It didn't answer in time\. Look there first\./);
  const cards = f.asked.length, told = f.told().length;
  late(); await f.settle(); await f.restart(); await f.settle();
  assert.deepEqual([f.tools.ran.length, f.asked.length, f.told().length], [2, cards, told]);
});

test("one that is too slow to start doesn't go out late, so its new card sends it once", async t => {
  const f = await heldFixture(t); messages(f); f.tools.runMs = 1_000;
  let wake = () => {}; f.tools.before = () => new Promise<void>(done => { wake = done; });
  await pressWhole(f, await sendCard(f, "Please fix the login page.")); await f.settle();
  assert.match(f.told().at(-1)!, /Not done: sending the message .*It didn't answer in time\./);
  f.tools.before = null; wake(); await new Promise(done => setImmediate(done));
  assert.deepEqual(f.tools.ran, []);
  await pressWhole(f, f.asked.at(-1)!.id); await f.settle();
  assert.equal(f.tools.ran.length, 1);
});

test("a dry run that never answers doesn't hold the next press either", async t => {
  const f = await heldFixture(t); pins(f); f.tools.runMs = 1_000;
  const one = await pinCard(f, "w1"), two = await pinCard(f, "w2"), dry = f.tools.dry.pin_workspace!;
  f.tools.dry.pin_workspace = a => a.workspaceId === "w1" ? new Promise(() => undefined) : dry(a);
  await f.press(one); await f.press(two); await f.settle();
  assert.deepEqual(f.tools.ran.map(r => r.args.workspaceId), ["w2"]);
  assert.equal(f.asked.at(-1)!.options[0]!.label, "Plan it again");
});

test("after a restart it is done only when that shows; what can't be done any more says so", async t => {
  const f = await heldFixture(t); let closed = false;
  f.tools.dry.add_reviewers = a => ({ rows: (a.prs as string[]).map(pr => ({ pr, reviewers: ["dana"], blockers: closed ? ["Not an open PR that is ready for review."] : [] })) });
  f.tools.run.add_reviewers = () => new Promise(() => undefined);
  const id = await reviewCard(f, [PRS[0]!]);
  await f.press(id);
  while (!f.tools.ran.length) await new Promise(done => setImmediate(done));
  closed = true; await f.restart(); await f.settle();
  const said = f.told().at(-1)!;
  assert.match(said, /Not done: asking dana to review acme\/app#12\. Not an open PR that is ready for review\./);
  assert.doesNotMatch(said, /Don't do it again/);
});

// ---------- another agent's question ----------

const asks = (f: F, question: string, more: object = {}) => {
  const q = { id: "Q3", title: "Refunds page", question, options: [{ letter: "A", label: "Yes" }, { letter: "B", label: "No" }], answer: null as unknown, closed: null, ...more };
  f.tools.world = { ...f.tools.world, state: { version: 1, workspaces: [{ id: "w1", title: "Refunds", prs: [], questions: [q], obligations: [], batches: [] }] } as never };
  f.tools.dry.answer_question = a => ({ dryRun: true, change: a });
  return q;
};
const answerCard = (f: F, choice = "A", words?: string) => f.card("Refunds waits for an answer", [{ label: "Yes", approves: [planned(f, "answer_question", { workspaceId: "w1", questionId: "Q3", choice, ...(words ? { words } : {}) })] }, SKIP]);

test("a card that answers a question without options shows all that goes out, the answer and the words with it", async t => {
  const long = "Use the short banner first. ".repeat(9).trim(), most = "Use the short banner first. ".repeat(80).slice(0, 1_999) + "!";
  for (const [choice, words, sends] of [["Use the short banner", undefined, "Use the short banner"], ["Use the short banner", "Until Monday.", "Use the short banner\nUntil Monday."], [long, "Until Monday.", `${long}\nUntil Monday.`], [most, undefined, most]] as const) {
    const f = await heldFixture(t); asks(f, "What goes on the refunds page?", { options: [] });
    const q = await f.question(await answerCard(f, choice, words)), said = onALine(q, q.options[0]!).under!;
    assert.equal(withoutPlans(q).options[0]!.sends!.text, sends, "the card has it whole");
    assert.equal(wholeInChat(q, "A"), sends !== most);
    if (sends === most) assert.match(said, /this button doesn't send it\. Open its card in Paseo\.$/, "a chat line can't show it, so it can't send it"); else assert.ok(said.endsWith(sends));
  }
  const f = await heldFixture(t); asks(f, "What goes on the refunds page?", { options: [] });
  await assert.rejects(answerCard(f, most, most), /too long for a card/, "more than a card holds is refused, never cut");
});

test("a card that answers a question shows its own words and the whole answer", async t => {
  const f = await heldFixture(t); asks(f, "Should the banner stay on the refunds page?", { text: "The banner says: refunds take 3 days." });
  const q = await f.question(await answerCard(f, "A", "Keep it short.")), shown = withoutPlans(q);
  assert.equal(q.options[0]!.consequence, 'It asks: "Should the banner stay on the refunds page?" With the text: "The banner says: refunds take 3 days."');
  assert.equal(shown.options[0]!.sends!.text, "A. Yes\nKeep it short.");
  assert.match(onALine(q, q.options[0]!).under!, /^It asks: "Should the banner stay on the refunds page\?".*\nA\. Yes\nKeep it short\.$/, "a chat line shows both");
  await pressWhole(f, q.id); await f.settle();
  assert.deepEqual(f.tools.carried, [{ asked: "Should the banner stay on the refunds page?", askedText: "The banner says: refunds take 3 days." }], "and the worker's own check of both comes along");
  asks(f, `Which one? ${"The wide banner or the tall one. ".repeat(30)}`);
  await assert.rejects(answerCard(f), /longer than a card can show.*Tell them in words.*Nothing was asked/);
});

test("a question that changed under the card isn't answered", async t => {
  const f = await heldFixture(t);
  for (const change of [{ question: "Should the footer stay?" }, { text: "Another text." }, { options: [{ letter: "A", label: "No" }, { letter: "B", label: "Yes" }] }, { taskRevision: 2 }, { background: "It is slow now." }]) {
    const q = asks(f, "Should the banner stay?"), id = await answerCard(f);
    Object.assign(q, change);
    await pressWhole(f, id); await f.settle();
    assert.match(f.told().at(-1)!, /The question changed since the card showed it\. Look again\./, JSON.stringify(change));
  }
  assert.deepEqual(f.tools.ran, []);
});

test("a question that asks to merge, post, close or archive isn't answered from a card", async t => {
  const f = await heldFixture(t);
  for (const words of ["Checks are green. Should I merge #12 now?", "Ready for merging?", "Can I post it on the pull request?", "Is it fine to close the old issue?", "Archive this workspace?", "Shall I turn on auto-merge?", "Do you approve #12?", "OK to land it?",
    "Should I ship it?", "OK to push to main?", "Put it in the queue?", "Squash and rebase onto main?", "Fine to push this\nto `main`?"]) {
    asks(f, words);
    await assert.rejects(answerCard(f), /asks to merge, post, close or archive.*Tell them in words.*Nothing was asked/, words);
  }
  const titled = asks(f, "Should I merge it?"); titled.title = "The refunds change";
  await assert.rejects(answerCard(f), /the question is "The refunds change", in the workspace "Refunds", and they answer it on its own card there\./, "which question and where, so the developer finds it");
  asks(f, "What next?", { options: [{ letter: "A", label: "Merge it" }, { letter: "B", label: "Wait" }] });
  await assert.rejects(answerCard(f), /on its own card there/, "in an option");
  asks(f, "What next?");
  await assert.rejects(answerCard(f, "other", "Merge it once it's green."), /on its own card there/, "in the answer");
  for (const words of ["Which banner goes on the landing page, wide or tall?", "Push the banner to the right?", "Is the main colour green?"]) { asks(f, words); await answerCard(f); }
  const q = asks(f, "Should the banner stay?"), id = await f.card("The banner?", [{ label: "Yes", approves: [planned(f, "answer_question", { workspaceId: "w1", questionId: "Q3", choice: "A" })] }, SKIP]);
  q.question = "Should I merge #12?";
  await pressWhole(f, id); await f.settle();
  assert.deepEqual(f.tools.ran, []);
});

test("an answer that may have been recorded is looked up", async t => {
  const f = await heldFixture(t), q = asks(f, "Should the banner stay?");
  f.tools.run.answer_question = () => { q.answer = { choice: "A", by: "agent", agentId: f.parts.assistant }; throw new Error("socket closed"); };
  await pressWhole(f, await answerCard(f)); await f.settle();
  assert.match(f.told().at(-1)!, /What this press did: done:/);
  const other = asks(f, "And the footer?"); f.tools.run.answer_question = () => { other.answer = { choice: "B", by: "developer" }; throw new Error("Q3 is already answered."); };
  await pressWhole(f, await answerCard(f)); await f.settle();
  assert.match(f.told().at(-1)!, /Not done: .*answered meanwhile/);
});

test("a new Compass source that was saved before the answer got lost is there, and isn't added twice", async t => {
  const f = await heldFixture(t), base = { instructions: "", glossary: [], expiry: {}, routing: {} }, sources: CompassSource[] = [];
  const given = { label: "Harbor board", who: { kind: "anyone" }, places: [{ kind: "conversation", sub: "channel", id: "C1", name: "harbor" }], roles: ["plan", "priorities"], instructions: "Only the newest.  \n" } as unknown as CompassChange["source"];
  f.tools.dry.set_compass = a => ({ change: a, before: { settings: { ...base, sources: structuredClone(sources) }, plan: null, brief: { queue: null } } });
  f.tools.run.set_compass = a => { const r = applyCompassChange({ ...base, sources } as never, a as CompassChange, { now: NOW, newId: () => `s-new${sources.length}`, by: "developer", readers: ALL_READERS }); assert.ok(r.ok, JSON.stringify(r)); sources.splice(0, sources.length, ...r.settings.sources); throw new Error("socket closed"); };
  const add = () => f.card("Add the harbor board?", [{ label: "Yes", approves: [planned(f, "set_compass", { source: given })] }, SKIP]);
  await f.press(await add()); await f.settle();
  assert.equal(sources.length, 1);
  assert.match(f.told().at(-1)!, /What this press did: done:/); assert.doesNotMatch(f.told().at(-1)!, /Not done/); assert.equal(f.asked.length, 0, "never offered again");
  await assert.rejects(add(), /A source just like "Harbor board" is in Compass already/);
  // One that didn't get there can still be pressed again.
  sources.length = 0; f.tools.run.set_compass = () => { throw new Error("socket closed"); };
  await f.press(await add()); await f.settle();
  assert.match(JSON.stringify(f.asked.at(-1)!.options), /Harbor board/);
});

// ---------- the whole message ----------

test("a message is only sent from where all of it was shown", async t => {
  const f = await heldFixture(t); messages(f);
  const long = `Please fix the login page. ${"Keep the wide banner. ".repeat(40)}`.trim();
  const id = await sendCard(f, long), q = await f.question(id), starts = startsOf(q, "A");
  // Any app or line that doesn't say that it showed it whole: an older one too.
  for (const shown of [undefined, { starts }, { label: q.options[0]!.label }, { starts, whole: false }]) await assert.rejects(f.press(id, "A", undefined, undefined, [], shown), /longer than fits there\. Open its card in Paseo/);
  assert.equal(isOpen(await f.question(id)), true);
  assert.equal(wholeInChat(q, "A"), false);
  assert.match(onALine(q, q.options[0]!).under!, /…\nThe message is longer than fits here, so this button doesn't send it\. Open its card in Paseo\.$/);
  await f.press(id, "A", undefined, undefined, [], { starts, whole: true }); await f.settle();
  assert.deepEqual(f.tools.ran.map(r => r.args.text), [long]);
  const short = await f.question(await sendCard(f, "Please fix the login page.\nIt is urgent."));
  assert.equal(wholeInChat(short, "A"), true);
  assert.deepEqual(onALine(short, short.options[0]!), { label: "Send this to Login page (Page agent)", under: "Please fix the login page.\nIt is urgent.", brief: null, whole: true });
  await assert.rejects(sendCard(f, "x".repeat(4100)), /too long for a card/);
});

test("a changed message or a card that changed since isn't sent", async t => {
  const f = await heldFixture(t); messages(f);
  const id = await sendCard(f, "Please fix the login page.");
  await assert.rejects(f.press(id, "A", undefined, undefined, [], { starts: "do:00000000", whole: true }), /changed since you saw it/);
  f.tools.dry.send_to_agent = a => ({ agentId: a.agentId, to: "Menu (Menu agent)", text: a.text });
  await f.press(id, "A", undefined, undefined, [], { starts: startsOf(await f.question(id), "A"), whole: true }); await f.settle();
  assert.equal(f.tools.ran.length, 1, "the agent's name may change; the agent is the same");
});

test("words with a press reach the Assistant from a place that doesn't show the whole message, and nothing goes by itself", async t => {
  const f = await heldFixture(t); messages(f);
  // An app from before messages went on cards: it says what it showed of the option, not that it was all of it.
  const id = await sendCard(f, "Please fix the login page."), starts = startsOf(await f.question(id), "A");
  await f.press(id, "A", "Wait for the footer first.", undefined, [], { starts }); await f.settle();
  assert.equal(f.tools.ran.length, 0);
  assert.match(f.told().at(-1)!, /Wait for the footer first\./);
  assert.match(f.told().at(-1)!, /didn't see the whole message.*put it on a card again/, "it isn't sent on a yes to something they didn't read");
  await assert.rejects(f.press(await sendCard(f, "Please fix the footer."), "A", undefined, undefined, [], { starts: "do:00000000" }), /changed since you saw it/);
  const whole = await sendCard(f, "Please fix the menu."); await f.press(whole, "A", "Today, please.", undefined, [], { starts: startsOf(await f.question(whole), "A"), whole: true }); await f.settle();
  assert.match(f.told().at(-1)!, /If it still stands, do it yourself now with send_to_agent/);
});

test("an agent that can't answer back is said with what the press did", async t => {
  const f = await heldFixture(t); messages(f);
  f.tools.run.send_to_agent = () => ({ sent: true, answersBack: false, why: "Its host is too old." });
  await pressWhole(f, await sendCard(f, "Which banner stays?")); await f.settle();
  assert.match(f.told().at(-1)!, /done: sending the message to Login page.*That agent can't answer with context_reply, so its answer stays in its chat: say so\./);
});

test("the same message sent in chat closes its card", async t => {
  const f = await heldFixture(t); messages(f);
  const id = await sendCard(f, "Please fix the login page.");
  await f.parts.acts.sent("a-8", "Please fix the login page.");
  assert.equal(isOpen(await f.question(id)), true);
  await f.parts.acts.sent("a-9", "Please fix the login page. ");
  assert.equal((await f.question(id)).closed?.reason, "Sent in chat.");
});

// ---------- the card ----------

test("one plan goes on one card, a start and an act never share an option, and a card asked again keeps its place", async t => {
  const f = await heldFixture(t); reviewers(f); messages(f);
  const plan = planned(f, "add_reviewers", { prs: PRS });
  const id = await f.card("Three pull requests have no reviewers", [{ label: "Yes", approves: [plan] }, SKIP]);
  assert.equal(await f.card("Three pull requests have no reviewers", [{ label: "Yes", approves: [plan] }, SKIP]), id, "the same card");
  await assert.rejects(f.card("Something else about them", [{ label: "Yes", approves: [plan] }, SKIP]), /already on Q\d+\. One plan goes on one card/);
  const start = await f.plan({ linear_keys: ["ACME-12"], project: "acme/app" }) as { askPlanId: string };
  await assert.rejects(f.card("Both", [{ label: "Yes", approves: [start.askPlanId, planned(f, "add_reviewers", { prs: ["acme/app#30"] })] }, SKIP]), /not both/);
  await assert.rejects(f.card("Two at once", [{ label: "Yes", approves: [planned(f, "send_to_agent", { agentId: "a-9", text: "Hi." }), planned(f, "add_reviewers", { prs: ["acme/app#30"] })] }, SKIP]), /option of its own/);
  await assert.rejects(f.card("Merge it?", [{ label: "Yes", approves: [planned(f, "merge", { pr: "acme/app#12" })] }, SKIP]), /merge can't go on a card/);
  // Dismissed and brought back, it has a new id: an old message can't press it unseen.
  const before = startsOf(await f.question(id), "A");
  await f.parts.store.mutateWorkspace(ASSISTANT_KEY, w => { dismissQuestion(w, id, { kind: "developer" }, NOW); undoDismiss(w, id); });
  await assert.rejects(f.press(id, "A", undefined, undefined, [], { starts: before }), /changed since you saw it/);
});

test("that a press began is on disk before anything is done, or nothing is", async t => {
  const f = await heldFixture(t); messages(f); const store = f.parts.store as unknown as { writeMs: number; flush(): Promise<void> };
  // As the worker's store: a change waits a second for the next ones.
  store.writeMs = 60_000;
  let onDisk = "";
  f.tools.run.send_to_agent = async () => { const s = JSON.parse(await readFile(join(f.root, "state.json"), "utf8")) as { assistant: { questions: Question[] } }; onDisk = s.assistant.questions.flatMap(actsOf).map(a => a.state).join(); return {}; };
  await pressWhole(f, await sendCard(f, "Please fix the login page.")); await f.settle();
  assert.equal(onDisk, "begun");
  const flush = store.flush.bind(store); store.flush = async () => { throw new Error("disk full"); };
  await pressWhole(f, await sendCard(f, "Please fix the footer.")); await f.settle(); store.flush = flush;
  assert.equal(f.tools.ran.length, 1); assert.match(f.told().at(-1)!, /Not done: .*disk full/);
});

test("nothing begins after the time for the press is over, whatever held it up", async t => {
  const f = await heldFixture(t); messages(f); f.tools.runMs = 40;
  const store = f.parts.store as unknown as { flush(): Promise<void> }, flush = store.flush.bind(store);
  store.flush = async () => { await until(() => Date.now() > (f.parts.acts as unknown as { by: number }).by, "the time for the press being over"); await flush(); };
  await pressWhole(f, await sendCard(f, "Please fix the login page.")); await f.settle();
  store.flush = flush;
  assert.equal(f.tools.ran.length, 0); assert.match(f.told().at(-1)!, /Not done: /);
});

// ---------- each surface shows the whole message, or doesn't send it ----------

const LINES: [string, DecisionText][] = [["telegram", botText], ["slack", slackText as DecisionText]];
for (const [channel, text] of LINES) test(`${channel}: a message it shows whole is sent by the press there, and a longer one isn't`, async t => {
  const f = await heldFixture(t); messages(f);
  const sent: { text: string; buttons: { text: string; data: string }[] }[] = [];
  const line = new ChannelDecisions<string>({ directory: fileTempDir("card-acts-line-"), channel, text, bot: async () => "bot", cards: async () => [], name: async () => "Assistant", edit: async () => undefined, shown: async words => words.replaceAll("5000", "[hidden]"),
    send: async (_route, words, _key, _by, buttons) => { sent.push({ text: words, buttons: buttons.flat() }); return `m${sent.length}`; },
    answer: async (workspaceId, questionId, choice, words, shown) => { await f.parts.engine.answer(workspaceId, questionId, choice, words, "send", { kind: "developer" }, [], undefined, undefined, shown); } });
  const long = `Please fix the login page. ${"Keep the wide banner. ".repeat(40)}`.trim();
  const card = async (message: string) => f.question(await f.card(`Who takes "${message.slice(0, 12)} ${message.length}"?`, [{ label: "The page agent", approves: [planned(f, "send_to_agent", { agentId: "a-9", text: message })] }, SKIP]));
  const route = { chatId: "c1", bot: "bot" };
  await line.forward(route, "a1", ASSISTANT_KEY, await card(long));
  await line.put(route, "a1", "One question.", "put-1", [{ workspaceId: ASSISTANT_KEY, questionId: "Q9", question: { ...await card(`${long} Really.`), id: "Q9" } }]);
  for (const m of sent) { assert.match(m.text, /The message is longer than fits here, so this button doesn't send it\. Open its card in Paseo\./); assert.match(m.text, /Login page \(Page agent\)/); }
  assert.match(await line.press("c1", sent[0]!.buttons[0]!.data) ?? "", /not all of it is shown here\. Open its card in Paseo/);
  await f.settle();
  assert.equal(f.tools.ran.length, 0);
  await line.forward(route, "a1", ASSISTANT_KEY, await card("Please fix the login page."));
  assert.match(sent.at(-1)!.text, /Please fix the login page\./);
  await line.press("c1", sent.at(-1)!.buttons[0]!.data); await f.settle();
  assert.deepEqual(f.tools.ran.map(r => r.args.text), ["Please fix the login page."]);
  // What the line hides isn't shown either: neither a message, nor anything else a press does.
  const hidden = await card("Set the refund limit to 5000."), before = sent.length;
  await line.forward(route, "a1", ASSISTANT_KEY, hidden);
  await line.put(route, "a1", "One question.", "put-2", [{ workspaceId: ASSISTANT_KEY, questionId: "Q8", question: { ...await card("Set the other limit to 5000."), id: "Q8" } }]);
  reviewers(f); f.tools.world.state.workspaces[0]!.title = "Refunds";
  await line.forward(route, "a1", ASSISTANT_KEY, await f.question(await f.card("Who looks at the 5000 limit?", [{ label: "Yes", approves: [planned(f, "add_reviewers", { prs: PRS })] }, SKIP])));
  assert.equal(sent.length, before + 3);
  for (const m of sent.slice(before)) assert.match(await line.press("c1", m.buttons[0]!.data) ?? "", /not all of it is shown here\. Open its card in Paseo/);
  await f.settle();
  assert.equal(f.tools.ran.length, 1);
  // Leaving it is still an answer.
  assert.doesNotMatch(await line.press("c1", sent.at(-1)!.buttons[1]!.data) ?? "", /shown here/);
});

test("Home's quick buttons open the card for a message, and for anything with more to read", async t => {
  const f = await heldFixture(t); messages(f); reviewers(f);
  const chips = async (id: string) => rowChips({ key: "decision", agentId: "a1", workspaceId: "w1", brief: null, questions: [withoutPlans(await f.question(id))] } as never)!.chips.filter(c => c.kind === "pick");
  const send = await chips(await sendCard(f, "Please fix the login page."));
  assert.equal(chipActs({ chip: send[0]!, whole: true }), false);
  assert.equal(chipActs({ chip: (await chips(await reviewCard(f)))[0]!, whole: true }), false, "the pull requests stand under it");
});

test("a message whose press was given up on is never queued, whatever it was waiting for", async () => {
  const withdrawn: string[] = [];
  const send = async (givenUp: boolean, question?: true) => {
    let go: (() => void) | undefined, over = false; const queued: string[] = [], agent = { id: "a-9", title: "Login page", status: "idle", workspaceId: "w1" };
    const overseer = Object.assign(Object.create(Overseer.prototype) as object, { known: async () => ({ agentId: "assistant" }), d: { relay: async () => ({ id: "q-1" }), withdraw: async (id: string) => { withdrawn.push(id); }, inbox: { list: async () => ({ rows: [] }), noteDelivery: () => new Promise<void>(r => { go = r; }) }, enqueue: (_: string, text: string) => queued.push(text), workspaces: async () => [] } }) as unknown as Overseer;
    const sent = overseer.sendPressed({ agents: { ref: () => ({ refresh: async () => ({ agent }) }) } } as never, { agentId: "a-9", text: "Fix the login page.", ...(question ? { question } : {}) }, () => { if (over) throw new Error("given up"); }).then(() => "sent", (e: Error) => e.message);
    await until(() => !!go, "the delivery being noted"); over = givenUp; go!();
    return [await sent, queued.length];
  };
  assert.deepEqual(await send(true), ["given up", 0]);
  assert.deepEqual(await send(false), ["sent", 1]);
  // A question it asked is taken back with it: nobody was asked, so nothing waits for the answer.
  assert.deepEqual([await send(true, true), withdrawn], [["given up", 0], ["q-1"]]);
  assert.deepEqual([await send(false, true), withdrawn.length], [["sent", 1], 1]);
});

test("a message for an agent on another host is only queued: its card stays, and a question says the answer doesn't come back", async () => {
  const told: unknown[] = [], paseo = { agents: { ref: () => ({ refresh: async () => null }) } }, message = { agentId: "a-9", text: "Is the login page fixed?" };
  const overseer = Object.assign(Object.create(Overseer.prototype) as object, { onSent: (...a: unknown[]) => { told.push(a); }, d: { fleet: { hostOfAgent: () => ({ label: "laptop", rows: [] }), queue: async () => undefined } } }) as unknown as { send(p: unknown, s: unknown, a: unknown, pressed?: unknown): Promise<{ answersBack?: false; next: string }> };
  const press = { origin: null, began: () => undefined }, send = (more: object, pressed?: object) => overseer.send(paseo, { agentId: "assistant" }, { ...message, ...more }, pressed);
  // It can still expire or be refused there, and then the card is what is left of it.
  assert.equal((await send({})).answersBack, undefined); assert.equal((await send({}, press)).answersBack, undefined);
  assert.deepEqual(told, []);
  for (const asked of [await send({ question: true }), await send({ question: true }, press), await send({}, { ...press, origin: { channel: "slack" } })]) {
    assert.equal(asked.answersBack, false); assert.match(asked.next, /its answer stays in its chat/);
    assert.match(ON_A_CARD.send_to_agent!.tells!(asked)!, /its answer stays in its chat/);
  }
});
