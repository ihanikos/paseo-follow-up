// a-turn-answers-only-what-it-had: the end of a turn is the answer to a message only when that turn had the message and
// the agent did something with it. A turn that began before the message came, or one that only compacted, answers nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileTempDir, rm, trackPersistence } from "./support/store-temp-dir";
import { AnswersBack } from "../server/answers-back";
import { ContextRequests } from "../server/context-requests";
import { compactionOnly } from "../server/inbox-classifier";
import { comebacks } from "../server/outside-answers";
import { capturedAnswer } from "../shared/your-questions";
import type { Workspace } from "../shared/model";
import { outsideRunSchema } from "../shared/outside-run";
import { workspace } from "./fixtures";

const T0 = Date.parse("2026-12-20T09:00:00.000Z"), iso = (s: number) => new Date(T0 + s * 1e3).toISOString();
const COMPACT = { type: "user_message", text: "/compact keep the ferry timetable" };
const LOADING = { type: "compaction", status: "loading" }, DONE = { type: "compaction", status: "completed" };
const said = (text: string) => ({ type: "assistant_message", text });
/** Another agent's message as Paseo keeps it in the chat: a tool call that carries its sender. */
const note = (id: string, text = `Question ${id}: when does the last ferry leave?`) => ({ type: "tool_call", name: "agent_message", callId: `paseo-agent-message:${id}`, status: "completed", agentMessage: { event: "message", sender: { id: "asker", title: "Asker" }, text }, detail: { type: "plain_text", text } });

async function asked(t: { after(f: () => unknown): void }) {
  const dir = fileTempDir("turn-answers-"); t.after(() => rm(dir, { recursive: true, force: true }));
  let now = T0;
  const store = trackPersistence(dir, new ContextRequests(dir, () => now)), told: string[] = [];
  const back = new AnswersBack({ directory: dir, now: () => now, name: async () => "Harbour", tell: async text => { told.push(text); } });
  t.after(() => back.stop());
  const { id } = (await store.ask({ workspaceId: "w1", agentId: "pilot", cardKey: null, card: "", target: "agent", ask: "When does the last ferry leave?", via: "assistant" }, "developer", "pilot")).request;
  await back.changed(await store.list());
  /** A turn of the asked agent that began at `from` ends at `to` (seconds). */
  const ends = async (from: number | null, to: number, items: unknown[] | null) => { now = T0 + to * 1e3; await store.turnEnded("pilot", items, from === null ? null : T0 + from * 1e3); await back.changed(await store.list()); return (await store.get(id))!; };
  return { store, id, told, ends };
}

test("a question that lands in a running /compact waits for the agent's own turn, and the asker hears only that answer", async t => {
  const { store, id, told, ends } = await asked(t);
  await store.delivered(id, iso(13));
  assert.equal((await ends(0, 33, [COMPACT, LOADING, note(id), DONE])).state, "asking");
  assert.deepEqual(told, [], "nobody is told it answered");
  const r = await ends(34, 60, [said("At ten past eleven.")]);
  assert.equal(r.state, "chat");
  assert.equal(told.length, 1);
});

test("a turn that began before the question came is no answer to it, whatever its items show", async t => {
  for (const items of [null, [], [said("The timetable is printed.")], [COMPACT, DONE, said("Compaction failed · try again")], [{ type: "user_message", text: "Print the timetable" }, said("Printed."), note("ctx-other")]]) {
    const { store, id, told, ends } = await asked(t);
    await store.delivered(id, iso(13));
    assert.equal((await ends(0, 33, items)).state, "asking", JSON.stringify(items));
    assert.equal((await ends(0, 40, [note(id)])).state, "asking", "it came, and nothing was done after it");
    assert.deepEqual(told, []);
    assert.equal((await ends(34, 60, null)).state, "chat", "a turn that began after it and can't be read: Open chat, as before");
  }
});

test("a question that joined a running turn and was answered there counts, an agent's or the Assistant's message too", async t => {
  for (const row of [(id: string) => note(id), (id: string) => ({ type: "user_message", text: `Your question (${id})\nWhen does the last ferry leave?` })]) {
    const { store, id, told, ends } = await asked(t);
    await store.delivered(id, iso(13));
    const r = await ends(0, 33, [{ type: "user_message", text: "Print the timetable" }, said("Printing."), row(id), said("At ten past eleven.")]);
    assert.deepEqual([r.state, r.answer], ["chat", "At ten past eleven."]);
    assert.match(told.join(), /At ten past eleven\./);
  }
  // Worked on it and said nothing: it was its turn, so the asker hears where to look.
  const quiet = await asked(t);
  await quiet.store.delivered(quiet.id, iso(13));
  assert.equal((await quiet.ends(0, 33, [note(quiet.id), { type: "tool_call", name: "read" }])).state, "chat");
  assert.match(quiet.told.join(), /answered only in its own chat/);
});

test("the question's own turn can begin before the queue has written that it went", async t => {
  const { store, id, ends } = await asked(t);
  await store.delivered(id, iso(13));
  assert.equal((await ends(13, 20, [note(id), said("At ten past eleven.")])).answer, "At ten past eleven.");
  const source = await readFile("index.server.ts", "utf8");
  assert.match(source, /contextRequests\.delivered\(item\.messageId, leftAt\(item\)/, "delivered when it left, not when that was written");
});

test("messages that came in during a compaction are not the agent's work", () => {
  assert.equal(compactionOnly([COMPACT, LOADING, note("ctx-1"), DONE]), true);
  assert.equal(compactionOnly([note("ctx-1"), DONE]), true);
  assert.equal(compactionOnly([COMPACT, LOADING, { type: "tool_call", name: "heartbeat", callId: "paseo-system:1" }, DONE]), true);
  assert.equal(compactionOnly([COMPACT, DONE, { type: "tool_call", name: "read", callId: "1" }]), false, "its own call still is");
  assert.equal(capturedAnswer([note("ctx-1"), said("Eleven.")], "ctx-1"), "Eleven.");
  assert.equal(capturedAnswer([note("ctx-12"), said("Eleven.")], "ctx-1"), null);
});

test("an answer sent to another plugin's ask comes back only after a turn that had it", () => {
  const w = (): Workspace => workspace({
    outsideRun: outsideRunSchema.parse({ plugin: "Progress", title: "Ferry map", done: 0, total: 1, startedAt: iso(0), updatedAt: iso(0), asks: [{ id: "Q1", title: "Which map?", question: "Which map?", options: [], askedBy: "main-agent", askedAt: iso(0) }] }),
    outsideAnswers: [{ questionId: "Progress Q1", askedAt: iso(0), comeback: null, answer: { choice: "other", words: "The small one", at: iso(10), by: "developer", delivery: { state: "sent", to: "main-agent", messageId: "m1", at: iso(13), reason: null } } }],
  } as never);
  assert.equal(comebacks(w(), "main-agent", T0 + 11_000), false, "it began after the click and before the answer left");
  assert.equal(comebacks(w(), "main-agent", T0 + 13_050), true, "the turn it started");
});
