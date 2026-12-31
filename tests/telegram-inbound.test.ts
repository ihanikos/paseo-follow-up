import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TelegramChannel } from "../server/telegram";
import { TelegramInbound, type InboundOptions } from "../server/telegram-inbound";
import { TelegramError, withRetries } from "../server/telegram-api";
import { DecoderPool, transcribeVoice, UnreadableVoice } from "../server/telegram-voice";
import type { ChannelTarget } from "../shared/channel";
import { channelReplyInstruction, ownWords } from "../shared/agent-text.mjs";
import { fakeEngine } from "./support/fake-dictation";
import { fakeTelegram, type FakeTelegram } from "./support/fake-telegram";
import { oggOpus } from "./support/ogg";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { untag } from "../server/telegram-html";
import type { OutPicture } from "../server/telegram-pictures";
import { until } from "./support/until";

const DANA = 7001;
let nextMessage = 100;
const from = { id: DANA, is_bot: false, first_name: "Dana" };
const text = (body: string, extra: Record<string, unknown> = {}) => ({ message: { message_id: nextMessage++, date: 1_700_000_000, chat: { id: DANA, type: "private" as const }, from, text: body, ...extra } });
const voice = (fileId: string, duration = 30) => ({ message: { message_id: nextMessage++, date: 1_700_000_000, chat: { id: DANA, type: "private" as const }, from, voice: { file_id: fileId, file_unique_id: `u-${fileId}`, duration } } });

type Delivered = { target: ChannelTarget; text: string; key: string };

/** A connected, paired channel with the inbound path wired as the worker wires it (fake Bot API, fake engine). */
async function line(t: { after(fn: () => unknown): void }, over: Partial<InboundOptions> & { root?: string; fake?: FakeTelegram } = {}) {
  const fake = over.fake ?? await fakeTelegram();
  if (!over.fake) t.after(() => fake.close());
  const root = over.root ?? await tempDir(t, "tg-in-");
  const secrets = join(root, "secrets");
  await mkdir(join(secrets, "s"), { recursive: true });
  await writeFile(join(secrets, "s", "TELEGRAM_BOT_TOKEN"), fake.token);
  const delivered: Delivered[] = [];
  const engine = fakeEngine({ words: parts => `heard ${parts.length} parts` });
  const pool = new DecoderPool(); t.after(() => pool.close());
  let inbound: TelegramInbound;
  const channel: TelegramChannel = new TelegramChannel({
    directory: join(root, "telegram"), secretsDirectory: secrets, base: fake.base, poll: { timeoutS: 1, backoff: { min: 20, max: 100 } },
    onMessage: m => inbound.message(m), onPress: p => inbound.press(p),
  });
  inbound = new TelegramInbound({
    directory: join(root, "telegram"), quietMs: 150,
    bot: () => channel.botId(), // as the worker wires it: the state and the keys are per bot
    withApi: fn => channel.withApi(api => fn(api)),
    transcribe: async fileId => (await channel.withApi(async api => transcribeVoice(api.download((await api.getFile(fileId)).file_path!), { pool, engine, sleep: async () => {} })))!,
    deliver: async (target, body, key) => { delivered.push({ target, text: body, key }); },
    targets: async query => [{ agentId: "agent-checkout", label: "Fix the acme checkout total" }, { agentId: "agent-docs", label: "Rewrite the acme docs index" }]
      // Like production's targets() (index.server.ts): a query searches names only, never agent ids.
      .filter(c => !query || c.label.toLowerCase().includes(query.toLowerCase())),
    ...over,
  });
  t.after(() => { inbound.stop(); return channel.stop(); });
  await inbound.start();
  channel.start();
  if (!over.root) {
    await channel.connect(join(secrets, "s", "TELEGRAM_BOT_TOKEN"));
    const { pairing } = await channel.pair();
    fake.push(text(pairing!.code));
    await until(async () => (await channel.status()).paired.length === 1, "paired");
    // The "Paired." reply goes out after pairing is saved: wait for it, so it never takes a test's injected failure.
    await until(() => fake.sent.some(m => m.text.startsWith("Paired.")), "the pairing reply");
    fake.sent.length = 0;
  }
  return { fake, root, channel, inbound, delivered, engine };
}

test("inbound: a stream of thoughts (text and voice) is acked one by one and delivered as ONE input", async t => {
  // A quiet time well above a loaded runner's gap between two polled messages (CI split a 150 ms one in two):
  // the batch is what's under test, not the timer.
  const { fake, delivered, channel } = await line(t, { quietMs: 1_000 });
  const a = fake.push(text("ship the checkout fix today"));
  const id = fake.addFile(oggOpus(25));
  const b = fake.push(voice(id, 25));
  const c = fake.push(text("and ping me when it's green"));
  await until(() => delivered.length === 1, "one delivery");
  await new Promise(r => setTimeout(r, 300));
  assert.equal(delivered.length, 1, "one input, not one per message");
  assert.deepEqual(delivered[0].target, { kind: "assistant" });
  assert.equal(delivered[0].text, "Telegram, from Dana (3 messages, 1 voice note):\n\nship the checkout fix today\n\n[voice 0:25] heard 5 parts\n\nand ping me when it's green\n\n" + channelReplyInstruction);
  assert.equal(delivered[0].key, `telegram:${await channel.botId()}:${DANA}:${a.update_id}-${c.update_id}`);
  const ids = [a, b, c].map(u => u.message!.message_id);
  // Each message: an ack as soon as it's saved (✍ for the voice note while it's transcribed), 👍 once delivered.
  assert.deepEqual(fake.reactions.filter(r => r.messageId === ids[0]).map(r => r.emoji), ["👀", "👍"]);
  assert.deepEqual(fake.reactions.filter(r => r.messageId === ids[1]).map(r => r.emoji), ["✍", "👀", "👍"]);
  // The transcript comes back under the voice note.
  const echo = fake.sent.find(m => (m.options as { reply_to_message_id?: number }).reply_to_message_id === ids[1]);
  assert.equal(echo?.text, "<blockquote expandable>heard 5 parts</blockquote>");
  assert.equal((echo?.options as { parse_mode?: string }).parse_mode, "HTML");
});

test("inbound: /to sends to a workspace's agent until /to assistant, whatever message they reply to", async t => {
  const { fake, delivered } = await line(t);
  fake.push(text("/to checkout"));
  await until(() => fake.sent.some(m => m.text.startsWith("Messages go to Fix the acme checkout total")));
  const routed = fake.sent.find(m => m.text.startsWith("Messages go to"))!;
  fake.push(text("the total is off by one cent"));
  await until(() => delivered.length === 1);
  assert.deepEqual(delivered[0].target, { kind: "agent", agentId: "agent-checkout", label: "Fix the acme checkout total" });
  fake.push(text("/to assistant"));
  await until(() => fake.sent.some(m => m.text === "Messages go to your Assistant."));
  fake.push(text("what's left today?"));
  await until(() => delivered.length === 2);
  assert.deepEqual(delivered[1].target, { kind: "assistant" });
  // A reply to the bot's message about the checkout workspace goes where /to says now: the Assistant.
  fake.push(text("also add a test", { reply_to_message: { message_id: routed.message_id, date: 1_700_000_000, chat: { id: DANA, type: "private" } } }));
  await until(() => delivered.length === 3);
  assert.deepEqual(delivered[2].target, { kind: "assistant" });
});

test("inbound: the /to picker's buttons route, and only a paired person's press counts", async t => {
  const { fake, delivered } = await line(t);
  fake.push(text("/to"));
  await until(() => fake.sent.some(m => m.text === "Where should your messages go?"));
  const picker = fake.sent.find(m => m.text === "Where should your messages go?")!;
  const buttons = (picker.options as { reply_markup: { inline_keyboard: { text: string; callback_data: string }[][] } }).reply_markup.inline_keyboard.flat();
  assert.deepEqual(buttons.map(b => b.callback_data), ["to:assistant", "to:agent-checkout", "to:agent-docs"]);
  fake.push({ callback_query: { id: "q1", from: { id: 6666, is_bot: false, first_name: "Mallory" }, message: picker, data: "to:agent-docs" } });
  fake.push({ callback_query: { id: "q2", from, message: picker, data: "to:agent-docs" } });
  await until(() => fake.sent.some(m => m.text.startsWith("Messages go to Rewrite the acme docs index")));
  fake.push(text("tighten the intro"));
  await until(() => delivered.length === 1);
  assert.equal(delivered[0].target.kind === "agent" && delivered[0].target.agentId, "agent-docs");
});

test("inbound: back-to-back long voice notes are each transcribed whole, in order, then sent once", async t => {
  const { fake, delivered } = await line(t, { quietMs: 100 });
  const first = fake.addFile(oggOpus(240)), second = fake.addFile(oggOpus(180));
  fake.push(voice(first, 240));
  fake.push(voice(second, 180));
  await until(() => delivered.length === 1, "one delivery after both", 60_000);
  assert.match(delivered[0].text, /^Telegram, from Dana \(2 messages, 2 voice notes\):\n\n\[voice 4:00\] heard \d+ parts\n\n\[voice 3:00\] heard \d+ parts\n\nAnswer on Telegram with telegram_send/);
  assert.equal(fake.sent.filter(m => m.text.startsWith("<blockquote expandable>")).length, 2, "each transcript echoed once");
});

test("inbound: an unreadable voice note gets a clear reply, never blocks the batch and leaves nothing pending", async t => {
  const { fake, inbound, delivered, channel } = await line(t);
  const bad = fake.addFile(Buffer.from("definitely not an ogg file"));
  const v = fake.push(voice(bad, 3));
  fake.push(text("and the rest of my thought"));
  await until(() => delivered.length === 1);
  assert.equal(delivered[0].text, "Telegram, from Dana (a message):\n\nand the rest of my thought\n\n" + channelReplyInstruction);
  assert.ok(fake.sent.some(m => m.text.startsWith("Couldn't read that voice note") && (m.options as { reply_to_message_id?: number }).reply_to_message_id === v.message!.message_id));
  assert.deepEqual((await inbound.pending()).map(p => p.items), [0]);
  assert.deepEqual(await channel.poller.backlog(), { pending: 0, failed: 0 }, "nothing stuck in the journal");
});

test("inbound: a restart mid-collect resumes and delivers once; a repeated update counts once", async t => {
  const fake = await fakeTelegram(); t.after(() => fake.close());
  const root = await tempDir(t, "tg-in-restart-");
  const first = await line(t, { fake, root: undefined, quietMs: 60_000 });
  const a = fake.push(text("first thought"));
  await until(async () => (await first.inbound.pending())[0]?.items === 1, "saved");
  // The same update again (Telegram resent it, or the journal replayed it): still one item.
  await first.inbound.message({ channel: "telegram", updateId: a.update_id, chatId: DANA, messageId: a.message!.message_id, userId: DANA, name: "Dana", at: 0, message: a.message! });
  assert.equal((await first.inbound.pending())[0].items, 1);
  first.inbound.stop(); await first.channel.stop();
  const again = await line(t, { fake, root: first.root, quietMs: 50 });
  await until(() => again.delivered.length === 1, "delivered after the restart");
  assert.equal(again.delivered[0].text, "Telegram, from Dana (a message):\n\nfirst thought\n\n" + channelReplyInstruction);
  fake.push(text("/send"));
  await until(() => fake.calls.filter(c => c.method === "getUpdates").length > 3);
  assert.equal(again.delivered.length + first.delivered.length, 1, "never twice");
});

test("inbound: a failed delivery is retried with the same key; /send doesn't wait for the quiet time", async t => {
  let fail = 1;
  const keys: string[] = [];
  const { fake } = await line(t, { quietMs: 60_000, retryMs: 50, deliver: async (_t, _x, key) => { keys.push(key); if (fail-- > 0) throw new Error("the Assistant is restarting"); } });
  fake.push(text("one"));
  fake.push(text("/send"));
  await until(() => keys.length === 2, "retried", 20_000);
  assert.equal(keys[0], keys[1], "the same key, so the receiver takes it once");
});

test("outbound: telegram_send's path sends HTML once per key, and a reply to it brings its words to the Assistant once", async t => {
  const { fake, inbound, delivered } = await line(t);
  const agent: ChannelTarget = { kind: "agent", agentId: "agent-checkout", label: "Fix the acme checkout total" };
  const first = await inbound.reply(DANA, "<b>Checks green</b> on the checkout fix", "agent:agent-checkout:green-1", agent);
  assert.equal(first.sent, true);
  const again = await inbound.reply(DANA, "<b>Checks green</b> on the checkout fix", "agent:agent-checkout:green-1", agent);
  assert.deepEqual(again, { sent: true, messageId: first.messageId, duplicate: true });
  assert.equal(fake.sent.length, 1, "a repeated key sends nothing new");
  assert.equal((fake.sent[0].options as { parse_mode?: string }).parse_mode, "HTML");
  fake.push(text("great, merge it after review", { reply_to_message: { message_id: first.messageId, date: 1_700_000_000, chat: { id: DANA, type: "private" } } }));
  await until(() => delivered.length === 1, "the reply delivered");
  assert.deepEqual(delivered[0].target, { kind: "assistant" });
  assert.match(delivered[0].text, /\[thread\] Fix the acme checkout total \(agent agent-checkout\) sent the developer this, and they reply to it:\n\[thread\] Checks green on the checkout fix\n/);
  assert.equal(ownWords(delivered[0].text), "great, merge it after review");
  assert.equal(await inbound.lastChat(), DANA);
  fake.push(text("and the docs", { reply_to_message: { message_id: first.messageId, date: 1_700_000_000, chat: { id: DANA, type: "private" } } }));
  await until(() => delivered.length === 2, "the second reply");
  assert.match(delivered[1].text, /its start; you had it whole/);
});

test("inbound (everything-goes-to-the-assistant): two agents' messages, each reply brings its own; the developer's own /to still wins", async t => {
  const { fake, inbound, delivered } = await line(t);
  const to = (id: number | null) => ({ reply_to_message: { message_id: id!, date: 1_700_000_000, chat: { id: DANA, type: "private" } } });
  const a = await inbound.reply(DANA, "CSV or JSON?", "a", { kind: "agent", agentId: "agent-export", label: "Export", workspace: "ws-export" });
  const b = await inbound.reply(DANA, "Wide or tall?", "b", { kind: "agent", agentId: "agent-banner", label: "Banner" });
  fake.push(text("wide", to(b.messageId)));
  await until(() => delivered.length === 1, "one");
  assert.ok(delivered[0].text.includes("agent agent-banner") && !delivered[0].text.includes("agent-export"));
  fake.push(text("/to checkout"));
  await until(() => fake.sent.some(m => m.text.startsWith("Messages go to Fix the acme checkout total")));
  fake.push(text("csv", to(a.messageId)));
  await until(() => delivered.length === 2, "two");
  assert.equal(delivered[1].target.kind === "agent" && delivered[1].target.agentId, "agent-checkout", "the developer's own pick");
  assert.match(delivered[1].text, /agent agent-export, workspace ws-export/);
  assert.ok(!delivered[1].text.includes("pass it on with send_to_agent"), "that line is the Assistant's");
});

test("inbound (everything-goes-to-the-assistant): a file saved by 2.11.0-beta.4 heals: its waiting reply and the next one go to the Assistant", async t => {
  const root = await tempDir(t, "tg-in-old-");
  // Written by that version's own code: an agent's message, and the developer's reply waiting for that agent.
  const target = { kind: "agent", agentId: "agent-export", label: "Export" };
  const old = { version: 1, chats: [{ chatId: DANA, name: "Dana", items: [], to: null, lastAt: 1700000000000, prevAt: 0, lastMessageId: 70, batches: [{ target, items: [{ updateId: 7, messageId: 70, at: 1700000000000, kind: "text", text: "csv please", state: "ready", target, bot: "4242" }], key: `telegram:4242:${DANA}:7-7`, name: "Dana" }] }],
    seen: [7], delivered: [], threads: [{ chatId: DANA, messageId: 900, target }], sent: [{ key: "a1", chatId: DANA, messageId: 900 }], albums: [], bot: "4242" };
  await mkdir(join(root, "telegram"), { recursive: true });
  await writeFile(join(root, "telegram", "inbound.json"), JSON.stringify(old));
  const { inbound, delivered } = bare(t, root, { bot: async () => "4242", firstMs: 20, quietMs: 50 });
  await inbound.start();
  await until(() => delivered.length === 1, "the waiting reply");
  assert.deepEqual(delivered[0].target, { kind: "assistant" });
  assert.equal(delivered[0].key, `telegram:4242:${DANA}:7-7`);
  assert.match(delivered[0].text, /Export \(agent agent-export\) sent the developer this, and they reply to it; its words weren't kept\./);
  const next = said("and gzip it");
  await inbound.message({ ...next, message: { ...(next.message as object), reply_to_message: { message_id: 900, date: 1, chat: { id: DANA, type: "private" }, text: "Which format?" } } as never });
  await until(() => delivered.length === 2, "the next reply");
  assert.deepEqual(delivered[1].target, { kind: "assistant" });
  assert.match(delivered[1].text, /agent agent-export[\s\S]*\[thread\] Which format\?/, "Telegram still quotes its words");
});

test("outbound: the filter hook can drop a send; HTML Telegram refuses goes as plain words; a failed send throws and retries once", async t => {
  const { fake, inbound } = await line(t, { filter: body => body.includes("drop me") ? null : body });
  const assistant: ChannelTarget = { kind: "assistant" };
  assert.deepEqual(await inbound.reply(DANA, "please drop me", "k-filtered", assistant), { sent: false, messageId: null, filtered: true });
  assert.equal(fake.sent.length, 0);
  fake.fail("sendMessage", 400, "Bad Request: can't parse entities: unclosed tag <b>");
  const plain = await inbound.reply(DANA, "<b>3 &lt; 4 done", "k-plain", assistant);
  assert.equal(plain.plain, true);
  assert.equal(fake.sent.at(-1)?.text, "3 < 4 done");
  assert.equal((fake.sent.at(-1)?.options as { parse_mode?: string }).parse_mode, undefined);
  fake.fail("sendMessage", 502, "Bad Gateway");
  await assert.rejects(inbound.reply(DANA, "the PR merged", "k-retry", assistant));
  const before = fake.sent.length;
  assert.equal((await inbound.reply(DANA, "the PR merged", "k-retry", assistant)).sent, true);
  assert.equal((await inbound.reply(DANA, "the PR merged", "k-retry", assistant)).duplicate, true);
  assert.equal(fake.sent.length, before + 1);
});

test("outbound: a send hands back the words, captions, labels and notes that went, once: rules changed meanwhile don't touch them", async t => {
  let rules = (body: string): string | null => body === "Drop" ? null : body.replaceAll("acme", "[hidden]");
  const { fake, inbound } = await line(t, { filter: body => rules(body) });
  const buttons = [[{ text: "Ship acme", data: "qa:t:A" }, { text: "Drop", data: "qa:t:B" }], [{ text: "L".repeat(70), data: "qa:t:C" }]];
  const pictures: OutPicture[] = [pic(41, "acme before"), pic(42), { missing: "acme.png can't be read", name: "acme.png", caption: "acme after" }];
  const went = await inbound.reply(DANA, "<b>acme</b> is ready", "k-went", { kind: "assistant" }, null, buttons, pictures);
  rules = () => null;
  const shown = (fake.sent.at(-1)!.options as { reply_markup: { inline_keyboard: { text: string }[][] } }).reply_markup.inline_keyboard;
  assert.deepEqual(went.read, { text: "<b>[hidden]</b> is ready", captions: ["[hidden] before", "[hidden] after"], labels: [{ text: "Ship [hidden]", data: "qa:t:A" }, { text: shown[1]![0]!.text, data: "qa:t:C" }] });
  assert.match(went.notes![0]!, /\[hidden\]\.png can't be read/);
  const again = await inbound.reply(DANA, "<b>acme</b> is ready", "k-went", { kind: "assistant" }, null, buttons, pictures);
  assert.deepEqual([again.duplicate, again.read], [true, undefined], "nothing went now, so there is nothing to show");
  rules = body => body;
  assert.deepEqual((await inbound.reply(DANA, "Done", "k-bare", { kind: "assistant" })).read, { text: "Done", captions: [], labels: [] });
});

test("outbound: the Assistant lists telegram_send directly; any acting agent reaches it through run_action", async () => {
  const { availableTools } = await import("../server/native-tools");
  const { callableTools } = await import("../server/mcp.mjs");
  const listed = (overseer: boolean) => availableTools({ recovery: false, brief: true, root: true, overseer }, { role: null, inbox: true }).map(t => t[0]);
  assert.ok(listed(true).includes("telegram_send"));
  assert.ok(callableTools(false, false, true, false, true).some(t => t[0] === "telegram_send"), "the main agent may run it");
});

test("outbound: the filter is the channel's redaction setting, as the worker wires it (async), on every send", async t => {
  let channel: TelegramChannel | null = null;
  const made = await line(t, { filter: (body, mode) => channel!.outgoing(body, mode) });
  channel = made.channel;
  await channel.setRedaction({ enable_redaction: true, rules: [{ pattern: "ACME-\\d+", replace: "[issue]" }] });
  await made.inbound.reply(DANA, `ACME-7 merged (${made.fake.token})`, "k-redact", { kind: "assistant" });
  assert.equal(made.fake.sent.at(-1)?.text, "[issue] merged (&lt;token&gt;)", "HTML: the cut is escaped, so Telegram shows it as written");
});

// Pictures (1077, #1076): telegram_send's images, as the developer gets them. Bytes and words are invented.
const PNG = (n: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n, n, n, n]);
const pic = (n: number, caption?: string) => ({ bytes: PNG(n), name: `option-${n}.png`, mime: "image/png", ...(caption ? { caption } : {}) });
const SENDER: ChannelTarget = { kind: "agent", agentId: "agent-icons", label: "Pick the acme app icon" };

test("pictures (1077, #1076): one image is one sendPhoto, the text its caption; an album is one sendMediaGroup; replies route back", async t => {
  const { fake, inbound, delivered } = await line(t);
  const texts = fake.sent.length;
  const one = await inbound.reply(DANA, "<b>Icon</b> option A", "agent:agent-icons:one", SENDER, null, [], [pic(1)]);
  assert.equal(one.sent, true);
  assert.equal(one.pictures, 1);
  assert.equal(fake.sent.length, texts, "no text message: the text rode as the caption");
  assert.equal(fake.pictures.length, 1);
  assert.equal(fake.pictures[0].method, "sendPhoto");
  assert.deepEqual([...fake.pictures[0].items[0].bytes], [...PNG(1)]);
  assert.equal(fake.pictures[0].items[0].type, "image/png");
  assert.equal(fake.pictures[0].items[0].caption, "<b>Icon</b> option A");
  assert.equal(fake.pictures[0].items[0].parse_mode, "HTML");
  assert.equal(one.messageId, fake.pictures[0].messageIds[0]);

  const album = await inbound.reply(DANA, "Three icon options. Which one?", "agent:agent-icons:album", SENDER, null, [], [pic(2, "A: round"), pic(3, "B: square"), pic(4, "C: outline")]);
  assert.equal(album.pictures, 3);
  assert.equal(fake.sent.at(-1)?.text, "Three icon options. Which one?", "pictures with their own captions: the text goes first, on its own");
  assert.equal(fake.pictures[1].method, "sendMediaGroup");
  assert.deepEqual(fake.pictures[1].items.map(i => i.caption), ["A: round", "B: square", "C: outline"]);
  assert.deepEqual(fake.pictures[1].items.map(i => i.name), ["option-2.png", "option-3.png", "option-4.png"]);

  const again = await inbound.reply(DANA, "Three icon options. Which one?", "agent:agent-icons:album", SENDER, null, [], [pic(2, "A: round"), pic(3, "B: square"), pic(4, "C: outline")]);
  assert.equal(again.duplicate, true);
  assert.equal(fake.pictures.length, 2, "a repeated key uploads nothing new");

  // A reply to any picture of the album brings the album to the Assistant.
  fake.push(text("B, the square one", { reply_to_message: { message_id: fake.pictures[1].messageIds[1], date: 1_700_000_000, chat: { id: DANA, type: "private" } } }));
  await until(() => delivered.length === 1, "the reply delivered");
  assert.deepEqual(delivered[0].target, { kind: "assistant" });
  assert.match(delivered[0].text, /agent agent-icons[\s\S]*\[thread\] \[picture\] B: square/);
});

test("pictures (1077, #1076): a caption over 1024 characters never gets cut; the picture goes bare and the words follow as text", async t => {
  const { fake, inbound } = await line(t);
  const long = `Why these options: ${"the acme icon reads at small sizes. ".repeat(40)}`.trim();
  assert.ok(long.length > 1024 && long.length < 4096);
  const r = await inbound.reply(DANA, long, "k-long", SENDER, null, [], [pic(5)]);
  assert.equal(r.sent, true);
  assert.equal(fake.pictures[0].items[0].caption, undefined);
  assert.equal(fake.sent.at(-1)?.text, long, "the whole text, as a message after the picture");

  const own = `C: ${"x".repeat(1100)}`;
  await inbound.reply(DANA, "", "k-long-own", SENDER, null, [], [pic(6, "A: round"), pic(7, own)]);
  assert.deepEqual(fake.pictures[1].items.map(i => i.caption), ["A: round", undefined]);
  assert.equal(fake.sent.at(-1)?.text, own);
});

test("pictures (1077, #1076): a refused upload falls back to the text with a note; a missing picture is named; a network failure retries once", async t => {
  const { fake, inbound } = await line(t);
  fake.fail("sendMediaGroup", 400, "Bad Request: IMAGE_PROCESS_FAILED");
  const r = await inbound.reply(DANA, "Two layouts for the acme dashboard", "k-refused", SENDER, null, [], [pic(8, "Grid"), pic(9, "List")]);
  assert.equal(r.sent, true);
  assert.equal(r.fallback, true);
  assert.equal(r.pictures, 0);
  assert.equal(fake.sent.at(-2)!.text, "Two layouts for the acme dashboard", "the text went first, on its own");
  const note = fake.sent.at(-1)!.text;
  assert.match(note, /Grid/); assert.match(note, /List/);
  assert.match(note, /2 pictures couldn't be sent/);
  assert.match(note, /IMAGE_PROCESS_FAILED/);
  fake.fail("sendPhoto", 400, "Bad Request: PHOTO_INVALID_DIMENSIONS");
  const alone = await inbound.reply(DANA, "The acme banner", "k-refused-one", SENDER, null, [], [pic(15)]);
  assert.equal(alone.fallback, true);
  assert.match(fake.sent.at(-1)!.text, /^The acme banner\n\n.*1 picture couldn't be sent: Bad Request: PHOTO_INVALID_DIMENSIONS/s, "the caption that rode on it comes back as the text");

  const missing = await inbound.reply(DANA, "The new acme logo", "k-missing", SENDER, null, [], [pic(10), { missing: "logo-old.png: no such file", name: "logo-old.png" }]);
  assert.equal(missing.pictures, 1);
  assert.equal(fake.pictures.at(-1)!.method, "sendPhoto");
  assert.match(fake.sent.at(-1)!.text, /1 picture couldn't be sent: logo-old\.png: no such file/);

  fake.fail("sendPhoto", 502, "Bad Gateway");
  const sentBefore = fake.sent.length;
  await assert.rejects(inbound.reply(DANA, "Retry me", "k-net", SENDER, null, [], [pic(11, "only one")]));
  const r2 = await inbound.reply(DANA, "Retry me", "k-net", SENDER, null, [], [pic(11, "only one")]);
  assert.equal(r2.pictures, 1);
  assert.equal(fake.sent.length - sentBefore, 1, "the text went once, before the failed upload, and not again on the retry");
  assert.equal(fake.pictures.at(-1)!.items[0].caption, "only one");
});

test("pictures (1077, #1076): captions pass the filter like text: rewritten, or the whole send dropped", async t => {
  const modes: string[] = [];
  const { fake, inbound } = await line(t, { filter: (body, mode) => { modes.push(`${mode}:${body}`); return body.includes("drop me") ? null : body.replace(/ACME-\d+/g, "[issue]"); } });
  await inbound.reply(DANA, "Screens for ACME-12", "k-cap", SENDER, null, [], [pic(12, "ACME-12 before"), pic(13, "ACME-12 after")]);
  assert.deepEqual(modes, ["html:Screens for ACME-12", "html:ACME-12 before", "html:ACME-12 after"], "text and captions go as HTML, so they are filtered as HTML");
  assert.equal(fake.sent.at(-1)?.text, "Screens for [issue]");
  assert.deepEqual(fake.pictures[0].items.map(i => i.caption), ["[issue] before", "[issue] after"]);
  const dropped = await inbound.reply(DANA, "fine", "k-cap-drop", SENDER, null, [], [pic(14, "please drop me")]);
  assert.deepEqual(dropped, { sent: false, messageId: null, filtered: true });
  assert.equal(fake.pictures.length, 1);
});

test("outbound (1063, #1032): every path redacts what the developer reads: an agent's HTML, the bot's own replies, the plain fallback, button labels", async t => {
  let channel: TelegramChannel | null = null;
  const modes: string[] = [];
  const made = await line(t, { filter: (body, mode) => { modes.push(`${mode}:${body}`); return channel!.outgoing(body, mode); } });
  channel = made.channel;
  await channel.setRedaction({ enable_redaction: true, rules: [{ pattern: "ACME-\\d+", replace: "[issue]" }] });
  // An agent's telegram_send, written with markup and an entity.
  await made.inbound.reply(DANA, "<b>ACME</b>-4&#50; and ACME-&#55; merged", "k-1032", { kind: "assistant" });
  assert.equal(made.fake.sent.at(-1)?.text, "<b>[issue]</b> and [issue] merged");
  // Telegram refusing the HTML: the plain words that go instead are the redacted ones, entities read as characters.
  made.fake.fail("sendMessage", 400, "Bad Request: can't parse entities: unclosed tag", 1);
  await made.inbound.reply(DANA, "<b>ACME-&#55; broke <i>it", "k-1032-plain", { kind: "assistant" });
  assert.equal(made.fake.sent.at(-1)?.text, "[issue] broke it");
  // The /to picker's labels (plain text): an entity-looking label is plain text, a real id is redacted.
  made.fake.push(text("/to"));
  await until(() => made.fake.sent.some(m => m.text === "Where should your messages go?"), "the picker");
  assert.ok(modes.includes("plain:Fix the acme checkout total"), "a button label is plain words");
  assert.ok(modes.includes("html:Where should your messages go?"), "the bot's own message is HTML");
});


// The worker's own calls, without Telegram (withApi answers null: not connected): what inbound.json keeps and when.
function bare(t: { after(fn: () => unknown): void }, root: string, over: Partial<InboundOptions> = {}) {
  const delivered: { target: ChannelTarget; text: string; key: string }[] = [];
  const inbound = new TelegramInbound({
    directory: join(root, "telegram"), quietMs: 60_000, retryMs: 20,
    withApi: async () => null, transcribe: async () => { throw new Error("no voice here"); },
    deliver: async (target, text, key) => { delivered.push({ target, text, key }); },
    targets: async query => [{ agentId: "agent-checkout", label: "Fix the acme checkout total" }].filter(c => !query || c.label.toLowerCase().includes(query.toLowerCase())),
    ...over,
  });
  t.after(() => inbound.stop());
  return { inbound, delivered };
}
let nextUpdate = 5000;
const said = (body: string, updateId = nextUpdate++) => ({ channel: "telegram" as const, updateId, chatId: DANA, messageId: updateId, userId: DANA, name: "Dana", at: 1_700_000_000_000, message: { message_id: updateId, date: 1_700_000_000, chat: { id: DANA, type: "private" }, from, text: body } as never });

test("inbound: an update whose save failed isn't kept as handled: the poller's retry delivers it", async t => {
  const root = await tempDir(t, "tg-in-unit-");
  let fail = 1;
  const { inbound, delivered } = bare(t, root, { write: async (path, text) => { if (fail-- > 0) throw new Error("disk full"); await mkdir(join(root, "telegram"), { recursive: true }); await writeFile(path, text); } });
  const m = said("ship the checkout fix today");
  await assert.rejects(inbound.message(m), /disk full/);
  await inbound.message(m); // the poller's retry
  await inbound.message(said("/send"));
  await until(() => delivered.length === 1, "one delivery");
  assert.match(delivered[0].text, /ship the checkout fix today/);
});

test("inbound: a failed batch goes again whole under its first key, on its own timer; later messages make the next batch", async t => {
  const root = await tempDir(t, "tg-in-unit-");
  let fail = 1;
  const keys: string[] = [];
  const { inbound } = bare(t, root, { deliver: async (_t, text, key) => { keys.push(`${key} ${text.split("\n\n").slice(1).filter(p => p !== channelReplyInstruction).join("|")}`); if (fail-- > 0) throw new Error("the Assistant is restarting"); } });
  const a = said("first thought");
  await inbound.message(a);
  await inbound.message(said("/send"));
  const b = said("a later thought");
  await inbound.message(b); // during the retry's backoff: must not join the batch or push the retry back
  await until(() => keys.length === 2, "the retry");
  assert.equal(keys[0], keys[1], "the same items under the same key");
  assert.match(keys[0], new RegExp(`:${a.updateId}-${a.updateId} first thought$`));
  assert.deepEqual(await inbound.pending(), [{ chatId: DANA, items: 1, transcribing: 0, to: "Assistant" }], "the later thought waits for its own quiet time");
});

test("inbound: another bot starts clean: its update ids aren't the old bot's, so nothing of it is skipped", async t => {
  const root = await tempDir(t, "tg-in-unit-");
  let bot = "4242";
  const { inbound, delivered } = bare(t, root, { bot: async () => bot });
  await inbound.message(said("to the old bot", 7));
  await inbound.message(said("/send"));
  bot = "9999"; // connected another bot: update ids start over
  await inbound.message(said("to the new bot", 7));
  await inbound.message(said("/send"));
  await until(() => delivered.length === 2, "both delivered");
  assert.deepEqual(delivered.map(d => d.key), ["telegram:4242:7001:7-7", "telegram:9999:7001:7-7"]);
});

test("inbound: a command counts as handled only once it ran: a /to whose lookup failed runs again on the retry", async t => {
  const root = await tempDir(t, "tg-in-unit-");
  let fail = 1;
  const { inbound } = bare(t, root, { targets: async query => { if (fail-- > 0) throw new Error("Paseo is restarting"); return [{ agentId: "agent-checkout", label: "Fix the acme checkout total" }].filter(c => !query || c.label.toLowerCase().includes(query.toLowerCase())); } });
  const m = said("/to checkout");
  await assert.rejects(inbound.message(m), /Paseo is restarting/);
  await inbound.message(m); // the poller's retry
  await inbound.message(said("fix the total"));
  assert.deepEqual((await inbound.pending()).map(p => p.to), ["Fix the acme checkout total"]);
});

test("inbound: a long note's transcript echo fits Telegram's 4096 characters; the batch carries every word", async t => {
  const long = Array.from({ length: 1500 }, (_, i) => `word${i}`).join(" ");
  const { fake, delivered } = await line(t, { quietMs: 100, transcribe: async () => ({ text: long, seconds: 600, parts: 20 }) });
  const v = fake.push(voice("long-note", 600));
  await until(() => delivered.length === 1, "one delivery");
  const echo = fake.sent.find(m => (m.options as { reply_to_message_id?: number }).reply_to_message_id === v.message!.message_id);
  assert.ok(echo, "the echo went out (the fake refuses over 4096, like Telegram)");
  assert.ok(echo.text.startsWith("<blockquote expandable>word0 word1"));
  assert.ok(delivered[0].text.includes("word1499"), "the whole transcript is delivered");
});

test("inbound (#994): /send while a voice note is still transcribing sends as soon as its transcript is in", async t => {
  const root = await tempDir(t, "tg-in-unit-");
  let release!: () => void;
  const heard = new Promise<void>(resolve => { release = resolve; });
  const { inbound, delivered } = bare(t, root, { transcribe: async () => { await heard; return { text: "ship the checkout fix today", seconds: 40, parts: 1 }; } });
  const updateId = nextUpdate++;
  await inbound.message({ ...said("", updateId), message: { message_id: updateId, date: 1_700_000_000, chat: { id: DANA, type: "private" }, from, voice: { file_id: "note-1", file_unique_id: "u-note-1", duration: 40 } } as never });
  await inbound.message(said("/send")); // mid-transcription
  assert.equal(delivered.length, 0, "the note's words belong in the batch: nothing goes before the transcript");
  release();
  await until(() => delivered.length === 1, "sent once the transcript is in, not after the 60 s quiet time", 5_000);
  assert.ok(delivered[0].text.includes("ship the checkout fix today"));
});

test("inbound (#994): a /send kept for an unreadable note doesn't rush the next message", async t => {
  const root = await tempDir(t, "tg-in-unit-");
  let release!: () => void;
  const heard = new Promise<void>(resolve => { release = resolve; });
  const { inbound, delivered } = bare(t, root, {
    transcribe: async () => { await heard; throw new UnreadableVoice("not an Ogg Opus file"); },
    withApi: async fn => fn({ sendMessage: async () => ({ message_id: 9100 }), setMessageReaction: async () => true } as never), // the "couldn't read" answer goes
  });
  const updateId = nextUpdate++;
  await inbound.message({ ...said("", updateId), message: { message_id: updateId, date: 1_700_000_000, chat: { id: DANA, type: "private" }, from, voice: { file_id: "bad", file_unique_id: "u-bad", duration: 3 } } as never });
  await inbound.message(said("/send"));
  release();
  // Settled and cleared: the unreadable note leaves the chat on the flush after it settles (under load, a beat later).
  await until(async () => (await inbound.pending()).every(p => p.transcribing === 0 && p.items === 0), "the note settled");
  await inbound.message(said("and one more thing"));
  assert.equal((await inbound.pending())[0].items, 1, "waits for its quiet time, not sent at once");
  assert.equal(delivered.length, 0);
});

test("inbound (#998): a message still collecting when another bot connects keeps its own bot's key; the new bot's same update id still goes", async t => {
  const root = await tempDir(t, "tg-in-unit-");
  let bot = "4242";
  const { inbound, delivered } = bare(t, root, { bot: async () => bot });
  await inbound.message(said("from the old bot", 7)); // collecting (quiet time not over)
  bot = "9999"; // another bot connects before it went
  await inbound.message(said("/send", 8));
  await until(() => delivered.length === 1, "the old bot's message delivered");
  await inbound.message(said("from the new bot", 7)); // the new bot's own update 7
  await inbound.message(said("/send", 9));
  await until(() => delivered.length === 2, "the new bot's message delivered too", 5_000);
  assert.deepEqual(delivered.map(d => d.key), ["telegram:4242:7001:7-7", "telegram:9999:7001:7-7"]);
  assert.ok(delivered[1].text.includes("from the new bot"));
});

test("inbound: a reaction that fails on the network goes again (the 👀 isn't lost)", async t => {
  // The delivery waits for the 👀: once a 👍 is asked for, a 👀 still retrying is obsolete and never sent.
  let fake: FakeTelegram | undefined;
  const eyes = () => !!fake?.reactions.some(r => r.emoji === "👀");
  ({ fake } = await line(t, { deliver: async () => { await until(eyes, "the 👀 before the delivery", 15_000); } }));
  fake.fail("setMessageReaction", 502, "Bad Gateway"); // Telegram unreachable for a moment, as on beta.9
  const m = fake.push(text("did you get this?"));
  await until(() => fake.reactions.some(r => r.messageId === m.message!.message_id && r.emoji === "👀"), "the 👀 after a retry", 15_000);
  await until(() => fake.reactions.some(r => r.messageId === m.message!.message_id && r.emoji === "👍"), "then the 👍", 15_000);
  const last = fake.reactions.filter(r => r.messageId === m.message!.message_id).at(-1);
  assert.equal(last?.emoji, "👍", "a late 👀 retry never replaces the 👍");
});

test("inbound: 👍 only once the delivery really went; a failed delivery leaves the 👀", async t => {
  let fail = 2;
  const delivered: string[] = [];
  const thumbsWhileFailing: boolean[] = [];
  let mine = (): (string | null)[] => [];
  const { fake } = await line(t, { retryMs: 300, deliver: async (_t, body) => {
    if (fail-- > 0) { thumbsWhileFailing.push(mine().includes("👍")); throw new Error("the Assistant is restarting"); }
    delivered.push(body);
  } });
  const m = fake.push(text("ship it"));
  mine = () => fake.reactions.filter(r => r.messageId === m.message!.message_id).map(r => r.emoji);
  await until(() => mine().includes("👀"), "👀");
  await until(() => delivered.length === 1, "delivered on a retry", 10_000);
  assert.deepEqual(thumbsWhileFailing, [false, false], "no 👍 while the delivery fails");
  await until(() => mine().includes("👍"), "👍 after it went");
});

test("inbound: with reactions off, the bot sets none", async t => {
  const { fake, delivered } = await line(t, { reactions: async () => false });
  fake.push(text("quietly"));
  await until(() => delivered.length === 1, "delivered");
  await new Promise(r => setTimeout(r, 100));
  assert.deepEqual(fake.reactions, []);
});

test("inbound: a lone message goes within about 3 s; a stream still goes as one input", async t => {
  // Arrival -> delivered with the defaults (firstMs 3 s, quietMs 30 s): before this change a lone message waited 30 s.
  const at = new Map<string, number>();
  const { fake, delivered } = await line(t, { quietMs: undefined, deliver: async (_t, body) => { at.set(body, Date.now()); delivered.push({ target: { kind: "assistant" }, text: body, key: "" }); } });
  const sent = Date.now();
  fake.push(text("is the build green?"));
  await until(() => delivered.length === 1, "the lone message", 10_000);
  const took = [...at.values()][0] - sent;
  console.log(`telegram: lone message arrival -> delivered ${took} ms`);
  assert.ok(took >= 2_500 && took <= 4_500, `about 3 s, took ${took} ms`);
  // A stream (each within quietMs of the one before) waits for the quiet, then goes once.
  const stream = await line(t, { quietMs: 1_000, firstMs: 200 });
  stream.fake.push(text("first thought"));
  stream.fake.push(text("second thought"));
  stream.fake.push(text("third thought"));
  await until(() => stream.delivered.length === 1, "one input", 10_000);
  assert.ok(["first", "second", "third"].every(w => stream.delivered[0].text.includes(`${w} thought`)));
});

test("inbound (1021): a replayed /send, /to or button press runs once; /start answers and is never delivered", async t => {
  const root = await tempDir(t, "tg-in-once-");
  let routed = 0;
  const sent: string[] = [];
  const { inbound, delivered } = bare(t, root, {
    withApi: async fn => fn({ sendMessage: async (_c: number, body: string) => { sent.push(body); return { message_id: 9000 + sent.length }; }, answerCallbackQuery: async () => true, setMessageReaction: async () => true } as never),
    targets: async () => { routed++; return [{ agentId: "agent-checkout", label: "Fix the acme checkout total" }]; },
  });
  await inbound.message(said("ship it"));
  const send = said("/send");
  await inbound.message(send);
  await until(() => delivered.length === 1, "sent");
  await inbound.message(send); // the poller hands it over again
  const to = said("/to checkout");
  await inbound.message(to);
  await inbound.message(to);
  const press = { channel: "telegram" as const, updateId: nextUpdate++, chatId: DANA, messageId: 9001, userId: DANA, name: "Dana", id: "cb-1", data: "to:agent-checkout" };
  await inbound.press(press);
  await inbound.press(press);
  assert.ok(routed > 0);
  assert.equal(sent.filter(m => m.startsWith("Messages go to")).length, 2, "the /to and the press each routed once");
  await inbound.message(said("/start"));
  await inbound.message(said("/send"));
  await new Promise(r => setTimeout(r, 50));
  assert.equal(delivered.length, 1, "nothing more delivered: commands are never messages");
  assert.ok(sent.includes("Already connected. Just write or send a voice note."));
});

test("inbound: the /to picker's button labels pass the redaction filter; a label it drops isn't offered", async t => {
  const { fake } = await line(t, { filter: async (body: string) => body.includes("docs") ? null : body.replace(/acme/gi, "[redacted]") });
  fake.push(text("/to"));
  await until(() => fake.sent.some(m => m.text === "Where should your messages go?"));
  const picker = fake.sent.find(m => m.text === "Where should your messages go?")!;
  const buttons = (picker.options as { reply_markup: { inline_keyboard: { text: string; callback_data: string }[][] } }).reply_markup.inline_keyboard.flat();
  assert.deepEqual(buttons.map(b => [b.text, b.callback_data]), [["Assistant", "to:assistant"], ["Fix the [redacted] checkout total", "to:agent-checkout"]]);
});

// CodeRabbit on #1021 (review 6398113084).
test("telegram api: a 429 waits the retry_after Telegram asked for before trying again", async () => {
  const at: number[] = [];
  await withRetries(async () => { at.push(Date.now()); if (at.length === 1) throw new TelegramError(429, "Too Many Requests", 0.4); return true; }, { minMs: 10 });
  assert.ok(at[1]! - at[0]! >= 390, `retried after ${at[1]! - at[0]!} ms`);
});

test("telegram api: a retry stopped during its wait never calls again", async () => {
  let stop = false, calls = 0;
  await assert.rejects(withRetries(async () => { calls++; setImmediate(() => { stop = true; }); throw new TelegramError(502, "Bad Gateway"); }, { minMs: 100, stopped: () => stop }));
  assert.equal(calls, 1);
});

test("inbound: a slow reactions read for the 👀 never lands it over the 👍", async t => {
  let reads = 0, firstRead = false;
  let fake: FakeTelegram | undefined;
  const thumbs = () => !!fake?.reactions.some(r => r.emoji === "👍");
  const sets = () => fake!.calls.filter(c => c.method === "setMessageReaction").length;
  const line_ = await line(t, { firstMs: 50, reactions: async () => {
    if (++reads === 1) { await until(thumbs, "the 👍 first (never, once fixed)", 2_000).catch(() => {}); firstRead = true; }
    return true;
  } });
  fake = line_.fake;
  const m = fake.push(text("order matters"));
  await until(() => line_.delivered.length === 1, "delivered");
  await until(() => firstRead && sets() >= 1, "the slow read answered and a reaction went", 5_000);
  await until(() => sets() >= 2, "a second reaction (none, once fixed)", 1_000).catch(() => {});
  assert.deepEqual(fake.reactions.filter(r => r.messageId === m.message!.message_id).map(r => r.emoji), ["👍"]);
});

test("inbound: reactions turned off while a 👀 waits to retry: the retry never sends it", async t => {
  let on = true;
  const { fake, delivered } = await line(t, { reactions: async () => on });
  fake.fail("setMessageReaction", 502, "Bad Gateway");
  const m = fake.push(text("quiet now"));
  await until(() => fake.calls.some(c => c.method === "setMessageReaction"), "the first, failed 👀");
  on = false;
  await until(() => delivered.length === 1, "delivered");
  await until(() => fake.calls.filter(c => c.method === "setMessageReaction").length >= 2, "a retry (none, once fixed)", 3_000).catch(() => {});
  assert.deepEqual(fake.reactions.filter(r => r.messageId === m.message!.message_id), [], "no reaction after the setting went off");
});

// ---------- answers-come-back-to-the-assistant: end to end, Telegram -> Assistant -> agent -> Assistant -> Telegram ----------

import { ContextRequests } from "../server/context-requests";
import { AnswersBack } from "../server/answers-back";
import { channelOf } from "../shared/channel";
import { noticeOrigin, parseRelay, relayPrompt } from "../shared/relay";

test("inbound: an agent's answer to a question asked on Telegram goes to the Assistant, and only its own words reach the chat", async t => {
  const { fake, inbound, delivered, root } = await line(t);
  // Wired as the worker wires it (index.server.ts): every change to the requests goes to the Assistant's side.
  const requests = trackPersistence(root, new ContextRequests(join(root, "requests")));
  const told: string[] = [];
  const answers = new AnswersBack({ directory: join(root, "requests"), tell: async text => { told.push(text); }, name: async () => "acme checkout" });
  t.after(() => answers.stop());
  let answered: Promise<unknown> = Promise.resolve();
  trackPersistence(root, { flush: async () => { await answered; } }); // it saves what it told, also after the test's last look
  requests.onChange = () => { answered = Promise.all([answered, requests.list().then(list => answers.changed(list))]); };

  fake.push(text("ask the checkout agent if the rounding fix is ready"));
  await until(() => delivered.length === 1, "the message reaches the Assistant");
  // The Assistant asks the agent (send_to_agent): the request's origin comes from the prompt it is answering.
  const { request } = await requests.ask({ workspaceId: "ws-checkout", agentId: "agent-checkout", cardKey: null, card: "", target: "agent", ask: "Is the rounding fix ready to ship?", via: "assistant", origin: { channel: channelOf(delivered[0].text)! } }, "developer", "agent-checkout");
  const asked = parseRelay(relayPrompt({ id: request.id, ask: request.ask, origin: request.origin }))!;
  await requests.delivered(request.id, new Date().toISOString());
  await requests.reply(asked.requestId, "agent-checkout", "Yes: the last check passed a minute ago.");
  await until(() => told.length === 1, "the answer at the Assistant");
  assert.match(told[0], /They asked: Is the rounding fix ready to ship\?[\s\S]*acme checkout \(agent agent-checkout\) answered:\n\[thread\] Yes: the last check passed a minute ago\./);
  assert.deepEqual(noticeOrigin(told[0]), { channel: "telegram" });
  assert.deepEqual(fake.sent.filter(m => /answered|last check/.test(m.text)), [], "nothing goes to the chat by itself");
  await inbound.reply(DANA, "It's ready to ship.", "agent:assistant:a1", { kind: "assistant" });
  assert.equal(fake.sent.at(-1)!.text, "It's ready to ship.");
  await requests.flush();
});

// ---------- a-decision-asked-on-telegram-is-answered-there: end to end on the fake Bot API ----------

import { TelegramDecisions } from "../server/telegram-decisions";

test("inbound: a decision sent here is answered by a button or a typed letter, and one answered in Paseo updates", async t => {
  let decisions: TelegramDecisions | null = null;
  const { fake, channel, inbound, delivered, root } = await line(t, { decide: {
    press: (chatId, data) => decisions!.press(chatId, data),
    claims: (chatId, replyTo, body) => decisions!.claims(chatId, replyTo, body),
    typed: (chatId, replyTo, body) => decisions!.typed(chatId, replyTo, body),
  } });
  const answers: string[] = [];
  let token = 0;
  decisions = new TelegramDecisions({
    directory: join(root, "telegram"), cards: async () => [], bot: () => channel.botId(), token: () => `t${++token}`,
    send: async (route, body, key, agentId, buttons) => { const r = await inbound.reply(route.chatId, body, key, { kind: "agent", agentId, label: "acme uploads" }, route.replyTo ?? null, buttons); return r.sent ? r.messageId : null; },
    edit: (chatId, messageId, body) => inbound.edit(chatId, messageId, body),
    answer: async (ws, q, letter, words) => { answers.push(`${ws}/${q}/${letter}${words ? `/${words}` : ""}`); },
    name: async () => "acme uploads",
  });
  const route = { chatId: DANA, bot: (await channel.botId())! };
  const q = { id: "Q7", title: "Which retry policy?", question: "The flaky upload job needs a policy before the rc.", options: [{ letter: "A", label: "Retry twice" }, { letter: "B", label: "Fail fast" }] };

  assert.equal(await decisions.forward(route, "agent-uploads", "ws-uploads", q), true);
  const card = fake.sent.at(-1)!;
  assert.equal(card.chat.id, DANA);
  const options = card.options as { parse_mode: string; reply_markup: { inline_keyboard: { text: string; callback_data: string }[][] } };
  assert.equal(options.parse_mode, "HTML");
  assert.deepEqual(options.reply_markup.inline_keyboard, [[{ text: "A. Retry twice", callback_data: "qa:t1:A" }, { text: "B. Fail fast", callback_data: "qa:t1:B" }]]);

  // Someone not paired can't answer it; the developer's press does, once.
  fake.push({ callback_query: { id: "c1", from: { id: 6666, is_bot: false, first_name: "Mallory" }, message: card, data: "qa:t1:A" } });
  fake.push({ callback_query: { id: "c2", from, message: card, data: "qa:t1:B" } });
  await until(() => fake.edits.length === 1, "the message updates");
  assert.deepEqual(answers, ["ws-uploads/Q7/B"]);
  assert.match(fake.edits[0].text, /You chose <b>B\. Fail fast<\/b>\.$/);
  assert.deepEqual((fake.edits[0].options as { reply_markup: unknown }).reply_markup, { inline_keyboard: [] }, "its buttons go");
  await until(() => fake.calls.some(c => c.method === "answerCallbackQuery" && c.body.callback_query_id === "c2"), "the press's toast");
  assert.equal(fake.calls.find(c => c.method === "answerCallbackQuery" && c.body.callback_query_id === "c2")!.body.text, "Sent: B. Fail fast");

  // A typed letter answers the next one; it never reaches an agent as a message.
  await decisions.forward(route, "agent-uploads", "ws-uploads", { ...q, id: "Q8" });
  fake.push(text("a"));
  await until(() => answers.length === 2, "the letter answers it");
  assert.deepEqual(answers, ["ws-uploads/Q7/B", "ws-uploads/Q8/A"]);
  fake.push(text("thanks"));
  await until(() => delivered.length === 1);
  assert.equal(delivered[0].text.includes("thanks") && !delivered[0].text.includes("\na\n"), true, "only the real message is delivered");

  // Two open: a bare letter answers neither and the bot asks which; a reply in own words answers that one (Something else).
  await decisions.forward(route, "agent-uploads", "ws-uploads", { ...q, id: "Q10" });
  await decisions.forward(route, "agent-uploads", "ws-uploads", { ...q, id: "Q11" });
  const q11 = fake.sent.at(-1)!;
  fake.push(text("b"));
  await until(() => fake.sent.some(m => m.text === "Two decisions are open here. Reply to the one you're answering."), "the bot asks which");
  assert.equal(answers.length, 2, "neither answered");
  fake.push(text("only on timeouts, please", { reply_to_message: { message_id: q11.message_id, date: 1_700_000_000, chat: { id: DANA, type: "private" } } }));
  await until(() => answers.length === 3, "the reply answers Q11");
  assert.equal(answers[2], "ws-uploads/Q11/other/only on timeouts, please");
  assert.equal(delivered.length, 1, "none of it reached an agent as a message");

  // Answered in Paseo: the message says so.
  await decisions.forward(route, "agent-uploads", "ws-uploads", { ...q, id: "Q9" });
  await decisions.questionsChanged([{ id: "ws-uploads", questions: [{ ...q, id: "Q9", answer: { choice: "A" } }] }]);
  assert.match(fake.edits.at(-1)!.text, /Answered in Paseo: <b>A\. Retry twice<\/b>\.$/);
});

test("pictures (1077, #1076): a decision with pictures goes as the album, then the question with its buttons; a press settles the question", async t => {
  let decisions: TelegramDecisions | null = null;
  const { fake, inbound, channel, root } = await line(t, { decide: {
    press: (chatId, data) => decisions!.press(chatId, data),
    claims: (chatId, replyTo, body) => decisions!.claims(chatId, replyTo, body),
    typed: (chatId, replyTo, body) => decisions!.typed(chatId, replyTo, body),
  } });
  const answers: string[] = [];
  decisions = new TelegramDecisions({
    directory: join(root, "telegram"), cards: async () => [], bot: () => channel.botId(), token: () => "p1",
    send: async (route, body, key, agentId, buttons, pictures) => { const r = await inbound.reply(route.chatId, body, key, { kind: "agent", agentId, label: "acme icons" }, route.replyTo ?? null, buttons, pictures); return r.sent ? r.messageId : null; },
    edit: (chatId, messageId, body) => inbound.edit(chatId, messageId, body),
    answer: async (ws, q, letter) => { answers.push(`${ws}/${q}/${letter}`); },
    name: async () => "acme icons",
    pictures: async () => ({ pictures: [pic(21, "<b>Round</b>"), pic(22, "<b>Square</b>")], left: [] }),
  });
  const texts = fake.sent.length;
  const q = { id: "Q3", title: "Which app icon?", question: "Two shapes for the acme app icon.", options: [{ letter: "A", label: "Round" }, { letter: "B", label: "Square" }] };
  assert.equal(await decisions.forward({ chatId: DANA, bot: (await channel.botId())! }, "agent-icons", "ws-icons", q), true);
  assert.equal(fake.pictures.length, 1);
  assert.equal(fake.pictures[0].method, "sendMediaGroup", "the card's pictures as one album");
  assert.deepEqual(fake.pictures[0].items.map(i => i.caption), ["<b>Round</b>", "<b>Square</b>"]);
  assert.equal(fake.sent.length, texts + 1, "then the question, as its own message");
  const card = fake.sent.at(-1)!;
  assert.match(card.text, /Which app icon\?/);
  assert.ok(fake.pictures[0].messageIds.every(id => id < card.message_id), "the album comes before the question");
  assert.deepEqual((card.options as { reply_markup: { inline_keyboard: { callback_data: string }[][] } }).reply_markup.inline_keyboard.flat().map(b => b.callback_data), ["qa:p1:A", "qa:p1:B"], "its buttons under the question, not the album");

  fake.push({ callback_query: { id: "c9", from, message: card, data: "qa:p1:B" } });
  await until(() => fake.edits.length === 1, "the question updates");
  assert.equal(fake.edits[0].messageId, card.message_id, "the question's message is the one rewritten");
  assert.deepEqual(answers, ["ws-icons/Q3/B"]);
});

test("outbound: a decision's button labels pass the filter as plain text, its settled rewrite as HTML", async t => {
  const seen: [string, string][] = [];
  const { fake, inbound, channel } = await line(t, { filter: (body, mode) => { seen.push([body, mode]); return body; } });
  const sent = await inbound.reply(DANA, "<b>Which cache?</b>", "k-modes", { kind: "assistant" }, null, [[{ text: "A. Keep R&D's", data: "qa:m1:A" }]]);
  await inbound.edit(DANA, sent.messageId!, "You chose <b>A</b>.");
  assert.deepEqual(seen, [["<b>Which cache?</b>", "html"], ["A. Keep R&D's", "plain"], ["You chose <b>A</b>.", "html"]]);
  assert.equal(fake.edits.length, 1);
  await channel.disconnect();
  await assert.rejects(inbound.edit(DANA, sent.messageId!, "You chose <b>B</b>."), /isn't connected/, "a rewrite that didn't happen is never taken for one");
});

test("pictures (1077, #1076): every part is in order, threaded the moment it goes, and its record never answers for a caller's key", async t => {
  const { fake, inbound, delivered } = await line(t);
  // Order: bare pictures first, then the text; pictures with their own captions after the text.
  await inbound.reply(DANA, `Notes: ${"x".repeat(1100)}`, "k-order-bare", SENDER, null, [], [pic(31)]);
  assert.ok(fake.pictures.at(-1)!.messageIds[0] < fake.sent.at(-1)!.message_id, "the bare picture, then the words");
  await inbound.reply(DANA, "Pick one", "k-order-own", SENDER, null, [], [pic(32, "A"), pic(33, "B")]);
  assert.ok(fake.sent.at(-1)!.message_id < fake.pictures.at(-1)!.messageIds[0], "the words, then the captioned album");

  // A part's record is not a caller's key: "k|text" after "k" is its own message.
  await inbound.reply(DANA, "first", "k", SENDER);
  const other = await inbound.reply(DANA, "second", "k|text", SENDER);
  assert.equal(other.duplicate, undefined);
  assert.equal(fake.sent.at(-1)!.text, "second");

  // The text went, the upload failed (retry later): a reply to the text already brings it along.
  fake.fail("sendMediaGroup", 502, "Bad Gateway");
  await assert.rejects(inbound.reply(DANA, "Two banners", "k-thread", SENDER, null, [], [pic(34, "Wide"), pic(35, "Tall")]));
  fake.push(text("the wide one", { reply_to_message: { message_id: fake.sent.at(-1)!.message_id, date: 1_700_000_000, chat: { id: DANA, type: "private" } } }));
  await until(() => delivered.length === 1, "the reply delivered");
  assert.deepEqual(delivered[0].target, { kind: "assistant" });
  assert.match(delivered[0].text, /agent agent-icons[\s\S]*\[thread\] Two banners/);
});

test("pictures (1077, #1076): a missing picture's caption still reaches the developer, every note is in the result, and a long note is split, never cut", async t => {
  const { fake, inbound } = await line(t);
  const r = await inbound.reply(DANA, "Logos", "k-gone-caption", SENDER, null, [], [pic(41, "A: new"), { missing: "gone.png: no such file", name: "gone.png", caption: "B: choose the blue one" }]);
  assert.match(fake.sent.at(-1)!.text, /B: choose the blue one/);
  assert.deepEqual(r.notes, ["(1 picture couldn't be sent: gone.png: no such file)"]);

  fake.fail("sendPhoto", 400, "Bad Request: PHOTO_INVALID_DIMENSIONS");
  const refused = await inbound.reply(DANA, "Banner", "k-refused-notes", SENDER, null, [], [pic(42)]);
  assert.deepEqual(refused.notes, ["(1 picture couldn't be sent: Bad Request: PHOTO_INVALID_DIMENSIONS)"]);

  const reasons = Array.from({ length: 10 }, (_, i) => ({ missing: `missing/${String(i).repeat(450)}.png: no such file`, name: `${i}.png` }));
  const before = fake.sent.length;
  await inbound.reply(DANA, "Ten gone", "k-long-note", SENDER, null, [], reasons);
  const sent = fake.sent.slice(before).map(m => m.text);
  assert.ok(sent.length > 1, "split into more than one message");
  assert.ok(sent.every(m => m.length <= 4096), "each within Telegram's limit");
  for (const r of reasons) assert.ok(sent.join("").includes(r.missing.slice(0, 40)), "every reason is there");
});

test("pictures (1077, #1076): a long note is never split inside an HTML entity; the developer reads every character", async t => {
  const { fake, inbound } = await line(t);
  // An ampersand near the cut becomes "&amp;" in the HTML; each offset puts the cut at another place in or around it.
  for (let n = 4050; n <= 4075; n++) {
    const reason = `${"x".repeat(n)}&${"y".repeat(30)}`;
    const before = fake.sent.length;
    await inbound.reply(DANA, "One gone", `k-entity-${n}`, SENDER, null, [], [{ missing: reason, name: "gone.png" }]);
    const shown = fake.sent.slice(before).map(m => untag(m.text)).join("");
    assert.ok(shown.includes(reason), `offset ${n}: the whole reason arrives`);
    assert.ok(fake.sent.slice(before).every(m => !/&[a-z#0-9]*$/i.test(m.text) && !/^[a-z#0-9]*;/i.test(m.text)), `offset ${n}: no message ends or starts mid-entity`);
  }
});

test("pictures (1077, #1076): a retry whose words changed sends the new words; one that didn't sends nothing twice", async t => {
  const root = await tempDir(t, "tg-in-plan-");
  const texts: string[] = [];
  let albums = 0, id = 7000, failNext = 0;
  const api = {
    sendMessage: async (_chat: number, text: string) => { texts.push(text); if (failNext > 0 && --failNext === 0) throw new TelegramError(502, "Bad Gateway"); return { message_id: ++id }; },
    sendPhoto: async () => { albums++; return { message_id: ++id }; },
  };
  const { inbound } = bare(t, root, { withApi: async fn => fn(api as never) });
  const buttons = [[{ text: "A. Keep", data: "qa:r1:A" }]];
  // The note goes, then the question fails; the retry finds the picture's reason changed (the file moved meanwhile).
  failNext = 2;
  await assert.rejects(inbound.reply(DANA, "Which logo?", "k-plan", SENDER, null, buttons, [pic(51), { missing: "old.png: no such file", name: "old.png" }]));
  assert.equal(texts.length, 2, "the note, then the failed question");
  const r = await inbound.reply(DANA, "Which logo?", "k-plan", SENDER, null, buttons, [pic(51), { missing: "old.png: can't be read", name: "old.png" }]);
  assert.ok(texts.slice(2).some(m => m.includes("can't be read")), "the changed note is sent, not skipped as already sent");
  assert.equal(albums, 1, "the unchanged picture isn't sent again");
  assert.equal(texts.at(-1), "Which logo?");
  assert.equal(r.messageId, id, "the question is the result");
  // The same call once more: everything is there, nothing goes again.
  const again = await inbound.reply(DANA, "Which logo?", "k-plan", SENDER, null, buttons, [pic(51), { missing: "old.png: can't be read", name: "old.png" }]);
  assert.equal(again.duplicate, true);
});
