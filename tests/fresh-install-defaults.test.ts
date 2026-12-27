// fresh-installs-start-ranker-off: AI priority (the ranker) starts off on a fresh install and keeps its value on an
// upgrade. Unset is the install's default; a value the developer or an agent saved always wins. Settings → Agents shows it
// with its switch and cost; setup leaves it out (invariant 435). Fixtures are fictional.
import { featureOn } from "../shared/features.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { displayPreferences, rankerEnabled } from "../shared/display";
import { english } from "../shared/i18n";

const src = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("a fresh install starts with AI priority off; an upgrade keeps it on; a saved value always wins", () => {
  const unset = displayPreferences.schema.parse({});
  assert.equal(unset.enable_ranker, undefined, "no default written into the document, so upgrades read their own");
  assert.equal(rankerEnabled(unset, "fresh"), false, "fresh install: off");
  assert.equal(rankerEnabled(unset, "existing"), true, "upgrade: on, as before");
  assert.equal(rankerEnabled(unset, null), true, "unknown install counts as an upgrade (invariant 7)");
  assert.equal(rankerEnabled(displayPreferences.schema.parse({ enable_ranker: true }), "fresh"), true, "turned on in setup or Settings");
  assert.equal(rankerEnabled(displayPreferences.schema.parse({ enable_ranker: false }), "existing"), false);
});

test("every reader goes through rankerEnabled with the install kind: the ranker, the provider checks, Settings and setup, agents", async () => {
  const server = await src("index.server.ts");
  // The ranker asks its switch through the feature registry (invariant 242), which reads unset as rankerEnabled does.
  assert.match(server, /const rankerOn = \(\) => gate\("ranker:run"\);/);
  for (const install of ["fresh", "existing", null] as const) for (const v of [{}, { enable_ranker: true }, { enable_ranker: false }]) assert.equal(featureOn("ranker", v, install), rankerEnabled(v, install), `${install} ${JSON.stringify(v)}`);
  assert.match(server, /if \(rankerEnabled\(on, await onboarding\.init\(\)\.then\(f => f\.install, \(\) => null\)\)\) add\(roles\.ranker\.provider, "AI priority"\);/);
  assert.match(server, /installKind: \(\) => onboarding\.init\(\)\.then\(f => f\.install, \(\) => null\)/, "display_settings reports the effective value");
  assert.doesNotMatch(server, /enable_ranker !== false/, "no reader treats unset as on");
  assert.match(await src("client/job-rows.tsx"), /const install = useOnboarding\(\)\.data\?\.install \?\? null;/, "the same read Settings uses");
  assert.match(await src("client/job-rows.tsx"), /field === "ranker" \? rankerEnabled\(display\.values, install\)/);
  assert.match(await src("server/agent-actions.ts"), /enable_ranker: rankerEnabled\(current\.values/);
});

test("Ask agents to state what they need stays on by default, and both surfaces say what it costs since #495", async () => {
  const BRIEF_NUDGE_HINT = english("settings.hints.briefNudge");
  assert.equal(displayPreferences.schema.parse({}).enable_brief_nudge !== false, true, "on unless turned off");
  // Settings gives the whole hint (settings.hints.briefNudge, shared/text/settings.ts); setup one sentence with its cost (BRIEF_NUDGE_SETUP_HINT).
  for (const [f, hint] of [["client/agents-page.tsx", String.raw`tr\("settings\.hints\.briefNudge"\)`], ["client/onboarding.tsx", "BRIEF_NUDGE_SETUP_HINT"]]) {
    const ui = await src(f);
    const label = f === "client/agents-page.tsx" ? String.raw`label=\{tr\("settings\.agents\.askAgentsToSayWhatTheyNeed"\)\}` : 'label="Ask agents what they need from you"';
    assert.match(ui, new RegExp(`${label}[^\\n]*\\n?[^\\n]*hint=\\{${hint}\\}`), `${f}: the one copy`);
    assert.doesNotMatch(ui, /only get the instruction/);
  }
  // Its cost, and that it comes only when the agent skipped it.
  assert.match(BRIEF_NUDGE_HINT, /^One short extra turn when an agent stops without saying\.$/);
});

test("trust bypass starts off on a fresh install and keeps reading on for an upgrade; a saved value always wins (2.9)", async () => {
  const { trustBypassEnabled } = await import("../shared/display");
  const unset = displayPreferences.schema.parse({});
  assert.equal(unset.enable_trust_bypass, undefined, "no default written into the document");
  assert.equal(trustBypassEnabled(unset, "fresh"), false, "fresh install: off, asked in setup");
  assert.equal(trustBypassEnabled(unset, "existing"), true, "upgrade: on, as before");
  assert.equal(trustBypassEnabled(unset, null), true, "unknown install counts as an upgrade (invariant 7)");
  assert.equal(trustBypassEnabled(displayPreferences.schema.parse({ enable_trust_bypass: true }), "fresh"), true);
  assert.equal(trustBypassEnabled(displayPreferences.schema.parse({ enable_trust_bypass: false }), "existing"), false);
  // Every reader asks through it: the worker, Settings and setup, agents.
  assert.match(await src("index.server.ts"), /enabled: async \(\) => trustBypassEnabled\(await inboxSettings\(\), await onboarding\.init\(\)/);
  for (const f of ["client/agents-page.tsx", "client/onboarding.tsx", "server/agent-actions.ts"]) assert.match(await src(f), /trustBypassEnabled\(/, f);
});
