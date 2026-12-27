// a-line-is-set-up-on-the-assistants-host, the cards in Settings (docs/channels.md#two-hosts): drawn under the phone's
// native stand-in on laptop's screen, while the Assistant runs on dev-box. Every host, name and token is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { serviceRow } from "./support/service-row";
import { writeOpen } from "../shared/settings-nav";
import { until } from "./support/until";
import { ASSISTANT_FLEET_CONTRACT } from "../shared/assistant-host";
import type { SlackStatus, TelegramStatus } from "../shared/channel";

const TelegramSettings = serviceRow((await import("../client/telegram-settings")).TelegramSettings);
const SlackSettings = serviceRow((await import("../client/slack-settings")).SlackSettings);
const { resetAssistantHost, useAssistantFleet } = await import("../client/assistant-host");
type Copy = import("../client/assistant-host").AssistantCopy;
const { rpc, rpcCalls } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: any) => unknown }; rpcCalls: { name: string; input: any }[] };

const TOKEN = `9999:${"q7".repeat(16)}`;
const off: TelegramStatus = { connected: false, bot: null, paired: [], pairing: null, code: null, dropped: 0, transport: { state: "off", failures: 0, lastError: null, lastOkAt: null, retryInMs: null }, redaction: { enable_redaction: false, rules: [] }, reactions: true, questions: false, privacy: "" };
const on: TelegramStatus = { ...off, connected: true, bot: "@acme_assistant_bot", paired: [{ name: "Alice", at: 1 }], transport: { ...off.transport, state: "polling" } };
const slackOn = { connected: true, team: { name: "Acme Example" }, user: "U0DANA0007", dmUrl: null, dmLink: null, code: null, answer: null, dropped: 0, aacVoice: null, homeScreen: null, setup: null,
  tokens: { app: "kept", bot: "kept", why: null, pages: { appLevelTokens: "https://example.com/a", oauth: "https://example.com/a" } }, transport: { state: "connected", failures: 0, lastError: null, lastOkAt: 1, retryInMs: null } } as unknown as SlackStatus;
type Host = { telegram?: TelegramStatus; slack?: SlackStatus | null; fails?: boolean };

async function screen(card: unknown, dev: Host | null, lap: Host) {
  resetAssistantHost(); rpcCalls.length = 0;
  for (const id of ["brief.slack", "brief.slack:srv-lap", "brief.telegram", "brief.telegram:srv-lap"]) writeOpen(id, true);
  const calls: { host: string; name: string; input: any }[] = [];
  const answer = (host: string, h: Host) => async (name: string, input: any) => {
    if (name === "follow.fleet-facts") return { contract: ASSISTANT_FLEET_CONTRACT, assistant: null, sourcesSetUp: false, tracked: host === "dev-box" ? 9 : 1, fleet: null, retired: null };
    if (name.startsWith("follow.fleet-rows")) return { rows: [], outbox: [] };
    if (name === "follow.set-fleet") return { runsHere: host === "dev-box", retired: false };
    calls.push({ host, name, input });
    if (h.fails && name !== "follow.telegram-status") throw new Error("The connection to dev-box closed.");
    if (name === "follow.features") return { features: [{ id: "slack", on: !!h.slack }] };
    if (input.action === "disconnect") { if (name === "follow.telegram-act") h.telegram = off; else h.slack = { ...slackOn, connected: false } as SlackStatus; }
    return name.startsWith("follow.slack") ? h.slack : name === "follow.telegram-token" ? { paste: { ok: true, retry: false, problem: null, fix: null }, status: on } : h.telegram ?? off;
  };
  const mine = answer("laptop", lap);
  rpc.reply = mine;
  const copy = (hostId: string, label: string, run: ReturnType<typeof answer>): Copy => ({ hostId, label, online: true, key: hostId, rpc: ((c: { name: string }, input: unknown) => run(c.name, input)) as unknown as Copy["rpc"] });
  const lapCopy = copy("srv-lap", "laptop", mine), devCopy = copy("srv-dev", "dev-box", answer("dev-box", dev ?? {}));
  const all = (status: string) => [{ serverId: "srv-lap", label: "laptop", status: "online" }, { serverId: "srv-dev", label: "dev-box", status }];
  // What Settings' host line does around the cards: it knows the hosts and settles where the Assistant is.
  const Fleet = ({ hosts, copies }: { hosts: ReturnType<typeof all>; copies: Copy[] }) => { useAssistantFleet(hosts, copies); return null; };
  const client = testQueryClient();
  const page = (hosts: ReturnType<typeof all>, copies: Copy[]) => createElement(QueryClientProvider, { client }, createElement(Fleet, { hosts, copies }), createElement(card, { theme, compact: false }));
  let r!: Rendered;
  await act(async () => { r = create(dev ? page(all("online"), [devCopy, lapCopy]) : page(all("online").slice(0, 1), [lapCopy])); });
  /** dev-box goes offline: Paseo takes its copy off the page. */
  const gone = () => act(async () => { r.update(page(all("offline"), [lapCopy])); });
  const every = (f: (n: TestNode) => boolean) => r.root.findAll(n => typeof n.type !== "string" && f(n));
  const words = () => every(n => typeof n.props.children === "string").map(n => n.props.children as string);
  const titles = () => [...new Set(every(n => typeof n.props.title === "string" && /^(Telegram|Slack)\b/.test(n.props.title)).map(n => n.props.title as string))];
  const seen = (what: string, check: () => boolean) => until(async () => { await act(async () => { await new Promise(res => setImmediate(res)); }); return check(); }, what);
  const control = (label: RegExp) => every(n => typeof n.props.onPress === "function" && label.test(String(n.props.accessibilityLabel ?? n.props.title ?? n.props.actionLabel ?? "")));
  const press = async (label: RegExp) => { await seen(String(label), () => control(label).length > 0); await act(async () => { await control(label)[0]!.props.onPress(); }); };
  const box = () => every(n => typeof n.props.onChangeText === "function" && n.props.secureTextEntry)[0];
  const flip = () => every(n => typeof n.props.onChange === "function" && n.props.accessibilityLabel === "Message your Assistant from Slack")[0]!.props.onChange as (on: boolean) => void;
  /** Opens the setup steps; the fold is kept from the test before. */
  const steps = async () => { await seen("the card", () => !!box() || control(/^Set up: /).length > 0); if (!box()) await press(/^Set up: /); await seen("the box", () => !!box()); };
  return { calls, flip, steps, gone, titles, words, seen, control, press, box, says: (w: string | RegExp) => words().some(x => typeof w === "string" ? x === w : w.test(x)),
    async close() { await act(() => r.unmount()); resetAssistantHost(); } };
}
const hosts = (s: { calls: { host: string; name: string }[] }, name: RegExp) => [...new Set(s.calls.filter(c => name.test(c.name)).map(c => c.host))];

test("with two hosts, the token pasted on laptop goes to dev-box, and the card names it", async () => {
  const s = await screen(TelegramSettings, {}, {});
  try {
    await s.steps();
    assert.deepEqual(s.titles(), ["Telegram"], "laptop has no line, so it has no card; the heading is the one Settings search looks for");
    assert.ok(s.says("On dev-box, where your Assistant runs."));
    await act(async () => { s.box()!.props.onChangeText(TOKEN); });
    await s.seen("connected", () => s.says(/^Connected\. @acme_assistant_bot answers only Alice$/));
    assert.deepEqual(hosts(s, /token/), ["dev-box"]);
  } finally { await s.close(); }
});

test("dev-box unreachable: the card says so, and the token is on no other host", async () => {
  const s = await screen(TelegramSettings, { fails: true }, {});
  try {
    await s.steps();
    await act(async () => { s.box()!.props.onChangeText(TOKEN); });
    await s.seen("the failure", () => s.says("Couldn't check it: The connection to dev-box closed."));
    assert.deepEqual(hosts(s, /token/), ["dev-box"], "tried there, never on laptop");
    await s.gone();
    await s.seen("offline", () => s.says("Your Assistant runs on dev-box, which is offline. Start Paseo there to set up Telegram."));
    assert.equal(s.box(), undefined, "no box to paste into, and what was in it is gone");
    assert.ok(!JSON.stringify(s.calls.filter(c => c.host === "laptop")).includes(TOKEN));
  } finally { await s.close(); }
  const slack = await screen(SlackSettings, { slack: null }, {});
  try {
    await slack.seen("dev-box's switch", () => slack.titles().join() === "Slack");
    await slack.gone();
    await slack.seen("offline", () => slack.says("Your Assistant runs on dev-box, which is offline. Start Paseo there to set up Slack."));
    assert.deepEqual(slack.calls.filter(c => c.host === "laptop" && !/features/.test(c.name)), []);
  } finally { await slack.close(); }
});

test("a line laptop already had stays, under laptop's name; once dev-box has one, one press ends it there", async () => {
  const lap: Host = { telegram: on };
  const s = await screen(TelegramSettings, {}, lap);
  try {
    await s.seen("both", () => s.titles().length === 2);
    assert.deepEqual(s.titles().sort(), ["Telegram", "Telegram on laptop"], "laptop's works, so it is under Connected; dev-box's is still to add");
    assert.ok(s.says("Your Assistant runs on dev-box now, so what you write to it here waits. Connect Telegram on dev-box, then disconnect this one."));
    assert.equal(s.control(/^Disconnect on laptop$/).length, 0);
    assert.deepEqual(s.calls.filter(c => c.name !== "follow.telegram-status"), [], "nothing is disconnected or moved by itself");
  } finally { await s.close(); }
  const both = await screen(TelegramSettings, { telegram: { ...on, transport: { ...on.transport, state: "conflict" } } }, lap);
  try {
    await both.seen("the other reader's name", () => both.says("laptop is reading @acme_assistant_bot's messages too. Telegram lets only one host do that."));
    await both.press(/^Disconnect on laptop$/);
    await both.seen("one card", () => both.titles().length === 1);
    assert.deepEqual(both.calls.filter(c => c.name === "follow.telegram-act").map(c => [c.host, c.input]), [["laptop", { action: "disconnect" }]]);
  } finally { await both.close(); }
});

test("Slack: the switch and the line are dev-box's, and laptop's own shows only while it's on", async () => {
  const s = await screen(SlackSettings, { slack: slackOn }, { slack: null });
  try {
    await s.seen("dev-box's line", () => s.says(/Acme Example/));
    assert.deepEqual([s.titles(), hosts(s, /slack-status/)], [["Slack"], ["dev-box"]]);
    await act(async () => { s.flip()(false); });
    assert.deepEqual(s.calls.filter(c => c.name === "follow.set-feature").map(c => [c.host, c.input]), [["dev-box", { id: "slack", on: false }]]);
  } finally { await s.close(); }
  const both = await screen(SlackSettings, { slack: null }, { slack: slackOn });
  try {
    await both.seen("laptop's line", () => both.titles().length === 2);
    await both.seen("where it goes", () => both.says(/^Your Assistant runs on dev-box now, so what you write to it here waits\. Connect Slack on dev-box/));
    assert.deepEqual(hosts(both, /slack-status/), ["laptop"], "dev-box's switch is off: nothing of its line is read");
  } finally { await both.close(); }
});

test("with one host nothing changes: the same words, and the calls it made before", async () => {
  for (const [card, title, name] of [[TelegramSettings, "Telegram", "follow.telegram-status"], [SlackSettings, "Slack", "follow.slack-status"]] as const) {
    const s = await screen(card, null, { telegram: on, slack: slackOn });
    try {
      await s.seen("connected", () => s.says(/^Connected\b/));
      assert.deepEqual(s.titles(), [title]);
      assert.ok(!s.words().some(w => /laptop|dev-box/.test(w)));
      assert.equal(s.calls.filter(c => c.name === name).length, 1);
      assert.deepEqual(s.calls.filter(c => c.name !== name && c.name !== "follow.features"), []);
    } finally { await s.close(); }
  }
});
