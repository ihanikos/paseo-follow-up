// one-rail-for-every-row (invariant 1647): a settings page looks the same whether Paseo draws it alone or inside a host's card.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { offRail } from "../scripts/settings-rail.mjs";

const read = (name: string) => readFileSync(new URL(`../client/${name}`, import.meta.url), "utf8");

test("a settings page takes its group names from settings-rows, never Paseo's section, whose distances change inside a host's card", () => {
  const files = readdirSync(new URL("../client/", import.meta.url)).filter(f => f.endsWith(".tsx"));
  const fromPaseo = files.filter(f => [...read(f).matchAll(/import \{([^}]*)\} from "@getpaseo\/plugin\/client\/ui"/g)].some(m => /\bSettings(Section|Group)\b/.test(m[1]!)));
  assert.deepEqual(fromPaseo, []);
  assert.ok(files.filter(f => /<SettingsSection /.test(read(f))).length >= 5, "the pages were found");
});

test("the card of rows is Paseo's own, which drops its frame inside another card and keeps Paseo's rows on the rail", () => {
  const rows = read("settings-rows.tsx"), card = rows.slice(rows.indexOf("export function RowsCard"), rows.indexOf("As Paseo's own setting rows"));
  assert.match(card, /return <SettingsCard testID=\{testID\}>/);
  assert.doesNotMatch(card, /raised\(|borderWidth|borderRadius/, "no frame of its own around Paseo's");
});

test("the measure names a row off the rail: at the card's edge, or its control past the other one", () => {
  const row = (words: string, inset: number, end = 16, under = false) => ({ words, inset, end, under });
  const rail = { own: 16, under: 56 };
  assert.deepEqual(offRail([{ left: 40, rows: [row("Updates", 16), row("Beta versions", 56, 16, true), row("Half a pixel", 17)] }], rail), []);
  assert.deepEqual(offRail([{ left: 40, rows: [row("Ours", 16), row("Paseo's", 0, 0), row("Its switch", 16, 0)] }], rail).map((r: { words: string }) => r.words), ["Paseo's", "Its switch"]);
  // Each on the other's rail.
  assert.deepEqual(offRail([{ left: 40, rows: [row("Ours", 56), row("An option", 16, 16, true)] }], rail).map((r: { words: string }) => r.words), ["Ours", "An option"]);
});
