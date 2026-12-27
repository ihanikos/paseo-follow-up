import type { Alert, StillNeededAsk } from "./alerts";
import type { Obligation, Workspace } from "./model";
import { finishedPr, finishedTask, prState } from "./finished";
import { closable } from "./landed-closes";
import { isOpen, type Question } from "./questions";
import type { Brief } from "./brief";
import { quietAge, STILL_NEEDED_KEY, STILL_NEEDED_MAX, STILL_NEEDED_SOURCE, stillNeededDays, type StillNeededValues } from "./still-needed-setting";

/**
 * Old tasks ask "Still needed?" (docs/workspaces.md "Old tasks ask Still needed?"; invariants
 * `one-row-for-old-tasks` and `tasks-are-never-dropped-silently`).
 *
 * A follow-up task can wait weeks on purpose (after a deploy, tell someone), so Follow-up never drops one by itself.
 * But a task nobody touched for weeks usually outlived its reason and keeps its workspace from ever finishing. So:
 *
 * - A task is **quiet** when nothing changed on it for the setting's days (Settings → Agents → Ask about tasks
 *   nobody touched for, default 14): no agent write (`updatedAt`, which every status move goes through), no new ask
 *   (`blockedAt`), no trigger that went out (`trigger.sentAt`), no outside wait, link or audit line, and no Keep
 *   (`kept`). Deploy-armed tasks count: an armed trigger that never fired is no change. A task saved before 2.9 has no
 *   time at all and is quiet from the start.
 * - Every quiet open task, across every followed workspace, joins **one** Needs-you row on Home: "3 tasks: still
 *   needed?". Expanded, each task shows its title, its workspace and how long it has been quiet, with Keep (quiet
 *   again for another period) and Drop (waived with a note, the developer's or the agent's).
 * - No answer: the task stays as it is and the row stays. Nothing here finishes a task; only Drop does.
 * - Its x hides the row, never a task (the-still-needed-row-can-be-hidden): for two weeks, or for good (the setting's Never).
 * - Tasks that already close on their own are left alone: while Landed work closes itself writes (not its dry run), a
 *   task it may close (closable, every PR merged) is not asked about.
 *
 * Old asks join the same row (old-asks-join-still-needed, shared/outdated-closes.ts): the worker marks an open question
 * or an agent's card nobody answered for the same days `quiet`, which takes it out of Needs you, and the row asks about it,
 * whole and answerable, until it is answered, kept (back in Needs you) or dropped. An ask about a task in the row is
 * shown once, with that task.
 *
 * Pure: the worker (index.server.ts) adds the row to Home's alerts and runs Keep and Drop (server/obligations.ts).
 */

export { STILL_NEEDED_CHOICES, DEFAULT_STILL_NEEDED, stillNeededOf, stillNeededDays, STILL_NEEDED_KEY, STILL_NEEDED_SOURCE, STILL_NEEDED_MAX, isStillNeeded, quietAge, stillNeededValues, hideStillNeeded, type StillNeededAfter, type StillNeededValues } from "./still-needed-setting";
const DAY = 86_400_000;

export type StillNeededTask = {
  workspaceId: string; workspaceTitle: string; obligationId: string; revision: number;
  title: string; status: Obligation["status"];
  /** The last change on it (ISO), or null when it has none on record (saved before 2.9). */
  quietSince: string | null;
  /** Whole days quiet, for the row's age ("3 weeks"). */
  quietDays: number;
  /** The old ask about this task: it is answered here, and Keep and Drop take it along. */
  ask?: StillNeededAsk;
};

const time = (iso: string | null | undefined): number | null => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : null; };

/** The last time anything changed on a task, or null when nothing is on record. */
export function lastChange(o: Obligation): string | null {
  const times = [o.updatedAt, o.blockedAt, o.trigger?.sentAt, o.waitsFor?.at, o.kept?.at, ...(o.linked ?? []).map(l => l.at), ...(o.audit ?? []).map(a => a.at)]
    .map(t => ({ t, ms: time(t) })).filter((x): x is { t: string; ms: number } => x.ms !== null);
  if (!times.length) return null;
  return times.reduce((a, b) => (b.ms > a.ms ? b : a)).t;
}

/** Whether Landed work closes itself will close this task on its own (only while it writes): then it isn't asked. */
export function closesOnItsOwn(o: Obligation, w: Pick<Workspace, "prs">, landedLive: boolean): boolean {
  if (!landedLive || !closable(o)) return false;
  return o.afterPrs.every(k => { const p = w.prs.find(x => x.key === k); return !!p && finishedPr(p) && prState(p) === "MERGED"; });
}

/**
 * Every quiet open task, oldest first. Followed, unarchived workspaces only; finished tasks never. Reads only, never
 * changes a task (tasks-are-never-dropped-silently).
 */
export function quietTasks(workspaces: readonly Workspace[], opts: { days: number; now: number; landedLive: boolean }): StillNeededTask[] {
  const out: StillNeededTask[] = [];
  const limit = opts.days * DAY;
  for (const w of workspaces) {
    if (!w.enable_tracking || w.archived) continue;
    for (const o of w.obligations) {
      if (finishedTask(o) || closesOnItsOwn(o, w, opts.landedLive)) continue;
      const since = lastChange(o);
      const ms = since ? time(since)! : null;
      if (ms !== null && opts.now - ms < limit) continue;
      out.push({ workspaceId: w.id, workspaceTitle: w.title, obligationId: o.id, revision: o.revision, title: o.title, status: o.status,
        quietSince: since, quietDays: ms === null ? opts.days : Math.floor((opts.now - ms) / DAY) });
    }
  }
  return out.sort((a, b) => b.quietDays - a.quietDays || a.workspaceTitle.localeCompare(b.workspaceTitle) || a.title.localeCompare(b.title));
}

type QuietAsk = StillNeededAsk & { workspaceTitle: string; quietDays: number; taskId: string | null };
/** An ask in the row, with what sorts and counts it. */
export type RowAsk = Omit<QuietAsk, "taskId">;
/** The marked asks, oldest first. `cards`: the closed agents' cards Needs you leaves to the row (withoutQuietAsk). */
export function quietAsks(workspaces: readonly Workspace[], cards: readonly { agentId: string; title: string; brief: Brief }[], now: number): QuietAsk[] {
  const says = (workspaceTitle: string, at: string, known: { why?: string }) => {
    const quietDays = Math.max(0, Math.floor((now - (time(at) ?? now)) / DAY));
    return { workspaceTitle, quietDays, where: `${workspaceTitle} · asked ${quietAge(quietDays)} ago${known.why ? `\n${known.why}` : ""}` };
  };
  return [
    ...workspaces.flatMap(w => !w.enable_tracking || w.archived ? [] : w.questions.flatMap(q => q.quiet && isOpen(q)
      ? [{ id: `${w.id}/${q.id}`, workspaceId: w.id, agentId: q.askedBy ?? w.mainAgentId ?? null, questionId: q.id, title: q.title, ...says(w.title, q.askedAt, q.quiet), taskId: q.taskId ?? null }] : [])),
    // A card made of questions is in the row as those.
    ...cards.flatMap(({ agentId, title, brief: b }) => b.quiet && b.state === "open" && !b.questionIds.length
      ? [{ id: `card:${agentId}/${b.id}`, workspaceId: b.workspaceId, agentId, questionId: null, title: b.ask, ...says(title, b.askedAt ?? b.at, b.quiet), taskId: null }] : []),
  ].sort((a, b) => b.quietDays - a.quietDays || a.workspaceTitle.localeCompare(b.workspaceTitle) || a.title.localeCompare(b.title));
}
/** All an ask says, for `still_needed`: the Assistant goes through the list with the developer without opening each. */
export function askSays(a: Pick<StillNeededAsk, "id" | "workspaceId" | "agentId" | "questionId">, workspaces: readonly Workspace[], cards: readonly { agentId: string; brief: Brief }[]): string {
  const option = (o: { letter: string; label: string; consequence?: string | null }) => `${o.letter}. ${o.label}${o.consequence ? ` (${o.consequence})` : ""}`;
  const q = a.questionId ? workspaces.find(w => w.id === a.workspaceId)?.questions.find(x => x.id === a.questionId) : null, b = q ? null : cards.find(c => a.id === `card:${c.agentId}/${c.brief.id}`)?.brief;
  return (q ? [q.question, q.background, ...q.options.map(option), q.command, q.text] : b ? [b.ask, b.context, ...b.decisions.flatMap(d => [d.question, ...d.options.map(option)]), b.command, b.text] : []).filter(Boolean).join("\n");
}
/**
 * One row for both: an ask about a listed task goes with the task. While asks move (`live`), a task whose own question
 * still stands in Needs you (its agent is there, or it is marked important) isn't asked about twice.
 */
export function joinAsks(tasks: readonly StillNeededTask[], asks: readonly QuietAsk[], workspaces: readonly Workspace[], live: boolean): { tasks: StillNeededTask[]; asks: RowAsk[] } {
  const own = (q: Question, t: StillNeededTask) => q.taskId === t.obligationId && q.taskRevision != null && isOpen(q) && !q.quiet;
  const listed = live ? tasks.filter(t => !workspaces.find(w => w.id === t.workspaceId)?.questions.some(q => own(q, t))) : tasks;
  const taken = new Set<string>();
  const joined = listed.map(t => {
    const found = asks.find(a => a.taskId === t.obligationId && a.workspaceId === t.workspaceId); if (!found) return t;
    taken.add(found.id); const { taskId: _task, ...ask } = found; return { ...t, ask };
  });
  return { tasks: joined, asks: asks.filter(a => !taken.has(a.id)).map(({ taskId: _task, ...a }) => a) };
}

/** "3 tasks: still needed?", "5 asks: still needed?", "5 asks and 3 tasks: still needed?". */
export const stillNeededTitle = (tasks: number, asks = 0) =>
  `${[[asks, "ask"], [tasks, "task"]].filter(([n], i) => n || (i && !asks)).map(([n, word]) => `${n} ${word}${n === 1 ? "" : "s"}`).join(" and ")}: still needed?`;

/**
 * The one Needs-you row (one-row-for-old-tasks), or null with no quiet task. It carries the tasks (at most
 * STILL_NEEDED_MAX) for its expand; it never expires while the tasks stay quiet (the worker builds it on every read).
 */
export function stillNeededAlert(tasks: readonly StillNeededTask[], opts: { days: number; now: number }, asks: readonly RowAsk[] = []): Alert | null {
  const all = [...asks, ...tasks];
  if (!all.length) return null;
  const oldest = all.reduce((a, b) => (b.quietDays > a.quietDays ? b : a));
  const sinceMs = "quietSince" in oldest && oldest.quietSince ? Date.parse(oldest.quietSince) + opts.days * DAY : opts.now - Math.max(0, oldest.quietDays - opts.days) * DAY;
  const where = new Set(all.map(t => t.workspaceId)).size;
  return {
    source: STILL_NEEDED_SOURCE, key: STILL_NEEDED_KEY, workspaceId: null, agentId: null,
    title: stillNeededTitle(tasks.length, asks.length),
    detail: `No change for ${opts.days}+ days${where > 1 ? ` in ${where} workspaces` : ""}. ${asks.length ? "Answer, keep" : "Keep"} or drop each; nothing goes without your answer.`,
    severity: "warning", action: null,
    since: new Date(Math.min(sinceMs, opts.now)).toISOString(), expiresAt: new Date(opts.now + DAY).toISOString(), failed: null,
    tasks: tasks.slice(0, STILL_NEEDED_MAX).map(t => ({ workspaceId: t.workspaceId, workspaceTitle: t.workspaceTitle, obligationId: t.obligationId, revision: t.revision, title: t.title, quietDays: t.quietDays, ...(t.ask ? { ask: t.ask } : {}) })),
    ...(asks.length ? { asks: asks.slice(0, STILL_NEEDED_MAX) } : {}),
  };
}

/** The evidence a Drop keeps (the task's reason in Activity): the note, or the default words. */
export const dropEvidence = (note: string | undefined, days: number | null) =>
  note?.trim() ? `Dropped (still needed? no): ${note.trim()}` : days === null ? "Dropped: not needed any more." : `Dropped: not needed any more (no change for ${days}+ days).`;

export type StillNeededRead = { workspaces: readonly Workspace[]; landedLive: boolean; /** The closed agents' cards marked old, and whether old asks move (not their dry run). */ cards?: Parameters<typeof quietAsks>[1]; asksLive?: boolean };
/**
 * The row's list for a setting: with "never" (days null) nothing is read and the list is empty, so there is no row and
 * tasks are left alone as before the setting; otherwise `load` reads once, `quietTasks` picks the quiet tasks and
 * `quietAsks` the asks marked old. The worker's row, `still_needed` and Keep/Drop's count all read through this.
 */
export async function stillNeededList(days: number | null, now: number, load: () => Promise<StillNeededRead>): Promise<{ days: number | null; tasks: StillNeededTask[]; asks: RowAsk[] }> {
  if (days === null) return { days, tasks: [], asks: [] };
  const { workspaces, landedLive, cards = [], asksLive = false } = await load();
  return { days, ...joinAsks(quietTasks(workspaces, { days, now, landedLive }), quietAsks(workspaces, cards, now), workspaces, asksLive) };
}

/** Home's row for the setting, or null: hidden (its x) or off (Never) reads no task; new quiet tasks never end a hide early. */
export async function stillNeededRow(values: StillNeededValues, now: number, load: () => Promise<StillNeededRead>): Promise<Alert | null> {
  if (values.still_needed_hidden_until) return null;
  const { days, tasks, asks } = await stillNeededList(stillNeededDays(values.still_needed_after), now, load);
  return days === null ? null : stillNeededAlert(tasks, { days, now }, asks);
}
