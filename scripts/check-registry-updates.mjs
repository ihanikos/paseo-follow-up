// End-to-end proof for invariants 468 and 469, with Follow-up's real installer: a copy installed from Paseo's plugin list
// gets only the versions that list has reviewed, goes back from a bad one and returns to the list, and moves to npm only
// when asked.
//
// An isolated Paseo daemon (never the user's) with a fake npm registry and a fake Paseo plugin registry
// (PASEO_PLUGIN_REGISTRY) serving builds of this tree. In order:
//   1. `paseo plugin install tomgrin10/follow-up` installs the list's version (9.0.0), with synthetic tracked workspaces and a
//      setting changed through the plugin's own settings. npm is already ahead (9.5.0) and is never offered.
//   2. The list moves to 9.0.1: Install now installs it through Paseo; still a plugin-list copy.
//   3. The list moves to 9.0.2, which is broken: it goes back to 9.0.1 through npm. With Install automatically on,
//      checks don't bring 9.0.2 back.
//   4. The list moves to 9.0.3: Install automatically brings the copy back to the list.
//   5. The list can't be read: nothing is known, npm's 9.5.0 isn't offered. Beta is refused.
//   6. Move to npm installs 9.5.0 from npm. 7. An ordinary npm update to 9.5.1 (the path npm installs always took).
//   8. Reviewed versions only on that npm copy: the list's older 9.0.3 is never installed; its 9.6.0 brings the copy back.
//   9. The copy is replaced by a local folder install: the update controls show, disabled, with the command.
// The setting and the tracked work must be there after every step.
//
//   npx tsx scripts/check-registry-updates.mjs [--real-watch] [--keep]
//   PLAYWRIGHT_CORE=<playwright-core dir> CHROMIUM=<chrome> npx tsx scripts/check-registry-updates.mjs --renders-only [--state <name>] [--shots <dir>]
//
// About 8 minutes (FOLLOW_UP_UPDATES_FAST: 60 s watch, 90 s quiet). --real-watch keeps the shipped ten-minute watch and
// five-minute quiet window: about an hour. --renders-only draws Settings → General in every plugin-list state, from
// invented views (follow.updates' demo file), at 1440, 900 and 390 wide, light and dark. Run it through harness-slot.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, writeFile, rm, cp } from "node:fs/promises";
import { existsSync, openSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fakeRegistry } from "./fake-registry.mjs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createPaseoApi } from "@getpaseo/client";
import { freePort } from "./free-port.mjs";
import { harness, spawnDaemon } from "./harness.mjs";
import { harnessEnv, harnessConfig } from "./harness-env.mjs";
import { launchBrowser } from "./harness-browser.mjs";
import { openHome } from "./ui-home.mjs";
await harness();

const exec = promisify(execFile);
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const keep = process.argv.includes("--keep");
const rendersOnly = process.argv.includes("--renders-only");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const say = line => console.log(`[${new Date().toISOString().slice(11, 19)}] ${line}`);
const NAME = "paseo-follow-up", ID = "follow-up", REGISTRY_ID = "tomgrin10/follow-up";
const realWatch = process.argv.includes("--real-watch");
const BASE = "9.0.0", GOOD = "9.0.1", BAD = "9.0.2", NEXT = "9.0.3", NPM = "9.5.0", NPM_NEXT = "9.5.1", LIST_NEXT = "9.6.0";
/** How long an update may take to end its watch, with room for the install. */
const WATCHED = (realWatch ? 14 : 5) * 60_000;
const tree = resolve(arg("tree", "."));

const root = await mkdtemp(join(tmpdir(), "follow-registry-"));
const home = join(root, "home"), fixture = join(root, "fixture"), build = join(root, "build");
const shots = resolve(arg("shots", join(root, "shots")));
const dataDir = join(home, "plugin-data", ID);

// ── Tarballs: this tree at each version; `broken` makes the worker report a load error ──
const tarballs = new Map();
const describe = bytes => ({ bytes, integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`, shasum: createHash("sha1").update(bytes).digest("hex") });
async function packTree() {
  const packed = JSON.parse((await exec("npm", ["pack", "--json", "--pack-destination", build], { cwd: tree, timeout: 180_000, maxBuffer: 8 << 20 })).stdout)[0];
  const out = join(build, "tree"); await mkdir(out, { recursive: true });
  await exec("tar", ["-xzf", join(build, packed.filename), "-C", out]);
  return join(out, "package");
}
async function variant(source, version, broken) {
  const dir = join(build, `${version}${broken ? "-broken" : ""}`); await cp(source, join(dir, "package"), { recursive: true });
  const pkg = JSON.parse(await readFile(join(dir, "package/package.json"), "utf8")); pkg.version = version;
  await writeFile(join(dir, "package/package.json"), JSON.stringify(pkg, null, 2));
  if (broken) {
    const entry = join(dir, "package/index.server.ts"); const text = await readFile(entry, "utf8");
    const patched = text.replace("let loadError: string | null = null;", "let loadError: string | null = \"Broken on purpose by scripts/check-registry-updates.mjs.\";");
    assert.notEqual(patched, text, "the broken build patches loadError");
    await writeFile(entry, patched);
  }
  const file = join(build, `${version}${broken ? "-broken" : ""}.tgz`);
  await exec("tar", ["-czf", file, "-C", dir, "package"]);
  return describe(await readFile(file));
}

// ── Fake npm registry and fake Paseo plugin registry ──
const tags = { latest: BASE };
const pin = { version: BASE };
let registryUrl = "";
const registry = fakeRegistry({ name: NAME, registryId: REGISTRY_ID, tarballs, tags, pin, base: () => registryUrl });

// ── Daemon ──
let daemon = null, client = null, browser = null;
const port = await freePort(); const url = `ws://127.0.0.1:${port}/ws`;
const regPort = await freePort(); registryUrl = `http://127.0.0.1:${regPort}/`;
const env = harnessEnv(root, { home, set: { PASEO_DAEMON_URL: url, PASEO_RELAY_ENABLED: "false", PASEO_WEB_UI_ENABLED: "true",
  npm_config_registry: registryUrl, npm_config_cache: join(root, "npm-cache"), npm_config_prefer_online: "true", npm_config_audit: "false", npm_config_fund: "false", npm_config_update_notifier: "false",
  PASEO_PLUGIN_REGISTRY: registryUrl.replace(/\/+$/, ""), ...(realWatch ? {} : { FOLLOW_UP_UPDATES_FAST: "1" }), ...(rendersOnly ? { FOLLOW_UP_UPDATES_DEMO: "1" } : {}), FOLLOW_UP_TOOL_PROVIDERS: "followup-fixture" }, strip: ["NPM_CONFIG_REGISTRY"] });
const cli = async (...args) => JSON.parse((await exec("paseo", ["--home", home, "--json", ...args], { env, timeout: 300_000, maxBuffer: 8 << 20 })).stdout);
const own = async () => (await client.listPlugins()).find(p => p.id === ID) ?? null;
const shape = row => row ? { status: row.status, version: row.installation?.currentRevision ?? null, registry: row.installation?.identity?.registry?.id ?? null, kind: row.installation?.identity?.kind ?? row.source ?? null } : null;
const events = () => { try { return readFileSync(join(dataDir, "updates.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const call = (method, input = {}) => client.invokePluginRpc(ID, method, input);
async function until(label, test, ms) {
  say(`waiting: ${label}`);
  for (const end = Date.now() + ms; Date.now() < end; await sleep(2_000)) { const v = await test().catch(() => null); if (v) return v; }
  throw new Error(`timed out: ${label}\nevents: ${JSON.stringify(events())}\nplugin: ${JSON.stringify(shape(await own().catch(() => null)))}`);
}
async function connect() {
  await client?.close().catch(() => {});
  client = new DaemonClient({ url, clientId: "follow-registry-check", clientType: "cli", reconnect: { enabled: true }, suppressSendErrors: true }); await client.connect();
}

// ── Renders: Settings → General's Updates part ──
const VIEWPORTS = [["1440", { width: 1440, height: 1100 }], ["panel", { width: 900, height: 1100 }], ["phone", { width: 390, height: 844 }]];
/** General is on screen (its first setting shows), then the fold with the rest opens: the What's new switch is in it. */
const general = page => page.getByText("When a new version is out", { exact: true }).filter({ visible: true }).first();
async function openUpdatesFold(page) {
  await general(page).waitFor({ timeout: 60_000 });
  const fold = page.getByRole("button", { name: / versions · / }).filter({ visible: true }).first();
  await fold.waitFor({ timeout: 30_000 });
  if (await fold.getAttribute("aria-expanded") !== "true") await fold.click();
  await page.getByText("Show What's new after updates", { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
}
async function renderGeneral(name, act = null) {
  if (!browser) return [];
  const serverId = (await readFile(join(home, "server-id"), "utf8")).trim();
  const out = [];
  for (const scheme of ["light", "dark"]) for (const [label, vp] of VIEWPORTS) {
    const phone = label === "phone";
    const context = await browser.newContext({ viewport: vp, colorScheme: scheme, deviceScaleFactor: 1, });
    const page = await context.newPage();
    try {
      // As scripts/check-move.mjs: the plugin list first (the app settles its host), then Follow-up's screen.
      await page.goto(`http://127.0.0.1:${port}/settings/hosts/${serverId}/plugins`);
      await page.getByText("Plugin source", { exact: true }).first().waitFor({ timeout: 60_000 }).catch(() => {});
      await page.goto(`http://127.0.0.1:${port}/settings/hosts/${serverId}/plugins/${ID}/projects`);
      // Desktop says "Back to plugins"; a phone shows only an arrow over Follow-up's category list.
      await page.getByText("Back to plugins", { exact: true }).filter({ visible: true }).or(page.getByRole("button", { name: "General", exact: true }).filter({ visible: true })).first().waitFor({ timeout: 60_000 });
      // Phones open Follow-up's screen on its category list: General is its first row, after "Back to plugins".
      if (!(await general(page).isVisible().catch(() => false))) {
        await page.waitForTimeout(2_000);
        // The General row's summary ("Follow-up 9.0.0 · …") opens it; try a few times while the list settles.
        for (let i = 0; i < 4 && !(await general(page).isVisible().catch(() => false)); i++) {
          // As screenshots.mjs's openSettingsAt: the category row is a button named by its title.
          const row = page.getByRole("button", { name: "General", exact: true }).filter({ visible: true }).first();
          const how = i === 0 ? {} : i === 1 ? { force: true } : null;
          await (how ? row.click({ timeout: 10_000, ...how }) : row.evaluate(el => el.click())).catch(e => say(`General click ${i}: ${String(e.message).split("\n")[0]}`));
          say(`after click ${i}: ${page.url()} buttons ${JSON.stringify(await page.getByRole("button").filter({ visible: true }).allInnerTexts().catch(() => []))}`.slice(0, 600));
          await page.waitForTimeout(2_000);
        }
      }
      await openUpdatesFold(page);
      // The Updates section's title sits right above the status card: start the shot there.
      await page.getByText("Updates", { exact: true }).filter({ visible: true }).first().scrollIntoViewIfNeeded();
      await page.evaluate(() => { const el = [...document.querySelectorAll("div")].find(d => d.childElementCount === 0 && d.textContent === "Updates"); el?.scrollIntoView({ block: "start" }); });
      if (act) { await act(page); await page.getByTestId("follow-up-npm-move").waitFor({ timeout: 10_000 }); }
      await page.mouse.move(0, 0); await page.waitForTimeout(1_200);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      const file = join(shots, `${name}-${label}-${scheme}.png`);
      await page.screenshot({ path: file });
      out.push({ file, overflow });
      say(`render ${file}${overflow ? " (OVERFLOW)" : ""}`);
    } catch (e) {
      await page.screenshot({ path: join(shots, `${name}-${label}-${scheme}-FAILED.png`) }).catch(() => {});
      say(`page text: ${JSON.stringify((await page.evaluate(() => document.body.innerText).catch(() => "")).slice(0, 2000))}`);
      throw e;
    } finally { await context.close(); }
  }
  return out;
}

/** Home with its line about a bad version that is still installed. */
async function renderHome(name) {
  const serverId = (await readFile(join(home, "server-id"), "utf8")).trim();
  const out = [];
  for (const scheme of ["light", "dark"]) for (const [label, vp] of VIEWPORTS) {
    const context = await browser.newContext({ viewport: vp, colorScheme: scheme, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const file = join(shots, `${name}-${label}-${scheme}.png`);
    try {
      await openHome(page, { origin: `http://127.0.0.1:${port}`, serverId, timeout: 60_000 });
      await page.getByText(/had a problem and is still installed/).filter({ visible: true }).first().waitFor({ timeout: 60_000 });
      await page.mouse.move(0, 0); await page.waitForTimeout(1_200);
      await page.screenshot({ path: file });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      out.push({ file, overflow }); say(`render ${file}${overflow ? " (OVERFLOW)" : ""}`);
      // Its button opens Settings → General, where the reason is.
      await page.getByRole("button", { name: "Open Settings", exact: true }).filter({ visible: true }).first().click();
      await openUpdatesFold(page);
    } catch (e) { await page.screenshot({ path: file.replace(/\.png$/, "-FAILED.png") }).catch(() => {}); throw e; } finally { await context.close(); }
  }
  return out;
}

const result = { steps: [], renders: {} };
const step = (name, detail = {}) => { result.steps.push({ name, ...detail }); say(`ok: ${name} ${JSON.stringify(detail)}`); };
try {
  await Promise.all([home, fixture, build, shots].map(p => mkdir(p, { recursive: true })));
  await new Promise(r => registry.listen(regPort, "127.0.0.1", r));
  const source = await packTree();
  tarballs.set(BASE, await variant(source, BASE, false));
  if (!rendersOnly) {
    for (const v of [GOOD, BAD, NEXT, NPM, NPM_NEXT, LIST_NEXT]) tarballs.set(v, await variant(source, v, v === BAD));
    tags.latest = NPM; // npm is ahead from the start
  }
  say(`registry ${registryUrl}: ${[...tarballs.keys()].join(", ")}`);

  await writeFile(join(home, "config.json"), JSON.stringify(harnessConfig({ port, mcp: true, webUi: true })));
  await writeFile(join(fixture, "paseo-plugin.json"), JSON.stringify({ id: "followup-fixture", requirements: { paseo: ">=0.11.0" } }));
  await writeFile(join(fixture, "index.server.ts"), await readFile("scripts/fixture-provider.ts", "utf8"));
  const log = openSync(join(root, "daemon.log"), "a");
  daemon = spawnDaemon(["daemon", "run", "--home", home], { env, stdio: ["ignore", log, log] });
  for (let i = 0; i < 160; i++) { try { await cli("workspace", "ls"); break; } catch { assert.equal(daemon.exitCode, null, "isolated daemon exited"); if (i === 159) throw new Error("isolated daemon did not start"); await sleep(250); } }
  await connect();
  await cli("plugin", "install", fixture);

  // 1. The registry install.
  await cli("plugin", "install", REGISTRY_ID);
  const installed = shape(await own());
  assert.deepEqual([installed.status, installed.version, installed.registry], ["running", BASE, REGISTRY_ID], "installed from the plugin registry");
  await until("the worker answers", async () => (await call("follow.updates")).version === BASE, 120_000);
  // Skip setup so Settings shows plainly; synthetic tracked work and a plugin-settings marker.
  await call("follow.set-onboarding", { action: "skip" }).catch(e => say(`setup skip: ${e.message}`));
  await call("follow.set-follow-settings", { enable_follow_every: false }).catch(() => undefined);
  const api = createPaseoApi(client);
  const spaces = [];
  for (const title of ["acme-checkout-rollout", "acme-billing-migration"]) {
    const dir = join(root, "projects", title); await mkdir(dir, { recursive: true });
    const w = await api.workspaces.create({ title, source: { kind: "directory", path: dir } });
    await w.agents.create({ config: { provider: "followup-fixture/fixture", model: "fixture", modeId: "default" }, title: `${title} agent` });
    spaces.push(w);
    await call("follow.activate", { workspaceId: w.id });
  }
  const tracked = async () => (await call("follow.list", {})).workspaces.map(w => w.id).sort();
  const before = await tracked();
  assert.equal(before.length, 2);
  const display = () => call("settings.display.read");
  const first = await display();
  await call("settings.display.write", { revision: first.revision, values: { ...first.values, enable_follow_up_sidebar_row: false } });
  const intact = async label => {
    assert.deepEqual(await tracked(), before, `${label}: the same tracked workspaces`);
    assert.equal((await display()).values.enable_follow_up_sidebar_row, false, `${label}: the changed setting is still there`);
    const notes = await call("follow.release-notes");
    assert.ok(notes.version && Array.isArray(notes.notes), `${label}: What's new answers`);
    return { tracked: before.length, notes: notes.notes.length };
  };
  await call("follow.set-updates", { mode: "notify", channel: "stable" });
  let view = await call("follow.updates", { check: "manual" });
  assert.deepEqual([view.installKind, view.phase.kind, view.catalog?.parked], ["registry", "current", false], "npm being ahead offers nothing");
  await assert.rejects(call("follow.install-update", { version: NPM, anyway: true }), /plugin list/);
  step("1 plugin-list install; npm's newer version isn't offered", { plugin: installed });
  const runs = async (version, from) => { const r = shape(await own()); return r?.status === "running" && r.version === version && r.kind === "npm" && r.registry === (from === "list" ? REGISTRY_ID : null) && r; };
  const done = (to, event) => until(`${to} ${event}`, async () => events().find(e => e.to === to && e.event === event), WATCHED);
  const answers = version => until(`the worker answers on ${version}`, async () => { const v = await call("follow.updates"); return v.version === version && v; }, 180_000);
  const watched = to => { const at = event => events().filter(e => e.to === to && e.event === event).at(-1)?.at; return Math.round((at("updated") - at("installing")) / 1000); };
  /** A check, once the five seconds that fold a double press are over. */
  const check = async () => { await sleep(5_500); return call("follow.updates", { check: "manual" }); };

  if (rendersOnly) {
    const { chromium } = createRequire(join(process.env.PLAYWRIGHT_CORE ?? "", "package.json"))("playwright-core");
    browser = await launchBrowser(chromium, { executablePath: process.env.CHROMIUM, headless: true });
    const demo = { version: "2.11.0", installKind: "registry", mode: "notify", channel: "stable", catalog: { parked: false, savedBeta: false }, checkedAt: "-120000", nextCheckAt: "+21000000", registryError: null, pendingNotes: [], history: [], notice: null };
    const failed = { kind: "rolled-back", version: "2.12.0", from: "2.11.0", reason: "It reported an error: the inbox file couldn't be read.", at: "-600000" };
    const states = {
      "up-to-date": { phase: { kind: "current" } },
      available: { phase: { kind: "available", version: "2.12.0", publishedAt: null } },
      "went-back": { installKind: "npm", catalog: { parked: true, savedBeta: false }, phase: failed },
      "still-installed": { version: "2.12.0", phase: { kind: "current", problem: "It reported an error: the inbox file couldn't be read. Follow-up couldn't go back to 2.11.0: npm didn't answer for 2.11.0." } },
      "home-still-installed": { version: "2.12.0", phase: { kind: "current", problem: "It reported an error: the inbox file couldn't be read. Follow-up couldn't go back to 2.11.0: npm didn't answer for 2.11.0." }, notice: { id: "still-installed:2.12.0", kind: "rolled-back", version: "2.12.0", from: null, stayed: true } },
      "list-unreadable": { phase: { kind: "current" }, registryError: "Couldn't reach Paseo's plugin list.", checkedAt: "-25200000" },
      "move-to-npm": { phase: { kind: "current" } },
      npm: { installKind: "npm", catalog: null, phase: { kind: "current" }, channels: { stable: "2.11.0", beta: null } },
    };
    for (const [name, state] of Object.entries(states).filter(([name]) => !arg("state") || name === arg("state"))) {
      await writeFile(join(dataDir, "updates-demo.json"), JSON.stringify({ ...demo, ...state }));
      result.renders[name] = name.startsWith("home-") ? await renderHome(name) : await renderGeneral(name, name === "move-to-npm" ? page => page.getByRole("button", { name: "Move to npm", exact: true }).filter({ visible: true }).first().click() : null);
    }
    await rm(join(dataDir, "updates-demo.json"), { force: true });
  } else {
    // 2. A reviewed update.
    pin.version = GOOD;
    view = await check();
    assert.deepEqual([view.phase.kind, view.phase.version], ["available", GOOD]);
    await call("follow.install-update", { version: GOOD, anyway: true });
    await done(GOOD, "updated");
    assert.ok(await runs(GOOD, "list"), "still a plugin-list copy");
    await answers(GOOD);
    step("2 reviewed update, still from the plugin list", { plugin: shape(await own()), seconds: watched(GOOD), ...await intact("after the update") });

    // 3. A broken reviewed version; then Install automatically, which must not bring it back.
    pin.version = BAD;
    await check();
    await call("follow.install-update", { version: BAD, anyway: true });
    await done(BAD, "rolled-back");
    await until("the old version runs from npm", () => runs(GOOD, "npm"), 180_000);
    view = await answers(GOOD);
    assert.deepEqual([view.phase.kind, view.phase.version, view.catalog], ["rolled-back", BAD, { parked: true, savedBeta: false }]);
    const back = await intact("after going back");
    await call("follow.set-updates", { mode: "auto" });
    for (let i = 0; i < 4; i++) await check();
    // Longer than the quiet window: an update that could install would have by now.
    await sleep(realWatch ? 6 * 60_000 : 100_000);
    await check();
    assert.equal(events().filter(e => e.to === BAD && e.event === "installing").length, 1, "the bad version isn't installed again");
    assert.ok(await runs(GOOD, "npm"));
    await assert.rejects(call("follow.install-update", { version: BAD, anyway: true }), /already failed on this copy/);
    step("3 the broken version went back through npm, and isn't tried again", { plugin: shape(await own()), reason: events().find(e => e.to === BAD && e.event === "rolled-back").reason, ...back });

    // 4. The next reviewed version, on its own.
    pin.version = NEXT;
    await check();
    await until("Install automatically picks it up", async () => events().some(e => e.to === NEXT && e.event === "installing"), (realWatch ? 9 : 4) * 60_000);
    await done(NEXT, "updated");
    assert.ok(await runs(NEXT, "list"), "a plugin-list copy again");
    view = await answers(NEXT);
    assert.deepEqual(view.catalog, { parked: false, savedBeta: false });
    assert.ok(!existsSync(join(dataDir, "catalog-home.json")), "no mark left");
    step("4 the next reviewed version brought it back to the plugin list by itself", { plugin: shape(await own()), seconds: watched(NEXT), ...await intact("after the return") });

    // 5. The list can't be read; Beta is refused.
    await call("follow.set-updates", { mode: "notify" });
    pin.version = "none";
    view = await check();
    // The line about the update just made may still show; nothing is offered.
    assert.ok(["current", "updated"].includes(view.phase.kind), JSON.stringify(view.phase));
    assert.deepEqual(view.channels, { stable: null, beta: null });
    assert.ok(view.registryError, "and it says why");
    await assert.rejects(call("follow.set-updates", { channel: "beta" }), /no betas/);
    step("5 an unreadable list means nothing is known; Beta refused", { error: view.registryError });
    pin.version = NEXT;

    // 6. Move to npm, asked for.
    await call("follow.install-update", { npm: true });
    await done(NPM, "updated");
    assert.ok(await runs(NPM, "npm"));
    view = await answers(NPM);
    assert.ok(!view.catalog, "an npm install like any other");
    step("6 moved to npm when asked", { plugin: shape(await own()), seconds: watched(NPM), ...await intact("after the move") });

    // 7. The ordinary npm path.
    tags.latest = NPM_NEXT;
    view = await check();
    assert.deepEqual([view.phase.kind, view.phase.version], ["available", NPM_NEXT]);
    await call("follow.install-update", { version: NPM_NEXT, anyway: true });
    await done(NPM_NEXT, "updated");
    assert.ok(await runs(NPM_NEXT, "npm"));
    assert.equal(events().find(e => e.to === NPM_NEXT && e.event === "installing")?.switch, undefined, "in place");
    await answers(NPM_NEXT);
    step("7 npm update in place (unchanged path)", { plugin: shape(await own()), seconds: watched(NPM_NEXT), ...await intact("after the npm update") });

    // 8. The way back, asked for on an npm copy. The list is behind (9.0.3): nothing is downgraded.
    view = await call("follow.set-updates", { reviewed_only: true });
    assert.deepEqual([view.phase.kind === "available", view.channels.stable, view.catalog], [false, NEXT, { parked: true, savedBeta: false }]);
    await assert.rejects(call("follow.install-update", { version: NEXT, anyway: true }));
    assert.ok(await runs(NPM_NEXT, "npm"), "no downgrade");
    pin.version = LIST_NEXT;
    view = await check();
    assert.deepEqual([view.phase.kind, view.phase.version], ["available", LIST_NEXT]);
    await call("follow.install-update", { version: LIST_NEXT, anyway: true });
    await done(LIST_NEXT, "updated");
    assert.ok(await runs(LIST_NEXT, "list"), "a plugin-list copy again");
    view = await answers(LIST_NEXT);
    assert.deepEqual(view.catalog, { parked: false, savedBeta: false });
    step("8 Reviewed versions only: no downgrade, then the next reviewed version came from the list", { plugin: shape(await own()), seconds: watched(LIST_NEXT), ...await intact("after the way back") });
  }

  // 9. A local folder install: the controls show, disabled, with the command.
  await cli("plugin", "remove", ID);
  await cli("plugin", "install", source);
  await until("the folder install answers", async () => (await call("follow.updates")).installKind === "directory", 180_000);
  view = await call("follow.updates");
  step("9 local folder install", { kind: view.installKind });
  for (const r of Object.values(result.renders).flat()) assert.equal(r.overflow, false, `${r.file}: no horizontal overflow`);
  result.ok = true;
  result.shots = shots;
  console.log(JSON.stringify(result, null, 2));
} catch (error) { process.exitCode = 1; console.error(error); } finally {
  await browser?.close().catch(() => {});
  await client?.close().catch(() => {});
  if (daemon) { daemon.kill("SIGTERM"); await sleep(3_000); if (daemon.exitCode === null) daemon.kill("SIGKILL"); }
  registry.close();
  if (!keep) await rm(root, { recursive: true, force: true }).catch(() => {}); else say(`kept ${root}`);
}
