/**
 * Where a PR's panel goes beside what the developer was reading (invariant `a-pr-opens-beside-its-context`). Pure;
 * client/pr-panel.tsx measures and draws.
 */

/** The panel's narrowest, and its widest on a normal screen (a wide one gives it more, WIDE_SHARE of the surface). */
export const PANEL_MIN = 400;
export const PANEL_MAX = 640;
const WIDE_SHARE = 0.4;
/** Below this window width there is no "beside": the PR opens as a sheet. */
export const SHEET_BELOW = 760;
/** A column narrower than this is a chip or a button, never what the developer reads. */
export const COLUMN_MIN = 280;
/** A surface with no column of its own keeps at least this much beside the panel. */
const VIEW_MIN = 560;
/** A strip of view narrower than this says nothing: the panel takes it. */
const SLIVER = 240;
const GAP = 8;

export type Span = { left: number; right: number };
/** `content`: the width the view keeps; `shift`: how far it slides left, so the opener's column stands beside the panel. */
export type Dock = { width: number; content: number; shift: number };

/**
 * The panel docked on the right of a surface `w` wide. `column` is the pane the opener sits in (its span in the
 * surface). While that pane fits beside the panel, the view keeps its own width, so nothing in it lays out again: it
 * slides under the surface's left edge just enough to show the pane. A view with no such pane gives up the width. Null:
 * too narrow to dock.
 */
export function dockPlace(w: number, column: Span | null): Dock | null {
  const max = Math.max(PANEL_MAX, Math.round(w * WIDE_SHARE));
  const col = column ? column.right - column.left : 0;
  if (column && col >= COLUMN_MIN && col + PANEL_MIN <= w) {
    const free = w - col;
    let width = Math.min(max, free);
    if (free - width < SLIVER) width = free;
    return { width, content: w, shift: Math.max(0, Math.min(column.left, column.right - (w - width))) };
  }
  if (w < VIEW_MIN + PANEL_MIN) return null;
  const width = Math.min(max, w - VIEW_MIN);
  return { width, content: w - width, shift: 0 };
}

export type Float = { left: number; width: number };
/** The panel beside `b`, right of it when it fits there; null with no room on either side. */
export function besidePlace(b: Span, view: number): Float | null {
  const right = view - b.right - 2 * GAP, left = b.left - 2 * GAP;
  if (right >= PANEL_MIN) return { left: b.right + GAP, width: Math.min(right, PANEL_MAX) };
  const width = Math.min(left, PANEL_MAX);
  return left >= PANEL_MIN ? { left: b.left - GAP - width, width } : null;
}
/**
 * The panel floating beside a surface too narrow to dock in (the side panel, the sidebar, the pill, a chat card, a
 * dialog). `boxes` are the opener's ancestors, inner first: it stands beside the widest one that leaves room, right of
 * it when it fits there. With no room beside any, the window's right edge.
 */
export function floatPlace(boxes: readonly Span[], view: number): Float {
  for (const b of [...boxes].reverse()) { const at = besidePlace(b, view); if (at) return at; }
  const width = Math.max(0, Math.min(PANEL_MIN + 80, view - 2 * GAP));
  return { left: view - GAP - width, width };
}
