// Invariant 1130, settings-help-text-ships-once: Settings search's index names where each hint lives (`hintRef`) and
// never holds its words, so a settings help text is in the compiled client once. 2026-12-21: measuring #1129 found 86
// help texts (about 11 KB) in the client twice, once where the screen shows it and once in the generated index.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript-5";
import { buildSettingsIndex, renderSettingsHints, HINTS_OUT, OUT } from "../scripts/settings-index.mjs";
import { compiledClient } from "../scripts/client-size.mjs";
import { SETTINGS_INDEX } from "../shared/settings-index.mjs";
import { SETTINGS_HINTS } from "../shared/settings-hints.mjs";
import { ASK_ITEMS_SYSTEM, ASK_PLAN_SYSTEM } from "../shared/ask";
import { english, englishText, type TextResource } from "../shared/i18n";
import { hintText, settingsIndex } from "../client/settings-hints";

const root = fileURLToPath(new URL("..", import.meta.url));
const built = buildSettingsIndex();
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
/** A string as it sits in source or a bundle: JSON-escaped, without its quotes. */
const escaped = (s: string) => JSON.stringify(s).slice(1, -1);
const count = (hay: string, needle: string) => hay.split(needle).length - 1;
/** Every English text in shared/text/, flattened. */
const texts = (node: TextResource = englishText() as TextResource): string[] => Object.values(node).flatMap(v => typeof v === "string" ? [v] : texts(v));
/** How many of a bundle's string literals hold `text`, counted on their values: esbuild spells a value with quotes in it in other ways. */
const copies = (code: string, text: string) => literals(code).reduce((n, value) => n + count(value, text), 0);
const parsed = new Map<string, string[]>();
/** A bundle's string and template literals, decoded (a template's parts one by one). */
function literals(code: string): string[] {
  let out = parsed.get(code);
  if (out) return out;
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("client.js", code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS));
  parsed.set(code, out = found);
  return out;
}

test("every settings hint lives in the text layer or a registry, never a literal in a screen", () => {
  assert.deepEqual(built.loose.map(l => `${l.at} ${l.id}`), [],
    "a settings hint written in a screen or a constant: move its words to shared/text/settings.ts and read it with tr(\"settings.…\")");
  for (const e of built.entries) if (e.hint) assert.ok(e.hintRef && !("loose" in e.hintRef), `${e.id} names where its hint lives`);
});

test("the client's index holds no hint's words; the agents' English copy is a fresh build", () => {
  assert.equal(read(HINTS_OUT), renderSettingsHints(built), "run node scripts/settings-index.mjs");
  const index = read(OUT);
  for (const e of SETTINGS_INDEX) assert.ok(!("hint" in e), `${e.id}: the index carries hintRef, not hint`);
  for (const [id, hint] of Object.entries(SETTINGS_HINTS)) assert.ok(!index.includes(escaped(hint)), `${id}'s hint is not in ${OUT}`);
  // A hint's placeholders too: a translated value (a paragraph in a hint's {{info}}) is a reference, not its English.
  const layer = new Set(texts());
  const held = SETTINGS_INDEX.flatMap(e => e.hintRef && "t" in e.hintRef ? Object.entries(e.hintRef.vars ?? {}).filter(([, v]) => typeof v === "string" && layer.has(v)).map(([name]) => `${e.id} {{${name}}}`) : []);
  assert.deepEqual(held, [], `a hint's translated placeholder carried as English in ${OUT}`);
});

test("copies are counted on a literal's value, however the compiler spells it", () => {
  const text = "Say \u201chi\u201d and \"bye\" before 9.";
  assert.equal(copies(`a=${JSON.stringify(text)};b='${text}';c="Say \\u201chi\\u201d and \\"bye\\" before 9."`, text), 3);
  assert.equal(copies(`a=\`<p>${text}</p>\`;b=x+"Say"`, text), 1);
});

test("the client reads every hint to the same English agents get", () => {
  const index = settingsIndex(english);
  assert.equal(index.length, SETTINGS_INDEX.length);
  for (const e of index) assert.equal(e.hint, SETTINGS_HINTS[e.id] ?? null, `${e.id}: the screen's words`);
  assert.equal(settingsIndex(english), index, "one array per translator, so search's prepared tokens are kept");
  for (const e of SETTINGS_INDEX) if (e.hintRef) assert.ok(hintText(e.hintRef, english), `${e.id}'s hintRef reads`);
});

test("a settings hint's words are in one source file", () => {
  const files = ["index.client.tsx", ...["client", "shared"].flatMap(dir => readdirSync(new URL(`../${dir}`, import.meta.url), { recursive: true }).map(f => `${dir}/${f}`))]
    .filter(f => /\.(tsx?|mjs)$/.test(f) && !/\.d\.mts$/.test(f) && f !== OUT && f !== HINTS_OUT);
  const sources = files.map(f => [f, read(f)] as const);
  for (const [id, hint] of Object.entries(SETTINGS_HINTS)) {
    if (hint.length < 40) continue;
    const at = sources.filter(([, text]) => text.includes(hint) || text.includes(escaped(hint))).map(([f]) => f);
    assert.ok(at.length <= 1, `${id}'s hint is written in ${at.join(" and ")}: keep it in one (shared/text/settings.ts) and read it from there`);
  }
});

test("the compiled client carries each settings hint once", { timeout: 240_000 }, async () => {
  const client = await compiledClient(root);
  assert.ok(!client.includes("SETTINGS_HINTS"), "the client never imports shared/settings-hints.mjs (agents' copy)");
  const twice = Object.entries(SETTINGS_HINTS).filter(([, hint]) => hint.length >= 40 && copies(client, hint) > 1);
  assert.deepEqual(twice.map(([id]) => id), [], "help text the compiled client ships twice");
  // The fix's own proof: a hint written in a screen alone is found, so the check above can fail.
  assert.equal(copies(client, english("settings.hints.connections")), 1);
});

test("a prompt only the worker sends isn't in the compiled client", async () => {
  const code = await compiledClient(root);
  for (const prompt of [ASK_PLAN_SYSTEM, ASK_ITEMS_SYSTEM]) assert.ok(!code.includes(prompt.slice(0, 40)), prompt.slice(0, 40));
});
