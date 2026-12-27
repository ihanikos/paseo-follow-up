// Telegram's card in Settings as it is drawn (docs/channels.md#settings-and-tools), under the phone's native stand-in
// with the worker's answers faked. Every name and token is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { serviceRow } from "./support/service-row";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { until } from "./support/until";
import type { TelegramPaste, TelegramStatus } from "../shared/channel";

const { TelegramSettings } = await import("../client/telegram-settings");
const { rpc, rpcCalls } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: any) => unknown }; rpcCalls: { name: string; input: any }[] };

const TOKEN = `9999:${"q7".repeat(16)}`;
const REFUSED = "Telegram refused this token.";
const off: TelegramStatus = { connected: false, bot: null, paired: [], pairing: null, code: null, dropped: 0, transport: { state: "off", failures: 0, lastError: null, lastOkAt: null, retryInMs: null }, redaction: { enable_redaction: false, rules: [] }, reactions: true, questions: false, privacy: "" };

async function card(status: TelegramStatus, paste: TelegramPaste) {
  rpcCalls.length = 0;
  rpc.reply = name => name === "follow.telegram-token" ? { paste, status } : status;
  let r!: Rendered;
  await act(() => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(serviceRow(TelegramSettings), { theme, compact: false }))); });
  const all = (f: (n: TestNode) => boolean) => r.root.findAll(n => typeof n.type !== "string" && f(n));
  const shows = (words: string) => all(n => n.props.children === words).length > 0;
  const control = (label: RegExp) => all(n => typeof n.props.onPress === "function" && label.test(String(n.props.accessibilityLabel ?? n.props.title ?? n.props.actionLabel ?? "")));
  const seen = (what: string, check: () => boolean) => until(async () => { await act(async () => { await new Promise(res => setImmediate(res)); }); return check(); }, what);
  const press = async (label: RegExp, nth = 0) => { await seen(String(label), () => control(label).length > 0); await act(async () => { await control(label).at(nth)!.props.onPress(); }); };
  const box = () => all(n => typeof n.props.onChangeText === "function" && n.props.secureTextEntry)[0]!;
  const type = (v: string) => act(async () => { box().props.onChangeText(v); });
  return { shows, press, seen, box, type, unmount: () => act(() => r.unmount()) };
}

test("telegram card: what was said about a token goes when the box is edited, not when the check empties it", async () => {
  const c = await card(off, { ok: false, retry: false, problem: REFUSED, fix: null });
  try {
    await c.press(/^Set up: Telegram$/);
    await c.seen("the box", () => !!c.box());
    await c.type(TOKEN);
    await c.seen("the refusal", () => c.shows(REFUSED));
    assert.equal(c.box().props.value, "", "emptied with the answer");
    await c.type(""); // an app that reports the emptying as a change
    assert.ok(c.shows(REFUSED), "and the answer stays");
    await c.type("9");
    assert.ok(!c.shows(REFUSED), "typing another one starts clean");
  } finally { await c.unmount(); }
});

test("telegram card: Remove sends the pairing it stands beside, not the name two people can share", async () => {
  const c = await card({ ...off, connected: true, bot: "@acme_assistant_bot", paired: [{ name: "Alice", at: 1_700_000_000_001 }, { name: "Alice", at: 1_700_000_000_002 }], transport: { ...off.transport, state: "polling" } }, { ok: true, retry: false, problem: null, fix: null });
  try {
    await c.seen("the box to go", () => c.shows("Telegram")); // its row stays open from the setup before
    await c.press(/^Details$/);
    await c.seen("both people", () => c.shows("Alice"));
    const sent = () => rpcCalls.filter(x => x.name === "follow.telegram-act").map(x => x.input);
    await c.press(/^Remove: Alice$/, -1);
    await c.seen("the change", () => sent().length === 1);
    assert.deepEqual(sent(), [{ action: "unpair", who: "1700000000002" }]);
  } finally { await c.unmount(); }
});

test("telegram card: until its status is read the row is in neither list, so it never offers Set up for a line that works", async () => {
  let answer!: () => void; const read = new Promise<void>(res => { answer = res; });
  const connected: TelegramStatus = { ...off, connected: true, bot: "@acme_assistant_bot", paired: [{ name: "Alice", at: 1_700_000_000_001 }], transport: { ...off.transport, state: "polling" } };
  rpc.reply = async () => { await read; return connected; };
  let r!: Rendered;
  await act(() => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(serviceRow(TelegramSettings), { theme, compact: false }))); });
  const rows = () => r.root.findAll(n => typeof n.type === "string" && n.props.testID === "telegram-row").length;
  try {
    assert.equal(rows(), 0, "nothing to press before the answer");
    answer();
    await until(async () => { await act(async () => { await new Promise(res => setImmediate(res)); }); return rows() > 0; }, "the row");
    assert.equal(r.root.findAll(n => n.props.testID === "telegram-set-up").length, 0, "it comes up connected");
  } finally { await act(() => r.unmount()); }
});

test("telegram card: a bot nobody pressed Start with says a step is left, never a plain Connected", async () => {
  const c = await card({ ...off, connected: true, bot: "@acme_assistant_bot", transport: { ...off.transport, state: "polling" } }, { ok: true, retry: false, problem: null, fix: null } as unknown as TelegramPaste);
  try { await c.seen("the line", () => c.shows("Connected to @acme_assistant_bot · one step left")); } finally { await c.unmount(); }
});
