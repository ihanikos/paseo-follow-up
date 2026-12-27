import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, open, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fakeServer, hangingHost, HUNG_TOOLS, type Registered } from "./support/hanging-host";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

type Common = { directory: string; secretsDirectory: string; mine: () => boolean };

/**
 * a-line-waits-for-the-lock. A send on a chat line builds the line's inbound side, which goes on with its saved
 * messages; connecting a line or changing it starts it and writes its files. While the previous worker still holds the
 * lock all of that is its own, so those calls are refused with nothing loaded or written, and turning the Slack switch
 * on starts the line only later. Settings still reads the status. The real worker runs here on a folder another
 * process holds.
 */
test("while the previous worker holds the lock a line answers its status, and nothing starts or changes it", { timeout: 120_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  // Only the lock matters: the CLIs, Paseo and both chat services fail at once, and nothing real is ever asked.
  const nowhere = "http://127.0.0.1:9";
  Object.assign(process.env, { PASEO_DAEMON_URL: "ws://127.0.0.1:9/ws", FOLLOW_UP_TELEGRAM_API: nowhere, FOLLOW_UP_SLACK_API: nowhere });
  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n");
  // Someone is paired on Telegram, Slack is connected, and each line has a saved inbound file.
  const saved: Record<string, string> = {
    "telegram/token": `${"1".repeat(9)}:${"a".repeat(35)}`,
    "telegram/pairing.json": JSON.stringify({ version: 1, bot: { id: 1, username: "example_bot", key: "k" }, paired: [{ userId: 2, chatId: 2, name: "Alice", at: 1 }], code: null }),
    "telegram/inbound.json": "{}",
    "slack/app-token": ["xapp", "1", "A0EXAMPLE", "1", "a".repeat(32)].join("-"),
    "slack/bot-token": ["xoxb", "1", "1", "a".repeat(24)].join("-"),
    "slack/line.json": JSON.stringify({ version: 1, team: { id: "T0EXAMPLE", name: "Example" }, user: "U0EXAMPLE" }),
    "slack/inbound.json": "{}",
  };
  for (const line of ["telegram", "slack"]) await mkdir(join(host.directory, line), { recursive: true });
  for (const [file, text] of Object.entries(saved)) await writeFile(join(host.directory, file), text);
  const holder = spawn(process.execPath, [join(import.meta.dirname, "fixtures/plugin-process.mjs"), join(host.directory, "worker.lock"), "120000"], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => { holder.kill("SIGKILL"); }); await once(holder.stdout, "data");

  // Imported only now: they read the data folder's place as they load.
  const [{ default: contribute }, { TelegramInbound }, { SlackInbound }, { TelegramPoller }, { SlackSocket }] = await Promise.all([import("../index.server"), import("../server/telegram-inbound"), import("../server/slack-inbound"), import("../server/telegram-poller"), import("../server/slack-socket")]);
  const starts = [TelegramInbound, SlackInbound, TelegramPoller, SlackSocket].map(line => t.mock.method(line.prototype as { start(): unknown }, "start", () => undefined));
  const started = () => starts.map(s => s.mock.callCount());
  const { server, handlers } = fakeServer(); const settings = server.registerSettings; const switched: (() => void)[] = [];
  // The Slack line is off by default; here its switch is on.
  server.registerSettings = definition => { const s = settings(definition); return { ...s, subscribe: ((changed: () => void) => { switched.push(changed); return () => undefined; }) as unknown as typeof s.subscribe, read: async () => { const now = await s.read(); return "enable_inbox" in (now.values as object) ? { ...now, values: { ...now.values as object, enable_slack: true } } : now; } }; };
  const stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const call = async (name: string, input: unknown) => { const h = handlers.get(name) as Registered; return h.run(await h.input.parseAsync(input), { paseo: {} }); };
  const listed = async () => ((await Promise.race([call("follow.list", {}), new Promise(r => setImmediate(() => r({})))])) as { error?: string | null }).error ?? "";
  await until(async () => /previous Follow-up worker/.test(await listed()), "the worker waits for the lock", 60_000);

  for (const [name, input] of [
    ["telegram-send", { text: "Hello", key: "one" }], ["slack-send", { text: "Hello", key: "one" }],
    ["telegram-act", { action: "connect", secret_file: "/nowhere" }], ["telegram-act", { action: "disconnect" }], ["telegram-token", { text: saved["telegram/token"] }],
    ["slack-act", { action: "connect", app_token_file: "/nowhere", bot_token_file: "/nowhere" }], ["slack-act", { action: "disconnect" }], ["slack-token", { text: null, box: "app" }],
  ] as const) await assert.rejects(call(`follow.${name}`, input), /previous Follow-up worker/, `${name} ${JSON.stringify(input)}`);
  assert.ok(switched.length, "the worker listens to its switches"); for (const changed of switched) changed(); // Slack's switch turned on
  for (const name of ["telegram", "slack"]) assert.equal((await call(`follow.${name}-status`, {}) as { connected: boolean }).connected, true, `Settings still shows ${name}'s status`);
  assert.deepEqual(started(), [0, 0, 0, 0], "no line was started and no inbound side built");
  for (const [file, text] of Object.entries(saved)) assert.equal(await readFile(join(host.directory, file), "utf8"), text, `${file} is as the previous worker left it`);

  // The previous worker goes on after that status read: someone pairs, a message is consumed, settings and the member change.
  const pairing = JSON.parse(saved["telegram/pairing.json"]) as { paired: object[] };
  const put = (file: string, value: unknown) => writeFile(join(host.directory, file), JSON.stringify(value));
  await put("telegram/pairing.json", { ...pairing, paired: [...pairing.paired, { userId: 3, chatId: 3, name: "Bob", at: 2 }], consumed: [41] });
  await put("telegram/settings.json", { version: 1, redaction: { enable_redaction: true, rules: [] }, reactions: false, questions: false });
  await put("slack/line.json", { ...JSON.parse(saved["slack/line.json"]) as object, user: "U0ANOTHER" });

  holder.kill("SIGKILL"); await once(holder, "exit");
  await until(() => started().every(n => n > 0), "both lines start and go on with their saved work once this worker has the lock", 30_000);
  // Each of these saves its whole file again.
  const file = async (name: string) => JSON.parse(await readFile(join(host.directory, name), "utf8"));
  await call("follow.telegram-act", { action: "pair" }); await call("follow.telegram-act", { action: "questions", enable_questions: true }); await call("follow.slack-act", { action: "name", name: "Example" });
  const now = await file("telegram/pairing.json"), options = await file("telegram/settings.json"), line = await file("slack/line.json");
  assert.deepEqual([now.paired.map((p: { name: string }) => p.name), now.consumed, !!now.code], [["Alice", "Bob"], [41], true], "Telegram's pairing");
  assert.deepEqual([options.redaction.enable_redaction, options.reactions, options.questions], [true, false, true], "Telegram's settings");
  assert.deepEqual([line.user, line.name], ["U0ANOTHER", "Example"], "Slack's line");
});

for (const { line, file, make } of [
  { line: "Telegram", file: "pairing.json", make: async (o: Common) => { const c = new (await import("../server/telegram")).TelegramChannel(o); return { status: () => c.status(), save: () => c.unpair() }; } },
  { line: "Slack", file: "line.json", make: async (o: Common) => { const c = new (await import("../server/slack")).SlackChannel(o); return { status: () => c.status(), save: () => c.setName("Example") }; } },
]) for (const saved of [false, true]) test(`${line}: a status read that ${saved ? "lands after a save" : "began before the lock and lands after it"} isn't kept`, async t => {
  const directory = await tempDir(t, "follow-line-lock-"), path = join(directory, file); let held = saved;
  const channel = await make({ directory, secretsDirectory: directory, mine: () => held });
  const text = (count: number) => JSON.stringify({ version: 1, dropped: { count, lastAt: 1 } });
  // A pipe holds the read open: its text is the older one, and it ends only once the lock is held (or a save is done).
  execFileSync("mkfifo", [path]); const early = channel.status(); const pipe = await open(path, "w");
  await pipe.write(text(1)); await writeFile(`${path}.new`, text(2)); await rename(`${path}.new`, path);
  held = true; if (saved) await channel.save();
  await pipe.close(); await early;
  assert.equal((await channel.status()).dropped, 2);
});
