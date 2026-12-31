// a-failed-read-is-not-nothing, the second half: what was under way when a file couldn't be read for a moment isn't lost
// either. What waits stays saved, a step that was done isn't done again, and its answer still goes out, once. Local fakes
// and invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ANSWERS_FILE, AnswersBack, type AnswerRequest } from "../server/answers-back";
import { NotRead } from "../server/kept-file";
import { LineOwner } from "../server/line-owner/index";
import { RELAY_FILE, RelayReturn, type RelayRequest } from "../server/relay-return";
import { SlackChannel } from "../server/slack";
import { SlackInbound } from "../server/slack-inbound";
import { appKey, MAX_TRIES, SlackSocket } from "../server/slack-socket";
import { TelegramChannel } from "../server/telegram";
import { TelegramInbound } from "../server/telegram-inbound";
import { botKey, TelegramPoller } from "../server/telegram-poller";
import { SLACK_PLUGIN } from "../shared/slack-line";
import { dmEvent, FAKE_APP, FAKE_BOT_USER, FAKE_DEVELOPER, FAKE_TEAM, fakeSlack } from "./support/fake-slack";
import { fakeTelegram } from "./support/fake-telegram";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

const FAST = { min: 5, max: 20 }, CHAT = 7;
const save = async (path: string, value: unknown) => { await mkdir(join(path, ".."), { recursive: true }); await writeFile(path, typeof value === "string" ? value : JSON.stringify(value)); };
const saved = async (path: string) => JSON.parse(await readFile(path, "utf8"));
/** A folder stands in the file's place until the returned function is called. */
async function unreadable(path: string): Promise<() => Promise<void>> {
  await rename(path, `${path}.away`).catch(() => undefined); await mkdir(path);
  return async () => { await rename(path, `${path}.folder`); await rename(`${path}.away`, path).catch(() => undefined); };
}
const gate = () => { let open!: () => void; const wait = new Promise<void>(r => { open = r; }); return { wait, open }; };
const target = { kind: "assistant" as const };
const update = (id: number, text: string) => ({ channel: "telegram", updateId: id, chatId: CHAT, messageId: id, userId: CHAT, name: "Dana", at: 1, message: { message_id: id, date: 1, chat: { id: CHAT, type: "private" }, from: { id: CHAT, is_bot: false, first_name: "Dana" }, text } }) as never;

/** Telegram's inbound path with every outside part faked: what it sent, and switches for the reads that fail. */
async function telegram(t: test.TestContext, over: Record<string, unknown> = {}) {
  const directory = await tempDir(t, "line-lost-tg-"), sent: { text: string; options: Record<string, unknown> }[] = [], went: string[] = [], logs: string[] = [], off = { bot: false, filter: false };
  const read = (what: "bot" | "filter", file: string) => { if (off[what]) throw new NotRead(file, "EMFILE"); };
  const api = { sendMessage: async (_: number, text: string, options: Record<string, unknown>) => { sent.push({ text, options }); return { message_id: 70700 + sent.length }; }, setMessageReaction: async () => true, answerCallbackQuery: async () => true };
  const make = () => new TelegramInbound({
    directory, quietMs: 60_000, firstMs: 60_000, retryMs: 5, log: (l: string) => { logs.push(l); }, bot: async () => { read("bot", "token"); return "b"; }, filter: async (x: string) => { read("filter", "settings.json"); return x; },
    withApi: async (fn: (a: unknown) => unknown) => fn(api), targets: async () => [{ agentId: "agent-1", label: "Acme billing" }], transcribe: async () => ({ text: "", seconds: 0 }), deliver: async (_: unknown, text: string) => { went.push(text); }, ...over,
  } as never);
  const line = make(); t.after(() => line.stop());
  return { directory, path: join(directory, "inbound.json"), sent, went, logs, off, line };
}

test("a voice note whose transcript comes after another change couldn't read the bot: nothing that waits is written over, and the words are kept", async t => {
  const g = gate(), f = await telegram(t, { transcribe: async () => { await g.wait; return { text: "the invented words", seconds: 3 }; } });
  const item = (id: number, over: object) => ({ updateId: id, messageId: id, at: 1, target, bot: "b", ...over });
  await save(f.path, { version: 1, bot: "b", seen: [], delivered: [], posts: [], sent: [], chats: [
    { chatId: CHAT, name: "Dana", to: null, lastAt: Date.now(), items: [item(1, { kind: "text", text: "typed before", state: "ready" }), item(2, { kind: "voice", text: "", state: "transcribing", fileId: "v2" })] },
    { chatId: 8, name: "Noa", to: null, lastAt: Date.now(), items: [item(3, { kind: "text", text: "from someone else", state: "ready" })] }] });
  await f.line.start();
  f.off.bot = true;
  await assert.rejects(f.line.message(update(4, "while it can't be read")), /couldn't read token/);
  g.open(); f.off.bot = false;
  await until(async () => (await saved(f.path))?.chats?.[0]?.items[1]?.state === "ready", "the note is settled");
  const now = await saved(f.path);
  assert.deepEqual(now.chats.map((c: { items: { text: string }[] }) => c.items.map(i => i.text)), [["typed before", "the invented words"], ["from someone else"]]);
  await f.line.message(update(4, "while it can't be read"));
  assert.equal((await saved(f.path)).chats[0].items.length, 3, "its retry is taken in beside them");
});

for (const which of ["Telegram", "Slack"]) test(`${which}: with nothing loaded, a save writes nothing`, async t => {
  const directory = await tempDir(t, "line-lost-save-"), written: string[] = [];
  const o = { directory, write: async (_: string, text: string) => { written.push(text); } } as never;
  const line = which === "Telegram" ? new TelegramInbound(o) : new SlackInbound(o); t.after(() => line.stop());
  await assert.rejects((line as unknown as { save(): Promise<void> }).save(), /nothing loaded/);
  assert.deepEqual(written, []);
});

test("Telegram: failed reads are no tries of the message, and a journal without the new count still reads", async t => {
  const tg = await fakeTelegram(), dir = await tempDir(t, "line-lost-poll-"), journal = join(dir, "inbox.json");
  await save(journal, { version: 1, bot: botKey(tg.token), done: [], entries: [{ update: { update_id: 5, message: { message_id: 1, date: 1, chat: { id: CHAT, type: "private" }, text: "kept" } }, tries: 1, state: "pending", at: 1 }] });
  let calls = 0; const kept: { tries: number; state: string }[] = [];
  const poller = new TelegramPoller({ token: async () => tg.token, api: () => new TelegramChannel({ directory: dir, secretsDirectory: dir, base: tg.base }).api(tg.token), offsetFile: join(dir, "offset.json"), journalFile: journal, timeoutS: 1, backoff: FAST,
    onUpdate: async () => { calls++; if (calls > 1) kept.push((await saved(journal)).entries[0]); if (calls <= MAX_TRIES + 2) throw new NotRead("pairing.json", "EMFILE"); if (calls === MAX_TRIES + 3) throw new Error("a write failed once"); } });
  t.after(async () => { await poller.stop(); await tg.close(); });
  poller.start();
  await until(async () => (await saved(journal)).done.includes(5), "handled in the end");
  assert.equal(calls, MAX_TRIES + 4);
  assert.deepEqual([...new Set(kept.slice(0, -1).map(e => e.tries))], [1], "only its own failure counts");
  assert.equal(kept.at(-1)!.tries, 2); assert.ok(kept.every(e => e.state === "pending"));
});

test("Slack: the same", async t => {
  const fake = await fakeSlack(), dir = await tempDir(t, "line-lost-socket-"), journal = join(dir, "inbox.json");
  await save(journal, { version: 1, app: appKey(fake.appToken), done: [], entries: [{ key: "ev:old", envelope: { envelope_id: "e-old", type: "events_api", payload: dmEvent("kept") }, tries: 1, state: "pending", at: 1 }] });
  let calls = 0; const kept: { tries: number; state: string }[] = [];
  const socket = new SlackSocket({ token: async () => fake.appToken, journalFile: journal, backoff: FAST, api: (() => ({ openConnection: async () => { throw new Error("no socket here"); } })) as never,
    onEnvelope: async () => { calls++; if (calls > 1) kept.push((await saved(journal)).entries[0]); if (calls <= MAX_TRIES + 2) throw new NotRead("line.json", "EMFILE"); if (calls === MAX_TRIES + 3) throw new Error("a write failed once"); } } as never);
  t.after(async () => { await socket.stop(); await fake.close(); });
  socket.start();
  await until(async () => (await saved(journal)).done.includes("ev:old"), "handled in the end");
  assert.equal(calls, MAX_TRIES + 4);
  assert.deepEqual([...new Set(kept.slice(0, -1).map(e => e.tries))], [1]);
  assert.equal(kept.at(-1)!.tries, 2); assert.ok(kept.every(e => e.state === "pending"));
});

test("Telegram: the answer to /to and to a typed letter goes out once the settings can be read, and the step runs once", async t => {
  let typed = 0;
  const f = await telegram(t, { decide: { claims: async (_: number, __: unknown, text: string) => text === "A" && !typed, typed: async () => { typed++; return typed > 1 ? "Already answered." : "Sent: the blue one"; }, press: async () => null } });

  f.off.filter = true;
  await f.line.message(update(11, "/to billing"));
  await f.line.message(update(12, "A"));
  assert.deepEqual([f.sent, typed], [[], 1], "nothing unchecked goes");
  f.off.filter = false;
  await until(() => f.sent.length === 2, "both answers");
  assert.deepEqual(f.sent.map(s => s.text).sort(), ["Messages go to Acme billing now. /to assistant goes back.", "Sent: the blue one"]);
  assert.equal(typed, 1);
});

test("Telegram: a /to that could read neither the settings nor the bot runs again on the retry and brings the picker", async t => {
  const f = await telegram(t);
  let labels = 0;
  const line = f.line as unknown as { o: { filter: (x: string) => Promise<string> } }, filter = line.o.filter;
  line.o.filter = async x => { if (++labels === 1) { f.off.filter = f.off.bot = true; } return filter(x); };
  await assert.rejects(f.line.message(update(21, "/to")), /couldn't read/);
  f.off.filter = f.off.bot = false;
  await f.line.message(update(21, "/to"));
  assert.deepEqual(f.sent.map(s => s.text), ["Where should your messages go?"]);
});

test("Slack: a press's answer goes out once the settings can be read, in the first answer's words", async t => {
  const directory = await tempDir(t, "line-lost-sl-"), sent: string[] = []; let off = true, pressed = 0;
  const line = new SlackInbound({ directory, retryMs: 5, app: async () => "app-1", member: async () => FAKE_DEVELOPER, deliver: async () => {}, filter: async (x: string) => { if (off) throw new NotRead("settings.json", "EMFILE"); return x; },
    withApi: async (fn: (a: unknown) => unknown) => fn({ postMessage: async (m: { text: string }) => { sent.push(m.text); return { ts: "2.1" }; } }), decide: { claims: async () => false, typed: async () => null, press: async () => ++pressed > 1 ? "Already answered." : "That option is gone." } } as never);
  t.after(() => line.stop());
  await line.press({ channel: "slack", key: "press-1", dm: "D1", ts: "1.1", user: FAKE_DEVELOPER, value: "qa:1:0" } as never);
  assert.deepEqual(sent, []);
  off = false;
  await until(() => sent.length > 0, "the answer");
  assert.deepEqual([sent, pressed], [["That option is gone."], 1]);
});

test("Slack: with the app at the Slack plugin, a press's answer goes out once the record of who has it can be read", async t => {
  const directory = await tempDir(t, "line-lost-moved-"), owners = join(directory, "owners"), logs: string[] = [], sent: string[] = []; let pressed = 0;
  await save(join(directory, "line.json"), { version: 1, name: "Acme", app: FAKE_APP, team: FAKE_TEAM, user: FAKE_DEVELOPER, bot: { userId: FAKE_BOT_USER }, dropped: { count: 0, lastAt: null }, code: null });
  await new LineOwner({ directory: owners, me: SLACK_PLUGIN }).claim(FAKE_APP);
  const line = new SlackChannel({ directory, secretsDirectory: directory, ownerDirectory: owners,
    call: async (rpc: string, input: unknown) => { assert.equal(rpc, "slack.send"); sent.push((input as { text: string }).text); return { status: "ok", value: { v: 1, sent: true, dm: "D1", ts: "2.1", refused: null } }; } } as never);
  const inbound = new SlackInbound({ directory, retryMs: 5, log: (l: string) => { logs.push(l); }, app: async () => "app-1", member: async () => FAKE_DEVELOPER, deliver: async () => {}, withApi: line.withApi.bind(line),
    decide: { claims: async () => false, typed: async () => null, press: async () => ++pressed > 1 ? "Already answered." : "That option is gone." } } as never);
  t.after(async () => { inbound.stop(); await line.stop(); });
  const back = await unreadable(join(owners, `${FAKE_APP}.json`));
  await inbound.press({ channel: "slack", key: "press-1", dm: "D1", ts: "1.1", user: FAKE_DEVELOPER, value: "qa:1:0" } as never);
  assert.deepEqual(sent, []);
  assert.ok(logs.length > 0 && logs.every(l => !l.includes(directory)), "said, without a path");
  await back();
  await until(() => sent.length > 0, "the answer");
  assert.deepEqual([sent, pressed], [["That option is gone."], 1]);
});

test("Telegram: the pairing answer waits for the settings, unsent, and goes once they can be read", async t => {
  const tg = await fakeTelegram(), dir = await tempDir(t, "line-lost-pair-"), at = (f: string) => join(dir, f);
  await save(at("token"), tg.token);
  await save(at("settings.json"), { version: 1, redaction: { enable_redaction: false, rules: [] } });
  await save(at("pairing.json"), { version: 1, bot: { id: tg.bot.id, username: tg.bot.username, key: botKey(tg.token) }, paired: [], code: null });
  // The code is made before a restart: the settings are read for the first time when the answer goes.
  const logs: string[] = [], make = () => new TelegramChannel({ directory: dir, secretsDirectory: dir, base: tg.base, log: l => logs.push(l), poll: { timeoutS: 1, backoff: FAST } });
  const { pairing } = await make().pair(), back = await unreadable(at("settings.json")), line = make();
  t.after(async () => { await line.stop(); await tg.close(); });
  line.start();
  tg.push({ message: { message_id: 1, date: 1_800_000_000, chat: { id: CHAT, type: "private" }, from: { id: CHAT, is_bot: false, first_name: "Dana" }, text: pairing!.code } });
  await until(async () => (await saved(at("pairing.json"))).paired.length === 1, "paired");
  await until(() => logs.length > 0, "it was tried");
  assert.deepEqual(tg.sent.map(m => m.text), [], "never unchecked");
  await back();
  await until(() => tg.sent.length === 1, "the answer");
  assert.match(tg.sent[0]!.text, /^Paired\./);
});

const T0 = 1_800_000_000_000, request = (over: Partial<AnswerRequest> = {}): AnswerRequest => ({ id: "ctx-a", ask: "Is it ready?", workspaceId: "w", askedOf: "agent-1", via: "assistant", state: "asking", answer: null, error: null, deliveredAt: new Date(T0).toISOString(), origin: null, ...over });

test("answers: waits after failed reads end at a minute; an agent that stopped meanwhile is told once it can be read", async t => {
  const directory = await tempDir(t, "line-lost-back-"), told: string[] = []; let now = T0;
  t.mock.method(Math, "random", () => 1); // each wait at its longest
  const answers = new AnswersBack({ directory, now: () => now, tell: async (text: string) => { told.push(text); }, name: async () => "Acme" }), waits: number[] = [];
  t.after(() => answers.stop());
  const mine = answers as unknown as { lookIn(ms: number): void }, look = mine.lookIn.bind(answers);
  mine.lookIn = ms => { waits.push(ms); look(ms); };
  await save(join(directory, ANSWERS_FILE), { version: 1, asked: [{ id: "ctx-a", at: T0, told: null, slow: T0 + 1 }] });
  const back = await unreadable(join(directory, ANSWERS_FILE));
  for (let i = 0; i < 8; i++) await assert.rejects(answers.changed([request()]), /answers\.json/);
  assert.ok(waits.every((w, i) => w <= 60_000 && (i === 0 || w >= waits[i - 1]!)) && waits[0]! < 60_000, waits.join());
  await assert.rejects(answers.turnEnded("agent-1", "stopped", T0 + 5_000), /answers\.json/);
  await back();
  now += 11 * 60_000;
  await answers.changed([request()]);
  assert.equal(told.length, 1); assert.match(told[0]!, /stopped/);
});

test("relay: a request bound while the file can't be read keeps its chat, also after a restart", async t => {
  const directory = await tempDir(t, "line-lost-relay-");
  const make = () => { const r = new RelayReturn({ directory, now: () => T0, route: async (chat?: number) => ({ chatId: chat ?? null, bot: "b", replyTo: chat ? 55 : null }) }); t.after(() => r.stop()); return r; };
  await save(join(directory, RELAY_FILE), { version: 1, bound: [] });
  const relay = make(), back = await unreadable(join(directory, RELAY_FILE)), open: RelayRequest = { id: "ctx-r", workspaceId: "w", askedOf: "agent-1", state: "asking", answer: null, error: null, deliveredAt: new Date(T0).toISOString(), origin: { channel: "telegram" } };
  await assert.rejects(relay.bind("ctx-r", 40404), /relays\.json/);
  await back();
  await relay.changed([open]);
  assert.deepEqual(await relay.routeFor("agent-1", [open]), { chatId: 40404, bot: "b", replyTo: 55 });
  await until(async () => (await saved(join(directory, RELAY_FILE))).bound.length === 1, "saved");
  assert.equal(await make().chatOf("ctx-r"), 40404);
});
