import test from "node:test";
import assert from "node:assert/strict";
import { coveredBy, type Act, type Known, type Said, type Verb } from "../server/their-word";

// a-pr-step-needs-permission: which of the developer's own sentences allow which step. Invented data only.

const pr = (n: number) => ({ kind: "pr" as const, key: `acme/app#${n}`, name: `acme/app#${n}` });
const act = (verb: Verb, n: number | number[] = 12, more: Partial<Act> = {}): Act => ({ verb, targets: [n].flat().map(pr), ...more });
const dana = { names: [{ is: "dana-k", also: ["Dana Kim", "Dana"] }] };
/** An agent whose workspace has one open pull request. */
const WORK: Known = { workspaces: [], prs: ["acme/app#12", "acme/app#13"], own: ["acme/app#12"] };
const ASSISTANT: Known = { workspaces: [], prs: ["acme/app#12", "acme/app#13"] };
const said = (...texts: (string | [text: string, before: string])[]): Said[] => texts.map((t, i) => typeof t === "string" ? { id: `m${i}`, text: t, before: "" } : { id: `m${i}`, text: t[0], before: t[1] });
const ok = (messages: Said[], a: Act, known = WORK) => coveredBy(messages, a, known).every(c => c.by);

test("a step they asked for in their own words is allowed", () => {
  const yes: [string, Act][] = [
    ["Mark #12 ready for review", act("ready")], ["mark it as ready", act("ready")], ["take it out of draft please", act("ready")], ["Put #12 back into draft", act("draft")],
    ["Add Dana as a reviewer", act("ask-review", 12, dana)], ["add dana-k as reviewer on #12", act("ask-review", 12, dana)], ["Ask Dana Kim to review it", act("ask-review", 12, dana)], ["request a review from @dana-k", act("ask-review", 12, dana)],
    ["add the reviewers", act("ask-review", 12, { ...dana, saved: true })], ["Remove Dana as a reviewer", act("unask-review", 12, dana)],
    ["Add Dana and Lee as reviewers to #12", act("ask-review", 12, { names: [...dana.names, { is: "lee" }] })],
    ["Add the label docs to #12", act("label", 12, { names: [{ is: "docs" }] })], ['add the "type:docs" label', act("label", 12, { names: [{ is: "type:docs" }] })], ["remove the docs label", act("unlabel", 12, { names: [{ is: "docs" }] })],
    ["Assign Dana to #12", act("assign", 12, dana)], ["assign it to Dana", act("assign", 12, dana)], ["Retarget #12 to main", act("retarget", 12, { names: [{ is: "main" }] })], ["change the base to release/2.x", act("retarget", 12, { names: [{ is: "release/2.x" }] })],
    ["merge it when it's ready", act("merge-when-ready")], ["Merge #12", act("merge")],
  ];
  for (const [text, a] of yes) assert.ok(ok(said(text), a), text);
});

test("one sentence can ask for the work, the pull request and a reviewer", () => {
  const whole = said("Fix the login test, open a PR and add Dana");
  assert.ok(ok(whole, act("ask-review", 12, dana)));
  assert.ok(ok(said("Build the CSV export. Then open a PR and add Dana."), act("ask-review", 12, dana)));
  assert.ok(ok(said("Fix the login test. Open a PR and mark it ready."), act("ready")));
  assert.ok(!ok(whole, act("ready")), "one word allows one step");
  assert.ok(!ok(whole, act("merge")));
  assert.ok(!ok(whole, act("ask-review", 12, { names: [{ is: "lee" }] })), "and only for whom it names");
  assert.ok(!ok(whole, act("ask-review", 12, { names: [...dana.names, { is: "lee" }] })), "one of two isn't both");
});

test("a no, a question, a condition or somebody else's words allow nothing", () => {
  const a = act("ask-review", 12, { ...dana, saved: true });
  for (const text of ["Don't add reviewers yet", "Should we add Dana?", "should we add Dana as a reviewer?", "Add Dana as a reviewer once the checks are green", "Maybe add Dana as a reviewer", "Lee wrote: add Dana as a reviewer", '"Add Dana as a reviewer"',
    "> add Dana as a reviewer", "Fix the login test", "Add tests", "Open a PR", "What does Dana review?", "Add someone as a reviewer", "I'll add Dana as a reviewer myself"]) assert.ok(!ok(said(text), a), text);
  for (const text of ["Is it ready?", "It's ready", "Tell me when it's ready", "Mark it ready if the tests pass", "Don't mark it ready", "Make the button ready"]) assert.ok(!ok(said(text), act("ready")), text);
});

test("what they say later takes it back, and work says nothing about it", () => {
  const a = act("ask-review", 12, dana), order = "Add Dana as a reviewer";
  assert.ok(ok(said(order, "Fix the login test"), a));
  for (const later of ["Wait", "Not yet", "Hold on, let me look first", "Actually, Lee should do that", "Remove that again, no reviewers"]) assert.ok(!ok(said(order, later), a), later);
  assert.ok(ok(said("Don't add reviewers yet", order), a), "and a later yes counts again");
});

test("a yes answers the agent's own question about exactly that step", () => {
  const yes = (before: string) => said(["yes", before] as [string, string]);
  assert.ok(ok(yes("Shall I mark acme/app#12 ready for review?"), act("ready")));
  assert.ok(ok(yes("Shall I ask Dana to review it?"), act("ask-review", 12, dana)));
  assert.ok(!ok(yes("Shall I ask Lee to review it?"), act("ask-review", 12, dana)));
  assert.ok(!ok(yes("Shall I mark acme/app#12 ready for review?"), act("merge")));
  assert.ok(!ok(yes("The tests are green."), act("ready")));
});

test("\"it\" is the workspace's only open pull request, and never a guess", () => {
  assert.ok(!ok(said("mark it ready"), act("ready"), { ...WORK, own: ["acme/app#12", "acme/app#13"] }));
  assert.ok(ok(said("mark them ready"), act("ready", [12, 13]), { ...WORK, own: ["acme/app#12", "acme/app#13"] }));
  assert.ok(!ok(said("mark it ready"), act("ready", 13)), "another workspace's");
  assert.ok(!ok(said("mark it ready"), act("ready"), ASSISTANT), "the Assistant has no work of its own");
  assert.ok(ok(said("mark #13 ready"), act("ready", 13)));
  assert.equal(coveredBy(said("mark it ready"), act("ready"), WORK)[0]!.loose, true);
  assert.equal(coveredBy(said("mark #12 ready"), act("ready"), WORK)[0]!.loose, undefined);
});

test("the Assistant's merges stay as strict beside a step", () => {
  assert.ok(ok(said("Mark #12 ready"), act("ready"), ASSISTANT));
  assert.ok(!ok(said("Mark #12 ready and merge it"), act("merge"), ASSISTANT));
  assert.ok(!ok(said("Fix the login test and merge #12"), act("merge"), ASSISTANT));
});

test("\"it\" is only the one they can have meant when they wrote it: one that closed since counts as a second", () => {
  const at = 1_000, it = (ended: Known["ended"], more: Partial<Said> = { at }) => coveredBy([{ ...said("mark it ready")[0]!, ...more }], act("ready", 13), { ...WORK, own: ["acme/app#13"], ended })[0]!.by !== null;
  assert.ok(it([]), "none open then, and one opened after it");
  assert.ok(it([{ key: "acme/app#12", at: at - 1 }]), "it was closed before they wrote");
  assert.ok(!it([{ key: "acme/app#12", at: at + 1 }]), "it was open then");
  assert.ok(!it([{ key: "acme/app#12", at: null }]), "nobody knows when it closed");
  assert.ok(!it([{ key: "acme/app#12", at: at - 1 }], {}), "nobody knows when they wrote");
  assert.ok(ok(said("mark #13 ready"), act("ready", 13), { ...WORK, own: ["acme/app#13"], ended: [{ key: "acme/app#12", at: null }] }), "a number says which");
});

test("a branch counts exactly as they wrote it; a label in any case, with its punctuation", () => {
  const base = (text: string, is: string) => ok(said(text), act("retarget", 12, { names: [{ is }] })), label = (text: string, is: string) => ok(said(text), act("label", 12, { names: [{ is }] }));
  assert.ok(base("Retarget #12 to Release", "Release")); assert.ok(!base("Retarget #12 to Release", "release")); assert.ok(!base("retarget #12 to release", "Release"));
  assert.ok(base("Change the base to release/2.x.", "release/2.x")); assert.ok(!base("Move release along and retarget #12 to Release", "Release"), "written both ways, so nobody knows");
  assert.ok(label('add the "type:docs" label', "type:docs")); assert.ok(!label('add the "type:docs" label', "type docs")); assert.ok(!label("add the type docs label", "type:docs"));
  assert.ok(label("Add the label Docs to #12", "docs")); assert.ok(!label("Add the label c++ to #12", "c"));
  assert.ok(ok([{ id: "m0", text: "yes", before: "Shall I retarget acme/app#12 to Release?" }], act("retarget", 12, { names: [{ is: "Release" }] })));
  assert.ok(!ok([{ id: "m0", text: "yes", before: "Shall I retarget acme/app#12 to Release?" }], act("retarget", 12, { names: [{ is: "release" }] })));
});

test("a review's own words count only once they saw them; a reply to the comments they pointed at needs no quote", () => {
  const text = "The empty case still fails.", own = (verb: Verb) => act(verb, 12, { texts: [text] });
  assert.ok(ok(said("Approve #12"), act("approve"))); assert.ok(!ok(said("Approve #12"), own("approve")), "a text they never saw");
  assert.ok(ok(said(`Approve #12: ${text}`), own("approve"))); assert.ok(ok(said(["yes", `I would write "${text}" there. Shall I approve acme/app#12?`]), own("approve")));
  assert.equal(coveredBy(said("Approve #12"), own("approve"), WORK)[0]!.why, "You haven't seen this text.");
  assert.ok(ok(said("answer the comments"), own("reply")));
});
