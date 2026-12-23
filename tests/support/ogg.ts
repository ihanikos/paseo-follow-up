/**
 * Builds OGG/Opus voice notes for tests (docs/channels.md#tests), with no encoder: the pages are real Ogg (CRC and all),
 * and each packet is one 20 ms Opus frame. The default packet is a TOC byte with no frame data, which a decoder plays
 * as silence; a list of packets (tests/support/opus-tone.ts) plays in turn, for a test that compares the audio itself.
 */
const TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) { let r = i << 24; for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1; TABLE[i] = r >>> 0; }
const crc = (bytes: Uint8Array) => { let c = 0; for (const b of bytes) c = ((c << 8) ^ TABLE[((c >>> 24) ^ b) & 0xff]) >>> 0; return c; };

function page(packets: Uint8Array[], seq: number, granule: number, flags: number): Buffer {
  const lacing: number[] = [];
  for (const p of packets) { let n = p.length; while (n >= 255) { lacing.push(255); n -= 255; } lacing.push(n); }
  const head = Buffer.alloc(27 + lacing.length);
  head.write("OggS", 0); head[5] = flags; head.writeBigUInt64LE(BigInt(granule), 6); head.writeUInt32LE(1, 14); head.writeUInt32LE(seq, 18);
  head[26] = lacing.length; lacing.forEach((l, i) => { head[27 + i] = l; });
  const all = Buffer.concat([head, ...packets.map(p => Buffer.from(p))]);
  all.writeUInt32LE(crc(all), 22);
  return all;
}

/** A voice note `seconds` long (50 frames a second), as Telegram sends it. */
export function oggOpus(seconds: number, packet: Uint8Array | Uint8Array[] = Uint8Array.of(0xf8), channels = 1): Buffer {
  const list = Array.isArray(packet) ? packet : [packet];
  const frames = Math.round(seconds * 50);
  const opusHead = Buffer.alloc(19); opusHead.write("OpusHead", 0); opusHead[8] = 1; opusHead[9] = channels; opusHead.writeUInt16LE(312, 10); opusHead.writeUInt32LE(48_000, 12);
  const opusTags = Buffer.alloc(16); opusTags.write("OpusTags", 0);
  const pages = [page([opusHead], 0, 0, 2), page([opusTags], 1, 0, 0)];
  for (let done = 0, seq = 2; done < frames; seq++) {
    const n = Math.min(50, frames - done), first = done; done += n;
    pages.push(page(Array.from({ length: n }, (_, i) => list[(first + i) % list.length]!), seq, done * 960, done === frames ? 4 : 0));
  }
  return Buffer.concat(pages);
}
