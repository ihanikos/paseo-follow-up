// keys-on-the-pull-requests-page (AGENTS.md invariant 370). The Pull requests page walks like Home and acts like its
// buttons: j/k, x, Shift+J/K, m, a, Enter/O, Esc, g, S, from one list (PRS_KEYS) the sheet draws, never a combo
// Paseo binds and never a key Home uses for something else. Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PRS_KEYS, extendSelection, keyBatch, keyTargets, nextSectionKey, prsKey, prsKeysSheet, rangeKeys } from "../shared/prs-keys";
import { HOME_KEYS, homeKey } from "../shared/home-keys";
import { listMove } from "../shared/list-keys";
import { PASEO_BOUND } from "../shared/search-key";
import { normalizeCombos } from "../shared/paseo-keys";
import { buildInbox } from "../shared/pr-inbox";
import { NOW, pr } from "./support/inbox-pr";

const src = (f: string) => readFile(join(import.meta.dirname, "..", f), "utf8");
const other = { login: "rin-q", name: "Rin Quill" };
// #31 is the developer's and ready to merge; #32 asks the developer's review; #33 is the developer's, waiting on review.
const inbox = buildInbox({ now: NOW, logins: ["kai-dev"], prs: [
  pr({ number: 31, decision: "approved" }),
  pr({ number: 32, author: other, requested: "you", reviewers: [{ login: "kai-dev", state: "waiting" }] }),
  pr({ number: 33, reviewers: [{ login: "rin-q", state: "waiting" }] }),
] });
const A = "example/app#31", B = "example/app#32", C = "example/app#33";

test("the page's keys are plain, never Paseo's combos, and never while typing", () => {
  const paseo = new Set(normalizeCombos(PASEO_BOUND));
  // Enter and Esc are in PASEO_BOUND as plain keys a focused surface owns (Home's Enter, the pane's Esc already);
  // every other key must be free.
  for (const k of PRS_KEYS) for (const combo of normalizeCombos(k.combos)) {
    if (combo === "Enter" || combo === "Escape") continue;
    assert.ok(!paseo.has(combo), `${k.key} (${k.what}) is Paseo's ${combo}`);
    // The two asked for by name: Copy link's ⌘⇧C (2026-12-20, tests/pr-copy-link.test.ts) and the search's ⌘F
    // (2026-12-22, tests/pr-find-key.test.ts).
    if (k.action === "copy" || k.action === "search") continue;
    assert.ok(!/^(Cmd|Ctrl|Alt)\+/.test(combo), `${combo} takes a modifier Paseo keeps`);
  }
  for (const key of ["x", "m", "a", "g", "Escape"]) {
    assert.equal(prsKey({ key }, true), null, `${key} types in a field`);
    for (const mod of ["metaKey", "ctrlKey", "altKey"]) assert.equal(prsKey({ key, [mod]: true }, false), null, `${mod}+${key} stays Paseo's`);
  }
  assert.equal(prsKey({ key: "x" }, false), "select");
  assert.equal(prsKey({ key: "m" }, false), "merge");
  assert.equal(prsKey({ key: "a" }, false), "approve");
  assert.equal(prsKey({ key: "g" }, false), "section");
  assert.equal(prsKey({ key: "Escape" }, false), "esc");
  assert.equal(prsKey({ key: "J", shiftKey: true }, false), "extend-next");
  assert.equal(prsKey({ key: "K", shiftKey: true }, false), "extend-prev");
  assert.equal(prsKey({ key: "o" }, false), "site", "asked before the walk, which takes it when that PR isn't the open one"); assert.equal(prsKey({ key: "O", shiftKey: true }, false), "site");
  assert.equal(prsKey({ key: "M", shiftKey: true }, false), null, "Shift takes only J and K");
  // The walk is Home's own: the same letters mean the same thing.
  assert.equal(listMove({ key: "j" }, false), "next");
  assert.equal(listMove({ key: "o" }, false), "open");
  assert.equal(listMove({ key: "s" }, false), "keys");
  assert.equal(prsKey({ key: "j" }, false), null, "j is the shared walk's, not a second handler's");
});

test("no page key means something else on Home, and Home's P opens the page only while it is on", () => {
  // A letter both surfaces use does the same thing on both.
  const homeLetters = new Map([["j", "next"], ["k", "prev"], ["o", "open"], ["s", "keys"]]);
  for (const k of PRS_KEYS) for (const c of k.combos) if (/^[A-Z]$/.test(c) && homeLetters.has(c.toLowerCase())) {
    assert.equal(listMove({ key: c.toLowerCase() }, false), homeLetters.get(c.toLowerCase()));
  }
  assert.ok(!PRS_KEYS.some(k => k.combos.includes("P")), "P is Home's way to the page");
  assert.equal(homeKey({ key: "p" }, false, true), "prs");
  assert.equal(homeKey({ key: "p" }, false, false), null, "the page off: P does nothing");
  assert.equal(homeKey({ key: "p" }, true, true), null, "never while typing");
  assert.equal(homeKey({ key: "p", metaKey: true }, false, true), null, "⌘P is Paseo's");
  const p = HOME_KEYS.find(k => k.key === "P");
  assert.ok(p && p.needs === "prs", "the sheet lists P only while the page is on");
  assert.ok(!new Set(normalizeCombos(PASEO_BOUND)).has("P"));
});

test("a range is the rows between, and moving back gives rows up; the first selection stays", () => {
  const order = ["a", "b", "c", "d", "e"];
  assert.deepEqual(rangeKeys(order, "d", "b"), ["b", "c", "d"]);
  assert.deepEqual(rangeKeys(order, "b", "zz"), []);
  assert.deepEqual(extendSelection({ order, base: [], anchor: "b", to: "d" }), ["b", "c", "d"]);
  assert.deepEqual(extendSelection({ order, base: [], anchor: "b", to: "c" }), ["b", "c"], "Shift+K back gives d up");
  assert.deepEqual(extendSelection({ order, base: ["e"], anchor: "b", to: "a" }), ["a", "b", "e"]);
  assert.deepEqual(extendSelection({ order, base: ["hidden"], anchor: "a", to: "b" }), ["a", "b", "hidden"], "a row on another page stays selected");
});

test("G goes to the next section's first row and wraps; a list of one section stays", () => {
  const rows = [{ key: "a", section: "ready" }, { key: "b", section: "ready" }, { key: "c", section: "review" }, { key: "d", section: "mine" }];
  assert.equal(nextSectionKey(rows, "a"), "c");
  assert.equal(nextSectionKey(rows, "c"), "d");
  assert.equal(nextSectionKey(rows, "d"), "a", "wraps to the first section");
  assert.equal(nextSectionKey(rows, null), "a");
  assert.equal(nextSectionKey(rows.slice(0, 2), "b"), null, "one section: nowhere to go");
  assert.equal(nextSectionKey([], null), null);
});

test("M and A act only where the row's button or the batch bar would, through the same plan", () => {
  assert.deepEqual(keyTargets([], A), [A]);
  assert.deepEqual(keyTargets([B, C], A), [B, C], "the selection wins over the cursor");
  assert.deepEqual(keyTargets([], null), []);
  assert.equal(keyBatch("merge", [A], inbox)?.keys.join(), A, "a ready PR merges");
  assert.equal(keyBatch("approve", [A], inbox), null, "your own PR can't be approved: A does nothing");
  assert.equal(keyBatch("approve", [B], inbox)?.keys.join(), B, "a PR asking your review approves");
  assert.equal(keyBatch("merge", [B], inbox), null, "someone else's PR: M does nothing");
  assert.equal(keyBatch("merge", [C], inbox), null, "waiting on review: M does nothing");
  assert.equal(keyBatch("merge", [A, B, C], inbox)?.label, "Merge 1", "the bar's own count");
  assert.equal(keyBatch("merge", [A], inbox, k => k === A), null, "a merge still running is never sent twice");
});

test("the keys sheet lists only the keys that work now", () => {
  const titles = (s: ReturnType<typeof prsKeysSheet>) => s.flatMap(x => x.keys.map(k => `${k.key}: ${k.what}`));
  const empty = titles(prsKeysSheet({ rows: 0, sections: 0, pane: false, selected: 0, merge: null, approve: null, cursor: null }));
  assert.deepEqual(empty, ["S: Show the keys"], "an empty page: only S");
  const row = titles(prsKeysSheet({ rows: 3, sections: 1, pane: false, selected: 0, merge: keyBatch("merge", [A], inbox), approve: keyBatch("approve", [A], inbox), cursor: A }));
  assert.ok(row.includes("M: Merge #31"), row.join(" | "));
  assert.ok(!row.some(k => k.startsWith("A:")), "A isn't listed on a PR it can't approve");
  assert.ok(!row.some(k => k.startsWith("G:")), "one section: no G");
  assert.ok(!row.some(k => k.startsWith("Esc")), "nothing to close: no Esc");
  const sel = prsKeysSheet({ rows: 3, sections: 3, pane: false, selected: 2, merge: keyBatch("merge", [A, B], inbox), approve: keyBatch("approve", [A, B], inbox), cursor: A });
  assert.ok(titles(sel).includes("M: Merge 1") && titles(sel).includes("A: Approve 1") && titles(sel).includes("Esc: Clear the selection") && titles(sel).includes("G: Next section"), titles(sel).join(" | "));
  assert.equal(sel[1]!.title, "On 2 selected");
  const pane = titles(prsKeysSheet({ rows: 3, sections: 3, pane: true, selected: 2, merge: null, approve: null, cursor: A }));
  assert.ok(pane.includes("Esc: Close the pane") && !pane.includes("Esc: Clear the selection"), "Esc closes the pane first");
});

test("the page wires its keys through Home's walk and its sheet from PRS_KEYS", async () => {
  const page = await src("client/prs.tsx");
  assert.match(page, /useListKeys\(\{/, "one walk: Home's hook");
  assert.match(page, /prsKey\(/, "the page's own keys ask prsKey");
  assert.match(page, /prsKeysSheet\(/, "the sheet draws from the one list");
  assert.match(page, /keyBatch\("merge"/);
  assert.match(page, /nativeID: rowDomId\(row.key\)/, "rows carry the walk's ids"); assert.match(page, /\{\.\.\.rowKeys\(row, section\)\}/);
  assert.doesNotMatch(page, /e\.key === "Escape" && e\.target\?\.tagName !== "INPUT"/, "the pane's own Esc listener folded into the page's keys");
  const keys = await src("client/list-keys.ts");
  assert.match(keys, /onExtra/, "the shared hook takes a surface's extra keys");
  const home = await src("client/home.tsx");
  assert.match(home, /homeKey\(/, "Home's P");
  assert.match(home, /needs !== "prs"/, "Home's sheet lists P only while the page is on");
});
