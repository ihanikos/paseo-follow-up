import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { outboxItemSchema } from "../shared/assistant-host";
import { notStarted, refusalOf } from "../shared/errors";
import { heldFixture } from "./support/held-plans";

// a-press-is-remembered, on another host: a start queued there is on its way until that host took it, refused it or never
// got it. Only a refusal that says that nothing started, or the long wait, gives the press back. Invented data only.

type F = Awaited<ReturnType<typeof heldFixture>>;
/** The developer picked ACME-12 on a card without a plan, and that start is queued for the laptop. */
async function queued(f: F): Promise<string> {
  const id = await f.card("Start a new workspace for ACME-12?", [{ label: "New workspace" }, { label: "Skip" }]);
  await f.press(id); await f.settle(); f.typed("what's next?");
  await f.confirm((await there(f)).planId!);
  return id;
}
const there = (f: F, key = "ACME-12") => f.plan({ linear_keys: [key], host: "laptop" });
const here = (f: F, key = "ACME-12") => f.plan({ linear_keys: [key], project: "acme/app" });
const item = (f: F) => f.parts.fleet.outbox()[0]!;
/** What the app hands back of an error of that host's Dispatch. */
const wire = (message: string) => `Request failed: ${message} requestType=plugin.rpc.invoke.request code=handler_error`;
const refuses = (f: F, why: string) => f.parts.fleet.ack([], [{ id: item(f).id, error: wire(notStarted(new Error(why)).message) }]);

test("that host took it: the press is used for good, and nothing is said", async t => {
  const f = await heldFixture(t), id = await queued(f);
  assert.equal((await f.question(id)).used?.[0]?.open, true, "on its way");
  await f.parts.fleet.ack([item(f).id]);
  assert.equal((await f.question(id)).used?.[0]?.open, undefined);
  assert.equal((await here(f)).planId, null);
  await f.restart(); await f.settle();
  assert.deepEqual(f.noticed, []);
});

test("that host refused it: the press counts again, and the Assistant hears why", async t => {
  const f = await heldFixture(t), id = await queued(f);
  await refuses(f, "No project named acme/app on this host.");
  assert.equal(f.noticed.length, 1);
  assert.match(f.noticed[0]!, new RegExp(`didn't start: laptop refused it: No project named acme/app on this host\\. Their answer to ${id} still counts for it\\.`));
  await f.confirm((await here(f)).planId!); await f.settle();
  assert.equal(f.made.length, 1);
  assert.equal((await there(f)).planId, null, "once");
});

for (const [what, error] of [["a timeout there", wire("Plugin RPC timed out: follow-up.follow.dispatch")], ["no answer", "Timeout waiting for message (60000ms)"], ["an older host's refusal", wire("Pick a project.")]] as const) test(`${what} says nothing about the start: the press stays used, and nobody knows`, async t => {
  const f = await heldFixture(t); await queued(f);
  await f.parts.fleet.ack([], [{ id: item(f).id, error }]);
  assert.equal(f.noticed.length, 1);
  assert.match(f.noticed[0]!, /nobody knows whether ACME-12 started on laptop.*Look for it on laptop before anything else/);
  assert.doesNotMatch(f.noticed[0]!, /requestType|Request failed/);
  assert.equal((await here(f)).planId, null); assert.equal((await there(f)).planId, null);
  await f.restart(); await f.settle();
  assert.equal(f.noticed.length, 1, "said once");
});

test("a day without that host gives the press back", async t => {
  const f = await heldFixture(t), id = await queued(f);
  f.world.laterBy = 23 * 3600_000; assert.equal((await f.parts.fleet.due()).length, 1);
  assert.deepEqual(f.noticed, []);
  f.world.laterBy = 25 * 3600_000; assert.equal((await f.parts.fleet.due()).length, 0);
  assert.match(f.noticed[0]!, new RegExp(`waited a day for laptop and never got there\\. Their answer to ${id} still counts`));
  assert.ok((await here(f)).planId);
});

test("still queued after a restart is on its way: no second start, and its end is still heard", async t => {
  const f = await heldFixture(t); await queued(f);
  await f.restart(); await f.settle();
  assert.deepEqual(f.noticed, []);
  f.typed("start ACME-12 in a new workspace");
  await assert.rejects(f.confirm((await here(f)).planId!), /Nothing started: ACME-12 waits for laptop already/);
  await refuses(f, "Pick a project.");
  assert.match(f.noticed[0]!, /laptop refused it: Pick a project\./);
  await f.confirm((await here(f)).planId!); await f.settle();
  assert.equal(f.made.length, 1);
});

test("a card that closed for it comes back with the reason", async t => {
  const f = await heldFixture(t), plan = await here(f);
  const id = await f.card("One is free", [{ label: "Yes", approves: [plan.askPlanId!] }, { label: "Skip" }]);
  f.typed("start ACME-12 on the laptop");
  await f.confirm((await there(f)).planId!);
  assert.equal((await f.question(id)).closed?.reason, "Started in chat.");
  await refuses(f, "Pick a project.");
  assert.equal((await f.question(id)).closed, null);
  assert.match((await f.question(id)).question, /^The start in chat failed: laptop refused it: Pick a project\.\n/);
  await f.press(id); await f.settle();
  assert.equal(f.made.length, 1);
});

test("one the developer asked for in chat, with nothing to give back: its failure is still told", async t => {
  const f = await heldFixture(t);
  f.typed("start ACME-12 on the laptop");
  await f.confirm((await there(f)).planId!);
  await refuses(f, "Pick a project.");
  assert.deepEqual(f.noticed, ["Follow-up notice: ACME-12 didn't start: laptop refused it: Pick a project. If the developer still wants it, run start_workspace's dry run again."]);
});

test("what waits is the same for an older version, and its items end as before here", async t => {
  const f = await heldFixture(t); await queued(f);
  const { start, ...old } = item(f);
  assert.deepEqual(Object.keys(start!).sort(), ["id", "keys", "projectId", "title"]);
  assert.equal(outboxItemSchema.parse(old).start, undefined);
  assert.equal("start" in item(f).dispatch!, false, "nothing that an older host would refuse goes along");
  await f.parts.held.landed(old, { ok: false, error: wire("Pick a project.") });
  assert.deepEqual(f.noticed, []);
});

test("Dispatch's own refusals say that nothing started, and nothing else reads as one", () => {
  assert.equal(refusalOf(wire(notStarted(new Error("Pick a project.")).message)), "Pick a project.");
  assert.equal(notStarted(notStarted(new Error("Pick a project."))).message, "Nothing started: Pick a project.");
  assert.equal(refusalOf(wire("Plugin RPC timed out: follow-up.follow.dispatch")), null);
  assert.match(readFileSync(new URL("../index.server.ts", import.meta.url), "utf8"), /handle\(rpc\.dispatchRpc, .*catch \(error\) \{ throw notStarted\(error\); \}/);
});

test("a second card for the same work stops saying that it started when the first one's press came to nothing", async t => {
  const f = await heldFixture(t);
  const one = await f.plan({ linear_keys: ["ACME-12"], project: "acme/app" }), first = await f.card("One is free", [{ label: "Yes", approves: [one.askPlanId!] }, { label: "Skip" }]);
  const two = await f.plan({ linear_keys: ["ACME-12"], project: "acme/app", title: "Refunds column" }), second = await f.card("Take the refunds one?", [{ label: "Yes", approves: [two.askPlanId!] }, { label: "Later" }]);
  f.world.agent = "Codex";
  await f.press(first); await f.settle();
  assert.equal(f.made.length, 0);
  const q = await f.question(second);
  assert.match(q.closed!.reason, new RegExp(`^It was to start from ${first}, and didn't: .*Codex.* The developer has a new card about it, Q3\\.$`));
  await assert.rejects(f.confirm(two.askPlanId!), /This plan was used: ACME-12 was to start from Q1, and didn't/);
});

test("it still says so when the first one's press started it", async t => {
  const f = await heldFixture(t);
  const one = await f.plan({ linear_keys: ["ACME-12"], project: "acme/app" }), first = await f.card("One is free", [{ label: "Yes", approves: [one.askPlanId!] }, { label: "Skip" }]);
  const two = await f.plan({ linear_keys: ["ACME-12"], project: "acme/app", title: "Refunds column" }), second = await f.card("Take the refunds one?", [{ label: "Yes", approves: [two.askPlanId!] }, { label: "Later" }]);
  await f.press(first); await f.settle();
  assert.equal(f.made.length, 1);
  assert.equal((await f.question(second)).closed?.reason, `Started from ${first}.`);
});
