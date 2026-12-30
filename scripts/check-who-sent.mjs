// Whose message a permission takes, against a real Paseo (only-their-message-counts): the same words sent in several ways, also as
// a new agent's first message, before and after a restart. What was typed in the app counts; anything else asks first.
// No model, no login, no network. Run it through harness-slot; HARNESS_PASEO picks the version.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { openSync, realpathSync } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { harness, onShutdown, spawnDaemon, waitUntil } from "./harness.mjs";
import { harnessEnv, harnessConfig } from "./harness-env.mjs";
import { freePort } from "./free-port.mjs";
import { fileSources } from "../server/inbox-classifier.ts";
import { theirOwn } from "../server/start-workspace.ts";

await harness();
const exec = promisify(execFile), at = process.argv.indexOf("--out");
const root = await fs.mkdtemp(join(tmpdir(), "follow-who-sent-")), out = resolve(at > 0 ? process.argv[at + 1] : join(root, "evidence")), home = join(root, "home"), bin = join(root, "bin"), work = join(root, "menu"), logFile = join(out, "daemon.log");
for (const dir of [home, bin, work, out]) await fs.mkdir(dir, { recursive: true });
const log = (event, data = {}) => console.log(JSON.stringify({ event, ...data }));
let daemon, client;
const stop = async () => { await client?.close().catch(() => {}); const over = () => !daemon || daemon.exitCode !== null || daemon.signalCode !== null; if (!over()) { daemon.kill("SIGTERM"); await waitUntil("the daemon stopping", over, { baseMs: 20_000 }).catch(() => daemon.kill("SIGKILL")); } };
onShutdown(stop);
const report = { version: null, before: null, after: null };

try {
  await fs.copyFile("scripts/fake-acp-agent.mjs", join(bin, "fake-acp-agent.mjs"));
  await fs.writeFile(join(root, "control.json"), "{}");
  const port = await freePort(), url = `ws://127.0.0.1:${port}/ws`;
  const acme = { extends: "acp", label: "Acme ACP", description: "A fictional ACP agent (harness only)", command: [process.execPath, join(bin, "fake-acp-agent.mjs")], env: { FAKE_ACP_RECORD: join(out, "agent.jsonl"), FAKE_ACP_CONTROL: join(root, "control.json") } };
  await fs.writeFile(join(home, "config.json"), JSON.stringify(harnessConfig({ port, mcp: false, providers: { "acme-acp": acme } })));
  const env = harnessEnv(root, { home, set: { PASEO_DAEMON_URL: url, PASEO_RELAY_ENABLED: "false" } });
  assert.equal(env.PASEO_AGENT_ID, undefined);
  const paseo = (args, more = {}) => exec("paseo", ["--home", home, ...args], { env: { ...env, ...more }, timeout: 300_000 });
  report.version = (await paseo(["--version"])).stdout.trim();
  // The app's own code, as installed: an app that makes its ids another way has to be read here first.
  const program = realpathSync((await exec("which", ["paseo"], { env })).stdout.trim()), modules = program.slice(0, program.indexOf("/node_modules/") + "/node_modules/".length);
  const { stdout: made } = await exec("grep", ["-rlF", "--include=*.js", "msg_${Date.now()}_${Math.random().toString(36)", modules], { timeout: 120_000, maxBuffer: 8 << 20 }).catch(e => ({ stdout: e.stdout ?? "" }));
  assert.ok(made.trim(), "the installed app still makes its ids as msg_<time>_<random>");

  const start = async () => {
    daemon = spawnDaemon(["daemon", "run", "--home", home], { env, stdio: ["ignore", openSync(logFile, "a"), openSync(logFile, "a")] });
    await waitUntil("the daemon", async () => { assert.equal(daemon.exitCode, null, "the daemon exited"); return paseo(["--json", "workspace", "ls"]).then(() => true, () => false); }, { baseMs: 240_000 });
    client = new DaemonClient({ url, clientId: "follow-who-sent", clientType: "cli", reconnect: { enabled: false }, suppressSendErrors: true });
    await client.connect();
  };
  await start();
  const { workspace } = await client.createWorkspace({ source: { kind: "directory", path: work }, title: "Menu of the week" });
  const agent = async title => (await client.createAgent({ provider: "acme-acp", model: "acme-1", cwd: work, workspaceId: workspace.id, title })).id;
  const me = await agent("Menu agent"), other = await agent("Kitchen agent"), step = way => `Mark example/app#1 ready for review (${way}).`;
  const idle = () => waitUntil("the agent rests", async () => !["running", "initializing"].includes((await client.fetchAgent(me))?.agent?.status), { baseMs: 60_000 });
  const ways = {
    app: () => client.sendMessage(me, step("app"), { messageId: `msg_${Date.now()}_${Math.random().toString(36).substring(2, 11)}` }),
    cli: () => paseo(["send", me, step("cli"), "--behavior", "queue"]),
    agent: () => paseo(["send", me, step("agent"), "--behavior", "queue"], { PASEO_AGENT_ID: other }),
    client: () => client.sendMessage(me, step("client")),
  };
  for (const send of Object.values(ways)) { await send(); await idle(); }
  // A new agent each: `first` is what it was started with.
  const begin = async (way, id) => (await client.createAgent({ provider: "acme-acp", model: "acme-1", cwd: work, workspaceId: workspace.id, title: way, initialPrompt: step(way), ...(id ? { clientMessageId: id } : {}) })).id;
  const firsts = {
    "app starts": await begin("app starts", `draft_msg_${Date.now()}_${Math.random().toString(36).substring(2, 11)}:initial-message`),
    "client starts": await begin("client starts"),
    "cli starts": JSON.parse((await paseo(["--json", "run", "--no-wait", "--provider", "acme-acp/acme-1", "--cwd", work, step("cli starts")])).stdout),
  };
  firsts["cli starts"] = firsts["cli starts"].agentId ?? firsts["cli starts"].id;
  assert.ok(Object.values(firsts).every(Boolean), "every new agent has an id");
  const sources = fileSources(home, async () => []);
  const read = async () => {
    const rows = {};
    for (const agentId of [me, ...Object.values(firsts)]) for (const { item } of (await client.fetchAgentTimeline(agentId, { direction: "tail", limit: 200, projection: "projected" })).entries) for (const way of [...Object.keys(ways), ...Object.keys(firsts)]) if (JSON.stringify(item).includes(`(${way}).`) && (item.type === "user_message" || item.name === "agent_message"))
      rows[way] = { type: item.type, id: String(item.clientMessageId ?? item.messageId ?? null).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "<uuid>").replace(/msg_\d+_[a-z0-9]+/, "msg_<time>_<random>"), theirs: item.type === "user_message" && await theirOwn(item, Date.now(), agentId, sources) !== null };
    return rows;
  };
  const check = rows => assert.deepEqual(Object.fromEntries([...Object.keys(ways), ...Object.keys(firsts)].map(w => [w, rows[w]?.theirs])), { app: true, cli: false, agent: false, client: false, "app starts": true, "client starts": false, "cli starts": false });
  await waitUntil("every message is in its chat", async () => Object.keys(await read()).length === 7, { baseMs: 60_000 });
  report.before = await read(); log("sent", report.before); check(report.before);
  await stop(); await start();
  report.after = await read(); log("after a restart", report.after); check(report.after);
  log("DONE", { version: report.version });
} catch (error) {
  report.error = error.stack; log("FAIL", { message: error.message, root }); process.exitCode = 1;
} finally {
  await stop();
  await fs.writeFile(join(out, "report.json"), JSON.stringify(report, null, 2));
  if (!process.exitCode) await fs.rm(root, { recursive: true, force: true });
  process.exit(process.exitCode ?? 0);
}
