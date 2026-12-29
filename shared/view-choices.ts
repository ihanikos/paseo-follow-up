import { z } from "zod";
import { PERIODS as STATS_PERIODS } from "./pr-stats";
import { isSortKey } from "./pr-stats-page";
import { PERIODS as USAGE_PERIODS } from "./usage-stats";
import { lazySchema } from "./lazy-schema";

/**
 * The view choices the developer makes on Follow-up's pages (invariant 500, `view-choices-are-kept`): the Pull requests
 * page's repository, its List / Stats tab, its grouping and whether it hides Paseo's sidebar, the PR stats period and sort, and the period of Follow-up activity
 * (its usage). Saved per developer on the host, in Display `view_choices`, so they survive a reload, a plugin update
 * and another device, and an agent reads them with display_settings and sets them with set_display.
 *
 * Absent means the page's default. A link's own params (a repository, a period, a sort) apply to that visit only and
 * never write here. The stored values are plain strings so a value a later version stops knowing never invalidates the
 * Display document (invariant 7): every read goes through `viewChoice`, which drops what it doesn't know.
 */
export const VIEW_CHOICES = {
  /** The Pull requests page's repository, shared by its List and Stats (invariant 428). Absent: all repositories. */
  prs_repo: (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200 && v.includes("/"),
  /** The Pull requests page's tab when it opens without a link saying which (List, Stats or Issues). Absent: list. */
  prs_view: (v: unknown): v is "list" | "stats" | "issues" => v === "list" || v === "stats" || v === "issues",
  /** The Pull requests page's Group by stack: `stack` joins each stack's PRs inside their sections (shared/pr-stacks.ts, invariant 1101). Absent: the flat list. */
  prs_group: (v: unknown): v is "stack" => v === "stack",
  /** Paseo's own sidebar while the Pull requests page is open: `hidden` closes it and opens it again on leaving (client/paseo-sidebar.ts, wide web and desktop only), `shown` leaves it alone. Absent: hidden (since 2.12). */
  prs_sidebar: (v: unknown): v is "hidden" | "shown" => v === "hidden" || v === "shown",
  /** Files' All view picked (`all`), over the list or tree in Display `prs_files_view` (shared/file-tree.ts). Absent: that one. */
  prs_files: (v: unknown): v is "all" => v === "all",
  /** Files' All view in one column (`one`) where two sides fit. Absent: side by side when there is room (client/pr-files-all.tsx). */
  prs_diff: (v: unknown): v is "one" => v === "one",
  /** Files' All view over the whole page (`page`), the list aside. Absent: beside the list. */
  prs_files_width: (v: unknown): v is "page" => v === "page",
  /** PR stats' period. Absent: week. */
  stats_period: (v: unknown): v is string => typeof v === "string" && (STATS_PERIODS as readonly string[]).includes(v),
  /** PR stats' sort column. Absent: opened. */
  stats_sort: (v: unknown): v is string => isSortKey(v),
  /** Follow-up activity's (and its usage's) period. Absent: window. */
  usage_period: (v: unknown): v is string => typeof v === "string" && (USAGE_PERIODS as readonly string[]).includes(v),
  /** The weekly archive review left open, by its id (client/archive-review.tsx), so the next week's starts closed. Absent: closed. */
  archive_review_open: (v: unknown): v is string => typeof v === "string" && !!v && v.length <= 200,
  /** The agents tree's one-time offer to stand in for Paseo's subagents pill (client/agent-tree.tsx). Absent: not answered. */
  agents_pill_offer: (v: unknown): v is "dismissed" => v === "dismissed",
} as const;
export type ViewChoiceKey = keyof typeof VIEW_CHOICES;
export const VIEW_CHOICE_KEYS = /* @__PURE__ */ Object.keys(VIEW_CHOICES) as ViewChoiceKey[];
export type ViewChoices = Partial<Record<ViewChoiceKey, string>>;

/** The Display field's schema: lenient strings, read through `viewChoice`. */
export const viewChoicesSchema = lazySchema(() => z.object(Object.fromEntries(VIEW_CHOICE_KEYS.map(k => [k, z.string().max(200).optional()])) as Record<ViewChoiceKey, z.ZodOptional<z.ZodString>>));

/** One saved choice, or undefined when none is saved or the saved one isn't valid any more. */
export function viewChoice(values: { view_choices?: unknown } | null | undefined, key: ViewChoiceKey): string | undefined {
  const all = values?.view_choices;
  const v = all && typeof all === "object" ? (all as Record<string, unknown>)[key] : undefined;
  return VIEW_CHOICES[key](v) ? v as string : undefined;
}

/**
 * The saved choices with `patch` merged in: a null or empty value forgets that choice (back to the page's default).
 * Forgetting `prs_sidebar` saves its default by name, so a copy without it is never news of a change (`keepSidebarShown`).
 * Throws on a key or value no page knows, naming the key (set_display's refusal).
 */
export function mergeViewChoices(saved: unknown, patch: Record<string, unknown>): ViewChoices {
  const out: Record<string, string> = {};
  for (const k of VIEW_CHOICE_KEYS) { const v = viewChoice({ view_choices: saved }, k); if (v !== undefined) out[k] = v; }
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in VIEW_CHOICES)) throw new Error(`view_choices: unknown choice ${k}. It takes ${VIEW_CHOICE_KEYS.join(", ")}.`);
    if (v === null || v === undefined || v === "") { if (k === "prs_sidebar" && out[k]) out[k] = "hidden"; else delete out[k]; continue; }
    if (!VIEW_CHOICES[k as ViewChoiceKey](v)) throw new Error(`view_choices: ${k} can't be ${JSON.stringify(v)}.`);
    out[k] = v as string;
  }
  return out;
}

/**
 * Another host's choices as they are kept here, or null to take them as they came. 2.11 knows `prs_sidebar` only as
 * `hidden`: it keeps a `shown` it is given, and drops it with the next choice made there. So a copy without the choice
 * never undoes a `shown` saved here (invariant 1301).
 */
export function keepSidebarShown(here: unknown, incoming: unknown): Record<string, unknown> | null {
  if (viewChoice({ view_choices: here }, "prs_sidebar") !== "shown") return null;
  const theirs = incoming && typeof incoming === "object" ? incoming as Record<string, unknown> : {};
  return theirs.prs_sidebar ? null : { ...theirs, prs_sidebar: "shown" };
}

/**
 * What a page shows for one choice: the developer's pick on this visit (`picked`, boxed so picking "All repositories",
 * null, counts), else the link's value for this visit, else the saved one, else the default. Pure, so the hook and the
 * tests agree.
 */
export function shownChoice<T extends string | null>(key: ViewChoiceKey, parts: { link?: string | null; picked?: { value: T } | null; saved?: string; fallback: T }): T {
  if (parts.picked) return parts.picked.value;
  if (parts.link && VIEW_CHOICES[key](parts.link)) return parts.link as T;
  return (parts.saved as T | undefined) ?? parts.fallback;
}
