import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileTempDir } from "./support/store-temp-dir";

const { harnessEnv } = await import(resolve("scripts/harness-env.mjs"));

// 2026-11-10: scripts/check-move.mjs built its daemon env by hand, missed CLAUDE_CONFIG_DIR, and the isolated
// daemon's Follow-up installed hooks into the real account's settings. Every check script that spawns a daemon,
// a Paseo CLI or a plugin builds that env with the one shared helper.
// A script that spawns a daemon, or hands a child (the Paseo CLI, a bridge) an env built from the session's.
const handBuilt = /\{\s*\.\.\.process\.env\s*,/;
const spawns = new RegExp(`spawnDaemon\\(|createPaseoDaemon|\\(\\s*["']paseo["']\\s*,|${handBuilt.source}`);
test("every scripts/check-*.mjs (and screenshots, scale-check) that spawns a daemon, CLI or plugin builds its env with harnessEnv", async () => {
  const offenders: string[] = [];
  for (const name of (await readdir("scripts")).filter(n => /^(check-.*|screenshots|scale-check|poll-cost)\.mjs$/.test(n))) {
    const text = await readFile(join("scripts", name), "utf8");
    if (!spawns.test(text)) continue;
    if (!/from ["']\.\/harness-env\.mjs["']/.test(text) || !/harnessEnv\(/.test(text)) offenders.push(name);
    if (handBuilt.test(text)) offenders.push(`${name} (builds a child env from process.env by hand)`);
    if (/delete (\w*[eE]nv|process\.env)(\[key\]|\.(PASEO_|CLAUDE_|CODEX_))/.test(text)) offenders.push(`${name} (hand-rolled deny-list)`);
  }
  assert.deepEqual(offenders, []);
});
test("harnessEnv puts HOME, CLAUDE_CONFIG_DIR, CODEX_HOME and PASEO_HOME inside the temp root and strips session vars", () => {
  const base = { PATH: "/bin", HOME: "/home/real", CLAUDE_CONFIG_DIR: "/home/real/.paseo/zerosub/homes/x", CODEX_HOME: "/home/real/.codex", PASEO_HOME: "/home/real/.paseo", PASEO_AGENT_ID: "a", PASEO_WORKSPACE_ID: "w", CLAUDE_SESSION_ID: "s", CODEX_THREAD_ID: "t", CLAUDECODE: "1", FOLLOW_UP_CLI: "x", ANTHROPIC_API_KEY: "keep" };
  const env = harnessEnv("/tmp/follow-x", { base, set: { PASEO_DAEMON_URL: "ws://127.0.0.1:1/ws" } });
  assert.equal(env.HOME, "/tmp/follow-x/home"); assert.equal(env.CLAUDE_CONFIG_DIR, "/tmp/follow-x/home/.claude"); assert.equal(env.CODEX_HOME, "/tmp/follow-x/home/.codex"); assert.equal(env.PASEO_HOME, "/tmp/follow-x/home");
  for (const key of ["PASEO_AGENT_ID", "PASEO_WORKSPACE_ID", "CLAUDE_SESSION_ID", "CODEX_THREAD_ID", "CLAUDECODE", "FOLLOW_UP_CLI"]) assert.equal(env[key], undefined, key);
  assert.equal(env.PASEO_DAEMON_URL, "ws://127.0.0.1:1/ws"); assert.equal(env.ANTHROPIC_API_KEY, "keep"); assert.equal(env.PATH, "/tmp/follow-x/.harness-stubs:/bin");
  assert.throws(() => harnessEnv("/tmp/follow-x", { base, set: { CLAUDE_CONFIG_DIR: "/home/real/.claude" } }), /outside the harness root/);
  assert.throws(() => harnessEnv("/tmp/follow-x", { base, home: "/home/real" }), /outside the harness root/);
});
test("harness-never-sees-real-gh: the caller's GitHub sign-in never reaches a harness, and its gh is the harness's own", async () => {
  // 2026-11-25 (#316): the GitHub setup probe preferred /usr/bin/gh, and GH_CONFIG_DIR or a token in the caller's env
  // would have reached the real sign-in. Pass real: ["gh"] to keep it; a script's own value still wins.
  const { rm: remove } = await import("node:fs/promises");
  const root = fileTempDir("follow-gh-env-");
  try {
    const base = { PATH: "/usr/bin:/bin", HOME: "/home/real", GH_TOKEN: "real-token", GITHUB_TOKEN: "real-token", GH_ENTERPRISE_TOKEN: "real", GH_ACCOUNT_MAP: "/home/real/.config/gh/account-map", GH_CONFIG_DIR: "/home/real/.config/gh", GH_HOST: "github.com" };
    const env = harnessEnv(root, { base });
    for (const key of ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GH_ACCOUNT_MAP", "GH_HOST"]) assert.equal(env[key], undefined, key);
    assert.equal(env.GH_CONFIG_DIR, join(root, "home", ".config", "gh"));
    assert.equal(env.FOLLOW_UP_GH_BIN, join(root, ".harness-stubs", "gh"), "the token lookup runs the stub, never /usr/bin/gh");
    assert.equal(harnessEnv(root, { base, set: { FOLLOW_UP_GH_BIN: join(root, "bin", "gh"), GH_ACCOUNT_MAP: join(root, "map") } }).GH_ACCOUNT_MAP, join(root, "map"), "a script's own value wins");
    const kept = harnessEnv(root, { base, real: ["gh"] });
    assert.equal(kept.GH_TOKEN, "real-token"); assert.equal(kept.GH_CONFIG_DIR, "/home/real/.config/gh"); assert.equal(kept.FOLLOW_UP_GH_BIN, undefined);
  } finally { await remove(root, { recursive: true, force: true }); }
});

test("harnessEnv turns dictation and voice mode off for harness daemons unless the caller sets them", () => {
  // 2026-11-11: each fresh harness PASEO_HOME downloaded and unpacked the speech model; harness-slot's "false" was stripped.
  const base = { PATH: "/bin", PASEO_DICTATION_ENABLED: "true", PASEO_VOICE_MODE_ENABLED: "true" };
  const env = harnessEnv("/tmp/follow-x", { base });
  assert.equal(env.PASEO_DICTATION_ENABLED, "false"); assert.equal(env.PASEO_VOICE_MODE_ENABLED, "false");
  const on = harnessEnv("/tmp/follow-x", { base, set: { PASEO_DICTATION_ENABLED: "true", PASEO_VOICE_MODE_ENABLED: "true" } });
  assert.equal(on.PASEO_DICTATION_ENABLED, "true"); assert.equal(on.PASEO_VOICE_MODE_ENABLED, "true");
  assert.equal(harnessEnv("/tmp/follow-x", { base, strip: ["PASEO_VOICE_MODE_ENABLED"] }).PASEO_VOICE_MODE_ENABLED, undefined);
});
test("harness-never-launches-a-session-bus: a harness process can't autolaunch D-Bus or reach the developer's bus", () => {
  // Invariant 931. 2026-12-16: with no DBUS_SESSION_BUS_ADDRESS, gh's keyring lookup in a render ran dbus-launch; every run left an
  // orphaned dbus-daemon and gnome-keyring-daemon until the user's 128 inotify instances were gone (fs.watch EMFILE).
  for (const bus of [undefined, "autolaunch:", "unix:path=/run/user/1000/bus"]) {
    const base: Record<string, string> = { PATH: "/bin", ...(bus ? { DBUS_SESSION_BUS_ADDRESS: bus } : {}) };
    assert.equal(harnessEnv("/tmp/follow-x", { base }).DBUS_SESSION_BUS_ADDRESS, "disabled:", `caller's bus: ${bus ?? "none"}`);
    assert.equal(harnessEnv("/tmp/follow-x", { base, real: ["gh"] }).DBUS_SESSION_BUS_ADDRESS, "disabled:", "a real gh gets no bus either");
  }
});
test("a harness daemon never reads the real GitHub: every script that fakes gh for a daemon also serves the HTTPS reads", async () => {
  // 2026-11-11: GitHub reads moved from gh to in-process HTTPS (#116). check-install's fake gh was bypassed, the packed
  // plugin asked api.github.com for example/app and the v2.0.0-rc.3 publish failed in test:install.
  assert.equal(harnessEnv("/tmp/follow-x", { base: { PATH: "/bin", FOLLOW_UP_GITHUB_API: "https://api.github.com" } }).FOLLOW_UP_GITHUB_API, "http://127.0.0.1:9");
  assert.equal(harnessEnv("/tmp/follow-x", { base: {}, set: { FOLLOW_UP_GITHUB_API: "http://127.0.0.1:5" } }).FOLLOW_UP_GITHUB_API, "http://127.0.0.1:5");
  assert.equal(harnessEnv("/tmp/follow-x", { base: {} }).FOLLOW_UP_AVATAR_BASE, "http://127.0.0.1:9/avatars", "a harness daemon never asks the real avatar host (invariant 393)");
  for (const [key, host] of [["FOLLOW_UP_SLACK_API", "slack"], ["FOLLOW_UP_TELEGRAM_API", "telegram"]]) assert.equal(harnessEnv("/tmp/follow-x", { base: { [key]: "https://example.invalid" } })[key], `http://127.0.0.1:9/${host}`, `a harness daemon never calls the real ${host} (2026-12-20: a render sent an invented token to slack.com)`);
  const offenders: string[] = [];
  for (const name of (await readdir("scripts")).filter(n => n.endsWith(".mjs"))) {
    const text = await readFile(join("scripts", name), "utf8");
    const fakesGh = /graphql/.test(text) && /\bbin\b[^\n]*["'](bin\/)?gh["']/.test(text);
    if (fakesGh && /spawnDaemon\(/.test(text) && !/fakeGithub\(|FOLLOW_UP_GITHUB_API/.test(text)) offenders.push(name);
  }
  assert.deepEqual(offenders, []);
});
test("fakeGithub answers reads through the fixture gh, only with the owner's own token", async () => {
  const { fakeGithub } = await import(resolve("scripts/fake-github.mjs"));
  const { writeFile, chmod, rm } = await import("node:fs/promises");
  const { execFile } = await import("node:child_process");
  const dir = fileTempDir("fake-github-");
  const gh = join(dir, "gh");
  await writeFile(gh, `#!/usr/bin/env node\nif (process.env.GH_REPO !== "example/app") { console.error("wrong repo"); process.exit(1); }\nconsole.log(process.argv[3] === "graphql" ? JSON.stringify({ data: { repository: { p0: { number: 1 } } } }) : "[]");\n`); await chmod(gh, 0o700);
  const github = await fakeGithub({ dir, gh });
  try {
    const token = await new Promise<string>((ok, fail) => execFile(github.env.FOLLOW_UP_GH_BIN, ["auth", "token", "--user", "fixture-example"], (e, out) => e ? fail(e) : ok(out.trim())));
    const post = (auth: string, owner = "example") => fetch(`${github.url}/graphql`, { method: "POST", headers: { authorization: `bearer ${auth}` }, body: JSON.stringify({ query: "{}", variables: { owner, name: "app" } }) });
    assert.deepEqual(await (await post(token)).json(), { data: { repository: { p0: { number: 1 } } } });
    assert.equal((await post("fixture-token-other")).status, 401);
    assert.equal((await post("fixture-token-other", "other")).status, 502, "the fixture's own GH_REPO check still runs");
    assert.deepEqual(await (await fetch(`${github.url}/repos/example/app/rules/branches/main`, { headers: { authorization: `bearer ${token}` } })).json(), []);
    assert.match(await (await import("node:fs/promises")).readFile(github.env.GH_ACCOUNT_MAP, "utf8"), /^example fixture-example$/m);
  } finally { await github.close(); await rm(dir, { recursive: true, force: true }); }
});
test("harnessEnv resolves no external tool to a real binary outside the harness root; a script's own fake still wins", async () => {
  // 2026-11-12: the realistic scale run's ranker ran the host's real mcpproxy (Linear and Slack reads as the developer).
  const { STUBBED_TOOLS } = await import(resolve("scripts/harness-env.mjs"));
  const { writeFile, chmod, rm, access, constants } = await import("node:fs/promises");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const root = fileTempDir("follow-stubs-");
  try {
    const which = async (tool: string, path: string) => { for (const d of path.split(":")) { try { await access(join(d, tool), constants.X_OK); return join(d, tool); } catch {} } return null; };
    // The host PATH (with whatever real mcpproxy, gh, claude… it has) and the session's own, as every script passes it.
    const env = harnessEnv(root, { base: process.env, set: { PATH: `/usr/local/bin:/usr/bin:/bin:${process.env.PATH}` } });
    for (const tool of STUBBED_TOOLS) {
      const found = await which(tool, env.PATH);
      assert.ok(found && found.startsWith(root + "/"), `${tool} resolves to ${found}`);
      await assert.rejects(promisify(execFile)(tool, ["--version"], { env }), (e: { code?: number; stderr?: string }) => e.code === 127 && /stubbed/.test(e.stderr ?? ""), tool);
    }
    // A fake inside the root, put first on PATH by the script, still answers.
    const bin = join(root, "bin"); await (await import("node:fs/promises")).mkdir(bin);
    await writeFile(join(bin, "gh"), "#!/bin/sh\necho fake\n"); await chmod(join(bin, "gh"), 0o755);
    const faked = harnessEnv(root, { base: process.env, set: { PATH: `${bin}:${process.env.PATH}` } });
    assert.equal(await which("gh", faked.PATH), join(bin, "gh"));
    assert.equal(await which("paseo", faked.PATH), await which("paseo", process.env.PATH ?? ""), "the Paseo CLI stays the host's");
    // Only the live-model checks opt out, and only of claude. check-job-tools runs the real claude and codex against
    // model servers of its own, without a login (a-codex-job-is-offered-no-tools).
    const live = harnessEnv(root, { base: process.env, real: ["claude"] });
    assert.ok(!(await which("claude", live.PATH))?.startsWith(root), "real: claude stays the host's");
    assert.ok((await which("mcpproxy", live.PATH))?.startsWith(root), "everything else stays stubbed");
    const optOuts: string[] = [];
    for (const name of (await readdir("scripts")).filter(n => n.endsWith(".mjs") && n !== "harness-env.mjs")) if (/\breal:\s*(\[|REAL\b)/.test(await readFile(join("scripts", name), "utf8"))) optOuts.push(name);
    // agent-check-harness: the harness of the token measurement (measure-tokens, docs/testing.md; Claude, and Codex on a
    // harness-only login).
    // check-progress-proof: the opt-in real-agent check of Follow-up reading a Progress run (Claude).
    // check-tool-text: the opt-in real-agent check that a main agent makes the right calls on Follow-up's tool text (invariant 208).
    // check-agent-tools: a real claude CLI on the pins (test:install), its model calls answered by a local fake API; no login.
    // check-transfer: keeps Claude a real provider only so Paseo imports its written transcript; it never sends a turn.
    assert.deepEqual(optOuts, ["agent-check-harness.mjs", "check-agent-tools.mjs", "check-job-tools.mjs", "check-progress-proof.mjs", "check-tool-text.mjs", "check-transfer.mjs", "check-wait-for-checks.mjs", "check-wait.mjs"], "only the opt-in live-model checks keep a real tool");
  } finally { await rm(root, { recursive: true, force: true }); }
});

// 2026-11-12: harnessEnv stubbed codex (exit 127) while every harness daemon's config left the codex provider on. A
// browser's provider refresh wrote to the dead stub and 0.15.4's worker crashed on the EPIPE; every shot after the first
// landed on the welcome screen and timed out. The stubs and the providers come from one list (stubbedTools).
test("harnessConfig turns off every provider whose tool is stubbed, and only those", async () => {
  const { harnessConfig, stubbedTools, PROVIDER_TOOLS, STUBBED_TOOLS } = await import(resolve("scripts/harness-env.mjs"));
  for (const tool of Object.keys(PROVIDER_TOOLS)) assert.ok(STUBBED_TOOLS.includes(tool), `${tool} is a provider tool the harness stubs`);
  for (const real of [[], ["claude"], ["codex"], ["claude", "codex"]]) {
    const providers = harnessConfig({ port: 1, real }).agents.providers;
    for (const tool of Object.keys(PROVIDER_TOOLS)) {
      const stubbed = stubbedTools(real).includes(tool);
      assert.equal(providers[PROVIDER_TOOLS[tool]]?.enabled === false, stubbed, `real=[${real}]: ${tool}'s provider is ${stubbed ? "off, its tool is a stub" : "on, its tool is real"}`);
    }
  }
  const config = harnessConfig({ port: 4321, mcp: true, webUi: true, extra: { plugins: { x: { enabled: true } } } });
  assert.equal(config.daemon.listen, "127.0.0.1:4321");
  assert.equal(harnessConfig({ port: 4321, listen: "/tmp/acme/paseo.sock" }).daemon.listen, "/tmp/acme/paseo.sock");
  assert.deepEqual(harnessConfig({ port: 4321, cors: ["http://localhost:1"] }).daemon.cors, { allowedOrigins: ["http://localhost:1"] });
  assert.equal("cors" in config.daemon, false);
  assert.deepEqual([config.daemon.relay.enabled, config.daemon.browserTools.enabled, config.daemon.mcp.injectIntoAgents, config.features.webUi.enabled, config.plugins.x.enabled], [false, false, true, true, true]);
});

test("every harness daemon's config.json comes from harnessConfig, with the same `real` as its env", async () => {
  const offenders: string[] = [];
  for (const file of (await readdir("scripts")).filter(f => f.endsWith(".mjs") && f !== "harness-env.mjs")) {
    const src = await readFile(join("scripts", file), "utf8");
    if (/config\.json"\),\s*JSON\.stringify\((?!harnessConfig\()/.test(src) || /writeFile\(configFile,\s*JSON\.stringify\((?!harnessConfig\()/.test(src)) offenders.push(file);
    if (/real:\s*\[/.test(src)) offenders.push(`${file} (a literal real list: share one constant between harnessEnv and harnessConfig)`);
  }
  assert.deepEqual(offenders, []);
});

test("in-process harness daemons enable only the providers the check uses", async () => {
  const { harnessDaemonProviders } = await import(resolve("scripts/harness-env.mjs"));
  const settings = { claude: { env: { FIXTURE_MARKER: "isolated" } }, codex: { env: { UNUSED: "off" } } };
  const config = harnessDaemonProviders({ builtinProviderIds: ["claude", "codex", "another-provider"], real: ["claude"], settings });
  assert.deepEqual(config.providerOverrides, { claude: { enabled: true }, codex: { enabled: false }, "another-provider": { enabled: false } });
  assert.deepEqual(config.agentProviderSettings, { claude: settings.claude });
  assert.deepEqual(harnessDaemonProviders({ builtinProviderIds: ["codex"] }).providerOverrides, { codex: { enabled: false } });
  for (const file of (await readdir("scripts")).filter(f => f.endsWith(".mjs") && f !== "harness-env.mjs")) {
    const src = await readFile(join("scripts", file), "utf8");
    if (!src.includes("createPaseoDaemon(")) continue;
    assert.match(src, /harnessDaemonProviders\(\{ builtinProviderIds: BUILTIN_PROVIDER_IDS, real: REAL/, `${file}: use the installed daemon's full built-in list and the env's real providers`);
    assert.match(src, /createPaseoDaemon\(\{[^\n]*\.\.\.providerConfig/, `${file}: pass provider overrides and settings to the in-process entry point`);
    assert.match(src, /assertProviderStubsUnused\(root\)/, `${file}: fail if a disabled provider's stub was launched`);
  }
});

test("the Codex stub rejects app-server requests without closing its input pipe", async () => {
  const { rm } = await import("node:fs/promises");
  const { spawn } = await import("node:child_process");
  const { createInterface } = await import("node:readline");
  const { assertProviderStubsUnused } = await import(resolve("scripts/harness-env.mjs"));
  const root = fileTempDir("follow-codex-stub-");
  const env = harnessEnv(root);
  const child = spawn(join(root, ".harness-stubs", "codex"), ["app-server"], { env, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.on("error", () => {}); // The old stub closes stdin immediately; report the failed assertion below.
  const exited = new Promise<number | null>((ok, fail) => { child.once("error", fail); child.once("exit", ok); });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  try {
    for (const id of [1, 2]) {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method: id === 1 ? "initialize" : "model/list", params: {} }) + "\n");
      const line = await lines.next();
      assert.equal(line.done, false, "the stub stays alive for the next request");
      const response = JSON.parse(line.value!);
      assert.equal(response.id, id);
      assert.match(response.error.message, /codex is stubbed/);
      assert.equal(response.result, undefined, "never pretend a real provider succeeded");
    }
    child.stdin.end();
    assert.equal(await exited, 0);
    assert.throws(() => assertProviderStubsUnused(root), /codex/, "an accidental provider launch fails the harness");
  } finally { child.kill(); await rm(root, { recursive: true, force: true }); }
});

test("daemonCrashes reads a worker crash out of a harness daemon's log", async () => {
  const { daemonCrashes } = await import(resolve("scripts/harness-env.mjs"));
  const log = [
    JSON.stringify({ level: 30, msg: "Server listening on http://127.0.0.1:1" }),
    JSON.stringify({ level: 40, msg: "Failed to refresh provider snapshot", err: { message: "Codex app-server exited with code 127" } }),
    JSON.stringify({ level: 60, msg: "Uncaught exception — daemon crashing", err: { message: "write EPIPE" } }),
    "[DaemonRunner] Worker crashed (code 1). Restarting worker...",
  ].join("\n");
  assert.deepEqual(daemonCrashes(log), ["Uncaught exception — daemon crashing: write EPIPE", "[DaemonRunner] Worker crashed (code 1). Restarting worker..."]);
  assert.deepEqual(daemonCrashes(log.split("\n").slice(0, 2).join("\n")), [], "a failed refresh alone isn't a crash");
  const shots = await readFile("scripts/screenshots.mjs", "utf8");
  assert.match(shots, /const crash = await crashed\(\);\s*if \(crash\) throw new Error\(`the harness daemon crashed during \$\{name\}/, "screenshots fail at the shot that crashed the worker");
});

// 2026-11-12: a phone render showed the VM's real hostname in Paseo's header; Paseo labels its host with os.hostname()
// and renders go into this public repo. Every harness process reports HARNESS_HOST instead, and no harness env or
// daemon config carries the real name.
test("a harness process never sees the real hostname: os.hostname() (ESM and CJS) and HOSTNAME read HARNESS_HOST", async () => {
  const { HARNESS_HOST, harnessConfig } = await import(resolve("scripts/harness-env.mjs"));
  const { rm } = await import("node:fs/promises");
  const { hostname } = await import("node:os");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const real = hostname();
  assert.notEqual(real, HARNESS_HOST);
  const root = fileTempDir("follow-host-");
  try {
    // A caller's own NODE_OPTIONS (screenshots' clock, scale-check's profilers) and strip keep the preload.
    for (const options of [{}, { set: { NODE_OPTIONS: "--max-old-space-size=512" } }, { strip: ["NODE_OPTIONS"] }]) {
      const env = harnessEnv(root, { base: { ...process.env, HOSTNAME: real }, ...options });
      assert.ok(!Object.values(env).some(v => String(v).includes(real)), `no harness env value carries ${real}`);
      const probe = 'import { hostname } from "node:os"; import os from "node:os"; import { createRequire } from "node:module"; console.log([hostname(), os.hostname(), createRequire(import.meta.url)("os").hostname(), process.env.HOSTNAME].join(" "))';
      const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", probe], { env });
      assert.equal(stdout.trim(), Array(4).fill(HARNESS_HOST).join(" "), JSON.stringify(options));
    }
    assert.ok(!JSON.stringify(harnessConfig({ port: 1, mcp: true, webUi: true })).includes(real), "harnessConfig carries no hostname");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("every outside host a harness daemon could call by default is 127.0.0.1 unless a run sets it (2026-12-20)", async () => {
  // Each API base the worker reads from the environment with a real host as its fallback (`process.env.X ?? "https://…"`
  // or `?? SOME_API`): a harness daemon must get a local default for it, so a channel or a fetch it forgot to fake fails
  // locally instead of reaching the real service (a render sent an invented token to slack.com's auth.test before this).
  const files = ["index.server.ts", ...(await readdir("server")).filter(f => /\.(ts|mjs)$/.test(f)).map(f => `server/${f}`)];
  const keys = new Set<string>();
  for (const f of files) for (const m of (await readFile(f, "utf8")).matchAll(/process\.env\.(FOLLOW_UP_\w+?(?:_API|_BASE))\s*\?\?/g)) keys.add(m[1]);
  assert.ok(keys.has("FOLLOW_UP_SLACK_API") && keys.has("FOLLOW_UP_TELEGRAM_API") && keys.has("FOLLOW_UP_GITHUB_API"), [...keys].join(", "));
  const env = harnessEnv("/tmp/follow-x", { base: Object.fromEntries([...keys].map(k => [k, "https://example.invalid"])) });
  for (const key of keys) assert.match(env[key] ?? "", /^http:\/\/127\.0\.0\.1:9(\/|$)/, `${key}: add it to HARNESS_DEFAULTS (scripts/harness-env.mjs)`);
  // An explicit set still wins, so a check can point a daemon at its own fake.
  assert.equal(harnessEnv("/tmp/follow-x", { set: { FOLLOW_UP_SLACK_API: "http://127.0.0.1:4242/api" } }).FOLLOW_UP_SLACK_API, "http://127.0.0.1:4242/api");
});
