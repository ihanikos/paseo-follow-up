import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homeWriteProblems } from "./support/home-write-guard";

/**
 * tests-write-only-in-their-own-home. 2026-12-31: a test wrote its sample settings to join(homedir(), ".claude"). Run
 * directly, without the suite's preload, it replaced the developer's Claude and Codex settings. The sources below are
 * only read, never run.
 */
const lines = (source: string) => homeWriteProblems("sample.test.ts", source).map(p => Number(/:(\d+):/.exec(p)![1]));

const UNSAFE: Record<string, string> = {
  "homedir() joined in place": `await writeFile(join(homedir(), ".claude", "settings.json"), "{}");`,
  "os.homedir() and fs.": `fs.mkdirSync(path.join(os.homedir(), ".codex"), { recursive: true });`,
  "a renamed import": `import { homedir as h } from "node:os"; import { writeFileSync as put } from "node:fs"; put(join(h(), "x"), "");`,
  "a renamed dynamic import": `const { writeFile: put } = await import("node:fs/promises"); await put(join(homedir(), "x"), "");`,
  "userInfo().homedir": `rmSync(join(userInfo().homedir, ".claude"), { recursive: true });`,
  "a variable of a variable": `const home = homedir(), claude = join(home, ".claude"); const file = resolve(claude, "settings.json"); appendFileSync(file, "");`,
  "a variable set later": `let dir: string; dir = process.env.HOME!; await rm(dir);`,
  "a function that returns it": `const codex = () => join(homedir(), ".codex"); function config() { return join(codex(), "config.toml"); } unlinkSync(config());`,
  "a template and a +": "await mkdir(`${process.env.HOME}/.claude`); await mkdir(process.env.HOME + \"/.codex\");",
  "a fallback": `const dir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"); await unlink(join(dir, "x"));`,
  "process.env destructured or aliased": `const { CODEX_HOME: codex } = process.env; await mkdir(codex!); const env = process.env; await mkdir(env["USERPROFILE"]!);`,
  "process.env imported": `import { env } from "node:process"; mkdirSync(join(env.HOME!, ".claude"));`,
  "a loop over paths": `for (const dir of [join(homedir(), ".claude"), join(homedir(), ".codex")]) mkdirSync(dir);`,
  "moved or linked onto it": `await rename(join(dir, "a"), join(homedir(), "a")); copyFileSync("a", join(homedir(), "a")); symlinkSync(dir, join(homedir(), "a"));`,
  "moved away from it": `renameSync(join(homedir(), ".claude"), dir);`,
  "opened for writing": `openSync(join(homedir(), "x"), "w"); createWriteStream(join(homedir(), "x"));`,
  "another test's home": `test("a", () => { process.env.HOME = dir; }); test("b", () => { mkdirSync(join(homedir(), "x")); });`,
  "only HOME set, as homedir() reads USERPROFILE on Windows": `process.env.HOME = dir; mkdirSync(join(homedir(), "x"));`,
  "its home given back in a finally": `const saved = process.env.HOME; Object.assign(process.env, { HOME: dir, USERPROFILE: dir }); try { run(); } finally { process.env.HOME = saved; } mkdirSync(join(homedir(), "x"));`,
  "its home given back in an if": `const saved = process.env.HOME; Object.assign(process.env, { HOME: dir, USERPROFILE: dir }); if (done) { process.env.HOME = saved; } mkdirSync(join(homedir(), "x"));`,
  "a home set only sometimes": `if (ci) process.env.CODEX_HOME = dir; process.env.CODEX_HOME ??= dir; mkdirSync(process.env.CODEX_HOME!);`,
  "set in a switch": `let d = dir; switch (k) { case "a": d = homedir(); break; default: d = dir; } mkdirSync(d); switch (k) { case "a": process.env.CODEX_HOME = dir; } mkdirSync(process.env.CODEX_HOME!);`,
  "set in a hook": `let dir: string; before(() => { dir = homedir(); }); test("a", () => { mkdirSync(dir); });`,
  "set twice in one line": `let b: string; const a = b = homedir(); mkdirSync(a);`,
  "its home given back": `const saved = process.env.HOME; Object.assign(process.env, { HOME: dir, USERPROFILE: dir }); process.env.HOME = saved; mkdirSync(join(homedir(), "x"));`,
  "a home set after an &&": `ci && (process.env.CODEX_HOME = dir); mkdirSync(process.env.CODEX_HOME!);`,
  "a home set after an || or a ??": `ci || Object.assign(process.env, { CODEX_HOME: dir }); ci ?? (process.env.CODEX_HOME = dir); mkdirSync(process.env.CODEX_HOME!);`,
  "a home set in a ternary": `ci ? (process.env.CODEX_HOME = dir) : 0; mkdirSync(process.env.CODEX_HOME!);`,
  "a home set in the other branch": `if (ci) process.env.CODEX_HOME = dir; else mkdirSync(process.env.CODEX_HOME!);`,
  "a home set in a ternary's other branch": `ci ? (process.env.CODEX_HOME = dir) : mkdirSync(process.env.CODEX_HOME!);`,
  "a variable set after an &&": `let d = homedir(); ci && (d = dir); mkdirSync(d);`,
  "its home given back before a function that reads it is called": `const saved = process.env.CODEX_HOME; process.env.CODEX_HOME = dir; const config = () => process.env.CODEX_HOME; process.env.CODEX_HOME = saved; mkdirSync(config()!);`,
  "its home given back before a function of a function is called": `const saved = process.env.CODEX_HOME; process.env.CODEX_HOME = dir; function config() { const d = process.env.CODEX_HOME; return d; } const file = () => join(config()!, "x"); process.env.CODEX_HOME = saved; writeFileSync(file(), "");`,
  "its home given back in the function before it calls another": `process.env.CODEX_HOME = dir; const config = () => process.env.CODEX_HOME; const old = () => { delete process.env.CODEX_HOME; return config(); }; mkdirSync(old()!);`,
  "a function that writes, called before and after its home is given back": `const saved = process.env.CODEX_HOME; process.env.CODEX_HOME = dir; const make = () => mkdirSync(process.env.CODEX_HOME!); make(); process.env.CODEX_HOME = saved; make();`,
  "a function that calls itself": `const saved = process.env.CODEX_HOME; process.env.CODEX_HOME = dir; const up = (n: number): string => n ? up(n - 1) : process.env.CODEX_HOME!; process.env.CODEX_HOME = saved; mkdirSync(up(2));`,
  "a home set after an ||=, a ?. or the like": `let v: string | undefined; v ||= (process.env.CODEX_HOME = dir); v &&= (process.env.CODEX_HOME = dir); v ??= (process.env.CODEX_HOME = dir); log?.(process.env.CODEX_HOME = dir); mkdirSync(process.env.CODEX_HOME!);`,
  "a function that calls itself, run by a test": `function walk(n = 0) { mkdirSync(process.env.CODEX_HOME!); if (n) walk(n - 1); } test("a", walk);`,
  "functions that call each other, run by a test": `function a() { mkdirSync(process.env.CODEX_HOME!); b(); } function b() { a(); } test("x", a);`,
  "a function that only another file calls": `export function walk(n = 0) { mkdirSync(process.env.CODEX_HOME!); if (n) walk(n - 1); }`,
  "a function called here, and by another file": `export const make = () => { mkdirSync(process.env.CODEX_HOME!); }; process.env.CODEX_HOME = dir; make();`,
  "a function called, then handed on after its home is given back": `const saved = process.env.CODEX_HOME; const w = () => { mkdirSync(process.env.CODEX_HOME!); }; process.env.CODEX_HOME = dir; w(); process.env.CODEX_HOME = saved; test("a", w);`,
  "a function called, then called by another name": `const saved = process.env.CODEX_HOME; const w = () => { mkdirSync(process.env.CODEX_HOME!); }; process.env.CODEX_HOME = dir; w(); process.env.CODEX_HOME = saved; const g = w; g();`,
  "a function that gives its home back and calls itself": `const saved = process.env.CODEX_HOME; process.env.CODEX_HOME = dir; const f = (n: number) => { mkdirSync(process.env.CODEX_HOME!); process.env.CODEX_HOME = saved; if (n) f(n - 1); }; f(1);`,
  ...Object.fromEntries(["HOME", "USERPROFILE", "PASEO_HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR", "CODEX_HOME", "GH_CONFIG_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]
    .map(key => [`process.env.${key}`, `writeFileSync(join(process.env.${key}!, "x"), "");`])),
};
const SAFE: Record<string, string> = {
  "reads": `readFileSync(join(homedir(), ".claude", "settings.json")); existsSync(process.env.HOME!); openSync(join(homedir(), "x"), "r"); await open(join(homedir(), "x")); copyFileSync(join(homedir(), "a"), join(dir, "a"));`,
  "a temp dir": `const home = await tempDir(t, "home-"); await mkdir(join(home, ".claude")); writeFileSync(join(home, ".claude", "settings.json"), homedir());`,
  "a temp dir made in the home dir": `const dir = fileTempDir(".sock-", homedir()); writeFileSync(join(dir, "x"), "");`,
  "the home's path below a temp dir": "await mkdir(join(dir, homedir())); await mkdir(`${dir}${homedir()}`);",
  "a home the test set first": `process.env.HOME = process.env.USERPROFILE = dir; process.env.CODEX_HOME = join(dir, ".codex"); await mkdir(join(homedir(), ".claude")); await mkdir(process.env.CODEX_HOME);`,
  "a home set with Object.assign": `Object.assign(process.env, { HOME: dir, USERPROFILE: dir, PASEO_HOME: join(dir, ".paseo") }); await mkdir(process.env.PASEO_HOME!); await mkdir(homedir());`,
  "a home given back after the test": `test("a", async t => { const saved = process.env.CODEX_HOME; process.env.CODEX_HOME = dir; t.after(() => { process.env.CODEX_HOME = saved; }); mkdirSync(process.env.CODEX_HOME); });`,
  "a variable set to the home dir after the write, or from it before": `let dir = fileTempDir("x-"); await mkdir(join(dir, "a")); dir = homedir(); dir = fileTempDir("y-"); await mkdir(dir);`,
  "a function that returns a temp dir, with one in it that returns the home dir": `function own() { const live = () => { return join(homedir(), "x"); }; readFileSync(live()); return dir; } mkdirSync(own());`,
  "a home set and used after the same &&, or set in the condition": `ci && (process.env.CODEX_HOME = dir, mkdirSync(process.env.CODEX_HOME)); (process.env.CODEX_HOME = dir) && ready(); mkdirSync(process.env.CODEX_HOME); if (process.env.CODEX_HOME = dir) ready(); mkdirSync(process.env.CODEX_HOME);`,
  "a function that reads a home set before it is called": `const config = () => process.env.CODEX_HOME; process.env.CODEX_HOME = dir; mkdirSync(config()); test("a", () => { mkdirSync(config()); });`,
  "a function that sets the home it returns": `const config = () => { process.env.CODEX_HOME = dir; return process.env.CODEX_HOME; }; mkdirSync(config());`,
  "a function set later, named like a property": `let config: () => string; config = () => process.env.CODEX_HOME!; log({ config: 1 }.config); process.env.CODEX_HOME = dir; mkdirSync(config()); t.after(config);`,
  "a function called before its home is given back": `const saved = process.env.CODEX_HOME; process.env.CODEX_HOME = dir; const config = () => process.env.CODEX_HOME; try { mkdirSync(config()); } finally { process.env.CODEX_HOME = saved; }`,
  "a child's environment": `const env = { ...process.env, HOME: dir }; await mkdir(join(env.HOME, "x"));`,
  "the same name in another scope": `{ const home = homedir(); readFileSync(home); } { const home = tempDirSync(); mkdirSync(home); } const f = (home: string) => mkdirSync(home);`,
  "a database opened there, not a file": `Database.open(join(process.env.PASEO_HOME!, "db"), { readonly: true });`,
  "a mention": `const text = 'writeFileSync(join(homedir(), "x"))'; // rmSync(homedir())`,
};

test("tests-write-only-in-their-own-home: the test that replaced the developer's settings is found, each write of it", () => {
  // As it was in background-ai-with-room.test.ts.
  assert.deepEqual(lines([
    `import { homedir } from "node:os";`,
    `await mkdir(join(homedir(), ".claude"), { recursive: true }); await mkdir(join(homedir(), ".codex"), { recursive: true });`,
    `await writeFile(join(homedir(), ".claude", "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: "http://models.example.com" } }));`,
    `await writeFile(join(homedir(), ".codex", "config.toml"), "model_provider = \\"acme\\"\\n");`,
  ].join("\n")), [2, 2, 3, 4]);
});
for (const [what, source] of Object.entries(UNSAFE)) test(`tests-write-only-in-their-own-home: found: ${what}`, () => assert.notDeepEqual(lines(source), []));
for (const [what, source] of Object.entries(SAFE)) test(`tests-write-only-in-their-own-home: allowed: ${what}`, () => assert.deepEqual(lines(source), []));

test("tests-write-only-in-their-own-home: variables and functions that use each other, over and over, are read at once", { timeout: 10_000 }, () => {
  const steps = "a = join(b, a); b = join(a, b); ".repeat(40);
  assert.deepEqual(lines(`let a = dir, b = dir; ${steps} mkdirSync(a);`), []);
  assert.deepEqual(lines(`let a = dir, b = dir; ${steps} b = homedir(); ${steps} mkdirSync(a);`), [1]);
  const calls = Array.from({ length: 30 }, (_, i) => `const f${i + 1} = () => join(f${i}(), f${i}());`).join(" ");
  assert.deepEqual(lines(`const f0 = () => process.env.CODEX_HOME!; ${calls} process.env.CODEX_HOME = dir; mkdirSync(f30());`), []);
  assert.deepEqual(lines(`const f0 = () => process.env.CODEX_HOME!; ${calls} mkdirSync(f30());`), [1]);
});

test("tests-write-only-in-their-own-home: no file under tests/ writes to a home or config dir it didn't make", () => {
  const files = (readdirSync("tests", { recursive: true }) as string[]).filter(f => /\.[cm]?[jt]sx?$/.test(f) && !f.includes("node_modules"));
  assert.ok(files.length > 1000, `${files.length} files read`);
  assert.deepEqual(files.flatMap(f => homeWriteProblems(join("tests", f), readFileSync(join("tests", f), "utf8"))), []);
});
