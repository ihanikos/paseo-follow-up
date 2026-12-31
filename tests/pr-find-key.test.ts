// ⌘F / Ctrl+F on the Pull requests page (invariant 379; 2026-12-22, the developer: "in the PRs list page, make cmd+f also
// search"): it opens the page's search, and never takes the key from a find that isn't the page's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PRS_KEYS, findKey, prsKeysSheet } from "../shared/prs-keys";
import { PASEO_BOUND } from "../shared/search-key";
import { normalizeCombos } from "../shared/paseo-keys";
import type { FindDoc, FindEvent } from "../client/page-find";
import "./support/render";

const { pageFindPress } = await import("../client/page-find");
const { EDITOR_SELECTOR } = await import("../client/search-key");

/** A small DOM: nodes with a parent, enough for contains, closest and visibility. */
class El {
  isContentEditable = false; hidden = false;
  constructor(readonly parentElement: El | null, readonly tagName = "DIV", readonly mark = "") {}
  contains(o: unknown): boolean { for (let n = o as El | null; n; n = n.parentElement) if (n === this) return true; return false; }
  closest(sel: string): El | null { for (let n: El | null = this; n; n = n.parentElement) if (n.mark && sel.includes(n.mark)) return n; return null; }
  checkVisibility(): boolean { for (let n: El | null = this; n; n = n.parentElement) if (n.hidden) return false; return true; }
}
const world = () => {
  const body = new El(null, "BODY"); const root = new El(body);
  const list = new El(root); const row = new El(list); const field = new El(list, "INPUT");
  const pane = new El(root, "DIV", '[data-testid="split-side"]'); const paneButton = new El(pane, "BUTTON"); const paneField = new El(pane, "TEXTAREA");
  const sidebarRow = new El(body, "BUTTON"); const composer = new El(body, "TEXTAREA");
  const editor = new El(new El(body, "DIV", EDITOR_SELECTOR.split(",")[0]!));
  let caret: unknown = null; let overlays: El[] = []; let page = "visible";
  const doc = { body, get visibilityState() { return page; }, getSelection: () => ({ anchorNode: caret }), querySelectorAll: () => overlays, addEventListener() {}, removeEventListener() {} } as unknown as FindDoc;
  const press = (target: unknown, over: Partial<FindEvent> = {}, env = { mac: true, desktop: false }) => {
    let finds = 0; let prevented = false;
    pageFindPress({ key: "f", code: "KeyF", metaKey: env.mac, ctrlKey: !env.mac, altKey: false, shiftKey: false, target, preventDefault: () => { prevented = true; }, stopPropagation() {}, ...over },
      { root: () => root, field: () => field, pane: "split-side", onFind: () => { finds++; } }, doc, env);
    return { finds, prevented };
  };
  return { body, root, row, field, pane, paneButton, paneField, sidebarRow, composer, editor, press,
    caretIn: (n: unknown) => { caret = n; }, open: (...o: El[]) => { overlays = o; }, hidePage: () => { page = "hidden"; } };
};
const TAKEN = { finds: 1, prevented: true }; const LEFT = { finds: 0, prevented: false };

test("⌘F on a Mac, Ctrl+F elsewhere: exact modifiers, on any keyboard layout, never Paseo's", () => {
  const k = (over: object, mac: boolean) => findKey({ key: "f", code: "KeyF", ...over }, mac);
  assert.ok(k({ metaKey: true }, true)); assert.ok(k({ ctrlKey: true }, false));
  assert.ok(!k({ ctrlKey: true }, true), "Ctrl+F on a Mac moves the caret");
  assert.ok(!k({ metaKey: true }, false)); assert.ok(!k({}, true));
  assert.ok(!k({ metaKey: true, shiftKey: true }, true), "⌘⇧F is Paseo's");
  assert.ok(!k({ metaKey: true, altKey: true }, true));
  assert.ok(k({ key: "F", metaKey: true }, true), "Caps Lock");
  assert.ok(k({ key: "כ", metaKey: true }, true), "a Hebrew layout");
  assert.ok(!k({ key: "u", ctrlKey: true }, false), "Dvorak's Ctrl+U stays its own");
  assert.ok(k({ key: "f", code: "KeyY", ctrlKey: true }, false), "Dvorak's F");
  const paseo = new Set(normalizeCombos(PASEO_BOUND));
  for (const c of normalizeCombos(PRS_KEYS.find(x => x.action === "search")!.combos)) assert.ok(!paseo.has(c), `${c} is Paseo's`);
});

test("it opens the search from a row, the page, its own field and the sidebar row that opened the page", () => {
  const w = world();
  for (const [name, at] of [["a row", w.row], ["nothing focused", w.body], ["the search itself", w.field], ["the sidebar's row", w.sidebarRow]] as const)
    assert.deepEqual(w.press(at), TAKEN, name);
  assert.deepEqual(w.press(w.row, {}, { mac: false, desktop: false }), TAKEN, "Ctrl+F");
});

test("it stays with another find: a page behind another tab, a menu or dialog, a field or editor", () => {
  const w = world();
  assert.deepEqual(w.press(w.composer), LEFT, "a composer");
  assert.deepEqual(w.press(w.editor), LEFT, "a code editor");
  assert.deepEqual(w.press(w.paneField), LEFT, "a comment being written in the PR");
  assert.deepEqual(w.press(w.row, { defaultPrevented: true }), LEFT, "taken already (Paseo's chat find)");
  assert.deepEqual(w.press(w.row, { isComposing: true }), LEFT);
  w.open(new El(w.body)); assert.deepEqual(w.press(w.body), LEFT, "a menu or dialog is open"); w.open();
  w.root.hidden = true; assert.deepEqual(w.press(w.body), LEFT, "a chat or another tab is in front"); w.root.hidden = false;
  w.hidePage(); assert.deepEqual(w.press(w.body), LEFT);
});

test("in the PR beside the list it is the browser's find; the desktop app has none, so there it searches the list", () => {
  const w = world(); const desktop = { mac: true, desktop: true };
  assert.deepEqual(w.press(w.paneButton), LEFT, "focus in the PR");
  assert.deepEqual(w.press(w.paneButton, {}, desktop), TAKEN);
  // A click on the PR's text focuses nothing: the selection's caret (a text node, no closest) is in the PR.
  w.caretIn({ parentElement: w.pane });
  assert.deepEqual(w.press(w.body), LEFT, "clicked on the PR's text");
  assert.deepEqual(w.press(w.body, {}, desktop), TAKEN);
  assert.deepEqual(w.press(w.row), TAKEN, "back on a row, the caret's old place doesn't count");
  assert.deepEqual(w.press(w.paneField, {}, desktop), LEFT, "a comment keeps its caret on the desktop too");
});

test("in the PR panel docked in the page it stays the panel's, on the desktop too, as in a dialog", () => {
  const w = world(), panel = new El(w.root, "DIV", "[data-follow-pr-panel]");
  for (const desktop of [false, true]) for (const at of [panel, new El(panel, "BUTTON")]) assert.deepEqual(w.press(at, {}, { mac: true, desktop }), LEFT);
  w.caretIn({ parentElement: panel });
  for (const desktop of [false, true]) assert.deepEqual(w.press(w.body, {}, { mac: true, desktop }), LEFT, "clicked on its text");
  assert.deepEqual(w.press(w.row), TAKEN, "back on a row");
});

test("a held key opens the search once and never lets its repeat reach the browser's find", () => {
  const w = world();
  assert.deepEqual(w.press(w.field, { repeat: true }), { finds: 0, prevented: true });
});

test("the keys sheet and the search button name it, and / still opens the search", async () => {
  const sheet = prsKeysSheet({ rows: 3, sections: 1, pane: false, selected: 0, merge: null, approve: null, cursor: null }).flatMap(s => s.keys);
  assert.ok(sheet.some(k => k.key === "⌘F or /" && k.what === "Search the list"));
  const page = await readFile("client/prs.tsx", "utf8");
  assert.match(page, /label=\{`Search \(\$\{keyLabel\("⌘F", isMac\(\)\)\} or \/\)`\}/);
  assert.match(page, /case "search": openSearch\(\)/);
  assert.match(page, /onFind: openSearch/);
  assert.match(page, /pane: `\$\{SPLIT_ID\}-side`/, "the PR's side of the split");
  assert.match(page, /field\?\.focus\(\); field\?\.select\?\.\(\)/, "its words are selected");
});
