import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
// @ts-expect-error plain JS build helper
import { inlineShared } from "../scripts/inline.mjs";
import { tempDir } from "./support/store-temp-dir";

/**
 * scripts/build.mjs copies these sources into the TypeScript modules the plugin ships. A source edited without a
 * rebuild would ship stale code, and a generated file written as one long string conflicts on every pair of PRs that
 * touch its source. Keep this list in step with GENERATED in scripts/build.mjs.
 */
const GENERATED: Array<[source: string, generated: string, name: string]> = [
  ["server/mcp.mjs", "server/mcp-source.ts", "mcpSource"],
  ["server/agent-hook.mjs", "server/hook-source.ts", "hookSource"],
  ["server/pr-guard.sh", "server/pr-guard-source.ts", "guardSource"],
  ["server/pr-guard-hook.mjs", "server/pr-guard-hook-source.ts", "guardHookSource"],
  ["server/overseer-prompt.md", "server/overseer-prompt-source.ts", "overseerPrompt"],
  ["server/wait-runner.sh", "server/wait-runner-source.ts", "runnerSource"],
  ["server/update-watchdog.mjs", "server/update-watchdog-source.ts", "watchdogSource"],
];

test("the generated files are never committed, so a source's conflict never doubles in its copy", () => {
  // 2026-12-15: 5 of the day's 31 merged PRs touched server/*-source.ts, each a second copy of a source change.
  const tracked = execFileSync("git", ["ls-files", "--", "server/*-source.ts"], { encoding: "utf8" }).trim();
  assert.equal(tracked, "", "git rm --cached them: scripts/build.mjs makes them at install and test time");
  for (const [, generated] of GENERATED) assert.doesNotThrow(() => execFileSync("git", ["check-ignore", "-q", generated]), `${generated} is in .gitignore`);
});

test("every server/*-source.ts is a known generated file", async () => {
  const found = (await readdir("server")).filter(f => f.endsWith("-source.ts")).map(f => `server/${f}`).sort();
  assert.deepEqual(found, GENERATED.map(([, generated]) => generated).sort());
});

for (const [source, generated, name] of GENERATED) {
  test(`${generated} equals ${source} (run node scripts/build.mjs)`, async () => {
    const mod = await import(`../${generated}`);
    assert.equal(mod[name], inlineShared(resolve(source)));
  });

  test(`${generated} has one line per source line, so it merges like ${source}`, async () => {
    const sourceLines = inlineShared(resolve(source)).split("\n").length;
    const generatedLines = (await readFile(generated, "utf8")).split("\n").length;
    assert.ok(generatedLines >= sourceLines, `${generated} has ${generatedLines} lines for ${sourceLines} source lines`);
  });
}

/**
 * The generated modules load (`generated-modules-load`, invariant 283's 2026-12-06 bridge break): each shipped .mjs, with
 * its shared modules inlined, parses as a module. A duplicate export from inlining (settings-search.mjs re-exporting
 * layout-swap.mjs's `layoutHint`) made the stdio bridge throw a SyntaxError before it ran a line; only the daemon-client
 * tests deep in the full suite saw it. scripts/build.mjs runs the same check.
 */
const parses = (dir: string, text: string) => {
  const file = join(dir, "module.mjs");
  writeFileSync(file, text);
  try { execFileSync(process.execPath, ["--check", file], { stdio: "pipe" }); return null; }
  catch (error) { return String((error as { stderr?: unknown }).stderr ?? error); }
};
for (const [source, generated, name] of GENERATED.filter(([source]) => source.endsWith(".mjs"))) {
  test(`${generated} parses as a module (the shipped ${source} can start)`, async t => {
    const mod = await import(`../${generated}`);
    assert.equal(parses(await tempDir(t, "follow-up-gen-"), mod[name]), null);
  });
}

test("inlining drops a re-export of a name an inlined module already exported", async t => {
  const root = await tempDir(t, "follow-up-inline-");
  mkdirSync(join(root, "shared")); mkdirSync(join(root, "server"));
  writeFileSync(join(root, "shared", "hint.mjs"), "export function hint() { return 1; }\n");
  writeFileSync(join(root, "shared", "search.mjs"), 'import { hint } from "./hint.mjs";\nexport function search() { return hint(); }\nexport { hint, search as find };\n');
  writeFileSync(join(root, "server", "bridge.mjs"), 'import { search } from "../shared/search.mjs";\nconsole.log(search());\n');
  const text = inlineShared(join(root, "server", "bridge.mjs"), root);
  assert.equal(parses(root, text), null, text);
  assert.match(text, /^export \{ search as find \};$/m, "a new name in the list stays");
});
