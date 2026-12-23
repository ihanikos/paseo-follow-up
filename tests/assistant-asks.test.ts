import { testStore, rm, tempDir, fileTempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { Engine, type Gateway, type Runtime } from "../server/engine";
import { Store } from "../server/store";
import { Inbox, type Directory } from "../server/inbox";
import { TelegramDecisions, type DecisionRoute } from "../server/telegram-decisions";
import { askQuestion, needsYouQuestions } from "../server/questions";
import { ASSISTANT_KEY, assistantAsks, assistantRecord, questionHolders } from "../shared/model";
import { overseerRowState } from "../shared/overseer";
import { newEntry } from "../shared/inbox";
import { briefSchema } from "../shared/brief";
import { testQueue } from "./support/queue";

// Invariant 1153 (the-assistants-asks-are-questions). 2026-12-21, the developer: the Assistant "can ask me questions
// and ... needs you ... inside the transcript. And on the sidebar it displays [one]. But I can't see in the assistant,
// in one place, all the stuff that need me." Its needs_you was a brief only: no question, nothing in its panel, no
// answer from Telegram or Slack settling the card. Now its asks are questions under the reserved `assistant` key, one
// record that the panel, its chat card, its row and the channel messages all answer. Every string here is invented.

const ASSISTANT = "assistant-agent";
const NOW = Date.parse("2026-11-16T09:00:00.000Z");
const second = { title: "Rotate acme-web's staging token?", question: "It expires Friday; the rotation restarts the preview pods.", options: [{ letter: "A", label: "Rotate now" }, { letter: "B", label: "Thursday night" }], recommend: "B" };
const ask = { title: "Ship acme-billing's retry change today?", question: "Green and reviewed; two people on call this weekend.", options: [{ letter: "A", label: "Today, behind the flag" }, { letter: "B", label: "Wait for Monday" }], recommend: "A" };

async function setup(t: { after(fn: () => unknown): void }) {
  const root = fileTempDir("follow-assistant-asks-");
  const store = testStore(Store, root);
  await store.ensureAssistant(ASSISTANT, () => assistantRecord(ASSISTANT, NOW));
  await store.mutateWorkspace(ASSISTANT_KEY, w => { askQuestion(w, ASSISTANT, ask as never, "work-around", NOW); });
  const runtime: Runtime = { busy: false, reason: null, archived: false };
  const gateway: Gateway = { observe: async () => runtime, send: async () => undefined, label: async () => undefined, prepareRecovery: async () => ({ agentId: "r", contextPath: "/r.json" }) };
  const q = await testQueue(root);
  const engine = new Engine(store, { observe: async () => new Map() } as never, gateway, q.queue.now);
  engine.attachQueue(q.queue);
  t.after(async () => { q.queue.stop(); await q.queue.writer.flush().catch(() => undefined); await store.flush().catch(() => undefined); await rm(root, { recursive: true, force: true }); });
  return { store, engine, q };
}

test("1153: the Assistant's ask is a question on its own record, never a workspace in the list", async t => {
  const { store } = await setup(t);
  const state = await store.snapshot();
  assert.deepEqual(state.workspaces, [], "no list, count or repair sees it");
  assert.equal(state.assistant?.questions[0]?.id, "Q1", "an id like any question's");
  assert.deepEqual(assistantAsks(state, NOW).map(q => q.title), [ask.title], "its panel's asks");
  assert.equal(questionHolders(state).at(-1)?.id, ASSISTANT_KEY, "the change hooks see it beside the workspaces");
});

test("1153: an answer from the panel is recorded on its record and goes to the Assistant itself", async t => {
  const { store, engine, q } = await setup(t);
  q.queue.start();
  await engine.answer(ASSISTANT_KEY, "Q1", "A", undefined, "send");
  await engine.idle();
  assert.equal((await store.snapshot()).assistant?.questions[0]?.answer?.choice, "A");
  assert.deepEqual(q.delivered.map(d => [d.target.workspaceId, d.target.recipients]), [[null, [ASSISTANT]]], "to the Assistant, matched by agent (its record has no Paseo workspace)");
  assert.deepEqual(assistantAsks(await store.snapshot(), NOW), [], "answered, it leaves the panel");
});

test("1153: answered on Telegram or Slack, it settles the panel, the row and the chat card", async t => {
  const { store, engine } = await setup(t);
  // The channel line (Telegram; Slack runs the same class with its own text), answering through the card's own path.
  const dir = await tempDir(t, "follow-assistant-asks-line-");
  const edits: string[] = [];
  const route: DecisionRoute = { chatId: 5150, bot: "4242" };
  const line = new TelegramDecisions({
    directory: dir, cards: async () => [], bot: async () => "4242", send: async () => 31001, edit: async (_c, _m, text) => { edits.push(text); },
    answer: (ws, id, letter, words) => engine.answer(ws, id, letter, words, "send").then(() => undefined),
    name: async ws => ws === ASSISTANT_KEY ? "Assistant" : "The agent", token: () => "tok1",
  });
  const question = (await store.snapshot()).assistant!.questions[0]!;
  assert.equal(await line.forward(route, ASSISTANT, ASSISTANT_KEY, question), true);
  // The chat card: the brief its needs_you made, linked to Q1 on the Assistant's record.
  const inboxDir = await tempDir(t, "follow-assistant-asks-inbox-");
  const directory: Directory = { async agents() { return []; }, async workspaces() { return []; }, async agent() { return null; }, async tail() { return []; }, async clearAttention() {} };
  const inbox: Inbox = testStore(Inbox, inboxDir, {
    enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), directory, now: () => NOW, writeMs: 0, guard: async () => null,
    briefs: { async sink() {}, async call() { return null; }, async pr() { return null; } },
    sources: { ledger: async () => (await inbox.store.snapshot()).ledger, defer: async () => false, session: async () => false, schedule: async () => false },
  });
  await inbox.store.mutate(s => {
    const e = newEntry(ASSISTANT);
    e.needs = { reasons: [{ reason: "finished", at: new Date(NOW).toISOString(), detail: ask.title, dedupeKey: "t1" }], since: new Date(NOW).toISOString() };
    e.brief = briefSchema.parse({ id: "brief:t1", turnId: "t1", source: "agent", kind: "decision", ask: ask.title, questionIds: ["Q1"], workspaceId: ASSISTANT_KEY, at: new Date(NOW).toISOString(),
      decisions: [{ id: "Q1", question: ask.question, options: ask.options }] });
    s.entries[ASSISTANT] = e;
  });
  const status = async () => ({ enabled: true, agentId: ASSISTANT, error: null, asks: assistantAsks(await store.snapshot(), NOW) });
  assert.equal(overseerRowState(await status(), null)?.line, `Asks you · ${ask.title}`, "before: the row asks");

  assert.equal(await line.press(5150, "qa:tok1:B"), "Sent: B. Wait for Monday");
  await engine.idle();
  const after = await store.snapshot();
  assert.equal(after.assistant?.questions[0]?.answer?.choice, "B", "one record, answered from the line");
  assert.deepEqual(assistantAsks(after, NOW), [], "the panel's block empties");
  assert.equal(overseerRowState(await status(), null)?.state, "idle", "the row stops asking");
  await inbox.questionsChanged(questionHolders(after));
  assert.notEqual((await inbox.store.snapshot()).entries[ASSISTANT]?.brief?.state, "open", "the chat card settles");

  // And the other way: answered in Paseo, the line's message says so (the store's change hook passes the same holders).
  await store.mutateWorkspace(ASSISTANT_KEY, w => { askQuestion(w, ASSISTANT, second as never, "work-around", NOW); });
  const q2 = (await store.snapshot()).assistant!.questions.find(x => x.id === "Q2")!;
  await line.forward(route, ASSISTANT, ASSISTANT_KEY, q2);
  await engine.answer(ASSISTANT_KEY, "Q2", "A", undefined, "send");
  const before = edits.length;
  await line.questionsChanged(questionHolders(await store.snapshot()));
  assert.equal(edits.length, before + 1, "the Telegram or Slack message loses its buttons and says what was chosen");
});

test("1153: the row counts its open asks and names the first", async t => {
  const { store } = await setup(t);
  await store.mutateWorkspace(ASSISTANT_KEY, w => { askQuestion(w, ASSISTANT, second as never, "work-around", NOW); });
  const asks = assistantAsks(await store.snapshot(), NOW);
  assert.equal(overseerRowState({ enabled: true, agentId: ASSISTANT, error: null, asks }, null)?.line, `Asks you · 2 · ${ask.title}`);
  assert.equal(overseerRowState({ enabled: true, agentId: ASSISTANT, error: null, asks }, { status: "idle", needs: null, snooze: { until: new Date(NOW + 3_600_000).toISOString() }, brief: null } as never)?.state, "idle", "put off with Later, it waits");
});

test("1153: its action ask is a Done card of its own (it has no tasks to fold into)", () => {
  const w = assistantRecord(ASSISTANT, NOW);
  const call = { kind: "action", ask: "Approve acme-web's staging login in your browser", context: "Sign in once, then press Done." };
  const made = needsYouQuestions(w, ASSISTANT, call, "work-around", NOW, null, null, { actionCard: true });
  assert.deepEqual(made.createdIds, ["Q1"]);
  assert.equal(w.questions[0]?.need, "action");
  assert.deepEqual(w.questions[0]?.options.map(o => o.label), ["Done"]);
  assert.equal(w.questions[0]?.question, call.context, "its context is the card's text");
  assert.deepEqual(needsYouQuestions(assistantRecord(ASSISTANT, NOW), ASSISTANT, call, "work-around", NOW, null, null).createdIds, [], "a workspace's action still folds into its task's card only");
});
