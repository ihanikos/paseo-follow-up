// The package ships its server built into one file (the-package-ships-a-built-server). Paseo compiles a plugin at every
// start before it lets anybody connect, and resolves every import of every file on its own: from ~600 source files that
// took most of a minute on a busy computer. scripts/check-pinned-tree.mjs asks the same of the real tarball.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, transform } from "esbuild";
// @ts-expect-error: a plain .mjs build script, no types
import * as server from "../scripts/build-server.mjs";
// @ts-expect-error: a plain .mjs script, no types
import { installedPaseoServer } from "../scripts/paseo-picture.mjs";
import { tempDir } from "./support/store-temp-dir";

const root = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { files: string[] };
type Built = { text: string; inputs: string[] };
type Compiled = { text: string; files: string[]; imports: string[] };
const built = await server.buildServerEntry() as Built;

test("Paseo compiles one file for the packed server, and every import in it is the host's or Node's", async t => {
  assert.ok(built.inputs.length > 300 && built.inputs.includes("index.server.ts"), "built from the whole server");
  const at = await tempDir(t, "follow-built-server-");
  writeFileSync(join(at, server.BUILT_ENTRY), built.text);
  const { files, imports } = await server.compileAsPaseo(at, server.BUILT_ENTRY) as Compiled;
  assert.deepEqual(files, [server.BUILT_ENTRY]);
  const node = new Set(builtinModules.flatMap(m => [m, `node:${m}`]));
  assert.deepEqual([...new Set(imports)].filter(i => !node.has(i) && !server.SERVER_EXTERNALS.includes(i)), [], "nothing else is left to resolve");
  assert.ok(imports.length <= server.MAX_IMPORTS, `Paseo resolves ${imports.length} imports at every start, over ${server.MAX_IMPORTS}`);
});

test("the package leaves the source entry out, which Paseo would take first, and keeps a copy to read", () => {
  assert.ok(!pkg.files.includes(server.SOURCE_ENTRY), "index.server.ts isn't packed");
  assert.ok(pkg.files.includes(server.BUILT_ENTRY) && pkg.files.includes(server.SOURCE_COPY));
  for (const folder of ["server/", "shared/"]) assert.ok(pkg.files.includes(folder), `${folder} still ships as source`);
});

test("no script packs this source without its build steps, which would install a package with no server", () => {
  const packs = readdirSync(join(root, "scripts")).filter(f => /\.(mjs|ts)$/.test(f)).flatMap(file =>
    [...readFileSync(join(root, "scripts", file), "utf8").matchAll(/"pack",\s*("--[^\]]*|[^"\]]*"--[^\]]*)\]/g)].map(m => ({ file, args: m[0] })));
  const own = packs.filter(p => /^"pack",\s*"--/.test(p.args)); // a name after "pack" means a published package
  assert.ok(own.length > 15, `${own.length} scripts pack this source`);
  assert.deepEqual(own.filter(p => p.args.includes("--ignore-scripts")), []);
});

test("a package whose server is old, missing or the source fails the check CI runs on the tarball", async t => {
  const at = await tempDir(t, "follow-packed-server-");
  const source = readFileSync(join(root, server.SOURCE_ENTRY), "utf8");
  writeFileSync(join(at, server.BUILT_ENTRY), built.text); writeFileSync(join(at, server.SOURCE_COPY), `// to read\n${source}`);
  assert.deepEqual(await server.serverProblems(at), []);
  writeFileSync(join(at, server.SOURCE_ENTRY), source);
  assert.match((await server.serverProblems(at)).join("\n"), /ships index\.server\.ts/);
  writeFileSync(join(at, server.BUILT_ENTRY), built.text.replace("let loadError = null;", "let loadError = \"old\";"));
  assert.match((await server.serverProblems(at)).join("\n"), /isn't what this source builds/);
});

test("the built file means the same read as TypeScript, as Paseo reads it, and as JavaScript", async () => {
  const [ts, js] = await Promise.all((["tsx", "js"] as const).map(loader => transform(built.text, { loader, format: "cjs", platform: "node", target: "node20" })));
  assert.ok(ts!.code === js!.code, "no part of it parses as types or as JSX");
});

test("what the source loads on demand, the built file loads on demand", async () => {
  // esbuild wraps a module loaded on demand in __esm, named after its file, and runs it at the first import().
  const lazy = (text: string) => [...text.matchAll(/^var \w+ = __esm\w*\(\{\s*"([^"]+)"/gm)].map(m => m[1]!).sort();
  const fromSource = await build({ entryPoints: ["index.server.ts"], absWorkingDir: root, bundle: true, format: "cjs", platform: "node", target: "node20", loader: { ".svg": "text" }, external: server.SERVER_EXTERNALS, write: false, logLevel: "silent" });
  const source = lazy(fromSource.outputFiles[0]!.text);
  assert.ok(source.length > 50, `${source.length} modules on demand`);
  assert.deepEqual(lazy(built.text), source);
});

test("every Paseo takes the source before the built file, so a folder install compiles the source beside a leftover", t => {
  const dir = installedPaseoServer(), compiler = dir && join(dir, "plugins", "compiler-build.js");
  if (!compiler || !existsSync(compiler)) { if (process.env.CI) assert.fail("no Paseo CLI on PATH: CI installs one before verify"); t.skip("no Paseo CLI on PATH"); return; }
  const names = /SERVER_ENTRY_FILENAMES = (\[[^\]]*\])/.exec(readFileSync(compiler, "utf8"));
  assert.ok(names, `Paseo's entry names moved: re-read ${compiler}, then scripts/build-server.mjs`);
  assert.deepEqual(JSON.parse(names[1]!), [server.SOURCE_ENTRY, server.BUILT_ENTRY]);
});
