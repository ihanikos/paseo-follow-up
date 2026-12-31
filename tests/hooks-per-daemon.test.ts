import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AgentHooks, reconcileHooks } from "../server/agent-hooks";
import { HOOK_MARKER, LEGACY_DATA_DIR, LEGACY_HOOK_MARKER } from "../shared/legacy";
import { workspace } from "./fixtures";
import { rm, fileTempDir } from "./support/store-temp-dir";
import { hookEnv } from "./support/hook-env";

/**
 * a-user-level-file-is-shared-by-every-daemon (AGENTS.md). Two Paseo daemons under one OS user (two PASEO_HOMEs) each
 * run a Follow-up worker, and both install hooks into the same ~/.claude/settings.json and ~/.codex/hooks.json. Each
 * worker adds and removes only its own entry, and a hook acts only for the agents of the daemon whose worker launched
 * them. Every path and id here is invented.
 */

type Settings = { hooks?: Record<string, { hooks?: { command?: string }[] }[]> };
const scriptsIn = (s: Settings) => [...new Set(Object.values(s.hooks ?? {}).flatMap(gs => gs.flatMap(g => (g.hooks ?? []).map(h => h.command ?? ""))).filter(c => c.includes("agent-hook.mjs") && !c.includes("pr-guard.sh")))];

test("two daemons' workers keep each other's hook entries in one settings file (B3)", () => {
  const home = "/home/user";
  const a = `${home}/.paseo/plugin-data/follow-up/agent-hook.mjs`;
  const b = `${home}/.paseo-second/plugin-data/follow-up/agent-hook.mjs`;
  let s: Settings = reconcileHooks({}, a, home);
  s = reconcileHooks(s, b, home);
  const both = scriptsIn(s);
  assert.equal(both.length, 2, "host B's start keeps host A's entry");
  assert.ok(both.some(c => c.includes(".paseo/plugin-data")) && both.some(c => c.includes(".paseo-second/plugin-data")));
  assert.equal(s.hooks!.Stop.length, 2, "one Stop entry each, not one per start");
  s = reconcileHooks(s, b, home);
  assert.equal(s.hooks!.Stop.length, 2, "a restart replaces its own entry");
  s = reconcileHooks(s, null, home, b);
  const left = scriptsIn(s);
  assert.equal(left.length, 1, "host B's stop removes only its own entry");
  assert.ok(left[0].includes(".paseo/plugin-data"), "host A's agents keep their hook");
});

test("a worker's start still drops 1.x's entries and its own entry spelled the old way", () => {
  const home = "/home/user";
  const a = `${home}/.paseo/plugin-data/follow-up/agent-hook.mjs`;
  const old = { hooks: { Stop: [
    { hooks: [{ type: "command", command: `if [ -f '${home}/.paseo/plugin-data/${LEGACY_DATA_DIR}/agent-hook.mjs' ]; then node x; fi ${LEGACY_HOOK_MARKER}` }] },
    { hooks: [{ type: "command", command: `if [ -f '${a}' ]; then node '${a}'; fi ${HOOK_MARKER}` }] },
    { hooks: [{ type: "command", command: "existing hook" }] },
  ] } };
  const s = reconcileHooks(old, a, home);
  const commands = s.hooks!.Stop.flatMap(g => g.hooks!.map(h => h.command));
  assert.equal(commands.filter(c => c?.includes(LEGACY_HOOK_MARKER)).length, 0, "1.x's entry goes");
  assert.equal(commands.filter(c => c?.includes(HOOK_MARKER)).length, 1, "its own absolute-path entry is replaced, not doubled");
  assert.ok(commands.includes("existing hook"));
});

test("two AgentHooks over one settings file: start, start, stop leaves the other host's hook (B3)", async () => {
  const root = fileTempDir("follow-two-daemons-");
  try {
    const settings = [join(root, "claude/settings.json"), join(root, "codex/hooks.json")];
    const dirA = join(root, "home-a/plugin-data/follow-up"); const dirB = join(root, "home-b/plugin-data/follow-up");
    await mkdir(dirA, { recursive: true }); await mkdir(dirB, { recursive: true });
    const hostA = new AgentHooks(dirA, "/fixture/a.js", [...settings]);
    const hostB = new AgentHooks(dirB, "/fixture/b.js", [...settings]);
    await hostA.start(); await hostB.start();
    for (const path of settings) assert.equal(scriptsIn(JSON.parse(await readFile(path, "utf8"))).length, 2, `${path}: both hosts' hooks`);
    await hostB.stop();
    for (const path of settings) {
      const left = scriptsIn(JSON.parse(await readFile(path, "utf8")));
      assert.equal(left.length, 1, `${path}: host B's stop left host A's hook`); assert.ok(left[0].includes("home-a"));
    }
    await hostA.stop();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a hook acts only for its own daemon's agents: another daemon's agent gets nothing from it (B3)", async () => {
  const root = fileTempDir("follow-hook-owner-");
  try {
    const directory = join(root, "home-a/plugin-data/follow-up"); await mkdir(directory, { recursive: true });
    const hooks = new AgentHooks(directory, "/fixture/a.js", [join(root, "claude/settings.json"), join(root, "codex/hooks.json")]);
    await hooks.start();
    const w = workspace({ enable_tracking: true, enable_auto_sends: false });
    await writeFile(join(directory, "state.json"), JSON.stringify({ version: 1, workspaces: [w] }));
    const run = (env: Record<string, string>) => new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, [join(directory, "agent-hook.mjs")], { env: hookEnv({ PASEO_AGENT_ID: w.mainAgentId, FOLLOW_UP_RECOVERY: "", ...env }), stdio: ["pipe", "pipe", "pipe"] });
      let out = ""; let err = "";
      child.stdout.on("data", c => { out += c; }); child.stderr.on("data", c => { err += c; });
      child.once("exit", code => code === 0 ? resolve(out) : reject(new Error(err)));
      child.stdin.end(JSON.stringify({ session_id: "fixture-session", hook_event_name: "UserPromptSubmit" }));
    });
    assert.match(await run({ FOLLOW_UP_DATA_DIR: directory }), /sync_workspace/, "its own daemon's agent gets its context");
    assert.equal(await run({ FOLLOW_UP_DATA_DIR: join(root, "home-b/plugin-data/follow-up") }), "", "another daemon's agent with the same id gets nothing");
    assert.match(await run({}), /sync_workspace/, "an agent launched before the update (no stamp) is served as before");
    await hooks.stop();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("every agent launch is stamped with its worker's data dir", async () => {
  const server = await readFile(join(import.meta.dirname, "..", "index.server.ts"), "utf8");
  assert.match(server, /FOLLOW_UP_DATA_DIR: directory/, "withTools stamps the launch env");
});
