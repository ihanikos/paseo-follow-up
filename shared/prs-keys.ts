/**
 * The Pull requests page's keys (desktop and web; docs/prs.md#keys, invariant 370), the one list its keys sheet draws
 * and its handler reads. The walk itself (↑/↓, J/K, Home/End, ↵/O, S) is Home's (`listMove`, shared/list-keys.ts); the
 * page adds selection, its two row actions, the next section and Esc. Pure, so tests run it without a DOM.
 */
import type { ListKeyEvent } from "./list-keys";
import { batchOf, type BatchAction, type Inbox } from "./pr-inbox";
import { prRef } from "./forge";
import { english } from "./i18n";
import { copyLinkLabel } from "./pr-menu";

export type PrsKeyAction = "search" | "walk" | "review" | "edge" | "section" | "open" | "select" | "extend" | "merge" | "approve" | "comment" | "box" | "close" | "clear" | "copy" | "site" | "thread" | "answer" | "keys";

/**
 * Every key the page handles, in the sheet's order. `combos` in Paseo's spelling, checked against PASEO_BOUND
 * (tests/prs-keys.test.ts); `when` is the state the key works in, and the sheet lists a key only then.
 */
export const PRS_KEYS: readonly { key: string; what: string; action: PrsKeyAction; combos: readonly string[]; when?: "rows" | "review" | "sections" | "pane" | "target" | "selection" | "merge" | "approve" | "quote" | "image" | "threads" }[] = [
  { key: "↑ ↓ / J K", what: "Move through the list", action: "walk", combos: ["ArrowUp", "ArrowDown", "J", "K"], when: "rows" },
  { key: "Home / End", what: "First or last row", action: "edge", combos: ["Home", "End"], when: "rows" },
  { key: "G", what: "Next section", action: "section", combos: ["G"], when: "sections" },
  { key: "R", what: "Review the PRs that wait for you", action: "review", combos: ["R"], when: "review" },
  { key: "↵ / O", what: "Open it in the pane", action: "open", combos: ["Enter", "O"], when: "rows" },
  { key: "X", what: "Select it", action: "select", combos: ["X"], when: "rows" },
  { key: "⇧J ⇧K", what: "Extend the selection", action: "extend", combos: ["Shift+J", "Shift+K"], when: "rows" },
  { key: "⇧click", what: "Select every row up to it", action: "extend", combos: [], when: "rows" },
  { key: "M", what: "Merge", action: "merge", combos: ["M"], when: "merge" },
  { key: "A", what: "Approve", action: "approve", combos: ["A"], when: "approve" },
  // Text selected in the pane's description (invariant 384): C opens the comment composer under it, as its button does.
  { key: "C", what: "Comment on the selected text", action: "comment", combos: ["C"], when: "quote" },
  // A description image open in the pane's viewer: B drops a box, arrows move it, ⇧ arrows resize it, Enter comments.
  { key: "B", what: "Draw a box on the image", action: "box", combos: ["B"], when: "image" },
  // The open PR's link, else the cursor's row's (2026-12-20): Copy link's own URL (Graphite's where the repository ships
  // there) and its toast. With ⌘F, the page's only modifier keys: combos Paseo doesn't bind (PASEO_BOUND).
  { key: "⌘⇧C", what: "Copy link", action: "copy", combos: ["Cmd+Shift+C", "Ctrl+Shift+C"], when: "target" },
  { key: "O / ⇧O", what: "Open its site, ⇧ the other one", action: "site", combos: ["O", "Shift+O"], when: "pane" },
  { key: "N / ⇧N", what: "Next or previous open thread in the files", action: "thread", combos: ["N", "Shift+N"], when: "threads" },
  { key: "↵ / E", what: "On a thread: reply or resolve", action: "answer", combos: ["Enter", "E"], when: "threads" },
  { key: "Esc", what: "Close the pane", action: "close", combos: ["Escape"], when: "pane" },
  { key: "Esc", what: "Clear the selection", action: "clear", combos: ["Escape"], when: "selection" },
  // ⌘F too (2026-12-22): findKey and findOwner below say when it is the page's.
  { key: "⌘F or /", what: "Search the list", action: "search", combos: ["Cmd+F", "Ctrl+F", "/"], when: "rows" },
  { key: "S", what: "Show the keys", action: "keys", combos: ["S"] },
];

/** The page's own keys, past the shared walk: what a key does, or null (another control's, or nothing). */
export type PrsKey = "search" | "select" | "extend-next" | "extend-prev" | "merge" | "approve" | "section" | "review" | "site" | "esc";

/**
 * Which page key an event is. Plain keys only (Shift for the two extends); never with ⌘, Ctrl or Alt, which stay
 * Paseo's, and never while typing: a field keeps its letters and its Esc.
 */
export function prsKey(e: ListKeyEvent, typing: boolean): PrsKey | null {
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return null;
  if (e.shiftKey) return e.key === "J" || e.key === "j" ? "extend-next" : e.key === "K" || e.key === "k" ? "extend-prev" : e.key === "O" || e.key === "o" ? "site" : null;
  switch (e.key) {
    case "/": return "search";
    case "x": return "select";
    case "m": return "merge";
    case "a": return "approve";
    case "g": return "section";
    case "r": return "review";
    case "o": return "site";
    case "Escape": return "esc";
    default: return null;
  }
}

/** The rows between two (both included), in the list's order; [] when either left the list. */
export function rangeKeys(order: readonly string[], a: string, b: string): string[] {
  const i = order.indexOf(a); const j = order.indexOf(b);
  if (i < 0 || j < 0) return [];
  return order.slice(Math.min(i, j), Math.max(i, j) + 1);
}

/**
 * A range select (Shift+J/K, Shift+click): what was selected when the range started (`base`) plus every row from the
 * anchor to `to`. Moving back toward the anchor gives rows up again; the base stays. In the list's order.
 */
export function extendSelection(input: { order: readonly string[]; base: readonly string[]; anchor: string; to: string }): string[] {
  const { order, base, anchor, to } = input;
  const take = new Set([...base, ...rangeKeys(order, anchor, to)]);
  const inOrder = order.filter(k => take.has(k));
  // A selected row the list no longer draws (another page of a section) stays selected.
  return [...inOrder, ...base.filter(k => !order.includes(k))];
}

/**
 * G: the first row of the next section after the cursor's, wrapping to the first section; from no row, the first row.
 * Sections as the list draws them (a folded one has no rows, so it is never a stop).
 */
export function nextSectionKey(rows: readonly { key: string; section: string }[], from: string | null): string | null {
  if (!rows.length) return null;
  const at = from === null ? -1 : rows.findIndex(r => r.key === from);
  if (at < 0) return rows[0]!.key;
  const section = rows[at]!.section;
  const next = rows.slice(at + 1).find(r => r.section !== section);
  return next ? next.key : rows[0]!.section === section ? null : rows[0]!.key;
}

/** What M and A act on: the selection when there is one, else the cursor's row. */
export function keyTargets(selected: readonly string[], cursor: string | null): string[] {
  return selected.length ? [...selected] : cursor ? [cursor] : [];
}

/**
 * M or A: the batch the key runs, the same plan as the batch bar's button and `pr_batch` (batchPlan's rules), or null
 * when none of the targets takes it (the key does nothing, and the sheet leaves it out). A row whose click is still
 * running is never sent twice.
 */
export function keyBatch(action: "merge" | "approve", targets: readonly string[], inbox: Pick<Inbox, "rows" | "stacks">, running: (key: string) => boolean = () => false): BatchAction | null {
  const keys = targets.filter(k => !running(k));
  if (!keys.length) return null;
  return batchOf(keys, inbox).find(b => b.action === action) ?? null;
}

export type PrsKeysState = {
  rows: number; sections: number; pane: boolean; selected: number;
  merge: BatchAction | null; approve: BatchAction | null;
  /** How many PRs a review session has; absent or 0: no session. */ review?: number;
  /** Text is selected in the pane's description: C comments on it. */ quote?: boolean;
  /** A description image is open in the pane's viewer: B draws a box on it. */ image?: boolean;
  /** The cursor's row when nothing is selected (M and A name it). */
  cursor: string | null;
  /** The files on screen have open threads. */ threads?: boolean;
  /** ⌘⇧C's PR (the pane's, else the cursor's) ships through Graphite: the key reads Copy Graphite link, as its button. */ graphite?: boolean;
};

/**
 * The keys sheet: only the keys that work right now. M and A say what they'd do ("Merge #2210", "Merge 4" like the
 * batch bar's button); Esc says what it closes (the pane first).
 */
export function prsKeysSheet(s: PrsKeysState): { title: string; keys: { key: string; what: string }[] }[] {
  const works = (k: typeof PRS_KEYS[number]) => {
    switch (k.when) {
      case undefined: return true;
      case "rows": return s.rows > 0;
      case "review": return !!s.review;
      case "sections": return s.sections > 1;
      case "pane": return s.pane;
      case "target": return s.pane || !!s.cursor;
      case "selection": return !s.pane && s.selected > 0;
      case "merge": return !!s.merge;
      case "approve": return !!s.approve;
      case "quote": return !!s.quote;
      case "image": return !!s.image;
      case "threads": return !!s.threads;
    }
  };
  const named = (k: typeof PRS_KEYS[number]) => {
    if (k.action === "copy") return english(copyLinkLabel(!!s.graphite));
    const b = k.action === "merge" ? s.merge : k.action === "approve" ? s.approve : null;
    if (!b) return k.what;
    return s.selected > 0 ? b.label : `${k.what} ${b.keys.length === 1 ? prRef(b.keys[0]!) : `${b.keys.length}`}`;
  };
  const shown = PRS_KEYS.filter(works);
  const acts = new Set<PrsKeyAction>(["merge", "approve", "copy", "comment", "box", "thread", "answer", "close", "clear"]);
  const rows = (keep: boolean) => shown.filter(k => acts.has(k.action) === keep).map(k => ({ key: k.key, what: named(k) }));
  return [
    { title: "In the list", keys: rows(false) },
    { title: s.selected > 0 ? `On ${s.selected} selected` : "Now", keys: rows(true) },
  ];
}

/** C on a selection in the pane's description (invariant 384): plain c only, never while typing. */
export const commentKey = (e: ListKeyEvent, typing: boolean): boolean => !typing && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === "c";

/** B in the pane's image viewer (invariant 386): plain b only, never while typing (the composer's field). */
export const boxKey = (e: ListKeyEvent, typing: boolean): boolean => !typing && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === "b";

/**
 * Mod+Shift+C (⌘⇧C on a Mac, Ctrl+Shift+C elsewhere): copy the open PR's link. Exact modifiers, so ⌘C stays the
 * browser's copy; it works with focus in the search field too, since no field types it.
 */
export const copyLinkKey = (e: ListKeyEvent, mac: boolean): boolean =>
  !!e.shiftKey && !e.altKey && (mac ? !!e.metaKey && !e.ctrlKey : !!e.ctrlKey && !e.metaKey) && (e.key === "c" || e.key === "C");

/**
 * Mod+F (⌘F on a Mac, Ctrl+F elsewhere): exact modifiers, so ⌘⇧F stays Paseo's. The physical F counts only where the
 * layout types no Latin letter there (Hebrew, Russian), never where it types another one (Dvorak's U).
 */
export const findKey = (e: ListKeyEvent & { code?: string }, mac: boolean): boolean =>
  !e.shiftKey && !e.altKey && (mac ? !!e.metaKey && !e.ctrlKey : !!e.ctrlKey && !e.metaKey)
  && (e.key.toLowerCase() === "f" || e.code === "KeyF" && !/^[a-z]$/i.test(e.key));

/**
 * Whose Mod+F is: the page's search, or whatever else would take it ("other": the browser's find, a chat's, an
 * editor's). The page takes it wherever focus is, the sidebar row that opened it included, except: while it isn't the
 * one on screen, under a menu or dialog, in any field but its own search, and in the PR open beside the list, whose
 * text the browser's find searches. Paseo's desktop app has no find of its own, so there the PR's press searches the
 * list too instead of doing nothing.
 */
export function findOwner(at: { visible: boolean; overlay: boolean; typing: boolean; ownField: boolean; inPane: boolean; desktop: boolean }): "page" | "other" {
  if (!at.visible || at.overlay) return "other";
  if (at.ownField) return "page";
  if (at.typing) return "other";
  return at.inPane && !at.desktop ? "other" : "page";
}
