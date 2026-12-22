import type { FloatBox } from "./floating";

/**
 * How a submenu answers the pointer (`submenus-open-beside-their-item`), with Paseo's own menus' timings and overlap
 * (its app's `ui/menu`; the plugin API offers no menu): resting on an item opens it, leaving closes it after a grace,
 * and a pointer on its way into the open submenu changes nothing on the items it crosses.
 */
export const SUBMENU_OPEN_MS = 90;
export const SUBMENU_CLOSE_MS = 260;
/** How long a pointer that was heading for the submenu may stop on the way before the item under it counts. */
export const AIM_HOLD_MS = 300;
/** How far a submenu sits over its menu's edge: with a gap, the pointer would leave both on the way across. */
export const SUBMENU_OVERLAP = 5;

type Point = { x: number; y: number };

/** The side with room beside the menu (`row`: the item's height across the menu's width); null: neither, so it opens in place. */
export function besideSide(row: FloatBox, width: number, viewport: FloatBox, margin = 8): "right" | "left" | null {
  const need = width + margin - SUBMENU_OVERLAP;
  return viewport.x + viewport.width - row.x - row.width >= need ? "right" : row.x - viewport.x >= need ? "left" : null;
}

/** Whether a move goes toward the submenu: inside the triangle from where it started to the submenu's near edge. */
export function headedFor(from: Point, to: Point, box: FloatBox): boolean {
  const edge = from.x < box.x ? box.x : box.x + box.width;
  const t = (to.x - from.x) / (edge - from.x);
  return t > 0 && to.y >= from.y + (box.y - from.y) * t && to.y <= from.y + (box.y + box.height - from.y) * t;
}

/** The pointer over a menu: each move says which item with children is under it (null: none), or that it is in the submenu. */
export function submenuPointer(d: { open: () => string | null; box: () => FloatBox | null; set: (key: string | null) => void; later: (f: () => void, ms: number) => () => void }) {
  let at: Point | null = null, cancel: (() => void) | null = null, waiting: string | null = null;
  const stop = () => { cancel?.(); cancel = waiting = null; };
  const move = (to: Point, over: string | null, inside: boolean) => {
    const from = at; at = to;
    const open = d.open();
    if (inside || over === open) return stop();
    const box = open !== null ? d.box() : null, aimed = !!from && !!box && headedFor(from, to, box), wait = `${aimed}:${over}`;
    // A wait already running for this item goes on; each step toward the submenu starts its hold again.
    if (!aimed && wait === waiting) return;
    stop();
    waiting = wait;
    cancel = d.later(() => { stop(); d.set(over); }, aimed ? AIM_HOLD_MS : over !== null ? SUBMENU_OPEN_MS : SUBMENU_CLOSE_MS);
  };
  return { stop, move };
}

/** The item typed letters jump to: the next one that starts with them (one letter moves on from the current item). */
export function typeAhead(labels: readonly string[], typed: string, from: number): number {
  const start = typed.length > 1 ? Math.max(0, from) : from + 1;
  for (let i = 0; i < labels.length; i++) { const at = (start + i) % labels.length; if (labels[at]!.trim().toLowerCase().startsWith(typed)) return at; }
  return -1;
}
