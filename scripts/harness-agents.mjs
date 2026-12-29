import { existsSync, lstatSync, realpathSync, openSync, readSync, fstatSync, closeSync, mkdirSync, readdirSync, copyFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { homedir } from "node:os";

/**
 * Shared pieces of the opt-in real-agent checks (measure-tokens, check-progress-proof, check-tool-text,
 * check-wait, check-wait-for-checks): the harness-only logins their agents run on, and reading an agent's timeline.
 *
 * Logins (`harness-never-uses-a-live-login`). 2026-12-05: these checks gave the real claude CLI the developer's live
 * config dir (CLAUDE_CONFIG_DIR unset under harness-slot, so ~/.claude) for its credentials, so every run wrote its
 * transcripts into the live ~/.claude/projects. A copy of the login, or its token in env, is no better: two config
 * dirs sharing one login race on its single-use refresh token (a live session was signed out that way, 2026-11-17).
 * Each provider runs on a login only harness runs use, made once by ~/paseo-harness/tools/harness-<provider>-login.sh
 * and used in place: ~/paseo-harness/logins/claude as the Claude agent's CLAUDE_CONFIG_DIR, ~/paseo-harness/logins/codex
 * as the Codex agent's CODEX_HOME. Without it a check fails fast with NoHarnessLogin's message, never falls back.
 * HARNESS_CLAUDE_LOGIN / HARNESS_CODEX_LOGIN move them. tests/harness-agents.test.ts fails when a check reads a live one.
 *
 * Claude's is a one-year token (`claude setup-token`) in the login dir's CLAUDE_TOKEN_FILE (`a-harness-login-lasts`).
 * 2026-12-16..24: the saved login there died four times, each time first seen as "access token has been revoked" by the
 * pinned older CLI, though its sign-in was good for weeks. The token has nothing to renew, so no run can use it up.
 * Only harnessEnv's `claude` (writeClaudeWithToken) reads it, as that process starts: it is in no config, log or report.
 */
export const LOGIN_SCRIPT = { claude: "~/paseo-harness/tools/harness-claude-login.sh", codex: "~/paseo-harness/tools/harness-codex-login.sh" };
const LOGIN_FILE = { claude: ".credentials.json", codex: "auth.json" };
const LOGIN_ENV = { claude: "HARNESS_CLAUDE_LOGIN", codex: "HARNESS_CODEX_LOGIN" };

/** The one-year token, beside the saved login it replaces. Made by LOGIN_SCRIPT.claude. */
export const CLAUDE_TOKEN_FILE = "setup-token";
const HOME = homedir(); // as the script starts: a check's applyEnv moves HOME into its temp root later
const claudeLoginDir = env => resolve(env.HARNESS_CLAUDE_LOGIN ?? join(HOME, "paseo-harness", "logins", "claude"));

/** A token file must be this login's own: a link could be a live one, and nobody else may read it. Never opens it. */
function assertOwnTokenFile(file) {
  const s = lstatSync(file);
  if (!s.isFile() || s.nlink !== 1) throw new Error(`${file} is a link or not a plain file; a harness never shares a login (${LOGIN_SCRIPT.claude} makes its own)`);
  if (s.mode & 0o077) throw new Error(`${file} can be read by others; make it mode 600`);
}

/**
 * Writes `<bin>/claude` for a run that keeps the real CLI: it starts `real`, and only an agent on the harness login's
 * config dir gets that login's token, read from its file at that moment.
 */
export function writeClaudeWithToken(bin, real, { env = process.env } = {}) {
  const q = v => `'${String(v).replace(/'/g, "'\\''")}'`;
  let dir = claudeLoginDir(env); try { dir = realpathSync(dir); } catch { /* none yet: the plain CLI */ }
  writeFileSync(join(bin, "claude"), `#!/bin/sh
dir=${q(dir)}
if [ "$CLAUDE_CONFIG_DIR" = "$dir" ] && [ -f "$dir/${CLAUDE_TOKEN_FILE}" ]; then
  CLAUDE_CODE_OAUTH_TOKEN=$(cat "$dir/${CLAUDE_TOKEN_FILE}") || exit 1
  export CLAUDE_CODE_OAUTH_TOKEN
fi
exec ${q(real)} "$@"
`, { mode: 0o700 });
}

export class NoHarnessLogin extends Error {
  constructor(provider, dir) {
    super(`no harness ${provider === "claude" ? "Claude" : "Codex"} login: ${join(dir, LOGIN_FILE[provider])} is missing. Run ${LOGIN_SCRIPT[provider]} once (a login only harness runs use; the live one is never used)`);
    this.name = "NoHarnessLogin";
    this.provider = provider;
  }
}

/** The live logins a harness must never point an agent at (by real path). */
export function liveLoginDirs({ env = process.env, home = homedir() } = {}) {
  return [join(home, ".claude"), join(home, ".codex"), env.CLAUDE_CONFIG_DIR, env.CLAUDE_SECURESTORAGE_CONFIG_DIR, env.CODEX_HOME].filter(Boolean).map(d => { try { return realpathSync(d); } catch { return resolve(d); } });
}

/** The harness-only login dir for `provider`, or a NoHarnessLogin error. Never a live login dir. */
export function harnessLogin(provider, { env = process.env, home = homedir(), required = true } = {}) {
  const dir = resolve(env[LOGIN_ENV[provider]] ?? join(home, "paseo-harness", "logins", provider));
  const token = provider === "claude" ? join(dir, CLAUDE_TOKEN_FILE) : null, hasToken = !!token && existsSync(token);
  if (!hasToken && !existsSync(join(dir, LOGIN_FILE[provider]))) { if (required) throw new NoHarnessLogin(provider, dir); return null; }
  const real = realpathSync(dir);
  if (liveLoginDirs({ env, home }).includes(real)) throw new Error(`${LOGIN_ENV[provider]}=${dir} is a live login; a harness uses its own (${LOGIN_SCRIPT[provider]})`);
  if (hasToken) assertOwnTokenFile(token);
  return real;
}

/** The project dir Claude keeps a cwd's transcripts in, under a config dir. */
export const claudeProjectDir = (configDir, cwd) => join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));

/**
 * A failed real-agent check keeps what explains it (`a-failed-agent-check-explains-itself`): each Claude transcript of
 * the check's cwd (they live in the harness login's config dir, outside the evidence directory) and the tools each agent
 * was given, under <root>/evidence. 2026-12-16: check-wait's adoption case failed with "its tool calls: []" on every
 * local run, and the reason ("OAuth access token has been revoked") was only in a transcript the evidence didn't keep.
 * Returns the evidence directory.
 */
export function keepAgentEvidence(root, { configDir, cwd, tools = {} }) {
  const into = join(root, "evidence");
  mkdirSync(join(into, "transcripts"), { recursive: true });
  const from = configDir && cwd ? claudeProjectDir(configDir, cwd) : null;
  if (from && existsSync(from)) for (const name of readdirSync(from)) if (name.endsWith(".jsonl")) copyFileSync(join(from, name), join(into, "transcripts", name));
  writeFileSync(join(into, "tools.json"), JSON.stringify(tools, null, 2) + "\n");
  return into;
}
/**
 * The agent's own reply that says its provider refused the login (`a-dead-harness-login-is-named`), as an error that
 * names the fix, or null. Claude answers such a turn with a plain message ("Failed to authenticate. API Error: 401 OAuth
 * access token has been revoked.") and no tool calls, which a check otherwise reports as the agent ignoring its tools.
 */
export const AGENT_AUTH_FAILURE = /Failed to authenticate|OAuth (?:access )?token (?:has been revoked|has expired|is invalid)|API Error: 401\b|Invalid API key|Please run \/login/i;
export function agentAuthFailure(text, provider = "claude") {
  const line = String(text ?? "").split("\n").find(l => AGENT_AUTH_FAILURE.test(l));
  return line ? new Error(`the harness ${provider} login was refused (${line.trim().slice(0, 160)}): sign it in again with ${LOGIN_SCRIPT[provider] ?? "its login script"}`) : null;
}

/** Every item of an agent's chat, oldest first. Paseo 0.23 has no getTimeline: its walkTimelineBack gives rows, the newest first. */
async function readTimeline(manager, agentId) {
  if (typeof manager.getTimeline === "function") return (await manager.getTimeline(agentId)) ?? [];
  if (typeof manager.walkTimelineBack !== "function") throw new Error("this Paseo's AgentManager has neither getTimeline nor walkTimelineBack: teach scripts/harness-agents.mjs how it reads a chat");
  const items = [];
  for await (const row of manager.walkTimelineBack(agentId, { batchSize: 200 })) items.push(row.item);
  return items.reverse();
}
/**
 * An agent timeline that reads on any Paseo (`timeline-reads-await`). Paseo 0.19 made AgentManager.getTimeline async:
 * synchronous readers got a Promise, `.slice`/`.some` threw inside every wait, and each check timed out though the
 * agent had finished in seconds (check-agent-guidance, #495; then check-progress-proof, check-tool-text, check-wait and
 * check-wait-for-checks, 2026-12-05). `refresh(id)` awaits either kind and keeps the read; `items(id)` is the last
 * read, for synchronous code after a refresh. `guard` runs first on every refresh (agentMcpGuard), so a check's waits
 * fail with its error. tests/harness-agents.test.ts fails when a script calls getTimeline itself.
 */
export function timelineReader(agentManager, { guard = () => {} } = {}) {
  const last = new Map();
  const items = agentId => last.get(agentId) ?? [];
  const refresh = async agentId => { guard(); last.set(agentId, await readTimeline(agentManager(), agentId)); return items(agentId); };
  return { items, refresh };
}

/**
 * Runs a plugin tool for an agent on any Paseo (`plugin-tool-calls-fit-the-host`). Paseo 0.19 changed
 * AgentManager.executePluginTool(tool, agentId, input, signal) to one object { pluginId, toolName, agentId, input,
 * signal }; the old call passed the tool as that object, so check-wait-for-checks failed "Agent is not live: undefined"
 * (2026-12-05). tests/harness-agents.test.ts fails when a script calls executePluginTool itself.
 */
export function runPluginTool(agentManager, tool, agentId, input, signal = new AbortController().signal) {
  return agentManager.executePluginTool.length >= 2
    ? agentManager.executePluginTool(tool, agentId, input, signal)
    : agentManager.executePluginTool({ pluginId: tool.pluginId, toolName: tool.name, agentId, input, signal });
}

/**
 * The Claude config dir a check's real Claude agents run on, or exits with `FAIL <check>: no harness Claude login…`.
 * An ANTHROPIC_API_KEY (CI's secret, never a live login) needs no login dir: then this returns null and the agents use
 * the harness home's own CLAUDE_CONFIG_DIR (claudeDir).
 */
export function claudeLoginOrExit(check, { env = process.env, onMissing = message => { console.error(`FAIL ${check}: ${message}`); process.exit(1); } } = {}) {
  try { return harnessLogin("claude", { env }); }
  catch (error) { if (error instanceof NoHarnessLogin && env.ANTHROPIC_API_KEY) return null; return onMissing(error.message); }
}
/**
 * The Claude agent's env for a config dir: claude reads and writes its login in $CLAUDE_SECURESTORAGE_CONFIG_DIR when
 * that is set, else $CLAUDE_CONFIG_DIR, so both point at the harness dir. 2026-12-05: the harness login (and its status
 * check) run from a seat shell used the seat's secure-storage dir, and the harness dir got no login.
 */
export const claudeEnv = dir => ({ CLAUDE_CONFIG_DIR: dir, CLAUDE_SECURESTORAGE_CONFIG_DIR: dir });
/** Where the Claude agents keep their config and transcripts: the harness login, else the harness home's own dir. */
export const claudeDirFor = login => () => login ?? process.env.CLAUDE_CONFIG_DIR;

/**
 * The daemon's provider-refresh budget for a real-agent check (`a-real-cli-gets-time-to-start`). Paseo asks the real
 * claude CLI for its models by starting it (supportedModels): 0.4-0.7 s warm, but 2026-12-05 check-wait's first run on
 * the new harness login, with both harness slots busy, took over its 2 s and failed "Timed out refreshing Claude after
 * 2000ms; pending: models" before any agent ran. Stub runs answer at once, so a long budget costs them nothing.
 */
export const PROVIDER_REFRESH_MS = 30_000;

/**
 * A real agent's system prompt in a check: what Paseo opens it with, plus the check's own note at the end. Follow-up's
 * session text travels in that prompt (server/session-prompt.ts) and its hook then leaves it out, so a check that
 * writes a prompt of its own drives an agent that was never told how to use Follow-up.
 */
export function promptWithNote(systemPrompt, note) {
  const preset = systemPrompt && typeof systemPrompt === "object" ? systemPrompt : { type: "preset", preset: "claude_code", ...(typeof systemPrompt === "string" && systemPrompt ? { append: systemPrompt } : {}) };
  return { ...preset, append: [preset.append, note].filter(Boolean).join("\n\n") };
}

/**
 * The agent's Paseo MCP refused, named (`a-protocol-mismatch-fails-fast`). 2026-11-27 (#358's Wait run): the pinned
 * claude CLI (2.1.300) asked the harness Paseo (0.15.4) for MCP protocol 2026-07-28, the daemon logged "Agent MCP
 * transport error" (the MCP SDK's "Bad Request: Unsupported protocol version: 2026-07-28 (supported versions:
 * 2025-11-25, …)": its Streamable HTTP transport answers 400 to a request whose MCP-Protocol-Version header it doesn't
 * list), the agent got no
 * Paseo tools, and check-wait waited out its 180 s at "adoption wait starts" with nothing saying why (likely the older
 * "check-wait flaky" too). No CLI pair is both CI's pin and speaks 0.15's protocol, so the check names it at once.
 */
export const MCP_MISMATCH = /Unsupported protocol version:? ([^\s"\\,)]+) \((?:daemon supports through|supported versions:) ([^\s"\\,)]+)/;
export class AgentMcpMismatch extends Error {
  constructor(asked, supported, { claude = null, paseo = null } = {}) {
    super(`agent MCP protocol mismatch: ${claude ? `claude ${claude}` : "the agent CLI"} asks for MCP ${asked}, ${paseo ? `Paseo ${paseo}` : "the harness daemon"} supports through ${supported}, so the agent gets no Paseo tools. Pin an agent CLI that speaks ${supported} or run on a Paseo that supports ${asked} (HARNESS_PASEO)`);
    this.name = "AgentMcpMismatch";
    Object.assign(this, { asked, supported });
  }
}
/** The mismatch in a daemon log's text, or null. */
export function agentMcpMismatch(text, versions = {}) {
  const m = MCP_MISMATCH.exec(text);
  return m ? new AgentMcpMismatch(m[1], m[2], versions) : null;
}
/** A guard for timelineReader: reads what the daemon log gained since the last call and throws AgentMcpMismatch. */
export function agentMcpGuard(logFile, versions = {}) {
  let offset = 0, tail = "";
  return () => {
    let fd; try { fd = openSync(logFile, "r"); } catch { return; }
    try {
      const size = fstatSync(fd).size;
      if (size < offset) offset = 0;
      if (size === offset) return;
      const buffer = Buffer.alloc(Math.min(size - offset, 4 << 20));
      const read = readSync(fd, buffer, 0, buffer.length, offset); offset += read;
      const text = tail + buffer.subarray(0, read).toString("utf8");
      tail = text.slice(-400);
      const error = agentMcpMismatch(text, typeof versions === "function" ? versions() : versions);
      if (error) throw error;
    } finally { closeSync(fd); }
  };
}
/** The versions an AgentMcpMismatch names: the claude CLI on PATH (read once) and the Paseo CLI's. */
export function agentVersions(paseo = null) {
  let claude;
  return () => {
    if (claude === undefined) { try { claude = execFileSync("claude", ["--version"], { encoding: "utf8", timeout: 15000 }).match(/\d+\.\d+\.\d+/)?.[0] ?? null; } catch { claude = null; } }
    return { claude, paseo: typeof paseo === "function" ? paseo() : paseo };
  };
}
