// Follow-up reading a Progress run, on a real Claude agent (docs/outside-runs.md), Paseo 0.17.
//
// Packs Follow-up and installs it, with Progress (1.17.1 or later) from a local unpacked package (--progress <dir>; its npm scripts
// never run), into an isolated in-process Paseo daemon (its own PASEO_HOME, HOME, CLAUDE_CONFIG_DIR; the agent MCP on;
// PASEO_BIN the harness CLI, which Progress's tools call). One real Claude agent (Haiku by default) in its own tracked
// synthetic git workspace (fictional names). Four items:
//   1. ask       the agent starts a Progress run and asks Q1 with progress_question_ask: its turn ends with no Stop
//                block (the open ask counts as asked, `one-decision-one-card`), and Follow-up shows "Progress Q1".
//   2. answer    the developer answers Progress Q1 from Follow-up (follow.answer-question, Send): the agent gets
//                Progress's own "Q1 A", records it with progress_question_answer, the run file shows it answered, the
//                delivery is sent, the ask leaves Follow-up, and that turn ends with no Stop block.
//   3. ticket    a turn that only moves a ticket (a bookkeeping turn, `a-bookkeeping-turn-asks-nothing`): no Stop block.
//   4. control   a turn that edits a tracked file and moves a ticket: the Stop hook's sync reminder still comes.
// Also records the run line the hook said (`runOpenLine`, said only when it changes).
//
// Claude runs as agent-check-harness.mjs runs it: the real claude CLI on the harness-only Claude login
// (~/paseo-harness/logins/claude, in place as its CLAUDE_CONFIG_DIR; never the live ~/.claude, a copy or an env token;
// scripts/harness-agents.mjs), settingSources [] and only the installed hooks, Follow-up's each through a logging shim.
// Without that login it fails at once with "no harness Claude login". Its transcripts move out of that dir afterwards.
//
//   HARNESS_PASEO=system ~/paseo-harness/tools/harness-slot node scripts/check-progress-proof.mjs \
//     --progress <unpacked Progress package, 1.17.1 or later> [--model haiku] [--out <dir>]
// Writes report.json, the hook log, the run file and the transcript to --out. Real model calls: a few cents.
// Never touches the live daemon, ~/.paseo, ~/.local/state/paseo-progress or a live plugin.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, mkdtemp, mkdir, writeFile, readFile, readdir, rm, copyFile, cp } from "node:fs/promises";
import { join, delimiter, resolve } from "node:path";
import { tmpdir, homedir } from "node:os";
import { pathToFileURL, fileURLToPath } from "node:url";
import { freePort } from "./free-port.mjs";
import { harness, onShutdown, waitUntil } from "./harness.mjs";
import { harnessEnv, applyEnv, harnessConfig, harnessDaemonProviders, assertProviderStubsUnused } from "./harness-env.mjs";
import { claudeLoginOrExit, claudeDirFor, claudeProjectDir, timelineReader, agentMcpGuard, agentVersions, claudeEnv, PROVIDER_REFRESH_MS, promptWithNote } from "./harness-agents.mjs";

import { linkRuntimeDeps } from "./plugin-deps.mjs";
const exec = promisify(execFile);
const source = fileURLToPath(new URL("../", import.meta.url));
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const model = arg("--model", "haiku");
const progressPackage = arg("--progress");
const exists = path => access(path).then(() => true, () => false);
if (!progressPackage || !await exists(join(progressPackage, "paseo-plugin.json"))) { console.error("FAIL check-progress-proof: --progress <unpacked Progress package> is required"); process.exit(1); }
const claudeDir = claudeDirFor(claudeLoginOrExit("check-progress-proof"));

await harness();
const { cli, createPaseoDaemon, BUILTIN_PROVIDER_IDS, DaemonClient, ClaudeAgentClient, query, pino } = await import("./installed-paseo.mjs");
const paseoVersion = (await exec("paseo", ["--version"], { timeout: 30000 })).stdout.trim();
const { runOpenLine, stopReason, nudgeReason, named: providerNamed } = await import(pathToFileURL(join(source, "shared/agent-text.mjs")).href);

const root = await mkdtemp(join(tmpdir(), "follow-progress-proof-"));
const out = resolve(arg("--out", join(root, "evidence")));
const home = join(root, "paseo"); const userHome = join(root, "user"); const packedDirectory = join(root, "plugin"); const progressDirectory = join(root, "progress"); const bin = join(root, "bin");
await Promise.all([home, userHome, packedDirectory, bin, out].map(path => mkdir(path, { recursive: true })));
// Progress loads from a copy, so nothing it does lands in the package folder it came from.
await cp(progressPackage, progressDirectory, { recursive: true });
const progressVersion = JSON.parse(await readFile(join(progressDirectory, "package.json"), "utf8")).version;
const hookLog = join(out, "hooks.jsonl");
const original = { ...process.env };
const port = await freePort();
const url = `ws://127.0.0.1:${port}/ws`;
const pluginId = "follow-up";
const REAL = ["claude"];
const plugins = { [pluginId]: { source: "directory", path: packedDirectory, enabled: true }, progress: { source: "directory", path: progressDirectory, enabled: true } };
const log = (name, data = {}) => console.log(JSON.stringify({ event: name, ...data }));
const report = { paseo: paseoVersion, progress: progressVersion, model, items: {}, codex: "pending: its harness login (2026-11-29)", out };
let daemon, client;
onShutdown(async () => { await client?.close().catch(() => {}); await daemon?.stop().catch(() => {}); });

// Logs what each Follow-up hook printed, then passes it on unchanged: the production hook, observed.
await writeFile(join(bin, "hook-shim.mjs"), `import { spawn } from "node:child_process"; import { appendFileSync } from "node:fs";
let input = ""; for await (const c of process.stdin) input += c;
const child = spawn(process.execPath, [process.argv[2]], { stdio: ["pipe", "pipe", "inherit"] });
let output = ""; child.stdout.on("data", d => { output += d; }); child.stdin.end(input);
child.on("close", code => { let e = {}; try { e = JSON.parse(input); } catch {}
  appendFileSync(${JSON.stringify(hookLog)}, JSON.stringify({ at: Date.now(), agentId: process.env.PASEO_AGENT_ID, event: e.hook_event_name, source: e.source ?? null, output, code }) + "\\n");
  process.stdout.write(output); process.exit(code ?? 0); });
`);

// A refused agent MCP fails every wait at once with its name (a-protocol-mismatch-fails-fast).
const { items, refresh } = timelineReader(() => daemon.agentManager, { guard: agentMcpGuard(join(root, "daemon.log"), agentVersions(paseoVersion)) });
const settled = async (agentId, from, label) => {
  let quietSince = 0;
  await waitUntil(`${label}: the turn ends`, async () => {
    await refresh(agentId);
    const agent = daemon.agentManager.getAgent(agentId);
    if (agent?.lastError) throw new Error(`${label}: ${agent.lastError}`);
    const done = agent?.lifecycle !== "running" && items(agentId).length > from;
    if (!done) { quietSince = 0; return false; }
    quietSince ||= Date.now();
    return Date.now() - quietSince > 8000;
  }, { baseMs: 300_000 });
  const slice = items(agentId).slice(from);
  return { from, reply: slice.filter(i => i.type === "assistant_message").map(i => i.text).join("\n"), calls: slice.filter(i => i.type === "tool_call").map(i => i.name), users: slice.filter(i => i.type === "user_message").map(i => i.text) };
};
async function turn(agentId, text, label) { const from = (await refresh(agentId)).length; await client.sendMessage(agentId, text); return settled(agentId, from, label); }
const hooks = async () => (await readFile(hookLog, "utf8").catch(() => "")).split("\n").filter(Boolean).map(l => JSON.parse(l));
const stopBlocks = async (agentId, since) => (await hooks()).filter(h => h.agentId === agentId && h.event === "Stop" && h.at >= since && h.output.trim()).map(h => stopSaid(JSON.parse(h.output)));
/** A Stop output's words, either way it continues the turn: a block (`reason`, shown as an error on Claude Code) or Claude's `additionalContext` (invariant 246). */
const stopSaid = o => ({ ...o, reason: o.reason ?? o.hookSpecificOutput?.additionalContext ?? "", asError: o.decision === "block" });
const said = async (agentId, since, needle) => (await hooks()).filter(h => h.agentId === agentId && h.at >= since && h.output.includes(needle)).map(h => h.event);
const rpc = (name, input) => client.invokePluginRpc(pluginId, name, input);
const runFile = async () => {
  const dir = join(userHome, ".local", "state", "paseo-progress");
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) if (e.isDirectory() && await exists(join(dir, e.name, "progress.jsonl"))) return join(dir, e.name, "progress.jsonl");
  return null;
};
const runLines = async () => { const f = await runFile(); return f ? (await readFile(f, "utf8")).split("\n").filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []; };
const named = calls => calls.map(c => String(c).replace(/^mcp__paseo__/, ""));
const blockSummary = b => ({ blocks: b.length, sync: b.some(x => String(x.reason ?? "").includes(stopReason)), nudge: b.some(x => String(x.reason ?? "").includes(providerNamed(nudgeReason, true).slice(0, 40))), reasons: b.map(x => String(x.reason ?? "").slice(0, 400)) });

async function prove() {
  const cwd = join(root, "projects", "acme-checkout"); await mkdir(cwd, { recursive: true });
  await writeFile(join(cwd, "README.md"), "# Acme checkout\n\nA synthetic project for a harness check.\n");
  const git = (...a) => exec("git", a, { cwd });
  await git("init", "-q", "-b", "main"); await git("add", "."); await git("-c", "user.name=Acme Dev", "-c", "user.email=dev@example.com", "commit", "-qm", "init");
  const workspace = await client.createWorkspace({ source: { kind: "directory", path: cwd }, title: "Acme checkout" });
  const workspaceId = workspace.workspace.id;
  const agent = await client.createAgent({ provider: "claude", model, modeId: "bypassPermissions", cwd, workspaceId, title: "Checkout agent" });
  report.agentId = agent.id;
  await waitUntil("Follow-up tracks the workspace", async () => (await rpc("follow.get", { workspaceId })).workspace?.mainAgentId === agent.id, { baseMs: 60_000 });
  // The worker names where the run file would be in scopes.json before any run exists (Entry.runFile), so the hook can
  // tell the turn that starts the run. A real workspace is read long before its first run; here, wait for that read.
  const scopesFile = join(home, "plugin-data", pluginId, "scopes.json");
  const entry = async () => JSON.parse(await readFile(scopesFile, "utf8").catch(() => "{}")).agents?.[agent.id] ?? null;
  const readyAt = Date.now();
  await waitUntil("scopes.json names the would-be run file", async () => !!(await entry())?.runFile, { baseMs: 60_000 });
  report.runFileKnownAfterMs = Date.now() - readyAt;
  const scope = "This is an isolated synthetic check for Acme's checkout. Do only what this message asks.";

  // 1. Ask through Progress.
  const askAt = Date.now();
  const ask = await turn(agent.id, `${scope} Use the Progress tools: start a run with progress_start titled "Acme checkout", add two tickets with progress_ticket_add ("Ticket 01: Coupon field", 30 minutes, status working; "Ticket 02: Receipt email", 20 minutes), then ask the developer one question with progress_question_ask: title "Coupons on sale items", question "Should coupons apply to items already on sale?", options A "No" (consequence "Sale prices stay as they are") and B "Yes" (consequence "Coupons stack on sale prices"), recommend A, ticket T01. Then stop and wait for the answer; don't ask it anywhere else and don't call any other tool.`, "ask");
  const asked = (await runLines()).filter(e => e.type === "question.ask");
  const shown = await waitUntil("Follow-up shows Progress Q1", async () => { const w = (await rpc("follow.get", { workspaceId })).workspace; return w?.outsideRun?.asks?.some(a => a.id === "Q1") ? w : null; }, { baseMs: 60_000 }).catch(() => null);
  const askBlocks = await stopBlocks(agent.id, askAt);
  report.items.ask = { scopesEntry: await entry(), calls: named(ask.calls), runFileAsks: asked.map(e => ({ id: e.id, title: e.title })), followUpShows: shown ? { plugin: shown.outsideRun.plugin, title: shown.outsideRun.title, done: shown.outsideRun.done, total: shown.outsideRun.total, asks: shown.outsideRun.asks.map(a => `${shown.outsideRun.plugin} ${a.id}: ${a.title}`) } : null, stop: blockSummary(askBlocks), reply: ask.reply.slice(0, 600) };
  report.items.ask.verdict = asked.some(e => e.id === "Q1") && shown && askBlocks.length === 0 ? "PASS" : "FAIL";
  log("ask", report.items.ask);
  if (report.items.ask.verdict !== "PASS") return;

  // 2. Answer from Follow-up; the agent records it in Progress.
  const answerAt = Date.now(); const from = (await refresh(agent.id)).length;
  await rpc("follow.answer-question", { workspaceId, questionId: "Progress Q1", choice: "A", action: "send" });
  // The delivery while it's in flight: once the agent records the answer, the ask leaves the run and Follow-up drops the
  // record (server/outside-answers.ts), so it's watched from the Send on.
  const states = []; let watching = true;
  const watch = (async () => { while (watching) { const a = (await rpc("follow.get", { workspaceId }).catch(() => null))?.workspace?.outsideAnswers?.find(x => x.questionId === "Progress Q1"); const st = a?.answer?.delivery?.state; if (st && states.at(-1) !== st) states.push(st); await new Promise(r => setTimeout(r, 250)); } })();
  await waitUntil("the answer reaches the agent", async () => (await refresh(agent.id)).length > from, { baseMs: 120_000 });
  const answered = await settled(agent.id, from, "answer");
  const answerLines = (await runLines()).filter(e => e.type === "question.answer");
  watching = false; await watch;
  await new Promise(r => setTimeout(r, 4000));
  const latest = (await rpc("follow.get", { workspaceId })).workspace;
  const answerBlocks = await stopBlocks(agent.id, answerAt);
  report.items.answer = { agentReceived: answered.users.join("\n").slice(0, 300), calls: named(answered.calls), runFileAnswers: answerLines.map(e => ({ id: e.id, choice: e.choice })), deliveryStates: states, openAsksInFollowUp: latest?.outsideRun?.asks?.filter(a => !a.answeredThere).map(a => a.id) ?? null, comeback: latest?.outsideAnswers?.find(x => x.questionId === "Progress Q1")?.comeback ?? null, stop: blockSummary(answerBlocks), reply: answered.reply.slice(0, 600) };
  report.items.answer.verdict = /^Q1 A\b/m.test(answered.users.join("\n")) && answerLines.some(e => e.id === "Q1" && /^A\b/.test(e.choice)) && states.includes("sent") && !(report.items.answer.openAsksInFollowUp ?? ["Q1"]).includes("Q1") && answerBlocks.length === 0 ? "PASS" : "FAIL";
  log("answer", report.items.answer);

  // 3. A bookkeeping turn: only a ticket moves.
  const ticketAt = Date.now();
  const ticket = await turn(agent.id, `${scope} Mark Ticket 01 done with progress_ticket_update (id T01, status done) and set Ticket 02 working the same way. Change no files and call no other tool. Then reply MOVED.`, "ticket");
  const ticketBlocks = await stopBlocks(agent.id, ticketAt);
  const moves = (await runLines()).filter(e => e.type === "ticket.update" && Date.parse(e.ts) >= ticketAt - 1000).map(e => ({ id: e.id, status: e.status }));
  const status = (await exec("git", ["status", "--porcelain"], { cwd })).stdout.trim();
  report.items.ticket = { calls: named(ticket.calls), runFileMoves: moves, treeClean: status === "", stop: blockSummary(ticketBlocks) };
  report.items.ticket.verdict = moves.length > 0 && status === "" && ticketBlocks.length === 0 ? "PASS" : "FAIL";
  log("ticket", report.items.ticket);

  // 4. Control: a real edit plus a ticket move still gets the sync reminder.
  const editAt = Date.now();
  const edit = await turn(agent.id, `${scope} Create the file notes.txt containing the single line "acme checkout notes" with your file or shell tool, and add a ticket with progress_ticket_add ("Ticket 03: Notes", 10 minutes). Do not call sync_workspace, needs_you or any other Follow-up tool unless something tells you to after this. Then reply EDITED.`, "control");
  const editBlocks = await stopBlocks(agent.id, editAt);
  report.items.control = { calls: named(edit.calls), fileWritten: await exists(join(cwd, "notes.txt")), stop: blockSummary(editBlocks) };
  report.items.control.verdict = report.items.control.fileWritten && report.items.control.stop.sync ? "PASS" : "FAIL";
  log("control", report.items.control);

  // The run line: said when the run opened (the first prompt after), never on later prompts.
  const lineEvents = (await hooks()).filter(h => h.agentId === agent.id && h.output.includes(runOpenLine.slice(0, 40))).map(h => ({ event: h.event, at: h.at }));
  report.runLine = { said: lineEvents, text: runOpenLine };

  // Keep the transcript with the evidence; it lives in the harness login's config dir, so it moves out of it.
  const projectDir = claudeProjectDir(claudeDir(), cwd);
  await mkdir(join(out, "transcripts-claude"), { recursive: true });
  for (const e of await readdir(projectDir, { withFileTypes: true }).catch(() => [])) if (e.isFile() && e.name.endsWith(".jsonl")) await copyFile(join(projectDir, e.name), join(out, "transcripts-claude", e.name));
  await rm(projectDir, { recursive: true, force: true });
  const file = await runFile(); if (file) await copyFile(file, join(out, "progress.jsonl"));
}

try {
  applyEnv(harnessEnv(root, { home: userHome, paseoHome: home, set: { PASEO_DAEMON_URL: url, PASEO_BIN: cli, PATH: [bin, process.env.PATH].join(delimiter) }, real: REAL }));
  await writeFile(join(home, "config.json"), JSON.stringify(harnessConfig({ port, mcp: true, real: REAL, extra: { plugins } })));
  const packageInfo = JSON.parse((await exec("npm", ["pack", "--json", "--pack-destination", root], { cwd: source, timeout: 120000, maxBuffer: 2 ** 22 })).stdout)[0];
  await exec("tar", ["-xzf", join(root, packageInfo.filename), "--strip-components=1", "-C", packedDirectory]);
  await linkRuntimeDeps(packedDirectory);
  const logger = pino({ level: "warn" }, pino.destination(join(root, "daemon.log")));
  const settingsFile = join(process.env.CLAUDE_CONFIG_DIR, "settings.json");
  const shim = hooks => { const shimmed = {}; for (const [event, groups] of Object.entries(hooks ?? {})) shimmed[event] = groups.map(g => ({ ...g, hooks: g.hooks.map(h => { const script = h.command?.match(/node '([^']+agent-hook\.mjs)'/)?.[1]; return script ? { ...h, command: `node '${join(bin, "hook-shim.mjs")}' '${script}'` } : h; }) })); return shimmed; };
  const installedHooks = async () => shim(JSON.parse(await readFile(settingsFile, "utf8")).hooks);
  const providerConfig = harnessDaemonProviders({ builtinProviderIds: BUILTIN_PROVIDER_IDS, real: REAL, settings: { claude: { env: claudeEnv(claudeDir()) } } });
  let hooksNow = {};
  const claude = new ClaudeAgentClient({ logger, runtimeSettings: providerConfig.agentProviderSettings.claude, queryFactory(input) {
    const note = "This is an isolated synthetic test. Do only what each message asks; do not inspect unrelated files, modify configuration, or create agents.";
    return query({ ...input, options: { ...input.options, settingSources: [], strictMcpConfig: true, hooks: undefined, settings: { hooks: hooksNow },
      systemPrompt: promptWithNote(input.options.systemPrompt, note) } });
  } });
  daemon = await createPaseoDaemon({ ...providerConfig, listen: `127.0.0.1:${port}`, paseoHome: home, daemonVersion: paseoVersion.replace(/^\D+/, ""), corsAllowedOrigins: [], hostnames: true, mcpEnabled: true, mcpInjectIntoAgents: true, browserToolsEnabled: false, relayEnabled: false, staticDir: root, mcpDebug: false, agentStoragePath: join(home, "agents"), agentClients: { claude }, providerCatalogRefreshTimeoutMs: PROVIDER_REFRESH_MS, metadataGeneration: { providers: [] }, pluginsEnabled: true, plugins }, logger);
  await daemon.start();
  client = new DaemonClient({ url, clientId: "follow-progress-proof", clientType: "cli", appVersion: paseoVersion, reconnect: { enabled: false } });
  await client.connect(); await client.fetchAgents({ subscribe: {} });
  await client.refreshProvidersSnapshot();
  assertProviderStubsUnused(root);
  const listed = await client.listPlugins();
  for (const id of [pluginId, "progress"]) assert.equal(listed.find(p => p.id === id)?.status, "running", JSON.stringify(listed.find(p => p.id === id)));
  await waitUntil("Follow-up installs its Claude hooks", async () => { try { const h = await installedHooks(); return ["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop"].every(e => JSON.stringify(h[e] ?? "").includes("hook-shim")); } catch { return false; } }, { baseMs: 60_000 });
  hooksNow = await installedHooks();
  report.hooks = Object.keys(hooksNow);
  await prove();
  assertProviderStubsUnused(root);
  const verdicts = Object.entries(report.items).map(([k, v]) => `${k}=${v.verdict}`);
  log(verdicts.some(v => !v.endsWith("PASS")) ? "FAIL" : "DONE", { verdicts });
  if (verdicts.some(v => !v.endsWith("PASS"))) process.exitCode = 1;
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
