// a-line-is-set-up-on-the-assistants-host: with two hosts, Telegram and Slack are connected where the Assistant runs. The
// real worker (index.server.ts) on a host that isn't the Assistant's, against the local fake Telegram and Slack. Every
// name, id and token is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fakeServer, hangingHost, HUNG_TOOLS, type Registered } from "./support/hanging-host";
import { fakeSlack } from "./support/fake-slack";
import { fakeTelegram } from "./support/fake-telegram";
import type { SlackStatus, TelegramPaste, TelegramStatus } from "../shared/channel";

const hosts = [{ id: "srv-dev", label: "dev-box" }, { id: "srv-lap", label: "laptop" }];
const REFUSED = /The Assistant runs on dev-box\..*Nothing was read or saved here/;

test("a worker that isn't the Assistant's host takes no new line, from the box or an agent's file, and keeps the one it has", { timeout: 60_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n");
  const RENEWED = "4242:the-same-bot-after-revoke-invented-abc";
  const tg = await fakeTelegram({ alsoTokens: [RENEWED] }), sl = await fakeSlack(); t.after(() => tg.close()); t.after(() => sl.close());
  Object.assign(process.env, { FOLLOW_UP_TELEGRAM_API: tg.base, FOLLOW_UP_SLACK_API: sl.base });
  const page = { hasMore: false, nextCursor: null };
  class DaemonClient {
    connectionState = { status: "connected" }; async connect() {} async close() {}
    getLastServerInfoMessage() { return { version: "0.22.4", features: {} }; }
    async fetchWorkspaces() { return { entries: [], pageInfo: page }; }
    async fetchAgents() { return { entries: [], pageInfo: page }; }
    async listProjects() { return { projects: [] }; }
  }
  const g = globalThis as { require?: NodeJS.Require }; const load = g.require!;
  g.require = Object.assign((id: string) => id === "@getpaseo/client/internal/daemon-client" ? { DaemonClient } : load(id), load); t.after(() => { g.require = load; });
  const said: string[] = [];
  for (const level of ["log", "warn", "error"] as const) { const was = console[level]; console[level] = (...a: unknown[]) => { said.push(a.map(String).join(" ")); }; t.after(() => { console[level] = was; }); }

  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer();
  // The Slack line's switch is on, on this host.
  server.registerSettings = (definition: { schema: { parse(v: unknown): unknown } }) => {
    const values = { ...definition.schema.parse({}) as object, enable_slack: true };
    return { read: async () => ({ status: "ready" as const, revision: "1", values }), subscribe: () => () => undefined };
  };
  const stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const call = async <T>(name: string, input: unknown) => { const rpc = handlers.get(name) as Registered; return await rpc.run(await rpc.input.parseAsync(input), { paseo: {} }) as T; };
  const runsOn = (assistantHost: string) => call("follow.set-fleet", { assistantHost, assistantLabel: hosts.find(h => h.id === assistantHost)!.label, here: "srv-lap", hosts, at: Date.now() });
  const secrets = join(host.directory, "..", "..", "secrets", "s1"); await mkdir(secrets, { recursive: true });
  const file = async (name: string, value: string) => { await writeFile(join(secrets, name), value, { mode: 0o600 }); return join(secrets, name); };
  const files = { bot: await file("TELEGRAM_BOT_TOKEN", tg.token), app_token_file: await file("SLACK_APP_TOKEN", sl.appToken), bot_token_file: await file("SLACK_BOT_TOKEN", sl.botToken) };
  /** Nothing Follow-up keeps on this host, and nothing it wrote to the log, has a token in it. */
  const clean = async (what: string) => {
    for (const f of await readdir(host.directory, { recursive: true, withFileTypes: true })) if (f.isFile()) {
      const text = await readFile(join(f.parentPath, f.name), "utf8").catch(() => "");
      for (const token of [tg.token, RENEWED, sl.appToken, sl.botToken]) assert.ok(!text.includes(token), `${what}: ${f.name}`);
    }
    for (const token of [tg.token, RENEWED, sl.appToken, sl.botToken]) assert.ok(!said.join("\n").includes(token), `${what}: the log`);
  };

  await runsOn("srv-dev");
  await assert.rejects(call("follow.telegram-token", { text: tg.token }), REFUSED);
  await assert.rejects(call("follow.telegram-act", { action: "connect", secret_file: files.bot }), REFUSED);
  await assert.rejects(call("follow.slack-token", { text: sl.appToken, box: "app" }), REFUSED);
  await assert.rejects(call("follow.slack-act", { action: "connect", app_token_file: files.app_token_file, bot_token_file: files.bot_token_file }), REFUSED);
  assert.deepEqual([tg.calls.length, sl.calls.length], [0, 0], "and no token left this host");
  await clean("refused");

  // A line set up before the Assistant's host was chosen keeps working: a new token for it, its people, its Disconnect.
  await runsOn("srv-lap");
  assert.equal((await call<{ paste: TelegramPaste }>("follow.telegram-token", { text: tg.token })).paste.ok, true);
  await call("follow.slack-act", { action: "connect", app_token_file: files.app_token_file, bot_token_file: files.bot_token_file });
  await runsOn("srv-dev");
  assert.deepEqual([(await call<TelegramStatus>("follow.telegram-status", {})).connected, (await call<SlackStatus>("follow.slack-status", {})).connected], [true, true], "neither is disconnected");
  assert.equal((await call<{ paste: TelegramPaste }>("follow.telegram-token", { text: RENEWED })).paste.ok, true, "a renewed token goes where the line is");
  assert.equal((await call<TelegramStatus>("follow.telegram-act", { action: "disconnect" })).connected, false);
  assert.equal((await call<SlackStatus>("follow.slack-act", { action: "disconnect" })).connected, false);
  await assert.rejects(call("follow.telegram-token", { text: tg.token }), REFUSED, "gone from here: the next one goes to the Assistant's host");
  await clean("disconnected");
});

test("what a line says while the Assistant is on another host: where to connect it", async () => {
  const { Overseer } = await import("../server/overseer");
  let host: string | null = "dev-box";
  const overseer = new Overseer({ directory: "/nowhere", enabled: async () => true, fleet: { elsewhere: () => host } } as never);
  assert.equal(await overseer.away("telegram"), "Your Assistant runs on dev-box now. Connect this bot there, in Follow-up's settings under Connections.");
  assert.equal(await overseer.away("slack"), "Your Assistant runs on dev-box now. Connect Slack there, in Follow-up's settings under Connections.");
  assert.equal(await overseer.away(), "The Assistant runs on dev-box. Ask it there.");
  host = null;
  assert.equal(await overseer.away("telegram"), null);
});
