/**
 * The DOM side of client/hover-title.ts (an icon-only control says what it is on hover), pure so it is tested without a
 * renderer. The words go on the node as `data-hover-label` (what a scene or a test reads back) and Follow-up draws them
 * itself on hover (wireHoverLabel), never as a native `title`: Paseo's desktop window draws no tooltip for one (2026-12-21,
 * the developer on 2.10.0-beta.3: hovering the Assistant's source icons "shows nothing"), and Paseo's own controls draw
 * their own Tooltip too. A stale native title is taken away, so a browser never draws a second box. No text takes the
 * words away, so a stale one never lingers.
 */
export type TitleNode = { setAttribute?(k: string, v: string): void; removeAttribute?(k: string): void; getAttribute?(k: string): string | null };
export const HOVER_ATTR = "data-hover-label";

export function applyTitle(node: TitleNode | null | undefined, text: string | null | undefined): void {
  if (!node) return;
  const t = text?.trim();
  if (node.getAttribute?.("title") != null) node.removeAttribute?.("title");
  if (t) { if (node.getAttribute?.(HOVER_ATTR) !== t) node.setAttribute?.(HOVER_ATTR, t); }
  else node.removeAttribute?.(HOVER_ATTR);
}

/** How long a pointer rests on a control before its label shows, as a native tooltip waits. */
export const HOVER_DELAY_MS = 450;
type PointerLike = { pointerType?: string };
export type HoverNode = TitleNode & {
  addEventListener?(type: string, f: (e: PointerLike) => void): void;
  removeEventListener?(type: string, f: (e: PointerLike) => void): void;
  getBoundingClientRect?(): { left: number; top: number; right: number; bottom: number };
  matches?(selector: string): boolean;
  isConnected?: boolean;
};
export type HoverTimers = { set(f: () => void, ms: number): unknown; clear(id: unknown): void };
const REAL_TIMERS: HoverTimers = { set: (f, ms) => setTimeout(f, ms), clear: id => clearTimeout(id as ReturnType<typeof setTimeout>) };

const rectOf = (n: HoverNode): LabelRect | null => {
  const r = n.getBoundingClientRect?.();
  return r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null;
};
const safeMatches = (n: HoverNode, q: string) => { try { return !!n.matches?.(q); } catch { return false; } };

/** The words each control was pressed with, until the pointer leaves: a press redraws its control, whose fresh wiring still finds the pointer on it. */
const pressed = new WeakMap<HoverNode, string>();

/**
 * Shows a control's words against it while a pointer rests on it (after HOVER_DELAY_MS) or while it has keyboard focus,
 * and hides them when the pointer leaves, presses, scrolls or the focus moves on. A touch never shows them here (the
 * long-press does). Returns the cleanup: it stops listening and, a tick later, hides the words unless the control is
 * still on screen under the pointer (a re-render hands the same node to a fresh wiring, which keeps the label up). Pressed,
 * the same words stay away until the pointer comes back; new ones (Copied) still show.
 */
export function wireHoverLabel(node: HoverNode, text: string, show: (text: string, box: LabelRect | null) => void, hide: (text: string) => void, timers: HoverTimers = REAL_TIMERS): () => void {
  let wait: unknown = null;
  const cancel = () => { if (wait != null) { timers.clear(wait); wait = null; } };
  const later = () => { cancel(); wait = timers.set(() => { wait = null; show(text, rectOf(node)); }, HOVER_DELAY_MS); };
  const enter = (e: PointerLike) => { if (e?.pointerType !== "touch") later(); };
  const hush = () => { cancel(); hide(text); }, leave = () => { pressed.delete(node); hush(); }, press = () => { pressed.set(node, text); hush(); };
  const focus = () => { if (safeMatches(node, ":focus-visible")) { cancel(); show(text, rectOf(node)); } };
  const on: [string, (e: PointerLike) => void][] = [["pointerenter", enter], ["pointerleave", leave], ["pointerdown", press], ["pointercancel", hush], ["wheel", hush], ["focus", focus], ["blur", hush]];
  for (const [k, f] of on) node.addEventListener?.(k, f);
  if (pressed.get(node) !== text && safeMatches(node, ":hover")) later();
  return () => {
    cancel();
    for (const [k, f] of on) node.removeEventListener?.(k, f);
    timers.set(() => { if (node.isConnected === false || !safeMatches(node, ":hover")) hide(text); }, 0);
  };
}

/** The DOM a long-press label needs: a body to hang one element on, last, so it sits above every open layer. */
export type LabelEl = { id: string; textContent: string | null; style: { cssText: string; opacity: string }; setAttribute(name: string, value: string): void; getBoundingClientRect?(): { width: number; height: number } };
export type LabelDoc = { getElementById(id: string): LabelEl | null; createElement(tag: string): LabelEl; body: { appendChild(el: LabelEl): unknown } | null };

export const LABEL_ID = "follow-up-label-tip";

/**
 * The label's colours: a solid inverse fill (the theme's foreground, its text the page's surface), a thin border and a
 * shadow, so it reads as raised above whatever it covers (the composer) in both themes. Never translucent: the
 * composer's placeholder showed through a 94 % fill on dark (2026-12-17).
 */
/** `fontPx`: the text size at the surface's Interface size (useScaledSize(13)); 13 when not given. */
export type LabelPalette = { fill: string; text: string; border: string; fontPx?: number };
export const DEFAULT_LABEL_PALETTE: LabelPalette = { fill: "#f4f4f5", text: "#18181b", border: "rgba(0,0,0,.18)" };
export const labelPalette = (c: { foreground: string; surface0: string; border: string }): LabelPalette =>
  ({ fill: c.foreground, text: c.surface0, border: c.border });
export const LABEL_SHADOW = "0 6px 20px rgba(0,0,0,.35), 0 1px 3px rgba(0,0,0,.25)";

/** A control's box in window coordinates. */
export type LabelRect = { left: number; top: number; right: number; bottom: number };
export type LabelSize = { width: number; height: number };
/** How close a label sits to its control (invariant 1009, after 1015's rule for the PR preview). */
export const LABEL_GAP = 2;
export const LABEL_TOUCH_PX = 3;
const LABEL_MARGIN = 8;

/**
 * Where a long-press label goes: against the control it names, centred on it, under it, or above it when there's no
 * room under it and more above; moved sideways only to stay inside the window. Never over the control, never at the
 * bottom of the screen (2026-12-17 review of the phone shot, after the developer's ruling for the PR preview: "make
 * it be next to the link").
 */
export function labelPlace(control: LabelRect, size: LabelSize, view: LabelSize): { left: number; top: number; side: "below" | "above" } {
  const room = Math.max(0, view.width - 2 * LABEL_MARGIN);
  const centre = (control.left + control.right) / 2 - size.width / 2;
  const left = size.width >= room ? Math.max(0, (view.width - size.width) / 2) : Math.max(LABEL_MARGIN, Math.min(centre, view.width - LABEL_MARGIN - size.width));
  const below = view.height - control.bottom - LABEL_GAP;
  const above = control.top - LABEL_GAP;
  return below < size.height && above > below
    ? { left, top: Math.max(0, control.top - LABEL_GAP - size.height), side: "above" }
    : { left, top: Math.min(control.bottom + LABEL_GAP, Math.max(0, view.height - size.height)), side: "below" };
}

/** Whether a label's box touches or overlaps its control's, within LABEL_TOUCH_PX. */
export function labelTouches(control: LabelRect, box: LabelRect, slop = LABEL_TOUCH_PX): boolean {
  const dx = Math.max(box.left - control.right, control.left - box.right, 0);
  const dy = Math.max(box.top - control.bottom, control.top - box.bottom, 0);
  return dx <= slop && dy <= slop;
}

const labelCss = (p: LabelPalette) => "position:fixed;box-sizing:border-box;max-width:min(320px, calc(100vw - 16px));padding:8px 12px;border-radius:8px;" +
  `background:${p.fill};color:${p.text};border:1px solid ${p.border};box-shadow:${LABEL_SHADOW};` +
  `font:500 ${p.fontPx ?? 13}px/1.35 system-ui,-apple-system,sans-serif;text-align:center;z-index:2147483647;` +
  "pointer-events:none;transition:opacity .15s;";
/** No control to stand by (a label shown without one): bottom centre, the old place. */
const LOOSE = "left:50%;bottom:calc(24px + env(safe-area-inset-bottom));transform:translateX(-50%);";

/**
 * Draws a long-press label on the web: one element of its own, appended to the end of the body each time, so it is
 * above any dialog or viewer (a React Native Modal portals to the body too) and outside the clipped root a surface
 * sits in. It is not a toast, so it never takes a toast's place (an Undo stays) and is never dropped at the toast
 * limit. Returns the element, so the caller can fade it out.
 */
export function drawLabel(doc: LabelDoc, text: string, palette: LabelPalette = DEFAULT_LABEL_PALETTE, control?: LabelRect | null, size?: LabelSize): LabelEl | null {
  if (!doc.body) return null;
  const el = doc.getElementById(LABEL_ID) ?? doc.createElement("div");
  el.id = LABEL_ID;
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");
  el.textContent = text;
  const g = globalThis as { innerWidth?: number; innerHeight?: number };
  if (!control || !g.innerWidth || !g.innerHeight) {
    el.style.cssText = labelCss(palette) + LOOSE;
    el.style.opacity = "1";
    doc.body.appendChild(el);
    return el;
  }
  // Laid out once out of sight to read its size, then placed against the control.
  el.style.cssText = labelCss(palette) + "left:0px;top:0px;visibility:hidden;";
  doc.body.appendChild(el);
  const r = size ?? el.getBoundingClientRect?.() ?? { width: 0, height: 0 };
  const at = labelPlace(control, { width: r.width, height: r.height }, { width: g.innerWidth, height: g.innerHeight });
  el.style.cssText = labelCss(palette) + `left:${Math.round(at.left)}px;top:${Math.round(at.top)}px;`;
  el.style.opacity = "1";
  return el;
}

/**
 * What a control with a hint says on hover and long-press (invariant 1009): its hint, after its label when the control
 * is icon-only (the label then isn't drawn). Null when there is no hint.
 */
export function hintTitleText(label: string | null | undefined, hint: string | null | undefined): string | null {
  const h = hint?.trim();
  if (!h) return null;
  const l = label?.trim().replace(/[.\s]+$/, "");
  return l ? `${l}. ${h}` : h;
}
