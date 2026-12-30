import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { INSTRUCTIONS_LEAD, turnEndCheck, TurnEnd, type TurnEndInput } from "../server/turn-end";
import { CodexHooks, FOLLOW_UP_CODEX_EVENTS, listCodexHooks, readCodexHooks, type ListedHook } from "../server/codex-hooks";
import { toolsCheck } from "../shared/onboarding";
import { reconcileHooks } from "../server/agent-hooks";
import { INSTRUCTIONS_TOOL, SYSTEM_PROMPT_ENV, withSystemPrompt, type BridgeTexts, type PromptDeps } from "../server/session-prompt";
import * as agentText from "../shared/agent-text.mjs";
import type { AgentToolDefinition } from "@getpaseo/plugin/server";
import { rm, tempDir } from "./support/store-temp-dir";

/**
 * Invariant 179, a-hook-codex-doesnt-run-falls-back. Codex runs a hook only after the developer reviews it in Codex's
 * /hooks: an unreviewed or changed hook is skipped, silently. 2026-11-29 harness run (Codex 0.167, a fresh login): none
 * of Follow-up's four hooks ran, so a Codex agent's turn ended with no sync reminder, no needs_you nudge and no due
 * tasks, while the turn-end event path skipped it because Codex "has the hook".
 */

const NOW = 10_000;
/** A tracked main agent's turn the developer started, which changed something and neither synced nor called needs_you. */
const input = (over: Partial<TurnEndInput> = {}): TurnEndInput => ({
  provider: "codex", entry: { role: "main", workspaceId: "w1" },
  items: [{ type: "user_message", text: "Fix the export, please." }, { type: "tool_call", name: "shell", callId: "c1" }],
  startedAt: 1000, syncedAt: null, needsYouAt: null, nudge: true, receipt: {}, now: NOW, ...over,
});

test("a-hook-codex-doesnt-run-falls-back: a Codex agent whose Stop hook Codex doesn't run gets the turn-end checks by message", () => {
  const text = turnEndCheck(input({ hooksRun: false })).text;
  assert.match(text ?? "", /sync_workspace/, "the sync reminder");
  assert.match(text ?? "", /follow_needs_you once/, "the needs_you nudge");
});

test("a-hook-codex-doesnt-run-falls-back: while Codex runs the hook (or it isn't known yet), the event stays quiet: never both", () => {
  assert.equal(turnEndCheck(input({ hooksRun: true })).text, null);
  assert.equal(turnEndCheck(input()).text, null);
  assert.equal(turnEndCheck(input({ provider: "opencode", hooksRun: true })).text !== null, true, "a provider without the hook always gets the event");
});

test("sync-only-after-a-changing-turn: a turn of reads and schema loads isn't asked to sync, the Stop hook's rule", () => {
  const reads = [{ type: "user_message", text: "Why does the parser skip blank lines?" }, { type: "tool_call", name: "ToolSearch", callId: "c1" }, { type: "tool_call", name: "Read", callId: "c2" }];
  const text = turnEndCheck(input({ hooksRun: false, items: reads })).text ?? "";
  assert.doesNotMatch(text, /sync_workspace/);
  assert.doesNotMatch(text, /follow_needs_you once/, "nor the needs_you nudge (needs-you-only-after-a-changing-turn)");
});

test("a-hook-codex-doesnt-run-falls-back: the worker sends the message for that Codex agent", async () => {
  const sent: string[] = [];
  const turnEnd = new TurnEnd({
    input: async () => ({ entry: { role: "main", workspaceId: "w1" }, syncedAt: null, needsYouAt: null, nudge: true, receipt: {} }),
    saveReceipt: async () => undefined,
    send: async (_agentId, _workspaceId, text) => { sent.push(text); },
    hooksRun: provider => provider === "codex" ? false : null,
    now: () => NOW,
  });
  turnEnd.turnStarted("a1", "codex");
  const items = [{ type: "user_message", text: "Fix the export, please." }, { type: "tool_call", name: "shell", callId: "c1" }];
  await turnEnd.turnEnded({ id: "a1", provider: "codex", parentAgentId: null }, { kind: "completed" }, "t1", items);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /sync_workspace/);
});

// Codex's hooks/list, as Codex 0.167 answers it (fields trimmed to what Follow-up reads; fictional paths).
const USER_HOME = "/home/user";
const SCRIPT = "/home/user/.paseo/plugin-data/follow-up/agent-hook.mjs";
const listed = (trust: Record<string, string>, extra: ListedHook[] = []): ListedHook[] => [
  ...FOLLOW_UP_CODEX_EVENTS.map((eventName, i) => ({ key: `/home/user/.codex/hooks.json:${eventName}:${i}:0`, eventName, command: `node "$HOME"/'.paseo/plugin-data/follow-up/agent-hook.mjs'`, enabled: true, trustStatus: trust[eventName] ?? "trusted" })),
  ...extra,
];

test("a-hook-codex-doesnt-run-falls-back: Codex's own list decides, for Follow-up's hooks only", () => {
  assert.deepEqual(readCodexHooks(listed({}), SCRIPT, USER_HOME), { stopRuns: true, notRunning: [] }, "all reviewed");
  const fresh = readCodexHooks(listed({ sessionStart: "untrusted", userPromptSubmit: "untrusted", postToolUse: "untrusted", stop: "untrusted", preToolUse: "untrusted" }), SCRIPT, USER_HOME);
  assert.equal(fresh.stopRuns, false, "a new user: nothing reviewed");
  assert.deepEqual(fresh.notRunning, [...FOLLOW_UP_CODEX_EVENTS]);
  const changed = readCodexHooks(listed({ stop: "modified" }), SCRIPT, USER_HOME);
  assert.equal(changed.stopRuns, false, "reviewed, then changed: Codex skips it again");
  assert.deepEqual(changed.notRunning, ["stop"]);
  assert.equal(readCodexHooks(listed({}).map(h => h.eventName === "stop" ? { ...h, enabled: false } : h), SCRIPT, USER_HOME).stopRuns, false, "turned off in /hooks");
  assert.equal(readCodexHooks(listed({ stop: "managed" }), SCRIPT, USER_HOME).stopRuns, true, "an admin-managed hook runs");
  assert.equal(readCodexHooks([{ key: "k", eventName: "stop", command: "python3 /tmp/other.py", trustStatus: "trusted" }], SCRIPT, USER_HOME).stopRuns, false, "another tool's hook isn't Follow-up's");
  assert.equal(readCodexHooks(listed({}).map(({ trustStatus: _t, ...h }) => h), SCRIPT, USER_HOME).stopRuns, true, "no trust status: no review step, it runs");
});

test("a-hook-codex-doesnt-run-falls-back: Follow-up knows its hooks however the command spells the script ($HOME or absolute)", () => {
  const written = (script: string, home: string) => FOLLOW_UP_CODEX_EVENTS.map((eventName, i) => ({ key: `k${i}`, eventName, command: reconcileHooks({}, script, home).hooks!.Stop[0].hooks![0].command!, enabled: true, trustStatus: "trusted" }));
  const underHome = written(SCRIPT, "/home/user");
  assert.ok(!underHome[0].command.includes(SCRIPT), "the default data dir is spelled from $HOME");
  assert.deepEqual(readCodexHooks(underHome, SCRIPT, USER_HOME), { stopRuns: true, notRunning: [] }, "reviewed hooks spelled from $HOME run");
  assert.deepEqual(readCodexHooks(written("/srv/paseo/plugin-data/follow-up/agent-hook.mjs", "/home/user"), "/srv/paseo/plugin-data/follow-up/agent-hook.mjs", "/home/user"), { stopRuns: true, notRunning: [] }, "an absolute path outside the home dir");
});

/** A stand-in `codex` whose app-server answers initialize and hooks/list the way Codex does. */
async function fakeCodex(t: { after(fn: () => Promise<void>): void }, reply: string): Promise<{ command: string; log: string }> {
  const dir = await tempDir(t, "codex-hooks-");
  const command = join(dir, "codex"); const log = join(dir, "env.log");
  await writeFile(command, `#!${process.execPath}
const { appendFileSync } = require("node:fs");
appendFileSync(${JSON.stringify(log)}, (process.env.CODEX_HOME ?? "") + " " + process.argv.slice(2).join(" ") + "\\n");
let buf = "";
process.stdin.on("data", d => { buf += d; let i; while ((i = buf.indexOf("\\n")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
  if (m.method === "initialize") process.stdout.write(JSON.stringify({ id: m.id, result: { userAgent: "codex" } }) + "\\n");
  if (m.method === "hooks/list") process.stdout.write(${JSON.stringify(reply)}.replace('"ID"', String(m.id)) + "\\n"); } });
`, { mode: 0o755 });
  return { command, log };
}

test("a-hook-codex-doesnt-run-falls-back: Follow-up asks Codex's app server, in that Codex home", async t => {
  const hooks = listed({ stop: "untrusted" });
  const { command, log } = await fakeCodex(t, JSON.stringify({ id: "ID", result: { data: [{ cwd: "/home/user", hooks, warnings: [], errors: [] }] } }));
  assert.deepEqual(await listCodexHooks({ codexHome: "/home/user/.codex", command }), hooks);
  assert.match(await readFile(log, "utf8"), /^\/home\/user\/\.codex app-server/);
});

test("a-hook-codex-doesnt-run-falls-back: a Codex without hooks/list (no review step) runs the hooks", async t => {
  const { command } = await fakeCodex(t, JSON.stringify({ id: "ID", error: { code: -32601, message: "Method not found" } }));
  assert.equal(await listCodexHooks({ codexHome: "/home/user/.codex", command }), null);
  const hooks = new CodexHooks({ codexHome: "/nonexistent", script: SCRIPT, home: USER_HOME, list: () => listCodexHooks({ codexHome: "/nonexistent", command }) });
  await hooks.refresh();
  assert.equal(hooks.hooksRun(), true);
});

test("a-hook-codex-doesnt-run-falls-back: Codex is asked again only when its hook files change", async t => {
  const home = await tempDir(t, "codex-home-");
  await writeFile(join(home, "hooks.json"), "{}");
  let asks = 0; let answer = listed({ stop: "untrusted" });
  const hooks = new CodexHooks({ codexHome: home, script: SCRIPT, home: USER_HOME, list: async () => { asks++; return answer; } });
  assert.equal(hooks.hooksRun(), null, "unknown until asked: the hook is assumed to run");
  await hooks.refresh(); await hooks.refresh();
  assert.deepEqual([asks, hooks.hooksRun()], [1, false], "one ask while nothing changed");
  // The developer reviews them in /hooks: Codex writes config.toml.
  answer = listed({}); await writeFile(join(home, "config.toml"), "[hooks.state]\n");
  await hooks.refresh();
  assert.deepEqual([asks, hooks.hooksRun(), hooks.notRunning()], [2, true, []]);
});

test("a-hook-codex-doesnt-run-falls-back: the checks step says it once, plainly", () => {
  const rows = toolsCheck({ config: null, nativeAgents: 0, hookError: null, codexHooksOff: ["stop"] });
  const row = rows.find(r => r.id === "codex-hooks");
  assert.ok(row && row.state === "warn");
  assert.match(row.detail, /Codex skips Follow-up's hooks until you approve them/);
  assert.match(row.detail, /reminders as a message/); assert.doesNotMatch(row.detail, /shell commands/, "that hook runs");
  const shell = toolsCheck({ config: null, nativeAgents: 0, hookError: null, codexHooksOff: ["preToolUse"] }).find(r => r.id === "codex-hooks")!;
  assert.match(shell.detail, /shell commands aren't checked/); assert.doesNotMatch(shell.detail, /reminders/);
  assert.match(row.fix?.text ?? "", /\/hooks/);
  assert.equal(toolsCheck({ config: null, nativeAgents: 0, hookError: null, codexHooksOff: [] }).some(r => r.id === "codex-hooks"), false);
});

// The instructions, where the hook won't add them: the system prompt where it can carry them (Paseo 0.17+, Codex
// 0.121+), else the first turn-end message (Paseo 0.15 and 0.16). 2026-11-29: on Paseo 0.15.4 a Codex agent with
// unreviewed hooks got no Follow-up text at all; given an instructions tool, it never saw it (Codex lists MCP tools to the
// model only when it searches for one) and answered that it had none.
const codexOpen = () => ({ agentId: "a1", provider: "codex", purpose: "interactive", tools: [] as AgentToolDefinition[], env: { FOLLOW_UP_TOOLS: "native", FOLLOW_UP_ROOT: "1", FOLLOW_UP_BRIEF: "codex" } as Record<string, string> });
const promptDeps = (host: boolean, hooksRun: boolean | null, pending: Record<string, string> = {}): PromptDeps => ({
  hostSupports: async () => host, providerSupports: async () => true, bridge: async () => agentText as BridgeTexts,
  workspace: async () => "Maintain this tracked workspace's Follow-up sidebar (fixture).", hooksRun: async () => hooksRun,
  pending: (agentId, text) => { pending[agentId] = text; },
});

test("a-hook-codex-doesnt-run-falls-back: on Paseo 0.15 a Codex whose hooks don't run gets its instructions in the first turn-end message", async () => {
  const pending: Record<string, string> = {};
  const out = await withSystemPrompt(codexOpen(), promptDeps(false, false, pending));
  assert.match(pending.a1 ?? "", /Maintain this tracked workspace/, "handed to the turn-end message");
  assert.equal(out.tools?.some(t => t.name === INSTRUCTIONS_TOOL), false, "no tool: Codex wouldn't show it");
  assert.equal(out.appendSystemPrompt, undefined);
  assert.equal(out.env[SYSTEM_PROMPT_ENV], undefined, "no claim of a system prompt it never got");

  const sent: string[] = [];
  const turnEnd = new TurnEnd({
    input: async () => ({ entry: { role: "main", workspaceId: "w1" }, syncedAt: NOW, needsYouAt: NOW, nudge: true, receipt: {} }),
    saveReceipt: async () => undefined,
    send: async (_agentId, _workspaceId, text) => { sent.push(text); },
    hooksRun: () => false, now: () => NOW,
  });
  turnEnd.pending("a1", pending.a1);
  const end = async (text: string) => { turnEnd.turnStarted("a1", "codex"); await turnEnd.turnEnded({ id: "a1", provider: "codex", parentAgentId: null }, { kind: "completed" }, "t1", [{ type: "user_message", text }]); };
  await end("What does this repo do?");
  assert.equal(sent.length, 1, "sent even though nothing else is due");
  assert.ok(sent[0].includes(INSTRUCTIONS_LEAD) && /Maintain this tracked workspace/.test(sent[0]));
  await end(sent[0]); // the reply to that message: never checked
  await end("And the tests?");
  assert.equal(sent.length, 1, "once a session");
});

test("a-hook-codex-doesnt-run-falls-back: with the hook running (or not known), nothing changes on Paseo 0.15", async () => {
  for (const hooksRun of [true, null]) {
    const pending: Record<string, string> = {};
    const out = await withSystemPrompt(codexOpen(), promptDeps(false, hooksRun, pending));
    assert.equal(out.tools?.some(t => t.name === INSTRUCTIONS_TOOL), false, `hooksRun ${hooksRun}: the hook adds it`);
    assert.deepEqual(pending, {}, `hooksRun ${hooksRun}: no turn-end copy`);
  }
});

test("a-hook-codex-doesnt-run-falls-back: the instructions ride a turn-end message that goes anyway", () => {
  const text = turnEndCheck(input({ hooksRun: false, instructions: "Fixture instructions." })).text ?? "";
  assert.match(text, /sync_workspace/);
  assert.ok(text.endsWith(`${INSTRUCTIONS_LEAD}\n\nFixture instructions.`));
  assert.equal(turnEndCheck(input({ hooksRun: true, instructions: "Fixture instructions." })).text, null, "the hook covers it");
});

test("a-hook-codex-doesnt-run-falls-back: on Paseo 0.17 it is in the system prompt, as for every provider", async () => {
  const out = await withSystemPrompt(codexOpen(), promptDeps(true, false));
  assert.match(out.appendSystemPrompt?.join("\n") ?? "", /Maintain this tracked workspace/);
  assert.match(out.env[SYSTEM_PROMPT_ENV] ?? "", /workspace/);
  assert.equal(out.tools?.some(t => t.name === INSTRUCTIONS_TOOL), false);
});

test("a-hook-codex-doesnt-run-falls-back: Follow-up's hooks in a Codex home of the agent's own count, not the worker's", async t => {
  const asked: string[] = [];
  const hooks = new CodexHooks({ codexHome: "/home/user/.codex", script: SCRIPT, home: USER_HOME, list: async home => { asked.push(home); return home === "/srv/codex-home" ? listed({ stop: "untrusted" }) : listed({}); } });
  await hooks.refresh("/srv/codex-home");
  assert.deepEqual(asked, ["/srv/codex-home"]);
  assert.equal(hooks.hooksRun("/srv/codex-home"), false);
  assert.equal(hooks.hooksRun(), null, "the worker's home wasn't asked");
  assert.deepEqual(hooks.notRunning(), ["stop"]);
  t.diagnostic("per-home answers");
});

test("a-hook-codex-doesnt-run-falls-back: a HOME of Codex's own, where the $HOME-spelled script isn't, counts as not running", async () => {
  const hooks = new CodexHooks({ codexHome: "/srv/codex-home", script: SCRIPT, home: USER_HOME, list: async () => listed({}) });
  await hooks.refresh("/srv/codex-home", "/srv/sandbox-home");
  assert.equal(hooks.hooksRun("/srv/codex-home"), false, "the hook would look under /srv/sandbox-home and run nothing: the turn-end event covers it");
  assert.deepEqual(hooks.notRunning(), [...FOLLOW_UP_CODEX_EVENTS]);
  await hooks.refresh("/srv/codex-home", USER_HOME);
  assert.equal(hooks.hooksRun("/srv/codex-home"), true, "the same files, asked again once that HOME changes back");
});
