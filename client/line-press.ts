import { useEffect, useLayoutEffect, useRef } from "react";
import { Platform } from "react-native";
import { keyIsMine } from "./list-keys";
import { commentable, pickLines, sideOf, type Picked, type Spot } from "../shared/line-notes";
import type { PatchLine } from "../shared/pr-inbox";

/**
 * Choosing lines of code to comment on, in the files' diffs (invariant 1465.6). The plus beside a line, or a drag from it
 * for several (Shift: from the last one); the code itself is for reading, and text selected in it offers a comment (`client/code-selection.tsx`). In a review session
 * ↑ and ↓ walk the lines, Shift takes several and Enter writes there. On a phone a long press. Every line says which it is (`data-ln`, its side and
 * place in the patch), and what is chosen is painted on the page itself: no line is drawn again for it.
 */
export type LineWriting = {
  /** Opens the box there; on a phone, held lines offer it first and "write" opens it. Words waiting in one come along, or with "new" are put away for another. Null: GitHub takes no comment on the lines, which it says. */ open: (p: Picked | null, how?: "write" | "new") => void;
  /** Esc: whether there was a box to close. */ close: () => boolean; /** The open box's lines. */ on: Picked | null;
};
type Rect = { top: number; bottom: number };
type El = { closest(q: string): El | null; getAttribute(n: string): string | null; setAttribute(n: string, v: string): void; removeAttribute(n: string): void; getBoundingClientRect(): Rect; querySelectorAll(q: string): Iterable<El>; blur(): void; textContent: string | null };
type Ev = { target: El | null; clientX: number; clientY: number; button: number; key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; preventDefault(): void; stopImmediatePropagation(): void };
type Hear = (type: string, f: (e: Ev) => void, o?: boolean) => void;
type Page = { document: { body: unknown; activeElement: El | null; head: { appendChild(n: unknown): void }; createElement(t: "style"): El & { id: string }; getElementById(id: string): El | null; elementFromPoint(x: number, y: number): El | null }; getSelection(): { removeAllRanges(): void } | null; addEventListener: Hear; removeEventListener: Hear };
const page = globalThis as unknown as Page;
const WEB = Platform.OS === "web";
/** How long a finger stays down, and how far it may move meanwhile. */
export const HOLD_MS = 420, HOLD_PX = 8;

export type At = Spot;
export const atOf = (e: El | null | undefined): At | null => {
  const el = e?.closest("[data-ln]"), path = el?.closest("[data-path]")?.getAttribute("data-path"); if (!el || !path) return null;
  const [side, i] = el.getAttribute("data-ln")!.split(" "); return { path, side: side as At["side"], i: Number(i) };
};

/** In the same column of the same file. */
const beside = (a: At | null | undefined, b: At) => a?.path === b.path && a.side === b.side;

export function useLinePress(root: { current: unknown }, on: LineWriting | null, o: { /** A file's patch as drawn. */ lines: (path: string) => readonly PatchLine[] | undefined; /** The part of the screen code is read in. */ screen: () => Rect;
  scroll: (by: number) => void; /** ↑ and ↓ are this page's to walk with. */ walks: boolean; compact: boolean; accent: string; /** On the accent. */ ink: string; tint: string }): { /** `away`: the reader went to another place. */ clear: (away?: boolean) => void } {
  const now = useRef({ on, o }); now.current = { on, o };
  /** Chosen and not written on yet: from where, to where. */
  const cur = useRef<{ from: At; to: At; p: Picked } | null>(null);
  /** Where the last box opened: the arrows go on from there. */
  const seat = useRef<At | null>(null);
  /** The last line whose plus was pressed. */
  const first = useRef<At | null>(null);
  const pick = (a: At, b: At): Picked | null => { const lines = now.current.o.lines(a.path); return lines ? pickLines(a.path, lines, a.side === "both" ? sideOf(lines, a.i, b.i) : a.side, a.i, b.i) : null; };
  const paint = () => {
    const el = root.current as El | null; if (!WEB || !el) return;
    for (const x of el.querySelectorAll("[data-on]")) x.removeAttribute("data-on");
    const p = cur.current?.p ?? now.current.on?.on, lines = p && now.current.o.lines(p.path); if (!p || !lines) return;
    for (const x of el.querySelectorAll("[data-ln]")) {
      const at = atOf(x)!, n = lines[at.i]?.[p.side];
      if (at.path === p.path && (at.side === "both" || at.side === p.side) && n != null && n >= (p.from ?? p.line) && n <= p.line) x.setAttribute("data-on", "");
    }
  };
  const set = (from: At, to = from) => { const p = pick(from, to); if (p) { seat.current = to; cur.current = { from, to, p }; paint(); } return p; };
  const clear = (away = false) => { if (away) seat.current = first.current = null; if (cur.current) { cur.current = null; paint(); } };
  useLayoutEffect(paint);
  const { accent, ink, tint } = o;
  useEffect(() => {
    if (!WEB || !on) return;
    let st = page.document.getElementById("follow-up-lines"); if (!st) { const s = page.document.createElement("style"); s.id = "follow-up-lines"; page.document.head.appendChild(s); st = s; }
    // Paseo's page sets a font on every field.
    st.textContent = `#follow-up-line-code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace!important}[data-ln][data-on]{box-shadow:inset 3px 0 ${accent};background-image:linear-gradient(${tint},${tint})!important}[data-write] [data-ln]{cursor:text}[data-write] [data-no]{cursor:pointer;position:relative}`
      + `@media(hover:hover){[data-write] [data-ln]:hover>[data-no]::before{content:"";position:absolute;right:3px;top:calc(.5lh - 8px);width:16px;height:16px;border-radius:4px;background:linear-gradient(${ink} 0 0) center/10px 2px no-repeat,linear-gradient(${ink} 0 0) center/2px 10px no-repeat,${accent}}}@media(hover:none){[data-write] [data-ln]{user-select:none;-webkit-touch-callout:none}}`;
  }, [!on, accent, ink, tint]);
  useEffect(() => {
    const el = root.current as (El & Page) | null; if (!WEB || !on || !el) return;
    let drag: At | null = null, held: ReturnType<typeof setTimeout> | undefined, start = { x: 0, y: 0 };
    const go = (p: Picked | null) => { cur.current = null; paint(); page.getSelection()?.removeAllRanges(); now.current.on?.open(p); };
    const down = (e: Ev) => {
      const at = atOf(e.target); start = { x: e.clientX, y: e.clientY }; if (!at || e.button) return;
      if (now.current.o.compact) { held = setTimeout(() => go(pick(at, at)), HOLD_MS); return; }
      if (e.target!.closest("[data-no]")) {
        const was = cur.current?.from ?? first.current; e.preventDefault(); cur.current = null;
        first.current = drag = e.shiftKey && beside(was, at) ? was! : at; set(drag, at);
      }
    };
    const move = (e: Ev) => {
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > HOLD_PX) clearTimeout(held);
      const to = drag && atOf(page.document.elementFromPoint(e.clientX, e.clientY));
      if (to && beside(drag, to) && to.i !== cur.current?.to.i) set(drag!, to);
    };
    const up = () => {
      clearTimeout(held);
      if (drag) { drag = null; go(cur.current?.p ?? null); }
    };
    const stop = () => { clearTimeout(held); if (drag) { drag = null; clear(); } };
    el.addEventListener("pointerdown", down); page.addEventListener("pointermove", move); page.addEventListener("pointerup", up); page.addEventListener("pointercancel", stop);
    return () => { stop(); el.removeEventListener("pointerdown", down); page.removeEventListener("pointermove", move); page.removeEventListener("pointerup", up); page.removeEventListener("pointercancel", stop); };
  }, [!on]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!WEB || !on || o.compact) return;
    /** One stop a row: the code as it is now, or the old code where nothing stands beside it. */
    const stops = () => {
      const out: { at: At; el: El; r: Rect }[] = [], seen = new Map<string, boolean[]>();
      for (const el of (root.current as El).querySelectorAll("[data-ln]")) {
        const at = atOf(el); if (!at) continue;
        let ok = seen.get(at.path); if (!ok) seen.set(at.path, ok = commentable(now.current.o.lines(at.path) ?? []));
        const r = el.getBoundingClientRect(), was = out[out.length - 1];
        if (was && was.at.path === at.path && was.r.top === r.top) { if (ok[at.i]) out[out.length - 1] = { at, el, r }; } else if (ok[at.i]) out.push({ at, el, r });
      }
      return out;
    };
    const walk = (e: Ev): boolean => {
      const step = e.key === "ArrowDown" ? 1 : -1, all = stops(), { top, bottom } = now.current.o.screen(), was = cur.current, sat = was?.to ?? seat.current;
      const thread = page.document.activeElement?.closest('[id^="follow-up-line-"]') ?? null, t = thread?.getBoundingClientRect();
      let i = sat && !thread ? all.findIndex(x => x.at.path === sat.path && x.at.i === sat.i && (!!was || x.r.top >= top && x.r.bottom <= bottom)) : -1;
      if (i >= 0) i += step;
      else if (step > 0) i = all.findIndex(x => x.r.top >= (t ? t.bottom - 1 : top));
      else for (let k = all.length - 1; k >= 0 && i < 0; k--) if (all[k]!.r.bottom <= (t ? t.top + 1 : bottom)) i = k;
      const to = all[i];
      // No code on the screen yet: the page scrolls, as it does everywhere else.
      if (!to || !was && (to.r.top > bottom || to.r.bottom < top)) return !!was;
      if (e.shiftKey && was) {
        const from = was.from, lines = now.current.o.lines(from.path); if (to.at.path !== from.path || !lines) return true;
        set({ ...from, side: from.side === "both" ? "both" : was.p.side }, { ...to.at });
      } else set(to.at);
      if (thread) page.document.activeElement?.blur();
      if (to.r.top < top + 40) now.current.o.scroll(to.r.top - top - 40); else if (to.r.bottom > bottom - 120) now.current.o.scroll(to.r.bottom - bottom + 120);
      return true;
    };
    const hear = (e: Ev) => {
      const t = e.target, tag = t as unknown as { tagName?: string; isContentEditable?: boolean } | null, front = (root.current as El | null)?.closest('[data-testid="follow-up-prs-page"]') ?? root.current;
      if (!root.current || (root.current as El).closest('[aria-hidden="true"]') || e.metaKey || e.ctrlKey || e.altKey || tag?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tag?.tagName ?? "") || !keyIsMine(t as never, front as never, page.document as never, true)) return;
      const done = e.key === "Escape" ? cur.current ? (clear(), true) : !!now.current.on?.close()
        : e.key === "Enter" ? !!cur.current && !t?.closest('[role="button"],[id^="follow-up-line-"]') && (now.current.on?.open(cur.current.p), clear(), true)
        : (e.key === "ArrowDown" || e.key === "ArrowUp") && now.current.o.walks && walk(e);
      if (done) { e.preventDefault(); e.stopImmediatePropagation(); }
    };
    page.addEventListener("keydown", hear, true);
    return () => page.removeEventListener("keydown", hear, true);
  }, [!on, o.compact]); // eslint-disable-line react-hooks/exhaustive-deps
  return { clear };
}
