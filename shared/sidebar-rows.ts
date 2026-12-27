import { NEW_ICON } from "./new-name";
import { followUpRowOn } from "./display";

// Follow-up's sidebar rows (invariants 332 and 333): pure rules the client rows, Settings' picture and the tests share.

/**
 * Each row's own icon (invariant 332). Paseo's Settings → Sidebar lists every plugin row with one shared icon, so the
 * sidebar is the only place they are told apart by glyph, and each is a plain shape, never a metaphor. Follow-up's row
 * draws `FOLLOW_UP_ICON` (invariant 35). Catch up's icon is this one value on every Catch up surface (its row, Home's
 * button, ⌘K). Dispatch is
 * `NEW_ICON` (ClipboardPlus), the same on every Dispatch surface and on no other.
 */
/** A Lucide icon name, or Follow-up's own glyph as inline SVG in `currentColor` (the host's Icon draws either). */
export type RowIcon = string | { svg: string };

/**
 * Catch up's icon: a card in front, the next one tilted behind it, the two the same card (same size, corners, stroke
 * and caps; the back one is the front rect turned 14 degrees, drawn only where it shows). Drawn on Lucide's grid in
 * Lucide's stroke, so it sits with the icon-set rows beside it. Tom picked it 2026-12-19 (Q329), asking that the back
 * card have the front one's curved corners.
 */
export const CATCH_UP_ICON = { svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7.5" width="11.5" height="13.5" rx="2"/><path d="M8.92 7.5L9.92 3.49A2 2 0 0 1 12.34 2.03L19.62 3.85A2 2 0 0 1 21.07 6.27L18.78 15.49A2 2 0 0 1 16.35 16.95L14.5 16.49"/></svg>' } as const;

export const ROW_ICONS: { catchUp: RowIcon; dispatch: typeof NEW_ICON; prs: string } = { catchUp: CATCH_UP_ICON, dispatch: NEW_ICON, prs: "GitPullRequest" } as const;

/**
 * Every row Follow-up registers in Paseo's sidebar, each with the one Display field that switches it (invariant 332):
 * Settings → Display → Sidebar draws a switch per row, and a row registered anywhere else fails
 * tests/sidebar-rows.test.ts. Dispatch's and Pull requests' rows also follow their feature's switch.
 */
export const SIDEBAR_CARD_ROWS = [
  { id: "follow-up-overview", field: "enable_follow_up_sidebar_row" },
  { id: "catch-up", field: "enable_catch_up_sidebar_row" },
  { id: "new", field: "enable_new_sidebar_row" },
  { id: "prs", field: "enable_prs_sidebar_row" },
] as const;

/**
 * Follow-up's mark on its rows (invariant 429): every row it adds other than Follow-up's own (whose icon already is the
 * mark) carries Follow-up's glyph, a faint 12 px glyph last in the row, one column down the rows, so its rows read
 * apart from Paseo's.
 */
export const MARKED_ROWS = SIDEBAR_CARD_ROWS.map(r => r.id).filter(id => id !== "follow-up-overview");

/** Paseo's Settings → Sidebar lists plugin rows by title alone; the title names whose row it is. */
export const ownedTitle = (name: string) => `Follow-up: ${name}`;

/** Unknown is not off (invariant 7): only an explicit false hides the row. */
export function catchUpRowOn(values: { enable_catch_up_sidebar_row?: boolean } | null | undefined) {
  return values?.enable_catch_up_sidebar_row !== false;
}

/**
 * The count shows once (invariant 333): on Catch up while its row is on, else on Follow-up's row while that is on,
 * else nowhere in the sidebar (Home still counts).
 */
export function countRow(on: { home: boolean; catchUp: boolean }): "catchUp" | "home" | null {
  return on.catchUp ? "catchUp" : on.home ? "home" : null;
}

/**
 * One row lit at a time: Catch up is Home's screen with `view: "catchup"`, so while the Catch up row is on, that view
 * lights Catch up's row and not Follow-up's. With the Catch up row off, Follow-up's row stays lit for it.
 */
export function followUpRowActive(current: { screenId?: string; params?: unknown } | null | undefined, screenId: string, catchUpRow: boolean) {
  if (current?.screenId !== screenId) return false;
  return !(catchUpRow && (current.params as Record<string, unknown> | undefined)?.view === "catchup");
}

// ---------------------------------------------------------------------------------------------------------------
// One row instead of four (`one-sidebar-row`): Display `sidebar_rows`, one row unless the developer chose four.

type RowValues = {
  sidebar_rows?: string; enable_follow_up_sidebar_row?: boolean; showSidebar?: boolean;
  enable_catch_up_sidebar_row?: boolean; enable_new_sidebar_row?: boolean; enable_prs_sidebar_row?: boolean;
} | null | undefined;
/** What decides the rows: the Display document (null until read) and whether Dispatch and Pull requests are offered. */
export type RowsInput = { values: RowValues | Record<string, unknown>; dispatch: boolean; prs: boolean };
export type SidebarRowId = (typeof SIDEBAR_CARD_ROWS)[number]["id"];

/** Follow-up shows as one row or a row each: one row unless the developer chose four (2.9.1): unread and unset are the default, one row. */
export const oneRowChosen = (values: RowsInput["values"]): boolean => (values as RowValues)?.sidebar_rows !== "four";
/**
 * What the sidebar shows: one row when chosen and Follow-up's own row is on. The one row is Follow-up's row; with it
 * off there is nothing to hold the buttons, so the rows the developer kept on stay as rows (the default never hides
 * them). The choice is kept and applies once Follow-up's row is back.
 */
export const oneRowOn = (values: RowsInput["values"]): boolean => oneRowChosen(values) && followUpRowOn(values as RowValues);

const rowSwitches = ({ values, dispatch, prs }: RowsInput) => {
  const v = values as RowValues;
  return { catchUp: catchUpRowOn(v), dispatch: dispatch && v?.enable_new_sidebar_row !== false, prs: prs && v?.enable_prs_sidebar_row !== false };
};

/**
 * Whether Follow-up registers a sidebar item. With one row only Follow-up's own item is registered (same id, so
 * Paseo keeps its place and hide), so Paseo's Show menu and Settings → Sidebar list one item instead of four.
 */
export function rowRegistered(id: SidebarRowId | string, input: RowsInput): boolean {
  if (id === "follow-up-overview") return followUpRowOn(input.values as RowValues);
  if (oneRowOn(input.values)) return false;
  const on = rowSwitches(input);
  return id === "catch-up" ? on.catchUp : id === "new" ? on.dispatch : id === "prs" ? on.prs : false;
}

export type OneRowButton = "dispatch" | "catchUp" | "prs" | "settings";
/** The one row's buttons: one per row that is on, in the four rows' order (Catch up, Dispatch, Pull requests) so the hand finds them where it did, then Settings (the gear the row always had). */
export function oneRowButtons(input: RowsInput): OneRowButton[] {
  const on = rowSwitches(input);
  return [...(on.catchUp ? ["catchUp" as const] : []), ...(on.dispatch ? ["dispatch" as const] : []), ...(on.prs ? ["prs" as const] : []), "settings"];
}

export type SidebarBadge = { count: number; tone: "warning" | "muted" };
/**
 * Every count Follow-up's sidebar shows, one function for the four rows and the one row's buttons, so they never
 * disagree. The Needs-you count shows once (invariant 333): on Catch up while it is in the sidebar, else on Follow-up's
 * row, and nowhere while Follow-up's view lists the same agents right below. Pull requests shows Needs your review,
 * muted, amber once one waited over a day.
 */
export function sidebarBadges(i: { needs: number; review: number; reviewOverDay: boolean; inSidebarView: boolean; catchUp: boolean }): { home: SidebarBadge | null; catchUp: SidebarBadge | null; prs: SidebarBadge | null } {
  const needs = i.needs > 0 && !i.inSidebarView ? { count: i.needs, tone: "warning" as const } : null;
  return { home: i.catchUp ? null : needs, catchUp: i.catchUp ? needs : null, prs: i.review > 0 ? { count: i.review, tone: i.reviewOverDay ? "warning" : "muted" } : null };
}

/** The sizes a button with a count is drawn at: the one row on a desktop and a phone, and Settings' picture of it. */
export type CornerCountSize = "desktop" | "phone" | "preview";
const CORNER_COUNT_SIZES: Record<CornerCountSize, { button: number; glyph: number; height: number; padRight: number }> = {
  desktop: { button: 28, glyph: 15, height: 12, padRight: 3 },
  phone: { button: 44, glyph: 18, height: 16, padRight: 6 },
  preview: { button: 25, glyph: 13, height: 12, padRight: 0 },
};
/**
 * Where a button's count sits (`a-count-never-covers-its-icon`): a raised superscript on its own icon, never on it.
 * Its left edge meets the icon's right edge and its middle sits on the icon's top line, so half of it rises above the
 * icon and its lower-left corner is at the icon's top-right corner: it reads as that icon's count, not the next one's.
 * 2026-12-20, the developer: "the number badge should be a bit above the icon itself, so it's understandable that its
 * from that page, but not too much". Each size leaves room for the raise inside the button (the host clips the sidebar
 * row, so a count above it loses its top); the button widens by the count, so it never reaches the next button.
 * `inset` is the icon's offset from the button's edge (the icon centred), `top` the count's.
 */
export function cornerCountLayout(size: CornerCountSize) {
  const s = CORNER_COUNT_SIZES[size];
  const inset = (s.button - s.glyph) / 2;
  return { ...s, inset, gap: 0, top: inset - s.height / 2 };
}
type Box = { x: number; y: number; w: number; h: number };
/** The icon's, the count's and the button's boxes for a count `countWidth` wide, in the button's own pixels. */
export function cornerCountBoxes(l: ReturnType<typeof cornerCountLayout>, countWidth: number): { glyph: Box; count: Box; button: Box } {
  const glyph = { x: l.inset, y: l.inset, w: l.glyph, h: l.glyph };
  const count = { x: l.inset + l.glyph + l.gap, y: l.top, w: countWidth, h: l.height };
  return { glyph, count, button: { x: 0, y: 0, w: Math.max(l.button, count.x + count.w + l.padRight), h: l.button } };
}

/**
 * What the one row lights: the button of what's on screen, else the row itself for Home, one thing at a time. Dispatch
 * opens over Home, so it wins; Catch up is Home's screen with `view: "catchup"`, which lights the row when there is no
 * Catch up button. Settings is Paseo's screen, which a plugin is never told about, so its button is never lit.
 */
export function oneRowLit(s: { screen: { screenId?: string; params?: unknown } | null | undefined; newOpen: boolean; prsShown: boolean; buttons: readonly OneRowButton[] }, ids: { home: string; prs: string }): "home" | Exclude<OneRowButton, "settings"> | null {
  const has = (b: OneRowButton) => s.buttons.includes(b);
  if (s.newOpen && has("dispatch")) return "dispatch";
  if (s.prsShown || s.screen?.screenId === ids.prs) return has("prs") ? "prs" : null;
  if (s.screen?.screenId !== ids.home) return null;
  return (s.screen.params as Record<string, unknown> | undefined)?.view === "catchup" && has("catchUp") ? "catchUp" : "home";
}

/** How long a long-press shows a button's name in place of the row's (a phone has no hover). */
export const ONE_ROW_NAME_MS = 1600;
