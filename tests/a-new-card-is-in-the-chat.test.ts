// a-new-card-is-in-the-chat: a press or a start came to nothing, so the worker made a new card and told the Assistant.
// The turn that message arrives in draws the card in the Assistant's chat, once. It drew nothing: the card is made just
// before that turn, and a turn's end counted only what was asked inside it (invariant 905). Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { fileTempDir, rm, testStore } from "./support/store-temp-dir";
import { quiesce } from "./support/queue";
import { heldFixture } from "./support/held-plans";
import { Inbox, type AgentInfo, type Directory } from "../server/inbox";
import { askQuestion, turnQuestionsRecord } from "../server/questions";
import { briefCardShown } from "../shared/brief";
import { needsYou } from "../shared/attention";
import { ENVELOPE_SEPARATOR } from "../shared/queue";
import { TurnTimeline } from "../server/turn-timeline";
import { needsYouBlock } from "../shared/needs-block";
import { closeAsk } from "../shared/questions";
import { ASSISTANT_KEY } from "../shared/assistant-key";
import type { NeedsYouRecord } from "../shared/brief";

type T = Parameters<typeof heldFixture>[0];
const T0 = Date.parse("2026-11-23T09:00:00.000Z"), SKIP = { label: "Leave it" };

/** The Assistant's chat over the held-plans worker: each turn hears `heard` and ends as the worker ends it. */
async function chat(t: T) {
  const f = await heldFixture(t), root = fileTempDir("new-card-in-chat-"), me = f.parts.assistant;
  let now = T0 + 60_000, stated: NeedsYouRecord | null = null, n = 0;
  const agent = (): AgentInfo => ({ id: me, workspaceId: "wa", parentAgentId: null, title: "Assistant", status: "idle", archivedAt: null, updatedAt: null, lastUserMessageAt: null, requiresAttention: false, attentionReason: null });
  // The turns are read as the worker reads them (server/turn-timeline.ts): each one from its last message on.
  const rows: { seqStart: number; seqEnd: number; item: unknown }[] = [], timeline = new TurnTimeline(() => now);
  const say = (type: string, text: string) => { const seq = rows.length + 1; rows.push({ seqStart: seq, seqEnd: seq, item: { type, text } }); };
  const paseo = { async fetchAgentTimeline(_id: string, o: { direction?: string; cursor?: { seq: number } }) {
    return { entries: o.direction === "after" ? rows.filter(e => e.seqStart > o.cursor!.seq) : o.direction === "before" ? [] : [...rows], startCursor: rows.length ? { epoch: "e", seq: 1 } : null, endCursor: rows.length ? { epoch: "e", seq: rows.length } : null, epoch: "e", hasNewer: false, hasOlder: false };
  } } as never;
  const directory: Directory = { async agents() { return [agent()]; }, async workspaces() { return [{ id: "wa", name: "Assistant" }]; }, async agent(id) { return id === me ? agent() : null; }, async tail() { return []; }, turnStart: () => timeline.started(paseo, me), turnItems: (_id, turnId) => timeline.ended(paseo, me, turnId), joined: () => timeline.takeJoined(me), async clearAttention() {} };
  const record = async () => (await f.parts.store.snapshot()).assistant!;
  const inbox: Inbox = testStore(Inbox, root, {
    enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), directory, guard: async () => null, graceMs: 5, settleMs: 40, settleStepMs: 5, now: () => now,
    sources: { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false },
    briefs: { async sink() {}, async call() { return stated; }, async pr() { return null; }, async prs() { return []; }, async workspaceId() { return ASSISTANT_KEY; },
      async turnQuestions(agentId, since, until, turnId, heard) { return turnQuestionsRecord(await record(), agentId, since, until, now, turnId, heard); } },
  });
  t.after(async () => { await quiesce(inbox); await rm(root, { recursive: true, force: true }); });
  await inbox.store.mutate(s => { const at = new Date(T0).toISOString(); s.importedAt = at; s.lastSeen = at; s.primedAt = at; s.notifiedAt = at; });
  /** The cards the turn's end draws in the chat: question ids, or none. */
  const turn = async (heard: string[], o: { during?: () => unknown; states?: Omit<NeedsYouRecord, "at" | "turnId">; stopped?: boolean } = {}) => {
    const id = `t${++n}`, who = { id: me, workspaceId: "wa", parentAgentId: null };
    now += 60_000; stated = null;
    const first = heard[0];
    if (first) say("user_message", first);
    await inbox.turnStarted(who, id);
    now += 60_000; await o.during?.();
    for (const text of heard.slice(1)) say("user_message", text);
    if (o.states) stated = { ...o.states, at: now, turnId: id };
    say("assistant_message", "Something went wrong there. There is a new card about it.");
    now += 60_000;
    await inbox.turnEnded(who, o.stopped ? { kind: "canceled" } as never : { kind: "completed" }, id);
    const w = await record(), list = needsYou(w, now), brief = (await inbox.store.snapshot()).entries[me]?.brief ?? null, row = (await inbox.list()).rows.find(r => r.agentId === me)!;
    if (brief?.turnId !== id || brief.source !== "agent" || !briefCardShown(brief, row, list.length)) return [];
    return needsYouBlock(list, brief, w.questions).cards.map(c => c.kind === "question" ? c.questionId : c.kind);
  };
  /** A press whose start fails, so the worker makes a new card: its id, and the message about it. */
  const fails = async (title = "Refunds column", inTurn = false) => {
    const plan = await f.plan({ title, task: `${title}: the small one.`, project: "acme/app" });
    const id = await f.card(`Start on "${title}"?`, [{ label: "Yes", approves: [plan.askPlanId!] }, SKIP]), before = f.asked.length;
    f.world.creating = () => { throw new Error("no space left"); };
    await f.press(id); await f.settle(); f.world.creating = null;
    assert.equal(f.asked.length, before + 1, "the worker made a card");
    // The fixture's clock stands still, the chat's doesn't.
    if (inTurn) await f.parts.store.mutateWorkspace(ASSISTANT_KEY, w => { w.questions.at(-1)!.askedAt = new Date(now).toISOString(); });
    return { id, card: f.asked.at(-1)!.id, told: (f.tail as { text: string }[]).at(-1)!.text };
  };
  return { f, turn, fails, record, me };
}

test("the turn that tells the Assistant about a new card draws it, and no other turn does", async t => {
  const c = await chat(t), { card, told } = await c.fails();
  assert.match(told, new RegExp(`^Follow-up answer Q1 [\\s\\S]*The developer has a new card about it, ${card}\\.`));
  assert.deepEqual(await c.turn(["What else is open?"]), [], "a turn before the message says nothing of it");
  assert.deepEqual(await c.turn([told]), [card]);
  assert.deepEqual(await c.turn(["Thanks"]), [], "once");
});

test("a message that joins a running turn counts, and one that waits for its end is the next turn's", async t => {
  const c = await chat(t);
  let made = { card: "", told: "" };
  assert.deepEqual(await c.turn(["Anything new?"], { during: async () => { made = await c.fails("Refunds column", true); } }), [], "it isn't told yet");
  assert.deepEqual(await c.turn([made.told]), [made.card]);
  const heard = ["Anything new?"];
  assert.equal((await c.turn(heard, { during: async () => { made = await c.fails("Footer pass", true); heard.push(made.told); } })).includes(made.card), true);
});

test("a card that is answered, closed or replaced before the turn ends isn't drawn", async t => {
  const c = await chat(t);
  const answered = await c.fails();
  assert.deepEqual(await c.turn([answered.told], { during: async () => { await c.f.press(answered.card, "B"); await c.f.settle(); } }), []);
  const closed = await c.fails("Footer pass");
  assert.deepEqual(await c.turn([closed.told], { during: () => c.f.parts.store.mutateWorkspace(ASSISTANT_KEY, w => { closeAsk(w.questions.find(q => q.id === closed.card)!, { at: T0, reason: "It is done.", by: c.me }); }) }), []);
  const replaced = await c.fails("Search box");
  let next = "";
  const drawn = await c.turn([replaced.told], { during: () => c.f.parts.store.mutateWorkspace(ASSISTANT_KEY, w => { next = askQuestion(w, c.me, { title: "Try the search box tomorrow?", question: "Try the search box tomorrow?", options: [{ letter: "A", label: "Yes" }, { letter: "B", label: "No" }], recommend: "A" } as never, "work-around", T0 + 10_000_000, { via: "needs_you", supersedes: [replaced.card] }).question.id; }) });
  assert.equal(drawn.includes(replaced.card), false, `${next} took its place`);
});

test("a turn that says it is done draws it too, and one that asks something else has both", async t => {
  const c = await chat(t), one = await c.fails();
  assert.deepEqual(await c.turn([one.told], { states: { call: { kind: "done", ask: "Nothing needed. I looked at it." }, questionIds: [], createdIds: [] } as never }), [one.card]);
  await c.f.press(one.card, "B"); await c.f.settle();
  const two = await c.fails("Footer pass");
  let own = "";
  const during = async () => { own = await c.f.card("Which colour for the footer?", [{ label: "Grey" }, { label: "Blue" }]); };
  const states = { call: { kind: "decision", ask: "Which colour for the footer?" }, get questionIds() { return [own]; }, createdIds: [] } as never;
  assert.deepEqual((await c.turn([two.told], { during, states })).sort(), [own, two.card].sort());
});

test("only Follow-up's own message about it counts, never words that name the card", async t => {
  const c = await chat(t), { card, told } = await c.fails();
  assert.deepEqual(await c.turn([`What is ${card} about?`]), []);
  assert.deepEqual(await c.turn([`They wrote:\n> ${told.split("\n")[0]}\nIs ${card} real?`]), []);
  assert.deepEqual(await c.turn([told.replaceAll(card, "Q99")]), [], "an answer that doesn't name it");
});

test("two answers in one message: each one's new card is drawn", async t => {
  const c = await chat(t), one = await c.fails(), two = await c.fails("Footer pass");
  const id = await c.f.card("Which colour for the footer?", [{ label: "Grey" }, { label: "Blue" }]);
  await c.f.press(id); await c.f.settle();
  const plain = (c.f.tail as { text: string }[]).at(-1)!.text;
  assert.deepEqual((await c.turn([[plain, one.told, two.told].join(ENVELOPE_SEPARATOR)])).sort(), [one.card, two.card].sort());
});

test("a message that arrives after it, in the same turn, doesn't hide the card", async t => {
  const c = await chat(t);
  await c.turn(["Good morning"]);
  const one = await c.fails();
  assert.deepEqual(await c.turn([one.told, "OK, thanks"]), [one.card], "it started the turn");
  await c.f.press(one.card, "B"); await c.f.settle();
  const two = await c.fails("Footer pass");
  assert.deepEqual(await c.turn(["Anything else?", two.told, "Never mind"]), [two.card], "it joined the turn");
  assert.deepEqual(await c.turn(["Thanks"]), [], "once");
});

test("a turn that was stopped drew nothing, so the next one draws the card", async t => {
  const c = await chat(t);
  await c.turn(["Good morning"]);
  const { card, told } = await c.fails();
  assert.deepEqual(await c.turn([told], { stopped: true }), []);
  assert.deepEqual(await c.turn(["Go on"]), [card]);
  assert.deepEqual(await c.turn(["Thanks"]), [], "once");
});
