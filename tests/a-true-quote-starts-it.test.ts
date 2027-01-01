import test from "node:test";
import assert from "node:assert/strict";
import { findQuote, lastQuestion, type Chat } from "../server/open-requests";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { heldFixture, NOW } from "./support/held-plans";
import { channelInput } from "../shared/channel";
import { typedId } from "./support/typed";
import { agentActor, DEVELOPER } from "../shared/actor";

// Invariant a-true-quote-starts-it: the Assistant starts what the developer asked for on their own words, quoted, however
// they arrived and whatever came after. Follow-up checks where the words stand, never what they mean. Invented data only.

type F = Awaited<ReturnType<typeof heldFixture>>;
type Reply = { planId: string | null; askPlanId?: string; blockers: string[]; said?: { text: string; at: string | null }; plan: { firstMessage: string } };
const HOUR = 60 * 60_000;
const WORK = "Go over the importer fixtures and sort out the stale ones";
const QUOTE = "go over the importer fixtures and sort out the stale ones";
const agentNote = (text = "Q4 is answered, carry on.") => ({ type: "tool_call", name: "agent_message", callId: "paseo-agent-message:n1", status: "completed", agentMessage: { event: "message", text, sender: { id: "agent-9", title: "Acme importer" } }, detail: { type: "plain_text", text } });
const notification = (text = "Start a new workspace for the billing docs") => ({ type: "user_message", text: `<paseo-system kind="agent-notification" event="finished" source-agent-id="agent-9">\nAgent agent-9 finished.\n<agent-response>\n${text}\n</agent-response>\n</paseo-system>`, messageId: "msg_1766000000000_n" });
const replied = (text: string) => ({ type: "assistant_message", text });

/** Adds an entry to the Assistant's chat, written that long ago. A line's message is in Follow-up's list of what it delivered for them. */
function say(f: F, ago: number, item: object) {
  const at = new Date(NOW - ago).toISOString(), id = (item as { messageId?: string }).messageId;
  if (id && /^(?:slack|telegram):/.test(id)) f.ledger.push({ agentId: f.parts.assistant, messageId: id, at, by: "developer" });
  f.times.set(item, at); f.tail.push(item);
}
const theirs = (f: F, text: string, ago = 30 * 60_000) => say(f, ago, { type: "user_message", text, messageId: typedId() });
const line = (channel: "slack" | "telegram", items: object[]) => channelInput({ channel, name: "", items: items.map(i => ({ at: NOW, ...i })) } as never);
const slack = (text: string, more: object = {}) => line("slack", [{ kind: "text", text, ...more }]);

const plan = (f: F, args: Record<string, unknown>) => f.plan({ project: "acme/app", ...args }) as Promise<unknown> as Promise<Reply>;
const work = (f: F, asked?: string, task = WORK) => plan(f, { task, pr: false, ...(asked === undefined ? {} : { asked }) });
const issue = (f: F, key: string, asked?: string) => plan(f, { linear_key: key, ...(asked === undefined ? {} : { asked }) });
async function starts(f: F, p: Promise<Reply>, why = "") { const r = await p; assert.deepEqual(r.blockers, [], why); assert.equal((await f.confirm(r.planId!)).started, true, why); await f.settle(); return r; }
/** Refused, in these words, and it can still go on a card. */
async function card(p: Promise<Reply>, says: RegExp, why = "") { const r = await p; assert.equal(r.planId, null, why || "nothing to confirm"); assert.match(r.blockers.join(" "), says, why); assert.ok(r.askPlanId, `${why}: it can go on a card`); return r; }

test("asked in the middle of a turn on Slack, other messages after it, started 17 hours later", async t => {
  const f = await heldFixture(t);
  theirs(f, "what needs me?", 18 * HOUR);
  say(f, 17.5 * HOUR, { type: "tool_call", name: "Bash", callId: "c1", status: "completed", detail: { type: "shell", command: "ls" } });
  say(f, 17 * HOUR, { type: "user_message", text: slack(`Could you ${QUOTE}? In its own place please`), messageId: "slack:1" });
  say(f, 17 * HOUR, { type: "tool_call", name: "Read", callId: "c2", status: "completed", detail: { type: "read" } });
  say(f, 16 * HOUR, replied("Will do, once the release is out."));
  theirs(f, "is the billing glossary done?", 9 * HOUR); say(f, 8 * HOUR, agentNote()); say(f, 2 * HOUR, notification()); theirs(f, "ok thanks", HOUR);
  await f.restart();
  await card(work(f, "please open a workspace for the importer today"), /aren't in any message the developer wrote here/, "invented");
  const p = await starts(f, work(f, QUOTE));
  assert.equal(f.made.length, 1);
  assert.match(p.said!.text, /^Could you go over .* In its own place please$/, "the whole message comes back");
  assert.equal(p.said!.at, new Date(NOW - 17 * HOUR).toISOString());
});

const ways: Record<string, (text: string) => object> = {
  "typed in Paseo": text => ({ text, messageId: "msg_1766000000000_typed" }),
  "from Slack": text => ({ text: slack(text), messageId: "slack:2" }),
  "from Telegram": text => ({ text: line("telegram", [{ kind: "text", text }]), messageId: "telegram:1" }),
  "by voice": text => ({ text: line("telegram", [{ kind: "voice", text, seconds: 12 }]), messageId: "telegram:2" }),
};
for (const [way, message] of Object.entries(ways)) test(`words ${way} start work and an issue, whatever came after`, async t => {
  for (const after of [agentNote(), notification(), { type: "user_message", text: "what's on my calendar today?", messageId: "msg_1766000000000_later" }, { type: "user_message", text: "no, not that one", messageId: "msg_1766000000000_no" }]) {
    const f = await heldFixture(t);
    say(f, 5 * HOUR, { type: "user_message", ...message(`${WORK}. Also start ACME-12 when you can`) }); say(f, HOUR, after);
    await starts(f, work(f, QUOTE)); await starts(f, issue(f, "ACME-12", "start ACME-12 when you can"));
    assert.equal(f.made.length, 2);
  }
});

test("spaces, quote marks, case and Slack's own marks don't make a true quote fail", async t => {
  const wrote = "Please *go over* the importer\u2019s   fixtures &amp; sort out\nthe “stale” ones";
  for (const asked of ["go over the importer's fixtures & sort out the \"stale\" ones", "GO OVER THE IMPORTER’S FIXTURES", "“fixtures & sort out the stale ones”"]) {
    const f = await heldFixture(t);
    theirs(f, wrote);
    assert.deepEqual((await work(f, asked)).blockers, [], asked);
  }
});

test("a quote that isn't theirs, or that they never wrote as one, is a card", async t => {
  const f = await heldFixture(t);
  theirs(f, `Please ${QUOTE}, but not today`);
  await card(work(f, "go over the billing fixtures and sort them"), /aren't in any message/, "other words");
  await card(work(f, "importer fixtures and"), /aren't in any message/, "three words of a longer message");
  await card(work(f, "go over importer fixtures sort stale ones"), /aren't in any message/, "words left out");
  await card(work(f, "… \"\" !"), /aren't in any message/, "no words");
});

test("words of anybody else never count, also inside the developer's own message", async t => {
  const others: Record<string, object> = {
    "another agent's message": agentNote(QUOTE),
    "a notification": notification(QUOTE),
    "a schedule": { type: "tool_call", name: "heartbeat", callId: "paseo-system:1", status: "completed", detail: { type: "plain_text", text: QUOTE } },
    "Follow-up's notice": { type: "user_message", text: `Follow-up notice: ${QUOTE}`, messageId: "msg_1766000000000_f" },
    "what the Assistant wrote": replied(QUOTE),
    "a forwarded message": { type: "user_message", text: slack("", { forwards: [{ by: "Dana", where: null, at: null, text: QUOTE }] }), messageId: "slack:9" },
    "a forwarded part": { type: "user_message", text: slack("look at this one", { forwards: [{ by: "Dana", where: null, at: null, text: QUOTE }] }), messageId: "slack:10" },
    "a pasted block": { type: "user_message", text: `what do you make of this?\n<pasted_content id="a1">\n${QUOTE}\n</pasted_content id="a1">\nthanks`, messageId: "msg_1766000000000_p" },
    "a quoted line": { type: "user_message", text: `> ${QUOTE}\nno idea what Dana means here`, messageId: "msg_1766000000000_q" },
  };
  for (const [who, item] of Object.entries(others)) for (const since of [false, true]) {
    const f = await heldFixture(t);
    say(f, HOUR, item); if (since) theirs(f, "what needs me?");
    await card(work(f, QUOTE), /Nothing started/, who);
  }
  // The Assistant's own words, which they put in quote marks.
  const f = await heldFixture(t);
  say(f, 2 * HOUR, replied(`I could ${QUOTE}.`)); theirs(f, `you wrote "I could ${QUOTE}." What is that about?`);
  await card(work(f, QUOTE), /isn't the developer's own/);
  // A quote never runs from their words into somebody else's.
  const g = await heldFixture(t);
  theirs(g, "please go over the\n> importer fixtures and sort");
  await card(work(g, "go over the importer fixtures and sort"), /Nothing started/);
});

test("a program's message without a mark of its own is a card, the Assistant's own continue note first", async t => {
  // Smart Session sends the note the Assistant wrote itself before a compaction, as a plain message.
  const note = `Go on with the list: ${QUOTE}, then the release notes.`;
  const cases: Record<string, (f: F) => object> = {
    "its own continue note": () => ({ text: note, messageId: "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55" }),
    "the note with an id like the app's": f => { f.world.sent = { ids: [], texts: [note] }; return { text: note, messageId: typedId() }; },
    "the note as one part of a message": f => { f.world.sent = { ids: [], texts: [note] }; return { text: `morning!\n\n${note}`, messageId: typedId() }; },
    "a message Defer sent later": f => { f.world.sent = { ids: ["defer-1"], texts: [] }; return { text: QUOTE, messageId: "defer-1" }; },
    "a message without an id": () => ({ text: QUOTE }),
    "a line's message that Follow-up has no record of": () => ({ text: slack(QUOTE), messageId: "other:1" }),
  };
  for (const [what, message] of Object.entries(cases)) for (const since of [false, true]) {
    const f = await heldFixture(t);
    say(f, HOUR, { type: "user_message", ...message(f) }); if (since) theirs(f, "what needs me?");
    const known = f.world.sent!.ids.length + f.world.sent!.texts.length > 0;
    const p = await card(work(f, QUOTE), known ? /isn't the developer's own/ : /can't tell who wrote all of that message.*says nothing about whether the developer asked/, what);
    if (!known) assert.doesNotMatch(p.blockers.join(" "), /isn't the developer's own|aren't in any message/, what);
    // Their own message with the same words still counts.
    if (!f.world.sent!.texts.length) { theirs(f, `Could you ${QUOTE}?`); await starts(f, work(f, QUOTE), what); }
  }
});

test("when nobody can tell who sent a message, that is the reason, never that it isn't theirs", async t => {
  const f = await heldFixture(t);
  theirs(f, WORK); f.world.sent = null;
  const p = await card(work(f, QUOTE), /couldn't read the whole chat/);
  assert.doesNotMatch(p.blockers.join(" "), /isn't the developer's own|aren't in any message/);
});

/** Sent with Dictation's Send, with `box` in the field before it: no id of the app's, and Follow-up has no record of it. */
const spoke = (f: F, words: string, box = "", ago = HOUR) => { f.world.dictated = [words]; say(f, ago, { type: "user_message", text: box + words, messageId: "0f0e0d0c-ceea-467f-a0e6-9d2c1f3b7a55" }); };

test("sent with Dictation, only a message that is all recorded words starts something", async t => {
  const f = await heldFixture(t);
  spoke(f, QUOTE);
  await starts(f, work(f, QUOTE));
  // What else stood in the box can turn them around, also when every quoted word was recorded.
  for (const box of ["please don't ", "tidy up the billing glossary first, "]) for (const since of [false, true]) {
    const g = await heldFixture(t);
    spoke(g, QUOTE, box); if (since) theirs(g, "what needs me?");
    const p = await card(work(g, QUOTE), /can't tell who wrote all of that message.*says nothing about whether the developer asked/, box);
    assert.doesNotMatch(p.blockers.join(" "), /isn't the developer's own|aren't in any message/, box);
    assert.equal(g.made.length, 0);
  }
  // A short one is no answer either.
  const h = await heldFixture(t);
  say(h, 2 * HOUR, replied("Nobody owns ACME-12 yet. Should I start a workspace for it?")); spoke(h, "yes", "not yet, or ");
  await card(issue(h, "ACME-12", "yes"), /can't tell who wrote all of that message/);
});

test("a message that may be theirs stands between: a yes after it answers no older question", async t => {
  const ask = "Nobody owns ACME-12 yet. Should I start a workspace for it?";
  const between: Record<string, (f: F) => void> = {
    "sent with Dictation while more stood in the box": f => spoke(f, "thanks", "not yet, "),
    "one that nobody has a record of": f => say(f, HOUR, { type: "user_message", text: "leave that one", messageId: "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55" }),
  };
  for (const [what, says] of Object.entries(between)) {
    const f = await heldFixture(t);
    say(f, 2 * HOUR, replied(ask)); says(f); theirs(f, "yes");
    await card(issue(f, "ACME-12", "yes"), /counts only as the answer to a question/, what);
  }
  const f = await heldFixture(t);
  say(f, 2 * HOUR, replied(ask)); theirs(f, "yes");
  await starts(f, issue(f, "ACME-12", "yes"), "with nothing between");
});

test("a message whose time or order nobody knows starts nothing, one sent again counts where they first sent it", async t => {
  const ID = `msg_${NOW - 3 * HOUR}_abc123`, first = { type: "user_message", text: QUOTE, messageId: ID }, again = { ...first, messageId: `smart-session-resend-8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55-${ID}` };
  // Its first row is gone from the chat, and they wrote something else before it was sent again.
  const lost = await heldFixture(t);
  theirs(lost, "leave the importer alone", 2 * HOUR); say(lost, HOUR, { ...again });
  await card(work(lost, QUOTE), /can't tell who wrote all of that message, or when/);
  // Nothing of theirs since: it counts.
  const alone = await heldFixture(t);
  theirs(alone, "what needs me?", 4 * HOUR); say(alone, HOUR, { ...again });
  const p = await starts(alone, work(alone, QUOTE));
  assert.equal(p.said!.at, new Date(NOW - 3 * HOUR).toISOString(), "when they pressed Send");
  // Its first row is there: that one speaks, and the two are one request.
  const both = await heldFixture(t);
  say(both, 3 * HOUR, { ...first }); theirs(both, "what needs me?", 2 * HOUR); say(both, HOUR, { ...again });
  await starts(both, work(both, QUOTE));
  await card(work(both, QUOTE), /was started already/);
  // A row without a time.
  const chat: Chat = { agentId: "a1", pages: async function* () { yield { entries: [{ seqStart: 1, item: { type: "user_message", text: QUOTE, messageId: typedId() } }], start: true } as never; } };
  assert.equal((await findQuote(QUOTE, [chat], { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false }, NOW)).kind, "unsure");
});

test("the words on a card aren't theirs, what they typed on it is", async t => {
  const f = await heldFixture(t);
  const id = await f.card("Go over the importer fixtures and sort out the stale ones?", [{ label: "Not now" }, { label: "Skip" }]);
  await f.press(id, "A", "rather tidy up the billing glossary first"); await f.settle();
  await card(work(f, QUOTE), /Nothing started/);
  assert.deepEqual((await work(f, "tidy up the billing glossary first", "Tidy the billing glossary")).blockers, []);
  // Beside a pick too, a line they quoted or pasted is somebody else's, as in a chat message.
  for (const [i, note] of [`> ${QUOTE}`, `<pasted_content id="a1"> ${QUOTE} </pasted_content id="a1">`].entries()) {
    const g = await heldFixture(t), card2 = await g.card(`Is anything left for the importer, part ${i}?`, [{ label: "Not now" }, { label: "Skip" }]);
    await g.press(card2, "A", note); await g.settle();
    await card(work(g, QUOTE), /Nothing started/, note);
  }
});

test("a yes that replies to an older message or to an agent's is about that, not the Assistant's newest question", async t => {
  const about = { "an older message": { words: "The billing docs are done. Publish them?", posts: [] }, "an agent's message": { words: "", posts: [{ agentId: "agent-9", label: "Billing", text: "Shall I publish the docs?" }] } };
  for (const channel of ["slack", "telegram"] as const) for (const [what, thread] of Object.entries(about)) {
    const f = await heldFixture(t);
    say(f, HOUR, replied("Nobody owns ACME-12 yet. Should I start a workspace for it?"));
    say(f, HOUR / 2, { type: "user_message", text: line(channel, [{ kind: "text", text: "yes", thread }]), messageId: `${channel}:9` });
    await card(issue(f, "ACME-12", "yes"), /counts only as the answer to a question/, `${channel}, ${what}`);
  }
  // Without a reply it answers the question.
  const f = await heldFixture(t);
  say(f, HOUR, replied("Nobody owns ACME-12 yet. Should I start a workspace for it?"));
  say(f, HOUR / 2, { type: "user_message", text: slack("yes"), messageId: "slack:9" });
  await starts(f, issue(f, "ACME-12", "yes"));
});

test("a short whole message counts only as the answer to a question right before it, for what was asked", async t => {
  const ask = "Nobody owns ACME-12 yet. Should I start a workspace for it?";
  const yes = await heldFixture(t);
  say(yes, HOUR, replied(ask)); theirs(yes, "yes");
  await card(issue(yes, "ACME-14", "yes"), /answers a question about ACME-12, not ACME-14/);
  await starts(yes, issue(yes, "ACME-12", "yes"));
  await card(issue(yes, "ACME-12", "yes"), /was started already/);
  const cases: [string, (f: F) => void][] = [
    ["no question", f => { say(f, HOUR, replied("ACME-12 is still open.")); theirs(f, "yes"); }],
    ["a message of theirs in between", f => { say(f, HOUR, replied(ask)); theirs(f, "hmm, let me look"); theirs(f, "yes"); }],
    ["nothing before it", f => { theirs(f, "yes"); }],
  ];
  for (const [what, says] of cases) { const f = await heldFixture(t); says(f); await card(issue(f, "ACME-12", "yes"), /counts only as the answer to a question/, what); }
  // Not the whole message, and an issue they name themselves.
  const part = await heldFixture(t);
  say(part, HOUR, replied(ask)); theirs(part, "yes, tomorrow maybe, let me think about it");
  await card(issue(part, "ACME-12", "yes"), /aren't in any message/);
  const named = await heldFixture(t);
  theirs(named, "start ACME-12");
  await card(issue(named, "ACME-14", "start ACME-12"), /Nothing started/);
  assert.deepEqual((await issue(named, "ACME-12", "start ACME-12")).blockers, []);
});

test("a yes sent before the question stood there in full answers nothing", async t => {
  const ask = "Nobody owns ACME-12 yet. Should I start a workspace for it?", asks = { type: "tool_call", name: "mcp__follow-up__needs_you", callId: "c9", status: "completed", detail: { input: { ask } } };
  // The row's time is its last part's: here it came after they pressed Send, or while the message was on its way to their screen.
  const cases: [string, (f: F) => void][] = [
    ["the text was still being written", f => { say(f, 29 * 60_000, replied(ask)); theirs(f, "yes"); }],
    ["the text had just come", f => { say(f, 30 * 60_000 + 500, replied(ask)); theirs(f, "yes"); }],
    ["the card wasn't there yet", f => { say(f, HOUR, replied("Looking at it.")); say(f, 29 * 60_000, asks); theirs(f, "yes"); }],
    ["an older question, and a text still being written", f => { say(f, HOUR, replied(ask)); say(f, 29 * 60_000, replied("And ACME-14 is stuck.")); theirs(f, "yes"); }],
    ["a Reply to another row", f => { say(f, HOUR, replied(ask)); theirs(f, 'Reply about "Billing docs" (a question; Q3). It\'s still open.\nIt says: Publish them?\nyes'); }],
  ];
  for (const [what, says] of cases) { const f = await heldFixture(t); says(f); await card(issue(f, "ACME-12", "yes"), /counts only as the answer to a question/, what); assert.equal(f.made.length, 0, what); }
  const there = await heldFixture(t);
  say(there, HOUR, asks); theirs(there, "yes");
  await starts(there, issue(there, "ACME-12", "yes"), "the card was there");
  // The confirm reads it again, with the words it was given.
  const f = await heldFixture(t);
  theirs(f, "start ACME-12 as soon as you can", 2 * HOUR); say(f, 29 * 60_000, replied(ask)); theirs(f, "yes");
  const p = await issue(f, "ACME-12", "start ACME-12 as soon as you can");
  await assert.rejects(f.parts.overseer.act(f.paseo, f.parts.assistant, "start_workspace", { confirm: true, planId: p.planId, asked: "yes" }), /counts only as the answer to a question/);
  assert.equal(f.made.length, 0);
});

test("one message starts several, each once, also after a restart; written again it counts again", async t => {
  const f = await heldFixture(t), both = "start ACME-12 and ACME-14 today please";
  theirs(f, both, 2 * HOUR);
  await starts(f, issue(f, "ACME-12", both)); await starts(f, issue(f, "ACME-14", both));
  for (const again of [async () => undefined, () => f.restart()]) { await again(); for (const key of ["ACME-12", "ACME-14"]) await card(issue(f, key, both), /was started already/, key); }
  assert.equal(f.made.length, 2);
  // The same words in a later message are a new request.
  theirs(f, both, -60_000);
  await starts(f, issue(f, "ACME-12", both));
  assert.equal(f.made.length, 3);
});

test("work without an issue: other words of the message start other work, the same words or the same task never twice", async t => {
  const f = await heldFixture(t);
  theirs(f, `${WORK}, and in another one rewrite the whole billing glossary`);
  await starts(f, work(f, QUOTE));
  await card(work(f, QUOTE, "Clean the importer once more"), /was started already.*It is "/, "same words");
  await card(work(f, "sort out the stale ones", "Stale fixtures"), /was started already/, "part of them");
  await card(work(f, "rewrite the whole billing glossary"), /was started already/, "the same task");
  await starts(f, work(f, "rewrite the whole billing glossary", "Rewrite the billing glossary"));
});

test("the last question of a long text is found in one walk over it", () => {
  assert.equal(lastQuestion("Shall I? I read acme.ts first. Should I start ACME-12 in v2.1 of acme.ts?\nTell me."), "Should I start ACME-12 in v2.1 of acme.ts?");
  assert.equal(lastQuestion("Nothing to ask. ?"), null);
  const long = "word ".repeat(200_000), from = performance.now();
  assert.equal(lastQuestion(long), null);
  assert.ok(performance.now() - from < 2_000, "a text without a question isn't read again from every letter");
});

test("the start remembers the line and thread of the message that was quoted, not of the newest one", async t => {
  const f = await heldFixture(t);
  theirs(f, slack(`Could you ${QUOTE}?`, { thread: { id: "1700000000.000100", words: "", posts: [] } }), 3 * HOUR);
  theirs(f, line("telegram", [{ kind: "text", text: "ok thanks" }]), HOUR);
  const p = await work(f, QUOTE), out = await f.confirm(p.planId!) as unknown as { dispatchId: string; note: string };
  await f.settle();
  assert.deepEqual((f.handed as { dispatchId: string; origin: unknown }[]).find(h => h.dispatchId === out.dispatchId)?.origin, { channel: "slack", thread: "1700000000.000100" });
  assert.match(out.note, /Follow-up tells the developer on Slack/);
  const g = await heldFixture(t);
  theirs(g, `Could you ${QUOTE}?`); await starts(g, issue(g, "ACME-12", QUOTE));
  assert.deepEqual(g.handed, [], "asked in Paseo: the chat's own row says it");
});

test("two starts at the same moment on one quote make one workspace", async t => {
  const f = await heldFixture(t);
  theirs(f, "start ACME-12 as soon as you can");
  const plans = await Promise.all([1, 2].map(() => issue(f, "ACME-12", "start ACME-12 as soon as you can")));
  const out = await Promise.allSettled(plans.map(p => f.confirm(p.planId!))); await f.settle();
  assert.equal(out.filter(o => o.status === "fulfilled").length, 1);
  assert.match(String((out.find(o => o.status === "rejected") as PromiseRejectedResult).reason), /was started already|already/);
  assert.equal(f.made.length, 1);
});

test("a start that failed gives the words back", async t => {
  const f = await heldFixture(t);
  theirs(f, WORK);
  f.world.creating = () => { throw new Error("no room"); };
  const p = await work(f, QUOTE); await f.confirm(p.planId!); await f.settle();
  f.world.creating = null;
  const q = await work(f, QUOTE); assert.deepEqual(q.blockers, []);
  f.held.refuseNext();
  await assert.rejects(f.confirm(q.planId!), /disk full/);
  await starts(f, work(f, QUOTE));
});

test("what an older version remembered still counts, and words from before anything was remembered are a card", async t => {
  const f = await heldFixture(t, { since: NOW - 3 * HOUR });
  theirs(f, "start ACME-12 as soon as you can", 2 * HOUR); theirs(f, "start ACME-14 as soon as you can", 5 * HOUR);
  const path = join(f.root, "asked-starts.json"), kept = JSON.parse(await readFile(path, "utf8"));
  // As 2.12.0-beta.7 wrote it: the whole message, by its words.
  kept.uses = [{ by: "old-start", id: (f.tail[0] as { messageId: string }).messageId, hash: "x", at: NOW - HOUR, key: "ACME-12", words: ["importer"] }];
  await writeFile(path, JSON.stringify(kept)); await f.restart();
  await card(issue(f, "ACME-12", "start ACME-12 as soon as you can"), /was started already/);
  await card(issue(f, "ACME-14", "start ACME-14 as soon as you can"), /before Follow-up began to remember/);
});

test("a version before this one can still read what was used", async t => {
  const f = await heldFixture(t);
  theirs(f, "start ACME-12 as soon as you can"); theirs(f, `Could you ${QUOTE}?`);
  await starts(f, issue(f, "ACME-12", "start ACME-12 as soon as you can")); await starts(f, work(f, QUOTE));
  // 2.12.0-beta.8 to beta.11 read the whole file at once: one entry they refuse, and they forget every start.
  const beta11 = z.object({ version: z.literal(1), since: z.number().nullable(), uses: z.array(z.object({ by: z.string(), id: z.string().nullable(), hash: z.string(), at: z.number(), key: z.string(), words: z.array(z.string()), open: z.literal(true).optional() })) });
  assert.equal(beta11.parse(JSON.parse(await readFile(join(f.root, "asked-starts.json"), "utf8"))).uses.length, 2);
});

test("a chat that can't be read is said so, never that they didn't ask", async t => {
  const f = await heldFixture(t);
  theirs(f, WORK); f.world.chat = "fails";
  const p = await card(work(f, QUOTE), /couldn't read the whole chat/);
  assert.doesNotMatch(p.blockers.join(" "), /aren't in any message|didn't ask/);
});

/** A chat read back in these pages, newest first. `whole` false: Paseo says there is more, and gives no way to it. */
const paged = (pages: object[][], whole = true): Chat => ({ agentId: "agent-1", async *pages(want) { let seq = 5 * QUOTE.length; for (const [i, page] of pages.entries()) { if (want() <= 0) return; seq -= page.length; yield { entries: page.map((item, j) => ({ seqStart: seq + j, item, timestamp: new Date(NOW - (i + 1) * HOUR).toISOString() })), start: whole && i === pages.length - 1 } as never; } } });
const user = (text: string) => ({ type: "user_message", text, messageId: typedId() });
const none = { ledger: async () => [] } as never;

test("words in quote marks are the Assistant's however far back it said them", async () => {
  const theirsLast = [user("what needs me?"), replied("Nothing now."), user(`You said "${QUOTE}". Why?`)];
  assert.equal((await findQuote(QUOTE, [paged([theirsLast, [replied(`I could ${QUOTE}.`)]])], none, NOW)).kind, "others");
  assert.equal((await findQuote(QUOTE, [paged([theirsLast, [user("morning")]])], none, NOW)).kind, "found", "nobody else said them");
  for (const said of [`\u2018${QUOTE}\u2019`, `'${QUOTE}'`, `\u2018the agents\u2019 list, then ${QUOTE}\u2019`]) {
    const inside = said.slice(1, -1), quoting = [user(`You wrote ${said}. Why?`)];
    assert.equal((await findQuote(QUOTE, [paged([quoting, [replied(`I could do this: ${inside}.`)]])], none, NOW)).kind, "others", said);
    assert.equal((await findQuote(QUOTE, [paged([quoting, [user("morning")]])], none, NOW)).kind, "found", said);
  }
  // An apostrophe is no quote mark: these are their own words, though the Assistant said the same before.
  const own = "Go over the agents' fixtures and sort out the stale ones, the users' too, and don't stop";
  assert.equal((await findQuote("fixtures and sort out the stale ones", [paged([[user(own)], [replied(`Shall I? ${own}`)]])], none, NOW)).kind, "found");
});

test("how far back it looks doesn't depend on where a page ends", async () => {
  const old = { seqStart: 1, item: user(WORK), timestamp: new Date(NOW - 15 * 24 * HOUR).toISOString() }, late = { seqStart: 2, item: user("what needs me?"), timestamp: new Date(NOW - HOUR).toISOString() };
  const chat = (...pages: object[][]): Chat => ({ agentId: "agent-1", async *pages() { for (const [i, entries] of pages.entries()) yield { entries, start: i === pages.length - 1 } as never; } });
  for (const c of [chat([old, late]), chat([late], [old])]) {
    const found = await findQuote(QUOTE, [c], none, NOW);
    assert.equal(found.kind, "none"); assert.ok(found.kind === "none" && found.back !== null, "it says since when it looked");
  }
});

test("a chat that ends before its beginning wasn't read whole", async () => {
  assert.equal((await findQuote(QUOTE, [paged([[user("what needs me?")]], false)], none, NOW)).kind, "unread");
  assert.equal((await findQuote(QUOTE, [paged([[user(`You said "${QUOTE}". Why?`)]], false)], none, NOW)).kind, "unread");
});

test("the words count in the chats it had as earlier agents, where Paseo has them stored", async t => {
  const f = await heldFixture(t);
  const said = { type: "user_message", text: WORK, messageId: "msg_1766000000000_old" };
  f.world.before = { "agent-old": [said] }; f.times.set(said, new Date(NOW - 20 * HOUR).toISOString());
  theirs(f, "what needs me?");
  const path = join(f.root, "overseer.json"), state = JSON.parse(await readFile(path, "utf8"));
  await writeFile(path, JSON.stringify({ ...state, before: ["agent-old"] })); await f.restart();
  f.world.storedChats = false;
  await card(work(f, QUOTE), /couldn't read the whole chat/, "never read where that would wake it");
  f.world.storedChats = true;
  await starts(f, work(f, QUOTE));
});

test("its own idea is a card with one press, unless the developer set that it does those", async t => {
  const f = await heldFixture(t);
  theirs(f, "start a new workspace for the importer fixtures");
  const p = await card(work(f), /pass their own words in asked/);
  const id = await f.card("Sort out the importer fixtures?", [{ label: "Yes", approves: [p.askPlanId!] }, { label: "Skip" }]);
  await f.press(id, "A"); await f.settle();
  assert.equal(f.made.length, 1);
  f.world.ownIdeas = "do";
  await starts(f, issue(f, "ACME-14"));
  await card(issue(f, "ACME-14"), /was started already/);
  // Its card is no longer the only way, so neither text sends it there without the id a card needs.
  for (const file of ["server/overseer-prompt.md", "server/mcp.mjs"]) assert.match(await readFile(join(import.meta.dirname, "..", file), "utf8"), /askPlanId`? it returns/, file);
  // Words that aren't theirs are never its own idea.
  await card(issue(f, "ACME-16", "please start ACME-16 for me now"), /aren't in any message/);
});

test("a press on a card without a held plan counts for its issue until it is used, and the newest answer wins", async t => {
  const f = await heldFixture(t);
  const ask = () => f.card("Start a new workspace for ACME-12?", [{ label: "New workspace" }, { label: "Not now" }]);
  const first = await ask(); await f.press(first, "A"); await f.settle();
  theirs(f, "what's on my calendar today?"); say(f, 0, agentNote());
  await card(issue(f, "ACME-14"), /pass their own words/);
  await starts(f, issue(f, "ACME-12"));
  await card(issue(f, "ACME-12"), /Nothing started|started/);
  const g = await heldFixture(t);
  const no = await g.card("Start a new workspace for ACME-12?", [{ label: "New workspace" }, { label: "Not now" }]);
  await g.press(no, "B"); await g.settle();
  await card(issue(g, "ACME-12"), /pass their own words/);
});

test("a press starts the issue also when the words passed along were used before", async t => {
  const f = await heldFixture(t);
  theirs(f, "please start ACME-12 for me now");
  await starts(f, issue(f, "ACME-12", "please start ACME-12 for me now"));
  const id = await f.card("Start a new workspace for ACME-12?", [{ label: "New workspace" }, { label: "Not now" }]); await f.press(id, "A"); await f.settle();
  await starts(f, issue(f, "ACME-12", "please start ACME-12 for me now"));
  await card(issue(f, "ACME-12", "please start ACME-12 for me now"), /started/, "the press is used up, and so are the words");
});

test("the confirming call's words are the ones used and given back", async t => {
  const f = await heldFixture(t), { overseer, assistant } = f.parts, laptop = { hostId: "srv-lap", label: "laptop" };
  theirs(f, "start ACME-12 on the laptop please", 2 * HOUR);
  const dry = () => overseer.dispatchElsewhere(f.paseo, assistant, laptop, "start ACME-12 on the laptop please", { source: "ACME-12", actionId: "pr" }) as Promise<Reply>;
  const [first, second] = [await dry(), await dry()];
  await f.confirm(first.planId!);
  await f.parts.fleet.ack([f.parts.fleet.outbox()[0]!.id]); await f.settle();
  theirs(f, "one more: start ACME-12 on the laptop again", -60_000);
  const again = (words: string) => overseer.act(f.paseo, assistant, "start_workspace", { confirm: true, planId: second.planId, asked: words });
  await again("start ACME-12 on the laptop again");
  assert.equal(f.queued.length, 2);
  const g = await heldFixture(t);
  theirs(g, `${WORK}, whenever you like`, 2 * HOUR); theirs(g, `And now ${QUOTE}`, HOUR);
  const p = await work(g, "sort out the stale ones, whenever you like");
  const out = await g.parts.overseer.act(g.paseo, g.parts.assistant, "start_workspace", { confirm: true, planId: p.planId, asked: `and now ${QUOTE}` }) as { said?: { text: string } };
  assert.equal(out.said?.text, `And now ${QUOTE}`);
});

test("the new agent gets the quote as they wrote it, not what they said since", async t => {
  const f = await heldFixture(t);
  theirs(f, "Start ACME-12, keep the old CSV headers. And how was the call?"); theirs(f, "is the billing glossary done?");
  const p = await issue(f, "ACME-12", "start acme-12, keep the old csv headers");
  assert.match(p.plan.firstMessage, /keep the old CSV headers/);
  assert.doesNotMatch(p.plan.firstMessage, /billing glossary|the call/);
});

test("dispatch gives the new agent the quote too, here and on another host, once", async t => {
  const f = await heldFixture(t), { overseer, assistant, dispatch } = f.parts, actor = agentActor(assistant, "Assistant"), laptop = { hostId: "srv-lap", label: "laptop" };
  const asked = "start acme-12, keep the old csv headers", wrote = "Start ACME-12, keep the old CSV headers", times = (text: string) => text.split("keep the old CSV headers").length - 1;
  theirs(f, `${wrote}. And how was the call?`);
  const here = (input: object, by = actor) => dispatch.preview({ source: "ACME-12", actionId: "pr", asked, ...input } as never, by).then(p => p.instructions);
  assert.match(await here({}), /Note from the developer: Start ACME-12, keep the old CSV headers/); assert.doesNotMatch(await here({}), /the call/);
  assert.match(await here({ note: "Use the small fixture." }), /keep the old CSV headers\s+Use the small fixture\./);
  assert.equal(times(await here({ note: `${wrote}, with the small fixture.` })), 1, "in the note already");
  assert.equal(times(await here({ source: wrote })), 1, "the source is what they wrote");
  assert.equal(times(await here({ actionId: "as-is" })), 0, "Send as is adds nothing");
  assert.equal(times(await here({}, DEVELOPER)), 0, "nobody else's start");
  const plan = await dispatch.preview({ source: "ACME-12", actionId: "pr", asked } as never, actor);
  await dispatch.dispatch({ source: "ACME-12", actionId: "pr", asked, expectHash: plan.hash } as never, actor); await f.settle();
  assert.equal(times(f.made[0]!.prompt), 1, "the start sends what the dry run showed");
  theirs(f, "Start ACME-14, with the small fixture");
  const there = async (input: object) => overseer.dispatchElsewhere(f.paseo, assistant, laptop, "start ACME-14, with the small fixture", { source: "ACME-14", actionId: "pr", ...input } as never) as Promise<Reply>;
  assert.match((await there({ note: "x".repeat(3_990) })).blockers.join(" "), /too long to go to another host/);
  const p = await there({}); assert.deepEqual(p.blockers, []); await f.confirm(p.planId!);
  assert.equal((f.queued[0] as { note?: string }).note, "Start ACME-14, with the small fixture");
});

test("dispatch on another host goes through the same check, and only for the Assistant", async t => {
  const f = await heldFixture(t), { overseer, assistant } = f.parts, laptop = { hostId: "srv-lap", label: "laptop" };
  theirs(f, "start ACME-12 on the laptop please");
  const dry = (asked?: string, who = assistant) => overseer.dispatchElsewhere(f.paseo, who, laptop, asked, { source: "ACME-12", actionId: "pr" }) as Promise<Reply | null>;
  assert.equal(await dry("start ACME-12 on the laptop please", "agent-9"), null, "any other agent's dispatch stays as it was");
  assert.match((await dry())!.blockers.join(" "), /pass their own words in asked/);
  assert.equal(f.queued.length, 0);
  const p = (await dry("start ACME-12 on the laptop please"))!;
  assert.deepEqual(p.blockers, []); await f.confirm(p.planId!);
  assert.equal(f.queued.length, 1);
  assert.match((await dry("start ACME-12 on the laptop please"))!.blockers.join(" "), /was started already/);
});

const HERE = "https://linear.app/acme/issue/ENG-42/some-title", THERE = "https://tracker.example/acme/issue/ENG-42/some-title";
/** A start from this link on this host or the laptop, as the Assistant's `dispatch` makes it. Returns what refused it, or null. */
async function from(f: F, source: string, where: "here" | "laptop", asked: string): Promise<string | null> {
  const { overseer, assistant, dispatch } = f.parts, actor = agentActor(assistant, "Assistant");
  if (where === "laptop") {
    const p = await overseer.dispatchElsewhere(f.paseo, assistant, { hostId: "srv-lap", label: "laptop" }, asked, { source, actionId: "pr" } as never) as Reply;
    if (!p.planId) return p.blockers.join(" ");
    return f.confirm(p.planId).then(() => null, error => String(error));
  }
  const p = await dispatch.preview({ source, actionId: "pr", asked } as never, actor);
  if (p.blockers.length) return p.blockers.join(" ");
  return dispatch.dispatch({ source, actionId: "pr", asked, expectHash: p.hash } as never, actor).then(() => f.settle()).then(() => null, error => String(error));
}

test("a tracker's issue starts once on the same words, here and on another host in either order", async t => {
  for (const [first, second] of [["laptop", "here"], ["here", "laptop"], ["laptop", "laptop"], ["here", "here"]] as const) {
    const f = await heldFixture(t), asked = `please start ${THERE} for me today`;
    theirs(f, asked);
    assert.equal(await from(f, THERE, first, asked), null, first);
    // Queued there it is on its way until that host answers; once it has, the words are used up all the same.
    for (const item of await f.parts.fleet.outbox()) await f.parts.held!.landed(item, { ok: true });
    assert.match(await from(f, THERE, second, asked) ?? "", /was started already on what the developer asked for/, `${first}, then ${second}`);
    assert.equal(f.made.length + f.queued.length, 1);
  }
});

test("one quote starts one key once: another organization's issue with that key starts from a card or a new message", async t => {
  const both = `please start ${HERE} and ${THERE} for me today`;
  for (const way of ["card", "message"]) for (const [first, second] of [[HERE, THERE], [THERE, HERE]] as const) for (const [one, two] of [["laptop", "here"], ["here", "laptop"], ["here", "here"], ["laptop", "laptop"]] as const) {
    const f = await heldFixture(t), which = `${first} ${one}, then ${two}, by a ${way}`;
    theirs(f, both);
    assert.equal(await from(f, first, one, both), null, which);
    for (const item of await f.parts.fleet.outbox()) await f.parts.held!.landed(item, { ok: true });
    assert.match(await from(f, second, two, both) ?? "", /was started already on what the developer asked for/, which);
    assert.equal(f.made.length + f.queued.length, 1);
    let words = both;
    if (way === "card") { await f.press(await f.card("Start a new workspace for the other ENG-42?", [{ label: "New workspace" }, { label: "Not now" }]), "A"); await f.settle(); }
    else theirs(f, words = `now start ${second} for me too`, -60_000);
    assert.equal(await from(f, second, two, words), null, which);
    assert.equal(f.made.length + f.queued.length, 2);
  }
});

test("words with an issue's link start it once, also when the next call has the bare key", async t => {
  const other = "https://linear.app/other/issue/ENG-42/some-title";
  for (const link of [other, THERE, HERE]) {
    const asked = `please start ${link} for me today`;
    const calls: Record<string, (f: F) => Promise<string | null>> = {
      link: f => from(f, link, "here", asked), "bare key": f => from(f, "ENG-42", "here", asked),
      "start_workspace with the key": async f => (await issue(f, "ENG-42", asked)).blockers.join(" ") || null,
      "start_workspace with the words": async f => (await plan(f, { task: asked, asked })).blockers.join(" ") || null,
    };
    for (const next of Object.keys(calls).slice(1)) for (const [one, two] of [["link", next], [next, "link"]] as const) {
      const f = await heldFixture(t);
      theirs(f, asked);
      if (one.startsWith("start_workspace")) await starts(f, one.endsWith("key") ? issue(f, "ENG-42", asked) : plan(f, { task: asked, asked }), one);
      else assert.equal(await calls[one]!(f), null, one);
      assert.match(await calls[two]!(f) ?? "", /was started already on what the developer asked for/, `${link}: ${one}, then ${two}`);
      assert.equal(f.made.length, 1);
    }
  }
});

test("a tracker's link is one issue however its number is written, on either host", async t => {
  const zero = THERE.replace("ENG-42", "ENG-042");
  for (const [a, b] of [[THERE, zero], [zero, THERE]] as const) for (const [one, two] of [["here", "laptop"], ["laptop", "here"], ["laptop", "laptop"]] as const) {
    const f = await heldFixture(t), asked = `please start ${a} for me today`;
    theirs(f, asked);
    assert.equal(await from(f, a, one, asked), null);
    for (const item of await f.parts.fleet.outbox()) await f.parts.held!.landed(item, { ok: true });
    assert.match(await from(f, b, two, asked) ?? "", /was started already on what the developer asked for/, `${a} ${one}, then ${two}`);
  }
});
