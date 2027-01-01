import { createContext, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Platform, View, useWindowDimensions } from "react-native";
import { hostOverlayUp, Layer, layerRoot, type LayerNode } from "./layer";
import { overDialog } from "./modal";
import { PrLinkTheme, type PrRoom } from "./pr-link-seam";
import { useTopInset, type Theme } from "./kit";
import { isLight, raised } from "./theme";
import { usePrsBeside } from "./display-store";
import { besidePlace, dockPlace, floatPlace, COLUMN_MIN, PANEL_MIN, SHEET_BELOW, type Dock, type Float, type Span } from "../shared/pr-panel";

/**
 * One PR, open beside what the developer was reading (invariant `a-pr-opens-beside-its-context`), once they chose it
 * (Display `enable_pr_beside`, off by default: no surface registers here then, and nothing below runs): the store that holds
 * the one open panel, and the surfaces that draw it. A press on a PR link (client/pr-link.tsx) and a workspace's PR
 * sheet (client/pr-sheet.tsx) both open here.
 *
 * - A surface wide enough docks it on its right (`usePrRoom`, every KeyboardRoom with a theme). The view behind stays
 *   mounted at the same place in the tree, so its filter, rows, folds and drafts are its own state all along; the pane
 *   the press came from slides beside the panel at the width it had (`dockPlace`).
 * - From a surface too narrow for that (the side panel, the sidebar, the pill, a chat card, a dialog) it floats beside
 *   it in a Layer that lets the pointer through (`floatPlace`).
 * - A phone, or a window under SHEET_BELOW, gets a sheet.
 *
 * One at a time on the page, whichever host's copy of Follow-up opened it: another PR replaces the content where it
 * stands. Close, Esc and the browser's Back all end it, put back the scrolls the panel's own layout moved (never one
 * the developer moved while it was open) and return focus to what opened it. With no surface on screen nothing opens, and the caller goes to the
 * full page.
 */
export type PanelDraw = (p: { width: number; sheet: boolean; onClose: () => void }) => ReactNode;
/** `label`: its accessible name. `pr`: the PR's key, which tells it from another repository's of the same number. `own`: the caller draws its own sheet; the store only keeps it the one open. */
export type PanelContent = { label: string; pr?: string; draw: PanelDraw; own?: boolean; closed?: () => void; /** The press an owner opened it for. */ by?: object | null };

type Rect = Span & { top: number; width: number };
type El = {
  parentElement?: El | null; isConnected?: boolean; isContentEditable?: boolean; scrollTop?: number; scrollLeft?: number; scrollHeight?: number; clientHeight?: number; scrollWidth?: number; clientWidth?: number; tagName?: string;
  getBoundingClientRect(): Rect; getClientRects(): { length: number }; contains(n: unknown): boolean; compareDocumentPosition(n: unknown): number; textContent?: string | null; getAttribute(k: string): string | null; closest(s: string): El | null; focus(o?: { preventScroll?: boolean }): void; querySelectorAll(s: string): ArrayLike<El>;
};
type Win = {
  history?: { state: Record<string, unknown> | null; pushState(s: unknown, t: string, u: string): void; back(): void }; location?: { href: string };
  document?: { body?: unknown; activeElement: El | null; querySelectorAll(s: string): ArrayLike<El> };
  addEventListener(t: string, f: (e: never) => void, capture?: boolean): void; removeEventListener(t: string, f: (e: never) => void, capture?: boolean): void;
};
/** `chat`: a chat row, which Paseo drops while its chat stays. `stays`: one that outlives the rows and only draws for them. */
type Host = { frame: () => El | null; room: boolean; kind?: "chat" | "stays" };
/** `id`: the box it is drawn in; `spot`: where that was placed; `turn`: the press that showed this PR, which takes the focus. */
type Open = { id: number; spot: number; turn: number; press: { used?: boolean }; content: PanelContent; host: Host; /** The PR that was open pressed again: it stays in the place it has. */ again?: boolean; /** What it is beside, and goes with: its host's surface, or the chat its row is in. */ beside: () => El | null; opener: El | null; /** What the opener says, to find it again. */ says: string; sheet: boolean; scrolls: Scroll[] };
/** A scroller's place before the panel, and (`at`) where the panel's own layout left it. */
type Scroll = { node: El; top: number; left: number; at?: { top: number; left: number } };

const web = Platform.OS === "web";
const win = () => (web ? globalThis as unknown as Win : undefined);
/** The nearest one with a box of its own: Paseo wraps a plugin's chat rows in `display: contents`, which has none. */
const boxed = (n: El | null): El | null => { while (n && (globalThis as { getComputedStyle?(n: unknown): { display: string } }).getComputedStyle?.(n).display === "contents") n = n.parentElement ?? null; return n; };
const shown = (n: El | null | undefined) => !!n && n.getClientRects().length > 0;

let open: Open | null = null;
let ids = 0, turns = 0;
const hosts: Host[] = [];
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
/**
 * What every host's copy of Follow-up shares (each is its own module on one page, as in invariant 452): the one open
 * panel, and the way back through the one history the copies have. Without it two copies' panels showed at once, and
 * one took the other's Back.
 */
type Shown = { href: string; shown(): boolean; end(): void };
/** `stale`: the addresses a panel ended on, whose entry may still be there. `esc`: of the copy that had the last panel. */
type Page = { esc?: () => boolean; open: Shown | null; leaving: { after?: () => void } | null; listening: boolean; stale: Set<string> };
const PAGE = Symbol.for("paseo-follow-up.pr-panel");
const page = (): Page => { const g = globalThis as Record<symbol, Page | undefined>; return (g[PAGE] ??= { open: null, leaving: null, listening: false, stale: new Set() }); };
const own: Shown = { href: "", shown: () => shown(open?.beside()), end: () => { end()?.content.closed?.(); } };
const end = () => { const was = open; page().stale.add(own.href); set(null); return was; };
const set = (next: Open | null) => {
  const p = page();
  // It leaves its surface (closed, or another surface took the panel): what the developer scrolled there stays.
  if (open && open.id !== next?.id) open.scrolls = open.scrolls.filter(s => !moved(s));
  if (next && p.open !== own) { p.open?.end(); p.open = own; p.esc = esc; } else if (!next && p.open === own) p.open = null;
  open = next; listeners.forEach(f => f());
};
let node: El | null = null;
/** The press that took the focus last: a panel that is only drawn elsewhere (`handOn`) takes it for no other. */
let focused = 0;

// ---------- what opened it ----------

/** The last thing pressed, by pointer or key: a callback that carries no event (a card's row) still has its opener. */
let pressed: El | null = null;
/** The link whose hover preview is up (client/pr-link.tsx): a press inside the preview comes from that link. */
let previewing: El | null = null;
export const setPreviewing = (n: unknown) => { previewing = n as El | null; };
/** True while focus goes back to the opener, so a link's focus doesn't open its preview over the view it returned to. */
let returning = false;
export const focusReturning = () => returning;
const press = (e: { type: string; target: unknown }) => { pressed = e.type === "keydown" ? win()?.document?.activeElement ?? null : e.target as El | null; };
const OPENER = 'a, button, [role="button"], [role="link"], [tabindex]';
const saysOf = (n: El | null) => (n ? `${n.getAttribute("href")}|${n.getAttribute("aria-label")}|${n.textContent}` : "");
function openerNow(): El | null {
  if (!web || !pressed?.closest) return null;
  const from = previewing && pressed.closest("[data-follow-pr-preview]") ? previewing : pressed;
  return from.closest(OPENER) ?? from;
}

// ---------- open and close ----------

/** The Pull requests page's own pane (client/prs.tsx): a link in it opens there, never in a second panel beside it. */
let pane: ((key: string) => void) | null = null;
/** Returns its end, which leaves a pane that another page set since. */
export const setPrPane = (f: typeof pane) => { pane = f; return () => { if (pane === f) pane = null; }; };
export function takenByPane(key: string): boolean {
  // `linked`: that pane for a PR the list doesn't hold.
  if (!pane || !openerNow()?.closest('[data-testid="follow-up-pr-pane"], [data-testid="follow-up-pr-linked"]')) return false;
  pane(key); return true;
}

/**
 * The PR that pane shows. A link in its own words is followed, and closing returns to the PR it was read from; a PR
 * opened any other way (a row, a key, a stack's switch, a link elsewhere) starts over, so closing it closes the pane.
 */
export function usePaneTrail(first: string | null) {
  const [open, setOpen] = useState(first);
  const from = useRef<(string | null)[]>([]);
  return { open,
    show: (key: string) => { from.current = []; setOpen(key); },
    follow: (key: string) => { from.current.push(open); setOpen(key); },
    close: () => setOpen(from.current.pop() ?? null) };
}

/** A window with no room beside the view (or no DOM: a phone's app) shows a PR as a sheet. */
const sheetWindow = () => !web || ((globalThis as { innerWidth?: number }).innerWidth ?? 0) < SHEET_BELOW;

/** The chat a row is in: what scrolls it, which stays while Paseo drops the row (scrolled away, or pushed up by newer ones). */
function chatOf(row: El | null): El | null {
  let n = row;
  while (n && !/auto|scroll/.test((globalThis as { getComputedStyle?(n: unknown): { overflowY?: string } }).getComputedStyle?.(n).overflowY ?? "")) n = n.parentElement ?? null;
  return n ?? row;
}
/** What draws a chat's panel: the nearest host that outlives its rows, else (`row`) one of its rows. */
function drawerFor(chat: El | null, row?: Host): Host | undefined {
  const staying = hosts.filter(h => h.kind === "stays" && (!web || shown(h.frame())));
  if (!web) return staying.at(-1) ?? row;
  for (let n = chat; n && staying.length; n = n.parentElement ?? null) { const near = staying.find(h => n!.contains(h.frame())); if (near) return near; }
  return row ?? hosts.find(h => h.kind === "chat" && chat?.contains(h.frame()));
}

/**
 * Opens `content` as the one PR panel. False with no surface to draw it: the caller goes to the full page. A PR followed
 * from the open one stays where that stands and returns to what opened it; one pressed anywhere else is placed anew,
 * beside what it was pressed in, in the same box, so the open one pressed again keeps its tab, scroll and draft. Beside
 * or a sheet is settled at the press, and holds until the next one.
 */
export function openPanel(content: PanelContent): boolean {
  const was = open, opener = openerNow();
  const live = hosts.filter(h => h.kind !== "stays" && (!web || shown(h.frame())));
  // Nothing under a sheet or a dialog can be pressed, so there every press is from the open PR.
  const inside = !!was && (was.sheet || !!was.content.own || (!!opener && !!node?.contains(opener)));
  const at = inside ? was.host : (opener && live.find(h => h.frame()?.contains(opener))) || live.at(-1);
  if (!at) return false;
  // A phone's row has no box to find its chat by, but what outlives it draws the sheet there too.
  const row = !inside && at.kind === "chat", chat = row ? chatOf(at.frame()) : null;
  const host = row ? drawerFor(chat, at)! : at, beside = inside ? was.beside : chat ? () => chat : at.frame;
  // An owner settled its own as its PR opened: the open one pressed again in a smaller window stays as it is.
  const sheet = content.own ?? sheetWindow();
  const from = { content, sheet, turn: ++turns, press: {}, ...(inside ? { opener: was.opener, says: was.says } : { opener, says: saysOf(opener) }) };
  // Pressed outside what the panel stands beside (a dialog over the view): inside the view, or under that dialog, it would not be seen.
  const away = !inside && !!opener?.isConnected && !!node && !beside()?.contains(opener) && !!(node.compareDocumentPosition(opener) & 4);
  const box = !!was && !away && was.host === host && was.sheet === sheet && !was.content.own === !content.own;
  if (box && inside) set({ ...was, ...from });
  else set({ ...from, id: box ? was.id : ++ids, spot: ++ids, again: !!was && prOf(was) === prOf(from), host, beside, scrolls: was?.host === host ? was.scrolls.filter(s => !moved(s)).map(s => ({ ...s, at: undefined })) : scrollsIn(host.frame()) });
  if (was && was.content !== content) was.content.closed?.();
  enterHistory();
  return true;
}

/** Whether a PR is open here: closing it tells its owner, who has nothing left to close. */
export const prOpen = () => !!open;
/** Whether a PR is on screen beside something, whichever host's copy drew it: Esc is for it. One hidden with its view takes no key. */
export const prShown = () => !!page().open?.shown();
/** The press the PR in the panel is shown for: its action (Merge, Add reviewers) starts once for it, whichever view draws the PR by then. */
export const Press = createContext<{ used?: boolean } | null>(null);

/** Draws the same content again (a sheet's owner rendered): never opens one that closed. */
function updatePanel(from: PanelContent, to: PanelContent): boolean {
  if (open?.content !== from) return false;
  set({ ...open, content: to }); return true;
}

/**
 * Closes it (only `content`'s, when given); `after` runs once the browser's history is back where it was. With its surface
 * hidden, Paseo closed its sheet as another screen opened (0.22), which is no Back of ours (`dropPanel`).
 */
export function closePanel(content?: PanelContent, after?: () => void) {
  if (!open || (content && open.content !== content)) { after?.(); return; }
  if (web && !own.shown()) { dropPanel(content); after?.(); return; }
  own.end();
  leaveHistory(after);
}

/**
 * Its surface left the screen, most often because the router is opening another one: a Back now would undo the entry
 * the router is about to push. The panel's entry goes once that had its time, or, under another screen by then, as soon
 * as the page is back on it.
 */
const LEAVE_MS = 400;
function dropPanel(content?: PanelContent) {
  if (!open || (content && open.content !== content)) return;
  own.end();
  setTimeout(leaveStale, LEAVE_MS);
}

/**
 * What drew it left the screen. While its chat is still there another host draws it on: only what drew the panel went,
 * as when Paseo drops the row it was opened from. Its body starts over there, so it takes the focus only if it had it.
 */
function handOn(from: Host) {
  const host = open && open.beside !== from.frame && shown(open.beside()) ? drawerFor(open.beside()) : undefined;
  if (!host || !open) { dropPanel(); return; }
  set({ ...open, host, turn: node?.contains(win()?.document?.activeElement) ? ++turns : open.turn });
}

const close = () => closePanel();

const placeOf = (n: El) => ({ top: n.scrollTop ?? 0, left: n.scrollLeft ?? 0 });
const moved = (s: Scroll) => { const p = placeOf(s.node); return !!s.at && (Math.abs(p.top - s.at.top) > 1 || Math.abs(p.left - s.at.left) > 1); };
/** Every scroll under the surface that isn't at its start: a view that gave up width puts them back when it returns. */
function scrollsIn(root: El | null): Open["scrolls"] {
  if (!web || !root) return [];
  return [...Array.from(root.querySelectorAll("*"))].filter(n => n.scrollTop || n.scrollLeft).map(n => ({ node: n, ...placeOf(n) }));
}
/**
 * Where the panel's own layout left each scroller, read once it settled or at the developer's first input: one found
 * anywhere else later was moved on purpose, and keeps its place.
 */
const SETTLE_MS = 300;
const INPUTS = ["wheel", "touchmove", "pointerdown", "keydown"];
function settle(o: Open): () => void {
  const w = win();
  if (!w) return () => undefined;
  o.scrolls = o.scrolls.filter(s => !moved(s));
  for (const s of o.scrolls) s.at = undefined;
  const stop = () => { clearTimeout(timer); for (const t of INPUTS) w.removeEventListener(t, take, true); };
  const take = () => { stop(); for (const s of o.scrolls) s.at = placeOf(s.node); };
  const timer = setTimeout(take, SETTLE_MS);
  for (const t of INPUTS) w.addEventListener(t, take, true);
  return stop;
}
/** The view as it was: the scrolls the panel moved, and focus on what opened it. */
function restore(was: Open) {
  if (!web) return;
  const scroll = () => { for (const s of was.scrolls) { if (s.node.scrollTop !== s.top) s.node.scrollTop = s.top; if (s.node.scrollLeft !== s.left) s.node.scrollLeft = s.left; } };
  scroll();
  (globalThis as { requestAnimationFrame?(f: () => void): void }).requestAnimationFrame?.(scroll);
  // A live update may have drawn the opener anew since: the one that says the same takes the focus.
  const back = was.opener?.isConnected ? was.opener : was.opener && Array.from(was.beside()?.querySelectorAll(OPENER) ?? []).find(n => shown(n) && saysOf(n) === was.says);
  if (page().open || !back) return;
  returning = true;
  try { back.focus({ preventScroll: true }); } finally { returning = false; }
}

// ---------- the browser's Back ----------

// The panel is one history entry over the same address, a copy of the router's own state with this mark. Back pops it
// and ends the panel; the router never sees that pop, so the screen behind doesn't move. Closing pops it too. One
// listener for the page, whichever copy put it there. An entry that outlived its panel (its view went away, another
// screen was opened over it, the browser's Forward) goes when the page next stands on it with no panel open.
const MARK = "followUpPrPanel";
const marked = () => !!win()?.history?.state?.[MARK];
function enterHistory() {
  const w = win();
  if (!w?.history || !w.location) return;
  const p = page();
  if (!p.listening) { p.listening = true; w.addEventListener("popstate", popped, true); }
  // Moved to another address since: the entry it had there outlives it.
  if (p.open) { if (p.open.href !== w.location.href) p.stale.add(p.open.href); p.open.href = w.location.href; }
  if (!marked()) w.history.pushState({ ...w.history.state, [MARK]: true }, "", w.location.href);
}
function leaveHistory(after?: () => void) {
  const p = page();
  // Closed again while the last close is still on its way back: that one Back does for both.
  if (p.leaving) { const first = p.leaving.after; p.leaving.after = () => { first?.(); after?.(); }; return; }
  if (!marked()) { after?.(); return; }
  p.leaving = { after };
  win()!.history!.back();
}
function leaveStale() {
  const p = page();
  if (!p.open && marked() && p.stale.delete(win()!.location!.href)) leaveHistory();
}
function popped(e: { stopImmediatePropagation(): void }) {
  // Another PR opened while the last one's entry was going: it gets its own.
  const p = page();
  if (p.leaving) { const { after } = p.leaving; p.leaving = null; e.stopImmediatePropagation(); if (p.open) enterHistory(); after?.(); return; }
  // The router hears of the screen it is back on, then the entry over it goes.
  if (!p.open) { leaveStale(); return; }
  // Only the pop of the panel's own entry: one that left the screen is the router's.
  if (marked() || win()?.location?.href !== p.open.href || !p.open.shown()) return;
  e.stopImmediatePropagation();
  p.open.end();
}

// ---------- Esc ----------

/**
 * Another layer over the panel (a menu, a picture, Paseo's own dialog) takes Esc first. One that was up before the panel
 * (the popover or dialog it was opened from) is under it: layers join the end of the page as they open. `host`: Paseo's own only.
 */
function covered(d: NonNullable<Win["document"]>, host = false): boolean {
  return Array.from(d.querySelectorAll('[aria-modal="true"], [data-follow-up-layer]')).some(n => shown(n) && !(host && (n.closest("[data-follow-up-layer]") || n.querySelectorAll("[data-follow-up-layer]").length)) && !n.contains(open?.opener) && !n.contains(node) && !node?.contains(n) && !!(node!.compareDocumentPosition(n) & 4));
}
/** The Esc that something in the panel uses: it gets there, and no further. */
let kept: unknown = null;
/** Set while an Esc of the panel's is down: what the keyboard repeats of it does nothing more, here or behind. */
let release: (() => void) | null = null;
const eat = (e: { preventDefault(): void; stopImmediatePropagation(): void }) => { e.preventDefault(); e.stopImmediatePropagation(); };
/**
 * An Esc goes to what is being typed or recorded, else it closes the panel. One pressed in the panel, or that closed it,
 * is the panel's whole, its keydown, repeats and keyup: nothing behind it hears it. One typed in a field behind it is that field's.
 */
// A popover of Paseo's own (the composer pill's) is the exception: the app's key handler is on the window before any
// plugin loads and closes its top popover on Esc, so there Esc ends both. Close and Back return to the popover.
function escape(e: { key: string; repeat?: boolean; isComposing?: boolean; target: unknown; defaultPrevented: boolean; preventDefault(): void; stopImmediatePropagation(): void }) {
  if (e.key !== "Escape") return;
  if (e === sent) heard = true;
  // One that something else took first is not the panel's: its repeats go on to the view, as without a panel.
  if (e.repeat) { if (release) eat(e); return; }
  // Another press of Esc, or the window losing focus, means that the last one's keyup went to another window.
  release?.();
  const d = win()?.document;
  if (!d || !shown(node) || previewing || covered(d)) return;
  // A recording's (client/dictation.tsx, whichever copy's, on screen) first, then an input method's, a field's or a card's
  // terminal's that has the keyboard (its focus can be on its box: client/terminal-keyboard.ts), in the panel or behind it.
  const box = Array.from(d.querySelectorAll("[data-dictating]")).find(shown), inside = node!.contains(box ?? e.target);
  const on = e.target as El | null;
  // Lines of code chosen in the panel, or a comment's box open on them (client/line-press.ts): Esc ends those first.
  const lines = !box && (inside || !on || on === d.body) && !!node!.querySelectorAll("[data-on]").length, used = lines || !!box || !!e.isComposing && e !== sent || !!on?.isContentEditable || !!on?.closest?.("[data-typing]") || /^(INPUT|TEXTAREA)$/.test(on?.tagName ?? "");
  if (used && !inside && !lines) return;
  if (used) kept = e; else eat(e);
  // React Native Web's Modal (a question's dialog) closes on Esc's keyup: this Esc was the panel's.
  const w = win()!;
  const done = release = () => { release = null; w.removeEventListener("keyup", up, true); w.removeEventListener("blur", done); };
  const up = (u: typeof e) => { if (u.key === "Escape") { done(); eat(u); } };
  w.addEventListener("keyup", up, true); w.addEventListener("blur", done);
  if (!used) closePanel();
}

/**
 * Paseo's own dialog pulls any focus outside it back in, except from a modal that takes it back in that same moment. A
 * panel over one does, so it can be typed in: once for each focus it gets, so two that both pull never go on.
 */
let had: El | null = null, taking = false;
const hold = (e: { target: unknown }) => {
  if (taking) return;
  const at = e.target as El | null, back = had;
  had = null;
  if (node?.contains(at)) { had = at; setTimeout(() => { if (had === at) had = null; }); return; }
  if (!back || !hostOverlayUp()) return;
  taking = true;
  try { back.focus({ preventScroll: true }); } finally { taking = false; }
};

/** The copy of an Esc on its way to the page, and whether it got here. */
let sent: object | null = null, heard = false;
/**
 * The app closes its top dialog on Esc, and mostly hears the key before any plugin (Paseo 0.15 can hear it after the
 * panel, which then has it as anywhere). With a PR over that dialog the key goes out once
 * more, past the app, which leaves an input method's keys alone: what is over the PR, a comment's box, chosen lines, a
 * recording, a field or the panel takes it as anywhere else. Nobody did: the dialog's own. Another host's copy can have
 * the PR over this one's dialog, so the page says who is asked.
 */
overDialog.esc = () => !!page().esc?.();
const esc = () => {
  const e = (globalThis as { event?: Parameters<typeof escape>[0] & { type: string } }).event;
  if (e?.type !== "keydown" || e.key !== "Escape") return false;
  if (sent || e.repeat && release) return true;
  const w = win()!, d = w.document!;
  if (!shown(node) || covered(d, true)) return false;
  const copy = new (globalThis as unknown as { KeyboardEvent: new (t: string, o: object) => Event }).KeyboardEvent("keydown", { key: e.key, repeat: e.repeat, bubbles: true, cancelable: true });
  Object.defineProperty(copy, "isComposing", { get: () => copy.currentTarget === w });
  sent = copy; heard = false;
  const free = (e.target as EventTarget).dispatchEvent(copy);
  sent = null;
  if (!heard) escape(e);
  return !free || !!release || !!e.repeat || covered(d);
};

// ---------- the surfaces ----------

/** The opener's box and its ancestors' up to `root`, inner first. */
function boxesOf(opener: El | null, root: El | null): Rect[] {
  const out: Rect[] = [];
  for (let n = opener; n && n !== root; n = n.parentElement ?? null) { const b = n.getBoundingClientRect(); if (b.width) out.push(b); }
  return out;
}
type Placed = { id: number; spot: number; at: string; layer: boolean } & ({ dock: Dock } | { float: Float });
const prOf = ({ content: c }: Pick<Open, "content">) => (c.pr ?? c.label).toLowerCase();
/**
 * Where the panel goes. `layer`: drawn in a Layer over the page, beside a surface that has no room of its own; else in
 * its surface, docked or, too narrow for that, floating in it. The two are different places in the document, and a move
 * between them would start the panel over, so the one it opened in (`was`) is its place until it closes.
 */
function arrange(o: Open, view: number, was: Placed | null): Pick<Placed, "layer"> & ({ dock: Dock } | { float: Float }) {
  const frame = o.host.room ? o.host.frame() : null, f = frame?.getBoundingClientRect();
  // Hidden with its tab: it keeps the place it comes back to.
  if (was && !was.layer && !f?.width) return was;
  const inside = !!frame?.contains(o.opener);
  if (frame && f && (was ? !was.layer : inside || !o.opener?.isConnected)) {
    const boxes = inside ? boxesOf(o.opener, frame) : [];
    const column = boxes.filter(b => b.width >= COLUMN_MIN && b.width + PANEL_MIN <= f.width).at(-1);
    const own = (b: Rect) => ({ left: b.left - f.left, right: b.right - f.left });
    const dock = dockPlace(f.width, column ? own(column) : null);
    if (dock) return { layer: false, dock };
    // Opened in a surface narrower than the panel, it goes over the page; one that gets so narrow later keeps it, 16 px narrower than itself.
    const float = floatPlace(boxes.map(own), f.width);
    if (was || (float.width >= PANEL_MIN && !besidePlace(f, view))) return { layer: false, float };
  }
  return { layer: true, float: floatPlace(boxesOf(o.opener?.isConnected ? o.opener : o.beside(), null), view) };
}

function useHost(frame: { current: unknown }, room: boolean, on: boolean, kind?: Host["kind"]) {
  const host = useMemo<Host>(() => ({ frame: () => frame.current as El | null, room, kind }), [frame, room, kind]);
  useLayoutEffect(() => {
    if (!on) return;
    hosts.push(host);
    const w = win();
    if (hosts.length === 1 && w) { w.addEventListener("pointerdown", press, true); w.addEventListener("keydown", press, true); w.addEventListener("keydown", escape, true); w.addEventListener("focusin", hold, true); }
    return () => {
      hosts.splice(hosts.indexOf(host), 1);
      if (!hosts.length && w) { w.removeEventListener("pointerdown", press, true); w.removeEventListener("keydown", press, true); w.removeEventListener("keydown", escape, true); w.removeEventListener("focusin", hold, true); pressed = null; }
      if (open?.host === host) handOn(host);
    };
  }, [host, on]);
  const mine = useSyncExternalStore(subscribe, () => (open?.host === host ? open : null), () => null);
  const view = useWindowDimensions();
  // The surface's width is followed while no PR is open too: one that comes back to an old width is still a change.
  const width = useRef(0);
  const [laid, relay] = useReducer((n: number) => n + 1, 0);
  const at = mine ? `${mine.spot}:${view.width}:${laid}` : "";
  const [placed, setPlaced] = useState<Placed | null>(null);
  // Measured from the view as it is without the panel, before the browser paints. The panel itself stays mounted where
  // it was meanwhile (`measuring`: the view under it lies as if it weren't docked), so a resize keeps its tab, scroll and focus.
  useLayoutEffect(() => { if (mine && !mine.sheet && !mine.content.own) setPlaced(p => ({ ...arrange(mine, view.width, p?.id === mine.id && (p.spot === mine.spot || mine.again) ? p : null), id: mine.id, spot: mine.spot, at })); }, [at]); // eslint-disable-line react-hooks/exhaustive-deps
  const place = placed && mine && placed.id === mine.id && !mine.sheet && !mine.content.own ? placed : null;
  const measuring = !!place && place.at !== at;
  useEffect(() => (mine && place ? settle(mine) : undefined), [place?.at]); // eslint-disable-line react-hooks/exhaustive-deps
  const last = useRef<Open | null>(null);
  useLayoutEffect(() => {
    if (mine) { last.current = mine; return; }
    const was = last.current; last.current = null;
    if (was) restore(was);
  }, [mine]);
  // A surface Paseo hides without unmounting hides the panel inside it. One drawn over the page (a Layer, a sheet, its
  // owner's own dialog) would stay over whatever is shown next, so it closes. Told by its size, which a hidden box loses:
  // an IntersectionObserver says nothing of a chat row that was scrolled off before its tab was hidden.
  const inView = !!place && !place.layer;
  useEffect(() => {
    const RO = (globalThis as { ResizeObserver?: new (f: () => void) => { observe(n: unknown): void; disconnect(): void } }).ResizeObserver;
    const f = mine?.beside();
    if (!mine || !web || !RO || !f) return;
    const gone = () => { if (open?.host === host && !inView && !shown(open.beside())) dropPanel(); };
    gone(); // a chat that left as the panel was handed on: an observer never tells of a box that never had a size
    const o = new RO(gone);
    o.observe(f);
    return () => o.disconnect();
  }, [mine?.beside, host, inView]); // eslint-disable-line react-hooks/exhaustive-deps
  const onLayout = useCallback((w: number) => { if (w === width.current) return; width.current = w; if (open?.host === host) relay(); }, [host]);
  return { mine, place, measuring, onLayout };
}

/** Every surface's root (KeyboardRoom) that brings a theme: it draws the panel, and gives it room when it is docked. */
export function usePrRoom(frame: { current: unknown }, theme: Theme | undefined): PrRoom {
  const { mine, place, measuring, onLayout } = useHost(frame, true, usePrsBeside() && !!theme);
  if (!theme) return { onLayout };
  if (!mine || mine.content.own) return { onLayout };
  if (mine.sheet) return { onLayout, panel: <Sheet theme={theme} open={mine} /> };
  if (!place) return { onLayout };
  if (place.layer && "float" in place) return { onLayout, panel: <Floating theme={theme} open={mine} place={place.float} /> };
  // Docked or floating in the surface, it is the same element, so a resize across the two keeps all it holds.
  const d = "dock" in place ? place.dock : null, width = "dock" in place ? place.dock.width : place.float.width;
  return {
    onLayout, frame: { overflow: "clip" } as object, content: measuring || !d ? undefined : { width: d.content, marginLeft: -d.shift },
    panel: <PanelBox theme={theme} open={mine} width={width} style={[{ zIndex: 40 }, "float" in place ? floating(theme, place.float)
      : { position: "absolute", top: 0, bottom: 0, right: 0, width, backgroundColor: theme.colors.surface0, borderLeftWidth: 1, borderLeftColor: theme.colors.border }]} />,
  };
}

/** The panel for a surface with no KeyboardRoom of its own (a chat card, the pill, the sidebar): always beside it. */
export function PrPanelHost(props: { theme: Theme; kind?: Host["kind"] }) { return usePrsBeside() ? <BesideHost {...props} /> : null; }
function BesideHost({ theme, kind }: { theme: Theme; kind?: Host["kind"] }) {
  const at = useRef<unknown>(null);
  const setFrame = useCallback((n: View | null) => { at.current = boxed((n as unknown as El | null)?.parentElement ?? null); }, []);
  const { mine, place } = useHost(at, false, true, kind);
  return <>
    <View ref={setFrame} style={{ display: "none" }} />
    {!mine || mine.content.own ? null
      : mine.sheet ? <Sheet theme={theme} open={mine} />
      : place && "float" in place ? <Floating theme={theme} open={mine} place={place.float} /> : null}
  </>;
}

/**
 * The client whose chat rows each bring the panel: a row Follow-up draws in a chat (a brief, a card, an answer) has no
 * surface around it, so every timeline renderer is registered with a PrPanelHost beside it, never per card. Paseo drops
 * a row that is scrolled away or that newer ones pushed up, so what stays draws a chat's panel: the composer's item
 * (Paseo 0.20+), else a row of Follow-up's in the sidebar.
 */
const HOSTS: Record<string, Host["kind"]> = { addTimelineRenderer: "chat", addComposerPillItem: "stays", addSidebarHeaderItem: "stays" };
export function withPrPanel(client: PluginClientContext): PluginClientContext {
  return new Proxy(client, { get(target, key, receiver) {
    const value = Reflect.get(target, key, receiver) as unknown, kind = HOSTS[key as string];
    if (!kind || typeof value !== "function") return value;
    return (item: { Component: ComponentType<{ theme: Theme }> }) => {
      const Row = item.Component;
      return (value as (i: unknown) => unknown).call(target, { ...item, Component: (props: { theme: Theme }) => <><PrPanelHost theme={props.theme} kind={kind} /><Row {...props} /></> });
    };
  } });
}

/** Every press that opened a workspace's PR. Each opens it once: only a press opens a PR (`a-pr-opens-beside-its-context`). */
const presses = new WeakSet<object>();
/**
 * A workspace's PR sheet (client/pr-sheet.tsx) in the one panel: its own body, drawn beside the view, redrawn as its
 * owner renders. `key` null: closed. `press`: the owner's state, new for each press, so the open one pressed again is
 * heard, and one kept past its view never opens it again (`beside` with nothing drawn, and the owner told). Not `beside`:
 * its owner draws its own sheet or dialog instead, `own` in a small window or on a phone (else no surface took it); even then it is the one PR open, so another PR replaces it and Back closes it. The owner's dialog
 * closes through `close`, which takes the history entry with it.
 */
export function usePanelSlot(key: string | null, press: object | null, label: string, draw: PanelDraw, onClose: () => void): { beside: boolean; own: boolean; close: () => void } {
  // Settled as the PR opens: a window resized later never draws it another way.
  const as = useRef<{ key: string | null; own: boolean }>({ key: null, own: false });
  if (as.current.key !== key) as.current = { key, own: !!key && sheetWindow() };
  const { own } = as.current;
  // The PR this owner draws itself: only one whose press it has, once it has it. Any other time it draws nothing.
  const [draws, setDraws] = useState<string | null>(null);
  const mine = useRef<PanelContent | null>(null);
  const closed = useRef(onClose); closed.current = onClose;
  const content = () => { const c: PanelContent = { label, pr: key ?? undefined, draw, own, by: press, closed: () => { if (mine.current === c) { mine.current = null; closed.current(); } } }; return c; };
  // The press this one opened. A kept press that opened a PR before (its view, row or popover went, or the PR left) is spent.
  const by = useRef<object | null>(null), spent = () => !!press && presses.has(press) && (!key || by.current !== press);
  useEffect(() => {
    const was = mine.current; mine.current = null;
    // A second live copy of the owner (Paseo can mount a popover's content twice) leaves the press to the one that has it open.
    if (!key || spent()) { by.current = null; setDraws(null); if (key && open?.content.by === press) return; const over = spent(); if (was) closePanel(was); if (over) onClose(); return; }
    if (press) presses.add(by.current = press);
    const c = content(), ok = openPanel(c);
    if (ok) mine.current = c; else if (was) dropPanel(was);
    setDraws(ok && !own ? null : key);
  }, [key, press]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { const was = mine.current; mine.current = null; if (was) dropPanel(was); }, []);
  useEffect(() => { if (!mine.current || own) return; const next = content(); if (updatePanel(mine.current, next)) mine.current = next; });
  return { beside: key ? draws !== key : spent(), own, close: () => { if (mine.current) closePanel(mine.current); else closed.current(); } };
}

function Sheet({ theme, open: o }: { theme: Theme; open: Open }) { return <Press.Provider value={o.press}><PrLinkTheme theme={theme}>{o.content.draw({ width: 390, sheet: true, onClose: close })}</PrLinkTheme></Press.Provider>; }
function Floating({ theme, open: o, place }: { theme: Theme; open: Open; place: Float }) {
  const inset = useTopInset();
  return <Layer animationType="none"><PanelBox theme={theme} open={o} width={place.width} layered style={[floating(theme, place), { top: 8 + inset }]} /></Layer>;
}
const floating = ({ colors: c }: Theme, at: Float) => ({ position: "absolute", top: 8, bottom: 8, left: at.left, width: at.width, overflow: "hidden", borderRadius: 10, backgroundColor: isLight(c) ? c.surface0 : c.surface1, ...raised(c),
  boxShadow: [(raised(c) as { boxShadow?: string }).boxShadow, `0px 12px 32px rgba(0, 0, 0, ${isLight(c) ? 0.14 : 0.45})`].filter(Boolean).join(", ") }) as object;

function PanelBox({ theme, open: o, width, layered = false, style }: { theme: Theme; open: Open; width: number; layered?: boolean; style: object }) {
  const own = useRef<unknown>(null);
  const setBox = useCallback((n: unknown) => {
    // Another box may be up already (another surface's): this one leaving never unnames it.
    if (n) node = n as El; else if (node === own.current) node = null;
    // Paseo 0.22 suspends a chat that is left: React hides what it draws and lets go of its refs, but never touches a
    // Layer, which is elsewhere in the document and would stay over the next screen.
    const layer = layered ? layerRoot((n ?? own.current) as LayerNode) as unknown as { style?: { display: string } } : null;
    if (layer?.style) layer.style.display = n ? "" : "none";
    own.current = n;
    if (n && layered) { passThrough(n); withFont(fontOf(o.host.frame()))(n); }
  }, [layered]); // eslint-disable-line react-hooks/exhaustive-deps
  // Keyboard and screen readers start in the panel, with each PR it opens. A key pressed in it never reaches the view's
  // own keys behind it: React listens on the app's root (and on a Layer's own), under every "document" listener, and
  // stopping its event stops the page's. A key the panel's content takes itself listens in the capture phase (C, pr-review.tsx).
  useEffect(() => { if (focused === o.turn) return; focused = o.turn; (own.current as El | null)?.focus?.({ preventScroll: true }); }, [o.turn]);
  const keys = (e: { key: string; metaKey?: boolean; ctrlKey?: boolean; nativeEvent?: unknown; stopPropagation(): void }) => { if (e.key === "Escape" ? e.nativeEvent === kept : !e.metaKey && !e.ctrlKey) e.stopPropagation(); };
  return <View ref={setBox as never} testID="follow-up-pr-panel" role={"dialog" as never} aria-label={o.content.label}
    {...({ tabIndex: -1, onKeyDown: keys, dataSet: { followPrPanel: "1" } } as object)} style={[{ outlineStyle: "none" } as object, style]}>
    <Press.Provider value={o.press}><PrLinkTheme theme={theme}>{o.content.draw({ width, sheet: false, onClose: close })}</PrLinkTheme></Press.Provider>
  </View>;
}

// ---------- drawing outside the app's root (the panel's Layer, a link's preview) ----------

/** The pointer passes through the Layer's page-wide shield to the page; only the element itself takes it. */
export function passThrough(target: unknown) {
  type N = { parentNode?: N | null; nodeName?: string; style?: Record<string, string> };
  let n = (target as N | null)?.parentNode ?? null;
  while (n && n.nodeName !== "BODY") { if (n.style) n.style.pointerEvents = "none"; n = n.parentNode ?? null; }
  const self = target as N | null; if (self?.style) self.style.pointerEvents = "auto";
}

/** The surface's own font: a Layer portals outside the app's root, where text would fall back to the browser's serif. */
export const fontOf = (n: unknown): string => web && n ? (globalThis as { getComputedStyle?(n: unknown): { fontFamily?: string } }).getComputedStyle?.(n)?.fontFamily ?? "" : "";
/**
 * A ref that puts the app's inherited text styles on the element (web): `font`, and a start alignment, since the portal
 * otherwise inherits the modal's centred text (a fact's value drew in the middle of its row).
 */
export const withFont = (font: string) => (n: unknown) => {
  const style = (n as { style?: { fontFamily?: string; textAlign?: string } } | null)?.style;
  if (!style) return;
  if (font) style.fontFamily = font;
  style.textAlign = "start";
  resetButtons();
};
/**
 * react-native-web draws a Pressable with a button role as a <button>, whose browser default centres its text; the app
 * resets that inside its root, which the portal is outside of (a fact's label and value drew centred in their row).
 * One rule, added once, scoped to the preview, the sheet's body and the panel.
 */
let buttonsReset = false;
function resetButtons() {
  const d = (globalThis as { document?: { createElement?(t: string): { textContent: string; setAttribute(k: string, v: string): void }; head?: { appendChild(n: unknown): void } } }).document;
  if (buttonsReset || !d?.createElement || !d.head) return;
  buttonsReset = true;
  const el = d.createElement("style"); el.setAttribute("data-follow-pr-preview-reset", "");
  el.textContent = "[data-follow-pr-preview] button, [data-follow-pr-sheet] button, [data-follow-pr-panel] button { text-align: inherit; font: inherit; color: inherit; }";
  d.head.appendChild(el);
}
