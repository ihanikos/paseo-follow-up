// The plus beside a line of code is what opens a comment there (invariant 1465.6): the code itself is for reading, so no press, double press or drag on
// it opens anything. The page is a stand-in with only what the hook asks of it; the `review-session-code` pictures do the same in a real browser. Invented data only.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement, type Rendered } from "./support/render";
import { contrast } from "../client/theme";
import { patchLines } from "../shared/pr-inbox";
import type { Picked } from "../shared/line-notes";

const { Platform } = await import("react-native"); const OS = Platform.OS; Platform.OS = "web"; test.after(() => { Platform.OS = OS; });
const { HOLD_MS, useLinePress } = await import("../client/line-press");
const lines = patchLines(["@@ -1,6 +1,8 @@", " open();", "+const cap = 40;", "+drain(cap);", " close();", " log();", " count();", " end();", " far();"].join("\n"));

type Cell = { closest(q: string): unknown };
async function page(t: TestContext, o: { compact?: boolean; ink?: string; accent?: string; /** What the files are in front in. */ front?: unknown } = {}) {
  const heard = new Map<string, Set<(e: object) => void>>(), add = (type: string, f: (e: object) => void) => { heard.set(type, (heard.get(type) ?? new Set()).add(f)); }, remove = (type: string, f: (e: object) => void) => { heard.get(type)?.delete(f); };
  const file = (path: string) => ({ getAttribute: () => path }), style = { id: "", textContent: "" };
  const cell = (i: number, path = "src/cap.ts", side = "both") => { const attrs = new Set<string>(), me = { i, attrs, getAttribute: () => `${side} ${i}`, setAttribute: (n: string) => { attrs.add(n); }, removeAttribute: (n: string) => { attrs.delete(n); }, getBoundingClientRect: () => ({ top: i * 20, bottom: i * 20 + 20 }),
    closest: (q: string): unknown => q === "[data-ln]" ? me : q === "[data-path]" ? file(path) : null }; return me; };
  const cells = lines.map((_, i) => cell(i)), code = (i: number): Cell => cells[i]!, number = (i: number, of = cells[i]!): Cell => ({ closest: q => q === "[data-no]" ? {} : of.closest(q) });
  let under: Cell | null = null, cleared = 0;
  const fake = { document: { body: {}, visibilityState: "visible", querySelectorAll: () => [], activeElement: null, head: { appendChild() {} }, createElement: () => style, getElementById: () => null, elementFromPoint: () => under }, getSelection: () => ({ removeAllRanges: () => { cleared++; } }), addEventListener: add, removeEventListener: remove };
  const before = Object.fromEntries(Object.keys(fake).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)])); for (const [k, value] of Object.entries(fake)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  const root = { current: { contains: () => true, getClientRects: () => [{}], getBoundingClientRect: () => ({ width: 700, height: 700, top: 0, bottom: 700 }), addEventListener: add, removeEventListener: remove, closest: (q: string) => q.includes("follow-pr-panel") ? o.front ?? null : null, querySelectorAll: (q: string) => q === "[data-on]" ? cells.filter(c => c.attrs.has("data-on")) : cells } };
  const opened: (string | null)[] = []; let clear!: (away?: boolean) => void, r!: Rendered;
  const on = { open: (p: Picked | null) => { opened.push(p && `${p.side} ${p.from ?? p.line}-${p.line}`); }, close: () => false, on: null };
  const Probe = () => { clear = useLinePress(root, on, { lines: p => p === "src/cap.ts" ? lines : undefined, screen: () => ({ top: 0, bottom: 700 }), scroll() {}, walks: true, compact: !!o.compact, accent: o.accent ?? "#e4e4e7", ink: o.ink ?? "#18181b", tint: "rgba(0,0,0,0.1)" }).clear; return null; };
  await act(async () => { r = create(createElement(Probe, null)); });
  t.after(async () => { await act(async () => r.unmount()); assert.equal([...heard.values()].reduce((n, x) => n + x.size, 0), 0, "nothing listens any more"); for (const [k, d] of Object.entries(before)) if (d) Object.defineProperty(globalThis, k, d); else delete (globalThis as Record<string, unknown>)[k]; });
  const fire = (type: string, e: object = {}) => { for (const f of [...heard.get(type) ?? []]) f({ type, button: 0, clientX: 0, clientY: 0, detail: 1, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, preventDefault() {}, stopImmediatePropagation() {}, ...e }); };
  const down = (at: Cell, e: object = {}) => fire("pointerdown", { target: at, ...e }), over = (at: Cell | null, y = 40) => { under = at; fire("pointermove", { target: at, clientY: y }); }, up = (at: Cell | null = null) => fire("pointerup", { target: at });
  return { opened, code, number, cell, down, over, up, fire, css: () => style.textContent, cleared: () => cleared, clear: (away?: boolean) => clear(away), marked: () => cells.filter(c => c.attrs.has("data-on")).map(c => c.i), press: (at: Cell, e: object = {}) => { down(at, e); up(at); }, key: (key: string, e: object = {}) => fire("keydown", { key, target: null, ...e }) };
}

test("a press, a double press and a drag on the code open nothing and mark nothing", async t => {
  const p = await page(t); p.press(p.code(2)); p.press(p.code(2), { detail: 2 }); p.press(p.code(2), { shiftKey: true }); p.down(p.code(2)); p.over(p.code(4)); p.up(p.code(4));
  assert.deepEqual([p.opened, p.marked(), p.cleared()], [[], [], 0], "what was selected stays selected");
});
test("the plus opens the box under its line, on release, and lets go of selected text", async t => {
  const p = await page(t); p.down(p.number(2)); assert.deepEqual([p.opened, p.marked()], [[], [2]], "marked while the mouse is down"); p.up(); assert.deepEqual([p.opened, p.cleared()], [["new 2-2"], 1]);
  p.press(p.number(2), { button: 2 }); assert.equal(p.opened.length, 1, "the right button is the browser's");
});
test("dragged over more lines they are marked on the way, down or up, and the box opens once", async t => {
  const p = await page(t); p.down(p.number(2)); p.over(p.code(3)); p.over(p.code(4)); assert.deepEqual(p.marked(), [2, 3, 4]); p.over(p.code(3)); assert.deepEqual(p.marked(), [2, 3], "back again"); p.over(null); p.over(p.cell(5, "src/other.ts")); assert.deepEqual(p.marked(), [2, 3], "outside the file nothing changes");
  assert.equal(p.opened.length, 0); p.up(); assert.deepEqual(p.opened, ["new 2-3"]);
  p.down(p.number(4)); p.over(p.code(2)); p.up(); assert.deepEqual(p.opened[1], "new 2-4");
  p.down(p.number(2)); p.over(p.code(4)); p.fire("pointercancel"); p.up(); assert.deepEqual([p.opened.length, p.marked()], [2, []], "a cancelled drag leaves nothing");
});
test("Shift takes the lines from the last plus, as often as it is pressed, but not in another file or after another pull request", async t => {
  const p = await page(t); p.press(p.number(2)); p.press(p.number(4), { shiftKey: true }); p.press(p.number(3), { shiftKey: true }); assert.deepEqual(p.opened, ["new 2-2", "new 2-4", "new 2-3"]);
  p.press(p.number(3, p.cell(3, "src/other.ts")), { shiftKey: true }); assert.equal(p.opened.pop(), null, "a file of its own starts anew, and this one has no lines here");
  p.press(p.number(2)); p.clear(true); p.press(p.number(4), { shiftKey: true }); assert.equal(p.opened.at(-1), "new 4-4");
});
test("lines chosen with the arrows go on with Shift and the plus; Enter writes on them", async t => {
  const p = await page(t); p.key("ArrowDown"); p.key("ArrowDown"); assert.deepEqual(p.marked(), [2]); p.press(p.number(4), { shiftKey: true }); assert.deepEqual(p.opened, ["new 2-4"]);
  p.key("ArrowDown"); assert.deepEqual(p.marked(), [5], "the arrows go on from there"); p.key("Enter"); assert.equal(p.opened[1], "new 5-5");
});
test("in the PR panel, a dialog beside a view, Enter writes on the chosen lines and Esc clears them", async t => {
  const panel = { contains: () => true, getClientRects: () => [{}] }, target = { closest: (q: string) => q.includes("dialog") ? panel : null };
  const p = await page(t, { front: panel }); p.key("ArrowDown", { target }); assert.deepEqual(p.marked(), [1]); p.key("Escape", { target }); assert.deepEqual([p.marked(), p.opened], [[], []]);
  p.key("ArrowDown", { target }); const on = p.marked()[0]; p.key("Enter", { target }); assert.deepEqual(p.opened, [`new ${on}-${on}`]);
});
test("a line GitHub takes no comment on says so, also with other lines chosen before", async t => {
  const p = await page(t); p.key("ArrowDown"); p.press(p.number(8)); assert.deepEqual(p.opened, [null]);
});
test("on a phone a tap does nothing, a finger held still takes the line, one that moves scrolls", async t => {
  const p = await page(t, { compact: true }); t.mock.timers.enable({ apis: ["setTimeout"] });
  p.press(p.code(2)); p.press(p.number(2)); t.mock.timers.tick(HOLD_MS * 2); assert.deepEqual(p.opened, []);
  p.down(p.code(2)); p.over(p.code(2), 30); t.mock.timers.tick(HOLD_MS * 2); assert.deepEqual(p.opened, [], "it scrolled"); p.up();
  p.down(p.code(2)); t.mock.timers.tick(HOLD_MS + 1); p.up(); assert.deepEqual(p.opened, ["new 2-2"]);
});

// The accent and what Paseo writes on it, in every theme of Paseo 0.23 (without a colour of its own a dark theme writes white).
const THEMES = { light: ["#20744A", "#ffffff"], dark: ["#20744A", "#ffffff"], zinc: ["#e4e4e7", "#18181b"], midnight: ["#3b6fcf", "#ffffff"], claude: ["#d97757", "#ffffff"], ghostty: ["#3570e0", "#ffffff"], nikus: ["#e1cd81", "#1e1d1b"], pureBlack: ["#20744A", "#ffffff"] } as const;
test("the plus is drawn in the theme's own colour for the accent, 3:1 or better in every theme", async t => {
  for (const [name, [accent, ink]] of Object.entries(THEMES)) await t.test(name, async t => {
    const p = await page(t, { accent, ink }), plus = /\[data-no\]::before\{([^}]*)\}/.exec(p.css())![1]!;
    assert.equal(plus.split(ink).length - 1, 2, "both strokes"); assert.ok(plus.endsWith(accent), "on the accent"); assert.match(plus, /content:""/, "drawn, not a letter"); assert.ok(contrast(ink, accent)! >= 3, `${contrast(ink, accent)}`);
  });
});
