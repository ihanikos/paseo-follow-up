// Invariant submenus-open-beside-their-item: an item with children opens a real submenu, on hover, beside its menu.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { floatingPlacement } from "../shared/floating";
import { AIM_HOLD_MS, SUBMENU_CLOSE_MS, SUBMENU_OPEN_MS, submenuPointer, besideSide, headedFor, typeAhead } from "../shared/submenu";

const VP = { x: 0, y: 0, width: 1200, height: 800 };
const FLY = { x: 251, y: 100, width: 220, height: 140 };

/** A menu with rows "later" and "sort" (children) and plain rows (null), on a clock the test moves. */
function menu(opened: string | null = null) {
  let now = 0, due: { at: number; f: () => void } | null = null;
  const s = { open: opened };
  const pointer = submenuPointer({
    open: () => s.open, box: () => s.open ? FLY : null, set: key => { s.open = key; },
    later: (f, ms) => { const mine = { at: now + ms, f }; due = mine; return () => { if (due === mine) due = null; }; },
  });
  const pass = (ms: number) => { now += ms; if (due && due.at <= now) { const f = due.f; due = null; f(); } };
  return { s, pass, move: (x: number, y: number, over: string | null, inside = false) => pointer.move({ x, y }, over, inside), stop: () => pointer.stop() };
}

test("resting on an item with children opens it, within 150 ms; passing over it opens nothing", () => {
  assert.ok(SUBMENU_OPEN_MS > 0 && SUBMENU_OPEN_MS <= 120, "a short delay, inside the 150 ms the developer sees");
  const m = menu();
  m.move(60, 110, "later"); assert.equal(m.s.open, null, "never on the way in");
  m.pass(SUBMENU_OPEN_MS - 1); m.move(62, 111, "later"); m.pass(1);
  assert.equal(m.s.open, "later", "moving inside the item doesn't start the wait again");
  const passing = menu();
  passing.move(60, 110, "later"); passing.pass(40); passing.move(60, 150, null); passing.pass(1000);
  assert.equal(passing.s.open, null);
});

test("moving diagonally into the submenu, over its neighbours, keeps it open", () => {
  const m = menu("later");
  m.move(120, 116, "later");
  // Slowly down and right across the next rows, toward the submenu's lower half.
  for (let i = 1; i <= 12; i++) { m.move(120 + i * 10, 116 + i * 7, i % 2 ? "sort" : null); m.pass(80); assert.equal(m.s.open, "later", `step ${i}`); }
  m.move(255, 205, null, true); m.pass(2000);
  assert.equal(m.s.open, "later", "inside it, it stays");
});

test("a quick pass over a neighbour keeps it; resting there switches, resting on a plain item closes", () => {
  const m = menu("later");
  m.move(120, 116, "later"); m.move(118, 140, "sort"); m.pass(SUBMENU_OPEN_MS - 10); m.move(118, 118, "later"); m.pass(1000);
  assert.equal(m.s.open, "later");
  m.move(110, 140, "sort"); m.pass(SUBMENU_OPEN_MS); assert.equal(m.s.open, "sort", "straight down, not toward it");
  m.move(108, 300, null); m.pass(SUBMENU_CLOSE_MS - 1); assert.equal(m.s.open, "sort"); m.pass(1); assert.equal(m.s.open, null);
});

test("a pointer that aimed at the submenu and then stopped on a neighbour gets the neighbour", () => {
  const m = menu("later");
  m.move(120, 116, "later"); m.move(130, 122, "sort"); m.pass(AIM_HOLD_MS); assert.equal(m.s.open, "sort");
  const gone = menu("later"); gone.move(130, 122, "sort"); gone.stop(); gone.pass(5000);
  assert.equal(gone.s.open, "later", "a closed menu's wait never fires");
});

test("the safe area is the triangle from the pointer to the submenu's near edge, on either side", () => {
  assert.equal(headedFor({ x: 120, y: 116 }, { x: 130, y: 120 }, FLY), true);
  assert.equal(headedFor({ x: 120, y: 116 }, { x: 120, y: 126 }, FLY), false, "straight down");
  assert.equal(headedFor({ x: 120, y: 116 }, { x: 110, y: 118 }, FLY), false, "away");
  assert.equal(headedFor({ x: 120, y: 116 }, { x: 124, y: 140 }, FLY), false, "below its last row");
  const left = { x: 20, y: 100, width: 220, height: 140 };
  assert.equal(headedFor({ x: 400, y: 116 }, { x: 390, y: 120 }, left), true);
  assert.equal(headedFor({ x: 400, y: 116 }, { x: 410, y: 120 }, left), false);
});

test("it opens on the right, flips left without room there, and never covers its own menu", () => {
  const at = (x: number, y = 100) => ({ x, y, width: 256, height: 32 });
  assert.equal(besideSide(at(100), 220, VP), "right");
  assert.equal(besideSide(at(936), 220, VP), "left");
  assert.equal(besideSide(at(60), 220, { ...VP, width: 390 }), null, "no room either side: it opens in place");
  for (const x of [8, 100, 500, 740, 936]) for (const y of [8, 400, 760]) {
    const row = at(x, y); const side = besideSide(row, 220, VP); assert.ok(side);
    const p = floatingPlacement(row, { width: 220, height: 180 }, VP, side);
    assert.ok(p.left >= 0 && p.left + p.width <= VP.width && p.top >= 0 && p.top + 180 <= VP.height, "inside the window");
    assert.ok(side === "right" ? p.left >= row.x + row.width - 5 : p.left + p.width <= row.x + 5, "at most the 5px overlap Paseo's menus have");
  }
});

test("typing jumps to the next item that starts with it", () => {
  const labels = ["Later today", "Tonight", "Tomorrow", "Next event"];
  assert.equal(typeAhead(labels, "t", 0), 1); assert.equal(typeAhead(labels, "t", 1), 2, "the same letter again moves on");
  assert.equal(typeAhead(labels, "tom", 1), 2); assert.equal(typeAhead(labels, "to", 1), 1, "a longer word keeps the one it is on");
  assert.equal(typeAhead(labels, "l", 3), 0, "wraps"); assert.equal(typeAhead(labels, "x", 0), -1);
});

test("invariant submenus-open-beside-their-item: every menu with children goes through the one submenu", async () => {
  const src = async (f: string) => readFile(join("client", f), "utf8");
  for (const f of ["row-menu.tsx", "home-chrome.tsx"]) assert.match(await src(f), /\buseSubmenu\(/, f);
  for (const f of (await readdir("client")).filter(f => f.endsWith(".tsx"))) {
    const s = await src(f);
    if (/\bitem\.children\b/.test(s)) assert.match(s, /\buseSubmenu\(/, `${f}: draws menu children without the shared submenu`);
  }
  const submenu = await src("submenu.tsx");
  assert.match(submenu, /"aria-haspopup": "menu"/, "a screen reader hears a submenu"); assert.match(submenu, /pointerType/, "a finger is never a hover");
});
