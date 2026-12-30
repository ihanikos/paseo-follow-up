import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fsp, { open, readdir, readFile, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { tempDir, testStore, trackPersistence } from "./support/store-temp-dir";
import { until } from "./support/until";
import { AgentSettingsStore } from "../server/agent-settings";
import { BackgroundAgents, backgroundAgentsFile } from "../server/background-agents";
import { DeviceZoneStore } from "../server/device-zone";
import { FleetStore } from "../server/fleet";
import { GithubUsage } from "../server/github-usage";
import { HelperWorkspaces } from "../server/helper-workspaces";
import { JobRuns } from "../server/job-runs";
import { OnboardingStore } from "../server/onboarding";
import { SettingsSync, type SyncAdapter } from "../server/settings-sync";
import { Store } from "../server/store";
import { stopWorker } from "../server/teardown";
import { ToolsOffCards } from "../server/tools-off-cards";
import { Updater } from "../server/updater";
import { UpdatesStore, type UpdatesFile } from "../server/updates";
import { SURFACE_AFTER, untilLock, WriteBehind } from "../server/write-behind";

/**
 * nothing-from-before-the-lock-is-kept, for every small file beside state.json. A new worker waits for the previous
 * one's lock, and that one saves once more as it stops. 2026-12-24: what the new worker had read by then stayed in its
 * memory, and its next change wrote that older copy back, without the previous worker's last save.
 * The real worker over the same folder: tests/files-before-the-lock-worker.test.ts.
 */
const text = (dir: string, file: string) => readFile(join(dir, file), "utf8");
const perHour = async (dir: string) => JSON.parse(await text(dir, "agents.json")).agent_messages_per_hour as number;
/** A folder a new worker waits for: its state store, not locked yet. */
async function shared(t: TestContext) {
  const dir = await tempDir(t, "follow-files-before-lock-");
  const old = testStore(AgentSettingsStore, dir); // the previous worker's, made before anyone waits
  await old.setAgentMessagesPerHour(40); await old.flush();
  const state = testStore(Store, dir, 20); state.awaitLock();
  return { dir, old, state, next: testStore(AgentSettingsStore, dir) };
}

test("until the lock a change is refused and nothing is written; once it is held the file is read anew", async t => {
  const { dir, old, state, next } = await shared(t);
  assert.equal((await next.load()).file.agent_messages_per_hour, 40, "reads are answered during the wait");
  await assert.rejects(next.setWait(false), /waiting for its previous worker to exit; nothing was saved/);
  await old.setAgentMessagesPerHour(77); await old.flush();
  assert.equal(next.persist.dirty, false);
  const release = await state.lock();
  await next.setWait(false); await next.flush();
  assert.deepEqual([await perHour(dir), JSON.parse(await text(dir, "agents.json")).enable_wait], [77, false], "both changes");
  await release();
});

test("a read that began before the lock and lands after it isn't kept", async t => {
  const { dir, state } = await shared(t);
  let kept: string | null = null, land!: (v: string) => void;
  const lock = untilLock(dir, () => { kept = null; });
  const read = lock.reading(new Promise<string>(r => { land = r; })).then(v => { kept = v; });
  let held = false; const locked = state.lock().then(release => { held = true; return release; });
  await until(async () => await text(dir, "worker.lock").then(() => true, () => false), "the lock file");
  assert.equal(held, false, "the lock waits for the read");
  land("older"); const release = await locked; await read;
  assert.equal(kept, null);
  assert.equal(lock.waiting, false); lock.check();
  await release();
});

test("the lock waits for the read that an early read goes on to as well", async t => {
  const { dir, state } = await shared(t), lands: (() => void)[] = [];
  const lock = untilLock(dir, () => undefined), slow = () => lock.reading(new Promise<void>(r => { lands.push(r); }));
  const early = slow().then(slow);
  let held = false; const locked = state.lock().then(release => { held = true; return release; });
  await until(async () => await text(dir, "worker.lock").then(() => true, () => false), "the lock file");
  lands[0]!(); await until(() => lands.length === 2, "the second read");
  for (let i = 0; i < 5; i++) await new Promise(done => setImmediate(done));
  assert.equal(held, false); assert.equal(lock.waiting, true);
  lands[1]!(); await early; await (await locked)();
});

test("what sessions said before the lock joins the previous worker's last save", async t => {
  const { dir, state } = await shared(t);
  const cards = trackPersistence(dir, new ToolsOffCards(join(dir, "tools-off-cards.json"), { loaded: async () => ({ status: "running" }), append: async () => undefined }));
  const helpers = testStore(HelperWorkspaces, dir);
  helpers.see([{ id: "agent-new", workspaceId: "ws-new" } as never]);
  await cards.offer("agent-new", {} as never);
  assert.deepEqual((await readdir(dir)).filter(f => /tools-off|helper/.test(f)), [], "nothing is written yet");
  await writeFile(join(dir, "tools-off-cards.json"), JSON.stringify({ carded: ["agent-last"] }));
  await writeFile(join(dir, "helper-workspaces.json"), JSON.stringify({ version: 1, workspaces: { "ws-last": { helper: true, real: false } } }));
  const release = await state.lock(); await cards.flush(); await helpers.flush();
  assert.deepEqual(JSON.parse(await text(dir, "tools-off-cards.json")).carded, ["agent-last", "agent-new"]);
  assert.deepEqual(Object.keys(JSON.parse(await text(dir, "helper-workspaces.json")).workspaces).sort(), ["ws-last", "ws-new"]);
  await release();
});

test("a helper agent found before the lock joins the previous worker's last save, written once the lock is held", async t => {
  const { dir, state } = await shared(t), file = "background-agents.json";
  const put = (...agents: string[]) => writeFile(join(dir, file), JSON.stringify({ version: 1, agents }));
  await put("agent-one");
  const agents = new BackgroundAgents(), save = backgroundAgentsFile(dir, agents);
  await agents.check("agent-new", async () => ({ background: true })); await save();
  assert.deepEqual(JSON.parse(await text(dir, file)).agents, ["agent-one"], "nothing is written yet");
  await put("agent-one", "agent-last");
  const release = await state.lock();
  assert.deepEqual(JSON.parse(await text(dir, file)).agents, ["agent-one", "agent-last", "agent-new"]);
  assert.deepEqual(agents.ids, ["agent-one", "agent-last", "agent-new"]);
  await release();
});

test("at its limit the helper list drops its own oldest, never what the previous worker still had", async t => {
  const { dir, state } = await shared(t), file = "background-agents.json";
  const put = (...agents: string[]) => writeFile(join(dir, file), JSON.stringify({ version: 1, agents }));
  await put("agent-a", "agent-b");
  const agents = new BackgroundAgents(undefined, 2); backgroundAgentsFile(dir, agents);
  await put("agent-b", "agent-c");
  const release = await state.lock();
  assert.deepEqual(agents.ids, ["agent-b", "agent-c"]);
  await release();
});

test("a worker that stops while the lock waits for a read saves nothing once the read lands", async t => {
  const { dir, state } = await shared(t);
  let land!: () => void;
  const agents = new BackgroundAgents(), save = backgroundAgentsFile(dir, agents);
  await agents.check("agent-new", async () => ({ background: true })); await save();
  const lock = untilLock(dir, () => undefined);
  const read = lock.reading(new Promise<void>(r => { land = r; }));
  const locked = assert.rejects(state.lock(), /stopping/);
  await until(async () => await text(dir, "worker.lock").then(() => true, () => false), "the lock file");
  await state.close(0); state.releaseLock();
  land(); await read; await locked;
  assert.equal(lock.waiting, true, "it never opens");
  assert.deepEqual((await readdir(dir)).filter(f => f.startsWith("background-agents")), []);
});

test("a time zone reported before the lock is refused even when it is the one kept, so the device reports it again", async t => {
  const { dir, state } = await shared(t), put = (timeZone: string) => writeFile(join(dir, "client-time-zone.json"), JSON.stringify({ timeZone }));
  await put("Europe/Lisbon");
  const zone = trackPersistence(dir, new DeviceZoneStore(dir));
  assert.throws(() => zone.set("Europe/Lisbon"), /waiting for its previous worker/);
  assert.equal(zone.set("Nowhere/Known"), false, "a name nobody knows is never sent again");
  await put("Asia/Tokyo");
  const release = await state.lock();
  assert.equal(zone.value, "Asia/Tokyo");
  assert.equal(zone.set("Europe/Lisbon"), true); assert.equal(zone.value, "Europe/Lisbon");
  await zone.flush(); await release();
});

test("a first look at the folder begun before the lock never writes over what was chosen after it", async t => {
  const { dir, state } = await shared(t), real = fsp.readdir;
  let land!: () => void, looked = false;
  const gate = new Promise<void>(r => { land = r; });
  fsp.readdir = (async (...a: Parameters<typeof real>) => { if (String(a[0]) === dir && !looked) { looked = true; await gate; } return real(...a); }) as typeof real;
  syncBuiltinESMExports();
  t.after(() => { fsp.readdir = real; syncBuiltinESMExports(); });
  const setup = new OnboardingStore(dir), early = setup.init();
  await until(() => looked, "the first look");
  let held = false; const locked = state.lock().then(release => { held = true; return release; });
  await until(async () => await text(dir, "worker.lock").then(() => true, () => false), "the lock file");
  assert.equal(held, false, "the lock waits for the look");
  land(); await early; const release = await locked;
  await assert.rejects(text(dir, "onboarding.json"), /ENOENT/, "and the look saves nothing");
  await release();
});

test("an update asked for before the lock is refused before anything starts", async t => {
  const { dir, state } = await shared(t), updates = new UpdatesStore(dir), did: string[] = [];
  const trusted = { ok: true as const, version: "3.2.0", integrity: "sha512-x", tarball: "https://npm.example.test/x.tgz", workflow: "w@t", publishedAt: null };
  const at = (installKind: "npm" | "registry") => new Updater({
    directory: dir, read: async () => updates.read(), write: (next: UpdatesFile) => updates.write(next), check: () => updates.check(),
    self: async () => ({ id: "follow-up", path: "/x", version: "3.0.0", installKind, status: "running", error: null, registry: null }),
    registry: { check: async () => { throw new Error("offline"); }, snapshot: async () => ({ tags: {}, versions: [] }) as never, npm: async () => ({ tags: { latest: "3.2.0" }, versions: ["3.0.0", "3.2.0"] }) as never },
    home: { read: async () => null, drop: async () => { did.push("drop"); }, follow: async () => { did.push("follow"); } },
    provenance: async () => trusted, busy: async () => [], spawn: async () => { did.push("install"); return true; }, installerAlive: async () => false,
    setTimer: () => null, clearTimer: () => undefined,
  } as never);
  await writeFile(join(dir, "updates.json"), JSON.stringify({ provenance: { "3.2.0": trusted } }));
  await assert.rejects(at("registry").moveToNpm(), /waiting for its previous worker/);
  await assert.rejects(at("npm").reviewedOnly(), /waiting for its previous worker/);
  assert.deepEqual(did, []);
  const release = await state.lock();
  await at("registry").moveToNpm();
  assert.deepEqual(did, ["install"], "with the lock it goes");
  await release();
});

test("what was counted before the lock joins the previous worker's last counts", async t => {
  const dir = await tempDir(t, "follow-files-before-lock-"), now = () => 1_800_000_000_000, m = now() / 60_000;
  const request = { path: "other", bucket: "core", account: "alice", outcome: "ok" } as const;
  const was = trackPersistence(dir, new GithubUsage({ dir, now })), jobsWere = trackPersistence(dir, new JobRuns({ dir, now }));
  was.noteCommands([{ m, command: "gh pr view" }]); was.record(request); await was.flush();
  jobsWere.ok("pr-check"); jobsWere.fail("updates", "No network"); await jobsWere.flush();
  const usage = trackPersistence(dir, new GithubUsage({ now })), jobs = trackPersistence(dir, new JobRuns({ now: () => now() + 5 }));
  usage.noteCommands([{ m, command: "gh pr view" }]); usage.record(request); jobs.start("pr-check");
  await usage.attach(dir); await jobs.attach(dir); await usage.flush(); await jobs.flush();
  const saved = JSON.parse(await text(dir, "github-usage.json"));
  assert.deepEqual([saved.commands[0].count, saved.rows[0].calls, saved.rows[0].units], [2, 2, 2]);
  const of = (id: string) => jobs.list().find(j => j.id === id)!;
  assert.deepEqual([of("pr-check").running, of("pr-check").lastStartedAt, of("pr-check").lastOkAt, of("pr-check").runs], [true, now() + 5, now(), 1]);
  assert.deepEqual([of("updates").running, of("updates").failure, of("updates").failures], [false, "No network", 1]);
});

test("what was counted before the lock is saved within the minute, without another count", async t => {
  const dir = await tempDir(t, "follow-files-before-lock-");
  const usage = trackPersistence(dir, new GithubUsage()), jobs = trackPersistence(dir, new JobRuns());
  t.mock.timers.enable({ apis: ["setTimeout"] });
  usage.noteCommands([{ m: Math.floor(Date.now() / 60_000), command: "gh pr view" }]); jobs.ok("pr-check");
  await usage.attach(dir); await jobs.attach(dir);
  t.mock.timers.tick(60_000); t.mock.timers.reset();
  await until(async () => (await readdir(dir)).filter(f => f === "github-usage.json" || f === "job-runs.json").length === 2, "both files");
});

test("the lock is held only once what is read at once is read anew: which host runs the one-host jobs is never unknown", async t => {
  const { dir, state } = await shared(t);
  const record = (assistantHost: string) => ({ assistantHost, assistantLabel: assistantHost, here: "srv-dev", hosts: [{ id: "srv-dev", label: "dev-box" }, { id: "srv-lap", label: "laptop" }], at: 1 });
  const put = (host: string) => writeFile(join(dir, "fleet.json"), JSON.stringify({ version: 1, record: record(host), retired: null, outbox: [], expired: [] }));
  await put("srv-lap");
  const fleet = trackPersistence(dir, new FleetStore({ directory: dir })); await fleet.load();
  assert.equal(fleet.runsHere(), false, "known during the wait");
  await put("srv-dev");
  const release = await state.lock();
  assert.equal(fleet.runsHere(), true, "the previous worker's last save, as soon as the lock is held");
  await release();
});

test("settings sync begun before the lock keeps the previous worker's last stamp, and makes no change of its own", async t => {
  const { dir, state } = await shared(t);
  let sort = "recent", clock = 1_000, held: Promise<void> | null = null;
  const adapter = { store: "display", families: ["display.home_sort"], read: async () => { const seen = sort; await held; return { "display.home_sort": seen }; }, write: async () => [] } as unknown as SyncAdapter;
  const make = (directory: string) => trackPersistence(dir, new SettingsSync({ directory, adapters: [adapter], here: () => "dev-box", tracked: async () => 0, now: () => clock }));
  // The previous worker saves through a folder of its own here, copied over as its last save.
  const theirs = await tempDir(t, "follow-files-old-sync-"), old = make(theirs), copy = async () => writeFile(join(dir, "settings-sync.json"), await text(theirs, "settings-sync.json"));
  await old.observe(); await old.flush(); await copy();
  let go!: () => void; held = new Promise<void>(r => { go = r; });
  const next = make(dir), view = next.view(), touched = next.observe(); // the feed of an open app, and a changed setting
  await next.load(); await new Promise(r => setImmediate(r)); // a round that may begin has read the stores by now
  const hold = held; held = null; clock = 2_000; sort = "name";
  await old.observe(); await old.flush(); await copy();
  held = hold; const release = await state.lock(); clock = 9_000; go();
  assert.deepEqual((await view).fields["display.home_sort"], { value: "name", at: 2_000, host: "dev-box" });
  assert.equal(await touched, false); await next.flush();
  assert.deepEqual(JSON.parse(await text(dir, "settings-sync.json")).fields, JSON.parse(await text(theirs, "settings-sync.json")).fields);
  await release();
});

test("a stop during the wait doesn't wait for settings sync", { timeout: 10_000 }, async t => {
  const { dir, state } = await shared(t);
  const sync = trackPersistence(dir, new SettingsSync({ directory: dir, adapters: [], here: () => null, tracked: async () => 0 }));
  void sync.view(); await sync.flush(); await state.close();
  assert.deepEqual((await readdir(dir)).filter(f => f.startsWith("settings-sync")), []);
});

test("a worker that stops while it waits writes nothing, and a folder nobody locks is never held back", async t => {
  const { dir, state, next } = await shared(t); const before = await text(dir, "agents.json");
  await assert.rejects(next.setWait(false), /nothing was saved/);
  await state.close(); await next.flush();
  assert.equal(await text(dir, "agents.json"), before);
  const free = await tempDir(t, "follow-files-no-lock-"), store = testStore(AgentSettingsStore, free);
  await store.setAgentMessagesPerHour(5); await store.flush(); assert.equal(await perHour(free), 5);
});

for (const [point, after] of [["answered", 40], ["syncing", 40], ["landed", 77]] as const) test(`a worker killed when its save is ${point}: the file is whole and the next worker goes on from it`, { timeout: 60_000 }, async t => {
  const dir = await tempDir(t, "follow-save-crash-");
  const first = testStore(AgentSettingsStore, dir); await first.setAgentMessagesPerHour(40); await first.flush();
  const child = spawn(process.execPath, ["--import", "tsx", join(import.meta.dirname, "support", "save-crash.ts")], { env: { ...process.env, SAVE_DIR: dir, SAVE_CRASH: point }, stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); });
  let said = ""; child.stdout!.on("data", d => { said += d; });
  await until(() => said.includes(point), `the worker says ${point}`, 45_000);
  const gone = once(child, "exit"); child.kill("SIGKILL"); await gone;
  // What was accepted and hadn't reached the disk is lost with the process; never more than that.
  assert.equal(await perHour(dir), after);
  const state = testStore(Store, dir, 20); state.awaitLock(); const release = await state.lock();
  const next = testStore(AgentSettingsStore, dir);
  await next.setWait(false); await next.flush();
  assert.deepEqual([await perHour(dir), JSON.parse(await text(dir, "agents.json")).enable_wait], [after, false]);
  await release();
});

test("a full disk: the old file stays whole, the change is tried again, and it lands once there is room", async t => {
  const dir = await tempDir(t, "follow-full-disk-"), path = join(dir, "settings.json");
  await writeFile(path, JSON.stringify({ n: 1 }));
  const probe = await open(join(dir, "probe"), "w"); const proto = Object.getPrototypeOf(probe) as { writeFile(...a: unknown[]): Promise<void> }; await probe.close();
  const real = proto.writeFile; let full = true; t.after(() => { proto.writeFile = real; });
  // Half of it fits, as on a disk that fills up during the write.
  proto.writeFile = async function (this: unknown, data: unknown, ...rest: unknown[]) {
    if (!full) return real.call(this, data, ...rest);
    await real.call(this, String(data).slice(0, 3)); throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
  };
  const file = trackPersistence(dir, new WriteBehind<{ n: number }>({ path, encode: v => JSON.stringify(v), forget: () => undefined, retryMs: () => 5, log: () => undefined }));
  file.set({ n: 2 });
  await until(() => file.attempts >= SURFACE_AFTER);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { n: 1 });
  full = false; await until(() => file.writes === 1);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { n: 2 });
  assert.deepEqual((await readdir(dir)).filter(f => f.endsWith(".tmp")), [], "no half file is left behind");
});

test("a stop ends in time with a save waiting: written when the disk answers, given up when it hangs", async t => {
  for (const hangs of [false, true]) {
    const dir = await tempDir(t, "follow-stop-save-"), store = testStore(AgentSettingsStore, dir, { delayMs: 3_600_000 });
    await store.setAgentMessagesPerHour(77); assert.equal(store.persist.dirty, true);
    const flush = hangs ? () => new Promise<void>(() => undefined) : () => store.flush();
    let unlocked = false; const began = performance.now();
    await stopWorker({ ready: Promise.resolve(), actions: { close: async () => {} }, closeConnections: async () => {}, engine: { stop: async () => {} }, store: { close: async () => {} }, files: [{ flush }], unlock: async () => { unlocked = true; } });
    assert.ok(unlocked && performance.now() - began < 10_000, "the stop has a deadline");
    if (!hangs) assert.equal(await perHour(dir), 77);
  }
});
