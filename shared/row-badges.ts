import { summary } from "./model";
import { finished, FINISHED_WORD } from "./finish";
import type { ListWorkspace } from "./list";
import { sendingOf, sinceWords } from "./sending";
import { sendDecision } from "./send-decision";
import { queuedWords } from "./view-r";
import { FYI_KEYS, rowHeadline } from "./headline";
import { runsNow } from "./questions";
import { flagFate, withoutQuietAsk, type InboxRow } from "./inbox";

/**
 * Follow-up's badges on Paseo's sidebar workspace rows (Paseo 0.17.1+, `addWorkspaceRowBadgeItem`). One item per
 * signal the developer would switch off on its own in the sidebar's Show menu; today that's Done, which replaced the
 * emerald "Done" workspace label the worker used to write (invariant row-badges-replace-sidebar-labels).
 */
export type RowBadgeTone = "muted" | "success" | "warning" | "danger" | "info";
export type RowBadge = { icon: string; label: string; tone: RowBadgeTone; accessibilityLabel: string };

/** The Show menu's id, title and icon for the Done badge. */
export const DONE_BADGE = { id: "done", title: "Follow-up: Finished", icon: "CircleCheck" } as const;

/**
 * Whether an agent of the workspace still asks the developer something, read as Home reads it: put off with Later it is
 * still open; news (a finished turn, a merge) is no ask, nor is a flag Home drops.
 */
const asks = (rows: readonly InboxRow[], id: string, now: number): boolean => rows.some(r => r.workspaceId === id && flagFate(r, now) !== "drop" && !FYI_KEYS.has(rowHeadline(withoutQuietAsk(r), now)?.key ?? "finished"));

/**
 * Done on the row when Home shows the workspace as Done (`summary` says "done": declared, nothing blocking, nothing
 * waiting on the developer) and no agent there has an ask open or a card's command running (`rows`, the inbox's), with
 * Home's icon and tone for that row. Null otherwise, and for workspaces Follow-up doesn't follow.
 */
export function doneBadge(w: ListWorkspace | undefined, now: number, rows: readonly InboxRow[] = []): RowBadge | null {
  if (!w || !w.enable_tracking || w.archived) return null;
  // finished-is-one-function: a declared Done or a finished workspace reads "Finished" (the id stays "done", so the
  // developer's Show-menu choice carries over).
  if (summary(w, now).status !== "done" && !finished(w).finished || asks(rows, w.id, now) || rows.some(r => r.workspaceId === w.id && runsNow(r.brief))) return null;
  return { icon: DONE_BADGE.icon, label: FINISHED_WORD, tone: "success", accessibilityLabel: DONE_BADGE.title };
}

/** The Show menu's id, title and icon for the Waiting badge (invariant 463). */
export const WAITING_BADGE = { id: "waiting", title: "Follow-up: Waiting", icon: "Clock" } as const;

/**
 * a-held-send-says-since-when (invariant 463): a message Follow-up queued to go out on its own that is past its settle
 * minute and still waits says so on the sidebar row: what and since when ("Restack waiting since 16:09"), why in its
 * accessibility label (the tooltip). Muted while it only waits for the main agent's own turn; amber for anything else
 * that holds it (the hourly pace, the turns at once, GitHub's answer, the last message). Null otherwise.
 */
export function waitingBadge(w: ListWorkspace | undefined, now: number, timeZone?: string): RowBadge | null {
  if (!w || !w.enable_tracking || w.archived) return null;
  const s = sendingOf(w, now);
  if (!s || s.state !== "queued" || !s.since) return null;
  const b = w.batches.find(b => b.id === s.batchId);
  if (!b) return null;
  const label = queuedWords(b.tasks.map(t => ({ kind: t.kind, sent: false })), sinceWords(s.since, now, timeZone)) ?? s.line;
  return { icon: WAITING_BADGE.icon, label, tone: sendDecision(w, now, { batch: b }).waitingOn === "agent" ? "muted" : "warning", accessibilityLabel: `Follow-up: ${label} · ${s.why}` };
}
