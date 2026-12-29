import { z } from "zod";
import type { ListObligation, ListWorkspace } from "./list";
import type { Workspace } from "./model";
import { lazySchema } from "./lazy-schema";
import { movable, taskBacking, type MoverAgent } from "./task-movers";

/**
 * Since when nothing moves each task, on Follow-up's own clock (Paseo rewrites `updatedAt` in bulk). The one reader is the
 * main agent's list of tasks nothing moves (shared/task-nudges.ts). It tells nobody anything itself: a message to a
 * stopped task's agent was planned from it until 2.12 and dropped (docs/coordination.md "Why a stopped task wakes nobody").
 */
export type Stop = {
  stoppedAt: string;
  /**
   * a-recheck-holds-a-nudge-once: the first future re-check date a waiting task carried during this stop. It holds the
   * nothing-moving line until then, once: a later re-check write never moves it.
   */
  recheckHold?: string;
};
/** By `<workspaceId>:<taskId>`; only tasks nothing moves right now. */
export type StopBook = { version: 1; tasks: Record<string, Stop> };
/** Reads the wakes' book too: its other fields are left out, and a record that says its task moved again is no stop. */
const stopBookSchema = lazySchema(() => z.object({
  version: z.literal(1),
  tasks: z.record(z.string(), z.object({ stoppedAt: z.string(), recheckHold: z.string().optional(), movedAt: z.string().optional() })),
}));
export function parseStopBook(raw: unknown): StopBook {
  const { tasks } = stopBookSchema.parse(raw);
  return { version: 1, tasks: Object.fromEntries(Object.entries(tasks).flatMap(([k, { movedAt, ...stop }]) => movedAt ? [] : [[k, stop]])) };
}
export const emptyStopBook = (): StopBook => ({ version: 1, tasks: {} });
export const stopKey = (workspaceId: string, taskId: string) => `${workspaceId}:${taskId}`;

/** One pass over every tracked workspace: a task nothing moves keeps its first stop time; one that moves, closed or left has none. */
export function stopClock(workspaces: readonly Workspace[], saved: StopBook, now: number): StopBook {
  const book = emptyStopBook();
  const at = new Date(now).toISOString();
  for (const w of workspaces) {
    if (!w.enable_tracking || w.archived || w.taskMovers === false || !w.taskAgents) continue;
    const agents = w.taskAgents as Readonly<Record<string, MoverAgent>>;
    for (const o of w.obligations) {
      if (!movable(o) || o.movedTo) continue;
      if (!taskBacking(o as unknown as ListObligation, w as unknown as Pick<ListWorkspace, "obligations" | "prs" | "questions" | "repo">, agents, now).stopped) continue;
      const key = stopKey(w.id, o.id);
      const stop: Stop = { ...(saved.tasks[key] ?? { stoppedAt: at }) };
      if (stop.recheckHold === undefined && o.status === "waiting" && o.recheckAt && Date.parse(o.recheckAt) > now) stop.recheckHold = o.recheckAt;
      book.tasks[key] = stop;
    }
  }
  return book;
}
