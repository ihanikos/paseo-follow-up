// The client entry the package ships runs the same on the phone's Hermes as on web's V8 (invariant 299). Hermes
// compiles plugin source without block scoping, so every `let` and `const` is a `var` there: a closure made in a loop
// keeps the loop's last value, on phones only. scripts/build-client.mjs lowers block scoping before the package ships,
// so no `let` or `const` is left for the two engines to read differently.
import test from "node:test";
import { BUILT_FILES } from "../scripts/generated-files.mjs";
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript-5";
// @ts-expect-error: a plain .mjs build script, no types
import { buildClientEntry, CLIENT_EXTERNALS, NEWER_PASEO_EXTERNALS, SHIPPED_ENTRY } from "../scripts/build-client.mjs";

const built: string = await buildClientEntry();
const source = ts.createSourceFile(SHIPPED_ENTRY, built, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const where = (n: ts.Node) => { const { line } = source.getLineAndCharacterOfPosition(n.getStart()); return `${SHIPPED_ENTRY}:${line + 1}: ${n.getText().slice(0, 100)}`; };
function find(match: (n: ts.Node) => boolean) {
  const hits: string[] = [];
  const visit = (n: ts.Node) => { if (match(n)) hits.push(where(n)); ts.forEachChild(n, visit); };
  visit(source);
  return hits;
}

test("the shipped client entry has no let or const: Hermes, which reads them as var, runs what V8 runs", () => {
  const blockScoped = find(n => ts.isVariableDeclarationList(n) && (n.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) !== 0);
  assert.deepEqual(blockScoped.slice(0, 5), [], `${blockScoped.length} block-scoped declarations left`);
});

test("a closure made in a loop keeps its own iteration's value once lowered", async () => {
  const babel = await import("@babel/core");
  // The same transform, over the shape the phone got wrong: three closures, one per iteration.
  const lowered = (await babel.transformAsync("const out = []; for (let i = 0; i < 3; i++) { const k = `k${i}`; out.push(() => [i, k].join(':')); } result = out.map(f => f()).join(',');", {
    babelrc: false, configFile: false, plugins: [["@babel/plugin-transform-block-scoping", { tdz: false, throwIfClosureRequired: false }]],
  }))!.code!;
  assert.doesNotMatch(lowered, /\b(let|const)\b/, "nothing left for Hermes to read as var");
  const scope = { result: "" };
  new Function("scope", `with (scope) { ${lowered} }`)(scope);
  assert.equal(scope.result, "0:k0,1:k1,2:k2");
});

/** Every module a built entry imports. */
const importsOf = (text: string) => ts.createSourceFile(SHIPPED_ENTRY, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  .statements.filter(ts.isImportDeclaration).map(d => (d.moduleSpecifier as ts.StringLiteral).text);

test("the shipped client entry imports only what every supported Paseo's runtime injects", () => {
  const allowed = (spec: string) => CLIENT_EXTERNALS.includes(spec);
  const specs = importsOf(built);
  assert.ok(specs.includes("react"), "the bundle keeps react external");
  assert.deepEqual(specs.filter(s => !allowed(s)), [], "every other module is bundled in");
});

test("the package builds the entry at pack time, ships it, and never keeps it in the tree", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  // The generated files the entry imports (the list fingerprint, the settings index) are built first, so the bundle
  // never takes a stale one (invariant 1073), then the entry itself, then the runtime lockfile
  // (runtime-deps-ship-a-pinned-tree), which postpack removes after the entry.
  assert.equal(pkg.scripts.prepack, "node scripts/build.mjs && node scripts/build-client.mjs && node scripts/shrinkwrap.mjs");
  assert.equal(pkg.scripts.postpack, "node scripts/build-client.mjs --clean && node scripts/shrinkwrap.mjs --clean");
  const cwd = new URL("..", import.meta.url);
  // The entry and every file scripts/build.mjs writes into a shipped folder: shipped, ignored, never tracked.
  const shipped = [SHIPPED_ENTRY, ...BUILT_FILES.filter(f => pkg.files.some((entry: string) => entry.endsWith("/") && f.startsWith(entry)))];
  assert.ok(shipped.includes("shared/list-fingerprint.ts") && shipped.includes("shared/settings-index.mjs"), "the shipped folders hold the generated modules");
  assert.ok(pkg.files.includes(SHIPPED_ENTRY), "the files list ships the entry");
  for (const file of shipped) {
    const ignored = execFileSync("git", ["check-ignore", "--no-index", file], { cwd, encoding: "utf8" }).trim();
    assert.equal(ignored, file, `${file}: a pack that stopped half way can't leave it to be committed (the entry would shadow index.client.tsx)`);
    assert.equal(execFileSync("git", ["ls-files", "--", file], { cwd, encoding: "utf8" }).trim(), "", `${file} is never in the tree`);
  }
});

/** The installed Paseo's plugin compiler (the `paseo` CLI on PATH, as CI installs it before verify), or null. */
function paseoPlugins(): string | null {
  try {
    // Up from the CLI's real path to the first node_modules/@getpaseo/server (nested in the CLI, or hoisted beside it).
    for (let dir = dirname(realpathSync(execFileSync("sh", ["-c", "command -v paseo"], { encoding: "utf8" }).trim())); dir !== dirname(dir); dir = dirname(dir)) {
      const plugins = join(dir, "node_modules/@getpaseo/server/dist/server/server/plugins");
      if (existsSync(join(plugins, "compiler-build.js"))) return plugins;
    }
  } catch { /* no paseo on PATH */ }
  return null;
}

/**
 * How our externals and a Paseo's client list differ, one line each. A name of ours the host lacks, and a name of
 * Paseo's we don't know, both fail; a name only a newer Paseo has is allowed by name (NEWER_PASEO_EXTERNALS).
 */
function externalsDiffer(paseo: string[], ours: string[] = CLIENT_EXTERNALS, newer: string[] = NEWER_PASEO_EXTERNALS): string[] {
  return [
    ...ours.filter(x => !paseo.includes(x)).map(x => `Paseo doesn't supply ${x}`),
    ...paseo.filter(x => !ours.includes(x) && !newer.includes(x)).map(x => `Paseo also supplies ${x}`),
  ];
}

test("the client externals are the installed Paseo's, but for names only a newer one has: nothing bundled twice, nothing the host lacks", async t => {
  const dir = paseoPlugins();
  if (!dir) { if (process.env.CI) assert.fail("no Paseo CLI on PATH: CI installs one before verify"); t.skip("no Paseo CLI on PATH"); return; }
  const compiler = readFileSync(join(dir, "compiler-build.js"), "utf8");
  const block = compiler.match(/external:\s*target === "client"\s*\?\s*\[([^\]]*)\]/);
  assert.ok(block, `Paseo's client externals moved: re-read ${join(dir, "compiler-build.js")} and update CLIENT_EXTERNALS (scripts/build-client.mjs)`);
  const { PLUGIN_SDK_SPECIFIERS } = await import(pathToFileURL(join(dir, "plugin-sdk-specifiers.js")).href) as { PLUGIN_SDK_SPECIFIERS: string[] };
  const items = block![1].split(",").map(x => x.trim()).filter(Boolean);
  const paseo = items.flatMap(x => x === "...PLUGIN_SDK_SPECIFIERS" ? PLUGIN_SDK_SPECIFIERS : /^"[^"]+"$/.test(x) ? [x.slice(1, -1)] : assert.fail(`Paseo's client externals hold ${x}: update this reader and CLIENT_EXTERNALS`));
  assert.deepEqual(externalsDiffer([...new Set(paseo)]), [], "CLIENT_EXTERNALS (scripts/build-client.mjs) must equal Paseo's client list; a name only a newer Paseo has goes in NEWER_PASEO_EXTERNALS");
});

test("an older and a newer Paseo both match; an unknown name, and one the host lacks, still fail", () => {
  const older: string[] = [...CLIENT_EXTERNALS], newer = [...older, ...NEWER_PASEO_EXTERNALS];
  assert.deepEqual(externalsDiffer(older), []);
  assert.deepEqual(externalsDiffer(newer), []);
  assert.deepEqual(externalsDiffer([...newer, "@getpaseo/plugin/brand-new"]), ["Paseo also supplies @getpaseo/plugin/brand-new"]);
  assert.deepEqual(externalsDiffer(newer.filter(x => x !== "react")), ["Paseo doesn't supply react"]);
  assert.deepEqual(NEWER_PASEO_EXTERNALS.filter((x: string) => CLIENT_EXTERNALS.includes(x)), [], "a name is on one list");
});

test("a client that imports a name only a newer Paseo has fails: the import stays in the entry, where the check above finds it", async () => {
  for (const name of NEWER_PASEO_EXTERNALS as string[]) {
    const text: string = await buildClientEntry({ stdin: { contents: `import * as newer from ${JSON.stringify(name)};\nconsole.log(newer);\n`, resolveDir: fileURLToPath(new URL("..", import.meta.url)), loader: "ts" } });
    assert.deepEqual(importsOf(text).filter(s => !CLIENT_EXTERNALS.includes(s)), [name]);
  }
});
