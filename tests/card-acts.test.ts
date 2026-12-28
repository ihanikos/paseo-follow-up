import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { agentActor } from "../shared/actor";
import { isOpen } from "../shared/questions";
import { ASSISTANT_KEY } from "../shared/model";
import { recordAnswer, undoDismiss, dismissQuestion } from "../server/questions";
import { startLines, startsOf, startUnder, withoutPlans } from "../server/held-plans";
import { actsOf, wholeInChat, type CardTool } from "../server/card-acts";
import { chipActs, rowChips } from "../shared/row-chips";
import { ChannelDecisions, type DecisionText } from "../server/telegram-decisions";
import { botText } from "../server/telegram-text";
import { slackText } from "../server/slack-text";
import { heldFixture, NOW } from "./support/held-plans";
import { fileTempDir } from "./support/store-temp-dir";

// a-press-runs-any-plan: one press on the Assistant's card does what it says, once, and says what became of it. Invented data only.
type F = Awaited<ReturnType<typeof heldFixture>>;
const SKIP = { label: "Leave it" }, PRS = ["acme/app#12", "acme/app#13", "acme/app#14"];
/** A dry run the Assistant made. */
const planned = (f: F, tool: CardTool, args: Record<string, unknown>) => { const id = randomUUID(); f.tools.plans.set(id, { tool, args }); return id; };
/** The reviewers' tool: `has` has them already, so it leaves those out, as the real one does. */
function reviewers(f: F) {
  const has = new Set<string>(), failing = new Set<string>(), who = { now: ["dana", "lee"] };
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
  assert.match(next.question, /It would do something else now/);
  assert.match(f.told().at(-1)!, new RegExp(`Not done: .* The developer has a new card about it, ${next.id}\\.`));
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
  assert.match(next.question, /^Done: .*acme\/app#12.*\nNot done: .*acme\/app#13/);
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
  while ((await state(f, id))[0] !== "begun") await new Promise(done => setImmediate(done));
  f.tools.run.send_to_agent = () => ({ sent: true });
  await f.restart(); await f.settle();
  assert.equal(f.tools.ran.length, 1);
  const next = f.asked.at(-1)!;
  assert.match(next.title, /^Nobody knows whether this was done/);
  assert.equal(next.question, "Follow-up restarted in the middle of it. Look there first.\nWhat now?", "the title says the rest");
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

// ---------- the whole message ----------

test("a message is only sent from where all of it was shown", async t => {
  const f = await heldFixture(t); messages(f);
  const long = `Please fix the login page. ${"Keep the wide banner. ".repeat(40)}`.trim();
  const id = await sendCard(f, long), q = await f.question(id), starts = startsOf(q, "A");
  // Any app or line that doesn't say that it showed it whole: an older one too.
  for (const shown of [undefined, { starts }, { label: q.options[0]!.label }, { starts, whole: false }]) await assert.rejects(f.press(id, "A", undefined, undefined, [], shown), /longer than fits there\. Open its card in Paseo/);
  assert.equal(isOpen(await f.question(id)), true);
  assert.equal(wholeInChat(q, "A"), false);
  assert.match(startUnder(q, "A")!, /…\nThe message is longer than fits here, so this button doesn't send it\. Open its card in Paseo\.$/);
  await f.press(id, "A", undefined, undefined, [], { starts, whole: true }); await f.settle();
  assert.deepEqual(f.tools.ran.map(r => r.args.text), [long]);
  const short = await f.question(await sendCard(f, "Please fix the login page.\nIt is urgent."));
  assert.equal(wholeInChat(short, "A"), true);
  assert.deepEqual(startLines(short), ["A. Send this to Login page (Page agent) (Recommended)\nPlease fix the login page.\nIt is urgent."]);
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

// ---------- each surface shows the whole message, or doesn't send it ----------

const LINES: [string, DecisionText][] = [["telegram", botText], ["slack", slackText as DecisionText]];
for (const [channel, text] of LINES) test(`${channel}: a message it shows whole is sent by the press there, and a longer one isn't`, async t => {
  const f = await heldFixture(t); messages(f);
  const sent: { text: string; buttons: { text: string; data: string }[] }[] = [];
  const line = new ChannelDecisions<string>({ directory: fileTempDir("card-acts-line-"), channel, text, bot: async () => "bot", cards: async () => [], name: async () => "Assistant", edit: async () => undefined,
    send: async (_route, words, _key, _by, buttons) => { sent.push({ text: words, buttons: buttons.flat() }); return `m${sent.length}`; },
    answer: async (workspaceId, questionId, choice, words, shown) => { await f.parts.engine.answer(workspaceId, questionId, choice, words, "send", { kind: "developer" }, [], undefined, undefined, shown); } });
  const long = `Please fix the login page. ${"Keep the wide banner. ".repeat(40)}`.trim();
  const card = async (message: string) => f.question(await f.card(`Who takes "${message.slice(0, 12)} ${message.length}"?`, [{ label: "The page agent", approves: [planned(f, "send_to_agent", { agentId: "a-9", text: message })] }, SKIP]));
  const route = { chatId: "c1", bot: "bot" };
  await line.forward(route, "a1", ASSISTANT_KEY, await card(long));
  await line.put(route, "a1", "One question.", "put-1", [{ workspaceId: ASSISTANT_KEY, questionId: "Q9", question: { ...await card(`${long} Really.`), id: "Q9" } }]);
  for (const m of sent) { assert.match(m.text, /The message is longer than fits here, so this button doesn't send it\. Open its card in Paseo\./); assert.match(m.text, /Login page \(Page agent\)/); }
  assert.match(await line.press("c1", sent[0]!.buttons[0]!.data) ?? "", /longer than fits here\. Open its card in Paseo/);
  await f.settle();
  assert.equal(f.tools.ran.length, 0);
  await line.forward(route, "a1", ASSISTANT_KEY, await card("Please fix the login page."));
  assert.match(sent.at(-1)!.text, /Please fix the login page\./);
  await line.press("c1", sent.at(-1)!.buttons[0]!.data); await f.settle();
  assert.deepEqual(f.tools.ran.map(r => r.args.text), ["Please fix the login page."]);
});

test("Home's quick buttons open the card for a message, and for anything with more to read", async t => {
  const f = await heldFixture(t); messages(f); reviewers(f);
  const chips = async (id: string) => rowChips({ key: "decision", agentId: "a1", workspaceId: "w1", brief: null, questions: [withoutPlans(await f.question(id))] } as never)!.chips.filter(c => c.kind === "pick");
  const send = await chips(await sendCard(f, "Please fix the login page."));
  assert.equal(chipActs({ chip: send[0]!, whole: true }), false);
  assert.equal(chipActs({ chip: (await chips(await reviewCard(f)))[0]!, whole: true }), false, "the pull requests stand under it");
});
