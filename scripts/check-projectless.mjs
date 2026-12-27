// A workspace with no project (Paseo 0.22's "No project") is followed like any other (docs/workspaces.md): by default,
// whether it was there before Follow-up or is made later, and its agents' tools, PRs, tasks and main-agent changes work.
// Paseo hides these workspaces and their agents from a client that doesn't say it can show them, so only a real daemon
// proves it. Runs on Paseo 0.22+ (older ones have no such workspace, and the check says so and stops).
// Usage: HARNESS_PASEO=system ~/paseo-harness/tools/harness-slot node scripts/check-projectless.mjs [--pack <tgz>]
//   [--out <dir>]: also renders how such a workspace looks (with PLAYWRIGHT_CORE=<dir> CHROMIUM=<bin>).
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
import { assertNoRealNames } from "./real-names.mjs";
import { launchBrowser } from "./harness-browser.mjs";
import { openHome } from "./ui-home.mjs";
await harness();
// The installed Paseo's own client, as the worker uses: an older one can't read a workspace without a project.
const cliRoot = createRequire(await fs.realpath((await promisify(execFile)("which", ["paseo"])).stdout.trim()));
const { DaemonClient } = await import(pathToFileURL(cliRoot.resolve("@getpaseo/client/internal/daemon-client")).href);
const { createPaseoApi } = await import(pathToFileURL(cliRoot.resolve("@getpaseo/client")).href);
const exec = promisify(execFile);
const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const out = arg("--out") && resolve(arg("--out"));
const root = await fs.mkdtemp(join(tmpdir(), "follow-projectless-"));
const home = join(root, "home"), plugin = join(root, "plugin"), fixture = join(root, "fixture");
await Promise.all([home, plugin, fixture].map(p => fs.mkdir(p, { recursive: true })));
const port = await freePort();
const url = `ws://127.0.0.1:${port}/ws`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (what, read, ms = 60_000) => { const end = Date.now() + ms; for (;;) { const v = await read(); if (v) return v; if (Date.now() > end) throw new Error(`${what}: not within ${ms / 1000} s`); await sleep(500); } };
let daemon, client, browser;
const failed = [];
const step = async (what, run) => { try { const v = await run(); console.log(`ok: ${what}`); return v; } catch (error) { failed.push(what); console.log(`FAIL: ${what}: ${error?.message ?? error}`); return null; } };
/** Home, Home by project, the sidebar view, a phone and Settings → Agents, beside a workspace that has a project. */
async function renders({ api, call, config, agentId }) {
  await fs.mkdir(out, { recursive: true });
  const dir = join(root, "projects", "acme-app"); await fs.mkdir(dir, { recursive: true });
  const app = await api.workspaces.create({ title: "Acme checkout fixes", source: { kind: "directory", path: dir } });
  const appAgent = await app.agents.create({ config, title: "Checkout agent" });
  await until("the app workspace followed", async () => { await call("follow.refresh", {}).catch(() => null); return (await call("follow.get", { workspaceId: app.id }).catch(() => null))?.workspace?.enable_tracking; });
  await call("follow.needs-you", { agentId: appAgent.id, kind: "action", ask: "Try the new checkout" });
  const display = async values => { const act = more => call("follow.agent-act", { agentId, tool: "set_display", args: { values, ...more } }); const plan = await act({}); if (plan.planId) await act({ confirm: true, planId: plan.planId }); };
  const ORIGIN = `http://127.0.0.1:${port}`, serverId = (await fs.readFile(join(home, "server-id"), "utf8")).trim();
  const { chromium } = createRequire(join(process.env.PLAYWRIGHT_CORE, "package.json"))("playwright-core");
  browser = await launchBrowser(chromium, { executablePath: process.env.CHROMIUM, headless: true });
  const shots = [], DESKTOP = { width: 1440, height: 900 }, PHONE = { width: 390, height: 844 };
  const shoot = async (name, viewport, colorScheme, go) => {
    const context = await browser.newContext({ viewport, colorScheme, deviceScaleFactor: 2, reducedMotion: "reduce", timezoneId: "UTC", locale: "en-US" });
    const page = await context.newPage(); page.setDefaultTimeout(30_000);
    try {
      await go(page); await page.waitForTimeout(1200);
      const facts = await page.evaluate(() => ({ scrolls: document.scrollingElement.scrollWidth > document.documentElement.clientWidth + 1, text: document.body.innerText }));
      assertNoRealNames(facts.text, name); assert.equal(facts.scrolls, false, `${name}: scrolls sideways`);
      const boxes = [];
      for (const l of await page.getByText(/No project/).filter({ visible: true }).all()) { const b = await l.boundingBox(); if (b) boxes.push(b); }
      shots.push({ name, scale: 2, boxes }); await page.screenshot({ path: join(out, `${name}.png`), animations: "disabled", caret: "hide" });
      assert.ok(boxes.length, `${name}: nothing says No project`);
    } catch (error) { await page.screenshot({ path: join(out, `${name}-failed.png`) }).catch(() => {}); throw new Error(`${name}: ${error.message}`); }
    finally { await context.close(); }
  };
  const goHome = async page => { await openHome(page, { origin: ORIGIN, serverId }); await page.getByText("Pricing questions").filter({ visible: true }).first().waitFor(); };
  const show = { project: true };
  try {
    await display({ home_view: { show } });
    await shoot("home-desktop-light", DESKTOP, "light", goHome);
    await shoot("home-phone-dark", PHONE, "dark", goHome);
    await display({ home_view: { grouping: "project" } });
    await shoot("home-by-project-desktop-light", DESKTOP, "light", goHome);
    await shoot("sidebar-view-desktop-light", DESKTOP, "light", async page => {
      await goHome(page); await page.goto(`${ORIGIN}/settings/sidebar`);
      await page.getByText("Default view", { exact: true }).first().click(); await page.waitForTimeout(800);
      await page.getByText("Follow-up: Needs you", { exact: true }).filter({ visible: true }).last().click(); await page.waitForTimeout(800);
      await goHome(page); await page.getByTestId("plugin-sidebar-view").first().getByText("Pricing questions").first().waitFor();
    });
    await shoot("settings-following-desktop-light", DESKTOP, "light", async page => {
      await goHome(page); await page.goto(`${ORIGIN}/settings/hosts/${serverId}/plugins/follow-up/agents`);
      await page.getByText("No project", { exact: true }).filter({ visible: true }).first().scrollIntoViewIfNeeded();
    });
  } finally { await fs.writeFile(join(out, "projectless.json"), JSON.stringify(shots, null, 2) + "\n"); }
}
try {
  await fs.writeFile(join(home, "config.json"), JSON.stringify(harnessConfig({ port, webUi: !!out })));
  const pack = arg("--pack") ? resolve(arg("--pack")) : join(root, JSON.parse((await exec("npm", ["pack", "--json", "--pack-destination", root], { timeout: 120_000 })).stdout)[0].filename);
  await exec("tar", ["-xzf", pack, "--strip-components=1", "-C", plugin]);
  await linkRuntimeDeps(plugin);
  await fs.writeFile(join(fixture, "paseo-plugin.json"), JSON.stringify({ id: "followup-fixture", requirements: { paseo: ">=0.11.0" } }));
  await fs.writeFile(join(fixture, "index.server.ts"), await fs.readFile("scripts/fixture-provider.ts", "utf8"));
  const env = harnessEnv(root, { home, set: { PASEO_DAEMON_URL: url, PASEO_RELAY_ENABLED: "false", ...(out ? { PASEO_WEB_UI_ENABLED: "true" } : {}) } });
  const cli = async (...args) => JSON.parse((await exec("paseo", ["--home", home, "--json", ...args], { env, timeout: args[0] === "plugin" ? 600_000 : 120_000, maxBuffer: 1 << 22 })).stdout);
  const version = (await exec("paseo", ["--version"], { env })).stdout.trim();
  if (Number(version.split(".")[0]) === 0 && Number(version.split(".")[1]) < 22) { console.log(`SKIP: Paseo ${version} has no workspace without a project (0.22+).`); process.exitCode = 0; }
  else {
    daemon = spawnDaemon(["daemon", "run", "--home", home], { env, stdio: ["ignore", openSync(join(root, "daemon.log"), "a"), openSync(join(root, "daemon.log"), "a")] });
    await until("the isolated daemon", async () => { assert.equal(daemon.exitCode, null, "isolated daemon exited"); return cli("workspace", "ls").then(() => true, () => false); });
    await cli("plugin", "install", fixture);
    client = new DaemonClient({ url, clientId: "follow-projectless", clientType: "cli", reconnect: { enabled: false }, suppressSendErrors: true, capabilities: { projectless_workspaces: true } });
    await client.connect();
    const api = createPaseoApi(client);
    const config = { provider: "followup-fixture/fixture", model: "fixture", modeId: "default" };
    const managed = async title => { const made = await cli("workspace", "create", "--isolation", "managed", "--title", title); const id = made.id ?? made.workspaceId ?? made.workspace?.id; assert.ok(id, JSON.stringify(made)); return api.workspaces.ref(id); };
    const before = await managed("Launch notes");
    assert.equal((await before.refresh())?.projectId, null, "Paseo made it without a project");
    const early = await before.agents.create({ config, title: "Notes agent" });

    await cli("plugin", "install", plugin);
    const call = (method, input) => client.invokePluginRpc("follow-up", method, input);
    await until("Follow-up's worker", () => call("follow.set-onboarding", { action: "finish" }).then(() => true, () => false));
    const record = async id => { await call("follow.refresh", {}).catch(() => null); return (await call("follow.get", { workspaceId: id }).catch(() => null))?.workspace ?? null; };
    const followed = (id, main) => until(`${id} followed`, async () => { const w = await record(id); return w?.enable_tracking && w.mainAgentId === main ? w : null; }, 15_000);
    await step("a workspace there before Follow-up is followed by default", () => followed(before.id, early.id));
    const later = await managed("Pricing questions");
    const main = await later.agents.create({ config, title: "Pricing agent" });
    await step("one made later is followed when its first agent opens", () => followed(later.id, main.id));
    await step("track", () => call("follow.agent-act", { agentId: main.id, tool: "track", args: { workspace: later.id } }));
    await step("enroll_workspace", async () => assert.equal((await call("follow.enroll", { agentId: main.id, goal: "Answer the pricing questions" })).goal, "Answer the pricing questions"));
    await step("register_pr", async () => assert.ok((await call("follow.register-pr", { agentId: main.id, repo: "example/app", number: 14, stack: "Pricing page" })).prs.some(p => p.number === 14)));
    await step("update_obligation", async () => assert.ok((await call("follow.obligation", { agentId: main.id, title: "Check the pricing page after the deploy", status: "pending" })).obligations.length));
    await step("workspace_status", () => call("follow.agent-status", { agentId: main.id }));
    await step("needs_you", () => call("follow.needs-you", { agentId: main.id, kind: "action", ask: "Read the pricing answers" }));
    const second = await later.agents.create({ config, title: "Second agent" });
    await step("make_main_agent (the panel's Make main agent)", async () => {
      await until("the second agent as a contributor", async () => (await record(later.id))?.contributorAgentIds?.includes(second.id), 10_000);
      await call("follow.control", { workspaceId: later.id, mainAgentId: second.id }); assert.equal((await record(later.id)).mainAgentId, second.id);
    });
    await step("make_main_agent (the tool)", async () => {
      const claim = args => call("follow.agent-act", { agentId: main.id, tool: "make_main_agent", args: { agentId: main.id, requested: "developer", reason: "The developer asked for the first agent back", ...args } });
      const plan = await claim({}), planId = plan.planId ?? plan.result?.planId; assert.ok(planId, JSON.stringify(plan));
      await claim({ confirm: true, planId }); assert.equal((await record(later.id)).mainAgentId, main.id);
    });
    const helper = await managed("Helper space"); await helper.agents.create({ config, title: "Helper", background: true });
    await step("another plugin's background helper: its workspace is not followed", async () => { for (let i = 0; i < 3; i++) { await sleep(1500); assert.ok(!(await record(helper.id))?.enable_tracking, "followed"); } });
    if (out) await step("renders", () => renders({ api, call, config, agentId: main.id }));
    if (failed.length) { console.log((await fs.readFile(join(root, "daemon.log"), "utf8")).split("\n").filter(l => /follow-up/i.test(l)).slice(-15).join("\n")); throw new Error(`${failed.length} failed on Paseo ${version}: ${failed.join("; ")}`); }
    console.log(`PASS: workspaces with no project are followed and their tools work (Paseo ${version}).`);
  }
} finally {
  await browser?.close().catch(() => {});
  await client?.close().catch(() => {});
  if (daemon && daemon.exitCode === null) { daemon.kill("SIGTERM"); await sleep(1500); if (daemon.exitCode === null) daemon.kill("SIGKILL"); }
  await fs.rm(root, { recursive: true, force: true });
}
