import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { AgentHooks } from "../server/agent-hooks";
import { ConversationGone, DeliveryDeferred } from "../server/delivery";
import { MessageQueue } from "../server/message-queue";
import { ownerScopes, scopes } from "../server/scopes";
import { StoppedPrompts } from "../server/stopped-prompts";
import { TaskUpdates, UPDATE_LOG } from "../server/task-updates";
import { updateObligation } from "../server/obligations";
import { UPDATES_SHOWN, taskUpdateLine, taskUpdatesText } from "../shared/agent-text.mjs";
import { ownedByAgent } from "../shared/coordination";
import { NOT_A_STOP } from "../shared/landed-closes";
import type { Obligation, State, Workspace } from "../shared/model";
import { UPDATE_IDLE_MS, clearHeard, idleDueAt, noteUpdate, taskWords, unheardUpdates, type UpdateMode } from "../shared/task-updates";
import type { TurnEntry } from "../shared/turn-rows";
import { freshUpdates, namedUpdates, turnEndDecision, updatesReceipt } from "../shared/turn-checks.mjs";
import { clock, pr, workspace } from "./fixtures";
import { hookEnv } from "./support/hook-env";
import { tempDir, trackPersistence } from "./support/store-temp-dir";

/**
 * the-task-is-the-report: the main agent hears each task update by another agent exactly once: at its next turn, at a
 * turn end that already continues, or, for finished work, in one message after ten idle minutes. The replay
 * at the end holds that across restarts, stopped turns, unconfirmed sends and a new main agent; all names are invented.
 */
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const task = (id: string, patch: Partial<Obligation> = {}): Obligation => ({ id, title: `Kiln job ${id}`, status: "working", afterPrs: [], evidence: "", enable_follow_up: false, revision: 1, workingAgentId: `agent-${id}`, createdBy: "lead", ...patch });
const kiln = (obligations: Obligation[], patch: Partial<Workspace> = {}) => workspace({ id: "kiln", mainAgentId: "lead", obligations, prs: [], ...patch });
/** What update_obligation does: the write, then the mark. */
const update = (w: Workspace, id: string, by: string, patch: { status: Obligation["status"]; evidence?: string; afterPrs?: string[]; recheck?: string }, now: number) => {
  const before = taskWords(w.obligations.find(o => o.id === id));
  const o = updateObligation(w, { id, ...patch, caller: by, now });
  return noteUpdate(w, o, before, by, now);
};

test("the-task-is-the-report: another agent's update is news; the main agent's own and one that changes nothing aren't", () => {
  const w = kiln([task("aaaaaaaa-1")]);
  assert.equal(update(w, "aaaaaaaa-1", "agent-1", { status: "working", evidence: "Half fired" }, clock), true);
  assert.equal(w.obligations[0]!.unheard!.wakeAt, undefined, "still working leaves nothing to do");
  update(w, "aaaaaaaa-1", "agent-1", { status: "working", evidence: "Half fired" }, clock + MIN);
  assert.equal(w.obligations[0]!.unheard!.at, iso(clock), "the same words again are no news");
  update(w, "aaaaaaaa-1", "lead", { status: "working", evidence: "I took it" }, clock + 2 * MIN);
  assert.equal(w.obligations[0]!.unheard, undefined, "the main agent wrote it, so it knows");
});

test("the-task-is-the-report: only finished work that was handed over may start a turn, and a waiting task keeps its agent's word", () => {
  const w = kiln([task("aaaaaaaa-1"), task("bbbbbbbb-2"), task("cccccccc-3", { createdBy: "agent-3" }), task("dddddddd-4")], { prs: [pr()] });
  const wakes = (id: string) => !!w.obligations.find(o => o.id === id)!.unheard!.wakeAt;
  update(w, "aaaaaaaa-1", "agent-1", { status: "done", evidence: "Fired" }, clock); assert.ok(wakes("aaaaaaaa-1"));
  update(w, "bbbbbbbb-2", "agent-2", { status: "waiting", evidence: "No glaze left", recheck: iso(clock + 60 * MIN) }, clock);
  assert.ok(!wakes("bbbbbbbb-2"), "what it waits for may be a release or a review, which no fact says");
  assert.match(unheardUpdates(w).find(u => u.key.startsWith("bbbbbbbb"))!.line, /^Waiting: bbbbbbbb "Kiln job bbbbbbbb-2": No glaze left$/);
  // A mark an older version left on waiting work starts no turn either.
  const older = kiln([task("eeeeeeee-5", { status: "waiting", evidence: "For the release", unheard: { at: iso(clock), by: "agent-5", wakeAt: iso(clock) } })]);
  assert.equal(idleDueAt(unheardUpdates(older), null), null); assert.match(unheardUpdates(older)[0]!.line, /^Waiting: /);
  update(w, "cccccccc-3", "agent-3", { status: "done", evidence: "Own errand" }, clock); assert.ok(!wakes("cccccccc-3"), "its own task: nobody handed it over");
  update(w, "dddddddd-4", "agent-4", { status: "waiting", evidence: "In review", afterPrs: ["example/app#1"] }, clock); assert.ok(!wakes("dddddddd-4"), "an open PR moves it");
  const closed = w.obligations[3]!; closed.status = "done"; noteUpdate(w, closed, null, null, clock + MIN);
  assert.ok(!wakes("dddddddd-4"), "Follow-up's own close is heard, never a turn");
});

test("the-task-is-the-report: a later update replaces the line and keeps the first one's clock", () => {
  const w = kiln([task("aaaaaaaa-1")]);
  update(w, "aaaaaaaa-1", "agent-1", { status: "done", evidence: "Fired" }, clock);
  update(w, "aaaaaaaa-1", "agent-1", { status: "done", evidence: "Fired and cooled" }, clock + 9 * MIN);
  const list = unheardUpdates(w);
  assert.equal(list.length, 1); assert.match(list[0]!.line, /Fired and cooled$/);
  assert.equal(idleDueAt(list, null), clock + UPDATE_IDLE_MS, "ten minutes from the first");
  assert.equal(idleDueAt(list, clock + 5 * MIN), clock + 5 * MIN + UPDATE_IDLE_MS, "or from when it last heard any");
  assert.equal(clearHeard(w, new Set([`aaaaaaaa@${iso(clock)}`])), 0, "hearing the earlier one leaves the newer");
  assert.equal(clearHeard(w, new Set([list[0]!.key])), 1);
  assert.equal(idleDueAt(unheardUpdates(w), null), null);
});

test("the-task-is-the-report: one line per task, at most ten, the evidence cut to one line", () => {
  const line = taskUpdateLine({ id: "aaaaaaaa", title: "Glaze\nbatch", state: "done", by: "Potter Fen", evidence: `First\n\nline ${"x".repeat(400)}` });
  assert.doesNotMatch(line, /\n/); assert.ok(line.length < 330); assert.match(line, /^Done: aaaaaaaa "Glaze batch" \(Potter Fen\): First line x+…$/);
  const text = taskUpdatesText(Array.from({ length: UPDATES_SHOWN + 3 }, (_, i) => `Done: job ${i}`));
  assert.equal(text.split("\n").length, UPDATES_SHOWN + 2); assert.match(text, /13 tasks were updated/); assert.match(text, /- and 3 more, which you'll hear next\.$/);
  assert.doesNotMatch(text, NOT_A_STOP);
});

test("the-task-is-the-report: a turn end says it only when it already continues", () => {
  const base = { trigger: "hook" as const, role: "main" as const, root: true, nudgeOn: false, changed: false, synced: false, needsYouCalled: false, askedElsewhere: false, now: clock };
  const updates = [{ key: "a@1", line: "Done: a" }];
  assert.equal(turnEndDecision({ ...base, updates }).any, false, "never a turn of its own");
  const closed = [{ key: "c@1", line: "Closed: its PRs landed." }];
  assert.deepEqual(turnEndDecision({ ...base, updates, closed, closedSaid: null }).updates, updates);
  assert.deepEqual(turnEndDecision({ ...base, role: "contributor", updates, closed, closedSaid: null }).updates, [], "the main agent's only");
});

test("the-task-is-the-report: an owner is asked for the update only where it can write the task and the main agent hears it", () => {
  const agents = { "agent-1": { title: null, state: "idle" as const, parentAgentId: "lead" }, "agent-2": { title: null, state: "idle" as const, parentAgentId: null } };
  const w = kiln([task("aaaaaaaa-1", { workingAgentId: "agent-1" }), task("bbbbbbbb-2", { workingAgentId: "agent-2" })], { taskAgents: agents });
  const line = (id: string, on: boolean) => ownedByAgent([w], on)[id]![0]!.line;
  assert.match(line("agent-1", true), /update it with update_obligation/);
  assert.match(line("agent-2", true), /tell the agent that handed it to you/, "a root agent can't write another workspace's task");
  assert.match(line("agent-1", false), /tell the agent that handed it to you/, "dry run or off: the words stay as they were");
  const state = { version: 1 as const, workspaces: [w] };
  assert.match(ownerScopes(state, scopes(state), clock, undefined, true)["agent-1"]!.tasks[0]!.line, /update_obligation/);
});

/** The hook's side, as server/agent-hook.mjs does it: the list from scopes.json, both receipts, its own receipt saved. */
async function hookSays(dir: string, list: ReturnType<typeof unheardUpdates>, now: number): Promise<string[]> {
  const json = (name: string) => readFile(join(dir, "hook-state", name), "utf8").then(JSON.parse, () => null);
  const said = await json("updates-kiln.json");
  const fresh = freshUpdates(list, said, await json("updates-sent-kiln.json"));
  if (fresh.length) await writeFile(join(dir, "hook-state", "updates-kiln.json"), JSON.stringify(updatesReceipt(list, said, namedUpdates(fresh), now)));
  return fresh.length ? taskUpdatesText(fresh.map(u => u.line)).split("\n") : [];
}

/** A seeded generator, so a failing day can be run again. */
const random = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/**
 * One invented day in half-minute steps: agents update tasks at random, the developer starts turns, turns end, are
 * stopped or continue, the worker restarts (mid-send too), sends fail or go unconfirmed, and the main agent is replaced.
 */
async function day(t: { after(fn: () => unknown): void }, seed: number, { faults = true, tasks = 6, updates: rate = 0.12 } = {}) {
  const dir = await tempDir(t, "task-updates-");
  await mkdir(join(dir, "hook-state"), { recursive: true });
  const r = random(seed);
  let now = clock;
  const w = kiln(Array.from({ length: tasks }, (_, i) => task(`task${String(i).padStart(4, "0")}-x`)));
  const state = { version: 1, workspaces: [w] } as unknown as State;
  let written = unheardUpdates(w);
  /** What each update said, whether a later one replaced it unheard, when it was heard and by which way. */
  const log = new Map<number, { at: number; wakes: boolean; id: string; replaced?: number; heard: { at: number; how: string; idle: number; to: string; unsure: boolean }[] }>();
  const agent = { id: "lead", status: "idle", archived: false, idleSince: clock, until: 0 };
  const chat: { to: string; id: string }[] = [];
  const hear = (lines: readonly string[], how: string, unsure = false) => { if (/^- and \d+ more/.test(lines.at(-1) ?? "")) cut++; for (const l of lines) for (const m of l.matchAll(/step (\d+)/g)) log.get(Number(m[1]))!.heard.push({ at: now, how, to: agent.id, unsure, idle: agent.status === "idle" ? now - Math.max(agent.idleSince, log.get(Number(m[1]))!.at) : 0 }); };
  const startTurn = async (how: string) => {
    hear(await hookSays(dir, written, now), how);
    Object.assign(agent, { status: "running", until: now + (1 + Math.floor(r() * 25)) * MIN });
  };
  let timers: { fn: () => void; at: number }[] = [];
  let turns = 0, cut = 0;
  const boot = async () => {
    timers = [];
    const queue = trackPersistence(dir, new MessageQueue(dir, {
      deliverTo: async (target, text, messageId) => {
        const roll = faults ? r() : 1;
        if (roll < 0.1) throw new DeliveryDeferred("Paseo unreachable");
        if (roll < 0.15) throw new Error("socket closed");
        const to = target.recipients[0]!;
        assert.equal(to, agent.id, "never to a replaced main agent");
        assert.notEqual(agent.status, "running", "never into a running turn");
        chat.push({ to, id: messageId }); turns++;
        hear(text.split("\n"), "message", roll < 0.3);
        await startTurn("prompt");
        if (roll < 0.3) throw new Error("no answer in time");
        return to;
      },
      arrived: async (to, id) => chat.some(c => c.to === to && c.id === id),
    }, { writeMs: 1 }));
    queue.now = () => now;
    queue.timers = { set: (fn: () => void, ms: number) => { const h = { fn, at: now + ms }; timers.push(h); return h; }, clear: (h: unknown) => { timers = timers.filter(x => x !== h); } } as never;
    const updates = new TaskUpdates(dir, {
      snapshot: async () => state, mode: async () => "live", now: () => now,
      agent: async id => ({ status: id === agent.id ? agent.status : "idle", archived: id !== agent.id }),
      clear: async (_id, heard) => { clearHeard(w, heard!); },
    });
    updates.attachQueue(queue);
    await queue.load(); queue.start();
    return { queue, updates };
  };
  let worker = await boot();
  t.after(async () => { worker.queue.stop(); await worker.queue.writer.flush().catch(() => undefined); });
  let n = 0;
  const step = async (events: boolean) => {
    now += MIN / 2;
    if (events && r() < rate) {
      const o = w.obligations[Math.floor(r() * w.obligations.length)]!;
      const old = o.unheard ? Number(/step (\d+)/.exec(o.evidence)?.[1] ?? 0) : 0;
      const status = (["working", "working", "done", "waiting"] as const)[Math.floor(r() * 4)]!;
      if (o.status === "done") o.status = "waiting";
      n++;
      update(w, o.id, o.workingAgentId!, { status, evidence: `step ${n}` }, now);
      log.set(n, { at: now, wakes: !!o.unheard!.wakeAt, id: o.id, heard: [] });
      if (old && !log.get(old)!.heard.length) log.get(old)!.replaced = n;
    }
    if (agent.status === "running" && now >= agent.until) {
      if (r() < 0.3) hear(await hookSays(dir, written, now), "turn-end");
      Object.assign(agent, { status: "idle", idleSince: now }); worker.updates.turnEnded(agent.id, now);
    } else if (agent.status === "running" && r() < 0.01) Object.assign(agent, { status: "idle", idleSince: now });
    else if (agent.status === "idle" && events && r() < 0.015) await startTurn("prompt");
    if (events && r() < 0.004) { w.mainAgentId = `lead-${n}-${now}`; Object.assign(agent, { id: w.mainAgentId, status: "idle", idleSince: now }); }
    await worker.updates.evaluate();
    for (const x of timers.filter(x => x.at <= now)) { timers = timers.filter(y => y !== x); x.fn(); }
    if (events && r() < 0.02) { await worker.queue.flush(); worker.queue.stop(); worker = await boot(); }
    await worker.queue.idle();
    // scopes.json is written after the store: a turn that starts in between reads the list from before.
    written = unheardUpdates(w);
  };
  for (let i = 0; i < 24 * 120; i++) await step(true);
  // The day is over: a last hour without events, then a last turn hears what may not start one.
  for (let i = 0; i < 120; i++) await step(false);
  while (agent.status === "running") await step(false);
  await startTurn("prompt");
  // More than one text names: the turns after it hear the rest.
  while (unheardUpdates(w).length) { await step(false); if (agent.status === "idle") await startTurn("prompt"); }
  return { log, turns, cut };
}

for (const [seed, tasks, updates] of [[1, 6, 0.12], [2, 6, 0.12], [3, 6, 0.12], [4, 6, 0.12], [5, 30, 0.6], /* a restart as a heard task is updated again */ [75, 30, 0.6]] as const) test(`the-task-is-the-report: over an invented day every update is heard exactly once (${seed}, ${tasks} tasks)`, async t => {
  const { log, turns, cut } = await day(t, seed, { tasks, updates });
  if (tasks > UPDATES_SHOWN) assert.ok(cut > 5, `texts that couldn't name every task: ${cut}`);
  const all = [...log.entries()];
  assert.ok(all.length > 200 && turns > 10, `a real day: ${all.length} updates, ${turns} messages`);
  // A replaced update may still be heard in the moment it was replaced: scopes.json is written after the store.
  // Nor is a message whose answer was lost known to have arrived: a main agent that took over since then hears it too.
  const once = (h: (typeof all)[0][1]["heard"]) => h.length === 1 || h.length === 2 && h[0]!.unsure && h[0]!.to !== h[1]!.to;
  for (const [n, u] of all) assert.ok(u.replaced ? !u.heard.length || u.heard.length === 1 && u.heard[0]!.at === log.get(u.replaced)!.at : once(u.heard), `step ${n} (${u.id})${u.replaced ? ` replaced by ${u.replaced}` : ""}: ${JSON.stringify(u.heard)}`);
  for (const how of ["prompt", "turn-end", "message"]) assert.ok(all.some(([, u]) => u.heard[0]?.how === how), `heard by ${how}`);
});

test("the-task-is-the-report: over an invented day no finished work waits past ten idle minutes and a pass", async t => {
  const { log } = await day(t, 7, { faults: false });
  const waits = [...log.values()].filter(u => u.wakes && u.heard.length).map(u => u.heard[0]!.idle);
  assert.ok(waits.length > 50);
  assert.ok(Math.max(...waits) <= UPDATE_IDLE_MS + 2 * MIN, `${Math.max(...waits) / MIN} min`);
});

test("the-task-is-the-report: an idle main agent hears finished work in ten minutes, once, and work in progress never wakes it", async t => {
  const dir = await tempDir(t, "task-updates-idle-");
  await mkdir(join(dir, "hook-state"), { recursive: true });
  const w = kiln([task("aaaaaaaa-1"), task("bbbbbbbb-2")]);
  let now = clock, mode: UpdateMode = "live", agent = { status: "idle", archived: false };
  const queued: { id: string; text: string; ref: Record<string, string> }[] = [];
  let channel: { resolve(i: unknown): Promise<object>; project(i: unknown): Promise<void> };
  const updates = new TaskUpdates(dir, { snapshot: async () => ({ workspaces: [w] }) as never, mode: async () => mode, agent: async () => agent, clear: async (_i, heard) => { if (heard) clearHeard(w, heard); else for (const o of w.obligations) delete o.unheard; }, now: () => now });
  updates.attachQueue({ enqueue: (i: never) => { queued.push(i); return i; }, register: (_k: string, c: never) => { channel = c; }, get: (id: string) => queued.find(q => q.id === id) ?? null, list: () => ({ items: [], recent: [] }) } as never);
  const pass = async (minutes: number) => { for (let i = 0; i < minutes; i++) { now += MIN; await updates.evaluate(); } };
  update(w, "aaaaaaaa-1", "agent-1", { status: "working", evidence: "Half fired" }, now);
  await pass(120); assert.equal(queued.length, 0, "still working never costs a turn");
  update(w, "bbbbbbbb-2", "agent-2", { status: "done", evidence: "Fired" }, now);
  await pass(9); assert.equal(queued.length, 0);
  // The developer is talking to it: nothing goes until that turn is over.
  agent = { status: "running", archived: false }; await pass(30); assert.equal(queued.length, 0);
  agent = { status: "idle", archived: false }; await pass(1);
  assert.equal(queued.length, 1); assert.match(queued[0]!.text, /Fired/); assert.match(queued[0]!.text, /Half fired/, "the message carries everything unheard");
  // A turn started before it went: dropped, and nothing stays claimed.
  agent = { status: "running", archived: false };
  assert.ok("cancel" in await channel!.resolve({ ...queued[0], state: "queued" }));
  agent = { status: "idle", archived: false };
  assert.ok("target" in await channel!.resolve({ ...queued[0], state: "queued" }));
  assert.deepEqual(await hookSays(dir, unheardUpdates(w), now), [], "the turn the message starts doesn't say it again");
  // The queue lost the message with the claim still held (a crash before queue.json was saved): it goes again.
  const lost = queued.pop()!; await pass(1);
  assert.equal(queued.length, 1); assert.notEqual(queued[0]!.id, lost.id); assert.equal(queued[0]!.text, lost.text);
  assert.ok("target" in await channel!.resolve({ ...queued[0], state: "queued" }));
  // It didn't go after all: the next turn says it.
  await channel!.project({ ...queued[0], state: "cancelled" });
  assert.equal((await hookSays(dir, unheardUpdates(w), now)).length, 3, "a header and both tasks");
  await pass(1); assert.ok(w.obligations.every(o => !o.unheard), "heard, so the marks are gone");
  // Turned off: no marks are kept for a later switch-on.
  update(w, "aaaaaaaa-1", "agent-1", { status: "done", evidence: "Cooled" }, now); mode = "off"; await pass(1);
  assert.ok(w.obligations.every(o => !o.unheard));
});

test("the-task-is-the-report: without a hook the next Follow-up reply says it, except what came during the running turn", async t => {
  const dir = await tempDir(t, "task-updates-reply-");
  await mkdir(join(dir, "hook-state"), { recursive: true });
  const w = kiln([task("aaaaaaaa-1"), task("bbbbbbbb-2")]);
  let mode: UpdateMode = "live";
  const updates = new TaskUpdates(dir, { snapshot: async () => ({ workspaces: [w] }) as never, mode: async () => mode, agent: async () => ({ status: "running", archived: false }), clear: async () => undefined, now: () => clock + 10 * MIN });
  update(w, "aaaaaaaa-1", "agent-1", { status: "done", evidence: "Fired" }, clock);
  update(w, "bbbbbbbb-2", "agent-2", { status: "done", evidence: "Glazed" }, clock + 5 * MIN);
  const first = await updates.forReply("lead", clock + MIN);
  assert.match(first!, /Fired/); assert.doesNotMatch(first!, /Glazed/);
  assert.equal(await updates.forReply("lead", clock + MIN), null, "once");
  assert.equal(await updates.forReply("agent-1", null), null, "the main agent's only");
  mode = "dry-run";
  assert.equal(await updates.forReply("lead", clock + 6 * MIN), null, "a dry run says nothing");
  const log = (await readFile(join(dir, UPDATE_LOG), "utf8")).trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(log.map(l => [l.how, l.dryRun, l.keys.length]), [["reply", false, 1], ["reply", true, 1]], "but logs what it would have said");
});

test("the-task-is-the-report: through the real hook, the prompt says it once; in a dry run only the log does", async t => {
  const dir = await tempDir(t, "task-updates-hook-");
  const hooks = new AgentHooks(dir, "/fixture/client.js", [join(dir, "claude/settings.json"), join(dir, "codex/hooks.json")]);
  await mkdir(join(dir, "claude")); await hooks.start(); t.after(() => hooks.stop());
  const w = kiln([task("aaaaaaaa-1")]);
  const publish = (updates: true | "dry-run") => writeFile(join(dir, "scopes.json"), JSON.stringify({ version: 1, agents: scopes({ version: 1, workspaces: [w] }, undefined, Date.now(), undefined, undefined, undefined, null, true), updates }));
  const prompt = async () => {
    const child = spawn(process.execPath, [join(dir, "agent-hook.mjs")], { env: hookEnv({ PASEO_AGENT_ID: "lead", FOLLOW_UP_RECOVERY: "", FOLLOW_UP_HOOK_IMPORT: "" }), stdio: ["pipe", "pipe", "pipe"] });
    let out = ""; child.stdout.on("data", c => { out += c; });
    await new Promise<void>((resolve, reject) => { child.once("error", reject); child.once("exit", () => resolve()); child.stdin.end(JSON.stringify({ session_id: "s", hook_event_name: "UserPromptSubmit", prompt: "hi" })); });
    return out;
  };
  update(w, "aaaaaaaa-1", "agent-1", { status: "done", evidence: "Fired" }, Date.now());
  await publish("dry-run");
  assert.doesNotMatch(await prompt(), /Fired/);
  const rows = async () => (await readFile(join(dir, UPDATE_LOG), "utf8")).trim().split("\n").map(l => JSON.parse(l));
  assert.equal((await rows())[0].dryRun, true); assert.match((await rows())[0].text, /Fired/);
  update(w, "aaaaaaaa-1", "agent-1", { status: "done", evidence: "Fired and cooled" }, Date.now() + MIN);
  await publish(true);
  assert.match(await prompt(), /1 task was updated since you last heard:\\n- Done: aaaaaaaa \\"Kiln job aaaaaaaa-1\\": Fired and cooled/);
  assert.doesNotMatch(await prompt(), /cooled/, "once");
  assert.equal((await rows()).length, 2);
  // More than one text names: the next prompt has the rest.
  w.obligations = Array.from({ length: 13 }, (_, i) => task(`task${String(i).padStart(4, "0")}-x`));
  for (const o of w.obligations) update(w, o.id, o.workingAgentId!, { status: "done", evidence: "Fired" }, Date.now() + 2 * MIN);
  await publish(true);
  const named = async () => [...(await prompt()).matchAll(/Done: (task\d+)/g)].map(m => m[1]);
  const first = await named(), second = await named();
  assert.deepEqual([first.length, second.length], [10, 3]); assert.equal(new Set([...first, ...second]).size, 13);
});

/** The real queue and worker over a kiln of `n` tasks; `deliver` is Paseo (it throws what a send throws). */
async function sending(t: { after(fn: () => unknown): void }, n: number, deliver: (to: string, text: string) => void, ends = true) {
  const dir = await tempDir(t, "task-updates-send-");
  await mkdir(join(dir, "hook-state"), { recursive: true });
  let now = clock, timers: { fn: () => void; at: number }[] = [];
  const w = kiln(Array.from({ length: n }, (_, i) => task(`task${String(i).padStart(4, "0")}-x`)));
  const agents: Record<string, { status: string; archived: boolean }> = { lead: { status: "idle", archived: false }, lead2: { status: "idle", archived: false } };
  const queue = trackPersistence(dir, new MessageQueue(dir, { deliverTo: async (target, text) => { deliver(target.recipients[0]!, text); return target.recipients[0]!; }, arrived: async () => false }, { writeMs: 1 }));
  queue.now = () => now;
  queue.timers = { set: (fn: () => void, ms: number) => { const h = { fn, at: now + ms }; timers.push(h); return h; }, clear: (h: unknown) => { timers = timers.filter(x => x !== h); } } as never;
  const updates = new TaskUpdates(dir, { snapshot: async () => ({ workspaces: [w] }) as never, mode: async () => "live", now: () => now, agent: async id => agents[id] ?? null, clear: async (_i, heard) => { clearHeard(w, heard!); } });
  updates.attachQueue(queue); await queue.load(); queue.start();
  t.after(async () => { queue.stop(); await queue.writer.flush(); });
  const run = async (minutes: number) => { for (let i = 0; i < minutes * 2; i++) { now += MIN / 2; await updates.evaluate(); for (const x of timers.filter(x => x.at <= now)) { timers = timers.filter(y => y !== x); x.fn(); } await queue.idle(); if (ends) updates.turnEnded(w.mainAgentId, now); } };
  const done = (i: number) => update(w, w.obligations[i]!.id, w.obligations[i]!.workingAgentId!, { status: "done", evidence: `Fired ${i}` }, now);
  return { w, agents, queue, updates, run, done, dir, now: () => now };
}
const failed = (q: MessageQueue) => q.list({}).items.filter(i => i.kind === "updates" && i.state === "failed").length;

test("the-task-is-the-report: a main agent whose conversation is gone gets one try, and the next one hears it all", async t => {
  const got: string[] = []; let text = "";
  const r = await sending(t, 2, (to, words) => { got.push(to); if (to === "lead") throw new ConversationGone("lead", "gone"); text += words; });
  r.done(0); await r.run(240);
  assert.deepEqual(got, ["lead"], "the same agent isn't tried over and over"); assert.equal(failed(r.queue), 1, "and nothing piles up");
  r.w.mainAgentId = "lead2"; r.done(1); await r.run(15);
  assert.deepEqual(got, ["lead", "lead2"]); assert.match(text, /Fired 0/); assert.match(text, /Fired 1/);
  assert.equal(failed(r.queue), 0); assert.equal(unheardUpdates(r.w).length, 0);
});

test("the-task-is-the-report: a gone main agent that hears updates again gets idle messages again", async t => {
  const got: string[] = []; let gone = true;
  const r = await sending(t, 2, to => { got.push(to); if (gone) throw new ConversationGone("lead", "gone"); });
  r.done(0); await r.run(15); gone = false;
  assert.ok((await hookSays(r.dir, unheardUpdates(r.w), r.now())).length, "its own turn says it");
  r.done(1); await r.run(15);
  assert.deepEqual(got, ["lead", "lead"]); assert.equal(failed(r.queue), 0);
});

test("the-task-is-the-report: past ten tasks, the ones a message didn't name come in the next", async t => {
  const texts: string[] = [];
  const r = await sending(t, 13, (_to, text) => { texts.push(text); });
  for (let i = 0; i < 13; i++) r.done(i);
  await r.run(12); assert.equal(texts.length, 1); assert.equal(unheardUpdates(r.w).length, 3, "only the ten it named are heard");
  await r.run(20); assert.equal(texts.length, 2);
  for (const o of r.w.obligations) assert.equal(texts.join("\n").split(`Done: ${o.id.slice(0, 8)}`).length - 1, 1, `${o.id} is named once`);
  assert.equal(unheardUpdates(r.w).length, 0);
});

test("the-task-is-the-report: past ten tasks, a tool reply and a dry run mark only what they named", async t => {
  const r = await sending(t, 13, () => undefined);
  for (let i = 0; i < 13; i++) r.done(i);
  let mode: UpdateMode = "live";
  const updates = new TaskUpdates(r.dir, { snapshot: async () => ({ workspaces: [r.w] }) as never, mode: async () => mode, agent: async () => r.agents.lead!, clear: async () => undefined, now: () => r.now() + UPDATE_IDLE_MS });
  assert.match((await updates.forReply("lead", null))!, /and 3 more/);
  mode = "dry-run"; await updates.forReply("lead", null);
  const log = (await readFile(join(r.dir, UPDATE_LOG), "utf8")).trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(log.map(l => l.keys.length), [10, 3]);
});

for (const how of ["replaced", "busy", "archived"] as const) test(`the-task-is-the-report: a send that never arrived doesn't go again to a main agent that is ${how}`, async t => {
  const got: string[] = [];
  const r = await sending(t, 1, to => {
    got.push(to);
    if (got.length > 1) return;
    if (how === "replaced") r.w.mainAgentId = "lead2"; else if (how === "busy") r.agents.lead!.status = "running"; else r.agents.lead!.archived = true;
    throw new Error("socket closed");
  });
  r.done(0); await r.run(60);
  assert.deepEqual(got, how === "replaced" ? ["lead", "lead2"] : ["lead"]);
  // The claims came back: its next turn, or the next main agent, hears it.
  if (how !== "replaced") assert.match((await hookSays(r.dir, unheardUpdates(r.w), r.now())).join(), /Fired 0/);
});

// a-stopped-prompt-is-not-a-failed-turn: the message reached Paseo, and another one replaced its turn before it ran.
for (const how of ["recorded in the chat", "recorded behind a repair", "never recorded", "answered first"] as const) test(`the-task-is-the-report: a message stopped before it ran, ${how}, leaves its updates ${how === "answered first" ? "heard" : "unheard"}`, async t => {
  const texts: string[] = []; let entries: TurnEntry[] = [];
  const r = await sending(t, 2, (_to, text) => { texts.push(text); }, false);
  const prompts = new StoppedPrompts({ entries: async () => entries, keyOf: () => "kiln", park: async i => assert.fail(`${i.id} asks the developer to resend Follow-up's own message`), lost: (id, items) => r.updates.neverRan(id, items), now: r.now });
  r.queue.onSent = (items, to) => prompts.sent(items, to);
  r.done(0); await r.run(11); assert.equal(texts.length, 1);
  const messageId = r.queue.list({}).recent.find(i => i.kind === "updates")!.envelope!.messageId;
  const own = { turnId: "t1", item: { type: "user_message", text: how === "recorded behind a repair" ? `Follow-up batch b-7\nFix the checks\n\n---\n\n${texts[0]!}` : texts[0]!, messageId } };
  entries = [...(how === "never recorded" ? [] : [own]), ...(how === "answered first" ? [{ turnId: "t1", item: { type: "assistant_message", text: "Looking" } }] : []), { turnId: "t2", item: { type: "user_message", text: "Stop, load the kiln first", messageId: "m2" } }];
  // The developer's message takes the turn's place, and the turn it starts carries the error long after the next passes.
  prompts.turnStarted("lead", "t1"); await prompts.turnEnded("lead", { kind: "canceled" }, "t1"); prompts.turnStarted("lead", "t2");
  r.agents.lead!.status = "running"; await r.run(5);
  assert.deepEqual(await hookSays(r.dir, unheardUpdates(r.w), r.now()), [], "not known yet: nothing says it twice");
  await prompts.turnEnded("lead", { kind: "failed", error: { message: "prompt_check: the turn was stopped before its prompt was checked" } }, "t2");
  await r.updates.turnEnded("lead", r.now()); r.agents.lead!.status = "idle";
  await r.run(15);
  assert.equal(texts.length, how === "answered first" ? 1 : 2);
  if (how !== "answered first") assert.match(texts[1]!, /Fired 0/, "the next message carries it");
  await r.updates.turnEnded("lead", r.now()); await r.run(15);
  assert.equal(texts.length, how === "answered first" ? 1 : 2, "and once only"); assert.equal(unheardUpdates(r.w).length, 0);
});

test("the-task-is-the-report: a turn the developer stopped heard its updates, so the next one waits its own ten minutes; a replaced turn's stay open", async t => {
  for (const replaced of [false, true]) {
    const texts: string[] = [];
    const r = await sending(t, 1, (_to, text) => { texts.push(text); }, false);
    r.done(0); await r.run(11); assert.equal(texts.length, 1);
    r.updates.turnCanceled("lead", r.now(), false);
    if (replaced) { r.updates.turnStarted("lead", r.now() + 200); r.agents.lead!.status = "running"; }
    await r.run(2);
    assert.equal(unheardUpdates(r.w).length, replaced ? 1 : 0);
    if (replaced) continue;
    await r.run(30);
    update(r.w, r.w.obligations[0]!.id, r.w.obligations[0]!.workingAgentId!, { status: "done", evidence: "Fired again" }, r.now());
    await r.run(8); assert.equal(texts.length, 1, "not at once");
    await r.run(4); assert.equal(texts.length, 2);
  }
});
