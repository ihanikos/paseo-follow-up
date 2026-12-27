/** Zooming an opened image with two fingers and moving it with one (client/zoomable.tsx on Android). Pure, for the tests. */
export type Point = { x: number; y: number };
/** How far the image is zoomed, and how far its middle has moved from where it opened, in pixels. */
export type Zoom = { scale: number; x: number; y: number };
export const NO_ZOOM: Zoom = { scale: 1, x: 0, y: 0 };
export const MAX_ZOOM = 4;
/** Where the image opened: its middle on the screen, its size there, and the room between the bars it may fill. */
export type ZoomPlace = { center: Point; size: { width: number; height: number }; room: { width: number; height: number } };

const clamp = (n: number, most: number) => Math.min(most, Math.max(-most, n)) || 0;
const middle = (t: readonly Point[]): Point => t.length > 1 ? { x: (t[0]!.x + t[1]!.x) / 2, y: (t[0]!.y + t[1]!.y) / 2 } : t[0]!;
const apart = (t: readonly Point[]) => t.length > 1 ? Math.max(1, Math.hypot(t[0]!.x - t[1]!.x, t[0]!.y - t[1]!.y)) : 1;

/**
 * The zoom after the fingers of `start` moved to `touches` (as many of them): the spot between two fingers stays
 * between them, never below the size it opened at or past MAX_ZOOM, and an edge never comes further in than its room.
 */
export function moveZoom(start: { view: Zoom; touches: readonly Point[] }, touches: readonly Point[], { center, size, room }: ZoomPlace): Zoom {
  const { view } = start;
  const scale = Math.min(MAX_ZOOM, Math.max(1, view.scale * apart(touches) / apart(start.touches)));
  const was = middle(start.touches); const now = middle(touches);
  const to = (c: number, moved: number, a: number, b: number) => b - c - (a - c - moved) / view.scale * scale;
  return {
    scale,
    x: clamp(to(center.x, view.x, was.x, now.x), Math.max(0, (size.width * scale - room.width) / 2)),
    y: clamp(to(center.y, view.y, was.y, now.y), Math.max(0, (size.height * scale - room.height) / 2)),
  };
}
