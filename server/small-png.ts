import { decodePng, encodePng, pacer } from "./png-box";
import { imageSize } from "../shared/images";

/**
 * A PNG drawn smaller, for a card's thumbnail (docs/cards.md), on server/png-box.ts: no dependency, zlib on its own
 * thread, the loops in turns of a few ms. Null when it wins nothing or can't be read safely: the full picture is sent.
 */
export async function smallPng(png: Buffer, width: number): Promise<Buffer | null> {
  const size = imageSize(png);
  if (!size || size.width < width * 1.25) return null;
  const full = await decodePng(png); if (!full) return null;
  const height = Math.max(1, Math.round(full.height * width / full.width)), rgba = Buffer.alloc(width * height * 4), pace = pacer();
  // Each new pixel is the average of the ones it covers, a covered part counting by its share; clear ones lend no color.
  const spans = (from: number, to: number) => Array.from({ length: to }, (_, i) => {
    const a = i * from / to, b = Math.min(from, (i + 1) * from / to), first = Math.floor(a), last = Math.min(from, Math.ceil(b));
    return { first, share: Array.from({ length: last - first }, (_, k) => Math.min(b, first + k + 1) - Math.max(a, first + k)) };
  });
  const across = spans(full.width, width), down = spans(full.height, height);
  for (let y = 0, o = 0; y < height; y++) for (let x = 0; x < width; x++, o += 4) {
    if (!(x & 63)) { const rest = pace(); if (rest) await rest; }
    const cols = across[x]!, rows = down[y]!; let r = 0, g = 0, b = 0, a = 0, all = 0;
    for (let j = 0; j < rows.share.length; j++) for (let i = 0, p = ((rows.first + j) * full.width + cols.first) * 4; i < cols.share.length; i++, p += 4) {
      const area = rows.share[j]! * cols.share[i]!, w = area * full.rgba[p + 3]!;
      r += full.rgba[p]! * w; g += full.rgba[p + 1]! * w; b += full.rgba[p + 2]! * w; a += w; all += area;
    }
    if (a) { rgba[o] = Math.round(r / a); rgba[o + 1] = Math.round(g / a); rgba[o + 2] = Math.round(b / a); rgba[o + 3] = Math.round(a / all); }
  }
  const small = await encodePng({ width, height, rgba });
  return small.length < png.length * 0.8 ? small : null;
}
