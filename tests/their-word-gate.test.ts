import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { AgentActions, type AgentActionDeps } from "../server/agent-actions";
import { Store } from "../server/store";
import { gated } from "../server/report-issue-adapter";
import { TheirWord, WORDS_FILE, theirMessages, type TurnNow } from "../server/their-word-gate";
import { coveredBy, type Act } from "../server/their-word";
import { developerTurns } from "../server/start-workspace";
import { ASSISTANT_KEY, assistantRecord } from "../shared/model";
import { answerMessage, isOpen, type Question, questionSchema, storedAnswer } from "../shared/questions";
import { channelInput } from "../shared/channel";
import type { Ledger } from "../server/inbox-classifier";
import { workspace } from "./fixtures";
import { testStore, tempDir } from "./support/store-temp-dir";

// the-assistant-acts-on-their-word: a call of the Assistant's runs on the developer's own words, each used once, and is a card otherwise. Invented data only.

const NOW = Date.parse("2026-12-20T10:00:00.000Z"), ME = "assistant-1";
const pr = (n: number) => ({ kind: "pr" as const, key: `acme/app#${n}`, name: `acme/app#${n}`, url: `https://github.com/acme/app/pull/${n}` });
const merge = (...n: number[]): Act => ({ verb: "merge", targets: n.map(pr) });
type Line = { user?: string; assistant?: string; tool?: true; turn?: string; id?: string };

/** Each line two seconds after the one before it. */
const rowAt = (i: number) => NOW - 600_000 + i * 2_000;
async function world(t: TestContext) {
  const dir = await tempDir(t, "their-word-"), store = testStore(Store, dir), ledger: Ledger = [];
  const w = { chat: [] as Line[], turn: { id: "t2", at: null } as TurnNow, unread: false, now: NOW, ran: [] as string[], over: new Map<string, string>(), assistant: ME };
  const entries = () => w.chat.map((l, i) => ({ seqStart: i, timestamp: new Date(rowAt(i)).toISOString(), turnId: l.turn ?? "t2",
    item: l.user !== undefined ? { type: "user_message", text: l.user, messageId: l.id ?? `msg_${rowAt(i)}_m${i}` } : l.tool ? { type: "tool_call", name: "x" } : { type: "assistant_message", text: l.assistant } }));
  const deps = {
    directory: dir, applies: async (c: string) => c === w.assistant, read: async (_: string, limit: number) => { if (w.unread) throw new Error("Timeout"); const all = entries(); return { entries: all.slice(-limit), start: all.length <= limit }; },
    turn: () => w.turn, sources: { ledger: async () => ledger, defer: async () => false, session: async () => false, schedule: async () => false },
    known: async () => ({ workspaces: [], prs: ["acme/app#12", "acme/app#13", "acme/app#14"] }),
    holder: async (id: string) => store.ensureAssistant(id, () => assistantRecord(id, NOW)), store, mode: async () => "work-around" as const, over: async () => w.over, now: () => w.now,
  };
  const make = () => new TheirWord(deps);
  let gate = make();
  const run = (act: Act, work: () => Promise<unknown> = async () => { w.ran.push(act.targets.map(x => x.key).join(" ")); return { state: "submitted" }; }) => gate.run(ME, act, work) as Promise<{ ran?: boolean; card?: string; why?: string; next?: string }>;
  const cards = async () => ((await store.snapshot()).assistant?.questions ?? []) as Question[];
  return { dir, store, ledger, w, run, cards, restart: () => { gate = make(); }, gate: () => gate, deps };
}

test("they said it: it runs, once, and no card is made", async t => {
  const f = await world(t);
  f.w.chat = [{ user: "merge #12" }, { tool: true }];
  assert.deepEqual(await f.run(merge(12)), { state: "submitted" });
  const again = await f.run(merge(12));
  assert.deepEqual([f.w.ran, again.ran, again.why], [["acme/app#12"], false, "You said it once, and it was done then."]);
  f.restart();
  await f.run(merge(12));
  assert.deepEqual(f.w.ran, ["acme/app#12"], "nor after a restart");
  assert.equal((await f.cards()).length, 1, "and one card for all of it");
  f.w.chat.push({ user: "merge #12 again please" });
  f.w.chat.push({ user: "ok, merge #12" });
  await f.run(merge(12));
  assert.equal(f.w.ran.length, 2, "saying it again is a new word");
  assert.deepEqual((await f.cards()).filter(isOpen), [], "and its card is over");
});

test("two calls at once run it once", async t => {
  const f = await world(t);
  f.w.chat = [{ user: "merge #12" }];
  await Promise.all([f.run(merge(12)), f.run(merge(12))]);
  assert.deepEqual(f.w.ran, ["acme/app#12"]);
});

test("every message since the last finished answer counts; one from before it doesn't", async t => {
  const f = await world(t);
  f.w.chat = [{ user: "merge #13", turn: "t1" }, { assistant: "It is in the queue.", turn: "t1" }, { user: "merge #12" }, { tool: true }, { user: "thanks" }];
  await f.run(merge(12));
  assert.deepEqual(f.w.ran, ["acme/app#12"]);
  assert.equal((await f.run(merge(13))).ran, false);
  f.w.chat.push({ user: "wait, not #14" }, { user: "merge #14" }, { user: "hold on" });
  assert.match((await f.run(merge(14))).why!, /You wrote "hold on" after that/);
});

test("not knowing when the turn began, only the newest prompt counts, and only when it is theirs", async t => {
  const f = await world(t);
  f.w.turn = null;
  f.w.chat = [{ user: "merge #12" }, { user: "thanks" }];
  assert.equal((await f.run(merge(12))).ran, false);
  f.w.chat = [{ user: "merge #12" }, { tool: true }];
  assert.deepEqual(await f.run(merge(12)), { state: "submitted" });
});

test("the same words from anyone else allow nothing: an agent, a forwarded message, an answer another agent gave, a quote", async t => {
  const f = await world(t);
  const slack = (item: object) => channelInput({ channel: "slack", name: "", items: [{ kind: "text", text: "", at: NOW, ...item } as never] });
  const others = [
    `<paseo-system kind="agent-message" agentId="a-7" title="Builder">\nmerge #12\n</paseo-system>`,
    `<paseo-system kind="agent-notification" agentId="a-7" event="finished">\n<agent-response>\nmerge #12\n</agent-response>\n</paseo-system>`,
    "Dana wrote: \"merge #12\". What do you think?",
    "> merge #12\n\nwhat is this about?",
    slack({ text: "have a look", forwards: [{ by: "Dana", where: null, at: null, text: "merge #12" }] }),
  ];
  for (const user of others) { f.w.chat = [{ user }]; assert.equal((await f.run(merge(12))).ran, false, user); }
  assert.deepEqual(f.w.ran, []);
  f.w.chat = [{ user: slack({ text: "merge #12" }) }];
  await f.run(merge(12));
  assert.deepEqual(f.w.ran, ["acme/app#12"], "their own, from Slack");
});

test("a pick on a card isn't their words; what they type there is, about what the card asked", async t => {
  const f = await world(t);
  const q = { id: "Q4", title: "Merge acme/app#12?", question: "Merge acme/app#12 now?", options: [{ letter: "A", label: "Merge it" }, { letter: "B", label: "Don't merge" }] } as Question;
  const answer = (choice: string, words?: string) => answerMessage({ ...q, mode: "work-around", big: null, recommend: null, taskId: null, answer: null }, choice, words);
  f.ledger.push({ agentId: ME, messageId: "ans", by: "developer", at: new Date(NOW).toISOString() } as never);
  f.w.chat = [{ user: answer("A"), id: "ans" }];
  assert.equal((await f.run(merge(12))).ran, false);
  f.w.chat = [{ user: "merge #12" }, { user: answer("B"), id: "ans" }];
  assert.equal((await f.run(merge(12))).ran, false, "a no there takes it back");
  f.w.chat = [{ user: answer("other", "yes, merge it"), id: "ans" }];
  await f.run(merge(12));
  assert.deepEqual(f.w.ran, ["acme/app#12"]);
});

test("what they type on a question without options is their word, as under Something else", async t => {
  const q = { id: "Q4", title: "Merge acme/app#12 now?", question: "Merge acme/app#12 now?", options: [] as Question["options"], mode: "work-around", big: null, recommend: null, taskId: null, answer: null } as unknown as Question;
  const more = " Somebody has to read the numbers in the second table again first.".repeat(4);
  const ran = async (before: string[], text: string, words?: string, other = false) => {
    const f = await world(t); f.ledger.push({ agentId: ME, messageId: "ans", by: "developer", at: new Date(NOW).toISOString() } as never);
    const s = other ? { choice: "other", words: text } : storedAnswer(q, text, words);
    f.w.chat = [...before.map(user => ({ user })), { assistant: "Is it ready?" }, { user: answerMessage(other ? { ...q, options: [{ letter: "A", label: "Wait" }] } : q, s.choice, s.words), id: "ans" }];
    await f.run(merge(12)); return f.w.ran;
  };
  for (const no of ["Don't merge #12", "No, do not merge #12.", "Don't merge #12 \u2014 not yet", "Please don't \u2014 whatever the checks say \u2014 merge #12", "Looks fine.\nDon't merge #12", `Hold on, don't merge #12 yet.${more}`, `Don't merge #12 \u2014 not yet.${more}`])
    assert.deepEqual(await ran(["merge #12"], no), [], no.slice(0, 60));
  assert.deepEqual(await ran(["merge #12"], "Fine", "But don't merge #12"), [], "in the note beside it");
  for (const yes of ["Yes, merge #12", "merge #12", "yes", "Yes, merge it"]) assert.deepEqual(await ran([], yes), ["acme/app#12"], yes);
  for (const other of ["yes, merge #13", `Yes, merge #12.${more}`, "Merge #12 if the checks pass", "Dana wrote: \"merge #12\""]) assert.deepEqual(await ran([], other), [], other.slice(0, 60));
  for (const text of ["yes", "no", "merge #12", "Yes \u2014 merge #12", "Merge #12 \u2014 not #13", "Fine.\nMerge #12", "Fine.\n---\nmerge #12", "The docs are still open", "thanks", `Merge #12.${more}`]) for (const before of [[], ["merge #12"]])
    assert.deepEqual(await ran(before, text), await ran(before, text, undefined, true), `${text.slice(0, 40)}, after ${before.length}`);
});
/** The developer's words under Something else on Q4 in this agent's chat, with these questions saved; `at`: whose question, and where. */
const typedOnQ4 = async (t: TestContext, o: { words?: string; assistant?: boolean; n?: number; /** Merged in the same call. */ also?: string; saved: { at: "own" | "elsewhere" | "assistant"; askedBy?: string; title?: string; question: string; text?: string; closed?: true }[] }) => {
  const f = await world(t), at = new Date(NOW).toISOString(), options = [{ letter: "A", label: "Wait" }]; if (!o.assistant) f.w.assistant = "assistant-2";
  f.ledger.push({ agentId: ME, messageId: "ans", by: "developer", at } as never);
  const made = o.saved.map(s => ({ at: s.at, q: questionSchema.parse({ id: "Q4", title: s.title ?? "Go on", question: s.question, ...(s.text ? { text: s.text } : {}), askedBy: s.askedBy ?? (s.at === "assistant" ? f.w.assistant : s.at === "own" ? ME : "helper-agent"), askedAt: at, mode: "work-around", options, ...(s.closed ? { closed: { at, reason: "Not needed any more.", by: null } } : {}) }) }));
  const of = (where: string) => made.filter(m => m.at === where).map(m => m.q);
  await f.store.ensureAssistant(f.w.assistant, () => assistantRecord(f.w.assistant, NOW));
  await f.store.mutateWorkspace(ASSISTANT_KEY, w => { w.questions.push(...of("assistant")); });
  await f.store.mutate(s => { s.workspaces = [workspace({ id: "elsewhere", questions: of("elsewhere") }), workspace({ questions: of("own") })]; });
  f.w.chat = [{ user: answerMessage(made[0]?.q ?? questionSchema.parse({ id: "Q4", title: "Go on", question: "Go on?", askedBy: ME, askedAt: at, mode: "work-around", options }), "other", o.words ?? "yes"), id: "ans" }];
  const act = merge(o.n ?? 12); if (o.also) act.targets = [...act.targets, { kind: "pr", key: o.also, name: o.also }];
  await f.gate().run(ME, act, async () => { f.w.ran.push("ran"); return { state: "submitted" }; }, o.assistant ? undefined : { own: ["acme/app#12", "acme/app#13"], refuse: async () => ({ ran: false }) });
  return f.w.ran.length > 0;
};
const ASKS = "Merge acme/app#12?", OTHER_ASK = "Is the export fine as it is?";

test("an answer is matched to the question it was given on, never to another one with the same number", async t => {
  for (const at of ["assistant", "elsewhere"] as const) {
    assert.equal(await typedOnQ4(t, { saved: [{ at: "own", question: OTHER_ASK }, { at, question: ASKS }] }), false, `the other one: ${at}`);
    assert.equal(await typedOnQ4(t, { saved: [{ at: "own", question: ASKS }, { at, question: OTHER_ASK }] }), true, `its own, beside ${at}`);
    assert.equal(await typedOnQ4(t, { saved: [{ at, question: ASKS }] }), false, `its own is gone: ${at}`);
  }
  assert.equal(await typedOnQ4(t, { n: 13, saved: [{ at: "own", question: "Merge acme/app#13?" }, { at: "assistant", question: ASKS }] }), true, "a yes counts for what it was asked");
  assert.equal(await typedOnQ4(t, { saved: [{ at: "own", question: OTHER_ASK }, { at: "elsewhere", askedBy: ME, question: ASKS }] }), false, "two of its own with this number: neither");
  assert.equal(await typedOnQ4(t, { saved: [{ at: "own", question: ASKS }, { at: "elsewhere", askedBy: ME, question: OTHER_ASK }] }), false, "nor the other way round");
  assert.equal(await typedOnQ4(t, { saved: [{ at: "own", question: ASKS, closed: true }] }), false, "closed without an answer: that isn't what was answered");
  assert.equal(await typedOnQ4(t, { assistant: true, saved: [{ at: "assistant", question: ASKS }, { at: "elsewhere", question: OTHER_ASK }] }), true, "the Assistant's own");
});

test("a card with the same words as title and question asks once", async t => {
  for (const question of [ASKS, "merge acme/app#12?", " Merge  acme/app#12? "]) assert.equal(await typedOnQ4(t, { saved: [{ at: "own", title: ASKS, question }] }), true, question);
  assert.equal(await typedOnQ4(t, { saved: [{ at: "own", title: OTHER_ASK, question: ASKS }] }), false, "two different questions: nobody can say which one the yes is for");
  assert.equal(await typedOnQ4(t, { saved: [{ at: "own", title: "Go on", question: "I'm not sure about this. Merge acme/app#12?" }] }), false, "a question that differs is still read whole");
});

test("a title and a question that both ask: a yes counts when each alone asks for the same", async t => {
  const TWO = "Merge acme/app#12 and acme/app#13?";
  for (const [title, question, runs] of [
    [ASKS, "Shall I merge acme/app#12?", true], [ASKS, "The checks are green. Merge it?", true], ["Merge it?", ASKS, true], [ASKS, "Shall I merge #12?", true],
    [ASKS, "Merge acme/app#13?", false], [ASKS, TWO, false], [TWO, ASKS, false], [ASKS, "Close acme/app#12?", false], [ASKS, "Merge other/app#12?", false],
    [ASKS, "Merge it once the checks pass?", false], ["Merge acme/app#12 once the checks pass?", "Merge it?", false], [ASKS, "I'm not sure about this. Merge it?", false], [TWO, "Merge it?", false],
    [ASKS, "Dana asks: merge it?", false], [ASKS, "Dana asks: shall I merge acme/app#12?", false], [ASKS, "Merge acme/app#12? Or wait for Dana?", false], ["Merge it?", "Shall I merge it?", false], [ASKS, OTHER_ASK, false],
  ] as const) assert.equal(await typedOnQ4(t, { saved: [{ at: "own", title, question }] }), runs, `${title} | ${question}`);
  assert.equal(await typedOnQ4(t, { words: "no", saved: [{ at: "own", title: ASKS, question: "Shall I merge it?" }] }), false);
  // Two in one call: named by only one of the two isn't enough.
  for (const [also, title, question, runs] of [
    ["acme/app#13", TWO, "Shall I merge acme/app#12 and acme/app#13?", true], ["acme/app#13", ASKS, TWO, false], ["acme/app#13", TWO, ASKS, false], ["acme/app#13", TWO, "Merge it?", false],
    ["other/app#12", ASKS, "Merge other/app#12?", false],
  ] as const) assert.equal(await typedOnQ4(t, { also, saved: [{ at: "own", title, question }] }), runs, `both: ${title} | ${question}`);
});

test("a draft for somebody else on a card is no part of its question", async t => {
  const text = "Hi Dana, the numbers are in. Shall I merge acme/app#12?", question = "Tell me if this is fine for Dana.";
  for (const words of ["yes", "merge it", "go ahead"]) for (const assistant of [false, true]) {
    const at = assistant ? "assistant" as const : "own" as const;
    assert.equal(await typedOnQ4(t, { words, assistant, saved: [{ at, question, text }] }), false, words);
    assert.equal(await typedOnQ4(t, { words, assistant, saved: [{ at, question: ASKS }] }), true, words);
  }
});

test("a typed answer that looks like an option: the question it was typed on says what it is", async t => {
  const ran = async (before: string[], text: string, saved: { options?: Question["options"]; askedBy?: string; choice?: string; by?: "agent" } | null) => {
    const f = await world(t); f.ledger.push({ agentId: ME, messageId: "ans", by: "developer", at: new Date(NOW).toISOString() } as never);
    const q = questionSchema.parse({ id: "Q4", title: "Anything left", question: "Is anything left to do on acme/app#12?", askedBy: saved?.askedBy ?? ME, askedAt: new Date(NOW).toISOString(), mode: "work-around", options: saved?.options ?? [] });
    if (saved) await f.store.mutate(s => { s.workspaces = [workspace({ questions: [{ ...q, answer: { choice: saved.choice ?? text, at: new Date(NOW).toISOString(), by: saved.by ?? "developer", delivery: { state: "sent", to: q.askedBy, messageId: "ans", at: new Date(NOW).toISOString(), reason: null } } }] })]; });
    f.w.chat = [...before.map(user => ({ user })), { user: answerMessage({ ...q, options: [] }, text), id: "ans" }];
    await f.run(merge(12)); return f.w.ran;
  };
  // Words nobody can read take an order back, as under Something else; the label of a pick doesn't.
  const NOTES = "B \u2014 the second table";
  assert.deepEqual(await ran(["merge #12"], NOTES, {}), []);
  assert.deepEqual(await ran(["merge #12"], "B \u2014 fine\nthe second table", {}), [], "on two lines");
  for (const [what, saved] of [["not found", null], ["a real option", { options: [{ letter: "B", label: "the second table" }], choice: "B" }], ["its options were taken out later", { choice: "B" }], ["it has options after all", { options: [{ letter: "A", label: "Wait" }] }], ["another agent's question with the same id", { askedBy: "helper-agent" }], ["another agent answered it", { by: "agent" }]] as const) {
    assert.deepEqual(await ran(["merge #12"], NOTES, saved as never), ["acme/app#12"], what);
    assert.deepEqual(await ran(["merge #12"], "B \u2014 don't merge #12", saved as never), [], `${what}: a no still takes back`);
  }
});

test("a question inside the draft on a card isn't one they were asked", async t => {
  const at = new Date(NOW).toISOString();
  for (const agent of [false, true]) for (const other of [false, true]) for (const [question, text, runs] of [["Tell me if this is fine for Dana.", "Hi Dana, the numbers are in. Shall I merge acme/app#12?", false], ["Merge acme/app#12?", undefined, true]] as const) for (const words of ["yes", "merge it", "go ahead"]) {
    const f = await world(t); f.ledger.push({ agentId: ME, messageId: "ans", by: "developer", at } as never); if (agent) f.w.assistant = "assistant-2";
    const q = questionSchema.parse({ id: "Q4", title: "Note for Dana", question, ...(text ? { text } : {}), askedBy: ME, askedAt: at, mode: "work-around", options: other ? [{ letter: "A", label: "Wait" }] : [] });
    if (agent) await f.store.mutate(s => { s.workspaces = [workspace({ questions: [q] })]; });
    else { await f.store.ensureAssistant(ME, () => assistantRecord(ME, NOW)); await f.store.mutateWorkspace(ASSISTANT_KEY, w => { w.questions.push(q); }); }
    f.w.chat = [{ user: other ? answerMessage(q, "other", words) : answerMessage(q, words), id: "ans" }];
    await f.gate().run(ME, merge(12), async () => { f.w.ran.push("ran"); return { state: "submitted" }; }, agent ? { own: ["acme/app#12", "acme/app#13"], refuse: async () => ({ ran: false }) } : undefined);
    assert.equal(f.w.ran.length > 0, runs, JSON.stringify({ agent, other, question, words }));
  }
});

test("a yes is about the question asked in that chat, not about the Assistant's one with the same id", async t => {
  const f = await world(t), at = new Date(NOW).toISOString(); f.w.assistant = "assistant-2";
  f.ledger.push({ agentId: ME, messageId: "ans", by: "developer", at } as never);
  const asked = (question: string, askedBy: string) => questionSchema.parse({ id: "Q4", title: "Go on", question, askedBy, askedAt: at, mode: "work-around", options: [] });
  const mine = asked("Merge acme/app#13?", ME);
  await f.store.ensureAssistant("assistant-2", () => assistantRecord("assistant-2", NOW));
  await f.store.mutateWorkspace(ASSISTANT_KEY, w => { w.questions.push(asked("Merge acme/app#12?", "assistant-2")); });
  await f.store.mutate(s => { s.workspaces = [workspace({ questions: [mine] })]; });
  f.w.chat = [{ user: answerMessage(mine, "yes"), id: "ans" }];
  const as = { own: ["acme/app#12", "acme/app#13"], refuse: async () => ({ ran: false }) };
  const go = (n: number) => f.gate().run(ME, merge(n), async () => { f.w.ran.push(`acme/app#${n}`); return { state: "submitted" }; }, as);
  await go(12); assert.deepEqual(f.w.ran, []);
  await go(13); assert.deepEqual(f.w.ran, ["acme/app#13"]);
});

test("a chat that can't be read, or words that can't be saved as used, are a card, never a run", async t => {
  const f = await world(t);
  f.w.chat = [{ user: "merge #12" }];
  f.w.unread = true;
  assert.match((await f.run(merge(12))).why!, /couldn't read the chat/);
  f.w.unread = false;
  await mkdir(join(f.dir, WORDS_FILE));
  assert.match((await f.run(merge(12))).why!, /couldn't save/);
  assert.deepEqual(f.w.ran, []);
});

test("a try that changed nothing gives their words back; a text that may be posted doesn't", async t => {
  const f = await world(t);
  f.w.chat = [{ user: "merge #12" }, { user: "reply on #13: Fixed now" }];
  await assert.rejects(f.run(merge(12), async () => { throw new Error("The stack changed."); }), /stack changed/);
  await f.run(merge(12), async () => ({ state: "failed", result: "Not mergeable." }));
  await f.run(merge(12));
  assert.deepEqual(f.w.ran, ["acme/app#12"]);
  const reply: Act = { verb: "reply", targets: [pr(13)], texts: ["Fixed now"] };
  await assert.rejects(f.run(reply, async () => { throw new Error("GitHub gave no answer."); }));
  assert.match((await f.run(reply)).why!, /You said it once/);
});

test("one of several isn't covered: nothing runs, and the one card says which and why", async t => {
  const f = await world(t);
  f.w.chat = [{ user: "merge #12" }];
  const out = await f.run(merge(12, 13));
  assert.deepEqual([f.w.ran, out.ran, out.why], [[], false, "acme/app#13: You haven't said to merge it."]);
  assert.match(out.next!, /Don't ask them to say or type it again/);
  const [q] = await f.cards();
  assert.equal(q!.title, "Merge 2 pull requests");
  assert.match(q!.background!, /acme\/app#12, acme\/app#13\. acme\/app#13: You haven't said to merge it\./);
  assert.deepEqual(q!.links.map(l => l.url), ["https://github.com/acme/app/pull/12", "https://github.com/acme/app/pull/13"]);
  assert.deepEqual([q!.need, q!.askedBy, q!.via], ["action", ME, "needs_you"]);
  assert.equal((await f.run(merge(13, 12))).card, out.card, "a second try finds it");
  assert.equal((await f.run(merge(12, 13, 14))).card, "Q2", "more of them is another card");
  assert.deepEqual((await f.cards()).filter(isOpen).map(x => x.id), ["Q2"], "which holds the first one");
});

test("the text goes on the card whole, and another text is another card", async t => {
  const f = await world(t);
  f.w.chat = [{ user: "tell them it's fixed" }];
  const reply = (text: string): Act => ({ verb: "reply", targets: [pr(12)], texts: [text] });
  const one = await f.run(reply("Fixed in the last push.")), two = await f.run(reply("Fixed, thanks."));
  assert.notEqual(one.card, two.card);
  assert.deepEqual((await f.cards()).filter(isOpen).map(q => q.text), ["Fixed in the last push.", "Fixed, thanks."]);
});

test("a card closes by itself once all of it is over", async t => {
  const f = await world(t);
  f.w.chat = [{ user: "how is it going?" }];
  await f.run(merge(12, 13));
  f.w.over = new Map([["acme/app#12", "acme/app#12 merged"]]);
  await f.gate().pass();
  assert.equal((await f.cards()).filter(isOpen).length, 1);
  f.w.over.set("acme/app#13", "acme/app#13 closed");
  await f.gate().pass();
  assert.equal((await f.cards())[0]!.closed?.reason, "acme/app#12 merged, acme/app#13 closed");
});

test("the words used up are on disk before it runs", async t => {
  const f = await world(t);
  f.w.chat = [{ user: "merge #12" }];
  let file = "";
  await f.run(merge(12), async () => { file = await readFile(join(f.dir, WORDS_FILE), "utf8"); return {}; });
  assert.match(file, /acme\/app#12/);
});

test("the tools: the Assistant's merge waits for their word, another agent's runs as before", async t => {
  const f = await world(t), merged: string[] = [];
  const state = { version: 1, workspaces: [{ id: "w1", enable_tracking: true, archived: false, mainAgentId: "a-7", prs: [{ key: "acme/app#12", repo: "acme/app", number: 12 }] }] };
  const actions = new AgentActions({
    store: { snapshot: async () => state, mutate: async () => undefined },
    prActions: { prepare: async (_w: string, key: string) => ({ id: "p1", target: key, prs: [{ key, title: "Refunds", blockers: [] }], blockers: [], expiresAt: new Date(NOW + 60_000).toISOString() }), confirm: async () => { merged.push("acme/app#12"); return { state: "submitted", result: "Merged." }; } },
    inbox: { noteAction: async () => undefined }, engine: {}, now: () => NOW,
    theirWord: { applies: async (c: string) => f.gate().applies(c), run: (c: string, a: Act, work: (saw: (answer: unknown) => void) => Promise<unknown>) => f.gate().run(c, a, work), workspace: async (id: string) => ({ title: id, url: null }) },
  } as unknown as AgentActionDeps);
  const call = async (caller: string) => { const plan = await actions.run(caller, "merge", { pr: "acme/app#12" }) as { planId: string }; return await actions.run(caller, "merge", { confirm: true, planId: plan.planId }) as { ran?: boolean; card?: string }; };
  f.w.chat = [{ user: "is #12 green?" }];
  assert.equal((await call(ME)).ran, false);
  assert.deepEqual(merged, []);
  await call("a-7");
  assert.equal(merged.length, 1);
  f.w.chat.push({ user: "merge #12" });
  await call(ME);
  assert.equal(merged.length, 2);
});

test("a long turn is read further back, up to where the last answer ended", async () => {
  const chat = [{ type: "assistant_message", text: "Done." }, { type: "user_message", text: "merge #12", messageId: `msg_${NOW + 2_000}_m1` }, ...Array.from({ length: 80 }, () => ({ type: "tool_call" }))];
  const entries = chat.map((item, i) => ({ seqStart: i, item, turnId: i ? "t2" : "t1", timestamp: new Date(NOW + i * 2_000).toISOString() }));
  const said = await theirMessages(async limit => ({ entries: entries.slice(-limit), start: entries.length <= limit }), ME, { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false }, { id: "t2", at: null }, NOW);
  assert.deepEqual(said, [{ id: `msg_${NOW + 2_000}_m1`, text: "merge #12", before: "Done.", at: NOW + 2_000, sent: NOW + 2_000 }]);
});

test("a report: the Assistant's confirm is a card with the text and a link that has it filled in, until they say so; another agent's files as before", async t => {
  const f = await world(t), filed: string[] = [], BODY = "### What happened\n\nThe list is empty.";
  // The kit's reporter, as its two calls look from outside.
  const kit = { run: async (caller: string, raw: unknown) => { const a = raw as { confirm?: boolean; planId?: string }; if (a.confirm) { filed.push(`${caller} ${a.planId}`); return { filed: true }; } return { planId: "p1", title: "The list is empty", labels: ["bug"], body: `${BODY}\n<!-- report:abc123 -->\n` }; } };
  const reporter = gated(kit, { applies: c => f.deps.applies(c), run: async (c, r, post) => await f.gate().run(c, { verb: "report", targets: [{ kind: "report", key: r.id, name: r.title, url: r.url }], texts: [r.body] }, post) as Record<string, unknown> }, () => f.w.now);
  const file = { kind: "bug", fields: { title: "The list is empty" } }, confirm = { confirm: true, planId: "p1" };
  f.w.chat = [{ user: "report that the list is empty" }];
  await assert.rejects(reporter.run(ME, confirm), /Run the dry run again/, "nothing was shown");
  await reporter.run(ME, file);
  assert.equal((await reporter.run(ME, confirm)).ran, false);
  const [q] = await f.cards();
  assert.deepEqual([q!.title, q!.text], ["File The list is empty", BODY]);
  const url = new URL(q!.links[0]!.url!);
  assert.deepEqual([url.pathname.endsWith("/issues/new"), url.searchParams.get("title")], [true, "The list is empty"]);
  await reporter.run("a-7", file); await reporter.run("a-7", confirm);
  assert.deepEqual(filed, ["a-7 p1"]);
  f.w.chat = [{ assistant: `Shall I file this?\n\n\`\`\`\n${BODY}\n\`\`\`` }, { user: "yes" }].map((l, i) => i ? l : { ...l, turn: "t1" });
  await reporter.run(ME, confirm);
  assert.deepEqual(filed, ["a-7 p1", `${ME} p1`]);
});

const reply = (text: string): Act => ({ verb: "reply", targets: [pr(12)], texts: [text] });
const refunds: Act = { verb: "archive", targets: [{ kind: "workspace", key: "w1", name: "Refunds export" }] };

test("only what the answer says went is done: anything else keeps its card and its words", async t => {
  for (const outcome of ["blocked", "skipped", "failed"]) {
    const f = await world(t);
    f.deps.known = async () => ({ workspaces: [{ key: "w1", title: "Refunds export" }], prs: [] as string[] }) as never; f.restart();
    f.w.chat = [{ user: "what's left?" }]; await f.run(refunds);
    f.w.chat.push({ user: "archive Refunds export" });
    await f.run(refunds, async () => ({ outcomes: [{ workspaceId: "w1", title: "Refunds export", outcome, line: "Uncommitted changes." }], line: "" }));
    assert.equal((await f.cards()).filter(isOpen).length, 1, outcome);
    await f.run(refunds, async () => ({ outcomes: [{ workspaceId: "w1", title: "Refunds export", outcome: "archived", line: null }], line: "" }));
    assert.deepEqual((await f.cards()).filter(isOpen), [], `${outcome}, and then archived`);
  }
});

test("the answer is read before it is shortened for the Assistant", async t => {
  const f = await world(t);
  f.w.chat = [{ user: "how is it?" }]; await f.run(merge(13));
  f.w.chat.push({ user: "merge #12, #13 and #14" });
  const results = [12, 13, 14].map(n => ({ key: `acme/app#${n}`, state: n === 13 ? "failed" : "submitted", result: "" }));
  await f.gate().run(ME, merge(12, 13, 14), async saw => { saw({ results }); return { done: true, changed: [] }; });
  assert.equal((await f.cards()).filter(isOpen).length, 1);
  await f.run(merge(13));
  assert.deepEqual(f.w.ran, ["acme/app#13"], "its words still count");
});

test("a pull request the answer leaves out didn't go, and one nobody can tell of keeps its card and not its words", async t => {
  const f = await world(t);
  f.w.chat = [{ user: "how is it?" }]; await f.run(merge(12)); await f.run(merge(13));
  f.w.chat.push({ user: "merge #12 and #13" });
  await f.run(merge(12, 13), async () => ({ results: [{ key: "acme/app#13", state: "uncertain", result: "No answer." }], refused: [{ key: "acme/app#12", why: "Draft" }] }));
  assert.equal((await f.cards()).filter(isOpen).length, 2);
  assert.match((await f.run(merge(13))).why!, /You said it once/);
  assert.deepEqual(await f.run(merge(12)), { state: "submitted" });
});

test("a card closes only for its own text", async t => {
  const f = await world(t);
  f.w.chat = [{ user: "tell them" }]; await f.run(reply("Please add a test."));
  f.w.chat.push({ user: "reply on #12: Thanks!" }); await f.run(reply("Thanks!"));
  assert.deepEqual((await f.cards()).map(q => isOpen(q)), [true]);
  f.w.chat.push({ user: "reply on #12: Please add a test." }); await f.run(reply("Please add a test."));
  assert.deepEqual((await f.cards()).map(q => isOpen(q)), [false]);
});

test("a part of what an open card holds is on that card already", async t => {
  const f = await world(t);
  f.w.chat = [{ user: "how is it?" }];
  const all = await f.run(merge(12, 13));
  assert.equal((await f.run(merge(12))).card, all.card);
  assert.equal((await f.cards()).filter(isOpen).length, 1);
});

test("an approval whose answer never came isn't sent again on the same word", async t => {
  const f = await world(t), approve: Act = { verb: "approve", targets: [pr(12)] };
  f.w.chat = [{ user: "approve #12" }];
  await assert.rejects(f.run(approve, async () => { throw new Error("GitHub gave no answer."); }));
  assert.equal((await f.run(approve)).ran, false);
});

test("what they wrote in this turn counts, also when it came in before the last answer ended", async t => {
  const f = await world(t);
  f.w.chat = [{ user: "how is #13?", turn: "t1" }, { user: "merge #12", turn: "t2" }, { assistant: "#13 is green.", turn: "t1" }, { tool: true, turn: "t2" }];
  assert.deepEqual(await f.run(merge(12)), { state: "submitted" });
  f.w.chat[1]!.turn = "t1"; f.w.chat[1]!.id = "older";
  assert.equal((await f.run(merge(12))).ran, false);
});

test("a turn that began without an id leaves the last one's: what that answered doesn't count again", async t => {
  const f = await world(t);
  f.w.turn = { id: "t1", at: NOW - 60_000 + 2 };
  f.w.chat = [{ assistant: "Hi.", turn: "t0" }, { user: "merge #12", turn: "t1" }, { assistant: "It has a conflict, so I left it.", turn: "t1" }, { user: "what's new?", turn: "t2" }, { tool: true, turn: "t2" }];
  assert.equal((await f.run(merge(12))).ran, false);
});

test("under another agent's message, a yes and an it are about that", async t => {
  const f = await world(t), thread = (text: string) => ({ id: "1700000000.000100", words: "Payments", posts: [{ label: "Payments", agentId: "a-7", workspace: "w7", text, told: false }] });
  const slack = (item: object) => channelInput({ channel: "slack", name: "", items: [{ kind: "text", text: "", at: NOW, ...item } as never] });
  const green = { assistant: "acme/app#12 is green. Shall I merge it?", turn: "t1" };
  // Each came over a line, and Follow-up's own list says so.
  for (const id of ["merge it", "yes", "tg", "named", "own"]) f.ledger.push({ agentId: ME, messageId: id, at: new Date(NOW).toISOString(), by: "developer" });
  for (const [text, post] of [["merge it", "#13 is green."], ["yes", "Shall I merge #13?"]] as const) { f.w.chat = [green, { user: slack({ text, thread: thread(post) }), id: text }]; assert.equal((await f.run(merge(12))).ran, false, text); }
  f.w.chat = [green, { user: channelInput({ channel: "telegram", name: "", items: [{ kind: "text", text: "yes", at: NOW, thread: { id: null, words: "Shall I merge #13?", posts: [] } } as never] }), id: "tg" }];
  assert.equal((await f.run(merge(12))).ran, false, "an older message they quote");
  f.w.chat = [green, { user: slack({ text: "merge #12", thread: thread("#13 is green.") }), id: "named" }];
  assert.deepEqual(await f.run(merge(12)), { state: "submitted" });
  f.w.chat = [green, { user: slack({ text: "yes", thread: { id: "1700000000.000200", words: "what's up", posts: [] } }), id: "own" }];
  assert.deepEqual(await f.run(merge(12)), { state: "submitted" }, "their own thread");
});

test("a card says where a reply goes, and what goes along unseen", async t => {
  const f = await world(t);
  f.w.chat = [{ user: "tell them" }];
  await f.run({ ...reply("Fixed."), where: "src/app.ts, line 4" });
  await f.run({ verb: "review", targets: [pr(13)], unseen: "3 comments that wait on GitHub go along, and they aren't shown here." });
  const [one, two] = await f.cards();
  assert.match(one!.background!, /src\/app\.ts, line 4/);
  assert.match(two!.background!, /3 comments that wait on GitHub go along/);
});

test("a report that wasn't filed keeps their words and its card, and pictures are always a card", async t => {
  const f = await world(t), act: Act = { verb: "report", targets: [{ kind: "report", key: "r1", name: "Empty row" }], texts: ["The row is empty."] };
  f.w.chat = [{ user: "what is this?" }]; await f.run(act);
  f.w.chat = [{ assistant: "Here it is:\n\n> The row is empty.\n\nShall I file the report?", turn: "t1" }, { user: "file the report" }];
  await f.run(act, async () => ({ filed: false, reason: "No sign-in was found.", url: "https://example.com/new" }));
  assert.equal((await f.cards()).filter(isOpen).length, 1);
  const kit = { run: async (_: string, raw: unknown) => { const a = raw as { confirm?: boolean; planId?: string; screenshot_consent?: boolean };
    if (!a.confirm) return { planId: "p1", title: "Empty row", labels: [], body: "The row is empty.\n<!-- report:r1 -->\n", screenshots: { files: ["/tmp/row.png"] } };
    if (a.screenshot_consent === undefined) throw new Error("Ask whether the screenshot may become public.");
    if (a.planId === "p1" && f.w.ran.length === 0) { f.w.ran.push("refused"); throw new Error("GitHub said no. Nothing was filed; the dry run can be run again."); }
    f.w.ran.push("filed"); return { filed: true }; } };
  const seen: number[] = [];
  const reporter = gated(kit, { applies: c => f.deps.applies(c), run: async (c, r, post) => { seen.push(r.images); return await f.gate().run(c, { ...act, ...(r.images ? { unseen: "A picture goes along." } : {}) }, post) as Record<string, unknown>; } }, () => f.w.now);
  await reporter.run(ME, { kind: "bug", fields: {} });
  await assert.rejects(reporter.run(ME, { confirm: true, planId: "p1" }), /may become public/);
  assert.deepEqual(seen, [], "nothing was asked of their words yet");
  assert.match(String((await reporter.run(ME, { confirm: true, planId: "p1", screenshot_consent: true })).why), /A picture goes along/);
  await assert.rejects(reporter.run(ME, { confirm: true, planId: "p1", screenshot_consent: false }), /Nothing was filed/);
  assert.equal((await reporter.run(ME, { confirm: true, planId: "p1", screenshot_consent: false })).filed, true, "their words still count after a refusal");
  assert.deepEqual([f.w.ran, seen], [["refused", "filed"], [1, 0, 0]]);
  assert.equal((await f.cards()).filter(isOpen).length, 0);
});

test("a message older than what is remembered of used ones allows nothing, so nothing runs twice on it", async t => {
  const day = 86_400_000, dir = await tempDir(t, "old-words-"), w = { now: NOW + 1_000 }, ran: string[] = [];
  const store = { mutateWorkspace: async () => { throw new Error("unused"); }, snapshot: async () => ({}) } as never;
  const gate = () => new TheirWord({ directory: dir, applies: async () => false, turn: () => ({ id: "t1", at: null }), store, mode: async () => "work-around", over: async () => new Map(), holder: async () => { throw new Error("unused"); }, now: () => w.now,
    read: async () => ({ start: true, entries: [{ seqStart: 0, timestamp: new Date(NOW).toISOString(), turnId: "t1", item: { type: "user_message", text: "Mark acme/app#12 ready for review", messageId: `msg_${NOW}_m1` } }] }) as never,
    sources: { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false }, known: async () => ({ workspaces: [], prs: ["acme/app#12"] }) });
  const ready = () => gate().run("agent-2", { verb: "ready", targets: [{ kind: "pr", key: "acme/app#12", name: "acme/app#12" }] }, async () => { ran.push("ready"); return { state: "submitted" }; }, { own: ["acme/app#12"], refuse: async () => "card" });
  await ready(); assert.equal(ran.length, 1);
  for (const days of [0, 1, 29, 30, 31, 90]) { w.now = NOW + 1_000 + days * day; assert.equal(await ready(), "card", `${days} days later`); }
  assert.equal(ran.length, 1);
});

test("a yes, or \"it\", is about a message that was finished before they sent it, in every reader", async () => {
  const T = NOW - 600_000, ASK = "Shall I merge acme/app#12?", OWN = ["acme/app#12"], quiet = { defer: async () => false, session: async () => false, schedule: async () => false };
  type Row = { at?: number; text: string; id?: string };
  /** The agent's lines, what they wrote with the id and the time it arrived with, and what came after. */
  const chat = (before: Row[], mine: { at?: number; id: string; text?: string }, after: Row[] = []) => [
    ...before.map(r => ({ item: { type: "assistant_message", text: r.text, ...(r.id ? { messageId: r.id } : {}) }, at: r.at, turnId: "t1" })), { item: { type: "user_message", text: mine.text ?? "yes", messageId: mine.id }, at: mine.at, turnId: "t2" },
    ...after.map(r => ({ item: { type: "assistant_message", text: r.text, ...(r.id ? { messageId: r.id } : {}) }, at: r.at, turnId: "t2" })), { item: { type: "tool_call", name: "x" }, at: T + 120_000, turnId: "t2" },
  ].map(({ item, at, turnId }, i) => ({ seqStart: i, item, turnId, ...(at === undefined ? {} : { timestamp: new Date(at).toISOString() }) }));
  const pressed = (at: number) => `msg_${at}_ab12`, line = "line-1", noted = (at: number): Ledger => [{ agentId: ME, messageId: line, at: new Date(at).toISOString(), by: "developer" }];
  const cases: [string, ReturnType<typeof chat>, boolean, Ledger?][] = [
    ["finished, then a yes", chat([{ at: T, text: ASK }], { at: T + 5_000, id: pressed(T + 4_900) }), true],
    ["it was still being written", chat([{ at: T + 4_950, text: ASK }], { at: T + 5_000, id: pressed(T + 4_900) }), false],
    ["written while their yes waited in the queue", chat([{ at: T + 30_000, text: ASK }], { at: T + 60_000, id: pressed(T) }), false],
    ["the rest of that message came after the yes", chat([{ at: T, text: ASK, id: "a1" }], { at: T + 5_000, id: pressed(T + 4_900) }, [{ at: T + 5_100, text: " Or shall I wait for Dana?", id: "a1" }]), false],
    ["the answer to the yes is another message", chat([{ at: T, text: ASK, id: "a1" }], { at: T + 5_000, id: pressed(T + 4_900) }, [{ at: T + 5_100, text: "On it.", id: "a2" }]), true],
    ["the first half was there, the last wasn't", chat([{ at: T, text: "Both are green." }, { at: T + 5_000, text: ASK }], { at: T + 5_100, id: pressed(T + 5_050) }), false],
    ["a clock that runs ahead", chat([{ at: T, text: ASK }], { at: T + 30_000, id: pressed(T + 90_000) }), false],
    ["a clock a second ahead", chat([{ at: T, text: ASK }], { at: T + 5_000, id: pressed(T + 6_000) }), true],
    ["a clock a second ahead, and it was still being written", chat([{ at: T + 4_990, text: ASK }], { at: T + 5_000, id: pressed(T + 6_000) }), false],
    ["a clock that runs behind", chat([{ at: T, text: ASK }], { at: T + 5_000, id: pressed(T - 60_000) }), false],
    ["the chat has no time for it", chat([{ text: ASK }], { at: T + 5_000, id: pressed(T + 4_900) }), false],
    ["on a line, and it was there when they wrote it", chat([{ at: T, text: ASK }], { at: T + 60_000, id: line }), true, noted(T + 5_000)],
    ["on a line, and it was written while theirs was on its way", chat([{ at: T + 30_000, text: ASK }], { at: T + 60_000, id: line }), false, noted(T + 5_000)],
  ];
  for (const [what, rows, seen, ledger = []] of cases) {
    const sources = { ...quiet, ledger: async () => ledger }, read = async () => ({ entries: rows, start: true });
    for (const all of [true, false]) {
      const [said] = await theirMessages(read, ME, sources, { id: "t2", at: null }, NOW, () => null, all);
      assert.equal(coveredBy([said!], merge(12), { workspaces: [], prs: OWN, ...(all ? { own: OWN, ended: [] } : {}) })[0]!.by !== null, seen, `${what}, ${all ? "an agent" : "the Assistant"}`);
    }
    const [turn] = await developerTurns(read, ME, sources, NOW, 9, () => false);
    assert.equal(turn!.message, "yes", what); assert.equal(turn!.proposal.includes(ASK), seen, `${what}, a start`);
  }
  // "It" allows what the one open pull request leaves no doubt about, unless the unfinished message named another one.
  const it = async (text: string) => { const [said] = await theirMessages(async () => ({ entries: chat([{ at: T + 4_990, text }], { at: T + 5_000, id: pressed(T + 4_980), text: "merge it" }), start: true }), ME, { ...quiet, ledger: async () => [] }, { id: "t2", at: null }, NOW, () => null, true); return coveredBy([said!], merge(12), { workspaces: [], prs: [...OWN, "acme/app#13"], own: OWN, ended: [] })[0]!.by !== null; };
  assert.deepEqual([await it("The checks are green."), await it("acme/app#12 is green."), await it("acme/app#13 is green.")], [true, true, false]);
});

test("a message without a time allows nothing, and a no in it still takes back what they asked for before it", async () => {
  const sources = { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false }, OWN = ["acme/app#12"];
  const row = (text: string, timestamp?: string, i = 0) => ({ seqStart: i, turnId: "t2", item: { type: "user_message", text, messageId: `msg_${NOW - 50_000 + i * 1_000}_m${i}` }, ...(timestamp === undefined ? {} : { timestamp }) });
  const at = (i: number) => new Date(NOW - 50_000 + i * 1_000).toISOString();
  for (const none of [undefined, "", "soon"]) {
    // [what, the chat, whether it allows the merge]
    const cases: [string, [string, string | undefined][], boolean][] = [
      ["a dated yes", [["merge #12", at(0)]], true],
      ["an undated yes", [["merge #12", none]], false],
      ["an undated no after a dated yes", [["merge #12", at(0)], ["don't merge #12", none]], false],
      ["a dated yes after that no", [["merge #12", at(0)], ["don't merge #12", none], ["merge #12", at(2)]], true],
      ["an undated no before a dated yes", [["don't merge #12", none], ["merge #12", at(1)]], true],
      ["an undated yes after a dated no", [["don't merge #12", at(0)], ["merge #12", none]], false],
    ];
    for (const [what, chat, allows] of cases) for (const all of [true, false]) {
      const said = await theirMessages(async () => ({ entries: chat.map(([text, t], i) => row(text, t, i)), start: true }), ME, sources, { id: "t2", at: null }, NOW, () => null, all);
      assert.equal(coveredBy(said, merge(12), { workspaces: [], prs: OWN, ...(all ? { own: OWN, ended: [] } : {}) })[0]!.by !== null, allows, `${what} (${none}), ${all ? "an agent" : "the Assistant"}`);
      assert.equal(said.length, chat.length, `${what}: each in its place`);
    }
    const starts = async (chat: [string, string | undefined][]) => (await developerTurns(async () => ({ entries: chat.map(([text, t], i) => row(text, t, i)), start: true }), ME, sources, NOW, 9, () => false)).map(x => x.message);
    assert.deepEqual(await starts([["Start a workspace for the docs", none]]), [], "a start: an undated message asks for nothing");
    assert.deepEqual(await starts([["Start a workspace for the docs", at(0)], ["no, leave it", none]]), [], "a start: nothing before an undated one counts");
    assert.deepEqual(await starts([["no, leave it", none], ["Start a workspace for the docs", at(1)]]), ["Start a workspace for the docs"], "a start: a dated one after it counts");
  }
});

for (const [when, resent, none] of [["without a time", false, undefined], ["with an empty time", false, ""], ["with an unreadable time", false, "soon"], ["sent again, when the order of their words isn't clear", true, undefined]] as const)
  test(`what they typed, picked or wrote on a card, ${when}: a yes allows nothing and a no takes back`, async () => {
    const T = NOW - 600_000, OWN = ["acme/app#12"], iso = (ms: number) => new Date(ms).toISOString(), DOCS = "Start a workspace for the docs", TYPED = `msg_${T + 20_000}_n1`;
    const ledger: Ledger = [{ agentId: ME, messageId: "click", at: iso(T + 20_000), by: "developer" }, { agentId: ME, messageId: "agents", at: iso(T + 20_000), by: "agent:other" }];
    const sources = { ledger: async () => ledger, defer: async () => false, session: async () => false, schedule: async () => false };
    const row = (text: string, id: string, timestamp?: string) => ({ turnId: "t2", item: { type: "user_message", text, messageId: id }, ...(timestamp === undefined ? {} : { timestamp }) });
    // Something else of theirs came between the first time and this one, so nobody can tell the order.
    const between = row("thanks", `msg_${T + 30_000}_q1`, iso(T + 30_100));
    const then = (text: string, id: string) => resent ? [between, row(text, `${RESENT}${id}`, iso(T + 60_000))] : [row(text, id, none)];
    const read = (rows: object[]) => async () => ({ entries: rows.map((r, seqStart) => ({ seqStart, ...r })) as never, start: true }), first = (text: string) => row(text, `msg_${T}_y1`, iso(T + 50));
    const allows = async (rows: object[], all: boolean) => coveredBy(await theirMessages(read(rows), ME, sources, { id: "t2", at: null }, NOW, () => null, all), merge(12), { workspaces: [], prs: OWN, ...(all ? { own: OWN, ended: [] } : {}) })[0]!.by !== null;
    const starts = async (rows: object[]) => (await developerTurns(read(rows), ME, sources, NOW, 9, () => false)).map(x => x.message);
    const card = (ask: string, words: string) => `Follow-up answer Q4 (${ask}): ${words}`;
    const ways: [string, string, (ask: string, words: string) => string][] = [["typed", TYPED, (_, words) => words], ["picked", "click", (ask, words) => card(ask, `B \u2014 ${words}`)], ["wrote on the card", "click", (ask, words) => card(ask, `Something else \u2014 "${words}"`)]];
    for (const [way, id, say] of ways) {
      for (const all of [true, false]) {
        const who = `${way}, ${all ? "an agent" : "the Assistant"}`;
        assert.equal(await allows([first("merge #12"), ...then(say("Merge acme/app#12?", "Don't merge acme/app#12"), id)], all), false, `their no, ${who}`);
        assert.equal(await allows(then(say("Merge acme/app#12?", "merge acme/app#12"), id), all), false, `their yes, ${who}`);
      }
      assert.equal((await starts([first(DOCS), ...then(say(`${DOCS}?`, "No, don't start it"), id)])).includes(DOCS), false, `a start they took back, ${way}`);
      assert.deepEqual((await starts(then(say(`${DOCS}?`, DOCS), id))).filter(m => m.includes(DOCS)), [], `a start they asked for, ${way}`);
    }
    if (resent) for (const all of [true, false]) assert.equal(await allows([first("merge #12"), between], all), true, "what came between takes nothing back by itself");
    for (const all of [true, false]) assert.equal(await allows([first("merge #12"), ...then(card("Merge acme/app#12?", "B \u2014 Don't merge acme/app#12"), "agents")], all), true, `another agent's answer changes nothing, ${all}`);
    assert.ok((await starts([first(DOCS), ...then(card(`${DOCS}?`, "B \u2014 No, don't start it"), "agents")])).includes(DOCS), "nor for a start");
  });

const RESENT = "smart-session-resend-0f1e2d3c-1111-4222-8333-444455556666-";
test("a message Smart Session sends again is judged by its first id, with the time they first sent it", async () => {
  const T = NOW - 600_000, ASK = "Shall I merge acme/app#12?", OWN = ["acme/app#12"], FIRST = `msg_${T + 5_000}_ab12`, FULL = "Prompt is too long", LINE = "line-1";
  type Row = { say?: string; user?: string; id?: string; at: number };
  const noted: Ledger = [{ agentId: ME, messageId: LINE, at: new Date(T + 5_000).toISOString(), by: "developer" }], theirs = { ledger: noted };
  // [what, the chat before it, the message sent again, whether it allows the merge]
  const again = (user: string, id = `${RESENT}${FIRST}`): Row => ({ user, id, at: T + 60_000 }), offer: Row = { say: ASK, at: T }, full: Row = { say: FULL, at: T + 7_000 }, first = (user: string): Row => ({ user, id: FIRST, at: T + 5_100 });
  const other = (user: string, id = `msg_${T + 30_000}_cd34`): Row => ({ user, id, at: T + 30_100 });
  const PLAIN = "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55", cases: [string, Row[], boolean, { ledger?: Ledger; start?: boolean }?][] = [
    ["named, and the first one isn't in the chat any more", [again("merge acme/app#12")], true],
    ["named, and the first one is still there", [first("merge acme/app#12"), full, again("merge acme/app#12")], true],
    ["a yes to what stood there when they first sent it", [offer, first("yes"), full, again("yes")], true],
    ["a yes, and the offer came after they first sent it", [{ say: ASK, at: T + 20_000 }, again("yes")], false],
    ["a yes, with the offer between its two rows", [first("yes"), { say: ASK, at: T + 20_000 }, again("yes")], false],
    ["they took it back meanwhile", [other("don't merge acme/app#12"), again("merge acme/app#12")], false],
    ["they took it back meanwhile, and the first one is still there", [first("merge acme/app#12"), full, other("don't merge acme/app#12"), again("merge acme/app#12")], false],
    ["a no sent again, its first one gone and more of theirs since", [other("merge acme/app#12", `msg_${T + 2_000}_aa11`), other("thanks"), again("don't merge acme/app#12")], false],
    ["only a /compact of theirs between", [first("merge acme/app#12"), full, other("/compact"), again("merge acme/app#12")], true],
    ["another message sent again between", [again("Look at the docs too", `${RESENT}msg_${T + 4_000}_ef56`), again("merge acme/app#12")], true],
    ["a no between that nobody can say they wrote", [other("don't merge acme/app#12", PLAIN), again("merge acme/app#12")], false],
    ["the same, and the first one is still there", [first("merge acme/app#12"), full, other("don't merge acme/app#12", PLAIN), again("merge acme/app#12")], false],
    ["a program's message between", [other("Read the notes and carry on.", LINE), again("merge acme/app#12")], true, { ledger: [{ agentId: ME, messageId: LINE, at: new Date(T + 30_000).toISOString() }] }],
    ["a later no was sent again before it", [{ ...again("don't merge acme/app#12", `${RESENT}msg_${T + 30_000}_cd34`), at: T + 50_000 }, again("merge acme/app#12")], false],
    ["a no sent again before it, and nobody knows when it was first sent", [{ ...again("don't merge acme/app#12", `${RESENT}${PLAIN}`), at: T + 50_000 }, again("merge acme/app#12")], false],
    ["it was sent again twice", [{ ...again("merge acme/app#12"), at: T + 50_000 }, again("merge acme/app#12")], true],
    ["what was read of the chat begins after they first sent it", [{ say: "Working on it.", at: T + 40_000 }, again("merge acme/app#12")], false, { start: false }],
    ["what was read of the chat begins before that", [{ say: "Working on it.", at: T + 2_000 }, again("merge acme/app#12")], true, { start: false }],
    ["with an image that didn't come along", [again("merge acme/app#12\n\n(An image came with this message and could not be sent again: the conversation was full when it first arrived.)")], true],
    ["from a line, by Follow-up's own list", [again("merge acme/app#12", `${RESENT}${LINE}`)], true, theirs],
    ["the first id isn't theirs", [again("merge acme/app#12", `${RESENT}8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55`)], false],
    ["a message of Smart Session's own", [again("merge acme/app#12", "smart-session-0f1e2d3c-1111-4222-8333-444455556666")], false],
    ["something else in front of a typed id", [again("merge acme/app#12", `smart-session-resend-1-${FIRST}`)], false],
    ["a first id later than its arrival", [again("merge acme/app#12", `${RESENT}msg_${T + 90_000}_ab12`)], false],
  ];
  for (const [what, rows, allows, { ledger = [], start = true } = {}] of cases) {
    const sources = { ledger: async () => ledger, defer: async () => false, session: async () => false, schedule: async () => false };
    // Everything before the message sent again was over when it came.
    const entries = [...rows.map((r, i) => ({ seqStart: i, turnId: i === rows.length - 1 ? "t2" : "t1", timestamp: new Date(r.at).toISOString(), item: r.user === undefined ? { type: "assistant_message", text: r.say } : { type: "user_message", text: r.user, messageId: r.id } })),
      { seqStart: rows.length, turnId: "t2", timestamp: new Date(T + 61_000).toISOString(), item: { type: "tool_call", name: "x" } }], read = async () => ({ entries, start });
    const asked = (await developerTurns(read as never, ME, sources, NOW, 9, () => false)).map(x => x.message);
    if (/^(a no between|the same, and|a later no|a no sent again before|what was read|it was sent again)/.test(what)) assert.equal(asked.some(m => m.startsWith("merge")), allows, `${what}, a start`);
    for (const all of [true, false]) {
      const said = await theirMessages(read, ME, sources, { id: "t2", at: null }, NOW, () => null, all);
      assert.equal(coveredBy(said, merge(12), { workspaces: [], prs: OWN, ...(all ? { own: OWN, ended: [] } : {}) })[0]!.by !== null, allows, `${what}, ${all ? "an agent" : "the Assistant"}`);
      assert.ok(!said.some(m => !m.maybe && m.id.startsWith("smart-session-resend-")), "used words are remembered by the first id");
    }
  }
  const turns = (entries: object[]) => developerTurns(async () => ({ entries: entries.map((e, seqStart) => ({ seqStart, ...e })) as never, start: true }), ME, { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false }, NOW, 9, () => false);
  const row = (r: Row) => ({ timestamp: new Date(r.at).toISOString(), item: r.user === undefined ? { type: "assistant_message", text: r.say } : { type: "user_message", text: r.user, messageId: r.id } });
  assert.deepEqual((await turns([offer, first("yes"), full, again("yes")].map(row))).map(x => [x.message, x.proposal.trim()]), [["yes", ASK]], "a start: once, with its offer");
  assert.deepEqual((await turns([other("forget it"), again("start one for the docs")].map(row))).map(x => x.message), [], "a start: nobody can tell the order of their words, so nothing older counts");
});

test("words used before a full conversation aren't used again when they are sent again", async t => {
  const f = await world(t), id = `msg_${rowAt(0)}_m0`;
  f.w.chat = [{ user: "merge #12", id }, { tool: true }];
  await f.run(merge(12)); assert.deepEqual(f.w.ran, ["acme/app#12"]);
  f.w.turn = { id: "t3", at: null };
  f.w.chat.push({ assistant: "Prompt is too long" }, { user: "merge #12", id: `${RESENT}${id}`, turn: "t3" }, { tool: true, turn: "t3" });
  const said = await f.run(merge(12));
  assert.deepEqual([f.w.ran, said.why], [["acme/app#12"], "You said it once, and it was done then."]);
});

test("the card says beside Done what it is about, and why it asks stands under it", async t => {
  const f = await world(t);
  f.w.chat = [{ user: "how is #12 doing?" }, { tool: true }];
  await f.run(merge(12));
  const [q] = await f.cards();
  assert.deepEqual([q!.question, q!.title, q!.options.map(o => o.label)], ["Merge acme/app#12", "Merge acme/app#12", ["Done"]]);
  assert.match(q!.background!, /Open it to do it\.$/);
});
