// Slack voice clips (docs/channels.md#slack-voice, invariant 1110.2): only the developer's clips are fetched, WebM/Opus
// decodes in process, MP4/AAC through ffmpeg (argument array, killed on timeout, checked once), the size cap holds by
// declared size and while streaming. Against the local fake Slack and a fake ffmpeg; every id and string is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn as nodeSpawn } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { SlackChannel, clipOf, MemberChanged, MissingFilesScope, type SlackMessage } from "../server/slack";
import { SlackInbound } from "../server/slack-inbound";
import { slackApi } from "../server/slack-api";
import { slackText } from "../server/slack-text";
import { abortableEngine, ffmpegRunner, NeedsFfmpeg, transcribeClip, writeCapped, type Ffmpeg } from "../server/slack-voice";
import { DecoderPool, engineTranscriber, UnreadableVoice } from "../server/telegram-voice";
import { EngineLink } from "../server/dictation-engine";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { FAKE_DEVELOPER, dmEvent, fakeSlack, type FakeSlack } from "./support/fake-slack";
import { fakeEngine } from "./support/fake-dictation";
import { webmOpus } from "./support/webm";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

const FAKE_FFMPEG = fileURLToPath(new URL("./fixtures/fake-ffmpeg.mjs", import.meta.url));
const mp4 = (n = 4096) => { const b = Buffer.alloc(n); b.writeUInt32BE(24, 0); b.write("ftypM4A ", 4, "latin1"); return b; };
const clipFile = (id: string, url: string, size: number, mimetype = "audio/webm") => ({ id, user: FAKE_DEVELOPER, url_private_download: url, size, mimetype, subtype: "slack_audio", filetype: "webm" });
/** ffmpeg = the fake, with its own env for this run (never the host's ffmpeg). */
const fakeFfmpeg = (env: Record<string, string>, timeoutMs?: number): Ffmpeg & { spawns: string[][] } => {
  const spawns: string[][] = [];
  const runner = ffmpegRunner({ bin: FAKE_FFMPEG, timeoutMs, spawn: ((cmd: string, args: readonly string[], o: object) => { spawns.push([cmd, ...args]); return nodeSpawn(cmd, args, { ...o, env: { ...process.env, ...env } }); }) as never });
  return Object.assign(runner, { spawns });
};
async function* bytesOf(b: Uint8Array, size = 4096) { for (let i = 0; i < b.length; i += size) yield b.subarray(i, i + size); }

async function connected(t: { after(fn: () => unknown): void }, fake: FakeSlack, messages: SlackMessage[]) {
  const dir = await tempDir(t as never, "slack-voice-");
  const secrets = join(dir, "secrets"); await mkdir(join(secrets, "acme"), { recursive: true });
  await writeFile(join(secrets, "acme", "A"), fake.appToken); await writeFile(join(secrets, "acme", "B"), fake.botToken);
  const channel = new SlackChannel({ directory: join(dir, "slack"), secretsDirectory: secrets, base: fake.base, onMessage: async m => { messages.push(m); }, socket: { backoff: { min: 20, max: 200 }, helloMs: 2_000 } });
  t.after(() => channel.stop());
  await channel.connect({ app_token_file: join(secrets, "acme", "A"), bot_token_file: join(secrets, "acme", "B"), user: FAKE_DEVELOPER });
  channel.start();
  await until(async () => (await channel.status()).transport.state === "connected", "connected");
  return { dir, channel };
}

// slack-answers-one-user, for clips: a stranger's file is never downloaded, decoded or handed on.
test("slack voice: only the configured member's clip is fetched; a stranger's is dropped before any download", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const messages: SlackMessage[] = [];
  const { channel } = await connected(t, fake, messages);
  const stranger = fake.file("Fstranger", webmOpus(2));
  fake.push("events_api", dmEvent("", { user: "U0STRANGER9", subtype: "file_share", files: [clipFile("Fstranger", stranger, 1000)] }));
  const mine = fake.file("Fmine", webmOpus(2));
  fake.push("events_api", dmEvent("", { subtype: "file_share", files: [clipFile("Fmine", mine, 1000)] }));
  await until(() => messages.length === 1, "the developer's clip");
  assert.equal((await channel.status()).dropped, 1);
  assert.deepEqual(messages[0].clip, { id: "Fmine", url: mine, size: 1000, mimetype: "audio/webm" });
  let got = 0; for await (const piece of channel.download(messages[0].clip!, 1_000_000)) got += piece.length;
  assert.equal(got, webmOpus(2).length);
  assert.deepEqual(fake.calls.filter(c => c.method.startsWith("file:")).map(c => c.method), ["file:Fmine"], "the stranger's file is never asked for");
  assert.equal(fake.calls.find(c => c.method === "file:Fmine")?.token, fake.botToken);
});

test("slack voice: the size cap holds by the declared size (no request) and while streaming; a link off Slack's host is refused", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const { channel } = await connected(t, fake, []);
  const url = fake.file("Fbig", Buffer.alloc(300_000), { lie: true });
  const drain = async (it: AsyncIterable<Uint8Array>) => { for await (const _ of it) { /* read */ } };
  await assert.rejects(drain(channel.download({ id: "Fbig", url, size: 300_000, mimetype: "audio/webm" }, 100_000)), UnreadableVoice);
  assert.ok(!fake.calls.some(c => c.method === "file:Fbig"), "declared too large: never requested");
  // Declared small, served large (no content-length): stopped once past the cap while streaming.
  await assert.rejects(drain(channel.download({ id: "Fbig", url, size: 10, mimetype: "audio/webm" }, 100_000)), /larger than/);
  await assert.rejects(drain(channel.download({ id: "Fx", url: "https://elsewhere.example/clip.webm", size: 10, mimetype: "audio/webm" }, 100_000)), /isn't Slack's/);
  // An app made before voice (no files:read): Slack answers with a sign-in page; the developer is told what to add.
  const noScope = fake.file("Fscope", webmOpus(1), { scope: false });
  await assert.rejects(drain(channel.download({ id: "Fscope", url: noScope, size: 10, mimetype: "audio/webm" }, 100_000)), MissingFilesScope);
});

test("slack voice: an MP4/AAC clip goes through ffmpeg as an argument array (no shell), and the check runs once", async t => {
  const dir = await tempDir(t as never, "slack-ff-");
  const log = join(dir, "ffmpeg.log");
  const odd = join(dir, "a b;$(touch pwned)"); await mkdir(odd);
  const ffmpeg = fakeFfmpeg({ FAKE_FFMPEG_LOG: log, FAKE_FFMPEG_SECONDS: "4" });
  const pool = new DecoderPool(); t.after(() => pool.close());
  const engine = fakeEngine();
  const r = await transcribeClip(bytesOf(mp4()), { pool, engine, ffmpeg, directory: odd, sleep: async () => {} });
  assert.equal(r.seconds, 4);
  await transcribeClip(bytesOf(mp4()), { pool, engine, ffmpeg, directory: odd, sleep: async () => {} });
  const runs = (await readFile(log, "utf8")).trim().split("\n").map(l => JSON.parse(l) as { args: string[] });
  assert.equal(runs.filter(x => x.args[0] === "-version").length, 1, "ffmpeg is checked once and the answer kept");
  const decode = runs.find(x => x.args.includes("-i"))!;
  const input = decode.args[decode.args.indexOf("-i") + 1];
  assert.ok(input.startsWith(odd), "the path arrives as one argument, quotes and $() untouched");
  assert.deepEqual(decode.args.slice(-8), ["-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1"]);
  assert.ok(!(await readdir(dir)).includes("pwned"), "nothing ran through a shell");
  assert.deepEqual(await readdir(odd), [], "the clip's temp copy is removed");
});

test("slack voice: an ffmpeg run past its timeout is killed, and the clip is unreadable", async t => {
  const dir = await tempDir(t as never, "slack-ff-");
  const log = join(dir, "ffmpeg.log");
  const ffmpeg = fakeFfmpeg({ FAKE_FFMPEG_LOG: log, FAKE_FFMPEG_HANG: "1" }, 300);
  const pool = new DecoderPool(); t.after(() => pool.close());
  await assert.rejects(transcribeClip(bytesOf(mp4()), { pool, engine: fakeEngine(), ffmpeg, directory: dir, sleep: async () => {} }), /took longer than/);
  const pid = (await readFile(log, "utf8")).trim().split("\n").map(l => JSON.parse(l) as { args: string[]; pid: number }).find(x => x.args.includes("-i"))!.pid;
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, "the hung ffmpeg gone");
});

test("slack voice: no ffmpeg means NeedsFfmpeg for AAC, while WebM/Opus still transcribes in process", async t => {
  const dir = await tempDir(t as never, "slack-ff-");
  const missing = ffmpegRunner({ bin: join(dir, "no-such-ffmpeg") });
  const pool = new DecoderPool(); t.after(() => pool.close());
  await assert.rejects(transcribeClip(bytesOf(mp4()), { pool, engine: fakeEngine(), ffmpeg: missing, directory: dir }), NeedsFfmpeg);
  const r = await transcribeClip(bytesOf(webmOpus(20)), { pool, engine: fakeEngine(), ffmpeg: missing, directory: dir, sleep: async () => {} });
  assert.equal(r.seconds, 20);
  await assert.rejects(transcribeClip(bytesOf(Buffer.from("not audio at all")), { pool, engine: fakeEngine(), ffmpeg: missing, directory: dir }), UnreadableVoice);
  await assert.rejects(transcribeClip(bytesOf(webmOpus(30)), { pool, engine: fakeEngine(), ffmpeg: missing, directory: dir, maxBytes: 2000 }), /larger than/);
});

test("slack voice: a clip becomes a voice item in its batch; one that can't be read gets one line in its thread", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t as never, "slack-in-");
  const api = slackApi({ token: fake.botToken, base: fake.base });
  const delivered: string[] = [];
  let fail: Error | null = null;
  const inbound = new SlackInbound({
    directory: join(dir, "slack"), app: async () => "appkey1", withApi: fn => fn(api), quietMs: 100, firstMs: 10,
    deliver: async (_t, text) => { delivered.push(text); },
    transcribe: async () => { if (fail) throw fail; return { text: "ship the acme fix today", seconds: 7, parts: 1 }; },
  });
  t.after(() => inbound.stop());
  const msg = (ts: string): SlackMessage => ({ channel: "slack", key: `ev:${ts}`, dm: "D0ACMEDM01", ts, threadTs: null, user: FAKE_DEVELOPER, text: "", at: Date.now(), clip: clipOf([clipFile("F1", "http://127.0.0.1:1/api/files/F1", 10)], FAKE_DEVELOPER) });
  await inbound.message(msg("1700000100.000100"));
  await until(() => delivered.length === 1, "the clip's batch");
  assert.match(delivered[0], /a voice note/);
  assert.match(delivered[0], /ship the acme fix today/);
  for (const [error, line] of [[new NeedsFfmpeg(), slackText.clipNeedsFfmpeg], [new MissingFilesScope(), slackText.clipNeedsScope], [new UnreadableVoice("no audio in it"), slackText.clipUnreadable("no audio in it")]] as const) {
    fail = error;
    const before = fake.posts().length;
    await inbound.message(msg(`17000002${before}0.000100`));
    await until(() => fake.posts().length === before + 1, `the line for ${error.name}`);
    assert.equal(fake.posts().at(-1)!.body.text, line);
  }
  assert.equal(delivered.length, 1, "an unreadable clip delivers nothing");
});

// CR #1114: the bot token goes over HTTPS only (plain HTTP just to a loopback fake), and never into an error.
test("slack voice: a clip link over plain HTTP is refused even on Slack's own host, and a download error never carries the token", async t => {
  const dir = await tempDir(t as never, "slack-https-");
  let asked = 0;
  const real = new SlackChannel({ directory: join(dir, "slack"), secretsDirectory: join(dir, "secrets"), base: "https://slack.com/api", fetch: (async () => { asked++; return new Response("x"); }) as never });
  t.after(() => real.stop());
  const drain = async (it: AsyncIterable<Uint8Array>) => { for await (const _ of it) { /* read */ } };
  for (const url of ["http://slack.com/files-pri/T0ACME001-F1/clip.webm", "http://files.slack.com/files-pri/T0ACME001-F1/clip.webm"]) {
    await assert.rejects(drain(real.download({ id: "F1", url, size: 10, mimetype: "audio/webm" }, 100_000)), /isn't Slack's/, url);
  }
  const plain = new SlackChannel({ directory: join(dir, "plain"), secretsDirectory: join(dir, "secrets"), base: "http://slack.example/api", fetch: (async () => { asked++; return new Response("x"); }) as never });
  t.after(() => plain.stop());
  await assert.rejects(drain(plain.download({ id: "F1", url: "http://slack.example/files/F1", size: 10, mimetype: "audio/webm" }, 100_000)), /isn't Slack's/, "an http base off loopback is no fake");
  assert.equal(asked, 0, "nothing is requested");
  const fake = await fakeSlack(); t.after(() => fake.close());
  const { dir: line } = await connected(t, fake, []);
  const leaky = new SlackChannel({ directory: join(line, "slack"), secretsDirectory: join(line, "secrets"), base: fake.base, fetch: (async () => { throw new Error(`socket hang up with Bearer ${fake.botToken}`); }) as never });
  t.after(() => leaky.stop());
  const error = await drain(leaky.download({ id: "F2", url: fake.file("F2", webmOpus(1)), size: 10, mimetype: "audio/webm" }, 100_000)).then(() => null, (e: Error) => e);
  assert.ok(error, "the download fails");
  assert.ok(!String(error!.message).includes(fake.botToken) && !String(error!.stack).includes(fake.botToken), "the token is cut out");
});

test("slack voice: a clip that stops early (no ffmpeg, not audio) closes its download at once", async t => {
  const dir = await tempDir(t as never, "slack-close-");
  const pool = new DecoderPool(); t.after(() => pool.close?.());
  const missing: Ffmpeg = { available: async () => false, decode: () => { throw new Error("never"); } };
  for (const bytes of [mp4(), Buffer.from("not audio at all, just words")]) {
    let closed = false;
    async function* download() { try { yield bytes.subarray(0, 12); yield bytes.subarray(12); yield bytes.subarray(0, 4); } finally { closed = true; } }
    await assert.rejects(transcribeClip(download(), { pool, engine: fakeEngine(), ffmpeg: missing, directory: dir }));
    assert.ok(closed, "the download's cleanup ran");
  }
});

test("slack voice: a write that fails while waiting for a drain rejects (no hang, no unhandled rejection)", async t => {
  const dir = await tempDir(t as never, "slack-write-");
  const failing = () => new Writable({ highWaterMark: 4, write(_chunk: unknown, _enc: string, done: (e?: Error) => void) { setImmediate(() => done(Object.assign(new Error("file too large"), { code: "EFBIG" }))); } });
  async function* bytes() { for (let i = 0; i < 4; i++) yield new Uint8Array(1024); }
  const hung = new Promise<string>(resolve => { const timer = setTimeout(() => resolve("hung"), 2_000); timer.unref(); });
  const outcome = await Promise.race([writeCapped(bytes(), join(dir, "clip.mp4"), 1_000_000, failing).then(() => "wrote", (e: Error) => e.message), hung]);
  assert.equal(outcome, "file too large");
});

test("slack voice: a status reply never waits on the ffmpeg check (unknown reads as null)", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const { dir } = await connected(t, fake, []);
  let known: boolean | null = null;
  const line = new SlackChannel({ directory: join(dir, "slack"), secretsDirectory: join(dir, "secrets"), base: fake.base, ffmpeg: () => known });
  t.after(() => line.stop());
  assert.equal((await line.status()).aacVoice, null, "still checking");
  known = false;
  assert.equal((await line.status()).aacVoice, "needs-ffmpeg");
  known = true;
  assert.equal((await line.status()).aacVoice, "ready");
});

// CR #1114: a clip never holds the batches: its whole run is bounded, and settling it is saved with retries.
const clipMsg = (ts: string, dm = "D0ACMEDM01", user = FAKE_DEVELOPER, file = "F1"): SlackMessage => ({ channel: "slack", key: `ev:${ts}`, dm, ts, threadTs: null, user, text: "", at: Date.now(), clip: clipOf([clipFile(file, `http://127.0.0.1:1/api/files/${file}`, 10)], FAKE_DEVELOPER) });
const textMsg = (ts: string, text: string, dm = "D0ACMEDM01", user = FAKE_DEVELOPER): SlackMessage => ({ ...clipMsg(ts, dm, user), clip: null, text });

test("slack voice: a clip whose engine never answers fails at its deadline, aborts its download, and the batch goes on", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t as never, "slack-in-");
  const api = slackApi({ token: fake.botToken, base: fake.base });
  const delivered: string[] = [];
  let aborted = false;
  const inbound = new SlackInbound({
    directory: join(dir, "slack"), app: async () => "appkey1", withApi: fn => fn(api), quietMs: 50, firstMs: 10, transcribeMs: 150,
    deliver: async (_t, text) => { delivered.push(text); },
    transcribe: (_clip, signal) => new Promise(() => { signal.addEventListener("abort", () => { aborted = true; }); }),
  });
  t.after(() => inbound.stop());
  await inbound.message(clipMsg("1700000300.000100"));
  await inbound.message(textMsg("1700000300.000200", "and the release notes"));
  await until(() => delivered.length === 1, "the text after the stuck clip");
  assert.match(delivered[0], /and the release notes/);
  assert.ok(aborted, "the clip's signal aborted");
  assert.match(String(fake.posts().at(-1)!.body.text), /took longer than/);
});

test("slack voice: a transcribed clip whose save fails is saved again, and its batch is delivered", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t as never, "slack-in-");
  const api = slackApi({ token: fake.botToken, base: fake.base });
  const delivered: string[] = [];
  let release!: () => void; const ready = new Promise<void>(r => { release = r; });
  let failNext = false;
  const inbound = new SlackInbound({
    directory: join(dir, "slack"), app: async () => "appkey1", withApi: fn => fn(api), quietMs: 50, firstMs: 10, retryMs: 20,
    deliver: async (_t, text) => { delivered.push(text); },
    write: async (path, text) => { if (failNext && !text.includes('"transcribing"')) { failNext = false; throw new Error("disk full"); } await writeFile(path, text); },
    transcribe: async () => { await ready; return { text: "deploy the acme widget", seconds: 3, parts: 1 }; },
  });
  t.after(() => inbound.stop());
  await mkdir(join(dir, "slack"), { recursive: true });
  await inbound.message(clipMsg("1700000400.000100"));
  failNext = true; release();
  await until(() => delivered.length === 1, "the clip's batch after a failed save");
  assert.match(delivered[0], /deploy the acme widget/);
});

test("slack voice: a clip saved as transcribing starts again on load, so it never holds the batches", async t => {
  const dir = await tempDir(t as never, "slack-in-");
  const fake = await fakeSlack(); t.after(() => fake.close());
  const api = slackApi({ token: fake.botToken, base: fake.base });
  const make = (transcribe: () => Promise<{ text: string; seconds: number; parts: number }>, delivered: string[]) => new SlackInbound({
    directory: join(dir, "slack"), app: async () => "appkey1", withApi: fn => fn(api), quietMs: 50, firstMs: 10,
    deliver: async (_t, text) => { delivered.push(text); }, transcribe,
  });
  const first = make(() => new Promise(() => {}), []);
  await first.message(clipMsg("1700000500.000100"));
  first.stop();
  const delivered: string[] = [];
  const second = make(async () => ({ text: "rotate the acme keys", seconds: 2, parts: 1 }), delivered);
  t.after(() => second.stop());
  await second.message(textMsg("1700000500.000200", "after that")); // loads the saved clip, never calls start()
  await until(() => delivered.length === 1, "both, in one batch");
  assert.match(delivered[0], /rotate the acme keys/);
  assert.match(delivered[0], /after that/);
});

test("slack voice: a late clip notice goes nowhere once the member changed (never to the one before, never in another's DM)", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t as never, "slack-in-");
  const api = slackApi({ token: fake.botToken, base: fake.base });
  let member = FAKE_DEVELOPER;
  const delivered: string[] = [];
  let fail!: () => void; const failed = new Promise<void>((_, reject) => { fail = () => reject(new UnreadableVoice("no audio in it")); });
  failed.catch(() => undefined);
  const inbound = new SlackInbound({
    directory: join(dir, "slack"), app: async () => "appkey1", member: async () => member, withApi: fn => fn(api), quietMs: 50, firstMs: 10,
    deliver: async (_t, text) => { delivered.push(text); }, transcribe: () => failed as never,
  });
  t.after(() => inbound.stop());
  await inbound.message(clipMsg("1700000600.000100"));
  member = "U0OTHER0042";
  await inbound.message(textMsg("1700000600.000200", "hello from the new member", "D0OTHERDM2", member));
  fail();
  // The new member's text goes once the clip has settled (its notice, if any, is sent before the batch is scheduled).
  await until(() => delivered.length === 1, "the clip settled and the new member's text went");
  assert.match(delivered[0], /hello from the new member/);
  assert.equal(fake.posts().length, 0, "no notice to the member before, nor in the new member's DM");
});

test("slack voice: an engine request that never answers lets go of the decoder pool at the deadline, so the next clip transcribes", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t as never, "slack-in-");
  const api = slackApi({ token: fake.botToken, base: fake.base });
  const pool = new DecoderPool(); t.after(() => pool.close?.());
  const missing: Ffmpeg = { available: async () => false, decode: () => { throw new Error("never"); } };
  const stalled = fakeEngine();
  const stuck: typeof stalled = { ...stalled, chunk: () => new Promise<void>(() => {}) }; // the engine took the request and never answered
  const working = fakeEngine({ words: () => "merge the acme branch" });
  const delivered: string[] = [];
  const inbound = new SlackInbound({
    directory: join(dir, "slack"), app: async () => "appkey1", withApi: fn => fn(api), quietMs: 50, firstMs: 10, transcribeMs: 300,
    deliver: async (_t, text) => { delivered.push(text); },
    transcribe: (clip, signal) => transcribeClip(bytesOf(webmOpus(2)), { pool, engine: abortableEngine(clip.id === "Fstuck" ? stuck : working, signal, 100), ffmpeg: missing, directory: dir, sleep: async () => {} }),
  });
  t.after(() => inbound.stop());
  await inbound.message(clipMsg("1700000700.000100", undefined, undefined, "Fstuck"));
  await inbound.message(clipMsg("1700000700.000200", undefined, undefined, "Fworks"));
  await until(() => delivered.length === 1, "the second clip, after the first one's deadline");
  assert.match(delivered[0], /merge the acme branch/);
  assert.ok([...stalled.recordings.values()].every(r => r.cancelled), "the stalled recording is cancelled");
  assert.match(String(fake.posts().at(-1)!.body.text), /took longer than/);
});

test("slack voice: a member changed while a clip's settlement is being saved gets no notice meant for the one before", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t as never, "slack-in-");
  const api = slackApi({ token: fake.botToken, base: fake.base });
  let member = FAKE_DEVELOPER;
  let pause: (() => void) | null = null, paused!: () => void;
  const saving = new Promise<void>(r => { paused = r; });
  let fail!: () => void; const failed = new Promise<never>((_, reject) => { fail = () => reject(new UnreadableVoice("no audio in it")); });
  failed.catch(() => undefined);
  const logs: string[] = [];
  const inbound = new SlackInbound({
    directory: join(dir, "slack"), app: async () => "appkey1", member: async () => member, withApi: fn => fn(api), quietMs: 50, firstMs: 10,
    deliver: async () => {}, transcribe: () => failed, log: line => logs.push(line),
    // The settlement's save (the clip gone from the items) waits here until the test lets it go.
    write: async (path, text) => { if (pause === null && !text.includes('"transcribing"') && text.includes('"items":[]')) await new Promise<void>(r => { pause = r; paused(); }); await writeFile(path, text); },
  });
  t.after(() => inbound.stop());
  await mkdir(join(dir, "slack"), { recursive: true });
  await inbound.message(clipMsg("1700000800.000100"));
  fail();
  await saving;
  member = "U0OTHER0042"; // set on the line's own lock while the settlement is saving
  pause!();
  await until(() => logs.some(l => /member changed/.test(l)), "the notice held back");
  assert.equal(fake.posts().length, 0, "nothing to the member before");
});

test("slack voice: a silent engine socket keeps nothing pending after a clip's deadline, and the recording it started is cancelled by its id", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t as never, "slack-in-");
  const got: { op: string; recording?: string }[] = [];
  // The engine takes every request and never answers (its socket stays open).
  const server = createServer(socket => { socket.on("error", () => undefined); createInterface({ input: socket }).on("line", raw => { got.push(JSON.parse(raw)); }); });
  const sock = join(dir, "engine.sock");
  await new Promise<void>(resolve => server.listen(sock, resolve));
  const link = new EngineLink(sock);
  t.after(async () => { link.close(); await new Promise<void>(resolve => server.close(() => resolve())); }); // the link first
  const api = slackApi({ token: fake.botToken, base: fake.base });
  const pool = new DecoderPool(); t.after(() => pool.close?.());
  const missing: Ffmpeg = { available: async () => false, decode: () => { throw new Error("never"); } };
  const inbound = new SlackInbound({
    directory: join(dir, "slack"), app: async () => "appkey1", withApi: fn => fn(api), quietMs: 50, firstMs: 10, transcribeMs: 200,
    deliver: async () => {},
    transcribe: (_clip, signal) => transcribeClip(bytesOf(webmOpus(2)), { pool, engine: abortableEngine(engineTranscriber(link, "follow-up-slack", { signal, cancelMs: 100 }), signal, 100), ffmpeg: missing, directory: dir, sleep: async () => {} }),
  });
  t.after(() => inbound.stop());
  await inbound.message(clipMsg("1700000900.000100"));
  await until(() => got.some(l => l.op === "cancel"), "the stalled start cancelled");
  const start = got.find(l => l.op === "start")!;
  assert.equal(got.find(l => l.op === "cancel")!.recording, start.recording, "cancelled by the id given up front, though start never answered");
  await until(() => link.inFlight === 0, "nothing pending on the link (the cancel is bounded too)");
});

test("slack: a member changed while a send waits on its tokens stops the send under the line's lock (setUser)", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const { channel } = await connected(t, fake, []);
  const send = channel.withApi(api => api.postMessage({ channel: "D0ACMEDM01", text: "for the member before" }), FAKE_DEVELOPER);
  const changed = channel.setUser("U0OTHER0042"); // lands while the send is still reading its tokens
  await assert.rejects(send, MemberChanged);
  await changed;
  assert.equal(fake.posts().length, 0, "nothing reached Slack");
  await channel.withApi(api => api.postMessage({ channel: "D0OTHERDM2", text: "for the member now" }), "U0OTHER0042");
  assert.equal(fake.posts().length, 1, "a send for the current member goes");
});

// CR #1114: redirects are followed by hand, a few hops at most, and only to HTTPS on a Slack file host; the token only
// ever goes to such a host, and a body from anywhere else is never read.
test("slack voice: a clip download follows redirects only to HTTPS on Slack's file host, a few hops at most", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const { dir } = await connected(t, fake, []);
  const asked: { url: string; auth: string | null }[] = [];
  let hops: Record<string, string> = {};
  const fetchFake = (async (input: URL | string, init: RequestInit) => {
    const url = String(input);
    asked.push({ url, auth: new Headers(init.headers).get("authorization") });
    assert.equal(init.redirect, "manual", "fetch never follows on its own");
    if (hops[url]) return new Response(null, { status: 302, headers: { location: hops[url] } });
    return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "audio/webm" } });
  }) as never;
  const line = new SlackChannel({ directory: join(dir, "slack"), secretsDirectory: join(dir, "secrets"), base: fake.base, fetch: fetchFake });
  t.after(() => line.stop());
  const drain = async (it: AsyncIterable<Uint8Array>) => { let n = 0; for await (const p of it) n += p.length; return n; };
  const clip = (url: string) => ({ id: "F1", url, size: 10, mimetype: "audio/webm" });
  const start = "https://files.slack.com/files-pri/T0ACME001-F1/clip.webm";

  hops = { [start]: "https://files.slack.com/files-pri/T0ACME001-F1/download/clip.webm" };
  assert.equal(await drain(line.download(clip(start), 100_000)), 3, "a hop on the file host is followed");
  assert.equal(asked.length, 2);
  assert.ok(asked.every(a => a.auth === `Bearer ${fake.botToken}`), "the token goes only to the file host");

  for (const away of ["https://cdn.example.net/clip.webm", "http://files.slack.com/files-pri/T0ACME001-F1/clip.webm"]) {
    asked.length = 0; hops = { [start]: away };
    await assert.rejects(drain(line.download(clip(start), 100_000)), /isn't Slack's/, away);
    assert.deepEqual(asked.map(a => a.url), [start], `${away}: never asked`);
  }

  asked.length = 0; hops = { [start]: "https://acme-example.slack.com/signin?redir=files" };
  await assert.rejects(drain(line.download(clip(start), 100_000)), MissingFilesScope, "Slack's sign-in page: the app lacks files:read");
  assert.equal(asked.length, 1);

  asked.length = 0;
  hops = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`${start}?hop=${i}`, `${start}?hop=${i + 1}`]));
  await assert.rejects(drain(line.download(clip(`${start}?hop=0`), 100_000)), /too many redirects/);
  assert.ok(asked.length <= 4, "a few hops at most");
});
