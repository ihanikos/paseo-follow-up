import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Store } from "../server/store";
import { developerAnswer, settleAsks, settleTaskAsks } from "../server/questions";
import { updateObligation } from "../server/obligations";
import { needsYou } from "../shared/attention";
import { isDoneOnly, isOpen } from "../shared/questions";
import { violations } from "../shared/status-invariants";
import type { Workspace } from "../shared/model";
import { testStore, tempDir } from "./support/store-temp-dir";
import { clock, workspace } from "./fixtures";

/**
 * 2.7.0-beta.4, the developer: a task an agent set to blocked with an ask ("tap Done when it works") showed in Needs you
 * with only "Answer in chat": "why is this a thing? no way to answer in the plugin?". A blocked task's card (Done, or a
 * question to answer) was made only by syncTaskQuestions, which agent tools and the engine's tick ran; the tick skips
 * dormant workspaces and start-up never ran it, so a task stored by an older version, or changed by any other path
 * (Refine tasks, a trigger edit, a restored stack), kept no card, and attention drew a bare "decision" item.
 * Invariant a-task-ask-is-always-answerable.
 */
const ASK = "Log in to the staging dashboard and tap Done when it works.";
const blockedTask = (over: Partial<Workspace["obligations"][number]> = {}) => ({
  id: "task-1", title: "Check the staging login", status: "blocked" as const, evidence: "Deployed to staging.", afterPrs: [], ask: ASK, revision: 3,
  enable_follow_up: false, ...over,
});
const asked = (w: Workspace) => needsYou(w, clock).filter(i => i.kind === "question");

async function storeWith(t: { after(fn: () => Promise<void> | void): void }, w: Workspace) {
  const directory = await tempDir(t, "follow-ask-answerable-");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "state.json"), JSON.stringify({ version: 1, workspaces: [w] }));
  const store = testStore(Store, directory, 0);
  store.normalize = settleAsks;
  t.after(() => store.close().catch(() => undefined));
  return store;
}

test("a-task-ask-is-always-answerable: a blocked task an older version stored without a card, in a dormant workspace, loads as a Done card", async t => {
  const stored = workspace({ prs: [], dormant: true, obligations: [blockedTask()] } as Partial<Workspace>);
  assert.equal(stored.questions.length, 0, "the stored state has no card for the task");
  const store = await storeWith(t, stored);
  const [w] = (await store.snapshot()).workspaces;
  const card = w.questions.find(q => q.taskId === "task-1");
  assert.ok(card && isOpen(card), "the task has its card as soon as the state is loaded, no tick needed");
  assert.ok(isDoneOnly(card!), "an action ask is answered by one Done");
  assert.deepEqual(asked(w).map(i => i.kind === "question" && i.questionId), [card!.id], "Needs you shows the card");
  assert.deepEqual(violations(w, clock).filter(v => v.id === "a-task-ask-is-always-answerable"), []);
});

test("a-task-ask-is-always-answerable: any write that leaves a task blocked on the developer commits its card", async t => {
  const store = await storeWith(t, workspace({ prs: [], obligations: [blockedTask({ status: "pending", ask: undefined })] } as Partial<Workspace>));
  // A path that isn't an agent tool (Refine tasks, a trigger edit, a restored stack) changes the task directly.
  await store.mutate(state => { const o = state.workspaces[0].obligations[0]; o.status = "blocked"; o.ask = "Pick A or B for the cache key?"; o.revision = 4; });
  const [w] = (await store.snapshot()).workspaces;
  const card = w.questions.find(q => q.taskId === "task-1" && isOpen(q));
  assert.ok(card, "the commit made the card");
  assert.equal(card!.question, "Pick A or B for the cache key?");
  assert.equal(card!.options.length, 0, "a decision is answered in the developer's words");
  // The card answers through the one answer flow (answer_question runs the same path): nothing asks in chat only.
  const draft = structuredClone(w) as Workspace;
  developerAnswer(draft, card!.id, "Use the tenant id.", undefined, "send", clock);
  assert.ok(draft.questions.find(q => q.id === card!.id)!.answer, "answered in Follow-up");
  await store.flush();
  const saved = JSON.parse(await readFile(join(store.directory, "state.json"), "utf8"));
  assert.ok(saved.workspaces[0].questions.some((q: { taskId: string | null }) => q.taskId === "task-1"), "and the card is saved");
});

test("a-task-ask-is-always-answerable: the invariant names a blocked task with no way to answer it", () => {
  const w = workspace({ prs: [], obligations: [blockedTask()] } as Partial<Workspace>);
  assert.match(violations(w, clock).find(v => v.id === "a-task-ask-is-always-answerable")?.detail ?? "", /Check the staging login/);
  settleTaskAsks(w);
  assert.deepEqual(violations(w, clock).filter(v => v.id === "a-task-ask-is-always-answerable"), []);
});

test("a-task-ask-is-always-answerable: Needs you has no item kind without an answer in Follow-up", () => {
  // The bare "decision" item ("Answer in chat") is gone: an unsynced task draws no second kind of row.
  const w = workspace({ prs: [], obligations: [blockedTask()] } as Partial<Workspace>);
  assert.equal(needsYou(w, clock).some(i => (i.kind as string) === "decision"), false);
});

test("a-task-ask-is-always-answerable: the worker's store runs the rule on every commit", async () => {
  const source = await readFile(new URL("../index.server.ts", import.meta.url), "utf8");
  assert.match(source, /store\.normalize = settleAsks/);
});

test("a-task-ask-is-always-answerable: a card made for an old blocked task keeps the ask's age, not the load time", async t => {
  const blockedAt = "2026-11-18T09:30:00.000Z";
  const store = await storeWith(t, workspace({ prs: [], dormant: true, obligations: [blockedTask({ blockedAt })] } as Partial<Workspace>));
  const [w] = (await store.snapshot()).workspaces;
  assert.equal(w.questions.find(q => q.taskId === "task-1")!.askedAt, blockedAt, "asked when the task blocked");
  // A task saved before blockedAt existed has no time of its own: its card is asked when it is made.
  const before = Date.now();
  const bare = await storeWith(t, workspace({ prs: [], dormant: true, obligations: [blockedTask()] } as Partial<Workspace>));
  const askedAt = Date.parse((await bare.snapshot()).workspaces[0].questions[0].askedAt);
  assert.ok(askedAt >= before && askedAt <= Date.now(), "no task time: now");
  // A time in the future (a clock skew) is never an ask from the future.
  const ahead = await storeWith(t, workspace({ prs: [], obligations: [blockedTask({ blockedAt: "2099-01-01T00:00:00.000Z" })] } as Partial<Workspace>));
  assert.ok(Date.parse((await ahead.snapshot()).workspaces[0].questions[0].askedAt) <= Date.now());
});

test("a-task-ask-is-always-answerable: blockedAt is the time of the current ask", () => {
  const w = workspace({ prs: [], obligations: [] });
  const caller = "main-agent";
  const base = { title: "Check the staging login", evidence: "Deployed to staging.", caller };
  const o = updateObligation(w, { ...base, status: "blocked", ask: ASK, now: Date.parse("2026-11-18T09:30:00.000Z") });
  assert.equal(o.blockedAt, "2026-11-18T09:30:00.000Z");
  updateObligation(w, { ...base, id: o.id, status: "blocked", evidence: "Still deployed.", now: Date.parse("2026-11-19T09:30:00.000Z") });
  assert.equal(o.blockedAt, "2026-11-18T09:30:00.000Z", "the same ask keeps its time");
  updateObligation(w, { ...base, id: o.id, status: "blocked", ask: "Pick A or B for the cache key?", now: Date.parse("2026-11-20T09:30:00.000Z") });
  assert.equal(o.blockedAt, "2026-11-20T09:30:00.000Z", "a new ask is a new time");
  updateObligation(w, { ...base, id: o.id, status: "working", now: Date.parse("2026-11-21T09:30:00.000Z") });
  assert.equal(o.blockedAt, undefined, "not blocked: no time");
});
