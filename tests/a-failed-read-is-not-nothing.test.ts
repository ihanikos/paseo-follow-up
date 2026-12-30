// a-failed-read-is-not-nothing: a file a chat line runs from (its token, who is paired, what waits) can fail to be read
// for a moment (too many open files, the disk). That is never "there is none": the line says so, goes on by itself, and
// nothing that was saved is written over. Local fakes and invented data only; a folder in the file's place stands in for the error.
import test from "node:test";
import assert from "node:assert/strict";
import { copyFile, lstat, mkdir, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { TelegramChannel } from "../server/telegram";
import { TelegramInbound } from "../server/telegram-inbound";
import { SlackChannel } from "../server/slack";
import { SlackInbound } from "../server/slack-inbound";
import { appKey } from "../server/slack-socket";
import { botKey } from "../server/telegram-poller";
import { fakeTelegram } from "./support/fake-telegram";
import { dmEvent, FAKE_APP, FAKE_BOT_USER, FAKE_DEVELOPER, FAKE_TEAM, fakeSlack } from "./support/fake-slack";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { until } from "./support/until";
import { JsonFileStore } from "../server/json-file-store";
import { NotRead } from "../server/kept-file";
import { LineOwed, OWED_FILE } from "../server/line-owed";
import { BUNDLE_FILE, DecisionBundle } from "../server/decision-bundle";
import { ANSWERS_FILE, AnswersBack } from "../server/answers-back";
import { z } from "zod";

/** The file can't be read until the returned function is called. Swapped in one step each way: it is never missing in between. */
async function unreadable(path: string): Promise<() => Promise<void>> {
  await copyFile(path, `${path}.away`); await mkdir(`${path}.folder`); await symlink(`${path}.folder`, `${path}.link`); await rename(`${path}.link`, path);
  return async () => { assert.ok((await lstat(path)).isSymbolicLink(), "nothing was saved over it"); await rename(`${path}.away`, path); };
}
const save = async (path: string, value: unknown) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, typeof value === "string" ? value : JSON.stringify(value)); };
const saved = async (path: string) => JSON.parse(await readFile(path, "utf8"));
const FAST = { min: 20, max: 60 };

async function telegram(t: test.TestContext) {
  const tg = await fakeTelegram(), dir = await tempDir(t, "line-read-tg-"), logs: string[] = [], got: string[] = [], at = (f: string) => join(dir, f);
  await save(at("token"), tg.token);
  await save(at("pairing.json"), { version: 1, bot: { id: tg.bot.id, username: tg.bot.username, key: botKey(tg.token) }, paired: [{ userId: 7, chatId: 7, name: "Dana", at: 1 }], code: null });
  const line = new TelegramChannel({ directory: dir, secretsDirectory: dir, base: tg.base, log: l => logs.push(l), onMessage: async m => { got.push(m.message.text!); }, poll: { timeoutS: 1, backoff: FAST } });
  t.after(async () => { await line.stop(); await tg.close(); });
  const say = (text: string, id = got.length + 1) => tg.push({ message: { message_id: id, date: 1_800_000_000, chat: { id: 7, type: "private" }, from: { id: 7, is_bot: false, first_name: "Dana" }, text } });
  return { tg, dir, at, logs, got, line, say };
}
async function slack(t: test.TestContext) {
  const fake = await fakeSlack(), dir = await tempDir(t, "line-read-slack-"), logs: string[] = [], got: string[] = [], at = (f: string) => join(dir, f);
  await save(at("app-token"), fake.appToken); await save(at("bot-token"), fake.botToken);
  await save(at("line.json"), { version: 1, name: "Acme", app: FAKE_APP, team: FAKE_TEAM, user: FAKE_DEVELOPER, bot: { userId: FAKE_BOT_USER }, dropped: { count: 0, lastAt: null }, code: null });
  const line = new SlackChannel({ directory: dir, secretsDirectory: dir, base: fake.base, log: l => logs.push(l), onMessage: async m => { got.push(m.text); }, socket: { backoff: FAST, helloMs: 2_000 } });
  t.after(async () => { await line.stop(); await fake.close(); });
  return { fake, dir, at, logs, got, line };
}

test("Telegram: a token that can't be read for a moment is said, and the line goes on by itself", async t => {
  const f = await telegram(t);
  f.line.start(); await until(() => f.tg.open() === 1, "it polls");
  const back = await unreadable(f.at("token"));
  await until(() => f.logs.length > 1, "it tries again and again");
  const s = await f.line.status();
  assert.equal(s.connected, true, "never as if no bot were connected"); assert.equal(s.transport.state, "backoff"); assert.match(s.transport.lastError!, /couldn't read token \(EISDIR\)/);
  for (const l of f.logs) { assert.match(l, /^telegram: Follow-up couldn't read token \(EISDIR\); retrying in \d+ s$/); assert.ok(!l.includes(f.dir) && !l.includes(f.tg.token)); }
  f.say("still there?"); await back();
  await until(() => f.got.length === 1, "the message");
  assert.equal((await f.line.status()).transport.lastError, null);
});

test("Slack: the same", async t => {
  const f = await slack(t);
  f.line.start(); await until(async () => (await f.line.status()).transport.state === "connected", "connected");
  const back = await unreadable(f.at("app-token"));
  f.fake.disconnect();
  await until(() => f.logs.filter(l => /app-token/.test(l)).length > 1, "it tries again and again");
  const s = await f.line.status();
  assert.equal(s.connected, true); assert.equal(s.transport.state, "backoff"); assert.match(s.transport.lastError!, /couldn't read app-token \(EISDIR\)/);
  for (const l of f.logs) assert.ok(!l.includes(f.dir) && !l.includes(f.fake.appToken));
  await back();
  await until(async () => (await f.line.status()).transport.state === "connected", "connected again");
  f.fake.push("events_api", dmEvent("still there?")); await until(() => f.got.length === 1, "the message");
});

test("a line whose token is unreadable from the start begins once it can be read, and one without a token stays off", async t => {
  const f = await telegram(t), s = await slack(t), back = [await unreadable(f.at("token")), await unreadable(s.at("app-token"))];
  f.line.start(); s.line.start();
  await until(() => f.logs.length > 1 && s.logs.length > 1, "both try");
  for (const b of back) await b();
  await until(async () => f.tg.open() === 1 && (await s.line.status()).transport.state === "connected", "both run");
  const none = new TelegramChannel({ directory: join(f.dir, "none"), secretsDirectory: f.dir, base: f.tg.base, log: l => f.logs.push(l) }), before = f.logs.length;
  none.start(); await until(() => none.poller.status().state === "off", "off"); await none.stop();
  assert.equal(f.logs.length, before, "no bot is nothing to say");
});

test("who is paired, or the line's member, can't be read: the message waits, and nobody is forgotten", async t => {
  const f = await telegram(t), s = await slack(t), pairing = await readFile(f.at("pairing.json"), "utf8");
  const back = [await unreadable(f.at("pairing.json")), await unreadable(s.at("line.json"))];
  f.say("one"); f.line.start(); s.line.start();
  await until(() => s.fake.open() > 0, "Slack is open"); s.fake.push("events_api", dmEvent("two"));
  // More tries than a message that fails for its own reason gets.
  await until(() => f.logs.filter(l => /pairing\.json/.test(l)).length > 6 && s.logs.filter(l => /line\.json/.test(l)).length > 6, "both keep trying", 20_000);
  for (const b of back) await b();
  await until(() => f.got.length === 1 && s.got.length === 1, "both messages");
  assert.deepEqual([f.got, s.got], [["one"], ["two"]]);
  assert.deepEqual((await saved(f.at("pairing.json"))).paired, JSON.parse(pairing).paired); assert.equal((await saved(s.at("line.json"))).user, FAKE_DEVELOPER);
});

test("Telegram: redaction that can't be read sends nothing unchecked, and is on again after", async t => {
  const f = await telegram(t);
  await save(f.at("settings.json"), { version: 1, redaction: { enable_redaction: true, rules: [{ pattern: "acme", replace: "[name]" }] } });
  const back = await unreadable(f.at("settings.json"));
  await assert.rejects(f.line.outgoing("acme is late", "plain"), /couldn't read settings\.json/);
  await back();
  // Null: a busy machine took longer than a rule may, so that try sent nothing. Never the word itself.
  let sent: string | null = null;
  await until(async () => (sent = await f.line.outgoing("acme is late", "plain")) !== null, "it goes again"); assert.equal(sent, "[name] is late");
});

test("what waits on a line can't be read at the start: it goes once it can, and no save goes over it", async t => {
  const tgDir = await tempDir(t, "line-read-in-"), slackDir = await tempDir(t, "line-read-in-"), logs: string[] = [], went: string[] = [], app = appKey("xapp-invented");
  const target = { kind: "assistant" as const };
  await save(join(tgDir, "inbound.json"), { version: 1, bot: "b", chats: [{ chatId: 7, name: "Dana", items: [], to: null, lastAt: 1, batches: [{ target, name: "Dana", key: "telegram:b:7:1-1", items: [{ updateId: 1, messageId: 1, at: 1, kind: "text", text: "kept on Telegram", state: "ready", target, bot: "b" }] }] }], seen: [1], delivered: [], posts: [], sent: [] });
  await save(join(slackDir, "inbound.json"), { version: 1, app, member: FAKE_DEVELOPER, dm: "D1", last: { ts: "1.1", root: "1.1" }, lastAt: 1, prevAt: null, items: [], batches: [{ key: `slack:${app}:D1:1.1-1.1`, target, items: [{ key: "k", ts: "1.1", root: "1.1", at: 1, text: "kept on Slack", target, app, dm: "D1" }] }], seen: ["k"], threads: [], delivered: [], sent: [] });
  const back = [await unreadable(join(tgDir, "inbound.json")), await unreadable(join(slackDir, "inbound.json"))], log = (l: string) => logs.push(l);
  const a = new TelegramInbound({ directory: tgDir, log, bot: async () => "b", withApi: async () => null, targets: async () => [], transcribe: async () => { throw new Error("none"); }, deliver: async (_: unknown, text: string) => { went.push(text); }, retryMs: 20 } as never);
  const b = new SlackInbound({ directory: slackDir, log, app: async () => app, member: async () => FAKE_DEVELOPER, withApi: async () => null, deliver: async (text: string) => { went.push(text); }, filter: (x: string) => x, retryMs: 20 } as never);
  t.after(() => { a.stop(); b.stop(); });
  void a.start(); void b.start();
  await until(() => logs.filter(l => /^telegram: .*inbound\.json/.test(l)).length > 1 && logs.filter(l => /^slack: .*inbound\.json/.test(l)).length > 1, "both try again");
  for (const x of back) await x();
  await until(() => went.length === 2, "both went");
  assert.match(went.join("\n"), /kept on Telegram/); assert.match(went.join("\n"), /kept on Slack/);
});

test("an update in the journal that can't be read is not written over", async t => {
  const f = await telegram(t), s = await slack(t);
  await save(f.at("inbox.json"), { version: 1, bot: botKey(f.tg.token), done: [], entries: [{ update: { update_id: 5, message: { message_id: 1, date: 1, chat: { id: 7, type: "private" }, from: { id: 7, is_bot: false, first_name: "Dana" }, text: "from before" } }, tries: 0, state: "pending", at: 1 }] });
  await save(s.at("inbox.json"), { version: 1, app: appKey(s.fake.appToken), done: [], entries: [{ key: "ev:old", envelope: { envelope_id: "e-old", type: "events_api", payload: dmEvent("from before") }, tries: 0, state: "pending", at: 1 }] });
  const back = [await unreadable(f.at("inbox.json")), await unreadable(s.at("inbox.json"))];
  f.line.start(); s.line.start();
  await until(() => f.logs.length > 1 && s.logs.length > 1, "both try"); for (const b of back) await b();
  await until(() => f.got.includes("from before") && s.got.includes("from before"), "both");
});

test("a store whose file can't be read is not empty from then on, and no change is saved over it", async t => {
  const dir = await tempDir(t, "line-read-store-"), path = join(dir, "kept.json"); await save(path, { names: ["Dana"] });
  const store = trackPersistence(dir, new JsonFileStore({ path, schema: z.object({ names: z.array(z.string()) }), empty: () => ({ names: [] as string[] }) }));
  const back = await unreadable(path);
  await store.read();
  await assert.rejects(store.mutate(f => { f.names.push("Noa"); }), /couldn't read kept\.json/);
  await back();
  assert.deepEqual((await store.read()).names, ["Dana"]);
  await store.mutate(f => { f.names.push("Noa"); });
  assert.deepEqual((await saved(path)).names, ["Dana", "Noa"]);
});

test("what is owed on a line, decisions that wait and answers to tell: unreadable is said and read again, never saved over", async t => {
  const dir = await tempDir(t, "line-read-owed-"), logs: string[] = [], log = (l: string) => { logs.push(l); }, at = (f: string) => join(dir, f);
  const files: Record<string, unknown> = {
    [OWED_FILE]: { version: 1, owed: [{ key: "slack:A1:D1:1-1", line: "slack", chat: "D1", thread: "1", text: "kept", images: [{ id: "img-1" }], at: 1, left: null, agent: null }], outage: null, busy: [], done: [], lines: [] },
    [BUNDLE_FILE]: { version: 1, waiting: [{ line: "slack", route: { chatId: "D1", bot: "A1" }, agentId: "a", workspaceId: "w", questionId: "Q1", at: 1 }] },
    [ANSWERS_FILE]: { version: 1, asked: [{ id: "ctx-old", at: 1, told: null, slow: null }] },
  };
  for (const [f, v] of Object.entries(files)) await save(at(f), v);
  const back = await Promise.all(Object.keys(files).map(f => unreadable(at(f))));
  const owed = new LineOwed({ directory: dir, log, agent: async () => null } as never), told: string[] = [];
  const bundle = new DecisionBundle({ directory: dir, log, scale: 0.001, assistant: async () => "assistant-1", tell: async (_: unknown, items: readonly { questionId: string }[]) => { told.push(...items.map(i => i.questionId)); },
    row: async (_: string, id: string) => ({ id, title: "Which format?", question: "", options: [], answer: null, closed: null }) } as never);
  const answers = new AnswersBack({ directory: dir, log, tell: async () => {}, name: async () => "Acme" });
  t.after(() => { owed.stop(); bundle.stop(); answers.stop(); });
  await assert.rejects(owed.took({ key: "slack:A1:D1:2-2", line: "slack", chat: "D1", thread: "2", text: "new", images: [], at: 2 } as never), /owed\.json/);
  assert.equal(owed.holds("img-1"), true, "an image isn't let go of while what is owed isn't known");
  await assert.rejects(bundle.start(), /decision-bundle\.json/);
  await assert.rejects(answers.changed([{ id: "ctx-new", ask: "Ready?", workspaceId: "w", askedOf: "a", via: "assistant", state: "asking", answer: null, error: null, deliveredAt: null }]), /answers\.json/);
  assert.ok(logs.some(l => /decision-bundle\.json/.test(l)) && logs.every(l => !l.includes(dir)));
  answers.stop(); // its next read would add the new question
  for (const b of back) await b();
  await until(() => told.length === 1, "the decision goes on by itself");
  assert.deepEqual([await saved(at(OWED_FILE)), await saved(at(ANSWERS_FILE))], [files[OWED_FILE], files[ANSWERS_FILE]]);
});

test("a clip or a picture whose token can't be read waits, longer each time, and then arrives", async t => {
  t.mock.method(Math, "random", () => 1); // the longest wait each time, so that growing is plain
  const target = { kind: "assistant" as const }, app = appKey("xapp-invented"), waits: Record<string, number[]> = {}, went: string[] = [], logs: string[] = [], log = (l: string) => { logs.push(l); };
  let readable = false;
  const token = (name: string) => { (waits[name] ??= []).push(performance.now()); if (!readable) throw new NotRead("token", "EMFILE"); };
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const pictures = (name: string) => ({ store: { save: async (all: { name: string }[]) => all.map((p, n) => ({ id: `img-${name}-${n}`, name: p.name, mimeType: "image/png", bytes: png.length })), remove: async () => {} }, load: async () => { token(name); return png; } });
  const picture = [{ name: "plan.png", words: "an image (plan.png)", bytes: png.length, type: "image/png", sources: [{ at: "file-1" }] }];
  const voice = (name: string) => async () => { token(name); return { text: `words of the ${name}`, seconds: 2 }; };
  const lines: { start(): Promise<void>; stop(): void }[] = [];
  for (const what of ["clip", "picture"]) {
    const tg = await tempDir(t, "line-read-wait-"), sl = await tempDir(t, "line-read-wait-"), deliver = (line: string) => async (...a: unknown[]) => { went.push(`${line} ${what}`); assert.doesNotMatch(String(a[line === "Telegram" ? 1 : 0]), /didn't arrive|couldn't/i); };
    await save(join(tg, "inbound.json"), { version: 1, bot: "b", chats: [{ chatId: 7, name: "Dana", to: null, lastAt: 1, items: [{ updateId: 1, messageId: 1, at: 1, target, bot: "b", ...(what === "clip" ? { kind: "voice", text: "", state: "transcribing", fileId: "f" } : { kind: "text", text: "see this", state: "fetching", fetching: picture }) }] }], seen: [1], delivered: [], posts: [], sent: [] });
    await save(join(sl, "inbound.json"), { version: 1, app, member: FAKE_DEVELOPER, dm: "D1", last: { ts: "1.1", root: "1.1" }, lastAt: 1, prevAt: null, batches: [], items: [{ key: "k", ts: "1.1", root: "1.1", at: 1, target, app, dm: "D1", text: what === "clip" ? "" : "see this", ...(what === "clip" ? { kind: "voice", transcribing: { url: "https://files.invalid/a", size: 9 } } : { fetching: picture }) }], seen: ["k"], threads: [], delivered: [], sent: [] });
    lines.push(new TelegramInbound({ directory: tg, log, bot: async () => "b", withApi: async () => what === "clip" ? null : (token("Telegram picture"), png), targets: async () => [], transcribe: voice(`Telegram ${what}`), images: pictures(`Telegram ${what}`), deliver: deliver("Telegram"), quietMs: 1, retryMs: 20 } as never),
      new SlackInbound({ directory: sl, log, app: async () => app, member: async () => FAKE_DEVELOPER, withApi: async () => null, transcribe: voice(`Slack ${what}`), images: pictures(`Slack ${what}`), deliver: deliver("Slack"), filter: (x: string) => x, quietMs: 1, retryMs: 20 } as never));
  }
  t.after(() => { for (const l of lines) l.stop(); });
  for (const l of lines) void l.start();
  const names = ["Slack clip", "Slack picture", "Telegram clip", "Telegram picture"];
  await until(() => names.every(n => (waits[n]?.length ?? 0) >= 6), "each is tried six times", 30_000);
  for (const n of names) assert.ok(waits[n]![5]! - waits[n]![4]! >= 300, `${n}: the fifth wait is long: ${waits[n]!.map(x => Math.round(x))}`);
  assert.deepEqual(went, [], "nothing went without it");
  readable = true;
  await until(() => went.length === 4, "all four arrive", 30_000);
  assert.deepEqual([...went].sort(), names);
});
