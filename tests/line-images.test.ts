// Images on a chat line: what the developer sends or forwards on Slack and Telegram reaches the agent as an image, under
// its message's words, and one that can't is named in the thread with why. Every name, word and id is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ownWords } from "../shared/agent-text.mjs";
import { startApproval } from "../shared/overseer";
import { MAX_IMAGE_BYTES, MAX_IMAGES, type ImageRef } from "../shared/images";
import { ImageStore, lineImageIds } from "../server/image-store";
import { batchFor, LineImages, PictureRefused, type Picture } from "../server/line-images";
import { SlackChannel } from "../server/slack";
import { SlackInbound } from "../server/slack-inbound";
import { slackApi } from "../server/slack-api";
import { TelegramInbound, type InboundOptions } from "../server/telegram-inbound";
import { telegramApi, type TgMessage, type TgOrigin } from "../server/telegram-api";
import { dmEvent, FAKE_DEVELOPER, fakeSlack } from "./support/fake-slack";
import { fakeTelegram } from "./support/fake-telegram";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

type T = { after(fn: () => unknown): void };
type Sent = { text: string; key: string; images: ImageRef[]; files: number };
const png = (n = 64, fill = 1) => { const b = Buffer.alloc(n, fill); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b); return b; };
const jpg = (n = 64) => { const b = Buffer.alloc(n, 2); Buffer.from([0xff, 0xd8, 0xff]).copy(b); return b; };

async function slack(t: T, o: { noImages?: string; decide?: boolean; ms?: number; hold?: () => Promise<void> } = {}) {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t as never, "line-img-slack-");
  const secrets = join(dir, "secrets", "acme"); await mkdir(secrets, { recursive: true });
  await writeFile(join(secrets, "APP"), fake.appToken); await writeFile(join(secrets, "BOT"), fake.botToken);
  const store = new ImageStore(dir), sent: Sent[] = [], claimed: string[] = [];
  const api = slackApi({ token: fake.botToken, base: fake.base });
  let channel: SlackChannel;
  const file = join(dir, "slack-in", "inbound.json");
  const make = (over: { fail?: () => boolean } = {}) => new SlackInbound({
    directory: join(dir, "slack-in"), app: async () => "appkey1", member: async () => FAKE_DEVELOPER, withApi: fn => fn(api), quietMs: 60, firstMs: 10, retryMs: 10,
    images: { store, ms: o.ms, load: async (url, max, signal) => { await o.hold?.(); return channel.image(url, max, signal); } },
    deliver: async (text, key, images) => {
      if (over.fail?.()) throw new Error("not ready");
      sent.push({ text, key, images, files: (await store.read(images)).length });
      if (o.noImages && images.length) return { noImages: o.noImages };
    },
    ...(o.decide ? { decide: { press: async () => null, claims: async (_d: string, _t: string | null, text: string) => { claimed.push(text); return true; }, typed: async () => null } } : {}),
  });
  const inbound = make(); t.after(() => inbound.stop());
  let current = inbound;
  channel = new SlackChannel({ directory: join(dir, "slack"), secretsDirectory: join(dir, "secrets"), base: fake.base, onMessage: m => current.message(m), socket: { backoff: { min: 20, max: 200 }, helloMs: 2_000 } });
  t.after(() => channel.stop());
  channel.start();
  await channel.connect({ app_token_file: join(secrets, "APP"), bot_token_file: join(secrets, "BOT"), user: FAKE_DEVELOPER });
  await until(async () => (await channel.status()).transport.state === "connected", "connected");
  const image = (name: string, bytes: Uint8Array, more: Record<string, unknown> = {}, how: Parameters<typeof fake.file>[2] = {}) => ({ id: `F-${name}`, user: FAKE_DEVELOPER, name, mimetype: "image/png", size: bytes.length, url_private_download: fake.file(name.replace(/ /g, "_"), bytes, { type: "image/png", ...how }), ...more });
  const send = (text: string, more: Record<string, unknown> = {}) => { const p = dmEvent(text, { subtype: more.files ? "file_share" : undefined }); Object.assign(p.event, more); fake.push("events_api", p); return p.event; };
  const said = () => fake.posts().map(p => String(p.body.text));
  return { fake, dir, file, store, sent, claimed, inbound, channel, make, use: (next: SlackInbound) => { current = next; }, image, send, said, kept: () => readdir(store.dir).catch(() => [] as string[]) };
}
const share = (text: string, files: unknown[]) => ({ is_share: true, is_msg_unfurl: true, text, author_name: "Robin Vale", channel_id: "D0ACMEDM77", ts: "1699999000.000300", from_url: "https://acme.example/archives/D0ACMEDM77/p1", files });

test("Slack: an image goes with its words, and one without words goes too; nothing is said in the thread", async t => {
  const r = await slack(t);
  r.send("is this right?", { files: [r.image("plan.png", png())] });
  await until(() => r.sent.length === 1, "delivered");
  assert.deepEqual(r.sent[0].images.map(i => [i.name, i.mimeType, i.bytes]), [["plan.png", "image/png", 64]]);
  assert.equal(r.sent[0].files, 1);
  assert.match(r.sent[0].text, /is this right\?\n\n\[image\] plan\.png\n/);
  assert.equal(r.fake.calls.find(c => c.method === "file:plan.png")?.token, r.fake.botToken);
  r.send("", { files: [r.image("only.png", png())] });
  await until(() => r.sent.length === 2, "delivered");
  assert.match(r.sent[1].text, /\(a message\):\n\n\[thread\] Slack thread [\d.]+\n\n\[image\] only\.png\n/);
  assert.deepEqual(r.said(), []);
});

test("Slack: a forwarded image arrives under who sent it, marked as theirs, with or without words", async t => {
  const r = await slack(t);
  r.send("what is this?", { files: [r.image("mine.png", png(70))], attachments: [share("look at this chart", [r.image("chart.png", png(80))])] });
  await until(() => r.sent.length === 1, "delivered");
  assert.match(r.sent[0].text, /what is this\?\n\n\[image\] mine\.png\n\nfwd> Forwarded message from Robin Vale[^\n]*\nfwd> look at this chart\nfwd> \[image\] chart\.png\n/);
  assert.deepEqual(r.sent[0].images.map(i => i.name), ["mine.png", "chart.png"], "in the order the text names them");
  r.send("", { attachments: [share("", [r.image("bare.png", png())])] });
  await until(() => r.sent.length === 2, "delivered");
  assert.match(r.sent[1].text, /fwd> Forwarded message from Robin Vale[^\n]*\nfwd> \[image\] bare\.png/);
  assert.equal(ownWords(r.sent[1].text), "");
  assert.deepEqual(r.said(), []);
});

test("Slack: an image that can't be fetched is named with why, and the words still go", async t => {
  const r = await slack(t);
  // Slack answers its sign-in page. The app may read files: this one isn't open to it.
  r.send("see", { attachments: [share("theirs", [r.image("closed.png", png(), {}, { scope: false })])] });
  await until(() => r.sent.length === 1 && r.said().length === 1, "delivered and said");
  assert.equal(r.said()[0], "A forwarded image (closed.png) didn't arrive: Slack doesn't let the app open it. Save it and send it to the app yourself.");
  assert.match(r.sent[0].text, /\[undelivered\] a forwarded image \(closed\.png\)/);
  assert.deepEqual(r.sent[0].images, []);
  // The app has no files:read: how to add it.
  r.fake.scopes.splice(r.fake.scopes.indexOf("files:read"), 1);
  r.send("", { files: [r.image("plan.png", png(), {}, { scope: false })] });
  await until(() => r.said().length === 2, "said");
  assert.match(r.said()[1], /^An image \(plan\.png\) didn't arrive: your Slack app can't read files\. Under OAuth & Permissions|^An image \(plan\.png\) didn't arrive: your Slack app can't read files\. Under OAuth &amp; Permissions/);
  assert.match(r.said()[1], /files:read bot scope, reinstall the app, then send it again\.$/);
  // Never asked for outside Slack's file host, and an image that isn't one.
  r.send("", { files: [r.image("else.png", png(), { url_private_download: "https://elsewhere.example/else.png" }), r.image("fake.png", Buffer.from("<svg></svg>"))] });
  await until(() => r.said().length === 3, "said");
  assert.match(r.said()[2], /^An image \(else\.png\) didn't arrive: it isn't a file in Slack\.[^\n]*\nAn image \(fake\.png\) didn't arrive: it can't be read\. Only PNG, JPEG, GIF and WebP images reach your agents\.$/);
  assert.equal(r.sent.length, 1, "nothing but the words with something in them");
  assert.deepEqual(await r.kept(), [], "nothing is kept of a refused file");
});

test("Slack: one over 5 MB, or a kind no agent takes, goes as the smaller copy Slack made; without one it is named", async t => {
  const r = await slack(t);
  const small = r.fake.file("small", jpg(), { type: "image/jpeg" });
  r.send("", { files: [r.image("huge.png", png(), { size: MAX_IMAGE_BYTES + 1, thumb_1024: small }), r.image("phone.heic", png(), { mimetype: "image/heic", thumb_720: small })] });
  await until(() => r.sent.length === 1, "delivered");
  assert.deepEqual(r.sent[0].images.map(i => [i.name, i.mimeType]), [["huge.png (a smaller copy)", "image/jpeg"], ["phone.heic (a smaller copy)", "image/jpeg"]]);
  assert.ok(!r.fake.calls.some(c => c.method === "file:huge.png"), "declared too large: never asked for");
  r.send("", { files: [r.image("vast.png", png(), { size: 12 * 1024 * 1024 }), r.image("lied.png", png(MAX_IMAGE_BYTES + 10), { size: 10 }, { lie: true })] });
  await until(() => r.said().length === 1, "said");
  assert.equal(r.said()[0], "An image (vast.png) didn't arrive: it is 12 MB, and the most is 5 MB.\nAn image (lied.png) didn't arrive: it is larger than 5 MB.");
});

test("Slack: more images than one message takes go in several, each once, forwarded ones under their forward", async t => {
  const r = await slack(t);
  r.send("all of them", { files: Array.from({ length: 7 }, (_, i) => r.image(`own${i}.png`, png(64 + i))), attachments: [share("theirs", [r.image("f0.png", png(90)), r.image("f1.png", png(91))])] });
  await until(() => r.sent.flatMap(s => s.images).length === 9, "all delivered");
  assert.ok(r.sent.every(s => s.images.length <= MAX_IMAGES));
  assert.equal(new Set(r.sent.map(s => s.key)).size, r.sent.length, "a key of its own each, or the queue would take only the first");
  assert.deepEqual(r.sent.flatMap(s => s.images.map(i => i.name)).sort(), ["f0.png", "f1.png", ...Array.from({ length: 7 }, (_, i) => `own${i}.png`)]);
  for (const s of r.sent) assert.deepEqual([...s.text.matchAll(/\[image\] (\S+)/g)].map(m => m[1]), s.images.map(i => i.name), "named in the order they go");
  assert.equal(r.sent.map(s => s.text).join("\n").split("fwd> theirs").length, 2, "its words once");
  for (const s of r.sent) if (/fwd> \[image\]/.test(s.text)) assert.match(s.text, /fwd> Forwarded message from Robin Vale/);
});

test("Slack: a restart while an image is on its way fetches it again; one stored and not delivered keeps its file", async t => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let held = true;
  const r = await slack(t, { hold: () => held ? gate : Promise.resolve() });
  r.send("look", { files: [r.image("plan.png", png())] });
  await until(async () => /"fetching":/.test(await readFile(r.file, "utf8").catch(() => "")), "on disk, still fetching");
  r.inbound.stop(); held = false; release();
  // It refuses for good: a delivery it had begun can end after its stop, beside the third's (the queue takes a key once).
  const second = r.make({ fail: () => true }); t.after(() => second.stop()); r.use(second);
  await second.start();
  await until(async () => (await second.pending()).batches === 1, "frozen, not delivered");
  second.stop();
  // The worker's start sweeps what nothing references: the line's file counts, read before the queue.
  const ids = await lineImageIds(r.file);
  assert.equal(ids.length, 1);
  const later = new ImageStore(r.dir);
  assert.equal(await later.sweep(async () => ids), 0);
  const third = r.make(); t.after(() => third.stop());
  await third.start();
  await until(() => r.sent.length === 1, "delivered");
  assert.deepEqual([r.sent[0].images.map(i => i.id), r.sent[0].files], [ids, 1]);
  await until(async () => (await lineImageIds(r.file)).length === 0, "the line let go of it");
});

test("Slack: an agent that takes no images gets the words, the developer is told, and the files go", async t => {
  const r = await slack(t, { noImages: "Acme CLI" });
  r.send("see these", { files: [r.image("a.png", png()), r.image("b.png", png(65))] });
  await until(() => r.said().length === 1, "said");
  assert.equal(r.said()[0], "The 2 images didn't arrive: Acme CLI can't take images. The rest of the message did.");
  await until(async () => (await r.kept()).length === 0, "nothing kept");
});

test("an image is no decision's answer, and its name is never read as the developer's words", async t => {
  const r = await slack(t, { decide: true });
  r.send("A", { files: [r.image("yes start ACME-12.png", png())] });
  await until(() => r.sent.length === 1, "delivered");
  assert.deepEqual(r.claimed, []);
  assert.equal(ownWords(r.sent[0].text), "A\n\n[image]");
  r.send("", { files: [r.image("please fix the importer.png", png())] });
  await until(() => r.sent.length === 2, "delivered");
  assert.equal(ownWords(r.sent[1].text), "[image]", "still a message of theirs");
  assert.equal(startApproval(r.sent[1].text, "Start ACME-12?"), null);
});

const DANA = 7001;
const ORIGIN: TgOrigin = { type: "user", date: 1_699_999_000, sender_user: { id: 7002, is_bot: false, first_name: "Robin", last_name: "Vale" } };
async function telegram(t: T, o: Partial<InboundOptions> = {}) {
  const fake = await fakeTelegram(); t.after(() => fake.close());
  const dir = await tempDir(t as never, "line-img-tg-");
  const api = telegramApi({ token: fake.token, base: fake.base }), store = new ImageStore(dir), sent: Sent[] = [];
  const make = () => new TelegramInbound({
    directory: dir, bot: async () => "42", withApi: fn => fn(api), quietMs: 60, firstMs: 10, retryMs: 10, images: { store }, transcribe: async () => ({ text: "spoken", seconds: 1 }) as never,
    deliver: async (_t, text, key, images) => { sent.push({ text, key, images, files: (await store.read(images)).length }); }, targets: async () => [], ...o,
  });
  const inbound = make(); t.after(() => inbound.stop());
  let n = 500;
  const send = (m: Partial<TgMessage>) => { const id = ++n; return inbound.message({ channel: "telegram", updateId: id, chatId: DANA, messageId: id, userId: DANA, name: "Dana", at: 0, message: { message_id: id, date: 1_700_000_000, chat: { id: DANA, type: "private" }, ...m } }); };
  const photo = (bytes: Uint8Array, more: { file_size?: number } = {}) => ({ file_id: fake.addFile(bytes), file_unique_id: "u", width: bytes.length, height: 1, file_size: bytes.length, ...more });
  return { fake, dir, store, sent, inbound, make, send, photo, said: () => fake.sent.filter(m => /didn't arrive/.test(m.text)).map(m => m.text), kept: () => readdir(store.dir).catch(() => [] as string[]) };
}

test("Telegram: a photo goes at its largest size with its caption; a forwarded one and an image sent as a file too", async t => {
  const r = await telegram(t);
  await r.send({ photo: [r.photo(jpg(50)), r.photo(jpg(500))], caption: "/send is this right?" });
  await until(() => r.sent.length === 1, "delivered");
  assert.match(r.sent[0].text, /\/send is this right\?\n\n\[image\] photo\.jpg/, "a caption is no command: its photo would be lost");
  assert.deepEqual([r.sent[0].images.map(i => i.bytes), r.sent[0].files], [[500], 1]);
  await r.send({ photo: [r.photo(jpg(60))], forward_origin: ORIGIN });
  await until(() => r.sent.length === 2, "delivered");
  assert.match(r.sent[1].text, /fwd> Forwarded message from Robin Vale[^\n]*\nfwd> \[image\] photo\.jpg/);
  await r.send({ document: { file_id: r.fake.addFile(png()), file_name: "plan.png", mime_type: "image/png", file_size: 64 } });
  await until(() => r.sent.length === 3, "delivered");
  assert.match(r.sent[2].text, /\[image\] plan\.png/);
  assert.deepEqual(r.said(), []);
});

test("Telegram: an album arrives whole, in as many messages as it takes", async t => {
  const r = await telegram(t);
  for (let i = 0; i < 8; i++) await r.send({ photo: [r.photo(jpg(100 + i))], media_group_id: "g1", ...(i ? {} : { caption: "eight of them" }) });
  await until(() => r.sent.flatMap(s => s.images).length === 8, "all delivered");
  assert.ok(r.sent.every(s => s.images.length <= MAX_IMAGES));
  assert.deepEqual(r.sent.flatMap(s => s.images.map(i => i.bytes)), Array.from({ length: 8 }, (_, i) => 100 + i));
  assert.deepEqual(r.said(), []);
});

test("Telegram: one that can't be fetched is named with why and its caption goes; a GIF is still named", async t => {
  const r = await telegram(t);
  await r.send({ photo: [{ file_id: "gone", file_unique_id: "u", width: 1, height: 1 }], caption: "see" });
  await until(() => r.sent.length === 1 && r.said().length === 1, "delivered and said");
  assert.match(r.said()[0], /^A photo didn't arrive: Telegram didn't send the file \(.*invalid file_id.*\)\. Send it again\.$/);
  assert.match(r.sent[0].text, /see\n\n\[undelivered\] a photo/);
  await r.send({ document: { file_id: "x", file_name: "a<b>.png", mime_type: "image/png", file_size: 12 * 1024 * 1024 } });
  await until(() => r.said().length === 2, "said");
  assert.equal(r.said()[1], "An image (a&lt;b&gt;.png) didn't arrive: it is 12 MB, and the most is 5 MB.");
  await r.send({ animation: { file_id: "g" }, document: { file_id: "g", mime_type: "image/gif" } });
  await until(() => r.said().length === 3, "said");
  assert.equal(r.said()[2], "A GIF didn't arrive: only text, images and voice notes reach Follow-up from Telegram.");
  assert.equal(r.sent.length, 1);
  assert.deepEqual(await r.kept(), []);
});

test("Telegram: a photo saved before a restart is fetched after it", async t => {
  const r = await telegram(t);
  r.fake.fail("getFile", 502, "Bad Gateway", 1);
  await r.send({ photo: [r.photo(jpg(70))] });
  r.inbound.stop();
  const again = r.make(); t.after(() => again.stop());
  await again.start();
  await until(() => r.sent.length === 1, "delivered");
  assert.equal(r.sent[0].files, 1);
  assert.equal((await r.kept()).length, 1, "the stopped worker left nothing of its own");
});

test("Telegram: a save that fails once the image is in is tried again, and its file is still there", async t => {
  let fail = 0;
  const r = await telegram(t, { write: async (path, text) => {
    if (/"images":/.test(text) && fail++ < 2) throw new Error("disk full");
    await writeFile(path, text);
  } });
  await r.send({ photo: [r.photo(jpg(70))], caption: "look" });
  await until(() => r.sent.length === 1, "delivered");
  assert.ok(fail > 2, "the save failed");
  assert.deepEqual([r.sent[0].images.length, r.sent[0].files], [1, 1]);
});

const picture = (at: string, over: Partial<Picture> = {}): Picture => ({ name: "p.png", words: "an image (p.png)", bytes: 0, type: "image/png", sources: [{ at }], ...over });
test("a download that fails goes again, a refusal doesn't, and one that hangs ends in time; one at a time", async t => {
  const store = new ImageStore(await tempDir(t as never, "line-img-"));
  const asked: string[] = []; let live = 0, most = 0;
  const images = new LineImages({ store, retryMs: 1, ms: 300, final: e => String(e).includes("final"), why: e => String((e as Error).message),
    load: async (at, _max, signal) => {
      asked.push(at); live++; most = Math.max(most, live);
      try {
        await new Promise(resolve => setImmediate(resolve));
        if (at === "hang") return await new Promise<Uint8Array>((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
        if (at === "flaky" && asked.filter(x => x === at).length < 3) throw new Error("reset");
        if (at === "final") throw new Error("final");
        if (at === "big") throw new PictureRefused("too big");
        return png();
      } finally { live--; }
    } });
  const [a, b] = await Promise.all([images.get([picture("flaky"), picture("final"), picture("big"), picture("hang")]), images.get([picture("fine")])]);
  assert.equal(a.images.length + b.images.length, 2);
  assert.deepEqual(a.failed.map(f => f.why), ["final", "too big", "it took longer than 1 min to download. Send it again"]);
  assert.deepEqual(["flaky", "final", "big"].map(x => asked.filter(y => y === x).length), [3, 1, 1]);
  assert.equal(most, 1);
});

test("a batch for an agent that takes no images: its words, and a line that is not the developer's", () => {
  const ref: ImageRef = { id: "i1", mimeType: "image/png", bytes: 9, name: "a.png" };
  assert.deepEqual(batchFor({ provider: "claude" }, "see", [ref]), { text: "see", images: [ref] });
  assert.deepEqual(batchFor(null, "see", [ref]), { text: "see", images: [ref] }, "unknown: the send decides");
  assert.deepEqual(batchFor({ provider: "acme-cli" }, "see", []), { text: "see", images: [] });
  const left = batchFor({ provider: "acme-cli", providerLabel: "Acme CLI" }, "see", [ref, ref]);
  assert.deepEqual([left.images, left.noImages], [[], "Acme CLI"]);
  assert.match(left.text, /^see\n\n\[undelivered\] 2 images: Acme CLI can't take images$/);
  assert.equal(ownWords(left.text), "see");
});

test("the sweep: asks only when there are files, keeps what this worker just saved, and removes nothing it can't be sure of", async t => {
  const dir = await tempDir(t as never, "line-img-");
  let asked = 0;
  assert.equal(await new ImageStore(dir).sweep(async () => { asked++; return []; }), 0);
  assert.equal(asked, 0);
  const saved = { name: "a.png", mimeType: "image/png" as const, data: png().toString("base64") };
  const before = new ImageStore(dir), [old] = await before.save([saved]);
  const store = new ImageStore(dir), [fresh] = await store.save([saved]);
  await assert.rejects(store.sweep(async () => { throw new Error("unreadable"); }));
  assert.equal((await readdir(store.dir)).length, 2);
  assert.equal(await store.sweep(async () => []), 1);
  assert.deepEqual(await readdir(store.dir), [`${fresh.id}.png`]);
  assert.notEqual(old.id, fresh.id);
  assert.deepEqual(await lineImageIds(join(dir, "none.json")), []);
  await mkdir(join(dir, "folder.json"));
  await assert.rejects(lineImageIds(join(dir, "folder.json")), "unreadable isn't empty");
});
