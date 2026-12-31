// The keys of a PR's files work in the panel beside a view (`a-pr-opens-beside-its-context`) as on the Pull requests page: N and Shift N, though
// the panel lets no key pressed in it on to the page. The page is a stand-in: a panel whose own handler stops every key on its way up.
import test from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement, type Rendered } from "./support/render";
const { Platform } = await import("react-native"); const OS = Platform.OS; Platform.OS = "web"; test.after(() => { Platform.OS = OS; });
const { useThreadSteps } = await import("../client/thread-keys");
const { FRONT } = await import("../client/list-keys");

test("N and Shift N go through the threads of a PR open in the panel, and not through those of the page behind it", async t => {
  const heard = { down: new Set<(e: object) => void>(), up: new Set<(e: object) => void>() };
  const add = (type: string, f: (e: object) => void, capture = false) => { if (type === "keydown") heard[capture ? "down" : "up"].add(f); }, remove = (_: string, f: (e: object) => void) => { heard.down.delete(f); heard.up.delete(f); };
  const fake = { body: {}, activeElement: null, visibilityState: "visible", querySelectorAll: () => [], addEventListener: add, removeEventListener: remove }, was = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { value: fake, configurable: true, writable: true });
  t.after(() => { if (was) Object.defineProperty(globalThis, "document", was); else delete (globalThis as { document?: unknown }).document; });
  const box = () => { const me = { contains: () => true, getClientRects: () => [{}], checkVisibility: () => true, closest: () => null as unknown }; return me; }, panel = box(), page = box(), steps: string[] = [];
  const Probe = ({ of, name }: { of: object; name: string }) => { useThreadSteps(() => of, by => { steps.push(`${name} ${by}`); }, () => undefined); return null; };
  let r!: Rendered; await act(async () => { r = create(createElement("View", null, createElement(Probe, { of: page, name: "page" }), createElement(Probe, { of: panel, name: "panel" }))); });
  const button = { tagName: "DIV", closest: (q: string) => q.includes("dialog") ? panel : null };
  const press = (e: object) => { const k = { key: "n", target: button, preventDefault() {}, ...e }; for (const f of heard.down) f(k); /* The panel's own handler: it goes no further. */ };
  press({}); press({ key: "N", shiftKey: true }); press({ target: { tagName: "TEXTAREA", closest: button.closest } });
  assert.deepEqual(steps, ["panel 1", "panel -1"]);
  assert.match(FRONT, /\[data-follow-pr-panel\]/, "the panel is what a PR's files are in front in");
  await act(async () => r.unmount()); assert.equal(heard.down.size + heard.up.size, 0);
});
