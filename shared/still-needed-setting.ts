/**
 * The Still needed? row's plain pieces (one-row-for-old-tasks): the setting's choices, the row's key and its words.
 * No imports, so the questions document and the client read them without pulling in the task rules
 * (shared/still-needed.ts, which re-exports them).
 */
/** "never" turns the row off: no row, no task read, tasks left alone (a surface switchable off like any other). */
export const STILL_NEEDED_CHOICES = ["7d", "14d", "30d", "60d", "never"] as const;
export type StillNeededAfter = (typeof STILL_NEEDED_CHOICES)[number];
export const DEFAULT_STILL_NEEDED: StillNeededAfter = "14d";
export const stillNeededOf = (v: unknown): StillNeededAfter => (STILL_NEEDED_CHOICES as readonly string[]).includes(v as string) ? v as StillNeededAfter : DEFAULT_STILL_NEEDED;
/** The setting's days, or null when it is "never" (the row is off). */
export const stillNeededDays = (v: StillNeededAfter): number | null => (v === "never" ? null : Number(v.slice(0, -1)));

/**
 * The row's x (the-still-needed-row-can-be-hidden): hidden for two weeks (`still_needed_hidden_until` beside the setting, in the
 * same document, so it holds on every device), or never asked again (the setting's own Never). Tasks are untouched.
 */
export const STILL_NEEDED_HIDE_DAYS = 14;
export const STILL_NEEDED_HIDES = ["2w", "never", "show"] as const;
export type StillNeededHide = (typeof STILL_NEEDED_HIDES)[number];
export type StillNeededValues = { still_needed_after: StillNeededAfter; still_needed_hidden_until: string | null };
/** The setting's two values out of the saved document; a hide that ended (or isn't a time) reads as null. */
export function stillNeededValues(v: Record<string, unknown> | null | undefined, now: number): StillNeededValues {
  const until = v?.still_needed_hidden_until;
  return { still_needed_after: stillNeededOf(v?.still_needed_after), still_needed_hidden_until: typeof until === "string" && Date.parse(until) > now ? until : null };
}
/** What a press makes of them. `show` is the way back (Undo, Settings' Show now); `after` is the setting it had before Never. */
export function hideStillNeeded(v: StillNeededValues, hide: StillNeededHide, now: number, after?: StillNeededAfter): StillNeededValues {
  if (hide === "2w") return { ...v, still_needed_hidden_until: new Date(now + STILL_NEEDED_HIDE_DAYS * 86_400_000).toISOString() };
  if (hide === "never") return { still_needed_after: "never", still_needed_hidden_until: null };
  return { still_needed_after: after ?? (v.still_needed_after === "never" ? DEFAULT_STILL_NEEDED : v.still_needed_after), still_needed_hidden_until: null };
}

/** The Home-level row's alert key (source `follow-up`). One row, whatever the number of tasks. */
export const STILL_NEEDED_KEY = "still-needed";
export const STILL_NEEDED_SOURCE = "follow-up";
/** The most tasks the row carries; the rest are counted in its title and come up as those are answered. */
export const STILL_NEEDED_MAX = 50;
/** Whether an alert is the Still needed? row. */
export const isStillNeeded = (a: { source: string; key: string }) => a.source === STILL_NEEDED_SOURCE && a.key === STILL_NEEDED_KEY;

/** "2 weeks", "16 days", "1 month": how long a task has been quiet, in the row's words. */
export function quietAge(days: number): string {
  if (days >= 60) return `${Math.floor(days / 30)} months`;
  if (days >= 30) return "1 month";
  if (days >= 14 && days % 7 === 0) return `${days / 7} weeks`;
  return `${days} ${days === 1 ? "day" : "days"}`;
}

