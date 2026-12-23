import { testStore, rm, tempDir } from "./support/store-temp-dir";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { fork, spawn, type ChildProcess } from "node:child_process";
import { readFile, utimes, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { OWNER_START_SLACK_MS, RECOVERY_STALE_MS, Store, workerOwner } from "../server/store";
import { fakeServer, hangingHost } from "./support/hanging-host";
import { until } from "./support/until";

/**
 * a-new-worker-starts-once-the-old-one-exits. 2026-11-16: Paseo updated itself and restarted its daemon worker, which
 * exited without stopping its plugins; the old Follow-up worker outlived it while the new daemon started a new one.
 * Its Store.lock found worker.lock owned by a live pid and threw, start-up turned that into a permanent load error,
 * and Follow-up stayed down after the old worker exited, until the plugin was reloaded.
 */
const FAST = { fast: 100, fastForMs: 60_000, slow: 30_000 };

async function previousWorker(t: TestContext, lock: string, holdMs: number): Promise<ChildProcess> {
  const child = spawn(process.execPath, [join(import.meta.dirname, "fixtures/plugin-process.mjs"), lock, String(holdMs)], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); });
  await once(child.stdout!, "data");
  return child;
}
async function directory(t: TestContext) {
  const dir = await tempDir(t, "follow-lock-");
  return dir;
}

test("a-new-worker-starts-once-the-old-one-exits: the lock waits for a live previous worker and is claimed once it exits", async t => {
  const dir = await directory(t);
  // The previous worker holds the lock until the wait is seen, then dies without releasing it (never a fixed hold: a
  // slow start reached the lock after a 3 s hold ended, 2026-12-09).
  const old = await previousWorker(t, join(dir, "worker.lock"), 120_000);
  const store = testStore(Store, dir); t.after(() => store.close().catch(() => undefined));
  const waits: (number | null)[] = [];
  const unlock = await store.lock({ onWait: pid => { if (waits.push(pid) === 2) old.kill("SIGKILL"); }, pollMs: FAST });
  assert.ok(old.exitCode !== null || old.signalCode !== null, "claimed only after the previous worker exited");
  assert.ok(waits.length >= 2, "it waited for the previous worker");
  assert.ok(waits.length > 0 && waits.every(pid => pid === old.pid), "it reported the wait, naming the previous worker");
  assert.match(await readFile(join(dir, "worker.lock"), "utf8"), new RegExp(`^${process.pid}:`));
  await unlock();
  assert.equal(existsSync(join(dir, "worker.lock")), false);
});

test("a-new-worker-starts-once-the-old-one-exits: a reused pid that isn't a plugin process doesn't hold the lock", async t => {
  const dir = await directory(t);
  const other = spawn("sleep", ["30"], { stdio: "ignore" }); t.after(() => other.kill("SIGKILL"));
  await writeFile(join(dir, "worker.lock"), `${other.pid}:an-old-worker`);
  assert.equal(workerOwner(other.pid!), false, "a running pid that is not a plugin process");
  const store = testStore(Store, dir); t.after(() => store.close().catch(() => undefined));
  const waits: (number | null)[] = [];
  await store.lock({ onWait: pid => waits.push(pid), pollMs: FAST });
  assert.deepEqual(waits, [], "stale at once: no wait");
  assert.match(await readFile(join(dir, "worker.lock"), "utf8"), new RegExp(`^${process.pid}:`));
});

test("a-new-worker-starts-once-the-old-one-exits: a plugin process that started after the lock was written doesn't hold it", async t => {
  // The dead owner's pid reused by another plugin's worker: a daemon restart starts every plugin process at once.
  const dir = await directory(t);
  const other = await previousWorker(t, "-", 30_000);
  const lock = join(dir, "worker.lock");
  await writeFile(lock, `${other.pid}:the-dead-worker`);
  const written = new Date(Date.now() - 4 * OWNER_START_SLACK_MS);
  await utimes(lock, written, written);
  assert.equal(workerOwner(other.pid!, written.getTime()), false, "started after the lock: not its owner");
  assert.equal(workerOwner(other.pid!, Date.now()), true, "the same process counts for a lock written after it started");
  const store = testStore(Store, dir); t.after(() => store.close().catch(() => undefined));
  const waits: (number | null)[] = [];
  await store.lock({ onWait: pid => waits.push(pid), pollMs: FAST });
  assert.deepEqual(waits, [], "stale at once: no wait on an unrelated plugin's worker");
  assert.match(await readFile(lock, "utf8"), new RegExp(`^${process.pid}:`));
});

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await once(child, "exit");
  return child.pid!;
}

test("a-new-worker-starts-once-the-old-one-exits: a clear claim left by a worker that died mid-clear is removed, and the lock is claimed", async t => {
  // A worker killed between taking worker.lock.recovery and removing it (SIGKILL, OOM) left it for good: every start
  // then waited on it forever, and said nothing.
  for (const left of ["dead holder", "empty and old", "live but older than RECOVERY_STALE_MS"]) {
    const dir = await directory(t);
    const lock = join(dir, "worker.lock");
    await writeFile(lock, `${await deadPid()}:the-dead-worker`);
    if (left === "dead holder") await writeFile(`${lock}.recovery`, String(await deadPid()));
    else if (left === "empty and old") await writeFile(`${lock}.recovery`, "");
    else await writeFile(`${lock}.recovery`, String((await previousWorker(t, "-", 30_000)).pid));
    if (left !== "dead holder") { const old = new Date(Date.now() - 2 * RECOVERY_STALE_MS); await utimes(`${lock}.recovery`, old, old); }
    const store = testStore(Store, dir); t.after(() => store.close().catch(() => undefined));
    const waits: (number | null)[] = [];
    await store.lock({ onWait: pid => waits.push(pid), pollMs: FAST });
    assert.deepEqual(waits, [], `${left}: cleared at once, no wait`);
    assert.match(await readFile(lock, "utf8"), new RegExp(`^${process.pid}:`), left);
    assert.equal(existsSync(`${lock}.recovery`), false, left);
  }
});

test("a-new-worker-starts-once-the-old-one-exits: a live worker clearing the lock is waited for, and the wait is reported", async t => {
  const dir = await directory(t);
  const lock = join(dir, "worker.lock");
  await writeFile(lock, `${await deadPid()}:the-dead-worker`);
  const clearer = await previousWorker(t, "-", 30_000);
  await writeFile(`${lock}.recovery`, String(clearer.pid));
  setTimeout(() => void rm(`${lock}.recovery`, { force: true }), 1_000);
  const store = testStore(Store, dir); t.after(() => store.close().catch(() => undefined));
  const waits: (number | null)[] = [];
  await store.lock({ onWait: pid => waits.push(pid), pollMs: FAST });
  assert.ok(waits.length > 0 && waits.every(pid => pid === clearer.pid), "it reported waiting on the worker clearing the lock");
  assert.match(await readFile(lock, "utf8"), new RegExp(`^${process.pid}:`));
});

test("a-new-worker-starts-once-the-old-one-exits: only a lock with no valid owner is an error, and stopping ends the wait", async t => {
  const dir = await directory(t);
  await writeFile(join(dir, "worker.lock"), "not-a-pid");
  await assert.rejects(testStore(Store, dir).lock({ pollMs: FAST }), /invalid owner/);
  const live = await directory(t);
  await previousWorker(t, join(live, "worker.lock"), 60_000);
  const store = testStore(Store, live);
  const waiting = store.lock({ pollMs: { fast: 30_000, fastForMs: 60_000, slow: 30_000 } });
  await new Promise(resolve => setTimeout(resolve, 200));
  const stopped = Date.now();
  await store.close();
  await assert.rejects(waiting, /stopping/);
  assert.ok(Date.now() - stopped < 1_000, "close ends a 30 s wait at once");
});

test("a-new-worker-starts-once-the-old-one-exits: the worker answers that it is waiting, never a load error, and starts when the lock frees", { timeout: 120_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  // Held until the test has seen the wait (a fixed 3 s hold raced start-up: under load the worker took 2.4-6.3 s to
  // reach the lock, and found it already free, 2026-12-09).
  const old = await previousWorker(t, join(host.directory, "worker.lock"), 120_000);
  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer();
  const stop = contribute(server as never) as unknown as () => Promise<void>;
  t.after(() => stop());
  const list = () => handlers.get("follow.list")!.run({}, { paseo: {} }) as Promise<{ error: string | null; full?: boolean }>;
  // Before it reaches the lock, start-up (onboarding) is still running and list waits on it: poll with a short cap.
  const quick = () => Promise.race([list(), new Promise<null>(r => setTimeout(() => r(null), 100))]);
  let during = null as Awaited<ReturnType<typeof quick>>;
  await until(async () => /Waiting/.test((during = await quick())?.error ?? ""), "the worker to say it is waiting", 60_000);
  assert.ok(during, "list answers at once while the worker waits");
  assert.match(during!.error ?? "", /Waiting for the previous Follow-up worker to exit \(pid \d+\)/, "it says it is waiting, at once");
  assert.equal(during!.full, false, "and keeps the client's last list");
  const exited = once(old, "exit");
  old.kill("SIGKILL"); // dies holding the lock, as a worker the host killed would
  await exited;
  let after = await list();
  await until(async () => { if (!after.error || !/Waiting/.test(after.error)) return true; after = await list(); return false; }, "the new worker to start", 20_000);
  assert.doesNotMatch(after.error ?? "", /could not start|Waiting/, "it started once the previous worker exited");
  assert.match(await readFile(join(host.directory, "worker.lock"), "utf8"), new RegExp(`^${process.pid}:`));
});

async function orphanGoesAway(t: TestContext, env: NodeJS.ProcessEnv = {}) {
  const child = fork(join(import.meta.dirname, "fixtures/orphan-worker.ts"), [], { execArgv: ["--import", "tsx"], stdio: ["ignore", "ignore", "inherit", "ipc"], env: { ...process.env, ...env } });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); });
  const [{ lock }] = await once(child, "message") as [{ lock: string }];
  const gone = Date.now();
  const exited = once(child, "exit");
  child.disconnect();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const exit = await Promise.race([exited.then(() => "exited"), new Promise(r => { timer = setTimeout(() => r("alive"), 10_000); })]).finally(() => clearTimeout(timer));
  t.diagnostic(`disconnect-to-exit: ${Date.now() - gone} ms; lock remains: ${existsSync(lock)}`);
  assert.equal(exit, "exited", "the worker exits once its host's channel closes");
  // A coarse limit with room for a slow runner, not Paseo's 2 s: tests/worker-stop-whole.test.ts guards the deadline itself.
  assert.ok(Date.now() - gone < 3_000, `the worker exits soon after its host goes away: ${Date.now() - gone} ms`);
  assert.equal(existsSync(lock), false, "and frees the lock on the way out");
}

test("a-new-worker-starts-once-the-old-one-exits: a worker whose host goes away stops, frees the lock and exits", { timeout: 120_000 }, async t => {
  // 2026-11-16: the daemon worker exited without stopping its plugins and its tree kill missed them; the orphaned
  // worker kept its timers, and with them the lock. Paseo's plugin process exits only when Follow-up lets it.
  await orphanGoesAway(t);
});

test("a-written-claim-is-released: a host that goes away right after the claim is written, before lock() returns, still frees it", { timeout: 120_000 }, async t => {
  // 2026-12-09, CI (1 run in ~15 under load locally): the lock was on disk, the host went away, and stop passed
  // stopWorker the release start-up hadn't been handed yet (null), so the worker exited 1.25 s later holding the
  // lock. SLOW_LOCK_RETURN_MS holds that window open, so it fails every time without invariant 380.
  await orphanGoesAway(t, { SLOW_LOCK_RETURN_MS: "800" });
});

test("a-written-claim-is-released: a lock() that close() overtakes leaves no claim behind, and refuses", async t => {
  const dir = await directory(t);
  const store = testStore(Store, dir);
  const lock = join(dir, "worker.lock");
  const pending = store.lock({ pollMs: FAST });
  await store.close();
  await assert.rejects(pending, /stopping/i, "a lock claimed after close is refused");
  assert.equal(existsSync(lock), false, "and its claim is already gone");
  store.releaseLock(); // Nothing left to release is harmless.
});

test("a-written-claim-is-released: the store releases a claim it wrote before lock() has returned", async t => {
  const dir = await directory(t);
  const store = testStore(Store, dir); t.after(() => store.close().catch(() => undefined));
  const lock = join(dir, "worker.lock");
  const pending = store.lock({ pollMs: FAST });
  let returned = false; void pending.then(() => { returned = true; });
  await until(async () => existsSync(lock) && (await readFile(lock, "utf8").catch(() => "")).startsWith(`${process.pid}:`), "the claim on disk", 5_000);
  store.releaseLock();
  assert.equal(existsSync(lock), false, `the claim is released${returned ? "" : " before lock() returned"}`);
  await pending;
});

test("worker lock: release removes our claim before yielding and preserves a replacement claim", async t => {
  const dir = await directory(t);
  const store = testStore(Store, dir);
  const lock = join(dir, "worker.lock");
  const unlock = await store.lock();
  const released = unlock();
  const remains = existsSync(lock);
  await released;
  assert.equal(remains, false, "lock release must not wait in the filesystem queue after the stop deadline");
  await unlock(); // Already removed is harmless.
  await writeFile(lock, "123:replacement");
  await unlock();
  assert.equal(await readFile(lock, "utf8"), "123:replacement", "never remove a later worker's claim");
});

test("psFacts: a process's command line and start from ps, for hosts without /proc (macOS); null for no process", async () => {
  const { psFacts } = await import("../server/store");
  const me = psFacts(process.pid);
  assert.ok(me, "ps knows this process");
  assert.match(me.command, /node/, "its command line");
  const started = Date.now() - process.uptime() * 1000;
  assert.ok(me.started !== null && Math.abs(me.started - started) < 5_000, `started ${me.started} vs ${started}`);
  assert.equal(psFacts(2 ** 22 + 7), null, "a pid nothing runs as");
});
