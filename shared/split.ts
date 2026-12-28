/** Pure geometry for ResizableSplit (client/split.tsx), kept here so tests run without React Native. */

/**
 * every-divider-is-saved: every draggable divider in Follow-up, as the Display field its share is saved in and that
 * field's range (the share's clamp). A divider is drawn only through DisplaySplit (client/display-split.tsx) with one
 * of these fields, so a drag is saved per developer on the host and restored on load (tests/dividers-persist.test.ts).
 * Each field is optional with no schema default: unset draws the divider's own default.
 */
export const SPLIT_FIELDS = {
  /** Home's right pane (the brief or the selected item). */
  home_detail_fraction: [0.2, 0.8],
  /** Catch up's queue rail on desktop. */
  catch_up_rail_fraction: [0.16, 0.5],
  /** The Pull requests page's pane (the open PR) beside its list. */
  prs_pane_fraction: [0.3, 0.75],
  /** A review session's PR beside its list. */
  review_pane_fraction: [0.4, 0.95],
  /** The workspace view's index column (the new view's tab and Home's pane). */
  view_index_fraction: [0.15, 0.5],
} as const satisfies Record<string, readonly [number, number]>;
export type SplitField = keyof typeof SPLIT_FIELDS;

/**
 * The share a divider draws: a push (the Display feed: another device, an agent's set_display, this device's own save)
 * wins, then the host's read once ready, then this device's last share (`seed`), so a reload draws the saved share from
 * its first frame instead of the default and then a jump. Undefined: the divider's default.
 */
export function splitFraction({ pushed, ready, host, seed }: { pushed: number | undefined | null; ready: boolean; host: number | undefined; seed: number | undefined }): number | undefined {
  const server = pushed !== null ? pushed : ready ? host : undefined;
  return server ?? seed;
}

/**
 * The side pane's narrowest and widest width in px for a split `total` wide: at least `minSide`, leaving the main side
 * at least `minMain`. A split too narrow for both minimums shares the shortfall in proportion to them, so neither side
 * collapses to make room for the other (and the divider has nowhere to go).
 */
export function paneBounds(total: number, minSide: number, minMain: number): [number, number] {
  if (total >= minSide + minMain) return [minSide, total - minMain];
  const fit = Math.round(total * minSide / (minSide + minMain));
  return [fit, fit];
}

/** The side pane's width in px for a fraction of `total`, inside paneBounds. */
export function sideWidth(fraction: number, total: number, minSide: number, minMain: number): number {
  const [lo, hi] = paneBounds(total, minSide, minMain);
  return Math.round(Math.min(hi, Math.max(lo, fraction * total)));
}

/** The fraction a side width is of `total`, kept inside the setting's range and rounded to 0.001. */
export function toFraction(width: number, total: number, [lo, hi]: [number, number]): number {
  if (!total) return lo;
  return Math.round(Math.min(hi, Math.max(lo, width / total)) * 1000) / 1000;
}

/**
 * A side pane's default share of a split `total` wide that wants `want` px (the Pull requests pane's facts column):
 * as close to `want` as the main side's `keep` allows, inside `[lo, hi]`. Continuous in `total` (invariant 423,
 * `a-default-split-follows-its-width`): a few px of window never move the pane by a hundred.
 */
export function wideSideFraction(total: number, want: number, keep: number, [lo, hi]: [number, number]): number {
  if (total <= 0) return lo;
  return Math.min(hi, Math.max(lo, Math.min(want, total - keep) / total));
}

/**
 * The Pull requests pane's default (invariant 423): half the page, the developer's design rule ("default half the
 * window"), growing to the wide pane (`want`: its facts column, the page's WIDE_PANE plus its border) only while the
 * list keeps `keep` px, enough for its titles and row facts; at most 0.7. Pane px at a 1440, 1920 and 2560 window's
 * page area (1120, 1600, 2240): 560, 800, 1120; between ~1282 and ~1444 it is the wide pane's 722.
 */
export const PR_PANE = { want: 722, keep: 560, range: [0.5, 0.7] as [number, number] } as const;
export const prPaneFraction = (total: number): number => wideSideFraction(total, PR_PANE.want, PR_PANE.keep, PR_PANE.range);
