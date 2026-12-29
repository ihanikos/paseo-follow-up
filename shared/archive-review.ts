import { z } from "zod";
import { lazySchema } from "./lazy-schema";
import { WEEKDAYS, zoned, type Weekday } from "./workweek";

/**
 * The weekly archive review (docs/workspaces.md "The weekly archive review"; invariants `review-archives-only-picks`,
 * `review-rereads-before-archive`, `review-never-forces`, `review-ships-off`). Once a week, at the developer's day and
 * hour, a model job reads each finished workspace's chats, git and PRs and gives one verdict. Needs you gets one
 * card; the developer picks, and only that is archived.
 *
 * Pure: the clock, and which rows a pick may name; a verdict's rules and what counts as a change are in
 * shared/archive-verdicts.ts, apart so the app never carries them. The worker's side is server/archive-review.ts, what the reviewer reads is server/archive-review-digest.ts.
 */

/** Settings -> Agents -> Review finished workspaces. Absent in state.json is Off; nothing but the developer's choice writes it. */
export const archiveReviewSettingSchema = lazySchema(() => z.strictObject({ day: z.enum(WEEKDAYS), hour: z.number().int().min(0).max(23) }));
export type ArchiveReviewSetting = { day: Weekday; hour: number };
export const REVIEW_DAYS = WEEKDAYS;
/** What Weekly starts with in the settings screen, until the developer picks another. */
export const REVIEW_FIRST: ArchiveReviewSetting = { day: "Mon", hour: 9 };
const two = (n: number) => String(n).padStart(2, "0");
/** "Mon 09:00". */
export const reviewWhen = (s: ArchiveReviewSetting) => `${s.day} ${two(s.hour)}:00`;

/** At most this many workspaces a run; the rest wait for the next one. */
export const REVIEW_MAX = 40;

const DAY = 86_400_000;
const dayPlus = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
/** The Monday of a date's week: a run belongs to one calendar week, whatever day the setting moves to. */
export function weekOf(day: string): string { const d = new Date(`${day}T00:00:00Z`).getUTCDay(); return dayPlus(day, -((d + 6) % 7)); }
/** Now on the developer's clock, as a string that sorts: "2026-01-05T09:30". */
export function localStamp(now: number, timeZone: string): string { const z = zoned(now, timeZone); return `${z.day}T${two(z.hour)}:${two(z.minute)}`; }
/** The setting's newest time at or before now, on the developer's clock. */
export function lastSlot(s: ArchiveReviewSetting, now: number, timeZone: string): string {
  const at = zoned(now, timeZone);
  const back = (WEEKDAYS.indexOf(at.weekday) - WEEKDAYS.indexOf(s.day) + 7) % 7;
  const day = dayPlus(at.day, back === 0 && at.hour < s.hour ? -7 : -back);
  return `${day}T${two(s.hour)}:00`;
}
/**
 * The week a run is due for, or null. A missed hour (the host was down) is still due when it is back, once: the week it
 * ran for is kept. `armedAt` (when the setting was chosen) keeps a new setting from running a time already past.
 */
export function reviewDue(s: ArchiveReviewSetting | null | undefined, o: { now: number; timeZone: string; armedAt: string | null; lastWeek: string | null }): string | null {
  if (!s || !o.armedAt) return null;
  const slot = lastSlot(s, o.now, o.timeZone);
  if (slot <= o.armedAt) return null;
  const week = weekOf(slot.slice(0, 10));
  return o.lastWeek && week <= o.lastWeek ? null : week;
}

// ---------- verdicts ----------

export const VERDICTS = ["proven", "loose_ends", "cant_prove"] as const;
export type Verdict = (typeof VERDICTS)[number];
// ---------- the card ----------

/** open: waits for a pick; archiving: picked, on its way; archived; stayed: picked, and something kept it (`note`). */
export const ROW_STATES = ["open", "archiving", "archived", "stayed"] as const;
export const reviewRowSchema = lazySchema(() => z.object({
  workspaceId: z.string(), title: z.string(), verdict: z.enum(VERDICTS), line: z.string(),
  state: z.enum(ROW_STATES), note: z.string().nullable(), suggested: z.boolean().optional(),
  /** The workspace's main agent: what Open opens. */
  agentId: z.string().nullable(),
  /** Archiving leaves its folder in place. Absent: Paseo deletes it, or the worker can't tell. */
  folderStays: z.boolean().optional(),
}));
/** The row's title, with the review's date: "You replied" is kept by title, so the next review starts without it. */
export const reviewTitle = (view: { at: string }) => `Archive review of ${view.at.slice(0, 10)}`;
export type ReviewRow = z.infer<typeof reviewRowSchema>;
export const archiveReviewViewSchema = lazySchema(() => z.object({
  id: z.string(), state: z.enum(["running", "done", "failed"]), when: z.string().nullable(), /** When it ended; while it runs, when it started. */ at: z.string(),
  /** Workspaces this run reads, how many it has read, and how many wait for the next one. */
  count: z.number().int().nonnegative(), read: z.number().int().nonnegative(), later: z.number().int().nonnegative(),
  /** Why it failed; while it runs, why it waits. */
  reason: z.string().nullable(), rows: z.array(reviewRowSchema),
}));
export type ReviewView = z.infer<typeof archiveReviewViewSchema>;

/** The card's key among Home's alerts (source `follow-up`). */
export const REVIEW_KEY = "archive-review";
export const REVIEW_SOURCE = "follow-up";
export const isArchiveReview = (a: { source: string; key: string }) => a.source === REVIEW_SOURCE && a.key === REVIEW_KEY;
/** What `archive_review_act` takes. None records a pick. */
export const REVIEW_ACTIONS = ["archive", "keep", "close", "open", "start"] as const;
/** Whether the row still waits for the developer: a stayed row does too (its reason is on it). */
export const rowOpen = (r: Pick<ReviewRow, "state">) => r.state === "open" || r.state === "stayed";
/** Whether the review asks something: a run at work, or one with every row settled, counts in no Needs-you number. */
export const reviewAsks = (v: ReviewView) => v.state === "failed" || (v.state === "done" && v.rows.some(rowOpen));
/** Whether it is in Needs you at all: while it reads there is nothing to do yet, and once every row is settled nothing is left; a pick on its way stays in view. */
export const reviewShows = (v: ReviewView) => reviewAsks(v) || v.rows.some(r => r.state === "archiving");
/** The rows that still wait, by verdict: what the closed row says. */
export const reviewCounts = (rows: readonly ReviewRow[]) => Object.fromEntries(VERDICTS.map(v => [v, rows.filter(r => r.verdict === v && rowOpen(r)).length])) as Record<Verdict, number>;

/**
 * Whether a click may archive these rows (`review-archives-only-picks`): Proven rows together, one Can't prove row
 * alone, and one Loose ends row alone, only when the developer was asked again (`anyway`). Null is yes; otherwise why not.
 */
export function pickRefusal(rows: readonly { workspaceId: string; title: string; verdict: Verdict; state: ReviewRow["state"] }[], ids: readonly string[], anyway = false): string | null {
  if (!ids.length) return "Pick at least one workspace.";
  for (const id of ids) {
    const row = rows.find(r => r.workspaceId === id);
    if (!row) return "That workspace isn't in this review any more.";
    if (row.verdict === "loose_ends" && !anyway) return `${row.title} has loose ends, so its row asks once more before it is archived.`;
    if (row.verdict !== "proven" && ids.length > 1) return "A workspace the review couldn't prove is archived on its own, one at a time.";
  }
  return null;
}
