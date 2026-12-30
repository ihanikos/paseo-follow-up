import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, writeFile, chmod, rm, rename } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { freePort } from "./free-port.mjs";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createPaseoApi } from "@getpaseo/client";
import { harness, spawnDaemon, waitUntil } from "./harness.mjs";
import { harnessEnv, harnessConfig } from "./harness-env.mjs";
import { fakeGithub } from "./fake-github.mjs";
import { linkRuntimeDeps } from "./plugin-deps.mjs";
await harness();
const exec = promisify(execFile);
const root = await mkdtemp(join(tmpdir(), "follow-install-"));
const home = join(root, "home"); const plugin = join(root, "plugin"); const fixture = join(root, "fixture"); const bin = join(root, "bin");
const port = await freePort();
const url = `ws://127.0.0.1:${port}/ws`;
let daemon; let client; let api; let github;
const keep = process.argv.includes("--keep");
try {
  const [paseoVersion] = await Promise.all(["paseo", "claude", "codex"].map(command => exec(command, ["--version"], { timeout: 30000 }).then(r => r.stdout)));
  // Paseo 0.17.1+ draws Done as Follow-up's row badge, so the worker writes no Done label there (invariant 113).
  const rowBadgeHost = (v => !!v && (Number(v[1]) > 0 || Number(v[2]) > 17 || Number(v[2]) === 17 && Number(v[3]) >= 1))(/(\d+)\.(\d+)\.(\d+)(?![-\w.]*-)/.exec(paseoVersion));
  await Promise.all([home, plugin, fixture, bin].map(p => mkdir(p, { recursive: true })));
  const codexFixture = '# Preserve surrounding text\nmodel = "fixture-model"\n[projects."/synthetic/project"]\ntrust_level = "trusted"\n# Keep this server after project settings\n[mcp_servers.keep-fixture]\nurl = "https://example.invalid/mcp"\nenabled = false\n';
  await mkdir(join(home, ".codex"), { recursive: true });
  await writeFile(join(home, ".codex/config.toml"), codexFixture, { mode: 0o600 });
  if (process.env.FOLLOW_TEST_GRAPHITE_AUTH) { await mkdir(join(home, ".config/graphite"), { recursive: true }); await writeFile(join(home, ".config/graphite/auth"), JSON.stringify({ authToken: "isolated-fixture-token" }), { mode: 0o600 }); }
  await writeFile(join(home, "config.json"), JSON.stringify(harnessConfig({ port, webUi: true })));
  const packed = JSON.parse((await exec("npm", ["pack", "--json", "--pack-destination", root], { timeout: 300000 })).stdout)[0];
  await exec("tar", ["-xzf", join(root, packed.filename), "--strip-components=1", "-C", plugin]);
  await linkRuntimeDeps(plugin);
  await writeFile(join(fixture, "paseo-plugin.json"), JSON.stringify({ id: "followup-fixture", requirements: { paseo: ">=0.11.0" } }));
  await writeFile(join(fixture, "index.server.ts"), await readFile("scripts/fixture-provider.ts", "utf8"));
  await writeFile(join(home, "github-fixture.json"), JSON.stringify({ state: "OPEN", conflict: true }));
  const gh = `#!/usr/bin/env node\nif(process.env.GH_REPO!=='example/app')throw new Error('Missing repository authentication context');const fs=require('fs'); const d=JSON.parse(fs.readFileSync(${JSON.stringify(join(home, "github-fixture.json"))},'utf8')); if(process.argv[3]!=='graphql'){console.log('[]');process.exit(0)} const n=Number((process.argv.join(' ').match(/pullRequest[(]number:([0-9]+)[)]/)||[])[1]||1); const pr={number:n,title:'Migration rollout',url:'https://github.com/example/app/pull/'+n,state:d.state,headRefName:'fixture-bottom',headRefOid:d.head??'fixture-head',baseRefName:'main',isDraft:false,mergeable:d.conflict?'CONFLICTING':'MERGEABLE',mergeStateStatus:d.conflict?'DIRTY':'CLEAN',reviewDecision:'APPROVED',baseRef:null,reviewThreads:{nodes:[],pageInfo:{hasNextPage:false}},commits:{nodes:[]}};console.log(JSON.stringify({data:{repository:{defaultBranchRef:{name:'main'},p0:pr}}}));\n`;
  await writeFile(join(bin, "gh"), gh); await chmod(join(bin, "gh"), 0o700);
  // Reads go over HTTPS to this fake, answered by the same fixture gh; writes still run the gh on PATH.
  github = await fakeGithub({ dir: root, gh: join(bin, "gh") });
  const env = harnessEnv(root, { home, strip: github.strip, set: { PASEO_DAEMON_URL: url, PASEO_RELAY_ENABLED: "false", PASEO_WEB_UI_ENABLED: "true", PATH: `${bin}:${process.env.PATH}`, ...github.env } });
  const cli = async (...args) => JSON.parse((await exec("paseo", ["--home", home, "--json", ...args], { env, timeout: 120000, maxBuffer: 1024 * 1024 })).stdout);
  const log = await import("node:fs").then(fs => fs.openSync(join(root, "daemon.log"), "a"));
  daemon = spawnDaemon(["daemon", "run", "--home", home], { env, stdio: ["ignore", log, log] });
  await waitUntil("isolated daemon did not start", async () => { try { await cli("workspace", "ls"); return true; } catch { assert.equal(daemon.exitCode, null, "isolated daemon exited"); return false; } }, { baseMs: 20_000 });
  await cli("plugin", "install", fixture);
  client = new DaemonClient({ url, clientId: "follow-install-test", clientType: "cli", reconnect: { enabled: false }, suppressSendErrors: true }); await client.connect(); api = createPaseoApi(client);
  const call = (method, input) => client.invokePluginRpc("follow-up", method, input);
  const w = await api.workspaces.create({ title: "Follow-up POC test", source: { kind: "directory", path: root } });
  const agent = await w.agents.create({ config: { provider: "followup-fixture/fixture", model: "fixture", modeId: "default", thinkingOptionId: "high", providerOptions: { fixture_marker: "inherit-main-config" }, systemPrompt: "Keep the fixture workspace instructions" }, title: "Isolated main agent" });
  await client.sendMessage(agent.id, "Fixture: ship migration and verify the rollout", { messageId: "fixture-initial-request" });
  for (let i = 0; i < 40; i++) {
    const history = await client.fetchAgentTimeline(agent.id, { projection: "canonical", limit: 50 });
    if (history.entries.some(e => e.item.type === "assistant_message" && e.item.text.includes("example/app/pull/1"))) break;
    if (i === 39) throw new Error(`Fixture history was not emitted: ${JSON.stringify(history.entries)}`);
    await new Promise(r => setTimeout(r, 250));
  }
  await mkdir(join(home, "plugin-data/follow-up"), { recursive: true });
  // This suite drives explicit activation, so Follow every workspace is off (and its one-time migration already
  // done); tests/home-beta2.test.ts covers the default-on rule and the migration.
  await writeFile(join(home, "plugin-data/follow-up/state.json"), JSON.stringify({ version: 1, enable_follow_every: false, migrations: ["follow-every-1"], workspaces: [{ id: w.id, title: "Follow-up POC test", goal: "Follow-up POC test", mainAgentId: agent.id, enable_auto_follow_up: true, hold: null, archived: false, prs: [], obligations: [], batches: [], completion: null, updatedAt: new Date().toISOString(), managedDoneLabel: false, runtimeReason: null, runtimeBusy: false, backgroundBusy: false, inventory: null }] }));
  await cli("plugin", "install", plugin);
  assert.ok(!(await cli("plugin", "ls")).some(p => p.id === "send-to-paseo"), "the complete lifecycle suite runs without the companion");
  assert.equal((await call("follow.browser-status", {})).ready, false);
  assert.deepEqual((await call("follow.browser-exchange", { clientId: "inventory-probe", ready: false, acceptJobs: false })).repositories, []);
  const inactiveStatus = await call("follow.agent-status", { agentId: agent.id });
  assert.equal(inactiveStatus.mainAgentId, agent.id); assert.equal(inactiveStatus.enable_tracking, false);
  await assert.rejects(call("follow.enroll", { agentId: agent.id, goal: "Must not activate" }), /Tracking is inactive/);
  assert.equal((await cli("plugin", "ls", "follow-up"))[0].status, "running");
  await w.agents.create({ config: { provider: "followup-fixture/fixture" }, title: "Secondary agent" });
  const otherPath = join(root, "other-workspace"); await mkdir(otherPath);
  const other = await api.workspaces.create({ title: "Untouched workspace", source: { kind: "directory", path: otherPath } });
  await other.agents.create({ config: { provider: "followup-fixture/fixture" }, title: "Untouched main agent" });
  await call("follow.refresh", {});
  assert.equal((await call("follow.list", {})).workspaces.length, 0, "install and agent creation must not activate anything");
  if (!process.argv.includes("--projects-only")) {
  const activated = await call("follow.activate", { workspaceId: w.id });
  // 1.2.0-beta.1: first tracking turns Auto-send on. This scenario checks manual sends, so it turns Auto off.
  assert.equal(activated.enable_auto_sends, true); await call("follow.control", { workspaceId: w.id, enable_auto_sends: false });
  assert.equal((await call("follow.list", {})).workspaces.length, 1, "activation is scoped to the clicked workspace");
  assert.equal((await call("follow.get", { workspaceId: other.id })).workspace, null);
  let record = (await call("follow.get", { workspaceId: w.id })).workspace;
  const refinedGoal = "Ship the migration and verify its deployed revision";
  await call("follow.enroll", { agentId: agent.id, goal: refinedGoal });
  const statusAfterEnroll = await call("follow.agent-status", { agentId: agent.id });
  assert.equal(statusAfterEnroll.mainAgentId, agent.id); assert.equal(statusAfterEnroll.enable_tracking, true);
  assert.equal(statusAfterEnroll.goal, refinedGoal);
  const secondary = (await client.fetchAgents({ page: { limit: 100 } })).entries.map(e => e.agent).find(a => a.workspaceId === w.id && a.id !== agent.id);
  assert.equal((await call("follow.agent-status", { agentId: secondary.id })).id, w.id);
  await assert.rejects(call("follow.enroll", { agentId: secondary.id, goal: "Cannot replace owner" }), /expected main agent/);
  assert.equal(record.mainAgentId, agent.id, "the original root remains owner");
  // Two poll intervals on an idle VM; longer under load (three failures in four runs at load ~30 on 8 cores, 2026-11-10).
  record = await waitUntil("Background discovery did not recover the fixture history within two poll intervals", async () => {
    const current = (await call("follow.get", { workspaceId: w.id })).workspace;
    return current.inventory.candidates.includes("example/app#1") && current;
  }, { baseMs: 30_000, everyMs: 100 });
  assert.ok(record.inventory.candidates.includes("example/app#1"));
  assert.ok(record.inventory.candidates.includes("example/unrelated#7"));
  assert.equal(record.prs.length, 0, "references must be reconciled by the agent before repairs");
  assert.equal(record.batches.length, 0);
  assert.equal((await call("follow.pr-owner", { repo: "example/app", number: 1 })).owner, null, "history references do not establish PR ownership");
  assert.deepEqual(await call("follow.pr-workspaces", { repo: "example/app", number: 1 }), { tracked: false, workspaces: [], more: 0 }, "untracked repositories return nothing to the browser");
  const bridgePath = join(home, "plugin-data/follow-up/mcp.mjs");
  const nativeMcp = async (requests, caller = agent.id) => {
    const child = spawn(process.execPath, [bridgePath], { env: { ...env, PASEO_AGENT_ID: caller }, stdio: ["pipe", "pipe", "pipe"] });
    let output = "", error = ""; child.stdout.on("data", v => output += v); child.stderr.on("data", v => error += v);
    const finished = new Promise((ok, bad) => { child.once("error", bad); child.once("exit", code => code === 0 ? ok() : bad(new Error(error))); });
    child.stdin.end(requests.map((r, i) => JSON.stringify({ jsonrpc: "2.0", id: i + 1, ...r })).join("\n") + "\n"); await finished; assert.equal(error, ""); return output.trim().split("\n").map(l => JSON.parse(l));
  };
  const native = await nativeMcp([{ method: "initialize", params: {} }, { method: "tools/list" }, { method: "tools/call", params: { name: "workspace_status", arguments: {} } }]);
  assert.equal(native[1].result.tools.length, 18); assert.equal(JSON.parse(native[2].result.content[0].text).detail, "summary");
  assert.deepEqual((await nativeMcp([{ method: "tools/list" }], secondary.id))[0].result.tools.map(t => t.name).sort(), ["context_reply", "link_item", "note_question", "register_pr", "show_card", "sync_workspace", "unlink_item", "wait_for_checks", "workspace_now", "workspace_status"]);
  const fallbackEnv = { ...env, PASEO_AGENT_ID: agent.id }; delete fallbackEnv.FOLLOW_UP_CLIENT_ENTRY;
  const fallback = JSON.parse((await exec(process.execPath, [bridgePath, "call", "workspace_status", "{}"], { env: fallbackEnv })).stdout);
  assert.equal(fallback.id, w.id, "a dependency-free bridge resolves the installed CLI client without a session env override");
  // harnessEnv sets CLAUDE_CONFIG_DIR, so Claude's global config is <home>/.claude/.claude.json; check both spellings.
  for (const global of [join(home, ".claude.json"), join(home, ".claude/.claude.json")]) {
    const claudeGlobal = JSON.parse(await readFile(global, "utf8").catch(() => "{}"));
    assert.equal(claudeGlobal.mcpServers?.["follow-up"], undefined, "session attachment must not register a global Claude MCP");
  }
  assert.equal(await readFile(join(home, ".codex/config.toml"), "utf8"), codexFixture, "session attachment must leave global Codex MCP settings unchanged");
  const hookScript = join(home, "plugin-data/follow-up/agent-hook.mjs");
  const runAgentHook = async (event, agentId = agent.id) => {
    const child = spawn(process.execPath, [hookScript], { env: { ...env, PASEO_AGENT_ID: agentId }, stdio: ["pipe", "pipe", "pipe"] });
    let output = ""; let error = "";
    child.stdout.on("data", value => { output += value; }); child.stderr.on("data", value => { error += value; });
    const finished = new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", code => code === 0 ? resolve() : reject(new Error(error))); });
    child.stdin.end(JSON.stringify({ session_id: "packed-normal-turn", ...event })); await finished;
    assert.equal(error, ""); return output ? JSON.parse(output) : null;
  };
  assert.ok(JSON.parse(await readFile(join(home, ".claude/settings.json"), "utf8")).hooks.UserPromptSubmit.some(group => group.hooks.some(hook => hook.command.includes("paseo-follow-up-hook"))));
  assert.ok(JSON.parse(await readFile(join(home, ".codex/hooks.json"), "utf8")).hooks.UserPromptSubmit.some(group => group.hooks.some(hook => hook.command.includes("paseo-follow-up-hook"))));
  // the-package-ships-a-built-server: the scripts agents are told to run come out of the built file into the data folder, never as a
  // path into the package. Each one named in an agent's settings or given to an agent is there, and is this source's.
  const scriptPaths = new Set([bridgePath, join(home, "plugin-data/follow-up/pr-guard-hook.mjs")]); // pr-guard.sh runs the second
  for (const file of [".claude/settings.json", ".codex/hooks.json", "fixture-config.json"]) {
    for (const [path] of (await readFile(join(home, file), "utf8").catch(() => "")).replaceAll(`\\"$HOME\\"/'`, `${env.HOME}/`).matchAll(/\/[^\s"'\\]*?\/follow-up\/[\w./-]+\.(?:mjs|sh)/g)) scriptPaths.add(path);
  }
  assert.ok(scriptPaths.has(hookScript) && [...scriptPaths].some(path => path.endsWith("/pr-guard.sh")), `the settings name the hook and the guard: ${[...scriptPaths].join(", ")}`);
  for (const path of scriptPaths) {
    assert.ok(path.startsWith(join(home, "plugin-data/follow-up/")), `${path} is in the data folder, which outlives an update`);
    const own = await readFile(join("server", basename(path)), "utf8"), written = await readFile(path, "utf8");
    assert.ok(written.trimEnd().endsWith(own.replace(/^#!.*\n/, "").trimEnd().slice(-2000)), `${path} is server/${basename(path)} of this source`);
  }
  assert.match((await runAgentHook({ hook_event_name: "UserPromptSubmit" }, secondary.id)).hookSpecificOutput.additionalContext, /secondary git worktrees/);
  assert.match((await runAgentHook({ hook_event_name: "UserPromptSubmit" })).hookSpecificOutput.additionalContext, /sync_workspace/);
  const missed = await runAgentHook({ hook_event_name: "Stop" }); // a-turn-end-reminder-is-never-an-error: never a Claude block
  assert.equal(missed.decision, undefined); assert.match(missed.hookSpecificOutput.additionalContext, /sidebar bookkeeping/);
  assert.equal(await runAgentHook({ hook_event_name: "Stop" }), null, "a missed update cannot loop");
  await runAgentHook({ hook_event_name: "UserPromptSubmit" });
  await call("follow.sync", { agentId: secondary.id, summary: "Session PRs checked" });
  assert.equal(await runAgentHook({ hook_event_name: "Stop" }, secondary.id), null);
  assert.deepEqual(await call("follow.sync", { agentId: agent.id, summary: "Goal is current; historical mentions remain unowned pending optional recovery" }), { workspaceId: w.id, synced: true });
  assert.equal(await runAgentHook({ hook_event_name: "Stop" }), null);
  assert.equal((await call("follow.agent-status", { agentId: agent.id })).completion, null, "sync is not Done");
  assert.equal((await call("follow.agent-status", { agentId: agent.id })).prs.length, 0, "hooks never claim referenced PRs");
  console.log("PASS: packed agent hooks provide scoped normal-turn instructions and one missed-sync continuation; scoped root-session sync changes neither ownership, PR inventory, Auto nor Done.");
  console.log("Packed plugin installs without development dependencies; MCP and lifecycle hooks registered.");
  const config = JSON.parse(await readFile(join(home, "fixture-config.json"), "utf8")); // An untracked root agent gets the action tools on any provider, as on Claude (an-agent-on-any-provider-gets-follow-up;
  // stdio on 0.15, native on 0.17, so not asserted here), but nothing tracks it: no CLI bridge, no instructions.
  assert.equal(config.bridge, undefined); assert.ok(!config.instructions?.includes("follow-up"), "unselected agents are not tracked");
  for (let i = 0; i < 3; i++) await call("follow.refresh", {});
  assert.equal((await readFile(join(home, "fixture-receipts.jsonl"), "utf8")).trim().split("\n").length, 1, "activation and polling must not send");
  await call("follow.recover", { workspaceId: w.id });
  const waitFor = async (predicate, label) => {
    console.log(`Waiting for ${label}…`);
    try { await waitUntil(`Timed out waiting for ${label}`, async () => { await call("follow.refresh", {}); record = (await call("follow.get", { workspaceId: w.id })).workspace; return await predicate(record); }, { baseMs: 100_000, everyMs: 1000 }); }
    catch (error) { throw new Error(`${error.message}: ${JSON.stringify(record)}`); }
  };
  await waitFor(w => w.inventory.syncedRevision === w.inventory.revision && !w.runtimeBusy, "clicked history recovery");
  const recovery = record.batches.find(b => b.tasks.every(t => t.kind === "inventory"));
  assert.notEqual(recovery.recipientAgentId, agent.id);
  const helper = (await client.fetchAgent(recovery.recipientAgentId)).agent;
  assert.equal(helper.workspaceId, w.id);
  const helperSettings = JSON.parse(await readFile(join(home, `fixture-settings-${helper.id}.json`), "utf8"));
  assert.equal(helperSettings.FIXTURE_MARKER, "inherit-main-config");
  const helperConfig = JSON.parse(await readFile(join(home, `fixture-agent-config-${helper.id}.json`), "utf8"));
  assert.equal(helperConfig.model, "fixture"); assert.equal(helperConfig.mode, "default"); assert.equal(helperConfig.thinkingOption, "high");
  assert.ok(helperConfig.systemPrompt.startsWith("Keep the fixture workspace instructions"));
  assert.equal(helperConfig.env.FOLLOW_UP_RECOVERY, "1");
  assert.ok(!helperConfig.toolPolicy.preapproved.some(t => t.server === "follow-up" && t.tool === "declare_done")); assert.equal(helper.labels["follow-up.recovery"], "true");
  assert.equal(record.mainAgentId, agent.id);
  const mainHistory = await client.fetchAgentTimeline(agent.id, { projection: "canonical", limit: 100 });
  assert.ok(!mainHistory.entries.some(e => JSON.stringify(e.item).includes("Follow-up recovery")), "recovery must not pollute the main conversation");
  const evidence = JSON.parse(await readFile(recovery.contextPath, "utf8"));
  assert.ok(JSON.stringify(evidence.timeline).includes("example/unrelated/pull/7"));
  await assert.rejects(call("follow.done", { agentId: helper.id, summary: "Done" }), /main agent/);
  await assert.rejects(call("follow.enroll", { agentId: helper.id, goal: "Late mutation" }), /assigned recovery/);
  assert.equal(record.prs.length, 1); assert.equal(record.prs[0].key, "example/app#1"); assert.equal(record.obligations.length, 1);
  await call("follow.enroll", { agentId: agent.id, goal: refinedGoal });
  await call("follow.register-pr", { agentId: agent.id, repo: "example/app", number: 1, stack: "Migration rollout" });
  assert.deepEqual((await call("follow.pr-owner", { repo: "Example/App", number: 1 })).owner, { workspaceId: w.id, agentId: agent.id });
  const browserView = await call("follow.pr-workspaces", { repo: "Example/App", number: 1 });
  assert.equal(browserView.tracked, true); assert.equal(browserView.more, 0);
  assert.deepEqual(browserView.workspaces.map(v => [v.workspaceId, v.agentId]), [[w.id, agent.id]]);
  assert.match(browserView.workspaces[0].state, /\S/); assert.deepEqual(Object.keys(browserView.workspaces[0]).sort(), ["agentId", "agentStatus", "group", "state", "title", "tone", "workspaceId"]); assert.ok(["attention", "danger", "success", "accent", "muted"].includes(browserView.workspaces[0].tone));
  for (let n = 0; n < 3; n++) await call("follow.obligation", { agentId: agent.id, title: `Regression requirement ${n}`, status: "done", evidence: "Verified by the isolated test fixture", afterPrs: ["example/app#1"], enable_follow_up: false });
  assert.equal((await call("follow.agent-status", { agentId: agent.id })).obligations.length, 4);
  await waitFor(w => w.batches.some(b => b.tasks.some(t => t.kind === "conflict") && b.state === "pending"), "queued conflict follow-up");
  // The packed plugin read the PR over HTTPS with example's own token: no gh spawn, no real api.github.com.
  assert.ok(github.requests.some(r => r.method === "POST" && r.path === "/graphql" && r.repo === "example/app"), `PR reads reached the fake GitHub: ${JSON.stringify(github.requests.slice(-5))}`);
  await assert.rejects(call("follow.obligation", { agentId: agent.id, title: "Merge the approved PR", status: "waiting", afterPrs: ["example/app#1"] }), /PR approval/);
  const gated = await call("follow.obligation", { agentId: agent.id, title: "Verify behavior after deployment", status: "waiting", afterPrs: ["example/app#1"] });
  const gatedTask = gated.obligations.find(o => o.title === "Verify behavior after deployment");
  assert.equal(gatedTask.dependencyStage, "deployed"); assert.equal(gatedTask.enable_follow_up, false);
  const refined = await call("follow.refine-tasks", { workspaceId: w.id, tasks: [{ id: gatedTask.id, title: "Verify the deployed behavior", afterPrs: gatedTask.afterPrs, dependencyStage: "deployed", enable_follow_up: true }] });
  assert.deepEqual(refined.obligations.find(o => o.id === gatedTask.id).previousTitles, [gatedTask.title]);
  assert.equal(refined.mainAgentId, agent.id); assert.equal(refined.enable_auto_sends, false);
  const rejectedNative = await nativeMcp([{ method: "tools/call", params: { name: "update_obligation", arguments: { title: "Do not save an invented dependency field", status: "waiting", dependsOnPrs: [1] } } }]);
  assert.equal(rejectedNative[0].result.isError, true); assert.match(rejectedNative[0].result.content[0].text, /Use afterPrs/);
  await assert.rejects(call("follow.obligation", { agentId: agent.id, title: "Do not strip invalid arguments", status: "waiting", dependsOnPrs: [1] }), /Unrecognized key/);
  const editNative = await nativeMcp([{ method: "tools/call", params: { name: "update_obligation", arguments: { id: gatedTask.id, title: "Verify the deployed behavior", status: "waiting" } } }]);
  const receipt = JSON.parse(editNative[0].result.content[0].text);
  assert.equal(receipt.obligation.id, gatedTask.id); assert.deepEqual(receipt.obligation.afterPrs, ["example/app#1"]); assert.equal(receipt.prs, undefined);
  const triggerInput = { workspaceId: w.id, obligationId: gatedTask.id, expectedRevision: refined.obligations.find(o => o.id === gatedTask.id).revision, afterPrs: gatedTask.afterPrs, trigger: { event: "deploy", delayDays: 14 } };
  await assert.rejects(call("follow.set-task-trigger", { ...triggerInput, afterPrs: [] }), /at least one/);
  const scheduled = await call("follow.set-task-trigger", triggerInput);
  const scheduledTask = scheduled.obligations.find(o => o.id === gatedTask.id);
  assert.deepEqual(scheduledTask.trigger, { event: "deploy", delayDays: 14 });
  assert.equal(scheduledTask.enable_follow_up, true); assert.equal(scheduled.enable_auto_sends, false);
  await assert.rejects(call("follow.set-task-trigger", triggerInput), /Task changed/);
  await call("follow.refresh", {});
  const futureState = await call("follow.agent-status", { agentId: agent.id });
  assert.ok(futureState.batches.filter(b => b.state === "pending").every(b => b.tasks.every(t => t.target !== gatedTask.id)));
  const manualTaskState = await call("follow.set-task-trigger", { ...triggerInput, expectedRevision: scheduledTask.revision, trigger: null });
  assert.equal(manualTaskState.obligations.find(o => o.id === gatedTask.id).enable_follow_up, false);
  assert.deepEqual(manualTaskState.obligations.find(o => o.id === gatedTask.id).afterPrs, gatedTask.afterPrs);
  await call("follow.obligation", { agentId: agent.id, id: gatedTask.id, title: gatedTask.title, status: "waived", afterPrs: gatedTask.afterPrs, evidence: "Synthetic API schema/default verification only; the real rollout test is separate.", enable_follow_up: false });
  const queuedRepair = record.batches.find(b => b.state === "pending");
  await call("follow.send", { workspaceId: w.id, batchId: queuedRepair.id });
  await waitFor(w => w.batches.some(b => b.tasks.some(t => t.kind === "conflict") && b.state === "sent"), "clicked conflict follow-up");
  const repair = record.batches.find(b => b.tasks.some(t => t.kind === "conflict"));
  const receiptsForBatches = async () => (await readFile(join(home, "fixture-receipts.jsonl"), "utf8")).trim().split("\n").filter(line => /Follow-up (batch|recovery)/.test(line));
  let receipts = await receiptsForBatches();
  await waitUntil("two batch receipts", async () => (receipts = await receiptsForBatches()).length >= 2, { baseMs: 10_000 }).catch(() => undefined);
  assert.equal(receipts.length, 2); assert.equal(JSON.parse(receipts[0]).agentId, helper.id); assert.equal(JSON.parse(receipts[1]).agentId, agent.id); assert.match(receipts[1], /Resolve merge conflicts/);
  const repairInput = JSON.parse(receipts[1]).input;
  assert.equal(repairInput.type, "message");
  assert.equal(repairInput.content.filter(c => c.type === "text").map(c => c.text).join("\n"), `Follow-up batch ${repair.id}\n\n1. Resolve merge conflicts on example/app#1`);
  await cli("plugin", "reload", "follow-up"); await call("follow.refresh", {});
  receipts = await receiptsForBatches(); assert.equal(receipts.length, 2, "reload must not resend either inventory or repairs");
  await writeFile(join(home, "github-fixture.json"), JSON.stringify({ state: "MERGED", conflict: false }));
  await call("follow.acknowledge", { agentId: agent.id, batchId: repair.id, outcome: "completed", result: "Conflict fixed, verified, and pushed" });
  assert.ok((await call("follow.done", { agentId: agent.id, summary: "Finished" })).blockers.length);
  record = (await call("follow.get", { workspaceId: w.id })).workspace;
  await call("follow.obligation", { agentId: agent.id, id: record.obligations[0].id, title: "Verify deployed revision", status: "done", evidence: "The deployed revision and migration result were verified in the test fixture", afterPrs: ["example/app#1"], enable_follow_up: false });
  await waitFor(w => w.batches.some(b => b.state === "pending" && b.tasks.some(t => t.kind === "completion")), "queued completion verification");
  assert.equal(record.completion, null, "polling does not send completion checks");
  await call("follow.send", { workspaceId: w.id, batchId: record.batches.find(b => b.state === "pending").id });
  await waitFor(w => !!w.completion, "clicked completion verification and agent declaration");
  await call("follow.refresh", {});
  const doneRecord = (await call("follow.get", { workspaceId: w.id })).workspace;
  let labeledWorkspace = await w.refresh();
  if (rowBadgeHost) {
    await call("follow.refresh", {});
    labeledWorkspace = await w.refresh();
    assert.ok(!(labeledWorkspace.labels ?? []).includes("Done") && !doneRecord.managedDoneLabel, `a row-badge host gets no Done label: ${JSON.stringify({ managed: doneRecord.managedDoneLabel, labels: labeledWorkspace.labels })}`);
  } else {
  if (!(labeledWorkspace.labels ?? []).includes("Done")) await waitUntil("Done label", async () => ((labeledWorkspace = await w.refresh()).labels ?? []).includes("Done"), { baseMs: 10_000 }).catch(() => undefined);
  assert.ok((labeledWorkspace.labels ?? []).includes("Done"), JSON.stringify({ completion: doneRecord.completion, busy: doneRecord.runtimeBusy, background: doneRecord.backgroundBusy, reason: doneRecord.runtimeReason, managed: doneRecord.managedDoneLabel, batches: doneRecord.batches.map(b => b.state), labels: labeledWorkspace.labels }));
  }
  for (const value of [true, false]) assert.ok((await call("follow.control", { workspaceId: w.id, enable_auto_sends: value })).completion, "changing Auto must preserve Done");
  const bridgeEnv = { ...env, PASEO_AGENT_ID: agent.id, FOLLOW_UP_CLIENT_ENTRY: resolve("node_modules/@getpaseo/client/dist/daemon-client.js") };
  const viaBridge = JSON.parse((await exec(process.execPath, [join(home, "plugin-data/follow-up/mcp.mjs"), "call", "workspace_status"], { env: bridgeEnv })).stdout); assert.equal(viaBridge.id, w.id);
  await call("follow.obligation", { agentId: agent.id, title: "New follow-on work", status: "pending", evidence: "", afterPrs: [], enable_follow_up: false }); await waitFor(w => !w.managedDoneLabel, "Done label removed after new work"); await waitUntil("Done label removed", async () => !((await w.refresh()).labels ?? []).includes("Done"), { baseMs: 10_000 }).catch(() => undefined); assert.ok(!((await w.refresh()).labels ?? []).includes("Done"));
  await call("follow.activate", { workspaceId: other.id });
  const manual = (await call("follow.get", { workspaceId: other.id })).workspace;
  assert.equal(manual.enable_auto_sends, true, "first tracking turns Auto-send on");
  // The rest checks that a workspace with Auto off is never sent to, so turn it off here.
  await call("follow.control", { workspaceId: other.id, enable_auto_sends: false });
  await writeFile(join(home, "github-fixture.json"), JSON.stringify({ state: "OPEN", conflict: true, head: "auto-head" }));
  // A new open PR with a conflict: the merged one is final and never read again, not even on a Refresh
  // (a-full-read-never-bursts; GitHub can't reopen a merged PR). Ask until it's read (a Refresh during a tick joins it).
  await call("follow.register-pr", { agentId: agent.id, repo: "example/app", number: 2, stack: "Conflict fix" });
  await waitUntil("the new open PR", async () => { await call("follow.refresh", { workspaceId: w.id }); return (await call("follow.get", { workspaceId: w.id })).workspace.prs.find(p => p.number === 2)?.snapshot?.state === "OPEN"; }, { baseMs: 30_000, everyMs: 1000 });
  const guardDirectory = join(home, "plugin-data/session-guard"); await mkdir(guardDirectory, { recursive: true });
  const guardPause = { id: "fixture-guard-pause", agentId: agent.id, workspaceId: w.id, phase: "waiting", turnId: "fixture-turn", pausedAt: new Date().toISOString(), settledAt: null };
  const saveGuard = () => writeFile(join(guardDirectory, "state.json"), JSON.stringify({ version: 1, pauses: [guardPause] }));
  await saveGuard();
  await call("follow.control", { workspaceId: w.id, enable_auto_sends: true });
  await waitFor(w => w.runtimeReason?.includes("Session Guard") && w.batches.some(b => b.state === "pending"), "Session Guard holds the Auto batch");
  const guardedBatch = record.batches.find(b => b.state === "pending");
  console.log("Waiting through the batch quiet period while Session Guard remains paused…");
  while (Date.now() - Date.parse(guardedBatch.createdAt) < 61_000) { await call("follow.refresh", {}); await new Promise(r => setTimeout(r, 1000)); }
  assert.equal((await receiptsForBatches()).length, 3, "no Auto message while Session Guard owns the pause");
  await cli("plugin", "reload", "follow-up");
  record = (await call("follow.get", { workspaceId: w.id })).workspace;
  assert.equal(record.batches.find(b => b.id === guardedBatch.id).state, "pending");
  // The developer's Send replies once queued, never after a Paseo call (a-message-is-saved-before-sent-and-arrives-once):
  // while Session Guard owns the pause it waits, the batch line says why, and nothing reaches the agent.
  await call("follow.send", { workspaceId: w.id, batchId: guardedBatch.id });
  await waitFor(w => w.batches.some(b => b.id === guardedBatch.id && b.state === "pending" && /Session Guard/.test(b.refusal?.reason ?? "")), "the queued Send waits behind Session Guard, with the reason on the batch line");
  guardPause.phase = "resuming"; await saveGuard(); await call("follow.refresh", {});
  assert.equal((await receiptsForBatches()).length, 3);
  guardPause.phase = "resumed"; guardPause.settledAt = new Date().toISOString(); await saveGuard();
  await client.sendMessage(agent.id, "Fixture: resume guarded work", { messageId: "fixture-guard-resume", activeTurnBehavior: "steer" });
  await waitFor(w => w.runtimeBusy && !w.runtimeReason, "resumed foreground work before follow-up delivery");
  assert.equal((await receiptsForBatches()).length, 3, "the resumed turn finishes before the repair batch starts");
  await waitFor(w => w.batches.some(b => b.state === "sent" && b.id === guardedBatch.id), "opted-in Auto delivery after Session Guard resumes and work becomes idle");
  const autoBatch = record.batches.find(b => b.state === "sent");
  assert.equal(autoBatch.messageId, guardedBatch.messageId);
  await waitFor(async () => (await receiptsForBatches()).length === 4, "automatic message receipt");
  assert.equal((await receiptsForBatches()).length, 4, "only the opted-in workspace receives an automatic batch");
  const untouchedManual = (await call("follow.get", { workspaceId: other.id })).workspace;
  assert.equal(untouchedManual.enable_auto_sends, false); assert.ok(untouchedManual.batches.every(b => b.state === "pending"));
  await call("follow.control", { workspaceId: w.id, enable_auto_sends: false });
  await call("follow.acknowledge", { agentId: agent.id, batchId: autoBatch.id, outcome: "completed", result: "Auto dispatch verified in the isolated fixture" });
  const communication = { threadUrl: "https://example.slack.com/archives/C123/p1767261600000000", recipient: "Requester", purpose: "progress", authorization: "The fixture developer requested this reply", replyUrl: null };
  const replyInput = { agentId: agent.id, title: "Update the requester in Slack", status: "blocked", afterPrs: [], evidence: "Fixture connection cannot post; a draft is not sent", enable_follow_up: true, communication };
  let replies = await call("follow.obligation", replyInput);
  const replyTask = replies.obligations.find(o => o.communication);
  replies = await call("follow.obligation", replyInput);
  assert.equal(replies.obligations.filter(o => o.communication).length, 1, "pending communications deduplicate by original thread/recipient/purpose");
  await assert.rejects(call("follow.obligation", { ...replyInput, id: replyTask.id, status: "done", evidence: "Draft ready" }), /draft is not a sent reply/i);
  await call("follow.refine-tasks", { workspaceId: w.id, tasks: [{ id: replyTask.id, title: "Update requester", afterPrs: [], dependencyStage: "deployed", enable_follow_up: true, communication }] });
  const partialReply = await nativeMcp([{ method: "tools/call", params: { name: "update_obligation", arguments: { id: replyTask.id, title: "Update requester", status: "blocked", communication: { threadUrl: communication.threadUrl, recipient: communication.recipient } } } }]);
  const partialReceipt = JSON.parse(partialReply[0].result.content[0].text);
  assert.equal(partialReceipt.obligation.communication.authorization, communication.authorization);
  assert.equal(partialReceipt.obligation.evidence, replyInput.evidence);
  const syntheticReplyUrl = "https://example.slack.com/archives/C123/p1767261660000000?thread_ts=1767261600.000000";
  await call("follow.obligation", { ...replyInput, id: replyTask.id, title: "Update requester", status: "done", evidence: "Synthetic receipt; no Slack write performed", communication: { ...communication, replyUrl: syntheticReplyUrl } });
  await cli("plugin", "reload", "follow-up");
  const savedReply = (await call("follow.agent-status", { agentId: agent.id, detail: "full", history: "tasks" })).obligations.find(o => o.id === replyTask.id);
  assert.equal(savedReply.communication.replyUrl, syntheticReplyUrl); assert.equal(savedReply.status, "done");
  assert.equal((await receiptsForBatches()).length, 4, "recording communication evidence never posts to Slack or messages an agent");
  console.log("PASS: communication RPC/CLI schemas preserve exact destinations, deduplicate drafts, reject unsent completion and retain reply receipts after reload; no external Slack write.");
  const handoffPath = join(root, "handoff-workspace"); await mkdir(handoffPath);
  const handoffWorkspace = await api.workspaces.create({ title: "Recovery handoff regression", source: { kind: "directory", path: handoffPath } });
  const handoffMain = await handoffWorkspace.agents.create({ config: { provider: "followup-fixture/fixture", providerOptions: { fixture_mode: "deferred" } }, title: "Handoff main" });
  await call("follow.activate", { workspaceId: handoffWorkspace.id });
  let handoffRecord = (await call("follow.get", { workspaceId: handoffWorkspace.id })).workspace;
  await call("follow.recover", { workspaceId: handoffWorkspace.id });
  handoffRecord = (await call("follow.get", { workspaceId: handoffWorkspace.id })).workspace;
  const handoffBatch = handoffRecord.batches[0];
  const waitHandoff = async predicate => {
    for (let i = 0; i < 100; i++) {
      await call("follow.refresh", {}); handoffRecord = (await call("follow.get", { workspaceId: handoffWorkspace.id })).workspace;
      if (predicate(handoffRecord)) return;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error(`Handoff regression timed out: ${JSON.stringify(handoffRecord)}`);
  };
  await waitHandoff(w => !w.runtimeBusy && w.batches[0].state === "sent");
  const originalRecipient = handoffRecord.batches[0].recipientAgentId;
  const originalContextPath = handoffRecord.batches[0].contextPath;
  const originalHistory = await client.fetchAgentTimeline(originalRecipient, { projection: "canonical", limit: 100 });
  const recoveryTask = originalHistory.entries.find(e => e.item.type === "user_message").item.text;
  await call("follow.register-pr", { agentId: handoffMain.id, repo: "example/app", number: 1, stack: "Migration rollout" });
  const preserved = await call("follow.obligation", { agentId: handoffMain.id, title: "Verify deployed revision", status: "waiting", afterPrs: ["example/app#1"], evidence: "Existing evidence remains", enable_follow_up: false });
  const preservedId = preserved.obligations[0].id;
  const unassigned = await handoffWorkspace.agents.create({ config: { provider: "followup-fixture/fixture" }, title: "Unassigned agent" });
  await assert.rejects(call("follow.acknowledge", { agentId: unassigned.id, batchId: handoffBatch.id, outcome: "completed", result: "Must be refused" }), /received agent/);
  await client.sendMessage(originalRecipient, "Fixture: fail recovery", { messageId: "fixture-recovery-failure" });
  await waitHandoff(w => w.batches[0].state === "blocked");
  assert.match(handoffRecord.batches[0].result, /acknowledgment was refused/i);
  assert.equal(handoffRecord.hold, null, "optional recovery failure must not hold main-agent work");
  assert.equal(handoffRecord.batches[0].acknowledgmentError.agentId, unassigned.id);
  await client.archiveAgent(originalRecipient);
  const replacement = await handoffWorkspace.agents.create({ config: { provider: "followup-fixture/fixture" }, title: "Replacement recovery" });
  await client.sendMessage(replacement.id, recoveryTask, { messageId: "handoff-initial-task" });
  await waitHandoff(w => w.batches[0].state === "completed");
  const transferred = handoffRecord.batches[0];
  assert.equal(handoffRecord.mainAgentId, handoffMain.id); assert.equal(transferred.recipientAgentId, replacement.id);
  assert.equal(transferred.contextPath, originalContextPath); assert.equal(transferred.recoveryHandoffs[0].fromAgentId, originalRecipient);
  assert.equal(handoffRecord.obligations[0].id, preservedId); assert.equal(handoffRecord.obligations[0].evidence, "Existing evidence remains"); assert.equal(handoffRecord.prs.length, 1);
  assert.equal(transferred.acknowledgmentError, null);
  await assert.rejects(call("follow.done", { agentId: replacement.id, summary: "Unauthorized Done" }), /expected main agent/);
  await call("follow.exclude-stack", { agentId: handoffMain.id, stack: "Migration rollout", reason: "Developer confirmed this stack is unrelated to the workspace goal", obligationIds: [] });
  handoffRecord = (await call("follow.get", { workspaceId: handoffWorkspace.id })).workspace;
  assert.equal(handoffRecord.prs.length, 0); assert.equal(handoffRecord.obligations.length, 0);
  assert.equal(handoffRecord.excludedStacks[0].prs[0].key, "example/app#1");
  assert.equal(handoffRecord.excludedStacks[0].obligations[0].evidence, "Existing evidence remains");
  await assert.rejects(call("follow.register-pr", { agentId: handoffMain.id, repo: "example/app", number: 1, stack: "Renamed external stack" }), /excluded from workspace scope/);
  }
  if (!process.argv.includes("--projects-only")) {
    const contributor = (await client.fetchAgents({ page: { limit: 100 } })).entries.map(e => e.agent).find(a => a.workspaceId === w.id && a.id !== agent.id && !a.labels["follow-up.recovery"]);
    const child = spawn(process.execPath, [join(home, "plugin-data/follow-up/mcp.mjs")], { env: { ...env, PASEO_AGENT_ID: contributor.id }, stdio: ["pipe", "pipe", "pipe"] });
    let output = ""; child.stdout.on("data", c => output += c);
    const finished = new Promise((ok, bad) => { child.once("error", bad); child.once("exit", code => code === 0 ? ok() : bad(new Error("Contributor MCP exited"))); });
    child.stdin.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "register_pr", arguments: { repo: "example/app", number: 99, stack: "Contributor work" } } }) + "\n");
    await finished; assert.equal(JSON.parse(output.trim()).result.isError, undefined);
    const record = (await call("follow.get", { workspaceId: w.id })).workspace;
    assert.equal(record.prs.find(p => p.number === 99).registeredAgentId, contributor.id);
    assert.equal(record.mainAgentId, agent.id);
    await assert.rejects(call("follow.done", { agentId: contributor.id, summary: "Cannot declare completion" }), /expected main agent/);
    console.log("PASS: packed MCP actually exposes and executes contributor PR registration while preserving the designated main agent's completion authority.");
  }
  const settingsBefore = await call("follow.project-settings", {});
  const rootProject = settingsBefore.projects.find(p => p.path === root);
  assert.ok(rootProject); assert.equal(rootProject.enable_default_tracking, false);
  const priorReceipts = (await readFile(join(home, "fixture-receipts.jsonl"), "utf8")).trim().split("\n").length;
  const trackedPath = join(root, "acme-project"); await mkdir(trackedPath);
  await exec("git", ["init", "--initial-branch=main", trackedPath], { env });
  await exec("git", ["-C", trackedPath, "remote", "add", "origin", "https://github.com/acme/parcel-tracker.git"], { env });
  const defaultWorkspace = await api.workspaces.create({ title: "Default-tracked workspace", source: { kind: "directory", path: trackedPath } });
  // No repository tracks by default from the code (public-code-carries-no-host-identifiers): the project's own switch does,
  // as the private seed sets it on the developer's machine.
  const switchedProject = await waitUntil("the tracked project in Settings", async () => (await call("follow.project-settings", {})).projects.find(p => p.path === trackedPath), { baseMs: 10_000 });
  assert.equal(switchedProject.enable_default_tracking, false, "no built-in default-tracked repository");
  await call("follow.set-project-tracking", { projectId: switchedProject.id, enable_default_tracking: true });
  const defaultAgent = await defaultWorkspace.agents.create({ config: { provider: "followup-fixture/fixture" }, title: "Default main" });
  await call("follow.refresh", {});
  let defaultRecord;
  await waitUntil("default-tracked workspace", async () => { await call("follow.refresh", {}); return defaultRecord = (await call("follow.get", { workspaceId: defaultWorkspace.id })).workspace; }, { baseMs: 10_000 }).catch(() => undefined);
  assert.ok(defaultRecord); assert.equal(defaultRecord.enable_auto_sends, true); assert.equal(defaultRecord.mainAgentId, defaultAgent.id);
  const defaultEnv = JSON.parse(await readFile(join(home, `fixture-settings-${defaultAgent.id}.json`), "utf8"));
  assert.ok(defaultEnv.FOLLOW_UP_CLI, "the default main gets its bridge on its first session");
  // Match agent-scoped CLI launches: the parent label survives even with a new workspace.
  for (let index = 0; index < 3; index++) {
    const launched = await api.workspaces.create({ title: `Created task ${index}`, source: { kind: "directory", path: trackedPath } });
    assert.equal((await call("follow.get", { workspaceId: launched.id })).workspace, null);
    const localMain = await launched.agents.create({ config: { provider: "followup-fixture/fixture" }, labels: { "paseo.parent-agent-id": agent.id }, title: `Created main ${index}` });
    let record;
    await waitUntil("created task tracked", async () => { record = (await call("follow.get", { workspaceId: launched.id })).workspace; if (record?.enable_tracking) return true; await call("follow.refresh", {}); return false; }, { baseMs: 10_000 }).catch(() => undefined);
    assert.equal(record.mainAgentId, localMain.id); assert.equal(record.enable_auto_sends, true);
    const firstSession = JSON.parse(await readFile(join(home, `fixture-settings-${localMain.id}.json`), "utf8"));
    assert.ok(firstSession.FOLLOW_UP_CLI, "a cross-workspace launch gets its bridge on the first session");
    assert.equal((await call("follow.activate", { workspaceId: launched.id })).mainAgentId, localMain.id, "Track must also succeed");
    assert.equal((await call("follow.enroll", { agentId: localMain.id, goal: `Independent task ${index}` })).mainAgentId, localMain.id);
    const nested = await launched.agents.create({ config: { provider: "followup-fixture/fixture" }, labels: { "paseo.parent-agent-id": localMain.id }, title: "Same-workspace child" });
    const nestedEnv = JSON.parse(await readFile(join(home, `fixture-settings-${nested.id}.json`), "utf8"));
    assert.equal(nestedEnv.FOLLOW_UP_CLI, undefined);
    await assert.rejects(call("follow.agent-status", { agentId: nested.id }), /received agent/);
    await assert.rejects(call("follow.enroll", { agentId: agent.id, workspaceId: launched.id, goal: "Cannot claim the child workspace" }), /another workspace/);
  }
  console.log("PASS: workspace-first creation of three cross-workspace child agents auto-tracks each local main, provides the bridge on its first session, permits Track and enroll, and excludes same-workspace children and the creator's cross-workspace claims.");
  const trackedProject = (await call("follow.project-settings", {})).projects.find(p => p.path === trackedPath);
  assert.equal(trackedProject.enable_default_tracking, true);
  await call("follow.set-project-tracking", { projectId: trackedProject.id, enable_default_tracking: false });
  const disabledWorkspace = await api.workspaces.create({ title: "Default disabled", source: { kind: "directory", path: trackedPath } });
  await disabledWorkspace.agents.create({ config: { provider: "followup-fixture/fixture" }, title: "Untracked main" });
  await call("follow.refresh", {});
  assert.equal((await call("follow.get", { workspaceId: disabledWorkspace.id })).workspace, null);
  assert.ok((await call("follow.get", { workspaceId: defaultWorkspace.id })).workspace, "turning off defaults preserves existing tracking");
  await cli("plugin", "reload", "follow-up");
  assert.equal((await call("follow.project-settings", {})).projects.find(p => p.id === trackedProject.id).enable_default_tracking, false);
  await call("follow.set-project-tracking", { projectId: trackedProject.id, enable_default_tracking: true });
  await waitUntil("Enabled project did not enroll its existing workspace", async () => { await call("follow.refresh", {}); return (await call("follow.get", { workspaceId: disabledWorkspace.id })).workspace; }, { baseMs: 10_000 });
  const receiptsNow = (await readFile(join(home, "fixture-receipts.jsonl"), "utf8")).trim().split("\n");
  const receiptText = l => { try { const r = JSON.parse(l); return { agentId: r.agentId, text: (r.input?.content ?? []).map(c => c.text ?? "").join(" ").slice(0, 200) }; } catch { return { agentId: null, text: l.slice(0, 200) }; } };
  if (receiptsNow.length !== priorReceipts) for (const extra of receiptsNow.slice(priorReceipts).map(receiptText)) console.error("extra receipt", JSON.stringify(extra), "| that agent's earlier prompts:", JSON.stringify(receiptsNow.slice(0, priorReceipts).map(receiptText).filter(r => r.agentId === extra.agentId).slice(-3)));
  assert.equal(receiptsNow.length, priorReceipts, `default enrollment must not send or launch recovery; new: ${receiptsNow.slice(priorReceipts).map(l => { try { const r = JSON.parse(l); return `${r.agentId}: ${JSON.stringify(r).slice(0, 600)}`; } catch { return l.slice(0, 300); } }).join(" | ")}`);
  console.log("PASS: project defaults enroll existing/new workspaces, expose the bridge on the first main session, persist off across reload and preserve records without any messages.");
  if (!process.argv.includes("--projects-only")) console.log("PASS: installation is inert; per-workspace activation, isolated recovery with inherited config, verified recipient handoff, durable scope exclusions, refused-ack diagnostics and a clean main conversation, manual repairs/completion, scoped opt-in Auto delivery, GH_REPO authentication context, unselected agents untouched, reload deduplication, Done label, reopening, and CLI bridge.");
  if (keep) {
    await writeFile(resolve(".preview-isolated.json"), JSON.stringify({ root, home, port, workspaceId: w.id, agentId: agent.id, daemonPid: daemon.pid }));
    console.log(`Isolated browser app: http://127.0.0.1:${port}; retained for screenshots.`);
    console.log("Press Ctrl+C to stop this isolated preview daemon.");
    await new Promise(resolve => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
  }
} catch (error) {
  console.error(error.stack);
  const log = await readFile(join(root, "daemon.log"), "utf8").catch(() => ""); console.error(log.slice(-6000));
  process.exitCode = 1;
} finally {
  await api?.dispose().catch(() => undefined); await client?.close().catch(() => undefined);
  await github?.close().catch(() => undefined);
  if (daemon && daemon.exitCode === null) {
    daemon.kill("SIGTERM"); await new Promise(resolve => { const timer = setTimeout(() => { daemon.kill("SIGKILL"); resolve(); }, 5000); daemon.once("exit", () => { clearTimeout(timer); resolve(); }); });
  }
  if (!keep) await rm(root, { recursive: true, force: true });
}
