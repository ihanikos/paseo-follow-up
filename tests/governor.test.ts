import { testStore, rm, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { Governor, pressure, workingSet } from "../server/governor";
import { governorLevel, resourceMeter, resourceText, type Resources } from "../shared/resources";
import { Engine } from "../server/engine";
import { Store } from "../server/store";
import { join } from "node:path";
import { workspace } from "./fixtures";

const GB = 1024 ** 3;
function files(values: Record<string, string>) {
  return { values, read: async (path: string) => { if (!(path in values)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); return values[path]; } };
}
const psi = (some: number) => `some avg10=0.00 avg60=${some.toFixed(2)} avg300=0.00 total=1\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n`;

test("reads Paseo's cgroup and the host CPU, and levels follow the thresholds", async () => {
  const g = "/sys/fs/cgroup/system.slice/paseo.service";
  const f = files({ "/proc/self/cgroup": "0::/system.slice/paseo.service\n", [`${g}/memory.high`]: String(28 * GB), [`${g}/memory.current`]: String(14 * GB), [`${g}/memory.pressure`]: psi(0), "/proc/stat": "cpu  100 0 100 800 0 0 0 0 0 0\n", "/proc/pressure/cpu": psi(5) });
  const lines: string[] = [];
  const governor = new Governor(f.read, line => lines.push(line));
  let r = await governor.sample();
  assert.equal(r.memoryPct, 50); assert.equal(r.level, "ok"); assert.equal(r.cpuPct, null, "CPU needs two samples");
  f.values["/proc/stat"] = "cpu  150 0 150 900 0 0 0 0 0 0\n";
  f.values[`${g}/memory.current`] = String(21.5 * GB);
  r = await governor.sample();
  assert.equal(r.cpuPct, 50); assert.equal(r.memoryPct, 77); assert.equal(r.level, "constrained");
  assert.equal(governor.allowsBackground(), false); assert.equal(governor.allowsExtras(), true);
  f.values[`${g}/memory.current`] = String(24 * GB);
  r = await governor.sample(); assert.equal(r.level, "critical"); assert.equal(governor.allowsExtras(), false);
  assert.equal(lines.length, 2, "transitions are logged once each");
  assert.match(lines[0], /ok → constrained/);
});

test("reclaimable cache doesn't count: memory.current above memory.high with a 41% working set is ok", async () => {
  const g = "/sys/fs/cgroup/system.slice/paseo.service";
  // The 2026-11-09 disk scan: ~10 GB inactive_file and 7.7 GB slab_reclaimable charged to paseo.service.
  const stat = `anon ${Math.round(11.8 * GB)}\nfile ${Math.round(12 * GB)}\nactive_file ${1 * GB}\ninactive_file ${10 * GB}\nslab_reclaimable ${Math.round(7.7 * GB)}\nslab_unreclaimable ${200 * 1024 ** 2}\n`;
  const current = Math.round(12.6 * GB) + 10 * GB + Math.round(7.7 * GB);
  const f = files({ "/proc/self/cgroup": "0::/system.slice/paseo.service\n", [`${g}/memory.high`]: String(28 * GB), [`${g}/memory.current`]: String(current), [`${g}/memory.stat`]: stat, [`${g}/memory.pressure`]: psi(0), "/proc/pressure/cpu": psi(0) });
  assert.ok(current > 28 * GB, "memory.current alone is over memory.high");
  const r = await new Governor(f.read, () => {}).sample();
  assert.equal(r.memoryPct, 41); assert.equal(r.level, "ok");
  assert.equal(r.memoryBytes, Math.round(12.6 * GB) - 1 * GB);
  assert.equal(workingSet(100, null), 100, "without memory.stat it falls back to memory.current");
  assert.equal(workingSet(100, "inactive_file 300\n"), 0, "never negative");
});

/** A cgroup with a 26 GB memory.high; `current` is the sum of the parts, as the kernel counts it (shmem is part of file, not of *_file). */
function cgroup(parts: { anon: number; shmem?: number; active: number; inactive?: number; slab?: number; pressure?: number }) {
  const g = "/sys/fs/cgroup/system.slice/paseo.service", bytes = (gb = 0) => Math.round(gb * GB);
  const { anon, active, shmem = 0, inactive = 0, slab = 0 } = parts;
  const stat = Object.entries({ anon, file: shmem + active + inactive, shmem, active_file: active, inactive_file: inactive, slab_reclaimable: slab }).map(([k, v]) => `${k} ${bytes(v)}\n`).join("");
  const current = [anon, shmem, active, inactive, slab].reduce((sum, v) => sum + bytes(v), 0);
  return files({ "/proc/self/cgroup": "0::/system.slice/paseo.service\n", [`${g}/memory.high`]: String(26 * GB), [`${g}/memory.current`]: String(current), [`${g}/memory.stat`]: stat, [`${g}/memory.pressure`]: psi(parts.pressure ?? 0), "/proc/pressure/cpu": psi(0) }).read;
}
const levelOf = async (parts: Parameters<typeof cgroup>[0]) => { const r = await new Governor(cgroup(parts), () => {}).sample(); return [r.memoryPct, r.level]; };

test("file cache in use doesn't hold background work: 5.4 GB anon beside 16.7 GB active_file is 21%, not 85%", async () => {
  assert.deepEqual(await levelOf({ anon: 5.4, active: 16.7 }), [21, "ok"]);
  assert.deepEqual(await levelOf({ anon: 5.4, active: 16.7, inactive: 1.5, slab: 2 }), [21, "ok"], "nor does the rest of the cache");
});

test("memory the kernel can't drop still holds work before the limit, however much cache is beside it", async () => {
  // The kernel drops cache as anon grows, so memory.current stays near memory.high the whole way up.
  assert.deepEqual(await levelOf({ anon: 19, active: 6.5 }), [73, "ok"]);
  assert.deepEqual(await levelOf({ anon: 19.6, active: 6 }), [75, "constrained"]);
  assert.deepEqual(await levelOf({ anon: 22.2, active: 3.5 }), [85, "critical"]);
  assert.deepEqual(await levelOf({ anon: 5.4, shmem: 16.7, active: 1 }), [85, "critical"], "shmem can't be dropped, so it counts");
  assert.deepEqual(await levelOf({ anon: 5.4, active: 16.7, pressure: 15 }), [21, "constrained"], "cache that keeps being read back shows as pressure");
});

test("sustained pressure counts as constrained; unreadable sources are unknown, never over budget", async () => {
  assert.equal(governorLevel({ memoryPct: 40, memoryPressure: 15, cpuPressure: 0 }), "constrained");
  assert.equal(governorLevel({ memoryPct: null, memoryPressure: null, cpuPressure: 70 }), "constrained");
  assert.equal(governorLevel({ memoryPct: null, memoryPressure: null, cpuPressure: null }), "ok");
  const governor = new Governor(files({}).read, () => {});
  const r = await governor.sample();
  assert.deepEqual([r.memoryPct, r.cpuPct, r.level], [null, null, "ok"]);
  assert.equal(pressure("garbage"), null);
  assert.equal(resourceText(r), null, "the meter hides when nothing is readable");
  assert.equal(resourceText({ memoryPct: 72, cpuPct: 40 }), "Paseo memory 72% · CPU 40%");
});

test("the meter's colour, fill and paused caption follow the governor level", () => {
  const GB = 1024 ** 3, now = Date.parse("2026-11-09T14:00:00Z");
  const r = (over: Partial<Resources>): Resources => ({ memoryPct: 40, memoryBytes: 11.2 * GB, memoryHighBytes: 28 * GB, cpuPct: 30, memoryPressure: 0, cpuPressure: 0, level: "ok", at: new Date(now).toISOString(), ...over });
  const ok = resourceMeter(r({}), now)!;
  assert.deepEqual([ok.tone, ok.suffix, ok.pct, ok.stale], ["ok", null, 40, false]);
  assert.equal(ok.label, "Paseo memory 11 of 28 GB, CPU 30%");
  // CPU at 96% alone doesn't pause anything, so no false alarm.
  assert.equal(resourceMeter(r({ cpuPct: 96 }), now)!.tone, "ok");
  // CPU pressure pauses work: the bar shows CPU, not a 40%-full red bar.
  const cpu = resourceMeter(r({ cpuPct: 97, cpuPressure: 70, level: "constrained" }), now)!;
  assert.deepEqual([cpu.tone, cpu.suffix, cpu.pct], ["warning", "· paused", 97]);
  assert.match(cpu.label, /, high\. Follow-up paused background work$/);
  // Memory pressure under 75% still warns, and the bar stays on memory.
  const mem = resourceMeter(r({ memoryPressure: 20, level: "constrained" }), now)!;
  assert.deepEqual([mem.tone, mem.pct], ["warning", 40]);
  const crit = resourceMeter(r({ memoryPct: 88, memoryBytes: 24.6 * GB, level: "critical" }), now)!;
  assert.deepEqual([crit.tone, crit.suffix, crit.text], ["danger", "· paused", "Paseo memory 88% · CPU 30%"]);
  assert.match(crit.label, /^Paseo memory 25 of 28 GB, CPU 30%, critical\. Follow-up paused background work and extras$/);
  const old = resourceMeter(r({ at: new Date(now - 5 * 60_000).toISOString() }), now, () => "13:55")!;
  assert.deepEqual([old.stale, old.text], [true, "Paseo memory 40% · CPU 30% · as of 13:55"]);
  assert.match(old.label, /Last read at 13:55$/);
});

test("a paused engine skips background refresh entirely", async t => {
  const root = await tempDir(t, "follow-gov-");
  const store = testStore(Store, root); await store.mutate(s => { s.workspaces.push(workspace({ enable_auto_sends: true })); });
  let discovered = 0, observed = 0;
  const engine = new Engine(store, { observe: async () => { observed++; return new Map(); } }, { discover: async () => { discovered++; return []; }, observe: async () => ({ busy: false, reason: null, archived: false }), send: async () => {}, prepareRecovery: async () => ({ agentId: "r", contextPath: "/r" }), label: async () => {} });
  let paused = true; engine.paused = () => paused;
  await engine.tick(); await engine.tick();
  assert.deepEqual([discovered, observed, engine.skipped], [0, 0, 2]);
  paused = false; await engine.tick();
  assert.deepEqual([discovered, observed], [1, 1]);
});
