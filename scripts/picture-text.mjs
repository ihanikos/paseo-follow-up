// The words inside a picture, a video or a text file, for the check that none of them is a real name
// (no-real-names-in-renders-or-fixtures): the tree's files (tests/no-real-names.test.ts) and a PR's pictures
// (scripts/evidence.mjs).
import { inflateSync } from "node:zlib";

/** A PNG's text: its tEXt, zTXt and iTXt chunks (pixel data is compressed noise and never matched). */
export function pngText(buf) {
  const out = [];
  for (let at = 8; at + 8 <= buf.length;) {
    const len = buf.readUInt32BE(at); const type = buf.toString("latin1", at + 4, at + 8); const data = buf.subarray(at + 8, at + 8 + len);
    if (type === "tEXt") out.push(data.toString("latin1"));
    if (type === "zTXt") { const nul = data.indexOf(0); try { out.push(data.toString("latin1", 0, nul) + inflateSync(data.subarray(nul + 2)).toString("latin1")); } catch { out.push(data.toString("latin1")); } }
    if (type === "iTXt") out.push(data.toString("utf8"));
    at += 12 + len;
  }
  return out.join("\n");
}

/**
 * An MP4's text: every box but `mdat`, the encoded frames (compressed noise like a PNG's pixels: a 3-letter run in
 * the demo video's frame data once matched a ticket prefix by chance). Metadata boxes (moov, udta, free) are kept.
 */
export function mp4Text(buf) {
  const out = [];
  for (let at = 0; at + 8 <= buf.length;) {
    let len = buf.readUInt32BE(at); const type = buf.toString("latin1", at + 4, at + 8);
    if (len === 1) len = Number(buf.readBigUInt64BE(at + 8));
    if (len === 0) len = buf.length - at;
    if (len < 8) { out.push(buf.toString("utf8", at)); break; } // not a box: read the rest as text
    if (type !== "mdat") out.push(buf.toString("utf8", at, at + len));
    at += len;
  }
  return out.join("\n");
}

/** `name` tells the kind; other binary pictures hold no text worth reading. */
export const fileText = (name, buf) => /\.png$/i.test(name) ? pngText(buf) : /\.mp4$/i.test(name) ? mp4Text(buf) : /\.(jpe?g|gif|webp|webm)$/i.test(name) ? "" : buf.toString("utf8");
