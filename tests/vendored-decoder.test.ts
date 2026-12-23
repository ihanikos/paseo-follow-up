// The worker decodes voice with a built copy of opus-decoder (scripts/vendor-ascii.mjs, invariant 1024). The build
// rewrites how the package's WASM is spelled, so this holds the audio to it: the same clip through the npm package and
// through the copy gives the same bytes to the engine, by the Telegram route (Ogg) and the Slack one (WebM).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { transcribeClip } from "../server/slack-voice";
import { DecoderPool, transcribeVoice, UnreadableVoice, type OpusDecoder } from "../server/telegram-voice";
import { fakeEngine } from "./support/fake-dictation";
import { oggOpus } from "./support/ogg";
import { TONE_MONO, TONE_STEREO } from "./support/opus-tone";
import { tempDir } from "./support/store-temp-dir";
import { webmOpus } from "./support/webm";

async function* pieces(bytes: Uint8Array, size = 2 ** 10) { for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size); }

/** The package as npm installs it: what the copy is built from. */
const npmPool = () => new DecoderPool({
  create: async options => {
    const { OpusDecoder } = await import("opus-decoder");
    return new OpusDecoder({ ...options, preSkip: 0 }) as unknown as OpusDecoder;
  },
});

type Route = (bytes: AsyncIterable<Uint8Array>, pool: DecoderPool, engine: ReturnType<typeof fakeEngine>) => Promise<{ seconds: number }>;

/** What the engine receives for a clip: the samples' hash, how many, and the loudest one. */
async function heard(route: Route, clip: Uint8Array, pool: DecoderPool) {
  const engine = fakeEngine();
  const hash = createHash("sha256");
  let samples = 0, peak = 0;
  const chunk = engine.chunk.bind(engine);
  engine.chunk = async (id, seq, pcm) => {
    hash.update(pcm);
    const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    for (let i = 0; i < pcm.byteLength; i += 2) peak = Math.max(peak, Math.abs(view.getInt16(i, true)));
    samples += pcm.byteLength / 2;
    await chunk(id, seq, pcm);
  };
  try {
    await route(pieces(clip), pool, engine);
    return { sha: hash.digest("hex"), samples, peak, error: null };
  } catch (error) {
    assert.ok(error instanceof UnreadableVoice, String(error));
    return { sha: hash.digest("hex"), samples, peak, error: error.message };
  }
}

test("the built decoder gives the engine the same bytes as the npm package, for Telegram and Slack clips", async t => {
  const directory = await tempDir(t, "follow-vendored-decoder-");
  const ffmpeg = { available: async () => false, decode: () => { throw new Error("ffmpeg isn't needed here"); } } as unknown as Parameters<typeof transcribeClip>[1]["ffmpeg"];
  const sleep = async () => {};
  const telegram: Route = (bytes, pool, engine) => transcribeVoice(bytes, { pool, engine, sleep });
  const slack: Route = (bytes, pool, engine) => transcribeClip(bytes, { pool, engine, ffmpeg, directory, sleep });
  const built = new DecoderPool(), npm = npmPool();
  t.after(() => { built.close(); npm.close(); });

  const seconds = 12;
  for (const [name, route, clip] of [
    ["Telegram, mono", telegram, oggOpus(seconds, TONE_MONO)],
    ["Telegram, stereo", telegram, oggOpus(seconds, TONE_STEREO, 2)],
    ["Slack, mono", slack, webmOpus(seconds, { packets: TONE_MONO })],
    ["Slack, stereo", slack, webmOpus(seconds, { packets: TONE_STEREO, channels: 2 })],
  ] as const) {
    const [a, b] = [await heard(route, clip, npm), await heard(route, clip, built)];
    assert.equal(a.error, null, name);
    assert.ok(a.samples > (seconds - 1) * 16_000, `${name}: the whole clip was decoded (${a.samples} samples)`);
    assert.ok(a.peak > 3_000, `${name}: the clip is a tone, not silence (loudest sample ${a.peak})`);
    assert.deepEqual(b, a, name);
  }

  // Damaged packets take the decoder's error path (and its error strings), which must match too.
  const damaged = TONE_MONO.map((p, i) => i % 3 ? p : Uint8Array.from([0xff, 0xff, ...p.subarray(2, 9)]));
  for (const [name, route, clip] of [
    ["Telegram, damaged packets", telegram, oggOpus(2, damaged)],
    ["Slack, damaged packets", slack, webmOpus(2, { packets: damaged })],
    ["Telegram, only damaged packets", telegram, oggOpus(2, Uint8Array.of(0xff, 0xff, 1))],
  ] as const) assert.deepEqual(await heard(route, clip, built), await heard(route, clip, npm), name);
});
