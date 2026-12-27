import type { ListObligation as Obligation, ListWorkspace as Workspace } from "./list";
import { recordedSettled } from "./finished";
import { prReference } from "./pr-status";
import { clockLabel, triggerWaits } from "./task-trigger";
import { waitsForText } from "./task-movers";

/**
 * Parked names its wake (parked-names-its-wake, docs/coordination.md "Parked work names its wake").
 *
 * A waiting task is parked only while it names what wakes it: a trigger that can still fire (a time, or its PRs reaching
 * merge or deploy), an outside wait (`waitsFor`), an open PR it waits for, or an open question; on its row a re-check
 * date still ahead also names a day. A waiting task with none
 * of those has nothing that will ever move it: it is a gap in its backing, not a wait, and the main agent's list
 * of tasks nothing moves (shared/task-nudges.ts) names it. Before this a merge trigger with no PRs, or a `now` trigger already sent,
 * read "Check-back set" forever and kept such a task looking moved.
 *
 * A deferred question comes back: an answer that only says "later" ("not now", "later tomorrow") is no answer; the
 * question keeps its place, leaves Needs you until the time it names (tomorrow 09:00 when it names none) and then
 * returns, once, by itself (`Question.later`).
 *
 * The "Parked work names its wake" switch (`enable_parked_wakes`) turns all of it off; everything reads as before.
 */

export type Wake = { kind: "time" | "pr" | "outside" | "question"; text: string };

const openPr = (w: Pick<Workspace, "prs">, key: string) => {
  const p = w.prs.find(p => p.key === key);
  return !!p && !recordedSettled(p) && p.snapshot?.state !== "MERGED" && p.snapshot?.state !== "CLOSED";
};

/** What a waiting task waits for, in the row's words; null when it names nothing. */
export function namedWake(o: Obligation, w: Pick<Workspace, "prs" | "questions" | "repo">, now: number, opts: { recheck?: boolean } = {}): Wake | null {
  const q = (w.questions ?? []).find(q => q.taskId === o.id && !q.answer && !q.closed);
  if (q) return { kind: "question", text: `Waits on you (${q.id})` };
  if (triggerWaits(o, w, now)) {
    const t = o.trigger!;
    if (t.event === "at") return { kind: "time", text: `Waits until ${clockLabel(t.at!, now)}` };
    const p = w.prs.find(p => p.key === o.afterPrs.find(k => openPr(w, k)) || p.key === o.afterPrs[0]);
    return { kind: "pr", text: `Waits for ${p ? `PR ${prReference(p, w.repo)}` : "its PRs"} to ${t.event === "deploy" ? "deploy" : "merge"}` };
  }
  if (o.waitsFor) return { kind: "outside", text: `Waits for ${waitsForText(o.waitsFor.url)}` };
  // A re-check date still ahead (recheckAt; update_obligation stores 3 days by default) names a day for the row: it comes
  // due to the owner then (due-by-fact, a-waiting-task-names-its-blocker) and holds the stopped-task list once
  // (a-recheck-holds-a-nudge-once). It wakes nobody, so update_obligation's note leaves it out (`recheck: false`).
  if (opts.recheck !== false && o.recheckAt && Date.parse(o.recheckAt) > now) return { kind: "time", text: `Re-check ${o.recheckAt.slice(0, 10)}` };
  const key = o.afterPrs.find(k => openPr(w, k));
  if (key) { const p = w.prs.find(p => p.key === key)!; return { kind: "pr", text: `Waits for PR ${prReference(p, w.repo)}` }; }
  return null;
}

/** The waiting row's words for a task that names nothing, ahead of its idle agent: never "working", never a wait. */
export const NOTHING_NAMED = "Waiting on nothing named";

