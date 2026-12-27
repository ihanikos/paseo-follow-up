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

test("a pick that names no issue counts only while it is their newest message, for any start", async t => {
  const f = await heldFixture(t);
  await pickWork(f);
  assert.ok((await work(f)).planId, "still the newest");
  f.typed("what's next?");
  const plan = await work(f);
  assert.equal(plan.planId, null);
  assert.ok(plan.askPlanId, "one press on a card with the plan starts it");
  assert.equal((await f.plan({ task: "Rebuild the billing importer.", title: "Billing importer", project: "acme/app" })).planId, null);
});

test("while it is the newest message it stands for one start without an issue", async t => {
  const f = await heldFixture(t);
  await pickWork(f);
  await f.confirm((await work(f)).planId!); await f.settle();
  assert.equal(f.made.length, 1);
  const again = await work(f);
  assert.equal(again.planId, null, "used");
  assert.match(again.blockers.join(" "), /counts for one start/);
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

// ---------- the press is used up before the start, whichever way it starts (findings 4 and 5) ----------

test("two confirms at once on one press start one workspace, and the other says why", async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12"); f.typed("what's next?");
  const [a, b] = [await dry(f, "ACME-12"), await f.plan({ linear_keys: ["ACME-12"], project: "acme/app", title: "Another name" })];
  const both = await Promise.allSettled([f.confirm(a.planId!), f.confirm(b.planId!)]); await f.settle();
  assert.equal(f.made.length, 1);
  assert.match(String((both.find(r => r.status === "rejected") as PromiseRejectedResult).reason), /is starting already|counts for one start/);
});

test("while the press is the newest message it starts one workspace too", async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12");
  const [a, b] = [await dry(f, "ACME-12"), await f.plan({ linear_keys: ["ACME-12"], project: "acme/app", title: "Another name" })];
  await Promise.allSettled([f.confirm(a.planId!), f.confirm(b.planId!)]); await f.settle();
  assert.equal(f.made.length, 1);
  assert.equal((await dry(f, "ACME-12")).planId, null);
});

test("confirming a card's plan on an old press uses that press up", async t => {
  const f = await heldFixture(t);
  const held = await dry(f, "ACME-12");
  await press(f, "ACME-12"); f.typed("what's next?");
  await f.card("ACME-12 is free", [{ label: "Yes", approves: [held.askPlanId!] }, { label: "Skip" }]);
  await f.confirm(held.askPlanId!); await f.settle();
  assert.equal(f.made.length, 1);
  assert.equal((await f.plan({ linear_keys: ["ACME-12"], project: "acme/app", title: "Another name" })).planId, null);
});

test("New's dispatch called as the Assistant uses the press up as start_workspace does", async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12"); f.typed("what's next?");
  const as = agentActor(f.parts.assistant, "Assistant"), start = { source: "ACME-12", actionId: "pr", projectId: "p" };
  const three = await Promise.allSettled([f.parts.dispatch.dispatch(start, as), f.parts.dispatch.dispatch(start, as), f.parts.dispatch.dispatch(start, as)]);
  await f.settle();
  assert.deepEqual(three.map(r => r.status).sort(), ["fulfilled", "rejected", "rejected"]);
  assert.equal(f.made.length, 1);
});

test("a start on another host uses the press up, and gives it back when it couldn't be queued", async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12"); f.typed("what's next?");
  const there = () => f.plan({ linear_keys: ["ACME-12"], host: "laptop" });
  f.world.queueFails = true;
  await assert.rejects(f.confirm((await there()).planId!), /disk full/);
  f.world.queueFails = false;
  const [a, b] = [await there(), await there()];
  await Promise.allSettled([f.confirm(a.planId!), f.confirm(b.planId!)]);
  assert.equal(f.queued.length, 1);
  assert.equal((await there()).planId, null);
  assert.equal((await dry(f, "ACME-12")).planId, null, "here too");
});

test("before New is ready the start uses the press up as well", async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12"); f.typed("what's next?");
  f.parts.overseer.dispatcher = null;
  const [a, b] = [await dry(f, "ACME-12"), await dry(f, "ACME-12")];
  await Promise.allSettled([f.confirm(a.planId!), f.confirm(b.planId!)]);
  assert.equal(f.made.length, 1);
});

test("the press is given back when the start was refused or failed, after a restart too, and never when it was cancelled", async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12"); f.typed("what's next?");
  f.held.refuseNext();
  await assert.rejects(f.confirm((await dry(f, "ACME-12")).planId!), /disk full/);
  f.world.creating = () => { throw new Error("no room for a worktree"); };
  await f.confirm((await dry(f, "ACME-12")).planId!); await f.settle();
  f.world.creating = null;
  await f.restart();
  const again = await dry(f, "ACME-12");
  assert.ok(again.planId, again.blockers.join(" "));
  f.world.up = false;
  const { dispatchId } = await f.confirm(again.planId!) as unknown as { dispatchId: string };
  await f.parts.dispatch.settle(); await f.parts.dispatch.cancel(dispatchId); f.world.up = true;
  assert.equal(f.made.length, 0);
  assert.equal((await dry(f, "ACME-12")).planId, null, "they cancelled it, so it isn't wanted");
});

test("a later press on a card that holds the start replaces the older press for that issue", async t => {
  const f = await heldFixture(t);
  const held = await dry(f, "ACME-12");
  await press(f, "ACME-12");
  await f.press(await f.card("Two small ones", [{ label: "Yes", approves: [held.askPlanId!] }, { label: "Skip" }])); await f.settle();
  f.typed("what's next?");
  assert.equal(f.made.length, 1);
  assert.equal((await dry(f, "ACME-12")).planId, null);
});

// ---------- taken back (finding 7) ----------

/** A plan for ACME-12 the developer approved with a note, so the Assistant still has to start it. */
const noted = async (f: F) => { const plan = await dry(f, "ACME-12"); await f.press(await f.card("One is free", [{ label: "Yes", approves: [plan.askPlanId!] }, { label: "Skip" }]), "A", "use the small fixture"); await f.settle(); return plan.askPlanId!; };
const refused = async (f: F, id: string) => { await assert.rejects(f.confirm(id), /[Pp]ut it on a card again/); await f.settle(); assert.equal(f.made.length, 0); };

test("a plan approved with a note starts while the answer stands, whatever else they said", async t => {
  const f = await heldFixture(t);
  const id = await noted(f);
  f.typed("what else is new?"); await press(f, "ACME-14", "B");
  await f.confirm(id); await f.settle();
  assert.equal(f.made.length, 1);
});

test("it is refused when their answer is too far back to be read", async t => {
  const f = await heldFixture(t);
  const id = await noted(f);
  f.typed("not now");
  for (let i = 0; i < 21; i++) f.typed(`and what about part ${i}?`);
  await refused(f, id);
});

test("it is refused after Skip on a later card for that issue, though the card's question doesn't name it", async t => {
  const f = await heldFixture(t);
  const id = await noted(f), later = await f.plan({ linear_keys: ["ACME-12"], project: "acme/app", title: "Another name" });
  await f.press(await f.card("Shall I go on with it?", [{ label: "Yes", approves: [(later.askPlanId ?? later.planId)!] }, { label: "Skip" }]), "B"); await f.settle();
  await refused(f, id);
});

test("it is refused when Something else on another card says not to start it", async t => {
  const f = await heldFixture(t);
  const id = await noted(f);
  await f.press(await f.card("Archive the old previews?", [{ label: "Archive them" }, { label: "Keep them" }]), "other", "not now, and don't start ACME-12"); await f.settle();
  await refused(f, id);
});

test("it is refused when the chat can't be read, or reads as empty", async t => {
  const f = await heldFixture(t);
  const id = await noted(f);
  f.world.chat = "fails"; await refused(f, id);
  f.world.chat = "empty"; await refused(f, id);
  f.world.chat = "reads"; await f.confirm(id); await f.settle();
  assert.equal(f.made.length, 1);
});

// ---------- a start on another host passes the same claim ----------

for (const [what, args] of [["an issue", { linear_keys: ["ACME-12"] }], ["work without an issue", { task: "Give the export a refunds column.", project: "acme/app" }], ["work whose project isn't named", { task: "Give the export a refunds column." }]] as const) test(`started on another host: the open card here closes, or comes back when it couldn't be queued (${what})`, async t => {
  const f = await heldFixture(t);
  const here = await f.plan({ project: "acme/app", ...args });
  const id = await f.card("One is free", [{ label: "Yes", approves: [here.askPlanId!] }, { label: "Skip" }]);
  f.typed("yes, start a new workspace for ACME-12"); if (what !== "an issue") f.typed("yes, start a new workspace for it");
  const there = async () => { const d = await f.plan({ ...args, host: "laptop" }); assert.ok(d.planId, d.blockers.join(" ")); return d.planId; };
  f.world.queueFails = true;
  await assert.rejects(f.confirm(await there()), /disk full/);
  assert.equal((await f.question(id)).closed, null);
  f.world.queueFails = false;
  await f.confirm(await there());
  assert.equal((await f.question(id)).closed?.reason, "Started in chat.");
  await assert.rejects(f.press(id), /withdrawn/);
  await f.restart(); await f.settle();
  assert.equal((await f.question(id)).closed?.reason, "Started in chat.", "it has no record here, and it isn't given back");
  assert.deepEqual([f.queued.length, f.made.length, f.noticed.length], [1, 0, 0]);
});

test("a start on another host is refused while a press for the same work is on its way", async t => {
  const f = await heldFixture(t);
  const here = await dry(f, "ACME-12"), id = await f.card("One is free", [{ label: "Yes", approves: [here.askPlanId!] }, { label: "Skip" }]);
  f.typed("start ACME-12 in a new workspace");
  const there = await f.plan({ linear_keys: ["ACME-12"], host: "laptop" });
  f.world.up = false; await f.press(id); await f.held.settled();
  f.typed("start ACME-12 in a new workspace");
  await assert.rejects(f.confirm(there.planId!), /starting already/);
  f.world.up = true; await f.settle();
  assert.deepEqual([f.queued.length, f.made.length], [0, 1]);
});

test("a press whose start was cut off before it was recorded counts again after a restart, and the Assistant hears so", async t => {
  const f = await heldFixture(t);
  const id = await press(f, "ACME-12"); f.typed("what's next?");
  const reached = f.held.stallNext();
  void f.confirm((await dry(f, "ACME-12")).planId!).catch(() => undefined); await reached;
  await f.parts.store.flush();
  (f.parts.dispatch as unknown as { d: { store: { mutate: unknown } } }).d.store.mutate = async () => undefined;
  await f.restart(); await f.settle();
  assert.match(f.noticed[0]!, new RegExp(`${id} still counts`));
  const again = await dry(f, "ACME-12");
  assert.ok(again.planId, again.blockers.join(" "));
  await f.confirm(again.planId); await f.settle();
  assert.equal(f.made.length, 1);
  assert.equal((await dry(f, "ACME-12")).planId, null);
});

test("a restart right after a start was queued for another host never frees the press, and says that nobody knows", async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12");
  const there = async () => f.plan({ linear_keys: ["ACME-12"], host: "laptop" });
  const plan = (await there()).planId!;
  // The worker dies between the queue and the word that it began.
  (f.parts.held as unknown as { begun: unknown }).begun = () => new Promise(() => undefined);
  void f.confirm(plan);
  while (!f.queued.length) await new Promise(done => setImmediate(done));
  await f.restart(); await f.settle();
  assert.equal((await there()).planId, null, "the press is used");
  assert.equal((await dry(f, "ACME-12")).planId, null, "here too");
  assert.equal(f.queued.length, 1);
  assert.equal(f.noticed.length, 1);
  assert.match(f.noticed[0]!, /what Q1 asked about.*restarted.*can't tell whether it started.*Look for it/s);
  await f.restart(); await f.settle();
  assert.equal(f.noticed.length, 1, "said once");
});

test("that a start on another host began is written later when it can't be written now", async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12");
  const plan = (await f.plan({ linear_keys: ["ACME-12"], host: "laptop" })).planId!;
  const store = f.parts.store as unknown as { mutateWorkspace: (...a: unknown[]) => Promise<unknown> }, was = store.mutateWorkspace.bind(store);
  let fails = 2;
  store.mutateWorkspace = (...a) => f.queued.length && fails-- > 0 ? Promise.reject(new Error("disk full")) : was(...a);
  await f.confirm(plan);
  for (let i = 0; i < 200 && (await f.question("Q1")).used?.some(u => u.open); i++) await new Promise(done => setTimeout(done, 5));
  assert.deepEqual((await f.question("Q1")).used?.map(u => !!u.open), [false]);
  await f.restart(); await f.settle();
  assert.deepEqual(f.noticed, []);
});
