// The runtime dependencies the worker bundles, each written as one pure-ASCII module (invariant 1024). Paseo compiles
// index.server.ts itself with esbuild, whose options Follow-up can't set, and any character above U+007F in that bundle
// makes the worker hold all of it at two bytes a character (Node decodes a UTF-8 text over ~1 MB that way). esbuild escapes strings, but copies a tagged template as
// written, and packages embed binaries in one (opus-decoder's wasm is a String.raw). So this step bundles each package
// with templates lowered to plain strings, which are escaped; the package itself is never edited.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileAtomicSync } from "./atomic-write.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
/** @param {string} name */
export const vendoredPath = name => `server/vendored/${name.replace(/^@/, "").replace(/\//g, "-")}.cjs`;
/** @returns {string[]} */
export const runtimeDependencies = () => Object.keys(JSON.parse(readFileSync(`${root}package.json`, "utf8")).dependencies ?? {});

/** The characters above U+007F in `text`: how many, and the first line holding one. @param {string} text */
export function nonAscii(text) {
  const lines = text.split("\n").filter(line => /[^\x00-\x7f]/.test(line));
  return { count: (text.match(/[^\x00-\x7f]/g) ?? []).length, first: lines[0]?.trim().slice(0, 120) ?? null };
}

export async function vendorAscii() {
  const { build } = await import("esbuild");
  for (const name of runtimeDependencies()) {
    const result = await build({
      stdin: { contents: `export * from ${JSON.stringify(name)};`, resolveDir: root }, absWorkingDir: root,
      bundle: true, format: "cjs", platform: "node", target: "node20", charset: "ascii", legalComments: "none",
      supported: { "template-literal": false }, write: false, logLevel: "error",
    });
    const text = `// Generated from the npm package ${name} by scripts/vendor-ascii.mjs. Do not edit.\n${result.outputFiles[0].text}`;
    const left = nonAscii(text);
    if (left.count) throw new Error(`scripts/vendor-ascii.mjs: ${name} still has ${left.count} characters above U+007F, first in: ${left.first}`);
    const out = `${root}${vendoredPath(name)}`;
    mkdirSync(dirname(out), { recursive: true });
    writeFileAtomicSync(out, text);
  }
}
