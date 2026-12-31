import { testStore, trackPersistence, rm, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { HostsSeenStore, hostsSeenNow } from "../server/hosts-seen";
import { InboxStore } from "../server/inbox";
import { Store } from "../server/store";
import { ReviewerConfigStore } from "../server/reviewer-config";
import { AgentSettingsStore } from "../server/agent-settings";
import { stopWorker } from "../server/teardown";
import { SURFACE_AFTER, WriteBehind, WriteHealth } from "../server/write-behind";
import type { HostsSeen } from "../shared/hosts-seen";
import { emptyReviewerConfig, reviewerConfig, setReviewerConfig } from "../shared/reviewers";
import { slowFsync } from "./support/slow-disk";
import { until } from "./support/until";

// Invariant an-ack-never-waits-on-the-disk (server/write-behind.ts): no client RPC's reply waits on an fsync, and no
// read queues behind a write in flight. 2026-11-13/14 CI (rpc-ack): follow.inbox-list waited 664 ms behind an
// inbox.json write and follow.save-reviewers 1458 ms on reviewers.json's fsync, with the event loop idle. The
// end-to-end guard is tests/rpc-ack.test.ts, which runs every client RPC with fsync 2 s slow.

const SLOW_MS = 1_000;
/** Well under SLOW_MS: a call that waited on the fsync can't pass. */
const FAST_MS = 150;

async function dir(t: { after(fn: () => unknown): void }) {
  const d = await tempDir(t, "follow-ack-disk-");
  return d;
}
/** A write window no test outlives: the save stays pending until flush() or the worker's stop. */
const HELD = { delayMs: 3_600_000 };
const macrotask = () => new Promise<void>(r => setImmediate(r));
/** Gives a store's timer and write the time a loaded runner gives them: until it is clean, or 200 ms. */
async function letItLand(store: { persist: { readonly dirty: boolean } }) {
  const end = Date.now() + 200;
  while (store.persist.dirty && Date.now() < end) await new Promise(r => setTimeout(r, 5));
}
async function timed<T>(work: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const start = performance.now(); const value = await work(); return { value, ms: performance.now() - start };
}

test("an-ack-never-waits-on-the-disk: an inbox read or mutation during a slow inbox.json write answers at once", async t => {
  const d = await dir(t);
  const disk = await slowFsync(SLOW_MS); t.after(() => disk.undo());
  const store = testStore(InboxStore, d, Date.now, 20);
  await store.mutate(s => { s.importedAt = "2026-11-10T00:00:00.000Z"; });
  await until(() => disk.syncs() >= 1); // the window's write is in its fsync now
  const read = await timed(() => store.snapshot());
  assert.ok(read.ms < FAST_MS, `snapshot waited ${Math.round(read.ms)} ms on the write in flight`);
  assert.equal(read.value.importedAt, "2026-11-10T00:00:00.000Z", "the read sees the change before it lands");
  const change = await timed(() => store.mutate(s => { s.primedAt = "2026-11-10T00:00:01.000Z"; }));
  assert.ok(change.ms < FAST_MS, `a mutation waited ${Math.round(change.ms)} ms on the write in flight`);
  await store.flush();
  const file = JSON.parse(await readFile(join(d, "inbox.json"), "utf8"));
  assert.equal(file.importedAt, "2026-11-10T00:00:00.000Z");
  assert.equal(file.primedAt, "2026-11-10T00:00:01.000Z", "the newer change lands too, after the one in flight");
});

test("an-ack-never-waits-on-the-disk: save-reviewers' save returns before the fsync, and reviewers.json lands after", async t => {
  const d = await dir(t);
  const disk = await slowFsync(SLOW_MS); t.after(() => disk.undo());
  t.after(() => setReviewerConfig(emptyReviewerConfig()));
  const store = testStore(ReviewerConfigStore, d);
  const save = await timed(() => store.save("example/app", [{ login: "ana", name: "Ana" }]));
  assert.ok(save.ms < FAST_MS, `save waited ${Math.round(save.ms)} ms on the disk`);
  assert.deepEqual(reviewerConfig().repos["example/app"]?.map(r => r.login), ["ana"], "the saved list is what Needs you reads at once");
  assert.deepEqual((await store.read()).repos["example/app"]?.map(r => r.login), ["ana"], "memory is authoritative before the file lands");
  assert.equal(existsSync(join(d, "reviewers.json")), false, "the reply came before the write");
  await store.flush();
  assert.deepEqual(JSON.parse(await readFile(join(d, "reviewers.json"), "utf8")).repos, { "example/app": [{ login: "ana", name: "Ana" }] });
  assert.equal((await stat(join(d, "reviewers.json"))).mode & 0o777, 0o600, "owner-only, as before");
});

const seenAt = (version: string): HostsSeen => ({ at: 1, target: version, hosts: [{ id: "a", label: "dev-box", here: true, online: true, assistant: false, followUp: true, version, seenAt: 1, state: "Up to date", behind: false }] });

test("an-ack-never-waits-on-the-disk: the Hosts card's hand-over returns before the write, is readable at once, and two land in order", async t => {
  const d = await dir(t); HostsSeenStore.reset(); t.after(() => HostsSeenStore.reset());
  const disk = await slowFsync(SLOW_MS); t.after(() => disk.undo());
  const store = testStore(HostsSeenStore, d); await store.load();
  const landed = async () => (JSON.parse(await readFile(join(d, "hosts-seen.json"), "utf8")) as HostsSeen).target;
  const first = await timed(() => store.set(seenAt("2.9.0")));
  assert.ok(first.ms < FAST_MS, `set waited ${Math.round(first.ms)} ms on the disk`);
  assert.equal(existsSync(join(d, "hosts-seen.json")), false, "the reply came before the write");
  assert.equal(hostsSeenNow()?.target, "2.9.0", "readable at once");
  await until(() => disk.syncs() >= 1); // the first write is in its fsync now
  const second = await timed(() => store.set(seenAt("2.9.1")));
  assert.ok(second.ms < FAST_MS, `set waited ${Math.round(second.ms)} ms on the write in flight`);
  assert.equal((await store.read())?.target, "2.9.1");
  await store.flush();
  assert.equal(await landed(), "2.9.1", "the newer one lands last");
  assert.equal(store.persist.writes, 2, "one write each, one after the other");
});

test("an-ack-never-waits-on-the-disk: a hosts-seen.json that can't be written is logged, kept and retried", async t => {
  const d = await dir(t); HostsSeenStore.reset(); t.after(() => HostsSeenStore.reset());
  const blocked = join(d, "blocked");
  await writeFile(blocked, "a file where the folder should be");
  const warn = t.mock.method(console, "warn", () => undefined);
  const store = testStore(HostsSeenStore, blocked);
  await store.set(seenAt("2.9.0")); // answers all the same
  await until(() => store.persist.attempts >= 1);
  assert.match(String(warn.mock.calls[0]?.arguments[0]), /^\[follow-up\] couldn't save hosts-seen\.json \(attempt 1\): .*; kept in memory, retrying$/);
  assert.equal(hostsSeenNow()?.target, "2.9.0");
  await rm(blocked); // the disk recovers
  await until(() => store.persist.writes === 1);
  assert.equal((JSON.parse(await readFile(join(blocked, "hosts-seen.json"), "utf8")) as HostsSeen).target, "2.9.0");
});

test("an-ack-never-waits-on-the-disk: validation still rejects before the reply, and nothing is saved", async t => {
  const d = await dir(t);
  const store = testStore(AgentSettingsStore, d);
  await assert.rejects(store.save("about", { provider: "has spaces" }), /isn't valid/);
  assert.equal(store.persist.dirty, false, "a refused change is never queued for the disk");
  assert.equal((await store.role("about")).isDefault, true, "memory keeps the old value");
  await store.flush();
  assert.equal(existsSync(join(d, "agents.json")), false);
});

test("an-ack-never-waits-on-the-disk: the worker's stop writes a pending settings save before the lock goes", async t => {
  const d = await dir(t);
  // HELD: only stopWorker writes them. With the default 0 ms window the first save lands on the next macrotask, so
  // "still pending" raced the second save's await on a loaded runner (CI 2026-12-20); the yield makes that race certain.
  const agents = testStore(AgentSettingsStore, d, HELD);
  const reviewers = testStore(ReviewerConfigStore, d, HELD);
  t.after(() => setReviewerConfig(emptyReviewerConfig()));
  await agents.setWait(false);
  await letItLand(agents);
  await reviewers.save(null, [{ login: "lead", name: null }]);
  await letItLand(reviewers);
  assert.ok(agents.persist.dirty && reviewers.persist.dirty, "both saves are still pending");
  let unlockedWith: string[] | null = null;
  await stopWorker({
    ready: Promise.resolve(), actions: { close: async () => {} }, closeConnections: async () => {}, engine: { stop: async () => {} },
    store: { close: async () => {} }, files: [agents, reviewers],
    unlock: async () => { unlockedWith = [existsSync(join(d, "agents.json")), existsSync(join(d, "reviewers.json"))].map(String); },
  });
  assert.deepEqual(unlockedWith, ["true", "true"], "both files were written before the lock was released");
  assert.equal(JSON.parse(await readFile(join(d, "agents.json"), "utf8")).enable_wait, false);
  assert.deepEqual(JSON.parse(await readFile(join(d, "reviewers.json"), "utf8")).defaults, [{ login: "lead", name: null }]);
});

test("a store's default 0 ms window writes on the next macrotask: a 'still pending' assertion needs a held window", async t => {
  const d = await dir(t);
  const quick = testStore(AgentSettingsStore, d);
  const held = testStore(AgentSettingsStore, join(d, "held"), HELD);
  await mkdir(join(d, "held"));
  await quick.setWait(false); await held.setWait(false);
  await until(() => !quick.persist.dirty);
  assert.equal(existsSync(join(d, "agents.json")), true, "the default window wrote it without a flush");
  await macrotask(); await macrotask();
  assert.equal(held.persist.dirty, true, "a held window waits for flush() or the worker's stop");
  await held.flush();
  assert.equal(existsSync(join(d, "held", "agents.json")), true);
});

test("an-ack-never-waits-on-the-disk: a failing write logs, retries with backoff, surfaces after a few attempts, then lands once the disk recovers", async t => {
  const d = await dir(t);
  const blocked = join(d, "blocked");
  await writeFile(blocked, "a file where the folder should be"); // every write fails (ENOTDIR) until it goes
  const logs: string[] = []; const health = new WriteHealth(); const waits: number[] = [];
  const file = trackPersistence(blocked, new WriteBehind<{ n: number }>({ path: join(blocked, "settings.json"), encode: v => JSON.stringify(v), forget: () => undefined, retryMs: attempt => { waits.push(attempt); return 20; }, health, log: line => logs.push(line) }));
  file.set({ n: 1 });
  await until(() => file.attempts >= SURFACE_AFTER);
  assert.equal(health.message() !== null, true, `after ${SURFACE_AFTER} attempts the worker's error line names it`);
  assert.match(health.message()!, /couldn't save settings\.json \(\d+ attempts: .*\)\. Your change is kept and saving keeps retrying/);
  assert.ok(logs.length >= SURFACE_AFTER && logs.every(l => /^\[follow-up\] couldn't save settings\.json \(attempt \d+\): .*; kept in memory, retrying$/.test(l)), logs.join("\n"));
  assert.deepEqual(waits.slice(0, 3), [1, 2, 3], "each retry asks the backoff for its attempt");
  file.set({ n: 2 }); // a newer value replaces the one that kept failing
  await rm(blocked); // the disk recovers
  await until(() => file.writes === 1);
  assert.deepEqual(JSON.parse(await readFile(join(blocked, "settings.json"), "utf8")), { n: 2 }, "the newest value lands, once");
  assert.equal(health.message(), null, "the error line clears once it lands");
  assert.equal(file.attempts, 0);
  assert.match(logs.at(-1)!, /^\[follow-up\] saved settings\.json after \d+ failed attempts$/);
});

test("an-ack-never-waits-on-the-disk: the worker shows a save that keeps failing as its error line", async () => {
  const source = await readFile("index.server.ts", "utf8");
  assert.equal(source.match(/loadError \?\? hookError \?\? writeHealth\.message\(\) \?\? engine\.error/g)?.length, 3, "follow.list, follow.get and the workspaces feed carry it");
  assert.match(source, /for \(const file of \[store, contextRequests\.persist, reviewerStore\.persist, agentSettings\.persist, prWorkflow\.persist, inbox\.store\.persist, deviceZone\.persist\]\) file\.health = writeHealth;/);
  assert.match(source, /new HostsSeenStore\(directory\); hostsSeen\.persist\.health = writeHealth;/);
  assert.match(source, /stopWorker\(\{[^}]*?\bfiles: \[contextRequests, checkWatches, reviewerStore, agentSettings, prWorkflow, labelQueues, queue, prStats, alerts, deviceZone, hostsSeen, prInboxFile, githubUsage\(\), jobRuns\(\), prOpeners\]/, "the message queue, the waits for checks, PR stats, other plugins' items and the job register land their last write at stop too");
});

test("an-ack-never-waits-on-the-disk: a failing state.json write retries, surfaces after SURFACE_AFTER attempts, and clears once it lands", async t => {
  const d = await dir(t);
  const store = testStore(Store, d, 10);
  const health = new WriteHealth(); const logs: string[] = [];
  store.health = health; store.retryMs = () => 20; store.log = line => logs.push(line);
  await store.mutate(s => { s.projectDefaults = { acme: true }; });
  await store.flush();
  assert.deepEqual(JSON.parse(await readFile(join(d, "state.json"), "utf8")).projectDefaults, { acme: true });
  // Every write fails while a directory sits where state.json goes (the rename can't replace it).
  await rm(join(d, "state.json")); await mkdir(join(d, "state.json", "blocker"), { recursive: true });
  await store.mutate(s => { s.projectDefaults = { acme: false }; });
  await until(() => store.attempts >= SURFACE_AFTER);
  assert.deepEqual((await store.snapshot()).projectDefaults, { acme: false }, "memory stays authoritative while the file can't be written");
  assert.match(health.message() ?? "", /couldn't save state\.json \(\d+ attempts: .*\)\. Your change is kept and saving keeps retrying/, "the worker's error line names it");
  assert.ok(logs.length >= SURFACE_AFTER && logs.every(l => /^\[follow-up\] couldn't save state\.json \(attempt \d+\): .*; kept in memory, retrying$/.test(l)), logs.join("\n"));
  await rm(join(d, "state.json"), { recursive: true }); // the disk recovers; no new change is needed for the retry
  await until(() => store.attempts === 0);
  assert.deepEqual(JSON.parse(await readFile(join(d, "state.json"), "utf8")).projectDefaults, { acme: false }, "the retry wrote the held state");
  assert.equal(health.message(), null, "the error line clears once it lands");
  assert.match(logs.at(-1)!, /^\[follow-up\] saved state\.json after \d+ failed attempts$/);
  await store.close();
});
