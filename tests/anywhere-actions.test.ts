import { english } from "../shared/i18n";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { actionsHost, installAnywhereActions, type AnywhereKey } from "../client/anywhere-actions";
import { normalizeCombos } from "../shared/paseo-keys";
import { NEW_SHORTCUTS, PASEO_BOUND, presetCombo, SEARCH_SHORTCUTS, type KeyPreset } from "../shared/search-key";

/**
 * keys-are-paseo-actions-on-0-20 (Paseo 0.20 added plugin actions and keybindings): Search from anywhere and New from
 * anywhere become Paseo actions with keybindings, so they show in Settings → Shortcuts and on their Command Center
 * rows, and the developer changes them there. The developer's current pick is the default key. Older Paseo keeps
 * Follow-up's own document listener and key picker, unchanged.
 */
const root = join(import.meta.dirname, "..");

type Rec = { kind: "action" | "binding" | "item"; value: Record<string, unknown>; live: boolean };
function fakeHost() {
  const all: Rec[] = [];
  const add = (kind: Rec["kind"]) => (value: Record<string, unknown>) => {
    const r: Rec = { kind, value, live: true }; all.push(r);
    return () => { r.live = false; };
  };
  const host = { addAction: add("action"), addKeybinding: add("binding"), addCommandCenterItem: add("item") };
  const live = (kind: Rec["kind"]) => all.filter(r => r.live && r.kind === kind).map(r => r.value);
  return { host, all, live };
}
function fakeKey(start: KeyPreset): AnywhereKey & { set(p: KeyPreset): void } {
  let preset = start; const ls = new Set<() => void>();
  return { preset: () => preset, subscribe: l => { ls.add(l); return () => { ls.delete(l); }; }, set(p) { preset = p; for (const l of ls) l(); } };
}
function fakeSwitch(start: boolean) {
  let on = start; const ls = new Set<(v: boolean) => void>();
  return { now: () => on, follow: (l: (v: boolean) => void) => { ls.add(l); return () => { ls.delete(l); }; }, set(v: boolean) { on = v; for (const l of ls) l(v); } };
}
function install(over: { search?: KeyPreset; newKey?: KeyPreset; dispatch?: boolean } = {}) {
  const f = fakeHost();
  const search = fakeKey(over.search ?? "mod-shift-k");
  const newKey = fakeKey(over.newKey ?? "mod-shift-n");
  const dispatch = fakeSwitch(over.dispatch ?? true);
  const calls: string[] = [];
  const stop = installAnywhereActions(f.host, {
    search: { key: search, run: () => { calls.push("search"); } },
    new: { key: newKey, title: "Follow-up: New…", run: () => { calls.push("new"); }, on: dispatch.now, follow: dispatch.follow },
  });
  return { ...f, search, newKey, dispatch, calls, stop };
}

test("keys-are-paseo-actions-on-0-20: only a host with addAction and addKeybinding gets actions", () => {
  assert.equal(actionsHost({ addCommandCenterItem() {} }), null, "Paseo 0.19 and older keep the listener");
  assert.equal(actionsHost({ addAction() {}, addCommandCenterItem() {} }), null);
  const f = fakeHost();
  assert.equal(actionsHost(f.host), f.host);
});

test("keys-are-paseo-actions-on-0-20: Search and New are global actions, the current pick is the default key, and each has its Command Center row", () => {
  const r = install();
  const actions = r.live("action");
  assert.deepEqual(actions.map(a => [a.id, a.title, a.context]), [["search", "Follow-up: Search", "global"], ["new", "Follow-up: New…", "global"]]);
  assert.deepEqual(r.live("binding").map(b => [b.action, b.combo, b.id]), [["search", "Mod+Shift+K", undefined], ["new", "Mod+Shift+N", undefined]],
    "the binding keeps the action's id, so a key the developer sets in Settings → Shortcuts survives updates");
  assert.deepEqual(r.live("item").map(i => [i.id, i.action, "title" in i, "onSelect" in i]), [["follow-up-search", "search", false, false], ["follow-up-new", "new", false, false]],
    "the rows take their title and keys from the action");
  (actions[0].run as () => void)(); (actions[1].run as () => void)();
  assert.deepEqual(r.calls, ["search", "new"]);
  r.stop();
  assert.equal(r.all.filter(x => x.live).length, 0, "stopping removes everything");
});

test("keys-are-paseo-actions-on-0-20: a changed pick re-registers the default; None leaves the action without a key", () => {
  const r = install();
  r.search.set("mod-shift-h");
  assert.deepEqual(r.live("binding").filter(b => b.action === "search").map(b => b.combo), ["Mod+Shift+H"]);
  r.search.set("none");
  assert.deepEqual(r.live("binding").filter(b => b.action === "search"), []);
  assert.ok(r.live("action").some(a => a.id === "search"), "still listed in Settings → Shortcuts, where a key can be given");
  r.stop();
});

test("keys-are-paseo-actions-on-0-20: Dispatch off removes New's action, key and row; on brings them back (invariant 242)", () => {
  const r = install({ dispatch: false });
  assert.deepEqual(r.live("action").map(a => a.id), ["search"]);
  assert.ok(!r.live("binding").some(b => b.action === "new") && !r.live("item").some(i => i.action === "new"));
  r.dispatch.set(true);
  assert.deepEqual(r.live("action").map(a => a.id), ["search", "new"]);
  assert.deepEqual(r.live("binding").filter(b => b.action === "new").map(b => b.combo), ["Mod+Shift+N"]);
  // The key and the row go before the action they name (Paseo throws on a binding for a missing action).
  const order: string[] = [];
  for (const x of r.all) { const was = x.live; Object.defineProperty(x, "live", { get: () => was, set: v => { if (!v) order.push(x.kind); }, configurable: true }); }
  r.dispatch.set(false);
  assert.equal(order.at(-1), "action");
  r.stop();
});

test("keys-are-paseo-actions-on-0-20: every default combo is spelled for Paseo and takes none of its keys (0.20 included)", () => {
  assert.equal(presetCombo("mod-shift-k"), "Mod+Shift+K");
  assert.equal(presetCombo("mod-shift-o"), "Mod+Shift+O");
  assert.equal(presetCombo("none"), null);
  const bound = new Set(normalizeCombos(PASEO_BOUND));
  for (const p of [...SEARCH_SHORTCUTS, ...NEW_SHORTCUTS]) {
    const c = presetCombo(p); if (!c) continue;
    for (const n of normalizeCombos([c])) assert.ok(!bound.has(n), `${p} (${n}) is one of Paseo's keys`);
  }
  // Paseo 0.20.0's new keys are in the pinned list.
  for (const c of ["Ctrl+Tab", "Ctrl+Shift+Tab", "Alt+`", "Alt+Shift+`"]) assert.ok(bound.has(c), c);
});

test("keys-are-paseo-actions-on-0-20: the entry installs actions on 0.20 and the listener only on older Paseo; Settings points to Paseo's Shortcuts", async () => {
  const entry = await readFile(join(root, "index.client.tsx"), "utf8");
  assert.match(entry, /const actions = actionsHost\(client\)/);
  assert.match(entry, /actions \? installAnywhereActions\(actions,/);
  assert.match(entry, /: installSearchShortcut\(client, searchKey/);
  const display = await readFile(join(root, "client/display.tsx"), "utf8");
  assert.match(display, /\(searchOwned \|\| newOwned\) && <Row [^\n]*tr\("settings\.display\.changeTheKeyInPaseoSSettings"\)/, "a key Paseo owns says where it changes");
  assert.equal(english("settings.display.changeTheKeyInPaseoSSettings"), "In Paseo's Settings → Shortcuts.");
  const badges = await readFile(join(root, "client/anywhere-actions.ts"), "utf8");
  assert.doesNotMatch(badges, /from "react-native"/, "kept free of react-native so this test can load it");
});

// Paseo 0.20's key badge is hidden from accessibility and Paseo has no API for an action's current key, so a button
// with a badge names the key the badge draws ("Dispatch (Ctrl+Shift+O)"), and follows a key changed in Paseo.
test("anywhere: a badge's drawn key goes into the button's accessible name and follows a rebind", async () => {
  const { badgeText, labelWithKey, watchBadgeText } = await import("../client/anywhere-actions");
  assert.equal(labelWithKey("Dispatch", "Ctrl+Shift+O"), "Dispatch (Ctrl+Shift+O)");
  assert.equal(labelWithKey("Dispatch", null), "Dispatch");
  assert.equal(badgeText({ textContent: "  " }), null, "a badge with no key (or no keyboard) names nothing");
  const el = { textContent: "Ctrl+Shift+O" };
  let fire: (() => void) | null = null; let disconnected = false;
  class FakeObserver { constructor(cb: () => void) { fire = cb; } observe() {} disconnect() { disconnected = true; } }
  const seen: (string | null)[] = [];
  const stop = watchBadgeText(el, k => seen.push(k), FakeObserver);
  el.textContent = "Ctrl+Alt+D"; fire!();
  fire!(); // no change, no repeat
  el.textContent = ""; fire!();
  stop();
  assert.deepEqual(seen, ["Ctrl+Shift+O", "Ctrl+Alt+D", null]);
  assert.ok(disconnected, "stops watching when the badge goes");
  const none: (string | null)[] = [];
  watchBadgeText(null, k => none.push(k), FakeObserver);
  assert.deepEqual(none, [null]);
});

test("anywhere: the Button wires the badge's key into its accessible name (source)", async () => {
  const kit = await readFile(join(root, "client/kit.tsx"), "utf8");
  assert.match(kit, /accessibilityLabel=\{labelWithKey\(accessibilityLabel \?\? title, showBadge \? badgeKey : null\)\}/);
  assert.match(kit, /<View ref=\{badgeRef\} accessibilityElementsHidden/);
});
