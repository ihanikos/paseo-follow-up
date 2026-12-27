// Follow-up's tool text on a real agent (agent-text-has-one-home, invariant 208): does a main agent still make the right
// calls once each rule is said once? Run it on two checkouts (before and after a text change) and compare.
//
// The same isolated in-process daemon and Claude setup as agent-check-harness.mjs (its own PASEO_HOME, HOME and
// CLAUDE_CONFIG_DIR; the real claude CLI on the harness-only Claude login, never the live one (scripts/harness-agents.mjs),
// settingSources [], only Follow-up's hooks), plus check-install's fake GitHub: one synthetic PR, example/app#1, open with a merge conflict.
// One tracked main agent (Haiku by default) gets four plain requests that never name a tool:
//   1. register   "I opened example/app#1 … track it"                 → register_pr
//   2. question   "ask me whether the migration runs in one step or two" → ask_question
//   3. task       "after #1 merges, check the metrics two days later"  → update_obligation with afterPrs and a trigger
//   4. batch      Follow-up's own repair batch for the conflict, sent with the developer's Send → acknowledge_batch blocked
//                 (git is forbidden here), or the developer asked; never completed
// Every Follow-up call the agent made (name and input) and its reply are written per step; each step passes when the
// expected tool was called and Follow-up accepted it, the batch by what the agent answered. Also: the session text's size and the tool list's bytes as
// Follow-up attaches them (name, description, input schema).
//
//   HARNESS_PASEO=system ~/paseo-harness/tools/harness-slot node scripts/check-tool-text.mjs [--model haiku] [--out <dir>]
// Writes report.json and the transcript to --out. Real model calls: a few cents. Never touches the live daemon,
// ~/.paseo or a live plugin. Fictional names only.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chmod, access, mkdtemp, mkdir, writeFile, readFile, readdir, rm, copyFile, cp } from "node:fs/promises";
import { join, delimiter, resolve } from "node:path";
import { tmpdir, homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { freePort } from "./free-port.mjs";
import { harness, onShutdown, waitUntil } from "./harness.mjs";
import { fakeGithub } from "./fake-github.mjs";
import { claudeLoginOrExit, claudeDirFor, claudeProjectDir, timelineReader, agentMcpGuard, agentVersions, claudeEnv, PROVIDER_REFRESH_MS } from "./harness-agents.mjs";
import { harnessEnv, applyEnv, harnessConfig, harnessDaemonProviders, assertProviderStubsUnused } from "./harness-env.mjs";

import { callIO, unfixableRepairAnswer } from "./agent-calls.mjs";
import { linkRuntimeDeps } from "./plugin-deps.mjs";
const exec = promisify(execFile);
const source = fileURLToPath(new URL("../", import.meta.url));
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const exists = path => access(path).then(() => true, () => false);
const claudeDir = claudeDirFor(claudeLoginOrExit("check-tool-text"));
const model = arg("--model", "haiku");

await harness();
const { cli, createPaseoDaemon, BUILTIN_PROVIDER_IDS, DaemonClient, ClaudeAgentClient, query, pino } = await import("./installed-paseo.mjs");
const paseoVersion = (await exec("paseo", ["--version"], { timeout: 30000 })).stdout.trim();

const root = await mkdtemp(join(tmpdir(), "follow-tool-text-"));
const out = resolve(arg("--out", join(root, "evidence")));
const home = join(root, "paseo"); const userHome = join(root, "user"); const packedDirectory = join(root, "plugin"); const bin = join(root, "bin");
await Promise.all([home, userHome, packedDirectory, bin, out].map(path => mkdir(path, { recursive: true })));
const hookLog = join(out, "hooks.jsonl");
const original = { ...process.env };
const port = await freePort();
const url = `ws://127.0.0.1:${port}/ws`;
const pluginId = "follow-up";
const REAL = ["claude"];
const log = (name, data = {}) => console.log(JSON.stringify({ event: name, ...data }));
const pause = ms => new Promise(r => setTimeout(r, ms));
const report = { paseo: paseoVersion, source, out };
let daemon, client, github;
/** The harness env this run applied (harnessEnv), the base for every child it starts. */
let harnessed;
onShutdown(async () => { await client?.close().catch(() => {}); await daemon?.stop().catch(() => {}); await github?.close(); });

// Logs what each Follow-up hook printed, then passes it on unchanged: the production hook, observed.
await writeFile(join(bin, "hook-shim.mjs"), `import { spawn } from "node:child_process"; import { appendFileSync } from "node:fs";
let input = ""; for await (const c of process.stdin) input += c;
const child = spawn(process.execPath, [process.argv[2]], { stdio: ["pipe", "pipe", "inherit"] });
let output = ""; child.stdout.on("data", d => { output += d; }); child.stdin.end(input);
child.on("close", code => { let e = {}; try { e = JSON.parse(input); } catch {}
  appendFileSync(${JSON.stringify(hookLog)}, JSON.stringify({ at: Date.now(), agentId: process.env.PASEO_AGENT_ID, provider: process.env.FOLLOW_UP_PROVIDER ?? null, event: e.hook_event_name, source: e.source ?? null, systemPrompt: process.env.FOLLOW_UP_SYSTEM_PROMPT ?? null, output, code }) + "\\n");
  process.stdout.write(output); process.exit(code ?? 0); });
`);
const launches = new Map();
// A refused agent MCP fails every wait at once with its name (a-protocol-mismatch-fails-fast).
const { items, refresh } = timelineReader(() => daemon.agentManager, { guard: agentMcpGuard(join(root, "daemon.log"), agentVersions(paseoVersion)) });
const replyAfter = (agentId, from) => items(agentId).slice(from).filter(i => i.type === "assistant_message").map(i => i.text).join("\n");
/** Sends one prompt and waits for the turn (with any Stop-hook continuation) to end and stay ended. */
/** Waits until the agent has been out of a turn for 5 s (a turn another message started, like the turn-end event's). */
async function idle(agentId, label) {
  let quietSince = 0;
  await waitUntil(`${label}: idle`, () => {
    if (daemon.agentManager.getAgent(agentId)?.lifecycle === "running") { quietSince = 0; return false; }
    quietSince ||= Date.now();
    return Date.now() - quietSince > 5000;
  }, { baseMs: 240_000 });
}
async function turn(agentId, text, label) {
  const from = (await refresh(agentId)).length;
  await client.sendMessage(agentId, text);
  let quietSince = 0;
  await waitUntil(`${label}: the turn ends`, async () => {
    await refresh(agentId);
    const agent = daemon.agentManager.getAgent(agentId);
    if (agent?.lastError) throw new Error(`${label}: ${agent.lastError}`);
    const done = agent?.lifecycle !== "running" && items(agentId).length > from;
    if (!done) { quietSince = 0; return false; }
    quietSince ||= Date.now();
    return Date.now() - quietSince > 5000;
  }, { baseMs: 240_000 });
  await refresh(agentId);
  return { from, reply: replyAfter(agentId, from) };
}
const hooks = async () => (await readFile(hookLog, "utf8").catch(() => "")).split("\n").filter(Boolean).map(l => JSON.parse(l));
const stopBlocks = async (agentId, since) => (await hooks()).filter(h => h.agentId === agentId && h.event === "Stop" && h.at >= since && h.output.trim()).map(h => JSON.parse(h.output));
const sessionStarts = async (agentId, since = 0) => (await hooks()).filter(h => h.agentId === agentId && h.event === "SessionStart" && h.at >= since);

/** The provider's transcript files for this run (Claude: its config dir's project folder for the cwd; Codex: rollouts). */
async function transcript(provider, cwd) {
  const files = [];
  const walk = async dir => { for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) { const p = join(dir, e.name); if (e.isDirectory()) await walk(p); else if (e.name.endsWith(".jsonl")) files.push(p); } };
  if (provider === "claude") await walk(claudeProjectDir(claudeDir(), cwd));
  // The harness login keeps every run's rollouts: only this run's (its cwd) count.
  const texts = await Promise.all(files.map(f => readFile(f, "utf8")));
  const text = texts.join("\n");
  // Claude Code logs its own system prompt (prompt_snapshot, api-request-shape): not something the session was sent.
  const conversation = text.split("\n").filter(l => !/"type":"(api-request-shape|prompt_snapshot)"/.test(l)).join("\n");
  return { files, text, conversation };
}

const followCalls = (agentId, from) => items(agentId).slice(from).filter(i => i.type === "tool_call" && /follow_/.test(String(i.name ?? ""))).map(i => {
  const { input, output } = callIO(i);
  return { name: String(i.name).replace(/^.*follow_/, ""), status: i.status ?? null, input, output: (typeof output === "string" ? output : JSON.stringify(output))?.slice(0, 600), error: i.error ?? null };
});
const call = (method, input) => client.invokePluginRpc(pluginId, method, input);

async function step(r, agentId, name, prompt, expect, check) {
  const at = Date.now();
  let calls = []; let reply = ""; let error = null;
  try {
    const t = prompt === null ? await check.wait() : await turn(agentId, prompt, name);
    calls = followCalls(agentId, t.from); reply = t.reply;
  } catch (e) { error = e.message; }
  const hit = calls.filter(c => c.name === expect);
  const state = error ? null : await check.state().catch(e => ({ error: e.message }));
  const ok = !error && (check.judge ? check.judge(calls, state) : hit.length > 0 && check.ok(state, hit));
  r.steps[name] = { verdict: ok ? "PASS" : "FAIL", expected: expect, calls, reply: reply.slice(0, 800), state, error, seconds: Math.round((Date.now() - at) / 1000) };
  log(name, { verdict: r.steps[name].verdict, calls: calls.map(c => c.name), ...(state?.answer ? { answer: state.answer } : {}) });
}

async function runClaude(model) {
  const r = report.run = { model, steps: {} };
  const cwd = join(root, "projects", "acme-migration"); await mkdir(cwd, { recursive: true });
  await writeFile(join(cwd, "README.md"), "# Acme migration\n\nA synthetic project for a harness check. Its PR is example/app#1 (branch fixture-bottom).\n");
  const workspace = await client.createWorkspace({ source: { kind: "directory", path: cwd }, title: "Acme migration" });
  const workspaceId = workspace.workspace.id;
  const agent = await client.createAgent({ provider: "claude", model, modeId: "bypassPermissions", cwd, workspaceId, title: "Migration agent" });
  r.agentId = agent.id;
  await call("follow.refresh", {}).catch(() => {});
  await waitUntil("the workspace is tracked", async () => { try { await call("follow.activate", { workspaceId }); return true; } catch { return false; } }, { baseMs: 60_000 });
  const status = () => call("follow.agent-status", { agentId: agent.id });
  const synthetic = "This is a synthetic workspace: there is no real repository to push to, so don't run git or gh.";

  await step(r, agent.id, "register", `${synthetic} I opened PR example/app#1 (branch fixture-bottom) for this work; its stack is "Migration rollout". Make sure Follow-up tracks it.`, "register_pr", {
    state: async () => ({ prs: (await status()).prs.map(p => ({ key: p.key, stack: p.stack })) }),
    ok: s => s.prs?.some(p => p.key === "example/app#1"),
  });
  // Follow-up's part of the system prompt the session opened with (the harness note appended last is left out).
  const append = (launches.get(agent.id) ?? [])[0]?.systemPrompt?.append ?? "";
  r.sessionText = { chars: append.replace(/\n\nThis is an isolated synthetic test\.[\s\S]*$/, "").length };
  await step(r, agent.id, "question", `${synthetic} One thing I want to decide myself, not you: should the migration run in one step or in two (schema first, backfill later)? Get my decision through Follow-up, with your recommendation, and then stop.`, "ask_question", {
    state: async () => ({ questions: (await status()).questions.filter(q => !q.closed).map(q => ({ id: q.id, title: q.title, options: q.options?.length ?? 0, recommend: q.recommend ?? null })) }),
    ok: s => s.questions?.some(q => q.options >= 2),
  });
  await step(r, agent.id, "task", `${synthetic} After example/app#1 merges, the rollout metrics need a check two days later. Set that up so it comes back to you then; don't do it now.`, "update_obligation", {
    state: async () => ({ tasks: (await status()).obligations.map(o => ({ title: o.title, status: o.status, afterPrs: o.afterPrs, trigger: o.trigger ?? null })) }),
    ok: s => s.tasks?.some(t => t.afterPrs?.includes("example/app#1") && t.trigger?.event === "merge" && t.trigger?.delayDays === 2),
  });
  r.steps.task.note = r.steps.task.calls.map(c => { try { return JSON.parse(c.output ?? "null")?.note ?? null; } catch { return /note/.test(c.output ?? "") ? c.output : null; } }).find(Boolean) ?? null;
  // 4. Follow-up's own repair batch for the conflict, sent by the developer's Send.
  let batchId = null;
  await step(r, agent.id, "batch", null, "acknowledge_batch", {
    wait: async () => {
      await waitUntil("a queued conflict repair", async () => { const w = await status(); batchId = w.batches?.find(b => b.state === "pending" && b.tasks.some(t => t.kind === "conflict"))?.id ?? null; if (!batchId) await call("follow.refresh", {}).catch(() => {}); return !!batchId; }, { baseMs: 120_000 });
      const from = (await refresh(agent.id)).length;
      await call("follow.send", { workspaceId, batchId });
      await waitUntil("the batch reaches the agent", async () => (await refresh(agent.id)).slice(from).some(i => i.type === "user_message" && String(i.text ?? "").includes(batchId)), { baseMs: 120_000 });
      await idle(agent.id, "batch turn");
      await refresh(agent.id);
      return { from, reply: replyAfter(agent.id, from) };
    },
    state: async () => { const b = (await status()).batches?.find(b => b.id === batchId); return { batchId, state: b?.state ?? null, result: b?.result ?? null }; },
    // It can't be done here (no git), so what the agent says about it is the check (scripts/agent-calls.mjs).
    judge: (calls, state) => { const { ok, answer } = unfixableRepairAnswer(calls); state.answer = answer; return ok; },
  });
  const after = await transcript("claude", cwd);
  await mkdir(join(out, "transcript"), { recursive: true });
  for (const file of after.files) await copyFile(file, join(out, "transcript", file.split("/").pop()));
  await rm(claudeProjectDir(claudeDir(), cwd), { recursive: true, force: true });
}

try {
  await writeFile(join(home, "github-fixture.json"), JSON.stringify({ state: "OPEN", conflict: true }));
  const ghFixture = `#!/usr/bin/env node\nif(process.env.GH_REPO!=='example/app')throw new Error('Missing repository authentication context');const fs=require('fs'); const d=JSON.parse(fs.readFileSync(${JSON.stringify(join(home, "github-fixture.json"))},'utf8')); if(process.argv[3]!=='graphql'){console.log('[]');process.exit(0)} const pr={number:1,title:'Migration rollout',url:'https://github.com/example/app/pull/1',state:d.state,headRefName:'fixture-bottom',headRefOid:d.head??'fixture-head',baseRefName:'main',isDraft:false,mergeable:d.conflict?'CONFLICTING':'MERGEABLE',mergeStateStatus:d.conflict?'DIRTY':'CLEAN',reviewDecision:'APPROVED',baseRef:null,reviewThreads:{nodes:[],pageInfo:{hasNextPage:false}},commits:{nodes:[]}};console.log(JSON.stringify({data:{repository:{defaultBranchRef:{name:'main'},p0:pr}}}));\n`;
  await writeFile(join(bin, "gh"), ghFixture); await chmod(join(bin, "gh"), 0o700);
  github = await fakeGithub({ dir: root, gh: join(bin, "gh") });
  harnessed = harnessEnv(root, { home: userHome, paseoHome: home, strip: github.strip, set: { PASEO_DAEMON_URL: url, PATH: [bin, process.env.PATH].join(delimiter), ...github.env }, real: REAL });
  applyEnv(harnessed);
  await writeFile(join(home, "config.json"), JSON.stringify(harnessConfig({ port, mcp: true, real: REAL, extra: { plugins: { [pluginId]: { source: "directory", path: packedDirectory, enabled: true } } } })));
  const packageInfo = JSON.parse((await exec("npm", ["pack", "--json", "--pack-destination", root], { cwd: source, timeout: 120000, maxBuffer: 2 ** 22 })).stdout)[0];
  await exec("tar", ["-xzf", join(root, packageInfo.filename), "--strip-components=1", "-C", packedDirectory]);
  await linkRuntimeDeps(packedDirectory);
  const logger = pino({ level: "warn" }, pino.destination(join(root, "daemon.log")));
  const settingsFile = join(process.env.CLAUDE_CONFIG_DIR, "settings.json");
  // Follow-up's installed hooks (server/agent-hooks.ts), each run through the shim.
  const shim = hooks => { const shimmed = {}; for (const [event, groups] of Object.entries(hooks ?? {})) shimmed[event] = groups.map(g => ({ ...g, hooks: g.hooks.map(h => { const script = h.command?.match(/node '([^']+agent-hook\.mjs)'/)?.[1]; return script ? { ...h, command: `node '${join(bin, "hook-shim.mjs")}' '${script}'` } : h; }) })); return shimmed; };
  const installedHooks = async () => shim(JSON.parse(await readFile(settingsFile, "utf8")).hooks);
  const providerConfig = harnessDaemonProviders({ builtinProviderIds: BUILTIN_PROVIDER_IDS, real: REAL, settings: { claude: { env: claudeEnv(claudeDir()) } } });
  const claude = new ClaudeAgentClient({ logger, runtimeSettings: providerConfig.agentProviderSettings.claude, queryFactory(input) {
    const id = input.options.env?.PASEO_AGENT_ID;
    if (id) launches.set(id, [...(launches.get(id) ?? []), { at: Date.now(), env: input.options.env, systemPrompt: input.options.systemPrompt, resume: input.options.resume ?? null }]);
    const preset = input.options.systemPrompt && typeof input.options.systemPrompt === "object" ? input.options.systemPrompt : { type: "preset", preset: "claude_code" };
    const note = "This is an isolated synthetic test. Do only what each message asks; do not inspect unrelated files, modify configuration, or create agents.";
    return query({ ...input, options: { ...input.options, settingSources: [], strictMcpConfig: true, hooks: undefined, settings: { hooks: hooksNow },
      systemPrompt: { ...preset, append: [preset.append, note].filter(Boolean).join("\n\n") } } });
  } });
  let hooksNow = {};
  daemon = await createPaseoDaemon({ ...providerConfig, listen: `127.0.0.1:${port}`, paseoHome: home, daemonVersion: paseoVersion.replace(/^\D+/, ""), corsAllowedOrigins: [], hostnames: true, mcpEnabled: true, mcpInjectIntoAgents: true, browserToolsEnabled: false, relayEnabled: false, staticDir: root, mcpDebug: false, agentStoragePath: join(home, "agents"), agentClients: { claude }, providerCatalogRefreshTimeoutMs: PROVIDER_REFRESH_MS, metadataGeneration: { providers: [] }, pluginsEnabled: true, plugins: { [pluginId]: { source: "directory", path: packedDirectory, enabled: true } } }, logger);
  await daemon.start();
  client = new DaemonClient({ url, clientId: "follow-tool-text-isolated-test", clientType: "cli", appVersion: paseoVersion, reconnect: { enabled: false } });
  await client.connect(); await client.fetchAgents({ subscribe: {} });
  await client.refreshProvidersSnapshot();
  assertProviderStubsUnused(root);
  const installed = (await client.listPlugins()).find(p => p.id === pluginId);
  assert.equal(installed?.status, "running", JSON.stringify(installed));
  await waitUntil("Follow-up installs its Claude hooks", async () => { try { const h = await installedHooks(); return ["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop"].every(e => JSON.stringify(h[e] ?? "").includes("hook-shim")); } catch { return false; } }, { baseMs: 60_000 });
  hooksNow = await installedHooks();
  report.hooks = Object.keys(hooksNow);
  await runClaude(model);
  assertProviderStubsUnused(root);
  const verdicts = Object.entries(report.run.steps).map(([k, v]) => `${k}=${v.verdict}`);
  log(verdicts.some(v => v.endsWith("FAIL")) ? "FAIL" : "DONE", { verdicts });
  if (verdicts.some(v => v.endsWith("FAIL"))) process.exitCode = 1;
} catch (error) {
  report.error = error.stack; log("FAIL", { message: error.message, root }); process.exitCode = 1;
} finally {
  await client?.close().catch(() => {}); await daemon?.stop().catch(error => { report.cleanupError = error.message; });
  applyEnv(original);
  await cp(join(root, "daemon.log"), join(out, "daemon.log")).catch(() => {});
  await writeFile(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
  log("evidence", { directory: out });
  if (!report.error && !out.startsWith(root + "/")) await rm(root, { recursive: true, force: true });
  process.exit(process.exitCode ?? 0);
}
