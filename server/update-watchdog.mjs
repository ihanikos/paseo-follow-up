// Follow-up's installer and watchdog (1.4.0-beta.24). Written to plugin-data/follow-up/update-watchdog.mjs and run
// detached, because installing reloads Follow-up: the worker that asked for the update stops while this keeps going.
//
// It asks Paseo for the reviewed version (the integrity Follow-up checked must match), applies it, then watches the
// new version for ten minutes: Paseo's plugin list (status and error) and the new worker's heartbeat.json. If the new
// version fails to load, reports an error, or never reports in, it installs the old version again the same way.
// Every step goes to updates.jsonl, which Settings → General reads. Plain JavaScript with no dependencies besides
// Paseo's own daemon client (its path comes from the worker), so it runs whichever Follow-up version is installed.
import { appendFile, cp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { daemonAccess, daemonPasswords, socketBesideClient } from "./daemon-url.mjs";

/** How long after an update a new version must run cleanly before it counts as good (shared/update-policy.ts too). */
export const PROBATION_MS = 10 * 60_000;
/** How long the new version has to report in at all. */
export const LOAD_TIMEOUT_MS = 2 * 60_000;
/** How often the watchdog looks while on probation: one plugin list and one small file read. */
export const WATCH_EVERY_MS = 15_000;
/** How often it looks for an update whose reply was lost, until it shows or LOAD_TIMEOUT_MS passes. */
const LANDED_EVERY_MS = 3_000;
const UNKNOWN = "Paseo stopped answering while it was installing.";

/**
 * Whether the update stuck. Rolls back when Paseo reports the plugin failed, when the new version reports an error
 * during probation, or when it never reports in. A disabled plugin is the developer's choice: no rollback.
 * `appliedAt`: a report from before it is an old one. `watchedFrom`: when the watch starts, if later. `backAt`: when Paseo
 * last answered again after a silence. It loads its plugins then, so not listed or not reported yet is no answer for the
 * same two minutes (a-restart-is-not-a-bad-version). `awayAt`: its last answer before that silence. A silence that
 * begins after minute 14 gets none, so restarts without end still end.
 * @param {{ now: number; appliedAt: number; watchedFrom?: number; backAt?: number | null; awayAt?: number | null; to: string; plugin: { status: "running" | "disabled" | "failed" | "missing"; version: string | null; error: string | null }; heartbeat: { version: string; at: number; error: string | null } | null }} input
 * @returns {{ verdict: "wait" } | { verdict: "ok" } | { verdict: "rollback"; reason: string }}
 */
export function probation({ now, appliedAt, watchedFrom = appliedAt, backAt = null, awayAt = null, to, plugin, heartbeat, probationMs = PROBATION_MS, loadTimeoutMs = LOAD_TIMEOUT_MS }) {
  const elapsed = now - watchedFrom;
  // Judged by when the silence began: Paseo back at minute 14.4 from one that began at 9.9 still has its plugins to load.
  const loading = backAt !== null && now - backAt < loadTimeoutMs && (awayAt ?? backAt) - watchedFrom < probationMs + 2 * loadTimeoutMs;
  if (plugin.status === "disabled") return { verdict: "ok" };
  if (plugin.status === "failed") return { verdict: "rollback", reason: plugin.error ? `It failed to load: ${plugin.error}` : "It failed to load." };
  if (plugin.status === "missing") return loading ? { verdict: "wait" } : { verdict: "rollback", reason: "Paseo no longer lists Follow-up." };
  if (plugin.version && plugin.version !== to) return { verdict: "rollback", reason: `Paseo still runs ${plugin.version}.` };
  const mine = heartbeat && heartbeat.version === to && heartbeat.at >= appliedAt ? heartbeat : null;
  if (mine?.error) return { verdict: "rollback", reason: `It reported an error: ${mine.error}` };
  if (!mine) return elapsed >= loadTimeoutMs && !loading ? { verdict: "rollback", reason: "It didn't start within two minutes." } : { verdict: "wait" };
  return elapsed >= probationMs && !loading ? { verdict: "ok" } : { verdict: "wait" };
}

/**
 * Paseo's silence during a watch, counted from its last answer. Going back needs Paseo, so a silence is only waited out,
 * and what Paseo says when it is back decides: it was stopped, or restarted slowly. The second one as long as twice
 * `loadTimeoutMs` goes back once Paseo answers (`again`): the new version may be what takes it down.
 */
export function silence(from, { loadTimeoutMs = LOAD_TIMEOUT_MS, reconnectMs = RECONNECT_MS } = {}) {
  const long = loadTimeoutMs * 2;
  let heard = from, quiet = false, longOnes = 0, backAt = null, awayAt = null;
  return {
    answered(now) {
      if (quiet) { if (now - heard >= long) longOnes++; backAt = now; awayAt = heard; quiet = false; }
      heard = now;
      return { backAt, awayAt, again: longOnes > 1 };
    },
    /** No answer: whether Paseo has been away for so long that the watch ends. */
    gone(now) { quiet = true; return now - heard >= long + reconnectMs; },
  };
}
const NOT_WATCHED = "Paseo stopped answering before the watch ended, so Follow-up changed nothing more.";

/**
 * updates-replace-only-npm-installs: the installer replaces only an install that came from npm (directly, or a plugin
 * registry's npm pin). A local folder, a linked checkout, a dev build or a Git checkout is the developer's, and stays.
 * Paseo's row is read again before every step that changes the install, because the developer can swap it at any time.
 * @param {{ installation?: { identity?: { kind?: string } } } | null | undefined} row
 */
export const fromNpm = row => row?.installation?.identity?.kind === "npm";
/** @param {{ source?: string; installation?: { identity?: { kind?: string } } }} row */
const installedFrom = row => {
  const kind = row?.installation?.identity?.kind ?? row?.source;
  return kind === "git" ? "a Git checkout" : kind === "directory" ? "a local folder" : "a source Follow-up can't tell";
};
/** The terminal reason when the installer finds someone else's install. */
export const leftAlone = row => `Follow-up is now installed from ${installedFrom(row)}, so the installer left it alone.`;

/** How long the installer waits for Paseo to come back when it goes away between a remove and its install. */
export const RECONNECT_MS = 5 * 60_000;
/** Files in plugin-data/follow-up: the settings kept across a reinstall, "a reinstall is under way", "on npm for now". */
export const SETTINGS_COPY = "plugin-settings.before-switch", SWITCH_PENDING = "switch-pending.json", CATALOG_HOME = "catalog-home.json";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
/** A watchdog DaemonClient's options, rebuilt at each connect; passwords come from the env it inherits. */
export function jobClientOptions(job, clientId) {
  return { ...job.daemon, ...daemonAccess(socketBesideClient(job.clientEntry), job.auth?.home, job.daemon?.url, () => daemonPasswords(job.auth?.home)), clientId };
}
const clip = (text, n = 300) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/**
 * One install. `job`: { directory, pluginId, from, to, integrity, tarball, clientEntry, daemon, rollbackOnly? }.
 * `job.timing` ({ probationMs, loadTimeoutMs, watchEveryMs }) shortens the watch for the isolated update harness only.
 * `io` is injectable for tests: { connect(), now(), sleep(ms), integrityOf(row) }.
 *
 * `job.registry` ({ url, id }) is there when the copy belongs to Paseo's plugin list (invariant 468). `job.route` says how:
 *   "catalog": the ordinary update. Paseo installs its list's reviewed version; the copy stays a plugin-list install.
 *   "return":  Follow-up had put the copy on npm after a bad version; this reinstalls it from the plugin list.
 *   none:      the developer chose Move to npm.
 * The last two remove and reinstall under the same id (`switchInstall`). Going back (`switchBack`) can't ask the plugin
 * list for the old version, since it only has the new one. So it installs the old version from npm, only when npm serves
 * the very file that ran before (its hash is read from Paseo's lockfile before the update, and compared before anything
 * is removed), and leaves catalog-home.json: "on npm for now". plugin-data is never touched, so tracked work stays.
 */
export async function run(job, io = {}) {
  const now = io.now ?? Date.now;
  const timing = job.timing ?? {};
  const wait = io.sleep ?? sleep;
  const switching = job.registry !== undefined;
  const route = switching ? job.route ?? "npm" : null;
  const log = event => appendFile(join(job.directory, "updates.jsonl"), `${JSON.stringify({ at: now(), from: job.from, to: job.to, ...event })}\n`, { mode: 0o600 });
  const connect = io.connect ?? (async () => {
    const { DaemonClient } = createRequire(import.meta.url)(job.clientEntry);
    const client = new DaemonClient(jobClientOptions(job, "follow-up-updater"));
    await client.connect();
    return client;
  });
  let client = null;
  const daemon = async () => {
    if (client) return client;
    client = await connect();
    return client;
  };
  const drop = async () => { const c = client; client = null; await c?.close?.().catch?.(() => undefined); };
  // Removing or installing reloads plugins, which can drop this connection: reconnect once. Any other error is the answer.
  const dropped = e => /clos|connect|socket|ECONN|EPIPE|timed? ?out|not open/i.test(String(e?.message ?? e));
  const retry = async action => { try { return await action(await daemon()); } catch (e) { if (!dropped(e)) throw e; await drop(); return action(await daemon()); } };
  // a-dropped-reply-is-not-an-answer: a step whose reply was lost may have happened. `done` says so from Paseo's list, and
  // only then is it not run again. Paseo can be restarting between a remove and its install, so its list is asked for up
  // to five minutes. "Request failed" is Paseo's own answer, whatever words are in it (npm timing out).
  const step = async (action, done) => {
    const until = now() + (timing.reconnectMs ?? RECONNECT_MS);
    for (let again = false; ; again = true) {
      try { await action(await daemon()); return; } catch (e) {
        const answer = !dropped(e) || /^Request failed/.test(String(e?.message ?? e));
        // The lost one was still under way when it was asked again, and finished meanwhile.
        if (answer && again && await ownRow().then(done, () => false)) return;
        if (answer || now() >= until) throw e;
        await drop();
        if (again) await wait(LANDED_EVERY_MS);
        for (;;) {
          const look = await ownRow().then(row => ({ row }), () => null);
          if (look && done(look.row)) return;
          if (look?.row && !fromNpm(look.row)) throw new Error(leftAlone(look.row));
          if (look) break;
          await drop();
          if (now() >= until) throw e;
          await wait(LANDED_EVERY_MS);
        }
      }
    }
  };
  /** What Paseo runs after an apply whose reply was lost: null once it is `version`, `reason` when it stays another, UNKNOWN when nobody answers. */
  const landed = async (version, reason) => {
    const until = now() + (timing.loadTimeoutMs ?? LOAD_TIMEOUT_MS);
    for (let answered = false; ;) {
      const asked = now();
      const row = await ownRow().catch(() => undefined);
      if (row === undefined) { answered = false; await drop(); }
      else {
        // Someone else's install, or the version asked for: the watch takes it from here.
        if (row && (!fromNpm(row) || row.installation?.currentRevision === version)) return null;
        // Not listed at all may be the middle of the swap; if it stays so, the watch says it's gone and goes back.
        answered = !!row; notBefore = asked;
      }
      if (now() >= until) return answered ? reason : UNKNOWN;
      await wait(LANDED_EVERY_MS);
    }
  };
  /** The last look that still showed another version: the new one's time to report in starts there. */
  let notBefore = null;
  /** preview + apply to `version`; `expect` pins the reviewed artifact. Returns null or the reason it failed. */
  const install = async (version, expect) => {
    const c = await daemon();
    // Paseo refuses a target for a plugin-list install: it offers the list's reviewed version, which must be the checked one.
    const previews = await c.previewPluginUpdates({ pluginId: job.pluginId, ...(route === "catalog" ? {} : { target: { kind: "npm", version } }) });
    const preview = previews.find(p => p.id === job.pluginId);
    if (!preview) return "Paseo doesn't list Follow-up.";
    if (preview.outcome === "error") return clip(preview.error) || "Paseo couldn't prepare it.";
    if (preview.outcome === "current") return null;
    if (preview.outcome !== "update" || !preview.proposal) return `Paseo can't update this install (${preview.outcome}).`;
    const target = preview.proposal.target;
    if (route === "catalog" && (target.kind !== "npm" || target.version !== version || target.integrity !== expect.integrity)) return "Paseo's plugin list now has a different file than the one Follow-up checked.";
    if (route !== "catalog" && expect && (target.kind !== "npm" || target.integrity !== expect.integrity || target.resolved !== expect.tarball)) return "npm now serves a different file than the one Follow-up checked.";
    let result;
    try { [result] = await c.applyPluginUpdates([preview.proposal]); }
    catch (e) { if (!dropped(e)) throw e; await drop(); return landed(version, clip(e?.message ?? e)); }
    if (!result || result.outcome !== "updated") return clip(result?.error) || "Paseo couldn't install it.";
    return null;
  };

  // ── Reinstalling: a plugin-list install to npm, and back ──
  const settingsDir = job.settingsRoot ? join(job.settingsRoot, job.pluginId) : null;
  const settingsCopy = join(job.directory, SETTINGS_COPY);
  const pendingFile = join(job.directory, SWITCH_PENDING), homeFile = join(job.directory, CATALOG_HOME);
  const saveSettings = io.saveSettings ?? (async () => {
    // Still pending: the kept copy never went back, so it is the only whole one.
    if (await stat(pendingFile).then(() => true, () => false)) return;
    if (!settingsDir || !await stat(settingsDir).then(() => true, () => false)) return;
    // Copied beside, then swapped in: a stop halfway never leaves half a copy as the only one.
    await rm(`${settingsCopy}.new`, { recursive: true, force: true });
    await cp(settingsDir, `${settingsCopy}.new`, { recursive: true, preserveTimestamps: true });
    await rm(settingsCopy, { recursive: true, force: true });
    await rename(`${settingsCopy}.new`, settingsCopy);
  });
  const restoreSettings = io.restoreSettings ?? (async () => {
    if (!settingsDir || !await stat(settingsCopy).then(() => true, () => false)) return;
    try { await cp(settingsCopy, settingsDir, { recursive: true, preserveTimestamps: true, force: true }); }
    // Nothing is installed now, so all that's there is a part of the copy; the next start only adds what is missing.
    catch (e) { await rm(settingsDir, { recursive: true, force: true }).catch(() => undefined); throw e; }
  });
  /** The installed package's integrity, from Paseo's lockfile beside it (`<version root>/package-lock.json`). */
  const integrityOf = io.integrityOf ?? (async row => {
    const i = row?.path?.lastIndexOf("/node_modules/") ?? -1;
    if (i < 0) return null;
    const lock = await readFile(join(row.path.slice(0, i), "package-lock.json"), "utf8").then(JSON.parse, () => null);
    return lock?.packages?.[`node_modules/${job.packageName}`]?.integrity ?? null;
  });
  /** The hash npm serves for a version now, or null when npm doesn't say (asked three times). */
  const npmIntegrity = io.npmIntegrity ?? (async version => {
    for (let i = 0; i < 3; i++) {
      if (i) await wait(3_000);
      try {
        const res = await fetch(`${job.npmRegistry}${job.packageName}/${encodeURIComponent(version)}`, { signal: AbortSignal.timeout(20_000) });
        if (res.ok) return (await res.json())?.dist?.integrity ?? null;
        if (res.status === 404) return null;
      } catch { /* ask again */ }
    }
    return null;
  });
  const ownRow = async () => (await retry(c => c.listPlugins())).find(p => p.id === job.pluginId) ?? null;
  let settingsBack = true;
  /** Remove whatever runs under the id (if anything), with its settings put back for the next install. */
  const clear = async () => {
    let row = null;
    await step(async c => { row = (await c.listPlugins()).find(p => p.id === job.pluginId) ?? null; }, () => false);
    if (row && !fromNpm(row)) throw new Error(leftAlone(row));
    // On disk before the remove: if this installer stops here, the next Follow-up start puts the settings back.
    // With nothing installed it can only be there already or not at all, and an install matters more.
    await writeFile(pendingFile, JSON.stringify({ at: now() }), { mode: 0o600 }).catch(e => { if (row) throw e; });
    if (row) await removeOwn();
    // Settings that can't go back now (a full disk) never stop the install: the pending file stays for the next start.
    settingsBack = await restoreSettings().then(() => true, () => false);
  };
  const removeOwn = () => step(c => c.removePlugin(job.pluginId), row => !row);
  // Only ever run with nothing under the id, so any row there is this install.
  const installSource = async source => { await step(c => c.installPluginSource({ source }), row => !!row); if (settingsBack) await rm(pendingFile, { force: true }); };
  /** Installs what the plugin list has now: the bare id, then host/owner/slug. */
  const installFromCatalog = async () => {
    let last = null;
    for (const source of registrySources(job.registry)) {
      try { await installSource(source); return; } catch (e) { last = e; await clear(); }
    }
    throw last ?? new Error("Nothing to reinstall from.");
  };
  /** The switch itself. Returns null, or why it failed; `removed` tells the caller the old install is gone. */
  const switchInstall = async state => {
    await saveSettings();
    await clear();
    state.removed = true;
    if (route === "return") await installFromCatalog(); else await installSource(`npm:${job.packageName}@${job.to}`);
    state.removed = false;
    const row = await ownRow().catch(() => null);
    if (await integrityOf(row).catch(() => null) !== job.integrity) return { rollback: `${route === "return" ? "Paseo's plugin list" : "npm"} now serves a different file than the one Follow-up checked.` };
    if (route === "return" && row?.installation?.identity?.registry?.id !== job.registry.id) return { rollback: "Paseo didn't install it from its plugin list." };
    return null;
  };
  /**
   * Back to the old version. Null, or `{ why, stayed }`: why it couldn't, and whether the new version is still installed.
   * `gone`: nothing is installed right now, so something has to go in whatever npm says. `ran`: the new version was
   * installed, so it is the one that failed. One that never went in stays on offer; an earlier refusal still holds.
   */
  const switchBack = async (oldIntegrity, gone, ran) => {
    let removed = gone;
    const catalogAgain = async why => {
      // Never end with no Follow-up: what the plugin list has now is better than nothing.
      try { await clear(); removed = true; await rm(homeFile, { force: true }); await installFromCatalog(); return { why, stayed: true }; }
      catch (e) { return { why: `${why} Reinstalling from Paseo's plugin list failed too: ${clip(e?.message ?? e)}`, stayed: false }; }
    };
    try {
      // Moving to npm failed and the list still has the old version: back to exactly how it was installed.
      if (route === "npm" && job.registry && (job.pin ?? job.from) === job.from) {
        if (!removed) await saveSettings();
        await clear(); removed = true;
        try {
          await installFromCatalog();
          removed = false;
          // job.pin is from before the install: the list can have moved on since, and then this isn't the old version.
          const row = await ownRow();
          if (row?.installation?.currentRevision === job.from && (!oldIntegrity || await integrityOf(row) === oldIntegrity)) return null;
        } catch { /* the old version from npm, below */ }
      }
      const served = oldIntegrity ? await npmIntegrity(job.from) : null;
      const why = !oldIntegrity ? `Paseo has no checksum for ${job.from}, so Follow-up can't tell whether npm's copy is the same file.`
        : !served ? `npm didn't answer for ${job.from}.`
        : served !== oldIntegrity ? `npm serves a different file for ${job.from} than the one that ran here.` : null;
      if (why) return removed ? await catalogAgain(why) : { why, stayed: true };
      if (!removed) await saveSettings();
      // "On npm for now", on disk before the remove. Written by this installer alone; server/updater.ts reads it.
      if (job.registry) { try { await writeFile(homeFile, JSON.stringify({ registry: job.registry, version: job.from, integrity: oldIntegrity, refused: route === "npm" ? null : ran ? job.to : refusedBefore, at: now() }), { mode: 0o600 }); }
      // Without the mark it would silently be a plain npm copy: the list's version instead, when something must go in.
      catch (e) { if (!removed) throw e; return await catalogAgain(`Follow-up couldn't write its mark: ${clip(e?.message ?? e)}`); } }
      await clear(); removed = true;
      try { await installSource(`npm:${job.packageName}@${job.from}`); } catch (e) { return await catalogAgain(`Installing ${job.from} from npm failed: ${clip(e?.message ?? e)}`); }
      if (await integrityOf(await ownRow()) !== oldIntegrity) return await catalogAgain(`npm installed a different file for ${job.from} than the one that ran here.`);
      return null;
    } catch (e) { return { why: clip(e?.message ?? e), stayed: !removed }; }
  };

  const observe = async () => {
    let plugin;
    try {
      const rows = await (await daemon()).listPlugins();
      const row = rows.find(p => p.id === job.pluginId);
      if (row && !fromNpm(row)) return { local: row };
      plugin = row ? { status: row.status, version: row.installation?.currentRevision ?? null, error: row.error ?? null } : { status: "missing", version: null, error: null };
    } catch {
      await drop();
      return null; // the daemon is busy reloading: look again next round
    }
    const heartbeat = await readFile(join(job.directory, "heartbeat.json"), "utf8").then(JSON.parse, () => null);
    return { plugin, heartbeat };
  };
  /** Someone else's install under the id: log it as the end and touch nothing. */
  const leave = async row => { await log({ event: "failed", reason: leftAlone(row) }); return "failed"; };
  const rollback = async reason => {
    const look = await ownRow().then(row => ({ row }), () => null);
    if (look?.row && !fromNpm(look.row)) return leave(look.row);
    await log({ event: "rolling-back", reason });
    let failed = null;
    if (switching) {
      const back = await switchBack(oldIntegrity, !!look && !look.row, true);
      if (back) { await log({ event: "rollback-failed", ...(back.stayed ? { stayed: true } : {}), reason: `${reason} Follow-up couldn't go back to ${job.from}: ${back.why}` }); return "rolled-back"; }
    } else { try { failed = await install(job.from, null); } catch (e) { failed = clip(e?.message ?? e); await drop(); } }
    if (failed) await log({ event: "rollback-failed", reason: `${reason} Going back to ${job.from} failed too: ${failed}` });
    else await log({ event: "rolled-back", reason });
    return "rolled-back";
  };

  let oldIntegrity = null, refusedBefore = null;
  try {
    // The job was decided on an earlier look at Paseo's list: look again before changing anything.
    const before = await ownRow().catch(() => null);
    if (before && !fromNpm(before)) return await leave(before);
    // The version running now, as Paseo recorded it when it went in: what going back must match. Paseo deletes it on update.
    if (switching) oldIntegrity = job.fromIntegrity ?? await integrityOf(before).catch(() => null);
    if (switching) refusedBefore = (await readFile(homeFile, "utf8").then(JSON.parse, () => null))?.refused ?? null;
    const noWayBack = switching && !oldIntegrity ? ` Paseo has no checksum for ${job.from}, so Follow-up can't go back to it by itself.` : "";
    await log({ event: "installing", pid: process.pid, ...(route === "npm" ? { switch: "registry-to-npm" } : route === "return" ? { switch: "npm-to-registry" } : {}) });
    // The new worker can report in before apply returns, so probation counts from before the install started.
    let appliedAt = now(), watchedFrom = null;
    if (switching && route !== "catalog") {
      const state = { removed: false };
      let outcome;
      try { outcome = await switchInstall(state); } catch (e) { outcome = { failed: clip(e?.message ?? e) || "Paseo couldn't install it." }; await drop(); }
      if (outcome?.rollback) return rollback(outcome.rollback);
      if (outcome?.failed) {
        // Nothing went in. If the old install was already removed, put it back before saying so.
        const back = state.removed ? await switchBack(oldIntegrity, true, false) : null;
        await log(back ? { event: "rollback-failed", ...(back.stayed ? { stayed: true } : {}), reason: `${outcome.failed} Follow-up couldn't go back to ${job.from}: ${back.why}` } : { event: "failed", reason: outcome.failed });
        return back ? "rolled-back" : "failed";
      }
      watchedFrom = now(); // Paseo may have been away for minutes: the new version still gets its full time
    } else {
      let failed;
      try { failed = await install(job.to, { integrity: job.integrity, tarball: job.tarball }); } catch (e) { failed = clip(e?.message ?? e) || "Paseo couldn't install it."; await drop(); }
      // Nobody could say whether it went in: the watch below decides, and goes back if Paseo stays silent.
      if (failed && failed !== UNKNOWN) { await log({ event: "failed", reason: failed }); return "failed"; }
      appliedAt = notBefore ?? appliedAt;
    }
    await log({ event: "applied", pid: process.pid });
    const heard = silence(watchedFrom ?? appliedAt, timing);
    for (;;) {
      await wait(timing.watchEveryMs ?? WATCH_EVERY_MS);
      const seen = await observe();
      if (!seen) {
        if (!heard.gone(now())) continue;
        await log({ event: "failed", reason: NOT_WATCHED });
        return "failed";
      }
      if (seen.local) return leave(seen.local);
      const { backAt, awayAt, again } = heard.answered(now());
      if (again) return rollback("Paseo stopped answering twice after the update.");
      const verdict = probation({ now: now(), appliedAt, backAt, awayAt, ...(watchedFrom == null ? {} : { watchedFrom }), to: job.to, ...seen, ...timing });
      if (verdict.verdict === "ok") {
        if (route === "return" || route === "npm") await rm(homeFile, { force: true });
        const kept = await stat(pendingFile).then(() => "Data kept; its settings aren't back yet, and its next start tries again.", () => "Settings and data kept.");
        const reason = route === "npm" ? `Now installed from npm, so updates come straight from npm. ${kept}`
          : route === "return" ? `Installed from Paseo's plugin list again. ${kept}` : "";
        await log({ event: "updated", ...(reason || noWayBack ? { reason: `${reason}${noWayBack}`.trim() } : {}) }); return "updated";
      }
      if (verdict.verdict === "rollback") return rollback(verdict.reason);
    }
  } finally {
    await drop();
    await rm(join(job.directory, "update-watchdog.lock"), { force: true }).catch(() => undefined);
  }
}

/**
 * 2.0's one-time move to the new plugin id (server/plugin-move.ts starts it, under the same quiet rule as an update).
 * Paseo never changes an installed plugin's id, so an upgraded install still runs under 1.x's. The move:
 *   1. copies plugin-settings/<old>/ to plugin-settings/<new>/ (Paseo deletes a plugin's settings when it's removed);
 *   2. disables the old id, so there is never a second worker (this stops the worker that started the move);
 *   3. installs the same version from npm, which takes the manifest's id;
 *   4. watches it like an update (probation);
 *   5. removes the old id only once the new one passed.
 * Any failure removes the new id and enables the old one again, which is still on disk.
 * `job`: { kind: "move", directory, oldId, newId, packageName, version, settingsRoot, clientEntry, daemon, timing? }.
 */
/** Install sources for a registry install's move: the bare id first, then host/owner/slug for an HTTPS registry. */
export function registrySources(registry) {
  const out = [registry.id];
  try { const url = new URL(registry.url); if (url.protocol === "https:") out.push(`${url.host}/${registry.id}`); } catch { /* bare id only */ }
  return out;
}

export async function runMove(job, io = {}) {
  const now = io.now ?? Date.now;
  const timing = job.timing ?? {};
  const wait = io.sleep ?? sleep;
  const log = event => appendFile(join(job.directory, "updates.jsonl"), `${JSON.stringify({ at: now(), from: job.version, to: job.version, ...event })}\n`, { mode: 0o600 });
  const connect = io.connect ?? (async () => {
    const { DaemonClient } = createRequire(import.meta.url)(job.clientEntry);
    const client = new DaemonClient(jobClientOptions(job, "follow-up-mover"));
    await client.connect();
    return client;
  });
  let client = null;
  const daemon = async () => client ??= await connect();
  const drop = async () => { const c = client; client = null; await c?.close?.().catch?.(() => undefined); };
  // Disabling Follow-up reloads plugins, which can drop this connection: reconnect once. Any other error is the answer.
  const dropped = e => /clos|connect|socket|ECONN|EPIPE|timed? ?out|not open/i.test(String(e?.message ?? e));
  const retry = async action => { try { return await action(await daemon()); } catch (e) { if (!dropped(e)) throw e; await drop(); return action(await daemon()); } };
  const copySettings = io.copySettings ?? (async () => {
    const from = join(job.settingsRoot, job.oldId), to = join(job.settingsRoot, job.newId);
    if (!await stat(from).then(() => true, () => false) || await stat(to).then(() => true, () => false)) return;
    await cp(from, to, { recursive: true, preserveTimestamps: true });
  });
  const observe = async () => {
    let plugin;
    try {
      const rows = await (await daemon()).listPlugins();
      const row = rows.find(p => p.id === job.newId);
      if (row && !fromNpm(row)) return { local: row };
      plugin = row ? { status: row.status, version: row.installation?.currentRevision ?? null, error: row.error ?? null } : { status: "missing", version: null, error: null };
    } catch { await drop(); return null; }
    const heartbeat = await readFile(join(job.directory, "heartbeat.json"), "utf8").then(JSON.parse, () => null);
    return { plugin, heartbeat };
  };
  const rowOf = async id => (await retry(c => c.listPlugins())).find(p => p.id === id) ?? null;
  /** The developer's own install under either id: stop, touch nothing (no second worker next to it either). */
  const leave = async row => { await log({ event: "move-failed", reason: leftAlone(row) }); return "move-failed"; };
  const rollback = async reason => {
    const mine = await rowOf(job.newId).catch(() => null);
    if (mine && !fromNpm(mine)) return leave(mine);
    await log({ event: "move-rolling-back", reason });
    let failed = null;
    try { await retry(c => c.removePlugin(job.newId)).catch(() => undefined); await retry(c => c.enablePlugin(job.oldId)); }
    catch (e) { failed = clip(e?.message ?? e); }
    // a-rollback-is-judged-by-the-plugin-list: a dropped connection retries an enable that already landed, which then
    // answers "already running". Whether the old id runs decides, never the enable's reply.
    if (failed && await retry(async c => (await c.listPlugins()).some(p => p.id === job.oldId && p.status === "running")).catch(() => false)) failed = null;
    await log(failed ? { event: "move-rollback-failed", reason: `${reason} Enabling ${job.oldId} again failed too: ${failed}` } : { event: "move-rolled-back", reason });
    return failed ? "move-rollback-failed" : "move-rolled-back";
  };
  try {
    const old = await rowOf(job.oldId).catch(() => null);
    if (old && !fromNpm(old)) return await leave(old);
    await log({ event: "moving", pid: process.pid, oldId: job.oldId, newId: job.newId });
    try { await copySettings(); } catch (e) { await log({ event: "move-failed", reason: `Couldn't copy Follow-up's settings: ${clip(e?.message ?? e)}` }); return "move-failed"; }
    try { await retry(c => c.disablePlugin(job.oldId)); } catch (e) { await log({ event: "move-failed", reason: `Couldn't disable ${job.oldId}: ${clip(e?.message ?? e)}` }); return "move-failed"; }
    const appliedAt = now();
    // An npm install reinstalls the same version. A registry install (Paseo's plugin list) can only take its registry's
    // reviewed pin, so it reinstalls from that registry: the bare owner/slug resolves against the daemon's default
    // registry, host/owner/slug names an HTTPS one. Probation then watches whatever version the pin installed.
    let to = job.version;
    try {
      const sources = job.registry ? registrySources(job.registry) : [`npm:${job.packageName}@${job.version}`];
      for (let i = 0; ; i++) {
        try { await retry(c => c.installPluginSource({ source: sources[i] })); break; }
        catch (e) { if (i === sources.length - 1) throw e; }
      }
    } catch (e) { return await rollback(`Installing as ${job.newId} failed: ${clip(e?.message ?? e)}`); }
    if (job.registry) {
      const row = (await retry(c => c.listPlugins()).catch(() => [])).find(p => p.id === job.newId);
      const from = row?.installation?.identity?.registry;
      if (!from || from.url !== job.registry.url || from.id !== job.registry.id)
        return await rollback(`Paseo installed ${job.newId} from ${from?.url ? `${from.url} (${from.id})` : "outside a plugin registry"}, not from ${job.registry.url} (${job.registry.id}).`);
      to = row.installation?.currentRevision ?? job.version;
    }
    await log({ event: "move-installed", ...(to !== job.version ? { installed: to } : {}) });
    const heard = silence(appliedAt, timing);
    for (;;) {
      await wait(timing.watchEveryMs ?? WATCH_EVERY_MS);
      const seen = await observe();
      if (!seen) {
        if (!heard.gone(now())) continue;
        await log({ event: "move-failed", reason: NOT_WATCHED });
        return "move-failed";
      }
      if (seen.local) return await leave(seen.local);
      const { backAt, awayAt, again } = heard.answered(now());
      if (again) return await rollback("Paseo stopped answering twice after the move.");
      const verdict = probation({ now: now(), appliedAt, backAt, awayAt, to, ...seen, ...timing });
      if (verdict.verdict === "rollback") return await rollback(verdict.reason);
      if (verdict.verdict === "ok") break;
    }
    try { await retry(c => c.removePlugin(job.oldId)); }
    catch (e) { await log({ event: "moved", warning: `The old id is still installed (disabled): ${clip(e?.message ?? e)}` }); return "moved"; }
    await log({ event: "moved" });
    return "moved";
  } finally {
    await drop();
    await rm(join(job.directory, "update-watchdog.lock"), { force: true }).catch(() => undefined);
  }
}

// Run as a script: the job comes in the environment, never on the command line.
// Resolved on both sides: import.meta.url is the real path, argv[1] the path as typed. Under a symlinked Paseo home
// they differed and the watchdog never ran.
if ((() => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } })()) void (async () => {
  const job = JSON.parse(process.env.FOLLOW_UP_UPDATE_JOB ?? "null");
  delete process.env.FOLLOW_UP_UPDATE_JOB;
  if (!job) process.exit(2);
  await writeFile(join(job.directory, "update-watchdog.lock"), JSON.stringify({ pid: process.pid, to: job.to }), { mode: 0o600 });
  await (job.kind === "move" ? runMove(job) : run(job)).catch(async e => {
    await appendFile(join(job.directory, "updates.jsonl"), `${JSON.stringify({ at: Date.now(), from: job.from, to: job.to, event: "failed", reason: clip(e?.message ?? e) || "The installer stopped." })}\n`).catch(() => undefined);
  });
  process.exit(0);
})();
