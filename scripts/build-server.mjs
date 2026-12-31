// The server entry the npm package ships (`the-package-ships-a-built-server`, invariants/).
//
// Paseo compiles a plugin from source at every start, before the plugin's worker exists and before it lets anybody
// connect, and asks esbuild to resolve every import of every file on its own (createRuntimeBoundaryPlugin in its
// plugins/compiler-build.js). From source that is ~600 files with ~3,300 imports and ~40 seconds of CPU, though esbuild
// bundles them in half a second. So the package ships the server already bundled: one file whose imports are all the
// host's own modules or Node's.
//
// Paseo takes index.server.ts first and index.server.tsx second (SERVER_ENTRY_FILENAMES, the same in every supported
// Paseo). The source keeps the first name, and the package leaves it out and ships the second. So a pack that stopped
// half way never hides or overwrites the source, and an install from a folder or a repository compiles the source.
// index.server.source.ts is the source entry as written, for whoever reads the package; nothing loads it.
//
//   node scripts/build-server.mjs           write both files (prepack)
//   node scripts/build-server.mjs --clean   remove them (postpack)
import { readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CLIENT_EXTERNALS } from "./build-client.mjs";

export const SOURCE_ENTRY = "index.server.ts";
export const BUILT_ENTRY = "index.server.tsx";
export const SOURCE_COPY = "index.server.source.ts";
/** Paseo's SERVER_HOST_MODULES: the plugin SDK specifiers and zod. */
export const SERVER_EXTERNALS = [...CLIENT_EXTERNALS.filter(s => s.startsWith("@getpaseo/plugin")), "zod"];
const root = fileURLToPath(new URL("..", import.meta.url));

/**
 * The built entry's text and what it was built from. Names and lines stay as written (nothing is minified), and each
 * module keeps esbuild's comment with its file, so a stack line in the log still leads to a function of ours.
 */
export async function buildServerEntry(at = root) {
  const { build } = await import("esbuild");
  const built = await build({
    entryPoints: [SOURCE_ENTRY], absWorkingDir: realpathSync(at), bundle: true, format: "esm", platform: "node", target: "node20",
    loader: { ".svg": "text" }, external: SERVER_EXTERNALS, treeShaking: true, write: false, metafile: true, logLevel: "silent",
  });
  const text = `// @ts-nocheck\n// Generated at pack time by scripts/build-server.mjs from ${SOURCE_ENTRY} (${SOURCE_COPY} in the package). Edit the source.\n${built.outputFiles[0].text}`;
  return { text, inputs: Object.keys(built.metafile.inputs) };
}

/**
 * The most imports the built entry may hold. Paseo resolves each on its own at every start (~10 ms of CPU each); the source has ~3,300.
 * All of them are Node's or the host's: one line per module of ours that uses one, so this leaves room for new modules.
 */
export const MAX_IMPORTS = 720;

/** `entry` of the folder `at`, compiled as Paseo compiles a server (its compiler-build.js compileTarget), with every import it had to resolve. */
export async function compileAsPaseo(at, entry) {
  const { build } = await import("esbuild");
  const out = await build({
    entryPoints: [entry], absWorkingDir: realpathSync(at), bundle: true, format: "cjs", jsx: "automatic", platform: "node", target: "node20",
    loader: { ".svg": "text" }, external: SERVER_EXTERNALS, treeShaking: true, write: false, metafile: true, logLevel: "silent",
  });
  const inputs = Object.entries(out.metafile.inputs);
  return { text: out.outputFiles[0].text, files: inputs.map(([file]) => file), imports: inputs.flatMap(([, i]) => i.imports.map(x => x.original ?? x.path)) };
}

/** What's wrong with the server of an unpacked package folder, given this checkout's source (scripts/check-pinned-tree.mjs, CI). */
export async function serverProblems(dir) {
  const problems = [], read = file => { try { return readFileSync(join(dir, file), "utf8"); } catch { return null; } };
  if (read(SOURCE_ENTRY) !== null) problems.push(`the package ships ${SOURCE_ENTRY}: Paseo takes it before ${BUILT_ENTRY} and compiles every source file at every start`);
  if (read(BUILT_ENTRY) !== (await buildServerEntry()).text) return [...problems, `the package's ${BUILT_ENTRY} is missing or isn't what this source builds`];
  if (!read(SOURCE_COPY)?.endsWith(readFileSync(join(root, SOURCE_ENTRY), "utf8"))) problems.push(`the package's ${SOURCE_COPY} isn't this source`);
  const { files, imports } = await compileAsPaseo(dir, BUILT_ENTRY);
  if (files.length !== 1) problems.push(`Paseo compiles ${files.length} files for the server, not 1: ${files.slice(0, 5).join(", ")}`);
  if (imports.length > MAX_IMPORTS) problems.push(`Paseo resolves ${imports.length} imports for the server at every start, over ${MAX_IMPORTS}`);
  return problems;
}

// Resolved on both sides: import.meta.url is the real path, argv[1] the path as typed (a symlinked folder differs).
if ((() => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } })()) {
  if (process.argv.includes("--clean")) for (const file of [BUILT_ENTRY, SOURCE_COPY]) rmSync(join(root, file), { force: true });
  else {
    const { text, inputs } = await buildServerEntry();
    writeFileSync(join(root, BUILT_ENTRY), text);
    writeFileSync(join(root, SOURCE_COPY), `// The server's source entry, to read; Paseo loads ${BUILT_ENTRY}, which scripts/build-server.mjs built from it.\n${readFileSync(join(root, SOURCE_ENTRY), "utf8")}`);
    process.stderr.write(`scripts/build-server.mjs: ${BUILT_ENTRY} ${Math.round(text.length / 1e6)} MB from ${inputs.length} files\n`);
  }
}
