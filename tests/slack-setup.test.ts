// Slack's setup in Settings (docs/channels.md#slack): one token at a time through a masked box, then a one-time code in
// a DM names the member. Against the local fake; every id, name and token is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CODE_TRIES, CODE_TTL_MS, codeIn, SlackChannel, type SlackMessage } from "../server/slack";
import { slackApi } from "../server/slack-api";
import { SlackInbound } from "../server/slack-inbound";
import { slackText } from "../server/slack-text";
import { slackAppMade } from "../shared/slack-steps";
import { slackPasteSchema, slackStatusSchema } from "../shared/channel";
import { dmEvent, FAKE_APP, FAKE_BOT_USER, FAKE_DEVELOPER, FAKE_TEAM, fakeSlack, type FakeSlack } from "./support/fake-slack";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";
import { inTurn } from "../client/in-turn";

type T = { after(fn: () => unknown): void };
const OTHER = "U0OTHER0099";

async function rig(t: T, given?: FakeSlack) {
  const fake = given ?? await fakeSlack(); t.after(() => fake.close());
  const dir = join(await tempDir(t as never, "slack-setup-"), "slack");
  const messages: SlackMessage[] = [], paired: { dm: string; user: string }[] = [], logs: string[] = [];
  const clock = { ahead: 0 };
  const make = () => new SlackChannel({ directory: dir, secretsDirectory: dir, base: fake.base, log: l => logs.push(l), now: () => Date.now() + clock.ahead,
    onMessage: async m => { messages.push(m); }, onPaired: async m => { paired.push(m); }, socket: { backoff: { min: 20, max: 200 }, helloMs: 2_000 } });
  const channel = make();
  channel.start();
  t.after(() => channel.stop());
  const files = async () => (await Promise.all((await readdir(dir).catch(() => [] as string[])).map(async f => [f, await readFile(join(dir, f), "utf8")] as const)));
  /** Both tokens in, the line up, the code showing. */
  const connect = async () => {
    await channel.paste(fake.appToken, "app"); await channel.paste(fake.botToken, "bot");
    await until(async () => (await channel.status()).transport.state === "connected", "connected");
    return (await channel.status()).code!.code!;
  };
  const dropped = async () => (await channel.status()).dropped;
  /** Sends one DM event that isn't the member's, and waits until it was counted. */
  const stranger = async (event: Record<string, unknown>) => { const was = await dropped(); fake.push("events_api", event); await until(async () => await dropped() === was + 1, "counted"); };
  return { fake, dir, channel, make, messages, paired, logs, clock, files, connect, stranger };
}
const wrongFor = (code: string, i = 0) => { const c = "ABCDEFGH"[i]!.repeat(6); return c === code ? "ZZZZZZ" : c; };

test("slack setup, start to end: two pastes connect by themselves, the code in a DM names the member, and the app says hello once", async t => {
  const r = await rig(t);
  const inbound = new SlackInbound({ directory: r.dir, app: () => r.channel.appKey(), withApi: ((fn: never, member: never) => r.channel.withApi(fn, member)), deliver: async () => {}, member: async () => (await r.channel.developer())?.user ?? null } as never);
  t.after(() => inbound.stop());
  const first = await r.channel.status();
  assert.deepEqual([first.connected, first.tokens.app, first.tokens.bot, first.code], [false, "empty", "empty", null]);
  assert.equal(first.tokens.pages.appLevelTokens, "https://api.slack.com/apps", "no app id yet: the list of apps");

  const app = await r.channel.paste(`  ${r.fake.appToken}\n`, "app");
  assert.deepEqual(app, { box: "app", moved: false, ok: true, retry: false, problem: null, fix: null, other: null });
  const half = await r.channel.status();
  assert.deepEqual([half.connected, half.tokens.app, half.tokens.bot], [false, "checked", "empty"]);
  assert.equal(half.tokens.pages.install, `https://api.slack.com/apps/${FAKE_APP}/install-on-team`, "the app token names its app: the links go to its own pages");
  assert.deepEqual((await r.files()).filter(([f]) => f.endsWith("token")), [], "half a pair is on no disk");

  assert.equal((await r.channel.paste(r.fake.botToken, "bot")).ok, true);
  await until(async () => (await r.channel.status()).transport.state === "connected", "connected by itself");
  const up = await r.channel.status();
  assert.deepEqual([up.connected, up.team, up.user, up.code!.state, up.code!.left], [true, FAKE_TEAM, null, "open", null]);
  assert.equal(up.dmUrl, `https://slack.com/app_redirect?app=${FAKE_APP}&team=${FAKE_TEAM.id}`);
  for (const f of ["app-token", "bot-token"]) assert.equal((await stat(join(r.dir, f))).mode & 0o777, 0o600);

  const code = up.code!.code!;
  r.fake.push("events_api", dmEvent(`${code.slice(0, 3)} ${code.slice(3).toLowerCase()}`));
  await until(() => r.paired.length === 1, "paired");
  await inbound.greet({ ts: "1700000000.000100", ...r.paired[0]! });
  const done = await r.channel.status();
  assert.deepEqual([done.user, done.code], [FAKE_DEVELOPER, null]);
  assert.deepEqual(r.fake.posts().map(p => [p.body.channel, p.body.text, p.body.thread_ts]), [["D0ACMEDM01", slackText.hello, undefined]]);
  r.fake.push("events_api", dmEvent("what needs me today?"));
  await until(() => r.messages.length === 1, "their next message goes on");
  assert.equal(r.messages[0]!.text, "what needs me today?", "and the code itself never did");
});

test("slack setup: someone who made the app before starts at step 2: either working token ticks step 1, a refused one doesn't", async t => {
  for (const box of ["app", "bot"] as const) {
    const r = await rig(t);
    const made = async () => slackAppMade((await r.channel.status()).tokens);
    assert.equal(await made(), false);
    await r.channel.paste(`xoxb-1111111111-2222222222-${"z".repeat(24)}`, "bot");
    assert.equal(await made(), false, "Slack refused it: no proof of an app");
    assert.equal((await r.channel.paste(box === "app" ? r.fake.appToken : r.fake.botToken, box)).ok, true);
    assert.equal(await made(), true);
    assert.equal((await r.channel.status()).connected, false, "and the other box is still asked for");
  }
});

test("slack setup: a token in the wrong box goes to the right one", async t => {
  const r = await rig(t);
  const a = await r.channel.paste(r.fake.botToken, "app"), b = await r.channel.paste(r.fake.appToken, "bot");
  assert.deepEqual([a.ok, a.moved, a.box, b.ok, b.moved, b.box], [true, true, "bot", true, true, "app"]);
  assert.equal((await r.channel.status()).connected, true);
});

test("slack setup: what is wrong with a token is said in plain words, never with the token, and keeps nothing", async t => {
  const r = await rig(t);
  const secret = "q7".repeat(12);
  const say = async (text: string, box: "app" | "bot") => {
    const said = await r.channel.paste(text, box);
    assert.equal(said.ok, false);
    assert.ok(said.problem && said.fix, "a problem and its fix");
    assert.ok(!JSON.stringify(said).includes(secret), "never what was pasted");
    slackPasteSchema.parse(said);
    return said;
  };
  assert.match((await say(`xoxp-1111-${secret}`, "bot")).problem!, /user token/);
  assert.match((await say(`xoxe.xoxp-1-${secret}`, "app")).problem!, /configuration token/);
  assert.match((await say(`hello ${secret}`, "app")).problem!, /isn't a Slack token/);
  assert.equal(r.fake.calls.length, 0, "none of those was sent to Slack");
  assert.match((await say(`xoxb-1111111111-2222222222-${secret}`, "bot")).problem!, /doesn't know/);
  for (const [method, token, box] of [["auth.test", r.fake.botToken, "bot"], ["apps.connections.open", r.fake.appToken, "app"]] as const) {
    r.fake.fail(method, { error: "token_revoked" });
    assert.match((await say(token, box)).problem!, /no longer works/);
    r.fake.fail(method, { error: `odd_${secret}` });
    assert.match((await say(token, box)).problem!, /refused/, "a code nobody knows isn't repeated");
    r.fake.fail(method, { status: 503 });
    assert.equal((await say(token, box)).retry, true, "Slack down: the same token can be tried again");
  }
  r.fake.scopes.splice(0, 1);
  assert.match((await say(r.fake.botToken, "bot")).problem!, /missing a permission/);
  const s = await r.channel.status();
  assert.deepEqual([s.connected, s.tokens.app, s.tokens.bot], [false, "empty", "empty"]);
  assert.deepEqual((await r.files()).filter(([f]) => f.endsWith("token")), []);
});

test("slack setup: Slack out of reach is said as that, and the token can be tried again", async t => {
  const fake = await fakeSlack(), r = await rig(t, fake);
  await fake.close();
  fake.close = async () => {};
  const said = await r.channel.paste(fake.appToken, "app");
  assert.deepEqual([said.ok, said.retry], [false, true]);
  assert.match(said.problem!, /reach Slack/);
});

test("slack setup: a token pasted over a working one changes nothing until Slack accepts it and its pair is whole", async t => {
  const r = await rig(t);
  const code = await r.connect();
  r.fake.push("events_api", dmEvent(code));
  await until(async () => (await r.channel.status()).user === FAKE_DEVELOPER, "the member");
  const kept = async () => (await r.files()).filter(([f]) => f.endsWith("token"));
  const before = await kept(), sockets = r.fake.sockets.length;
  await r.channel.paste(`xoxb-1111111111-2222222222-${"z".repeat(24)}`, "bot"); // refused
  r.fake.fail("apps.connections.open", { error: "invalid_auth" });
  await r.channel.paste(r.fake.appToken.replace(/f+$/, "e".repeat(40)), "app"); // refused
  assert.deepEqual(await kept(), before);
  assert.deepEqual([r.fake.sockets.length, r.fake.open()], [sockets, 1], "the working connection never moved");
  const s = await r.channel.status();
  assert.deepEqual([s.connected, s.tokens.app, s.tokens.bot, s.user], [true, "kept", "kept", FAKE_DEVELOPER]);
  // The same app's token, accepted: kept at once, and the member stays.
  assert.equal((await r.channel.paste(r.fake.botToken, "bot")).ok, true);
  await until(async () => (await r.channel.status()).transport.state === "connected", "back up");
  const after = await r.channel.status();
  assert.deepEqual([after.user, after.code, after.tokens.bot], [FAKE_DEVELOPER, null, "kept"]);
});

test("slack setup: a token of another app waits for its own pair while the working line runs on", async t => {
  const r = await rig(t);
  await r.connect();
  const before = await r.files(), sockets = r.fake.sockets.length;
  const other = `xapp-1-A0ELSEW001-2222222222-${"c".repeat(40)}`;
  r.fake.accept(other);
  assert.equal((await r.channel.paste(other, "app")).ok, true);
  const s = await r.channel.status();
  assert.deepEqual([s.connected, s.transport.state, s.tokens.app, s.tokens.bot], [true, "connected", "checked", "empty"], "it asks for the other app's bot token");
  assert.deepEqual((await r.files()).filter(([f]) => f.endsWith("token")), before.filter(([f]) => f.endsWith("token")));
  assert.equal(r.fake.sockets.length, sockets);
  assert.equal(await r.channel.appToken(), r.fake.appToken);
});

/** A second app in the same workspace: both its tokens work. */
const OTHER_APP = { app: `xapp-1-A0ELSEW001-2222222222-${"c".repeat(40)}`, bot: `xoxb-1111111111-3333333333-${"k".repeat(24)}` };
const twoApps = async (t: T) => {
  const r = await rig(t);
  r.fake.push("events_api", dmEvent(await r.connect()));
  await until(async () => (await r.channel.status()).user === FAKE_DEVELOPER, "the member");
  r.fake.accept(OTHER_APP.app); r.fake.acceptBot(OTHER_APP.bot, "U0ELSEB0T1");
  const pair = async () => [await r.channel.appToken(), await r.channel.botToken()];
  const boxes = async () => { const s = await r.channel.status(); return [s.tokens.app, s.tokens.bot]; };
  return { ...r, pair, boxes, mine: [r.fake.appToken, r.fake.botToken], theirs: [OTHER_APP.app, OTHER_APP.bot] };
};

test("slack setup: over a working line, one of its own tokens never pairs with a waiting one of another app, and it says so", async t => {
  const r = await twoApps(t);
  assert.equal((await r.channel.paste(OTHER_APP.bot, "bot")).other, null, "alone it only waits");
  const app = slackPasteSchema.parse(await r.channel.paste(r.fake.appToken, "app"));
  assert.equal(app.ok, true);
  assert.match(app.other!.problem, /Bot token is from another app/);
  assert.deepEqual([await r.pair(), await r.boxes()], [r.mine, ["kept", "kept"]]);
  await r.channel.paste(OTHER_APP.app, "app");
  const bot = await r.channel.paste(r.fake.botToken, "bot");
  assert.match(bot.other!.problem, /App-level token is from another app/);
  assert.deepEqual([await r.pair(), await r.boxes()], [r.mine, ["kept", "kept"]]);
  assert.equal((await r.channel.status()).user, FAKE_DEVELOPER);
  // Both of the other app's: that is a change of app, whichever comes first.
  await r.channel.paste(OTHER_APP.bot, "bot");
  assert.equal((await r.channel.paste(OTHER_APP.app, "app")).other, null);
  assert.deepEqual(await r.pair(), r.theirs);
});

test("slack setup: a kept token that no longer works never locks out a new pair", async t => {
  // The app's own bot token refused: a reinstall may bring another bot. In either order, and with the app token pasted first by itself.
  for (const order of [["bot", "app"], ["app", "bot", "app"]] as const) {
    const r = await twoApps(t);
    r.fake.fail("auth.test", { error: "token_revoked" });
    await assert.rejects(r.channel.withApi(api => api.authTest()));
    for (const box of order) {
      const said = await r.channel.paste(box === "app" ? r.fake.appToken : OTHER_APP.bot, box);
      assert.deepEqual([said.ok, said.other], [true, null]);
      if (order.length === 3 && box === "app" && await r.channel.botToken() === r.fake.botToken) assert.equal((await r.boxes())[1], "refused", "a new app token doesn't mend the bot token");
    }
    assert.deepEqual(await r.pair(), [r.fake.appToken, OTHER_APP.bot]);
  }
  // The app token refused: its bot still works, and a new app token goes in.
  const a = await twoApps(t);
  a.fake.fail("apps.connections.open", { error: "invalid_auth" });
  a.fake.disconnect();
  await until(async () => (await a.channel.status()).transport.state === "unauthorized", "the app token refused");
  await a.channel.paste(OTHER_APP.app, "app");
  assert.equal((await a.channel.paste(a.fake.botToken, "bot")).other, null);
  assert.deepEqual(await a.pair(), [OTHER_APP.app, a.fake.botToken]);
  // The kept pair is of two apps (nothing gets delivered): the right bot token goes in beside the line's own app token.
  const u = await twoApps(t);
  u.fake.fail("chat.postMessage", { error: "channel_not_found" });
  await assert.rejects(u.channel.withApi(api => api.postMessage({ channel: "D0ACMEDM01", text: "hi" }), FAKE_DEVELOPER));
  await u.channel.paste(OTHER_APP.bot, "bot");
  assert.equal((await u.channel.paste(u.fake.appToken, "app")).other, null);
  assert.deepEqual(await u.pair(), [u.fake.appToken, OTHER_APP.bot]);
});

test("slack setup: Change drops a token that waits for its pair, and only that", async t => {
  const fresh = await rig(t);
  fresh.fake.accept(OTHER_APP.app);
  await fresh.channel.paste(OTHER_APP.app, "app");
  await fresh.channel.forget("app");
  assert.deepEqual([(await fresh.channel.status()).tokens.app, slackAppMade((await fresh.channel.status()).tokens)], ["empty", false]);
  await fresh.channel.paste(fresh.fake.botToken, "bot");
  assert.equal((await fresh.channel.status()).connected, false, "the dropped one never pairs");
  await fresh.channel.paste(fresh.fake.appToken, "app");
  assert.equal(await fresh.channel.appToken(), fresh.fake.appToken);

  const r = await twoApps(t), sockets = r.fake.sockets.length;
  for (const [box, token] of [["app", OTHER_APP.app], ["bot", OTHER_APP.bot]] as const) {
    await r.channel.paste(token, box);
    assert.deepEqual(await r.boxes(), box === "app" ? ["checked", "empty"] : ["empty", "checked"]);
    await r.channel.forget(box);
    assert.deepEqual([await r.boxes(), await r.pair()], [["kept", "kept"], r.mine]);
    await r.channel.forget(box); // nothing waits: nothing changes
  }
  assert.deepEqual([r.fake.sockets.length, r.fake.open(), (await r.channel.status()).connected], [sockets, 1, true], "the working line never moved");
});

test("slack setup: a line saved without an app id knows its own app's new token", async t => {
  const r = await twoApps(t);
  await r.channel.stop();
  const file = join(r.dir, "line.json");
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), app: null }));
  const again = r.make(); // not started: Slack never says hello to it
  assert.deepEqual((await again.status()).tokens.app, "kept");
  const renewed = `xapp-1-${FAKE_APP}-4444444444-${"d".repeat(40)}`;
  r.fake.accept(renewed);
  assert.equal((await again.paste(renewed, "app")).ok, true);
  const s = await again.status();
  assert.deepEqual([s.tokens.app, s.tokens.bot, s.app, s.user], ["kept", "kept", FAKE_APP, FAKE_DEVELOPER]);
  assert.deepEqual([await again.appToken(), await again.botToken()], [renewed, r.fake.botToken]);
});

test("slack setup: a paste into the second box right after the first loses neither check, and they go one after the other", async () => {
  const ran: string[] = [];
  let free = () => {}, busy = 0;
  const turns = inTurn<"app" | "bot">(async box => {
    assert.equal(++busy, 1, "never two at once");
    ran.push(box);
    if (box === "app") await new Promise<void>(resolve => { free = resolve; });
    busy--;
  }, 15);
  turns.later("app", true); turns.later("app", true); turns.later("bot", true);
  await until(() => ran.length === 1, "the first check");
  turns.now("bot"); // Enter while its check waits its turn
  free();
  await until(() => ran.includes("bot"), "the second box's check");
  assert.equal(ran[0], "app");
  const count = ran.length;
  turns.later("app", true); turns.stop();
  turns.later("bot", false);
  turns.now("bot");
  await until(() => ran.length > count, "one more");
  assert.equal(ran.at(-1), "bot", "a stopped clock starts nothing");
  assert.equal(ran.filter(b => b === "app").length, 1);
});

test("slack setup: a token revoked later says which one, and a new one brings the line back with its member", async t => {
  const r = await rig(t);
  r.fake.push("events_api", dmEvent(await r.connect()));
  await until(async () => (await r.channel.status()).user === FAKE_DEVELOPER, "the member");
  r.fake.fail("auth.test", { error: "token_revoked" });
  await assert.rejects(r.channel.withApi(api => api.authTest()));
  const bot = await r.channel.status();
  assert.deepEqual([bot.tokens.app, bot.tokens.bot], ["kept", "refused"]);
  assert.match(bot.tokens.why!.fix!, /^Under Install App, install it again/);
  const sockets = r.fake.sockets.length;
  assert.equal((await r.channel.paste(r.fake.botToken, "bot")).ok, true);
  assert.deepEqual([(await r.channel.status()).tokens.bot, (await r.channel.status()).user], ["kept", FAKE_DEVELOPER]);
  // The new socket, not the one the paste is closing: the disconnect below must reach it.
  await until(async () => r.fake.sockets.length > sockets && r.fake.open() === 1 && (await r.channel.status()).transport.state === "connected", "up on a new socket");
  r.fake.fail("apps.connections.open", { error: "invalid_auth" });
  r.fake.disconnect();
  await until(async () => (await r.channel.status()).transport.state === "unauthorized", "the app token refused");
  assert.equal((await r.channel.status()).tokens.app, "refused");
  assert.match((await r.channel.status()).tokens.why!.problem!, /no longer works/, "a token that worked once stopped working; it isn't cut short");
  assert.equal((await r.channel.paste(r.fake.appToken, "app")).ok, true);
  await until(async () => (await r.channel.status()).transport.state === "connected", "back up");
  assert.equal((await r.channel.status()).user, FAKE_DEVELOPER);
});

// slack-code-names-one-member: ten minutes, five wrong tries, one use, from one real member's own DM, and nobody else is answered.
test("slack-code-names-one-member: five wrong codes end it for whoever sent them, even with the right one after, and nobody is answered", async t => {
  const r = await rig(t);
  const code = await r.connect();
  const left = async () => (await r.channel.status()).code!.left;
  assert.equal(await left(), null, "no wrong code yet");
  for (let i = 0; i < CODE_TRIES; i++) {
    await r.stranger(dmEvent(wrongFor(code, i), { user: OTHER }));
    assert.equal(await left(), CODE_TRIES - i - 1);
  }
  await r.stranger(dmEvent(code, { user: OTHER }));
  assert.deepEqual([(await r.channel.status()).user, r.fake.posts().length, r.paired.length, r.messages.length], [null, 0, 0, 0], "their sixth, though right, counts for nothing");
  const fresh = (await r.channel.startCode()).code!;
  assert.deepEqual([fresh.code !== code, fresh.left], [true, null]);
  r.fake.push("events_api", dmEvent(fresh.code!, { user: OTHER }));
  await until(() => r.paired.length === 1, "a new code gives everyone their tries back");
});

test("slack-code-names-one-member: a stranger who keeps guessing never blocks the owner", async t => {
  const r = await rig(t);
  const code = await r.connect();
  for (let i = 0; i < CODE_TRIES * 3; i++) await r.stranger(dmEvent(wrongFor(code, i % 8), { user: OTHER }));
  await r.stranger(dmEvent(wrongFor(code), { user: "U0OTHER0100" }));
  const s = (await r.channel.status()).code!;
  assert.deepEqual([s.state, s.code, s.left], ["open", code, CODE_TRIES - 1], "the same code still shows, and works");
  await r.stranger(dmEvent(wrongFor(code))); // the owner's own slip costs only their own try
  r.fake.push("events_api", dmEvent(code));
  await until(() => r.paired.length === 1, "the owner is in, with nothing pressed");
  assert.equal((await r.channel.status()).user, FAKE_DEVELOPER);
});

test("slack-code-names-one-member: ten minutes, and gone after a restart", async t => {
  const r = await rig(t);
  const code = await r.connect();
  const again = r.make();
  assert.deepEqual([(await again.status()).code!.state, (await again.status()).code!.code], ["expired", null], "only its hash is on disk: a restart can't show it");
  r.clock.ahead = CODE_TTL_MS + 5_000;
  assert.equal((await r.channel.status()).code!.state, "expired");
  await r.stranger(dmEvent(code));
  assert.deepEqual([(await r.channel.status()).user, r.paired.length], [null, 0]);
});

test("slack-code-names-one-member: only a real member's own DM in the bot's workspace counts, and the rest isn't told a thing", async t => {
  const r = await rig(t);
  const code = await r.connect();
  const event = (o: Parameters<typeof dmEvent>[1], more: Record<string, unknown> = {}) => { const e = dmEvent(code, o); Object.assign(e.event, more); return e; };
  for (const e of [
    event({ channel_type: "channel", channel: "C0ACMEGEN1" }), event({ channel_type: "mpim", channel: "G0ACMEMP01" }),
    event({ bot_id: "B0OTHER001" }), event({}, { app_id: "A0OTHER001" }), event({}, { bot_profile: { id: "B0OTHER001" } }), event({ subtype: "bot_message" }),
    event({ subtype: "message_changed" }), event({ user: "USLACKBOT" }), event({ user: "not a member" }),
    event({ team: "T0ELSEWHERE" }), event({}, { user_team: "T0ELSEWHERE" }), event({}, { source_team: "T0ELSEWHERE" }),
  ]) await r.stranger(e);
  r.fake.push("events_api", dmEvent(code, { user: FAKE_BOT_USER })); // the app's own echo: not even counted
  const s = await r.channel.status();
  assert.deepEqual([s.user, s.code!.state, s.code!.left], [null, "open", null], "the code is still whole");
  assert.deepEqual([r.fake.posts().length, r.paired.length], [0, 0]);
});

test("slack-code-names-one-member: one use. Someone else sending it later gets nothing; a new member needs a new code", async t => {
  const r = await rig(t);
  const code = await r.connect();
  r.fake.push("events_api", dmEvent(code));
  await until(() => r.paired.length === 1, "paired");
  await r.stranger(dmEvent(code, { user: OTHER }));
  assert.equal((await r.channel.status()).user, FAKE_DEVELOPER);
  r.fake.push("events_api", dmEvent(code));
  await until(() => r.paired.length === 2, "the member sending it again is greeted, not sent to the Assistant");
  assert.equal(r.messages.length, 0);
  // Answer someone else: the member before stays until the new code arrives; their own six letters are a message.
  const next = (await r.channel.startCode()).code!.code!;
  r.fake.push("events_api", dmEvent(wrongFor(next)));
  await until(() => r.messages.length === 1, "the member's own words go on");
  assert.deepEqual([(await r.channel.status()).user, (await r.channel.status()).code!.left], [FAKE_DEVELOPER, null]);
  r.fake.push("events_api", dmEvent(next, { user: OTHER }));
  await until(async () => (await r.channel.status()).user === OTHER, "the new member");
});

test("slack setup: tokens of two apps are both good, so the card says the answer never arrived and to check them", async t => {
  const r = await rig(t);
  r.fake.fail("chat.postMessage", { error: "channel_not_found" }, 100); // the bot of one app, the DM of another
  const code = await r.connect();
  assert.equal((await r.channel.status()).answer, null);
  r.fake.push("events_api", dmEvent(code));
  await until(() => r.paired.length === 1, "paired");
  assert.equal((await r.channel.status()).answer, "soon", "Settings keeps asking until the first answer went or didn't");
  const say = () => r.channel.withApi(api => api.postMessage({ channel: "D0ACMEDM01", text: "hi" }), FAKE_DEVELOPER);
  await assert.rejects(say());
  const s = slackStatusSchema.parse(await r.channel.status());
  assert.equal(s.transport.state, "connected", "nothing else would show it");
  assert.deepEqual(s.answer, { problem: "Slack didn't deliver the last answer (channel_not_found).", fix: "Check that both tokens come from the same app." });
  // Another refusal says what Slack said, without blaming the tokens; Slack's own trouble says nothing.
  r.fake.fail("chat.postMessage", { error: "msg_too_long" });
  await assert.rejects(say());
  assert.equal(((await r.channel.status()).answer as { fix: string | null }).fix, null);
  r.fake.fail("chat.postMessage", { error: "channel_not_found" });
  await assert.rejects(say());
  r.fake.fail("chat.postMessage", { status: 503 });
  await assert.rejects(say());
  assert.match(((await r.channel.status()).answer as { problem: string }).problem, /channel_not_found/, "still the last real refusal");
  // The right token, pasted: gone, with the member kept, and an answer that goes keeps it gone.
  assert.equal((await r.channel.paste(r.fake.botToken, "bot")).ok, true);
  assert.deepEqual([(await r.channel.status()).answer, (await r.channel.status()).user], [null, FAKE_DEVELOPER]);
  await say();
  assert.equal((await r.channel.status()).answer, null);
});

test("slack setup: neither a token nor the code is in the logs, the status, the line file or the journal", async t => {
  const r = await rig(t);
  const code = await r.connect();
  r.fake.fail("chat.postMessage", { error: `bad ${r.fake.botToken}` });
  const failed = await r.channel.withApi(api => api.postMessage({ channel: "D0ACMEDM01", text: "x" } as never)).then(() => null, (e: Error) => e);
  assert.ok(failed && !`${failed.message}${failed.stack}`.includes(r.fake.botToken));
  const status = slackStatusSchema.parse(await r.channel.status());
  assert.equal(status.code!.code, code, "Settings shows the code");
  for (const token of [r.fake.appToken, r.fake.botToken]) {
    assert.ok(!JSON.stringify(status).includes(token) && !r.logs.join("\n").includes(token));
    for (const [f, text] of await r.files()) assert.ok(f.endsWith("-token") || !text.includes(token), f);
  }
  for (const [f, text] of await r.files()) assert.ok(!text.includes(code), f);
  assert.ok(!r.logs.join("\n").includes(code));
});

test("slack setup: a code is six letters and digits however it is spaced; anything else is a message", () => {
  assert.equal(codeIn(" k7m-2qp \n"), "K7M2QP");
  assert.equal(codeIn("`K7M2QP`"), "K7M2QP");
  for (const text of ["K7M2Q", "K7M2QPX", "K0M2QP", "is K7M2QP it?", "", null]) assert.equal(codeIn(text), null, String(text));
});

test("slack setup: Disconnect while a pasted token is being checked: it isn't kept, ticked or paired with the next one", async t => {
  const r = await rig(t);
  await r.connect();
  const asked = r.fake.calls.filter(c => c.method === "auth.test").length, answer = r.fake.hold("auth.test");
  const checked = r.channel.paste(r.fake.botToken, "bot");
  await until(() => r.fake.calls.filter(c => c.method === "auth.test").length > asked, "Slack was asked");
  await r.channel.disconnect();
  answer();
  const late = slackPasteSchema.parse(await checked);
  assert.deepEqual([late.ok, late.retry], [false, false]);
  assert.match(late.problem!, /Slack was disconnected/);
  assert.deepEqual([(await r.channel.status()).tokens.app, (await r.channel.status()).tokens.bot], ["empty", "empty"]);
  assert.equal((await r.channel.paste(r.fake.appToken, "app")).ok, true);
  assert.equal((await r.channel.status()).connected, false, "one new token alone never brings the line back");
});
