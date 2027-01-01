import test from "node:test";
import assert from "node:assert/strict";
import { workAsked, approvalCovers, startApproval as approvalOf, startAsk as askOf } from "../shared/overseer";
import { plainApostrophes } from "../shared/apostrophes";
import { briefAnswer, briefAnswers } from "../shared/brief";
import { ENVELOPE_SEPARATOR } from "../shared/queue";
import { answerMessage } from "../shared/questions";

/** The signs people type for the apostrophe in "don't": each sentence below counts the same with any of them. */
const SIGNS = ["\u2019", "\u2018", "\u02bc", "\u00b4", "`"], others = (text: string) => /\p{L}'\p{L}/u.test(text) ? SIGNS.map(s => text.replace(/(?<=\p{L})'(?=\p{L})/gu, s)) : [];
const startApproval: typeof approvalOf = (message, ...rest) => {
  const found = approvalOf(message, ...rest);
  for (const m of others(message ?? "")) assert.deepEqual(approvalOf(m, ...rest), found, m);
  return found;
};
const startAsk: typeof askOf = (turns, ...rest) => {
  const found = askOf(turns, ...rest);
  for (const i of SIGNS.keys()) if (turns.some(t => others(t.message).length)) assert.deepEqual(askOf(turns.map(t => ({ ...t, message: others(t.message)[i] ?? t.message })), ...rest), found, turns[0]!.message);
  return found;
};

// One corpus of how the developer asks the Overseer for new work, and how they don't
// (the-overseer-starts-what-the-developer-asked). Each row: the developer's message, what the Overseer said before it
// (its proposal, or ""), and the keys it approves: an array, "any" (work with no key named), or null (nothing).

const PROPOSED_TWO = "ACME-12 and ACME-14 have no workspace yet. Start one for each?";
const PROPOSED_ONE = "Nobody owns ACME-12. Want me to start a workspace for it?";

type Row = [message: string, proposal: string, approves: string[] | "any" | null];
const CORPUS: Row[] = [
  // Requests: plurals, imperatives, polite questions, keys on their own lines.
  ["create workspaces for these: ACME-12 ACME-14", "", ["ACME-12", "ACME-14"]],
  ["Can you create workspaces for these: ACME-12 ACME-14", "", ["ACME-12", "ACME-14"]],
  ["Can you create workspaces for these:\nACME-12\nACME-14", "", ["ACME-12", "ACME-14"]],
  ["start ACME-12", "", ["ACME-12"]],
  ["Start ACME-12 and ACME-14", "", ["ACME-12", "ACME-14"]],
  // A "don't" about the work is no refusal of the issue it follows.
  ["Start a new workspace for ACME-12, and don't touch the importer", "", ["ACME-12"]],
  ["spin these two up", PROPOSED_TWO, ["ACME-12", "ACME-14"]],
  ["spin up agents for ACME-12", "", ["ACME-12"]],
  ["kick them off", PROPOSED_TWO, ["ACME-12", "ACME-14"]],
  ["can you work on ACME-12 in a new workspace", "", ["ACME-12"]],
  ["could you please start a new workspace for ACME-14?", "", ["ACME-14"]],
  ["open a workspace for this", PROPOSED_ONE, ["ACME-12"]],
  ["open a workspace for the flaky login test", PROPOSED_ONE, "any"],
  ["start a new workspace for it", "", "any"],
  ["new worktrees for ACME-12 and ACME-14 please", "", ["ACME-12", "ACME-14"]],
  ["I want a new workspace for the export bug", "", "any"],
  ["let's start ACME-12", "", ["ACME-12"]],
  ["ok, start both", PROPOSED_TWO, ["ACME-12", "ACME-14"]],
  ["start ACME-12 but not ACME-14", PROPOSED_TWO, ["ACME-12"]],
  ["start working on ACME-12", "", ["ACME-12"]],
  ["pick up ACME-12", "", ["ACME-12"]],
  ["launch an agent for this", PROPOSED_ONE, ["ACME-12"]],
  ["set up a worktree for ACME-12", "", ["ACME-12"]],
  // Any words before "workspace", and a problem described after it with its own "doesn't".
  ["spin up a separate top-level workspace to compare two CSV parsers", "", "any"],
  ["Can you open a brand new top level workspace for the export bug? leave the scope broad", "", "any"],
  ["spin up a separate workspace to find out why the export doesn't finish", "", "any"],
  ["look into the flaky export in a separate workspace", "", "any"],
  ["please hand this off to its own workspace", "", "any"],
  // Saying yes to the Overseer's proposal.
  ["yes", PROPOSED_ONE, ["ACME-12"]],
  ["yes", PROPOSED_TWO, ["ACME-12", "ACME-14"]],
  ["go ahead", PROPOSED_TWO, ["ACME-12", "ACME-14"]],
  ["yes, go ahead", "", "any"],
  ["do both", PROPOSED_TWO, ["ACME-12", "ACME-14"]],
  ["yes, just ACME-12", PROPOSED_TWO, ["ACME-12"]],
  ["sure, but not ACME-14", PROPOSED_TWO, ["ACME-12"]],
  ["sounds good", PROPOSED_ONE, ["ACME-12"]],
  // Questions, refusals and other asks never approve.
  ["which open workspaces need me?", "", null],
  ["which open workspaces need me?", PROPOSED_TWO, null],
  ["don't start a workspace yet", PROPOSED_TWO, null],
  ["do not create workspaces for these", PROPOSED_TWO, null],
  ["how many agents are running?", "", null],
  ["is there an open workspace for ACME-12?", "", null],
  ["what's the status of ACME-12?", "", null],
  ["should I start a workspace for ACME-12?", "", null],
  ["do you have a workspace for ACME-12?", "", null],
  ["tell the export agent to fix it", "", null],
  ["open the PR for ACME-12", "", null],
  ["make a summary of it", PROPOSED_ONE, null],
  ["create a PR for ACME-12", "", null],
  ["start the tests for ACME-12", "", null],
  ["open ACME-12", "", null],
  ["the pill overflows in a new workspace", "", null],
  ["it already runs in a separate workspace", "", null],
  ["why does it start in a separate workspace?", "", null],
  ["never spin up a separate workspace for this", "", null],
  ["create a script that lists every workspace", "", null],
  ["start the tests in the export workspace", "", null],
  ["no", PROPOSED_TWO, null],
  ["not yet", PROPOSED_TWO, null],
  ["wait, hold off", PROPOSED_TWO, null],
  ["the export is broken, someone should look", "", null],
  ["", PROPOSED_TWO, null],
];

test("the corpus: what each phrasing approves", () => {
  for (const [message, proposal, want] of CORPUS) {
    const a = startApproval(message, proposal);
    const got = !a ? null : a.keys === null ? "any" : [...a.keys].sort();
    assert.deepEqual(got, want === null || want === "any" ? want : [...want].sort(), `${JSON.stringify(message)} after ${JSON.stringify(proposal)}`);
  }
});

test("a declined key is refused even when the rest is approved", () => {
  const a = startApproval("start ACME-12 but not ACME-14", "")!;
  assert.equal(approvalCovers(a, "ACME-12"), true);
  assert.equal(approvalCovers(a, "ACME-14"), false);
});

const card = (picks: Record<string, string>, words: Record<string, string> = {}) => briefAnswers("Start workspaces for ACME-12 and ACME-14?", [
  { id: "D1", question: "Start a new workspace for ACME-12?", options: [{ letter: "A", label: "New workspace" }, { letter: "B", label: "Skip" }] },
  { id: "D2", question: "Start a new workspace for ACME-14?", options: [{ letter: "A", label: "New workspace" }, { letter: "B", label: "Skip" }] },
], picks, words);

test("card answers approve exactly the decisions answered New workspace", () => {
  const keys = (text: string) => { const a = startApproval(text); return a ? { keys: a.keys, declined: a.declined } : null; };
  assert.deepEqual(keys(card({ D1: "A", D2: "A" })), { keys: ["ACME-12", "ACME-14"], declined: [] });
  assert.deepEqual(keys(card({ D1: "A", D2: "B" })), { keys: ["ACME-12"], declined: ["ACME-14"] });
  assert.deepEqual(keys(card({ D1: "A" })), { keys: ["ACME-12"], declined: ["ACME-14"] }, "a skipped decision is not approved");
  assert.equal(keys(card({ D1: "B", D2: "B" })), null);
  assert.deepEqual(keys(card({ D1: "other", D2: "B" }, { D1: "yes, start it" })), { keys: ["ACME-12"], declined: ["ACME-14"] }, "Something else in their own words");
  // One decision, the older single-answer format; a question without a key approves the work it names.
  assert.deepEqual(keys(briefAnswer("D1", "Start a new workspace for ACME-12?", "A", "New workspace")), { keys: ["ACME-12"], declined: [] });
  assert.deepEqual(keys(briefAnswer("D1", "Start a new workspace for ACME-12?", "B", "Skip")), null);
  assert.deepEqual(keys("Follow-up answer D1 (Which agent should take it?): C — New workspace\nContinue with this choice."), { keys: null, declined: [] });
  assert.equal(keys("Follow-up answer D1 (Which agent should take it?): A — Moss\nContinue with this choice."), null);
});

test("the goal is the work asked for, not the request around it", () => {
  assert.equal(workAsked("Spin up a separate top-level workspace for this: fix the export heading, and keep it broad."), "fix the export heading, and keep it broad.");
  assert.equal(workAsked("Open a separate workspace for this, without a project: name our newsletter"), "name our newsletter");
  for (const same of ["Compare parsers: papaparse or csv-parse", "The rule in the new workspace: don't merge", "Spin up a separate workspace to compare two CSV parsers."]) assert.equal(workAsked(same), same);
});

// Which words start a workspace with no plan to confirm (any-agent-starts-a-workspace). A dry run costs one more call; a
// wrong start costs a workspace and an agent. So only the plain forms count: a start verb whose object is the workspace, or
// work sent to a separate, dedicated or top-level workspace or its own. The PR's review, 2026-12-23: 22 of 30 sentences
// that only mention a new workspace counted as asking for one. Each row: the message, and what the agent said before it.
const PLAIN: [message: string, proposal: string][] = [
  ["Spin up a separate top-level workspace for this: fix the export", ""],
  ["Open a new workspace for the flaky test", ""],
  ["Look into the slow export in a separate workspace", ""],
  ["Can you start a new workspace for that?", ""],
  ["Hand this off to its own workspace", ""],
  ["Start a separate workspace to find out why the export doesn't finish", ""],
  ["please create another workspace for the docs work", ""],
  ["Start a new workspace.", ""],
  ["open a new workspace for this: the header is cut", ""],
  ["Spin up a dedicated workspace for the docs", ""],
  ["create two new workspaces for these", ""],
  ["create workspaces for these", ""],
  ["give this its own workspace", ""],
  ["Move this to a separate workspace please", ""],
  ["move the docs work into a separate workspace, and don't touch the importer", ""],
  ["Thanks. Now start a separate workspace for the flaky test and use the small fixture", ""],
  ["start a workspace for the importer bug", ""],
  ["let's start a fresh workspace for that", ""],
  ["Can you look into the flaky export in a separate workspace?", ""],
  ["Open a separate workspace for this, without a project: compare names", ""],
  ["Start a new workspace for ACME-12, and don't touch the importer", ""],
  ["Spin up a new separate workspace to see whether the row shows", ""],
  ["yes", "Should I start a new workspace for the parser comparison?"],
  ["go ahead", "This needs more room. Want me to do this in a new workspace?"],
  ["yes please", "Do you want me to open a separate workspace for it?"],
  ["do that in a separate workspace", ""],
  ["Now do this in a separate workspace", ""],
  ["ok, do it in its own workspace", ""],
  ["Can you look into that in a separate workspace?", ""],
  ["hand that off to its own workspace", ""],
];
/** Nothing starts, from an ordinary agent or from the Assistant. */
const NOT_ASKED: [message: string, proposal: string][] = [
  ["Fix the pill that overflows in a new workspace", ""],
  ["Tell me why the title is empty in a new workspace", ""],
  ["Check whether the sidebar row shows up in a new workspace", ""],
  ["Explain what happens to the goal in a separate workspace", ""],
  ["Add a test for the empty state in a new workspace", ""],
  ["Make sure the goal is set in a new workspace", ""],
  ["Show me how the card looks in a new workspace", ""],
  ["Fix how Follow-up names agents in their own workspace", ""],
  ["Move the button to its own line, workspace names are cut", ""],
  ["Start a new workspace for this but not yet", ""],
  ["Start a new workspace for this, not now", ""],
  ["Should we open a new workspace for this?", ""],
  ["Do I need a separate workspace for this?", ""],
  ["How do I open a new workspace?", ""],
  ["What if we start a new workspace for it?", ""],
  ["Don't start a new workspace", ""],
  ["Never open a separate workspace without asking", ""],
  ["Can you explain what opening a new workspace does?", ""],
  ["Document how to open a new workspace", ""],
  ["Rename the button to Open a new workspace", ""],
  ["Get the new workspace test passing", ""],
  ["Fix the flicker when I switch to another workspace", ""],
  ["Compare the count to another workspace", ""],
  ["Copy the draft to another workspace", ""],
  ["I want a separate workspace switcher", ""],
  ["Do the refactor in a new workspace, and don't touch the importer", ""],
  ["I need another workspace for the pricing page", ""],
  ["Add a link to a separate workspace", ""],
  ["Users end up in a separate workspace", ""],
  ["Test runs end up in a separate workspace", ""],
  ["Clicking the row opens a separate workspace", ""],
  ["Fix the pill that shows in a separate workspace", ""],
  ["The button says: Open a new workspace", ""],
  ["\"Open a new workspace\" is cut off", ""],
  ["- Open a new workspace\n- the pill overflows", ""],
  ["Run the tests in your own workspace", ""],
  ["Spin up a separate workspace for this. Not yet though", ""],
  ["Spin up a separate workspace for this (not yet)", ""],
  ["Start a separate workspace for this, but first tell me the plan", ""],
  ["Start a separate workspace for this. Actually, never mind", ""],
  ["Open a new workspace for this. Wait, don't start it yet", ""],
  ["Rename separate workspaces in the list", ""],
  ["If it fails, start a separate workspace for it", ""],
  ["Fix the workspace switcher", ""],
  ["the export runs in a separate workspace", ""],
  ["Look into why it's slow in a separate workspace", ""],
  ["Can we start a new workspace for this?", ""],
  ["We could start a separate workspace for this", ""],
  ["I started a separate workspace for this", ""],
  ["Starting a separate workspace fails", ""],
  ["Write a doc on how to start a separate workspace", ""],
  ["Open its own workspace panel", ""],
  ["ok, fix the pill first", "Should I start a new workspace for the parser?"],
  ["yes but not yet", "Should I start a new workspace for this?"],
  ["no", "Should I start a new workspace for this?"],
  ["I saw you do that in a separate workspace", ""],
  ["should we do that in a separate workspace?", ""],
  ["don't do that in a separate workspace", ""],
  ["do that in a separate workspace, but not yet", ""],
  ["Fix that the pill shows in a separate workspace", ""],
  ["Write that it works in a separate workspace", ""],
  ["do that in a separate workspace view", ""],
];
/** The Assistant's own check (invariant 105) has always taken these; an ordinary agent does a dry run. */
const ASSISTANT_ONLY: [message: string, proposal: string][] = [
  ["Create a new workspace button in the header", ""],
  ["Make the new workspace dialog wider", ""],
  ["Open the new workspace dialog and check the labels", ""],
  ["Set up the new workspace form validation", ""],
  ["Create a new workspace view for the phone", ""],
  ["Open the separate workspace and check the card", ""],
  ["Open a new workspace is cut off on phones", ""],
  ["Steps:\n1. Open a new workspace\n2. Click the row", ""],
  ["Do it in my workspace", ""],
  ["Start a new workspace when I'm back", ""],
  ["start a new workspace for this later", ""],
  ["Create a separate workspace header", ""],
  ["Create a new workspace-list view", ""],
  ["Make a new workspace icon", ""],
  ["Make a separate workspace test file", ""],
  ["Create new workspace tests", ""],
  ["Start the workspace", ""],
  ["Create another workspace row in the fixture", ""],
  ["yes", "I fixed the pill in a new workspace. Shall I merge it?"],
  ["yes", "Should I start a new workspace for this? Or shall I merge first?"],
  ["yes", "The new workspace view is ready. Want me to add a test?"],
  ["sure, rename the button", "Want me to rename the new workspace button?"],
];

test("only a plain request starts a workspace without a plan to confirm", () => {
  const agent = (message: string, proposal: string) => !!startAsk([{ message, proposal }]);
  for (const [m, p] of PLAIN) { assert.equal(agent(m, p), true, m); assert.ok(startApproval(m, p), m); }
  for (const [m, p] of NOT_ASKED) { assert.equal(agent(m, p), false, m); assert.equal(startApproval(m, p), null, m); }
  for (const [m, p] of ASSISTANT_ONLY) { assert.equal(agent(m, p), false, m); assert.ok(startApproval(m, p), m); }
});

test("a yes with a condition, or with another answer behind it, starts nothing, in the chat and on a card", () => {
  const ONE = "Should I start a new workspace for ACME-12?", TWO = "ACME-12 and ACME-14 have no workspace yet. Should I start a new workspace for each?";
  const asked = { message: "Start a new workspace for ACME-12", proposal: "" };
  const free = (typed: string) => startApproval(answerMessage({ id: "Q1", title: ONE, options: [] } as never, typed));
  const card = (typed: string) => startApproval(answerMessage({ id: "Q1", title: ONE, options: [{ letter: "A", label: "Later" }] } as never, "other", typed));
  const picked = (label: string) => startApproval(briefAnswer("D1", ONE, "A", label));
  for (const m of ["Yes, but wait for Dana", "yes. Wait for Dana", "yes if the checks pass", "yes, if the checks pass", "sure \u2014 after the release", "yes, only if it's quick", "go ahead with ACME-12 once Dana is back",
    "start it when the checks pass", "sure, later", "yes maybe", "yes?", "go with the old one", "go to the docs first", "go over the open tasks", "all good, leave it", "all set", "ok, use the old one", "yes to the rename, no to the workspace",
    "ok, forget it", "do it here", "do it in here", "yes, in this workspace"]) {
    assert.equal(startApproval(m, ONE), null, m); assert.equal(startAsk([{ message: m, proposal: ONE }]), null, m); assert.equal(card(m), null, m); assert.equal(free(m), null, m);
    assert.equal(startAsk([{ message: m, proposal: "" }, asked]), null, `${m}: no older request stands behind it`);
  }
  for (const label of ["Yes, once the checks pass", "Yes, start it after the release", "Yes, but later"]) assert.equal(picked(label), null, label);
  for (const m of ["yes", "ok", "go!", "go for it", "go build it", "go fix it", "go with it", "go with ACME-12", "go with acme-12", "yes, after all", "yes, and use the small fixture", "yes, tell me when it's done", "yes and let me know when it's done", "yes, no rush",
    "yes. If it fails, tell me", "yes. The bug shows when you scroll", "yes, and leave the scope broad", "yes, start it and archive the old one", "yes, start it, I'll keep working here", "yes, start it. I'll stay here"]) {
    assert.deepEqual(startApproval(m, ONE)?.keys, ["ACME-12"], m); assert.deepEqual(card(m)?.keys, ["ACME-12"], m);
  }
  // Their yes with an instruction is a yes: only a condition on the start itself, or another answer, is none.
  for (const m of ["yes, after that do the docs", "yes please, later we can add tests", "yes, maybe with the newer model", "sure, and once it's up send me the link", "yes, do it before the release", "yes, start it before tomorrow",
    "yes, then merge it once the checks pass", "yes. When it's done, open a draft PR", "yes, once the checks pass, merge it", "yes, once the checks pass merge it", "yes, if it fails, use the small one", "yes, if possible", "yes, if you want", "yes, as soon as you can", "yes, when you have time", "yes. Once it's up, tell me",
    "yes, when tests pass mark it ready", "yes, once tests pass mark it ready", "yes, once CI is green request a review", "yes, if there's a conflict take main's side", "yes, when finished report back", "yes, if anything is unclear ask", "yes, when done ping Dana", "yes. Once the tests are green please merge", "yes. Once the tests are green, please mark it ready",
    "yes, after lunch I'll look at it", "yes, if you think it's right", "yes, if you think it helps", "yes, if you think it's better", "yes, if it makes sense", "yes, when you're ready", "yes, if it helps", "yes, if there's time", "yes, when convenient", "yes, unless you disagree", "yes, unless you see a problem", "yes, when finished", "yes, no to the PR", "yes, use Opus except for ACME-14",
    "yes. After the release we clean up", "yes, before Monday", "yes, and send the report here", "yes, same fixtures as in the old one", "yes, go with the small fixture", "ok, go with the small fixture", "yes, once more", "yes, provided by the other team", "all good, go ahead", "go through with it", "yes, perhaps use the small one", "yes, tomorrow we can look at it together"]) {
    assert.ok(startApproval(m, ONE), m); assert.ok(startAsk([{ message: m, proposal: ONE }]), m); assert.ok(card(m), m);
  }
  for (const m of ["yes, once the checks pass, start it", "yes. If the checks pass", "yes, when I'm back", "yes, once CI is green", "yes, once Dana's back", "yes, after the review, thanks", "yes, once you're done here", "yes, after you finish this", "yes, once the checks pass, and use the small fixture", "yes, but not until Dana is back", "yes, after the release", "yes, as soon as Dana is back", "yes, unless the checks fail", "yes, tomorrow please", "yes, but not today", "yes, maybe", "yes, continue here", "yes, but no new workspace", "yes, use the old one", "yes, without a new workspace", "start it tomorrow"]) {
    assert.equal(startApproval(m, ONE), null, m); assert.equal(startAsk([{ message: m, proposal: ONE }]), null, m); assert.equal(card(m), null, m); assert.equal(free(m), null, m);
  }
  assert.ok(startApproval("yes, and continue here with the review", ONE));
  for (const label of ["Yes, before the release", "Yes, and once it's up send the link", "Yes, maybe with the newer model"]) assert.deepEqual(picked(label)?.keys, ["ACME-12"], label);
  for (const label of ["Yes, start it today", "New workspace, don't continue here"]) assert.deepEqual(picked(label)?.keys, ["ACME-12"], label);
  // The issue behind "but" or "except" is the one that isn't meant.
  for (const m of ["all but ACME-14", "both, except for ACME-14"]) assert.equal(startApproval(m, TWO), null, m);
  assert.equal(startApproval("all but #14", "Should I start a new workspace for each of acme/app#12 and acme/app#14?"), null);
  assert.deepEqual(startApproval("sure, but not ACME-14", TWO)?.keys, ["ACME-12"]);
});

test("typed on a question: a request with a condition waits, and an instruction about here or a new workspace by name doesn't stop it", () => {
  const starts = (title: string, typed: string, other = false) => !!startAsk([{ message: answerMessage({ id: "Q1", title, options: other ? [{ letter: "A", label: "Later" }] : [] } as never, other ? "other" : typed, other ? typed : undefined), proposal: "" }]);
  const ONE = "Should I start a new workspace for ACME-12?", NEXT = "What next for ACME-12?";
  for (const m of ["yes, start a new workspace for ACME-12 once the checks pass", "start a new workspace for ACME-12, after the release", "Start a new workspace for ACME-12 tomorrow", "start a new workspace for ACME-12 once the checks pass, and use the small fixture", "start a new workspace for ACME-12 unless Dana objects", "start a new workspace for ACME-12 once I say so", "start a new workspace for ACME-12 only if Dana agrees", "start a new workspace for ACME-12 as long as CI is green", "start a new workspace for ACME-12 whenever you are done here", "start a new workspace for ACME-12 in case the build fails", "start a new workspace for ACME-12 when you have time", "go ahead with ACME-12 in a new workspace once the checks pass", "go ahead with ACME-12 in a new workspace when I'm back", "go ahead with ACME-12 in a new workspace tomorrow", "start a new workspace for ACME-12, first wait for Dana", "start a new workspace for ACME-12 and let it begin once CI is green", "start a new workspace for ACME-12; maybe", "start a new workspace for ACME-12 and not before Monday", "start a new workspace for ACME-12 and not today", "open a new workspace for it once the checks pass", "yes, start a new workspace for it if CI is green", "start a new workspace for ACME-12 on Monday", "start a new workspace for ACME-12 pending the review"]) for (const q of [ONE, NEXT]) assert.equal(starts(q, m), false, m);
  for (const m of ["yes, start a new workspace for ACME-12", "start a new workspace for ACME-12 before the release", "start a new workspace for ACME-12 and send me the link once it's up", "start a new workspace for ACME-12, and once the checks pass merge it", "start a new workspace for ACME-12, then merge it once the checks pass", "go ahead with ACME-12 in a new workspace"]) for (const q of [ONE, NEXT]) assert.equal(starts(q, m), true, `${q} ${m}`);
  for (const other of [false, true]) {
    for (const m of ["yes, and continue here with the review", "yes, and send it here", "yes, and keep the old workspace", "yes, and use the same branch", "yes, and keep working here on the review", "yes, I'll stay here with the review", "yes, use the small fixture"]) assert.equal(starts(ONE, m, other), true, m);
    for (const m of ["yes, continue here", "yes, but do it here", "yes, in this workspace", "no new workspace", "do it here", "yes, and here", "yes, and in this workspace", "yes, and no new workspace", "yes, do it here with the small fixture", "yes, do it here using the small fixture", "yes, do it here on the same branch", "yes, here with the small fixture", "yes, and do it in this workspace with the small fixture", "yes, do it here with what's there", "sure, but I don't want a new workspace", "yes, but I don't need a new workspace", "ok, but we don't need a new one", "yes, I don't want to wait", "yes, but I don't need a new workspace right now", "yes, but I don't need a new workspace for ACME-12", "yes, but we don't want a new workspace at all", "yes, do it here so I can watch", "yes, do it here since it's small", "yes, do it here today", "yes, do it in this chat with the small fixture"]) { assert.equal(starts(ONE, m, other), false, m); assert.equal(startApproval(m, ONE), null, m); }
  }
  assert.equal(starts(NEXT, "yes"), false, "a bare yes to something else");
  // Without options any word that refuses something makes it a card too; elsewhere it is an instruction.
  for (const m of ["yes, but I don't want the old workspace touched", "yes, but I don't need a second one for the docs", "yes, no rush", "yes, but not with Opus", "yes, use Sonnet instead", "yes, I'd rather have the small fixture", "yes, but never touch the importer", "start a new workspace for ACME-12 without the docs"]) assert.equal(starts(ONE, m), false, m);
  for (const m of ["yes, but I don't want the old workspace touched", "yes, but I don't need a second one for the docs", "yes, no rush", "yes, use Sonnet instead"]) assert.deepEqual([starts(ONE, m, true), !!startApproval(m, ONE)], [true, true], m);
  // Without options a yes waits for whatever may be a condition; under Something else and in the chat it is read as before.
  for (const m of ["yes unless Dana objects", "yes, only if Dana agrees", "yes as long as CI is green", "yes on Monday", "do it unless Dana objects", "yes, send me the plan and start it once I say so", "yes, when you can", "yes. If it fails, tell me"]) assert.deepEqual([starts(ONE, m), starts(ONE, m, true), !!startApproval(m, ONE)], [false, true, true], m);
  for (const m of ["yes", "yes please", "yes, start it", "yes, use the small fixture", "yes, before the release", "yes, and send me the link once it's up", "yes, then merge it once the checks pass", "yes, let me know when it's done"]) assert.equal(starts(ONE, m), true, m);
});

test("the apostrophe of a phone or an editor is one, and quotes around words stay quotes", () => {
  const ONE = "Should I start a new workspace for ACME-12?";
  for (const sign of SIGNS) {
    assert.equal(plainApostrophes(`don${sign}t, #12${sign}s, I${sign}ll`), "don't, #12's, I'll");
    for (const m of [`yes, and don${sign}t start it yet`, `ok but don${sign}t start yet`]) assert.equal(startApproval(m, ONE), null, m);
    assert.ok(startApproval(`yes, it${sign}s fine`, ONE));
  }
  for (const text of ["\u2018merge it\u2019", "say \u2018yes\u2019 or \u2018no\u2019", "run `build` now", "the users\u2019 list"]) assert.equal(plainApostrophes(text), text);
});

test("a request put off in the same message takes back an earlier one too", () => {
  const asked = { message: "Start a new workspace for the parser", proposal: "" };
  assert.equal(startAsk([{ message: "Start a separate workspace for this but not yet", proposal: "" }, asked]), null);
  assert.equal(startAsk([{ message: "Fix the pill that overflows in a new workspace", proposal: "" }, asked])?.index, 1, "a later detail leaves it");
});

test("a card answer starts a workspace only through the decision that is about one", () => {
  const pick = (question: string, label: string) => briefAnswer("D1", question, "A", label);
  const asks = (...parts: string[]) => !!startAsk([{ message: parts.join(ENVELOPE_SEPARATOR), proposal: "" }]);
  const tests = pick("Start the export tests?", "Yes"), yes = pick("Start a new workspace for the parser?", "Yes"), skip = pick("Start a new workspace for the parser?", "Skip");
  assert.equal(asks(yes), true);
  assert.equal(asks(pick("Where should the parser work go?", "New workspace")), true);
  assert.equal(asks(tests, yes), true, "two picks in one message");
  assert.equal(asks(skip), false);
  assert.equal(asks(tests), false);
  assert.equal(asks(skip, tests), false, "the workspace was skipped; the yes is about the tests");
  assert.equal(asks(tests, "The export agent says: the workspace list is slow"), false, "a report after the answer");
});
