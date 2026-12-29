// The isolated real-agent harness measure-tokens.mjs runs in (docs/testing.md): flags, an
// in-process Paseo daemon with Follow-up packed and installed, real Claude (and Codex on a harness-only login), the hook
// shim and the Codex RPC log, turn and transcript readers, renders, and the run that sets it all up, calls the script's
// runProvider per provider and leaves the evidence. Importing it parses the flags and prepares the run; runChecks runs it.
// Flags: [--codex] [--codex-model <m>] [--codex-trust] [--codex-only] [--out <dir>] [--pack <tgz>] [--renders <dir>].
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { access, mkdtemp, mkdir, writeFile, readFile, readdir, rm, realpath, copyFile, cp } from "node:fs/promises";
import { join, delimiter, resolve } from "node:path";
import { tmpdir, homedir } from "node:os";
import { pathToFileURL, fileURLToPath } from "node:url";
import { freePort } from "./free-port.mjs";
import { harness, onShutdown, waitUntil } from "./harness.mjs";
import { linkRuntimeDeps } from "./plugin-deps.mjs";
import { claudeLoginOrExit, claudeDirFor, claudeProjectDir, harnessLogin, timelineReader, agentMcpGuard, agentVersions, claudeEnv, PROVIDER_REFRESH_MS, promptWithNote } from "./harness-agents.mjs";
import { harnessEnv, applyEnv, harnessConfig, harnessDaemonProviders, assertProviderStubsUnused } from "./harness-env.mjs";

export const exec = promisify(execFile);
export const source = fileURLToPath(new URL("../", import.meta.url));
export const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
export const withCodex = process.argv.includes("--codex");
// --codex-trust: review Follow-up's hooks in the harness's own Codex homes first (as /hooks would, through Codex's app
// server: hooks/list, then config/batchWrite of each hook's own currentHash), so Codex runs them; without it they stay
// unreviewed and Codex skips them (a-hook-codex-doesnt-run-falls-back). Either way the review is undone afterwards.
export const codexTrust = process.argv.includes("--codex-trust");
// --codex-only: skip Claude (its expectations are Paseo 0.17's; on 0.15 run Codex alone).
export const codexOnly = process.argv.includes("--codex-only");
export const rendersDir = arg("--renders", null) ? resolve(arg("--renders")) : null;
export const packArg = arg("--pack", null) ? resolve(arg("--pack")) : null;
// The in-process daemon labels its host with os.hostname(): a render shows the harness's name, never the machine's.
// The real names are read first: the page check must look for the machine's, not the stand-in.
export const { machineNames, deniedNames } = await import("./real-names.mjs");
export const realMachine = machineNames();
if (rendersDir) createRequire(import.meta.url)("./harness-hostname.cjs");
export const codexModel = arg("--codex-model", "gpt-6-luna");
export const harnessCodexLogin = harnessLogin("codex", { required: false }) ?? join(homedir(), "paseo-harness", "logins", "codex");
export const exists = path => access(path).then(() => true, () => false);
export const claudeDir = claudeDirFor(codexOnly ? null : claudeLoginOrExit("agent-check-harness"));
export const codexLogin = withCodex && !rendersDir && await exists(join(harnessCodexLogin, "auth.json"));

await harness();
export const { cli, requireInstalled, load, createPaseoDaemon, BUILTIN_PROVIDER_IDS, DaemonClient, serverRoot, ClaudeAgentClient, query, pino } = await import("./installed-paseo.mjs");
export let realCodex = null;
for (const directory of (process.env.PATH ?? "").split(delimiter)) { try { realCodex = await realpath(join(directory, "codex")); break; } catch {} }
export const paseoVersion = (await exec("paseo", ["--version"], { timeout: 30000 })).stdout.trim();

export const root = await mkdtemp(join(tmpdir(), "follow-guidance-"));
export const out = resolve(arg("--out", join(root, "evidence")));
export const home = join(root, "paseo"); const userHome = join(root, "user"); const packedDirectory = join(root, "plugin"); const bin = join(root, "bin");
await Promise.all([home, userHome, packedDirectory, bin, out].map(path => mkdir(path, { recursive: true })));
export const hookLog = join(out, "hooks.jsonl"); export const codexLog = join(out, "codex-rpc.jsonl");
export const original = { ...process.env };
export const port = await freePort();
export const url = `ws://127.0.0.1:${port}/ws`;
export const pluginId = "follow-up";
export const REAL = codexLogin ? ["claude", "codex"] : ["claude"];
export const log = (name, data = {}) => console.log(JSON.stringify({ event: name, ...data }));
export const pause = ms => new Promise(r => setTimeout(r, ms));
export const report = { paseo: paseoVersion, codex: null, providers: {}, out };
export let daemon, client; let codexHooksBackup; const configBackups = new Map();
/** The harness env this run applied (harnessEnv), the base for every child it starts. */
export let harnessed;
onShutdown(async () => { await client?.close().catch(() => {}); await daemon?.stop().catch(() => {}); });

// The workspace text's first sentence (shared/agent-text.mjs workspaceText, main agent) and a line from its middle,
// which nothing but the full text carries (the quote the agent writes back holds only the first sentence).
export const { workspaceText, syncCall, nudgeReason, stopReason, turnEndPrefix } = await import(pathToFileURL(join(source, "shared/agent-text.mjs")).href);
export const FIRST = workspaceText({ native: true, clientEntry: "x", bridge: "y" }).split("\n")[0].replace(/(?<=\.)\s.*$/, "");
export const BODY = "Follow-up batches contain a batch ID and task list";
export const norm = s => String(s ?? "").replace(/[`*_>"“”]/g, "").replace(/\s+/g, " ").toLowerCase();
export const quotes = text => norm(text).includes(norm(FIRST).replace(/\.$/, ""));
export const count = (text, needle) => text.split(needle).length - 1;

// Logs what each Follow-up hook printed, then passes it on unchanged: the production hook, observed.
await writeFile(join(bin, "hook-shim.mjs"), `import { spawn } from "node:child_process"; import { appendFileSync } from "node:fs";
export let input = ""; for await (const c of process.stdin) input += c;
export const child = spawn(process.execPath, [process.argv[2]], { stdio: ["pipe", "pipe", "inherit"] });
export let output = ""; child.stdout.on("data", d => { output += d; }); child.stdin.end(input);
child.on("close", code => { let e = {}; try { e = JSON.parse(input); } catch {}
  appendFileSync(${JSON.stringify(hookLog)}, JSON.stringify({ at: Date.now(), agentId: process.env.PASEO_AGENT_ID, provider: process.env.FOLLOW_UP_PROVIDER ?? null, event: e.hook_event_name, tool: e.tool_name ?? null, source: e.source ?? null, systemPrompt: process.env.FOLLOW_UP_SYSTEM_PROMPT ?? null, output, code }) + "\\n");
  process.stdout.write(output); process.exit(code ?? 0); });
`);
// Codex, observed: every JSON-RPC line Paseo writes to `codex app-server` (thread/start carries developerInstructions).
if (codexLogin && realCodex) await writeFile(join(bin, "codex"), `#!${process.execPath}
import { spawn } from "node:child_process"; import { appendFileSync } from "node:fs";
export const child = spawn(${JSON.stringify(realCodex)}, process.argv.slice(2), { stdio: ["pipe", "inherit", "inherit"] });
export const note = line => { try { appendFileSync(${JSON.stringify(codexLog)}, JSON.stringify({ at: Date.now(), argv: process.argv.slice(2), systemPrompt: process.env.FOLLOW_UP_SYSTEM_PROMPT ?? null, line }) + "\\n"); } catch {} };
export let buffer = ""; process.stdin.on("data", d => { child.stdin.write(d); buffer += d; let i; while ((i = buffer.indexOf("\\n")) >= 0) { note(buffer.slice(0, i)); buffer = buffer.slice(i + 1); } });
process.stdin.on("end", () => child.stdin.end());
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
`, { mode: 0o755 });

/**
 * Reviews Follow-up's hooks in one Codex home as Codex's /hooks does: its app server lists them (hooks/list) and saves
 * each one's own currentHash as trusted (config/batchWrite of hooks.state). config.toml is kept to restore after.
 */
export async function reviewHooks(home) {
  if (!configBackups.has(home)) configBackups.set(home, await readFile(join(home, "config.toml"), "utf8").catch(() => null));
  const child = (await import("node:child_process")).spawn(realCodex ?? "codex", ["app-server"], { env: { ...harnessed, CODEX_HOME: home }, stdio: ["pipe", "pipe", "ignore"] });
  let buffer = ""; let id = 0; const waiting = new Map();
  child.stdout.on("data", d => { buffer += d; for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) { const line = buffer.slice(0, i); buffer = buffer.slice(i + 1); try { const m = JSON.parse(line); waiting.get(m.id)?.(m); } catch {} } });
  const ask = (method, params) => new Promise((ok, no) => { const n = ++id; const t = setTimeout(() => no(new Error(`codex ${method} timed out`)), 30_000); waiting.set(n, m => { clearTimeout(t); m.error ? no(new Error(m.error.message)) : ok(m.result); }); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n"); });
  try {
    await ask("initialize", { clientInfo: { name: "follow-guidance-check", version: "1" } });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "initialized" }) + "\n");
    const ours = (await ask("hooks/list", { cwds: [homedir()] })).data.flatMap(e => e.hooks).filter(h => String(h.command ?? "").includes("agent-hook.mjs"));
    await ask("config/batchWrite", { edits: [{ keyPath: "hooks.state", value: Object.fromEntries(ours.map(h => [h.key, { trusted_hash: h.currentHash }])), mergeStrategy: "upsert" }] });
    const after = (await ask("hooks/list", { cwds: [homedir()] })).data.flatMap(e => e.hooks).filter(h => String(h.command ?? "").includes("agent-hook.mjs"));
    return { hooks: ours.length, trusted: after.filter(h => h.trustStatus === "trusted").map(h => h.eventName) };
  } finally { child.kill(); }
}

export const launches = new Map();
// Paseo 0.19's getTimeline is async: read through refresh (scripts/harness-agents.mjs), items is the last read.
// A refused agent MCP fails every wait at once with its name (a-protocol-mismatch-fails-fast).
export const { items, refresh } = timelineReader(() => daemon.agentManager, { guard: agentMcpGuard(join(root, "daemon.log"), agentVersions(paseoVersion)) });
export const replyAfter = (agentId, from) => items(agentId).slice(from).filter(i => i.type === "assistant_message").map(i => i.text).join("\n");
/** Sends one prompt and waits for the turn (with any Stop-hook continuation) to end and stay ended. */
/** Waits until the agent has been out of a turn for 5 s (a turn another message started, like the turn-end event's). */
export async function idle(agentId, label) {
  let quietSince = 0;
  await waitUntil(`${label}: idle`, () => {
    if (daemon.agentManager.getAgent(agentId)?.lifecycle === "running") { quietSince = 0; return false; }
    quietSince ||= Date.now();
    return Date.now() - quietSince > 5000;
  }, { baseMs: 240_000 });
}
export async function turn(agentId, text, label) {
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
  return { from, reply: replyAfter(agentId, from) };
}
export const hooks = async () => (await readFile(hookLog, "utf8").catch(() => "")).split("\n").filter(Boolean).map(l => JSON.parse(l));
export const stopBlocks = async (agentId, since) => (await hooks()).filter(h => h.agentId === agentId && h.event === "Stop" && h.at >= since && h.output.trim()).map(h => stopSaid(JSON.parse(h.output)));
/** A Stop output's words, either way it continues the turn: a block (`reason`, shown as an error on Claude Code) or Claude's `additionalContext` (invariant 246). */
export const stopSaid = o => ({ ...o, reason: o.reason ?? o.hookSpecificOutput?.additionalContext ?? "", asError: o.decision === "block" });
export const sessionStarts = async (agentId, since = 0) => (await hooks()).filter(h => h.agentId === agentId && h.event === "SessionStart" && h.at >= since);

/** The provider's transcript files for this run (Claude: its config dir's project folder for the cwd; Codex: rollouts). */
export async function transcript(provider, cwd) {
  const files = [];
  const walk = async dir => { for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) { const p = join(dir, e.name); if (e.isDirectory()) await walk(p); else if (e.name.endsWith(".jsonl")) files.push(p); } };
  if (provider === "claude") await walk(claudeProjectDir(claudeDir(), cwd));
  else await walk(join(harnessCodexLogin, "sessions"));
  // The harness login keeps every run's rollouts: only this run's (its cwd) count.
  const texts = await Promise.all(files.map(f => readFile(f, "utf8")));
  if (provider !== "claude") for (let i = files.length - 1; i >= 0; i--) if (!texts[i].includes(cwd)) { files.splice(i, 1); texts.splice(i, 1); }
  const text = texts.join("\n");
  // Claude Code logs its own system prompt (prompt_snapshot, api-request-shape): not something the session was sent.
  const conversation = text.split("\n").filter(l => !/"type":"(api-request-shape|prompt_snapshot)"/.test(l)).join("\n");
  return { files, text, conversation };
}

/** --renders: the Claude agent's chat after the turn-end item, the whole Paseo window, per viewport and theme. */
export async function shootChat(workspaceId, agentId) {
  const { chromium } = createRequire(join(process.env.PLAYWRIGHT_CORE ?? "", "package.json"))("playwright-core");
  const { launchBrowser } = await import("./harness-browser.mjs");
  const browser = await launchBrowser(chromium, { executablePath: process.env.CHROMIUM, headless: true });
  const serverId = (await readFile(join(home, "server-id"), "utf8")).trim();
  const shots = [];
  await mkdir(rendersDir, { recursive: true });
  // Follow-up's first-run welcome would cover the chat.
  await client.invokePluginRpc(pluginId, "follow.set-onboarding", { action: "skip" }).catch(error => log("onboarding_skip_failed", { message: error.message }));
  const anchor = () => /EDITED|notes\.txt/;
  try {
    for (const [viewport, size] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]]) for (const theme of ["light", "dark"]) {
      // Every shot opens at desktop width (a phone's sidebar is a drawer), then narrows.
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme, deviceScaleFactor: 1, reducedMotion: "reduce", timezoneId: "UTC", locale: "en-US" });
      const page = await context.newPage(); page.setDefaultTimeout(30_000);
      try {
        // The sidebar's workspace row opens its chat (Paseo 0.19's agent and workspace links open the launcher).
        await page.goto(`http://127.0.0.1:${port}/h/${serverId}`);
        await page.getByText("Acme checkout (claude)", { exact: true }).filter({ visible: true }).first().click({ timeout: 30_000 });
        const words = page.getByText(anchor()).filter({ visible: true }).last();
        // The chat opens at its end: wait for the edit turn's words (the reply, else its file), then for it to settle.
        if (!await words.waitFor({ timeout: 20_000 }).then(() => true, () => false)) {
          await page.getByText("Checkout agent (claude)").filter({ visible: true }).first().click({ timeout: 10_000 }).catch(() => {});
          await words.waitFor({ timeout: 30_000 });
        }
        if (viewport === "phone") {
          await page.setViewportSize(size); await page.waitForTimeout(1000);
          await words.waitFor({ timeout: 20_000 });
        }
        // The edit turn's tool group, opened: Claude Code's Stop hook fires between the file write and the bookkeeping
        // calls, so a stop-hook-error notification (Paseo's warning row) sits inside it.
        const group = page.getByText(/^Edited 1 file/).filter({ visible: true }).last();
        await group.click({ timeout: 10_000 }).catch(() => {});
        await page.waitForTimeout(1000);
        const row = page.getByText(/Stop hook error/i).filter({ visible: true }).last();
        const rowShown = await row.count().then(n => n > 0, () => false);
        if (rowShown) await row.scrollIntoViewIfNeeded().catch(() => {});
        else await group.scrollIntoViewIfNeeded().catch(() => {});
        await page.waitForTimeout(2500);
        // No hover card (the host's label) and no focus ring over the chat.
        await page.mouse.move(size.width - 2, size.height - 2); await page.evaluate(() => document.activeElement?.blur?.());
        await page.waitForTimeout(600);
        const text = await page.evaluate(() => document.body.innerText);
        const hits = deniedNames(text, { machine: realMachine });
        if (hits.length) throw new Error(`${viewport}-${theme} shows a real name (${hits.length} hit${hits.length > 1 ? "s" : ""}); renders use fictional names only`);
        const file = join(rendersDir, `${viewport}-${theme}.png`);
        await page.screenshot({ path: file, animations: "disabled", caret: "hide" });
        shots.push({ file, viewport, theme, stopHookErrorRow: rowShown, stopHookErrorInPage: /Stop hook error/i.test(text) });
      } catch (error) {
        await page.screenshot({ path: join(rendersDir, `failed-${viewport}-${theme}.png`) }).catch(() => {});
        shots.push({ viewport, theme, error: error.message.split("\n")[0] });
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
  log("renders", { agentId, shots });
  return shots;
}

/** Keeps the transcripts with the evidence; Claude's are in the harness login's config dir, so they move out of it. */
export async function keepTranscripts(provider, cwd, found) {
  const { files } = found ?? await transcript(provider, cwd);
  await mkdir(join(out, `transcripts-${provider}`), { recursive: true });
  for (const file of files) await copyFile(file, join(out, `transcripts-${provider}`, file.split("/").pop()));
  if (provider === "claude") await rm(claudeProjectDir(claudeDir(), cwd), { recursive: true, force: true });
}

/**
 * Starts the daemon, runs `runProvider` for Claude (unless --codex-only) and Codex (with a harness login), then
 * `finish` (the verdict), and always cleans up and writes the evidence. `followUp: false` runs without the plugin.
 * `env` goes to the daemon and the worker (check-lines points the chat lines at its fakes).
 * `note` is the one line added to Claude's system prompt (check-start-workspace asks for a new agent, so it says another).
 */
export async function runChecks(runProvider, { followUp = true, finish, env = {}, note = "This is an isolated synthetic test. Do only what each message asks; do not inspect unrelated files, modify configuration, or create agents." }) {
  try {
    harnessed = harnessEnv(root, { home: userHome, paseoHome: home, set: { PASEO_DAEMON_URL: url, PATH: [bin, process.env.PATH].join(delimiter), ...env }, real: REAL });
    applyEnv(harnessed);
    if (withCodex) report.codex = codexLogin
      ? { cli: (await exec("codex", ["--version"], { timeout: 30000 }).then(r => r.stdout.trim(), () => null)), login: "harness-only, in place", model: codexModel }
      : { skipped: `no harness login (${harnessCodexLogin}/auth.json missing): run ~/paseo-harness/tools/harness-codex-login.sh once` };
    if (withCodex && !codexLogin) log("codex_skipped", report.codex);
    await writeFile(join(home, "config.json"), JSON.stringify(harnessConfig({ port, mcp: true, real: REAL, providers: codexLogin ? { codex: { env: { CODEX_HOME: harnessCodexLogin } } } : {}, extra: { plugins: followUp ? { [pluginId]: { source: "directory", path: packedDirectory, enabled: true } } : {} } })));
    const tarball = packArg ?? join(root, JSON.parse((await exec("npm", ["pack", "--json", "--pack-destination", root], { cwd: source, timeout: 120000, maxBuffer: 2 ** 22 })).stdout)[0].filename);
    await exec("tar", ["-xzf", tarball, "--strip-components=1", "-C", packedDirectory]);
    await linkRuntimeDeps(packedDirectory);
    report.pack = { file: tarball.split("/").pop(), version: JSON.parse(await readFile(join(packedDirectory, "package.json"), "utf8")).version };
    const logger = pino({ level: "warn" }, pino.destination(join(root, "daemon.log")));
    const settingsFile = join(process.env.CLAUDE_CONFIG_DIR, "settings.json");
    // Follow-up's installed hooks (server/agent-hooks.ts), each run through the shim.
    const shim = hooks => { const shimmed = {}; for (const [event, groups] of Object.entries(hooks ?? {})) shimmed[event] = groups.map(g => ({ ...g, hooks: g.hooks.map(h => { const script = h.command?.match(/node '([^']+agent-hook\.mjs)'/)?.[1]; return script ? { ...h, command: `node '${join(bin, "hook-shim.mjs")}' '${script}'` } : h; }) })); return shimmed; };
    const installedHooks = async () => shim(JSON.parse(await readFile(settingsFile, "utf8")).hooks);
    const providerConfig = harnessDaemonProviders({ builtinProviderIds: BUILTIN_PROVIDER_IDS, real: REAL, settings: { claude: { env: claudeEnv(claudeDir()) }, codex: { env: { CODEX_HOME: harnessCodexLogin } } } });
    const claude = new ClaudeAgentClient({ logger, runtimeSettings: providerConfig.agentProviderSettings.claude, queryFactory(input) {
      const id = input.options.env?.PASEO_AGENT_ID;
      if (id) launches.set(id, [...(launches.get(id) ?? []), { at: Date.now(), env: input.options.env, systemPrompt: input.options.systemPrompt, mcpServers: input.options.mcpServers, resume: input.options.resume ?? null }]);
      return query({ ...input, options: { ...input.options, settingSources: [], strictMcpConfig: true, hooks: undefined, settings: { hooks: hooksNow },
        systemPrompt: promptWithNote(input.options.systemPrompt, note) } });
    } });
    let hooksNow = {};
    daemon = await createPaseoDaemon({ ...providerConfig, listen: `127.0.0.1:${port}`, paseoHome: home, daemonVersion: paseoVersion.replace(/^\D+/, ""), corsAllowedOrigins: [], hostnames: true, mcpEnabled: true, mcpInjectIntoAgents: true, browserToolsEnabled: false, relayEnabled: false, staticDir: root, ...(rendersDir ? { webUi: { enabled: true, distDir: (await load("@getpaseo/server/configuration")).resolveBundledWebUiDistDir() } } : {}), mcpDebug: false, agentStoragePath: join(home, "agents"), agentClients: { claude }, providerCatalogRefreshTimeoutMs: PROVIDER_REFRESH_MS, metadataGeneration: { providers: [] }, pluginsEnabled: true, plugins: followUp ? { [pluginId]: { source: "directory", path: packedDirectory, enabled: true } } : {} }, logger);
    await daemon.start();
    client = new DaemonClient({ url, clientId: "follow-guidance-isolated-test", clientType: "cli", appVersion: paseoVersion, reconnect: { enabled: false } });
    await client.connect(); await client.fetchAgents({ subscribe: {} });
    await client.refreshProvidersSnapshot();
    assertProviderStubsUnused(root);
    if (followUp) { const installed = (await client.listPlugins()).find(p => p.id === pluginId);
    assert.equal(installed?.status, "running", JSON.stringify(installed)); }
    if (followUp) await waitUntil("Follow-up installs its Claude hooks", async () => { try { const h = await installedHooks(); return ["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop"].every(e => JSON.stringify(h[e] ?? "").includes("hook-shim")); } catch { return false; } }, { baseMs: 60_000 });
    hooksNow = followUp ? await installedHooks() : {};
    report.hooks = Object.keys(hooksNow);
    if (codexLogin && followUp) {
      // The Codex agent reads hooks from its CODEX_HOME, the login dir: mirror Follow-up's (shimmed) for this run only.
      const codexHooks = await waitUntil("Follow-up installs its Codex hooks", async () => { try { return JSON.parse(await readFile(join(process.env.CODEX_HOME, "hooks.json"), "utf8")); } catch { return null; } }, { baseMs: 60_000 });
      codexHooksBackup = await readFile(join(harnessCodexLogin, "hooks.json"), "utf8").catch(() => null);
      await writeFile(join(harnessCodexLogin, "hooks.json"), JSON.stringify({ ...codexHooks, hooks: shim(codexHooks.hooks) }, null, 2));
      // The worker's Codex home (where Follow-up installed and asks) and the agent's (the login dir, mirrored above).
      if (codexTrust) for (const home of [process.env.CODEX_HOME, harnessCodexLogin]) report.codexReviewed = [...(report.codexReviewed ?? []), { home: home === harnessCodexLogin ? "login" : "worker", ...await reviewHooks(home) }];
    }
    if (!codexOnly) await runProvider("claude");
    if (codexLogin) await runProvider("codex");
    assertProviderStubsUnused(root);
    finish();
  } catch (error) {
    report.error = error.stack; log("FAIL", { message: error.message, root }); process.exitCode = 1;
  } finally {
    await client?.close().catch(() => {}); await daemon?.stop().catch(error => { report.cleanupError = error.message; });
    // Undo the review: each config.toml back exactly as it was (or gone, if there was none).
    for (const [home, text] of configBackups) { if (text === null) await rm(join(home, "config.toml"), { force: true }).catch(() => {}); else await writeFile(join(home, "config.toml"), text).catch(() => {}); }
    if (codexLogin) {
      if (codexHooksBackup === null) await rm(join(harnessCodexLogin, "hooks.json"), { force: true });
      else if (codexHooksBackup !== undefined) await writeFile(join(harnessCodexLogin, "hooks.json"), codexHooksBackup);
    }
    applyEnv(original);
    await cp(join(root, "daemon.log"), join(out, "daemon.log")).catch(() => {});
    await writeFile(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
    log("evidence", { directory: out });
    if (!report.error && !out.startsWith(root + "/")) await rm(root, { recursive: true, force: true });
    process.exit(process.exitCode ?? 0);
  }
}
