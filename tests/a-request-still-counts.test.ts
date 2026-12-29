import test from "node:test";
import assert from "node:assert/strict";
import { heldFixture, NOW } from "./support/held-plans";
import { channelInput } from "../shared/channel";

// Invariant a-request-counts-until-it-is-done: a request of the developer's for a workspace counts however it arrived and
// whatever came after it, until they say otherwise or it has been done. Invented data only.

type F = Awaited<ReturnType<typeof heldFixture>>;
const WORK = "Go over the importer fixtures and sort out the stale ones";
const ASKS = `Start a new workspace for this: ${WORK}`;
const agentNote = (text = "Q4 is answered, carry on.") => ({ type: "tool_call", name: "agent_message", callId: "paseo-agent-message:n1", status: "completed", agentMessage: { event: "message", text, sender: { id: "agent-9", title: "Acme importer" } }, detail: { type: "plain_text", text } });
const notification = () => ({ type: "user_message", text: '<paseo-system kind="agent-notification" event="finished" source-agent-id="agent-9">\nAgent agent-9 finished.\n<agent-response>\nStart a new workspace for the billing docs\n</agent-response>\n</paseo-system>' });

/** Adds entries to the Assistant's chat, a minute apart. */
const at = new WeakMap<F, number>();
function say(f: F, ...items: unknown[]) {
  for (const item of items) { const n = (at.get(f) ?? -30) + 1; at.set(f, n); f.times.set(item, new Date(NOW + n * 60_000).toISOString()); f.tail.push(item); }
}
const theirs = (f: F, text: string) => say(f, { type: "user_message", text, messageId: `msg_1766000000000_n${f.tail.length}` });

/** The five ways the developer's words get into the Assistant's chat. */
/** Follow-up's own list of what it delivered for them, as `beforeSend` writes it. */
const delivered = (f: F, messageId: string) => { f.ledger.push({ agentId: f.parts.assistant, messageId, at: new Date(NOW).toISOString(), by: "developer" }); return messageId; };
const line = (channel: "slack" | "telegram", text: string, kind: "text" | "voice" = "text") => channelInput({ channel, name: "", items: [{ kind, text, at: NOW }] } as never);
const ways: Record<string, (f: F, text: string) => void> = {
  "typed in Paseo": (f, text) => { say(f, { type: "user_message", text, messageId: "msg_1766000000000_typed" }); },
  "steered into a running turn": (f, text) => { say(f, { type: "user_message", text: "what needs me?", messageId: "msg_1766000000000_0" }, { type: "tool_call", name: "Bash", callId: "c1", status: "completed", detail: { type: "shell", command: "ls" } }, { type: "user_message", text, messageId: "msg_1766000000000_steered" }, { type: "tool_call", name: "Read", callId: "c2", status: "completed", detail: { type: "read" } }); },
  "from Slack": (f, text) => { say(f, { type: "user_message", text: line("slack", text), messageId: delivered(f, "slack:1") }); },
  "from Telegram": (f, text) => { say(f, { type: "user_message", text: line("telegram", text), messageId: delivered(f, "telegram:1") }); },
  "by voice": (f, text) => { say(f, { type: "user_message", text: line("telegram", text, "voice"), messageId: delivered(f, "telegram:2") }); },
};
const after: Record<string, (f: F) => void> = {
  "an agent's message": f => { say(f, agentNote()); },
  "a notification": f => { say(f, notification()); },
  "a later message of theirs": f => { say(f, { type: "user_message", text: "what's on my calendar today?", messageId: "msg_1766000000000_later" }); },
};
const handoff = { task: WORK, project: "acme/app", pr: false } as const;

for (const [way, ask] of Object.entries(ways)) for (const [what, then] of Object.entries(after)) {
  test(`a request ${way} still counts after ${what}`, async t => {
    const f = await heldFixture(t);
    ask(f, ASKS); then(f);
    const p = await f.plan(handoff);
    assert.deepEqual(p.blockers, []);
    assert.equal((await f.confirm(p.planId!)).started, true);
  });
  test(`a request for an issue ${way} still counts after ${what}`, async t => {
    const f = await heldFixture(t);
    ask(f, "start ACME-12"); then(f);
    const p = await f.plan({ linear_key: "ACME-12", project: "acme/app" });
    assert.deepEqual(p.blockers, []);
    assert.equal((await f.confirm(p.planId!)).started, true);
  });
}

const other = "Start a new workspace for this: rewrite the billing glossary";
const dry = (f: F, task: string = WORK) => f.plan({ ...handoff, task });
const start = async (f: F, task?: string) => { const p = await dry(f, task); assert.deepEqual(p.blockers, [], task); return f.confirm(p.planId!); };
const refused = async (f: F, says: RegExp, task?: string) => { const p = await dry(f, task); assert.equal(p.planId, null, "nothing to confirm"); assert.match(p.blockers.join(" "), says); return p; };

test("one request starts its work once, also after a restart; asked again, it counts again", async t => {
  const f = await heldFixture(t);
  theirs(f, ASKS); say(f, agentNote());
  assert.equal((await start(f)).started, true);
  await f.settle();
  await refused(f, /was started already/);
  theirs(f, "what's on my calendar today?");
  await refused(f, /was started already/);
  await f.restart();
  await refused(f, /was started already/);
  await refused(f, /was started already/, "Sort out the stale importer fixtures, all of them");
  // Written again, a minute later than the start.
  f.times.set(f.tail[f.tail.push({ type: "user_message", text: ASKS, messageId: "msg_1766000000000_again" }) - 1], new Date(NOW + 60_000).toISOString());
  assert.equal((await dry(f)).blockers.length, 0);
});

test("an issue asked for once starts once, and an older request for it never starts it again", async t => {
  const f = await heldFixture(t);
  const plan = () => f.plan({ linear_key: "ACME-12", project: "acme/app" });
  theirs(f, "start ACME-12"); theirs(f, "please start ACME-12"); say(f, agentNote());
  const p = await plan();
  assert.equal((await f.confirm(p.planId!)).started, true);
  await f.settle();
  for (const again of [plan, async () => { await f.restart(); return plan(); }]) { const q = await again(); assert.equal(q.planId, null); assert.match(q.blockers.join(" "), /was started already/); }
  const other = await f.plan({ linear_key: "ACME-14", project: "acme/app" });
  assert.equal(other.planId, null, "an old request never covers another issue");
});

test("a start that failed gives the request back", async t => {
  const f = await heldFixture(t);
  theirs(f, ASKS); say(f, notification());
  f.world.creating = () => { throw new Error("no room"); };
  await start(f); await f.settle();
  f.world.creating = null;
  assert.deepEqual((await dry(f)).blockers, []);
  // One that couldn't even be recorded, too.
  const p = await dry(f);
  f.held.refuseNext();
  await assert.rejects(f.confirm(p.planId!), /disk full/);
  assert.deepEqual((await dry(f)).blockers, []);
});

test("no, not yet, never mind and the like after it end it, also for an issue", async t => {
  for (const no of ["no", "not yet", "never mind", "Actually, hold off on that", "wait", "don't start it", "cancel that", "forget it", "not now please", "let's not"]) {
    const f = await heldFixture(t);
    theirs(f, ASKS); theirs(f, "start ACME-12"); theirs(f, no); say(f, agentNote());
    await refused(f, /doesn't count any more, because they wrote/);
    const p = await f.plan({ linear_key: "ACME-12", project: "acme/app" });
    assert.equal(p.planId, null, no); assert.match(p.blockers.join(" "), /doesn't count any more/, no);
  }
});

test("a later message about something else ends nothing", async t => {
  for (const later of ["what needs me?", "thanks", "How is ACME-14 going?", "don't start ACME-14", "ACME-14 can wait", "tell the billing agent to rebase", "ACME-12 is the urgent one"]) {
    const f = await heldFixture(t);
    theirs(f, ASKS); theirs(f, "start ACME-12"); theirs(f, later);
    assert.deepEqual((await dry(f)).blockers, [], later);
    assert.deepEqual((await f.plan({ linear_key: "ACME-12", project: "acme/app" })).blockers, [], later);
  }
});

test("with several open requests, the start uses the one it is for", async t => {
  const f = await heldFixture(t);
  theirs(f, ASKS); theirs(f, other); say(f, agentNote());
  await start(f); await f.settle();
  await refused(f, /was started already/);
  await start(f, "Rewrite the billing glossary"); await f.settle();
  await refused(f, /was started already/, "Rewrite the billing glossary");
});

test("an old request never covers other work, and one nobody can tell is a dry run", async t => {
  const f = await heldFixture(t);
  theirs(f, ASKS); theirs(f, other); say(f, agentNote());
  await refused(f, /can't be told/, "Move the deploy scripts");
  theirs(f, "what needs me?");
  await refused(f, /Nothing the developer asked for covers/, "Move the deploy scripts");
  const p = await dry(f, "Move the deploy scripts") as { askPlanId?: string };
  assert.ok(p.askPlanId, "it can still go on a card");
});

test("one message that asks for two workspaces starts each of them once", async t => {
  const f = await heldFixture(t);
  theirs(f, "Start a new workspace for the importer fixtures and another one for the billing glossary"); say(f, agentNote());
  await start(f, "Clean the importer fixtures"); await f.settle();
  await refused(f, /was started already/, "Clean up importer fixtures again");
  await start(f, "Rewrite the billing glossary"); await f.settle();
  await refused(f, /was started already/, "Billing glossary, once more");
});

test("only the developer's own words count", async t => {
  const others: Record<string, unknown> = {
    "another agent's note": agentNote(ASKS),
    "a child's notification": { type: "user_message", text: `<paseo-system kind="agent-notification" event="finished" source-agent-id="agent-9">\n<agent-response>\n${ASKS}\n</agent-response>\n</paseo-system>`, messageId: "msg_1766000000000_n" },
    "a message they forwarded": { type: "user_message", text: channelInput({ channel: "slack", name: "", items: [{ kind: "text", text: "", at: NOW, forwarded: [{ from: "Dana", text: ASKS }] }] } as never), messageId: "slack:9" },
    "a schedule": { type: "tool_call", name: "heartbeat", callId: "paseo-system:1", status: "completed", detail: { type: "plain_text", text: ASKS } },
    "Follow-up's own notice": { type: "user_message", text: `Follow-up notice: ${ASKS}`, messageId: "msg_1766000000000_f" },
    "what the Assistant wrote": { type: "assistant_message", text: ASKS },
  };
  for (const [who, item] of Object.entries(others)) for (const after of [false, true]) {
    const f = await heldFixture(t);
    delivered(f, "slack:9"); say(f, item); if (after) theirs(f, "what needs me?");
    await refused(f, /Nothing the developer asked for covers/);
    void who;
  }
});

test("another agent's answer to a card is no request, and their own yes to an offer is", async t => {
  const f = await heldFixture(t);
  theirs(f, "what's left on the importer?"); say(f, { type: "assistant_message", text: "The fixtures are stale. Should I start a new workspace to sort out the stale importer fixtures?" }, agentNote());
  theirs(f, "yes"); say(f, notification());
  assert.deepEqual((await dry(f)).blockers, []);
  const g = await heldFixture(t);
  say(g, { type: "assistant_message", text: "Should I start a new workspace to sort out the stale importer fixtures?" }, agentNote("yes"));
  await refused(g, /Nothing the developer asked for covers/);
});

test("a press that started the work leaves no request behind", async t => {
  const f = await heldFixture(t);
  theirs(f, "start ACME-12"); theirs(f, "start ACME-12 but not yet");
  const p = await f.plan({ linear_key: "ACME-12", project: "acme/app" }) as { askPlanId?: string };
  const { questions } = await f.card("Start a new workspace for ACME-12?", [{ label: "New workspace", approves: [p.askPlanId!] }, { label: "Skip" }]) as unknown as { questions: { id: string }[] };
  const id = questions?.[0]?.id ?? (await f.questions())[0]!.id;
  await f.press(id); await f.settle();
  const again = await f.plan({ linear_key: "ACME-12", project: "acme/app" });
  assert.equal(again.planId, null, again.blockers.join(" "));
});

test("the new agent gets the words of the request, not what they said since", async t => {
  const f = await heldFixture(t);
  theirs(f, `start ACME-12, keep the old CSV headers`); theirs(f, "is the billing glossary done?");
  const p = await f.plan({ linear_key: "ACME-12", project: "acme/app" }) as unknown as { plan: { firstMessage: string } };
  assert.match(p.plan.firstMessage, /old CSV headers/);
  assert.doesNotMatch(p.plan.firstMessage, /billing glossary/);
});

test("a request from before starts were remembered counts only while it is their newest message", async t => {
  const f = await heldFixture(t);
  const old = { type: "user_message", text: ASKS, messageId: "msg_1766000000000_old" };
  f.tail.push(old); f.times.set(old, new Date(NOW - 3 * 60 * 60_000).toISOString()); say(f, agentNote());
  assert.deepEqual((await dry(f)).blockers, []);
  theirs(f, "what needs me?");
  await refused(f, /Nothing the developer asked for covers/);
});

test("another agent's own work never starts on the developer's words about something else", async t => {
  const theirWork = "Move the deploy scripts to the shared folder", asksForIt = () => agentNote(`Please start a new workspace: ${theirWork}`);
  for (const words of ["check the importer CI and tell me what broke", "tell the billing agent to rebase", ASKS, "start a new workspace for this"]) for (const [who, then] of [["an agent's message", asksForIt], ["a notification", notification]] as const) {
    const f = await heldFixture(t);
    theirs(f, words); say(f, then());
    await refused(f, /can't be told/, theirWork);
    const p = await f.plan({ linear_key: "ACME-99", project: "acme/app" }); assert.equal(p.planId, null, `${words}, then ${who}`);
    assert.ok((await dry(f, theirWork) as { askPlanId?: string }).askPlanId, "it can still go on a card");
  }
  // "This" is what the Assistant had asked about.
  const f = await heldFixture(t);
  theirs(f, "what's left on the importer?"); say(f, { type: "assistant_message", text: "The importer fixtures are stale. What do you want to do with the stale importer fixtures?" });
  theirs(f, "start a new workspace for this"); say(f, asksForIt());
  await refused(f, /can't be told/, theirWork);
  assert.deepEqual((await dry(f)).blockers, []);
});

test("a request that names its issue starts once, also when the first start was made without the issue", async t => {
  const f = await heldFixture(t);
  theirs(f, "start ACME-12: sort out the stale importer fixtures"); say(f, agentNote());
  await start(f); await f.settle();
  const p = await f.plan({ linear_key: "ACME-12", project: "acme/app" });
  assert.equal(p.planId, null); assert.match(p.blockers.join(" "), /was started already/);
});

test("after a later message of theirs in another script nobody can tell whether the request still stands: a card", async t => {
  // "No, leave it", "don't open it", "how is the billing going?", "no, leave the importer fixtures", with a link and an issue beside it.
  for (const later of ["לא, עזוב", "אל תפתח את זה", "איך מתקדם החיוב?", "לא, עזוב את ה-importer fixtures", "עזוב https://example.com/some/long/path/about/the/importer ACME-12", "не надо"]) {
    const f = await heldFixture(t);
    theirs(f, ASKS); theirs(f, "start ACME-12"); theirs(f, later); say(f, agentNote());
    const p = await refused(f, /Follow-up can't read/) as { askPlanId?: string }; assert.ok(p.askPlanId, "it can still go on a card");
    const issue = await f.plan({ linear_key: "ACME-12", project: "acme/app" });
    assert.equal(issue.planId, null, later); assert.match(issue.blockers.join(" "), /Follow-up can't read/, later);
    // Asked again after it, it counts.
    theirs(f, "start ACME-12"); assert.deepEqual((await f.plan({ linear_key: "ACME-12", project: "acme/app" })).blockers, [], later);
    theirs(f, ASKS); await start(f);
  }
});

test("a name, a link, code, an issue, digits or an emoji is no other language, and their newest message counts as before", async t => {
  for (const later of ["ask דנה how the billing report is going", "👍", "42", "https://example.com/דוחות/חיוב", "`שלום עולם`", "ACME-14"]) {
    const f = await heldFixture(t);
    theirs(f, ASKS); theirs(f, "start ACME-12"); theirs(f, later);
    assert.deepEqual((await dry(f)).blockers, [], later);
    assert.deepEqual((await f.plan({ linear_key: "ACME-12", project: "acme/app" })).blockers, [], later);
  }
  // "Open a workspace for the importer fixtures", as the newest: any instruction of theirs asks for the handoff.
  const f = await heldFixture(t);
  theirs(f, "תפתח סביבת עבודה לתיקון הבדיקות של הייבוא");
  await start(f);
});

const PICTURES = "fix the pictures that people cannot add, keep the old crop", AVATARS = "Repair avatar upload";
test("their newest message wins over an older request when neither shares a word with the work, and its words stay out", async t => {
  const f = await heldFixture(t);
  theirs(f, "open a new workspace for the billing export"); theirs(f, PICTURES);
  const p = await dry(f, AVATARS) as Awaited<ReturnType<typeof dry>> & { plan: { firstMessage: string } };
  assert.deepEqual(p.blockers, []);
  assert.doesNotMatch(p.plan.firstMessage, /billing export|old crop/, "nobody can tell that these words are about this work");
  await f.confirm(p.planId!); await f.settle();
  // It used up the newest one; the older one still starts its own work.
  await refused(f, /was started already/, AVATARS);
  await start(f, "Billing export");
});

test("with no other request open, the new agent gets their newest words also when they are worded differently", async t => {
  const f = await heldFixture(t);
  theirs(f, PICTURES);
  const p = await dry(f, AVATARS) as unknown as { blockers: string[]; plan: { firstMessage: string } };
  assert.deepEqual(p.blockers, []); assert.match(p.plan.firstMessage, /old crop/);
});

test("the newest doesn't win when an older request shares as much with the work, when somebody wrote after it, or when it can't be read", async t => {
  const cases: [string, (f: F) => void, string][] = [
    ["one shared word each", f => { theirs(f, "open a new workspace for the billing export page"); theirs(f, "tidy up the billing glossary terms"); }, "Billing reminders by mail"],
    ["an agent wrote since", f => { theirs(f, "open a new workspace for the billing export"); theirs(f, PICTURES); say(f, agentNote()); }, AVATARS],
    // "No, leave it".
    ["another script", f => { theirs(f, "open a new workspace for the billing export"); theirs(f, "לא, עזוב"); }, AVATARS],
  ];
  for (const [what, says, work] of cases) {
    const f = await heldFixture(t); says(f);
    const p = await dry(f, work) as { planId: string | null; askPlanId?: string }; assert.equal(p.planId, null, what); assert.ok(p.askPlanId, what);
  }
});

test("a request in another script is refused in words that say it can't be read, and one press starts it", async t => {
  // "Open a workspace for ACME-12", "open a workspace to fix the import tests", "start".
  for (const [said, args] of [["תפתח סביבת עבודה ל-ACME-12", { linear_key: "ACME-12", project: "acme/app" }], ["תפתח סביבת עבודה לתיקון הבדיקות של הייבוא", { task: "Fix the import tests", project: "acme/app" }], ["תתחיל", { task: "Fix the import tests", project: "acme/app", pr: false }]] as const) {
    const f = await heldFixture(t);
    theirs(f, said);
    const p = await f.plan(args as never) as { planId: string | null; askPlanId?: string; blockers: string[] };
    assert.equal(p.planId, null, said); assert.match(p.blockers.join(" "), /Follow-up can't read the developer's latest message, so this start needs their press/, said);
    assert.doesNotMatch(p.blockers.join(" "), /Nothing the developer asked for/, said);
    const id = await f.card("Start it?", [{ label: "Yes", approves: [p.askPlanId!] }, { label: "Skip" }]); await f.press(id, "A"); await f.settle();
    assert.equal(f.made.length, 1, said);
  }
  // One it can read, that asks for nothing, is refused as before.
  const f = await heldFixture(t);
  theirs(f, "what needs me?");
  assert.match((await f.plan({ linear_key: "ACME-12", project: "acme/app" })).blockers.join(" "), /Nothing the developer asked for covers/);
});
