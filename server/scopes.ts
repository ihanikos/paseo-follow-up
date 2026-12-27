import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { State, Workspace } from "../shared/model";
import type { AgentMode, AgentWorkflow } from "../shared/pr-workflow";
import { dueByAgent, type DueEntry } from "../shared/task-due";
import { coordinatorsDone, coordinatorsOf, mergesOf, ownedByAgent, rollupOf, type OwnedTask, type Rollup } from "../shared/coordination";
import { askAgent, runOpen } from "../shared/outside-run";
import { openTaskIds } from "../shared/task-links";
import type { NothingMovingEntry } from "../shared/task-nudges";
import { unheardUpdates, type TaskUpdate, type UpdateMode } from "../shared/task-updates";
import { closedNotices, type ClosedNotice } from "../shared/landed-closes";

export type Role = "main" | "contributor" | "recovery";
/**
 * Which agents Follow-up tracks and in what role, for the MCP bridge and the agent hook (1.3.0-beta.4). Every
 * agent runs both; they used to parse the whole state.json (5.3 MB on the VM) every 2 seconds and on every tool
 * call. This file is a few KB and rewritten only when a role changes.
 */
/** `demoted` (1.4.0-beta.22): the newest time this contributor lost the main role, so its hook can say so on its next turn. */
/**
 * `due` (due-by-fact): the agent's tasks with a due time, oldest first, at most 5, each with its nudge line. The hook
 * nudges the ones whose time has passed at the agent's turn end; a future re-check date waits in the list, so a date
 * passing needs no rewrite.
 */
/**
 * `run` (docs/outside-runs.md): the workspace's outside run, for the hook's agent line and turn end. `file` is the run
 * file a turn stats (a bookkeeping turn moves it and nothing else); `open` while the run is open; `asks` the owner's
 * ids of this agent's open asks (each counts as asked at every turn end); `sameIds` the ids open in both Follow-up and
 * the run, which the line names.
 */
export type RunEntry = { plugin: string; open: boolean; asks: string[]; sameIds: string[] };
/** `rollup` (pr-events-go-to-the-pr-owner): a main agent's one line on its coordinators' open PRs, said by its Stop hook when a PR's state differs from what the agent last heard (`prs`), plus (876.2, `doneSince`: One list of tasks nothing moves on) the tasks they finished lately and after the count first ran (`done`), counted once each, and (876.4) its own PRs that merged (`merged`), named once each. */
/**
 * `nothingMoving` (a-nudge-checks-the-leaf-first): a main agent's list of handed-off tasks nothing moves, which its Stop
 * hook says at most once an hour, each task once. Present only while One list of tasks nothing moves is on; then the
 * quiet hand-offs leave `due`. `updates` (the-task-is-the-report): a main agent's task updates it hasn't heard.
 */
type Entry = { role: Role; workspaceId: string; workflow?: AgentWorkflow; demoted?: { to: string; at: string; reason: string | null; by: string }; due?: DueEntry[]; run?: RunEntry; runFile?: string; rollup?: Rollup; nothingMoving?: NothingMovingEntry[]; updates?: TaskUpdate[]; /** The how-to (the-how-to-comes-once), while this main agent hasn't had it. */ howTo?: string };
/**
 * `workflow` (1.4.0-beta.14) is the workspace's PR workflow and review-fix command, so the hook and bridge give
 * GitHub-only workspaces GitHub instructions. Absent: Graphite with /fix-pr, as every earlier version said.
 */
export function scopes(state: State, workflow?: (w: Workspace) => AgentWorkflow, now = Date.now(), runFile?: (w: Workspace) => string | null, dues?: Map<string, Record<string, DueEntry[]>>, nothingMoving?: (w: Workspace) => NothingMovingEntry[] | null, doneSince: string | null = null, taskUpdates = false, mergedSince: string | null = null): Record<string, Entry> {
  const agents: Record<string, Entry> = {};
  const coordinators = coordinatorsOf(state.workspaces);
  for (const w of state.workspaces) {
    if (!w.enable_tracking || w.archived) continue;
    const flow = workflow ? { workflow: workflow(w) } : {};
    for (const id of w.contributorAgentIds ?? []) {
      const lost = w.mainHistory?.findLast(c => c.from === id);
      agents[id] ??= { role: "contributor", workspaceId: w.id, ...flow, ...(lost ? { demoted: { to: lost.to, at: lost.at, reason: lost.reason, by: lost.by } } : {}) };
    }
    for (const b of w.batches) if (b.recipientAgentId && !b.settledAt && ["sending", "sent", "blocked", "uncertain"].includes(b.state) && b.tasks.every(t => t.kind === "inventory")) agents[b.recipientAgentId] = { role: "recovery", workspaceId: w.id, ...flow };
    const prRollup = coordinators.has(w.id) ? rollupOf(coordinators.get(w.id)!) : null;
    // 876.2: the tasks its coordinators finished lately ride the same roll-up, while the switch is on (`doneSince`, the
    // count's first run; null: off).
    const done = doneSince ? coordinatorsDone(w, now, doneSince) : {};
    // 876.4: its merged PRs ride the same way, whatever that switch says (`mergedSince` null: a caller that writes no file).
    const merged = mergedSince ? mergesOf(w, now, mergedSince) : {};
    const extra = { ...(Object.keys(done).length ? { done } : {}), ...(Object.keys(merged).length ? { merged } : {}) };
    const rollup = Object.keys(extra).length ? { line: prRollup?.line ?? "", prs: prRollup?.prs ?? {}, ...extra } : prRollup;
    const list = nothingMoving?.(w) ?? null;
    const updates = taskUpdates ? unheardUpdates(w) : [];
    agents[w.mainAgentId] = { role: "main", workspaceId: w.id, ...flow, ...(rollup ? { rollup } : {}), ...(list?.length ? { nothingMoving: list } : {}), ...(updates.length ? { updates } : {}) };
    const byAgent = dueByAgent(w, now, 5, { handoffs: list === null }); dues?.set(w.id, byAgent);
    for (const [id, due] of Object.entries(byAgent)) { const e = agents[id]; if (e && e.workspaceId === w.id && e.role !== "recovery") e.due = due; }
    // Where the workspace's run file is (or would be, before a run starts), so a turn that starts the run is
    // bookkeeping too (a-bookkeeping-turn-asks-nothing); null while the switch is off or the format is unknown.
    const file = runFile?.(w) ?? null;
    const run = w.outsideRun;
    if (!file && !run) continue;
    const open = run ? runOpen(run) : false;
    const followUp = run && open ? new Set((w.questions ?? []).filter(q => !q.answer && !q.closed).map(q => q.id)) : null;
    const sameIds = run && followUp ? run.asks.map(a => a.id).filter(id => followUp.has(id)) : [];
    for (const id of [w.mainAgentId, ...(w.contributorAgentIds ?? [])]) {
      const e = agents[id];
      if (!e || e.workspaceId !== w.id || e.role === "recovery") continue;
      if (file) e.runFile = file;
      if (run) e.run = { plugin: run.plugin, open, asks: open ? run.asks.filter(a => askAgent(a, w.mainAgentId) === id).map(a => a.id) : [], sameIds };
    }
  }
  return agents;
}
/**
 * `owners` (coordination, docs/coordination.md): every agent that owns a task in a workspace it doesn't work in as main
 * or contributor (a coordinator in its own workspace, or an untracked agent the main agent started), with those tasks
 * (`tasks`, for the hook's owner line) and their due entries (`due`). Contributors of the task's own workspace keep
 * theirs in `agents` as before; the main agent never owns its own workspace's tasks here. `dues`: each workspace's
 * dueByAgent from the scopes() pass of the same commit, so a commit builds the due lists once (scope-writer cost).
 */
export type OwnerEntry = { due: DueEntry[]; tasks: OwnedTask[] };
export function ownerScopes(state: State, agents: Record<string, Entry>, now = Date.now(), dues?: Map<string, Record<string, DueEntry[]>>, updatesHeard = false): Record<string, OwnerEntry> {
  const out: Record<string, OwnerEntry> = {};
  const live = state.workspaces.filter(w => w.enable_tracking && !w.archived);
  const here = (id: string, w: Workspace) => agents[id]?.workspaceId === w.id && agents[id]?.role !== "recovery";
  for (const w of live) {
    for (const [id, due] of Object.entries(dues?.get(w.id) ?? dueByAgent(w, now))) {
      if (id === w.mainAgentId || here(id, w)) continue;
      (out[id] ??= { due: [], tasks: [] }).due.push(...due);
    }
  }
  for (const [id, tasks] of Object.entries(ownedByAgent(live, updatesHeard))) (out[id] ??= { due: [], tasks: [] }).tasks.push(...tasks);
  for (const e of Object.values(out)) e.due = e.due.sort((x, y) => x.dueAt.localeCompare(y.dueAt)).slice(0, 5);
  return out;
}
/** One word for the action tools' descriptions: every known repository's workflow, or "mixed". */
export function workflowSummary(modes: Iterable<AgentMode>): AgentMode | "mixed" | null {
  const set = new Set(modes);
  return set.size === 0 ? null : set.size === 1 ? [...set][0] : "mixed";
}
/**
 * `closed` (985.2, a-close-notice-reaches-its-owner-without-waking-it): by agent, the tasks Follow-up closed in the last
 * day that the agent owns or is linked to, any role, any workspace. The Stop hook says each once at the agent's next
 * turn end; nothing is sent to an idle agent.
 */
export function closedScopes(state: State, now = Date.now()): Record<string, ClosedNotice[]> {
  const out: Record<string, ClosedNotice[]> = {};
  for (const w of state.workspaces) {
    if (!w.enable_tracking || w.archived) continue;
    for (const [id, list] of Object.entries(closedNotices(w, now))) (out[id] ??= []).push(...list);
  }
  return out;
}
/**
 * `dispositions` (every-developer-turn-has-a-disposition): true only while the switch is on; the hook says the turn-end
 * line only then.
 */
/**
 * 876.2: when the finished-task count first ran, `{ since }` in `rollup-done-since.json`, written once and read after;
 * an unreadable file is written anew (the count then starts from now, never from the past).
 */
export function firstRunStamp(path: string, now = () => Date.now()): () => Promise<string> {
  let cached: string | null = null;
  return async () => {
    if (cached) return cached;
    const saved = await readFile(path, "utf8").then(t => (JSON.parse(t) as { since?: unknown }).since).catch(() => null);
    if (typeof saved === "string" && !Number.isNaN(Date.parse(saved))) return cached = saved;
    const since = new Date(now()).toISOString();
    await writeFile(path, JSON.stringify({ since }), { mode: 0o600 }).catch(() => undefined);
    return cached = since;
  };
}
/** Writes scopes.json when it differs from the last write. */
/**
 * `tasks` (a-hand-off-carries-its-task): each tracked workspace's open task ids (8 characters), only while Hand-offs link
 * their task is on (`taskLinks`), for the hook's line about a brief that names none of the caller's tasks.
 */
export function scopeWriter(directory: string, workflow?: { agent(w: Workspace): AgentWorkflow; summary(state: State): AgentMode | "mixed" | null; runFile?(w: Workspace): string | null; taskLinks?(): boolean; dispositions?(): boolean | "dry-run"; nothingMoving?(w: Workspace): NothingMovingEntry[] | null; doneSince?(): Promise<string | null>; mergedSince?(): Promise<string | null>; taskUpdates?(): UpdateMode; howTo?(w: Workspace): string | null; howToLeads?(): Record<string, string> }) {
  let last: string | null = null;
  return async (state: State): Promise<void> => {
    const now = Date.now();
    const dues = new Map<string, Record<string, DueEntry[]>>();
    const updates = workflow?.taskUpdates?.() ?? "off";
    const since = await workflow?.doneSince?.().catch(() => null) ?? null;
    const mergedSince = await workflow?.mergedSince?.().catch(() => null) ?? null;
    const agents = workflow ? scopes(state, w => workflow.agent(w), now, workflow.runFile ? w => workflow.runFile!(w) : undefined, dues, workflow.nothingMoving ? w => workflow.nothingMoving!(w) : undefined, since, updates !== "off", mergedSince) : scopes(state, undefined, now, undefined, dues);
    if (workflow?.howTo) for (const w of state.workspaces) { const e = agents[w.mainAgentId], text = e?.role === "main" && e.workspaceId === w.id ? workflow.howTo(w) : null; if (text) e!.howTo = text; }
    // Its words to the owners follow only once the main agent really hears the updates, and only where they can update.
    const owners = ownerScopes(state, agents, now, dues, updates === "live" && !!workflow?.taskLinks?.());
    const tasks = workflow?.taskLinks?.() ? openTaskIds(state.workspaces) : {};
    const closed = closedScopes(state, now);
    const leads = workflow?.howToLeads?.() ?? {};
    const text = JSON.stringify({ version: 1, agents, ...(workflow ? { workflows: workflow.summary(state) } : {}), ...(Object.keys(owners).length ? { owners } : {}), ...(Object.keys(tasks).length ? { tasks } : {}), ...(Object.keys(closed).length ? { closed } : {}), ...(Object.keys(leads).length ? { howTo: leads } : {}), ...(workflow?.dispositions?.() ? { dispositions: workflow.dispositions() } : {}), ...(updates !== "off" ? { updates: updates === "live" ? true : "dry-run" } : {}) });
    if (text === last) return;
    if (last === null && await readFile(join(directory, "scopes.json"), "utf8").catch(() => null) === text) { last = text; return; }
    const temporary = join(directory, `scopes.${randomUUID()}.tmp`);
    await writeFile(temporary, text, { mode: 0o600 });
    await rename(temporary, join(directory, "scopes.json"));
    last = text;
  };
}
