// The Slack channel (docs/channels.md#slack): connect from secret files, the one-user rule (invariant 1110.2,
// `slack-answers-one-user`), status, disconnect. Against a local fake; every id, name and token is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gitFirstName, SlackChannel, type SlackMessage, type SlackPress } from "../server/slack";
import { slackAppNames, slackCreateLink, slackDmLink, slackManifest, slackSenderIs, BOT_SCOPES } from "../shared/slack";
import { SlackInbound } from "../server/slack-inbound";
import { SLACK_LIMITS } from "../shared/slack-setup/index.mjs";
import { dmEvent, FAKE_APP, FAKE_BOT_USER, FAKE_DEVELOPER, FAKE_TEAM, fakeSlack, pressPayload, type FakeSlack } from "./support/fake-slack";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

async function rig(t: { after(fn: () => unknown): void }, fake: FakeSlack) {
  const dir = await tempDir(t as never, "slack-chan-");
  const secrets = join(dir, "secrets"); await mkdir(join(secrets, "acme"), { recursive: true });
  const appFile = join(secrets, "acme", "SLACK_APP_TOKEN"); await writeFile(appFile, fake.appToken + "\n");
  const botFile = join(secrets, "acme", "SLACK_BOT_TOKEN"); await writeFile(botFile, fake.botToken + "\n");
  const messages: SlackMessage[] = [], presses: SlackPress[] = [], logs: string[] = [];
  const channel = new SlackChannel({ directory: join(dir, "slack"), secretsDirectory: secrets, base: fake.base, log: l => logs.push(l),
    onMessage: async m => { messages.push(m); }, onPress: async p => { presses.push(p); }, socket: { backoff: { min: 20, max: 200 }, helloMs: 2_000 } });
  t.after(() => channel.stop());
  return { dir, secrets, appFile, botFile, channel, messages, presses, logs };
}

test("slack channel: connect reads both secret files once, keeps 0600 copies, and status never carries a token", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const r = await rig(t, fake);
  r.channel.start();
  const before = await r.channel.status();
  assert.equal(before.connected, false);
  assert.equal(before.transport.state, "off");
  const s = await r.channel.connect({ app_token_file: r.appFile, bot_token_file: r.botFile, user: FAKE_DEVELOPER });
  assert.equal(s.connected, true);
  assert.deepEqual(s.team, FAKE_TEAM);
  assert.equal(s.user, FAKE_DEVELOPER);
  await until(async () => (await r.channel.status()).app !== null, "connected, with the app id");
  const after = await r.channel.status();
  assert.equal(after.app, FAKE_APP, "the app id comes from Slack's hello");
  assert.equal(after.dmLink, `slack://app?team=${FAKE_TEAM.id}&id=${FAKE_APP}&tab=messages`);
  assert.ok(!JSON.stringify(after).includes(fake.appToken) && !JSON.stringify(after).includes(fake.botToken), "no token in status");
  for (const f of ["app-token", "bot-token"]) assert.equal((await stat(join(r.dir, "slack", f))).mode & 0o777, 0o600);
  assert.ok(!(await readFile(join(r.dir, "slack", "line.json"), "utf8")).includes("xox"), "the line file holds no token");
});

// slack-link-opens-the-chat (invariant 1338): on Android the app's own link only opens Slack, so the link names the DM once it is known.
test("slack-link-opens-the-chat: the link names the DM once the member wrote, never another member's or app's, and no log has it", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const r = await rig(t, fake), directory = join(r.dir, "slack");
  const appForm = `slack://app?team=${FAKE_TEAM.id}&id=${FAKE_APP}&tab=messages`, chat = (dm: string) => `slack://channel?team=${FAKE_TEAM.id}&id=${dm}`;
  let inbound: SlackInbound | null = null, broken = false;
  const line: SlackChannel = new SlackChannel({ directory, secretsDirectory: r.secrets, base: fake.base, log: l => r.logs.push(l),
    onMessage: m => inbound!.message(m), onPaired: m => inbound!.greet(m), dm: async () => { if (broken) throw new Error("unreadable"); return await inbound?.dm() ?? null; },
    socket: { backoff: { min: 20, max: 200 }, helloMs: 2_000 } });
  const open = () => new SlackInbound({ directory, log: l => r.logs.push(l), app: () => line.appKey(), member: async () => (await line.developer())?.user ?? null,
    withApi: (fn, member) => line.withApi(fn, member), deliver: async () => undefined, filter: text => text, quietMs: 20, firstMs: 20, retryMs: 20 });
  const link = async () => (await line.status()).dmLink;
  t.after(async () => { inbound?.stop(); await line.stop(); });
  line.start();
  await line.connect({ app_token_file: r.appFile, bot_token_file: r.botFile, user: FAKE_DEVELOPER });
  await until(async () => (await line.status()).app !== null, "connected, with the app id");
  assert.equal(await link(), appForm, "the inbound part isn't built yet");
  inbound = open();
  assert.equal(await link(), appForm, "nobody wrote yet");
  const home = async () => (await line.status()).homeScreen!;
  assert.deepEqual([(await home()).script, (await home()).steps.length], [null, 1], "no half-filled script: one message first");
  assert.match((await home()).steps[0]!, /one message/);
  fake.push("events_api", dmEvent("hello", { channel: "D0ACMEDM01" }));
  await until(async () => await link() === chat("D0ACMEDM01"), "the link names the DM");
  assert.equal((await home()).script, `openUrl('${chat("D0ACMEDM01")}', 'com.Slack');`, "the one line, with their own ids");
  assert.equal((await home()).steps.length, 4);
  assert.match((await home()).steps[0]!, /^On Android/, "only where it was tried");
  await until(async () => (await inbound!.pending()).items + (await inbound!.pending()).batches === 0, "the message went on");
  inbound.stop(); inbound = open();
  assert.equal(await link(), chat("D0ACMEDM01"), "known again after a restart, with nothing new written");
  broken = true;
  assert.equal(await link(), appForm, "an unreadable state never breaks the status");
  broken = false;
  await line.setUser("U0OTHER0099");
  assert.equal(await link(), appForm, "another member: the DM before was not theirs");
  fake.push("events_api", dmEvent("hi", { user: "U0OTHER0099", channel: "D0ACMEDM02" }));
  await until(async () => await link() === chat("D0ACMEDM02"), "their own DM");
  await line.disconnect();
  assert.equal(await link(), null, "not connected: no link");
  assert.equal((await line.status()).homeScreen, null);
  assert.ok(!r.logs.some(l => /D0ACMEDM0/.test(l)), "no log line has the DM's id");
});

test("slack channel: connect refuses a file outside the secrets folder, a wrong shape, and a token Slack refuses, never echoing it", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const r = await rig(t, fake);
  const outside = join(r.dir, "loose-token"); await writeFile(outside, fake.appToken);
  await assert.rejects(r.channel.connect({ app_token_file: outside, bot_token_file: r.botFile }), /request_secrets/);
  await assert.rejects(r.channel.connect({ app_token_file: r.botFile, bot_token_file: r.botFile }), /app-level token/);
  const wrong = join(r.secrets, "acme", "WRONG"); await writeFile(wrong, `xoxb-9999999999-${"z".repeat(24)}`);
  await assert.rejects(r.channel.connect({ app_token_file: r.appFile, bot_token_file: wrong }), (e: Error) => /invalid_auth/.test(e.message) && !e.message.includes("zzzz"));
  await assert.rejects(r.channel.connect({ app_token_file: r.appFile, bot_token_file: r.botFile, user: "dana" }), /member id/);
  assert.equal((await r.channel.status()).connected, false);
});

// slack-answers-one-user: exactly one member in one workspace, in a DM. Everything else: no processing, no reply, a count.
test("slack-answers-one-user: only the configured member's DM in the bot's workspace goes on; the rest is counted with no reply", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const r = await rig(t, fake);
  r.channel.start();
  await r.channel.connect({ app_token_file: r.appFile, bot_token_file: r.botFile, user: FAKE_DEVELOPER });
  await until(async () => (await r.channel.status()).transport.state === "connected");
  const strangers = [
    dmEvent("from a coworker", { user: "U0OTHER0099" }),
    dmEvent("same id, other workspace", { team: "T0ELSEWHERE" }),
    dmEvent("in a channel", { channel_type: "channel", channel: "C0ACMEGEN1" }),
    dmEvent("in a group DM", { channel_type: "mpim", channel: "G0ACMEMP01" }),
    dmEvent("a bot", { user: "U0SOMEBOT1", bot_id: "B0OTHER001" }),
    dmEvent("an edit", { subtype: "message_changed" }),
  ];
  for (const e of strangers) fake.push("events_api", e);
  fake.push("interactive", pressPayload("qa:x:a", { user: "U0OTHER0099" }));
  fake.push("events_api", dmEvent("echo of the app", { user: FAKE_BOT_USER }));
  fake.push("events_api", dmEvent("hello from the developer"));
  fake.push("interactive", pressPayload("qa:x:b"));
  await until(() => r.messages.length === 1 && r.presses.length === 1, "the developer's message and press");
  await until(async () => (await r.channel.status()).dropped === strangers.length + 1, "every stranger counted");
  assert.equal(r.messages[0].text, "hello from the developer");
  assert.equal(r.presses[0].value, "qa:x:b");
  assert.equal(fake.posts().length, 0, "nobody is answered by the channel itself");
});

test("slack-answers-one-user: with no member set, nothing goes on, not even from the workspace", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const r = await rig(t, fake);
  r.channel.start();
  await r.channel.connect({ app_token_file: r.appFile, bot_token_file: r.botFile });
  await until(async () => (await r.channel.status()).transport.state === "connected");
  fake.push("events_api", dmEvent("before a member is set"));
  await until(async () => (await r.channel.status()).dropped === 1);
  assert.equal(r.messages.length, 0);
  await r.channel.setUser(FAKE_DEVELOPER);
  fake.push("events_api", dmEvent("after"));
  await until(() => r.messages.length === 1);
});

test("slack-answers-one-user: the rule itself, over every sender shape", () => {
  const line = { user: FAKE_DEVELOPER, team: FAKE_TEAM.id };
  const users = [FAKE_DEVELOPER, "U0OTHER0099", null, undefined, ""];
  const teams = [FAKE_TEAM.id, "T0ELSEWHERE", null, undefined];
  for (const user of users) for (const team of teams) for (const im of [true, false]) for (const bot of [true, false]) {
    const want = user === FAKE_DEVELOPER && team === FAKE_TEAM.id && im && !bot ? "developer" : "other";
    assert.equal(slackSenderIs({ user, team, im, bot }, line), want, JSON.stringify({ user, team, im, bot }));
    assert.equal(slackSenderIs({ user, team, im, bot }, { user: null, team: FAKE_TEAM.id }), "other", "no member set: nobody");
  }
});

test("slack channel: disconnect deletes the copies and closes the socket", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const r = await rig(t, fake);
  r.channel.start();
  await r.channel.connect({ app_token_file: r.appFile, bot_token_file: r.botFile, user: FAKE_DEVELOPER });
  await until(async () => (await r.channel.status()).transport.state === "connected");
  const s = await r.channel.disconnect();
  assert.equal(s.connected, false);
  await until(() => fake.open() === 0, "the socket closed");
  await assert.rejects(stat(join(r.dir, "slack", "app-token")));
  await assert.rejects(stat(join(r.dir, "slack", "bot-token")));
});

/** The manifest Slack's page would read out of the link. */
const inLink = (link: string) => { const u = new URL(link); assert.equal(u.origin + u.pathname, "https://api.slack.com/apps"); assert.deepEqual([...u.searchParams.keys()], ["new_app", "manifest_json"]); assert.equal(u.hash, ""); return JSON.parse(u.searchParams.get("manifest_json")!); };

test("slack create link: whatever the name holds, the manifest parses back exactly, within Slack's limits", () => {
  const long = "Wilhelmina ".repeat(20);
  for (const [owner, app, bot = app] of [
    ["alice", "Follow-up (alice)"], ["", "Follow-up"], [null, "Follow-up"], ["  \n ", "Follow-up"], [" alice \n smith ", "Follow-up (alice smith)"],
    [`"Al" & O'Neil #1 + <b> 50% (x) \\ /?=`, "Follow-up (Al ONeil 1 b 50 x)"], ["al · ice", "Follow-up (al ice)"],
    ["נועה", "Follow-up"], ["Žofie 山田", "Follow-up (Zofie)"], ["al\ud83dice", "Follow-up (alice)"], ["🦊".repeat(60), "Follow-up"],
    [long, "Follow-up (Wilhelmina Wilhelmina W)", `Follow-up (${"Wilhelmina ".repeat(6)}Wi)`],
  ] as [string | null, string, string?][]) {
    const m = inLink(slackCreateLink(owner));
    assert.deepEqual(m, JSON.parse(slackManifest(owner)), "the link and the manifest to paste are the same app");
    assert.deepEqual([m.display_information.name, m.features.bot_user.display_name], [app, bot], String(owner));
    assert.deepEqual(slackAppNames(owner), { app, bot });
    assert.ok(app.length <= SLACK_LIMITS.appName && bot.length <= SLACK_LIMITS.botDisplayName, `${app.length}, ${bot.length}`);
    assert.match(bot, /^[A-Za-z0-9 ._()-]+$/, "Slack refuses the manifest for a name it can't make a username of (\u00b7, 2026-12-28)");
    assert.doesNotMatch(slackCreateLink(owner), /[\s"'()<>#+]/, "safe to paste into Markdown");
  }
});

test("slack setup: the name is suggested, kept once set (empty too), and survives connect and disconnect", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const r = await rig(t, fake);
  assert.equal((await r.channel.status()).setup!.name, "", "nothing to suggest");
  let asked = 0;
  const open = () => new SlackChannel({ directory: join(r.dir, "slack"), secretsDirectory: r.secrets, base: fake.base, suggestName: async () => { asked++; return "alice"; } });
  const line = open();
  const first = (await line.status()).setup!; await line.status();
  assert.deepEqual([first.name, asked], ["alice", 1], "suggested, and asked for once");
  assert.equal(inLink(first.link).display_information.name, "Follow-up (alice)");
  assert.deepEqual([first.note, first.ask], [null, null], "nothing to say about a name Slack takes");
  const hebrew = (await line.setName("נועה")).setup!;
  assert.match(hebrew.note!, /called just Follow-up/); assert.match(hebrew.ask!.why, /"Follow-up" look the same/);
  const none = (await line.setName("")).setup!;
  assert.equal(none.note, null); assert.ok(none.ask, "no name: asked before the app is made");
  const set = (await line.setName(" bob ")).setup!;
  assert.deepEqual([set.name, set.link, set.manifest], ["bob", slackCreateLink("bob"), slackManifest("bob")]);
  const s = await line.connect({ app_token_file: r.appFile, bot_token_file: r.botFile });
  assert.equal(s.setup, null, "connected: no setup");
  assert.equal((await line.disconnect()).setup!.name, "bob");
  await line.setName("");
  const again = open();
  assert.deepEqual([(await again.status()).setup!.name, asked], ["", 1], "an emptied name stays empty, with nothing asked");
});

test("slack setup: the suggested name is the first word of git's global user.name, or nothing", async t => {
  const dir = await tempDir(t, "slack-git-"), file = join(dir, "gitconfig"), was = process.env.GIT_CONFIG_GLOBAL;
  t.after(() => { if (was === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = was; });
  process.env.GIT_CONFIG_GLOBAL = file;
  await writeFile(file, "[user]\n\tname = Alice Acme\n");
  assert.equal(await gitFirstName(), "Alice");
  await writeFile(file, "");
  assert.equal(await gitFirstName(), null);
});

test("slack manifest: generic, Socket Mode, the minimum scopes and no names", () => {
  const m = JSON.parse(slackManifest());
  assert.equal(m.settings.socket_mode_enabled, true);
  assert.equal(m.settings.interactivity.is_enabled, true);
  assert.deepEqual(m.oauth_config.scopes.bot, [...BOT_SCOPES]);
  assert.deepEqual([...BOT_SCOPES], ["chat:write", "im:history", "files:read"], "answers, the DMs, the developer's clips: nothing more");
  assert.deepEqual(m.settings.event_subscriptions.bot_events, ["message.im"]);
  // The DM works only with the Messages tab on (and writable) and the message.im event subscribed.
  assert.equal(m.features.app_home.messages_tab_enabled, true);
  assert.equal(m.features.app_home.messages_tab_read_only_enabled, false);
  assert.ok(!("redirect_urls" in m.oauth_config) && !("request_url" in m.settings.event_subscriptions), "no public URL anywhere");
  assert.equal(slackDmLink(null, FAKE_APP), null);
  assert.equal(slackDmLink(FAKE_TEAM.id, "not-an-app"), null);
  for (const dm of [null, undefined, "", "C0ACMEGEN1", "D0ACMEDM01&x=1"]) assert.equal(slackDmLink(FAKE_TEAM.id, FAKE_APP, dm), `slack://app?team=${FAKE_TEAM.id}&id=${FAKE_APP}&tab=messages`, `not a DM: ${dm}`);
  assert.equal(slackDmLink(null, FAKE_APP, "D0ACMEDM01"), null, "no workspace, no link");
});

test("slack api: Slack's answer is a typed result: the body when ok, else the refusal's code, never a raw field read", async () => {
  const { slackReply } = await import("../server/slack-api");
  assert.deepEqual(slackReply<{ ok: true; url: string }>({ ok: true, url: "wss://example.invalid/x" }), { body: { ok: true, url: "wss://example.invalid/x" } });
  assert.deepEqual(slackReply({ ok: false, error: "ratelimited" }), { refused: "ratelimited" });
  assert.deepEqual(slackReply({ ok: false }), { refused: null }, "no code: the HTTP status text names it");
  assert.deepEqual(slackReply({ ok: false, error: 42 }), { refused: null }, "a code that isn't text is no code");
  assert.deepEqual(slackReply(null), { refused: null }, "an answer that wasn't JSON");
  assert.deepEqual(slackReply("<html>"), { refused: null });
});

test("slack channel: Disconnect while the tokens are being checked stays disconnected, for a first line and a working one", async t => {
  for (const working of [false, true]) {
    const fake = await fakeSlack(); t.after(() => fake.close());
    const r = await rig(t, fake), both = { app_token_file: r.appFile, bot_token_file: r.botFile, user: FAKE_DEVELOPER };
    r.channel.start();
    if (working) { await r.channel.connect(both); await until(async () => (await r.channel.status()).transport.state === "connected"); }
    const asked = fake.calls.filter(c => c.method === "auth.test").length, answer = fake.hold("auth.test");
    const checked = r.channel.connect(both).then(() => "connected", (e: Error) => e.message);
    await until(() => fake.calls.filter(c => c.method === "auth.test").length > asked, "Slack was asked");
    await r.channel.disconnect();
    answer();
    assert.match(await checked, /wasn't saved: Slack was disconnected/);
    assert.equal((await r.channel.status()).connected, false);
    for (const f of ["app-token", "bot-token"]) await assert.rejects(stat(join(r.dir, "slack", f)), `${f} (working: ${working})`);
    await until(() => fake.open() === 0, "no socket");
    assert.equal((await r.channel.connect(both)).connected, true, "connecting again works");
  }
});
