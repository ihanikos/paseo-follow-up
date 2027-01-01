import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { enterTarget, listMove, overlayOver, ownsKey, surfaceVisible, walkTarget } from "../shared/list-keys";
import { rowDomId } from "./kit";

type Row = { focus(o?: { preventScroll?: boolean }): void; scrollIntoView?(o?: { block?: string }): void };
type Node = { contains(other: unknown): boolean; querySelector?(selector: string): Row | null; checkVisibility?(): boolean; getClientRects?(): { length: number } };
type Target = { tagName?: string; isContentEditable?: boolean; id?: string; closest?(selector: string): unknown } | null;
type DomKey = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat?: boolean; target: unknown; preventDefault(): void; stopPropagation(): void };
type Doc = { body: unknown; activeElement: unknown; visibilityState?: string; querySelector(selector: string): Row | null;
  querySelectorAll?(selector: string): Iterable<Node>;
  addEventListener(t: string, f: (e: DomKey) => void, capture?: boolean): void; removeEventListener(t: string, f: (e: DomKey) => void, capture?: boolean): void };

/**
 * A row menu, its confirm step or a modal dialog over the list: while one is drawn over it, it keeps every key. A
 * non-modal dialog (Home's keys sheet, which S opens and closes) leaves the page its keys; keys typed inside one stay
 * its own (the focus check below).
 */
/** Menus and modal dialogs drawn over a surface (list keys pause under them; so does a held search request). */
export const OVERLAYS = '[role="menu"],[role="alertdialog"],[aria-modal="true"]';

/** Controls whose own keys move or close them: a key pressed inside one is never the surface's. */
const OWN_KEYS = '[role="menu"],[role="alertdialog"],[role="dialog"],[aria-modal="true"],[role="separator"],[role="slider"]';
/** What the keys of a PR's files are heard in: the panel it is open in beside a view, or the Pull requests page. */
export const PANEL = "[data-follow-pr-panel]", FRONT = `${PANEL},[data-testid="follow-up-prs-page"]`;
type Root = Pick<Node, "contains" | "checkVisibility" | "getClientRects"> & { matches?(selector: string): boolean; compareDocumentPosition?(other: unknown): number } | null;
/** The PR panel can stand over the dialog it was opened from: only what comes after it in the page is over it. */
const covered = (doc: Pick<Doc, "querySelectorAll">, root: Root) => overlayOver([...doc.querySelectorAll?.(OVERLAYS) ?? []].filter(n => !root?.matches?.(PANEL) || root.compareDocumentPosition!(n) & 4), root);

/**
 * Whether a key press is this surface's, for every surface with keys of its own (the lists, a review session): pressed
 * inside it, or on the page itself while the surface is in front (`claimBody`); never under a menu or dialog, inside
 * one (unless it is that dialog itself: the PR panel), or on a control whose keys move it (Home's divider: arrows, Home and End resize the pane, never walk the list).
 */
export function keyIsMine(target: Target, root: Root, doc: Pick<Doc, "body" | "visibilityState" | "querySelectorAll">, claimBody: boolean): boolean {
  const own = target?.closest?.(OWN_KEYS);
  if (own && own !== root) return false;
  return ownsKey({ inside: !!target && !!root?.contains(target), onBody: !target || target === doc.body, claimBody,
    visible: claimBody && surfaceVisible(root, doc), overlayOpen: covered(doc, root) });
}
/** Whether a surface may take the focus by itself: it is in front with nothing over it, and focus is nowhere else. */
export function mayTakeFocus(root: Root, doc: Pick<Doc, "body" | "activeElement" | "visibilityState" | "querySelectorAll">): boolean {
  const at = doc.activeElement as Target;
  return surfaceVisible(root, doc) && !covered(doc, root) && (!at || at === doc.body || !!root?.contains(at) && !at.closest?.(OWN_KEYS));
}

export type ListKeysOptions = {
  enabled: boolean;
  /**
   * The rows in the order the list draws them (brief, Overseer, then every row of an open group). A getter is read at
   * the key press (the Pull requests page reads its drawn rows then: folds and pages are its sections' own).
   */
  order: readonly string[] | (() => readonly string[]);
  /**
   * "select": the selection follows the keys (Home: its detail pane follows). "focus": only the focus moves, and Enter
   * opens the row (the sidebar view: opening loads a chat and moves the main pane, so it waits for Enter).
   */
  mode: "select" | "focus";
  selectedKey: string | null;
  /** The surface the keys belong to: they act only while focus is inside it. */
  scope: () => Node | null;
  /**
   * Keys pressed with nothing focused (the page body) are this surface's too: Home, the main screen. Only while its
   * root is on screen: a Home kept mounted behind another tab or chat leaves body keys to what's in front.
   */
  claimBody?: boolean;
  onSelect: (key: string) => void;
  onOpen: (key: string) => void;
  /** S: show this surface's keys (Home's keys sheet). Without it S stays unclaimed. */
  onKeys?: () => void;
  /** A row the virtualized list hasn't drawn yet: scroll it in, so it can take focus. */
  reveal: (key: string) => void;
  /**
   * A surface's own plain keys past the walk (Home's P, the Pull requests page's X, M, A, G, ⇧J/K and Esc), under the
   * same guards: never while typing, never under a menu or dialog, only while the surface owns the key. True when it
   * took the key, which then goes no further.
   */
  onExtra?: (e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat?: boolean }, ctx: { focused: string | null; order: readonly string[] }) => boolean;
};

/**
 * The one keyboard walk for a list of rows (invariant one-keyboard-walk-for-every-list): ↑/↓ and j/k step, Home/End
 * jump, Enter opens. The focus moves with the keys, so the row's focus ring marks it and the browser keeps it in view.
 * Not while typing, except the arrows in the list's own query field (`dataSet={{ listKeys: "1" }}`), which step into
 * the list. Web and desktop only; phones have no hardware-key walk.
 */
export function useListKeys(options: ListKeysOptions): void {
  const ref = useRef(options); ref.current = options;
  useEffect(() => {
    const doc = (globalThis as { document?: Doc }).document;
    if (!options.enabled || Platform.OS !== "web" || !doc) return;
    const onKey = (e: DomKey) => {
      const { mode, selectedKey, scope, claimBody, onSelect, onOpen, onKeys, reveal, onExtra } = ref.current;
      const target = e.target as Target;
      const typing = !!target && (!!target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName ?? ""));
      if (typing && !target?.closest?.("[data-list-keys]")) return;
      if (!keyIsMine(target, scope(), doc, !!claimBody)) return;
      const onBody = !target || target === doc.body;
      const move = listMove(e, typing);
      const order = typeof ref.current.order === "function" ? ref.current.order() : ref.current.order;
      const focused = !typing && target?.id ? order.find(k => rowDomId(k) === target.id) ?? null : null;
      // O is the surface's first: on what is open already it may have more to open.
      if (!move || e.key === "o") {
        if (!typing && onExtra?.(e, { focused, order })) { e.preventDefault(); e.stopPropagation(); return; }
        if (!move) return;
      }
      if (move === "keys") {
        if (!onKeys || typing) return;
        e.preventDefault(); e.stopPropagation(); onKeys();
        return;
      }
      if (move === "open") {
        // A focused row opens itself; on Home, with nothing focused, the selection does (a click, a search or ⌘K pick,
        // coming back). Enter on a header, a chip or a button keeps doing what that control does.
        const open = enterTarget({ focused, selectedKey, mode, onBody });
        if (!open) return;
        e.preventDefault(); e.stopPropagation(); onOpen(open);
        // The sidebar view: if opening the chat left focus nowhere, give it back to the row, so ↓ ↓ Enter keeps
        // walking. If Paseo put it somewhere (the composer), it stays there: never taken back.
        if (mode === "focus") keepWalking(doc, scope() ?? doc, open, reveal);
        return;
      }
      const to = walkTarget({ order, focused, selectedKey, mode, typing, move });
      if (!to) return;
      e.preventDefault(); e.stopPropagation();
      if (mode === "select" && to !== selectedKey) onSelect(to);
      focusRow(scope() ?? doc, to, reveal);
    };
    doc.addEventListener("keydown", onKey, true);
    return () => doc.removeEventListener("keydown", onKey, true);
  }, [options.enabled]);
}

/**
 * Focus a row inside this surface: Home and the sidebar view draw the same rows (the same ids) side by side, so the
 * lookup never leaves the surface's own root.
 */
function keepWalking(doc: Doc, root: Pick<Node, "querySelector">, key: string, reveal: (key: string) => void, waits = [300, 900, 1800]): void {
  const [wait, ...rest] = waits;
  if (wait === undefined) return;
  setTimeout(() => {
    const active = doc.activeElement;
    if (active && active !== doc.body) return;
    focusRow(root, key, reveal);
    keepWalking(doc, root, key, reveal, rest);
  }, wait);
}

export function focusRow(root: Pick<Node, "querySelector">, key: string, reveal: (key: string) => void, tries = 10): void {
  const el = root.querySelector?.(`#${rowDomId(key)}`) ?? null;
  if (el) { el.focus({ preventScroll: true }); el.scrollIntoView?.({ block: "nearest" }); return; }
  if (tries === 10) reveal(key);
  if (tries > 0) requestAnimationFrame(() => focusRow(root, key, reveal, tries - 1));
}
