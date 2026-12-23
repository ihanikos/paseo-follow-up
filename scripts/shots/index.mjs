// Screenshot scenes, one file each (AGENTS.md, "Screenshots and the gallery"). scripts/screenshots.mjs loads every
// scripts/shots/<name>.mjs by file name, so two PRs that add scenes never touch the same lines.
//
// A scene file's default export:
//   names     the --only names it answers to (usually one, the file's name)
//   review    true for a review scene (REVIEW_SHOTS); gallery and README shots are named in SHOTS instead
//   traits    shared setup it needs from scripts/screenshots.mjs, read through wants(trait): "pr-stats" (PR stats
//             seeded), "prs-api" (the Pull requests page's fake GitHub API), "fixture-owners", "linear-new-issues",
//             "compass-claude", "fake-cgroup", "seed-audit-billing-email", "reviewer-ravi", "repo-ops",
//             "needs-you-states", "pick-notes-states", "overseer-provider", "claude-labels" (the fixture provider
//             reads Claude · Opus 5.6, for a public picture). A list applies to every name; an object
//             ({ name: [traits] }) gives each name its own
//   paseo     optional: the lowest Paseo CLI minor it needs (16 for a scene that opens Paseo's sidebar view); the
//             preflight refuses an older CLI instead of letting its shots time out
//   states()  optional: the scene's own workspaces, added to the seed when it runs (instead of joining seed()'s list)
//   pulls()   optional: the scene's own PRs for the fake GitHub, by number (`files`: the paths it changes)
//   init(kit) receives the script's helpers and run state before anything runs (keep it in a module `let kit`); it may be async (awaited before the daemon starts)
//   run(ctx)  shoots: ctx is { shoot, seeded, plugin, home, cli, call, billing, out }
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const DIR = fileURLToPath(new URL(".", import.meta.url));

/**
 * Traits that empty the shared seed down to their own few workspaces (`wants(trait)` in scripts/screenshots.mjs runs
 * `specs.splice(0, specs.length, ...)`). In a run with other names they drop those names' workspaces too, and the
 * other scenes then fail on missing rows (2026-12-16: brief-design's trait left prs-gitlab with no GitLab merge
 * requests and restart with an empty Home). tests/scene-fixtures.test.ts keeps this list in step with the script.
 */
export const NARROWS_SEED = ["seed-audit-billing-email"];
/** Names that ride on another set's seed and render only their own shots (`--only dictation-boxes,<set>`). */
export const RIDES_ON_SEED = ["dictation-boxes"];

/**
 * Why a run of `only` can't share one seed, or null. `traitsOf(name)` gives a name's traits (a scene file's or the
 * script's inline ones). A name with a seed-narrowing trait runs on its own;
 * a name in RIDES_ON_SEED doesn't count, since it uses the set's seed as it is.
 */
export function seedConflict(only, traitsOf) {
  only = only.filter(n => !RIDES_ON_SEED.includes(n));
  if (only.length < 2) return null;
  const narrow = only.filter(n => traitsOf(n).some(t => NARROWS_SEED.includes(t)));
  return narrow.length ? `${narrow[0]} narrows the shared seed to its own workspaces; run it on its own, not with ${only.filter(n => n !== narrow[0]).join(", ")}` : null;
}

/** The traits a scene asks for when it runs under `name`. */
export const traitsFor = (scene, name) => Array.isArray(scene.traits) ? scene.traits : scene.traits?.[name] ?? [];

export async function loadScenes(dir = DIR) {
  const scenes = [];
  const seen = new Map();
  for (const file of readdirSync(dir).filter(f => f.endsWith(".mjs") && f !== "index.mjs").sort()) {
    const scene = (await import(new URL(file, `file://${dir.endsWith("/") ? dir : dir + "/"}`).href)).default;
    if (!scene || !Array.isArray(scene.names) || !scene.names.length || typeof scene.run !== "function" || typeof scene.init !== "function") throw new Error(`scripts/shots/${file}: export default { names, init, run }`);
    if (scene.names[0] !== file.replace(/\.mjs$/, "")) throw new Error(`scripts/shots/${file}: its first name must be the file's name, "${file.replace(/\.mjs$/, "")}"`);
    for (const name of scene.names) {
      if (seen.has(name)) throw new Error(`scripts/shots/${file}: "${name}" is also ${seen.get(name)}'s`);
      seen.set(name, file);
    }
    if (scene.traits && !Array.isArray(scene.traits)) for (const name of Object.keys(scene.traits)) if (!scene.names.includes(name)) throw new Error(`scripts/shots/${file}: traits names "${name}", which isn't one of its names`);
    scenes.push({ file, traits: [], review: false, ...scene });
  }
  return scenes;
}
