import test from "node:test";
import assert from "node:assert/strict";
import { heldFixture } from "./support/held-plans";

// a-press-is-remembered: a start on an earlier press takes the note of that press along, and of every press it stands
// on, never what they said since. And what ends a press is read from the chat as it is at one moment. Invented data only.

const START = [{ label: "New workspace" }, { label: "Skip" }];
type F = Awaited<ReturnType<typeof heldFixture>>;
const press = async (f: F, what: string, words?: string) => { const id = await f.card(`Start a new workspace for ${what}?`, START); await f.press(id, "A", words); await f.settle(); return id; };
const dry = (f: F, args: Record<string, unknown>) => f.plan({ project: "acme/app", ...args });
/** Plans it, confirms it, and gives what the new agent was told. */
const started = async (f: F, args: Record<string, unknown>) => {
  const d = await dry(f, args);
  assert.ok(d.planId, d.blockers.join(" "));
  await f.confirm(d.planId); await f.settle();
  assert.equal(f.made.length, 1);
  return f.made[0]!.prompt;
};
const ISSUE = "https://github.com/acme/app/issues/12", FOOTER = "the unrelated footer should be green";

for (const since of [FOOTER, "also make the footer green"]) test(`a GitHub issue's press: its note goes along, and "${since}" doesn't`, async t => {
  const f = await heldFixture(t);
  await press(f, ISSUE, "preserve the old export"); f.typed(since);
  const told = await started(f, { task: ISSUE });
  assert.match(told, /preserve the old export/);
  assert.doesNotMatch(told, /footer/);
});

test("work that only mentions the issue, asked for in chat: that request's words, not the note of a press the gate doesn't count", async t => {
  const f = await heldFixture(t);
  await press(f, ISSUE, "preserve the old export"); f.typed("start a new workspace for the churn report, with the small fixture");
  const told = await started(f, { task: `Churn report, after ${ISSUE}` });
  assert.match(told, /with the small fixture/); assert.doesNotMatch(told, /preserve the old export/);
});

test("on another host the issue's note goes along too", async t => {
  const f = await heldFixture(t);
  await press(f, ISSUE, "preserve the old export"); f.typed(FOOTER);
  const d = await dry(f, { task: ISSUE, host: "laptop" });
  assert.ok(d.planId, d.blockers.join(" "));
  await f.confirm(d.planId);
  assert.match(JSON.stringify(f.queued), /preserve the old export/); assert.doesNotMatch(JSON.stringify(f.queued), /footer/);
});

test("a press without a note, and other words since: no note at all", async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12"); f.typed(FOOTER);
  assert.doesNotMatch(await started(f, { linear_keys: ["ACME-12"] }), /footer/);
});

test("two issues approved on two cards: both notes, once each, in the order they were written", async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12", "preserve the old export"); await press(f, "ACME-14", "use the small fixture"); f.typed(FOOTER);
  const told = await started(f, { linear_keys: ["ACME-14", "ACME-12"] });
  assert.match(told, /preserve the old export\s+use the small fixture/);
  assert.equal(told.split("preserve the old export").length, 2, "once"); assert.equal(told.split("use the small fixture").length, 2, "once");
  assert.doesNotMatch(told, /footer/);
});

test("one card for both issues: its note goes along once", async t => {
  const f = await heldFixture(t);
  const id = await f.card("Start ACME-12 and ACME-14?", [{ label: "New workspace for ACME-12 and ACME-14" }, { label: "Skip" }]);
  await f.press(id, "A", "use the small fixture"); await f.settle(); f.typed(FOOTER);
  const told = await started(f, { linear_keys: ["ACME-12", "ACME-14"] });
  assert.equal(told.split("use the small fixture").length, 2); assert.doesNotMatch(told, /footer/);
});

test("one on a press, the other asked for in chat since: both take their words along", async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12", "preserve the old export"); f.typed("start ACME-14 in a new workspace, with the small fixture");
  assert.match(await started(f, { linear_keys: ["ACME-12", "ACME-14"] }), /preserve the old export\s+with the small fixture/);
});

for (const words of ["thanks, but no", "Thanks, no", "looks good, but no", "nice work. stop", "thanks, but no, start ACME-14 instead", "good. wait, ACME-14 first"]) test(`taken back further on: ${words}`, async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12"); f.typed(words); f.typed("what's next?");
  const d = await dry(f, { linear_keys: ["ACME-12"] });
  assert.equal(d.planId, null); assert.match(d.blockers.join(" "), /doesn't count any more/); assert.ok(d.askPlanId, "one more press starts it");
});

for (const words of ["no rush, start it", "looks good, no notes", "Looks good. No notes.", "looks good, but no rush", "thanks. no problem", "thanks, but don't start ACME-14", "Looks good. No ACME-14 today."]) test(`still a yes: ${words}`, async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12"); f.typed(words); f.typed("what's next?");
  const d = await dry(f, { linear_keys: ["ACME-12"] });
  assert.ok(d.planId, d.blockers.join(" "));
});

test("a no that comes in between two reads of the chat is seen, whichever read it comes before", async t => {
  for (let nth = 1, reached = true; reached; nth++) {
    assert.ok(nth < 12, "it ends");
    const f = await heldFixture(t);
    // A long turn before it: the first read is too short, so there is a longer one.
    for (let i = 0; i < 50; i++) f.tail.push({ type: "assistant_message", text: `Step ${i}.` });
    f.typed("start ACME-12 in a new workspace");
    const d = await dry(f, { linear_keys: ["ACME-12"] });
    assert.ok(d.planId, d.blockers.join(" "));
    let deep = 0; reached = false;
    f.reads.push = (limit: number) => { if (limit > 40 && ++deep === nth) { reached = true; f.typed("not now"); } return 0; };
    const out = await f.confirm(d.planId).then(() => "started", () => "refused"); await f.settle();
    assert.equal(out, reached ? "refused" : "started", `before long read ${nth}`);
    assert.equal(f.made.length, reached ? 0 : 1);
  }
});
