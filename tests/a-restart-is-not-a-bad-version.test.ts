// a-restart-is-not-a-bad-version: after an update the watch counts Paseo's silence, and a plugin still loading, from
// when Paseo last answered or came back, never from the update. 2026-12-30: Paseo was restarted a few minutes after an
// update; the first look without an answer began going back to the old version. Every version and time is invented.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "./support/store-temp-dir";
import * as watchdog from "../server/update-watchdog.mjs";
import { access } from "node:fs/promises";
import { Updater, type InstallJob } from "../server/updater";
import { CATALOG_HOME, dropCatalogHome, readCatalogHome } from "../server/catalog-home";
import { PluginMove } from "../server/plugin-move";
import { PLUGIN_ID } from "../shared/legacy";
import { EMPTY_SNAPSHOT } from "../server/update-registry";
import { until } from "./support/until";

const MIN = 60_000, FROM = "2.0.0", TO = "2.1.0", ID = "follow-up", OLD = "follow-old";
type Script = {
  /** Minutes after the update in which Paseo doesn't answer. */ away?: [number, number][];
  /** After each time away: minutes Paseo lists nothing yet, then minutes until the worker reports in. */ missing?: number; loading?: number;
  /** The new version never reports in, or fails from this minute on. */ neverStarts?: boolean; failsAt?: number;
};
/** `return`: a copy on npm for now goes back to the plugin list. `to-npm`: Move to npm. Both remove and reinstall. */
type Way = "npm" | "catalog" | "return" | "to-npm" | "move";
const LIST = { url: "http://127.0.0.1:9", id: "example/follow-up" };
/** One watch on a made-up clock. `move` runs the id move, else the update by its route. */
async function watch(t: TestContext, way: Way, s: Script) {
  const directory = await tempDir(t, "watch-"), start = Date.parse("2026-05-04T09:00:00Z");
  let now = start, version = way === "move" ? null as string | null : FROM, applied = 0, beat: number | null = null;
  const minute = () => (now - applied) / MIN;
  const isAway = () => !!applied && (s.away ?? []).some(([a, b]) => minute() >= a && minute() < b);
  /** Minutes since Paseo last came back; since the update before any time away. */
  const up = () => { const ends = (s.away ?? []).map(([, b]) => b).filter(b => minute() >= b); return minute() - (ends.length ? Math.max(...ends) : 0); };
  const back = () => (s.away ?? []).some(([, b]) => minute() >= b);
  const failed = () => s.failsAt !== undefined && !!applied && version !== FROM && minute() >= s.failsAt;
  const tick = async () => {
    if (!applied || isAway() || s.neverStarts || failed() || version === FROM || up() < (back() ? (s.missing ?? 0) + (s.loading ?? 0) : 0.2)) return;
    beat = now; await writeFile(join(directory, "heartbeat.json"), JSON.stringify({ version: TO, at: beat, error: null }));
  };
  const row = (id: string, v: string, status = "running") => ({ id, status, error: status === "failed" ? "It broke." : null, installation: { currentRevision: v, identity: { kind: "npm", ...(way === "catalog" || (way === "return" && v === TO) || (way === "to-npm" && v === FROM) ? { registry: LIST } : {}) } } });
  const answer = <T,>(f: () => T) => async () => { if (isAway()) throw new Error("Unexpected server response: 503"); return f(); };
  let enabled = "";
  const ask = <A,>(f: (a: A) => void) => async (a: A) => { if (isAway()) throw new Error("Unexpected server response: 503"); f(a); };
  const client = {
    listPlugins: answer(() => [...(way === "move" ? [row(OLD, TO, applied && version ? "disabled" : "running")] : []), ...(version && !(applied && back() && up() < (s.missing ?? 0)) ? [row(ID, version, failed() ? "failed" : "running")] : [])]),
    previewPluginUpdates: answer(() => [{ id: ID, outcome: "update", proposal: { target: { kind: "npm", version: applied ? FROM : TO, integrity: "sha512-new", resolved: "tar" } } }]),
    applyPluginUpdates: answer(() => { version = applied ? FROM : TO; if (version === TO) applied = now; return [{ outcome: "updated" }]; }),
    installPluginSource: answer(() => { version = applied && way !== "move" ? FROM : TO; if (!applied) applied = now; }),
    removePlugin: ask((id: string) => { if (id === ID) version = null; }), disablePlugin: answer(() => {}), enablePlugin: ask((id: string) => { enabled = id; }), close: async () => {},
  };
  const io = { connect: async () => { if (isAway()) throw new Error("connect ECONNREFUSED"); return client; }, now: () => now, sleep: async (ms: number) => { now += ms; await tick(); },
    integrityOf: async () => version === FROM ? "sha512-old" : "sha512-new", npmIntegrity: async () => "sha512-old", saveSettings: async () => {}, restoreSettings: async () => {}, copySettings: async () => {} };
  const base = { directory, pluginId: ID, packageName: "paseo-follow-up", from: FROM, to: TO, integrity: "sha512-new", tarball: "tar", clientEntry: "", daemon: {}, npmRegistry: "http://127.0.0.1:9/" };
  await writeFile(join(directory, "update-watchdog.lock"), JSON.stringify({ pid: 1, to: TO }));
  // The copy on npm for now has its mark; Move to npm gets an old one that was left behind.
  if (way === "return" || way === "to-npm") await writeFile(join(directory, CATALOG_HOME), JSON.stringify({ registry: LIST, version: FROM, integrity: "sha512-old", refused: null, at: start }));
  const result = await (way === "move"
    ? watchdog.runMove({ kind: "move", directory, oldId: OLD, newId: ID, packageName: "paseo-follow-up", version: TO, settingsRoot: directory, clientEntry: "", daemon: {} } as never, io as never)
    : watchdog.run({ ...base, ...(way === "npm" ? {} : { route: way === "to-npm" ? "npm" : way, registry: LIST, pin: way === "to-npm" ? FROM : TO, ...(way === "return" ? { fromIntegrity: "sha512-old" } : {}) }) } as never, io as never));
  const events = (await readFile(join(directory, "updates.jsonl"), "utf8")).trim().split("\n").map(l => JSON.parse(l) as { event: string; at: number; reason?: string });
  return { directory, now, result, version, enabled, events: events.map(e => e.event), last: events.at(-1)!, minutes: (now - applied) / MIN, backAt: ((events.find(e => /rolling-back/.test(e.event))?.at ?? NaN) - applied) / MIN };
}
const NEXT = "2.2.0";
/** Follow-up after the watch, on the files it left; `release` puts the next version out, `quiet` lets the wait pass. */
function nextUpdate(r: { directory: string; now: number }, installKind: "npm" | "registry") {
  const integrity = "sha512-next"; let latest = TO, now = r.now + 60 * MIN, file: object = { mode: "auto" };
  const spawned: InstallJob[] = [], timers: { fn: () => void; at: number }[] = [];
  const snap = () => ({ ...EMPTY_SNAPSHOT, checkedAt: now, okAt: now, tags: { latest }, versions: [FROM, TO, NEXT], pin: { version: latest, integrity } });
  const updater = new Updater({
    directory: r.directory, read: async () => file, write: async next => { file = next; }, home: { read: () => readCatalogHome(r.directory), drop: () => dropCatalogHome(r.directory) },
    self: async () => ({ path: "/x", version: TO, installKind, status: "running", error: null, registry: installKind === "registry" ? LIST : null }) as never,
    registry: { check: async () => snap(), snapshot: async () => snap() }, provenance: async v => ({ ok: true, version: v, integrity, tarball: "tar", workflow: "w@t", publishedAt: null }),
    busy: async () => [], spawn: async job => { spawned.push(job); return true; }, installerAlive: () => access(join(r.directory, "update-watchdog.lock")).then(() => true, () => false),
    now: () => now, setTimer: (fn, ms) => { const at = { fn, at: now + ms }; timers.push(at); return at; }, clearTimer: h => { const i = timers.indexOf(h as never); if (i >= 0) timers.splice(i, 1); },
  });
  return { updater, release: async () => { latest = NEXT; await updater.check("manual"); },
    quiet: async () => { now += 6 * MIN; for (const x of timers.splice(0).filter(x => x.at <= now)) x.fn(); await until(() => spawned.length > 0, "the next update to start"); updater.stop(); return spawned[0]!; } };
}
const WAYS = ["npm", "catalog", "return", "to-npm", "move"] as const;
const GOOD = { npm: "updated", catalog: "updated", return: "updated", "to-npm": "updated", move: "moved" } as const;

for (const way of WAYS) {
  test(`${way}: no restart, the new version stays after ten minutes`, async t => {
    const r = await watch(t, way, {});
    assert.equal(r.result, GOOD[way]); assert.ok(r.minutes >= 10 && r.minutes < 11, `${r.minutes}`);
  });
  test(`${way}: a restart of Paseo during the watch, short or two minutes long, never goes back`, async t => {
    // At minute 1 (before the four minutes the old rule counted), 5 and 9.9 (over the end of the watch).
    for (const at of [1, 5, 9.9]) for (const long of [0.3, 2]) {
      const r = await watch(t, way, { away: [[at, at + long]], missing: 0.5, loading: 1 });
      assert.equal(r.result, GOOD[way], `minute ${at}, ${long} min away: ${r.events.join(" ")} ${r.last.reason ?? ""}`);
      assert.equal(r.version, TO);
    }
  });
  test(`${way}: two restarts, and the plugin loads slowly after each`, async t => {
    const r = await watch(t, way, { away: [[2, 4], [6, 8.5]], missing: 0.8, loading: 0.9 });
    assert.equal(r.result, GOOD[way], r.events.join(" "));
  });
  test(`${way}: Paseo away for longer than the wait, then back with the new version running: it stays, and nothing marks it as bad`, async t => {
    const r = await watch(t, way, { away: [[5, 11]], missing: 0.3, loading: 0.5 });
    assert.equal(r.result, GOOD[way], r.events.join(" ")); assert.equal(r.version, TO);
  });
  test(`${way}: Paseo back only after the watch's own time gets the same two minutes to load`, async t => {
    // Away before the end of the watch, back around and after minute 14, up to the longest silence that is waited out.
    for (const away of [[9.9, 13], [9.9, 14.4], [6, 14.5], [9.9, 18.5]] as [number, number][]) {
      const r = await watch(t, way, { away: [away], missing: 0.5, loading: 1 });
      assert.equal(r.result, GOOD[way], `away ${away.join("-")}: ${r.events.join(" ")} ${r.last.reason ?? ""}`); assert.equal(r.version, TO);
      const bad = await watch(t, way, { away: [away], missing: 1e9 });
      assert.match(bad.result, /rolled-back/); assert.ok(bad.backAt >= away[1] + 2 && bad.backAt < away[1] + 2.6, `one that is gone after it goes back two minutes later: ${bad.backAt}`);
    }
    // Restarted every two minutes, so never two minutes to report in, then late back for the last time.
    const never = await watch(t, way, { neverStarts: true, away: [...[1, 3, 5, 7, 9, 11].map(at => [at, at + 0.4] as [number, number]), [13, 14.4]] });
    assert.match(never.result, /rolled-back/); assert.ok(never.backAt >= 16.4 && never.backAt < 17, `never reported in: ${never.backAt}`);
  });
  test(`${way}: Paseo never answers again: nothing goes back, and the version isn't marked as bad`, async t => {
    const r = await watch(t, way, { away: [[5, 1e9]] });
    assert.ok(!r.events.some(e => /roll/.test(e)), r.events.join(" "));
    assert.match(r.last.reason ?? "", /stopped answering/); assert.ok(r.minutes < 25, `it ends (${r.minutes})`);
  });
  test(`${way}: a version that takes Paseo down again and again goes back`, async t => {
    const r = await watch(t, way, { away: [[1, 5.5], [6, 10.5], [14, 18]], loading: 0.1 });
    assert.match(r.last.event, /rolled-back$/, r.events.join(" ")); assert.ok(r.backAt < 11, `once Paseo answers again: ${r.backAt}`);
    if (way === "move") assert.equal(r.enabled, OLD); else assert.equal(r.version, FROM);
  });
  test(`${way}: a version that never starts goes back in time, with a restart or without`, async t => {
    const plain = await watch(t, way, { neverStarts: true });
    assert.match(plain.result, /rolled-back/); assert.ok(plain.backAt >= 2 && plain.backAt < 2.6, `${plain.backAt}`);
    const restarted = await watch(t, way, { neverStarts: true, away: [[1, 1.5]] });
    assert.match(restarted.result, /rolled-back/); assert.ok(restarted.backAt < 4.2, `${restarted.backAt}`);
    // Paseo restarting without end gives no time without end.
    const over = await watch(t, way, { neverStarts: true, away: Array.from({ length: 60 }, (_, i) => [1 + i * 1.5, 1.5 + i * 1.5] as [number, number]) });
    assert.match(over.result, /rolled-back/); assert.ok(over.backAt < 17, `${over.backAt}`);
  });
  test(`${way}: a version that fails to load after the restart goes back at once`, async t => {
    const r = await watch(t, way, { away: [[5, 5.5]], loading: 0.2, failsAt: 6 });
    assert.match(r.result, /rolled-back/); assert.ok(r.backAt < 6.6, `${r.backAt}`);
  });
}

for (const way of ["npm", "catalog", "return", "to-npm"] as const) for (const restarted of [true, false]) test(`${way}: the watch that ended with Paseo away leaves a last step, and ${restarted ? "the next start" : "Settings"} goes on to the next update from the right source`, async t => {
  const r = await watch(t, way, { away: [[5, 1e9]] });
  assert.deepEqual(r.events, ["installing", "applied", "failed"]);
  assert.match(r.last.reason!, /stopped answering before the watch ended, so Follow-up changed nothing more/);
  await assert.rejects(access(join(r.directory, "update-watchdog.lock")), "the installer says it is gone");
  // Paseo is back, the new version runs, and Follow-up reads the very files the watch left.
  const list = way === "catalog" || way === "return", home = join(r.directory, CATALOG_HOME);
  if (way === "return" || way === "to-npm") await access(home); // the mark of the version before is still there
  const n = nextUpdate(r, list ? "registry" : "npm");
  if (restarted) { await n.updater.start(); await assert.rejects(access(home), "the next start drops the old mark"); }
  const view = await n.updater.view();
  assert.equal(view.phase.kind, "current", "not installing, not settling, not rolled back"); assert.equal(view.notice, null);
  assert.deepEqual(view.catalog && { parked: view.catalog.parked }, list ? { parked: false } : null, "Settings names the source it is installed from");
  assert.equal(view.history[0]?.reason, r.last.reason, "the history says what happened");
  await n.release();
  assert.equal((await n.updater.view()).phase.kind, "waiting", "the next version waits for a quiet moment as always");
  const job = await n.quiet();
  assert.equal(job.to, NEXT); assert.equal(job.route, list ? "catalog" : undefined); assert.deepEqual(job.registry ?? null, list ? LIST : null);
});

test("move: the watch that ended with Paseo away: the new id goes on as normal, and nothing starts a second move", async t => {
  const r = await watch(t, "move", { away: [[5, 1e9]] });
  assert.equal(r.last.event, "move-failed"); assert.equal(r.version, TO); assert.equal(r.enabled, "", "the old id stays disabled");
  let moves = 0;
  const move = new PluginMove({ directory: r.directory, self: async () => ({ id: PLUGIN_ID, path: "/x", version: TO, installKind: "npm", status: "running", error: null }) as never,
    busy: async () => [], installerAlive: async () => false, spawn: async () => { moves++; return true; }, now: () => r.now + 60 * MIN, setTimer: () => null, clearTimer: () => {}, quietMs: 0 });
  assert.equal((await move.view()).phase, "none", "Settings has no line, so no Retry");
  await assert.rejects(move.retry(), /already runs under its new plugin id/);
  await move.evaluate(); assert.equal(moves, 0);
  // Its updates go on too.
  const n = nextUpdate(r, "npm");
  assert.equal((await n.updater.view()).phase.kind, "current");
  await n.release(); assert.equal((await n.quiet()).to, NEXT);
});
