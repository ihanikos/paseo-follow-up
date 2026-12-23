import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inlineShared } from "./inline.mjs";
import { writeFileAtomicSync } from "./atomic-write.mjs";
// Each pair copies a source file into a TypeScript module the plugin ships as a string. The string is written one
// JSON line per source line, so git merges the generated file line by line exactly like its source: two PRs that
// touch different parts of agent-hook.mjs no longer collide in hook-source.ts. tests/generated-sources.test.ts keeps
// every generated file equal to its source.
const GENERATED = [
  ["server/mcp.mjs", "server/mcp-source.ts", "mcpSource"],
  ["server/agent-hook.mjs", "server/hook-source.ts", "hookSource"],
  ["server/overseer-prompt.md", "server/overseer-prompt-source.ts", "overseerPrompt"],
  ["server/wait-runner.sh", "server/wait-runner-source.ts", "runnerSource"],
  ["server/update-watchdog.mjs", "server/update-watchdog-source.ts", "watchdogSource"],
];
const at = path => new URL(`../${path}`, import.meta.url);
// Settings search's index first: it is read from the settings screens (scripts/settings-index.mjs, invariant 268), and
// the bridge below inlines it for find_action. It needs the TypeScript 5 parser, a dev dependency, so an install from
// the npm package (which ships the index already built) skips it.
// Neither it nor the fingerprint below is committed (scripts/generated-files.mjs), so a checkout without the dev
// dependencies and without the file can't build: say so instead of leaving an import that fails later.
const needs = (file, what) => { if (!existsSync(fileURLToPath(at(file)))) throw new Error(`scripts/build.mjs: ${file} is built, not committed, and building it needs ${what}: run npm install first.`); };
const settingsIndex = await import("./settings-index.mjs").catch(() => null);
{
  let built = null;
  if (settingsIndex) try { built = settingsIndex.buildSettingsIndex(); } catch (error) { if (error?.code !== "MODULE_NOT_FOUND") throw error; }
  if (built) {
    writeFileAtomicSync(fileURLToPath(at(settingsIndex.OUT)), settingsIndex.renderSettingsIndex(built));
    writeFileAtomicSync(fileURLToPath(at(settingsIndex.HINTS_OUT)), settingsIndex.renderSettingsHints(built));
  } else { needs("shared/settings-index.mjs", "the TypeScript 5 parser (a dev dependency)"); needs("shared/settings-hints.mjs", "the TypeScript 5 parser (a dev dependency)"); }
}
// The list schemas' fingerprint (scripts/list-fingerprint.ts, invariant 908): needs tsx, a dev dependency, so an install
// from the npm package (which ships shared/list-fingerprint.ts already built) skips it.
{
  const tsx = (() => { try { return fileURLToPath(import.meta.resolve("tsx/cli")); } catch { return null; } })();
  const out = fileURLToPath(at("shared/list-fingerprint.ts"));
  // The script imports the list schemas, and shared/list-trust.ts imports this file: on a fresh clone it doesn't exist
  // yet, so a stand-in lets the import resolve (no schema reads the value, so it can't change the hash). The stand-in
  // never stays: the script overwrites it, or it's removed when the script fails. It is placed exclusively and whole (a
  // temp file hard-linked in, which fails if the file appeared meanwhile, e.g. a parallel build wrote the real one), and
  // removed only while it is still the stand-in, so a concurrent build's real fingerprint is never clobbered or deleted.
  const STAND_IN = `// Stand-in while scripts/list-fingerprint.ts runs (scripts/build.mjs).\nexport const LIST_FINGERPRINT = "unbuilt";\n`;
  let standIn = false;
  if (tsx && !existsSync(out)) {
    const temp = `${out}.${process.pid}.stand-in`;
    writeFileSync(temp, STAND_IN);
    try { linkSync(temp, out); standIn = true; } catch (error) { if (error?.code !== "EEXIST") throw error; } finally { rmSync(temp, { force: true }); }
  }
  const dropStandIn = () => { try { if (readFileSync(out, "utf8") === STAND_IN) rmSync(out, { force: true }); } catch { /* already gone */ } };
  if (tsx) try { execFileSync(process.execPath, [tsx, fileURLToPath(at("scripts/list-fingerprint.ts")), "--write"], { stdio: "pipe" }); }
  catch (error) { if (standIn) dropStandIn(); throw new Error(`scripts/build.mjs: scripts/list-fingerprint.ts failed:\n${String(error.stderr ?? error.message)}`); }
  else needs("shared/list-fingerprint.ts", "tsx (a dev dependency)");
}
// The runtime dependencies the worker bundles, as pure ASCII (scripts/vendor-ascii.mjs, invariant 1024): needs esbuild, a
// dev dependency, so an install from the npm package (which ships server/vendored/ already built) skips it.
{
  let esbuild = true; try { import.meta.resolve("esbuild"); } catch { esbuild = false; }
  const vendor = await import("./vendor-ascii.mjs").catch(() => null);
  if (vendor && esbuild) await vendor.vendorAscii(); else needs("server/vendored/opus-decoder.cjs", "esbuild (a dev dependency)");
}
// The invariants' index (scripts/invariants.mjs): generated, not committed, so a new clone or worktree gets it at install.
// The npm package ships no invariants/, and the script skips a missing folder.
await import("./invariants.mjs").then(m => m.writeIndex()).catch(() => null);
const scratch = mkdtempSync(join(tmpdir(), "follow-up-build-"));
try {
for (const [source, generated, name] of GENERATED) {
  // The source, with the shared text modules it imports inlined (scripts/inline.mjs), one JSON line per line.
  const text = inlineShared(fileURLToPath(at(source)));
  // A module that won't parse (a duplicate export or name from inlining) would ship an agent hook or a stdio bridge that
  // can't start: fail here, naming it, instead of in the full suite or on a developer's host.
  if (source.endsWith(".mjs")) {
    const file = join(scratch, source.replaceAll("/", "_"));
    writeFileSync(file, text);
    try { execFileSync(process.execPath, ["--check", file], { stdio: "pipe" }); }
    catch (error) { throw new Error(`scripts/build.mjs: ${source} with its shared modules inlined doesn't parse:\n${String(error.stderr ?? error.message)}`); }
  }
  const lines = text.split("\n").map(line => `  ${JSON.stringify(line)},`);
  // Whole or not at all: test files start in parallel, and one may import this while tests/hermetic-env.mjs builds it.
  writeFileAtomicSync(fileURLToPath(at(generated)), `// Generated by scripts/build.mjs from ${source}. Edit the source, then run node scripts/build.mjs.\nexport const ${name}: string = [\n${lines.join("\n")}\n].join("\\n");\n`);
}
} finally { rmSync(scratch, { recursive: true, force: true }); }
