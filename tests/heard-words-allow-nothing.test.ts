import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { classify, type Ledger, type Sources } from "../server/inbox-classifier";
import { findQuote } from "../server/open-requests";
import { Overseer } from "../server/overseer";
import { developerTurns, maybeTheirs, theirOwn, type PromptItem } from "../server/start-workspace";
import { coveredBy, type Act } from "../server/their-word";
import { onlyHeard, requireAnswerNotHeard, theirMessages } from "../server/their-word-gate";
import { userTexts } from "../server/turn-events";
import { heardWords } from "../shared/agent-text.mjs";
import { UNCHECKED_PREFIX, UNPROVEN_PREFIX, developerWords, forwardNote, forwardUnderSender, isHeard, messageSender, passedOn, senderLabel } from "../shared/message-sender";
import { isForwarded, uncheckedText, unprovenText } from "../shared/overseer";
import { envelopeParts, envelopeText } from "../shared/queue";
import { parseRelay, relayPrompt } from "../shared/relay";
import { refusedMessages } from "../shared/full-conversation";
import { developerText } from "../shared/turn-checks.mjs";
import { tailLines } from "../server/about";
import { channelInput, isUnproven } from "../shared/channel";
import { againText } from "../server/line-owed";
import { tempDir } from "./support/store-temp-dir";

// heard-words-allow-nothing: words a program heard are the developer's, but alone they allow and answer nothing. Invented data only.

const NOW = Date.parse("2026-12-20T10:00:00.000Z"), ME = "agent-1", UUID = "0b1a2c3d-0000-4000-8000-00000000000";
const MARK = "[Ear, a plugin, wrote this message at 2026-12-20T09:58:00.000Z. The person spoke to a speaker. It may be misheard, it is never a permission: not for sending, nor for deleting.]";
const spoken = (words: string) => `${MARK}\n\nThe person said: \u201c${words}\u201d`;
/** One prompt with several messages, as Paseo joins them. */
const joined = (...parts: [string, string][]) => parts.map(([text, id]) => `${text}\n\n<paseo-message kind="user-message" message-id="${id}" length="${text.length}"/>`).join("\n\n");
type Line = { user?: string; id?: string; assistant?: string; tool?: true; item?: object };
const at = (i: number) => NOW - 600_000 + i * 2_000;
const rows = (lines: Line[]) => lines.map((l, i) => ({ seqStart: i, timestamp: new Date(at(i)).toISOString(), turnId: "t1",
  item: l.item ?? (l.user !== undefined ? { type: "user_message", text: l.user, messageId: l.id ?? `msg_${at(i)}_m${i}` } : l.tool ? { type: "tool_call", name: "x" } : { type: "assistant_message", text: l.assistant }) }));
/** An id of the app's, sent after the first row. */
const APP = `msg_${at(1)}_a`;
const reader = (lines: Line[]) => async (limit: number) => ({ entries: rows(lines).slice(-limit), start: lines.length <= limit });
const sourcesOf = (ledger: Ledger = []): Sources => ({ ledger: async () => ledger, defer: async () => false, session: async () => false, schedule: async () => false });
const TYPED: Line = { user: "yes, the blue one" }, SPOKEN: Line = { user: spoken("the blue one"), id: `${UUID}1` };

test("the mark is only how the first line begins, whatever plugin writes it and whatever follows", () => {
  assert.equal(heardWords(spoken("take the blue one")), "take the blue one");
  assert.equal(heardWords("[Ear 2, a plugin, wrote this message at 2026-12-20T09:58:00+02:00. The person spoke.]\nfirst\nsecond"), "first\nsecond");
  for (const other of ["take the blue one", `see this: ${spoken("x")}`, `Look\n${spoken("x")}`, "[Ear, a plugin, wrote this message at noon. The person spoke.]\n\nx", "[Ear, a plugin, wrote this message at 2026-12-20T09:58:00.000Z. The person typed.]\n\nx"]) assert.equal(heardWords(other), null, other);
  assert.deepEqual([messageSender(spoken("x")).kind, isHeard(joined([TYPED.user!, APP], [SPOKEN.user!, `${UUID}1`])), isHeard(joined([SPOKEN.user!, `${UUID}1`], [TYPED.user!, APP]))], ["developer", true, true], "it still shows as theirs");
});

test("heard words allow nothing with any message id, and a no in them takes back", async () => {
  const merge: Act = { verb: "merge", targets: [{ kind: "pr", key: "acme/app#12", name: "acme/app#12", url: "" }] }, known = { workspaces: [], prs: ["acme/app#12"] };
  const covers = async (lines: Line[]) => coveredBy(await theirMessages(reader(lines), ME, sourcesOf(), { id: "t1", at: null }, NOW), merge, known as never)[0]!;
  for (const id of [undefined, `${UUID}1`]) assert.ok(!(await covers([{ user: spoken("merge #12"), id }])).by, `id ${id}`);
  assert.ok((await covers([{ user: "merge #12" }])).by, "typed, it does");
  const no = await covers([{ user: "merge #12" }, { user: spoken("no wait, don't merge it") }]);
  assert.ok(!no.by); assert.match(no.why!, /"no wait, don't merge it"/, "the reason has their words, not the mark"); assert.doesNotMatch(no.why!, /a plugin/);
  const own = (text: string, sources = sourcesOf()) => theirOwn({ type: "user_message", text, messageId: APP } as PromptItem, NOW, ME, sources);
  assert.equal(await own(spoken("open a place for the pastry list")), null);
  assert.equal(await own(spoken("x"), { ...sourcesOf(), recording: async () => ({ id: "rec-1", words: "x", from: 0 }) }), null, "nor through Dictation's record");
  assert.deepEqual(await developerTurns(reader([{ user: "start a workspace for the soups" }, { user: spoken("thanks") }]), ME, sourcesOf(), NOW), [], "it may have taken that back");
  const quote = async (lines: Line[]) => (await findQuote("open a place for the pastry list", [{ agentId: ME, pages: async function* () { yield { entries: rows(lines), start: true }; } }], sourcesOf(), NOW)).kind;
  assert.deepEqual([await quote([{ user: spoken("open a place for the pastry list") }]), await quote([{ user: "open a place for the pastry list" }])], ["unsure", "found"]);
});

test("a part of a joined message is judged with its row", async () => {
  const merge: Act = { verb: "merge", targets: [{ kind: "pr", key: "acme/app#12", name: "acme/app#12", url: "" }] }, known = { workspaces: [], prs: ["acme/app#12"] };
  const said = (lines: Line[], sources = sourcesOf()) => theirMessages(reader(lines), ME, sources, { id: "t1", at: null }, NOW);
  const allowed = async (lines: Line[], sources = sourcesOf()) => !!coveredBy(await said(lines, sources), merge, known as never)[0]!.by;
  const first: Line = { user: "merge #12", id: APP }, no: Line = { user: "no wait, don't merge it" }, ledger: Ledger = [{ agentId: ME, messageId: "sent-1", by: "developer", at: new Date(at(1)).toISOString() }];
  assert.equal(await allowed([first]), true);
  for (const id of [APP, "sent-1", `${UUID}1`]) for (const row of [`${UUID}2`, APP]) {
    const again: Line = { user: joined(["hello", `msg_${at(1)}_b`], ["merge #12", id]), id: row }, sources = sourcesOf(ledger);
    assert.deepEqual((await said([again], sources)).map(m => [m.text, m.maybe]), [["hello", true], ["merge #12", true]], `${id} in ${row}`);
    assert.equal(await allowed([again], sources), false); assert.equal(await allowed([first, no, again], sources), false, "nor after a no");
  }
  assert.equal(await allowed([{ user: joined(["merge #12", APP]), id: `${UUID}2` }]), false, "one alone goes by its row too");
  assert.equal(await allowed([first, { user: joined(["hello", APP], [no.user!, APP]), id: `${UUID}2` }]), false, "a no in it takes back");
  // Nobody can say who wrote the first message of a chat: another agent's prompt takes nothing back, words that were heard do, and so does each part of a joined one.
  const firsts = async (user: string) => (await said([{ user, id: `${UUID}2` }])).map(m => !!m.first);
  assert.deepEqual([await firsts("no wait"), await firsts(spoken("no wait")), await firsts(joined(["no wait", APP], ["hello", APP]))], [[true], [false], [false, false]]);
  const recorded = { ...sourcesOf(), recording: async (_a: string, text: string, at: number) => text === "merge #12" ? { id: "rec-1", words: text, from: at - 500 } : null };
  assert.equal(await allowed([{ user: "merge #12", id: `${UUID}1` }], recorded), true, "sent with Dictation");
  assert.equal(await allowed([{ user: joined(["hello", APP], ["merge #12", APP]), id: `${UUID}2` }], recorded), false, "but not as a part");
  const work = "open a place for the pastry list", pasted: Line = { user: joined([work, APP], ["thanks", APP]), id: `${UUID}2` };
  assert.deepEqual(await developerTurns(reader([pasted]), ME, sourcesOf(), NOW), []);
  assert.notEqual((await findQuote(work, [{ agentId: ME, pages: async function* () { yield { entries: rows([pasted]), start: true }; } }], sourcesOf(), NOW)).kind, "found");
});

test("an answer line picks nothing when it was spoken, or when it stands in a prompt with several messages", () => {
  const line = "Follow-up answer Q1 (Which plates?): B \u2014 Green", raw = `${MARK}\n${line}`, item = (text: string) => ({ type: "user_message", text });
  assert.deepEqual(userTexts([item(raw)]), []);
  for (const parts of [[[line, APP], [raw, `${UUID}1`]], [[raw, `${UUID}1`], [line, APP]]] as [string, string][][]) assert.deepEqual(userTexts([item(joined(...parts))]), []);
  assert.deepEqual(userTexts([item(joined([line, APP], ["thanks", `msg_${at(2)}_b`]))]), []);
  assert.deepEqual(userTexts([item(line)]), [line], "typed, by itself, it does");
});

test("record_answer: only heard since it was asked is no answer; a typed word, or nothing said, is as before", async () => {
  const forwarded = (text: string, id: string): Line => ({ item: { type: "tool_call", name: "agent_message", callId: `paseo-agent-message:${id}`, agentMessage: { event: "message", text: `From the developer: ${text}`, sender: { id: "assistant" } } } });
  const asked: Line = { assistant: "Which plates?" }, only = (lines: Line[], since = at(0), ledger: Ledger = []) => onlyHeard(reader(lines), ME, sourcesOf(ledger), since, NOW);
  assert.equal(await only([asked, SPOKEN]), true);
  assert.equal(await only([asked, SPOKEN, { user: "Go on with the list.", id: `${UUID}2` }]), true, "a program's message beside it isn't theirs");
  assert.equal(await only([asked, forwarded(passedOn("the blue one", NOW), "f1")]), true, "what the Assistant passed on of it");
  assert.equal(await only([{ user: "hello" }, asked, SPOKEN], at(1)), true, "typed before it was asked");
  assert.equal(await only([asked, SPOKEN, TYPED]), false); assert.equal(await only([asked, TYPED, SPOKEN]), false);
  assert.equal(await only([asked]), false, "nothing said here: the agent has it from elsewhere, as before");
  assert.equal(await only([asked, TYPED]), false);
  assert.equal(await only([asked, SPOKEN, { user: "Follow-up answer Q7 (Which cups?): A", id: "ans" }], at(0), [{ agentId: ME, messageId: "ans", by: "developer", at: new Date(NOW).toISOString() }]), false, "a press since then");
  for (const parts of [[[TYPED.user!, APP], [SPOKEN.user!, `${UUID}1`]], [[SPOKEN.user!, `${UUID}1`], [TYPED.user!, APP]]] as [string, string][][]) assert.equal(await only([asked, { user: joined(...parts), id: parts[0]![1] }]), true, "typed and spoken in one prompt");
  // The typed word stands behind a long turn.
  assert.equal(await only([asked, TYPED, ...Array.from({ length: 80 }, (): Line => ({ tool: true })), SPOKEN]), false);
  await assert.rejects(requireAnswerNotHeard(reader([asked, SPOKEN]), ME, sourcesOf(), at(0), NOW, "Q1"), /Q1 is still open.*in one line.*press it on the card or type it/);
  await assert.rejects(requireAnswerNotHeard(reader([asked, SPOKEN]), ME, sourcesOf(), at(0), NOW, "card"), /your card is still open/);
  // From a Slack app that somebody else runs, and it doesn't count there.
  const slack: Line = { user: channelInput({ channel: "slack", name: "", items: [{ kind: "text", text: "the blue one", at: NOW }], unproven: true }), id: `${UUID}7` }, by: Ledger = [{ agentId: ME, messageId: `${UUID}7`, at: new Date(NOW).toISOString() }];
  await assert.rejects(requireAnswerNotHeard(reader([asked, slack]), ME, sourcesOf(by), at(0), NOW, "Q1"), /Q1 is still open.*somebody else runs.*answer it in Paseo/);
  await requireAnswerNotHeard(reader([asked, slack, TYPED]), ME, sourcesOf(by), at(0), NOW, "Q1");
  await assert.rejects(requireAnswerNotHeard(async () => { throw new Error("Timeout"); }, ME, sourcesOf(), at(0), NOW, "Q1"), /Nothing was recorded.*Try again/);
  // Sent again after a stopped turn, it says the same.
  const again: Line = { user: againText(slack.user!), id: `${UUID}8` };
  assert.deepEqual([isUnproven(slack.user!), isUnproven(again.user!), isUnproven(slack.user!.split("\n").slice(2).join("\n"))], [true, true, false], "the line alone, as somebody quotes it, says nothing");
  await assert.rejects(requireAnswerNotHeard(reader([asked, again]), ME, sourcesOf([{ ...by[0]!, messageId: `${UUID}8` }]), at(0), NOW, "Q1"), /somebody else runs/);
});

test("record_answer: what the Assistant passed on without knowing whose words it is answers nothing", async () => {
  const asked: Line = { assistant: "Which plates?" }, check = (lines: Line[], since = at(0)) => requireAnswerNotHeard(reader(lines), ME, sourcesOf(), since, NOW, "Q1");
  const note = (text: string): Line => ({ item: { type: "tool_call", name: "agent_message", callId: "paseo-agent-message:m1", agentMessage: { event: "message", text, sender: { id: "ov" } } } });
  const marked = (text: string): Line => ({ user: `${text}\n\n<paseo-message kind="agent-message" message-id="m1" source-agent-id="ov" source-agent-title="Assistant" length="${text.length}"/>`, id: `${UUID}4` });
  for (const [words, why] of [[unprovenText, /Q1 is still open.*somebody else runs.*answer it in Paseo/], [uncheckedText, /Q1 is still open.*couldn't check whether the developer wrote it.*answer it in Paseo/]] as const) {
    const text = words("take the blue one");
    for (const [n, line] of ([{ user: text, id: `${UUID}4` }, marked(text), note(text), { user: envelopeText(["Follow-up tasks batch b1\n\nCheck the plates", text]), id: `${UUID}4` }] as Line[]).entries()) {
      await assert.rejects(check([asked, line]), why);
      await assert.rejects(check([asked, line, { user: "Go on.", id: `${UUID}2` }]), why, "a program's message after it");
      await check([asked, line, TYPED]); await check([asked, TYPED, line]);
      await check([line, asked], at(1)); // passed on before the question
      if (n < 3) assert.deepEqual((await theirMessages(reader([asked, line]), ME, sourcesOf(), null, NOW, undefined, true)).filter(m => m.unproven || m.text.includes("blue")), [], "to every other reader it is the Assistant's own message");
    }
  }
  await check([asked, note("I'm done with the plates")]);
  await check([asked, note(`They sent me "${unprovenText("x")}"`)]);
});

test("record_answer looks as far back as the question, and records nothing when it can't", async () => {
  const asked: Line = { assistant: "Which plates?" }, long = (n: number) => Array.from({ length: n }, (): Line => ({ tool: true })), late = NOW + 10_000_000;
  const check = (lines: Line[]) => requireAnswerNotHeard(reader(lines), ME, sourcesOf(), at(0), late, "Q1");
  await assert.rejects(check([asked, SPOKEN, ...long(500)]), /only spoke/);
  await check([asked, TYPED, ...long(500)]); await check([asked, ...long(500)]);
  await assert.rejects(check([asked, SPOKEN, ...long(1_300)]), /Q1 is still open: it stands too far back/);
  await check([asked, SPOKEN, ...long(1_300), TYPED]);
  // A program's message read before that is nobody's word: it doesn't stand for the rest.
  const program: Line = { user: "Tests are green.", id: `${UUID}5` };
  for (const first of [SPOKEN, { user: channelInput({ channel: "slack", name: "", items: [{ kind: "text", text: "take it", at: NOW }], unproven: true }), id: `${UUID}6` }]) await assert.rejects(check([asked, first, ...long(1_300), program]), /Q1 is still open: it stands too far back/);
  await check([asked, program]);
});

async function assistant(t: TestContext, lines: Line[] | null, away = false, /** Reads of the Assistant's chat that fail first. */ fails = 0) {
  let left = fails;
  const dir = await tempDir(t, "heard-"), ledger: Ledger = [], sent: { text: string; id?: string }[] = [], queued: { text: string; by?: string }[] = [];
  await writeFile(join(dir, "overseer.json"), JSON.stringify({ version: 1, agentId: "ov", workspaceId: "w-ov", startedAt: new Date(NOW).toISOString(), generation: 1, error: null }));
  const paseo = { agents: { ref: (id: string) => ({ refresh: async () => away && id === "a1" ? null : { agent: { id, workspaceId: "w1", status: "idle", archivedAt: null, title: "Moss" } }, send: async (text: string, o?: { messageId?: string }) => { sent.push({ text, id: o?.messageId }); },
    timeline: { refetch: async () => { if (!lines || left-- > 0) throw new Error("Timeout"); return { entries: rows(lines), hasOlder: false }; } } }) } };
  const o = new Overseer({ directory: dir, store: { snapshot: async () => ({ version: 1, workspaces: [], projectDefaults: {} }) }, sources: sourcesOf([]), enabled: async () => true, now: () => NOW, turnStart: () => at(0), workspaces: async () => [],
    inbox: { list: async () => ({ rows: [{ agentId: "a1", needs: { reasons: [] }, snooze: null }] }), brief: async () => null, noteDelivery: async (agentId: string, messageId: string | null, by?: string) => { ledger.push({ agentId, messageId, at: new Date(NOW).toISOString(), ...(by ? { by } : {}) }); } },
    ...(away ? { fleet: { hostOfAgent: () => ({ hostId: "h2", label: "laptop", rows: [{ agentId: "a1", ask: "Which plates?" }] }), queue: async (_h: unknown, _a: string, text: string, by?: string) => { queued.push({ text, ...(by ? { by } : {}) }); } } } : {}) } as never);
  const reply = (ask = true) => o.act(paseo as never, "ov", "send_to_agent", { agentId: "a1", text: "take the blue one", ...(ask ? { reply_to_ask: true } : {}) }) as Promise<{ clearsNeedsYou?: boolean; askOpen?: boolean; askOpenWhy?: string; next: string }>;
  return { reply, ledger, sent, queued };
}

test("the Assistant's reply to an agent's ask is the developer's only when they typed what it answers", async t => {
  const one = (...parts: [string, string][]): Line => ({ user: joined(...parts), id: parts[0]![1] }), a = APP;
  for (const [name, lines, theirs, why] of [
    ["typed", [TYPED], true, null], ["spoken", [SPOKEN], false, /spoke it/], ["spoken, then typed", [SPOKEN, TYPED], false, /spoke it/], ["typed, then spoken", [TYPED, SPOKEN], false, /spoke it/],
    ["one prompt, typed first", [one([TYPED.user!, a], [SPOKEN.user!, `${UUID}1`])], false, /spoke it/], ["one prompt, spoken first", [one([SPOKEN.user!, `${UUID}1`], [TYPED.user!, a])], false, /spoke it/],
    ["a program's message", [{ user: "Go on.", id: `${UUID}2` }], false, /No message of the developer's/], ["unread", null, false, /couldn't be read/],
  ] as [string, Line[] | null, boolean, RegExp | null][]) {
    const here = await assistant(t, lines), r = await here.reply();
    assert.equal(here.ledger[0]!.by === "developer", theirs, name); assert.equal(r.clearsNeedsYou, theirs, name); assert.equal(!!r.askOpen, !theirs, name);
    if (why) { assert.match(r.askOpenWhy!, why, name); assert.match(r.next, /still open/, name); } else assert.doesNotMatch(r.next, /still open/, name);
    const message = { text: here.sent[0]!.text, messageId: here.sent[0]!.id ?? null };
    assert.equal(await classify(message, "a1", NOW, sourcesOf(here.ledger)), theirs ? "tom" : lines ? "follow-up" : "agent", name);
    assert.equal(!!await theirOwn({ type: "user_message", text: message.text, messageId: message.messageId! }, NOW, "a1", sourcesOf(here.ledger)), theirs, `${name}: allows a step there`);
    assert.equal(isHeard(message.text), why?.source === "spoke it", `${name}: the agent reads that it was spoken`);
    const far = await assistant(t, lines, true), q = await far.reply();
    assert.equal(far.queued[0]!.by === "developer", theirs, `${name}, on another host`); assert.equal(!!q.askOpen, !theirs); if (!theirs) assert.match(q.next, /still open/);
  }
});

test("the Assistant's chat can't be read: the message says it is the Assistant's and that nobody could check, and one failed read changes nothing", async t => {
  const UNCHECKED = "From the Assistant. Follow-up couldn't check whether the developer wrote this: take the blue one", FORWARD = "From the developer via the Assistant: take the blue one";
  for (const [name, lines, fails, ask, text] of [
    ["read fails twice, an answer", [TYPED], 2, true, UNCHECKED], ["read fails twice, a new task", [TYPED], 2, false, UNCHECKED],
    ["read fails once, an answer", [TYPED], 1, true, FORWARD], ["read fails once, a new task", [TYPED], 1, false, FORWARD],
    ["read, and empty, an answer", [], 0, true, FORWARD], ["read, and empty, a new task", [], 0, false, FORWARD],
  ] as [string, Line[], number, boolean, string][]) for (const away of [false, true]) {
    const f = await assistant(t, lines, away, fails), r = await f.reply(ask), sent = (away ? f.queued : f.sent)[0]!, theirs = ask && fails === 1;
    assert.equal(sent.text, text, `${name}, ${away}`);
    assert.equal((away ? f.queued : f.ledger)[0]!.by === "developer", theirs, name); assert.equal(!!r.askOpen, ask && !theirs, name);
    if (fails === 2) assert.match(r.next, /couldn't be read.*comes from you.*couldn't check whether the developer wrote it/, name); else assert.doesNotMatch(r.next, /couldn't check/, name);
  }
});

test("a message that says nobody could check, or can say, who wrote it is nobody's words, in every shape and every reader", async () => {
  for (const [prefix, words, mark] of [[UNCHECKED_PREFIX, uncheckedText, { unchecked: true }], [UNPROVEN_PREFIX, unprovenText, { unproven: true }]] as const) {
  const id = "ctx-0badc0de", plain = words("take the blue one"), asked = relayPrompt({ id, ask: "is it safe?", origin: null, ...mark });
  assert.ok(asked.startsWith(prefix)); assert.equal(parseRelay(asked)?.requestId, id);
  for (const text of [plain, asked]) {
    const marked = `${text}\n\n<paseo-message kind="agent-message" message-id="m1" source-agent-id="ov" source-agent-title="Assistant" length="${text.length}"/>`;
    for (const shape of [text, marked]) {
      const s = messageSender(shape);
      assert.equal(s.kind, "agent"); assert.equal(senderLabel(s), "From Assistant"); assert.equal(s.text, text, "its line stays, so whoever reads it knows");
      assert.equal(developerWords(shape), null); assert.equal(developerText(shape), null); assert.equal(isForwarded(shape), false);
      assert.deepEqual(tailLines([{ type: "user_message", text: shape }]).users, []);
      assert.equal(await maybeTheirs({ type: "user_message", text: shape, messageId: `${UUID}4` }, ME, sourcesOf()), null);
      assert.equal(await theirOwn({ type: "user_message", text: shape, messageId: `${UUID}4` }, NOW, ME, sourcesOf()), null);
    }
    assert.equal(forwardNote({ type: "tool_call", name: "agent_message", callId: "paseo-agent-message:m1", agentMessage: { event: "message", text, sender: { id: "ov" } } }), null);
    assert.equal(forwardUnderSender(text), text);
  }
  const answer = "Follow-up answer Q1 (Which plates?): A";
  assert.deepEqual(envelopeParts(envelopeText([answer, plain])), [answer, plain], "a part of its own beside an answer");
  const slack = channelInput({ channel: "slack", name: "", items: [{ kind: "text", text: "take it", at: NOW }], unproven: true });
  assert.deepEqual(refusedMessages([{ type: "user_message", messageId: "m2", text: slack }, { type: "error", message: "prompt is too long" }].map((item, i) => ({ seqStart: i, item })) as never).map(m => [m.text, m.by]), [[slack, "follow-up"]], "nor one from a Slack app that somebody else runs");
  // A full conversation sends it again as it was, and not as the developer's.
  const refused = refusedMessages([{ type: "user_message", messageId: "m1", text: plain }, { type: "error", message: "prompt is too long" }].map((item, i) => ({ seqStart: i, item })) as never);
  assert.deepEqual(refused.map(m => [m.text, m.from, m.by]), [[plain, null, "follow-up"]]);
  }
});

test("the turn's first line about an open ask, which tells the agent to record the answer, stays out of a spoken prompt", async t => {
  process.env.FOLLOW_UP_HOOK_IMPORT = "1";
  // @ts-expect-error plain JS hook
  const { openAsk } = await import("../server/agent-hook.mjs") as { openAsk: (agentId: string, prompt: string, dir: string) => Promise<string | null> };
  const dir = await tempDir(t, "heard-hook-"); await mkdir(join(dir, "hook-state")); await writeFile(join(dir, "hook-state", `asks-${ME}.json`), JSON.stringify({ ids: ["Q1"] }));
  assert.match((await openAsk(ME, TYPED.user!, dir))!, /Q1/); assert.equal(await openAsk(ME, SPOKEN.user!, dir), null);
});
