/** A screenshot shown in the image viewer (client/image-viewer.tsx): its URL, alt text, CSS width and shape. */
export type ViewedImage = { url: string; label: string; width: number | null; aspect: number };

/** Below this window width the viewer is a phone's full screen: smaller margins and a bigger X. */
const PHONE_BELOW = 768;
/** What the X above and the margin below take from the window's height. */
export const VIEWER_ROOM = { phone: { top: 60, bottom: 24 }, desktop: { top: 56, bottom: 56 } } as const;

/**
 * The size an image is drawn at: fitted inside the window less its margins, at its own shape, and never past its CSS
 * width (the 2x/3x PNG stays sharp; the 1:1 rule of the notes holds here too). Exported for the tests.
 */
export function fitImage(image: Pick<ViewedImage, "width" | "aspect">, window: { width: number; height: number }) {
  const phone = window.width < PHONE_BELOW;
  const side = phone ? 12 : 56; const { top, bottom } = VIEWER_ROOM[phone ? "phone" : "desktop"];
  const maxW = Math.max(1, window.width - 2 * side); const maxH = Math.max(1, window.height - top - bottom);
  const width = Math.floor(Math.min(image.width ?? Infinity, maxW, maxH * image.aspect));
  return { width, height: Math.floor(width / image.aspect), phone };
}

// ---------- drawing a box on an image (the PR pane's viewer, docs/prs.md#reviews-on-the-description) ----------

/** A box as fractions of the image, from the top left. */
export type FracBox = { x: number; y: number; w: number; h: number };
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** The box a drag from `a` to `b` (pixels on an image `size`) draws, kept inside the image. */
export function boxFromDrag(a: { x: number; y: number }, b: { x: number; y: number }, size: { width: number; height: number }): FracBox {
  const x0 = clamp01(Math.min(a.x, b.x) / size.width); const x1 = clamp01(Math.max(a.x, b.x) / size.width);
  const y0 = clamp01(Math.min(a.y, b.y) / size.height); const y1 = clamp01(Math.max(a.y, b.y) / size.height);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
/** The box B drops: the middle third of the image. */
export const KEY_BOX: FracBox = { x: 1 / 3, y: 1 / 3, w: 1 / 3, h: 1 / 3 };
/** One arrow press: moves the box a step, or with Shift resizes it from its top left, never past the image's edges. */
export function nudgeBox(b: FracBox, key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight", resize: boolean, step = 0.02): FracBox {
  const dx = key === "ArrowLeft" ? -step : key === "ArrowRight" ? step : 0;
  const dy = key === "ArrowUp" ? -step : key === "ArrowDown" ? step : 0;
  if (resize) return { ...b, w: Math.min(1 - b.x, Math.max(step, b.w + dx)), h: Math.min(1 - b.y, Math.max(step, b.h + dy)) };
  return { ...b, x: Math.min(1 - b.w, Math.max(0, b.x + dx)), y: Math.min(1 - b.h, Math.max(0, b.y + dy)) };
}
/** Which drawn box a point (fractions) falls in, topmost (the last drawn) first; -1 for none. */
export function boxAt(boxes: readonly FracBox[], p: { x: number; y: number }): number {
  for (let i = boxes.length - 1; i >= 0; i--) { const b = boxes[i]!; if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) return i; }
  return -1;
}
/**
 * Where the composer sits beside a box (window pixels): right of it, left of it when the right has no room, and
 * clamped inside the window. `image` is the picture's rect in the window.
 */
export function composerSpot(box: FracBox, image: { left: number; top: number; width: number; height: number }, window: { width: number; height: number }, size: { width: number; height: number }, gap = 12) {
  const right = image.left + (box.x + box.w) * image.width + gap;
  const leftOf = image.left + box.x * image.width - gap - size.width;
  const side: "right" | "left" = right + size.width <= window.width - gap ? "right" : leftOf >= gap ? "left" : "right";
  const left = Math.max(gap, Math.min(side === "right" ? right : leftOf, window.width - gap - size.width));
  const top = Math.max(gap, Math.min(image.top + box.y * image.height, window.height - gap - size.height));
  return { left, top, side };
}
/**
 * A box drawn on a thumbnail whose image covers its frame (resizeMode "cover"): the image is scaled to fill the frame
 * and centred, so a box maps through that crop; the part outside the frame is clipped.
 */
export function coverRect(box: FracBox, frame: { width: number; height: number }, aspect: number) {
  const wide = frame.width / frame.height > aspect;
  const iw = wide ? frame.width : frame.height * aspect; const ih = wide ? frame.width / aspect : frame.height;
  const ox = (frame.width - iw) / 2; const oy = (frame.height - ih) / 2;
  const l = Math.max(0, ox + box.x * iw); const t = Math.max(0, oy + box.y * ih);
  const r = Math.min(frame.width, ox + (box.x + box.w) * iw); const b = Math.min(frame.height, oy + (box.y + box.h) * ih);
  return { left: l, top: t, width: Math.max(0, r - l), height: Math.max(0, b - t) };
}
