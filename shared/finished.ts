import { answerStatus, type Question } from "./questions";

/**
 * History lifecycle, shared by wire bounds and their readers. A closed record is terminal even when an old
 * task still points at it. A delivered answer kept as a live task's context remains available until that task ends.
 * A merged or closed PR is finished: the same rule as `settled` (`closed-prs-are-settled`); a merged PR's deploy check
 * is the completion gate's, never history's. Whether it is merged or closed is `prState`, the one reading.
 */
export type PrState = "OPEN" | "MERGED" | "CLOSED";
type StatePr = { snapshot?: { state: string; complete?: boolean } | null; recordedState?: PrState | null };
/**
 * A PR's state, for every host kind (`a-pr-reads-one-state`, invariant 442): a complete read of the PR (GitHub's or
 * GitLab's snapshot) always wins; without one (a host Follow-up can't read, a read that never completed) the state the
 * agent recorded with register_pr `state`; else whatever a partial read saw; null when nothing is known.
 */
export const prState = (p: StatePr): string | null => p.snapshot?.complete ? p.snapshot.state : p.recordedState ?? p.snapshot?.state ?? null;
export const finishedPr = (p: StatePr): boolean => { const s = prState(p); return s === "MERGED" || s === "CLOSED"; };
/** Settled on the agent's word alone: merged or closed as recorded, with no complete read of the PR to say otherwise. */
export const recordedSettled = (p: StatePr): boolean => !p.snapshot?.complete && (p.recordedState === "MERGED" || p.recordedState === "CLOSED");
/** Done, waived, or moved with its workspace to another host (`movedTo`): live there, finished here. */
export const finishedTask = (o: { status: string; movedTo?: unknown }): boolean => o.status === "done" || o.status === "waived" || !!o.movedTo;
/** What a task's PRs have to reach, as update_obligation takes it (`dependencyStage`); absent means deployed. */
export const taskStage = (o: { dependencyStage?: "merged" | "deployed"; untilReleased?: boolean }): "merged" | "deployed" | "released" => o.untilReleased ? "released" : o.dependencyStage ?? "deployed";
/**
 * Why a message about a task must not go out any more (`a-task-message-rechecks-its-task`, invariant 349), or null
 * while the task is open. Every queued message that asks an agent to work a task (a repair's tasks, a scheduled
 * task) reads this right before it is sent, after its last wait, so a task marked Not needed, done or moved meanwhile
 * never reaches the agent.
 */
export const CLOSED_TASK = {
  gone: "The task was removed before it went out.",
  notNeeded: "The developer marked the task not needed before it went out.",
  notNeededByAgent: "An agent marked the task not needed before it went out.",
  waived: "The task was waived before it went out.",
  done: "The task was done before it went out.",
  moved: "The task moved to another host before it went out.",
} as const;
export function closedTaskReason(w: { obligations: readonly { id: string; status: string; movedTo?: unknown; waivedBy?: string }[] }, taskId: string): string | null {
  const o = w.obligations.find(x => x.id === taskId);
  if (!o) return CLOSED_TASK.gone;
  if (o.movedTo) return CLOSED_TASK.moved;
  if (o.status === "waived") return o.waivedBy === "developer" ? CLOSED_TASK.notNeeded : o.waivedBy?.startsWith("agent:") ? CLOSED_TASK.notNeededByAgent : CLOSED_TASK.waived;
  if (o.status === "done") return CLOSED_TASK.done;
  return null;
}
export function finishedQuestion(q: Pick<Question, "id" | "answer" | "closed">, covers: ReadonlySet<string> = new Set()): boolean {
  if (q.closed) return true;
  if (covers.has(q.id)) return false;
  return !!answerStatus(q)?.delivered || q.answer?.delivery.state === "signed-off";
}
/** Cancelled-before-send and superseded batches need no settlement timestamp to be terminal. */
export const finishedBatch = (b: { settledAt: string | null; state: string; movedOn?: unknown }): boolean =>
  !!b.movedOn || b.state === "completed" || b.state === "cancelled" || b.state === "blocked" && !!b.settledAt;
export const finishedPrAction = (a: { state: string }): boolean => a.state !== "sending";
/** An agent that is archived or closed is history: a count, never a row (a report's local view, invariant 154). */
export const finishedAgent = (a: { status: string; archived?: boolean | null }): boolean => !!a.archived || a.status === "closed";
/** A linked item whose own status says it ended (a Linear issue done or cancelled): settled in the view's lists (invariant 271). */
export const finishedLink = (i: { statusTone?: string | null }): boolean => i.statusTone === "done" || i.statusTone === "cancelled";
