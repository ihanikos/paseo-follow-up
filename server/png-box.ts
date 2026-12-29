/**
 * A box drawn into a PNG's own pixels (invariant 411, `gitlab-box-is-a-png`): a review's image comment uploads the
 * description's PNG again with the box on it, on GitLab and on GitHub, so the forge serves a plain image. Node's zlib only (async,
 * off the event loop), no dependency, at most 4K: read the PNG (every colour type and bit depth, Adam7 too), draw the
 * box in red, write it back as 8-bit RGBA. Anything it can't read safely is null, and the comment keeps the original
 * image and the box in words. Loaded only with server/gitlab-review.ts (invariant 335), server/box-picture.ts or server/small-png.ts.
 */
import { promisify } from "node:util";
import { deflate as deflateCb, inflate as inflateCb } from "node:zlib";
import type { Box } from "../shared/pr-review";

// zlib's async forms: (de)compression runs on libuv's pool, not the shared daemon's event loop.
const inflate = promisify(inflateCb), deflate = promisify(deflateCb);

type Ink = readonly [number, number, number];
/**
 * How the box looks, in pixels of the picture as a comment shows it (REVIEW_IMAGE_WIDTH wide), so the line is as thin on a
 * 4K screenshot as on a small one. `air`: between what was drawn around and the line. `rim`: a faint glow on both sides of
 * the line, for a picture that is red itself.
 */
export type BoxStyle = { ink: Ink; line: number; radius: number; air: number; rim: { ink: Ink; width: number; alpha: number } | null };
export const BOX_STYLE: BoxStyle = { ink: [0xe5, 0x48, 0x4d], line: 1.5, radius: 3.5, air: 1.5, rim: null };
const SHOWN_WIDTH = 360;
/** The largest picture drawn on (4K, 3840 × 2160 pixels, about 33 MB as RGBA in the shared daemon): past it the comment
 * keeps the original image and the box in words, nothing is allocated. */
export const BOX_MAX_PIXELS = 3840 * 2160;

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const DEPTHS: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const;
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(b: Uint8Array): number { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]!) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** Lets everything else in the worker run once this much of its time is used: a 4K picture is a second of plain loops. */
const TURN_MS = 8;
export const pacer = () => { let since = performance.now(); return () => performance.now() - since < TURN_MS ? null : new Promise<void>(resolve => setImmediate(() => { since = performance.now(); resolve(); })); };

type Header = { width: number; height: number; depth: number; type: number; interlace: boolean };
type Decoded = { width: number; height: number; rgba: Buffer };

/** The PNG as 8-bit RGBA, or null (not a PNG, a bad chunk, too big, or an image the format doesn't allow). */
export async function decodePng(png: Buffer): Promise<Decoded | null> {
  if (png.length < 33 || SIGNATURE.some((b, i) => png[i] !== b)) return null;
  let off = 8; let h: Header | null = null; let plte: Buffer | null = null; let trns: Buffer | null = null; const idat: Buffer[] = []; let end = false;
  while (off + 12 <= png.length && !end) {
    const len = png.readUInt32BE(off); const type = png.toString("latin1", off + 4, off + 8);
    if (off + 12 + len > png.length) return null;
    if (crc32(png.subarray(off + 4, off + 8 + len)) !== png.readUInt32BE(off + 8 + len)) return null;
    const data = png.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      if (len !== 13) return null;
      h = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), depth: data[8]!, type: data[9]!, interlace: data[12] === 1 };
      if (!h.width || !h.height || h.width * h.height > BOX_MAX_PIXELS || !DEPTHS[h.type]?.includes(h.depth) || data[10] !== 0 || data[11] !== 0 || data[12]! > 1) return null;
    } else if (type === "PLTE") plte = data;
    else if (type === "tRNS") trns = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") end = true;
    off += 12 + len;
  }
  if (!h || !end || !idat.length || (h.type === 3 && !plte)) return null;
  const { width, height, depth, type } = h;
  const ch = CHANNELS[type]!; const bpp = Math.max(1, (ch * depth) >> 3);
  const passes = h.interlace
    ? ADAM7.map(([x0, y0, dx, dy]) => ({ x0, y0, dx, dy, w: Math.ceil((width - x0) / dx), h: Math.ceil((height - y0) / dy) })).filter(p => p.w > 0 && p.h > 0)
    : [{ x0: 0, y0: 0, dx: 1, dy: 1, w: width, h: height }];
  const rowBytes = (w: number) => Math.ceil((w * ch * depth) / 8);
  const expected = passes.reduce((n, p) => n + (rowBytes(p.w) + 1) * p.h, 0);
  let raw: Buffer;
  try { raw = await inflate(Buffer.concat(idat), { maxOutputLength: expected }); } catch { return null; }
  if (raw.length < expected) return null;
  const rgba = Buffer.alloc(width * height * 4);
  const max = (1 << Math.min(depth, 8)) - 1;
  const t16 = (i: number) => trns && trns.length >= i + 2 ? trns.readUInt16BE(i) : -1;
  let at = 0; const pace = pacer();
  // Nearly every screenshot: whole bytes of colour, in order.
  const plain = depth === 8 && (type === 2 || type === 6) && !h.interlace && !trns;
  for (const p of passes) {
    const stride = rowBytes(p.w); let prev: Buffer = Buffer.alloc(stride);
    for (let y = 0; y < p.h; y++) {
      const rest = pace(); if (rest) await rest;
      const filter = raw[at]!; const row = raw.subarray(at + 1, at + 1 + stride); at += stride + 1;
      if (filter > 4) return null;
      if (filter === 1) for (let i = bpp; i < stride; i++) row[i] = row[i]! + row[i - bpp]!;
      else if (filter === 2) for (let i = 0; i < stride; i++) row[i] = row[i]! + prev[i]!;
      else if (filter === 3) for (let i = 0; i < stride; i++) row[i] = row[i]! + (((i >= bpp ? row[i - bpp]! : 0) + prev[i]!) >> 1);
      else if (filter === 4) for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? row[i - bpp]! : 0, b = prev[i]!, c = i >= bpp ? prev[i - bpp]! : 0;
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - c - c);
        row[i] = row[i]! + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      prev = row;
      if (plain) {
        for (let i = 0, o = y * width * 4; i < stride; i += ch, o += 4) { rgba[o] = row[i]!; rgba[o + 1] = row[i + 1]!; rgba[o + 2] = row[i + 2]!; rgba[o + 3] = ch === 4 ? row[i + 3]! : 255; }
        continue;
      }
      // One sample: its raw value (16-bit kept whole for tRNS) and its 8-bit value.
      const sample = (x: number, k: number): [number, number] => {
        if (depth === 16) { const v = row.readUInt16BE((x * ch + k) * 2); return [v, v >> 8]; }
        if (depth === 8) { const v = row[x * ch + k]!; return [v, v]; }
        const bit = (x * ch + k) * depth; const v = (row[bit >> 3]! >> (8 - depth - (bit & 7))) & max;
        return [v, type === 3 ? v : Math.round((v * 255) / max)];
      };
      for (let x = 0; x < p.w; x++) {
        const o = (((p.y0 + y * p.dy) * width) + p.x0 + x * p.dx) * 4;
        if (type === 3) {
          const [i] = sample(x, 0); if (i * 3 + 2 >= plte!.length) return null;
          rgba[o] = plte![i * 3]!; rgba[o + 1] = plte![i * 3 + 1]!; rgba[o + 2] = plte![i * 3 + 2]!; rgba[o + 3] = trns && i < trns.length ? trns[i]! : 255;
        } else if (type === 0 || type === 4) {
          const [g, g8] = sample(x, 0);
          rgba[o] = rgba[o + 1] = rgba[o + 2] = g8; rgba[o + 3] = type === 4 ? sample(x, 1)[1] : g === t16(0) ? 0 : 255;
        } else {
          const [r, r8] = sample(x, 0), [g, g8] = sample(x, 1), [b, b8] = sample(x, 2);
          rgba[o] = r8; rgba[o + 1] = g8; rgba[o + 2] = b8; rgba[o + 3] = type === 6 ? sample(x, 3)[1] : r === t16(0) && g === t16(2) && b === t16(4) ? 0 : 255;
        }
      }
    }
  }
  return { width, height, rgba };
}

/** 8-bit RGBA as a PNG: one IDAT, each row filtered Sub (small for screenshots and photos alike). */
export async function encodePng({ width, height, rgba }: Decoded): Promise<Buffer> {
  const stride = width * 4; const raw = Buffer.alloc((stride + 1) * height);
  const pace = pacer();
  for (let y = 0; y < height; y++) {
    const rest = pace(); if (rest) await rest;
    const o = y * (stride + 1), from = y * stride; raw[o] = 1;
    rgba.copy(raw, o + 1, from, from + 4);
    for (let i = 4; i < stride; i++) raw[o + 1 + i] = rgba[from + i]! - rgba[from + i - 4]!;
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, "latin1");
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])));
    return Buffer.concat([head, data, tail]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from(SIGNATURE), chunk("IHDR", ihdr), chunk("IDAT", await deflate(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** Lays `ink` over one pixel, `alpha` strong. */
function lay(rgba: Buffer, o: number, ink: Ink, alpha: number) {
  const under = rgba[o + 3]! / 255, a = alpha + under * (1 - alpha);
  for (let k = 0; k < 3; k++) rgba[o + k] = Math.round((ink[k]! * alpha + rgba[o + k]! * under * (1 - alpha)) / a);
  rgba[o + 3] = Math.round(a * 255);
}

/**
 * The PNG with the box drawn in (fractions of the image from its top left), or null when it can't be read safely: a
 * rounded line with smooth edges around what the box holds, kept whole inside the picture where the box reaches its edge.
 */
export async function drawBoxOnPng(png: Buffer, box: Box, style = BOX_STYLE): Promise<Buffer | null> {
  const img = await decodePng(png); if (!img) return null;
  // A picture smaller than it is shown still gets a whole pixel of line.
  const scale = Math.max(0.75, img.width / SHOWN_WIDTH), half = style.line * scale / 2, rim = (style.rim?.width ?? 0) * scale, out = style.air * scale + half, keep = half + 1;
  const x0 = Math.max(keep, box.x * img.width - out), x1 = Math.min(img.width - keep, (box.x + box.w) * img.width + out);
  const y0 = Math.max(keep, box.y * img.height - out), y1 = Math.min(img.height - keep, (box.y + box.h) * img.height + out);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, w = Math.max(0, x1 - x0) / 2, h = Math.max(0, y1 - y0) / 2, r = Math.min(style.radius * scale, w * 0.6, h * 0.6);
  const reach = half + rim + 1, pace = pacer();
  for (let y = Math.max(0, Math.floor(y0 - reach)); y < Math.min(img.height, Math.ceil(y1 + reach)); y++) {
    const rest = pace(); if (rest) await rest;
    const dy = Math.abs(y + 0.5 - cy) - h + r;
    // Between the corners only the two sides are near the line.
    const skip = dy < 0 && y > y0 + reach && y < y1 - reach ? [Math.ceil(x0 + reach), Math.floor(x1 - reach)] as const : null;
    for (let x = Math.max(0, Math.floor(x0 - reach)); x < Math.min(img.width, Math.ceil(x1 + reach)); x++) {
      if (skip && x > skip[0] && x < skip[1]) x = skip[1];
      const dx = Math.abs(x + 0.5 - cx) - w + r;
      // How far this pixel's middle is from the line's.
      const far = Math.abs(Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r);
      const o = (y * img.width + x) * 4, glow = style.rim && far < half + rim ? style.rim.alpha * Math.min(1, (half + rim - far) / rim) : 0;
      if (glow > 0) lay(img.rgba, o, style.rim!.ink, glow);
      const line = Math.min(1, half + 0.5 - far);
      if (line > 0) lay(img.rgba, o, style.ink, line);
    }
  }
  return await encodePng(img);
}
