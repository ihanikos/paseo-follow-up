// The worker's code stays one byte a character in memory (invariant 1024, server-bundle-is-latin1). Paseo compiles
// index.server.ts with esbuild (compiler-build.js compileTarget: cjs, node20, platform node, the plugin SDK and zod
// external) and the worker holds the whole bundle as one V8 string. V8 can keep a string at one byte a character up to
// U+00FF, and this check allowed that at first (2.9.0-beta.9, 2026-12-17). But esbuild's output is UTF-8, and Node
// decodes a UTF-8 text over ~1 MB at two bytes a character when it holds any character above U+007F (2026-12-22). The
// string keeps that width all the way to the worker, ~5 MB more in each. So the bundle is plain ASCII.
//
// esbuild escapes non-ASCII in strings and untagged templates (its default charset is ascii), but keeps many comments
// as they are (JSDoc and // comments inside objects, schemas and expressions) and copies regex literals and tagged
// templates; Follow-up can't set Paseo's options. So the sources the server bundles write comments in ASCII and regex
// characters as \u escapes, and a runtime dependency goes in through scripts/vendor-ascii.mjs.
//
// The bundle is built from the files npm would pack, in a folder of their own: a checkout's tsconfig.json changes what
// esbuild writes (its target lowers tagged templates, which hid opus-decoder's), and its node_modules hides an import
// the package doesn't carry.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, cp, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
// @ts-expect-error: a plain .mjs build script, no types
import { CLIENT_EXTERNALS } from "../scripts/build-client.mjs";
// @ts-expect-error: a plain .mjs build script, no types
import { buildServerEntry } from "../scripts/build-server.mjs";
import { tempDir } from "./support/store-temp-dir";

const root = fileURLToPath(new URL("..", import.meta.url));
/** Paseo's SERVER_HOST_MODULES: the plugin SDK specifiers (CLIENT_EXTERNALS' @getpaseo ones) and zod. */
const SERVER_EXTERNALS = [...(CLIENT_EXTERNALS as string[]).filter(s => s.startsWith("@getpaseo/plugin")), "zod"];

/** Every character above U+007F in the server bundle, with the source file the bundle says it came from. */
export function wideCharacters(bundle: string): { file: string; line: string; chars: string }[] {
  const out: { file: string; line: string; chars: string }[] = [];
  let file = "(bundle)";
  for (const line of bundle.split("\n")) {
    const from = /^\s*\/\/ (\S+\.(?:ts|tsx|mjs|js|cjs))$/.exec(line);
    if (from) { file = from[1]!; continue; }
    const wide = [...line].filter(c => c.codePointAt(0)! > 0x7f);
    if (wide.length) out.push({ file, line: line.trim().slice(0, 120), chars: [...new Set(wide)].slice(0, 20).join("") });
  }
  return out;
}

/** The files `npm pack` would ship, copied to `to`. */
async function packedCopy(to: string): Promise<void> {
  const [pack] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "ignore"] })) as { files: { path: string }[] }[];
  const files = pack!.files.map(f => f.path).filter(f => !f.startsWith("client/") && !f.startsWith("docs/"));
  for (const directory of new Set(files.map(f => dirname(join(to, f))))) await mkdir(directory, { recursive: true });
  // The source entry isn't packed: the server is built from it at pack time (the-package-ships-a-built-server).
  await Promise.all([...files, "index.server.ts"].map(f => cp(join(root, f), join(to, f))));
}

/** The server bundle, as Paseo compiles it: from the source (an install from a folder), or from the built entry the package ships. */
async function compiled(at: string, entry = "index.server.ts"): Promise<string> {
  const result = await build({
    entryPoints: [join(at, entry)], absWorkingDir: at, bundle: true, format: "cjs", platform: "node", target: "node20",
    loader: { ".svg": "text" }, external: SERVER_EXTERNALS, treeShaking: true, write: false, logLevel: "silent",
  });
  return result.outputFiles[0]!.text;
}

test("server-bundle-is-latin1: the server bundle Paseo compiles from the packed files is plain ASCII", { timeout: 120_000 }, async t => {
  const at = await tempDir(t, "follow-packed-server-");
  await packedCopy(at);
  const bundle = await compiled(at);
  assert.ok(bundle.length > 1_000_000, "the bundle was built");
  const wide = wideCharacters(bundle);
  assert.deepEqual(wide, [], `${wide.length} bundle lines hold characters above U+007F, so the worker keeps the whole bundle two bytes a character. Write comments in ASCII (-> ... -) and regex characters as \\u escapes; build a dependency through scripts/vendor-ascii.mjs:\n${wide.slice(0, 20).map(w => `  ${w.file}: ${w.chars}  ${w.line}`).join("\n")}`);

  await writeFile(join(at, "index.server.tsx"), (await buildServerEntry(at)).text);
  const shipped = await compiled(at, "index.server.tsx");
  assert.ok(shipped.length > 1_000_000, "the built entry was compiled");
  assert.deepEqual(wideCharacters(shipped), [], "the package's built entry stays plain ASCII too");

  // The check catches what it's for: one character V8 would still keep in one byte, in a place esbuild copies as written.
  await appendFile(join(at, "server/telegram-voice.ts"), "\n(globalThis as Record<string, unknown>).planted = [/caf\u00e9/, String.raw`na\u00efve`];\n");
  assert.deepEqual(wideCharacters(await compiled(at)).map(w => [w.file, w.chars]), [["server/telegram-voice.ts", "\u00e9\u00ef"]]);
});

test("wideCharacters names the file a wide character came from", () => {
  const found = wideCharacters(["// server/a.ts", "var a = 1; // ok", "// shared/b.ts", "/** Settings \u2192 General */", "var re = /[\u2018]/;", "// caf\u00e9"].join("\n"));
  assert.deepEqual(found.map(f => [f.file, f.chars]), [["shared/b.ts", "\u2192"], ["shared/b.ts", "\u2018"], ["shared/b.ts", "\u00e9"]]);
});
