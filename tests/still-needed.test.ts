import test from "node:test";
import assert from "node:assert/strict";
import { answerStillNeeded, updateObligation } from "../server/obligations";
import { obligationSchema, type Obligation } from "../shared/model";
import { alertSchema } from "../shared/alerts";
import { questionPreferences } from "../shared/questions";
import { PARITY, RPC_TOOLS } from "../server/agent-parity";
import { PLANNED_TOOLS, READ_ONLY_TOOLS } from "../server/agent-actions";
import { actionTools } from "../server/mcp.mjs";
import { TOOL_PRESENTATION } from "../shared/chat";
import { DEFAULT_STILL_NEEDED, STILL_NEEDED_MAX, dropEvidence, isStillNeeded, lastChange, quietAge, quietTasks, stillNeededAlert, stillNeededDays, stillNeededList, stillNeededOf } from "../shared/still-needed";
import { clock, pr, snapshot, workspace } from "./fixtures";

// one-row-for-old-tasks and tasks-are-never-dropped-silently (shared/still-needed.ts). The audit of 12-21: 16
// workspaces were held open only by follow-up tasks 5 to 45 days old, so they never finished. A task nobody touched
// for the setting's days (14 by default) now joins one Needs-you row; only Keep or Drop answers it.

const DAY = 86_400_000;
const ago = (days: number) => new Date(clock - days * DAY).toISOString();
const task = (id: string, title: string, patch: Partial<Obligation> = {}): Obligation => ({ id, title, status: "waiting", afterPrs: [], evidence: "", enable_follow_up: false, revision: 1, updatedAt: ago(20), ...patch });
const opts = { days: 14, now: clock, landedLive: false };

test("a task with no change for the setting's days is quiet; a newer one is not", () => {
  const w = workspace({ prs: [], obligations: [task("old", "Tell acme-support the export moved"), task("new", "Check the acme-beta dashboard", { updatedAt: ago(3) })] });
  const quiet = quietTasks([w], opts);
  assert.deepEqual(quiet.map(t => t.obligationId), ["old"]);
  assert.equal(quiet[0]!.quietDays, 20);
  assert.equal(quiet[0]!.workspaceTitle, w.title);
  assert.deepEqual(quietTasks([w], { ...opts, days: 30 }), [], "a longer setting asks later");
  assert.deepEqual(quietTasks([w], { ...opts, days: 7 }).map(t => t.obligationId), ["old"]);
});

test("every kind of change counts: an agent write, a new ask, a trigger that went out, an outside wait, a link, a Keep", () => {
  const changes: Partial<Obligation>[] = [
    { updatedAt: ago(2) },
    { blockedAt: ago(2), status: "blocked", ask: "Ship the acme export on Friday?" },
    { trigger: { event: "at", delayDays: 0, at: ago(3), sentAt: ago(2) } },
    { waitsFor: { url: "https://github.com/example/app/issues/9", at: ago(2) } },
    { linked: [{ agentId: "helper", title: null, at: ago(2) }] },
    { audit: [{ agentId: "helper", via: "linked", status: "working", at: ago(2) }] },
    { kept: { at: ago(2), by: "developer" } },
  ];
  for (const change of changes) {
    const o = task("t", "Tell acme-support the export moved", change);
    assert.equal(lastChange(o), ago(2), JSON.stringify(change));
    assert.deepEqual(quietTasks([workspace({ prs: [], obligations: [o] })], opts), [], `not quiet after ${Object.keys(change).join(", ")}`);
  }
});

test("deploy-armed tasks are included: an armed trigger that never fired is no change", () => {
  const p = pr({ key: "example/app#7", number: 7 });
  const o = task("armed", "After #7 deploys, tell acme-sales", { afterPrs: [p.key], trigger: { event: "deploy", delayDays: 0 }, enable_follow_up: true, dependencyStage: "deployed" });
  assert.deepEqual(quietTasks([workspace({ prs: [p], obligations: [o] })], opts).map(t => t.obligationId), ["armed"]);
});

test("a task saved before 2.9 has no time on record and is quiet from the start", () => {
  const o = task("legacy", "Check the old acme importer", { updatedAt: undefined });
  assert.equal(lastChange(o), null);
  const quiet = quietTasks([workspace({ prs: [], obligations: [o] })], opts);
  assert.deepEqual(quiet.map(t => [t.obligationId, t.quietSince, t.quietDays]), [["legacy", null, 14]]);
});

test("finished tasks, archived and unfollowed workspaces are never asked about", () => {
  const done = task("done", "Done one", { status: "done", evidence: "Shipped.", finishedAt: ago(20) });
  const waived = task("waived", "Waived one", { status: "waived", evidence: "Gone.", finishedAt: ago(20) });
  const moved = task("moved", "Moved one", { movedTo: { host: "dev-box", at: ago(20) } });
  assert.deepEqual(quietTasks([workspace({ prs: [], obligations: [done, waived, moved] })], opts), []);
  assert.deepEqual(quietTasks([workspace({ prs: [], archived: true, obligations: [task("a", "A")] })], opts), []);
  assert.deepEqual(quietTasks([workspace({ prs: [], enable_tracking: false, obligations: [task("a", "A")] })], opts), []);
});

test("tasks Landed work closes itself will close are left to it while it writes, and asked about in its dry run", () => {
  const merged = pr({ key: "example/app#3", number: 3, snapshot: snapshot({ state: "MERGED", mergedAt: ago(20) }) });
  const o = task("landing", "Verify the acme rollout", { afterPrs: [merged.key], status: "waiting" });
  const w = workspace({ prs: [merged], obligations: [o] });
  assert.deepEqual(quietTasks([w], { ...opts, landedLive: true }), [], "closes on its own: untouched");
  assert.deepEqual(quietTasks([w], { ...opts, landedLive: false }).map(t => t.obligationId), ["landing"], "dry run closes nothing, so it asks");
  const open = pr({ key: "example/app#4", number: 4 });
  const waiting = task("waiting", "Verify the acme rollout", { afterPrs: [open.key] });
  assert.deepEqual(quietTasks([workspace({ prs: [open], obligations: [waiting] })], { ...opts, landedLive: true }).map(t => t.obligationId), ["waiting"], "an open PR: nothing closes it, so it asks");
});

test("one-row-for-old-tasks: every quiet task across workspaces is one row, never one row per task", () => {
  const a = workspace({ id: "w-a", title: "acme-web: checkout", prs: [], obligations: [task("a1", "Tell acme-support"), task("a2", "Check the dashboard", { updatedAt: ago(40) })] });
  const b = workspace({ id: "w-b", title: "acme-api: exports", prs: [], obligations: [task("b1", "Remove the old flag", { updatedAt: ago(16) })] });
  const tasks = quietTasks([a, b], opts);
  assert.deepEqual(tasks.map(t => t.obligationId), ["a2", "a1", "b1"], "oldest first");
  const row = stillNeededAlert(tasks, { days: 14, now: clock })!;
  assert.equal(alertSchema.safeParse(row).success, true, "the row is an alert every surface already reads");
  assert.ok(isStillNeeded(row));
  assert.equal(row.title, "3 tasks: still needed?");
  assert.equal(row.workspaceId, null, "a Home-level row, not a workspace's");
  assert.match(row.detail!, /in 2 workspaces/);
  assert.deepEqual(row.tasks!.map(t => t.obligationId), ["a2", "a1", "b1"]);
  assert.equal(stillNeededAlert(tasks.slice(0, 1), { days: 14, now: clock })!.title, "1 task: still needed?");
  assert.equal(stillNeededAlert([], { days: 14, now: clock }), null, "no quiet task, no row");
  const many = Array.from({ length: STILL_NEEDED_MAX + 5 }, (_, i) => task(`t${i}`, `Task ${i}`));
  const big = stillNeededAlert(quietTasks([workspace({ prs: [], obligations: many })], opts), { days: 14, now: clock })!;
  assert.equal(big.title, `${STILL_NEEDED_MAX + 5} tasks: still needed?`);
  assert.equal(big.tasks!.length, STILL_NEEDED_MAX);
});

test("tasks-are-never-dropped-silently: reading quiet tasks changes nothing, however long they wait", () => {
  const w = workspace({ prs: [], obligations: [task("t", "Tell acme-support", { updatedAt: ago(400) }), task("legacy", "Legacy", { updatedAt: undefined })] });
  const before = structuredClone(w);
  for (const days of [7, 14, 30, 60]) for (const landedLive of [true, false]) quietTasks([w], { days, now: clock + 365 * DAY, landedLive });
  stillNeededAlert(quietTasks([w], opts), { days: 14, now: clock });
  assert.deepEqual(w, before);
});

test("Keep: the task stays open and quiet for another period", () => {
  const w = workspace({ prs: [], obligations: [task("t", "Tell acme-support")] });
  const o = answerStillNeeded(w, { obligationId: "t", expectedRevision: 1, answer: "keep", days: 14, now: clock, by: "developer" });
  assert.equal(o.status, "waiting");
  assert.deepEqual(o.kept, { at: new Date(clock).toISOString(), by: "developer" });
  assert.equal(o.revision, 1, "Keep changes nothing the agent sees");
  assert.equal(obligationSchema.safeParse(o).success, true);
  assert.deepEqual(quietTasks([w], opts), []);
  assert.deepEqual(quietTasks([w], { ...opts, now: clock + 14 * DAY }).map(t => t.obligationId), ["t"], "no answer: it asks again after the next period");
  // An agent write later still counts from itself.
  updateObligation(w, { id: "t", status: "waiting", now: clock + 20 * DAY });
  assert.deepEqual(quietTasks([w], { ...opts, now: clock + 21 * DAY }), []);
});

test("Drop: the task is waived with the note, by whoever answered", () => {
  const w = workspace({ prs: [], obligations: [task("t", "Tell acme-support"), task("other", "Other")] });
  const o = answerStillNeeded(w, { obligationId: "t", expectedRevision: 1, answer: "drop", days: 14, now: clock, by: "agent:helper" });
  assert.equal(o.status, "waived");
  assert.equal(o.waivedBy, "agent:helper");
  assert.equal(o.evidence, "Dropped: not needed any more (no change for 14+ days).");
  assert.equal(w.obligations[1]!.status, "waiting", "the other task is untouched");
  const w2 = workspace({ prs: [], obligations: [task("t", "Tell acme-support")] });
  assert.equal(answerStillNeeded(w2, { obligationId: "t", answer: "drop", note: "Support already knows.", days: 14, now: clock, by: "developer" }).evidence, "Dropped (still needed? no): Support already knows.");
});

test("an answer needs the task as it was shown, open", () => {
  const w = workspace({ prs: [], obligations: [task("t", "Tell acme-support")] });
  assert.throws(() => answerStillNeeded(w, { obligationId: "t", expectedRevision: 0, answer: "drop", days: 14, by: "developer" }), /changed/);
  assert.throws(() => answerStillNeeded(w, { obligationId: "nope", answer: "keep", days: 14, by: "developer" }), /finished or gone/);
  answerStillNeeded(w, { obligationId: "t", answer: "drop", days: 14, by: "developer" });
  assert.throws(() => answerStillNeeded(w, { obligationId: "t", answer: "keep", days: 14, by: "developer" }), /finished or gone/);
});

test("the setting: 14 days by default, an upgrade without it keeps the default, and it is in the questions document", () => {
  assert.equal(DEFAULT_STILL_NEEDED, "14d");
  assert.equal(questionPreferences.schema.parse({}).still_needed_after, "14d");
  assert.equal(questionPreferences.schema.parse({ mode: "stop", secret_lifetime: "7d" }).still_needed_after, "14d", "a document saved before the setting");
  assert.equal(stillNeededDays(stillNeededOf("bogus")), 14);
  assert.equal(stillNeededDays("60d"), 60);
  assert.equal(stillNeededDays("never"), null);
  assert.equal(questionPreferences.schema.parse({ still_needed_after: "never" }).still_needed_after, "never");
  assert.deepEqual([1, 14, 21, 30, 45, 90].map(quietAge), ["1 day", "2 weeks", "3 weeks", "1 month", "1 month", "3 months"]);
});

test("agent parity: the row's read, Keep and Drop, and the setting are tools; Keep/Drop and the setting are planned", () => {
  const read = RPC_TOOLS.find(t => t.name === "still_needed")!;
  const answer = RPC_TOOLS.find(t => t.name === "keep_or_drop_task")!;
  assert.equal(read.kind, "read"); assert.equal(read.rpc, "follow.still-needed");
  assert.equal(answer.kind, "planned"); assert.equal(answer.rpc, "follow.answer-still-needed");
  assert.ok(READ_ONLY_TOOLS.includes("still_needed" as never));
  assert.ok(PLANNED_TOOLS.includes("keep_or_drop_task" as never));
  assert.ok(PLANNED_TOOLS.includes("set_question_mode" as never), "the setting's tool is planned");
  assert.deepEqual((PARITY["follow.answer-still-needed"] as { tools: string[] }).tools, ["keep_or_drop_task"]);
  assert.equal(PARITY["follow.still-needed"], undefined, "an agent-only read: no button calls it, the row carries its list");
  for (const name of ["still_needed", "keep_or_drop_task"]) {
    assert.ok(actionTools.some((t: unknown[]) => t[0] === name), `${name} is an action`);
    assert.equal(TOOL_PRESENTATION[name as keyof typeof TOOL_PRESENTATION], "routine");
  }
  const setting = actionTools.find((t: unknown[]) => t[0] === "set_question_mode") as unknown as [string, string, string, Record<string, { enum?: string[] }>];
  assert.deepEqual(setting[3].still_needed_after!.enum, ["7d", "14d", "30d", "60d", "never"]);
});

test("Never turns it off: no row, no task read, and tasks are left alone", async () => {
  const w = workspace({ prs: [], obligations: [task("old", "Tell acme-support the export moved", { updatedAt: ago(90) })] });
  let reads = 0;
  const load = async () => { reads++; return { workspaces: [w], landedLive: false }; };
  const off = await stillNeededList(stillNeededDays(stillNeededOf("never")), clock, load);
  assert.deepEqual(off, { days: null, tasks: [], asks: [] });
  assert.equal(reads, 0, "Never reads no task");
  assert.equal(w.obligations[0]!.status, "waiting", "the task is untouched");
  const on = await stillNeededList(stillNeededDays(stillNeededOf(undefined)), clock, load);
  assert.equal(reads, 1);
  assert.deepEqual(on.tasks.map(t => t.obligationId), ["old"], "the default 2 weeks still asks");
  assert.equal(dropEvidence(undefined, null), "Dropped: not needed any more.", "a stale row answered after Never still drops with evidence");
  const actions = (actionTools as readonly unknown[][]).find(t => t[0] === "set_question_mode")!;
  assert.ok(JSON.stringify(actions).includes('"never"'), "set_question_mode offers never");
});
