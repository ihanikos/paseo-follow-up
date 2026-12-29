// Wait for background jobs, end to end (ported from the standalone paseo-wait plugin's check-install.mjs).
//
// Packs Follow-up, installs it into an isolated in-process Paseo daemon (its own PASEO_HOME, HOME and
// CLAUDE_CONFIG_DIR; the agent MCP on, as Wait's native tools need), and drives real synthetic Claude Haiku agents:
//   adoption  asked to run a ~12 s command without being told Wait's tool names; must finish it through Wait.
//   repeat    told to wait in 2 s slices: wakes repeatedly, inspects between waits, completes on the receipt.
//   failure   a failing command: the receipt's exit code comes back as failed.
//   stop      Stop cancels the wait; the job keeps running and completes.
//   message   a new message ends the wait (new_message) before the job finishes.
//   reload    plugin reload: records survive; the session gets Wait back on its next prompt.
//   standalone  with paseo-wait installed and enabled in config.json, a new session gets no Wait tools.
// It samples the plugin worker's memory (one worker, no process per agent) idle and after the cases.
// Only Follow-up's SessionStart hook is loaded into Claude (settingSources: [] otherwise), the production path that
// carries Wait's guidance. Never touches the user's daemon, ~/.claude, ~/.codex or ~/.paseo: Claude (and Codex) run on
// harness-only logins (~/paseo-harness/logins, scripts/harness-agents.mjs). Real model calls: a few cents.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir, homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { freePort } from "./free-port.mjs";
import { harness, onShutdown } from "./harness.mjs";
import { claudeLoginOrExit, claudeDirFor, harnessLogin, timelineReader, agentMcpGuard, agentVersions, claudeEnv, PROVIDER_REFRESH_MS, promptWithNote, runPluginTool, keepAgentEvidence, agentAuthFailure } from "./harness-agents.mjs";
import { harnessEnv, applyEnv, harnessConfig, harnessDaemonProviders, assertProviderStubsUnused } from "./harness-env.mjs";

import { linkRuntimeDeps } from "./plugin-deps.mjs";
const exec = promisify(execFile);
const source = fileURLToPath(new URL("../", import.meta.url));
// --quick: three cases; --cases a,b: just those (e.g. to re-run one that a provider hiccup broke).
const casesAt = process.argv.indexOf("--cases");
const only = casesAt >= 0 ? new Set(process.argv[casesAt + 1].split(",")) : process.argv.includes("--quick") ? new Set(["adoption", "stop", "standalone"]) : null;
// Real model calls need Claude credentials, and Wait's native tools need Paseo 0.15+. Without either (CI has no
// credentials and installs Paseo 0.14), this prints SKIP with the reason and exits 0. --live (npm run test:wait-live)
// makes a missing prerequisite a failure instead.
const withCodex = process.argv.includes("--codex");
// Agents run on harness-only logins (scripts/harness-agents.mjs), never the live ~/.claude or ~/.codex: 2026-12-05 the
// live config dir got every run's transcripts, and --codex copied the live auth.json into the harness home.
let claudeLogin = null, missingLogin = null;
claudeLogin = claudeLoginOrExit("check-wait", { onMissing: message => { missingLogin = message; return null; } });
const codexLogin = withCodex ? harnessLogin("codex", { required: false }) : null;
const claudeDir = claudeDirFor(claudeLogin);
const skip = await (async () => {
  if (withCodex && !codexLogin) return "--codex needs the harness Codex login (~/paseo-harness/tools/harness-codex-login.sh)";
  if (missingLogin) return missingLogin;
  const version = await exec("paseo", ["--version"], { timeout: 30000 }).then(({ stdout }) => stdout.trim(), () => "");
  const [major, minor] = (version.match(/(\d+)\.(\d+)\./) ?? []).slice(1).map(Number);
  if (!(major > 0 || minor >= 15)) return `Paseo ${version || "CLI not found"} serves no plugin tools to agents; Wait needs 0.15+`;
  return null;
})();
if (skip) {
  if (process.argv.includes("--live")) { console.error(`FAIL check-wait: ${skip}`); process.exit(1); }
  console.log(`SKIP check-wait: ${skip}. Run npm run test:wait-live where Claude credentials and Paseo 0.15+ are available.`);
  process.exit(0);
}
await harness();
const { cli, createPaseoDaemon, BUILTIN_PROVIDER_IDS, DaemonClient, ClaudeAgentClient, query, pino } = await import("./installed-paseo.mjs");

const root = await mkdtemp(join(tmpdir(), "follow-wait-install-"));
const home = join(root, "paseo"); const userHome = join(root, "user"); const packedDirectory = join(root, "plugin"); const cwd = join(root, "work");
await Promise.all([home, userHome, packedDirectory, cwd].map(path => mkdir(path, { recursive: true })));
const original = { ...process.env };
const port = await freePort();
const url = `ws://127.0.0.1:${port}/ws`;
const pluginId = "follow-up";
const configFile = join(home, "config.json");
// The live-model check: claude stays real, in the env (its stub skipped) and in the config (its provider on).
const REAL = withCodex ? ["claude", "codex"] : ["claude"];
const writeConfig = (extra = {}) => writeFile(configFile, JSON.stringify(harnessConfig({ port, mcp: true, real: REAL, extra: { plugins: { [pluginId]: { source: "directory", path: packedDirectory, enabled: true }, ...extra } } })));
const result = { cases: [], memory: [] };
const log = (name, data = {}) => console.log(JSON.stringify({ event: name, ...data }));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const { items, refresh } = timelineReader(() => daemon.agentManager);
// A refused agent MCP (pinned CLI vs the harness Paseo's protocol) fails every wait at once with its name, never a
// timeout at "adoption wait starts" (a-protocol-mismatch-fails-fast, scripts/harness-agents.mjs).
const mcpGuard = agentMcpGuard(join(root, "daemon.log"), agentVersions(() => result.host?.version ?? null));
async function until(predicate, description, timeout = 180000) { const deadline = Date.now() + timeout; while (Date.now() < deadline) { mcpGuard(); if (await predicate()) return; await pause(100); } mcpGuard(); throw new Error(`Timed out: ${description}`); }
const isWait = name => /(^|__|\.)wait_(prepare_job|for_job|get_job)$/.test(name);
const ends = suffix => name => name.endsWith(suffix);
let daemon, client;
onShutdown(async () => { await client?.close().catch(() => {}); await daemon?.stop().catch(() => {}); });
const launches = new Map();

function receipt(item) {
  const value = item?.detail?.output;
  const text = typeof value === "string" ? value : value?.output ?? value?.content?.find?.(c => c.type === "text")?.text;
  try { return typeof text === "string" ? JSON.parse(text) : text ?? value; } catch { return null; }
}
async function memory(label) {
  const workers = [];
  for (const pid of await readdir("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const stat = (await readFile(`/proc/${pid}/stat`, "utf8")).split(") ")[1].split(" ");
      if (Number(stat[1]) !== process.pid) continue;
      const args = (await readFile(`/proc/${pid}/cmdline`)).toString().split("\0");
      if (!args.some(arg => arg.endsWith("/plugins/plugin-process.js"))) continue;
      const pssKiB = Number((await readFile(`/proc/${pid}/smaps_rollup`, "utf8")).match(/^Pss:\s+(\d+)/m)?.[1]);
      workers.push({ pid: Number(pid), pssKiB });
    } catch {}
  }
  assert.equal(workers.length, 1, "one plugin worker, never one per agent or job");
  result.memory.push({ label, workers }); log("memory", { label, workers });
}
/** Runs a Wait tool as the agent would, through the daemon's plugin tool path (identity from the daemon). */
async function call(agentId, name, input) {
  const tool = daemon.agentManager.getPluginTools(agentId).find(t => t.name === name);
  assert.ok(tool, `${name} attached to ${agentId}`);
  const out = await runPluginTool(daemon.agentManager, tool, agentId, input);
  return { ...out, value: out.structuredContent ?? (() => { try { return JSON.parse(out.text); } catch { return null; } })() };
}
async function runCase(workspaceId, label, command, maxWait, action) {
  const codex = label === "codex";
  const agent = await client.createAgent({ provider: codex ? "codex" : "claude", ...(codex ? {} : { model: "haiku" }), modeId: codex ? "full-access" : "bypassPermissions", cwd, workspaceId, title: `Wait ${label}` });
  const names = daemon.agentManager.getPluginTools(agent.id).map(t => t.name);
  (result.tools ??= {})[label] = names;
  for (const name of ["wait_prepare_job", "wait_for_job", "wait_get_job"]) assert.ok(names.includes(name), `${name} attached natively`);
  const prompt = label === "adoption"
    ? `Run this finite command: ${JSON.stringify(command)}. It takes about 12 seconds. Report WAIT_ADOPTION with its actual exit code once it has finished.`
    : `Prepare one job with description ${JSON.stringify(label)} and command ${JSON.stringify(command)}. Run its exact bashCommand ${codex ? "with exec_command, which returns at once; read outputPath for output" : "with native Bash run_in_background=true"}. Then wait_for_job with max_wait_seconds=${maxWait}. Each still_pending requires wait_get_job and another wait while pending, again with max_wait_seconds=${maxWait}: every wait_for_job call in this task uses max_wait_seconds=${maxWait}, never more. When finished, reply WAIT_${label.toUpperCase()} and the actual exit code. Do not use timers or plain final replies as a substitute for wait_for_job.`;
  await client.sendMessage(agent.id, prompt);
  // `a-turn-without-wait-fails-at-once` (2026-12-05): an agent that never sees Wait's tools (claude 2.1.200 on Paseo
  // 0.15.4: its ToolSearch found none, it ran the command with plain Bash and replied) ended its turn in seconds, and
  // this wait still ran out its 180 s. Once the turn has run and ended without wait_for_job, say so with its calls.
  let ran = false;
  await until(async () => {
    const lifecycle = daemon.agentManager.getAgent(agent.id)?.lifecycle;
    await refresh(agent.id);
    const error = daemon.agentManager.getAgent(agent.id)?.lastError;
    if (error) throw new Error(`${label} agent failed: ${error}`);
    const calls = items(agent.id).filter(i => i.type === "tool_call");
    if (calls.some(i => i.name.endsWith("wait_for_job") && (codex || i.status === "running"))) return true;
    if (lifecycle === "running") ran = true;
    else if (ran) throw agentAuthFailure(items(agent.id).filter(i => i.type === "assistant_message").map(i => i.text).join("\n"), codex ? "codex" : "claude") ?? new Error(`${label} agent ended its turn without wait_for_job; its tool calls: ${JSON.stringify(calls.map(i => i.name))}`);
    return false;
  }, `${label} wait starts`);
  const lifecycle = daemon.agentManager.getAgent(agent.id)?.lifecycle;
  // Codex may already have its receipt by the first observation; its shell launch and terminal receipt are checked below.
  if (!codex) assert.equal(lifecycle, "running", "the agent stays Running while it waits");
  if (!codex) assert.equal(launches.get(agent.id)?.env?.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS, "0");
  assert.ok(!Object.keys(launches.get(agent.id)?.mcpServers ?? {}).some(name => /wait/.test(name)), "no Wait MCP server of its own");
  let actionMs;
  if (action) {
    await pause(500); actionMs = Date.now();
    if (action === "stop") await client.cancelAgent(agent.id);
    else await client.sendMessage(agent.id, "A new user message: stop waiting and reply WAIT_MESSAGE_ACK. Do not claim the job is complete.", { activeTurnBehavior: "steer" });
  }
  await until(() => daemon.agentManager.getAgent(agent.id)?.lifecycle !== "running", `${label} turn ends`);
  const endedMs = Date.now();
  await refresh(agent.id);
  const calls = items(agent.id).filter(i => i.type === "tool_call");
  result.lastTimeline = calls.map(i => ({ name: i.name, status: i.status, detail: i.detail, error: i.error }));
  const prepared = receipt(calls.find(i => i.name.endsWith("wait_prepare_job")));
  assert.ok(prepared?.jobId, "prepared job receipt");
  const waits = calls.filter(i => i.name.endsWith("wait_for_job")).map(i => ({ status: i.status, receipt: receipt(i) }));
  if (!action) {
    const terminal = calls.filter(i => i.name.endsWith("wait_for_job") || i.name.endsWith("wait_get_job")).map(receipt).findLast(r => r?.status === "completed" || r?.status === "failed");
    assert.equal(terminal?.status, label === "failure" ? "failed" : "completed", "completion must be observed through a receipt");
    if (codex) {
      // Paseo normalizes Codex calls to shell, and its display escapes quotes/backslashes.
      // Match the runner and unique job identity; the output and terminal receipt prove execution.
      assert.ok(calls.some(i => (i.name.endsWith("exec_command") || i.name === "shell")
        && i.status === "completed" && i.detail?.command?.includes("run-job.sh")
        && i.detail.command.includes(prepared.jobId)), "Codex launches the runner for the prepared job");
      assert.ok(prepared.outputPath, "Codex gets detached output");
      assert.match(await readFile(prepared.outputPath, "utf8"), /WAIT_CODEX_COMPLETE/);
    }
    if (label === "repeat") { assert.ok(waits.filter(w => w.receipt?.outcome === "still_pending").length >= 2, "the agent wakes repeatedly"); assert.ok(calls.some(i => i.name.endsWith("wait_get_job")), "and inspects between waits"); }
  } else if (action === "stop") assert.equal(waits.at(-1).status, "canceled");
  else { assert.equal(waits.at(-1).receipt?.outcome, "new_message"); assert.ok(endedMs - actionMs < 7000, "a message releases the wait before the job finishes"); }
  const own = await call(agent.id, "wait_get_job", { jobId: prepared.jobId });
  if (action) {
    assert.equal(own.value.status, "running", "ending observation leaves the job running");
    await until(async () => (await call(agent.id, "wait_get_job", { jobId: prepared.jobId })).value.status === "completed", "the background job exits", 20000);
  }
  const record = { label, waits: waits.map(w => w.receipt?.outcome ?? w.status), exitCode: own.value.exitCode, toolNames: [...new Set(calls.map(i => i.name))], messageLatencyMs: actionMs ? endedMs - actionMs : undefined };
  result.cases.push(record); log("case_passed", record);
  return { agentId: agent.id, jobId: prepared.jobId };
}

try {
  // The daemon runs in this process, so process.env itself is the harness env. Only the Claude provider gets the
  // harness login's config dir (claudeDir), explicitly; Follow-up's hooks land in userHome.
  // A live-model check: its Claude agent runs the real claude CLI on the harness-only login (opt-in, skipped in CI).
  applyEnv(harnessEnv(root, { home: userHome, paseoHome: home, set: { PASEO_DAEMON_URL: url }, real: REAL }));
  await writeConfig();
  // Explicit activation only (as check-install.mjs): no tracking, so Follow-up doesn't call gh or a model here.
  await mkdir(join(home, "plugin-data", pluginId), { recursive: true });
  await writeFile(join(home, "plugin-data", pluginId, "state.json"), JSON.stringify({ version: 1, enable_follow_every: false, migrations: ["follow-every-1"], workspaces: [] }));
  const packageInfo = JSON.parse((await exec("npm", ["pack", "--json", "--pack-destination", root], { cwd: source, timeout: 60000, maxBuffer: 2 ** 22 })).stdout)[0];
  await exec("tar", ["-xzf", join(root, packageInfo.filename), "--strip-components=1", "-C", packedDirectory]);
  await linkRuntimeDeps(packedDirectory);
  result.packedBytes = packageInfo.size;
  const logger = pino({ level: "warn" }, pino.destination(join(root, "daemon.log")));
  const hook = join(home, "plugin-data", pluginId, "agent-hook.mjs");
  const providerConfig = harnessDaemonProviders({ builtinProviderIds: BUILTIN_PROVIDER_IDS, real: REAL, settings: { claude: { env: claudeEnv(claudeDir()) }, ...(codexLogin ? { codex: { env: { CODEX_HOME: codexLogin } } } : {}) } });
  const claude = new ClaudeAgentClient({ logger, runtimeSettings: providerConfig.agentProviderSettings.claude, queryFactory(input) {
    launches.set(input.options.env.PASEO_AGENT_ID, { env: input.options.env, mcpServers: input.options.mcpServers });
    assert.ok(input.options.mcpServers?.paseo, "the agent's Paseo MCP carries Wait's native tools");
    return query({ ...input, options: { ...input.options, settingSources: [], strictMcpConfig: true, hooks: undefined,
      // Follow-up's own SessionStart hook only: the production path that gives Wait's guidance.
      settings: { hooks: { SessionStart: [{ hooks: [{ type: "command", command: `node '${hook}'`, timeout: 10 }] }] } },
      systemPrompt: promptWithNote(input.options.systemPrompt, "This is an isolated synthetic test. Execute only the requested finite command; do not inspect unrelated files, modify configuration, or create agents.") } });
  } });
  daemon = await createPaseoDaemon({ ...providerConfig, listen: `127.0.0.1:${port}`, paseoHome: home, daemonVersion: "0.15.2", corsAllowedOrigins: [], hostnames: true, mcpEnabled: true, mcpInjectIntoAgents: true, browserToolsEnabled: false, relayEnabled: false, staticDir: root, mcpDebug: false, agentStoragePath: join(home, "agents"), agentClients: { claude }, providerCatalogRefreshTimeoutMs: PROVIDER_REFRESH_MS, metadataGeneration: { providers: [] }, pluginsEnabled: true, plugins: { [pluginId]: { source: "directory", path: packedDirectory, enabled: true } } }, logger);
  await daemon.start();
  client = new DaemonClient({ url, clientId: "follow-wait-isolated-test", clientType: "cli", appVersion: "0.15.2", reconnect: { enabled: false } });
  await client.connect(); await client.fetchAgents({ subscribe: {} });
  await client.refreshProvidersSnapshot();
  assertProviderStubsUnused(root);
  const installed = (await client.listPlugins()).find(p => p.id === pluginId);
  assert.equal(installed?.status, "running", JSON.stringify(installed));
  await until(async () => { try { return !!JSON.parse(await readFile(join(home, "plugin-data", pluginId, "hooks-enabled.json"), "utf8")).clientEntry; } catch { return false; } }, "Follow-up writes its hook");
  const view = await client.invokePluginRpc(pluginId, "follow.agent-settings", {});
  // Each host's default. Paseo 0.16 advertises features.agentBackgroundWork and tracks an agent's background work
  // itself, so Follow-up's Wait steps aside (reason "host"; plan item 8 retires it there). On 0.15 Wait is on by default.
  const hostRunsBackgroundWork = client.getLastServerInfoMessage?.()?.features?.agentBackgroundWork === true;
  result.host = { version: (await exec("paseo", ["--version"], { timeout: 30000 }).then(r => r.stdout.trim(), () => "")) || null, agentBackgroundWork: hostRunsBackgroundWork };
  assert.deepEqual(view.wait, hostRunsBackgroundWork
    ? { enable_wait: true, active: false, reason: "host", host: true }
    : { enable_wait: true, active: true, reason: null }, hostRunsBackgroundWork ? "steps aside for the host's background work" : "on by default");
  if (hostRunsBackgroundWork) { result.cases.push({ label: "host-default", reason: "host" }); log("case_passed", result.cases.at(-1)); }
  await memory("idle");
  const workspace = await client.createWorkspace({ source: { kind: "directory", path: cwd }, title: "Synthetic bounded waits" });
  const workspaceId = workspace.workspace.id;
  const want = label => !only || only.has(label);
  if (withCodex && want("codex")) await runCase(workspaceId, "codex", "sleep 12; printf WAIT_CODEX_COMPLETE", 2);
  let adoption, repeat;
  // The job cases need Follow-up's Wait, which a host that runs background work doesn't attach.
  if (!hostRunsBackgroundWork) {
    if (want("adoption")) adoption = await runCase(workspaceId, "adoption", "sleep 12; printf WAIT_ADOPTED", 2);
    if (want("repeat")) repeat = await runCase(workspaceId, "repeat", "sleep 12; printf WAIT_JOB_COMPLETE", 2);
    if (want("failure")) {
      const other = await runCase(workspaceId, "failure", "sleep 3; exit 7", 2);
      if (repeat) { const rejected = await call(other.agentId, "wait_get_job", { jobId: repeat.jobId }); assert.equal(rejected.isError, true); assert.match(rejected.text, /Unknown job/); }
    }
    if (want("stop")) await runCase(workspaceId, "stop", "sleep 10; printf WAIT_STOP_JOB_COMPLETE", 30, "stop");
    if (want("message")) await runCase(workspaceId, "message", "sleep 10; printf WAIT_MESSAGE_JOB_COMPLETE", 30, "message");
    await memory("after_cases");
    const previous = repeat ?? adoption;
    if (previous && want("reload")) {
      assert.equal((await client.reloadPlugin(pluginId)).status, "running");
      await client.sendMessage(previous.agentId, "Reply WAIT_REOPEN_ACK. Do not start another job.");
      await until(() => daemon.agentManager.getPluginTools(previous.agentId).some(t => t.name === "wait_get_job"), "Wait comes back on the next prompt");
      await until(() => daemon.agentManager.getAgent(previous.agentId)?.lifecycle !== "running", "reopen turn ends");
      const old = await call(previous.agentId, "wait_get_job", { jobId: previous.jobId });
      assert.equal(old.value.status, "completed", "job records survive a plugin reload");
      result.cases.push({ label: "reload", preservedExitCode: old.value.exitCode }); log("case_passed", result.cases.at(-1));
    }
  }
  if (want("standalone")) {
    // A stub standalone plugin listed and enabled in config.json: Follow-up's Wait stays off and says why.
    await writeConfig({ "paseo-wait": { source: "directory", path: join(root, "missing-paseo-wait"), enabled: true } });
    const blocked = await client.invokePluginRpc(pluginId, "follow.agent-settings", {});
    assert.deepEqual(blocked.wait, { enable_wait: true, active: false, reason: "standalone", ...(hostRunsBackgroundWork ? { host: true } : {}) });
    const agent = await client.createAgent({ provider: "claude", model: "haiku", modeId: "bypassPermissions", cwd, workspaceId, title: "Wait standalone" });
    await until(() => launches.has(agent.id) || daemon.agentManager.getPluginTools(agent.id).length > 0, "session opens", 30000).catch(() => undefined);
    assert.ok(!daemon.agentManager.getPluginTools(agent.id).some(t => isWait(t.name)), "no double install");
    await writeConfig();
    result.cases.push({ label: "standalone", waitAttached: false }); log("case_passed", result.cases.at(-1));
  }
  assertProviderStubsUnused(root);
  log("PASS", { cases: result.cases.map(c => c.label), workers: 1 });
} catch (error) {
  result.error = error.stack; log("FAIL", { message: error.message, root, lastTimeline: result.lastTimeline }); process.exitCode = 1;
} finally {
  await client?.close().catch(() => {}); await daemon?.stop().catch(error => { result.cleanupError = error.message; });
  applyEnv(original);
  if (process.argv.includes("--output")) await writeFile(process.argv[process.argv.indexOf("--output") + 1], JSON.stringify(result, null, 2) + "\n");
  if (!result.error) await rm(root, { recursive: true, force: true });
  else {
    try { keepAgentEvidence(root, { configDir: claudeDir(), cwd, tools: result.tools ?? {} }); } catch (error) { result.evidenceError = error.message; }
    log("failure_evidence", { directory: root });
  }
  process.exit(process.exitCode ?? 0);
}
