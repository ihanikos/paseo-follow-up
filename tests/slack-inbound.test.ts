// The developer's Slack DMs into Follow-up (docs/channels.md#slack): batched, delivered once by key, answers in the
// thread, every reply to the Assistant with what the thread's agents said (everything-goes-to-the-assistant). Against the local fake; every id and string is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { threadOf, type ChannelAuthor } from "../shared/channel";
import { ownWords } from "../shared/agent-text.mjs";
import type { SlackMessage } from "../server/slack";
import { slackApi } from "../server/slack-api";
import { SlackInbound, messageBlocks } from "../server/slack-inbound";
import { FAKE_DEVELOPER, fakeSlack, type FakeSlack } from "./support/fake-slack";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

const DM = "D0ACMEDM01";
let n = 0;
const msg = (text: string, o: Partial<SlackMessage> = {}): SlackMessage => {
  const ts = o.ts ?? `1700000${String(++n).padStart(3, "0")}.000100`;
  return { channel: "slack", key: `ev:Ev${ts}`, dm: DM, ts, threadTs: null, user: FAKE_DEVELOPER, text, at: Date.now(), ...o };
};

async function rig(t: { after(fn: () => unknown): void }, fake: FakeSlack, o: { app?: string; fail?: () => boolean; quietMs?: number; firstMs?: number; member?: () => string | null; filter?: (text: string) => string | null; write?: (path: string, text: string) => Promise<void> } = {}) {
  const dir = await tempDir(t as never, "slack-in-");
  const delivered: { text: string; key: string }[] = [];
  const api = slackApi({ token: fake.botToken, base: fake.base });
  let app = o.app ?? "appkey1";
  const make = () => new SlackInbound({
    directory: join(dir, "slack"), app: async () => app, withApi: fn => fn(api),
    deliver: async (text, key) => { if (o.fail?.()) throw new Error("queue down"); if (!delivered.some(d => d.key === key)) delivered.push({ text, key }); },
    filter: o.filter ?? (text => text.includes("SECRET") ? null : text),
    quietMs: o.quietMs ?? 200, firstMs: o.firstMs ?? 20, retryMs: 20,
    ...(o.member ? { member: async () => o.member!() } : {}), ...(o.write ? { write: o.write } : {}),
  });
  const inbound = make();
  t.after(() => inbound.stop());
  return { dir, inbound, delivered, make, setApp: (a: string) => { app = a; } };
}

test("slack inbound: a lone DM goes to the Assistant once, framed as a Slack message", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const r = await rig(t, fake);
  const m = msg("is the acme deploy green?");
  await r.inbound.message(m);
  await r.inbound.message(m);
  await until(() => r.delivered.length === 1, "the batch delivered");
  assert.match(r.delivered[0].text, /is the acme deploy green\?/);
  assert.ok(r.delivered[0].text.includes(`\n\n[thread] Slack thread ${m.ts}\n\nis the acme`), "the thread by its id, its own words not said twice");
  assert.match(r.delivered[0].text, /slack_send/);
  assert.equal(r.delivered[0].key, `slack:appkey1:${DM}:${m.ts}-${m.ts}`);
  assert.deepEqual(await r.inbound.pending(), { items: 0, batches: 0 });
});

test("slack inbound: a stream of thoughts within the quiet window is one input", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const r = await rig(t, fake, { quietMs: 150 });
  await r.inbound.message(msg("first thought"));
  await r.inbound.message(msg("second thought"));
  await r.inbound.message(msg("third thought"));
  await until(() => r.delivered.length === 1, "one batch");
  assert.match(r.delivered[0].text, /first thought[\s\S]*second thought[\s\S]*third thought/);
});

test("slack inbound: a failed delivery retries the same frozen batch under the same key", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  let fails = 2;
  const r = await rig(t, fake, { fail: () => fails-- > 0 });
  const m = msg("retry me");
  await r.inbound.message(m);
  await until(() => r.delivered.length === 1, "delivered after retries");
  assert.equal(r.delivered[0].key, `slack:appkey1:${DM}:${m.ts}-${m.ts}`);
});

test("slack inbound (everything-goes-to-the-assistant): a waiting message is saved with its target, which a version before 2.11.0 reads after a rollback", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  let down = true;
  const r = await rig(t, fake, { firstMs: 120, fail: () => down });
  const saved = async () => JSON.parse(await readFile(join(r.dir, "slack", "inbound.json"), "utf8"));
  await r.inbound.message(msg("keep me"));
  assert.deepEqual((await saved()).items.map((i: { target: unknown }) => i.target), [{ kind: "assistant" }], "still collecting");
  await until(async () => (await saved()).batches.length === 1, "the frozen batch");
  const [batch] = (await saved()).batches;
  assert.deepEqual([batch.target, ...batch.items.map((i: { target: unknown }) => i.target)], [{ kind: "assistant" }, { kind: "assistant" }]);
  down = false;
  await until(() => r.delivered.length === 1, "delivered once it can");
});

test("slack inbound: a restart resumes a frozen batch without losing or repeating it", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  let down = true;
  const r = await rig(t, fake, { fail: () => down });
  await r.inbound.message(msg("survive a restart"));
  await until(async () => (await r.inbound.pending()).batches === 1, "frozen");
  r.inbound.stop();
  down = false;
  const again = r.make(); t.after(() => again.stop());
  await again.start();
  await until(() => r.delivered.length === 1, "delivered after the restart");
});

test("slack inbound: answers go in the thread at most once per key, and a reply there brings the agent's words to the Assistant once", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const r = await rig(t, fake);
  const first = msg("how is the acme-api PR?");
  await r.inbound.message(first);
  await until(() => r.delivered.length === 1, "first delivered");
  const agent: ChannelAuthor = { kind: "agent", agentId: "agent-acme-1", label: "acme-api", workspace: "ws-acme" };
  const sent = await r.inbound.reply("*Green*, merging soon.", "answer-1", agent);
  assert.equal(sent.sent, true);
  const again = await r.inbound.reply("*Green*, merging soon.", "answer-1", agent);
  assert.equal(again.duplicate, true);
  const posts = fake.posts();
  assert.equal(posts.length, 1, "once per key");
  assert.equal(posts[0].body.thread_ts, first.ts, "in the thread of the message it answers");
  assert.equal(posts[0].body.channel, DM);

  await r.inbound.message(msg("ship it", { threadTs: first.ts }));
  await until(() => r.delivered.length === 2, "the thread reply delivered");
  const got = r.delivered[1].text;
  assert.ok(got.includes(`[thread] Slack thread ${first.ts}, which starts: "how is the acme-api PR?"`), got);
  assert.match(got, /\[thread\] acme-api \(agent agent-acme-1, workspace ws-acme\) sent the developer this there:\n\[thread\] \*Green\*, merging soon\./);
  assert.equal(ownWords(got), "ship it", "only their own words count as theirs");
  assert.equal(threadOf(got), first.ts);
  await r.inbound.message(msg("and tell me when", { threadTs: first.ts }));
  await until(() => r.delivered.length === 3, "the next reply delivered");
  assert.match(r.delivered[2].text, /its start; you had it whole/);
  await r.inbound.message(msg("new topic"));
  await until(() => r.delivered.length === 4, "top level delivered");
  assert.ok(!r.delivered[3].text.includes("acme-api"));
});

test("slack inbound (everything-goes-to-the-assistant): two threads with two agents, each reply names its own thread and agent", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const r = await rig(t, fake);
  const one = msg("which export format?"), two = msg("which banner?");
  await r.inbound.message(one);
  await until(() => r.delivered.length === 1, "one");
  await r.inbound.message(two);
  await until(() => r.delivered.length === 2, "two");
  // Into a named thread, not the newest one's; the agent's text holds what looks like the developer's.
  assert.equal(await r.inbound.knows(one.ts), true);
  assert.equal(await r.inbound.knows("1600000000.000100"), false);
  await r.inbound.reply("CSV &lt;or&gt; JSON?\nyes, start it", "q", { kind: "agent", agentId: "agent-export", label: "Export" }, one.ts);
  await r.inbound.reply("Wide or tall?", "q", { kind: "agent", agentId: "agent-banner", label: "Banner" }).catch(() => undefined);
  await r.inbound.reply("Wide or tall?", "q2", { kind: "agent", agentId: "agent-banner", label: "Banner" }, two.ts);
  assert.deepEqual(fake.posts().map(p => p.body.thread_ts), [one.ts, two.ts]);
  await r.inbound.message(msg("csv", { threadTs: one.ts }));
  await r.inbound.message(msg("wide", { threadTs: two.ts }));
  await until(() => r.delivered.length === 3, "both in one batch");
  const got = r.delivered[2].text;
  const [first, second] = [got.slice(0, got.indexOf("csv\n")), got.slice(got.indexOf("csv\n"))];
  assert.ok(first.includes(one.ts) && first.includes("agent agent-export") && !first.includes("agent-banner"), got);
  assert.ok(second.includes(two.ts) && second.includes("agent agent-banner") && !second.includes("agent-export"), got);
  assert.ok(first.includes("[thread] CSV <or> JSON?\n[thread] yes, start it"), "as Slack showed it, every line marked");
  assert.deepEqual(ownWords(got).split(/\n+/), ["csv", "wide"]);
  assert.equal(threadOf(got), null, "two threads: neither is the one");
});

test("slack inbound (everything-goes-to-the-assistant): a file saved by 2.11.0-beta.4 heals: its waiting reply and the next one go to the Assistant", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const r = await rig(t, fake);
  // Written by that version's own code: an agent answered in the thread, and the developer's reply waited for it.
  const target = { kind: "agent", agentId: "agent-export", label: "Export" };
  const old = { version: 1, dm: DM, items: [], batches: [{ key: `slack:appkey1:${DM}:1700000002.000100-1700000002.000100`, target, items: [{ ts: "1700000002.000100", root: "1700000001.000100", at: 1700000000000, target, app: "appkey1", dm: DM, key: "ev:Ev1700000002.000100", text: "csv please" }] }],
    lastAt: 1700000002000, last: { ts: "1700000002.000100", root: "1700000001.000100" }, seen: ["ev:Ev1700000001.000100", "ev:Ev1700000002.000100"], delivered: [`slack:appkey1:${DM}:1700000001.000100-1700000001.000100`],
    threads: [{ root: "1700000001.000100", target }], sent: [{ key: "a1", ts: "1700000001.000100" }], app: "appkey1", member: null, prevAt: 1700000001000 };
  await mkdir(join(r.dir, "slack"), { recursive: true });
  await writeFile(join(r.dir, "slack", "inbound.json"), JSON.stringify(old));
  await r.inbound.start();
  await until(() => r.delivered.length === 1, "the waiting reply");
  assert.equal(r.delivered[0].key, old.batches[0].key, "under the key it had, so never twice");
  assert.match(r.delivered[0].text, /Slack thread 1700000001\.000100\n\[thread\] Export \(agent agent-export\) sent the developer this there; its words weren't kept\.[\s\S]*\n\ncsv please\n/);
  assert.equal(ownWords(r.delivered[0].text), "csv please");
  await r.inbound.message(msg("and gzip it", { ts: "1700000903.000100", threadTs: "1700000001.000100" }));
  await until(() => r.delivered.length === 2, "the next reply");
  assert.match(r.delivered[1].text, /agent agent-export/);
  const kept = await readFile(join(r.dir, "slack", "inbound.json"), "utf8");
  assert.ok(!kept.includes('"kind":"agent"'), "the old pointers are gone from the file");
});

test("slack inbound: the filter can drop an answer, and nothing is sent before the developer wrote", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const r = await rig(t, fake);
  await assert.rejects(r.inbound.reply("hello", "k0", { kind: "assistant" }), /hasn't written/);
  await r.inbound.message(msg("hi"));
  const dropped = await r.inbound.reply("the SECRET is here", "k1", { kind: "assistant" });
  assert.equal(dropped.filtered, true);
  assert.equal(fake.posts().length, 0);
});

test("slack inbound: a send hands back the words and labels that went, once: rules changed meanwhile don't touch them", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  let rules = (body: string): string | null => body === "Drop" ? null : body.replaceAll("acme", "[hidden]");
  const r = await rig(t, fake, { filter: body => rules(body) });
  await r.inbound.message(msg("hi"));
  const send = () => r.inbound.reply("*acme* is ready", "k1", { kind: "assistant" }, undefined, [{ text: "Ship acme", data: "qa:t:A", primary: true }, { text: "Drop", data: "qa:t:B" }]);
  const went = await send();
  rules = () => null;
  assert.deepEqual(went.read, { text: "*[hidden]* is ready", labels: [{ text: "Ship [hidden]", data: "qa:t:A" }] });
  const again = await send();
  assert.deepEqual([again.duplicate, again.read], [true, undefined]);
});

test("slack inbound: a file with no words gets one note that names it and goes nowhere", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const r = await rig(t, fake);
  const clip = msg("", { undelivered: ["an image (plan.png)"] });
  await r.inbound.message(clip);
  await r.inbound.message(clip);
  await until(() => fake.posts().length === 1, "the note");
  assert.equal(fake.posts()[0].body.text, "An image (plan.png) didn't arrive: only text, images and one voice clip of your own per message reach Follow-up from Slack.");
  assert.equal(fake.posts()[0].body.thread_ts, clip.ts);
  assert.equal(r.delivered.length, 0);
});

test("slack inbound: another app's state never carries over", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const r = await rig(t, fake);
  const m = msg("before the switch");
  await r.inbound.message(m);
  await until(() => r.delivered.length === 1, "delivered");
  r.setApp("appkey2");
  assert.equal(await r.inbound.dm(), null, "that DM is with the other app");
  await assert.rejects(r.inbound.reply("x", "k", { kind: "assistant" }), /hasn't written/);
});

test("slack inbound: buttons are an actions row with capped labels", () => {
  const blocks = messageBlocks("Pick one", [{ text: "A".repeat(90), data: "qa:tok:a" }, { text: "Later", data: "qa:tok:b" }]);
  assert.equal(blocks.length, 2);
  const els = (blocks[1] as { elements: { text: { text: string }; value: string }[] }).elements;
  assert.equal(els[0].text.text.length, 75);
  assert.equal(els[1].value, "qa:tok:b");
});

test("slack inbound: a press reaches the decisions once, and a refusal goes in the decision's thread", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t as never, "slack-in-");
  const pressed: string[] = [];
  const api = slackApi({ token: fake.botToken, base: fake.base });
  const inbound = new SlackInbound({
    directory: join(dir, "slack"), app: async () => "appkey1", withApi: fn => fn(api), deliver: async () => undefined,
    decide: { press: async (_dm, value) => { pressed.push(value); return pressed.length > 1 ? "Already answered." : "Sent: A"; }, claims: async () => false, typed: async () => null },
  });
  t.after(() => inbound.stop());
  const press = { channel: "slack" as const, key: "in:trig1", dm: DM, ts: "1700000999.000100", user: FAKE_DEVELOPER, value: "qa:tok:A" };
  await inbound.press(press);
  await inbound.press(press);
  assert.deepEqual(pressed, ["qa:tok:A"], "once per press");
  assert.equal(fake.posts().length, 0, "an accepted press says nothing (the message is rewritten instead)");
  await inbound.press({ ...press, key: "in:trig2" });
  assert.equal(fake.posts().length, 1);
  assert.equal(fake.posts()[0].body.thread_ts, press.ts);
  assert.equal(fake.posts()[0].body.text, "Already answered.");
});

test("slack inbound: answers go only to the line's member: another member set since gets nothing until they write (CWE-863)", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  let member: string | null = FAKE_DEVELOPER;
  const r = await rig(t, fake, { member: () => member });
  await r.inbound.message(msg("from the first member"));
  await until(() => r.delivered.length === 1, "delivered");
  member = "U0ACMEOTH9";
  await assert.rejects(r.inbound.reply("private agent output", "k-after-switch", { kind: "assistant" }), /hasn't written/, "never to the member before");
  assert.equal(fake.posts().length, 0);
  await r.inbound.message(msg("the old member writes again"));
  await r.inbound.press({ channel: "slack", key: "in:old-press", dm: DM, ts: "1700000999.000100", user: FAKE_DEVELOPER, value: "qa:tok:A" });
  assert.deepEqual(await r.inbound.pending(), { items: 0, batches: 0 }, "the old member's DM is ignored here too");
  assert.equal(r.delivered.length, 1);
  const theirs = "D0ACMEDM02";
  await r.inbound.message(msg("the new member writes", { user: "U0ACMEOTH9", dm: theirs }));
  const sent = await r.inbound.reply("hello", "k-new", { kind: "assistant" });
  assert.equal(sent.sent, true);
  assert.equal(fake.posts()[0].body.channel, theirs);
});

test("slack inbound: a press from anyone but the member never reaches the decisions", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t as never, "slack-in-");
  const pressed: string[] = [];
  const api = slackApi({ token: fake.botToken, base: fake.base });
  const inbound = new SlackInbound({
    directory: join(dir, "slack"), app: async () => "appkey1", member: async () => FAKE_DEVELOPER, withApi: fn => fn(api), deliver: async () => undefined,
    decide: { press: async (_dm, value) => { pressed.push(value); return null; }, claims: async () => true, typed: async (_dm, _t, text) => { pressed.push(text); return null; } },
  });
  t.after(() => inbound.stop());
  await inbound.press({ channel: "slack", key: "in:x1", dm: DM, ts: "1700000999.000100", user: "U0ACMEOTH9", value: "qa:tok:A" });
  await inbound.message(msg("B", { user: "U0ACMEOTH9" }));
  assert.deepEqual(pressed, []);
  await inbound.press({ channel: "slack", key: "in:x2", dm: DM, ts: "1700000999.000100", user: FAKE_DEVELOPER, value: "qa:tok:A" });
  assert.deepEqual(pressed, ["qa:tok:A"]);
  await inbound.press({ channel: "slack", key: "in:x3", dm: DM, ts: "1700000999.000100", user: FAKE_DEVELOPER, value: "undo:d-1" });
  assert.deepEqual(pressed, ["qa:tok:A", "undo:d-1"], "Undo under a start's line too");
});

test("slack inbound: long text is split into sections, never cut, and 26 options are all pressable", () => {
  const text = Array.from({ length: 700 }, (_, i) => `word${i}`).join(" ") + "\n" + "x".repeat(4000);
  const buttons = Array.from({ length: 26 }, (_, i) => ({ text: `Option ${String.fromCharCode(65 + i)}`, data: `qa:tok:${String.fromCharCode(65 + i)}` }));
  const blocks = messageBlocks(text, buttons) as { type: string; text?: { text: string }; elements?: { action_id: string; value: string }[] }[];
  const sections = blocks.filter(b => b.type === "section");
  assert.ok(sections.length >= 3);
  assert.ok(sections.every(b => b.text!.text.length <= 3000));
  assert.equal(sections.map(b => b.text!.text).join("").replace(/[\n ]/g, ""), text.replace(/[\n ]/g, ""), "every character is shown");
  const rows = blocks.filter(b => b.type === "actions");
  assert.deepEqual(rows.map(r => r.elements!.length), [25, 1]);
  const ids = rows.flatMap(r => r.elements!.map(e => e.action_id));
  assert.equal(new Set(ids).size, 26, "action ids unique in the message");
  assert.equal(rows[1].elements![0].value, "qa:tok:Z");
});

test("slack inbound: a decision answer cut off by an exit runs again when the envelope is replayed, and only once meanwhile", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t as never, "slack-in-");
  const api = slackApi({ token: fake.botToken, base: fake.base });
  const typed: string[] = [];
  let hang = true;
  const make = () => new SlackInbound({
    directory: join(dir, "slack"), app: async () => "appkey1", withApi: fn => fn(api), deliver: async () => undefined,
    decide: { press: async () => null, claims: async () => true, typed: async (_dm, _t, text) => { typed.push(text); if (hang) await new Promise(() => undefined); return null; } },
  });
  const first = make();
  const m = msg("A");
  void first.message(m);
  await until(() => typed.length === 1, "the first try started");
  await first.message(m);
  assert.equal(typed.length, 1, "a duplicate while it runs is a duplicate");
  first.stop(); // the worker exits before the answer finished
  hang = false;
  const again = make(); t.after(() => again.stop());
  await again.message(m);
  assert.equal(typed.length, 2, "the replay runs it again");
  await again.message(m);
  assert.equal(typed.length, 2, "finished: a later replay is a duplicate");
});

test("slack inbound: a message Slack took stays sent when the save after it fails", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  let failNext = false;
  const r = await rig(t, fake, { write: async (path, text) => { if (failNext) { failNext = false; throw new Error("disk full"); } const { writeFileAtomic } = await import("../server/atomic-write"); await writeFileAtomic(path, text, { mkdir: true }); } });
  await r.inbound.message(msg("hi"));
  failNext = true;
  const sent = await r.inbound.reply("answer", "k-save", { kind: "assistant" });
  assert.equal(sent.sent, true);
  const again = await r.inbound.reply("answer", "k-save", { kind: "assistant" });
  assert.equal(again.duplicate, true);
  assert.equal(fake.posts().length, 1, "posted once");
});

test("slack inbound: callers that arrive while the state loads share one load", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const r = await rig(t, fake);
  await r.inbound.message(msg("saved first"));
  r.inbound.stop();
  const fresh = r.make(); t.after(() => fresh.stop());
  const read = (fresh as unknown as { read(): Promise<unknown> }).read.bind(fresh);
  const [a, b] = await Promise.all([read(), read()]);
  assert.equal(a, b, "one state object");
});

test("slack inbound: messages collected under one app never merge with the next app's", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const r = await rig(t, fake, { quietMs: 150 });
  const one = msg("under the first app");
  await r.inbound.message(one);
  r.setApp("appkey2");
  const two = msg("under the second app", { dm: "D0ACMEDM02" });
  await r.inbound.message(two);
  await until(() => r.delivered.length === 2, "two batches");
  assert.deepEqual(r.delivered.map(d => d.key).sort(), [`slack:appkey1:${DM}:${one.ts}-${one.ts}`, `slack:appkey2:D0ACMEDM02:${two.ts}-${two.ts}`]);
});

test("slack-link-opens-the-chat: the DM is only this app's and this member's, and a state from before members were kept still counts", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  let member: string | null = null;
  const r = await rig(t, fake, { member: () => member });
  await r.inbound.message(msg("hello"));
  assert.equal(await r.inbound.dm(), null, "no member: nobody's DM");
  member = FAKE_DEVELOPER;
  await r.inbound.message(msg("hello again"));
  assert.equal(await r.inbound.dm(), DM);
  r.setApp("appkey2");
  assert.equal(await r.inbound.dm(), null, "another app: that DM isn't with it");
  r.setApp("appkey1");
  assert.equal(await r.inbound.dm(), DM, "asking changed nothing");
  await until(() => r.delivered.length > 0, "delivered");
  r.inbound.stop();
  const file = join(r.dir, "slack", "inbound.json"), saved = JSON.parse(await readFile(file, "utf8"));
  delete saved.member; await writeFile(file, JSON.stringify(saved));
  const again = r.make(); t.after(() => again.stop());
  assert.equal(await again.dm(), DM);
});
