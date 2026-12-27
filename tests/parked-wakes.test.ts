import { testStore, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { queueEngine } from "./support/queue";
import { Engine, type Gateway, type Runtime } from "../server/engine";
import { Store } from "../server/store";
import { ScheduledTasks, type ScheduledAgent } from "../server/scheduled-tasks";
import { askQuestion, developerAnswer } from "../server/questions";
import { taskBacking } from "../shared/task-movers";
import { taskStatus } from "../shared/task-status";
import { triggerWaits } from "../shared/task-trigger";
import { namedWake, NOTHING_NAMED } from "../shared/parked";
import { deferralUntil, deferredNow } from "../shared/question-later";
import { needsYou } from "../shared/attention";
import { NOTHING_NAMED_NOTE } from "../shared/agent-text.mjs";
import { INVARIANTS } from "../shared/status-invariants";
import { FEATURES } from "../shared/features.mjs";
import type { Obligation, Workspace } from "../shared/model";
import { clock, workspace, pr, snapshot } from "./fixtures";

/**
 * parked-names-its-wake (2026-12-16). Every string and number here is invented; the shapes are the day's: waiting
 * tasks that named nothing that would wake them read as parked or moved, a time trigger went to the main agent while
 * a coordinator owned the task, and a question answered "later" never came back.
 */
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const NO_STOP = /\b(stop|halt|pause)/i;
const task = (patch: Partial<Obligation> = {}): Obligation => ({ id: "t-lamp", title: "Tune the lamp sweep", status: "waiting", afterPrs: [], evidence: "", enable_follow_up: true, revision: 1, workingAgentId: "coord-7", updatedAt: iso(clock - 90 * MIN), ...patch });
const agents = { "coord-7": { title: "Lamp coordinator", state: "idle" as const, parentAgentId: "main-agent", since: iso(clock - 80 * MIN) }, "main-agent": { title: "Main", state: "idle" as const } };
const ws = (o: Obligation, patch: Partial<Workspace> = {}) => workspace({ prs: [], obligations: [o], taskAgents: agents, ...patch });
const inv = INVARIANTS.find(i => i.id === "parked-names-its-wake")!;

test("a waiting task whose trigger can no longer fire names no wake: nothing moves it and its row says so", () => {
  for (const [why, o] of [
    ["a merge trigger on a task with no PRs", task({ trigger: { event: "merge", delayDays: 0 } })],
    ["a now trigger, which goes with the next message once", task({ trigger: { event: "now", delayDays: 0 } })],
    ["a time trigger on a task Follow-up doesn't follow", task({ enable_follow_up: false, trigger: { event: "at", delayDays: 0, at: iso(clock + 30 * MIN) } })],
    ["nothing at all", task()],
  ] as const) {
    const w = ws(o);
    assert.equal(triggerWaits(o, w, clock), false, why);
    const b = taskBacking(o, w, agents, clock);
    assert.deepEqual(b.movers, [], `${why}: no "Check-back set"`);
    assert.ok(b.stopped, `${why}: a gap: nothing moves it`);
    const s = taskStatus(o, w, agents, clock);
    // A now trigger with no PRs is the developer's Send ("Ready to send"); every other one names nothing.
    if (o.trigger?.event !== "now") { assert.equal(s.text, `${NOTHING_NAMED} · Lamp coordinator idle`, why); assert.equal(s.agentId, "coord-7"); }
    assert.equal(inv.check(w, clock), null, why);
  }
});

test("a waiting task that names its wake keeps it: a time, its PRs reaching merge, waitsFor, an open PR, a question", () => {
  const open = pr({ key: "acme/lamp#41", number: 41, snapshot: snapshot({ state: "OPEN" }) });
  for (const [o, words, extra] of [
    [task({ trigger: { event: "at", delayDays: 0, at: iso(clock + 45 * MIN) } }), /^Waits until /, {}],
    [task({ afterPrs: ["acme/lamp#41"], trigger: { event: "merge", delayDays: 0 } }), /^Waits for PR .*41 to merge$/, { prs: [open] }],
    [task({ waitsFor: { url: "https://github.com/acme/kiln/issues/9", at: iso(clock) } }), /^Waits for acme\/kiln#9$/, {}],
    [task({ afterPrs: ["acme/lamp#41"] }), /^Waits for PR .*41$/, { prs: [open] }],
  ] as const) {
    const w = ws(o, extra as Partial<Workspace>);
    assert.match(namedWake(o, w, clock)?.text ?? "", words);
    assert.ok(!taskStatus(o, w, agents, clock).text.startsWith(NOTHING_NAMED));
    assert.equal(inv.check(w, clock), null);
  }
  const w = ws(task());
  askQuestion(w, "main-agent", { title: "Lamp color", question: "Warm or cold light for the sweep?", task: "t-lamp" } as never, "work-around", clock);
  assert.match(namedWake(w.obligations[0]!, w, clock)?.text ?? "", /^Waits on you \(Q\d+\)$/);
});

test("a re-check date names a day on the row, but the note still asks for what wakes the task", () => {
  const o = task({ recheckAt: iso(clock + 3 * 86_400_000) });
  const w = ws(o);
  assert.match(taskStatus(o, w, agents, clock).text, /^Re-check /, "a-waiting-task-names-its-blocker keeps its date");
  assert.equal(namedWake(o, w, clock, { recheck: false }), null, "a re-check wakes nobody: update_obligation still teaches waitsFor and trigger");
});

test("the switch off reads as before: a sent-out trigger still counts and the row is the schedule's", () => {
  const o = task({ trigger: { event: "merge", delayDays: 0 } });
  const w = ws(o, { parkedWakes: false });
  assert.equal(taskBacking(o, w, agents, clock).movers[0]?.text, "Check-back set");
  assert.ok(!taskStatus(o, w, agents, clock).text.startsWith(NOTHING_NAMED));
  assert.equal(inv.check(w, clock), null);
  assert.ok(FEATURES.some(f => f.id === "parked-wakes" && f.field === "enable_parked_wakes" && f.default === true));
});

test("the invariant is registered with the day it answers", () => {
  assert.match(inv.why, /later/);
  assert.equal(typeof inv.check, "function");
});

test("words agents read never say stop, halt or pause", () => {
  assert.doesNotMatch(NOTHING_NAMED_NOTE, NO_STOP);
  assert.doesNotMatch(NOTHING_NAMED, NO_STOP);
  assert.ok(NOTHING_NAMED_NOTE.length < 300);
});

// ---------- triggers go to the owner ----------

async function fixture(t: { after: (f: () => Promise<void>) => void }, w: Workspace, agent: (id: string) => ScheduledAgent, toOwner = true, taskAgents?: Workspace["taskAgents"]) {
  const root = await tempDir(t, "follow-parked-");
  const store = testStore(Store, root); await store.mutate(s => { s.workspaces.push(w); });
  let now = clock;
  const runtime: Runtime = { busy: false, reason: null, archived: false, ...(taskAgents ? { taskAgents } : {}) } as Runtime;
  const gateway: Gateway = { prepareRecovery: async () => ({ agentId: "recovery-agent", contextPath: "/fixture/recovery.json" }), observe: async () => runtime, send: async () => undefined, label: async () => undefined };
  const github = { observe: async () => new Map() };
  const engine = new Engine(store, github as never, gateway, () => now);
  const scheduled = new ScheduledTasks({ snapshot: () => store.snapshot(), mutateWorkspace: (id, work) => store.mutateWorkspace(id, work), agent: async id => agent(id), toOwner: async () => toOwner, now: () => now });
  engine.scheduledTasks = scheduled;
  const q = await queueEngine(engine, gateway, root);
  scheduled.attachQueue(q.queue);
  const enqueued: ReturnType<typeof q.queue.enqueue>[] = [];
  const enqueue = q.queue.enqueue.bind(q.queue);
  q.queue.enqueue = input => { const item = enqueue(input); if (item.kind === "scheduled") enqueued.push({ ...item }); return item; };
  return { engine, enqueued, delivered: q.delivered, advance: (ms: number) => { now += ms; } };
}
const timed = (patch: Partial<Obligation> = {}) => task({ trigger: { event: "at", delayDays: 0, at: iso(clock + 5 * MIN) }, ...patch });
const live = (workspaceId = "workspace"): ScheduledAgent => ({ status: "idle", archived: false, workspaceId });

test("a time trigger goes to the agent that owns the task, not the main agent", async t => {
  const f = await fixture(t, workspace({ prs: [], obligations: [timed()] }), () => live());
  f.advance(5 * MIN); await f.engine.tick();
  assert.equal(f.enqueued.length, 1);
  assert.equal(f.enqueued[0]!.ref.agentId, "coord-7");
});

test("an archived owner hands its time up to its nearest live parent; with no owner it goes to the main agent", async t => {
  const chain: Record<string, ScheduledAgent> = { "coord-7": { status: "idle", archived: true, workspaceId: "workspace", parentAgentId: "lead-2" }, "lead-2": live() };
  const f = await fixture(t, workspace({ prs: [], obligations: [timed()] }), id => chain[id] ?? live());
  f.advance(5 * MIN); await f.engine.tick();
  assert.equal(f.enqueued[0]!.ref.agentId, "lead-2");
  const g = await fixture(t, workspace({ prs: [], obligations: [timed({ workingAgentId: undefined })] }), () => live());
  g.advance(5 * MIN); await g.engine.tick();
  assert.equal(g.enqueued[0]!.ref.agentId, "main-agent");
});

test("with the switch off a time trigger goes to the main agent, as before", async t => {
  const f = await fixture(t, workspace({ prs: [], obligations: [timed()] }), () => live(), false);
  f.advance(5 * MIN); await f.engine.tick();
  assert.equal(f.enqueued[0]!.ref.agentId, "main-agent");
});

test("an owner inside a Session Guard hold gets its time once the hold ends", async t => {
  const held = { "coord-7": { title: "Lamp coordinator", state: "idle" as const, paused: true as const } };
  const f = await fixture(t, workspace({ prs: [], obligations: [timed()] }), () => live(), true, held);
  f.advance(5 * MIN); await f.engine.tick(); await f.engine.tick();
  assert.equal(f.enqueued.length, 1);
  assert.equal(f.delivered.length, 0, "held: nothing reaches it");
});

// ---------- a deferred question comes back ----------

test("an answer that only says later is no answer: it keeps the question, out of Needs you until its time", () => {
  const w = workspace({ prs: [] });
  const q = askQuestion(w, "main-agent", { title: "Lamp color", question: "Warm or cold light for the sweep?" } as never, "work-around", clock).question!;
  developerAnswer(w, q.id, "later", undefined, "send", clock, undefined, { later: true });
  assert.equal(q.answer, null, "nothing goes to the agent");
  assert.ok(q.later && Date.parse(q.later.until) > clock);
  assert.ok(deferredNow(q, clock));
  assert.ok(!needsYou(w, clock + MIN).some(i => i.kind === "question" && i.questionId === q.id), "out of Needs you");
  const back = Date.parse(q.later!.until) + MIN;
  assert.ok(needsYou(w, back).some(i => i.kind === "question" && i.questionId === q.id), "back by itself at its time");
  developerAnswer(w, q.id, "Warm, please", undefined, "send", back, undefined, { later: true });
  assert.equal((q.answer as { choice?: string } | null)?.choice, "Warm, please", "answered once it returns");
});

test("later names its time; anything more than a deferral is an answer, and an option pick is never one", () => {
  assert.equal(deferralUntil("later in 2 hours", clock), iso(clock + 120 * MIN));
  assert.ok(deferralUntil("Not now.", clock));
  assert.ok(Date.parse(deferralUntil("later next week", clock)!) > clock + 6 * 86_400_000);
  assert.equal(deferralUntil("later, use the warm one", clock), null);
  assert.equal(deferralUntil("Warm light", clock), null);
  assert.ok(deferralUntil("later next-event", clock), "a wake that never comes for a question is a day");
  const w = workspace({ prs: [] });
  const q = askQuestion(w, "main-agent", { title: "Sweep speed", question: "Slow or fast sweep?", options: [{ letter: "A", label: "Later" }, { letter: "B", label: "Now" }], recommend: "A" } as never, "work-around", clock).question!;
  developerAnswer(w, q.id, "A", undefined, "send", clock, undefined, { later: true });
  assert.equal(q.answer?.choice, "A");
  assert.equal(q.later, undefined);
});

test("with the switch off later is sent as an answer, as before", () => {
  const w = workspace({ prs: [] });
  const q = askQuestion(w, "main-agent", { title: "Lamp color", question: "Warm or cold light for the sweep?" } as never, "work-around", clock).question!;
  developerAnswer(w, q.id, "later", undefined, "send", clock);
  assert.equal(q.answer?.choice, "later");
});
