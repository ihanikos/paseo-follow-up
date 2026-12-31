// The packed tarball pins its runtime tree (`runtime-deps-ship-a-pinned-tree`, invariants/). It packs this checkout
// exactly as the publish job does (`npm pack`, prepack and postpack included), opens the tarball and fails when the
// package has `dependencies` but no npm-shrinkwrap.json that pins every package of their tree (version, registry URL,
// sha512 integrity, the same as package-lock.json) and nothing else. A package with no runtime dependencies passes
// without one. The same tarball's server entry is checked against the source (scripts/build-server.mjs serverProblems).
// In `npm run test:install`, which PR CI and the publish job run.
//
//   node scripts/check-pinned-tree.mjs [--pack <tgz>]
import { execFile } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { BUILT_ENTRY, SOURCE_COPY, serverProblems } from "./build-server.mjs";
import { SHRINKWRAP, runtimeClosure } from "./shrinkwrap.mjs";

/**
 * What's wrong with an unpacked package folder's runtime pin, as a list of problems (empty: pinned). `lock` is the
 * repository's package-lock.json, which every pinned entry must match.
 */
export function pinProblems(dir, lock) {
  const read = file => JSON.parse(readFileSync(join(dir, file), "utf8"));
  const pkg = read("package.json");
  const deps = Object.keys(pkg.dependencies ?? {});
  if (deps.length === 0) return [];
  if (!existsSync(join(dir, SHRINKWRAP))) {
    return [`the package has runtime dependencies (${deps.join(", ")}) but ships no ${SHRINKWRAP}: a user's install would resolve their tree at install time`];
  }
  const wrap = read(SHRINKWRAP);
  const problems = [];
  if (!(wrap.lockfileVersion >= 2)) problems.push(`${SHRINKWRAP} has lockfileVersion ${wrap.lockfileVersion}; npm needs 2 or 3 for a packages map`);
  let needed = [];
  try { needed = runtimeClosure(wrap, pkg); } catch (error) { problems.push(`${SHRINKWRAP}: ${error.message}`); }
  const entries = Object.keys(wrap.packages ?? {}).filter(at => at !== "");
  for (const at of entries) {
    const entry = wrap.packages[at];
    if (!needed.includes(at)) problems.push(`${SHRINKWRAP} carries ${at}, which the runtime tree doesn't need`);
    if (entry.dev || entry.devOptional) problems.push(`${SHRINKWRAP} carries the dev package ${at}`);
    const locked = lock?.packages?.[at];
    if (lock && (!locked || locked.version !== entry.version || locked.integrity !== entry.integrity)) {
      problems.push(`${SHRINKWRAP}'s ${at} (${entry.version}) differs from package-lock.json (${locked?.version ?? "missing"})`);
    }
  }
  if (wrap.packages?.[""]?.devDependencies) problems.push(`${SHRINKWRAP}'s root lists devDependencies`);
  return problems;
}

if ((() => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } })()) {
  const exec = promisify(execFile);
  const repo = fileURLToPath(new URL("..", import.meta.url));
  const root = await mkdtemp(join(tmpdir(), "follow-pinned-tree-"));
  let failed = false;
  try {
    const at = process.argv.indexOf("--pack");
    const tgz = at > 0 ? resolve(process.argv[at + 1])
      : join(root, JSON.parse((await exec("npm", ["pack", "--json", "--pack-destination", root], { cwd: repo, timeout: 180_000, maxBuffer: 8 << 20 })).stdout)[0].filename);
    await exec("tar", ["-xzf", tgz, "-C", root]);
    const problems = pinProblems(join(root, "package"), JSON.parse(readFileSync(join(repo, "package-lock.json"), "utf8")));
    if (existsSync(join(repo, SHRINKWRAP))) problems.push(`npm pack left ${SHRINKWRAP} in the checkout; postpack must remove it`);
    // the-package-ships-a-built-server: the same tarball's server is this source, built into one file.
    problems.push(...await serverProblems(join(root, "package")));
    for (const file of [BUILT_ENTRY, SOURCE_COPY]) if (existsSync(join(repo, file))) problems.push(`npm pack left ${file} in the checkout; postpack must remove it`);
    if (problems.length) {
      failed = true;
      console.error(`pinned-tree: FAIL\n${problems.map(p => `  - ${p}`).join("\n")}`);
    } else {
      const wrap = join(root, "package", SHRINKWRAP);
      const pinned = existsSync(wrap) ? Object.keys(JSON.parse(readFileSync(wrap, "utf8")).packages).filter(Boolean) : [];
      console.log(`pinned-tree: OK, ${pinned.length ? `${SHRINKWRAP} pins ${pinned.map(p => p.replace(/^.*node_modules\//, "")).join(", ")}` : "no runtime dependencies"}`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  if (failed) process.exitCode = 1;
}
