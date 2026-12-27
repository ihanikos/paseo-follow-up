import type { Obligation, Workspace } from "./model";
import { taskUpdateLine } from "./agent-text.mjs";

/**
 * The task is the report (the-task-is-the-report, docs/coordination.md "Task updates are heard together").
 *
 * An agent reports by updating its task. An update by anyone but the workspace's main agent leaves a mark on the task
 * (`Obligation.unheard`); the main agent hears each mark once, as one line per task, at the first of:
 * - its next turn, whatever starts it (the hook's prompt text; the next Follow-up tool reply where no hook runs);
 * - a turn end that already continues for something else (the Stop hook);
 * - one message, UPDATE_IDLE_MS after the first unheard update that finished a task, while it is idle.
 * Only finished work leaves something to do (`wakeAt`): "still working" never starts a turn, nor does "waiting". A release,
 * a review or the agent's own check are facts Follow-up can't see, so a waiting task is never called stuck. A later update of
 * the same task replaces the earlier line and keeps that clock, so a task updated often is still heard in time.
 *
 * Pure: server/task-updates.ts keeps the receipts and sends; shared/turn-checks.mjs is the hook's side.
 */
export const UPDATE_IDLE_MS = 10 * 60_000;
export type TaskReport = NonNullable<Obligation["unheard"]>;
/** One unheard update, as scopes.json carries it to the hook. `key` is `<id8>@<when>`: a later update is a new key. */
export type TaskUpdate = { key: string; line: string; wakeAt?: string };
export type UpdateMode = "off" | "dry-run" | "live";

const id8 = (id: string) => id.slice(0, 8);
export const updateKey = (o: Pick<Obligation, "id"> & { unheard: Pick<TaskReport, "at"> }) => `${id8(o.id)}@${o.unheard.at}`;

/** What an update is compared by: a write that changes neither (a new re-check date, the same call again) is no news. */
export type TaskWords = Pick<Obligation, "status" | "evidence" | "ask">;
export const taskWords = (o: Obligation | undefined): TaskWords | null => o ? { status: o.status, evidence: o.evidence, ...(o.ask ? { ask: o.ask } : {}) } : null;

/**
 * Marks (or clears) the task after a write. The main agent's own write clears it: it knows. `by` is the agent that
 * wrote, null when Follow-up closed the task itself, which is news but nobody's finished work to pick up, so it never
 * wakes. Nor does an agent's update of a task it recorded for itself: nobody handed that one over.
 * Returns whether the main agent will hear of this write.
 */
export function noteUpdate(w: Workspace, o: Obligation, before: TaskWords | null, by: string | null, now: number): boolean {
  if (by && by === w.mainAgentId) { delete o.unheard; return false; }
  if (before && before.status === o.status && before.evidence === o.evidence && (before.ask ?? "") === (o.ask ?? "")) return !!o.unheard;
  const at = new Date(now).toISOString();
  const wakes = !!by && by !== o.createdBy && o.status === "done";
  o.unheard = { at, by, ...(wakes ? { wakeAt: o.unheard?.wakeAt ?? at } : {}) };
  return true;
}

/** The workspace's updates its main agent hasn't heard: finished work first, longest unheard first, then the newest. */
export function unheardUpdates(w: Pick<Workspace, "obligations" | "taskAgents">): TaskUpdate[] {
  return w.obligations.flatMap(o => o.unheard && !o.movedTo ? [{ o, report: { ...o.unheard, /* 2.12.0-beta.0 and older marked waiting work too */ wakeAt: o.status === "done" ? o.unheard.wakeAt : undefined } }] : [])
    .sort((a, b) => Number(!!b.report.wakeAt) - Number(!!a.report.wakeAt) || (a.report.wakeAt ?? "").localeCompare(b.report.wakeAt ?? "") || b.report.at.localeCompare(a.report.at))
    .map(({ o, report }) => ({
      key: updateKey({ id: o.id, unheard: report }),
      line: taskUpdateLine({ id: id8(o.id), title: o.title, state: o.status, by: report.by ? w.taskAgents?.[report.by]?.title ?? null : null, evidence: o.evidence }),
      ...(report.wakeAt ? { wakeAt: report.wakeAt } : {}),
    }));
}

/** Drops the marks of updates the main agent heard. A newer update of the same task has another key and stays. */
export function clearHeard(w: Pick<Workspace, "obligations">, heard: ReadonlySet<string>): number {
  let n = 0;
  for (const o of w.obligations) if (o.unheard && heard.has(updateKey({ id: o.id, unheard: o.unheard }))) { delete o.unheard; n++; }
  return n;
}

/**
 * When an idle main agent gets its one message: UPDATE_IDLE_MS after the first unheard update that finished a
 * task, or after it last heard any (`heardAt`), so an update right after a turn waits its own ten minutes. Null: never.
 */
export function idleDueAt(updates: readonly TaskUpdate[], heardAt: number | null): number | null {
  const first = Math.min(...updates.flatMap(u => u.wakeAt ? [Date.parse(u.wakeAt)] : []));
  return Number.isFinite(first) ? Math.max(first, heardAt ?? 0) + UPDATE_IDLE_MS : null;
}
