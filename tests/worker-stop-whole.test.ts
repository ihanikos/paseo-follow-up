import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fakeServer, hangingHost } from "./support/hanging-host";
import { workspace } from "./fixtures";

/**
 * worker-stop-never-waits-on-a-stuck-pass (invariant 10) over the worker's whole stop(), not stopWorker alone.
 * 2026-12-22, CI: a wait with its own 1.5 s ran before stopWorker's 1.5 s, so a stop during a stuck start-up took
 * 2.7 s. Paseo sends SIGTERM 2 s after "shutdown": what stop alone saves was lost and worker.lock stayed behind.
 *
 * The clock is the test's: it moves to where the one deadline ends its waits on work and no further, so a second wait
 * never ends on any machine, and a slow machine can't fail the test.
 */
test("worker stop: the whole stop ends within its one deadline while start-up is stuck, with what was pending saved and the lock gone", { timeout: 120_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  const { Store } = await import("../server/store");
  const { stopDeadline } = await import("../server/teardown");
  type Worker = InstanceType<typeof Store>;
  // Start-up claims the lock and never gets further.
  let claimed!: (store: Worker) => void; const holding = new Promise<Worker>(resolve => { claimed = resolve; });
  const lock = Store.prototype.lock;
  t.mock.method(Store.prototype, "lock", async function (this: Worker, ...args: Parameters<typeof lock>) {
    await lock.apply(this, args);
    claimed(this);
    return new Promise<never>(() => undefined);
  });
  const { default: contribute } = await import("../index.server");
  const stop = contribute(fakeServer().server as never) as unknown as () => Promise<void>;
  const store = await holding;
  const path = join(host.directory, "worker.lock");
  assert.ok(existsSync(path), "the worker holds the lock");

  // What a stuck start-up leaves pending: its batch (store.batch) holds the change in memory until the batch ends.
  let changed!: () => void; const pending = new Promise<void>(resolve => { changed = resolve; });
  void store.batch(async () => { await store.mutate(state => { state.workspaces.push(workspace({ id: "pending" })); }); changed(); await new Promise(() => undefined); });
  await pending;
  assert.equal(existsSync(join(host.directory, "state.json")), false, "the change is only in memory");

  const clearReal = globalThis.clearTimeout;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  // The mock clears only its own timers: stop also clears the real ones start-up set, or they hold this process open.
  const clearMocked = globalThis.clearTimeout;
  globalThis.clearTimeout = timer => { clearMocked(timer); clearReal(timer); };
  t.after(() => { globalThis.clearTimeout = clearReal; });
  let stopped = false;
  void stop().then(() => { stopped = true; });
  t.mock.timers.tick(stopDeadline().work.left());
  // Disk writes take real time; the test's clock stands still for them. `hung` only ends a stop that waits for more of it.
  const hung = process.hrtime.bigint() + 20_000_000_000n;
  while (!stopped && process.hrtime.bigint() < hung) { await new Promise(resolve => setImmediate(resolve)); t.mock.timers.tick(0); }
  assert.ok(stopped, "stop waited on something outside its one deadline");
  assert.equal(existsSync(path), false, "the lock is released");
  const saved = JSON.parse(await readFile(join(host.directory, "state.json"), "utf8")) as { workspaces: { id: string }[] };
  assert.deepEqual(saved.workspaces.map(w => w.id), ["pending"], "the pending change is saved");
});
