/**
 * Where Follow-up's toast stack goes, without React Native (client/toasts.tsx draws it; tests/assistant-cards-polish
 * checks it). Phones keep their own bottom placement in toasts.tsx. On desktop a toast raised from a card in Paseo's
 * chat (`near`) sits just above the composer, centred over its column, so it never lands on the pane's tab strip or
 * its controls (docs/assistant-cards.md); every other desktop toast, or one with no composer on screen, takes Paseo's
 * toast place at the top as before.
 */
export type Box = { top: number; left: number; right: number };
type El = { getBoundingClientRect(): { top: number; bottom?: number; left?: number; right?: number; height: number }; parentElement: El | null };

const GAP = 8;

/**
 * The host composer's box (a textarea, or Paseo 0.23's editor): the lowest text field in the bottom half of the window,
 * grown to the box around it while that stays in the bottom half and under 240 px tall (the composer card with its
 * buttons), stepping past boxes with no size; null when there is none.
 */
export function composerBox(doc: { querySelectorAll(sel: string): ArrayLike<El> }, height: number, width: number): Box | null {
  if (!height) return null;
  let field: El | null = null; let top = 0; let left = 0; let right = width;
  for (const el of Array.from(doc.querySelectorAll("textarea,[data-prompt-editor]"))) {
    const b = el.getBoundingClientRect();
    if (b.height > 0 && b.top > height / 2 && b.top < height && b.top > top) { field = el; top = b.top; left = b.left ?? 0; right = b.right ?? width; }
  }
  if (!field) return null;
  for (let el = field.parentElement; el; el = el.parentElement) {
    const b = el.getBoundingClientRect();
    // A box with no size (a display: contents wrapper) says nothing: step past it to the composer card.
    if (b.height === 0) continue;
    if (b.height > 240 || b.top < height / 2) break;
    top = Math.min(top, b.top);
    left = Math.min(left, b.left ?? left); right = Math.max(right, b.right ?? right);
  }
  return { top, left, right };
}

export type Place = { top: number; left: number; right: number } | { bottom: number; left: number; right: number };
/** Desktop placement (fixed, CSS px). `hostBottom`/`hostTop`: Paseo's own toast, measured when one has shown. */
export function toastPlace(o: { web: boolean; compact: boolean; near: boolean; composer: Box | null; height: number; width: number; hostBottom: number; hostTop: number }): Place {
  if (o.web && !o.compact && o.near && o.composer && o.height && o.width)
    return { bottom: o.height - o.composer.top + GAP, left: Math.max(0, o.composer.left), right: Math.max(0, o.width - o.composer.right) };
  const top = o.hostBottom ? o.hostBottom + GAP : o.hostTop || (o.web ? (o.compact ? 72 : 44) : 12);
  return { top, left: 16, right: 16 };
}
