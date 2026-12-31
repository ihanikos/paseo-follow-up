import { clipText } from "./clip-text";
import { finishedTask } from "./finished";
import type { Obligation, Workspace } from "./model";
import { followUpObligations } from "./follow-up";
import { plainWords } from "./words";

// a-new-task-is-checked-once. 2026-11-22 live audit: 3-4 true duplicate tasks, and 66 tasks renamed in place (21 three or
// more times). The only place a duplicate is checked is the write that would make it: update_obligation without an id,
// against this workspace's open tasks (p95 7, max 14 live). Token Jaccard on the first 60 characters of each title,
// microseconds each; no scans, no pairwise passes, no model. Renames keep the id, so they never reach this check.

/** Titles compare on their first 60 characters: what an agent names a task by. */
export const DUP_TITLE_CHARS = 60;
/** At or above this a title is close enough to ask "update that one instead?". */
export const DUP_SIMILARITY = 0.5;
/** At most this many candidates in the reply: about 20 tokens each. */
export const DUP_MAX = 3;

const open = (o: Obligation) => !finishedTask(o);
/** Case, spacing and punctuation don't make a different task; a title with no words is compared as written. The whole title: the exact-title rule compares this. */
export const normTitle = (title: string) => plainWords(title) || title.trim();
/** The similarity score reads only the first 60 characters, what an agent names a task by. */
const tokens = (title: string) => new Set(normTitle(title.slice(0, DUP_TITLE_CHARS)).split(" ").filter(Boolean)); // blind-cut-ok: words compared for likeness, never shown

export function titleSimilarity(a: string, b: string): number {
  const x = tokens(a), y = tokens(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const t of x) if (y.has(t)) both++;
  return both / (x.size + y.size - both);
}

/** The open task this caller already made with this title: a repeat of the same write, so it updates that task. */
export function sameTask(w: Workspace, title: string, caller: string | undefined): Obligation | undefined {
  if (!caller) return undefined;
  const t = normTitle(title);
  return followUpObligations(w).find(o => open(o) && o.createdBy === caller && normTitle(o.title) === t);
}

/** Open tasks whose title is close to this one, closest first, at most DUP_MAX. */
export function similarOpen(w: Workspace, title: string): { o: Obligation; score: number }[] {
  return followUpObligations(w).filter(open).map(o => ({ o, score: titleSimilarity(title, o.title) }))
    .filter(c => c.score >= DUP_SIMILARITY).sort((a, b) => b.score - a.score).slice(0, DUP_MAX);
}

/**
 * A refusal that names this workspace's tasks by id (an ambiguous or unknown id, a similar open task): those lines are
 * the fix, so no example call is added to it (errors-teach-with-an-example; index.server.ts's obligation handler).
 */
export function tasksListed(message: string): Error & { listsTasks: true } { return Object.assign(new Error(message), { listsTasks: true as const }); }
export const listsTasks = (error: unknown) => !!(error as { listsTasks?: boolean } | null)?.listsTasks;
/** The refusal: one line per candidate, each with the id to update by; the first says what to do. */
export function similarLines(candidates: { o: Obligation }[]): string {
  return candidates.map((c, i) => `Similar open task: ${c.o.id} "${clipText(c.o.title, DUP_TITLE_CHARS)}" (${c.o.status}).${i === 0 ? " Update it by id, or pass new=true for a separate task." : ""}`).join("\n");
}

/** A prefix this long names a task when only one task's id starts with it (ids are UUIDs: 8 hex chars is their first group). */
export const TASK_ID_PREFIX_MIN = 8;
/** At most this many open tasks in an unknown-id reply. */
export const UNKNOWN_ID_MAX = 8;

/**
 * a-task-id-resolves-or-names-the-open-tasks. 2026-11-29 live audit: 8 update_obligation calls in an hour failed with
 * "Obligation does not exist" because the agent passed the id's first group ("dea0dd32"): a context-compaction summary had
 * shortened every task id, and the agent kept using what it remembered. A unique prefix of at least TASK_ID_PREFIX_MIN
 * characters is that task. Anything else is refused with the open tasks' full ids and titles, so the next call is right.
 */
export function resolveTask(w: Workspace, id: string): Obligation {
  const exact = w.obligations.find(o => o.id === id);
  if (exact) return exact;
  const key = id.trim().toLowerCase();
  const matches = key.length >= TASK_ID_PREFIX_MIN ? w.obligations.filter(o => o.id.toLowerCase().startsWith(key)) : [];
  if (matches.length === 1) return matches[0];
  const line = (o: Obligation) => `${o.id} "${clipText(o.title, DUP_TITLE_CHARS)}" (${o.status})`;
  if (matches.length > 1) throw tasksListed(`Task id ${id} matches ${matches.length} tasks; pass the full id:\n${matches.slice(0, UNKNOWN_ID_MAX).map(line).join("\n")}`);
  const openTasks = followUpObligations(w).filter(open);
  if (!openTasks.length) throw new Error(`No task ${id} in this workspace, and it has no open tasks. update_obligation without an id adds one.`);
  const more = openTasks.length > UNKNOWN_ID_MAX ? `\n…and ${openTasks.length - UNKNOWN_ID_MAX} more (workspace_status lists them all).` : "";
  throw tasksListed(`No task ${id} in this workspace. Its open tasks (pass one by its full id; update_obligation without an id adds a new task):\n${openTasks.slice(0, UNKNOWN_ID_MAX).map(line).join("\n")}${more}`);
}
