import test from "node:test";
import assert from "node:assert/strict";
import { bandOf, COORDINATION, ownedByAgent, quietHandoffs } from "../shared/coordination";
import { dueByAgent } from "../shared/task-due";
import { isAgentReport, pickOwnerLines, turnEndDecision } from "../shared/turn-checks.mjs";
import { updateObligation } from "../server/obligations";
import { ownerScopes, scopes } from "../server/scopes";
import { FEATURE_IDS, featureById, featureOn } from "../shared/features.mjs";
import { actionTools, tools } from "../server/mcp.mjs";
import { parseAgentSettings } from "../shared/agent-settings";
import type { Obligation, State } from "../shared/model";
import { clock, pr, snapshot, workspace } from "./fixtures";
import { pickNudges } from "../shared/turn-checks.mjs";

/**
 * Coordination (docs/coordination.md). 2026-12-15: one orchestrator ran about 30 agents in a day; hand-offs went quiet
 * with nobody noticing until it looked, and every report went through the one main agent. Invariants:
 * - `quiet-hand-offs-are-said-at-the-source`: an agent that owns a handed-off task and ends a turn that did work
 *   without updating it or messaging another agent hears one line; the main agent hears of a hand-off whose owner
 *   isn't running and which nobody updated for COORDINATION.handoffQuietMinutes. Capped like due tasks; nothing wakes.
 */
const NOW = clock;
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const task = (patch: Partial<Obligation> = {}): Obligation => ({ id: "t1-handed", title: "Port the export to the new API", status: "waiting", afterPrs: [], evidence: "", enable_follow_up: false, revision: 0, recheckAt: iso(NOW + 2 * 86_400_000), ...patch });

test("coordination: workspace_status still says how big the work is", () => {
  assert.equal(bandOf(2), "solo"); assert.equal(bandOf(COORDINATION.bands.team), "team"); assert.equal(bandOf(COORDINATION.bands.coordinators), "coordinators");
});

test("coordination: the switch is one registry row, on by default, kept in agents.json", () => {
  const f = featureById("coordination")!;
  assert.equal(f.label, "Give tips to an agent that runs other agents"); assert.equal(f.store, "agents"); assert.equal(f.field, "enable_coordination_tips");
  assert.equal(featureOn("coordination", {}), true, "unknown is not off");
  assert.equal(featureOn("coordination", { enable_coordination_tips: false }), false);
  assert.deepEqual(f.tools, [], "it takes no tool away: only the tip");
  assert.equal(parseAgentSettings({ version: 1, roles: {}, enable_coordination_tips: false }).file.enable_coordination_tips, false);
  assert.equal(parseAgentSettings({ version: 1, roles: {}, enable_coordination_tips: "no" }).file.enable_coordination_tips, undefined);
});

test("coordination: every update_obligation write stamps updatedAt", () => {
  const w = workspace({ obligations: [] });
  const added = updateObligation(w, { title: "Port the export to the new API", status: "waiting", caller: "main-agent", now: NOW } as never);
  assert.equal(added.updatedAt, iso(NOW));
  const again = updateObligation(w, { id: added.id, status: "working", workingAgentId: "helper", caller: "main-agent", now: NOW + 5 * MIN } as never);
  assert.equal(again.updatedAt, iso(NOW + 5 * MIN), "a status-only change counts too (revision doesn't move for it)");
});

test("quiet-hand-offs-are-said-at-the-source: the main agent hears of an owner gone quiet", () => {
  const quiet = COORDINATION.handoffQuietMinutes * MIN;
  const w = (state: "working" | "idle" | "closed" | "archived", patch: Partial<Obligation> = {}) => workspace({
    obligations: [task({ workingAgentId: "copy-pass", status: "pending", updatedAt: iso(NOW - quiet - MIN), ...patch })],
    taskAgents: { "copy-pass": { title: "Copy pass", state } },
  });
  const [entry] = quietHandoffs(w("idle"));
  assert.match(entry.line, /^Hand-off quiet: task t1-hande "Port the export to the new API": Copy pass is idle and hasn't updated it in 30 min\./);
  assert.equal(entry.dueAt, iso(NOW - MIN), "due once the quiet minutes passed since the last update");
  assert.deepEqual(quietHandoffs(w("working")), [], "a running owner is working on it");
  assert.equal(quietHandoffs(w("closed")).length, 1);
  assert.deepEqual(quietHandoffs(w("idle", { updatedAt: undefined })), [], "no stamp (written before 2.9): no guess");
  assert.deepEqual(quietHandoffs(w("idle", { status: "done", evidence: "ok" })), [], "finished");
  assert.deepEqual(quietHandoffs(w("idle", { workingAgentId: "main-agent" })), [], "the main agent's own task isn't a hand-off");
  assert.deepEqual(quietHandoffs(workspace({ obligations: [task({ workingAgentId: "copy-pass", updatedAt: iso(NOW) })] })), [], "an owner Follow-up can't see says nothing");
  // In the main agent's due list, next to due tasks; a task that is due by its own fact isn't said twice.
  const due = dueByAgent(w("idle"), NOW);
  assert.deepEqual(due["main-agent"].map(e => e.key), [`handoff:t1-handed:copy-pass`, `recheck:${iso(NOW + 2 * 86_400_000)}`], "a future re-check waits in the list behind it");
  const own = dueByAgent(w("idle", { recheckAt: iso(NOW - MIN) }), NOW);
  assert.deepEqual(own["main-agent"].map(e => e.key.split(":")[0]), ["recheck"], "due by its own fact: said once, as due");
});

test("a-parked-hand-off-waits-for-its-wake (964): a recheck date or open PRs keep it quiet; the owner's idle turns never re-arm it", () => {
  const quiet = COORDINATION.handoffQuietMinutes * MIN;
  const prs = (state: "OPEN" | "MERGED") => [pr({ key: "acme/widgets#41", number: 41, snapshot: snapshot({ state, ...(state === "MERGED" ? { mergedAt: iso(NOW - MIN) } : {}) }) }), pr({ key: "acme/widgets#42", number: 42 })];
  const w = (now: number, patch: Partial<Obligation> = {}, state: "OPEN" | "MERGED" = "OPEN") => workspace({
    prs: prs(state),
    obligations: [task({ workingAgentId: "coord-b", status: "waiting", afterPrs: ["acme/widgets#41", "acme/widgets#42"], recheckAt: iso(NOW + 86_400_000), updatedAt: iso(now - quiet - MIN), ...patch })],
    taskAgents: { "coord-b": { title: "Docs coordinator", state: "idle" } },
  });
  const said = (ws: ReturnType<typeof w>, now: number, receipt = {}) => pickNudges(dueByAgent(ws, now)["main-agent"] ?? [], receipt, now);
  // Waiting on open PRs with a recheck tomorrow: nothing, at this turn or at any later idle turn of the owner.
  for (const at of [NOW, NOW + 30 * MIN, NOW + 90 * MIN]) assert.deepEqual(said(w(at), at).lines, [], `quiet at +${(at - NOW) / MIN} min`);
  // A recheck-only write by the owner moves the stamp; it never re-arms a line either.
  assert.deepEqual(said(w(NOW, { updatedAt: iso(NOW - quiet - 5 * MIN), revision: 3 }), NOW).lines, []);
  assert.deepEqual(quietHandoffs(w(NOW, { afterPrs: [] }), NOW), [], "a waiting task with a future recheck date is parked too");
  // A PR merges: the line comes once, and later idle turns (new stamps, new revisions) don't bring it back.
  const merged = said(w(NOW, {}, "MERGED"), NOW);
  assert.equal(merged.lines.length, 1);
  assert.match(merged.lines[0], /^Hand-off quiet: task t1-hande/);
  for (const [i, at] of [NOW + 30 * MIN, NOW + 60 * MIN].entries()) assert.deepEqual(said(w(at, { revision: i + 1 }, "MERGED"), at, merged.receipt).lines, [], "said once");
  // The recheck date passes: the task is due by its own fact, said once.
  const due = said(w(NOW + 2 * 86_400_000), NOW + 2 * 86_400_000);
  assert.equal(due.lines.length, 1);
  assert.deepEqual(said(w(NOW + 2 * 86_400_000 + 30 * MIN), NOW + 2 * 86_400_000 + 30 * MIN, due.receipt).lines, []);
});

test("quiet-hand-offs-are-said-at-the-source: an owner in another workspace gets its tasks and their due lines", () => {
  const a = workspace({ id: "w-a", obligations: [
    task({ id: "t-own", workingAgentId: "coord-b", updatedAt: iso(NOW - MIN) }),
    task({ id: "t-due", workingAgentId: "coord-b", recheckAt: iso(NOW - MIN), updatedAt: iso(NOW - MIN) }),
    task({ id: "t-helper", workingAgentId: "helper", updatedAt: iso(NOW - MIN) }),
  ], contributorAgentIds: ["helper"] });
  const b = workspace({ id: "w-b", mainAgentId: "coord-b", obligations: [] });
  const state = { version: 1, workspaces: [a, b] } as unknown as State;
  const agents = scopes(state, undefined, NOW);
  assert.equal(agents["coord-b"].workspaceId, "w-b");
  assert.equal(agents["coord-b"].due, undefined, "its own workspace's due list stays its own");
  const owners = ownerScopes(state, agents, NOW);
  assert.deepEqual(owners["coord-b"].tasks.map(t => t.id), ["t-own", "t-due"]);
  assert.deepEqual(owners["coord-b"].due.map(d => d.id), ["t-due", "t-own"], "dueByAgent across workspaces (a future re-check waits in the list)");
  assert.deepEqual(owners.helper.due, [], "a contributor's due tasks stay in agents");
  assert.deepEqual(owners.helper.tasks.map(t => t.id), ["t-helper"]);
  assert.equal(owners["main-agent"], undefined, "the main agent owns nothing it handed off");
  assert.deepEqual(ownedByAgent([{ ...a, archived: true }]), {}, "an archived workspace hands nothing");
});

test("quiet-hand-offs-are-said-at-the-source: the owner line at a turn end, capped and quiet after a report", () => {
  const tasks = [{ workspaceId: "w-a", id: "t-own", updatedAt: iso(NOW - 60 * MIN), line: "Task t-own … still open" }];
  const base = { trigger: "hook" as const, role: "main" as const, root: true, nudgeOn: false, changed: true, synced: true, needsYouCalled: true, askedElsewhere: false, now: NOW, startedAt: NOW - 10 * MIN, ownerTasks: tasks };
  const d = turnEndDecision(base);
  assert.deepEqual(d.owner?.lines, ["Task t-own … still open"]); assert.equal(d.any, true);
  assert.equal(turnEndDecision({ ...base, reported: true }).any, false, "it told an agent where things stand");
  assert.equal(turnEndDecision({ ...base, changed: false }).any, false, "a turn that only talked");
  assert.equal(turnEndDecision({ ...base, ownerTasks: [{ ...tasks[0], updatedAt: iso(NOW - MIN) }] }).any, false, "updated this turn");
  // Twice for the same last update, then quiet until it changes.
  let receipt = {};
  for (let i = 0; i < 2; i++) receipt = pickOwnerLines(tasks, receipt, NOW, NOW).receipt;
  assert.deepEqual(pickOwnerLines(tasks, receipt, NOW, NOW).lines, []);
  assert.equal(pickOwnerLines([{ ...tasks[0], updatedAt: iso(NOW - 30 * MIN) }], receipt, NOW, NOW).lines.length, 1, "a new update starts again");
  // What counts as telling another agent.
  assert.equal(isAgentReport("mcp__paseo__send_agent_prompt", {}), true);
  assert.equal(isAgentReport("mcp__paseo__follow_update_obligation", {}), true);
  assert.equal(isAgentReport("SendMessage", {}), true);
  assert.equal(isAgentReport("Bash", { command: "paseo send --no-wait 1234 \"done: PR open\"" }), true);
  assert.equal(isAgentReport("Bash", { command: "npm test" }), false);
  assert.equal(isAgentReport("Read", { file_path: "/tmp/x" }), false);
});

test("set_feature offers every registered switch, coordination included", () => {
  const all = [...tools, ...actionTools] as unknown as [string, string, string, Record<string, { enum?: string[] }>][];
  const tool = all.find(t => t[0] === "set_feature");
  assert.ok(tool, "set_feature is a tool");
  assert.deepEqual([...(tool[3].id.enum ?? [])].sort(), [...FEATURE_IDS].sort());
  assert.ok(FEATURE_IDS.includes("coordination"));
});
