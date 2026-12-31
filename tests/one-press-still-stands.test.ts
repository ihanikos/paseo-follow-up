import test from "node:test";
import assert from "node:assert/strict";
import { briefAnswer } from "../shared/brief";
import { imageLine } from "../shared/images";
import { ASSISTANT_KEY } from "../shared/model";
import { startApproval } from "../shared/overseer";
import { heldFixture } from "./support/held-plans";

// a-press-is-remembered: the developer's press on a card that offers a start counts for its issue until a start used it.
// Whether they took it back since is the Assistant's to read, never the code's to guess. Invented data only.

type F = Awaited<ReturnType<typeof heldFixture>>;
const START = [{ label: "New workspace" }, { label: "Skip" }];
const card = async (f: F, question: string, options: { label: string }[], choice = "A", words?: string) => { const id = await f.card(question, options); await f.press(id, choice, words); await f.settle(); return id; };
const press = (f: F, key = "ACME-12", words?: string) => card(f, `Start a new workspace for ${key}?`, START, "A", words);
const dry = (f: F, ...keys: string[]) => f.plan({ linear_keys: keys, project: "acme/app" });
const noted = async (f: F, args: Record<string, unknown> = { linear_keys: ["ACME-12"] }, note = "use the small fixture") => {
  const p = await f.plan({ project: "acme/app", ...args }), plan = (p.askPlanId ?? p.planId)!;
  const id = await f.card("One is free", [{ label: "Yes", approves: [plan] }, { label: "Skip" }]); await f.press(id, "A", note); await f.settle();
  return { id, plan };
};

// ---------- which issue a pick approves ----------

test("a pick whose label names an issue approves that one only, now and later", async t => {
  const f = await heldFixture(t);
  await card(f, "Which one should I start, ACME-12 or ACME-14?", [{ label: "New workspace for ACME-12" }, { label: "New workspace for ACME-14" }]);
  for (const when of ["the newest message", "later"]) {
    assert.ok((await dry(f, "ACME-12")).planId, when);
    assert.equal((await dry(f, "ACME-14")).planId, null, when);
    f.typed("what's next?");
  }
});

test("a pick that names no issue, on a question about several, approves none of them", async t => {
  const f = await heldFixture(t);
  await card(f, "Start a new workspace for ACME-12 or ACME-14?", START);
  for (const when of ["the newest message", "later"]) {
    for (const key of ["ACME-12", "ACME-14", "ACME-20"]) { const d = await dry(f, key); assert.equal(d.planId, null, `${key}, ${when}`); assert.ok(d.askPlanId); }
    f.typed("what's next?");
  }
});

// ---------- whatever they wrote since ----------

for (const words of ["what else is waiting on me?", "ACME-12 can wait", "not now", "לא, עזוב", "👍"]) test(`a press still counts after: ${words}`, async t => {
  const f = await heldFixture(t); await press(f); f.typed(words); f.typed("what's next?"); await f.restart();
  await f.confirm((await dry(f, "ACME-12")).planId!); await f.settle();
  assert.equal(f.made.length, 1);
  assert.equal((await dry(f, "ACME-12")).planId, null, "one start");
  // And a plan they approved with a note: the Assistant read the note.
  const g = await heldFixture(t), { plan } = await noted(g); g.typed(words);
  await g.confirm(plan); await g.settle();
  assert.equal(g.made.length, 1);
});

test("the new agent gets what they typed beside the pick", async t => {
  const f = await heldFixture(t); await press(f, "ACME-12", "use the small fixture");
  const said = async (f: F) => (await dry(f, "ACME-12") as unknown as { plan: { firstMessage: string } }).plan.firstMessage;
  assert.match(await said(f), /use the small fixture/);
  // A note that is only a picture is no words, and the picture doesn't go along.
  const g = await heldFixture(t); await press(g, "ACME-12", imageLine("note", 1));
  assert.doesNotMatch(await said(g), /attached image/);
});

test("Skip, or a pick on a question about something else, approves nothing", async t => {
  for (const [question, choice] of [["Start a new workspace for ACME-12?", "B"], ["Should the new ACME-12 workspace use the small fixture?", "A"], ["Archive the old ACME-12 workspace?", "A"], ["Which database should ACME-12 use?", "A"]] as const) {
    const f = await heldFixture(t); await card(f, question, [{ label: "Yes" }, { label: "No" }], choice);
    const d = await dry(f, "ACME-12"); assert.equal(d.planId, null, question); assert.ok(d.askPlanId, "it can go on a card");
  }
});

test("work without an issue: a press counts while it is their newest message, for one start", async t => {
  const plan = (f: F) => f.plan({ task: "Clean up the docs folder.", title: "Docs cleanup", project: "acme/app" });
  const f = await heldFixture(t); await card(f, "Put the docs cleanup in a workspace?", [{ label: "Yes, start it" }, { label: "Skip" }]);
  const p = await plan(f); assert.ok(p.planId, p.blockers.join(" "));
  f.typed("what's next?");
  assert.equal((await plan(f)).planId, null);
});

// ---------- an answer from before the update, the notice, and what it reads ----------

test("an answer recorded before the plugin kept track of use never counts", async t => {
  const f = await heldFixture(t);
  await press(f); await f.confirm((await dry(f, "ACME-12")).planId!); await f.settle();
  await f.parts.store.mutateWorkspace(ASSISTANT_KEY, w => { for (const q of w.questions) delete q.used; });
  for (const when of ["the newest message", "later"]) {
    const d = await dry(f, "ACME-12");
    assert.equal(d.planId, null, when); assert.ok(d.askPlanId);
    f.typed("what's next?");
  }
  assert.equal(f.made.length, 1);
});

test("after a start that failed the notice says whether the press still counts", async t => {
  for (const [question, counts] of [["Start a new workspace for ACME-12?", true], ["Put the docs cleanup in a workspace?", false]] as const) {
    const f = await heldFixture(t);
    await card(f, question, [{ label: "Yes, start it" }, { label: "Skip" }]);
    const plan = () => counts ? dry(f, "ACME-12") : f.plan({ task: "Clean up the docs folder.", title: "Docs cleanup", project: "acme/app" });
    const p = await plan();
    f.world.creating = () => { f.typed("what's next?"); throw new Error("no room"); };
    await f.confirm(p.planId!); await f.settle(); f.world.creating = null;
    assert.equal(f.noticed.length, 1);
    assert.equal(/counts for it again/.test(f.noticed[0]!), counts, f.noticed[0]);
    assert.equal(!!(await plan()).planId, counts);
  }
});

test("a call reads the developer's messages once, and its claim once more", async t => {
  const f = await heldFixture(t);
  await press(f); f.typed("what's next?");
  f.reads.length = 0;
  const d = await dry(f, "ACME-12");
  assert.deepEqual(f.reads, [...new Set(f.reads)], "a dry run"); assert.ok(f.reads.length);
  f.reads.length = 0;
  await f.confirm(d.planId!);
  assert.ok(f.reads.length && f.reads.every(n => f.reads.filter(m => m === n).length <= 2), `a confirm: ${f.reads}`);
  // The next call reads again.
  await f.settle(); f.reads.length = 0; await dry(f, "ACME-12"); assert.ok(f.reads.length);
});

test("a plan approved with a note whose start fails still comes back on a card", async t => {
  const f = await heldFixture(t), { plan } = await noted(f);
  const d = (f.parts.dispatch as unknown as { d: Record<string, unknown> }).d, was = d.claim; d.claim = async () => { d.claim = was; throw new Error("no room"); };
  await assert.rejects(f.confirm(plan), /no room/); await f.settle();
  assert.equal(f.made.length, 0); assert.equal((await f.questions()).filter(q => !q.answer && !q.closed).length, 1);
});

// ---------- which questions ask for a start ----------

const YES_WORDS = ["Yes", "Start it", "Yes, start it", "Go ahead"];
const approves = (question: string, label: string) => { const a = startApproval(briefAnswer("D1", question, "A", label)); return !a ? "nothing" : a.keys?.join("+") ?? "any"; };
test("which questions ask for a start: every way of saying yes to them counts", () => {
  for (const q of ["Start ACME-12?", "Start ACME-12 now?", "Start work on ACME-12?", "Start working on ACME-12?", "Should I start ACME-12?", "Want me to start ACME-12?", "Can I start ACME-12?", "Do you want me to start ACME-12?", "OK to start ACME-12?", "Start a workspace for ACME-12?", "Nobody owns ACME-12. Want me to start a workspace for it?", "ACME-12 is next. Start it now?", "ACME-12 (the footer link) has no workspace. Start it?",
    "New worktree for ACME-12?", "A new workspace for ACME-12?", "Put ACME-12 in a workspace?", "Put ACME-12 in a new workspace?", "Fix ACME-12 in a new workspace?", "Handle ACME-12 in a new workspace?", "Work on ACME-12 in a new workspace?", "Move ACME-12 to a new workspace?", "Do you want a new workspace for ACME-12?", "Give ACME-12 its own workspace?", "Does ACME-12 get a new workspace?"])
    for (const label of YES_WORDS) assert.equal(approves(q, label), "ACME-12", `${q} ${label}`);
  for (const q of ["Start a new workspace?", "Should this get its own workspace?", "Do the docs cleanup in a new workspace?", "Start the parser rewrite in a new workspace?"])
    for (const label of YES_WORDS) assert.equal(approves(q, label), "any", `${q} ${label}`);
});
test("a question that is about something else, or doesn't say so plainly, goes on a card", () => {
  for (const q of ["Should the export open in a new workspace? It is about ACME-12.", "Archive the old ACME-12 workspace?", "Start the slow tests for ACME-12?", "Start ACME-12 but not ACME-14?", "ACME-12 is ready to start. OK?", "ACME-12 has no workspace yet. Open one?", "Start the importer fix (ACME-12)?"])
    for (const label of YES_WORDS) assert.equal(approves(q, label), "nothing", `${q} ${label}`);
});

// ---------- what a label says ----------

test("a label that says what else the workspace is for doesn't take the question's issue", async t => {
  const f = await heldFixture(t);
  await card(f, "ACME-12 is merged. What next?", [{ label: "New workspace for the docs cleanup" }, { label: "Nothing" }]);
  for (const when of ["the newest message", "later"]) { assert.equal((await dry(f, "ACME-12")).planId, null, when); f.typed("what's next?"); }
  const g = await heldFixture(t); await card(g, "ACME-12 is next.", [{ label: "New workspace for it" }, { label: "Nothing" }]); assert.ok((await dry(g, "ACME-12")).planId);
});
test("a pick for other work doesn't approve the question's issue", async t => {
  for (const [question, label] of [["Who takes ACME-12?", "New workspace for the importer work"], ["Who should fix the footer link (ACME-12)?", "New workspace for the footer link"]] as const) {
    const f = await heldFixture(t); await card(f, question, [{ label }, { label: "Skip" }]);
    const d = await dry(f, "ACME-12"); assert.equal(d.planId, null); assert.ok(d.askPlanId, "it can go on a card");
  }
});
test("an issue that a label says no to isn't approved by it", async t => {
  const f = await heldFixture(t);
  await card(f, "Which one?", [{ label: "New workspace for ACME-14, not ACME-12" }, { label: "Skip" }]);
  for (const when of ["the newest message", "later"]) {
    assert.ok((await dry(f, "ACME-14")).planId, when); assert.equal((await dry(f, "ACME-12")).planId, null, when);
    f.typed("what's next?");
  }
});
