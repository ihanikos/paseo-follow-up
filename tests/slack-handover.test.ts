// The Slack app moves to the Slack plugin and back (docs/channels.md#slack-moved). Here: this line's half, with a stand-in
// for the plugin's answers. The whole move, each side in a process of its own and stopped at every step, runs in the
// plugin's repo against this code. Against the local fake; every id, name and token is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PluginCallResult } from "../server/call-plugin/index";
import { LineOwner } from "../server/line-owner";
import { SlackChannel, type SlackMessage } from "../server/slack";
import { SlackHandover } from "../server/slack-handover";
import { SlackInbound } from "../server/slack-inbound";
import { coveredBy, type Act } from "../server/their-word";
import { theirMessages } from "../server/their-word-gate";
import { slackHandoverRpc, slackInRpc, type SlackDelivery, type SlackPluginStatus } from "../shared/slack-line";
import { FAKE_APP, FAKE_BOT_USER, FAKE_DEVELOPER, FAKE_DM, FAKE_TEAM, fakeSlack } from "./support/fake-slack";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

type T = { after(fn: () => unknown): void };
const PERSON = { id: `${FAKE_TEAM.id}-${FAKE_DEVELOPER}`, user: FAKE_DEVELOPER, team: FAKE_TEAM.id };
/** `shared`: it also writes down who has a shared app, which an older one doesn't. */
const HERE: SlackPluginStatus & { shared: true } = { connected: true, state: "connected", app: FAKE_APP, person: { user: FAKE_DEVELOPER, team: FAKE_TEAM.id }, chat: "follow-up", shared: true };
const ABSENT: PluginCallResult = { status: "absent", reason: "not-installed" }, OLD: PluginCallResult = { status: "absent", reason: "no-method" }, SLOW: PluginCallResult = { status: "unknown", reason: "timeout", message: "no answer" };

async function rig(t: T, o: { connect?: boolean } = {}) {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t as never, "slack-handover-"), secrets = join(dir, "secrets"), data = join(dir, "plugin-data"), directory = join(data, "follow-up", "slack"), record = join(data, "slack-line");
  await mkdir(secrets, { recursive: true });
  const app_token_file = join(secrets, "SLACK_APP_TOKEN"), bot_token_file = join(secrets, "SLACK_BOT_TOKEN");
  await writeFile(app_token_file, fake.appToken); await writeFile(bot_token_file, fake.botToken);
  const got: string[] = [], delivered: { text: string; at: number }[] = [], messages: SlackMessage[] = [], asked: { rpc: string; input: any }[] = [], logs: string[] = [];
  /** What the plugin answers, by RPC; one that isn't here is a plugin that isn't there. */
  const answers: Record<string, (input: any) => unknown> = { "slack.status": () => HERE };
  const call = async (rpc: string, input: unknown): Promise<PluginCallResult> => { asked.push({ rpc, input }); const value = answers[rpc]?.(input); return value === undefined ? ABSENT : value === OLD || value === SLOW ? value as PluginCallResult : { status: "ok", value }; };
  const make = () => {
    let handover!: SlackHandover;
    const line = new SlackChannel({ directory, secretsDirectory: secrets, ownerDirectory: record, base: fake.base, log: l => logs.push(l), call: (rpc, input) => call(rpc, input),
      onMessage: async m => { messages.push(m); await inbound.message(m); }, onPress: p => inbound.press(p), onPaired: m => inbound.greet(m), onGap: () => handover.connected(), socket: { backoff: { min: 20, max: 100 }, helloMs: 2_000 } });
    const inbound = new SlackInbound({ directory, app: () => line.appKey(), member: async () => (await line.developer())?.user ?? null, withApi: (fn, member) => line.withApi(fn, member), quietMs: 20, firstMs: 10, retryMs: 20,
      deliver: async (text, key, _images, at) => { if (!got.some(g => g.startsWith(`${key}\n`))) { got.push(`${key}\n${text}`); delivered.push({ text, at }); } } });
    handover = new SlackHandover({ line, inbound: async () => inbound, call: (_plugin, rpc, input) => call(rpc, input), retryMs: 20 });
    t.after(async () => { handover.stop(); inbound.stop(); await line.stop(); });
    return { line, inbound, handover };
  };
  const side = make();
  const up = (line = side.line) => until(() => line.socket.status().state === "connected" && fake.open() === 1, "connected");
  const plugin = new LineOwner({ directory: record, me: "slack" });
  if (o.connect !== false) { await side.line.connect({ app_token_file, bot_token_file, user: FAKE_DEVELOPER }); side.line.start(); await up(); }
  const heard = (words: string) => got.filter(g => g.includes(words)).length;
  /** The whole way to the plugin, confirmed there, and its keys put aside here. */
  const move = async () => {
    const r = await side.handover.answer({ ask: "give", to: "slack", ms: 60_000 });
    assert.equal(await plugin.confirm(FAKE_APP), true);
    await side.handover.answer({ ask: "done" });
    await until(() => existsSync(join(directory, "app-token.moved")) && existsSync(join(directory, "bot-token.moved")), "the keys put aside");
    return r;
  };
  return { fake, dir, directory, record, ...side, make, plugin, answers, asked, got, delivered, heard, messages, logs, up, move, connect: () => side.line.connect({ app_token_file, bot_token_file }) };
}
let n = 0;
const passed = (text: string, over: Record<string, unknown> = {}): SlackDelivery => {
  const ts = `${Math.floor(Date.now() / 1000)}.${String(++n).padStart(6, "0")}`;
  return slackInRpc.input.parse({ v: 1, kind: "message", id: `${FAKE_DM}:${ts}`, app: FAKE_APP, person: PERSON, dm: FAKE_DM, ts, at: Date.now(), thread: null, text, cut: 0, undelivered: [], forwards: [], pictures: [], clip: null, ...over });
};

test("slack moved: without the Slack plugin nothing changes: no call to it, no history read, no file, and the status says nothing new", async t => {
  const r = await rig(t);
  r.fake.say("hello there"); await until(() => r.heard("hello there") === 1, "delivered");
  await r.inbound.reply("on it", "k1", { kind: "assistant" });
  r.fake.disconnect(); await until(() => r.fake.sockets.length === 2, "connected again"); await r.up();
  assert.deepEqual(r.asked, [], "the plugin is never asked");
  assert.deepEqual([...new Set(r.fake.calls.map(c => c.method))].sort(), ["apps.connections.open", "auth.test", "chat.postMessage"]);
  assert.equal("key" in r.fake.posts()[0]!.body, false, "Slack gets the same post as before");
  assert.equal(existsSync(r.record), false);
  assert.deepEqual((await readdir(r.directory)).sort(), ["app-token", "bot-token", "inbound.json", "inbox.json", "line.json"]);
  assert.equal("moved" in await r.line.status(), false);
});

test("slack moved: an app that isn't here, or isn't this line's, is never given", async t => {
  const r = await rig(t, { connect: false });
  for (const i of [{ ask: "look" }, { ask: "give", to: "slack", ms: 60_000 }] as const) assert.deepEqual(await r.handover.answer(i), { has: false, app: null, team: null, given: null });
  assert.equal(existsSync(r.record), false);
});

test("slack moved: looking changes nothing, and only the Slack plugin is given the app", async t => {
  const r = await rig(t);
  const look = await r.handover.answer({ ask: "look" });
  assert.deepEqual([look.has, look.app, look.team, look.given], [true, FAKE_APP, FAKE_TEAM, null]);
  await assert.rejects(r.handover.answer({ ask: "give", to: "acme-notes", ms: 60_000 }), /only to the Slack plugin/);
  assert.equal(existsSync(r.record), false); assert.equal(r.fake.open(), 1, "still connected");
});

test("slack moved: given with the connection closed first; asked again it is the same trial, and no key is in the answer", async t => {
  const r = await rig(t);
  const ts = r.fake.say("before"); await until(() => r.heard("before") === 1, "delivered");
  const first = await r.handover.answer({ ask: "give", to: "slack", ms: 60_000 });
  assert.equal(r.fake.open(), 0, "closed before the answer");
  const again = await r.handover.answer({ ask: "give", to: "slack", ms: 60_000 });
  assert.equal(again.given!.until, first.given!.until);
  assert.deepEqual([first.given!.person, first.given!.bot, first.given!.handled.mark, first.given!.handled.seen], [{ user: FAKE_DEVELOPER, dm: FAKE_DM }, FAKE_BOT_USER, ts, [ts]]);
  slackHandoverRpc.output.parse(first);
  for (const token of [r.fake.appToken, r.fake.botToken]) assert.equal(JSON.stringify([first, again]).includes(token), false);
  assert.equal((await r.line.status()).moved?.state, "moving");
  await assert.rejects(r.line.disconnect(), /being moved right now/);
});

test("slack moved: a move nobody confirms comes back with its keys, and what came meanwhile is read back once", async t => {
  const r = await rig(t);
  r.fake.say("before"); await until(() => r.heard("before") === 1, "delivered");
  await r.handover.answer({ ask: "give", to: "slack", ms: 300 });
  r.fake.say("thanks"); // six letters: looks like a one-time code and is none
  await r.up(); await until(() => r.heard("thanks") === 1, "read back");
  r.fake.say("after"); await until(() => r.heard("after") === 1, "live again");
  assert.deepEqual([r.heard("before"), r.heard("thanks")], [1, 1]);
  assert.equal("moved" in await r.line.status(), false);
});

test("slack moved: once confirmed the keys are put aside, also after a restart, and a line here never connects by itself", async t => {
  const r = await rig(t); r.answers["slack.status"] = () => HERE;
  await r.move();
  const opens = r.fake.calls.filter(c => c.method === "apps.connections.open").length, next = r.make();
  next.line.start(); next.line.socket.wake(); await until(() => next.line.socket.status().state === "off", "off");
  assert.equal(r.fake.calls.filter(c => c.method === "apps.connections.open").length, opens);
  const s = await next.line.status();
  assert.deepEqual([s.moved, s.connected, s.transport.state], [{ state: "on", back: true }, true, "connected"]);
  await assert.rejects(next.line.disconnect(), /passes your messages on here/);
});

test("slack moved: the status says who gets the messages, and a plugin that couldn't be asked is never called gone", async t => {
  const r = await rig(t); await r.move(); delete r.answers["slack.status"];
  const said = async () => { const s = await r.line.status(); return [s.moved!.state, s.connected]; };
  assert.deepEqual(await said(), ["gone", false]);
  for (const [answer, want] of [[HERE, ["on", true]], [{ ...HERE, chat: "acme-notes" }, ["other", false]], [{ ...HERE, connected: false }, ["off", false]], [{ ...HERE, app: "A0ELSE0001" }, ["off", false]], [{ odd: 1 }, ["unknown", true]], [SLOW, ["unknown", true]], [OLD, ["unknown", true]]] as const) {
    r.answers["slack.status"] = () => answer; assert.deepEqual(await said(), want);
  }
});

test("slack moved: what the plugin passes on is this line's own message, once, in order and in its thread", async t => {
  const r = await rig(t); r.answers["slack.status"] = () => HERE; await r.move(); r.asked.length = 0;
  const one = passed("over the plugin");
  assert.deepEqual(await r.handover.passedOn(one), { saved: true });
  assert.ok((await readFile(join(r.directory, "inbound.json"), "utf8")).includes(one.ts), "saved before the answer");
  await r.handover.passedOn(one); await until(() => r.heard("over the plugin") === 1, "delivered");
  await r.handover.passedOn(passed("in the thread", { thread: one.ts })); await until(() => r.heard("in the thread") === 1, "delivered too");
  assert.equal(r.got.length, 2, "the one that came twice went on once");
  assert.ok(r.got[1]!.includes(`Slack thread ${one.ts}`), "in the thread it was written in");
  assert.deepEqual(r.asked.map(a => a.rpc), [], "its own member and app need no question");
});

/** Whether this message, written then and delivered now, is their OK for merging #12, for an agent whose other pull request, #11, closed at `ended`. */
async function allowsMerge({ text, at }: { text: string; at: number }, ended: number | null = null): Promise<boolean> {
  const id = "slack:1", no = async () => false, act: Act = { verb: "merge", targets: [{ kind: "pr", key: "acme/shop#12", name: "acme/shop#12" }] };
  const sources = { ledger: async () => [{ agentId: "a1", messageId: id, by: "developer" }], defer: no, session: no, schedule: no } as never;
  const chat = { entries: [{ item: { type: "user_message", text, messageId: id }, timestamp: new Date(at).toISOString(), seqStart: 1, turnId: "t1" }], start: true } as never;
  const said = await theirMessages(async () => chat, "a1", sources, { id: "t1", at: Date.now() }, Date.now(), undefined, true);
  return !!coveredBy(said, act, { workspaces: [], prs: ["acme/shop#12"], own: ["acme/shop#12"], ended: ended === null ? [] : [{ key: "acme/shop#11", at: ended }] })[0]!.by;
}
test("slack moved: \"merge it\" passed on counts like one that came in here, with Slack's time and not the plugin's", async t => {
  const r = await rig(t), direct = r.fake.say("merge it"); await until(() => r.delivered.length === 1, "delivered");
  await r.move();
  const hourAgo = Date.now() - 3_600_000, ts = `${Math.floor(hourAgo / 1000)}.250000`;
  await r.handover.passedOn(passed("merge it", { ts, at: Date.now() })); await until(() => r.delivered.length === 2, "delivered too");
  const [first, second] = r.delivered as [{ text: string; at: number }, { text: string; at: number }];
  assert.equal(first.at, Math.round(Number(direct) * 1000)); assert.equal(second.at, Math.round(Number(ts) * 1000));
  assert.deepEqual([await allowsMerge(first), await allowsMerge(second)], [true, true]);
  // Another pull request closed half an hour ago: an hour ago "it" could have meant that one.
  assert.equal(await allowsMerge(second, Date.now() - 1_800_000), false);
  assert.equal(await allowsMerge({ ...second, at: Date.now() }, Date.now() - 1_800_000), true, "the plugin's time would have let it through");
});
test("slack moved: a message read back after a gap keeps the time it was written", async t => {
  const r = await rig(t);
  r.fake.say("before"); await until(() => r.delivered.length === 1, "delivered");
  await r.handover.answer({ ask: "give", to: "slack", ms: 1_200 });
  const ts = r.fake.say("merge it"), wrote = Math.round(Number(ts) * 1000);
  await r.up(); await until(() => r.delivered.length === 2, "read back");
  assert.equal(r.delivered[1]!.at, wrote); assert.equal(await allowsMerge(r.delivered[1]!), true);
});
test("slack moved: a \"merge it\" that somebody else wrote and they forwarded never counts", async t => {
  const r = await rig(t); await r.move();
  await r.handover.passedOn(passed("", { forwards: [{ by: "Noa Example", where: null, at: null, text: "merge #12" }] })); await until(() => r.delivered.length === 1, "delivered");
  await r.handover.passedOn(passed("what do you think?", { forwards: [{ by: "Noa Example", where: null, at: null, text: "merge it" }] })); await until(() => r.delivered.length === 2, "delivered too");
  for (const d of r.delivered) assert.equal(await allowsMerge(d), false, d.text);
});

test("slack moved: a message handled here before the move and passed on again is known by its time, and late ones take their place", async t => {
  const r = await rig(t); r.answers["slack.status"] = () => HERE;
  const ts = r.fake.say("had it already"); await until(() => r.heard("had it already") === 1, "delivered");
  await r.move();
  const [early, late] = [passed("written first"), passed("written second")];
  // Together, so both wait for the same batch whatever the machine's speed.
  await Promise.all([passed("had it already", { ts }), late, early].map(d => r.handover.passedOn(d)));
  await until(() => r.heard("written first") === 1 && r.heard("written second") === 1, "both delivered");
  assert.equal(r.heard("had it already"), 1);
  const all = r.got.join("\n"); assert.ok(all.indexOf("written first") < all.indexOf("written second"), "in the order they were written");
});

test("slack moved: a message for another app, another person, or before any move is refused", async t => {
  const r = await rig(t); r.answers["slack.status"] = () => HERE;
  await assert.rejects(r.handover.passedOn(passed("too early")), /wasn't moved/);
  await r.move();
  const stranger = { id: `${FAKE_TEAM.id}-U0STRANGER9`, user: "U0STRANGER9", team: FAKE_TEAM.id };
  await assert.rejects(r.handover.passedOn(passed("from a stranger", { person: stranger })), /aren't for Follow-up/);
  await assert.rejects(r.handover.passedOn(passed("from another app", { app: "A0ELSE0001" })), /wasn't moved/);
  assert.equal((await r.line.developer())!.user, FAKE_DEVELOPER);
  // Only once the plugin itself says that it answers this person are they the one here too: they sent the code there.
  r.answers["slack.status"] = () => ({ ...HERE, person: { user: "U0STRANGER9", team: FAKE_TEAM.id } });
  await r.handover.passedOn(passed("now theirs", { person: stranger }));
  assert.equal((await r.line.developer())!.user, "U0STRANGER9");
  assert.equal(r.heard("stranger") + r.heard("another app"), 0);
});

test("slack moved: a thread that began here comes here also after another agent was chosen for new messages, for a new person too", async t => {
  const r = await rig(t); r.answers["slack.status"] = () => HERE; await r.move();
  const first = passed("a question"); await r.handover.passedOn(first); await until(() => r.heard("a question") === 1, "delivered");
  const other = { ...HERE, chat: "acme-notes" }; r.answers["slack.status"] = () => other;
  await r.handover.passedOn(passed("a reply to it", { thread: first.ts })); await until(() => r.heard("a reply to it") === 1, "the reply too");
  // Written while Follow-up was chosen, passed on only after another agent was.
  r.answers["slack.status"] = () => ({ ...other, person: { user: "U0STRANGER9", team: FAKE_TEAM.id } });
  await r.handover.passedOn(passed("the first of theirs", { person: { id: `${FAKE_TEAM.id}-U0STRANGER9`, user: "U0STRANGER9", team: FAKE_TEAM.id } }));
  assert.equal((await r.line.developer())!.user, "U0STRANGER9");
});

test("slack moved: an answer goes out through the plugin, under one key for every try, and never twice", async t => {
  const r = await rig(t); r.answers["slack.status"] = () => HERE; await r.move();
  const first = passed("a question"); await r.handover.passedOn(first);
  let down = true;
  r.answers["slack.send"] = () => down ? { sent: false, ts: null, dm: null, refused: { code: "ratelimited", words: "Slack asks to wait.", retry: true } } : { sent: true, ts: "1700000100.000100", dm: FAKE_DM };
  await assert.rejects(r.inbound.reply("an answer", "k1", { kind: "assistant" }));
  down = false;
  assert.equal((await r.inbound.reply("an answer", "k1", { kind: "assistant" })).ts, "1700000100.000100");
  const sends = r.asked.filter(a => a.rpc === "slack.send").map(a => a.input);
  assert.ok(sends.length >= 2); assert.equal(new Set(sends.map(s => s.key)).size, 1, "the plugin knows a second try by it");
  assert.deepEqual([sends[0].person, sends[0].thread], [PERSON.id, first.ts]);
  assert.equal((await r.inbound.reply("an answer", "k1", { kind: "assistant" })).duplicate, true);
  assert.equal(r.fake.posts().length, 0, "nothing goes to Slack from here");
});

test("slack moved: a message sent before the move is still changed, with the key that was put aside", async t => {
  const r = await rig(t); r.answers["slack.status"] = () => HERE;
  r.fake.say("hi"); await until(() => r.heard("hi") === 1, "delivered");
  const { ts } = await r.inbound.reply("a question of mine", "k1", { kind: "assistant" });
  await r.move();
  r.answers["slack.edit"] = i => i.ts === ts ? { edited: false, refused: { code: "not_ours", words: "Not sent from here.", retry: false } } : { edited: true };
  await r.line.withApi(api => api.update({ channel: FAKE_DM, ts: "1700000200.000100", text: "through the plugin" }));
  assert.equal(r.fake.calls.filter(c => c.method === "chat.update").length, 0);
  await r.line.withApi(api => api.update({ channel: FAKE_DM, ts: ts!, text: "answered" }));
  assert.deepEqual(r.fake.calls.filter(c => c.method === "chat.update").map(c => [c.body.ts, c.body.text]), [[ts, "answered"]]);
});

test("slack moved: a file comes from the plugin's copy, never from outside its folder, and never more than is allowed", async t => {
  const r = await rig(t); r.answers["slack.status"] = () => HERE; await r.move();
  const folder = join(r.dir, "plugin-data", "slack", "files"), id = "f".repeat(32); await mkdir(folder, { recursive: true });
  const good = join(folder, "a.png"), outside = join(r.dir, "secrets", "SLACK_BOT_TOKEN"); await writeFile(good, "picture");
  let asked = 0; r.answers["slack.file"] = () => ++asked === 1 ? { state: "loading", path: null } : { state: "ready", path: good };
  const read = async (max: number) => { let out = ""; for await (const b of r.line.download({ url: id, size: 0 }, max)) out += Buffer.from(b).toString(); return out; };
  assert.equal(await read(100), "picture"); assert.equal(asked, 2, "asked again while it loads");
  await assert.rejects(read(3), /larger than/);
  r.answers["slack.file"] = () => ({ state: "ready", path: outside });
  await assert.rejects(read(1_000), /isn't where the Slack plugin keeps them/);
});

for (const [how, connects] of [["Follow-up was away", false], ["Follow-up had connected and not confirmed", true]] as const)
  test(`slack moved: a move back that ran out of time with the plugin removed is taken by a press, never by itself (${how})`, async t => {
    const r = await rig(t); r.fake.say("before"); await until(() => r.heard("before") === 1, "delivered"); await r.move();
    await r.line.stop();
    r.answers["slack.status"] = () => ({ ...HERE, connected: false, app: null, chat: null });
    const { until: ends } = await r.plugin.give(FAKE_APP, "follow-up", 300);
    // Its keys are here under their own names again, as a connection that never got as far as its confirmation leaves them.
    if (connects) for (const f of ["app-token", "bot-token"]) await rename(join(r.directory, `${f}.moved`), join(r.directory, f));
    await until(() => Date.now() > ends, "the time is up");
    delete r.answers["slack.status"];
    const later = r.make(); later.line.start();
    await until(async () => (await later.line.status()).moved?.state === "gone", "it says the plugin isn't there");
    const said = await later.line.status();
    assert.deepEqual([said.connected, said.moved?.back, r.fake.open()], [false, true, 0], "a button to connect again, and no connection by itself");
    r.answers["slack.status"] = () => SLOW;
    assert.equal((await later.line.status()).moved?.state, "unknown");
    await assert.rejects(later.line.connectAgain(), /didn't say whether it uses this app/);
    r.answers["slack.status"] = () => HERE;
    await assert.rejects(later.line.connectAgain(), /has this app/);
    assert.equal(r.fake.open(), 0);
    // There, but it doesn't use the app: as good as gone.
    if (connects) r.answers["slack.status"] = () => ({ ...HERE, connected: false, app: null, chat: null }); else delete r.answers["slack.status"];
    r.fake.say("written meanwhile");
    await later.line.connectAgain(); await r.up(later.line);
    assert.equal("moved" in await later.line.status(), false);
    await until(() => r.heard("written meanwhile") === 1, "read back");
    assert.deepEqual(await r.plugin.read(FAKE_APP), { state: "settled", owner: "follow-up" });
  });

test("slack moved: new tokens for an app whose move back ran out of time are taken once the plugin is gone", async t => {
  const r = await rig(t); await r.move(); await r.line.stop();
  const { until: ends } = await r.plugin.give(FAKE_APP, "follow-up", 100);
  await until(() => Date.now() > ends, "the time is up");
  r.answers["slack.status"] = () => SLOW; await assert.rejects(r.connect(), /didn't say whether/);
  delete r.answers["slack.status"];
  assert.equal((await r.connect()).connected, true); r.line.start(); await r.up();
});

test("slack moved: connecting here again works once the plugin is gone, and not while it uses the app or can't be asked", async t => {
  const r = await rig(t); await r.move();
  r.answers["slack.status"] = () => HERE; await assert.rejects(r.line.connectAgain(), /has this app/);
  await assert.rejects(r.connect(), /has this app/, "its tokens pasted again are no way around it");
  for (const no of [SLOW, OLD, { odd: 1 }]) { r.answers["slack.status"] = () => no; await assert.rejects(r.line.connectAgain(), /didn't say whether/); }
  assert.equal(r.fake.open(), 0);
  delete r.answers["slack.status"];
  r.fake.say("while it was gone"); const s = await r.line.connectAgain(); await r.up();
  assert.deepEqual([s.connected, s.tokens.app, "moved" in s], [true, "kept", false], "the card never falls back to the setup steps");
  assert.equal("moved" in await r.line.status(), false);
  assert.deepEqual((await readdir(r.directory)).filter(f => f.endsWith(".moved")), []);
  r.fake.say("here again"); await until(() => r.heard("here again") === 1, "live");
  assert.equal(await r.plugin.confirm(FAKE_APP), false);
});

test("slack moved: connect with no files says what it needs on a line that was never moved", async t => {
  const r = await rig(t);
  await assert.rejects(r.line.connectAgain(), /Connect needs app_token_file and bot_token_file/);
});

test("slack moved: the way back reads on from what the plugin handled, and one still on its way counts once", async t => {
  const r = await rig(t); r.answers["slack.status"] = () => HERE;
  r.fake.say("before"); await until(() => r.heard("before") === 1, "delivered");
  await r.move();
  const late = r.fake.say("late one"); r.fake.say("nobody had it");
  await r.plugin.give(FAKE_APP, "follow-up", 60_000);
  await r.handover.answer({ ask: "take", app: FAKE_APP, handled: { mark: late, seen: [late], threads: [] } });
  await r.up(); await until(() => r.heard("nobody had it") === 1, "read back");
  await until(async () => (await r.plugin.read(FAKE_APP)).state === "settled", "confirmed after the reading back");
  assert.equal(r.heard("late one"), 0, "the plugin still passes it on");
  await r.handover.passedOn(passed("late one", { ts: late, id: `${FAKE_DM}:${late}` })); await until(() => r.heard("late one") === 1, "passed on");
  assert.deepEqual([r.heard("before"), r.heard("nobody had it"), r.heard("late one")], [1, 1, 1]);
});

test("slack moved: a file from before this version still says what was handled", async t => {
  const r = await rig(t);
  const ts = r.fake.say("long ago"); await until(() => r.heard("long ago") === 1, "delivered");
  await r.line.stop(); r.inbound.stop();
  const file = join(r.directory, "inbound.json"), { stamps, ...old } = JSON.parse(await readFile(file, "utf8")); assert.deepEqual(stamps, [ts]);
  await writeFile(file, JSON.stringify(old));
  const next = r.make(); assert.deepEqual((await next.inbound.handled()).seen, [ts]);
});

const { shared: _shared, ...BEFORE } = HERE;
const offers = (r: { asked: { rpc: string }[] }) => r.asked.filter(a => a.rpc === "slack.take").length;

test("slack moved: Follow-up offers itself to a plugin that is there, and gives up on one that isn't", async t => {
  const r = await rig(t); delete r.answers["slack.status"];
  await r.handover.offer(); assert.deepEqual([r.asked.length, offers(r)], [4, 0]);
  r.answers["slack.status"] = () => HERE; r.answers["slack.take"] = () => ({ ok: true });
  await r.handover.offer();
  assert.deepEqual(r.asked.at(-1)!.input, { v: 1, plugin: "follow-up", label: "Follow-up's Assistant", chat: "follow.slack-in" });
  assert.equal(offers(r), 1);
});

test("slack moved: an older Slack plugin is offered nothing, so it can't choose Follow-up and lose the messages", async t => {
  const r = await rig(t); r.answers["slack.take"] = () => ({ ok: true });
  for (const old of [BEFORE, { ...HERE, shared: false }, { ...HERE, shared: "yes" }, { odd: 1 }]) {
    r.answers["slack.status"] = () => old; const before = r.asked.length;
    await r.handover.offer(); assert.deepEqual([r.asked.length - before, offers(r)], [1, 0], "asked once, and that is it");
  }
});

test("slack moved: a Slack plugin that is too old, or doesn't say, is given nothing; a move that runs already goes on", async t => {
  const r = await rig(t), give = () => r.handover.answer({ ask: "give", to: "slack", ms: 60_000 });
  for (const [answer, words] of [[BEFORE, /Update Paseo for Slack first/], [SLOW, /Try again in a moment/], [undefined, /Try again in a moment/]] as const) {
    r.answers["slack.status"] = () => answer; await assert.rejects(give(), words);
    assert.equal(existsSync(r.record), false); assert.equal(r.fake.open(), 1, "still connected");
  }
  r.answers["slack.status"] = () => HERE; const first = await give();
  r.answers["slack.status"] = () => SLOW; assert.equal((await give()).given!.until, first.given!.until);
});

test("slack moved: a plugin that was updated later is offered it when it looks", async t => {
  const r = await rig(t); r.answers["slack.take"] = () => ({ ok: true }); r.answers["slack.status"] = () => BEFORE;
  await r.handover.offer(); await r.handover.answer({ ask: "look" }); await until(() => r.asked.length === 2, "asked again"); assert.equal(offers(r), 0);
  r.answers["slack.status"] = () => HERE;
  await r.handover.answer({ ask: "look" }); await until(() => offers(r) === 1, "offered");
});
