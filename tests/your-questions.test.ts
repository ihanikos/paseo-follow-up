import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ContextRequests, CONTEXT_FILE } from "../server/context-requests";
import { CONTEXT_MAX, type ContextRequest } from "../shared/catch-up";
import { agentQuestionPrompt, capturedAnswer, newQuestionId, migrateContext, questionCounts, questionHistory, questionOutcome, questionsByWorkspace, questionTask, unreadAnswer } from "../shared/your-questions";
import { rm, trackPersistence, fileTempDir } from "./support/store-temp-dir";

const free = { workspaceId: "w1", agentId: "a1", cardKey: null, card: "", target: "agent" as const, ask: "Why does the retry use a fixed 30 s gap?", via: "field" as const };

async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const directory = fileTempDir("your-questions-");
  let now = Date.parse("2026-11-26T10:00:00.000Z");
  const clock = () => now;
  const store = trackPersistence(directory, new ContextRequests(directory, clock));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, store, clock, tick: (ms: number) => { now += ms; } };
}
const turn = (id: string, ...after: { type: string; text: string }[]) => [
  { type: "user_message", text: "Earlier work" }, { type: "assistant_message", text: "Unrelated reply" },
  { type: "user_message", text: `Your question (${id})\nThe developer asks: "…"` }, ...after,
];

test("a free question has no card, is always new, and is asked of the agent named", async t => {
  const { store } = await fixture(t);
  const a = await store.ask(free, "developer", "a1");
  const b = await store.ask(free, "developer", "a1");
  assert.ok(a.fresh && b.fresh, "two free questions are two questions, never deduped by a card");
  assert.equal(a.request.cardKey, null);
  assert.equal(a.request.via, "field");
  assert.equal(a.request.askedOf, "a1");
});

/** The turn started with the question; its items do too (`slice(2)`), as the worker reads them. */
const began = { startedAt: Date.parse("2026-11-26T10:00:01.000Z") };
test("turn-end capture: the last assistant message after the question is the answer, from its chat", async t => {
  const { store } = await fixture(t);
  const { request } = await store.ask(free, "developer", "a1");
  await store.delivered(request.id, "2026-11-26T10:00:00.000Z");
  await store.turnEnded("a1", turn(request.id, { type: "assistant_message", text: "Looking." }, { type: "tool_call", text: "" } as never, { type: "assistant_message", text: "**Because** the gateway retries for 60 s." }), began);
  const r = (await store.get(request.id))!;
  assert.equal(r.state, "chat");
  assert.equal(r.answer, "Because the gateway retries for 60 s.", "the last message, Markdown emphasis dropped");
  assert.equal(questionOutcome(r), "Answered · from its chat");
  assert.ok(unreadAnswer(r));
});

test("a turn that only compacted answers nothing: the question keeps asking until a real turn ends (invariant 130)", async t => {
  const { store } = await fixture(t);
  const { request } = await store.ask(free, "developer", "a1");
  await store.delivered(request.id, "2026-11-26T10:00:00.000Z");
  await store.turnEnded("a1", [{ type: "user_message", text: "/compact" }, { type: "compaction", status: "completed", trigger: "manual" }]);
  assert.equal((await store.get(request.id))!.state, "asking");
  await store.turnEnded("a1", turn(request.id, { type: "assistant_message", text: "Because the gateway retries." }).slice(2), began);
  assert.equal((await store.get(request.id))!.answer, "Because the gateway retries.");
});

test("the agent worked on it and said nothing: answered in its chat, no answer; a turn that couldn't be read leaves it asking", async t => {
  const { store } = await fixture(t);
  const a = (await store.ask(free, "developer", "a1")).request;
  const b = (await store.ask({ ...free, agentId: "a2" }, "developer", "a2")).request;
  await store.delivered(a.id, "2026-11-26T10:00:00.000Z");
  await store.delivered(b.id, "2026-11-26T10:00:00.000Z");
  await store.turnEnded("a1", null);
  await store.turnEnded("a2", turn(b.id, { type: "tool_call", text: "" } as never).slice(2), began);
  assert.equal((await store.get(a.id))!.state, "asking");
  const r = (await store.get(b.id))!;
  assert.deepEqual([r.state, r.answer, questionOutcome(r)], ["chat", null, "Answered in its chat"]);
});

test("context_reply wins over capture: an answered question isn't overwritten at turn end", async t => {
  const { store } = await fixture(t);
  const { request } = await store.ask(free, "developer", "a1");
  await store.delivered(request.id, "2026-11-26T10:00:00.000Z");
  await store.reply(request.id, "a1", "The explicit answer.");
  await store.turnEnded("a1", turn(request.id, { type: "assistant_message", text: "Done, answered." }));
  const r = (await store.get(request.id))!;
  assert.equal(r.state, "answered");
  assert.equal(r.answer, "The explicit answer.");
});

test("Done by the developer reads it; an agent's Done closes it but never reads it for the developer", async t => {
  const { store } = await fixture(t);
  const a = (await store.ask(free, "developer", "a1")).request;
  const b = (await store.ask(free, "developer", "a1")).request;
  await assert.rejects(store.done(a.id, "developer"), /still asking/);
  await store.reply(a.id, "a1", "A.");
  await store.reply(b.id, "a1", "B.");
  const mine = await store.done(a.id, "developer");
  assert.equal(mine.done?.by, "developer");
  assert.ok(mine.readAt);
  assert.ok(!unreadAnswer(mine));
  const agents = await store.done(b.id, "agent:a9");
  assert.equal(agents.done?.by, "agent:a9");
  assert.equal(agents.readAt, null, "only-developer-acts-as-developer");
  assert.ok(unreadAnswer(agents), "still in Needs you until the developer reads it");
});

test("Make a task records the task once; Withdraw only while asking", async t => {
  const { store } = await fixture(t);
  const a = (await store.ask(free, "developer", "a1")).request;
  await assert.rejects(store.tasked(a.id, "T1", "developer"), /answer first/);
  const w = await store.withdraw(a.id, "developer");
  assert.equal(w.state, "withdrawn");
  assert.ok(!unreadAnswer(w), "a withdrawn question has nothing to read");
  await assert.rejects(store.withdraw(a.id, "developer"), /still asking/);
  const b = (await store.ask(free, "developer", "a1")).request;
  await store.reply(b.id, "a1", "Because of the idempotency window.");
  const tasked = await store.tasked(b.id, "T7", "agent:a3");
  assert.equal(tasked.task?.id, "T7");
  assert.equal(tasked.readAt, null, "an agent's task doesn't read it for the developer");
  assert.equal((await store.tasked(b.id, "T8", "developer")).task?.id, "T7", "once");
  assert.equal(questionOutcome(tasked), "Made a task");
  assert.deepEqual(questionTask(tasked), { title: free.ask, note: `Q: ${free.ask}\nA: Because of the idempotency window.` });
});

test("v1 → v2: settled asks become history already read, an open one stays open, and the file is rewritten", async t => {
  const { directory, clock } = await fixture(t);
  const at = "2026-11-26T09:00:00.000Z";
  const v1 = (id: string, state: string) => ({ id, workspaceId: "w1", agentId: "a1", cardKey: `agent:a1|Q${id.length}`, card: "Q1", target: "agent", ask: "I don't get it",
    askedOf: "a1", state, answer: state === "answered" ? "It retries." : null, error: null, askedAt: at, settledAt: state === "asking" ? null : at, deliveredAt: at, by: "developer" });
  await writeFile(join(directory, CONTEXT_FILE), JSON.stringify({ requests: [v1("a", "answered"), v1("bb", "asking")] }));
  const store = trackPersistence(directory, new ContextRequests(directory, clock));
  const [a, b] = await store.list();
  assert.equal(a.readAt, at);
  assert.equal(a.via, "more");
  assert.equal(b.readAt, null);
  assert.equal(b.state, "asking");
  await store.flush();
  const saved = JSON.parse(await readFile(join(directory, CONTEXT_FILE), "utf8"));
  assert.equal(saved.version, 2);
  assert.equal(migrateContext(saved).migrated, false, "migrated once");
});

test("at most CONTEXT_MAX questions per workspace: the oldest of that workspace go, other workspaces keep theirs", async t => {
  const { store } = await fixture(t);
  await store.ask({ ...free, workspaceId: "w2" }, "developer", "a2");
  for (let i = 0; i < CONTEXT_MAX + 3; i++) await store.ask({ ...free, ask: `q${i}` }, "developer", "a1");
  const list = await store.list();
  assert.equal(list.filter(r => r.workspaceId === "w1").length, CONTEXT_MAX);
  assert.equal(list.filter(r => r.workspaceId === "w1")[0].ask, "q3");
  assert.equal(list.filter(r => r.workspaceId === "w2").length, 1);
});

test("per-workspace view, counts and history", async t => {
  const { store } = await fixture(t);
  const a = (await store.ask(free, "developer", "a1")).request;
  await store.ask({ ...free, ask: "Does #412 need a migration?" }, "developer", "a1");
  await store.reply(a.id, "a1", "The gateway retries for 60 s.");
  const list = await store.list();
  const q = questionsByWorkspace(list).get("w1")!;
  assert.equal(q.unread.length, 1);
  assert.equal(q.asking.length, 1);
  assert.equal(questionCounts(q), "1 answer · 1 asking");
  assert.deepEqual(questionHistory(list, { query: "gateway" }).map(r => r.id), [a.id], "searches answers too");
  assert.equal(questionHistory(list, { filter: "open" }).length, 2);
  assert.equal(questionHistory(list, { filter: "tasks" }).length, 0);
});

test("a free question's message is human-first: one short line with its id and context_reply, then the question", () => {
  const r = { id: "ctx-3f9a2b1c", ask: "Which timezone?", by: "developer", parentId: null } as Pick<ContextRequest, "id" | "ask" | "by" | "parentId">;
  assert.equal(agentQuestionPrompt(r), "Your question (ctx-3f9a2b1c) · answer with context_reply:\nWhich timezone?");
  assert.match(agentQuestionPrompt({ ...r, parentId: "ctx-1" }, { ask: "Why?", answer: "Because." }), /\(Following up "Why\?", you answered "Because\."\.\)$/);
  assert.match(agentQuestionPrompt({ ...r, by: "agent:a7" }), /^Your question \(ctx-3f9a2b1c\) · asked by agent a7 for the developer · answer with context_reply:/);
});

test("new ids are short (ctx- and 8 hex) and unique in the file; an old long id is still captured, and never by its short prefix", async t => {
  const { store } = await fixture(t);
  const { request } = await store.ask(free, "developer", "a1");
  assert.match(request.id, /^ctx-[0-9a-f]{8}$/);
  const seq = ["aaaaaaaa", "aaaaaaaa", "bbbbbbbb"];
  assert.equal(newQuestionId(id => id === "ctx-aaaaaaaa", () => seq.shift()!), "ctx-bbbbbbbb", "a taken id is drawn again");
  const old = "ctx-3f9a2b1c-1111-4222-8333-444455556666";
  const items = [{ type: "user_message", text: `Your question (${old})\nWhy?` }, { type: "assistant_message", text: "Because." }];
  assert.equal(capturedAnswer(items, old), "Because.");
  assert.equal(capturedAnswer(items, "ctx-3f9a2b1c"), null, "a short id never matches inside an older long one");
});

// Updates (invariant 281, was Q172 C=a): an unread answer is an update; a question asking is the row's line, never Needs you.
test("an unread answer is a quiet Updates row, never Needs you or Catch up's deck; asking only changes its line", async () => {
  const { buildHome } = await import("../shared/home");
  const { deckCards, ANSWER_TIER } = await import("../shared/catch-up");
  const { workspace } = await import("./fixtures");
  const now = Date.parse("2026-11-26T10:00:00.000Z");
  const a = workspace({ id: "w-a", title: "Billing retries", mainAgentId: "m-a" });
  const b = workspace({ id: "w-b", title: "Usage export", mainAgentId: "m-b" });
  const q = (id: string, workspaceId: string, state: ContextRequest["state"], over: Partial<ContextRequest> = {}): ContextRequest => ({ id, workspaceId, agentId: null, cardKey: null, card: "", target: "agent",
    ask: `Question ${id}?`, askedOf: "m", state, answer: state === "answered" ? "Because." : null, error: null, askedAt: "2026-11-26T09:00:00.000Z", settledAt: state === "asking" ? null : "2026-11-26T09:30:00.000Z",
    deliveredAt: null, by: "developer", via: "field", parentId: null, readAt: null, done: null, task: null, origin: null, ...over });
  const questions = [q("ctx-1", "w-a", "answered"), q("ctx-2", "w-b", "asking"), q("ctx-3", "w-a", "answered", { readAt: "2026-11-26T09:40:00.000Z" })];
  const model = buildHome({ rows: [], tracked: [a, b], paseo: [], now, questions });
  assert.equal(model.groups.find(g => g.id === "needs"), undefined, "an answer asks nothing");
  const needs = model.groups.find(g => g.id === "updates")!.items;
  assert.equal(needs.length, 1);
  assert.equal(needs[0].workspaceId, "w-a");
  assert.equal(needs[0].tier, ANSWER_TIER);
  assert.equal(needs[0].word, "Answer");
  assert.equal(needs[0].line, "Because.");
  const noAnswerText = buildHome({ rows: [], tracked: [a, b], paseo: [], now, questions: [q("ctx-4", "w-a", "chat", { answer: null })] });
  assert.equal(noAnswerText.groups.find(g => g.id === "updates")!.items[0].line, "Question ctx-4?");
  const asking = model.byKey.get("ws:w-b")!;
  assert.notEqual(asking.group, "needs", "asking is never Needs you");
  assert.equal(asking.line, "Asking · Question ctx-2?");
  const cards = deckCards({ model, rows: [], items: () => [], answers: id => id === "w-a" ? [{ id: "ctx-1" }] : [] });
  assert.deepEqual(cards, [], "Catch up deals asks; the answer is read from Updates");
  assert.deepEqual(needs[0].chips, { target: { kind: "answer", requestId: "ctx-1" }, chips: [{ kind: "signoff" }] }, "its one move: Read");
  // Read: the row leaves Updates.
  const read = buildHome({ rows: [], tracked: [a, b], paseo: [], now, questions: questions.map(x => ({ ...x, readAt: x.readAt ?? "2026-11-26T09:50:00.000Z" })) });
  assert.equal(read.groups.find(g => g.id === "updates"), undefined);
});

test("questionSource says where a question came from, for its history row", async () => {
  const { questionSource } = await import("../shared/your-questions");
  assert.equal(questionSource({ via: "more", card: "Q12 · Which retry policy?", by: "developer", parentId: null }), "from Catch up on Q12");
  assert.equal(questionSource({ via: "slash", card: "", by: "developer", parentId: null }), "with /ask");
  assert.equal(questionSource({ via: "field", card: "", by: "developer", parentId: "ctx-abc" }), "a reply");
  assert.equal(questionSource({ via: "field", card: "", by: "developer", parentId: null }), "");
  assert.equal(questionSource({ via: "assistant", card: "", by: "developer", parentId: null, origin: { channel: "telegram" } }), "asked on Telegram");
  assert.equal(questionSource({ via: "assistant", card: "", by: "developer", parentId: null, origin: null }), "through the Assistant");
});
