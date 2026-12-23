// Proof that a user's install gets the pinned runtime tree and can decode a Telegram voice note. It packs this checkout
// as the publish job does (prepack writes npm-shrinkwrap.json, runtime-deps-ship-a-pinned-tree), serves the tarball
// from a local registry that marks it `_hasShrinkwrap` as registry.npmjs.org does (scripts/fake-registry.mjs; other
// packages come from npm's own registry), and installs it the way Paseo installs a plugin from npm (its managed
// source, acquireNpm: an installation package.json naming the plugin, then `npm install` with Paseo's flags). Then:
//   - npm installed from the shrinkwrap (its tree sits under the package, not hoisted), every installed runtime package
//     is the shrinkwrap's version and integrity, and nothing else is installed;
//   - the same tarball with one pin's integrity broken fails to install (npm reads the pin, not just the ranges);
//   - the installed copy's own server/telegram-voice.ts decodes a fake voice note, with the decoder built into the
//     tarball (server/vendored/, scripts/vendor-ascii.mjs).
//
//   npx tsx scripts/check-voice-install.mjs [--keep]
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { oggOpus } from "../tests/support/ogg.ts";
import { fakeEngine } from "../tests/support/fake-dictation.ts";
import { fakeRegistry } from "./fake-registry.mjs";
import { harnessEnv } from "./harness-env.mjs";

const exec = promisify(execFile);
const NAME = "paseo-follow-up";
const root = await mkdtemp(join(tmpdir(), "follow-voice-install-"));
const tarballs = new Map();
let registryUrl = "";
const registry = fakeRegistry({ name: NAME, registryId: NAME, tarballs, tags: {}, pin: {}, base: () => registryUrl });

const entry = bytes => ({
  bytes,
  integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
  shasum: createHash("sha1").update(bytes).digest("hex"),
});

/**
 * `npm install` in a fresh installation folder with Paseo's flags (@getpaseo/server 0.21, managed-source/npm.js), with
 * its own npm cache: a tarball already in a cache is reused without checking a pin's integrity against it. The env is
 * the harness's (HOME in the temp root), so the developer's own .npmrc (a min-release-age, another registry) never
 * decides this check.
 */
async function paseoInstall(dir, version) {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: "paseo-plugin-installation", version: "1.0.0", private: true, dependencies: { [NAME]: version } }));
  await exec("npm", ["install", "--ignore-scripts", "--legacy-peer-deps", "--no-audit", "--no-fund", "--package-lock=true", "--lockfile-version=3",
    "--omit-lockfile-registry-resolved=false", "--include=prod", "--omit=dev", "--global=false", "--workspaces=false", `--registry=${registryUrl}`,
    `--cache=${join(dir, ".npm-cache")}`], { cwd: dir, timeout: 180_000, maxBuffer: 8 << 20, env: harnessEnv(root) });
}

try {
  await new Promise(resolve => registry.listen(0, "127.0.0.1", resolve));
  registryUrl = `http://127.0.0.1:${registry.address().port}/`;
  const packed = JSON.parse((await exec("npm", ["pack", "--json", "--pack-destination", root], { timeout: 180_000, maxBuffer: 8 << 20 })).stdout)[0];
  const bytes = await readFile(join(root, packed.filename));
  const unpacked = join(root, "unpacked");
  await mkdir(unpacked);
  await exec("tar", ["-xzf", join(root, packed.filename), "-C", unpacked]);
  const wrapFile = join(unpacked, "package/npm-shrinkwrap.json");
  if (!existsSync(wrapFile)) throw new Error("the packed tarball has no npm-shrinkwrap.json (scripts/check-pinned-tree.mjs says why)");
  const wrap = JSON.parse(readFileSync(wrapFile, "utf8"));
  const manifest = JSON.parse(readFileSync(join(unpacked, "package/package.json"), "utf8"));
  tarballs.set(packed.version, { ...entry(bytes), manifest, hasShrinkwrap: true });

  // 1. The pinned tree, exactly.
  const install = join(root, "install");
  await paseoInstall(install, packed.version);
  const lock = JSON.parse(readFileSync(join(install, "package-lock.json"), "utf8")).packages;
  const installed = Object.entries(lock).filter(([at]) => at && at !== `node_modules/${NAME}`);
  const pins = Object.entries(wrap.packages).filter(([at]) => at);
  const nameOf = at => at.slice(at.lastIndexOf("node_modules/") + "node_modules/".length);
  const problems = [];
  // npm places a shrinkwrapped package's tree under the package itself; a hoisted copy means it resolved the ranges.
  for (const [where] of installed) if (!where.startsWith(`node_modules/${NAME}/node_modules/`)) problems.push(`${where} is outside the package: npm didn't install from its npm-shrinkwrap.json`);
  for (const [at, pin] of pins) {
    const got = installed.filter(([where]) => nameOf(where) === nameOf(at));
    if (got.length !== 1 || got[0][1].version !== pin.version || got[0][1].integrity !== pin.integrity) {
      problems.push(`${nameOf(at)}: pinned ${pin.version}, installed ${got.map(([, e]) => e.version).join(", ") || "nothing"}`);
    }
  }
  for (const [where] of installed) if (!pins.some(([at]) => nameOf(at) === nameOf(where))) problems.push(`${nameOf(where)} was installed but isn't pinned`);
  if (problems.length) throw new Error(`the install doesn't match npm-shrinkwrap.json:\n  ${problems.join("\n  ")}`);

  // 2. A broken pin fails the install: npm installs from the shrinkwrap, not from the ranges.
  const tampered = `${packed.version.replace(/-.*$/, "")}-pin-check.0`;
  const pkgFile = join(unpacked, "package/package.json");
  await writeFile(pkgFile, JSON.stringify({ ...JSON.parse(readFileSync(pkgFile, "utf8")), version: tampered }));
  const [firstPin] = pins;
  await writeFile(wrapFile, JSON.stringify({ ...wrap, version: tampered, packages: { ...wrap.packages, [firstPin[0]]: { ...firstPin[1], integrity: `sha512-${Buffer.alloc(64, 7).toString("base64")}` } } }));
  const tamperedTgz = join(root, "tampered.tgz");
  await exec("tar", ["-czf", tamperedTgz, "-C", unpacked, "package"]);
  tarballs.set(tampered, { ...entry(await readFile(tamperedTgz)), manifest, hasShrinkwrap: true });
  const refused = await paseoInstall(join(root, "install-tampered"), tampered).then(() => null, error => String(error.stderr ?? error));
  if (refused === null) throw new Error(`a broken integrity for ${nameOf(firstPin[0])} in npm-shrinkwrap.json still installed: npm didn't read the pin`);
  if (!/EINTEGRITY|integrity/i.test(refused)) throw new Error(`the tampered install failed for another reason:\n${refused.slice(0, 2_000)}`);

  // 3. The installed copy, not this checkout: its imports resolve inside the installation.
  const voice = await import(join(install, `node_modules/${NAME}/server/telegram-voice.ts`));
  const pool = new voice.DecoderPool();
  const engine = fakeEngine({ words: parts => `heard ${parts.length} parts` });
  async function* pieces(data) { for (let i = 0; i < data.length; i += 4096) yield data.subarray(i, i + 4096); }
  const result = await voice.transcribeVoice(pieces(oggOpus(30)), { pool, engine, sleep: async () => {} });
  pool.close();
  if (result.seconds !== 30 || !/^heard \d+ parts$/.test(result.text) || result.parts < 3) throw new Error(`unexpected result ${JSON.stringify(result)}`);
  const list = pins.map(([at, pin]) => `${nameOf(at)}@${pin.version}`).join(", ");
  console.log(`voice-install: OK, installed as Paseo installs from npm (${packed.filename}) with the pinned tree (${list}); a broken pin is refused; decoded a 30 s fake note into ${result.parts} parts`);
} finally {
  registry.close();
  if (!process.argv.includes("--keep")) await rm(root, { recursive: true, force: true });
  else console.log(`kept ${root}`);
}
