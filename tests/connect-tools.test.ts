// The connect card (server/connect-tools.ts, client/connect-tools.tsx): claude.ai first, green by itself after a test
// read, the only-your-Claude line said once. Every server, count and address is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { QueryClientProvider } from "@tanstack/react-query";
import { connectedLine, connectedNote } from "../shared/connected-note";
import { developerWords, messageSender } from "../shared/message-sender";
import { foldTurn } from "../shared/turn";
import { ConnectTools, LOOK_MS } from "../server/connect-tools";
import { CONNECT_WAIT_MS, CONNECTORS_URL, connectRows, toolName, type ConnectRow, type ConnectView } from "../shared/connect-tools";
import { claudeAiLogin, claudeAuthStatusIsSafe } from "../shared/source-hosts";
import type { BriefSource, SourcesView } from "../shared/brief-sources";
import { testQueryClient } from "./support/query-client";
import { act, colors, create, createElement } from "./support/render";
import { until } from "./support/until";

const src = (server: string, o: Partial<BriefSource> = {}): BriefSource => ({ id: `mcp:${server}`, kind: "recipe", recipe: null, label: server, server, via: "claude", adds: "", cost: null, on: false, canToggle: true,
  health: "off", live: "ok", detail: null, command: null, readAt: null, readTools: 2, ...o });
/** Found, not looked at yet: only its name is known. */
const found = (server: string, o: Partial<BriefSource> = {}) => src(server, { kind: "skipped", readTools: 0, ...o });
const states = (rows: readonly ConnectRow[]) => Object.fromEntries(rows.map(r => [r.id, r.state]));

/** The worker with a world to change: `sources` is what the agents have, `learns` what a test read finds a server to be. */
function harness(opts: { sources?: BriefSource[]; claude?: boolean; host?: SourcesView["host"]; learns?: Record<string, Partial<BriefSource>>; fails?: Record<string, string> } = {}) {
  const h = { at: 1_000_000_000, sources: opts.sources ?? [], next: null as BriefSource[] | null, checks: 0, tests: [] as string[], told: [] as string[], tested: {} as Record<string, { line: string; ok: boolean }>, card: null as unknown as ConnectTools };
  const view = async (): Promise<SourcesView> => ({ sources: h.sources, host: opts.host ?? "agent", checkedAt: null, error: null, line: { tone: "muted", text: "" }, checking: false, retrying: [], previewing: [] });
  h.card = new ConnectTools({
    sources: { view, check: async () => { h.checks++; if (h.next) { h.sources = h.next; h.next = null; } },
      set: async change => { h.sources = h.sources.map(s => change.on?.[s.id] ? { ...s, on: true, health: "ok" } : s); return view(); } },
    test: async server => {
      h.tests.push(server);
      const error = opts.fails?.[server];
      const line = error ?? "Read 23 issues";
      h.sources = h.sources.map(s => s.server === server && opts.learns?.[server] ? { ...s, kind: "recipe", ...opts.learns[server] } : s);
      h.tested[server] = { line, ok: !error };
      return { ok: !error, line };
    },
    tested: async () => h.tested, claude: async () => opts.claude ?? true, onConnected: (service, server) => { h.told.push(`${service}:${server}`); }, now: () => h.at,
  });
  return h;
}

test("nothing connected, with Claude: the first look answers, then every row offers Connect", async () => {
  const h = harness();
  let answer!: (v: boolean) => void;
  (h.card as unknown as { d: { claude: () => Promise<boolean> } }).d.claude = () => new Promise(r => { answer = r; });
  const first = await h.card.view({ look: true });
  assert.deepEqual([first.way, first.looking, h.checks], [null, true, 0], "answers at once, before the look");
  answer(true);
  await h.card.settled();
  const v = await h.card.view({ look: true });
  assert.equal(v.way, "claude");
  assert.deepEqual(states(v.rows), { linear: "off", slack: "off", calendar: "off", other: "off" });
  assert.equal(h.checks, 1, "opened again right after, it doesn't ask again");
  assert.equal(h.tests.length, 0, "looking tests nothing");
});

test("Connect turns green by itself: what turned up is tested once, turned on, and the Assistant told", async () => {
  const h = harness({ learns: { "claude.ai Linear": { recipe: "linear", label: "Linear" } } });
  await h.card.view({ look: true }); await h.card.settled();
  assert.equal(states((await h.card.start("linear")).rows).linear, "waiting");
  h.next = [found("claude.ai Linear")];
  await h.card.view(); await h.card.settled();
  assert.equal(h.tests.length, 0, `not looked again within ${LOOK_MS} ms`);
  h.at += LOOK_MS + 1;
  await h.card.view(); await h.card.settled();
  const row = (await h.card.view()).rows.find(r => r.id === "linear")!;
  assert.deepEqual([row.state, row.line, row.server], ["on", "Read 23 issues", "claude.ai Linear"]);
  assert.deepEqual(h.tests, ["claude.ai Linear"]);
  assert.deepEqual(h.told, ["linear:claude.ai Linear"]);
  const checks = h.checks; h.at += 60_000;
  await h.card.view(); await h.card.settled();
  assert.equal(h.checks, checks, "nothing waits: a read of the card asks nothing");
});

test("a server's tools decide, not its name: any name can be the calendar, and another kind never turns the row green", async () => {
  const h = harness({ learns: { "acme-days": { recipe: "calendar" }, "acme-tracker": { recipe: "linear" } } });
  await h.card.view({ look: true }); await h.card.settled();
  await h.card.start("calendar");
  h.next = [found("acme-tracker"), found("acme-days")]; h.at += LOOK_MS + 1;
  await h.card.view(); await h.card.settled();
  const v = await h.card.view();
  assert.equal(states(v.rows).calendar, "on");
  assert.equal(v.rows.find(r => r.id === "calendar")!.server, "acme-days");
  assert.equal(states(v.rows).linear, "found", "the other one waits for its own press");
});

test("already connected but not in use: Use it tests that server, opens no wait", async () => {
  const h = harness({ sources: [found("claude.ai Slack")], learns: { "claude.ai Slack": { recipe: "chat", label: "Slack" } } });
  await h.card.view({ look: true }); await h.card.settled();
  assert.equal(states((await h.card.view()).rows).slack, "found");
  assert.equal(states((await h.card.start("slack")).rows).slack, "testing");
  await h.card.settled();
  assert.equal(states((await h.card.view()).rows).slack, "on");
});

test("a failed test read says why, and Try again reads the same server again", async () => {
  const fails: Record<string, string> = { "claude.ai Slack": "Couldn't read it: it timed out" };
  const h = harness({ sources: [src("claude.ai Slack", { recipe: "chat", label: "Slack" })], fails });
  await h.card.view({ look: true }); await h.card.settled();
  await h.card.start("slack"); await h.card.settled();
  const row = (await h.card.view()).rows.find(r => r.id === "slack")!;
  assert.deepEqual([row.state, row.line, row.server], ["failed", "Couldn't read it: it timed out", "claude.ai Slack"]);
  delete fails["claude.ai Slack"];
  await h.card.start("slack"); await h.card.settled();
  assert.equal(states((await h.card.view()).rows).slack, "on");
});

test("Something else: whatever newly turns up and answers gets its own row; what was there before isn't tried", async () => {
  const h = harness({ sources: [found("acme-database")], learns: { "claude.ai Notion": { recipe: "doc", label: "Docs" } } });
  await h.card.view({ look: true }); await h.card.settled();
  await h.card.start("other");
  h.next = [found("acme-database"), found("claude.ai Notion")]; h.at += LOOK_MS + 1;
  await h.card.view(); await h.card.settled();
  assert.deepEqual(h.tests, ["claude.ai Notion"]);
  const v = await h.card.view();
  assert.equal(v.rows.find(r => r.id === "claude.ai Notion")?.name, "Notion");
  assert.equal(states(v.rows).other, "off", "and the row offers the next one");
  assert.doesNotMatch(JSON.stringify(v), /acme-database/, "a server that is no source is never listed");
});

test("A row is called what the Assistant's header calls it, and another product in one of the three places keeps its own name", () => {
  const on = { on: true, health: "ok" } as const;
  const names = (...sources: BriefSource[]) => Object.fromEntries(connectRows({ sources, tested: {}, waits: {}, way: "claude" }).filter(r => r.state === "on").map(r => [r.id, r.name]));
  assert.deepEqual(names(src("claude.ai Slack", { ...on, recipe: "chat", label: "Slack" }), src("claude.ai Google Calendar", { ...on, recipe: "calendar", label: "Calendar" })), { slack: null, calendar: null });
  assert.deepEqual(names(src("claude.ai Microsoft Teams", { ...on, recipe: "chat", label: "Chat" }), src("team-calendar", { ...on, recipe: "calendar", label: "Calendar" })), { slack: "Microsoft Teams", calendar: "team-calendar" });
  assert.deepEqual(names(src("claude.ai Notion", { ...on, recipe: "doc", label: "Docs" }), src("wiki", { ...on, recipe: "doc", label: "Docs" }), src("claude.ai Tracker", on)), { "claude.ai Notion": "Notion", wiki: "Docs", "claude.ai Tracker": "Tracker" });
});

test("Cancel stops waiting, and a wait ends by itself", async () => {
  const h = harness();
  await h.card.view({ look: true }); await h.card.settled();
  await h.card.start("linear");
  assert.equal(states((await h.card.cancel("linear")).rows).linear, "off");
  await h.card.start("slack"); h.at += CONNECT_WAIT_MS + 1;
  assert.equal(states((await h.card.view()).rows).slack, "off");
});

test("no step that can't work: without a claude.ai account, or behind mcpproxy or an endpoint, there is no Connect", async () => {
  for (const [claude, host, way] of [[false, "agent", "none"], [true, "mcpproxy", "proxy"], [true, "http", "proxy"]] as const) {
    const h = harness({ claude, host });
    await h.card.view({ look: true }); await h.card.settled();
    const v = await h.card.view();
    assert.equal(v.way, way);
    assert.equal(v.rows.some(r => r.id === "other"), false);
    await assert.rejects(h.card.start("linear"), /needs Claude Code signed in/);
  }
  // Codex's and Pi's own servers are read too, so they are offered and turn a row green, also with no Claude Code here.
  const row = (o: Partial<BriefSource>) => connectRows({ sources: [src("linear", { recipe: "linear", ...o })], tested: {}, waits: {}, way: "none" })[0].state;
  for (const via of ["codex", "pi"] as const) { assert.equal(row({ via }), "found"); assert.equal(row({ via, on: true, health: "ok" }), "on"); }
  // An older Pi can't read its own: nothing to offer.
  assert.equal(connectRows({ sources: [found("linear", { via: "pi", live: "off" })], tested: {}, waits: {}, way: "none" })[0].state, "off");
});

test("claude.ai's connectors come only with a claude.ai login; a Claude Code too old to be asked isn't", () => {
  assert.equal(claudeAiLogin('{"loggedIn":true,"authMethod":"claude.ai"}'), true);
  assert.equal(claudeAiLogin('{"loggedIn":true,"authMethod":"api_key"}'), false);
  assert.equal(claudeAiLogin('{"loggedIn":false,"authMethod":"none"}'), false);
  assert.equal(claudeAiLogin("not json"), false);
  assert.deepEqual(["2.1.40 (Claude Code)", "2.1.316", "2.1.317", "2.2.0", "3.0.0", "?"].map(claudeAuthStatusIsSafe), [false, false, true, true, true, false]);
});

// ---------- the card, under the native stand-in ----------
type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
type Rendered = { root: { findAll(f: (n: Node) => boolean): Node[] }; toJSON(): unknown; unmount(): void };
const { ConnectTools: Card } = await import("../client/connect-tools");
const client = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown } };
const row = (id: ConnectRow["service"], state: ConnectRow["state"], o: Partial<ConnectRow> = {}): ConnectRow => ({ id, service: id, state, name: null, server: null, line: null, by: "claude", url: null, ...o });
const words = (r: Rendered) => { const out: string[] = []; const walk = (n: unknown): void => { if (typeof n === "string") out.push(n); else if (Array.isArray(n)) n.forEach(walk); else if (n && typeof n === "object") walk((n as { children?: unknown }).children); }; walk(r.toJSON()); return out.join("\n"); };

async function draw(view: Omit<ConnectView, "mcpProxy" | "through"> & Partial<ConnectView>, use: (r: Rendered, calls: { name: string; input: unknown }[]) => Promise<void>, props: Record<string, unknown> = {}, what: unknown = Card) {
  const calls: { name: string; input: unknown }[] = [];
  client.rpc.reply = (name, input) => { calls.push({ name, input }); return view; };
  const cache = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  let r!: Rendered;
  await act(async () => { r = create(createElement(QueryClientProvider, { client: cache }, createElement(what as typeof Card, { theme: { colors }, c: colors, compact: false, ...props }))); });
  // React Query hands an answer to the card in a timer of its own, so the last tick is a timer set after the read ended.
  const tick = () => act(async () => { await new Promise(next => setTimeout(next, 0)); });
  await tick();
  await until(async () => { await tick(); return !cache.isFetching(); }, "what the card reads");
  await tick();
  try { await use(r, calls); } finally { await act(() => r.unmount()); cache.clear(); }
}

test("the card says once, in plain words, that claude.ai connections are only for their Claude agents, and asks for nothing", async () => {
  await draw({ way: "claude", looking: false, rows: [row("linear", "on", { line: "Read 23 issues", server: "a" }), row("slack", "off"), row("calendar", "off"), row("other", "off")] }, async r => {
    const said = words(r);
    assert.equal(said.match(/only for your Claude agents/g)?.length, 1);
    assert.match(said, /Connect Slack and your calendar/);
    assert.match(said, /Read 23 issues/);
    assert.doesNotMatch(said, /I signed in|localhost|when you're done|address/i);
    assert.equal(r.root.findAll(n => n.type === "TextInput").length, 0);
  });
});

test("without Claude there is no Connect and no claude.ai line; nothing to say draws nothing", async () => {
  const off = [row("linear", "off", { by: null }), row("slack", "off", { by: null }), row("calendar", "off", { by: null })];
  await draw({ way: "none", looking: false, rows: off }, async r => {
    assert.match(words(r), /sign in to Claude Code with a claude\.ai account: .* run claude, then \/login/, "it says what to do");
    assert.doesNotMatch(words(r), /mcpproxy|works only for/);
    assert.equal(r.root.findAll(n => typeof n.type === "string" && /^Connect: /.test(String(n.props.accessibilityLabel ?? ""))).length, 0);
  });
  await draw({ way: null, looking: false, rows: [] }, async r => assert.equal(r.toJSON(), null));
});

test("Settings: only what isn't connected is offered, each once; the chat keeps the whole card", async () => {
  const { ConnectRows } = await import("../client/connect-tools");
  const on = (["linear", "slack", "calendar"] as const).map(s => row(s, "on", { server: s, line: "Read 4 things" }));
  const all: Parameters<typeof draw>[0] = { way: "claude", looking: false, rows: [...on, row("other", "off")] };
  const said = (r: Rendered) => words(r).split("\n").filter(w => /\w/.test(w)).join(" | ");
  const rows = (view: Parameters<typeof draw>[0], props: object, use: (r: Rendered) => void) => draw(view, async r => use(r), { frame: (x: unknown) => x, ...props }, ConnectRows);
  await rows(all, {}, r => assert.equal(r.toJSON(), null, "all three are in the page's own list"));
  await rows(all, { only: "slack" }, r => assert.equal(r.toJSON(), null));
  await rows(all, { only: "other" }, r => assert.match(said(r), /^Something else \| Jira.* \| Connect \| Connect opens claude\.ai/, "Another source, and who it works for"));
  const missing = { ...all, rows: [row("linear", "off"), row("slack", "off"), on[2]!, row("other", "waiting")] };
  await rows(missing, {}, r => { assert.match(said(r), /^Linear \|.*Connect \| Connect opens claude\.ai/); assert.doesNotMatch(said(r), /Slack \||Something else|Google Calendar/); });
  await rows(missing, { only: "slack" }, r => { assert.match(said(r), /^Slack \|/); assert.doesNotMatch(said(r), /opens claude\.ai/, "said once"); });
  await rows(missing, { only: "other" }, r => { assert.match(said(r), /It shows up here by itself/); assert.doesNotMatch(said(r), /opens claude\.ai\. What/); });
  // A server the page lists already (switched off there) isn't offered a second time.
  await rows({ ...all, rows: [row("linear", "found", { server: "acme-linear" }), on[1]!, on[2]!, row("other", "off")] }, { listed: new Set(["acme-linear"]) }, r => assert.equal(r.toJSON(), null));
  await rows({ ...all, way: "none", rows: [row("linear", "off", { by: null }), row("slack", "off", { by: null }), row("calendar", "off", { by: null })] }, { only: "other" }, r => assert.match(said(r), /run claude, then \/login/, "no way to connect: it says what to do"));
  await draw(all, async r => assert.match(words(r), /Something else/, "the chat"));
});

test("the Assistant is told by Follow-up, not in the developer's words, and every chat draws it as a quiet line", async () => {
  const note = connectedNote("Linear", "Read 23 issues");
  assert.equal(connectedLine(note), "Linear connected, read 23 issues"); assert.match(note, /\nGo on with setup\.$/);
  assert.deepEqual(messageSender(note), { kind: "follow-up", what: "setup", text: note });
  assert.equal(developerWords(note), null);
  assert.deepEqual(["claude.ai Google Calendar", "MCP Proxy linear", "acme-wiki"].map(toolName), ["Google Calendar", "Linear", "acme-wiki"]);
  for (const typed of ["Linear connected, read 23 issues", "Follow-up setup: is Linear connected, or not?", "Go on with setup."]) { assert.equal(connectedLine(typed), null); assert.equal(messageSender(typed).kind, "developer"); }
  const turn = foldTurn([{ type: "user_message", text: "Set up my sources." }, { type: "assistant_message", text: "Connect the rest." }, { type: "user_message", text: note }, { type: "assistant_message", text: "Got it." }], false);
  assert.deepEqual(turn.rows.map(r => [r.kind, (r as { text?: string }).text]), [["connected", "Linear connected, read 23 issues"], ["reply", "Got it."]], "it starts the turn");
  const source = await readFile("index.server.ts", "utf8");
  assert.match(source, /overseer!\.ask\([^\n]*connectedNote\(toolName\(server\), line\)\)/);
  assert.match(await readFile("client/chat.tsx", "utf8"), /connectedLine\(item\.text\)[\s\S]*CONNECTED_KIND/, "Paseo's own chat too");
});

test("Connect starts the wait for that row; the page it opens is claude.ai's connectors", async () => {
  assert.equal(CONNECTORS_URL, "https://claude.ai/settings/connectors");
  await draw({ way: "claude", looking: false, rows: [row("linear", "off"), row("slack", "waiting"), row("calendar", "found", { server: "acme-cal" }), row("other", "off")] }, async (r, calls) => {
    const press = async (label: string) => { const b = r.root.findAll(n => typeof n.type === "string" && n.props.accessibilityLabel === label && typeof n.props.onPress === "function")[0]; assert.ok(b, label); await act(async () => { b.props.onPress(); }); };
    await press("Connect: Linear"); await press("Stop waiting for Slack"); await press("Use it: Google Calendar");
    assert.deepEqual(calls.filter(c => c.name === "follow.connect-tool").map(c => c.input), [{ service: "linear" }, { service: "slack", cancel: true }, { service: "calendar" }]);
  });
});

test("in the chat the card stays while setup runs: the turn a connected tool starts has no card of its own", async () => {
  const { KeptConnectCard } = await import("../client/source-setup");
  const view: Parameters<typeof draw>[0] = { way: "claude", looking: false, rows: [row("linear", "on", { server: "a", line: "Read 23 issues" }), row("slack", "off"), row("calendar", "off"), row("other", "off")] };
  await draw(view, async r => assert.match(words(r), /Connect Slack and your calendar/), { rows: [{ kind: "you" }, { kind: "reply" }] }, KeptConnectCard);
  await draw(view, async r => assert.equal(r.toJSON(), null, "one card: the turn draws it already"), { rows: [{ kind: "setup", card: { kind: "connect" } }] }, KeptConnectCard);
  assert.match(await readFile("client/overseer-panel.tsx", "utf8"), /\{setup && <KeptConnectCard rows=\{shown\.rows\}/, "the panel keeps it while setup runs");
});
