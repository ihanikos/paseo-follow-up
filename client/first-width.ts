import { useLayoutEffect, useRef, type RefObject } from "react";
import { Platform, type View } from "react-native";

/**
 * A view's size read from the page before the browser paints (web; null elsewhere, or before it's in the page).
 * React Native Web reports onLayout only after a paint, so a layout chosen from it shows a guess first, and whatever
 * the guess drew mounts again (content-you-cannot-see-takes-no-click, invariant 893).
 */
export function sizeNow(node: unknown): { width: number; height: number } | null {
  if (Platform.OS !== "web") return null;
  const r = (node as { getBoundingClientRect?(): { width: number; height: number } } | null)?.getBoundingClientRect?.();
  return r && (r.width > 0 || r.height > 0) ? r : null;
}

/**
 * The ref for a box whose layout depends on its own `width`: until that is known (0 or less) it is read before the
 * first paint, and onLayout keeps it from then on. Without it a page drew its narrow layout first and its wide one when
 * onLayout came, seconds later on a slow computer, so its text moved from under the pointer. Every box that picks a
 * layout from a measured width uses it (tests/first-width.test.ts). `set` also gets the height, for a list that shows
 * as many rows as fit.
 */
export function useFirstWidth(width: number, set: (width: number, height: number) => void, own?: RefObject<View | null>): RefObject<View | null> {
  const made = useRef<View | null>(null), ref = own ?? made;
  useLayoutEffect(() => { if (width > 0) return; const r = sizeNow(ref.current); if (r?.width) set(r.width, r.height); });
  return ref;
}
