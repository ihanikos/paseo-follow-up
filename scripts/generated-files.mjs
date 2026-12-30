// Every file a build step writes into the checkout (invariant 1073). None is committed: each is in .gitignore and
// built where it's needed, by its own trigger (below). A committed generated file is one line (or a block) that every PR
// touching its source rewrites, so two such PRs conflict on it even when their sources merge cleanly: on 2026-12-18 each
// merge to main left 3 to 5 open PRs conflicting, most on shared/list-fingerprint.ts's one hash line alone.
// tests/generated-files.test.ts checks this list against the build scripts, .gitignore and the tracked tree.

/**
 * Built by scripts/build.mjs from their sources (server/*.mjs, package.json's version, the worker's runtime dependencies, the list schemas, the settings screens, invariants/):
 * on npm install's prepare, npm run typecheck and npm pack's prepack; every test run (tests/hermetic-env.mjs) rebuilds
 * the modules among them when one is missing or stale.
 */
export const BUILT_FILES = [
  "server/mcp-source.ts",
  "server/hook-source.ts",
  "server/pr-guard-source.ts",
  "server/pr-guard-hook-source.ts",
  "server/overseer-prompt-source.ts",
  "server/wait-runner-source.ts",
  "server/update-watchdog-source.ts",
  "server/vendored/opus-decoder.cjs",
  "shared/list-fingerprint.ts",
  "shared/own-version.ts",
  "shared/settings-index.mjs",
  "shared/settings-hints.mjs",
  "invariants/INDEX.md",
];

/**
 * Written by other steps: the packed client and server entries and the runtime lockfile (prepack only; postpack removes
 * them, scripts/build-client.mjs, scripts/build-server.mjs and scripts/shrinkwrap.mjs) and the translators' export (npm run i18n:export only).
 */
export const OTHER_GENERATED_FILES = ["index.client.ts", "index.server.tsx", "index.server.source.ts", "npm-shrinkwrap.json", "locales/en.json", "locales/en.context.json"];

export const GENERATED_FILES = [...BUILT_FILES, ...OTHER_GENERATED_FILES];
