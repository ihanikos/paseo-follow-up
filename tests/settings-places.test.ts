import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { z } from "zod";
import { SETTINGS_INDEX } from "../shared/settings-index.mjs";
import { FEATURE_IDS } from "../shared/features.mjs";
import { displayPreferences } from "../shared/display";
import { VIEW_CHOICE_KEYS } from "../shared/view-choices";
import { triageSettingsSchema } from "../shared/issue-triage";
import { savedRoleSchema } from "../shared/agent-settings";
import { compassSetSchema } from "../shared/morning-brief";
import { actionTools } from "../server/mcp.mjs";
import { RPC_TOOLS } from "../server/agent-parity";
import { ADDRESS, FIELD_PLACE, MOVED, NOT_SETTINGS, REMOVED, ROW_ONLY } from "./support/settings-places";

// Invariant 1388, every-setting-has-one-place: what a person can set in Settings an agent can too, and the other way
// round, or tests/support/settings-places.ts says why not. Both sides are read from the product, never listed by hand.

type Shape = Record<string, unknown>;
/** A schema's fields, through optional, nullable, default and catch. */
function fieldsOf(schema: unknown): string[] {
  let s = schema as { shape?: Shape; def?: { innerType?: unknown }; _def?: { innerType?: unknown } } | undefined;
  while (s && !s.shape && (s.def?.innerType ?? s._def?.innerType)) s = (s.def?.innerType ?? s._def?.innerType) as typeof s;
  assert.ok(s?.shape, "an object's fields");
  return Object.keys(s.shape);
}
// What a tool says it takes, and what the worker accepts from it (server/agent-parity.ts): some fields are only there.
const accepted = new Map(RPC_TOOLS.map(t => [t.name, t.input]));
const tools = new Map(actionTools.map(t => [t[0] as string, [...new Set([...Object.keys(t[3] as Shape), ...(accepted.has(t[0] as string) ? fieldsOf(accepted.get(t[0] as string)) : [])])]]));
const setters = [...tools.keys()].filter(n => /^(set|use|save|turn_on)_|_act(ion)?$/.test(n) || n === "install_recommended" || n === "install_update");

const agentFields = () => [
  ...fieldsOf(displayPreferences.schema).map(f => `display.${f}`),
  ...FEATURE_IDS.map(f => `feature.${f}`),
  ...fieldsOf(triageSettingsSchema).map(f => `issue_triage.${f}`),
  ...fieldsOf(savedRoleSchema).map(f => `role.${f}`),
  ...fieldsOf((compassSetSchema as z.ZodObject).shape.routing).map(f => `routing.${f}`),
  ...setters.filter(n => !NOT_SETTINGS[n]).flatMap(n => tools.get(n)!.filter(f => !ADDRESS.has(f) || `${n}.${f}` in FIELD_PLACE).map(f => `${n}.${f}`)),
];
/** The rows a field's place names. */
const rowsOf = (p: (typeof FIELD_PLACE)[string]) => typeof p === "string" ? [p] : Array.isArray(p) ? p : [];
const ids = new Set(SETTINGS_INDEX.map(e => e.id));

test("every setting an agent can change has its row in Settings, or a reason it has none", () => {
  const fields = agentFields();
  assert.deepEqual(fields.filter(f => !(f in FIELD_PLACE)), [], "a new agent setting: give it a row in Settings and name it in FIELD_PLACE, or say why it has none");
  const known = new Set([...fields, ...VIEW_CHOICE_KEYS.map(k => `view_choices.${k}`)]);
  assert.deepEqual(Object.keys(FIELD_PLACE).filter(f => !known.has(f)), [], "FIELD_PLACE names a field no agent can set any more");
  assert.deepEqual(Object.values(FIELD_PLACE).flatMap(rowsOf).filter(id => !ids.has(id)), [], "a row that isn't in Settings");
  for (const [f, p] of Object.entries(FIELD_PLACE)) if (typeof p === "object" && !Array.isArray(p)) assert.ok(p.none.length > 10, `${f} says why`);
  assert.deepEqual(Object.keys(NOT_SETTINGS).filter(n => !setters.includes(n)), [], "NOT_SETTINGS names a tool that is gone");
});

test("every row in Settings is one an agent can change too, or says why not", () => {
  const placed = new Set(Object.values(FIELD_PLACE).flatMap(rowsOf));
  // A section with rows of its own is a heading; one without is where its settings are.
  const holds = (e: (typeof SETTINGS_INDEX)[number]) => SETTINGS_INDEX.some(o => o !== e && o.category === e.category && o.section === e.label);
  const open = SETTINGS_INDEX.filter(e => !placed.has(e.id) && !(e.id in ROW_ONLY) && !(e.kind === "section" && holds(e)));
  assert.deepEqual(open.map(e => e.id), [], "a new row: name the agent field that sets it in FIELD_PLACE, or say in ROW_ONLY why an agent can't");
  assert.deepEqual(Object.keys(ROW_ONLY).filter(id => !ids.has(id) || placed.has(id)), [], "ROW_ONLY names a row that is gone or that an agent can set");
});

test("nothing Settings had before the redesign is lost: each setting is where it was or where MOVED says, or REMOVED says who dropped it", () => {
  const before = JSON.parse(readFileSync(new URL("./support/settings-before.json", import.meta.url), "utf8")) as string[];
  assert.equal(new Set(before).size, before.length);
  const lost = before.filter(id => !REMOVED[id] && !ids.has(MOVED[id] ?? id));
  assert.deepEqual(lost, [], "a setting that has no place any more");
  assert.deepEqual(Object.keys(MOVED).filter(id => !before.includes(id) || ids.has(id)), [], "MOVED names a setting that never was or never moved");
  assert.deepEqual(Object.keys(REMOVED).filter(id => !before.includes(id) || id in MOVED || ids.has(id)), [], "REMOVED names a setting that never was or is still there");
});
