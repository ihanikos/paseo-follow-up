// Code selected with the mouse in a file's diff offers a comment on its lines (invariant 1465.6): the button waits for the mouse to
// come up, nothing opens by itself, and C is the same press. The page is a stand-in with only what the component asks of it; the
// `review-session-select` pictures do the same in a real browser. Invented data only.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { patchLines } from "../shared/pr-inbox";
import type { Picked } from "../shared/line-notes";

const { Platform } = await import("react-native"); const { CodeSelection } = await import("../client/code-selection");
const lines = patchLines(["@@ -1,6 +1,8 @@", " open();", "+const cap = 40;", "+drain(cap);", " close();", " log();", " count();", " end();", " far();"].join("\n"));

/** One column of `lines`; `select(a, x, b, y)`: from letter `x` of line `a` to letter `y` of line `b`. */
async function page(t: TestContext) {
  const os = Platform.OS; Platform.OS = "web"; t.after(() => { Platform.OS = os; });
  const heard = new Map<string, Set<(e: object) => void>>(), add = (type: string, f: (e: object) => void) => { heard.set(type, (heard.get(type) ?? new Set()).add(f)); }, remove = (type: string, f: (e: object) => void) => { heard.get(type)?.delete(f); };
  const file = { getAttribute: () => "src/cap.ts" }, rect = (i: number) => ({ left: 0, right: 200, top: i * 20, bottom: i * 20 + 20, width: 900 });
  const cells = lines.map((_, i) => { const cell = { nodeType: 1, i, getAttribute: () => `both ${i}`, lastElementChild: { i }, contains: (n: { parentElement?: unknown }) => n.parentElement === cell, closest: (q: string): unknown => q === "[data-ln]" ? cell : file }; return cell; }), text = (i: number) => ({ nodeType: 3, i, parentElement: cells[i]! });
  let on: { a: number; x: number; b: number; y: number } | null = null, gone = 0;
  const range = (a: number, x: number, b: number, y: number) => { let start = 0, end = 0, only: number | null = null; const r = { startContainer: text(a), startOffset: x, endContainer: text(b), endOffset: y, intersectsNode: (c: { i: number }) => c.i >= a && c.i <= b, cloneRange: () => range(a, x, b, y),
    selectNodeContents: (c: { i: number }) => { only = c.i; start = 0; end = lines[c.i]!.text.length; }, setStart: (_: unknown, o: number) => { start = o; }, setEnd: (_: unknown, o: number) => { end = o; }, getClientRects: () => [rect(only!)], toString: () => only === null ? "" : lines[only]!.text.slice(start, end) }; return r; };
  const fake = { document: { activeElement: null as { tagName: string } | null, addEventListener: add, removeEventListener: remove, getSelection: () => ({ isCollapsed: !on, getRangeAt: () => range(on!.a, on!.x, on!.b, on!.y), removeAllRanges: () => { gone++; on = null; } }) } };
  const before = Object.fromEntries(Object.keys(fake).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)])); for (const [k, value] of Object.entries(fake)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  const opened: [Picked, unknown][] = []; let far = 0, r!: Rendered;
  await act(async () => { r = create(createElement(CodeSelection, { root: { current: { querySelectorAll: () => cells, getBoundingClientRect: () => rect(0) } }, on: { open: (p: Picked | null, how?: unknown) => { if (p) opened.push([p, how]); else far++; }, close: () => false, on: null }, lines: () => lines, theme, clear() {} } as never)); });
  t.after(async () => { await act(async () => r.unmount()); assert.equal([...heard.values()].reduce((n, x) => n + x.size, 0), 0, "nothing listens any more"); for (const [k, d] of Object.entries(before)) if (d) Object.defineProperty(globalThis, k, d); else delete (globalThis as Record<string, unknown>)[k]; });
  const fire = (type: string, e: object = {}) => act(async () => { for (const f of [...heard.get(type) ?? []]) f({ type, target: {}, preventDefault() {}, ...e }); });
  const buttons = () => r.root.findAll(n => n.type === "Pressable");
  return { opened, fire, buttons, field: (tagName: string | null) => { fake.document.activeElement = tagName ? { tagName } : null; }, far: () => far, gone: () => gone, select: async (a: number, x: number, b: number, y: number) => { on = { a, x, b, y }; await fire("selectionchange"); }, none: async () => { on = null; await fire("selectionchange"); }, press: () => act(async () => { buttons()[0]!.props.onPress(); }) };
}
const C = { key: "c", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };

test("selected with the mouse: a button once the mouse is up, and its press writes on the whole lines", async t => {
  const p = await page(t); await p.fire("pointerdown"); await p.select(2, 6, 3, 4); assert.equal(p.buttons().length, 0, "still selecting"); await p.fire("pointerup"); assert.equal(p.buttons().length, 1); assert.deepEqual([p.opened.length, p.gone()], [0, 0], "nothing opens by itself, the text stays selected");
  await p.press(); assert.deepEqual(p.opened, [[{ path: "src/cap.ts", side: "new", line: 3, from: 2, code: ["const cap = 40;", "drain(cap);"] }, "new"]]);
});
test("the last line reached only at its very start isn't meant, and a cleared selection takes the button away", async t => {
  const p = await page(t); await p.select(2, 0, 3, 0); await p.press(); assert.deepEqual([p.opened[0]![0].from, p.opened[0]![0].line], [undefined, 2]);
  await p.select(2, 0, 3, 2); assert.equal(p.buttons().length, 1); await p.none(); assert.equal(p.buttons().length, 0); await p.fire("keydown", C); assert.equal(p.opened.length, 1, "C is nobody's comment then");
});
test("C is the button's press, but a letter in a field and ⌘C are not", async t => {
  const p = await page(t); await p.select(2, 0, 2, 5); p.field("TEXTAREA"); await p.fire("keydown", C); p.field(null); await p.fire("keydown", { ...C, metaKey: true }); assert.equal(p.opened.length, 0);
  await p.fire("keydown", C); assert.equal(p.opened.length, 1);
});
test("lines GitHub takes no comment on: the press says so", async t => {
  const p = await page(t); await p.select(3, 0, 8, 3); await p.press(); assert.deepEqual([p.opened.length, p.far()], [0, 1]);
});
test("the press on the button itself doesn't take it away before the click arrives; a press anywhere else does", async t => {
  const p = await page(t); await p.select(2, 0, 2, 5); await p.fire("pointerdown", { target: { closest: (q: string) => q.startsWith("#") ? {} : null } }); assert.equal(p.buttons().length, 1); await p.fire("pointerup"); assert.equal(p.buttons().length, 1);
  await p.fire("pointerdown", { target: { closest: () => null } }); assert.equal(p.buttons().length, 0); await p.fire("pointercancel"); assert.equal(p.buttons().length, 1, "a finger's press that became a selection ends without coming up");
});
test("a first line with nothing selected on it isn't meant either, and without any line there is no button", async t => {
  const p = await page(t); await p.select(2, 15, 3, 4); await p.press(); assert.deepEqual([p.opened[0]![0].from, p.opened[0]![0].line], [undefined, 3]); await p.select(2, 15, 2, 15); assert.equal(p.buttons().length, 0);
});
