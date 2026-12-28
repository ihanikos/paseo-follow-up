import test from "node:test";
import assert from "node:assert/strict";
import { ENVELOPE_SEPARATOR } from "../shared/queue";
import { briefAnswer } from "../shared/brief";
import { ASSISTANT_KEY } from "../shared/model";
import { approvalCovers, startApproval, startRefusal } from "../shared/overseer";
import { heldFixture } from "./support/held-plans";

// a-press-is-remembered: when it isn't clear that a press still stands, it doesn't count, and one press on a new card
// starts it. Invented data only.

type F = Awaited<ReturnType<typeof heldFixture>>;
type T = { after(fn: () => unknown): void };
const START = [{ label: "New workspace" }, { label: "Skip" }];
const card = async (f: F, question: string, options: { label: string }[], choice = "A", words?: string) => { const id = await f.card(question, options); await f.press(id, choice, words); await f.settle(); return id; };
const press = (f: F, key = "ACME-12", words?: string) => card(f, `Start a new workspace for ${key}?`, START, "A", words);
const dry = (f: F, ...keys: string[]) => f.plan({ linear_keys: keys, project: "acme/app" });
const noted = async (f: F, args: Record<string, unknown> = { linear_keys: ["ACME-12"] }, note = "use the small fixture") => {
  const p = await f.plan({ project: "acme/app", ...args }), plan = (p.askPlanId ?? p.planId)!;
  const id = await f.card("One is free", [{ label: "Yes", approves: [plan] }, { label: "Skip" }]); await f.press(id, "A", note); await f.settle();
  return { id, plan };
};
const DOESNT_COUNT = /answer to Q\d+ doesn't count any more/, CARD = /put it on a card/;
/** The same thing said after a press on a card without a plan, and after a plan approved with a note. */
async function both(t: T, stands: boolean, then: (f: F) => Promise<unknown> | unknown, quote?: RegExp) {
  const a = await heldFixture(t); await press(a); await then(a);
  const d = await dry(a, "ACME-12"), why = d.blockers.join(" ");
  assert.equal(!!d.planId, stands, `an older press: ${why}`);
  const b = await heldFixture(t), { plan } = await noted(b); await then(b);
  const error = await b.confirm(plan).then(() => null, (e: Error) => e.message); await b.settle();
  assert.equal(b.made.length, stands ? 1 : 0, `a plan approved with a note: ${error}`);
  if (stands) return;
  assert.ok(d.askPlanId, "a card with the plan is the way to ask again");
  for (const said of [why, error!]) { assert.match(said, DOESNT_COUNT); assert.match(said, CARD); assert.doesNotMatch(said, /took (?:this|it) back/); if (quote) assert.match(said, quote); }
}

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

test("picking the other issue on a later card is a no to this one", async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-14");
  await card(f, "Which one first?", [{ label: "Start ACME-12 in a new workspace" }, { label: "New workspace for ACME-14" }]); f.typed("what's next?");
  const d = await dry(f, "ACME-14");
  assert.equal(d.planId, null); assert.match(d.blockers.join(" "), DOESNT_COUNT);
});

// ---------- taken back in chat ----------

for (const words of ["ACME-12 can wait", "hold ACME-12", "leave acme-12 for next week", "drop ACME-12", "I changed my mind about ACME-12", "forget ACME-12", "I'll do ACME-12 myself", "what is ACME-12 about?",
  "on second thought, no", "On second thought, let\u2019s not", "let's not do that one", "let\u2019s not", "please don't", "park it", "changed my mind", "thanks, I\u2019ve changed my mind", "I'll do it myself", "ok, not now", "thanks. not now though"])
  test(`taken back in chat: ${words}`, t => both(t, false, f => { f.typed(words); f.typed("what's next?"); }, new RegExp(words.slice(0, 12).replace(/[.?]/g, "\\$&"))));

for (const words of ["what else is waiting on me?", "skip ACME-14", "ACME-14 can wait", "thanks, looks good", "the park page looks odd", "I'll do the dishes myself", "start ACME-12 in a new workspace"])
  test(`still stands after: ${words}`, t => both(t, true, f => { f.typed(words); f.typed("what's next?"); }));

// "No, leave it", "don't open it", "how is the billing going?", "no, leave the importer fixtures", "don't".
for (const words of ["לא, עזוב", "אל תפתח את זה", "איך מתקדם החיוב?", "לא, עזוב את ה-importer fixtures", "не надо"])
  test(`in another script nobody can tell whether it takes the press back: ${words}`, t => both(t, false, f => { f.typed(words); f.typed("what's next?"); }, /after it, and Follow-up can't read that/));

for (const words of ["ask דנה how the billing report is going", "👍", "42", "https://example.com/דוחות/חיוב", "`שלום עולם`"])
  test(`no other language, so the press stands after: ${words}`, t => both(t, true, f => { f.typed(words); f.typed("what's next?"); }));

test("a note in another script on another card leaves the press unclear, also before it reaches the Assistant", t => both(t, false, async f => {
  const id = await f.card("Which export format?", [{ label: "CSV" }, { label: "JSON" }]); await f.press(id, "A", "לא, עזוב"); await f.settle();
}, /Follow-up can't read that/));

test("after words that can't be read, asking again in chat or pressing again starts it", async t => {
  const f = await heldFixture(t);
  await press(f); f.typed("לא, עזוב");
  assert.equal((await dry(f, "ACME-12")).planId, null);
  f.typed("start ACME-12"); assert.ok((await dry(f, "ACME-12")).planId, "asked again");
  const g = await heldFixture(t);
  await press(g); g.typed("לא, עזוב"); await press(g);
  assert.ok((await dry(g, "ACME-12")).planId, "pressed again");
});

test("what they typed on another card counts as typed, its question doesn't", async t => {
  await both(t, false, f => card(f, "Which one first?", [{ label: "The footer" }, { label: "The header" }], "A", "ACME-12 can wait"), /ACME-12 can wait/);
  await both(t, false, f => card(f, "Archive the old previews?", [{ label: "Archive them" }, { label: "Keep them" }], "other", "No, keep them"), /No, keep them/);
});

test("a long message is quoted short", async t => {
  await both(t, false, f => { f.typed(`not now, ${"because the export has to be right first and ".repeat(12)}END`); }, /"not now, because[^"]{20,110}"/);
});

test("a note that says no on the press itself starts nothing", async t => {
  const f = await heldFixture(t);
  await press(f, "ACME-12", "not now"); f.typed("what's next?");
  assert.equal((await dry(f, "ACME-12")).planId, null);
});

test("the dry run says the same of an approval that ended, and a new card with that plan starts it", async t => {
  const f = await heldFixture(t), { plan } = await noted(f);
  assert.equal((await dry(f, "ACME-12")).planId, plan, "approved, so it can go");
  f.typed("not now"); f.typed("what's next?");
  const d = await dry(f, "ACME-12");
  assert.equal(d.planId, null); assert.match(d.blockers.join(" "), DOESNT_COUNT); assert.match(d.blockers.join(" "), /"not now"/);
  assert.doesNotMatch(d.next, /approved this|waiting for the developer/);
  await f.press(await f.card("ACME-12 after all?", [{ label: "Yes", approves: [d.askPlanId!] }, { label: "Skip" }])); await f.settle();
  assert.equal(f.made.length, 1);
});

const stand = async (t: T, question: string, label: string, note: string, want: Record<string, boolean>) => {
  const f = await heldFixture(t);
  await card(f, question, [{ label }, { label: "Skip" }], "A", note);
  for (const when of ["the newest message", "later"]) {
    for (const [key, stands] of Object.entries(want)) {
      const d = await dry(f, key), why = d.blockers.join(" ");
      assert.equal(!!d.planId, stands, `${key}, ${when}: ${why}`);
      if (!stands) { assert.match(why, /because they added "/); assert.match(why, CARD); assert.ok(d.askPlanId); }
    }
    f.typed("what's next?");
  }
  // What still stands can go, and only that.
  for (const key of Object.keys(want).filter(k => want[k])) { await f.confirm((await dry(f, key)).planId!); await f.settle(); }
  assert.equal(f.made.length, Object.values(want).filter(Boolean).length);
};
for (const note of ["but not ACME-14", "skip ACME-14 for now", "ACME-14 can wait", "acme-14 can wait", "ACME-14 is the urgent one", "don\u2019t start ACME-14 yet"])
  test(`a note that names one of the picked issues: only the others count (${note})`, t => stand(t, "Start these two?", "New workspaces for ACME-12 and ACME-14", note, { "ACME-12": true, "ACME-14": false }));
for (const note of ["use the small fixture", "don't touch the header", "start ACME-14 first"])
  test(`a note that takes none of the picked issues away: ${note}`, t => stand(t, "Start these two?", "New workspaces for ACME-12 and ACME-14", note, { "ACME-12": true, "ACME-14": true }));
for (const note of ["ACME-12 needs the small fixture", "don't use the large fixture for ACME-12", "ACME-12 without the header, please", "not the large fixture, ACME-12 is small", "stop at the first error"])
  test(`one picked issue, and a note with a detail: ${note}`, t => stand(t, "Start a new workspace for ACME-12?", "New workspace", note, { "ACME-12": true }));
for (const note of ["not ACME-12", "don't start ACME-12", "skip ACME-12", "on second thought, no", "wait, not yet", "no"])
  test(`one picked issue, and a note that says no to it: ${note}`, t => stand(t, "Start a new workspace for ACME-12?", "New workspace", note, { "ACME-12": false }));

// ---------- another card ----------

test("an answer about a detail of the same issue leaves the press as it was", async t => {
  await both(t, true, f => card(f, "Which database should ACME-12 use?", [{ label: "Postgres" }, { label: "SQLite" }]));
  await both(t, true, f => card(f, "Merge the fix ACME-12 waits for?", [{ label: "Merge it" }, { label: "Later" }]));
  await both(t, true, f => card(f, "Which database should ACME-12 use?", [{ label: "Postgres" }, { label: "SQLite" }], "other", "the one we use everywhere"));
});

test("a card that offered this start, with something else picked, ends it", async t => {
  await both(t, false, f => card(f, "Start a new workspace for ACME-12?", START, "B"), /picked "Skip" on Q\d+/);
  await both(t, false, async f => { const p = await f.plan({ linear_keys: ["ACME-12"], project: "acme/app", title: "Another name" }); const id = await f.card("Shall I go on?", [{ label: "Yes", approves: [(p.askPlanId ?? p.planId)!] }, { label: "Skip" }]); await f.press(id, "B"); await f.settle(); }, /picked "Skip" on Q\d+/);
});

test("Skip that hasn't reached the Assistant yet counts too", async t => {
  const f = await heldFixture(t);
  await press(f); f.world.midTurn = true;
  await f.press(await f.card("Start a new workspace for ACME-12 today?", START), "B");
  assert.equal((await dry(f, "ACME-12")).planId, null);
});

test("dismissing a later card that offered this start takes it back; any other card's doesn't", async t => {
  const dismiss = async (f: F, question: string) => { const id = await f.card(question, START); await f.parts.engine.dismiss(ASSISTANT_KEY, id, false); await f.settle(); return id; };
  await both(t, false, f => dismiss(f, "Start a new workspace for ACME-12 today?"), /dismissed Q\d+/);
  await both(t, true, f => dismiss(f, "Start a new workspace for ACME-14?"));
});

test("Undo of that dismissal brings the press back", async t => {
  const f = await heldFixture(t);
  await press(f);
  const id = await f.card("Start a new workspace for ACME-12 today?", START);
  await f.parts.engine.dismiss(ASSISTANT_KEY, id, false);
  assert.equal((await dry(f, "ACME-12")).planId, null);
  await f.parts.engine.dismiss(ASSISTANT_KEY, id, true);
  assert.ok((await dry(f, "ACME-12")).planId);
});

test("work without an issue: Skip or a dismissal on a later card that offers it ends the approval", async t => {
  for (const how of ["skip", "dismiss"]) {
    const f = await heldFixture(t), { plan } = await noted(f, { task: "Give the export a refunds column.", title: "Refunds column" });
    const id = await f.card("Start the refunds column after all?", [{ label: "Start it" }, { label: "Skip" }]);
    if (how === "skip") await f.press(id, "B"); else await f.parts.engine.dismiss(ASSISTANT_KEY, id, false);
    await f.settle();
    await assert.rejects(f.confirm(plan), DOESNT_COUNT); await f.settle();
    assert.equal(f.made.length, 0, how);
  }
});

for (const order of ["yes first", "no first"]) test(`two answers about one issue in one message: the no wins (${order})`, async t => {
  const f = await heldFixture(t);
  const yes = "Start a new workspace for ACME-12?", no = "Should the importer work, ACME-12, get a new workspace today?";
  for (const q of order === "yes first" ? [yes, no] : [no, yes]) await card(f, q, START, q === yes ? "A" : "B");
  const two = f.tail.splice(0) as { text: string }[];
  f.tail.push({ ...two[0]!, text: two.map(m => m.text).join(ENVELOPE_SEPARATOR) });
  for (const when of ["the newest message", "later"]) { assert.equal((await dry(f, "ACME-12")).planId, null, when); f.typed("what's next?"); }
});

// ---------- an answer from before the update, the notice, and what it reads ----------

test("an answer recorded before the plugin kept track of use never counts", async t => {
  const f = await heldFixture(t);
  await press(f); await f.confirm((await dry(f, "ACME-12")).planId!); await f.settle();
  await f.parts.store.mutateWorkspace(ASSISTANT_KEY, w => { for (const q of w.questions) delete q.used; });
  for (const when of ["the newest message", "later"]) {
    const d = await dry(f, "ACME-12");
    assert.equal(d.planId, null, when); assert.match(d.blockers.join(" "), /before the update.*card/); assert.ok(d.askPlanId);
    f.typed("what's next?");
  }
  assert.equal(f.made.length, 1);
});

test("the notice says a press still counts only when the next dry run accepts it", async t => {
  for (const [question, then, counts] of [["Start a new workspace for ACME-12?", "what's next?", true], ["Start a new workspace for ACME-12?", "ACME-12 can wait", false], ["Put the docs cleanup in a workspace?", "what's next?", false]] as const) {
    const f = await heldFixture(t);
    await card(f, question, [{ label: "Yes, start it" }, { label: "Skip" }]);
    const plan = () => question.includes("ACME") ? dry(f, "ACME-12") : f.plan({ task: "Clean up the docs folder.", title: "Docs cleanup", project: "acme/app" });
    const p = await plan();
    f.world.creating = () => { f.typed(then); throw new Error("no room"); };
    await f.confirm(p.planId!); await f.settle(); f.world.creating = null;
    assert.equal(f.noticed.length, 1);
    assert.equal(/still counts/.test(f.noticed[0]!), counts, f.noticed[0]);
    if (!counts) assert.match(f.noticed[0]!, /doesn't count any more.*card/);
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

// ---------- said between the check and the start ----------

/** Runs `before` right before the start is claimed, after the gate let it through. */
const beforeClaim = (f: F, before: () => unknown) => { const d = (f.parts.dispatch as unknown as { d: Record<string, (...a: unknown[]) => unknown> }).d, was = d.claim!; d.claim = async (...a) => { d.claim = was; await before(); return was(...a); }; };
const refused = async (f: F, plan: string, quote: RegExp) => { await assert.rejects(f.confirm(plan), quote); await f.settle(); assert.equal(f.made.length, 0); };
const askedAgain = async (f: F) => (await f.questions()).filter(q => !q.answer && !q.closed).length;

for (const words of ["not now", "ACME-12 can wait"]) test(`typed between the check and the claim: ${words}`, async t => {
  const f = await heldFixture(t); await press(f);
  const { planId } = await dry(f, "ACME-12"); beforeClaim(f, () => f.typed(words));
  await refused(f, planId!, new RegExp(words));
});
test("a request in chat, taken back between the check and the claim", async t => {
  const f = await heldFixture(t); f.typed("start ACME-12 in a new workspace");
  const { planId } = await dry(f, "ACME-12"); beforeClaim(f, () => f.typed("no, wait"));
  await refused(f, planId!, /request doesn't count any more, because they wrote/);
});
test("Skip on another card between the check and the claim", async t => {
  const f = await heldFixture(t); await press(f);
  const { planId } = await dry(f, "ACME-12"); beforeClaim(f, () => card(f, "Start a new workspace for ACME-12 today?", START, "B"));
  await refused(f, planId!, /they picked "Skip"/);
});
test("a plan approved with a note, taken back while it is checked, starts nothing and doesn't come back by itself", async t => {
  for (const words of ["not now", "ACME-12 can wait"]) for (const when of ["its own check", "the claim"]) {
    const f = await heldFixture(t), { plan } = await noted(f);
    if (when === "the claim") beforeClaim(f, () => f.typed(words));
    else { const d = (f.parts.held as unknown as { d: { dispatch: { preview: (...a: unknown[]) => unknown } } }).d.dispatch, was = d.preview; d.preview = async (...a) => { d.preview = was; f.typed(words); return was.apply(d, a); }; }
    await refused(f, plan, new RegExp(words));
    assert.equal(await askedAgain(f), 0, `${words}, ${when}: they said no a moment ago, so no card asks again`);
  }
});
test("a chat that can't be read at the claim is no no: nothing starts, and the card comes back", async t => {
  const f = await heldFixture(t), { plan } = await noted(f);
  beforeClaim(f, () => { f.world.chat = "empty"; });
  await refused(f, plan, /nobody can tell whether it still stands/); assert.equal(await askedAgain(f), 1);
});
test("a plan approved with a note whose start fails still comes back on a card", async t => {
  const f = await heldFixture(t), { plan } = await noted(f);
  beforeClaim(f, () => { throw new Error("no room"); });
  await refused(f, plan, /no room/); assert.equal(await askedAgain(f), 1);
});

// ---------- a bare Yes, Start or No ----------

const YN = [{ label: "Yes" }, { label: "No" }];
for (const [question, choice] of [["Should the new ACME-12 workspace use the small fixture?", "A"], ["Should the new ACME-12 workspace use the small fixture?", "B"], ["Archive the old ACME-12 workspace?", "A"], ["Archive the old ACME-12 workspace?", "B"], ["ACME-12: start the slow tests in its workspace?", "B"]] as const)
  test(`${choice === "A" ? "Yes" : "No"} to another question about its workspace is neither a press nor a no: ${question}`, async t => {
    const alone = await heldFixture(t); await card(alone, question, YN, choice);
    assert.equal((await dry(alone, "ACME-12")).planId, null, "alone");
    const f = await heldFixture(t); await press(f); await card(f, question, YN, choice); f.typed("what's next?");
    const d = await dry(f, "ACME-12"); assert.ok(d.planId, `after a press: ${d.blockers.join(" ")}`);
  });
for (const question of ["Start ACME-12 from the release branch?", "Should I start a new workspace for ACME-12?", "ACME-12 is free. Start it?", "ACME-12 is free: start it in a new workspace?", "Should ACME-12 get its own workspace?", "ACME-12 is the broken footer link. Put it in a workspace of its own?", "New workspace for ACME-12?"])
  test(`Yes and No to a question that asks for the start: ${question}`, async t => {
    const yes = await heldFixture(t); await card(yes, question, YN); yes.typed("what's next?");
    const d = await dry(yes, "ACME-12"); assert.ok(d.planId, d.blockers.join(" "));
    const no = await heldFixture(t); await press(no); await card(no, question, YN, "B"); no.typed("what's next?");
    assert.equal((await dry(no, "ACME-12")).planId, null);
  });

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
test("a pick for other work isn't a no to the question's issue, and doesn't approve it for anyone", async t => {
  for (const [question, label] of [["Who takes ACME-12?", "New workspace for the importer work"], ["Who should fix the footer link (ACME-12)?", "New workspace for the footer link"]] as const) {
    const f = await heldFixture(t); await card(f, question, [{ label }, { label: "Skip" }]);
    const d = await dry(f, "ACME-12"), why = d.blockers.join(" ");
    assert.equal(d.planId, null); assert.ok(d.askPlanId, "it can go on a card");
    assert.match(why, /pick names other work than ACME-12/); assert.match(why, /put ACME-12 on a card/); assert.doesNotMatch(why, /said no|Don't start/);
    // An ordinary agent reads the same answer without the Assistant's record.
    const a = startApproval(briefAnswer("D1", question, "A", label))!;
    assert.equal(approvalCovers(a, "ACME-12"), false); assert.equal(approvalCovers(a, null), true); assert.deepEqual(a.declined, []);
    assert.match(startRefusal(a, "ACME-12"), /names other work/);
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
test("a pick that doesn't say which of several issues is refused in words that say so", async t => {
  const f = await heldFixture(t), id = await card(f, "Start a new workspace for ACME-12? It unblocks ACME-14.", START);
  for (const when of ["the newest message", "later"]) {
    const why = (await dry(f, "ACME-12")).blockers.join(" ");
    assert.match(why, new RegExp(`${id} names several issues.*doesn't say which`), when); assert.match(why, CARD); assert.doesNotMatch(why, /approved ACME-12/);
    f.typed("what's next?");
  }
  f.typed("not now"); assert.doesNotMatch((await dry(f, "ACME-12")).blockers.join(" "), /several issues/);
});

// ---------- a note that names another issue ----------

for (const [note, other] of [["after ACME-14 is merged", false], ["wait for ACME-14 first", false], ["ACME-14 instead", false], ["I meant ACME-14", false], ["start ACME-14 instead", true]] as const)
  test(`one picked issue, and a note that names another: ${note}`, t => stand(t, "Start a new workspace for ACME-12?", "New workspace", note, other ? { "ACME-12": false, "ACME-14": true } : { "ACME-12": false }));
test("a note that only names another issue doesn't approve that one", async t => {
  for (const note of ["after ACME-14 is merged", "ACME-14 instead", "don't start ACME-14"]) { const f = await heldFixture(t); await press(f, "ACME-12", note); assert.equal((await dry(f, "ACME-14")).planId, null, note); }
});
for (const note of ["actually no", "actually, no", "skip it", "ok, skip it for now"])
  test(`a note that says no without naming it: ${note}`, t => stand(t, "Start a new workspace for ACME-12?", "New workspace", note, { "ACME-12": false }));
for (const note of ["actually no rush", "skip its slow tests", "no need for tests"])
  test(`a note that only starts like a no: ${note}`, t => stand(t, "Start a new workspace for ACME-12?", "New workspace", note, { "ACME-12": true }));
