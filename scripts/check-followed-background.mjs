// A followed workspace that another plugin made in the background (`background: true`) stays live: Paseo leaves it, and
// the agents in it, out of its plain lists, so only a real daemon proves what Follow-up still sees (docs/workspaces.md,
// background-only-workspaces-never-list). A small plugin makes the workspaces; the check asks, works, reads everything
// again several times, restarts and archives.
// Usage: HARNESS_PASEO=<version> ~/paseo-harness/tools/harness-slot node scripts/check-followed-background.mjs [--pack <tgz>]
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { openSync } from "node:fs";
import * as fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { freePort } from "./free-port.mjs";
import { harness, spawnDaemon } from "./harness.mjs";
import { harnessEnv, harnessConfig } from "./harness-env.mjs";
import { linkRuntimeDeps } from "./plugin-deps.mjs";
await harness();
const cliRoot = createRequire(await fs.realpath((await promisify(execFile)("which", ["paseo"])).stdout.trim()));
const { DaemonClient } = await import(pathToFileURL(cliRoot.resolve("@getpaseo/client/internal/daemon-client")).href);
const { createPaseoApi } = await import(pathToFileURL(cliRoot.resolve("@getpaseo/client")).href);
const exec = promisify(execFile);
const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const root = await fs.mkdtemp(join(tmpdir(), "follow-background-"));
const [home, plugin, fixture, helper, folder] = ["home", "plugin", "fixture", "helper", "acme-app"].map(name => join(root, name));
await Promise.all([home, plugin, fixture, helper, folder].map(p => fs.mkdir(p, { recursive: true })));
const port = await freePort(), url = `ws://127.0.0.1:${port}/ws`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (what, read, ms = 60_000) => { const end = Date.now() + ms; for (;;) { const v = await read(); if (v) return v; if (Date.now() > end) throw new Error(`${what}: not within ${ms / 1000} s`); await sleep(500); } };
let daemon, client, api;
const failed = [];
const step = async (what, run) => { try { const v = await run(); console.log(`ok: ${what}`); return v; } catch (error) { failed.push(what); console.log(`FAIL: ${what}: ${error?.message ?? error}`); return null; } };
/** Another plugin, which keeps its own agents in workspaces of its own. */
const HELPER = `import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
const make = defineRpc({ name: "acme.make", input: z.object({ title: z.string(), path: z.string() }), output: z.object({ workspaceId: z.string(), agentId: z.string() }) });
export default function contribute(server) {
  server.handle(make, async ({ title, path }, { paseo }) => {
    const workspace = await paseo.workspaces.create({ title, background: true, source: { kind: "directory", path } });
    const agent = await workspace.agents.create({ config: { provider: "followup-fixture/fixture", model: "fixture", modeId: "default" }, title: title + " agent" });
    return { workspaceId: workspace.id, agentId: agent.id };
  });
  return () => {};
}
`;
try {
  await fs.writeFile(join(home, "config.json"), JSON.stringify(harnessConfig({ port })));
  const pack = arg("--pack") ? resolve(arg("--pack")) : join(root, JSON.parse((await exec("npm", ["pack", "--json", "--pack-destination", root], { timeout: 120_000 })).stdout)[0].filename);
  await exec("tar", ["-xzf", pack, "--strip-components=1", "-C", plugin]);
  await linkRuntimeDeps(plugin);
  for (const [dir, id, source] of [[fixture, "followup-fixture", await fs.readFile("scripts/fixture-provider.ts", "utf8")], [helper, "acme-helper", HELPER]]) {
    await fs.writeFile(join(dir, "paseo-plugin.json"), JSON.stringify({ id, requirements: { paseo: ">=0.11.0" } }));
    await fs.writeFile(join(dir, "index.server.ts"), source);
  }
  const env = harnessEnv(root, { home, set: { PASEO_DAEMON_URL: url, PASEO_RELAY_ENABLED: "false" } });
  const cli = async (...args) => JSON.parse((await exec("paseo", ["--home", home, "--json", ...args], { env, timeout: args[0] === "plugin" ? 600_000 : 120_000, maxBuffer: 1 << 22 })).stdout);
  const version = (await exec("paseo", ["--version"], { env })).stdout.trim();
  const call = (method, input, id = "follow-up") => client.invokePluginRpc(id, method, input);
  const start = async () => {
    const log = openSync(join(root, "daemon.log"), "a");
    daemon = spawnDaemon(["daemon", "run", "--home", home], { env, stdio: ["ignore", log, log] });
    await until("the isolated daemon", async () => { assert.equal(daemon.exitCode, null, "isolated daemon exited"); return cli("workspace", "ls").then(() => true, () => false); }, 240_000);
    client = new DaemonClient({ url, clientId: "follow-background", clientType: "cli", reconnect: { enabled: false }, suppressSendErrors: true });
    await client.connect(); api = createPaseoApi(client);
  };
  const stop = async () => { await client?.close().catch(() => {}); if (daemon?.exitCode === null) { daemon.kill("SIGTERM"); await until("the daemon's end", () => daemon.exitCode !== null || daemon.signalCode !== null, 20_000).catch(() => daemon.kill("SIGKILL")); } };
  const up = () => until("Follow-up's worker", () => call("follow.set-onboarding", { action: "finish" }).then(() => true, () => false), 240_000);
  const refresh = () => call("follow.refresh", {}).catch(() => null);
  const record = async id => { await refresh(); return (await call("follow.get", { workspaceId: id }).catch(() => null))?.workspace ?? null; };
  /** An unknown workspace costs one full read of Paseo's lists, now (PaseoGateway.discover). */
  const readAll = main => call("follow.agent-act", { agentId: main, tool: "track", args: { workspace: "wks_0000000000000000" } }).catch(() => null);
  const asks = async text => JSON.stringify(await call("follow.inbox-list", {})).includes(text);

  await start();
  for (const dir of [fixture, helper, plugin]) await cli("plugin", "install", dir);
  await up();
  const opened = (workspaceId, title) => api.workspaces.ref(workspaceId).agents.create({ config: { provider: "followup-fixture/fixture", model: "fixture", modeId: "default" }, title });
  const plain = await api.workspaces.create({ source: { kind: "directory", path: folder }, title: "Checkout fixes" });
  const plainAgent = await opened(plain.id, "Checkout agent");
  const bot = await call("acme.make", { title: "Acme helper", path: folder }, "acme-helper");
  const lists = await client.fetchWorkspaces({ page: { limit: 100 } });
  assert.ok(!lists.entries.some(w => w.id === bot.workspaceId), "Paseo lists a background workspace");
  const main = bot.agentId, ASK = "Which of the two menus should go out";
  await step("followed", () => until("the background workspace followed", async () => { const w = await record(bot.workspaceId); return w?.enable_tracking && !w.archived && w.mainAgentId === main; }, 20_000));
  const live = async what => { const w = await record(bot.workspaceId); assert.ok(w && !w.archived, `${what}: read as archived`); return w; };
  // Asked inside a turn, as an agent does: the turn's end puts it in Needs you.
  await fs.writeFile(join(home, "fixture-scripts.json"), JSON.stringify({ "Pick the menu": [{ rpc: "follow.needs-you", input: { kind: "decision", ask: ASK, decisions: [{ question: ASK, options: [{ label: "Lunch" }, { label: "Dinner" }], recommend: 0 }] } }] }));
  await step("its agent's question shows", async () => { await client.sendMessage(main, "Pick the menu"); await until("the row", () => asks(ASK), 20_000).catch(async error => { throw new Error(`${error.message}: ${JSON.stringify(await call("follow.inbox-list", {})).slice(0, 1500)}`); }); });
  await step("it stays over six full reads", async () => { for (let i = 0; i < 6; i++) { await readAll(plainAgent.id); await live(`read ${i}`); assert.ok(await asks(ASK), `read ${i}: the question is gone`); } });
  await step("still there after a minute of ticks", async () => { for (let i = 0; i < 5; i++) { await sleep(15_000); await live(`tick ${i}`); assert.ok(await asks(ASK), `tick ${i}: the question is gone`); } });
  await step("still there after a restart", async () => { await stop(); await start(); await up(); await until("the row", () => asks(ASK), 30_000); await live("after a restart"); });
  // Refresh answers before its pass is done: the state is waited for once, then has to hold over full reads and ticks.
  const holds = async (what, is) => { await until(what, async () => is(await live(what)), 20_000); for (let i = 0; i < 5; i++) { await readAll(plainAgent.id); await sleep(2_000); assert.ok(is(await live(what)), `${what}: gone after full read ${i}`); } };
  await step("another agent at work there keeps it at work", async () => {
    const mate = await opened(bot.workspaceId, "Second agent");
    assert.equal((await live("idle")).backgroundBusy ?? false, false, "busy before anyone works");
    await client.sendMessage(mate.id, "Fixture: keep running"); await until("its turn", async () => (await client.fetchAgent(mate.id)).agent.status === "running", 10_000);
    await holds("the workspace reads as at work", w => w.backgroundBusy === true);
  });
  await step("its main agent at work shows as working", async () => {
    await client.sendMessage(main, "Fixture: keep running"); await until("its turn", async () => (await client.fetchAgent(main)).agent.status === "running", 10_000);
    await holds("the main agent reads as in a turn", w => w.mainBusy === "turn");
  });
  await step("no list of agents shows it", async () => { await readAll(plainAgent.id); const { agents } = await call("follow.agent-titles", {}); assert.ok(agents.some(([id]) => id === plainAgent.id)); assert.ok(!agents.some(([, , w]) => w === bot.workspaceId), JSON.stringify(agents)); });
  await step("archived in Paseo: archived here, and its question closes", async () => {
    await client.archiveWorkspace(bot.workspaceId);
    await until("archived", async () => { await readAll(plainAgent.id); const w = await record(bot.workspaceId); return !w || w.archived; }, 30_000);
    await until("the question closed", async () => !await asks(ASK), 30_000);
  });
  if (failed.length || arg("--log")) console.log((await fs.readFile(join(root, "daemon.log"), "utf8")).split("\n").filter(l => /follow-up/i.test(l)).slice(-15).join("\n"));
  if (failed.length) throw new Error(`${failed.length} failed on Paseo ${version}: ${failed.join("; ")}`);
  console.log(`PASS: a followed background workspace stays live (Paseo ${version}).`);
  await stop();
} finally {
  await client?.close().catch(() => {});
  if (daemon && daemon.exitCode === null) { daemon.kill("SIGTERM"); await sleep(1500); if (daemon.exitCode === null) daemon.kill("SIGKILL"); }
  await fs.rm(root, { recursive: true, force: true });
}
