// Who has the Slack app (docs/channels.md#slack-one-owner): this line, or the Slack plugin. Two connections to one app lose
// messages to each other, so the record is asked before every connect, and there is none until somebody moves the app.
// Against the local fake; every id and token is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LineOwner } from "../server/line-owner";
import { createFileOnce, hardLinksWork } from "../server/line-owner/files";
import { SlackChannel, type SlackMessage } from "../server/slack";
import { dmEvent, FAKE_APP, FAKE_DEVELOPER, fakeSlack } from "./support/fake-slack";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

type T = { after(fn: () => unknown): void };
async function rig(t: T) {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t as never, "slack-owner-"), secrets = join(dir, "secrets"), record = join(dir, "slack-line");
  await mkdir(secrets, { recursive: true });
  const app_token_file = join(secrets, "SLACK_APP_TOKEN"), bot_token_file = join(secrets, "SLACK_BOT_TOKEN");
  await writeFile(app_token_file, fake.appToken); await writeFile(bot_token_file, fake.botToken);
  const clock = { ahead: 0 }, now = () => Date.now() + clock.ahead, got: SlackMessage[] = [], logs: string[] = [];
  const line = new SlackChannel({ directory: join(dir, "slack"), secretsDirectory: secrets, ownerDirectory: record, base: fake.base, now, log: l => logs.push(l),
    onMessage: async m => { got.push(m); }, socket: { backoff: { min: 20, max: 100 }, helloMs: 2_000 } });
  t.after(() => line.stop());
  const connect = () => line.connect({ app_token_file, bot_token_file, user: FAKE_DEVELOPER });
  return { fake, dir, record, line, got, logs, clock, connect, mine: new LineOwner({ directory: record, me: "follow-up", now }), plugin: new LineOwner({ directory: record, me: "slack", now }),
    opens: () => fake.calls.filter(c => c.method === "apps.connections.open").length, up: () => until(() => line.socket.status().state === "connected", "connected"),
    held: () => until(() => line.socket.status().held === true && fake.open() === 0, "held") };
}

test("one owner: without the Slack plugin nothing changes: the same calls, and no file or folder more", async t => {
  const r = await rig(t);
  await r.connect(); r.line.start(); await r.up();
  r.fake.push("events_api", dmEvent("hello"));
  await until(() => r.got.length === 1 && r.fake.acks().length === 1, "handled and acked");
  assert.deepEqual(r.fake.calls.map(c => c.method), ["auth.test", "apps.connections.open", "apps.connections.open"], "check both tokens, then connect");
  assert.equal(existsSync(r.record), false, "no record is written");
  // A save on its way has a temporary file for a moment.
  await until(async () => (await readdir(join(r.dir, "slack"))).sort().join() === "app-token,bot-token,inbox.json,line.json", "only the line's own files");
  assert.equal("held" in (await r.line.status()).transport, false, "the status says nothing new");
});

test("one owner: the Slack plugin's app is never connected to here, also after a restart, and the status says off", async t => {
  const r = await rig(t);
  await r.connect(); await r.plugin.claim(FAKE_APP);
  const before = r.opens();
  r.line.start(); await r.held();
  r.line.socket.wake(); await r.held();
  assert.equal(r.opens(), before, "Slack was never asked for a connection");
  // The wake-up looks at the record again before it says off.
  await until(async () => (await r.line.status()).transport.state === "off", "the status says off");
  assert.equal((await r.line.status()).connected, false);
  assert.equal(r.opens(), before, "nor after it looked again");
});

test("one owner: a move nobody confirmed ends by itself, and the line connects again", async t => {
  const r = await rig(t);
  await r.connect(); r.line.start(); await r.up();
  await r.mine.give(FAKE_APP, "slack", 400);
  r.line.socket.wake(); await r.held();
  await r.up();
  assert.equal(await r.plugin.confirm(FAKE_APP), false, "too late for the other one");
  assert.equal(r.fake.open(), 1);
});

test("one owner: a confirmed move stays, whatever the time", async t => {
  const r = await rig(t);
  await r.connect(); await r.mine.give(FAKE_APP, "slack", 300); assert.equal(await r.plugin.confirm(FAKE_APP), true);
  r.clock.ahead = 86_400_000;
  const before = r.opens();
  r.line.start(); await r.held();
  r.line.socket.wake(); await r.held();
  assert.equal(r.opens(), before);
});

test("one owner: an event that comes once the app is somebody else's is neither kept nor acked", async t => {
  const r = await rig(t);
  await r.connect(); await r.mine.claim(FAKE_APP);
  r.line.start(); await r.up();
  const first = r.fake.push("events_api", dmEvent("mine"));
  await until(() => r.fake.acks().includes(first), "acked");
  await r.plugin.claim(FAKE_APP);
  const second = r.fake.push("events_api", dmEvent("theirs"));
  await r.held();
  assert.equal(r.fake.acks().includes(second), false, "Slack sends it to whoever has the app");
  assert.deepEqual(r.got.map(m => m.text), ["mine"]);
  assert.equal((await readFile(join(r.dir, "slack", "inbox.json"), "utf8")).includes("theirs"), false);
});

test("one owner: while the app is tried here, the connection closes when the time is up unconfirmed", async t => {
  const r = await rig(t);
  await r.connect(); await r.plugin.give(FAKE_APP, "follow-up", 500);
  r.line.start(); await r.up();
  await r.held();
  assert.equal((await r.plugin.mayConnect(FAKE_APP, false)).may, true, "the plugin has it again");
});

test("one owner: a record that can't be read connects nobody, says so, and is asked again", async t => {
  const r = await rig(t);
  await r.connect(); await mkdir(r.record, { recursive: true }); await writeFile(join(r.record, `${FAKE_APP}.json`), "{");
  const before = r.opens();
  r.line.start();
  await until(() => r.line.socket.status().failures > 1, "tried again");
  assert.equal(r.opens(), before);
  assert.match((await r.line.status()).transport.lastError ?? "", /can't read who has this Slack app/);
  await r.mine.claim(FAKE_APP);
  await r.up();
});

test("one owner: what was taken before a move is still handled here after it", async t => {
  const r = await rig(t);
  await r.connect(); r.line.start(); await r.up();
  r.fake.push("events_api", dmEvent("before"));
  await until(() => r.fake.acks().length === 1, "acked");
  await r.line.stop();
  const journal = join(r.dir, "slack", "inbox.json"), j = JSON.parse(await readFile(journal, "utf8"));
  j.entries = [{ key: "ev:Ev0LATE0001", envelope: { envelope_id: "e", type: "events_api", payload: dmEvent("left over") }, tries: 0, state: "pending", at: 1 }];
  await writeFile(journal, JSON.stringify(j)); await r.plugin.claim(FAKE_APP);
  r.line.start(); await r.held();
  await until(() => r.got.some(m => m.text === "left over"), "handled");
});

test("one owner: a decision is there whole or not at all, also on a disk without hard links", async t => {
  const dir = await tempDir(t as never, "slack-once-"), path = join(dir, "a.decided");
  for (const code of ["EPERM", "ENOTSUP", "ENOSYS"]) {
    const no = async () => { throw Object.assign(new Error(code), { code }); };
    await assert.rejects(createFileOnce(path, "slack", no), /hard links/); await assert.rejects(hardLinksWork(dir, no), /hard links/);
    assert.deepEqual(await readdir(dir), []);
  }
  await hardLinksWork(dir); assert.deepEqual(await readdir(dir), []);
  assert.deepEqual([await createFileOnce(path, "slack"), await createFileOnce(path, "follow-up"), await readFile(path, "utf8")], [true, false, "slack"]);
});
