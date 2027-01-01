import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { findKey, findOwner } from "../shared/prs-keys";
import { overlayOver, surfaceVisible } from "../shared/list-keys";
import { isDesktopApp, isMac } from "../shared/search-key";
import { OVERLAYS } from "./list-keys";
import { EDITOR_SELECTOR } from "./search-key";

type El = { tagName?: string; isContentEditable?: boolean; contains(other: unknown): boolean; closest?(selector: string): unknown; checkVisibility?(): boolean; getClientRects?(): { length: number } };
export type FindEvent = { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat?: boolean; isComposing?: boolean; defaultPrevented?: boolean; target: unknown; preventDefault(): void; stopPropagation(): void };
export type FindDoc = { body: unknown; visibilityState?: string; getSelection?(): { anchorNode: unknown } | null; querySelectorAll(selector: string): Iterable<El>;
  addEventListener(t: "keydown", f: (e: FindEvent) => void, capture?: boolean): void; removeEventListener(t: "keydown", f: (e: FindEvent) => void, capture?: boolean): void };

export type PageFind = {
  /** The page's root, null while it isn't drawn. */ root: () => unknown;
  /** The page's own search field, while it is drawn. */ field: () => unknown;
  /** The PR open beside the list: the test id of its side of the split. */ pane: string;
  /** Opens the search with the caret in it. */ onFind: () => void;
};

/** One key press: who has it (findOwner), and the search opened when the page does. Exported for tests. */
export function pageFindPress(e: FindEvent, find: PageFind, doc: FindDoc, env: { mac: boolean; desktop: boolean }): void {
  if (e.defaultPrevented || e.isComposing || !findKey(e, env.mac)) return;
  const root = find.root() as El | null; const target = e.target as El | null;
  const field = find.field();
  // A click on plain text focuses nothing: the selection's caret says which side of the split it landed on.
  const at = (target && target !== doc.body ? target : doc.getSelection?.()?.anchorNode ?? null) as (El & { parentElement?: El | null }) | null;
  const within = (selector: string) => !!(at?.closest ? at : at?.parentElement)?.closest?.(selector);
  // The PR panel docked in the page (client/pr-panel.tsx) keeps its keys, as a dialog over the page does.
  const owner = findOwner({
    visible: surfaceVisible(root, doc), overlay: overlayOver(doc.querySelectorAll(OVERLAYS), root) || within("[data-follow-pr-panel]"), ownField: !!field && target === field,
    typing: !!target && (!!target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName ?? "") || !!target.closest?.(EDITOR_SELECTOR)),
    inPane: within(`[data-testid="${find.pane}"]`), desktop: env.desktop,
  });
  if (owner !== "page") return;
  // A held key is taken too, or its repeat would open the browser's find over the search.
  e.preventDefault(); e.stopPropagation();
  if (!e.repeat) find.onFind();
}

/**
 * ⌘F (Ctrl+F) on the Pull requests page (invariant 379): one document listener while the list is drawn, web only, in the
 * capture phase because a text field stops its keys from bubbling.
 */
export function usePageFind(enabled: boolean, find: PageFind): void {
  const ref = useRef(find); ref.current = find;
  useEffect(() => {
    const doc = (globalThis as { document?: FindDoc }).document;
    if (!enabled || Platform.OS !== "web" || !doc) return;
    const env = { mac: isMac(), desktop: isDesktopApp() };
    const onKey = (e: FindEvent) => pageFindPress(e, ref.current, doc, env);
    doc.addEventListener("keydown", onKey, true);
    return () => doc.removeEventListener("keydown", onKey, true);
  }, [enabled]);
}
