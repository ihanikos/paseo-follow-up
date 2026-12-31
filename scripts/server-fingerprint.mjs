#!/usr/bin/env node
// same-server-skips-memory-gates: what the worker runs, hashed at the PR's base and at its head. When every input
// hashes the same, CI's memory gates (test:scale's idle and peak, the busy window's growth, burst-return, scale-live's
// budgets and so the same-runner round) pass with a note instead of judging runner noise on code that didn't change.
// When any input differs, or the fingerprint can't be taken, they judge as before. The publish gate never reads it.
//
//   node scripts/server-fingerprint.mjs --out <file> [--base <ref>]
//   node scripts/server-fingerprint.mjs --print
//     the checkout's own fingerprint as one line, `PROBE-FINGERPRINT <sha256>`: every probe job (scale-probe.yml) prints
//     its head's, so two probes of one server prove it in their logs (pool-only-the-same-server). Exit 1 when it can't.
//
// Writes { identical, base, head, from, differing, inputs: { base, head }, error } to <file> and prints what it compared.
// The base is the same-runner round's (pairedBase, scripts/paired-base.mjs) unless --base names one. It always exits 0:
// a fingerprint that can't be taken means "judge as before", never a failure of its own.
//
// The inputs, each hashed on its own so the note can say which one differed (INPUTS below says why each is in):
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Every input, in the order it is hashed and printed, with why it can change the worker's memory. */
export const INPUTS = [
  ["server bundle", "index.server.ts compiled as Paseo compiles it (esbuild: cjs, node20, platform node, the plugin SDK and zod external), with the generated server/*-source.ts built first: every line of server/ and shared/ the worker loads, the agent hook and bridge it writes out, and every dependency it bundles"],
  ["lockfile", "package-lock.json whole: the dependencies the bundle inlines and the runtime ones linked next to it (opus-decoder), and the build tools that generate server sources; equal lockfiles also mean the base can be built with this checkout's node_modules"],
  ["package fields", "package.json's name, version, type, repository, dependencies and files: the worker reads version and repository (server/release-notes.ts), Paseo installs dependencies, and files decides what npm pack ships into the plugin folder test:scale installs"],
  ["plugin manifest", "paseo-plugin.json whole: Paseo reads serverHeap (the worker's V8 flags) and requirements from it, the worker its name"],
  ["changelog", "CHANGELOG.md: the worker reads and parses it at runtime (readPackage, What's new)"],
  ["scale jobs", "every workflow job that runs the scale check (verify, test:scale, scale-check.mjs, scale-paired.mjs): its runs-on, env, container, defaults, strategy, services and steps (the Paseo, agent CLI and Node versions it installs, every step's env such as NODE_OPTIONS, MALLOC_*, SCALE_* and CI_*, and the commands it runs), plus the workflow's own env; timeout-minutes and comments left out, since they move no memory. The daemon, host and runner that run the worker. The steps install the Paseo and agent CLI versions scripts/agent-pins.json names (agent-pins-one-source), so that file is hashed with them: a pin-only bump is a new daemon"],
  ["scale harness", "test:scale's and test:scale:live's arguments (the budgets and windows) and every file under scripts/ that scale-check.mjs and scale-paired.mjs import or start, followed to the end (scale-budget.mjs, the seed, the fake GitHub, the fixture provider, the harness env, this file)"],
];

const sha = data => createHash("sha256").update(data).digest("hex");

/**
 * The bundle with node_modules paths made relative to the package: esbuild writes each module's path from the working
 * directory into a comment and the __esm/__commonJS keys, so a base tree whose node_modules is a link to this
 * checkout's reads `../../<checkout>/node_modules/x` where the checkout reads `node_modules/x`. Nothing else changes.
 */
export function normalizeBundle(text) {
  return text.replace(/(?:\.\.\/)+(?:[^\s"'`/]+\/)*?node_modules\//g, "node_modules/");
}

/** Paseo's SERVER_HOST_MODULES: the plugin SDK specifiers and zod (tests/server-bundle-latin1.test.ts compiles the same). */
export async function serverExternals(root) {
  const { CLIENT_EXTERNALS } = await import(pathToFileURL(join(root, "scripts", "build-client.mjs")).href);
  return [...CLIENT_EXTERNALS.filter(s => s.startsWith("@getpaseo/plugin")), "zod"];
}

/** index.server.ts at `root`, compiled as Paseo compiles it, normalized. Its generated sources must be built. */
export async function serverBundle(root, externals) {
  const { build } = await import("esbuild");
  const result = await build({
    entryPoints: [join(root, "index.server.ts")], absWorkingDir: root, bundle: true, format: "cjs", platform: "node", target: "node20",
    loader: { ".svg": "text" }, external: externals, treeShaking: true, write: false, logLevel: "silent",
  });
  return normalizeBundle(result.outputFiles[0].text);
}

/** The package.json fields the worker, Paseo or npm pack read (INPUTS "package fields"), as stable JSON. */
export function packageFields(pkg) {
  return JSON.stringify(["name", "version", "type", "repository", "dependencies", "files"].map(k => [k, pkg[k] ?? null]));
}

/** A job's or a workflow's top-level blocks: `key` -> its lines (the key's line and everything indented under it). */
function blocks(lines, indent) {
  const out = new Map(); let key = null;
  for (const line of lines) {
    const m = new RegExp(`^ {${indent}}([\\w-]+):`).exec(line);
    if (m) { key = m[1]; out.set(key, [line]); continue; }
    if (key && (line.trim() === "" || line.startsWith(" ".repeat(indent + 1)))) out.get(key).push(line);
    else if (!/^\s*#/.test(line)) key = null;
  }
  return out;
}

/** The blocks of a scale job that can move the worker's memory (INPUTS "scale jobs"). */
export const SCALE_JOB_KEYS = ["runs-on", "env", "container", "defaults", "strategy", "services", "steps"];
/** A job runs the scale check when a step runs one of these. */
const RUNS_SCALE = /npm run verify\b|test:scale|scale-check\.mjs|scale-paired\.mjs/;

/**
 * Every job in the workflows' text that runs the scale check, as stable text: the workflow's own env, then per job its
 * SCALE_JOB_KEYS blocks, without comment lines, `timeout-minutes:` lines or trailing blanks. Sorted by workflow and job.
 */
export function scaleJobs(workflows) {
  const out = [];
  for (const [file, text] of Object.entries(workflows).sort(([a], [b]) => a.localeCompare(b))) {
    const lines = text.split("\n").filter(l => !/^\s*#/.test(l) && !/^\s*timeout-minutes:/.test(l)).map(l => l.trimEnd());
    const at = lines.indexOf("jobs:");
    if (at < 0) continue;
    const top = blocks(lines.slice(0, at), 0);
    const jobLines = lines.slice(at + 1); const jobs = [];
    for (let i = 0; i < jobLines.length; i++) {
      const m = /^ {2}([\w-]+):$/.exec(jobLines[i]);
      if (!m) continue;
      let j = i + 1; while (j < jobLines.length && !/^ {2}[\w-]+:$/.test(jobLines[j]) && !/^\S/.test(jobLines[j])) j++;
      jobs.push([m[1], jobLines.slice(i + 1, j)]);
    }
    for (const [id, body] of jobs) {
      if (!RUNS_SCALE.test(body.join("\n"))) continue;
      const b = blocks(body, 4);
      out.push(`${file} ${id}\n${(top.get("env") ?? []).join("\n")}\n${SCALE_JOB_KEYS.map(k => (b.get(k) ?? []).join("\n").replace(/\n+$/, "")).join("\n")}`);
    }
  }
  return out;
}

/**
 * The build, not the harness: these scripts make what the worker runs (the generated server sources) or the client,
 * so the server bundle hashes their effect, and the fingerprint names them only to build each tree. Followed as harness
 * files, a client build change (build-client.mjs) would read as a harness change and the skip would never apply to
 * the client-only PRs it is for.
 */
export const BUILD_FILES = ["scripts/build.mjs", "scripts/build-client.mjs", "scripts/inline.mjs", "scripts/settings-index.mjs", "scripts/list-fingerprint.ts", "scripts/invariants.mjs"];

/**
 * The harness's entry points (INPUTS "scale harness"), and the script that writes the packed server the check installs
 * (the-package-ships-a-built-server): the server bundle above is the source's, so a change of how it is packed shows only here.
 */
export const HARNESS_ENTRIES = ["scripts/scale-check.mjs", "scripts/scale-paired.mjs", "scripts/build-server.mjs"];

/**
 * The harness files, from its entries: each relative import, dynamic import and named file a script starts or reads
 * ("scripts/x.ts", "x.cjs" next to it), followed through every file found under scripts/, relative paths sorted. An
 * import out of scripts/ is the worker's own code (the seed builds on shared/'s schemas): the server bundle hashes what
 * the worker runs of it, and following it would make every client text change read as a harness change. BUILD_FILES
 * are the build's. node_modules is the lockfile's.
 */
export function harnessFiles(root, entries = HARNESS_ENTRIES) {
  const found = new Set(); const queue = entries.filter(e => e !== "scripts/build-server.mjs" || existsSync(join(root, e))); // a base from before it has none, which differs
  const resolveFrom = (from, spec) => {
    const base = spec.startsWith(".") ? resolve(root, dirname(from), spec) : spec.startsWith("scripts/") ? resolve(root, spec) : resolve(root, dirname(from), spec);
    for (const c of [base, `${base}.ts`, `${base}.mjs`, `${base}.js`, join(base, "index.ts")]) if (existsSync(c) && !c.includes("node_modules") && c.startsWith(join(root, "scripts") + "/")) try { readFileSync(c); return relative(root, c); } catch {}
    return null;
  };
  while (queue.length) {
    const file = queue.shift();
    if (found.has(file)) continue;
    found.add(file);
    const text = readFileSync(join(root, file), "utf8");
    const specs = [
      ...[...text.matchAll(/(?:from|import\()\s*["'](\.{1,2}\/[^"']+)["']/g)].map(m => m[1]),
      ...[...text.matchAll(/["']((?:scripts\/)?[\w.-]+\.(?:mjs|cjs|ts|js))["']/g)].map(m => m[1]),
    ];
    for (const spec of specs) { const hit = resolveFrom(file, spec); if (hit && !found.has(hit) && !BUILD_FILES.includes(hit)) queue.push(hit); }
  }
  return [...found].sort();
}

/** The tree at `root`'s fingerprint: { inputs: { [name]: sha256 }, files } (files: the harness's, for the report). */
export async function fingerprint(root, { externals } = {}) {
  const read = path => readFileSync(join(root, path));
  const pkg = JSON.parse(read("package.json"));
  const workflowsDir = join(root, ".github", "workflows");
  const workflows = existsSync(workflowsDir) ? Object.fromEntries(readdirSync(workflowsDir).filter(n => /\.ya?ml$/.test(n)).map(n => [n, readFileSync(join(workflowsDir, n), "utf8")])) : {};
  const files = harnessFiles(root);
  const harness = JSON.stringify({ scripts: [pkg.scripts?.["test:scale"] ?? null, pkg.scripts?.["test:scale:live"] ?? null], files: files.map(f => [f, sha(read(f))]) });
  const inputs = {
    "server bundle": sha(await serverBundle(root, externals ?? await serverExternals(root))),
    "lockfile": sha(read("package-lock.json")),
    "package fields": sha(packageFields(pkg)),
    "plugin manifest": sha(read("paseo-plugin.json")),
    "changelog": sha(existsSync(join(root, "CHANGELOG.md")) ? read("CHANGELOG.md") : ""),
    "scale jobs": sha(JSON.stringify({ jobs: scaleJobs(workflows), pins: existsSync(join(root, "scripts", "agent-pins.json")) ? read("scripts/agent-pins.json").toString("utf8") : null })),
    "scale harness": sha(harness),
  };
  return { inputs, files };
}

/** One hash over every input (INPUTS order): two trees have the same one exactly when compareFingerprints says identical. */
export function fingerprintId(inputs) {
  const missing = INPUTS.map(([name]) => name).filter(name => !inputs?.[name]);
  if (missing.length) throw new Error(`no hash for ${missing.join(", ")}`);
  return sha(JSON.stringify(INPUTS.map(([name]) => [name, inputs[name]])));
}

/** Whether two fingerprints match, and which inputs differ (INPUTS order). A missing input always differs. */
export function compareFingerprints(base, head) {
  const differing = INPUTS.map(([name]) => name).filter(name => !base?.[name] || base[name] !== head?.[name]);
  return { identical: differing.length === 0, differing };
}

/** The line the memory gates print instead of a verdict when the server is the base's. */
export function sameServerNote(result) {
  return `Not judged: the worker this PR runs is byte-identical to its base ${result.base.slice(0, 8)}'s (${INPUTS.map(([n]) => n).join(", ")}: every hash equal), so a step here is the runner's, not the change's (same-server-skips-memory-gates).`;
}

/** The comparison's verdict lines, plain words. */
export function fingerprintLines(result) {
  if (result.error) return [`Server fingerprint: not taken (${result.error}), so the memory gates judge as before.`];
  if (result.identical) return [`Server fingerprint: identical to the base ${result.base.slice(0, 8)} (${result.from}) on every input, so the memory gates pass with a note instead of judging.`, ...INPUTS.map(([n]) => `  ${n}: ${result.inputs.head[n].slice(0, 16)}`)];
  return [`Server fingerprint: differs from the base ${result.base.slice(0, 8)} (${result.from}) in ${result.differing.join(", ")}, so the memory gates judge as before.`, ...result.differing.map(n => `  ${n}: base ${result.inputs.base[n]?.slice(0, 16) ?? "-"}, head ${result.inputs.head[n].slice(0, 16)}`)];
}

/**
 * The commit's tree in a temp dir (git archive, no docs, tests or video), this checkout's node_modules linked in, its own
 * generated sources built by its own scripts/build.mjs, then fingerprinted. Called only when the lockfiles match, so the
 * linked node_modules is the one the base's npm ci would install.
 */
export async function fingerprintAt(root, commit, { externals } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "follow-up-server-base-"));
  try {
    const tar = execFileSync("git", ["archive", "--format=tar", commit, "--", ".", ":(exclude)docs", ":(exclude)tests", ":(exclude)video"], { cwd: root, maxBuffer: 1 << 30 });
    execFileSync("tar", ["-x", "-C", dir], { input: tar });
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "dir");
    execFileSync(process.execPath, [join(dir, "scripts", "build.mjs")], { cwd: dir, stdio: "pipe" });
    return await fingerprint(dir, { externals });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** The whole comparison: the base's fingerprint against this checkout's. Never throws: an error says why it wasn't taken. */
export async function compareWithBase(root, { base, from }) {
  try {
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    const head = git("rev-parse", "HEAD");
    const externals = await serverExternals(root);
    const headPrint = await fingerprint(root, { externals });
    // Equal lockfiles first: a base built against another lockfile's node_modules would hash a tree it never ships.
    const baseLock = sha(execFileSync("git", ["show", `${base}:package-lock.json`], { cwd: root, maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "pipe"] }));
    if (baseLock !== headPrint.inputs.lockfile) {
      const inputs = { base: { lockfile: baseLock }, head: headPrint.inputs };
      return { identical: false, base, head, from, differing: ["lockfile"], inputs, error: null };
    }
    const basePrint = await fingerprintAt(root, base, { externals });
    const { identical, differing } = compareFingerprints(basePrint.inputs, headPrint.inputs);
    return { identical, base, head, from, differing, inputs: { base: basePrint.inputs, head: headPrint.inputs }, harnessFiles: headPrint.files, error: null };
  } catch (error) {
    return { identical: false, base, head: null, from, differing: [], inputs: null, error: String(error?.message ?? error).split("\n")[0] };
  }
}

/** The memory gates' view of the file CI wrote (SCALE_SAME_SERVER): the result when the server is identical, else null. */
export function readSameServer(path) {
  if (!path) return null;
  try { const r = JSON.parse(readFileSync(path, "utf8")); return r?.identical === true && typeof r.base === "string" && !r.error ? r : null; } catch { return null; }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = name => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
  const out = arg("out");
  const root = process.cwd();
  if (process.argv.includes("--print")) {
    console.log(`PROBE-FINGERPRINT ${fingerprintId((await fingerprint(root)).inputs)}`);
    process.exit(0);
  }
  let result;
  try {
    const { resolvePairedBase } = await import("./paired-base.mjs");
    const named = arg("base");
    const { base, from, error } = named ? { base: execFileSync("git", ["rev-parse", named], { encoding: "utf8" }).trim(), from: `--base ${named}`, error: null } : await resolvePairedBase();
    result = error ? { identical: false, base: null, from, differing: [], inputs: null, error } : await compareWithBase(root, { base, from });
  } catch (error) {
    result = { identical: false, base: null, from: null, differing: [], inputs: null, error: String(error?.message ?? error).split("\n")[0] };
  }
  for (const line of fingerprintLines(result)) console.log(line);
  // An unwritable --out leaves no result, which readSameServer reads as "judge as before"; the exit stays 0.
  if (out) {
    try { writeFileSync(out, JSON.stringify(result)); } catch (error) { console.log(`Server fingerprint: result not written (${String(error?.message ?? error).split("\n")[0]}), so the memory gates judge as before.`); }
  }
}
