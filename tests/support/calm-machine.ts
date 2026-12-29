import { Governor } from "../../server/governor";

/**
 * The real worker's governor reads the machine it runs on: at 75% of Paseo's memory limit, or under CPU pressure, it holds
 * the worker's passes, and a test that waits for one goes red (2026-12-29: rpc-client-ends failed on every run on a full
 * VM and passed in CI). Here that machine is calm. A test that wants a busy one says so itself: a Governor made with its
 * own readings keeps them, and `allowsBackground` can be mocked. Called by `fakeServer`, which every test that starts the
 * worker goes through (tests/worker-tests-read-no-machine.test.ts).
 */
export function calmMachine(): void {
  if (done) return;
  done = true;
  const sample = Governor.prototype.sample;
  Governor.prototype.sample = function (this: Governor) {
    const own = this as unknown as { read: unknown };
    if (own.read === readings) own.read = nothing;
    return sample.call(this);
  };
}
let done = false;
/** What a Governor reads with when nobody hands it anything. */
const readings = (new Governor() as unknown as { read: unknown }).read;
/** Unreadable means unknown, never over a limit. */
const nothing = async (path: string): Promise<string> => { throw new Error(`a test's worker doesn't read ${path}`); };
