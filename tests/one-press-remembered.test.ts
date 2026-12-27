import test from "node:test";
import assert from "node:assert/strict";
import { agentActor } from "../shared/actor";
import { heldFixture } from "./support/held-plans";

// a-press-is-remembered: a press on a card that holds no plan (an older one) counts until it is used or taken back, not
// only while it is the newest message. Invented data only.

const START = [{ label: "New workspace" }, { label: "Skip" }];
type F = Awaited<ReturnType<typeof heldFixture>>;
const press = async (f: F, key: string, choice = "A", words?: string) => { const id = await f.card(`Start a new workspace for ${key}?`, START); await f.press(id, choice, words); await f.settle(); return id; };
const dry = (f: F, ...keys: string[]) => f.plan({ linear_keys: keys, project: "acme/app" });

test("another message after the press doesn't undo it, and it starts one time", async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12", "A", "use the small fixture");
  f.typed("what else is waiting on me today?"); f.typed("ok, thanks");
  const plan = await dry(f, "ACME-12");
  assert.ok(plan.planId, plan.blockers.join(" "));
  await f.confirm(plan.planId); await f.settle();
  assert.equal(f.made.length, 1);
  assert.match(f.made[0]!.prompt, /use the small fixture/, "the note on the press");
  assert.equal(/waiting on me|thanks/.test(f.made[0]!.prompt), false, "never what they said since");
  assert.equal((await dry(f, "ACME-12")).planId, null, "used");
});

test("a press used while it was the newest message is used later too", async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12");
  await f.confirm((await dry(f, "ACME-12")).planId!); await f.settle();
  f.typed("how is the footer doing?");
  assert.equal((await dry(f, "ACME-12")).planId, null);
  await f.restart();
  assert.equal((await dry(f, "ACME-12")).planId, null, "after a restart too");
});

for (const words of ["not now", "never mind", "hold off on that", "don't start ACME-12 after all"]) test(`taken back: ${words}`, async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12");
  f.typed(words); f.typed("what's next?");
  const plan = await dry(f, "ACME-12");
  assert.equal(plan.planId, null);
  assert.ok(plan.askPlanId, "a card with the plan is the way to ask again");
});

test("Skip on a later card takes it back; Skip on another issue's doesn't", async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12"); await press(f, "ACME-14");
  await press(f, "ACME-12", "B"); f.typed("what's next?");
  assert.equal((await dry(f, "ACME-12")).planId, null);
  assert.ok((await dry(f, "ACME-14")).planId);
});

test("only the issue on the card, only the developer's press, and never one that held a plan", async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12"); f.typed("what's next?");
  assert.equal((await dry(f, "ACME-14")).planId, null);
  assert.equal((await dry(f, "ACME-12", "ACME-14")).planId, null, "one of two isn't both");
  const by = await f.card("Start a new workspace for ACME-20?", START);
  await f.press(by, "A", undefined, agentActor("release-agent", "Release captain")); await f.settle(); f.typed("what's next?");
  assert.equal((await dry(f, "ACME-20")).planId, null);
  const held = await dry(f, "ACME-30");
  const id = await f.card("Start a new workspace for ACME-30 and ACME-31?", [{ label: "Yes", approves: [held.askPlanId!] }, { label: "Skip" }]);
  await f.press(id); await f.settle(); f.typed("what's next?");
  assert.equal((await dry(f, "ACME-31")).planId, null);
});

/** A card that names no issue, and the pick of its first option. */
const pickWork = async (f: F) => { const id = await f.card("Put the docs cleanup in a workspace?", [{ label: "Yes, start it" }, { label: "Skip" }]); await f.press(id); await f.settle(); return id; };
const work = (f: F) => f.plan({ task: "Clean up the docs folder.", title: "Docs cleanup", project: "acme/app" });

test("a pick that names no issue never approves an issue later, whatever was said in between", async t => {
  const f = await heldFixture(t);
  await pickWork(f);
  for (let i = 0; i < 10; i++) f.typed(`what else is new, part ${i}?`);
  const plan = await dry(f, "ACME-9");
  assert.equal(plan.planId, null);
  assert.ok(plan.askPlanId, "one press on a card with the plan starts it");
  assert.equal((await dry(f, "ACME-9", "ACME-14")).planId, null);
  assert.equal(f.made.length, 0);
});

test("a pick that names no issue stands for one start without an issue", async t => {
  const f = await heldFixture(t);
  await pickWork(f); f.typed("what's next?");
  const plan = await work(f);
  assert.ok(plan.planId, plan.blockers.join(" "));
  await f.confirm(plan.planId); await f.settle();
  assert.equal(f.made.length, 1);
  assert.equal((await work(f)).planId, null, "used");
});

test("while it is the newest message such a pick approves an issue as before, and is used up by it", async t => {
  const f = await heldFixture(t);
  await pickWork(f);
  const plan = await dry(f, "ACME-12");
  assert.ok(plan.planId, plan.blockers.join(" "));
  await f.confirm(plan.planId); await f.settle();
  f.typed("what's next?");
  assert.equal((await work(f)).planId, null, "one start");
});

test("planned while it was the newest message, confirmed after they said something else: refused", async t => {
  const f = await heldFixture(t);
  await pickWork(f);
  const plan = await dry(f, "ACME-12");
  f.typed("what else is waiting?");
  await assert.rejects(f.confirm(plan.planId!));
  assert.equal(f.made.length, 0);
});

test("an issue's own press behind such a pick still counts", async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12"); await pickWork(f); f.typed("what's next?");
  assert.ok((await dry(f, "ACME-12")).planId);
});

test("a plan approved with a note is refused once the developer took it back", async t => {
  const f = await heldFixture(t);
  const plan = await dry(f, "ACME-12");
  const id = await f.card("ACME-12 is free", [{ label: "Yes", approves: [plan.askPlanId!] }, { label: "Skip" }]);
  await f.press(id, "A", "use the small fixture"); await f.settle();
  f.typed("not now"); f.typed("what's next?");
  await assert.rejects(f.confirm(plan.askPlanId!), /took this back/);
  assert.equal(f.made.length, 0);
});
