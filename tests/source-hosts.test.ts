import test from "node:test";
import assert from "node:assert/strict";
import { chmod, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir, testStore } from "./support/store-temp-dir";
import { until } from "./support/until";
import {
  isWriteShaped, listedTools, mergeFound, parseClaudeMcpList, parseCodexMcpList, parseReaderStream, plannedResults, readPrompt, toolPrefix,
} from "../shared/source-hosts";
import { briefSources, matchRecipe, matchServers, RECIPES, sourceId, upstreamHealth, type ReadTool } from "../shared/brief-sources";
import { AgentReader, readerArgs, SourceToolsStore } from "../server/source-hosts";
import { NoSourceError, SourceDirectory } from "../server/source-tools";
import { AiJobs } from "../server/ai-jobs";
import { askSource, toolsHash } from "../server/ask";
import { BriefSources } from "../server/brief-sources";
import { MorningBriefStore } from "../server/morning-brief";
import { GRANT_ENV } from "../server/job-guard";
import { LinearQueue, LinearQueueStore } from "../server/linear-queue";
import { BRIEF_SETTINGS_DEFAULT, clockFor } from "../shared/linear-queue";

// sources-need-no-proxy: a host without mcpproxy reads through the developer's own agent CLI. Every server name, tool
// and reply below is invented; the stream's shape is Claude Code 2.1's `--output-format stream-json --verbose`.

const LIST = [
  "Checking MCP server health…",
  "",
  "claude.ai Ovenbird Tracker: https://mcp.example.com/issues - ✔ Connected",
  "claude.ai Ovenbird Chat: https://mcp.example.com/chat - ✔ Connected",
  "claude.ai Ovenbird Mail: https://mcp.example.com/mail - ! Needs authentication",
  "acme-cal: node /opt/acme-cal/server.js - ✗ Failed to connect",
  "acme-local: npx acme-local (HTTP) - ⏸ Pending approval",
].join("\n");
const ISSUES = "claude.ai Ovenbird Tracker", CHAT = "claude.ai Ovenbird Chat";

test("the agent CLIs' lists: Claude Code's lines (connectors, health) and Codex's JSON; a name both list is Claude Code's", () => {
  const claude = parseClaudeMcpList(LIST);
  assert.deepEqual(claude.map(s => [s.name, s.state, s.connector]), [
    [ISSUES, "connected", true], [CHAT, "connected", true], ["claude.ai Ovenbird Mail", "sign-in", true], ["acme-cal", "failed", false], ["acme-local", "pending", false],
  ]);
  const codex = parseCodexMcpList(JSON.stringify([{ name: "acme-cal", enabled: true, auth_status: "unsupported" }, { name: "acme-docs", enabled: true, auth_status: "not_logged_in" }, { name: "acme-off", enabled: false }]));
  assert.deepEqual(codex.map(s => [s.name, s.state]), [["acme-cal", "connected"], ["acme-docs", "sign-in"]]);
  assert.deepEqual(mergeFound(claude, codex).map(s => `${s.host}:${s.name}`).slice(-2), ["claude:acme-local", "codex:acme-docs"]);
  assert.equal(parseCodexMcpList("not json").length, 0);
  assert.equal(toolPrefix(ISSUES), "mcp__claude_ai_Ovenbird_Tracker__");
});

const WRITES = ["create_issue", "update_issue", "delete_event", "send_message", "post_message", "add_comment", "save_search", "createEvent", "schedule_message", "draft_reply", "archive_thread", "search_and_send"];
const READS = ["list_issues", "get_issue", "search_public_and_private", "read_thread", "list-events", "list_comments", "get_user", "search_channels", "fetch"];

test("a write shape is never matched or granted, even when a recipe's pattern would take it (sources-are-read-only)", () => {
  for (const w of WRITES) assert.ok(isWriteShaped(w), w);
  for (const r of READS) assert.ok(!isWriteShaped(r), r);
  // Every input every recipe looks for, on every write-shaped name: no role ever picks one.
  const props = [...new Set(RECIPES.flatMap(r => Object.values(r.roles).flatMap(m => [...m.props ?? [], ...m.anyProps ?? []])))];
  const writeServer: ReadTool[] = WRITES.map(name => ({ server: "acme-w", name, description: "page doc e-mail inbox", props, required: [] }));
  assert.equal(matchRecipe(writeServer), null);
  for (const r of RECIPES) for (const [role, m] of Object.entries(r.roles)) for (const w of WRITES) {
    const picked = matchServers([...writeServer]).find(x => x.roles[role] === w);
    assert.equal(picked, undefined, `${r.id}.${role} (${m.name}) took ${w}`);
  }
});

/** A stream like Claude Code's: ToolSearch loads, the planned call, its full result (the model sees only a pointer). */
function stream(calls: { name: string; input: unknown; full: unknown; error?: string }[], loaded: string[], reply = "done"): string {
  const lines: unknown[] = [{ type: "system", subtype: "init", tools: ["ToolSearch"], mcp_servers: [] }];
  lines.push({ type: "assistant", message: { content: [{ type: "tool_use", id: "t0", name: "ToolSearch", input: { query: `select:${loaded.join(",")}` } }] } });
  lines.push({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t0", content: loaded.map(n => ({ type: "tool_reference", tool_name: n })) }] }, tool_use_result: { matches: loaded, query: "select", total_deferred_tools: 40 } });
  calls.forEach((c, i) => {
    lines.push({ type: "assistant", message: { content: [{ type: "tool_use", id: `t${i + 1}`, name: c.name, input: c.input }] } });
    lines.push({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: `t${i + 1}`, is_error: !!c.error, content: c.error ?? "<persisted-output>Output too large. Full output saved to: /tmp/x</persisted-output>" }] }, tool_use_result: c.error ? `Error: ${c.error}` : c.full });
  });
  lines.push({ type: "result", subtype: "success", is_error: false, result: reply, total_cost_usd: 0.002, usage: { input_tokens: 4, cache_read_input_tokens: 900, output_tokens: 30 }, permission_denials: [] });
  return lines.map(l => JSON.stringify(l)).join("\n");
}

test("a read's result comes from the stream's tool_use_result (whole), only for the planned call with its exact arguments", () => {
  const name = `${toolPrefix(ISSUES)}list_issues`;
  const big = "x".repeat(200_000);
  const s = parseReaderStream(stream([
    { name, input: { assignee: "someone-else" }, full: [{ type: "text", text: "not this one" }] },
    { name, input: { limit: 5, assignee: "me" }, full: { content: [{ type: "text", text: big }], _meta: {} } },
  ], [name]));
  assert.deepEqual(s.loaded, [name]);
  assert.equal(s.costUsd, 0.002);
  const [r] = plannedResults(s, [{ name, args: { assignee: "me", limit: 5 } }]);
  assert.deepEqual(r, { ok: true, text: big }, "the whole result, keys in any order, never the changed call's");
  assert.equal(plannedResults(s, [{ name, args: { assignee: "nobody" } }])[0].ok, false, "a call the model never made has no result");
  const failed = plannedResults(parseReaderStream(stream([{ name, input: {}, full: null, error: "Linear is down" }], [name])), [{ name, args: {} }])[0];
  assert.deepEqual(failed, { ok: false, error: "Linear is down" });
  const prompt = readPrompt([{ name, args: { assignee: "me" } }]);
  assert.ok(prompt.includes(`"select:${name}"`), "loads the tool by its exact name");
  assert.ok(prompt.includes(`1. ${name} {"assignee":"me"}`), "the call, with exactly its arguments");
});

test("the listing turn keeps only tools ToolSearch itself loaded, maps each to its server, and drops write shapes", () => {
  const p = toolPrefix(ISSUES);
  const reply = { tools: [
    { name: `${p}list_issues`, description: "List issues", inputs: [{ name: "assignee", type: "string", required: false }] },
    { name: `${p}create_issue`, description: "Create", inputs: [] },
    { name: `${p}invented_by_model`, description: "", inputs: [] },
  ] };
  const tools = listedTools(reply, new Set([`${p}list_issues`, `${p}create_issue`]), [ISSUES, CHAT]);
  assert.deepEqual(tools.map(t => [t.server, t.name, t.props]), [[ISSUES, "list_issues", ["assignee"]]]);
});

test("a reader turn runs with no settings, hooks or CLAUDE.md, the stream, and only its granted tools allowed", () => {
  const args = readerArgs({ model: "haiku", system: "s", maxTurns: 4, allowed: ["ToolSearch", "mcp__a__list_issues"], mcp: null });
  assert.equal(args[args.indexOf("--setting-sources") + 1], "");
  assert.equal(args[args.indexOf("--output-format") + 1], "stream-json");
  assert.ok(args.includes("--no-session-persistence") && args.includes("--verbose"));
  assert.equal(args[args.indexOf("--allowedTools") + 1], "ToolSearch,mcp__a__list_issues");
  assert.equal(args[args.indexOf("--tools") + 1], "ToolSearch", "of Claude Code's own tools only the search; the MCP servers' stay (seen on 2.1.220, 2.1.300 and 2.1.354)");
  assert.ok(!args.includes("--disallowedTools"));
});

// ---------- end to end: a fake `claude` that writes the stream ----------

const ISSUE_TOOLS = [
  { name: "list_issues", inputs: ["assignee", "state", "orderBy", "limit", "fields", "cursor", "query"] },
  { name: "get_issue", inputs: ["id", "fields"] }, { name: "list_teams", inputs: [] }, { name: "create_issue", inputs: ["title"] },
];
const CHAT_TOOLS = [
  { name: "search_public_and_private", inputs: ["keywords", "filters", "natural_language_query", "limit"] }, { name: "search_channels", inputs: ["keywords"] }, { name: "send_message", inputs: ["channel_id", "message"] },
];

/** Writes a fake `claude` that answers listing and read turns, and records each run's argv, env grant and cwd. */
const CAL = "claude.ai Ovenbird Calendar";
const CAL_TOOLS = [{ name: "list_events", inputs: ["timeMin", "timeMax", "timeZone"] }];
async function fakeClaude(dir: string, calendar = false): Promise<{ command: string; runs: () => Promise<{ argv: string[]; grant: string; cwd: string }[]> }> {
  const log = join(dir, "runs.jsonl");
  const tools = { [ISSUES]: ISSUE_TOOLS, [CHAT]: CHAT_TOOLS, ...(calendar ? { [CAL]: CAL_TOOLS } : {}) };
  const script = `#!${process.execPath}
const fs = require("node:fs");
const argv = process.argv.slice(2);
// An older Claude Code: it has no control channel, so every read here is the guarded turn (tests/cli-reads.test.ts reads without one).
if (argv.includes("--input-format")) process.exit(1);
let input = ""; process.stdin.on("data", d => input += d); process.stdin.on("end", () => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv, grant: process.env.${GRANT_ENV} || "", cwd: process.cwd() }) + "\\n");
  const tools = ${JSON.stringify(tools)};
  const prefix = s => "mcp__" + s.replace(/[^A-Za-z0-9_-]/g, "_") + "__";
  const out = [];
  const emit = o => out.push(JSON.stringify(o));
  let n = 0;
  if (/Tool name prefixes/.test(input)) {
    const loaded = []; const reply = { tools: [] };
    for (const [server, list] of Object.entries(tools)) if (input.includes(prefix(server))) for (const t of list) {
      loaded.push(prefix(server) + t.name);
      reply.tools.push({ name: prefix(server) + t.name, description: t.name.replace(/_/g, " "), inputs: t.inputs.map(i => ({ name: i, type: i === "limit" ? "integer" : i === "keywords" ? "array" : "string", ...(i === "keywords" ? { items: "string" } : {}), required: false })) });
    }
    emit({ type: "assistant", message: { content: [{ type: "tool_use", id: "t0", name: "ToolSearch", input: {} }] } });
    emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t0", content: [] }] }, tool_use_result: { matches: loaded } });
    emit({ type: "result", subtype: "success", result: JSON.stringify(reply), total_cost_usd: 0.01, usage: { input_tokens: 10, output_tokens: 100 } });
  } else {
    for (const m of input.matchAll(/^\\d+\\. (\\S+) (.*)$/gm)) {
      const id = "t" + (++n);
      emit({ type: "assistant", message: { content: [{ type: "tool_use", id, name: m[1], input: JSON.parse(m[2]) }] } });
      emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "pointer" }] }, tool_use_result: [{ type: "text", text: "READ " + m[1] + " " + m[2] + " " + "y".repeat(50000) }] });
    }
    emit({ type: "result", subtype: "success", result: "done", total_cost_usd: 0.001, usage: { input_tokens: 5, output_tokens: 2 } });
  }
  process.stdout.write(out.join("\\n") + "\\n");
});
`;
  const command = join(dir, "claude");
  await writeFile(command, script); await chmod(command, 0o755);
  return { command, runs: async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).map(l => JSON.parse(l)) };
}

async function agentHost(t: test.TestContext, o: { on?: string[]; mcpproxy?: boolean; codexOnly?: boolean; calendar?: boolean; wanted?: () => Promise<ReadonlySet<string>>; jobs?: AiJobs; gatherMs?: number } = {}) {
  const dir = await tempDir(t, "source-hosts-");
  const fake = await fakeClaude(dir, o.calendar);
  const enoent = () => Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
  const cli: string[][] = [];
  const run = async (command: string, args: string[]) => {
    cli.push([command, ...args]);
    if (command === "mcpproxy") { if (o.mcpproxy) return args[0] === "tools" ? "[]" : "[]"; throw enoent(); }
    if (command === fake.command && args[0] === "mcp" && !o.codexOnly) return o.calendar ? `${LIST}\n${CAL}: https://mcp.example.com/cal - ✔ Connected` : LIST;
    if (command === "codex") { if (o.codexOnly) return JSON.stringify([{ name: "acme-cx", enabled: true }]); throw enoent(); }
    throw enoent();
  };
  const on = new Set(o.on ?? []);
  const store = testStore(SourceToolsStore, dir);
  const reader = new AgentReader({ jobs: o.jobs ?? new AiJobs(), store, run, claude: fake.command, claudeConfigDir: join(dir, "claude-config"), claudeJson: join(dir, "none.json"),
    role: async () => ({ provider: "codex", model: "gpt-x" }), wanted: o.wanted ?? (async () => on), gatherMs: o.gatherMs ?? 5 });
  const tools = new SourceDirectory(run);
  tools.useAgent(reader);
  return { dir, fake, reader, tools, on, cli, store };
}

test("sources-need-no-proxy: without mcpproxy the agent reader lists, then reads, through guarded turns; nothing runs unset", async t => {
  const h = await agentHost(t);
  // A reader with nothing turned on: the servers are listed (the CLI, no model), no tool is listed, nothing is read.
  await assert.rejects(h.tools.call("linear", "list_issues", { assignee: "me" }, { reason: "test", timeoutMs: 5000, trigger: "background" }), NoSourceError);
  assert.equal(h.reader.turns, 0, "nothing runs unset: no model turn before a source is on");
  assert.equal(h.tools.host(), "agent");

  // The developer's Check sources again: one listing turn for the connected servers.
  const d = await h.tools.discover("always", { list: "all" });
  assert.equal(h.reader.turns, 1);
  assert.deepEqual(d.matched.map(m => [m.server, m.recipe]), [[ISSUES, "linear"], [CHAT, "chat"]]);
  assert.ok(!d.tools.some(t => isWriteShaped(t.name)), "write-shaped tools are never stored");
  const [listing] = await h.fake.runs();
  assert.deepEqual(Object.keys(JSON.parse(listing.grant)), ["ToolSearch"], "the listing turn may only load tools");

  // Still off: a recipe read finds no server it may use.
  assert.equal(await h.tools.tool("linear", "list_issues"), null);
  // Turned on: one read turn, the planned call only, its whole result.
  h.on.add(ISSUES);
  const text = await h.tools.call("linear", "list_issues", { assignee: "me", limit: 5 }, { reason: "test", timeoutMs: 5000, trigger: "background" });
  assert.match(text, /^READ mcp__claude_ai_Ovenbird_Tracker__list_issues \{"assignee":"me","limit":5\} y{50000}$/);
  const read = (await h.fake.runs())[1];
  assert.deepEqual(Object.keys(JSON.parse(read.grant)).sort(), ["ToolSearch", "mcp__claude_ai_Ovenbird_Tracker__list_issues"], "the guard grants exactly that tool");
  assert.equal(read.argv[read.argv.indexOf("--model") + 1], "haiku", "the Summaries role isn't Claude: Haiku");
  assert.ok(read.argv.includes("--settings"), "under the job guard");
  // The temp folder and Claude Code's kept tool results for it are gone.
  assert.deepEqual(await readdir(join(h.dir, "claude-config", "projects")).catch(() => []), []);

  // A background read of the same call reuses it; a fresh one (a Retry) reads again.
  await h.tools.call("linear", "list_issues", { assignee: "me", limit: 5 }, { reason: "test", timeoutMs: 5000, trigger: "background" });
  assert.equal(h.reader.turns, 2);
  await h.tools.call("linear", "list_issues", { assignee: "me", limit: 5 }, { reason: "test", timeoutMs: 5000, fresh: true, trigger: "background" });
  assert.equal(h.reader.turns, 3);

  // A write shape is refused before any turn, by name, even through Ask's direct call.
  await assert.rejects(h.tools.callTool(ISSUES, "create_issue", { title: "x" }, { reason: "test", timeoutMs: 5000, trigger: "background" }), /isn't one of|changes things/);
  assert.equal(h.reader.turns, 3);

  // The morning's background check lists only servers that are on: a new server that's off gets no turn.
  await h.store.mutate(f => { delete f.servers[CHAT]; });
  await h.tools.discover("always", { list: "wanted" });
  assert.equal(h.reader.turns, 3);
});

test("mcpproxy installed: its host wins and the agent reader never runs (nothing read twice)", async t => {
  const h = await agentHost(t, { mcpproxy: true, on: [ISSUES] });
  await h.tools.discover("always", { list: "all" });
  assert.equal(h.tools.host(), "mcpproxy");
  assert.equal(h.reader.turns, 0);
  assert.ok(!h.cli.some(c => c[0] === h.fake.command), "no agent CLI asked");
});

test("a Codex-only server is found with its health, and turned on like any other (tests/cli-reads.test.ts reads one)", async t => {
  const h = await agentHost(t, { codexOnly: true, on: ["acme-cx"] });
  const ups = await h.reader.upstreams(true);
  assert.deepEqual(ups.map(u => [u.name, u.host]), [["acme-cx", "codex"]]);
  assert.deepEqual(upstreamHealth(ups[0]), { health: "ok", detail: null });
  assert.equal(h.reader.turns, 0);
});

test("the Sources card on the agent reader: recipes start off, health in its host's words, no row says mcpproxy", async t => {
  const h = await agentHost(t);
  const d = await h.tools.discover("always", { list: "all" });
  const ups = await h.reader.upstreams();
  const rows = briefSources({ upstreams: ups, matched: d.matched, on: {}, reads: {}, github: { accounts: 1 }, defaultsOff: true });
  const by = Object.fromEntries(rows.map(r => [r.server ?? r.id, r]));
  assert.equal(by[ISSUES].on, false, "nothing runs unset: off until turned on");
  assert.equal(by[ISSUES].detail, "Off until you turn it on.");
  assert.equal(by[ISSUES].via, "claude");
  assert.match(by["claude.ai Ovenbird Mail"].detail ?? "", /claude\.ai's Connectors settings/);
  assert.equal(by["acme-cal"].health, "failed");
  const turnedOn = briefSources({ upstreams: ups, matched: d.matched, on: { [sourceId(ISSUES)]: true }, reads: {}, github: { accounts: 1 }, defaultsOff: true });
  assert.equal(turnedOn.find(r => r.server === ISSUES)!.health, "ok");
  assert.doesNotMatch(JSON.stringify(rows), /mcpproxy/i);
});

test("viewing never spends: opening Sources settings lists servers with their CLI health and runs no model turn", async t => {
  let brief: MorningBriefStore | null = null;
  const h = await agentHost(t, { wanted: async () => new Set(Object.entries((await brief!.read()).sources.on).filter(([id, v]) => v && id.startsWith("mcp:")).map(([id]) => id.slice(4))) });
  brief = testStore(MorningBriefStore, h.dir);
  const sources = new BriefSources({ store: brief, tools: h.tools, deviceZone: () => "UTC", ranker: async () => ({ lastRunAt: null, health: {}, errors: {} }), sweep: async () => null, githubAccounts: async () => ["alice"], probe: async () => {} });

  // The briefSourcesRpc as Settings -> Connections opens it, twice: the servers come from `claude mcp list`, no turn runs.
  await sources.view({ check: true }); await sources.settled();
  const v = await sources.view({ check: true }); await sources.settled();
  assert.equal(h.reader.turns, 0, "opening the settings made a model call");
  assert.deepEqual(await h.fake.runs(), []);
  assert.ok(h.cli.some(c => c[0] === h.fake.command && c[1] === "mcp"), "the servers come from the CLI's list");
  const by = Object.fromEntries(v.sources.map(r => [r.server ?? r.id, r]));
  assert.equal(by[ISSUES].kind, "skipped");
  assert.equal(by[ISSUES].canToggle, true, "a found server can be turned on before it's listed");
  assert.match(by[ISSUES].adds, /^Found/);
  assert.equal(by["claude.ai Ovenbird Mail"].health, "sign-in", "health is the CLI's");
  assert.equal(by["acme-cal"].health, "failed");

  // Turning one on lists only that one.
  await sources.set({ on: { [sourceId(ISSUES)]: true } }); await sources.settled();
  assert.equal(h.reader.turns, 1);
  assert.deepEqual(Object.keys((await h.store.read()).servers), [ISSUES]);
  const on = (await sources.view()).sources.find(r => r.server === ISSUES)!;
  assert.deepEqual([on.kind, on.on], ["recipe", true]);

  // Check sources again lists the rest; viewing afterwards still spends nothing.
  await sources.set({ check: true }); await sources.settled();
  assert.equal(h.reader.turns, 2);
  await h.store.mutate(f => { delete f.servers[CHAT]; });
  await sources.view({ check: true }); await sources.settled();
  assert.equal(h.reader.turns, 2);
});

test("no UI string says mcpproxy: only the host id compared in code", async () => {
  for (const f of ["client/morning-brief-settings.tsx", "client/new.tsx", "client/compass-settings.tsx", "shared/compass.ts", "server/ask.ts", "server/compass.ts", "server/morning-brief.ts"]) {
    // Comments may name it; the words a person sees may not.
    const src = (await readFile(f, "utf8")).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/ .*$/gm, "");
    const strings = [...src.matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)].map(m => m[2]).filter(x => /mcpproxy/i.test(x));
    const allowed = ["mcpproxy"];
    for (const s of strings) assert.ok(allowed.includes(s), `${f}: "${s}"`);
  }
});

/** A gather window no other timer uses, so `closesOnReads` can tell the round's timer from every other one. */
const HELD_GATHER_MS = 987_654;
/**
 * A round that closes once `n` reads are in it, never on a clock: what a part of the round does before its first read
 * (the sweep reads its file) may take any time on a busy machine. A read that isn't in the round it should be in (one
 * asked after another's result, a round split in two) leaves a round short; it closes after until's hang guard, as a
 * turn too many.
 */
function closesOnReads(t: test.TestContext, reader: AgentReader, n: number) {
  const real = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", ((...args: Parameters<typeof setTimeout>) => args[1] === HELD_GATHER_MS
    ? void until(() => (reader["round"]?.calls.length ?? 0) >= n, `${n} reads in the round`).catch(() => undefined).then(() => args[0]())
    : Reflect.apply(real, globalThis, args)) as typeof setTimeout);
}

test("a-morning-is-one-read: the morning round's reads (the Linear queue's 3 states, chat, calendar) are one reader turn", async t => {
  const h = await agentHost(t, { calendar: true, on: [ISSUES, CHAT, CAL], gatherMs: HELD_GATHER_MS });
  await h.tools.discover("always", { list: "all" });
  const listed = h.reader.turns;
  closesOnReads(t, h.reader, 5);
  // The sweep over the real directory: each state's first page goes out at once; one page each.
  const asked: string[] = [];
  const linear = {
    async queuePage(state: string, cursor: string | null) { asked.push(state); await h.tools.call("linear", "list_issues", { assignee: "me", state, ...(cursor ? { cursor } : {}) }, { reason: "test", timeoutMs: 5000, trigger: "background" }); return { issues: [], next: null, readable: true, whole: true }; },
    async leftIssue() { return null; }, async viewerId() { return null; },
  };
  const queue = new LinearQueue({ store: testStore(LinearQueueStore, h.dir), linear, clock: async () => clockFor({ timeZone: "UTC" } as never, null), settings: async () => ({ ...BRIEF_SETTINGS_DEFAULT, states: ["triage", "unstarted", "started"] }) });
  const [sweep, chat, cal] = await Promise.all([
    queue.sweep("morning"),
    h.tools.call("chat", "messages", { keywords: "to:me", limit: 20 }, { reason: "test", timeoutMs: 5000, trigger: "background" }),
    h.tools.call("calendar", "events", { timeMin: "2026-03-03T00:00:00Z" }, { reason: "test", timeoutMs: 5000, trigger: "background" }),
  ]);
  assert.equal(sweep.ok, true);
  assert.deepEqual(asked.sort(), ["started", "triage", "unstarted"]);
  assert.equal(h.reader.turns - listed, 1, "the round was more than one reader turn");
  // Each caller got its own call's result, from the stream.
  assert.match(chat, /^READ mcp__claude_ai_Ovenbird_Chat__search_public_and_private /);
  assert.match(cal, /^READ mcp__claude_ai_Ovenbird_Calendar__list_events /);
  const read = (await h.fake.runs()).at(-1)!;
  assert.deepEqual(Object.keys(JSON.parse(read.grant)).sort(), ["ToolSearch", "mcp__claude_ai_Ovenbird_Calendar__list_events", "mcp__claude_ai_Ovenbird_Chat__search_public_and_private", "mcp__claude_ai_Ovenbird_Tracker__list_issues"],
    "the turn's grant is exactly the round's tools");
  // The reuse cache is filled per call: the ranker's later background read of the same call runs no turn.
  await h.tools.call("chat", "messages", { keywords: "to:me", limit: 20 }, { reason: "test", timeoutMs: 5000, trigger: "background" });
  assert.equal(h.reader.turns - listed, 1);
});

test("a-morning-is-one-read: the same call twice in a round is made once; a failed call fails only its caller", async t => {
  const h = await agentHost(t, { on: [ISSUES] });
  await h.tools.discover("always", { list: "all" });
  const listed = h.reader.turns;
  const args = { assignee: "me", limit: 3 };
  const [a, b] = await Promise.all([h.tools.call("linear", "list_issues", args, { reason: "test", timeoutMs: 5000, trigger: "background" }), h.tools.call("linear", "list_issues", args, { reason: "test", timeoutMs: 5000, trigger: "background" })]);
  assert.equal(a, b);
  assert.equal(h.reader.turns - listed, 1);
  const read = (await h.fake.runs()).at(-1)!;
  assert.equal(read.argv[read.argv.indexOf("--max-turns") + 1], "4", "one planned call");
});

test("a source read says whose it is: a developer's Ask preview on the agent reader reads past the background ceiling; a background Ask waits (#979)", async t => {
  // #979: Ask's reads went to the agent reader with no trigger, so the reader charged them to the background budget and a
  // developer's preview failed with "hourly budget for background AI work is used" once background use was over the
  // ceiling. Every source read now names its trigger (the type requires it), and the reader's turn takes it.
  const log = join(await tempDir(t, "source-hosts-ceiling-"), "usage.jsonl");
  const ceiling = new AiJobs({ logPath: log, ceiling: { tokensPerHour: 0, callsPerHour: 0 } });
  const h = await agentHost(t, { on: [ISSUES], jobs: ceiling });
  await h.tools.discover("always", { list: "all" });
  const tools = await h.tools.serverTools(ISSUES);
  assert.ok(tools.some(x => x.name === "list_issues"));
  const now = Date.parse("2026-11-24T07:30:00Z");
  const plan = { v: 2 as const, at: new Date(now).toISOString(), hash: toolsHash(tools), says: null, steps: [{ use: "read" as const, tool: "list_issues", args: { assignee: "me" } }] };
  const items = new AiJobs({ runner: async () => ({ text: JSON.stringify({ items: [] }), costUsd: null, inputTokens: null, outputTokens: null }) });
  const deps = { tools: h.tools, jobs: items, role: async () => ({ provider: "claude", model: "haiku", thinking: null }) };
  const background = await askSource(deps, ISSUES, { since: now - 86_400_000, now, timeZone: "UTC", plan, trigger: "background" });
  assert.match(String(background.error), /hourly budget|ceiling/i, "a background Ask is held by the ceiling");
  const developer = await askSource(deps, ISSUES, { since: now - 86_400_000, now, timeZone: "UTC", plan, trigger: "developer" });
  assert.equal(developer.error, null, "the developer's preview is theirs, not the background budget's");
});

test("a signed-out CLI's refusal is the reader's error in its own words, not \"success\" (2026-12-20)", () => {
  const s = parseReaderStream(JSON.stringify({ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login" }));
  assert.equal(s.error, "Not logged in · Please run /login");
  assert.equal(parseReaderStream(JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true })).error, "error_max_turns");
});

test("two servers Claude Code gives the same tool names: neither is read, so no reply is ever another's", async t => {
  const dir = await tempDir(t, "source-hosts-"); let turns = 0;
  const reader = new AgentReader({ jobs: new AiJobs(), cli: { claudeReads: async () => { turns++; throw new Error("a read ran"); } }, store: testStore(SourceToolsStore, dir), gatherMs: 5, claudeJson: join(dir, "none.json"),
    run: async (c, a) => { if (c === "claude" && a[0] === "mcp") return ["a.b", "a_b", "acme", "acme__notes"].map(n => `${n}: npx x - ✔ Connected`).join("\n"); throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); },
    role: async () => ({ provider: "claude", model: null }), wanted: async () => new Set() });
  const read = (server: string, tool: string) => reader.read(server, tool, {}, { reason: "t", timeoutMs: 1_000, trigger: "background" });
  for (const [server, tool] of [["a.b", "list_notes"], ["a_b", "list_notes"], ["acme", "notes__list"]]) await assert.rejects(read(server, tool), /another server's tool/, `${server} ${tool}`);
  assert.equal(turns, 0);
  await assert.rejects(read("acme", "list_notes"), /a read ran/, "a name only one server has is read");
  // Settings says it beforehand, on both rows and on no other, and no turn is spent listing them.
  const rows = new Map((await reader.upstreams()).map(u => [u.name, u]));
  assert.equal(rows.get("a.b")!.summary, 'Claude Code can\'t tell "a.b" from "a_b", so Follow-up reads neither. Rename one of them there.');
  assert.equal(rows.get("a_b")!.summary, 'Claude Code can\'t tell "a_b" from "a.b", so Follow-up reads neither. Rename one of them there.');
  assert.deepEqual(upstreamHealth(rows.get("a.b")), { health: "off", detail: rows.get("a.b")!.summary }, "the row's own words, not Claude Code's waiting line");
  for (const name of ["acme", "acme__notes"]) assert.doesNotMatch(rows.get(name)!.summary ?? "", /can't tell/);
});

test("a server whose own name holds a colon is read as itself, never as the part before it", async () => {
  const asked: string[][] = []; const tool = (server: string): ReadTool => ({ server, name: "list_notes", description: "", props: [], required: [] });
  const tools = new SourceDirectory(async () => { throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); });
  tools.useAgent({ tools: async () => [tool("plugin"), tool("plugin:acme:notes")], read: async (server: string, name: string) => { asked.push([server, name]); return "{}"; } } as unknown as AgentReader);
  await tools.callTool("plugin:acme:notes", "list_notes", {}, { reason: "t", timeoutMs: 1_000, trigger: "background" });
  assert.deepEqual(asked, [["plugin:acme:notes", "list_notes"]]);
});
