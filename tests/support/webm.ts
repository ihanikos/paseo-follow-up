/**
 * Builds WebM/Opus voice clips for tests (docs/channels.md#slack-voice), with no encoder, as a browser's MediaRecorder
 * writes them: an EBML header, a Segment and Clusters of unknown size, one Opus track with its OpusHead, and one 20 ms
 * frame per SimpleBlock (or laced blocks with `lacing`). The default frame is a TOC byte a decoder plays as silence.
 */
const vint = (n: number): Buffer => {
  for (let len = 1; len <= 8; len++) if (n < 2 ** (7 * len) - 1) {
    const b = Buffer.alloc(len); let v = n;
    for (let i = len - 1; i >= 0; i--) { b[i] = v & 0xff; v = Math.floor(v / 256); }
    b[0] |= 0x80 >> (len - 1);
    return b;
  }
  throw new Error("too large");
};
const idBytes = (id: number) => { const out: number[] = []; for (let v = id; v; v = Math.floor(v / 256)) out.unshift(v & 0xff); return Buffer.from(out); };
const el = (id: number, body: Buffer) => Buffer.concat([idBytes(id), vint(body.length), body]);
const unknown = (id: number) => Buffer.concat([idBytes(id), Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])]);
const u = (n: number) => Buffer.from([n]);

/** `packets`: played in turn instead of `packet` (not laced). `vorbis`: another audio track (number 2, Vorbis, its own CodecPrivate) before or after the Opus one. */
export function webmOpus(seconds: number, o: { packet?: Uint8Array; packets?: Uint8Array[]; channels?: number; lacing?: "xiph" | "ebml" | "fixed"; head?: boolean; codec?: string; junk?: number; vorbis?: "before" | "after" } = {}): Buffer {
  const packet = Buffer.from(o.packet ?? Uint8Array.of(0xf8));
  const frames = Math.round(seconds * 50);
  const opusHead = Buffer.alloc(19); opusHead.write("OpusHead", 0); opusHead[8] = 1; opusHead[9] = o.channels ?? 1; opusHead.writeUInt16LE(312, 10); opusHead.writeUInt32LE(48_000, 12);
  const track = el(0xae, Buffer.concat([el(0xd7, u(1)), el(0x83, u(2)), el(0x86, Buffer.from(o.codec ?? "A_OPUS")), ...(o.head === false ? [] : [el(0x63a2, opusHead)]), el(0xe1, el(0x9f, u(o.channels ?? 1)))]));
  const vorbis = el(0xae, Buffer.concat([el(0xd7, u(2)), el(0x83, u(2)), el(0x86, Buffer.from("A_VORBIS")), el(0x63a2, Buffer.from([0x02, 0x1e, 0x40, 0x01, 0x76, 0x6f, 0x72, 0x62, 0x69, 0x73]))]));
  const tracks = o.vorbis === "before" ? [vorbis, track] : o.vorbis === "after" ? [track, vorbis] : [track];
  const parts = [el(0x1a45dfa3, el(0x4282, Buffer.from("webm"))), unknown(0x18538067), el(0x1549a966, el(0x2ad7b1, Buffer.from([0x0f, 0x42, 0x40]))), el(0x1654ae6b, Buffer.concat(tracks))];
  if (o.junk) parts.push(el(0xec, Buffer.alloc(o.junk))); // a Void element skipped by size
  for (let done = 0; done < frames;) {
    parts.push(unknown(0x1f43b675), el(0xe7, u(0)));
    const inCluster = Math.min(250, frames - done);
    for (let i = 0; i < inCluster;) {
      if (!o.lacing) { parts.push(el(0xa3, Buffer.concat([vint(1), Buffer.from([0, 0, 0x80]), o.packets ? o.packets[(done + i) % o.packets.length]! : packet]))); i++; continue; }
      const n = Math.min(4, inCluster - i);
      const flags = 0x80 | ({ xiph: 1, fixed: 2, ebml: 3 }[o.lacing] << 1);
      let lace: Buffer = Buffer.alloc(0);
      if (o.lacing === "xiph") lace = Buffer.concat(Array.from({ length: n - 1 }, () => u(packet.length)));
      if (o.lacing === "ebml" && n > 1) lace = Buffer.concat([vint(packet.length), ...Array.from({ length: n - 2 }, () => Buffer.from([0xbf]))]); // signed 0 delta
      parts.push(el(0xa3, Buffer.concat([vint(1), Buffer.from([0, 0, flags, n - 1]), lace, ...Array(n).fill(packet)])));
      i += n;
    }
    done += inCluster;
  }
  return Buffer.concat(parts);
}
