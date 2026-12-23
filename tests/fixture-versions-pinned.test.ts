import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

// Invariant 502 (fixture-versions-pinned): a harness check never takes its fixture version from a moving npm
// dist-tag. 2026-12-15: scripts/check-move.mjs read its "1.x" base from `npm view paseo-follow-up@beta`; once @beta
// was a 2.x under the new id, `test:move` failed on main before reaching the move. A fixture version is a named
// constant (check-move's LAST_1X).

const TAG = "(?:latest|beta|next|alpha|canary|rc|dev|stable)";
/** Ways a script can resolve a version from the live registry's moving tags. */
const MOVING = [
  // npm view|info|show|pack|install|add <pkg>@<tag>, in a shell line or an exec argument list.
  new RegExp(String.raw`\bnpm\b.{0,60}?\b(?:view|info|show|v|pack|install|i|add)\b.{0,120}?@${TAG}\b(?![.\w-])`),
  new RegExp(String.raw`["'\`](?:view|info|show|v|pack|install|i|add)["'\`]\s*,\s*["'\`][^"'\`]*@${TAG}["'\`]`),
  // npm view <pkg> version|dist-tags without a version: the latest tag.
  /\bnpm\s+(?:view|info|show|v)\s+[^\s@'"`]+\s+(?:version|dist-tags)\b/,
  /["'`](?:view|info|show|v)["'`]\s*,\s*(?:[A-Z_]+|["'`][^"'`@]+["'`])\s*,\s*["'`](?:version|dist-tags)["'`]/,
  // A packument's dist-tags read as a version.
  new RegExp(String.raw`\[\s*["'\`]dist-tags["'\`]\s*\]\s*(?:\.\s*${TAG}\b|\[)`),
];

/** The lines of `text` that resolve a version from a moving dist-tag (comments skipped). */
export function movingTagLines(text: string): string[] {
  return text.split("\n").filter(line => {
    const code = line.replace(/^\s*(?:\/\/|#|\*|\/\*).*$/, "");
    return MOVING.some(re => re.test(code));
  });
}

test("each form of a moving dist-tag is caught, a pinned version is not", () => {
  const moving = [
    'const BASE = (await exec("npm", ["view", `${NAME}@beta`, "version", "--registry", "https://registry.npmjs.org/"])).stdout.trim();',
    "BASE=$(npm view paseo-follow-up@latest version)",
    'await exec("npm", ["pack", "paseo-follow-up@next"]);',
    "npm install some-pkg@beta",
    "npm view paseo-follow-up version",
    'exec("npm", ["view", NAME, "version"])',
    'const base = packument["dist-tags"].beta;',
    'const base = doc["dist-tags"][channel];',
  ];
  for (const line of moving) assert.equal(movingTagLines(line).length, 1, line);
  const pinned = [
    'const LAST_1X = "1.4.0-beta.40";',
    'await exec("npm", ["pack", `${NAME}@${BASE}`, "--json"]);',
    "npm pack paseo-follow-up@1.4.0-beta.40",
    'return json({ name: NAME, "dist-tags": tags, versions });',
    "// npm view paseo-follow-up@beta version (a comment)",
    "npx playwright@1.50.0 install chromium",
  ];
  for (const line of pinned) assert.deepEqual(movingTagLines(line), [], line);
});

/**
 * The one check whose subject IS the newest version: `check-job-tools.mjs --newest`, run by hand before a release
 * (docs/releasing.md), asks whether a CLI published since then gives a job tools. CI runs it without the flag, pinned.
 */
const NEWEST_ON_PURPOSE = /check-job-tools\.mjs: await exec\("npm", \["install", .*"@openai\/codex@latest"/;

test("no script under scripts/ takes a fixture version from a moving npm dist-tag (invariant 502)", async () => {
  const found: string[] = [];
  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== "node_modules") await walk(path); continue; }
      if (!/\.(?:m?[jt]s|sh)$/.test(entry.name)) continue;
      for (const line of movingTagLines(await readFile(path, "utf8"))) found.push(`${path}: ${line.trim()}`);
    }
  };
  await walk("scripts");
  assert.equal(found.filter(f => NEWEST_ON_PURPOSE.test(f)).length, 1, "the exemption still names a real line");
  assert.deepEqual(found.filter(f => !NEWEST_ON_PURPOSE.test(f)), [], "pin the version as a named constant instead (scripts/check-move.mjs LAST_1X)");
});
