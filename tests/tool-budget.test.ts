import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as bridge from "../shared/agent-text.mjs";
import { actionTools, callableTools, findActions, lookupTools, overseerTools, resolveAction, runTool, schemas, toolList, tools, withOverseer, type ToolTuple } from "../server/mcp.mjs";
import { attachableTools, availableTools } from "../server/native-tools";
import { withSystemPrompt, type PromptDeps } from "../server/session-prompt";
import { WAIT_TOOLS } from "../server/wait";
import { shipped } from "./support/shipped";
import { fixture as outsideHook, open as openRun } from "./support/outside-hook";
import { rm, tempDir } from "./support/store-temp-dir";
import { hookEnv } from "./support/hook-env";

// Invariant 139, agent-tools-by-role: each kind of agent lists the tools its role uses (ROLE_TOOLS in server/mcp.mjs),
// and every other action stays reachable through find_action/run_action. Before (2.6.0-beta.2) every root agent listed
// all 99 actions: main 117 tools ≈22.1k tokens, an untracked root agent 101 ≈17.7k, the Overseer 107 ≈18.6k.

/** Tokens a tool list costs an agent that loads its schemas (Codex, ACP): chars ÷ 3.6 over the listed JSON, as measured in the harness. */
const tokens = (list: ToolTuple[]) => Math.round(JSON.stringify(schemas(list)).length / 3.6);
const names = (list: ToolTuple[]) => list.map(t => t[0]);

// [recovery, contributor, brief, briefOnly, actions] per role, as the bridge and the native attach call toolList.
const ROLES = {
  main: [false, false, true, false, true],
  contributor: [false, true, true, false, true],
  recovery: [true, false, false, false, false],
  untracked: [false, false, true, true, true],
} as const;
const listed = (role: keyof typeof ROLES, overseer = false) => { const l = toolList(...ROLES[role]); return overseer ? withOverseer(l, true, false) : l; };

// Budgets in tokens, with room for a sentence or two. Raising one is a decision: say why in the PR.
// 2026-12-17, invariant 1001: overseer 2500 → 2550 for the `command` field on needs_you and update_obligation (~35
// tokens): an action's command is a field so every surface can offer Copy and Open in terminal.
// 2026-12-22 (an-ask-carries-its-text): overseer 2550 → 2580 for the `text` field on the same two tools (11 over).
// 2026-12-27 (asks-say-what-they-replace): overseer is measured on the list the Assistant gets (withOverseer, without the
// actions it lists directly). Before, it counted wait_for_checks and make_main_agent, which the Assistant doesn't have
// (~370 tokens). With record_answer and withdraw_question for its own asks the real list is ~2,390; the budget stays.
const BUDGET = { main: 6200, contributor: 2450, recovery: 2800, untracked: 1500, overseer: 2580, nativeRoot: 6600 };
// 2026-12-28 (a-wait-ends-with-one-message-and-its-note): 2580 → 2620 for tell_me_when, which the Assistant didn't have at
// all: it wrote its own shell loops for approvals, merges and deploys. The rest came out of the room its list had left.
BUDGET.overseer += 40;

test("each role's tool list stays inside its token budget", () => {
  const measured = {
    main: tokens(listed("main")), contributor: tokens(listed("contributor")), recovery: tokens(listed("recovery")),
    untracked: tokens(listed("untracked")), overseer: tokens(listed("untracked", true)),
    nativeRoot: tokens(attachableTools({ recovery: false, brief: true, root: true, overseer: false })),
  };
  for (const [role, budget] of Object.entries(BUDGET)) assert.ok(measured[role as keyof typeof measured] <= budget, `${role}: ${measured[role as keyof typeof measured]} tokens, budget ${budget}`);
  assert.ok(listed("main").length <= 24, `main lists ${listed("main").length} tools`);
});

// Invariant 208 (agent-text-has-one-home): bytes Follow-up's tools add to every request of a tracked main agent, as
// Claude Code sends each one (the mcp__paseo__follow_ name, the description and the input schema). Measured 2026-12-02
// on the native attach, before → after: total 20,494 → 16,251 B over 22 tools; update_obligation 4,498 → 2,696,
// ask_question 2,087 → 1,570, needs_you 1,949 → 1,616. Descriptions before: update_obligation 2,232 chars,
// ask_question 1,148, acknowledge_batch 865, show_card 831, needs_you 806; after, the longest is show_card's 798 (its
// block grammar). The per-tool cap is the largest tool after (update_obligation, two-thirds of it schema whose field
// names can't change) with a little room; the description cap is the longest description after with a little room.
// A budget is a ceiling, not a target; raising one is a decision: say why in the PR.
// 2026-12-16 (working-means-something-is-moving): total 16,800 → 16,900 for update_obligation's waitsFor (an upstream
// wait the task row says and that counts as moving it), 63 B over, and perTool 2,800 → 2,900 for the same field on
// update_obligation, the largest tool; the field's description is two words.
// 2026-12-17, invariant 1001: total 16,800 → 17,000 for the same `command` field (~140 B over two tools).
// 2026-12-17 (every-developer-turn-has-a-disposition): total 16,900 → 17,000 for sync_workspace's `answered` and
// update_obligation's `fromTurn` (the one-call clear and the turn a task records, named by the turn-end line), 79 B over;
// each field's description is two or three words and the line says the rest.
// 2026-12-19 (merging main into the stack): main's `command` and this stack's `answered`/`fromTurn` were each budgeted
// to 17,000 from different bases; together 17,113 B, update_obligation 2,926. Raised to cover both (next 100 / 50),
// not to restore headroom.
// 2026-12-22 (an-ask-carries-its-text): total 17,200 → 17,400 and perTool 2,950 → 3,000 for `text` on needs_you,
// ask_question and update_obligation (190 B over the three): a text the developer sends or pastes had no field, so
// agents left it in the chat. The words that explain it sit in the refusal, not here.
// 2026-12-23 (any-agent-starts-a-workspace): total 17,400 → 18,100 for start_workspace, listed directly (~735 B, ~185
// tokens): an agent the developer asked for a workspace searched three times and read Paseo's documentation twice to
// find the tools for it, so this one is there without a search.
// 2026-12-28 (a-wait-ends-with-one-message-and-its-note): the total stays. tell_me_when takes ~180 B more than
// wait_for_checks, its old name, and update_obligation gave up what it said about sleep loops, CI and due tasks.
const TOOL_BYTES = { total: 18_100, perTool: 3_000, description: 850 };
const sent = (t: { name: string; description: string; inputSchema: unknown }) => JSON.stringify({ name: `mcp__paseo__follow_${t.name}`, description: t.description, input_schema: t.inputSchema }).length;

test("agent-text-has-one-home: a main agent's tool definitions stay inside their byte budget", () => {
  const shapes = schemas(attachableTools({ recovery: false, brief: true, root: true, overseer: false })) as { name: string; description: string; inputSchema: unknown }[];
  const total = shapes.reduce((sum, t) => sum + sent(t), 0);
  assert.ok(total <= TOOL_BYTES.total, `${shapes.length} tools: ${total} bytes, budget ${TOOL_BYTES.total}`);
  const over = shapes.filter(t => sent(t) > TOOL_BYTES.perTool).map(t => `${t.name}: ${sent(t)} bytes`);
  assert.deepEqual(over, [], `no tool over ${TOOL_BYTES.perTool} bytes`);
  const long = shapes.filter(t => t.description.length > TOOL_BYTES.description).map(t => `${t.name}: ${t.description.length} chars`);
  assert.deepEqual(long, [], `no description over ${TOOL_BYTES.description} chars: a rule that matters once a field is set goes in the reply`);
});

test("no role lists the action long tail; every action stays callable by the roles that had it", () => {
  for (const role of ["main", "untracked"] as const) {
    const list = names(listed(role));
    assert.deepEqual(list.filter(n => actionTools.some(t => t[0] === n)).sort(), role === "main" ? ["make_main_agent", "start_workspace"] : ["make_main_agent"], `${role} lists no action directly but the claim, and a main agent the start of a workspace`);
    assert.ok(list.includes("find_action") && list.includes("run_action"), `${role} has the lookup`);
    assert.deepEqual(names(callableTools(...ROLES[role])).filter(n => actionTools.some(t => t[0] === n)).sort(), names(actionTools).sort(), `${role} may still run every action`);
  }
  assert.deepEqual(names(callableTools(...ROLES.contributor)).filter(n => actionTools.some(t => t[0] === n)).sort(), ["agent_tree", "make_main_agent", "report_issue", "request_secrets"]);
  assert.deepEqual(names(callableTools(...ROLES.recovery)).filter(n => actionTools.some(t => t[0] === n) || n.endsWith("_action")), []);
  assert.ok(names(listed("contributor")).includes("run_action"), "a contributor reaches report_issue through the lookup");
  // Native: a session lists what its role could list for its lifetime; calls re-check the current role.
  const attached = names(attachableTools({ recovery: false, brief: true, root: true, overseer: false }));
  for (const role of ["main", "contributor", "untracked"] as const) for (const n of names(listed(role))) assert.ok(attached.includes(n), `${role}'s ${n} is attached`);
  const flags = { recovery: false, brief: true, root: true, overseer: false };
  assert.ok(!names(availableTools(flags, { role: "contributor", inbox: true })).includes("merge"), "a contributor can't run the long tail");
  assert.ok(names(availableTools(flags, { role: "main", inbox: true })).includes("merge"), "the main agent may still call an action by name (the CLI, the bridge)");
});

test("find_action finds by words, gives schemas by name and lists everything with no arguments", () => {
  const callable = callableTools(...ROLES.main);
  const found = findActions({ query: "assign reviewers" }, callable);
  assert.equal(found.actions[0]!.name, "add_reviewers");
  assert.ok(found.actions[0]!.input, "with its input schema");
  const byName = findActions({ names: ["merge", "nope"] }, callable);
  assert.equal(byName.actions[0]!.name, "merge"); assert.equal(byName.actions[0]!.destructive, true); assert.deepEqual(byName.unknown, ["nope"]);
  const all = findActions({}, callable);
  assert.equal(all.actions.length, actionTools.length);
  // 20,500 (was 20,000; 2026-12-14, invariant 470): set_report_destination took the list from 19,983 to ~20,090.
  // 20,800 (was 20,500; 2026-12-16, the-agents-pill-counts-the-whole-tree): agent_tree took the list from ~20,420 to ~20,610.
  // 21,200 (was 20,800; 2026-12-16, invariant 917): recommended_plugins + install_recommended on top of agent_tree.
  // 21,300 (2026-12-17): the Telegram line's two actions (telegram_status, telegram_act; one act for its four buttons)
  // took it to ~21,120.
  // 21,500 (2026-12-17): telegram_send, the Assistant's answer on Telegram, took it to ~21,300.
  // 21,800 (2026-12-17, secret requests): request_secrets adds ~250; an action, so it costs no role's list. turn_on_paseo_tools (tools-turn-on-waits-for-a-person, landed 2026-12-17) adds ~120.
  // 22,000 (2026-12-19, landed work closes itself): reopen_task, the way back for a task closed because its PRs landed,
  // took it from ~21,800 to ~21,910; an action, so it costs no role's list.
  // 22,500 (2026-12-20, the Slack line): slack_status, slack_act and slack_send, the Assistant's answer on Slack, took it
  // to ~22,170; actions, so they cost no role's list (and none at all while the line is off).
  // 22,800 (2026-12-21, one-row-for-old-tasks): still_needed and keep_or_drop_task, the Still needed? row's read and
  // answer, took it to ~22,540; actions, so they cost no role's list.
  // 23,100 (2026-12-22, everything-in-needs-you-takes-a-reply): reply_item, the Reply on any row or card, took it to
  // ~22,950; an action, so it costs no role's list.
  // 23,200 (2026-12-23, any-agent-starts-a-workspace): start_workspace, which untracked root agents reach through here,
  // took it to ~23,090.
  assert.ok(JSON.stringify(all).length < 23_200, "the whole list stays a few thousand tokens");
  assert.equal(findActions({}, callableTools(...ROLES.contributor)).actions.length, 4, "a contributor sees only its own four");
});

test("run_action errors name the action and say how to find it", () => {
  const main = callableTools(...ROLES.main);
  const error = (input: Record<string, unknown>, callable = main) => { try { resolveAction(input as never, callable); return ""; } catch (e) { return (e as Error).message; } };
  assert.match(error({ action: "merg" }), /"merg".*find_action/);
  assert.match(error({}), /run_action needs action.*find_action/);
  assert.match(error({ action: "merge", args: { bogus: 1 } }), /^merge: .*bogus.*find_action \{names: \["merge"\]\}/);
  assert.match(error({ action: "sync_workspace" }), /sync_workspace is a tool of its own.*call sync_workspace directly/);
  assert.match(error({ action: "merge" }, callableTools(...ROLES.contributor)), /merge isn't an action this session can run\. find_action/);
});

test("run_action takes the action's own path: follow.agent-act with the action's name and args", async () => {
  const calls: unknown[] = [];
  const out = await runTool(lookupTools.find(t => t[0] === "run_action")!, { action: "list_prs", args: { needs_reviewers: true } }, callableTools(...ROLES.main), async (method, input) => { calls.push({ method, input }); return { prs: [] }; });
  assert.deepEqual(calls, [{ method: "follow.agent-act", input: { tool: "list_prs", args: { needs_reviewers: true } } }]);
  assert.equal(out.name, "list_prs");
});

// Must-have: a tool Follow-up's own text tells a role to use is listed for that role. The text is the SessionStart hook
// (and on Paseo 0.17 the system prompt; the same text, test/session-prompt.test.ts), the Stop and turn-end texts, the
// Overseer's prompt and a repair batch's instructions. An action named there is fine only when the role has run_action.
const SCAN: Record<string, { env: Record<string, string>; scope?: object; role: keyof typeof ROLES; overseer?: boolean; wait?: boolean }> = {
  "tracked main, native": { env: { FOLLOW_UP_TOOLS: "native", FOLLOW_UP_ROOT: "1", FOLLOW_UP_BRIEF: "claude", FOLLOW_UP_WAIT: "1" }, scope: { role: "main", workspaceId: "w1" }, role: "main", wait: true },
  "tracked main, stdio": { env: { FOLLOW_UP_TOOLS: "stdio", FOLLOW_UP_ROOT: "1", FOLLOW_UP_BRIEF: "claude", FOLLOW_UP_BACKGROUND_WORK: "1" }, scope: { role: "main", workspaceId: "w1" }, role: "main" },
  "contributor, native": { env: { FOLLOW_UP_TOOLS: "native", FOLLOW_UP_ROOT: "1", FOLLOW_UP_WAIT: "1" }, scope: { role: "contributor", workspaceId: "w1" }, role: "contributor", wait: true },
  "untracked root, native": { env: { FOLLOW_UP_TOOLS: "native", FOLLOW_UP_ROOT: "1", FOLLOW_UP_BRIEF: "claude" }, role: "untracked" },
  "Assistant, native": { env: { FOLLOW_UP_TOOLS: "native", FOLLOW_UP_ROOT: "1", FOLLOW_UP_OVERSEER: "1", FOLLOW_UP_BRIEF: "claude" }, role: "untracked", overseer: true },
};
// A recovery session gets no session text (the hook returns first; tests/session-prompt.test.ts), so it isn't scanned.
// Named, not told: needs_you's text names ask_question only to say a question asked with it is already open.
const NAMED_NOT_TOLD: Record<string, string[]> = { ask_question: ["untracked"] };
const UNIVERSE = new Set([...tools, ...actionTools, ...overseerTools, ...lookupTools].map(t => t[0]).concat(WAIT_TOOLS).filter(n => n.includes("_")));

async function sessionStart(t: { after: (f: () => Promise<void>) => void }, scope: object | undefined, env: Record<string, string>) {
  const root = await tempDir(t, "tool-budget-");
  const directory = join(root, "plugin-data/follow-up"); await mkdir(join(directory, "hook-state"), { recursive: true });
  for (const file of ["agent-hook.mjs", "mcp.mjs"]) await writeFile(join(directory, file), shipped(file));
  await writeFile(join(directory, "hooks-enabled.json"), JSON.stringify({ expiresAt: Date.now() + 60_000, clientEntry: "/fixture/client.js" }));
  await writeFile(join(directory, "scopes.json"), JSON.stringify({ agents: scope ? { a1: scope } : {} }));
  await writeFile(join(directory, "brief.json"), JSON.stringify({ enable_inbox: true, enable_brief_nudge: true, pending: [] }));
  await writeFile(join(directory, "background-agents.json"), JSON.stringify({ agents: [] }));
  const blank = Object.fromEntries(["HOOK_IMPORT", "RECOVERY", "TOOLS", "PROVIDER", "ROOT", "BRIEF", "OVERSEER", "WAIT", "BACKGROUND_WORK", "SYSTEM_PROMPT"].map(k => [`FOLLOW_UP_${k}`, ""]));
  return new Promise<string>((ok, bad) => {
    const child = spawn(process.execPath, [join(directory, "agent-hook.mjs")], { env: hookEnv({ ...blank, PASEO_AGENT_ID: "a1", FOLLOW_UP_PROVIDER: "claude", ...env }), stdio: ["pipe", "pipe", "pipe"] });
    let out = ""; child.stdout.on("data", c => out += c); child.once("error", bad);
    child.once("exit", () => ok(out.trim() ? JSON.parse(out.trim()).hookSpecificOutput.additionalContext as string : ""));
    child.stdin.end(JSON.stringify({ session_id: "s1", hook_event_name: "SessionStart" }));
  });
}

for (const [name, s] of Object.entries(SCAN)) {
  test(`${name}: every tool its text names is one it lists`, async t => {
    process.env.FOLLOW_UP_HOOK_IMPORT = "1"; // the hook reads stdin unless told it is being imported
    // @ts-expect-error plain JS hook, generated into hook-source.ts
    const hook = await import("../server/agent-hook.mjs") as Record<string, unknown>;
    const deps: PromptDeps = { hostSupports: async () => true, providerSupports: async () => true, bridge: async () => bridge };
    const prompt = (await withSystemPrompt({ agentId: "a1", provider: "claude", purpose: "interactive", env: { ...s.env } }, deps)).appendSystemPrompt ?? [];
    const texts = [await sessionStart(t, s.scope, s.env), ...prompt];
    // The Stop hook's texts go only where the hook sends them: the nudge to root agents with the brief (shouldNudge),
    // due tasks to the tracked main agent, the checks line to every root agent.
    texts.push(String(hook.checksLine));
    if (s.role === "main" || s.role === "untracked") texts.push(String(hook.nudgeReason));
    if (s.role === "main") texts.push(String(hook.dueHeader), bridge.batchInstructions(null), bridge.batchInstructions({ mode: "github", reviewFix: null }));
    if (s.overseer) texts.push(await readFile(resolve("server/overseer-prompt.md"), "utf8"));
    const own = new Set([...names(listed(s.role, s.overseer)), ...(s.wait ? WAIT_TOOLS : [])]);
    const lookup = own.has("run_action");
    const text = texts.join("\n");
    assert.ok(text.length > 200, "the role has text to scan");
    // A follow_<name> is a direct tool call by definition: it must be listed.
    // (follow_settings is an action's own name, not a prefix; follow_session_instructions is the ACP text's own tool.)
    for (const m of text.matchAll(/\bfollow_([a-z_]+)\b/g)) if (!UNIVERSE.has(m[0]) && m[1] !== "session_instructions" && !NAMED_NOT_TOLD[m[1]!]?.includes(s.role)) assert.ok(own.has(m[1]!), `${name} is told to call follow_${m[1]} but doesn't list it`);
    // A bare name: listed, or an action the role reaches through run_action.
    for (const m of text.matchAll(/\b[a-z]+(?:_[a-z]+)+\b/g)) {
      const n = m[0];
      if (!UNIVERSE.has(n) || own.has(n) || NAMED_NOT_TOLD[n]?.includes(s.role)) continue;
      assert.ok(lookup && actionTools.some(a => a[0] === n), `${name}'s text names ${n}, which it neither lists nor can run_action`);
    }
  });
}

// Invariant 147 (one-place-for-agent-text): what Follow-up injects into each role's context, per event, on Claude Code
// and Codex, Paseo 0.17 path (system prompt + hook). Tokens are chars / 4. Measured 2026-11-27, before → after:
//   main         start 2621 → 2166 · each Codex turn 1837 → 0 · each compaction or resume 1837 → 0 · Stop sync block 1963 → 151
//   contributor  start  837 →  837 · each Codex turn  278 → 0 · each compaction or resume  278 → 0 · Stop sync block  315 →  63
//   untracked    start  784 →  784 · Stop nudge 88 (Codex: 0 → 88, the needs_you nudge it never got)
//   Overseer     start  819 →  819 (its per-turn digest has its own bound: tests/overseer.test.ts)
// 2026-12-02, invariant 208 (agent-text-has-one-home): each rule said once, start in chars before → after:
//   main 8,134 → 3,645 (~2034 → ~911 tokens) · contributor 3,135 → 1,838 · untracked 2,760 → 1,183 · Overseer 2,900 → 1,390
// A budget is a ceiling with a little room; raising one is a decision: say why in the PR.
// 2026-12-14, invariant 470: main 1000 → 1030 and contributor 520 → 550 for REPORT_LINE (~25 tokens: report plugin bugs
// with the plugin's report tool, never gh issue create), which the developer asked for in every workspace's text.
const TEXT_BUDGET = {
  // main 1030 → 1055 and contributor 550 → 575 (2026-12-16, secret requests): one "when X, call Y" line, since
  // request_secrets is an action whose description an agent hasn't loaded when it first needs a key (~22 tokens).
  // main 1055 → 1075 (2026-12-23, any-agent-starts-a-workspace): the one line that says start_workspace is the way.
  main: { start: 1075, perTurn: 0, resume: 0, stop: 200 },
  contributor: { start: 575, perTurn: 0, resume: 0, stop: 100 },
  untracked: { start: 350, perTurn: 0, resume: 0, stop: 120 },
  overseer: { start: 400, perTurn: null, resume: 0, stop: 0 },
} as const;
const TEXT_ROLES: Record<keyof typeof TEXT_BUDGET, { env: Record<string, string>; scope?: { role: string; workspaceId: string; workflow?: object } }> = {
  main: { env: { FOLLOW_UP_TOOLS: "native", FOLLOW_UP_ROOT: "1", FOLLOW_UP_BRIEF: "", FOLLOW_UP_WAIT: "1" }, scope: { role: "main", workspaceId: "w1", workflow: { mode: "graphite", reviewFix: "/fix-pr" } } },
  contributor: { env: { FOLLOW_UP_TOOLS: "native", FOLLOW_UP_ROOT: "1", FOLLOW_UP_WAIT: "1" }, scope: { role: "contributor", workspaceId: "w1" } },
  untracked: { env: { FOLLOW_UP_TOOLS: "native", FOLLOW_UP_ROOT: "1", FOLLOW_UP_BRIEF: "", FOLLOW_UP_WAIT: "1" } },
  overseer: { env: { FOLLOW_UP_TOOLS: "native", FOLLOW_UP_ROOT: "1", FOLLOW_UP_OVERSEER: "1", FOLLOW_UP_BRIEF: "", FOLLOW_UP_WAIT: "1" } },
};
const textTokens = (s: string) => Math.round(s.length / 4);

for (const provider of ["claude", "codex"])
  for (const [name, role] of Object.entries(TEXT_ROLES) as [keyof typeof TEXT_BUDGET, (typeof TEXT_ROLES)[keyof typeof TEXT_BUDGET]][]) {
    test(`one-place-for-agent-text: ${name} on ${provider} stays inside its injected-text budget`, async t => {
      const root = await tempDir(t, "text-budget-");
      const directory = join(root, "plugin-data/follow-up"); await mkdir(join(directory, "hook-state"), { recursive: true });
      for (const file of ["agent-hook.mjs", "mcp.mjs"]) await writeFile(join(directory, file), shipped(file));
      await writeFile(join(directory, "hooks-enabled.json"), JSON.stringify({ expiresAt: Date.now() + 600_000, clientEntry: "/fixture/client.js" }));
      await writeFile(join(directory, "scopes.json"), JSON.stringify({ agents: role.scope ? { a1: role.scope } : {} }));
      await writeFile(join(directory, "brief.json"), JSON.stringify({ enable_inbox: true, enable_brief_nudge: true, pending: [] }));
      await writeFile(join(directory, "background-agents.json"), JSON.stringify({ agents: [] }));
      const scope = role.scope;
      const deps: PromptDeps = {
        hostSupports: async () => true, providerSupports: async () => true, bridge: async () => bridge,
        workspace: async (_agentId, native) => scope ? bridge.workspaceText({ contributor: scope.role === "contributor", workflow: scope.workflow as never, native, clientEntry: "/fixture/client.js", bridge: join(directory, "mcp.mjs") }) : null,
        record: async (agentId, hash) => writeFile(join(directory, `hook-state/prompt-${agentId}.json`), JSON.stringify({ hash, at: Date.now() })),
      };
      const env = { ...role.env, ...(role.env.FOLLOW_UP_BRIEF !== undefined ? { FOLLOW_UP_BRIEF: provider } : {}), FOLLOW_UP_PROVIDER: provider };
      const opened = await withSystemPrompt({ agentId: "a1", provider, purpose: "interactive", env }, deps);
      const blank = Object.fromEntries(["HOOK_IMPORT", "RECOVERY", "TOOLS", "PROVIDER", "ROOT", "BRIEF", "OVERSEER", "WAIT", "BACKGROUND_WORK", "SYSTEM_PROMPT"].map(k => [`FOLLOW_UP_${k}`, ""]));
      const fire = (event: object) => new Promise<string>((ok, bad) => {
        const child = spawn(process.execPath, [join(directory, "agent-hook.mjs")], { env: hookEnv({ ...blank, PASEO_AGENT_ID: "a1", ...opened.env }), stdio: ["pipe", "pipe", "pipe"] });
        let out = ""; child.stdout.on("data", c => out += c); child.once("error", bad);
        child.once("exit", () => { const o = out.trim(); if (!o) return ok(""); const j = JSON.parse(o); ok(j.reason ?? j.hookSpecificOutput?.additionalContext ?? ""); });
        child.stdin.end(JSON.stringify({ session_id: "s1", ...event }));
      });
      const prompt = (opened.appendSystemPrompt ?? []).join("\n\n");
      const measured = {
        start: textTokens(prompt) + textTokens(await fire({ hook_event_name: "SessionStart", source: "startup" })),
        perTurn: (await fire({ hook_event_name: "UserPromptSubmit", prompt: "one" }), textTokens(await fire({ hook_event_name: "UserPromptSubmit", prompt: "two" }))),
        resume: textTokens(await fire({ hook_event_name: "SessionStart", source: "compact" })),
        stop: (await fire({ hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: "a" } }), textTokens(await fire({ hook_event_name: "Stop", stop_hook_active: false }))),
      };
      const budget = TEXT_BUDGET[name];
      for (const k of ["start", "perTurn", "resume", "stop"] as const) {
        const limit = budget[k];
        if (limit === null) continue;
        assert.ok(measured[k] <= limit, `${name} on ${provider}: ${k} ${measured[k]} tokens, budget ${limit}`);
      }
    });
  }

// The outside run's agent line (docs/outside-runs.md#what-agents-hear): said only when it changes. Measured 2026-11-28:
// 69 tokens when the run opens (the same-id addition adds ~25, only while a Follow-up and a Progress question share an
// id), 15 when it closes, 0 on every other prompt.
for (const provider of ["claude", "codex"])
  test(`the run line on ${provider}: at most 70 tokens when the run opens, 20 when it closes, zero on other prompts`, async t => {
    const f = await outsideHook(t, provider);
    await f.scopes(null);
    const plain = await f.fire({ hook_event_name: "SessionStart", source: "startup" });
    await f.scopes(openRun());
    const started = await f.fire({ hook_event_name: "SessionStart", source: "startup" });
    assert.ok(started.includes(bridge.named(bridge.runOpenLine, true)), "SessionStart carries the line");
    assert.ok(textTokens(started) - textTokens(plain) <= 70, `open: ${textTokens(started) - textTokens(plain)} tokens`);
    const quiet = await f.fire({ hook_event_name: "UserPromptSubmit", prompt: "one" });
    assert.ok(!quiet.includes("Progress"), "said once: nothing on the next prompt");
    await f.scopes(openRun({ open: false }));
    const closed = await f.fire({ hook_event_name: "UserPromptSubmit", prompt: "two" });
    assert.ok(closed.endsWith(bridge.named(bridge.runClosedLine, true)), closed);
    assert.ok(textTokens(closed) - textTokens(quiet) <= 20, `close: ${textTokens(closed) - textTokens(quiet)} tokens`);
    assert.ok(!(await f.fire({ hook_event_name: "UserPromptSubmit", prompt: "three" })).includes("Progress"), "and once");
    // A run that opens mid-session is said on the first prompt after; the switch off (no run at all) says nothing.
    await f.scopes(openRun());
    assert.ok((await f.fire({ hook_event_name: "UserPromptSubmit", prompt: "four" })).includes("run is in Progress"));
    await f.scopes(null);
    assert.ok(!(await f.fire({ hook_event_name: "UserPromptSubmit", prompt: "five" })).includes("Progress"), "gone, not finished: nothing");
  });


test("the Assistant lists the same tools on the stdio bridge as natively: its direct actions, slack_send included", async () => {
  const listed = toolList(false, false, true, true, true, []);
  const assistant = withOverseer(listed, true, true, []).map(t => t[0]);
  for (const name of ["slack_send", "telegram_send", "sources_scan"]) assert.ok(assistant.includes(name), name);
  assert.ok(!withOverseer(listed, true, false, []).some(t => t[0] === "slack_send"), "actions need the actions lease");
  assert.ok(!withOverseer(listed, true, true, ["slack_send"]).some(t => t[0] === "slack_send"), "a switch off takes it");
  // One function on both paths: the bridge's tools/list and calls, the CLI, and the native attach.
  const src = await readFile(resolve("server/mcp.mjs"), "utf8");
  assert.match(src, /const available = withOverseer\(listed, overseeing, acting, off\);/);
  assert.match(src, /const callable = withOverseer\(callableTools\(\.\.\.args\), overseeing, acting, off\);/);
  assert.doesNotMatch(src, /overseerList\(listed/, "no second listing for the Assistant");
  assert.match(await readFile(resolve("server/native-tools.ts"), "utf8"), /return withOverseer\(base, /);
});
