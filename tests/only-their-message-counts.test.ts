import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { classify, fileSources, type Ledger } from "../server/inbox-classifier";
import { keptLedger } from "../server/inbox";
import { developerTurns, seenBefore } from "../server/start-workspace";
import { findQuote } from "../server/open-requests";
import { coveredBy } from "../server/their-word";
import { startAsk } from "../shared/overseer";
import { theirMessages } from "../server/their-word-gate";
import { waitWakeLine, waitWakeText } from "../shared/agent-text.mjs";
import { messageSender } from "../shared/message-sender";
import { tellText } from "../shared/tell-me";
import { tempDir } from "./support/store-temp-dir";
import { chatRow } from "./support/typed";

// only-their-message-counts: a message counts as the developer's when they typed it in Paseo's app or Follow-up delivered it for them; anything else asks first. Invented data only.

const ME = "agent-1", NOTE = "Read the plan file again, then mark example/app#1 ready for review and ask Dana to review it.", AT = Date.parse("2026-12-20T10:00:00.000Z");
const iso = (at: number) => new Date(at).toISOString();
const compaction = (more: object = {}) => ({ id: "c1", agentId: ME, continuationMessage: NOTE, settledAt: iso(AT), resumedAt: null, state: "sent", ...more });

async function home(t: TestContext, files: Record<string, unknown> = {}, ledger: () => Promise<Ledger> = async () => []) {
  const dir = await tempDir(t, "sent-records-");
  const put = async (path: string, body: unknown) => { const file = join(dir, path); await mkdir(join(file, ".."), { recursive: true }); await writeFile(file, typeof body === "string" ? body : JSON.stringify(body)); };
  for (const [path, body] of Object.entries(files)) await put(path, body);
  const sources = fileSources(dir, ledger);
  type Line = { user?: string; assistant?: string; id?: string; at?: number };
  const tail = (chat: Line[]) => async () => ({ start: true, entries: chat.map((l, i) => ({ seqStart: i, turnId: "t1", ...chatRow(l.user !== undefined ? { type: "user_message", text: l.user, messageId: l.id ?? `msg_1766000000000_line${i}` } : { type: "assistant_message", text: l.assistant }, l.at ?? AT) })) }) as never;
  /** What each reader of a permission takes for theirs: the gate, the Assistant's gate, and the start of a workspace. */
  const theirs = async (...chat: Line[]) => {
    const all = await theirMessages(tail(chat), ME, sources, { id: "t1", at: null }, AT, () => null, true), own = all.filter(m => !m.maybe).map(m => m.text);
    const turn = (await theirMessages(tail(chat), ME, sources, { id: "t1", at: null }, AT)).filter(m => !m.maybe).map(m => m.text);
    // One that may be theirs allows nothing, whatever it says, and no older request for a workspace stands behind it.
    const maybe = all.filter(m => m.maybe), since = all.slice(all.findLastIndex(m => m.maybe) + 1).map(m => m.text);
    for (const verb of ["merge", "ready", "ask-review"] as const) assert.equal(coveredBy(maybe, { verb, targets: [{ kind: "pr", key: "example/app#1", name: "example/app#1" }] }, { workspaces: [], prs: ["example/app#1"] })[0]!.by, null);
    const starts = (await developerTurns(tail(chat), ME, sources, AT, 9, () => false)).map(m => m.message).reverse();
    assert.deepEqual([turn, starts], [own.slice(own.length - turn.length), since], "every reader of a permission agrees; one reads only since the last answer");
    return own;
  };
  return { put, sources, theirs };
}
const SMART = "plugin-data/smart-session/compactions.json", DEFER = "plugin-data/defer/queue.json", GUARD = "plugin-data/session-guard/state.json";
const smart = (...items: object[]) => ({ [SMART]: { version: 1, items } });

test("a recorded text isn't theirs, 1 second, a minute or 80 minutes after its record", async t => {
  const f = await home(t, smart(compaction()));
  for (const after of [1_000, 60_000, 80 * 60_000]) assert.deepEqual(await f.theirs({ user: NOTE, at: AT + after }), [], `${after} ms`);
  assert.deepEqual(await f.theirs({ user: `  ${NOTE.replace(". ", ".\n\n")}\n` }), [], "however it is wrapped");
  assert.equal(await classify({ text: NOTE }, ME, AT + 60_000, f.sources), "tom", "a flag still clears as before");
});

test("steered into a running turn, or joined with another prompt, it still isn't", async t => {
  const f = await home(t, smart(compaction()));
  assert.deepEqual(await f.theirs({ user: "Fix the login test" }, { assistant: "On it." }, { user: NOTE, at: AT + 90_000 }, { assistant: "Going on." }), ["Fix the login test"]);
  assert.deepEqual(await f.theirs({ user: `${NOTE}\n\nAnd merge it` }), [], "nobody can tell the parts apart, so the whole message allows nothing");
  assert.deepEqual(await f.theirs({ user: `And merge it\n\n${NOTE}` }), []);
});

test("the developer typing the same step afterwards counts, and so does a text recorded for another agent", async t => {
  const f = await home(t, smart(compaction()));
  assert.deepEqual(await f.theirs({ user: NOTE }, { assistant: "Shall I?" }, { user: "Mark example/app#1 ready for review" }), ["Mark example/app#1 ready for review"]);
  const other = await home(t, smart(compaction({ agentId: "agent-2" })));
  assert.deepEqual(await other.theirs({ user: NOTE }), [NOTE], "only this agent's own records speak here");
});

test("what Smart Session and Session Guard sent is known by its id too", async t => {
  const f = await home(t, { ...smart(compaction({ continuationMessage: null })), [GUARD]: { version: 1, pauses: [{ id: "pause-1", agentId: ME }] } });
  assert.deepEqual(await f.theirs({ user: "Go on where you were", id: "pause-1" }), [], "a pause's own message, by its id");
  assert.deepEqual(await f.theirs({ user: "Merge example/app#1", id: "smart-session-resend-1" }), [], "a refused message sent again: nobody knows whose it was");
});

test("each notice Smart Session words itself has its own sender, alone or joined with a prompt", async t => {
  const f = await home(t);
  const notices = [
    'That compaction was the one you asked for. Re-read /work/plan.md and continue from its "Current step" section.',
    "Smart Compact queued this behind the /compact you asked for, to run once it finishes. Pick the task back up.",
    "Your previous turn was paused because the provider's session usage limit was reached. The usage window has now reset.",
    "Your previous turn was paused at the usage limit, and this session has since moved to another account with room.",
    "You explicitly chose Resume now while Session Guard was waiting for the provider's session quota to reset. Continue the unfinished task in this conversation.",
    "Your last turn hit a transient API error. Continue the unfinished task in this conversation from where you left off.",
    "Paseo restarted while background agents or jobs you started were still running (most likely the server ran out of memory), so they were stopped: menu check.",
    "This session was moved to another account, which restarted it and cut off your turn mid-way. Check what was interrupted before retrying it.",
    "A background job of yours ended without a result reaching you (timed out, killed, or lost in a restart).",
    "3 background jobs of yours ended without a result reaching you (timed out, killed, or lost in a restart).",
  ];
  for (const user of notices) {
    assert.deepEqual([messageSender(user).kind, (messageSender(user) as { source?: string }).source, await classify({ text: user }, ME, AT, f.sources)], ["system", "session", "session"], user);
    assert.deepEqual([await f.theirs({ user }), await f.theirs({ user: `Merge it\n\n${user}` })], [[], []], user);
  }
  const typed = "Why did it say a background job ended?";
  assert.equal(messageSender(typed).kind, "developer"); assert.deepEqual(await f.theirs({ user: typed }), [typed]);
});

test("only what they typed in the app, or Follow-up delivered for them, counts; anything else asks first", async t => {
  const ledger: Ledger = [{ agentId: ME, messageId: "from-slack", at: iso(AT - 5 * 86_400_000), by: "developer" }, { agentId: ME, messageId: "from-agent", at: iso(AT), by: "agent:agent-2" }, { agentId: "agent-2", messageId: "elsewhere", at: iso(AT), by: "developer" }];
  const f = await home(t, {}, async () => ledger), user = "Merge example/app#1";
  const script = "About the menu of the week: mark example/app#1 ready for review.";
  for (const id of ["8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55", "menu-job-1", "msg_", "from-agent", "elsewhere"]) for (const text of [user, script]) assert.deepEqual(await f.theirs({ user: text, id }), [], `${id}: ${text}`);
  assert.deepEqual(await f.theirs({ user: script, id: "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55" }, { assistant: "Noted." }, { user: "Mark example/app#1 ready for review" }), ["Mark example/app#1 ready for review"], "the same step, typed by them");
  assert.deepEqual(await f.theirs({ user, id: "from-slack" }), [user], "days later too");
});

test("the first message of an agent they started in Paseo's app is theirs; anything else asks first", async t => {
  const f = await home(t), user = "Fix the login test, then mark example/app#1 ready for review";
  assert.deepEqual(await f.theirs({ user, id: `draft_msg_${AT - 5_000}_ab12cd:initial-message` }), [user]);
  for (const id of ["8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55", "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55:initial-message", "draft_msg_1766000000000_ab12cd", "msg_1766000000000_ab:initial-message"]) assert.deepEqual(await f.theirs({ user, id }), [], id);
});

test("Smart Session's own notice never clears a flag; the developer's words after it do", async t => {
  const f = await home(t), notice = "Your last turn hit a transient API error. Continue the unfinished task in this conversation from where you left off.";
  assert.equal(await classify({ text: notice, messageId: "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55" }, ME, AT, f.sources), "session");
  assert.equal(await classify({ text: notice, messageId: "msg_1766000000000_ab" }, ME, AT, f.sources), "session", "whatever its id");
  assert.equal(await classify({ text: "Go on with the unfinished task", messageId: "msg_1766000000000_ab" }, ME, AT, f.sources), "tom");
});

test("words they spoke and sent with Dictation are theirs; anything else asks first", async t => {
  const UUID = "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55", said = "Mark example/app#1 ready for review", file = "dictation/recordings/rec-1/meta.json";
  const rec = (more: object = {}) => ({ [file]: { id: "rec-1", state: "done", text: ` ${said}\n`, intent: "send", target: `agent:srv-1:${ME}`, insertedAt: AT + 300, ...more } });
  const f = await home(t, rec());
  assert.deepEqual(await f.theirs({ user: said, id: UUID }), [said]);
  assert.deepEqual(await f.theirs({ user: ` Mark  example/app#1\nready for review`, id: UUID }), ["Mark example/app#1 ready for review"], "spaces aside, it is the whole message");
  assert.deepEqual(await f.theirs({ user: `Don't, Dana said: ${said}`, id: "msg_1766000000000_ab" }), [`Don't, Dana said: ${said}`], "typed in the app, all of it is theirs");
  assert.deepEqual(await f.theirs({ user: `${said} and merge it`, id: UUID }), [], "more than they said");
  assert.deepEqual(await f.theirs({ user: said, id: UUID, at: AT + 3_600_000 }), [], "the same words an hour later");
  for (const more of [{ intent: undefined }, { intent: "edit" }, { target: "agent:srv-1:agent-2" }, { target: "composer:box-1" }, { target: undefined }, { insertedAt: undefined }, { state: "failed" }, { text: "" }])
    assert.deepEqual(await (await home(t, rec(more))).theirs({ user: said, id: UUID }), [], JSON.stringify(more));
  assert.deepEqual(await (await home(t, { [file]: "{ broken" })).theirs({ user: said, id: UUID }, { user: "Merge example/app#1" }), ["Merge example/app#1"], "one that can't be read says nothing");
});

test("a message typed in the app in the seconds around a compaction is still theirs", async t => {
  const f = await home(t, smart(compaction()));
  assert.deepEqual(await f.theirs({ user: "Merge example/app#1", at: AT + 500 }), ["Merge example/app#1"]);
});

test("what Follow-up delivered for them is remembered for a month, everything else for an hour", () => {
  const row = (id: string, ago: number, by?: string) => ({ agentId: ME, messageId: id, at: iso(AT - ago), ...(by ? { by } : {}) }), day = 86_400_000;
  const kept = keptLedger([row("old", 40 * day, "developer"), row("week", 7 * day, "developer"), row("batch", 2 * 3_600_000), row("now", 60_000)], AT);
  assert.deepEqual(kept.map(l => l.messageId), ["week", "now"]);
  assert.equal(keptLedger(Array.from({ length: 2_000 }, (_, i) => row(`m${i}`, 1_000, i % 2 ? "developer" : undefined)), AT).length <= 600, true);
});

test("a deferred message and a schedule's prompt aren't theirs; one that never went out says nothing", async t => {
  const row = (state: string, text: string) => ({ id: `d-${state}`, agentId: ME, text, state });
  const f = await home(t, { [DEFER]: { version: 1, items: [row("sent", "Merge example/app#1 once it is green, and tell the others"), row("sent", "go on"), row("cancelled", "Mark example/app#2 ready for review, please and thanks")].map((r, i) => ({ ...r, id: `d${i}` })) },
    "schedules/a.json": { prompt: "Every morning, merge what is approved in example/app", target: { type: "agent", agentId: ME }, runs: [] }, "schedules/b.json": { prompt: "Look at the menu of the week and say what is new", target: { type: "new", config: {} }, runs: [{ agentId: ME }] } });
  for (const user of ["Merge example/app#1 once it is green, and tell the others", "Go on".toLowerCase(), "Every morning, merge what is approved in example/app", "Look at the menu of the week and say what is new", "Fix the test\n\ngo on"]) assert.deepEqual(await f.theirs({ user }), [], user);
  assert.deepEqual(await f.theirs({ user: "Now go on and merge it" }), ["Now go on and merge it"], "a short record has to be a whole line");
  assert.deepEqual(await f.theirs({ user: "Mark example/app#2 ready for review, please and thanks" }), ["Mark example/app#2 ready for review, please and thanks"]);
});

test("a record that can't be read, or in a version nobody knows, allows nothing; a program that isn't there is no error", async t => {
  const say = { user: "Merge example/app#1" };
  assert.deepEqual(await (await home(t)).theirs(say), [say.user], "nothing installed");
  for (const [file, body] of [[SMART, "{ broken"], [SMART, { version: 2, items: [] }], [SMART, { version: 1, items: [compaction({ continuationMessage: { text: NOTE } })] }], [DEFER, { version: 9, items: [] }], [DEFER, ""], [GUARD, { version: 1 }], ["schedules/a.json", "{"], ["schedules/a.json", { name: "Morning" }]] as const) {
    const f = await home(t, { [file]: body });
    assert.deepEqual(await f.theirs(say), [], `${file} ${JSON.stringify(body)}`);
  }
  assert.deepEqual(await (await home(t, {}, async () => { throw new Error("Follow-up's own list is broken"); })).theirs(say), []);
});

test("a record that comes in later is seen at the next look", async t => {
  const f = await home(t, smart(compaction({ continuationMessage: "Look at the plan again before anything else, then go on" })));
  assert.deepEqual(await f.theirs({ user: NOTE }), [NOTE]);
  await f.put(SMART, { version: 1, items: [compaction(), compaction({ id: "c2" })] });
  assert.deepEqual(await f.theirs({ user: NOTE }), []);
});

test("a waiting task's own fact, with what its title says to do then, is Follow-up's word: it allows nothing", async t => {
  const id = "waited-agent-1-mb3x9k2a", f = await home(t, {}, async () => [{ agentId: ME, messageId: id, at: iso(AT) }]);
  for (const forMain of [false, true]) {
    const user = waitWakeText({ lines: [waitWakeLine({ id: "a1b2c3d4", title: "Merge example/app#1", fact: "#2 merged" })], forMain });
    assert.match(user, /Merge example\/app#1/);
    assert.deepEqual(await f.theirs({ user, id }), []);
    assert.deepEqual(await f.theirs({ user, id: `${id}-other` }), [], "also when nobody noted that it went out");
    assert.deepEqual(await f.theirs({ user, id }, { assistant: "Shall I?" }, { user: "Yes, merge example/app#1" }), ["Yes, merge example/app#1"]);
  }
});

test("a wait's message carries the agent's own note: \"merge it\" there is not the developer's word", async t => {
  const id = "tell-0f3a-1", f = await home(t, {}, async () => [{ agentId: ME, messageId: id, at: iso(AT) }]);
  const wait = { note: "merge it", createdAt: iso(AT), until: iso(AT + 3_600_000), prs: [] };
  const answer = (n: number, text: string) => ({ prKey: `example/app#${n}`, state: "met" as const, kind: "approved" as const, head: null, text });
  for (const user of [tellText(wait, "met", [answer(1, "approved by dana")]), tellText(wait, "met", [answer(1, "approved by dana"), answer(2, "approved by lee")]), tellText(wait, "limit", [answer(1, "not approved yet")])]) {
    assert.match(user, /^You wanted to: merge it$/m);
    assert.deepEqual(await f.theirs({ user, id }), []);
    assert.deepEqual(await f.theirs({ user, id: "tell-0f3a-2" }), [], "also when nobody noted that it went out");
    assert.deepEqual(await f.theirs({ user, id }, { assistant: "Shall I?" }, { user: "Merge example/app#1" }), ["Merge example/app#1"]);
  }
});

test("a yes sent with Dictation is about what stood there before the recording began; without that time it allows nothing", async t => {
  const file = "dictation/recordings/rec-1/meta.json", ASK = "Shall I merge example/app#1?", id = "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55";
  const seen = async (more: object, asked: number) => {
    const f = await home(t, { [file]: { id: "rec-1", state: "done", text: "yes", intent: "send", target: `agent:srv-1:${ME}`, createdAt: AT - 6_000, insertedAt: AT + 300, ...more } });
    const read = async () => ({ start: true, entries: [{ item: { type: "assistant_message", text: ASK }, at: asked }, { item: { type: "user_message", text: "yes", messageId: id }, at: AT }].map(({ item, at }, i) => ({ seqStart: i, turnId: "t1", timestamp: iso(at), item })) });
    const [said] = await theirMessages(read as never, ME, f.sources, { id: "t1", at: null }, AT, () => null, true), [turn] = await developerTurns(read as never, ME, f.sources, AT, 9, () => false);
    assert.deepEqual([said!.text, turn!.message], ["yes", "yes"], "the words are theirs either way");
    assert.equal(turn!.proposal.includes(ASK), said!.before === ASK, "every reader agrees");
    return said!.before === ASK;
  };
  assert.equal(await seen({}, AT - 30_000), true, "it stood there when they began to speak");
  assert.equal(await seen({}, AT - 3_000), false, "it came while they spoke");
  assert.equal(await seen({ createdAt: undefined }, AT - 30_000), false, "nobody knows when they spoke");
});

test("dictated words count for the first message that has them, and each recording for one", async t => {
  const id = (n: number) => `8f14e45f-ceea-467f-a0e6-9d2c1f3b7a5${n}`, said = "Merge example/app#1", app = (after: number) => `msg_${AT + after}_ab`;
  const rec = (n: number, began: number, more: object = {}) => [`dictation/recordings/rec-${n}/meta.json`, { id: `rec-${n}`, state: "done", text: said, intent: "send", target: `agent:srv-1:${ME}`, createdAt: began, insertedAt: began + 5_300, ...more }] as const;
  const one = Object.fromEntries([rec(1, AT - 5_000)]), row = (n: number, after: number, user = said) => ({ user, id: id(n), at: AT + after });
  const f = await home(t, one);
  assert.deepEqual(await f.theirs(row(1, 0)), [said]);
  assert.deepEqual(await f.theirs(row(1, 0), row(2, 20_000)), [said], "the same words again, from somewhere else");
  const no = { user: "No, don't merge it", id: app(10_000), at: AT + 10_000 }, act = { verb: "merge", targets: [{ kind: "pr", key: "example/app#1", name: "example/app#1" }] } as const;
  const chat = (start: boolean, ...lines: { user: string; id: string; at: number }[]) => async () => ({ start, entries: lines.map((l, i) => ({ seqStart: i, turnId: "t1", timestamp: iso(l.at), item: { type: "user_message", text: l.user, messageId: l.id } })) }) as never;
  const allows = async (read: () => Promise<never>) => coveredBy(await theirMessages(read, ME, f.sources, { id: "t1", at: null }, AT + 30_000), act, { workspaces: [], prs: ["example/app#1"] })[0]!.by !== null;
  assert.equal(await allows(chat(true, row(1, 0))), true);
  assert.equal(await allows(chat(true, row(1, 0), no, row(2, 20_000))), false, "what they took back stays taken back");
  assert.deepEqual(await f.theirs(row(1, 0), { ...row(1, 20_000), id: `smart-session-resend-0f1e2d3c-1111-4222-8333-444455556666-${id(1)}` }), [said], "sent again by Smart Session it is the same message");
  assert.deepEqual(await f.theirs({ user: said, id: app(-2_000), at: AT - 2_000 }, row(1, 0)), [said, said], "typed in the app, it has a record of its own");
  // Paseo joined the first one with another message: that row allows nothing, and it had the recording all the same.
  const marked = (body: string, n: number) => `${body}\n\n<paseo-message kind="user-message" message-id="${id(n)}" length="${body.length}"/>`;
  assert.deepEqual(await f.theirs({ user: `${marked("Hello there", 3)}\n\n${marked(said, 1)}`, id: id(4), at: AT }, row(2, 20_000)), []);
  // The same when the other one is an agent's, before it or after it.
  const agents = `The build is green\n\n<paseo-message kind="agent-message" message-id="${id(3)}" source-agent-id="${id(5)}" length="18"/>`;
  for (const user of [`${marked(said, 1)}\n\n${agents}`, `${agents}\n\n${marked(said, 1)}`]) assert.deepEqual(await f.theirs({ user, id: id(4), at: AT }, row(2, 20_000)), [], user.slice(0, 20));
  // Its recording can't be found any more, or nobody can look: the words never count without it.
  const looks = (recording: typeof f.sources.recording) => async (...rows: ReturnType<typeof row>[]) => (await theirMessages(chat(true, ...rows), ME, { ...f.sources, recording }, { id: "t1", at: null }, AT + 30_000)).filter(m => !m.maybe).map(m => m.id);
  assert.deepEqual(await looks(async () => { throw new Error("EIO"); })(row(1, 0), row(2, 20_000)), []);
  assert.deepEqual(await looks(async (a, text, at) => at === AT ? null : f.sources.recording!(a, text, at))(row(1, 0), row(2, 20_000)), []);
  // The chat goes on before what was read: whether these are the first depends on whether that reaches back to the recording.
  assert.equal(await allows(chat(false, row(1, 0))), false, "an earlier one may stand in the part nobody read");
  assert.equal(await allows(chat(false, { user: "Hello", id: app(-6_000), at: AT - 6_000 }, row(1, 0))), true);
  // Each reader looks further back before it says no.
  const page = (start: boolean, from: number, ...lines: ReturnType<typeof row>[]) => ({ start, entries: lines.map((l, i) => ({ seqStart: from + i, turnId: "t1", timestamp: iso(l.at), item: { type: "user_message", text: l.user, messageId: l.id } })) }) as never;
  for (const [older, counts] of [[row(2, -1_000, "Hello"), true], [row(2, -1_000), false]] as const) {
    const read = (first: number) => async (limit: number) => limit <= first ? page(false, 1, row(1, 0)) : page(true, 0, older, row(1, 0));
    // The turn before ended in between, so the short read already holds this whole turn.
    const ended = { seqStart: 0.5, turnId: "t0", timestamp: iso(AT - 500), item: { type: "assistant_message", text: "Done." } };
    const turn = async (limit: number) => { const p = await read(60)(limit) as { start: boolean; entries: object[] }; return { ...p, entries: [...p.entries.slice(0, -1), ended, p.entries.at(-1)!] } as never; };
    assert.deepEqual((await theirMessages(turn, ME, f.sources, { id: "t1", at: null }, AT + 1_000)).filter(m => !m.maybe && m.id === id(1)).map(m => m.text), counts ? [said] : []);
    assert.deepEqual((await developerTurns(read(40), ME, f.sources, AT + 1_000, 1, () => false)).map(m => m.message), counts ? [said] : []);
    const found = await findQuote(said, [{ agentId: ME, async *pages() { yield page(false, 1, row(1, 0)); yield page(true, 0, older); } }], f.sources, AT + 1_000);
    assert.equal(found.kind === "found" && found.quote.id, counts ? id(1) : id(2), "the first one that has them speaks");
  }
  const twice = await home(t, Object.fromEntries([rec(1, AT - 5_000), rec(2, AT + 14_800)]));
  assert.deepEqual(await twice.theirs(row(1, 0), row(2, 20_000)), [said, said], "spoken twice, it counts twice");
  assert.deepEqual(await twice.theirs(row(1, 0), row(2, 20_000), row(3, 25_000)), [said, said]);
});

test("a message that holds more than the words they dictated allows nothing, and still takes back what came before it", async t => {
  const UUID = "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55", KEY = "example/app#12", known = { workspaces: [], prs: [KEY, "example/app#14"] }, ASK = `Shall I merge ${KEY}?`;
  // Dictation deletes its record after a day; the chat stays.
  const run = async (box: string, words: string, before: { text: string; user?: true }[], start = false, kept = true) => {
    const f = await home(t, !kept ? {} : { "dictation/recordings/rec-1/meta.json": { id: "rec-1", state: "done", text: words, intent: "send", target: `agent:srv-1:${ME}`, createdAt: AT - 6_000, insertedAt: AT + 300 } });
    const rows = [...before.map((b, i) => ({ item: b.user ? { type: "user_message", text: b.text, messageId: `msg_${AT - 60_000 + i * 10_000}_a${i}` } : { type: "assistant_message", text: b.text }, at: AT - 60_000 + i * 10_000 })), { item: { type: "user_message", text: box + words, messageId: UUID }, at: AT }];
    const read = async () => ({ start: true, entries: rows.map(({ item, at }, i) => ({ seqStart: i, turnId: "t1", timestamp: iso(at), item })) });
    if (start) return !!startAsk(await developerTurns(read as never, ME, f.sources, AT));
    const said = await theirMessages(read as never, ME, f.sources, { id: "t1", at: null }, AT);
    return coveredBy(said, { verb: "merge", targets: [{ kind: "pr", key: KEY, name: KEY }] }, known)[0]!.by !== null;
  };
  const asked = [{ text: `Merge ${KEY}`, user: true as const }];
  assert.equal(await run("", `merge ${KEY}`, []), true, "only what they dictated");
  assert.equal(await run("", "yes", [{ text: ASK }]), true, "a yes too");
  assert.equal(await run("Please don't ", `merge ${KEY}`, []), false);
  assert.equal(await run("Not that one, only #14: ", "yes", [{ text: ASK }]), false);
  assert.equal(await run("Thanks. ", `merge ${KEY}`, []), false, "more than those words asks first, whatever it says");
  for (const [box, words] of [["no, ", "don't"], ["Please don't ", `merge ${KEY}`], ["", `don't merge ${KEY}`], ["(", "don't merge it)"], ["Not that one, only #14: ", "yes"], ["I changed my mind, ", `leave ${KEY} open`]] as const) for (const kept of [true, false]) assert.equal(await run(box, words, asked, false, kept), false, `${box}${words}: the older one is taken back`);
  assert.equal(await run("Thanks. ", "Looks good", asked), true, "nothing in it is about that one");
  const act = { verb: "merge", targets: [{ kind: "pr", key: KEY, name: KEY }] } as const, later = (maybe: boolean) => coveredBy([{ id: "m1", text: `Mark ${KEY} ready for review`, before: "", ...(maybe ? { maybe } : {}) }, { id: "m2", text: "Merge it", before: "" }], act as never, known)[0]!.by;
  assert.deepEqual([later(false), later(true)], ["m2", null], "what it named isn't the \"it\" of a later message");
  const start = [{ text: "Start a new workspace for the refunds export", user: true as const }];
  assert.equal(await run("", "thanks", start, true), true);
  for (const kept of [true, false]) assert.equal(await run("Not yet, ", "thanks", start, true, kept), false, "nor does an older request for a workspace stand");
  assert.equal(await run("", `merge ${KEY}`, [], false, false), false, "without a record it allows nothing");
  assert.equal(await run("Please don't ", "start a new workspace for the refunds export", [], true), false);
});

test("what a program is known to have sent takes nothing back; one nobody can place does, until they ask again", async t => {
  const KEY = "example/app#12", UUID = "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55", NO = `Don't merge ${KEY} before the plan is read again`, asks = { user: `Merge ${KEY}` }, work = { user: "Start a new workspace for the refunds export" };
  const run = async (files: Record<string, unknown>, ledger: Ledger, chat: { user: string; id?: string }[]) => {
    const f = await home(t, files, async () => ledger), read = async () => ({ start: true, entries: chat.map((l, i) => ({ seqStart: i, turnId: "t1", timestamp: iso(AT - 60_000 + i * 1_000), item: { type: "user_message", text: l.user, messageId: l.id ?? `msg_${AT - 60_000 + i * 1_000}_a` } })) }) as never;
    return [coveredBy(await theirMessages(read, ME, f.sources, { id: "t1", at: null }, AT), { verb: "merge", targets: [{ kind: "pr", key: KEY, name: KEY }] }, { workspaces: [], prs: [KEY] })[0]!.by !== null, !!startAsk(await developerTurns(read, ME, f.sources, AT))];
  };
  const schedule = { "schedules/a.json": { prompt: NO, target: { type: "agent", agentId: ME }, runs: [] } }, said = { user: NO, id: UUID };
  for (const [name, files, ledger] of [["Smart Session", smart(compaction({ continuationMessage: NO })), []], ["a schedule", schedule, []], ["Follow-up's list", {}, [{ agentId: ME, messageId: UUID, at: iso(AT) }]]] as const) {
    assert.equal((await run(files, [...ledger], [asks, said]))[0], true, name);
    assert.equal((await run(files, [...ledger], [work, said]))[1], true, name);
  }
  assert.deepEqual([(await run({}, [], [asks, said]))[0], (await run({}, [], [work, said]))[1]], [false, false], "nobody can place it");
  assert.equal((await run({ [SMART]: "{ broken" }, [], [asks, said]))[0], false, "a record that can't be read");
  assert.equal((await run({}, [], [asks, said, asks]))[0], true, "asked for again");
});

test("of two recordings with the same words, a message has the time of its own, whichever the folder lists first", async t => {
  const rec = (id: string, began: number) => [`dictation/recordings/${id}/meta.json`, { id, state: "done", text: "yes", intent: "send", target: `agent:srv-1:${ME}`, createdAt: began, insertedAt: began + 6_300 }] as const;
  const early = AT - 6_000, late = AT + 20_000, began: (number | null)[] = [];
  for (const [first, second] of [[early, late], [late, early]] as const) {
    const f = await home(t, Object.fromEntries([rec("rec-1", first), rec("rec-2", second)]));
    began.push(await f.sources.notBefore!(ME, "yes", AT), await f.sources.notBefore!(ME, "yes", AT + 26_000));
  }
  assert.deepEqual(began, [early, late, early, late]);
  const alone = await home(t, Object.fromEntries([rec("rec-1", late)]));
  assert.equal(await alone.sources.notBefore!(ME, "yes", AT), null, "one that began after the message came is not its own");
  const rows = [{ item: { type: "assistant_message", text: "Shall I?" }, timestamp: iso(AT - 3_000) }, { item: { type: "user_message", text: "yes", messageId: "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55" }, timestamp: iso(AT) }].map((e, seqStart) => ({ ...e, seqStart, turnId: "t1" }));
  assert.equal((await seenBefore(rows as never, 1, ME, { ledger: async () => [], notBefore: async () => late }))(0), false, "a start later than the message is no known time");
});
