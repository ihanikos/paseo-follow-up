import test from "node:test";
import assert from "node:assert/strict";
import { MEMORY_PRESSURE_CONSTRAINED } from "../shared/resources";
import { spawn, type ChildProcess } from "node:child_process";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";
import { rm, fileTempDir } from "./support/store-temp-dir";

// scripts/harness.mjs: machine-wide slots shared with the harness-slot shell wrapper, and no orphaned daemons.
const helper = resolve("scripts/harness.mjs");
/** Slots are flock(1) locks (util-linux). macOS has none unless installed (brew install flock): tests that take a slot skip. */
const slots = (await import("node:child_process")).spawnSync("flock", ["--version"]).error ? "needs flock(1) on PATH (macOS: brew install flock)" : false;
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** A fake `paseo` CLI in its own directory that prints `version`. */
async function fakePaseo(dir: string, name: string, version: string) {
  const bin = join(dir, name); await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "paseo"), `#!/bin/sh\necho "${version}"\n`); await chmod(join(bin, "paseo"), 0o755);
  return bin;
}
const until = async (check: () => boolean, label: string, ms = 10_000) => { for (const end = Date.now() + ms; !check();) { if (Date.now() > end) throw new Error(`timed out: ${label}`); await new Promise(r => setTimeout(r, 50)); } };

async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const dir = fileTempDir("follow-slots-");
  const children: ChildProcess[] = [];
  t.after(async () => { for (const c of children) if (c.exitCode === null) c.kill("SIGKILL"); await rm(dir, { recursive: true, force: true }); });
  const env = { ...process.env, PATH: [await fakePaseo(dir, "cli", "0.15.4"), process.env.PATH].join(delimiter), HARNESS_SLOT_DIR: join(dir, "slots"), HARNESS_SLOTS: "1", HARNESS_SLOT_HELD: "", HARNESS_PASEO_CGROUP: join(dir, "no-cgroup") };
  /** A script that takes a slot, says so, then holds it until stdin closes. */
  const script = join(dir, "script.mjs");
  await writeFile(script, `import { harness, spawnTracked } from ${JSON.stringify(helper)};
const { slot } = await harness({ pollMs: 100 });
console.log("slot " + slot + " speech " + process.env.PASEO_DICTATION_ENABLED + "/" + process.env.PASEO_VOICE_MODE_ENABLED);
if (process.argv[2] === "daemon") { const d = spawnTracked("sleep", ["300"]); console.log("daemon " + d.pid); }
process.stdin.resume(); process.stdin.on("end", () => process.exit(0));\n`);
  const run = (args: string[] = [], command = process.execPath, prefix: string[] = [], extra: NodeJS.ProcessEnv = {}) => {
    const child = spawn(command, [...prefix, script, ...args], { env: { ...env, ...extra }, stdio: ["pipe", "pipe", "pipe"] });
    children.push(child);
    const out = { stdout: "", stderr: "" };
    child.stdout!.on("data", d => { out.stdout += d; }); child.stderr!.on("data", d => { out.stderr += d; });
    return { child, out };
  };
  return { dir, env, run };
}

test("a second script waits for the slot with one line, then runs when the first ends; speech is off for harness daemons", { skip: slots }, async t => {
  const f = await fixture(t);
  const a = f.run(); await until(() => a.out.stdout.includes("slot 1"), "first takes the slot");
  assert.match(a.out.stdout, /speech false\/false/);
  const b = f.run(); await until(() => b.out.stderr.includes("waiting for a harness slot"), "second waits");
  await new Promise(r => setTimeout(r, 400));
  assert.equal(b.out.stdout, "", "no run while the slot is taken");
  assert.equal(b.out.stderr.match(/waiting for a harness slot/g)?.length, 1, "a single waiting line");
  a.child.stdin!.end();
  await until(() => b.out.stdout.includes("slot 1"), "second runs after the first ends");
});

test("the shell wrapper and the scripts share lock files; a script inside the wrapper's slot doesn't take another", { skip: slots }, async t => {
  const f = await fixture(t);
  await import("node:fs/promises").then(fs => fs.mkdir(f.env.HARNESS_SLOT_DIR, { recursive: true }));
  // Like harness-slot: flock holds slot1 while it runs its command.
  const wrapped = f.run([], "flock", [join(f.env.HARNESS_SLOT_DIR, "slot1"), process.execPath]);
  await until(() => wrapped.out.stdout.includes("slot null"), "runs at once inside the wrapper's slot");
  const outside = f.run(); await until(() => outside.out.stderr.includes("waiting for a harness slot"), "a script outside waits for the wrapper");
  wrapped.child.stdin!.end();
  await until(() => outside.out.stdout.includes("slot 1"), "and runs when the wrapper ends");
});

// SIGKILL: 2026-12-06 a kill no handler sees (an agent's tool timeout, `timeout -k`, the OOM killer) left every
// daemon group behind; hundreds of node and esbuild processes piled up until systemd-oomd killed all of Paseo.
for (const signal of ["SIGINT", "SIGTERM", "SIGKILL"] as const) test(`${signal} (Ctrl+C, a timeout, a kill no handler sees) kills the script's daemon and frees the slot`, { skip: slots }, async t => {
  const f = await fixture(t);
  const a = f.run(["daemon"]); await until(() => /daemon \d+/.test(a.out.stdout), "daemon started");
  const pid = Number(/daemon (\d+)/.exec(a.out.stdout)![1]);
  assert.ok(alive(pid));
  a.child.kill(signal);
  await until(() => a.child.exitCode !== null || a.child.signalCode !== null, "script exits");
  await until(() => !alive(pid), "daemon is gone");
  const b = f.run(); await until(() => b.out.stdout.includes("slot 1"), "slot is free");
});

test("every script that starts a Paseo daemon or a browser takes a slot, and starts daemons through spawnDaemon", async () => {
  const { readdir, readFile } = await import("node:fs/promises");
  const heavy: string[] = [];
  for (const name of (await readdir("scripts")).filter(n => n.endsWith(".mjs") && n !== "harness.mjs" && n !== "harness-browser.mjs")) {
    const source = await readFile(join("scripts", name), "utf8");
    // A browser launches through scripts/harness-browser.mjs (invariant 214), so its import marks a browser script.
    if (!/"daemon", "run"|createPaseoDaemon\(|chromium\.launch|from "\.\/harness-browser\.mjs"/.test(source)) continue;
    heavy.push(name);
    assert.match(source, /from "\.\/harness\.mjs"/, `${name} imports scripts/harness.mjs`);
    assert.match(source, /^await harness\(/m, `${name} awaits harness() before its heavy work`);
    assert.doesNotMatch(source, /spawn\("paseo", \["daemon"/, `${name} starts its daemon with spawnDaemon, so it dies with the script`);
  }
  assert.ok(heavy.length >= 10, `found only ${heavy.length} harness scripts; the scan is broken`);
});

// Bug class (2026-11-12): screenshots.mjs never closed the fake GitHub server, so every run stayed alive after "done"
// and held its harness slot until an outer timeout. A script that starts a server closes it.
test("every script that starts the fake GitHub closes it, so the run exits and frees its slot", async () => {
  const { readdir, readFile } = await import("node:fs/promises");
  for (const name of (await readdir("scripts")).filter(n => n.endsWith(".mjs") && n !== "fake-github.mjs")) {
    const source = await readFile(join("scripts", name), "utf8");
    const started = /(\w+)\s*=\s*await fakeGithub\(/.exec(source);
    if (!started) continue;
    assert.match(source, new RegExp(`${started[1]}\\??\\.close\\(`), `${name} closes ${started[1]} (the fake GitHub server)`);
  }
});

test("HARNESS_SLOT_HELD runs at once, like the wrapper's re-entry; a held slot exports it to children", { skip: slots }, async t => {
  const f = await fixture(t);
  const a = f.run(); await until(() => a.out.stdout.includes("slot 1"), "first takes the only slot");
  const { spawnSync } = await import("node:child_process");
  const probe = join(f.dir, "probe.mjs");
  await writeFile(probe, `import { harness } from ${JSON.stringify(helper)};\nawait harness({ pollMs: 100 }); console.log("held " + process.env.HARNESS_SLOT_HELD);\n`);
  const reentered = spawnSync(process.execPath, [probe], { env: { ...f.env, HARNESS_SLOT_HELD: "1" }, encoding: "utf8", timeout: 5000 });
  assert.equal(reentered.stdout.trim(), "held 1", "another agent shooting against a held daemon doesn't queue");
  a.child.stdin!.end();
  await until(() => a.child.exitCode !== null, "first ends");
  const fresh = spawnSync(process.execPath, [probe], { env: f.env, encoding: "utf8", timeout: 5000 });
  assert.equal(fresh.stdout.trim(), "held 1", "a script that takes a slot exports HARNESS_SLOT_HELD to what it starts");
});

test("no slot while Paseo's memory in use is over 75% of its cap; file cache, active or not, doesn't count", { skip: slots }, async t => {
  const f = await fixture(t);
  const { mkdir } = await import("node:fs/promises");
  const cgroup = join(f.dir, "no-cgroup"); await mkdir(cgroup, { recursive: true });
  await writeFile(join(cgroup, "memory.high"), "1000\n");
  await writeFile(join(cgroup, "memory.current"), "900\n");
  await writeFile(join(cgroup, "memory.stat"), "anon 700\ninactive_file 100\nslab_reclaimable 20\n");
  const a = f.run(); await until(() => a.out.stderr.includes("waiting for a harness slot"), "waits at 78%");
  await new Promise(r => setTimeout(r, 300)); assert.equal(a.out.stdout, "");
  await writeFile(join(cgroup, "memory.stat"), "anon 210\nactive_file 640\ninactive_file 30\nslab_reclaimable 20\n");
  await until(() => a.out.stdout.includes("slot 1"), "runs at 21%, the rest being cache the kernel can drop");
});

test("no slot under sustained memory pressure, however little memory is in use: cache that is really used can't make room", async t => {
  const { memoryBusy, HARNESS_MEMORY_PRESSURE } = await import(helper) as { memoryBusy: (cgroup: string) => boolean; HARNESS_MEMORY_PRESSURE: number };
  assert.equal(HARNESS_MEMORY_PRESSURE, MEMORY_PRESSURE_CONSTRAINED, "the harness and the governor wait at the same pressure");
  const cgroup = (await fixture(t)).dir;
  const pressure = (some: number) => writeFile(join(cgroup, "memory.pressure"), `some avg10=0.00 avg60=${some.toFixed(2)} avg300=0.00 total=1\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n`);
  await writeFile(join(cgroup, "memory.high"), "80\n");
  await writeFile(join(cgroup, "memory.current"), "72\n");
  await writeFile(join(cgroup, "memory.stat"), "anon 17\nactive_file 51\ninactive_file 2\nslab_reclaimable 2\n");
  assert.equal(memoryBusy(cgroup), false, "21% in use and no pressure to read");
  await pressure(15); assert.equal(memoryBusy(cgroup), true, "waits at pressure 15");
  await pressure(2); assert.equal(memoryBusy(cgroup), false, "runs once the pressure is gone");
  await writeFile(join(cgroup, "memory.stat"), "anon 62\nactive_file 6\ninactive_file 2\nslab_reclaimable 2\n");
  assert.equal(memoryBusy(cgroup), true, "78% that can't be dropped waits without any pressure");
});

test("a paseo CLI on PATH below the plugin's floor stops the run before it takes a slot; a good one is printed once", { skip: slots }, async t => {
  const f = await fixture(t);
  const { slotCount, paseoFloor } = await import(helper) as { slotCount: (env: object) => number; paseoFloor: () => string };
  assert.equal(slotCount({}), 2, "two slots by default, like the wrapper");
  assert.equal(paseoFloor(), "0.15.0", "the floor is paseo-plugin.json's requirements.paseo");
  const stale = await fakePaseo(f.dir, "stale", "0.7.2");
  const old = f.run([], process.execPath, [], { PATH: [stale, f.env.PATH].join(delimiter) });
  await until(() => old.child.exitCode !== null, "a stale CLI exits");
  assert.equal(old.child.exitCode, 97);
  assert.ok(old.out.stderr.includes(`wrong paseo (0.7.2 at ${join(stale, "paseo")}); need >= 0.15.0`), old.out.stderr);
  assert.equal(old.out.stdout, "", "no slot, no run");
  const beta = await fakePaseo(f.dir, "beta", "0.16.0-beta.1");
  const good = f.run([], process.execPath, [], { PATH: [beta, f.env.PATH].join(delimiter) });
  await until(() => good.out.stdout.includes("slot 1"), "a newer CLI runs");
  assert.equal(good.out.stderr.match(/^paseo /gm)?.length, 1);
  assert.ok(good.out.stderr.includes(`paseo 0.16.0-beta.1 at ${join(beta, "paseo")}\n`), good.out.stderr);
});

test("waitUntil: the deadline scales with load, so a wait sized for an idle VM survives load 30 on 8 cores", async t => {
  const { loadFactor, waitUntil } = await import(helper);
  assert.equal(loadFactor(2, 8), 1, "an idle VM keeps the base budget");
  assert.equal(loadFactor(30, 8), 3.75);
  assert.equal(loadFactor(500, 8), 6, "capped, so a broken run still ends");
  // Ready after 120 ms: a 50 ms budget fails at factor 1 and passes at factor 4. The clock is the test's own, so a pause
  // of the test itself takes no time from either budget.
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const wait = async (factor: number) => {
    const at = Date.now() + 120; let over = false;
    const waited = waitUntil("not yet", async () => Date.now() >= at && "ready", { baseMs: 50, everyMs: 10, factor: () => factor }).finally(() => { over = true; });
    waited.catch(() => undefined);
    for (let i = 0; !over && i < 100; i++) { await new Promise(done => setImmediate(done)); t.mock.timers.tick(10); }
    return waited;
  };
  await assert.rejects(wait(1), /not yet \(waited 0 s; budget 0 s at load factor 1\.0\)/);
  assert.equal(await wait(4), "ready");
});
