/**
 * A PR link anywhere in Follow-up (invariants 461 `a-pr-link-previews-its-pr` and 462 `a-pr-link-opens-its-page`): what
 * a link names, where a press on it goes, and what the page shows while its read is out. Pure; client/pr-link.tsx draws it.
 */
import { copyLinks, parsePrKey, prKeyOf, prOfUrl, prUrl } from "./forge";

export type PrLinkTarget = { key: string; repo: string; number: number; url: string };

/** The PR a link names (GitHub's and Graphite's PR pages, GitLab's merge requests), or null for any other link. */
export function prLinkOf(url: string | null | undefined): PrLinkTarget | null {
  if (!url) return null;
  const p = prOfUrl(url);
  return p ? { key: prKeyOf(p.repo, p.number), repo: p.repo, number: p.number, url } : null;
}

/** A press as the link sees it: the mouse button and the keys held (web; a phone's tap is button 0 with no keys). */
export type LinkPress = { button?: number; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean };

/**
 * Where a press on a PR link goes. With the Pull requests feature on, a plain press opens the PR's page in the Pull
 * requests tab; Cmd/Ctrl/Shift-click and the middle button open the browser, as they would on any link; off, the
 * browser as before.
 */
export function linkPressGoes(press: LinkPress | null | undefined, prsOn: boolean): "page" | "browser" {
  if (!prsOn) return "browser";
  if (press && ((press.button ?? 0) !== 0 || press.metaKey || press.ctrlKey || press.shiftKey)) return "browser";
  return "page";
}

/** How long the page waits on its read before it offers the PR on its forge (the read keeps going). */
export const FALLBACK_MS = 3_000;

/**
 * Whether the page's loading body shows "Open on GitHub" (or Graphite) under its loading line: after FALLBACK_MS, or at
 * once when the read failed. Never once the read is in. It sits in the loading body's own reserved row, so showing it
 * moves nothing.
 */
export const fallbackShown = (o: { loaded: boolean; failed: boolean; waited: number }): boolean => !o.loaded && (o.failed || o.waited >= FALLBACK_MS);

/**
 * Copy link for a PR known only by its key (opened from a link and not read yet): its forge's page. A link that was
 * Graphite's doesn't say its repository ships through Graphite; the PR's own read does (`graphite`, `copyLinks`).
 */
export function keyCopyLinks(key: string): { url: string; github: string | null } | null {
  const k = parsePrKey(key);
  return k ? copyLinks({ repo: k.repo, number: k.number, url: prUrl(k.repo, k.number) }) : null;
}

/** The Pull requests screen's params for a PR opened from a link: the PR, and that it came from a link (Back's cue). */
export const PR_FROM_LINK = "link";
export const linkParams = (t: PrLinkTarget, at: number): Record<string, string> => ({ item: t.key, from: PR_FROM_LINK, n: String(at) });

/** The preview's width and tallest height: the pane's reading width, never past the window less its margins. */
export const PREVIEW_W = 640;
export const PREVIEW_MAX_H = 640;
/** Below this room under the link (and more above it), the preview opens above. */
export const PREVIEW_MIN_ROOM = 320;
const MARGIN = 8;
/** How near the preview's box must be to its link's to count as touching it (invariant 1015). */
export const TOUCH_PX = 3;

export type PreviewSide = "below" | "above";
type Box = { left: number; top: number; bottom: number; right?: number };
export type Place = { left: number; top?: number; bottom?: number; width: number; maxHeight: number; above: boolean; side: PreviewSide };

/**
 * Where the preview sits (viewport coordinates): against the link itself, so the pointer moves straight from the link
 * into it (2026-12-17, the developer: "make it be next to the link, don't be afraid to block the card text"). Under the
 * link with its top on the link's bottom, or above it with its bottom on the link's top when the room below is short
 * and there is more above; its left edge on the link's, moved left only to stay inside the window (the window's margin gives way when a link sits
 * at the very edge, so the two still touch). It may cover the
 * card's text, never the link. Its height is capped to the room on its side, and it scrolls inside.
 */
export function previewPlace(link: Box, view: { width: number; height: number }): Place {
  const width = Math.max(0, Math.min(PREVIEW_W, view.width - 2 * MARGIN));
  // The window margin yields to touching: a link in the window's last few pixels still meets its preview (invariant 1015).
  const right = link.right ?? link.left;
  const kept = Math.max(MARGIN, Math.min(link.left, view.width - width - MARGIN));
  const left = kept + width < link.left ? Math.min(view.width - width, link.left - width) : kept > right ? Math.max(0, right) : kept;
  const below = view.height - link.bottom - MARGIN;
  const over = link.top - MARGIN;
  return below < PREVIEW_MIN_ROOM && over > below
    ? { left, bottom: view.height - link.top, width, maxHeight: Math.max(0, Math.min(PREVIEW_MAX_H, over)), above: true, side: "above" }
    : { left, top: link.bottom, width, maxHeight: Math.max(0, Math.min(PREVIEW_MAX_H, below)), above: false, side: "below" };
}

/** The preview's box at its tallest, in viewport coordinates. */
export function previewBox(p: Place, view: { width: number; height: number }): { left: number; top: number; right: number; bottom: number } {
  const top = p.above ? view.height - (p.bottom ?? 0) - p.maxHeight : p.top ?? 0;
  return { left: p.left, top, right: p.left + p.width, bottom: top + p.maxHeight };
}

/** Whether two boxes touch or overlap, within TOUCH_PX (invariant 1015: no gap the pointer has to cross). */
export function previewTouches(link: { left: number; top: number; bottom: number; right?: number }, box: { left: number; top: number; right: number; bottom: number }, slop = TOUCH_PX): boolean {
  const right = link.right ?? link.left;
  const dx = Math.max(box.left - right, link.left - box.right, 0);
  const dy = Math.max(box.top - link.bottom, link.top - box.bottom, 0);
  return dx <= slop && dy <= slop;
}
