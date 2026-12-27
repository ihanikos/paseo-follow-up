import type { ListObligation, ListWorkspace } from "./list";
import type { Obligation, Workspace } from "./model";
import { COORDINATION, handedOff, queuedToMerge, shortTitle } from "./coordination";
import { movable, taskBacking, taskAgentIds, type MoverAgent } from "./task-movers";
import { stopKey, type StopBook } from "./stop-clock";
import { checksState } from "./pr-status";
import { fullRefOf } from "./forge";
import type { NothingMovingEntry } from "./turn-checks.mjs";

/**
 * One nudge list (docs/coordination.md "One list of tasks nothing moves"; invariants a-nudge-checks-the-leaf-first,
 * a-recheck-holds-a-nudge-once). It replaces the "Hand-off quiet" due line (quiet-hand-offs-are-said-at-the-source, a-parked-hand-off-waits-for-its-wake), which went out in
 * every sync_workspace and needs_you reply, checked only the owner and was re-armed by any write: on 2026-12-16 it fired
 * dozens of times a day, nearly all false, and agents answered it with re-check paperwork.
 *
 * A handed-off task is on the main agent's list only when nothing backs it, checked at the leaf first:
 *  - no agent at work at any depth below its owner or linked agents, no PR checks running or merge queue, no open
 *    question, no check-back, no Session Guard hold, no outside wait (taskBacking, shared/task-movers.ts);
 *  - no live check watch (wait_for_checks) by one of those agents or on one of its PRs;
 *  - its open PRs had an event (merged, closed, failing checks, a conflict, or green with nobody at work on it);
 *    while every one of them is still running, unread or queued to merge, the PR is the wait;
 *  - a waiting task's first re-check date in this stop has passed (the hold is once: book `recheckHold`);
 *  - Follow-up's own stop clock (shared/stop-clock.ts `stoppedAt`) is `quietMinutes` old.
 * The key is the task and the moment nothing started moving it, so neither a write nor another idle turn re-arms it.
 * The Stop hook says the list at most once an hour (shared/turn-checks.mjs pickNothingMoving); workspace_status
 * shows it as `nothingMoving`. Pure; the worker (server/stop-clock.ts) builds it after each pass.
 */

export type ListWatch = { agentId: string; prKey: string; until: string };
export type NothingMovingContext = {
  book: StopBook;
  /** Open check watches (server/check-watches.ts). */
  watches: readonly ListWatch[];
  quietMinutes?: number;
};
export type { NothingMovingEntry };

const id8 = (id: string) => id.slice(0, 8);
const hhmm = (iso: string) => `${iso.slice(11, 16)} UTC`;
const name = (a: MoverAgent | undefined) => a?.title?.trim() || "its agent";
const stateWord = (a: MoverAgent) => a.state === "closed" ? "is closed" : a.state === "archived" ? "is archived" : a.jobEnded ? "is idle and its job ended" : "is idle";

type Pr = Workspace["prs"][number];
/** A PR event that ends the PR's wait: merged, closed, failing checks, a conflict, or green with nobody on it. Null: still the wait. */
export function prEvent(p: Pr | undefined): { news: boolean; text: string } | null {
  if (!p) return null;
  const ref = fullRefOf(p.repo, p.number);
  const s = p.snapshot;
  const state = s?.state ?? p.recordedState;
  if (state === "MERGED") return { news: true, text: `PR ${ref} merged` };
  if (state === "CLOSED") return { news: true, text: `PR ${ref} closed` };
  if (!s?.complete) return null;
  if (s.conflict) return { news: true, text: `PR ${ref} has a merge conflict` };
  const checks = checksState(s);
  if (checks === "failed") return { news: true, text: `PR ${ref} has failing checks` };
  // Queued to merge (a merge queue, or merge when ready on): the queue is the wait, not an idle owner.
  if (queuedToMerge(p)) return null;
  if (checks === "passed") return { news: false, text: `PR ${ref} is green and nobody is on it` };
  return null;
}

/** The main agent's list for one workspace: one entry per handed-off task nothing moves, with its evidence. */
export function nothingMovingList(w: Workspace, ctx: NothingMovingContext, now: number): NothingMovingEntry[] {
  if (!w.enable_tracking || w.archived || w.taskMovers === false || !w.taskAgents) return [];
  const agents = w.taskAgents as Readonly<Record<string, MoverAgent>>;
  const quietMs = (ctx.quietMinutes ?? COORDINATION.handoffQuietMinutes) * 60_000;
  const out: NothingMovingEntry[] = [];
  for (const o of w.obligations) {
    if (!movable(o) || o.movedTo || !handedOff(w, o)) continue;
    const rec = ctx.book.tasks[stopKey(w.id, o.id)];
    // No stop clock yet (the pass hasn't seen it stop): no line, never a guess.
    if (!rec) continue;
    const b = taskBacking(o as unknown as ListObligation, w as unknown as Pick<ListWorkspace, "obligations" | "prs" | "questions" | "repo">, agents, now);
    if (!b.stopped) continue;
    if (watched(o, w, agents, ctx.watches, now)) continue;
    const events = o.afterPrs.map(k => prEvent(w.prs.find(p => p.key === k)));
    if (o.afterPrs.length && events.every(e => e === null)) continue;
    const news = events.some(e => e?.news);
    if (!news && rec.recheckHold && Date.parse(rec.recheckHold) > now) continue;
    if (now - Date.parse(rec.stoppedAt) < quietMs) continue;
    const who = b.stopped.agentId ? agents[b.stopped.agentId] : undefined;
    const evidence = [`nothing has moved it since ${hhmm(rec.stoppedAt)}`, who ? `${name(who)} ${stateWord(who)}` : "no agent on it", ...events.filter(e => e !== null).map(e => e!.text)];
    out.push({ id: o.id, key: `${o.id}@${rec.stoppedAt}`, line: `${id8(o.id)} "${shortTitle(o.title)}": ${evidence.join("; ")}.` });
  }
  return out;
}

/** A live check watch by an agent that may move the task, or on one of its PRs. */
function watched(o: Obligation, w: Workspace, agents: Readonly<Record<string, MoverAgent>>, watches: readonly ListWatch[], now: number): boolean {
  const live = watches.filter(x => Date.parse(x.until) > now);
  if (!live.length) return false;
  const prs = new Set(o.afterPrs.map(k => k.toLowerCase()));
  if (live.some(x => prs.has(x.prKey.toLowerCase()))) return true;
  const ids = new Set(taskAgentIds(o as unknown as ListObligation, w as unknown as Pick<ListWorkspace, "obligations">, agents));
  return live.some(x => ids.has(x.agentId));
}
