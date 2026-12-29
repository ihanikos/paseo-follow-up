import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, appendFileSync, symlinkSync, chmodSync, linkSync, readdirSync, readFileSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { rmSync, fileTempDir } from "./support/store-temp-dir";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const agents = await import(resolve("scripts/harness-agents.mjs"));
const { harnessLogin, NoHarnessLogin, claudeLoginOrExit, timelineReader, agentMcpMismatch, agentMcpGuard, AgentMcpMismatch, promptWithNote } = agents;

const scratch = (t: { after: (fn: () => void) => void }) => { const dir = fileTempDir("harness-agents-"); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };

// harness-never-uses-a-live-login (2026-12-05): the real-agent checks ran Claude on the live ~/.claude, so its
// projects/ got every run's transcripts. A copy or an env token is no better (refresh-token race, 2026-11-17).
test("harness-never-uses-a-live-login: a missing harness login fails with its name and the script that makes it", t => {
  const home = scratch(t);
  assert.throws(() => harnessLogin("claude", { env: {}, home }), (e: Error) => e instanceof NoHarnessLogin && /no harness Claude login/.test(e.message) && /harness-claude-login\.sh/.test(e.message));
  assert.throws(() => harnessLogin("codex", { env: {}, home }), (e: Error) => e instanceof NoHarnessLogin && /harness-codex-login\.sh/.test(e.message));
  assert.equal(harnessLogin("claude", { env: {}, home, required: false }), null);
});

test("harness-never-uses-a-live-login: the harness login is used in place, a live dir is refused", t => {
  const home = scratch(t);
  const login = join(home, "paseo-harness", "logins", "claude"); mkdirSync(login, { recursive: true });
  writeFileSync(join(login, ".credentials.json"), "{}");
  assert.ok(harnessLogin("claude", { env: {}, home }).endsWith(join("logins", "claude")));
  mkdirSync(join(home, ".claude")); writeFileSync(join(home, ".claude", ".credentials.json"), "{}");
  assert.throws(() => harnessLogin("claude", { env: { HARNESS_CLAUDE_LOGIN: join(home, ".claude") }, home }), /is a live login/);
  symlinkSync(join(home, ".claude"), join(home, "alias"));
  assert.throws(() => harnessLogin("claude", { env: { HARNESS_CLAUDE_LOGIN: join(home, "alias") }, home }), /is a live login/, "a link to the live dir is the live dir");
  const live = join(home, "seat"); mkdirSync(live); writeFileSync(join(live, ".credentials.json"), "{}");
  assert.throws(() => harnessLogin("claude", { env: { HARNESS_CLAUDE_LOGIN: live, CLAUDE_CONFIG_DIR: live }, home }), /is a live login/, "the session's CLAUDE_CONFIG_DIR is live too");
});

test("harness-never-uses-a-live-login: an API key (CI's secret) needs no login dir; without either the check fails", () => {
  const env = { HOME: "/nonexistent", HARNESS_CLAUDE_LOGIN: "/nonexistent/login" };
  assert.equal(claudeLoginOrExit("check-x", { env: { ...env, ANTHROPIC_API_KEY: "test-key" } }), null);
  let said = "";
  claudeLoginOrExit("check-x", { env, onMissing: (m: string) => { said = m; return null; } });
  assert.match(said, /no harness Claude login/);
});

// a-harness-login-lasts (2026-12-24): the saved harness login died four times in nine days, each time first seen by the
// pinned older CLI. A one-year token in a file beside it has nothing to renew.
const INVENTED = `sk-ant-oat01-${"invented".repeat(8)}`;
const tokenLogin = (home: string) => { const login = join(home, "paseo-harness", "logins", "claude"); mkdirSync(login, { recursive: true }); const file = join(login, "setup-token"); writeFileSync(file, INVENTED, { mode: 0o600 }); return { login, file }; };

test("a-harness-login-lasts: the one-year token alone is a login; a link or a file others can read is refused", t => {
  const home = scratch(t), { login, file } = tokenLogin(home);
  assert.ok(harnessLogin("claude", { env: {}, home }).endsWith(join("logins", "claude")), "no saved login needed beside it");
  chmodSync(file, 0o640);
  assert.throws(() => harnessLogin("claude", { env: {}, home }), /can be read by others/);
  chmodSync(file, 0o600); linkSync(file, join(home, "second-name"));
  assert.throws(() => harnessLogin("claude", { env: {}, home }), /is a link/);
  rmSync(file, { force: true }); symlinkSync(join(home, "second-name"), file);
  assert.throws(() => harnessLogin("claude", { env: {}, home }), (e: Error) => /is a link/.test(e.message) && !e.message.includes(INVENTED));
  assert.throws(() => harnessLogin("claude", { env: { HARNESS_CLAUDE_LOGIN: login, CLAUDE_CONFIG_DIR: login }, home }), /is a live login/, "a live dir stays refused, token or not");
});

test("a-harness-login-lasts: only an agent on the harness login gets the token, as it starts; it is in no env or file of the run", async t => {
  const { harnessEnv } = await import(resolve("scripts/harness-env.mjs"));
  const home = scratch(t), { login } = tokenLogin(home), root = join(home, "run"), host = join(home, "host-bin");
  mkdirSync(root); mkdirSync(host);
  writeFileSync(join(host, "claude"), `#!/bin/sh\necho "$1|$CLAUDE_CODE_OAUTH_TOKEN"\n`, { mode: 0o700 });
  // The caller's own Claude tokens (a live login's) never pass through.
  const base = { PATH: `${host}:/usr/bin:/bin`, HOME: home, HARNESS_CLAUDE_LOGIN: login, CLAUDE_CODE_OAUTH_TOKEN: "live-token", CLAUDE_CODE_OAUTH_REFRESH_TOKEN: "live-token", ANTHROPIC_AUTH_TOKEN: "live-token" };
  const env = harnessEnv(root, { base, real: ["claude"] });
  assert.doesNotMatch(JSON.stringify(env), /live-token|sk-ant/);
  const claude = (dir: string) => execFileSync("claude", ["it's one word"], { env: { ...env, CLAUDE_CONFIG_DIR: dir }, encoding: "utf8" }).trim();
  assert.equal(claude(login), `it's one word|${INVENTED}`);
  assert.equal(claude(env.CLAUDE_CONFIG_DIR), "it's one word|", "the harness home's own config dir gets none");
  rmSync(join(login, "setup-token"), { force: true });
  assert.equal(claude(login), "it's one word|", "without the file it is the plain CLI");
  writeFileSync(join(login, "setup-token"), INVENTED, { mode: 0o600 });
  const again = harnessEnv(root, { base: env, real: ["claude"] });
  assert.equal(execFileSync("claude", ["x"], { env: { ...again, CLAUDE_CONFIG_DIR: login }, encoding: "utf8" }).trim(), `x|${INVENTED}`, "built again from its own env, it still starts the real CLI, not itself");
  for (const name of readdirSync(root, { recursive: true }) as string[]) if (statSync(join(root, name)).isFile()) assert.doesNotMatch(readFileSync(join(root, name), "utf8"), /sk-ant/, name);
  assert.match(execFileSync("sh", ["-c", "claude 2>&1 || true"], { env: harnessEnv(root, { base }), encoding: "utf8" }), /claude is stubbed/, "a run without the real CLI keeps the stub");
});

// Every real-agent check: no live config dir, no live login file read or copied, transcripts from the harness dir.
test("harness-never-uses-a-live-login: no check script reads the live Claude or Codex dir", async () => {
  const offenders: string[] = [];
  for (const name of (await readdir("scripts")).filter(n => n.endsWith(".mjs") && n !== "harness-agents.mjs")) {
    const text = await readFile(join("scripts", name), "utf8");
    if (/homedir\(\),\s*["']\.(claude|codex)["']/.test(text)) offenders.push(`${name}: joins homedir() with .claude/.codex`);
    if (/process\.env\.(CLAUDE_CONFIG_DIR|CODEX_HOME)\s*\?\?/.test(text)) offenders.push(`${name}: falls back on the session's config dir`);
    if (/\bliveClaude\b|\bliveCodex\b/.test(text)) offenders.push(`${name}: a live login variable`);
  }
  assert.deepEqual(offenders, []);
});

// timeline-reads-await: Paseo 0.19 made getTimeline async; synchronous readers got a Promise and every wait timed out.
test("timeline-reads-await: the reader takes a synchronous or an async getTimeline", async () => {
  const rows = [{ type: "user_message" }, { type: "assistant_message" }];
  for (const getTimeline of [() => rows, async () => rows, () => undefined]) {
    const { items, refresh } = timelineReader(() => ({ getTimeline }));
    assert.deepEqual(items("a"), []);
    const read = await refresh("a");
    assert.ok(Array.isArray(read));
    assert.deepEqual(items("a"), read);
  }
});

// 2026-12-28, Paseo 0.23: getTimeline is gone, and every check that reads a chat would have failed on it.
test("timeline-reads-await: on a Paseo without getTimeline the chat is walked back, and one with neither says so", async () => {
  const rows = [{ type: "user_message" }, { type: "tool_call" }, { type: "assistant_message" }];
  const { refresh, items } = timelineReader(() => ({ async *walkTimelineBack() { for (const item of [...rows].reverse()) yield { item }; } }));
  assert.deepEqual(await refresh("a"), rows); assert.deepEqual(items("a"), rows);
  await assert.rejects(timelineReader(() => ({})).refresh("a"), /neither getTimeline nor walkTimelineBack/);
});

test("timeline-reads-await: no script calls getTimeline except through timelineReader", async () => {
  const offenders: string[] = [];
  for (const name of (await readdir("scripts")).filter(n => /\.(mjs|ts)$/.test(n) && n !== "harness-agents.mjs")) {
    if (/\.getTimeline\(/.test(await readFile(join("scripts", name), "utf8"))) offenders.push(name);
  }
  assert.deepEqual(offenders, []);
});

// plugin-tool-calls-fit-the-host: Paseo 0.19 takes executePluginTool's arguments as one object.
test("plugin-tool-calls-fit-the-host: runPluginTool calls the old and the 0.19 signature", async () => {
  const { runPluginTool } = agents;
  const tool = { pluginId: "p", name: "t" };
  const old = { executePluginTool: async (t: unknown, agentId: string, input: unknown, signal: AbortSignal) => ({ t, agentId, input, aborted: signal.aborted }) };
  assert.deepEqual(await runPluginTool(old, tool, "a", { x: 1 }), { t: tool, agentId: "a", input: { x: 1 }, aborted: false });
  const now = { executePluginTool: async ({ pluginId, toolName, agentId, input }: Record<string, unknown>) => ({ pluginId, toolName, agentId, input }) };
  assert.deepEqual(await runPluginTool(now, tool, "a", { x: 1 }), { pluginId: "p", toolName: "t", agentId: "a", input: { x: 1 } });
});

test("plugin-tool-calls-fit-the-host: no script calls executePluginTool except through runPluginTool", async () => {
  const offenders: string[] = [];
  for (const name of (await readdir("scripts")).filter(n => /\.(mjs|ts)$/.test(n) && n !== "harness-agents.mjs")) {
    if (/\.executePluginTool\(/.test(await readFile(join("scripts", name), "utf8"))) offenders.push(name);
  }
  assert.deepEqual(offenders, []);
});

// a-protocol-mismatch-fails-fast (2026-11-27, #358): the pinned claude CLI asked Paseo 0.15.4 for a newer MCP protocol,
// the agent got no Paseo tools, and check-wait waited 180 s at "adoption wait starts" with nothing saying why.
const refusal = "Agent MCP transport error: Unsupported protocol version 2026-07-28 (daemon supports through 2025-11-25)";
test("a-protocol-mismatch-fails-fast: the daemon log's refusal becomes a named error", () => {
  const error = agentMcpMismatch(JSON.stringify({ level: 50, msg: refusal }), { claude: "2.1.300", paseo: "0.15.4" });
  assert.ok(error instanceof AgentMcpMismatch);
  assert.equal(error.asked, "2026-07-28"); assert.equal(error.supported, "2025-11-25");
  assert.match(error.message, /claude 2\.1\.300 asks for MCP 2026-07-28, Paseo 0\.15\.4 supports through 2025-11-25/);
  assert.equal(agentMcpMismatch("Agent MCP connected"), null);
  // The line Paseo 0.15.4 writes: pino's err with the MCP SDK's message.
  const sdk = JSON.stringify({ level: 50, err: { message: "Bad Request: Unsupported protocol version: 2026-07-28 (supported versions: 2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05, 2024-10-07)" }, msg: "Agent MCP transport error" });
  const fromSdk = agentMcpMismatch(sdk);
  assert.equal(fromSdk?.asked, "2026-07-28"); assert.equal(fromSdk?.supported, "2025-11-25");
});

test("a-protocol-mismatch-fails-fast: a guarded reader throws on its next refresh, reading only what the log gained", async t => {
  const log = join(scratch(t), "daemon.log");
  const guard = agentMcpGuard(log);
  guard(); // no log yet
  writeFileSync(log, '{"msg":"started"}\n');
  const { refresh } = timelineReader(() => ({ getTimeline: async () => [] }), { guard });
  await refresh("a");
  appendFileSync(log, JSON.stringify({ msg: refusal }) + "\n");
  await assert.rejects(refresh("a"), AgentMcpMismatch);
});

test("a-protocol-mismatch-fails-fast: every real-agent check guards its waits", async () => {
  for (const name of ["agent-check-harness.mjs", "check-progress-proof.mjs", "check-tool-text.mjs", "check-wait.mjs", "check-wait-for-checks.mjs"]) {
    const text = await readFile(join("scripts", name), "utf8");
    assert.match(text, /agentMcpGuard\(/, name);
    assert.match(text, /claudeLoginOrExit\(/, name);
    assert.match(text, /providerCatalogRefreshTimeoutMs: PROVIDER_REFRESH_MS/, `${name}: a real CLI gets time to start`);
  }
});

test("a-turn-without-wait-fails-at-once: check-wait's start wait ends when the turn ends without wait_for_job", async () => {
  const text = await readFile(join("scripts", "check-wait.mjs"), "utf8");
  assert.match(text, /ended its turn without wait_for_job/);
});

// fixtures-never-hand-write-a-paseo-envelope (2026-12-05): renders sent another agent's note as a hand-written
// `<paseo-system kind="agent-message">` text; Paseo 0.19 took it as the person's own words and drew a user bubble with
// the envelope in it. A fixture sends the body with the helper as its source (sendAgentNote) and the host marks it.
test("fixtures-never-hand-write-a-paseo-envelope: screenshots send agent notes only through sendAgentNote", async () => {
  const text = await readFile(join("scripts", "screenshots.mjs"), "utf8");
  const envelopes = text.split("\n").map((line, i) => ({ line, n: i + 1 })).filter(({ line }) => /<paseo-(?:system|message)\b/.test(line) && !/^\s*(\*|\/\/)/.test(line));
  assert.equal(envelopes.length, 1, `only sendAgentNote's pre-0.18.1 fallback writes an envelope: ${envelopes.map(e => e.n).join(", ")}`);
  assert.match(envelopes[0].line, /: client\.sendMessage\(agentId, `<paseo-system kind="agent-message"/);
  assert.match(text, /sourceAgentId: helper\.agentId/);
});

// 2026-12-05: claude keeps its login in $CLAUDE_SECURESTORAGE_CONFIG_DIR when set, else $CLAUDE_CONFIG_DIR. A seat
// shell sets the first, so a harness that pins only the second still reads (and refreshes) the seat's live login.
test("harness-never-uses-a-live-login: the secure-storage dir is pinned and stripped like the config dir", async t => {
  const { claudeEnv, liveLoginDirs } = agents;
  assert.deepEqual(claudeEnv("/h/login"), { CLAUDE_CONFIG_DIR: "/h/login", CLAUDE_SECURESTORAGE_CONFIG_DIR: "/h/login" });
  const home = scratch(t);
  assert.ok(liveLoginDirs({ env: { CLAUDE_SECURESTORAGE_CONFIG_DIR: "/seat" }, home }).includes("/seat"));
  const { harnessEnv } = await import(resolve("scripts/harness-env.mjs"));
  const env = harnessEnv(join(home, "root"), { base: { CLAUDE_SECURESTORAGE_CONFIG_DIR: "/seat", PATH: "/usr/bin" } });
  assert.equal(env.CLAUDE_SECURESTORAGE_CONFIG_DIR, env.CLAUDE_CONFIG_DIR);
  for (const name of ["agent-check-harness.mjs", "check-progress-proof.mjs", "check-tool-text.mjs", "check-wait.mjs", "check-wait-for-checks.mjs"]) {
    const text = await readFile(join("scripts", name), "utf8");
    assert.match(text, /env: claudeEnv\(claudeDir\(\)\)/, name);
    assert.doesNotMatch(text, /CLAUDE_CONFIG_DIR: claudeDir\(\)/, name);
  }
});

test("a-failed-agent-check-explains-itself: a failure keeps the agents' transcripts and tools in its evidence", async () => {
  const configDir = fileTempDir("agent-evidence-config-"), root = fileTempDir("agent-evidence-root-");
  try {
    const cwd = join(root, "work"), project = agents.claudeProjectDir(configDir, cwd);
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "session-a.jsonl"), '{"type":"assistant"}\n'); writeFileSync(join(project, "notes.txt"), "not a transcript");
    const into = agents.keepAgentEvidence(root, { configDir, cwd, tools: { adoption: ["wait_prepare_job", "wait_for_job"] } });
    assert.deepEqual(await readdir(join(into, "transcripts")), ["session-a.jsonl"]);
    assert.deepEqual(JSON.parse(await readFile(join(into, "tools.json"), "utf8")), { adoption: ["wait_prepare_job", "wait_for_job"] });
    // No transcripts (a Codex-only run, or the agent never started): the tools are still kept.
    assert.ok(agents.keepAgentEvidence(fileTempDir("agent-evidence-empty-"), { configDir: null, cwd, tools: {} }));
  } finally { rmSync(configDir, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
});

test("a-dead-harness-login-is-named: a turn the provider refused names the login and its script, not missing tools", () => {
  const error = agents.agentAuthFailure("Failed to authenticate. API Error: 401 OAuth access token has been revoked.");
  assert.match(error.message, /harness claude login was refused/);
  assert.match(error.message, /harness-claude-login\.sh/);
  assert.equal(agents.agentAuthFailure("WAIT_ADOPTION exit code 0"), null);
  assert.equal(agents.agentAuthFailure(""), null);
});

test("check-wait keeps agent evidence on failure and names a refused login", async () => {
  const source = await readFile("scripts/check-wait.mjs", "utf8");
  assert.match(source, /keepAgentEvidence\(root,/);
  assert.match(source, /agentAuthFailure\(/);
});

test("a-real-agent-check-keeps-the-session-text: Follow-up's part of the system prompt stays, the check's note comes last", () => {
  const given = { type: "preset", preset: "claude_code", append: "Follow-up's text", excludeDynamicSections: true };
  assert.deepEqual(promptWithNote(given, "A note."), { ...given, append: "Follow-up's text\n\nA note." });
  assert.deepEqual(promptWithNote("Follow-up's text", "A note."), { type: "preset", preset: "claude_code", append: "Follow-up's text\n\nA note." });
  assert.deepEqual(promptWithNote(undefined, "A note."), { type: "preset", preset: "claude_code", append: "A note." });
});

test("a-real-agent-check-keeps-the-session-text: no script writes an agent's system prompt by hand", async () => {
  const offenders: string[] = []; let users = 0;
  for (const name of (await readdir("scripts")).filter(n => /\.(mjs|ts)$/.test(n) && n !== "harness-agents.mjs")) {
    const text = await readFile(join("scripts", name), "utf8");
    if (/preset:\s*["']claude_code["']/.test(text)) offenders.push(name);
    const set = [...text.matchAll(/systemPrompt: ([^\n]{0,60})/g)].map(m => m[1]!);
    if (/queryFactory\(input\)/.test(text) && /\.\.\.input\.options,[\s\S]{0,600}?systemPrompt:/.test(text)) { users++; if (!set.some(v => v.startsWith("promptWithNote(input.options.systemPrompt, "))) offenders.push(`${name}: a prompt without Follow-up's text`); }
  }
  assert.deepEqual(offenders, []);
  assert.ok(users >= 5, `the guard sees the real-agent checks (${users})`);
});
