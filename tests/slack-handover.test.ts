// The Slack app moves to the Slack plugin and back (docs/channels.md#slack-moved). Here: this line's half, with a stand-in
// for the plugin's answers. The whole move, each side in a process of its own and stopped at every step, runs in the
// plugin's repo against this code. Against the local fake; every id, name and token is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ownWords } from "../shared/agent-text.mjs";
import { isUnproven } from "../shared/channel";
import type { PluginCallResult } from "../server/call-plugin/index";
import { LineOwner } from "../server/line-owner";
import { SlackChannel, type SlackMessage } from "../server/slack";
import { slackAsks, type SlackAsk } from "../server/slack-asks";
import { SlackHandover } from "../server/slack-handover";
import { SlackInbound } from "../server/slack-inbound";
import { slackText } from "../server/slack-text";
import { CardChanged } from "../server/held-plans";
import { ChannelDecisions } from "../server/telegram-decisions";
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

async function rig(t: T, o: { connect?: boolean; /** How long it waits for what the plugin handled before it reads back. */ takeWaitMs?: number; links?: (directory: string) => Promise<void> } = {}) {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t as never, "slack-handover-"), secrets = join(dir, "secrets"), data = join(dir, "plugin-data"), directory = join(data, "follow-up", "slack"), record = join(data, "slack-line");
  await mkdir(secrets, { recursive: true });
  const app_token_file = join(secrets, "SLACK_APP_TOKEN"), bot_token_file = join(secrets, "SLACK_BOT_TOKEN");
  await writeFile(app_token_file, fake.appToken); await writeFile(bot_token_file, fake.botToken);
  const got: string[] = [], delivered: { text: string; at: number; unproven: boolean }[] = [], messages: SlackMessage[] = [], asked: { rpc: string; input: any }[] = [], logs: string[] = [], decided: string[] = [];
  /** What the plugin answers, by RPC; one that isn't here is a plugin that isn't there. */
  const answers: Record<string, (input: any) => unknown> = { "slack.status": () => HERE };
  const call = async (rpc: string, input: unknown): Promise<PluginCallResult> => { asked.push({ rpc, input }); const value = await answers[rpc]?.(input); return value === undefined ? ABSENT : value === OLD || value === SLOW ? value as PluginCallResult : { status: "ok", value }; };
  const make = () => {
    let handover!: SlackHandover;
    const line = new SlackChannel({ directory, secretsDirectory: secrets, ownerDirectory: record, base: fake.base, log: l => logs.push(l), call: (rpc, input) => call(rpc, input),
      onMessage: async m => { messages.push(m); await inbound.message(m); }, onPress: p => inbound.press(p), onPaired: m => inbound.greet(m), onGap: () => handover.connected(), ...(o.links ? { links: o.links } : {}), socket: { backoff: { min: 20, max: 100 }, helloMs: 2_000 } });
    const inbound = new SlackInbound({ directory, app: () => line.appKey(), member: async () => (await line.developer())?.user ?? null, withApi: (fn, member) => line.withApi(fn, member), quietMs: 20, firstMs: 10, retryMs: 20,
      deliver: async (text, key, _images, at, unproven) => { if (!got.some(g => g.startsWith(`${key}\n`))) { got.push(`${key}\n${text}`); delivered.push({ text, at, unproven }); } },
      decide: { press: async (_dm, value) => { decided.push(value); return null; }, claims: async (_dm, thread, text) => !!thread && /^[a-z]$/i.test(text), typed: async (_dm, _thread, text) => { decided.push(text); return null; } } });
    handover = new SlackHandover({ line, inbound: async () => inbound, call: (_plugin, rpc, input) => call(rpc, input), retryMs: 20, takeWaitMs: o.takeWaitMs ?? 50 });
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
  return { fake, dir, directory, record, ...side, make, plugin, answers, asked, got, delivered, heard, messages, logs, decided, up, move, connect: () => side.line.connect({ app_token_file, bot_token_file }) };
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
  const [first, second] = r.delivered as [(typeof r.delivered)[number], (typeof r.delivered)[number]];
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

const pressed = (value: string, over: Record<string, unknown> = {}): SlackDelivery => { const { thread, text, cut, undelivered, forwards, pictures, clip, ...common } = passed("") as Extract<SlackDelivery, { kind: "message" }>; return slackInRpc.input.parse({ ...common, id: `press:${++n}`, kind: "press", value, action: "follow-up-0", ...over }); };
/** What the thread is told while answers there don't count. */
const NOT_YET = /Answers here don't count yet/;
test("slack moved: on somebody else's app a press and a letter answer nothing before the person says so, and the thread says why", async t => {
  const r = await rig(t); await r.move(); const posts: string[] = [];
  r.answers["slack.send"] = i => { posts.push(JSON.stringify(i)); return { sent: true, ts: `1700000500.${String(posts.length).padStart(6, "0")}`, dm: FAKE_DM }; };
  await r.handover.passedOn(passed("What needs me?", { unproven: true })); await until(() => r.got.length === 1, "the DM is known");
  await r.handover.passedOn(pressed("qa:tok1:A", { unproven: true })); await until(() => posts.filter(p => NOT_YET.test(p)).length === 1, "said why");
  await r.handover.passedOn(passed("a", { thread: "1700000001.000001", unproven: true })); await until(() => posts.filter(p => NOT_YET.test(p)).length === 2, "said again");
  assert.deepEqual([r.decided, r.got.length], [[], 1]);
  await r.handover.passedOn(pressed("qa:tok1:A")); await r.handover.passedOn(passed("b", { thread: "1700000001.000001" })); await until(() => r.decided.length === 2, "both count");
  assert.deepEqual(r.decided, ["qa:tok1:A", "b"]);
});
test("slack moved: an unproven message goes on as one, and never in one batch with a proven one", async t => {
  const r = await rig(t); await r.move();
  await Promise.all([passed("merge it", { unproven: true }), passed("and thanks")].map(d => r.handover.passedOn(d))); await until(() => r.got.length === 2, "two batches");
  assert.deepEqual(r.delivered.map(d => [d.text.includes("merge it"), d.unproven]).sort(), [[false, false], [true, true]]);
  for (const d of r.delivered) assert.equal(isUnproven(d.text), d.unproven, "the message says so itself");
  assert.equal(ownWords(r.delivered.find(d => d.unproven)!.text), "merge it", "and that line is never read as theirs");
});
test("slack moved: a letter that comes long after it was written answers no decision and goes on as words", async t => {
  const r = await rig(t); await r.move(); const thread = "1700000001.000001", written = (ago: number) => `${Math.floor((Date.now() - ago) / 1000)}.${String(++n).padStart(6, "0")}`;
  await r.handover.passedOn(passed("b", { thread, late: true, ts: written(3 * 3_600_000) })); await until(() => r.got.length === 1, "as words");
  assert.deepEqual(r.decided, []);
  await r.handover.passedOn(passed("a", { thread, late: true, ts: written(60_000) })); await until(() => r.decided.length === 1, "a minute is no gap");
});
test("slack moved: whether answers count is the plugin's word; its own connection needs none, and no answer is no yes", async t => {
  const r = await rig(t); assert.equal(await r.line.answersCount(), true); assert.deepEqual(r.asked, []);
  await r.move();
  for (const [answer, want] of [[HERE, true], [{ ...HERE, counts: true }, true], [{ ...HERE, counts: false }, false]] as const) { r.answers["slack.status"] = () => answer; assert.equal(await r.line.answersCount(), want); }
  for (const answer of [SLOW, OLD, { odd: 1 }]) { r.answers["slack.status"] = () => answer; await assert.rejects(r.line.answersCount(), /didn't say whether/); }
});
test("slack moved: while answers don't count a decision has no buttons and a link to its workspace, and says so in place of how to answer", async t => {
  const replies: { text: string; buttons: string[] }[] = [], edits: number[] = []; let counts = false;
  const d = new ChannelDecisions<string>({ directory: await tempDir(t as never, "slack-asks-"), channel: "slack", text: slackText, bot: async () => "app1", name: async () => "acme", cards: async () => [], shown: async x => x, answer: async () => undefined, threadOf: (route, ts) => route.replyTo ?? ts,
    ...slackAsks({ answersCount: async () => counts, link: async id => `https://app.example.com/${id}`, reply: async (text, _key, _by, _root, buttons) => { replies.push({ text, buttons: buttons.map(b => b.text) }); return { sent: true, ts: `1700000600.00000${replies.length}` }; }, edit: async (_dm, _ts, _text, buttons) => { edits.push(buttons.length); } }) });
  const q = (id: string, options = ["Ship it", "Changes first"]) => ({ id, title: `Ship page ${id}?`, question: `Page ${id} is ready.`, options: options.map((label, i) => ({ letter: "AB"[i]!, label })) }) as never;
  const at = (...ids: string[]): SlackAsk => ({ chatId: FAKE_DM, bot: "app1", replyTo: null, asks: ids.map(questionId => ({ workspaceId: `ws-${questionId}`, questionId })) });
  await d.forward(at("Q1"), "a1", "ws-Q1", q("Q1")); await d.straight(at("Q2"), "a1", "ws-Q2", q("Q2", []));
  await d.put(at("Q3"), "a1", "Page three is ready.", "k1", [{ workspaceId: "ws-Q3", questionId: "Q3", question: q("Q3") }]);
  await d.put(at("Q4", "Q5"), "a1", "Two more.", "k2", ["Q4", "Q5"].map(id => ({ workspaceId: `ws-${id}`, questionId: id, question: q(id), text: `Page ${id} is ready.` })));
  const asks = replies.filter(r => r.text !== "Two more.");
  assert.deepEqual(asks.map(r => [/<https:\/\/app\.example\.com\/(.*?)\|Answer it in Paseo>\. Answers here don't count yet\.$/.exec(r.text)?.[1], r.buttons.length]), ["Q1", "Q2", "Q3", "Q4", "Q5"].map(id => [`ws-${id}`, 0]));
  assert.equal(replies.some(r => /Press an option|Reply in this thread/i.test(r.text)), false);
  assert.match(asks[0]!.text, /A\. Ship it\nB\. Changes first/, "it can still be read whole");
  assert.equal(replies.find(r => r.text === "Two more.")!.text, "Two more.", "the opening line asks nothing");
  counts = true;
  await d.forward(at("Q6"), "a1", "ws-Q6", q("Q6")); assert.deepEqual(replies.at(-1)!.buttons, ["A. Ship it", "B. Changes first"]); assert.match(replies.at(-1)!.text, /Press an option, or reply in this thread/);
});

test("slack moved: switched off while a move waits for the plugin, nothing is given and the line stays off", async t => {
  const r = await rig(t); let say!: () => void; const asked = new Promise<void>(resolve => { say = resolve; });
  r.answers["slack.status"] = () => asked.then(() => HERE);
  const giving = r.handover.answer({ ask: "give", to: "slack", ms: 60_000 }); await until(() => r.asked.length === 1, "the plugin asked");
  r.handover.stop(); await r.line.stop(); say();
  assert.equal((await giving).has, false);
  assert.equal(existsSync(r.record), false);
  assert.equal((r.line.socket as unknown as { running: boolean }).running, false);
});
test("slack moved: a line that stops while the app is being given stays stopped", async t => {
  const r = await rig(t);
  await Promise.allSettled([r.line.give("slack", 50), r.line.stop()]); r.line.look();
  assert.equal((r.line.socket as unknown as { running: boolean }).running, false);
  r.line.start(); await r.up();
});
test("slack moved: on the way back nothing is read back before the plugin said what it handled; new messages don't wait", async t => {
  const r = await rig(t, { takeWaitMs: 600_000 });
  r.fake.say("before"); await until(() => r.heard("before") === 1, "delivered"); await r.move();
  const theirs = r.fake.say("the plugin had this"); r.fake.say("nobody had this");
  await r.plugin.give(FAKE_APP, "follow-up", 60_000);
  await r.handover.answer({ ask: "back" }); await r.up();
  r.fake.say("a new one"); await until(() => r.heard("a new one") === 1, "new ones go on");
  assert.deepEqual([r.heard("the plugin had this"), r.heard("nobody had this"), r.fake.calls.filter(c => c.method === "conversations.history").length], [0, 0, 0]);
  await r.handover.answer({ ask: "take", app: FAKE_APP, handled: { mark: theirs, seen: [theirs], threads: [] } });
  await until(() => r.heard("nobody had this") === 1, "read back");
  await until(async () => (await r.plugin.read(FAKE_APP)).state === "settled", "confirmed after it");
  assert.deepEqual([r.heard("the plugin had this"), r.heard("a new one")], [0, 1]);
  assert.equal(JSON.parse(await readFile(join(r.directory, "inbound.json"), "utf8")).from, null, "the gap is closed");
});
test("slack moved: a restart on the way back still waits for what the plugin handled", async t => {
  const r = await rig(t, { takeWaitMs: 600_000 });
  r.fake.say("before"); await until(() => r.heard("before") === 1, "delivered"); await r.move();
  const theirs = r.fake.say("the plugin had this"); await r.plugin.give(FAKE_APP, "follow-up", 60_000);
  r.handover.stop(); r.inbound.stop(); await r.line.stop();
  const next = r.make(); next.line.start(); await r.up(next.line);
  r.fake.say("a new one"); await until(() => r.heard("a new one") === 1, "new ones go on");
  assert.equal(r.heard("the plugin had this"), 0);
  await next.handover.answer({ ask: "take", app: FAKE_APP, handled: { mark: theirs, seen: [theirs], threads: [] } });
  await until(async () => (await r.plugin.read(FAKE_APP)).state === "settled", "confirmed");
  assert.equal(r.heard("the plugin had this"), 0);
});

/** The line stopped, its saved state changed as `change` says, and one that starts from it, with a record that gives it the app. */
async function restarted(r: Awaited<ReturnType<typeof rig>>, change: (state: any) => void) {
  r.handover.stop(); r.inbound.stop(); await r.line.stop();
  await r.inbound.handled(); // a save that had begun lands first, not over the change below
  const file = join(r.directory, "inbound.json"), state = JSON.parse(await readFile(file, "utf8")); change(state); await writeFile(file, JSON.stringify(state));
  await new LineOwner({ directory: r.record, me: "follow-up" }).claim(FAKE_APP);
  return { file, next: r.make() };
}
test("slack moved: what a batch from before this version held in its middle isn't read back or taken again", async t => {
  const r = await rig(t), all: string[] = [];
  for (const words of ["the first", "the middle", "the last"]) { all.push(r.fake.say(words)); await until(() => r.heard(words) === 1, words); }
  const { next } = await restarted(r, s => { delete s.stamps; s.delivered = [`slack:batch:${all[0]}-${all[2]}`]; });
  r.fake.say("written meanwhile"); next.line.start(); await until(() => r.heard("written meanwhile") === 1, "read back");
  await next.handover.passedOn(passed("the middle", { ts: all[1], late: true })); await next.handover.passedOn(passed("one more")); await until(() => r.heard("one more") === 1, "passed on");
  assert.deepEqual(["the first", "the middle", "the last"].map(r.heard), [1, 1, 1]);
});
test("slack moved: replies in the threads the plugin hands back are read, and so are those in the line's own newest", async t => {
  const r = await rig(t); r.fake.say("before"); await until(() => r.heard("before") === 1, "delivered");
  const root = (kind: number, i: number) => `16000${kind}${String(i).padStart(4, "0")}.000100`, own = Array.from({ length: 500 }, (_, i) => root(1, i)), theirs = Array.from({ length: 30 }, (_, i) => root(0, i));
  const { file, next } = await restarted(r, s => { s.threads = own.map(root => ({ root, words: "", posts: [] })); });
  const handled = { mark: JSON.parse(await readFile(file, "utf8")).stamps.at(-1), seen: [], threads: theirs };
  await next.inbound.adopt(handled);
  r.fake.say("in one of theirs", { thread_ts: theirs.at(-1)! }); r.fake.say("in one of ours", { thread_ts: own.at(-1)! });
  assert.deepEqual((await next.inbound.gap())!.threads, [...theirs.slice(-20), ...own.slice(-20)]);
  const kept = JSON.parse(await readFile(file, "utf8")).threads.map((x: { root: string }) => x.root);
  assert.equal(kept.length, 500); assert.ok(theirs.every(x => kept.includes(x)));
  next.line.start(); await until(() => r.heard("in one of theirs") === 1 && r.heard("in one of ours") === 1, "both read back");
  await until(async () => JSON.parse(await readFile(file, "utf8")).from === null, "caught up");
  assert.deepEqual((await next.inbound.gap())!.threads.filter(x => theirs.includes(x)), [theirs.at(-1)], "asked once, not on every connection; the one with a new reply is among the line's newest now");
});
test("slack moved: keys put aside are for their own app only, never for another one the line has since", async t => {
  const r = await rig(t); await r.move(); const other = "A0ELSE0001";
  await r.plugin.claim(other); r.answers["slack.status"] = () => ({ ...HERE, app: other });
  await r.handover.passedOn(passed("over the other app", { app: other })); await until(() => r.heard("over the other app") === 1, "delivered");
  const opens = r.fake.calls.length; delete r.answers["slack.status"];
  assert.deepEqual((await r.line.status()).moved, { state: "gone", back: false }, "no button that would connect the wrong app");
  await assert.rejects(r.line.connectAgain(), /Connect needs app_token_file/);
  await new LineOwner({ directory: r.record, me: "follow-up" }).claim(other); await r.line.status();
  assert.equal(existsSync(join(r.directory, "app-token")), false); assert.equal(r.fake.calls.length, opens);
});
test("slack moved: with too much still to handle here the app isn't given, and what is given always fits", async t => {
  const r = await rig(t), waiting = (count: number) => Array.from({ length: count }, (_, i) => ({ type: "events_api", payload: { event: { ts: `1700001000.${String(i).padStart(6, "0")}` } } }));
  let count = 1_001; r.line.socket.waiting = () => waiting(count);
  await assert.rejects(r.handover.answer({ ask: "give", to: "slack", ms: 60_000 }), /still handling/);
  assert.equal(existsSync(r.record), false); assert.equal(r.fake.open(), 1, "still connected");
  count = 1_000; r.inbound.handled = async () => ({ mark: "1700000999.000000", seen: Array.from({ length: 1_000 }, (_, i) => `1700000000.${String(i).padStart(6, "0")}`), threads: [] });
  const first = await r.handover.answer({ ask: "give", to: "slack", ms: 60_000 }); slackHandoverRpc.output.parse(first);
  assert.equal(first.given!.handled.seen.length, 2_000);
});
test("slack moved: on a disk that can't hold the record safely nothing is given, and it says why", async t => {
  const r = await rig(t, { links: async () => { throw new Error("no hard links here"); } });
  await assert.rejects(r.handover.answer({ ask: "give", to: "slack", ms: 60_000 }), /no hard links here/);
  assert.equal(existsSync(join(r.record, `${FAKE_APP}.json`)), false); assert.equal(r.fake.open(), 1, "still connected");
});
test("slack moved: a decision that goes out again where answers don't count yet has no buttons either", async t => {
  const replies: { text: string; buttons: string[] }[] = []; let counts = true;
  const q = { id: "Q1", title: "Ship page one?", question: "Page one is ready.", options: [{ letter: "A", label: "Ship it" }, { letter: "B", label: "Changes first" }] };
  const d = new ChannelDecisions<string>({ directory: await tempDir(t as never, "slack-anew-"), channel: "slack", text: slackText, bot: async () => "app1", name: async () => "acme", cards: async () => [], shown: async x => x, token: () => `tok${replies.length}`, answer: async () => { throw new CardChanged(q as never); }, threadOf: (route, ts) => route.replyTo ?? ts,
    ...slackAsks({ answersCount: async () => counts, link: async id => `https://app.example.com/${id}`, reply: async (text, _key, _by, _root, buttons) => { replies.push({ text, buttons: buttons.map(b => b.text) }); return { sent: true, ts: `1700000600.00000${replies.length}` }; }, edit: async () => undefined }) });
  const asks = [{ workspaceId: "ws-1", questionId: "Q1" }];
  await d.forward({ chatId: FAKE_DM, bot: "app1", replyTo: null, asks } as SlackAsk, "a1", "ws-1", q as never);
  counts = false; await d.press(FAKE_DM, "qa:tok0:A");
  assert.deepEqual(replies.map(r => r.buttons.length), [2, 0]); assert.match(replies[1]!.text, /Answers here don't count yet/);
  assert.deepEqual(((await d.lastOf("ws-1", "Q1"))!.route as SlackAsk).asks, asks);
});
