// same-server-skips-memory-gates: a PR whose worker is byte-identical to its base's passes the memory gates with a note;
// one that differs in any input is judged as before (scripts/server-fingerprint.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as f from "../scripts/server-fingerprint.mjs";
import { tempDir } from "./support/store-temp-dir.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const NAMES = f.INPUTS.map(([n]) => n);

/** This checkout's committed tree in a temp dir, as fingerprintAt builds a base: node_modules linked, sources generated. */
async function tree(t: Parameters<typeof tempDir>[0], name: string) {
  const dir = await tempDir(t, `fp-${name}-`);
  const tar = execFileSync("git", ["archive", "--format=tar", "HEAD", "--", ".", ":(exclude)docs", ":(exclude)tests", ":(exclude)video"], { cwd: root, maxBuffer: 1 << 30 });
  execFileSync("tar", ["-x", "-C", dir], { input: tar });
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "dir");
  execFileSync(process.execPath, [join(dir, "scripts", "build.mjs")], { cwd: dir, stdio: "pipe" });
  return dir;
}

test("normalizeBundle: a linked node_modules reads as the package's own, and a real one is untouched", () => {
  const real = ['// node_modules/simple-yenc/dist/esm.js', 'var init_esm = __esm({', '  "node_modules/simple-yenc/dist/esm.js"() {', '// node_modules/a/node_modules/b/index.js'].join("\n");
  const linked = ['// ../../../../tmp/acme-checkout/node_modules/simple-yenc/dist/esm.js', 'var init_esm = __esm({', '  "../../../../tmp/acme-checkout/node_modules/simple-yenc/dist/esm.js"() {', '// ../../../../tmp/acme-checkout/node_modules/a/node_modules/b/index.js'].join("\n");
  assert.equal(f.normalizeBundle(real), real);
  assert.equal(f.normalizeBundle(linked), real);
  assert.equal(f.normalizeBundle('const p = "node_modules/acme-data";'), 'const p = "node_modules/acme-data";', "a path in the worker's own code stays");
});

test("scaleJobs: anything in a scale job that can move the worker's memory counts; timeouts, comments and other jobs don't", () => {
  const wf = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
  const others = { "release-note.yml": readFileSync(join(root, ".github/workflows/release-note.yml"), "utf8") };
  const print = (ci: string, more: Record<string, string> = others) => JSON.stringify(f.scaleJobs({ "ci.yml": ci, ...more }));
  const base = print(wf);
  assert.ok(f.scaleJobs({ "ci.yml": wf }).some(j => j.startsWith("ci.yml tests\n")) && f.scaleJobs({ "ci.yml": wf }).some(j => j.startsWith("ci.yml paired\n")), "the tests job and the round are scale jobs");
  assert.ok(!f.scaleJobs({ "ci.yml": wf }).some(j => / (gate|scale-drift)\n/.test(j.split("\n")[0]!)), "jobs that run no scale check are not");
  const verifyEnv = "          SCALE_PAIRED_FALLBACK: ${{ runner.temp }}/scale-over-budget.json\n";
  assert.ok(wf.includes(verifyEnv));
  const moves: [string, string][] = [
    ["a step's NODE_OPTIONS", wf.replace(verifyEnv, `${verifyEnv}          NODE_OPTIONS: --max-old-space-size=512\n`)],
    ["a step's MALLOC_ARENA_MAX", wf.replace(verifyEnv, `${verifyEnv}          MALLOC_ARENA_MAX: "2"\n`)],
    ["a SCALE_ variable", wf.replace(verifyEnv, `${verifyEnv}          SCALE_YOUNG_CAP: "16"\n`)],
    ["the job's env", wf.replace("    env:\n      QUICK:", "    env:\n      CI_IDLE_WINDOW: \"120\"\n      QUICK:")],
    ["the workflow's env", wf.replace("permissions:\n  contents: read\n", "permissions:\n  contents: read\nenv:\n  NODE_OPTIONS: --max-semi-space-size=16\n")],
    // The tests job's (the slot job before it, pr-runs-take-the-least-busy-slot, is no scale job).
    ["runs-on", wf.replace("    runs-on: ubuntu-latest\n    # The steps' own timeouts", "    runs-on: ubuntu-26.04\n    # The steps' own timeouts")],
    ["node-version", wf.replace("node-version: 24", "node-version: 26")],
    // The versions live in scripts/agent-pins.json (agent-pins-one-source; fingerprint's "scale jobs" case below);
    // which CLIs a step installs is still the step's.
    ["the CLIs a step installs", wf.replace("specs=$(node scripts/pins.mjs --npm @getpaseo/cli)", "specs=$(node scripts/pins.mjs --npm)")],
    ["a command", wf.replace("node scripts/scale-paired.mjs \"$READING\"", "node --expose-gc scripts/scale-paired.mjs \"$READING\"")],
  ];
  for (const [what, changed] of moves) { assert.notEqual(changed, wf, `${what}: the case edits the file`); assert.notEqual(print(changed), base, `${what} counts`); }
  const still: [string, string][] = [
    ["a timeout", wf.replace(/timeout-minutes: \d+/, "timeout-minutes: 999")],
    ["a comment", wf.replace("# Read-only token", "# A read-only token")],
  ];
  for (const [what, changed] of still) { assert.notEqual(changed, wf, `${what}: the case edits the file`); assert.equal(print(changed), base, `${what} moves no memory`); }
  assert.equal(print(wf, { "release-note.yml": others["release-note.yml"].replace("runs-on: ubuntu-latest", "runs-on: ubuntu-26.04") }), base, "a job that runs no scale check moves no memory");
});

test("packageFields: only what the worker, Paseo or npm pack read", () => {
  const pkg = { name: "paseo-follow-up", version: "1.2.3", type: "module", dependencies: { "opus-decoder": "1" }, files: ["server/"], scripts: { test: "a" }, devDependencies: { tsx: "1" } };
  assert.equal(f.packageFields(pkg), f.packageFields({ ...pkg, scripts: { test: "b" }, devDependencies: { tsx: "2" }, description: "other words" }));
  for (const k of ["name", "version", "type", "repository", "dependencies", "files"]) assert.notEqual(f.packageFields(pkg), f.packageFields({ ...pkg, [k]: "changed" }), k);
});

test("harnessFiles follows the scale check's imports and the files it starts, inside scripts/", () => {
  const files = f.harnessFiles(root);
  for (const want of ["scripts/scale-check.mjs", "scripts/scale-paired.mjs", "scripts/scale-budget.mjs", "scripts/scale-seed.ts", "scripts/fixture-provider.ts", "scripts/scale-retain.cjs", "scripts/fake-github.mjs", "scripts/harness-env.mjs", "scripts/paired-base.mjs", "scripts/server-fingerprint.mjs"]) assert.ok(files.includes(want), want);
  assert.ok(files.every(p => p.startsWith("scripts/")), "the worker's own modules are the bundle's");
  assert.ok(files.includes("scripts/build-server.mjs"), "how the packed server is written changes what the worker runs (the-package-ships-a-built-server)");
  for (const build of f.BUILD_FILES) assert.ok(!files.includes(build), `${build} is the build's, hashed through the bundle: a client build change is no harness change`);
  assert.deepEqual(files, [...files].sort());
});

test("compareFingerprints: identical only when every input matches; a missing input differs", () => {
  const a = Object.fromEntries(NAMES.map(n => [n, `h-${n}`]));
  assert.deepEqual(f.compareFingerprints(a, { ...a }), { identical: true, differing: [] });
  assert.deepEqual(f.compareFingerprints(a, { ...a, changelog: "other" }), { identical: false, differing: ["changelog"] });
  const { lockfile: _, ...noLock } = a;
  assert.equal(f.compareFingerprints(noLock, a).identical, false);
  assert.equal(f.compareFingerprints(null, a).identical, false);
});

test("readSameServer: only an identical result with a base skips; anything else judges", async t => {
  const dir = await tempDir(t, "fp-read-");
  const at = (name: string, body: unknown) => { const p = join(dir, name); writeFileSync(p, typeof body === "string" ? body : JSON.stringify(body)); return p; };
  const base = "a".repeat(40);
  assert.equal(f.readSameServer(at("same.json", { identical: true, base, error: null }))?.base, base);
  assert.equal(f.readSameServer(at("diff.json", { identical: false, base, error: null })), null);
  assert.equal(f.readSameServer(at("err.json", { identical: true, base, error: "no base" })), null);
  assert.equal(f.readSameServer(at("bad.json", "{")), null);
  assert.equal(f.readSameServer(join(dir, "missing.json")), null);
  assert.equal(f.readSameServer(undefined), null);
  assert.match(f.sameServerNote({ base }), /^Not judged: .*aaaaaaaa.*same-server-skips-memory-gates/);
  for (const n of NAMES) assert.ok(f.sameServerNote({ base }).includes(n), `the note names ${n}`);
});

test("the same tree twice is identical, and one input changed is judged", { timeout: 180_000 }, async t => {
  const base = await tree(t, "base");
  const externals = await f.serverExternals(base);
  const print = async (dir: string) => (await f.fingerprint(dir, { externals })).inputs;
  const basePrint = await print(base);
  assert.deepEqual(Object.keys(basePrint), NAMES, "every input is hashed, in INPUTS order");

  const same = await tree(t, "same");
  const identical = f.compareFingerprints(basePrint, await print(same));
  assert.deepEqual(identical, { identical: true, differing: [] }, "a client-only change leaves the same server");
  appendFileSync(join(same, "index.client.tsx"), "\n// a client-only change\n");
  appendFileSync(join(same, "scripts/build-client.mjs"), "\n// a client build change\n");
  { const p = join(same, ".github/workflows/ci.yml"); writeFileSync(p, readFileSync(p, "utf8").replace(/timeout-minutes: \d+/, "timeout-minutes: 999").replace("# Read-only token", "# A read-only token")); }
  assert.deepEqual(f.compareFingerprints(basePrint, await print(same)), { identical: true, differing: [] }, "the client, its build, a timeout and a comment are not the worker");
  const lines = f.fingerprintLines({ identical: true, base: "b".repeat(40), head: "c".repeat(40), from: "the PR's base", differing: [], inputs: { base: basePrint, head: basePrint }, error: null });
  assert.match(lines[0]!, /identical to the base bbbbbbbb .*pass with a note/);

  const changes: [string, (dir: string) => void][] = [
    ["server bundle", dir => appendFileSync(join(dir, "index.server.ts"), '\nconsole.log("acme fingerprint step");\n')],
    ["plugin manifest", dir => { const p = join(dir, "paseo-plugin.json"); const m = JSON.parse(readFileSync(p, "utf8")); m.serverHeap = { maxSemiSpaceMb: 16 }; writeFileSync(p, JSON.stringify(m, null, 2)); }],
    ["changelog", dir => appendFileSync(join(dir, "CHANGELOG.md"), "\n- Another line.\n")],
    ["scale jobs", dir => { const p = join(dir, ".github/workflows/ci.yml"); writeFileSync(p, readFileSync(p, "utf8").replace("          SCALE_PAIRED_FALLBACK: ${{ runner.temp }}/scale-over-budget.json\n", "          SCALE_PAIRED_FALLBACK: ${{ runner.temp }}/scale-over-budget.json\n          NODE_OPTIONS: --max-semi-space-size=16\n")); }],
    ["scale jobs", dir => { const p = join(dir, "scripts/agent-pins.json"); const m = JSON.parse(readFileSync(p, "utf8")); m["@getpaseo/cli"] = "0.15.9"; writeFileSync(p, JSON.stringify(m, null, 2)); }],
    ["scale harness", dir => appendFileSync(join(dir, "scripts/scale-budget.mjs"), "\n// a harness change\n")],
    ["package fields", dir => { const p = join(dir, "package.json"); const m = JSON.parse(readFileSync(p, "utf8")); m.version = "9.9.9"; writeFileSync(p, JSON.stringify(m, null, 2)); }],
    ["lockfile", dir => appendFileSync(join(dir, "package-lock.json"), "\n")],
  ];
  assert.deepEqual([...new Set(changes.map(([n]) => n))].sort(), [...NAMES].sort(), "every input has a case");
  for (const [name, change] of changes) {
    const dir = await tree(t, name.replace(/\W/g, "-"));
    change(dir);
    const verdict = f.compareFingerprints(basePrint, await print(dir));
    assert.deepEqual(verdict, { identical: false, differing: [name] }, `${name} alone differs`);
  }
});

test("compareWithBase never throws: a base it can't read judges as before", async () => {
  const r = await f.compareWithBase(root, { base: "0".repeat(40), from: "a test" });
  assert.equal(r.identical, false);
  assert.ok(r.error, "says why");
  assert.match(f.fingerprintLines(r)[0]!, /not taken .*judge as before/);
});

test("the CLI exits 0 and judges as before when --out can't be written", async t => {
  const dir = await tempDir(t, "fp-out-");
  const out = join(dir, "missing", "same-server.json");
  const stdout = execFileSync(process.execPath, [join(root, "scripts/server-fingerprint.mjs"), "--out", out, "--base", "0".repeat(40)], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.match(stdout, /result not written .*judge as before/);
  assert.equal(f.readSameServer(out), null);
});

test("CI wiring: the tests job and scale-live fingerprint first and name it to the scale check; the publish gate never does", () => {
  const ci = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
  const live = readFileSync(join(root, ".github/workflows/scale-live.yml"), "utf8");
  for (const [name, wf, step] of [["ci.yml", ci, "run: npm run verify\n"], ["scale-live.yml", live, "run: npm run test:scale:live"]] as const) {
    const at = wf.indexOf("node scripts/server-fingerprint.mjs --out \"$SCALE_SAME_SERVER\"");
    assert.ok(at > 0, `${name} takes the fingerprint`);
    assert.ok(at < wf.indexOf(step), `${name} takes it before the scale check`);
    assert.match(wf, /SCALE_SAME_SERVER: \$\{\{ runner\.temp \}\}\/same-server\.json/, `${name} names the file`);
    const stepDef = wf.slice(wf.lastIndexOf("- name: Server fingerprint against the base", at), at);
    assert.match(stepDef, /continue-on-error: true/, `${name}: a crash or timeout of the fingerprint never stops the scale check`);
  }
  assert.match(live, /fetch-depth: 0/, "scale-live can read the base");
  assert.doesNotMatch(readFileSync(join(root, ".github/workflows/publish-npm.yml"), "utf8"), /SCALE_SAME_SERVER|server-fingerprint/, "a release's gate always judges");
  const check = readFileSync(join(root, "scripts/scale-check.mjs"), "utf8");
  assert.match(check, /const SAME_SERVER = readSameServer\(process\.env\.SCALE_SAME_SERVER\);/);
  assert.match(check, /if \(SAME_SERVER\) console\.log\(`\$\{line\} \$\{sameServerNote\(SAME_SERVER\)\}`\);/, "idle and peak print the note instead of judging or pairing");
  assert.match(check, /budget\.busyGrowthMb = 0;/);
  assert.match(check, /worker\.cycles\.over = false;/, "burst-return passes with the note");
});
