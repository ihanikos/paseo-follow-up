// The keys of a PR's files work in the panel beside a view (`a-pr-opens-beside-its-context`) as on the Pull requests page: N and Shift N, though
// the panel lets no key pressed in it on to the page. The page is a stand-in: a panel whose own handler stops every key on its way up.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { act, create, createElement, type Rendered } from "./support/render";
const { Platform } = await import("react-native"); const OS = Platform.OS; Platform.OS = "web"; test.after(() => { Platform.OS = OS; });
const { useThreadSteps } = await import("../client/thread-keys");
const { FRONT, PANEL } = await import("../client/list-keys");

test("N and Shift N go through the threads of a PR open in the panel, and not through those of the page behind it", async t => {
  const heard = { down: new Set<(e: object) => void>(), up: new Set<(e: object) => void>() };
  const add = (type: string, f: (e: object) => void, capture = false) => { if (type === "keydown") heard[capture ? "down" : "up"].add(f); }, remove = (_: string, f: (e: object) => void) => { heard.down.delete(f); heard.up.delete(f); };
  const fake = { body: {}, activeElement: null, visibilityState: "visible", querySelectorAll: () => [], addEventListener: add, removeEventListener: remove }, was = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { value: fake, configurable: true, writable: true });
  t.after(() => { if (was) Object.defineProperty(globalThis, "document", was); else delete (globalThis as { document?: unknown }).document; });
  const box = () => ({ contains: () => true, getClientRects: () => [{}], checkVisibility: () => true, closest: () => null as unknown }), panel = box(), page = box(), steps: string[] = [];
  const Probe = ({ of, name }: { of: object; name: string }) => { useThreadSteps(() => of, by => { steps.push(`${name} ${by}`); }, () => { steps.push(`${name} touched`); }); return null; };
  let r!: Rendered; await act(async () => { r = create(createElement("View", null, createElement(Probe, { of: page, name: "page" }), createElement(Probe, { of: panel, name: "panel" }))); });
  const inPanel = (q: string) => q.includes("dialog") || q === PANEL ? panel : null, button = { tagName: "DIV", closest: inPanel }, row = { tagName: "DIV", closest: () => null };
  /** `stops`: whatever has the key lets it go no further: the panel, or a list that walks with it. */
  const press = (e: object, stops: boolean) => { const k = { key: "n", target: button, preventDefault() {}, ...e }, was = steps.length; for (const f of heard.down) f(k); if (!stops) for (const f of heard.up) f(k); return steps.slice(was); };
  assert.deepEqual([press({}, true), press({ key: "N", shiftKey: true }, true)], [["panel 1"], ["panel -1"]]);
  assert.deepEqual(press({ target: { tagName: "TEXTAREA", closest: inPanel } }, true), [], "typed in a field");
  assert.deepEqual(press({ key: "ArrowDown" }, true), ["panel touched"], "reading on in the panel leaves the page's jump alone");
  assert.deepEqual(press({ key: "j", target: row }, true), [], "the list's walk ends no jump to a thread whose file still loads");
  assert.deepEqual(press({ key: "ArrowDown", target: row }, false), ["page touched", "panel touched"], "any other key on the page does");
  const files = await readFile(join(import.meta.dirname, "..", "client", "pr-files-all.tsx"), "utf8");
  assert.match(files, /useThreadSteps\(\(\) => \{[^}]*closest\(FRONT\) \?\? scroller\.current/, "a PR's files are in front in the panel, or on the page"); assert.ok(FRONT.includes(PANEL));
  await act(async () => r.unmount()); assert.equal(heard.down.size + heard.up.size, 0);
});
