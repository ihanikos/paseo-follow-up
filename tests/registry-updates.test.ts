// Invariants 468 and 469: every install method gets updates, or says plainly why not.
//  - 468 `a-catalog-copy-stays-reviewed`: a copy from Paseo's plugin list is offered, by hand or automatically, only the
//    version that list has reviewed. npm's newer versions, betas and a Beta choice from another host never move it; when
//    the list can't be read, nothing is known. tests/catalog-copies-stay-reviewed.test.ts covers the installer.
//  - 469 `updates-never-hidden`: an install Follow-up can't update (a Git checkout, a local folder, an unknown source)
//    still shows the update controls, disabled, with one line on why and the command that fixes it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { fileTempDir } from "./support/store-temp-dir";
import { join } from "node:path";
import { Updater, type InstallJob } from "../server/updater";
import { EMPTY_SNAPSHOT, RegistryChecker, type RegistrySnapshot } from "../server/update-registry";
import type { CatalogHome } from "../server/catalog-home";
import { updatesAdapter } from "../server/settings-sync";
import { fieldKey } from "../shared/settings-sync";
import { canUpdate, goalOf, hostRow, targetVersion, type HostFacts } from "../shared/hosts-card";
import { english } from "../shared/i18n";
import type { Busy } from "../shared/update-policy";
import { until } from "./support/until";
import type { UpdatesFile } from "../server/updates";
import type { InstallKind } from "../shared/changelog";
import { REINSTALL_COMMAND, copyCommand, generalSummary, npmMoveConfirm, selfUpdates, statusCopy, updatesChanged, updatesDisabledHint, type UpdatesView } from "../shared/updates";

const INTEGRITY = "sha512-kM/c8bZm2HxcQQMwaiSMYCyjq+HTquHiLEbam/EyTedfZ9H+os1VcSNtQecqKxvKA/LyO+rOzm8ShRSOSy/QVQ==";
const REGISTRY = { url: "https://plugins.example.test", id: "acme/follow-up" };

const PIN_URL = "https://plugins.example.test/plugins/acme/follow-up.json";
const NPM_NOW: RegistrySnapshot = { ...EMPTY_SNAPSHOT, etag: "x", checkedAt: 1, okAt: 1, tags: { latest: "3.4.0", beta: "3.5.0-beta.2" }, versions: ["3.0.0", "3.1.0", "3.2.0", "3.4.0", "3.5.0-beta.2"] };

/** The real checker over a fake network: `pin` is what the plugin list has, `null` makes it unreachable. */
async function rig(kind: InstallKind, o: { id?: string; file?: UpdatesFile; version?: string; pin?: string | null; home?: CatalogHome; trust?: string; events?: object[]; busy?: Busy[]; /** Awaited while the updater looks for busy agents, and while the installer starts. */ onBusy?: () => Promise<void>; onSpawn?: () => Promise<void> } = {}) {
  const directory = fileTempDir("registry-updates-");
  if (o.events) await writeFile(join(directory, "updates.jsonl"), o.events.map(e => JSON.stringify(e)).join("\n") + "\n");
  let file: UpdatesFile = o.file ?? {}, home = o.home ?? null, snap: RegistrySnapshot | null = null, now = 1_000_000_000_000;
  const at = { pin: o.pin === undefined ? "3.1.0" : o.pin };
  const urls: string[] = [], spawned: InstallJob[] = [];
  let alive = false;
  const version = o.version ?? "3.0.0";
  const belongs = async () => kind === "registry" ? REGISTRY : kind === "npm" && home?.version === version ? home.registry : null;
  const registry = new RegistryChecker({ packageName: "paseo-follow-up", registry: "https://npm.example.test/", source: belongs, now: () => now,
    load: async () => snap, save: async next => { snap = next; },
    fetch: async url => {
      urls.push(url);
      if (url !== PIN_URL) return { status: 200, headers: { get: () => null }, json: async () => ({ "dist-tags": NPM_NOW.tags, versions: Object.fromEntries(NPM_NOW.versions.map(v => [v, {}])) }) };
      if (at.pin === null) throw new Error("ECONNREFUSED");
      return { status: 200, headers: { get: () => null }, json: async () => ({ id: REGISTRY.id, artifact: { kind: "npm", package: "paseo-follow-up", version: at.pin, integrity: INTEGRITY } }) };
    } });
  const updater = new Updater({
    directory, read: async () => file, write: async next => { file = next; },
    self: async () => ({ id: o.id ?? "follow-up", path: "/x", version, installKind: kind, status: "running", error: null, registry: kind === "registry" ? REGISTRY : null }),
    registry, home: { read: async () => home, drop: async () => { home = null; }, follow: async me => { home = { registry: REGISTRY, version: me.version, integrity: INTEGRITY, refused: null, at: 1 }; } },
    provenance: async v => ({ ok: true, version: v, integrity: o.trust ?? INTEGRITY, tarball: `https://r/${v}.tgz`, workflow: "w@t", publishedAt: null }),
    busy: async () => { await o.onBusy?.(); return o.busy ?? []; },
    spawn: async job => { if (alive) return false; spawned.push(job); await o.onSpawn?.(); alive = true; return true; },
    installerAlive: async () => alive,
    now: () => now, setTimer: () => null, clearTimer: () => undefined, timing: { quietMs: 0, probationMs: 1 },
  });
  return { updater, urls, spawned, at, directory, later: (ms: number) => { now += ms; }, get file() { return file; }, get home() { return home; } };
}
/** A wait the test ends itself. */
const held = () => { let resolve = () => {}; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve: () => resolve() }; };
const PARKED: CatalogHome = { registry: REGISTRY, version: "3.0.0", integrity: INTEGRITY, refused: "3.1.0", at: 1 };
const FAILED = { at: 1, from: "3.0.0", to: "3.1.0", event: "rolled-back", reason: "It reported an error." };

test("468: a plugin-list copy is offered the list's version, never npm's newer ones, and npm isn't asked", async () => {
  const r = await rig("registry", { file: { mode: "notify" } });
  await r.updater.check("manual");
  assert.deepEqual(r.urls, [PIN_URL]);
  const view = await r.updater.view();
  assert.deepEqual(view.phase, { kind: "available", version: "3.1.0", publishedAt: null });
  assert.deepEqual(view.catalog, { parked: false, savedBeta: false });
  assert.equal(view.notice?.version, "3.1.0", "Home tells about it");
  await assert.rejects(r.updater.install("3.4.0"), /plugin list, which has 3\.1\.0, not 3\.4\.0/);
  await r.updater.install("3.1.0");
  assert.equal(r.spawned.length, 1);
  assert.deepEqual([r.spawned[0]!.to, r.spawned[0]!.route, r.spawned[0]!.registry], ["3.1.0", "catalog", REGISTRY]);
});

test("468: with npm ahead and nothing newer on the list, the copy is up to date", async () => {
  const r = await rig("registry", { file: { mode: "auto" }, pin: "3.0.0" });
  await r.updater.check("manual");
  assert.deepEqual((await r.updater.view()).phase, { kind: "current" });
  assert.deepEqual(r.spawned, []);
});

test("468: Install automatically installs the list's version too", async () => {
  const r = await rig("registry", { file: { mode: "auto" } });
  await r.updater.check("manual");
  assert.deepEqual(r.spawned.map(j => [j.to, j.route]), [["3.1.0", "catalog"]]);
});

test("468: a list that can't be read means nothing is known; npm's version never stands in", async () => {
  const r = await rig("registry", { file: { mode: "auto" }, pin: null });
  await r.updater.check("manual");
  const view = await r.updater.view();
  assert.deepEqual(r.urls, [PIN_URL], "npm isn't asked instead");
  assert.deepEqual([view.phase, view.channels, view.notice], [{ kind: "current" }, { stable: null, beta: null }, null]);
  const card = statusCopy(view, 0);
  assert.equal(card.title, "Can't tell whether there's a newer version");
  assert.match(card.detail, /Couldn't reach Paseo's plugin list\./);
  await assert.rejects(r.updater.install("3.4.0"), /couldn't read/);
  // It knew 3.1.0 before: a later failed read forgets it, too.
  const s = await rig("registry", { file: { mode: "notify" } });
  await s.updater.check("manual"); s.at.pin = null; s.later(60_000); await s.updater.check("manual");
  assert.deepEqual((await s.updater.view()).phase, { kind: "current" });
});

test("468: an npm answer kept from before is never read as the list's", async () => {
  const r = await rig("registry", { file: { mode: "auto" }, pin: null });
  const checker = new RegistryChecker({ packageName: "paseo-follow-up", fetch: async () => { throw new Error("no"); }, load: async () => NPM_NOW, save: async () => undefined, source: async () => REGISTRY });
  assert.deepEqual(await checker.snapshot(), EMPTY_SNAPSHOT);
  void r;
});

test("468: a file npm serves that isn't the one the list reviewed is never installed", async () => {
  const r = await rig("registry", { file: { mode: "auto" }, trust: INTEGRITY.replace("kM", "aB") });
  await r.updater.check("manual");
  assert.deepEqual(r.spawned, []);
  assert.equal((await r.updater.view()).phase.kind, "untrusted");
  await assert.rejects(r.updater.install("3.1.0"), /different file/);
});

test("468: a Beta choice, saved here or synced from another host, never moves a plugin-list copy", async () => {
  for (const home of [undefined, PARKED]) {
    const r = await rig(home ? "npm" : "registry", { file: { mode: "auto" }, pin: "3.0.0", home });
    const sync = updatesAdapter({ read: async () => r.file as never, write: async () => undefined, set: change => r.updater.setSettings(change as never) });
    await sync.write({ [fieldKey("updates", "channel")]: "beta" });
    assert.equal(r.file.channel, "beta", "the choice itself is kept, for the other hosts");
    await r.updater.check("manual");
    const view = await r.updater.view();
    assert.deepEqual([view.channel, view.phase.kind, view.catalog?.savedBeta], ["stable", "current", true]);
    assert.deepEqual([r.spawned, r.urls], [[], [PIN_URL]]);
  }
});

test("468: after going back, the version that failed is never offered or installed again, by hand or automatically", async () => {
  for (const mode of ["auto", "notify"] as const) {
    const r = await rig("npm", { file: { mode }, home: PARKED, events: [FAILED] });
    for (let i = 0; i < 4; i++) { r.later(7 * 3_600_000); await r.updater.check("scheduled"); r.updater.activity(); await r.updater.evaluate(); }
    assert.equal(r.spawned.length, 0, `${mode}: no loop`);
    assert.ok(r.urls.length >= 4 && r.urls.every(u => u === PIN_URL), "it keeps asking the list, not npm");
    const view = await r.updater.view();
    assert.equal(view.phase.kind, "rolled-back");
    const card = statusCopy(view, 0);
    assert.equal(card.title, "3.1.0 had a problem, so Follow-up went back to 3.0.0");
    assert.match(card.detail, /This copy comes from npm until Paseo's plugin list has a newer version\./);
    assert.ok(!card.secondary.includes("retry") && card.primary === null, "nothing offers it again");
    await assert.rejects(r.updater.install("3.1.0", true), /already failed on this copy/);
    // The list moving back below the failed version isn't newer either.
    r.at.pin = "3.0.5"; r.later(60_000); await r.updater.check("manual");
    assert.equal(r.spawned.length, 0);
    r.at.pin = "3.2.0"; r.later(60_000); await r.updater.check("manual");
    if (mode === "notify") { assert.equal((await r.updater.view()).phase.kind, "available"); assert.equal(r.spawned.length, 0, "Tell me waits for the developer"); await r.updater.install("3.2.0"); }
    assert.deepEqual(r.spawned.map(j => [j.from, j.to, j.route, j.fromIntegrity, j.registry]), [["3.0.0", "3.2.0", "return", INTEGRITY, REGISTRY]], `${mode}: the next reviewed version brings it back to the list`);
  }
});

test("468: a bad version that couldn't be replaced says it's still installed", async () => {
  const r = await rig("registry", { version: "3.1.0", file: { mode: "auto" }, events: [{ at: 1, from: "3.0.0", to: "3.1.0", event: "rollback-failed", stayed: true, reason: "It reported an error. Follow-up couldn't go back to 3.0.0: npm didn't answer for 3.0.0." }] });
  await r.updater.check("manual");
  const card = statusCopy(await r.updater.view(), 0);
  assert.equal(card.title, "3.1.0 had a problem and is still installed");
  assert.match(card.detail, /npm didn't answer/);
});

test("468: the mark goes once the developer installed something else over the copy", async () => {
  for (const [kind, version] of [["npm", "3.4.0"], ["registry", "3.0.0"], ["directory", "3.0.0"]] as const) {
    const r = await rig(kind, { version, home: PARKED });
    await r.updater.start(); r.updater.stop();
    assert.equal(r.home, null, `${kind} ${version}`);
  }
  const r = await rig("npm", { home: PARKED });
  await r.updater.start(); r.updater.stop();
  assert.deepEqual(r.home, PARKED, "the copy the installer put there keeps it");
});

test("468: Move to npm is its own act: npm's newest on the saved channel, or this version when there's nothing newer", async () => {
  const stable = await rig("registry", { file: { mode: "notify" }, pin: "3.0.0" });
  await stable.updater.moveToNpm();
  assert.deepEqual(stable.spawned.map(j => [j.to, j.route]), [["3.4.0", "npm"]]);
  const beta = await rig("registry", { file: { mode: "notify", channel: "beta" } });
  await beta.updater.moveToNpm();
  assert.equal(beta.spawned[0]!.to, "3.5.0-beta.2");
  const same = await rig("registry", { version: "3.4.0" });
  await same.updater.moveToNpm();
  assert.deepEqual([same.spawned[0]!.from, same.spawned[0]!.to], ["3.4.0", "3.4.0"]);
  const parked = await rig("npm", { home: PARKED });
  await parked.updater.moveToNpm();
  assert.deepEqual([parked.home, parked.spawned[0]!.to, parked.spawned[0]!.registry], [null, "3.4.0", undefined], "a copy already on npm updates in place, as npm installs do");
  for (const kind of ["npm", "git", "directory"] as const) await assert.rejects((await rig(kind)).updater.moveToNpm(), /isn't from Paseo's plugin list/);
});

test("468: Reviewed versions only on an npm copy: never a downgrade, then the next newer reviewed version from the list", async () => {
  const r = await rig("npm", { version: "3.4.0", file: { mode: "auto", channel: "beta" }, pin: "3.1.0" });
  await r.updater.reviewedOnly();
  let view = await r.updater.view();
  assert.deepEqual([r.urls, r.spawned.length, view.phase.kind, view.channel], [[PIN_URL], 0, "current", "stable"], "the list is asked at once; nothing installs");
  assert.match(statusCopy(view, 0).detail, /has 3\.1\.0, which is older\. You stay on 3\.4\.0/);
  r.at.pin = "3.4.0"; r.later(60_000); await r.updater.check("manual");
  assert.equal(r.spawned.length, 0, "the same version is the same file: nothing to install");
  r.at.pin = "3.6.0"; r.later(60_000); await r.updater.check("manual");
  assert.deepEqual(r.spawned.map(j => [j.from, j.to, j.route]), [["3.4.0", "3.6.0", "return"]]);
  view = await r.updater.view();
  for (const kind of ["git", "directory"] as const) await assert.rejects((await rig(kind)).updater.reviewedOnly(), /installed from npm/);
});

test("468: Reviewed versions only while an automatic npm update is being decided: that update doesn't start", async () => {
  const gate = held(); let looking = false;
  const r = await rig("npm", { version: "3.2.0", file: { mode: "auto" }, pin: "3.1.0", onBusy: async () => { looking = true; await gate.promise; } });
  const checking = r.updater.check("manual");
  await until(() => looking, "the updater looks for busy agents");
  const chosen = r.updater.reviewedOnly();
  await until(() => r.home !== null, "the choice is saved");
  gate.resolve(); await Promise.all([checking, chosen]);
  assert.deepEqual(r.spawned, [], "npm's 3.4.0 would have gone in as the list's older 3.1.0");
  assert.equal(r.home?.version, "3.2.0");
});

test("468: Reviewed versions only while an installer is starting is refused, not lost", async () => {
  const gate = held();
  const r = await rig("npm", { version: "3.2.0", file: { mode: "auto" }, pin: "3.1.0", onSpawn: () => gate.promise });
  const checking = r.updater.check("manual");
  await until(() => r.spawned.length === 1, "the installer is starting");
  const chosen = assert.rejects(r.updater.reviewedOnly(), /being installed/);
  // Room to save the choice too early, if it doesn't wait for the installer's lock.
  for (let i = 0; i < 20; i++) await new Promise(setImmediate);
  gate.resolve(); await Promise.all([checking, chosen]);
  assert.equal(r.home, null);
});

test("468: an installer that stopped halfway: once the list has a newer version, that one is on offer", async () => {
  const events = [{ at: 1, from: "3.0.0", to: "3.1.0", event: "installing" }];
  for (const [pin, phase] of [["3.1.0", "install-failed"], ["3.2.0", "available"]] as const) {
    const r = await rig("registry", { file: { mode: "notify" }, events, pin });
    await r.updater.check("manual");
    const view = await r.updater.view();
    assert.deepEqual([view.phase.kind, "version" in view.phase && view.phase.version], [phase, pin]);
    await r.updater.install(pin, true);
    assert.deepEqual(r.spawned.map(j => j.to), [pin]);
  }
});

test("468: when going back put in another version, Home names the one that runs", async () => {
  const events = [{ at: 1, from: "3.0.0", to: "3.4.0", event: "rollback-failed", stayed: true, reason: "It reported an error. npm didn't answer for 3.0.0." }];
  const r = await rig("registry", { version: "3.1.0", file: { mode: "notify" }, events });
  const { notice } = await r.updater.view();
  assert.deepEqual([notice?.kind, notice?.version, notice?.from], ["rolled-back", "3.4.0", "3.1.0"]);
});

test("468: a return whose install failed: the same version is offered, Retry installs it, and automatic doesn't loop", async () => {
  const at = 1_000_000_000_000;
  const events = [FAILED, { at, from: "3.0.0", to: "3.2.0", event: "failed", reason: "npm error ETIMEDOUT" }];
  for (const mode of ["auto", "notify"] as const) {
    const r = await rig("npm", { file: { mode }, home: PARKED, events, pin: "3.2.0" });
    // Opening Settings, Check now, agents ending turns: none of them brings it on.
    for (let i = 0; i < 5; i++) { r.later(5 * 60_000); await r.updater.check(i % 2 ? "manual" : "settings"); r.updater.activity(); await r.updater.evaluate(); }
    assert.equal(r.spawned.length, 0, `${mode}: no try by itself at every look`);
    const view = await r.updater.view();
    assert.deepEqual([view.phase.kind, "version" in view.phase && view.phase.version], ["install-failed", "3.2.0"]);
    const card = statusCopy(view, 0);
    assert.ok(card.secondary.includes("retry"), "Try again is there");
    await r.updater.install("3.2.0", true);
    assert.deepEqual(r.spawned.map(j => [j.to, j.route]), [["3.2.0", "return"]]);
  }
  const later = await rig("npm", { file: { mode: "auto" }, home: PARKED, events, pin: "3.2.0" });
  later.later(6 * 3_600_000); await later.updater.check("scheduled");
  assert.deepEqual(later.spawned.map(j => j.to), ["3.2.0"], "the next scheduled check tries once more");
});

test("468: a bad version that is still installed says so on Home, until dismissed", async () => {
  const events = [{ at: 1, from: "3.0.0", to: "3.1.0", event: "rollback-failed", stayed: true, reason: "It reported an error. npm didn't answer for 3.0.0." }];
  const r = await rig("registry", { version: "3.1.0", file: { mode: "notify" }, events });
  const { notice } = await r.updater.view();
  assert.deepEqual(notice, { id: "still-installed:3.1.0", kind: "rolled-back", version: "3.1.0", from: null, stayed: true });
  await r.updater.dismiss(notice!.id);
  assert.equal((await r.updater.view()).notice, null);
});

test("468: npm installs are unchanged: npm asked, both channels, no plugin list in the job", async () => {
  const r = await rig("npm", { file: { mode: "notify" } });
  await r.updater.check("manual");
  assert.deepEqual(r.urls, ["https://npm.example.test/paseo-follow-up"]);
  let view = await r.updater.view();
  assert.deepEqual([view.phase, view.catalog], [{ kind: "available", version: "3.4.0", publishedAt: null }, null]);
  await r.updater.setSettings({ channel: "beta" });
  view = await r.updater.view();
  assert.deepEqual([view.phase.kind, view.channel], ["available", "beta"]);
  await r.updater.install("3.5.0-beta.2");
  assert.deepEqual(r.spawned, [{ from: "3.0.0", to: "3.5.0-beta.2", integrity: INTEGRITY, tarball: "https://r/3.5.0-beta.2.tgz" }]);
});

test("468: a registry install still under 1.x's id moves first, and never updates before", async () => {
  const r = await rig("registry", { id: "paseo-followup-legacy", file: { mode: "auto" } });
  await r.updater.check("manual");
  assert.deepEqual(r.spawned, []);
  await assert.rejects(r.updater.install("3.1.0"), /new plugin id/);
  await assert.rejects(r.updater.moveToNpm(), /new plugin id/);
});

test("469: git, local folder and unknown installs: never checked, never installed, and the error says how to fix it", async () => {
  for (const kind of ["git", "directory", "unknown"] as const) {
    const r = await rig(kind, { file: { mode: "auto" } });
    await r.updater.check("manual");
    assert.deepEqual(r.urls, [], kind);
    await assert.rejects(r.updater.install("3.1.0"), (e: Error) => e.message.includes(REINSTALL_COMMAND), kind);
  }
});

const view = (kind: InstallKind, patch: Partial<UpdatesView> = {}): UpdatesView => ({ version: "3.0.0", installKind: kind, mode: "notify", modeChosen: true, channel: "stable", enable_whats_new: true,
  channels: { stable: "3.1.0", beta: null }, checkedAt: 0, nextCheckAt: null, registryError: null, phase: { kind: "available", version: "3.1.0", publishedAt: null }, pendingNotes: [], history: [], notice: null, ...patch });

test("468: the words: reviewed versions, and Move to npm says what changes before it happens", () => {
  const listed = view("registry", { catalog: { parked: false, savedBeta: false } });
  const card = statusCopy(listed, 0);
  assert.deepEqual([card.title, card.primary], ["Update available: 3.1.0", "install"]);
  assert.match(card.detail, /^Reviewed by Paseo's plugin list\./);
  assert.doesNotMatch(statusCopy(view("npm"), 0).detail, /Reviewed/);
  assert.match(npmMoveConfirm(listed), /before Paseo's team reviews them/);
  assert.match(npmMoveConfirm(view("registry", { catalog: { parked: false, savedBeta: true } })), /installs the newest beta/);
  assert.equal(copyCommand("3.1.0", "registry"), "paseo plugin update follow-up", "Paseo refuses --version for a registry install");
  assert.equal(copyCommand("3.1.0"), "paseo plugin update follow-up --version 3.1.0");
});

test("468: on the Hosts card a plugin-list copy goes only to its own reviewed version", () => {
  const host = (hostId: string, v: Partial<UpdatesView>): HostFacts => ({ hostId, label: hostId, online: true, here: false, assistant: false, copy: true, lastSeen: null, view: view("npm", { phase: { kind: "current" }, ...v }) });
  const npm = host("dev-box", { version: "3.4.0" }), listed = { installKind: "registry" as const, catalog: { parked: false, savedBeta: false } };
  const upToDate = host("laptop", listed), behind = host("laptop", { ...listed, phase: { kind: "available", version: "3.1.0", publishedAt: null } });
  assert.equal(targetVersion([npm, upToDate]), "3.4.0");
  assert.deepEqual([canUpdate(upToDate, "3.4.0"), hostRow(upToDate, "3.4.0", 0, english, "notify").action], [false, null]);
  assert.deepEqual([goalOf(behind, "3.4.0"), canUpdate(behind, "3.4.0")], ["3.1.0", true]);
  assert.match(hostRow(behind, "3.4.0", 0, english, "notify").line, /3\.1\.0 is ready/);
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

test("the Updates fold counts only what the developer can change: Beta on a copy that can't update itself is no change", () => {
  const changed = (kind: Parameters<typeof view>[0], v: Partial<UpdatesView>) => updatesChanged(view(kind, { channel: "stable", enable_whats_new: true, ...v }));
  assert.deepEqual([changed("npm", {}), changed("npm", { channel: "beta" }), changed("npm", { channel: "beta", enable_whats_new: false })], [0, 1, 2]);
  assert.deepEqual([changed("directory", { channel: "beta" }), changed("git", { channel: "beta", enable_whats_new: false })], [0, 1]);
});

test("469: Settings → General and setup render the controls disabled for an install that can't update, never hidden", async () => {
  const source = await readFile(new URL("../client/updates.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /managed by your checkout/, "the old wrong text is gone");
  assert.doesNotMatch(source, /installKind === "npm" && <>/, "the mode and channel selects aren't hidden behind npm");
  // Disabled by the install alone: a save in flight never disables them (a-click-draws-in-its-frame).
  assert.equal(source.match(/disabled=\{!updatable( \|\| !!view\.catalog)?\}/g)?.length, 4, "the mode and channel selects and the setup cards are disabled instead");
});
