// Invariants 468 and 469: every install method gets updates, or says plainly why not.
//  - 468 `registry-installs-update-from-npm`: an install from Paseo's plugin list (the registry) checks npm, offers the
//    beta channel, installs automatically or on Install now, and rolls back, like an npm install. Paseo updates a
//    registry install only to the list's reviewed pin, so Follow-up's installer reinstalls it from npm with the same id,
//    its plugin settings and its data; a failed switch puts the registry install back.
//  - 469 `updates-never-hidden`: an install Follow-up can't update (a Git checkout, a local folder, an unknown source)
//    still shows the update controls, disabled, with one line on why and the command that fixes it.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { rm, fileTempDir } from "./support/store-temp-dir";
import { join } from "node:path";
import { Updater, type InstallJob } from "../server/updater";
import { EMPTY_SNAPSHOT, type RegistrySnapshot } from "../server/update-registry";
import { run } from "../server/update-watchdog.mjs";
import type { UpdatesFile } from "../server/updates";
import type { InstallKind } from "../shared/changelog";
import { REINSTALL_COMMAND, copyCommand, generalSummary, selfUpdates, sourceLine, statusCopy, switchLine, updatesDisabledHint, type UpdatesView } from "../shared/updates";

const INTEGRITY = "sha512-kM/c8bZm2HxcQQMwaiSMYCyjq+HTquHiLEbam/EyTedfZ9H+os1VcSNtQecqKxvKA/LyO+rOzm8ShRSOSy/QVQ==";
const REGISTRY = { url: "https://plugins.example.test", id: "acme/follow-up" };

async function rig(kind: InstallKind, o: { id?: string; file?: UpdatesFile } = {}) {
  const directory = fileTempDir("registry-updates-");
  let file: UpdatesFile = o.file ?? {};
  const now = 1_000_000_000_000;
  const asked: string[] = [];
  const spawned: InstallJob[] = [];
  let alive = false;
  const published: RegistrySnapshot = { ...EMPTY_SNAPSHOT, etag: "x", checkedAt: now, okAt: now, tags: { latest: "3.1.0", beta: "3.2.0-beta.2" }, versions: ["3.0.0", "3.1.0", "3.2.0-beta.2"] };
  let snap: RegistrySnapshot = EMPTY_SNAPSHOT;
  const updater = new Updater({
    directory, read: async () => file, write: async next => { file = next; },
    self: async () => ({ id: o.id ?? "follow-up", path: "/x", version: "3.0.0", installKind: kind, status: "running", error: null, registry: kind === "registry" ? REGISTRY : null }),
    registry: { check: async reason => { asked.push(reason); snap = { ...published }; return snap; }, snapshot: async () => snap },
    provenance: async v => ({ ok: true, version: v, integrity: INTEGRITY, tarball: `https://r/${v}.tgz`, workflow: "w@t", publishedAt: null }),
    busy: async () => [],
    spawn: async job => { if (alive) return false; spawned.push(job); alive = true; return true; },
    installerAlive: async () => alive,
    now: () => now, setTimer: () => null, clearTimer: () => undefined,
  });
  return { updater, asked, spawned, get file() { return file; } };
}

test("468: a registry install checks npm and offers both channels", async () => {
  const r = await rig("registry", { file: { mode: "notify" } });
  await r.updater.check("manual");
  assert.deepEqual(r.asked, ["manual"], "Check now asks npm for a registry install");
  const view = await r.updater.view();
  assert.equal(view.installKind, "registry");
  assert.deepEqual(view.phase, { kind: "available", version: "3.1.0", publishedAt: null });
  assert.deepEqual(view.channels, { stable: "3.1.0", beta: "3.2.0-beta.2" });
  assert.notEqual(view.nextCheckAt, null, "a registry install is on the six-hour schedule");
  assert.equal(view.notice?.kind, "available", "a newer stable earns Home's line, as for npm");
  await r.updater.setSettings({ channel: "beta" });
  assert.deepEqual((await r.updater.view()).phase, { kind: "available", version: "3.2.0-beta.2", publishedAt: null }, "the beta channel works");
});

test("468: Install now on a registry install starts the installer with the switch to npm", async () => {
  const r = await rig("registry", { file: { mode: "notify" } });
  await r.updater.check("manual");
  await r.updater.install("3.1.0");
  assert.equal(r.spawned.length, 1);
  assert.equal(r.spawned[0]!.to, "3.1.0");
  assert.deepEqual(r.spawned[0]!.registry, REGISTRY, "the job carries where it came from, so a rollback can put it back");
});

test("468: Install automatically installs on a registry install too", async () => {
  const r = await rig("registry", { file: { mode: "auto" } });
  await r.updater.check("manual");
  assert.equal(r.file.ready?.version, "3.1.0", "it waits for the quiet window like an npm install");
  assert.equal((await r.updater.view()).phase.kind, "waiting");
});

test("468: an npm install's job carries no registry (unchanged)", async () => {
  const r = await rig("npm", { file: { mode: "notify" } });
  await r.updater.check("manual");
  await r.updater.install("3.1.0");
  assert.equal(r.spawned[0]!.registry ?? null, null);
});

test("468: a registry install still under 1.x's id moves first, and never switches before", async () => {
  const r = await rig("registry", { id: "paseo-followup-legacy", file: { mode: "auto" } });
  await r.updater.check("manual");
  assert.deepEqual(r.spawned, []);
  await assert.rejects(r.updater.install("3.1.0"), /new plugin id/);
});

test("469: git, local folder and unknown installs: never checked, never installed, and the error says how to fix it", async () => {
  for (const kind of ["git", "directory", "unknown"] as const) {
    const r = await rig(kind, { file: { mode: "auto" } });
    await r.updater.check("manual");
    assert.deepEqual(r.asked, [], kind);
    await assert.rejects(r.updater.install("3.1.0"), (e: Error) => e.message.includes(REINSTALL_COMMAND), kind);
  }
});

const view = (kind: InstallKind, patch: Partial<UpdatesView> = {}): UpdatesView => ({ version: "3.0.0", installKind: kind, mode: "notify", modeChosen: true, channel: "stable", enable_whats_new: true,
  channels: { stable: "3.1.0", beta: null }, checkedAt: 0, nextCheckAt: null, registryError: null, phase: { kind: "available", version: "3.1.0", publishedAt: null }, pendingNotes: [], history: [], notice: null, ...patch });

test("468: the registry install's status card is the npm one, and one line says what installing changes", () => {
  assert.equal(selfUpdates("npm"), true);
  assert.equal(selfUpdates("registry"), true);
  const card = statusCopy(view("registry"), 0);
  assert.deepEqual([card.title, card.primary], ["Update available: 3.1.0", "install"]);
  assert.equal(generalSummary(view("registry")), "Update available · 3.1.0");
  const line = sourceLine(view("registry"));
  assert.match(line ?? "", /Paseo's plugin list/);
  assert.match(line ?? "", /npm/);
  assert.match(line ?? "", /settings and data stay/);
  assert.equal(sourceLine(view("npm")), null, "an npm install has nothing to explain");
  assert.match(switchLine("registry") ?? "", /^This copy came from Paseo's plugin list\. The first update switches it to npm, so later versions don't wait for the list's review\.$/);
  for (const k of ["npm", "git", "directory", "unknown", undefined] as const) assert.equal(switchLine(k), null, String(k));
  assert.equal(copyCommand("3.1.0", "registry"), "paseo plugin remove follow-up && paseo plugin install npm:paseo-follow-up@3.1.0", "Paseo refuses --version for a registry install");
  assert.equal(copyCommand("3.1.0"), "paseo plugin update follow-up --version 3.1.0");
  for (const k of ["registry", "npm"] as const) assert.doesNotMatch(JSON.stringify(statusCopy(view(k), 0)), /checkout/, `${k}: never the checkout text`);
});

test("469: an install that can't update itself says why and how, and never 'managed by your checkout'", () => {
  for (const [kind, from] of [["git", /Git checkout/], ["directory", /local folder/], ["unknown", /source Follow-up can't tell/]] as const) {
    assert.equal(selfUpdates(kind), false);
    const card = statusCopy(view(kind), 0);
    assert.match(card.detail, from, kind);
    assert.ok(card.detail.includes(REINSTALL_COMMAND), `${kind}: the card names the command`);
    assert.ok(card.secondary.includes("copy-reinstall"), `${kind}: and copies it`);
    assert.doesNotMatch(card.title + card.detail, /managed by your checkout/);
    assert.match(updatesDisabledHint(view(kind)), /npm or from Paseo's plugin list/, kind);
    assert.doesNotMatch(generalSummary(view(kind)), /checkout/);
  }
  assert.match(REINSTALL_COMMAND, /^paseo plugin remove follow-up && paseo plugin install npm:paseo-follow-up$/);
});

test("469: Settings → General and setup render the controls disabled for an install that can't update, never hidden", async () => {
  const source = await readFile(new URL("../client/updates.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /managed by your checkout/, "the old wrong text is gone");
  assert.doesNotMatch(source, /installKind === "npm" && <>/, "the mode and channel selects aren't hidden behind npm");
  // Disabled by the install alone: a save in flight never disables them (a-click-draws-in-its-frame).
  assert.equal(source.match(/disabled=\{!updatable\}/g)?.length, 4, "the mode and channel selects and the setup cards are disabled instead");
});

// ── The installer's switch from the registry to npm ────────────────────────────────────────────────────────────────

function switchDaemon(o: { failNpm?: "install" | "load"; failRegistry?: boolean; integrity?: string; settingsRoot: string }) {
  const calls: string[] = [];
  let row: { kind: "registry" | "npm"; version: string } | null = { kind: "registry", version: "3.0.0" };
  const client = {
    removePlugin: async (id: string) => { calls.push(`remove ${id}`); row = null; await rm(join(o.settingsRoot, id), { recursive: true, force: true }); },
    installPluginSource: async ({ source }: { source: string }) => {
      calls.push(`install ${source}`);
      if (row) throw new Error(`Plugin ID "follow-up" is already configured; choose another ID with --id`);
      if (source.startsWith("npm:")) { if (o.failNpm === "install") throw new Error("npm ERR! 404"); row = { kind: "npm", version: source.split("@").pop()! }; }
      else { if (o.failRegistry) throw new Error("registry down"); row = { kind: "registry", version: "3.0.0" }; }
      return {};
    },
    listPlugins: async () => row ? [{ id: "follow-up", path: `/home/plugins/follow-up/0e9b7c1a-6a1d-4d3b-9b8f-2f6c1d2e3a4b/node_modules/paseo-follow-up`, status: o.failNpm === "load" && row.kind === "npm" ? "failed" : "running", error: o.failNpm === "load" && row.kind === "npm" ? "SyntaxError" : undefined,
      installation: { identity: row.kind === "registry" ? { kind: "npm", registry: REGISTRY, packageName: "paseo-follow-up" } : { kind: "npm", packageName: "paseo-follow-up" }, currentRevision: row.version } }] : [],
    close: async () => undefined,
  };
  return { client, calls, get row() { return row; } };
}

async function switchJob(o: Parameters<typeof switchDaemon>[0] extends infer _ ? { failNpm?: "install" | "load"; failRegistry?: boolean; integrity?: string } : never) {
  const directory = fileTempDir("switch-");
  const settingsRoot = join(directory, "plugin-settings");
  await mkdir(join(settingsRoot, "follow-up"), { recursive: true });
  await writeFile(join(settingsRoot, "follow-up", "display.json"), JSON.stringify({ home_sort: "recent" }));
  const d = switchDaemon({ ...o, settingsRoot });
  let now = 1_000;
  const job = { directory, pluginId: "follow-up", from: "3.0.0", to: "3.1.0", integrity: INTEGRITY, tarball: "https://r/3.1.0.tgz", clientEntry: "", daemon: {}, registry: REGISTRY, packageName: "paseo-follow-up", settingsRoot };
  const io = { connect: async () => d.client, now: () => now, integrityOf: async () => o.integrity ?? INTEGRITY,
    sleep: async (ms: number) => { now += ms; if (d.row?.kind === "npm" && now < 30_000) await writeFile(join(directory, "heartbeat.json"), JSON.stringify({ version: "3.1.0", at: now, error: null })); } };
  const result = await run(job, io);
  const events = (await readFile(join(directory, "updates.jsonl"), "utf8")).trim().split("\n").map(l => JSON.parse(l));
  const settings = existsSync(join(settingsRoot, "follow-up", "display.json")) ? JSON.parse(await readFile(join(settingsRoot, "follow-up", "display.json"), "utf8")) : null;
  return { result, events, calls: d.calls, row: d.row, settings };
}

test("468 installer: a registry install switches to npm at the checked version, keeping its plugin settings", async () => {
  const s = await switchJob({});
  assert.equal(s.result, "updated");
  assert.deepEqual(s.calls, ["remove follow-up", "install npm:paseo-follow-up@3.1.0"]);
  assert.deepEqual(s.row, { kind: "npm", version: "3.1.0" });
  assert.deepEqual(s.settings, { home_sort: "recent" }, "Paseo deletes a removed plugin's settings; the installer puts them back");
  assert.deepEqual(s.events.map(e => e.event), ["installing", "applied", "updated"]);
  assert.equal(s.events[0].switch, "registry-to-npm");
  assert.match(s.events.at(-1).reason, /now installed from npm/i, "history says it once");
});

test("468 installer: a switched version that fails probation goes back to the registry install", async () => {
  const s = await switchJob({ failNpm: "load" });
  assert.equal(s.result, "rolled-back");
  assert.deepEqual(s.calls, ["remove follow-up", "install npm:paseo-follow-up@3.1.0", "remove follow-up", "install acme/follow-up"]);
  assert.deepEqual(s.row, { kind: "registry", version: "3.0.0" });
  assert.deepEqual(s.settings, { home_sort: "recent" });
  assert.equal(s.events.at(-1).event, "rolled-back");
});

test("468 installer: npm failing after the remove still puts the registry install back, and reports nothing changed", async () => {
  const s = await switchJob({ failNpm: "install" });
  assert.equal(s.result, "failed");
  assert.deepEqual(s.calls, ["remove follow-up", "install npm:paseo-follow-up@3.1.0", "install acme/follow-up"]);
  assert.deepEqual(s.row, { kind: "registry", version: "3.0.0" });
  assert.deepEqual(s.settings, { home_sort: "recent" });
  assert.match(s.events.at(-1).reason, /404/);
});

test("468 installer: a different artifact than the one checked is rolled back at once", async () => {
  const s = await switchJob({ integrity: "sha512-other" });
  assert.equal(s.result, "rolled-back");
  assert.deepEqual(s.row, { kind: "registry", version: "3.0.0" });
  assert.match(s.events.find(e => e.event === "rolling-back").reason, /different file/);
});

test("468 installer: with the registry unreachable, the rollback reinstalls the old version from npm", async () => {
  const s = await switchJob({ failNpm: "load", failRegistry: true });
  assert.equal(s.result, "rolled-back");
  assert.deepEqual(s.calls.slice(-3), ["install acme/follow-up", "install plugins.example.test/acme/follow-up", "install npm:paseo-follow-up@3.0.0"]);
  assert.deepEqual(s.row, { kind: "npm", version: "3.0.0" });
});
