// Settings → Connections' list as it is drawn (docs/settings.md#connections), under the phone's native stand-in with the
// worker's answers faked. Every name is invented.
import test from "node:test";
import assert from "node:assert/strict";
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { serviceRow } from "./support/service-row";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { until } from "./support/until";
import type { SlackStatus, TelegramStatus } from "../shared/channel";
import type { BriefSource } from "../shared/brief-sources";

const { ConnectionsCategory } = await import("../client/connections");
const { InputRows } = await import("../client/morning-brief-settings");
const { OpenRow } = await import("../client/settings-rows");
const { SlackSettings } = await import("../client/slack-settings");
const { GithubSignIn } = await import("../client/github-signin");
const { writeOpen } = await import("../shared/settings-nav");
const { TelegramSettings } = await import("../client/telegram-settings");
const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown } };

const NONE = "Nothing yet. What you set up below moves up here.";
const box = { set: true, why: null };
const slack: SlackStatus = { connected: true, team: { id: "T0ACME", name: "Acme" }, app: "alice", user: "U0ALICE", dmLink: null, homeScreen: null, dropped: 0, aacVoice: "ready", dmUrl: null, setup: null, code: null, answer: null,
  tokens: { app: box, bot: box, why: null, pages: { appLevelTokens: "https://example.com/app", oauth: "https://example.com/oauth", install: "https://example.com/install" } },
  transport: { state: "connected", failures: 0, lastError: null, lastOkAt: null, retryInMs: null } } as unknown as SlackStatus;
const telegram = { connected: true, bot: "@acme_assistant_bot", paired: [{ name: "Alice", at: 1 }], pairing: null, code: null, dropped: 0, transport: { state: "polling", failures: 0, lastError: null, lastOkAt: null, retryInMs: null } } as unknown as TelegramStatus;
/** Which switches are on. */
const features = (on: Record<string, boolean>) => ({ features: Object.entries(on).map(([id, v]) => ({ id, label: id, on: v })) });

async function drawn(node: ReactNode) {
  let r!: Rendered;
  await act(() => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, node)); });
  const settle = () => act(async () => { await new Promise(res => setImmediate(res)); });
  const has = (testID: string) => r.root.findAll(n => typeof n.type === "string" && n.props.testID === testID).length > 0;
  const shows = (words: string | RegExp) => r.root.findAll(n => typeof n.type === "string" && [n.props.children].flat().some(x => typeof x === "string" && (typeof words === "string" ? x === words : words.test(x)))).length > 0;
  const seen = (what: string, check: () => boolean) => until(async () => { await settle(); return check(); }, what);
  const press = (label: RegExp) => act(async () => { await r.root.findAll(n => typeof n.type !== "string" && typeof n.props.onPress === "function" && label.test(String(n.props.accessibilityLabel ?? n.props.title ?? "")))[0]!.props.onPress(); });
  return { r, has, shows, seen, settle, press, unmount: () => act(() => r.unmount()) };
}

test("connections: a row keeps its id on every page of a long list", async () => {
  const source = (i: number, recipe: string | null): BriefSource => ({ id: `mcp:acme-${i}`, server: `acme-${i}`, recipe, kind: recipe ? "recipe" : "ask", label: `Acme ${i}`, on: !!recipe, asked: null, health: "ok", detail: null, adds: null, readAt: null }) as unknown as BriefSource;
  // Two of one kind on the first page, a third on the second.
  const rows = Array.from({ length: 60 }, (_, i) => source(i, i === 0 || i === 2 || i === 30 ? "linear" : null));
  const d = await drawn(createElement(InputRows, { theme, compact: false, rows, view: { queue: {} } as never, sources: { query: { data: { previewing: [] } }, change: { isPending: false, mutate() {} } } as never }));
  const ids = () => d.r.root.findAll(n => n.type === OpenRow as never).map(n => n.props.id as string);
  try {
    if (ids().length < 6) await d.press(/^Show all/);
    const first = ids();
    assert.equal(first[0], "brief.linear", "the first Linear has the id Settings search opens");
    assert.equal(first.filter(x => x === "brief.linear").length, 1);
    await d.press(/^Next page$/);
    const second = ids();
    assert.ok(second.length && !second.includes("brief.linear") && second.every(x => !first.includes(x)), "the second page's rows have their own");
    await d.press(/^Previous page$/);
    assert.deepEqual(ids(), first, "back on the first page nothing was renamed");
  } finally { await d.unmount(); }
});

test("connections: Slack stays out of Add until its switch has been read, on or off", async () => {
  for (const on of [true, false]) {
    let answer!: () => void; const read = new Promise<void>(res => { answer = res; });
    rpc.reply = async name => { if (name === "follow.features") { await read; return features({ slack: on }); } return name === "follow.slack-status" ? slack : {}; };
    const d = await drawn(createElement(serviceRow(SlackSettings), { theme, compact: false }));
    try {
      await d.settle();
      assert.ok(!d.has("slack-row"), "its switch is unread, not off");
      answer();
      await d.seen("the row", () => d.has("slack-row"));
      assert.equal(d.has("slack-set-up"), !on);
    } finally { await d.unmount(); }
  }
});

for (const [app, Card, row, setUp, status, up] of [["Slack", SlackSettings, "slack-row", "slack-set-up", "follow.slack-status", slack], ["Telegram", TelegramSettings, "telegram-row", "telegram-set-up", "follow.telegram-status", telegram]] as const) {
  const card = () => drawn(createElement(serviceRow(Card as typeof SlackSettings), { theme, compact: false }));
  test(`connections: ${app} is in neither list until its first read, then comes up connected`, async () => {
    let answer!: () => void; const read = new Promise<void>(res => { answer = res; });
    rpc.reply = async name => { if (name === "follow.features") return features({ slack: true }); if (name !== status) return {}; await read; return up; };
    const d = await card();
    try {
      await d.settle();
      assert.ok(!d.has(row), "nothing to press before the answer");
      answer();
      await d.seen("the row", () => d.has(row));
      assert.ok(!d.has(setUp), "never Set up");
    } finally { await d.unmount(); }
  });
  test(`connections: ${app}'s failed read is said on its row with a retry, never as Set up`, async () => {
    let tries = 0, answer!: () => void; const again = new Promise<void>(res => { answer = res; });
    rpc.reply = async name => { if (name === "follow.features") return features({ slack: true }); if (name !== status) return {}; if (!tries++) throw new Error("the worker is restarting"); await again; return up; };
    const d = await card();
    try {
      await d.seen("the failure", () => d.shows(/the worker is restarting/));
      assert.ok(d.has(row) && !d.has(setUp), "it may be connected");
      await d.press(/^(Try again|Retry)$/);
      await d.settle();
      assert.equal(tries, 2);
      assert.ok(d.shows(/the worker is restarting/) && !d.has(setUp), "the row stays while it is read again");
      answer();
      await d.seen("the connected row", () => !d.shows(/the worker is restarting/) && d.has(row));
      assert.ok(!d.has(setUp));
    } finally { await d.unmount(); }
  });
}

for (const [name, keyring, says] of [["a locked keyring", true, /keyring on dev-box is locked, unlock it.*Otherwise sign in again here/], ["no keyring for Paseo", false, /without access to its computer's keyring.*DBUS_SESSION_BUS_ADDRESS.*sign in here.*plain file on dev-box/]] as const) test(`connections: a gh that doesn't hand over its login says what to do, with Check again and Sign in: ${name}`, async () => {
  const sent: unknown[] = []; let step: unknown = null;
  rpc.reply = async (name, input) => {
    if (name === "follow.github-signin") { sent.push((input as { action: string }).action); return { login: "no-token", keyring, looking: false, computer: "dev-box", accounts: ["alice"], added: [{ login: "carol", lost: false }], step }; }
    return name === "follow.features" ? features({ slack: false, compass: false }) : Promise.reject(new Error("not read here"));
  };
  const d = await drawn(createElement(ConnectionsCategory, { theme, compact: false }));
  try {
    await d.seen("GitHub's row", () => d.shows(says));
    assert.equal(d.shows(/unlock/i), keyring, "unlocking is said only when it can help");
    assert.ok(d.shows("Sign in") && !d.shows(/refused/));
    assert.ok(d.shows("carol") && d.shows("Remove"), "an added account can always be removed");
    await d.press(/^Check again$/);
    await d.seen("the check", () => sent.includes("check"));
    assert.ok(!sent.includes("start"));
    step = { state: "code", add: false, code: "ACME-1234", minutes: 14, login: null, why: null };
    await d.press(/^Sign in$/);
    await d.seen("the code, and the account from before", () => sent.includes("start") && d.shows("ACME-1234") && d.shows("This computer was signed in as alice."));
  } finally { await d.unmount(); }
});

test("connections: under GitHub, each account only Follow-up uses has Remove, and one row adds another with the code in place", async () => {
  const asked: unknown[] = [], base = { login: "on", looking: false, computer: "dev-box", accounts: ["alice"], added: [{ login: "carol", lost: false }, { login: "dave", lost: true }], canAdd: "ok", putBack: null, step: null };
  let view: Record<string, unknown> = base;
  rpc.reply = async (_name, input) => { asked.push(input); return view; };
  writeOpen("brief.github", true);
  const shown = async (next: Record<string, unknown>, check: (d: Awaited<ReturnType<typeof drawn>>) => unknown) => {
    view = { ...base, ...next }; const d = await drawn(createElement(GithubSignIn, { theme, compact: true, place: "connected" }));
    try { await d.seen("the GitHub row", () => d.shows("Signed in as alice")); await check(d); } finally { await d.unmount(); }
  };
  const step = (state: string, more = {}) => ({ step: { state, add: true, code: null, minutes: null, login: null, why: null, ...more } });
  try {
    await shown({}, async d => {
      assert.ok(d.shows("Only Follow-up uses this account.") && d.shows(/^GitHub doesn't take this sign-in/) && d.shows("Only Follow-up uses it. Agents and your terminal keep this computer's own account."));
      asked.length = 0; await d.press(/^Remove carol$/); await d.press(/^Add$/);
      assert.deepEqual(asked.filter(x => (x as { action: string }).action !== "read"), [{ action: "remove", login: "carol" }, { action: "add" }]);
    });
    await shown(step("code", { code: "ACME-1234", minutes: 14 }), d => assert.ok(d.shows("ACME-1234") && d.shows(/^Only Follow-up on dev-box uses this account/) && !d.shows(/so agents there can use it too/)));
    // The browser is usually signed in to GitHub as the computer's own account: said before the button that goes there.
    const first = "On GitHub, first switch to the account you want to add.";
    await shown(step("code", { code: "ACME-1234", minutes: 14 }), d => assert.ok(d.shows(`${first} Already on this computer: alice.`)));
    view = { ...base, accounts: ["alice", "bob"], ...step("code", { code: "ACME-1234", minutes: 14 }) };
    const two = await drawn(createElement(GithubSignIn, { theme, compact: true, place: "connected" }));
    try { await two.seen("both accounts", () => two.shows(`${first} Already on this computer: alice, bob.`)); } finally { await two.unmount(); }
    view = { ...base, login: "signed-out", accounts: [], added: [], canAdd: null, step: { ...step("code", { code: "ACME-1234", minutes: 14 }).step, add: false } };
    const plain = await drawn(createElement(GithubSignIn, { theme, compact: true, place: "add" }));
    try { await plain.seen("the code", () => plain.shows("ACME-1234")); assert.ok(!plain.shows(/switch to the account/), "the computer's own sign-in has no other account to mix up"); } finally { await plain.unmount(); }
    // The computer's login stopped working while the code for another account waits: it is still that account's code.
    for (const login of ["no-token", "refused"]) {
      view = { ...base, login, accounts: [], canAdd: null, ...step("code", { code: "ACME-1234", minutes: 14 }) };
      const still = await drawn(createElement(GithubSignIn, { theme, compact: true, place: "add" }));
      try { await still.seen("the code", () => still.shows("ACME-1234")); assert.ok(still.shows(first) && still.shows(/^Only Follow-up on dev-box uses this account/) && !still.shows(/so agents there can use it too/), login); } finally { await still.unmount(); }
    }
    await shown(step("already", { login: "alice" }), d => assert.ok(d.shows(/^alice is already signed in on this computer/)));
    await shown(step("done", { login: "carol" }), d => assert.ok(!d.shows(/^Signed in to GitHub/) && d.has("github-on"), "the row keeps the computer's own accounts"));
    await shown({ canAdd: "old" }, d => assert.ok(d.shows(/^Needs a newer GitHub CLI/) && d.shows("How to update")));
    await shown({ canAdd: null }, d => assert.ok(!d.shows("Add another account"), "a token set for Paseo: no button"));
    await shown({ putBack: "gh auth switch --hostname github.com --user alice" }, async d => {
      assert.ok(d.shows(/on dev-box until this has run there: gh auth switch --hostname github.com --user alice$/));
      asked.length = 0; await d.press(/^Try again$/); assert.deepEqual(asked[0], { action: "restore" });
    });
    // The computer's own login may be the very thing that stopped working: said then too.
    view = { ...base, login: "refused", accounts: [], canAdd: null, putBack: "gh auth switch --hostname github.com --user alice" };
    const off = await drawn(createElement(GithubSignIn, { theme, compact: true, place: "add" }));
    try {
      await off.seen("the sign-in", () => off.shows("Sign in"));
      assert.ok(off.shows(/on dev-box until this has run there: gh auth switch --hostname github.com --user alice$/), "what to put right, while GitHub is off");
      assert.ok(!off.shows("Add another account"));
      assert.ok(off.shows("carol") && off.shows("Remove"), "an added account can always be removed");
    } finally { await off.unmount(); }
  } finally { writeOpen("brief.github", false); }
});

test("connections: Nothing yet waits for every first read, not only GitHub's", async () => {
  let answer!: () => void; const read = new Promise<void>(res => { answer = res; });
  rpc.reply = async name => name === "follow.features" ? features({ slack: true, compass: false }) : name === "follow.github-signin" ? { login: "signed-out", looking: false, computer: "dev-box", accounts: [], added: [], canAdd: null, putBack: null, step: null }
    : name === "follow.slack-status" ? (await read, { ...slack, connected: false, user: null }) : name === "follow.telegram-status" ? { ...telegram, connected: false, paired: [] } : Promise.reject(new Error("not read here"));
  const d = await drawn(createElement(ConnectionsCategory, { theme, compact: false }));
  // The stand-in lays nothing out: the card's rows measure nothing until a row is there.
  const empty = () => act(() => { for (const n of d.r.root.findAll(x => typeof x.type === "string" && typeof x.props.onLayout === "function")) n.props.onLayout({ nativeEvent: { layout: { height: 0, width: 400 } } }); });
  try {
    await d.seen("GitHub's row", () => d.shows("Sign in"));
    await empty();
    assert.ok(!d.shows(NONE), "Slack hasn't answered yet");
    answer();
    await d.seen("Nothing yet", () => d.shows(NONE));
  } finally { await d.unmount(); }
});
