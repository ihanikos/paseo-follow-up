import { randomUUID } from "node:crypto";
import { ChunkCutter, floatToPcm16, SAMPLE_RATE } from "./dictation-audio";
import { engineRecording, type EngineRecording } from "../shared/dictation";
import type { EngineLink } from "./dictation-engine";
import { OggError, OggOpusDemuxer, type OpusHead } from "./ogg-demux";
import { WebmError, WebmOpusDemuxer } from "./webm-demux";

/**
 * Telegram voice notes to text (docs/channels.md#voice-notes), through the same engine as Follow-up's dictation boxes:
 * the paseo-dictation plugin's engine socket (`server/dictation-engine.ts`, invariant 482), so the developer's model,
 * cloud key and saved vocabulary apply, and a part the cloud returns empty falls back to the local model there.
 *
 * Telegram sends OGG/Opus; the engine takes 16 kHz PCM16 parts. Follow-up decodes the note itself, as a stream: its
 * own Ogg demuxer (`server/ogg-demux.ts`) and the MIT `opus-decoder` (its one runtime dependency; libopus in WASM,
 * no native code), which decodes straight to 16 kHz:
 *
 * - bytes come in as they download, are split into Opus packets, decoded one packet (20 ms) at a time and cut into
 *   parts at pauses (the dictation kit's `ChunkCutter`, 6 to 10 s) that go to the engine one by one, so a note of
 *   several minutes never holds its whole PCM, or even its whole file, in memory;
 * - the decoder module is imported on the first voice note, one instance is reused note after note (notes queue, one
 *   decode at a time), and it's freed after `DECODER_IDLE_MS` with nothing to decode: no WASM memory sits resident
 *   between notes;
 * - a file that isn't OGG/Opus, or decodes to no audio, is `UnreadableVoice`: the caller tells the developer
 *   "Couldn't read that voice note" and the update is done (it never sits in the journal).
 */

export const DECODER_IDLE_MS = 60_000;
/** Telegram's Bot API serves files up to 20 MB: about 80 minutes of a voice note. */
export const VOICE_MAX_BYTES = 20 * 1024 * 1024;
/** How often a finished recording's text is asked for while the engine transcribes its last parts. */
const RESULT_POLL_MS = [250, 500, 1000, 2000] as const;

/** The note can't be read: not OGG/Opus, damaged, or no audio in it. Not worth a retry. */
export class UnreadableVoice extends Error {
  constructor(detail: string) { super(`Couldn't read that voice note (${detail}).`); this.name = "UnreadableVoice"; }
}

/** The slice of `opus-decoder` used here, so tests can pass a fake. */
export type OpusDecoder = {
  ready: Promise<void>;
  decodeFrame(packet: Uint8Array): { channelData: Float32Array[]; samplesDecoded: number; sampleRate: number; errors?: unknown[] };
  reset(): Promise<void>;
  free(): void;
};
export type DecoderOptions = { channels: number; sampleRate: 16_000 };

/**
 * One decoder for the worker, made on first use and freed when idle. `run` queues: one note decodes at a time, the
 * next starts when it ends, each on a reset decoder (made again only when a note has another channel count).
 */
export class DecoderPool {
  private decoder: { channels: number; d: OpusDecoder } | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private idle: ReturnType<typeof setTimeout> | null = null;
  private busy = 0;
  constructor(private readonly o: { create?: (options: DecoderOptions) => Promise<OpusDecoder>; idleMs?: number } = {}) {}

  run<T>(fn: (decoder: (channels: number) => Promise<OpusDecoder>) => Promise<T>): Promise<T> {
    this.busy++;
    if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    const go = async () => {
      try {
        return await fn(async channels => {
          if (this.decoder && this.decoder.channels !== channels) { this.decoder.d.free(); this.decoder = null; }
          if (this.decoder) { await this.decoder.d.reset(); return this.decoder.d; }
          const d = this.o.create ? await this.o.create({ channels, sampleRate: SAMPLE_RATE }) : await defaultDecoder(channels);
          await d.ready;
          this.decoder = { channels, d };
          return d;
        });
      } finally {
        if (--this.busy === 0) this.armIdle();
      }
    };
    const result = this.queue.then(go, go);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** Whether a decoder (its WASM memory) is held now. */
  get loaded(): boolean { return this.decoder !== null; }

  close(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.decoder?.d.free();
    this.decoder = null;
  }

  private armIdle(): void {
    this.idle = setTimeout(() => { this.idle = null; if (this.busy === 0) { this.decoder?.d.free(); this.decoder = null; } }, this.o.idleMs ?? DECODER_IDLE_MS);
    (this.idle as { unref?: () => void }).unref?.();
  }
}

/** Imported only here, on the first voice note: opus-decoder, built as ASCII by scripts/vendor-ascii.mjs (invariant 1024). */
async function defaultDecoder(channels: number): Promise<OpusDecoder> {
  // @ts-expect-error: built JavaScript, no types
  const { OpusDecoder } = await import("./vendored/opus-decoder.cjs");
  return new OpusDecoder({ channels, sampleRate: SAMPLE_RATE, preSkip: 0 }) as unknown as OpusDecoder;
}

/** The engine ops a voice note uses: one recording, its parts, then its text. */
export type Transcriber = {
  /** `id`: the recording's id, made by the caller up front so it can cancel a start that never answered. */
  start(id?: string): Promise<string>;
  chunk(id: string, seq: number, pcm: Uint8Array): Promise<void>;
  finish(id: string, total: number): Promise<void>;
  result(id: string): Promise<EngineRecording | null>;
  cancel(id: string): Promise<void>;
};

/**
 * The paseo-dictation engine socket as a Transcriber (the contract is that plugin's docs/socket.md). With `signal` (a
 * Slack clip's deadline), every request is dropped from the link when it aborts, and each cancel is dropped after
 * `cancelMs`, so a silent engine keeps nothing pending. Without it (Telegram), requests wait as long as the engine takes.
 */
export function engineTranscriber(link: EngineLink, source = "follow-up-telegram", o: { signal?: AbortSignal; cancelMs?: number } = {}): Transcriber {
  const { signal } = o;
  return {
    async start(id = randomUUID()) {
      const recording = engineRecording(await link.call("start", { recording: id, source }, undefined, signal));
      if (!recording) throw new Error("The dictation engine didn't start a recording.");
      return recording.id;
    },
    async chunk(id, seq, pcm) { await link.call("chunk", { recording: id, seq, pcm: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString("base64") }, undefined, signal); },
    async finish(id, total) { await link.call("finish", { recording: id, total }, undefined, signal); },
    async result(id) { return engineRecording(await link.call("get", { recording: id }, undefined, signal)); },
    async cancel(id) {
      if (!signal) { await link.call("cancel", { recording: id }).catch(() => undefined); return; }
      const bound = new AbortController();
      const timer = setTimeout(() => bound.abort(), o.cancelMs ?? 5_000);
      (timer as { unref?: () => void }).unref?.();
      try { await link.call("cancel", { recording: id }, undefined, bound.signal).catch(() => undefined); } finally { clearTimeout(timer); }
    },
  };
}

export type VoiceResult = { text: string; seconds: number; parts: number };

/**
 * Transcribe one OGG/Opus note from its byte stream. Parts go to the engine while the note is still downloading and
 * decoding; the text comes back when the engine has every part.
 */
export async function transcribeVoice(bytes: AsyncIterable<Uint8Array>, deps: { pool: DecoderPool; engine: Transcriber; sleep?: (ms: number) => Promise<void>; onProgress?: (seconds: number) => void; format?: "ogg" | "webm"; maxBytes?: number }): Promise<VoiceResult> {
  const sleep = deps.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  return deps.pool.run(async decoderFor => {
    const id = await deps.engine.start();
    let seq = 0, samples = 0, received = 0;
    const cutter = new ChunkCutter();
    const demuxer: { push(b: Uint8Array): Iterable<Uint8Array>; end(): void; head: OpusHead | null } = deps.format === "webm" ? new WebmOpusDemuxer() : new OggOpusDemuxer();
    let decoder: OpusDecoder | null = null;
    let skip = 0; // the pre-skip, in 16 kHz samples, still to drop
    const batch = new Float32Array(SAMPLE_RATE / 2);
    let filled = 0;
    const send = async (part: Float32Array) => {
      const pcm = floatToPcm16(part);
      await deps.engine.chunk(id, seq++, new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
    };
    const unreadable = (error: unknown) => new UnreadableVoice(error instanceof OggError || error instanceof WebmError ? error.message : `not ${deps.format === "webm" ? "a WebM" : "an OGG"}/Opus file: ${String((error as Error)?.message ?? error).slice(0, 80)}`);
    try {
      for await (const piece of bytes) {
        received += piece.byteLength;
        if (received > (deps.maxBytes ?? VOICE_MAX_BYTES)) throw new UnreadableVoice(deps.maxBytes ? "larger than the line takes" : "longer than Telegram lets a bot download");
        let packets: Uint8Array[];
        try { packets = [...demuxer.push(piece)]; } catch (error) { throw unreadable(error); }
        for (const packet of packets) {
          if (!decoder) {
            const head = demuxer.head!;
            if (head.mappingFamily !== 0 || head.channels > 2) throw new UnreadableVoice("surround audio");
            decoder = await decoderFor(head.channels);
            skip = Math.round(head.preSkip / 3);
          }
          let decoded;
          try { decoded = decoder.decodeFrame(packet); } catch (error) { throw unreadable(error); }
          if (!decoded.samplesDecoded) continue;
          let mono = mix(decoded.channelData, decoded.samplesDecoded);
          if (skip) { const drop = Math.min(skip, mono.length); skip -= drop; mono = mono.subarray(drop); }
          samples += mono.length;
          // Half a second at a time into the cutter: it copies its buffer on every push, so 20 ms pushes would copy
          // each part hundreds of times.
          for (let at = 0; at < mono.length;) {
            const n = Math.min(mono.length - at, batch.length - filled);
            batch.set(mono.subarray(at, at + n), filled);
            filled += n; at += n;
            if (filled === batch.length) { for (const part of cutter.push(batch.slice())) await send(part); filled = 0; }
          }
          deps.onProgress?.(samples / SAMPLE_RATE);
        }
      }
      try { demuxer.end(); } catch (error) { if (!samples) throw unreadable(error); } // a cut-off last page loses only its own audio
      if (filled) for (const part of cutter.push(batch.slice(0, filled))) await send(part);
      const rest = cutter.flush();
      if (rest) await send(rest);
      if (!samples) throw new UnreadableVoice(received ? "no audio in it" : "the file was empty");
      await deps.engine.finish(id, seq);
    } catch (error) {
      await deps.engine.cancel(id);
      throw error;
    }
    return engineText(deps.engine, id, samples, seq, sleep);
  });
}

/** The engine's text for a finished recording, polled until it's done. */
export async function engineText(engine: Transcriber, id: string, samples: number, parts: number, sleep: (ms: number) => Promise<void>): Promise<VoiceResult> {
  for (let i = 0; ; i++) {
    const recording = await engine.result(id);
    if (recording?.state === "done") return { text: recording.text.trim(), seconds: Math.round(samples / SAMPLE_RATE), parts };
    if (!recording || recording.state === "failed" || recording.state === "cancelled") throw new Error(`The dictation engine couldn't transcribe it${recording?.error ? `: ${recording.error}` : ""}.`);
    await sleep(RESULT_POLL_MS[Math.min(i, RESULT_POLL_MS.length - 1)]);
  }
}

function mix(channels: Float32Array[], n: number): Float32Array {
  if (channels.length === 1) return channels[0].subarray(0, n);
  const out = new Float32Array(n);
  for (const c of channels) for (let i = 0; i < n; i++) out[i] += c[i] / channels.length;
  return out;
}

