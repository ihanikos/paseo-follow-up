// a-new-default-is-for-new-installs: a default for new installs applies at the first start of an install where no earlier
// version ever ran. An install that began before the default keeps what it had, and what can't be told changes nothing.
// 2026-12-30: an install begun on 2.7.1 lost its Sources switch at the update, months after its first start. The files
// below have the shape 2.7.1 left behind; every value is invented.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir, testStore, trackPersistence } from "./support/store-temp-dir";
import { OnboardingStore } from "../server/onboarding";
import { SourceSetup, SourceSetupStore } from "../server/source-setup";
import { VersionsStore } from "../server/release-notes";
import { displayPreferences, INSTALL_DEFAULTS, keepInstallDefaults, rankerEnabled, trustBypassEnabled } from "../shared/display";
import { FEATURES } from "../shared/features.mjs";
import { planCatchUp } from "../shared/settings-sync";
import { documentAdapter, SettingsSync } from "../server/settings-sync";
import { isInvite, SOURCES_OFF_KEY } from "../shared/source-setup";

const json = (dir: string, name: string, value: unknown) => writeFile(join(dir, name), typeof value === "string" ? value : JSON.stringify(value));
/** onboarding.json as 2.7.1 saved it on an install that began there: "fresh" for good, and no word on a Sources default. */
const OLD_SETUP = { version: 1, install: "fresh", status: "skipped", step: null, createdAt: "2026-03-02T08:00:00.000Z", updatedAt: "2026-03-02T08:01:00.000Z", offeredAt: null, offerDismissed: true, settledAt: "2026-03-02T08:01:00.000Z", closed: false, reopenedAt: null, reopenedFrom: null, repaired: true };

const clock = () => Date.parse("2026-05-04T09:00:00Z");
/** One worker start over a data folder: what index.server.ts does with the Sources default, on a switch that starts as `on`. */
async function start(dir: string, sources: { on: boolean }, off = async () => { sources.on = false; }) {
  const onboarding = new OnboardingStore(dir, () => new Date(clock()));
  const setup = new SourceSetup({ store: testStore(SourceSetupStore, dir), now: clock } as never);
  const wrote = await setup.freshDefault(onboarding, off).catch(() => null);
  return { onboarding, setup, wrote };
}

test("Sources: an install that began on 2.7.1 keeps its switch at the update, and at every start after it", async t => {
  const dir = await tempDir(t, "fresh-default-");
  await json(dir, "onboarding.json", OLD_SETUP); await json(dir, "versions.json", { running: "2.7.1", previous: null, startedAt: null }); await json(dir, "state.json", {});
  const sources = { on: true };
  for (let i = 0; i < 3; i++) assert.equal((await start(dir, sources)).wrote, false);
  assert.equal(sources.on, true);
  assert.equal((await testStore(SourceSetupStore, dir).read()).freshOffAt, null, "nothing says a default holds it");
});

test("Sources: a switch set by hand before the update stays as it was set, on or off", async t => {
  for (const on of [true, false]) {
    const dir = await tempDir(t, "fresh-default-");
    await json(dir, "onboarding.json", OLD_SETUP);
    const sources = { on };
    const { setup } = await start(dir, sources);
    assert.equal(sources.on, on);
    assert.equal(await setup.heldOff(), false, "turned off by hand: turning a source on doesn't turn it on");
  }
});

test("Sources: a truly new install starts off, once", async t => {
  const dir = await tempDir(t, "fresh-default-");
  const sources = { on: true };
  const first = await start(dir, sources);
  assert.equal(first.wrote, true); assert.equal(sources.on, false); assert.equal(await first.setup.heldOff(), true);
  sources.on = true; await first.setup.switchSet(first.onboarding);
  assert.equal((await start(dir, sources)).wrote, false);
  assert.equal(sources.on, true, "turned on since: the next start leaves it");
});

test("Sources: a first start that stopped before the write tries again, unless the switch was set meanwhile", async t => {
  const failing = async () => { throw new Error("stopped"); };
  const again = await tempDir(t, "fresh-default-"), sources = { on: true };
  await start(again, sources, failing); assert.equal(sources.on, true);
  assert.equal((await start(again, sources)).wrote, true); assert.equal(sources.on, false);

  const set = await tempDir(t, "fresh-default-"), mine = { on: true };
  const first = await start(set, mine, failing);
  await first.setup.switchSet(first.onboarding);
  assert.equal((await start(set, mine)).wrote, false); assert.equal(mine.on, true, "set by hand: no later start turns it off");
});

test("Sources: what can't be told changes nothing", async t => {
  const cases: [string, (dir: string) => Promise<unknown>][] = [
    ["setup's file can't be read", dir => json(dir, "onboarding.json", "{ half a fi")],
    ["setup's file is gone, and a version ran here", dir => json(dir, "versions.json", { running: "2.7.1" })],
    ["setup's file is gone, and the versions can't be read", dir => json(dir, "versions.json", "")],
    ["setup's file is a folder", dir => mkdir(join(dir, "onboarding.json"))],
  ];
  for (const [name, prepare] of cases) {
    const dir = await tempDir(t, "fresh-default-"); await prepare(dir);
    const sources = { on: true };
    assert.ok(!(await start(dir, sources)).wrote, name); assert.equal(sources.on, true, name);
  }
});

const kept = (values: Record<string, unknown>, install: "fresh" | "existing" | null, versions: object) => {
  const { values: next } = keepInstallDefaults(displayPreferences.schema.parse(values) as Record<string, unknown>, install, versions);
  return { trust: trustBypassEnabled(next, install), ranker: rankerEnabled(next, install) };
};

test("AI priority: an install that began before its new default keeps it on; the trust bypass is never saved as on", () => {
  assert.deepEqual(kept({}, "fresh", { running: "2.7.1" }), { trust: false, ranker: false }, "2.7.1 already started AI priority off");
  assert.deepEqual(kept({}, "fresh", { running: "2.6.1" }), { trust: false, ranker: true });
  assert.deepEqual(kept({}, "fresh", { running: "2.12.0", previous: "2.6.1" }), { trust: false, ranker: true }, "the same after the new version was recorded");
  assert.deepEqual(kept({ enable_trust_bypass: true }, "fresh", { previous: "2.6.1" }), { trust: true, ranker: true }, "a trust bypass somebody turned on stays on");
  // No update saves "on" for a switch that approves prompts when nobody chose it.
  assert.ok(!("enable_trust_bypass" in keepInstallDefaults({}, "fresh", { previous: "2.6.1" }).values));
  assert.deepEqual(kept({ enable_trust_bypass: false, enable_ranker: false }, "fresh", { previous: "2.6.1" }), { trust: false, ranker: false }, "off by hand stays off");
});

test("each of the three switches, on and off before 2.8.0, and on a new install", async t => {
  // What the update leaves, for a switch that was set by hand and one nobody touched (it read as on).
  for (const [version, untouched] of [["2.7.1", { sources: true, trust: false, ranker: false }], ["2.6.1", { sources: true, trust: false, ranker: true }]] as const) {
    for (const set of [true, false, undefined]) {
      const dir = await tempDir(t, "fresh-default-"), sources = { on: set ?? true };
      await json(dir, "onboarding.json", OLD_SETUP); await json(dir, "versions.json", { running: version, previous: null, startedAt: null });
      await start(dir, sources);
      const read = kept(set === undefined ? {} : { enable_trust_bypass: set, enable_ranker: set }, "fresh", await new VersionsStore(dir, clock).read());
      assert.deepEqual({ sources: sources.on, ...read }, set === undefined ? untouched : { sources: set, trust: set, ranker: set }, `${version}, ${set === undefined ? "untouched" : set ? "on" : "off"}`);
    }
  }
  const dir = await tempDir(t, "fresh-default-"), sources = { on: true };
  await start(dir, sources);
  assert.deepEqual({ sources: sources.on, ...kept({}, "fresh", await new VersionsStore(dir, clock).read()) }, { sources: false, trust: false, ranker: false }, "a new install starts with all three off");
});

test("AI priority: new installs start off, and what can't be told changes nothing", () => {
  for (const versions of [{}, { running: "2.12.0", previous: null }, { running: "2.12.0", previous: "2.9.0" }, { previous: "2.8.0-beta.12" }, { previous: "2.8.0" }, { previous: "not a version" }, { running: "" }, { previous: 7 }])
    assert.deepEqual(kept({}, "fresh", versions), { trust: false, ranker: false }, JSON.stringify(versions));
  for (const install of ["existing", null] as const) {
    const values = {}; const out = keepInstallDefaults(values, install, { previous: "2.6.1" });
    assert.equal(out.values, values, "reads on by itself: nothing to write"); assert.equal(out.from, null);
  }
});

test("AI priority: carried over once, so a later reset to the default holds", async t => {
  const dir = await tempDir(t, "fresh-default-");
  await json(dir, "versions.json", { running: "2.6.1", previous: null, startedAt: null });
  const versions = new VersionsStore(dir, clock);
  const first = keepInstallDefaults({}, "fresh", await versions.read());
  assert.equal(first.from, "2.6.1"); assert.deepEqual(first.values, { enable_ranker: true });
  await versions.carried(first.from!);
  await versions.started("2.12.0", false); // recorded only after: the same earlier version, now as `previous`
  const file = await new VersionsStore(dir, clock).read();
  assert.equal(file.previous, "2.6.1");
  assert.equal(keepInstallDefaults({}, "fresh", file).from, null);
});

test("every default that depends on the install says since when, and the worker carries it before settings are shared", async () => {
  const byInstall = FEATURES.filter((f: { default: unknown }) => f.default === "install").map((f: { field: string }) => f.field);
  for (const field of byInstall) assert.ok(field in INSTALL_DEFAULTS, `${field}: say in INSTALL_DEFAULTS which version first started new installs with it off`);
  const src = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
  const read = [...(await src("shared/display.ts")).matchAll(/values\?\.(\w+) \?\? install !== "fresh"/g)].map(m => m[1]);
  assert.deepEqual(read.sort(), [...Object.keys(INSTALL_DEFAULTS), "enable_trust_bypass"].sort(), "the trust bypass is the one exception (shared/display.ts INSTALL_DEFAULTS)");
  const server = await src("index.server.ts");
  assert.match(server, /sourceSetup\.freshDefault\(onboarding, /);
  assert.match(server, /keepInstallDefaults\(/);
  // Read before the carry, a kept switch would count as a change made now, and win on every other host.
  assert.match(server, /documentAdapter\("display", \{ \.\.\.displayBridge, read: async \(\) => \{ await displayCarried; return displayBridge\.read\(\); \} \}/);
});

/** A host whose Display settings are `values`: what it has now, its sync, and the update that keeps its AI priority. */
async function host(t: TestContext, id: string, time: { now: number }, values: Record<string, unknown>) {
  const dir = await tempDir(t, "fresh-default-"), doc = { values };
  const sync = trackPersistence(dir, new SettingsSync({ directory: dir, here: () => id, tracked: async () => 0, now: () => time.now,
    adapters: [documentAdapter("display", { read: async () => ({ revision: "r", values: doc.values }), write: async (_revision, next) => { doc.values = next; } }, displayPreferences.schema.parse({}) as Record<string, unknown>)] }));
  const update = () => { const { values, kept } = keepInstallDefaults(doc.values, "fresh", { running: "2.9.0", previous: "2.6.1" }); doc.values = values; sync.keptHere("display", kept); };
  return { id, doc, sync, update };
}
async function meet(...hosts: Awaited<ReturnType<typeof host>>[]) {
  for (let round = 0; round < 2; round++) {
    const copies = await Promise.all(hosts.map(async h => ({ hostId: h.id, label: h.id, view: await h.sync.view() })));
    for (const [id, writes] of planCatchUp(copies).writes) await hosts.find(h => h.id === id)!.sync.apply(writes);
  }
  return hosts.map(h => h.doc.values.enable_ranker);
}
const AI = "display.enable_ranker";

test("AI priority kept by an update never beats an off somebody chose on another host", async t => {
  const time = { now: clock() }, mine = await host(t, "srv-dev", time, { home_sort: "newest" }), other = await host(t, "srv-lap", time, {});
  await meet(mine, other); // both have their baseline
  time.now += 60_000; other.doc.values = { ...other.doc.values, enable_ranker: false }; await other.sync.view(); // while mine is offline
  time.now += 60_000; mine.update(); assert.equal(mine.doc.values.enable_ranker, true);
  assert.deepEqual(await meet(mine, other), [false, false]);
});

test("AI priority kept by an update stays on where nobody chose, and other changes are stamped as before", async t => {
  const time = { now: clock() }, mine = await host(t, "srv-dev", time, {}), other = await host(t, "srv-lap", time, {});
  await meet(mine, other);
  time.now += 60_000; mine.update(); mine.doc.values = { ...mine.doc.values, enable_cards: false };
  const { fields } = await mine.sync.view();
  assert.deepEqual(fields[AI], { value: true, at: 0, host: null });
  assert.deepEqual(fields["display.enable_cards"], { value: false, at: time.now, host: "srv-dev" });
  assert.deepEqual(await meet(mine, other), [true, true]);
});

test("AI priority pressed after the update counts as a change made now", async t => {
  for (const seen of [true, false]) {
    const time = { now: clock() }, mine = await host(t, "srv-dev", time, {}), other = await host(t, "srv-lap", time, {});
    await meet(mine, other);
    time.now += 60_000; mine.update(); if (seen) await meet(mine, other);
    time.now += 60_000; mine.doc.values = { ...mine.doc.values, enable_ranker: false };
    assert.deepEqual((await mine.sync.view()).fields[AI], { value: false, at: time.now, host: "srv-dev" }, `looked at in between: ${seen}`);
    time.now += 60_000; mine.doc.values = { ...mine.doc.values, enable_ranker: true };
    assert.equal((await mine.sync.view()).fields[AI]?.at, time.now, "and so does on again");
    assert.deepEqual(await meet(mine, other), [true, true]);
  }
});

// ---------- an install that lost its switch to such an update (2.8.0 to 2.11.x) ----------

const LOST = { version: 1, startedAt: null, finishedAt: null, inviteRemovedAt: null, everOnAt: null, tested: {}, freshOff: true, freshOffAt: "2026-04-20T07:30:00.000Z", inviteAt: null };
/** What Home asks for on one worker start: the row, or null. */
async function row(dir: string, sources: { on: boolean }, hasSources = true) {
  const { onboarding, setup } = await start(dir, sources);
  const ask = () => setup.offRow({ began: () => onboarding.beganBeforeSourcesDefault(), hasSources, on: async () => sources.on });
  return { row: await ask(), ask, setup, onboarding };
}
async function lost(t: TestContext, setup: object = OLD_SETUP, saved: object = LOST) {
  const dir = await tempDir(t, "fresh-default-");
  await json(dir, "onboarding.json", setup); await json(dir, "source-setup.json", saved);
  return dir;
}

test("Sources turned off by an update: one line with Turn on, never turned on by itself", async t => {
  const dir = await lost(t), sources = { on: false };
  const first = await row(dir, sources);
  assert.equal(first.row?.key, SOURCES_OFF_KEY); assert.equal(first.row?.action?.label, "Turn on"); assert.ok(isInvite(first.row!), "a suggestion: last, and counted nowhere");
  assert.equal(sources.on, false);
  // Turned on with the button (or anywhere), then off by hand: that is their choice, and the line is over.
  sources.on = true; await first.setup.switchSet(first.onboarding); assert.equal(await first.ask(), null);
  sources.on = false; assert.equal((await row(dir, sources)).row, null);
});

test("Sources turned off by hand: no line, whichever way it was set", async t => {
  const dir = await lost(t, OLD_SETUP, { ...LOST, freshOff: false });
  assert.equal((await row(dir, { on: false })).row, null, "set since the update");
  // Turned on past the switch's own path (the settings document, another host), then off.
  const other = await lost(t), sources = { on: true };
  assert.equal((await row(other, sources)).row, null);
  sources.on = false; assert.equal((await row(other, sources)).row, null, "seen on once: off is by hand");
});

test("Sources turned on and off again through Display with nobody looking at Home: no line", async t => {
  const dir = await lost(t), sources = { on: false }, { setup } = await start(dir, sources);
  // Another Display setting saved meanwhile, Sources still off: the line stays.
  await setup.displaySaved(false); assert.equal((await row(dir, sources)).row?.key, SOURCES_OFF_KEY);
  await setup.displaySaved(true); await setup.displaySaved(false);
  assert.equal((await row(dir, sources)).row, null); assert.equal(await setup.heldOff(), false);
});

test("a Display save told late, from before the default was written, doesn't end it", async t => {
  const dir = await tempDir(t, "fresh-default-"), sources = { on: true };
  const { setup } = await start(dir, sources);
  await setup.displaySaved(true, clock() - 1);
  assert.equal(await setup.heldOff(), true, "a new install's Sources still comes on with its first source");
});

test("Sources off by hand on 2.7.1, before the update: it can't be told apart, so the line only asks", async t => {
  // 2.8.0 wrote "off" over an "off" and kept no word of what was there: the same files as `LOST`.
  const sources = { on: false };
  const { row: line } = await row(await lost(t), sources);
  assert.equal(sources.on, false); assert.match(line!.detail!, /may have/, "it doesn't claim more than it knows");
});

test("Sources off with no sources set up, on a new install, or with files that can't be read: nothing", async t => {
  assert.equal((await row(await lost(t), { on: false }, false)).row, null, "no sources");
  // A new install on 2.9: its default came with its first start.
  assert.equal((await row(await lost(t, { ...OLD_SETUP, createdAt: "2026-04-20T07:29:55.000Z" }), { on: false })).row, null, "a new install");
  assert.equal((await row(await lost(t, { ...OLD_SETUP, sourcesDefault: "done" }), { on: false })).row, null, "a new install on this version");
  assert.equal((await row(await lost(t, { ...OLD_SETUP, install: "existing" }), { on: false })).row, null, "never got the default");
  assert.equal((await row(await lost(t, { broken: true }), { on: false })).row, null, "setup's file can't be read");
  const { setup } = await start(await lost(t), { on: false });
  await assert.rejects(setup.offRow({ began: async () => "2026-03-02T08:00:00.000Z", hasSources: true, on: async () => { throw new Error("unreadable"); } }), /unreadable/, "settings that can't be read: no line, and nothing noted");
  assert.equal(await setup.heldOff(), true);
});

test("Sources off: Remove is for good, also after a restart; Undo brings the line back", async t => {
  const dir = await lost(t), sources = { on: false };
  const first = await row(dir, sources);
  await first.setup.removeOffRow();
  assert.equal(await first.ask(), null);
  assert.equal((await row(dir, sources)).row, null, "after a restart");
  await assert.rejects(first.setup.removeOffRow(), /already removed/);
  const again = await row(dir, sources);
  await again.setup.removeOffRow(true); assert.equal((await again.ask())?.key, SOURCES_OFF_KEY);
});

test("Sources off: after Remove, neither a source added later nor another update brings the line back", async t => {
  const dir = await lost(t), sources = { on: false };
  await json(dir, "versions.json", { running: "2.12.0", previous: "2.11.2", startedAt: 1 });
  // Removed while there was one source; then they all went, and another was added.
  await (await row(dir, sources)).setup.removeOffRow();
  assert.equal((await row(dir, sources, false)).row, null); assert.equal((await row(dir, sources, true)).row, null, "a source added later");
  for (const next of ["2.12.1", "2.13.0"]) {
    await new VersionsStore(dir, clock).started(next, false);
    assert.equal((await row(dir, sources)).row, null, `updated to ${next}`);
  }
  assert.equal(sources.on, false);
});

test("the line's button, Remove and place are wired", async () => {
  const src = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
  const server = await src("index.server.ts");
  assert.ok(/id === `follow-up\/\$\{SOURCES_OFF_KEY\}`[^]{0,200}features\.set\("compass", true\)/.test(server));
  assert.ok(/alert === `follow-up\/\$\{SOURCES_OFF_KEY\}`\) return sourceSetup!\.removeOffRow\(!!undo\)/.test(server));
  assert.ok(/sourceSetup\.offRow\(/.test(server));
  assert.match(server, /displaySettings\.subscribe\(state => \{[^\n]*sourceSetup\?\.displaySaved\(state\.values\.enable_compass !== false\)/);
  assert.match(server, /settingsSync\.keptHere\("display", kept\);\s+try \{ if \(values !== doc\.values\) await displayBridge\.write/);
});
