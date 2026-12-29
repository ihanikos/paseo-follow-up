import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Governor } from "../server/governor";
import { fakeServer } from "./support/hanging-host";

// A test that starts the real worker never depends on how full or busy the machine is (tests/support/calm-machine.ts).

test("a worker's governor in a test reads nothing of this machine; one with its own readings keeps them", async () => {
  fakeServer();
  const own = await new Governor().sample();
  assert.deepEqual([own.level, own.memoryPct, own.memoryPressure, own.cpuPressure], ["ok", null, null, null]);
  const full: Record<string, string> = { "/proc/self/cgroup": "0::/paseo\n", "/cg/paseo/memory.high": "1000000000", "/cg/paseo/memory.current": "800000000", "/cg/paseo/memory.stat": "inactive_file 0\n" };
  const busy = new Governor(async path => full[path] ?? Promise.reject(new Error("no such file")), () => undefined, "/cg");
  assert.equal((await busy.sample()).level, "constrained");
});

test("every test that starts the real worker goes through fakeServer", () => {
  const folder = import.meta.dirname, files = [folder, join(folder, "support")].flatMap(d => readdirSync(d).filter(f => /\.tsx?$/.test(f)).map(f => join(d, f)));
  const starts = files.map(f => ({ f, text: readFileSync(f, "utf8") })).filter(x => /\bimport\(\s*"(?:\.\.\/)+index\.server(?:\.ts)?"\s*\)|\bfrom "(?:\.\.\/)+index\.server(?:\.ts)?"/.test(x.text));
  assert.ok(starts.length > 15, "the tests that start it were found");
  assert.deepEqual(starts.filter(x => !/\bfakeServer\(\)/.test(x.text)).map(x => x.f), [], "start the worker on fakeServer() (tests/support/hanging-host.ts), or its governor reads the real machine");
});
