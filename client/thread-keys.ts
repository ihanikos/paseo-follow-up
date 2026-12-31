import { useEffect, useRef, useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { PANEL, keyIsMine } from "./list-keys";

/**
 * The keys of the threads that stand in the code (invariant `threads-stand-on-their-line`): N and Shift N go to the next
 * and the one before (client/pr-files-all.tsx), Enter replies and E resolves on the one they are on. That one has the
 * focus, so Tab goes on from it and a press elsewhere ends it.
 */
type El = { id: string; isConnected: boolean; style: { outline: string; outlineOffset: string }; closest(s: string): El | null; hasAttribute(n: string): boolean; setAttribute(n: string, v: string): void; focus(o: { preventScroll: boolean }): void; addEventListener(t: "blur", f: () => void, o: { once: boolean }): void };
type Key = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; target: unknown; currentTarget: unknown; preventDefault(): void };
type Doc = { body: unknown; activeElement: El | null; getElementById(id: string): El | null; addEventListener(t: string, f: (e: Key) => void, capture?: boolean): void; removeEventListener(t: string, f: (e: Key) => void, capture?: boolean): void };
const doc = () => (globalThis as unknown as { document: Doc }).document;
const WEB = Platform.OS === "web", ID = "follow-up-line-";
const plain = (e: Key) => !e.metaKey && !e.ctrlKey && !e.altKey;

/** The thread the keys were on last: what it is drawn as changes (resolved, replying), and the focus goes with it. */
let last: string | null = null;
/** The thread that has the focus, else the last one while nothing else has it. */
export function threadOn(): string | null {
  const at = doc().activeElement, box = at?.closest(`[id^="${ID}"]`);
  return box ? box.id.slice(ID.length) : last;
}
/** The thread or comment whose field has the cursor: it stays drawn, so a word typed there goes nowhere else. */
export function typingIn(): string | null {
  const at = doc().activeElement as El & { tagName?: string } | null;
  return at?.tagName === "TEXTAREA" ? at.closest(`[id^="${ID}"]`)?.id.slice(ID.length) ?? null : null;
}
/** Puts the keys on a thread that is drawn; `write`: the cursor in its open field. */
export function landOn(id: string, color: string, write = false): void {
  const el = doc().getElementById(ID + id); if (!el) return;
  last = id;
  const field = write ? (el as unknown as { querySelector(q: string): El | null }).querySelector("textarea") : null; if (field) { field.focus({ preventScroll: true }); return; }
  if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
  el.focus({ preventScroll: true });
  el.style.outline = `2px solid ${color}`; el.style.outlineOffset = "-1px";
  el.addEventListener("blur", () => { el.style.outline = ""; }, { once: true });
}

/** Something in the code that was asked for elsewhere on the page, until the files' diffs have it on screen. */
type Ask = { key: string; id: string; write?: boolean; /** A box that was put away and is to be opened first. */ put?: object };
let ask: Ask | null = null; const hears = new Set<() => void>();
const say = (a: Ask | null) => { ask = a; for (const f of [...hears]) f(); };
/** Goes to a thread or an unsent comment in a PR's code; `write`: to go on writing in its open box. */
export const askLine = (key: string, id: string, write = false, put?: object) => say({ key, id, write, ...(put ? { put } : {}) });
/** Asks for the first thread that isn't resolved, wherever it stands: the pane knows (client/prs.tsx). */
export const FIRST_OPEN = "first-open";
export const askDone = () => { if (ask) say(null); };
/** What was asked for on this PR; a second press asks again. */
export const useAsked = (key: string): Ask | null => { const a = useSyncExternalStore(f => { hears.add(f); return () => { hears.delete(f); }; }, () => ask, () => null); return a?.key === key ? a : null; };

/** N and Shift N while the files are in front; never while typing. `touched`: the reader scrolls or presses. */
export function useThreadSteps(page: () => unknown, step: (by: 1 | -1) => void, touched: () => void): void {
  const now = useRef({ page, step, touched }); now.current = { page, step, touched };
  useEffect(() => {
    if (!WEB) return;
    const hear = (e: Key) => {
      const t = e.target as { tagName?: string; isContentEditable?: boolean } | null, root = now.current.page() as { closest(s: string): unknown } | null;
      if (e.key.toLowerCase() !== "n" || !plain(e)) { if (e.key !== "Shift") now.current.touched(); return; }
      if (!root || root.closest('[aria-hidden="true"]') || t?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName ?? "") || !keyIsMine(t as never, root as never, doc() as never, true)) return;
      e.preventDefault(); now.current.step(e.shiftKey ? -1 : 1);
    };
    // The PR panel lets no key pressed in it on to the page: its own files hear those on the way down.
    const inPanel = (e: Key) => { const at = (e.target as El | null)?.closest?.(PANEL); if (at && at === now.current.page()) hear(e); };
    const touch = () => { last = null; now.current.touched(); }, d = doc();
    d.addEventListener("keydown", hear); d.addEventListener("keydown", inPanel, true); d.addEventListener("pointerdown", touch); d.addEventListener("wheel", touch);
    return () => { d.removeEventListener("keydown", hear); d.removeEventListener("keydown", inPanel, true); d.removeEventListener("pointerdown", touch); d.removeEventListener("wheel", touch); };
  }, []);
}

/** Enter and E on a thread's own box; null: not offered. `drawn`: what it is drawn as, so the keys stay on it when that changes. */
export function useThreadKeys(id: string, drawn: string, color: string, on: { reply: (() => void) | null; flip: (() => void) | null } | null): object {
  const was = useRef(drawn);
  useEffect(() => {
    if (was.current === drawn) return; was.current = drawn;
    if (WEB && last === id && [null, doc().body].includes(doc().activeElement)) landOn(id, color);
  }, [drawn, id, color]);
  if (!WEB || !on) return {};
  return { onKeyDown: (e: Key) => {
    if (e.target !== e.currentTarget || !plain(e) || e.shiftKey) return;
    const act = e.key === "Enter" ? on.reply : e.key.toLowerCase() === "e" ? on.flip : null;
    if (act) { e.preventDefault(); act(); }
  } };
}
