// Catch up's key check (scripts/screenshots.mjs --only catch-up --shot '^cu-keys-check') clicks Paseo's sidebar and
// then presses a key. It clicked the word "Workspaces", which a newer Paseo covers with the heading's own button: the
// click timed out, so the checks after it never ran.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

test("no script clicks the words of Paseo's Workspaces heading", () => {
  const files = [...readdirSync("scripts").filter(f => f.endsWith(".mjs")).map(f => `scripts/${f}`),
    ...readdirSync("scripts/shots").filter(f => f.endsWith(".mjs")).map(f => `scripts/shots/${f}`)];
  const own = files.flatMap(f => readFileSync(f, "utf8").split("\n").map((line, i) => ({ at: `${f}:${i + 1}`, line })))
    .filter(({ line }) => /getByText\("Workspaces"[^;]*\.first\(\)\.click\(/.test(line)).map(({ at }) => at);
  assert.deepEqual(own, [], "click the sidebar with clickSidebarGap from scripts/ui-home.mjs");
});

/** A page with the heading's words at y 4-8 and the given controls, each a band of the sidebar. */
async function gapWith(controls: readonly (readonly [top: number, bottom: number])[], heading = true) {
  const { sidebarGap } = await import("../scripts/ui-home.mjs");
  const words = { children: [], textContent: "Workspaces", getBoundingClientRect: () => ({ left: 2, right: 8, width: 6, top: 4, bottom: 8 }) };
  const g = globalThis as Record<string, unknown>; const before = { document: g.document, window: g.window };
  g.window = { innerHeight: 20 };
  g.document = {
    querySelectorAll: () => heading ? [words] : [],
    elementFromPoint: (_x: number, y: number) => ({ closest: () => controls.some(([top, bottom]) => y >= top && y < bottom) ? {} : null }),
  };
  try { return sidebarGap(); } finally { Object.assign(g, before); }
}

test("the spot clicked in the sidebar has no control under it", async () => {
  assert.deepEqual(await gapWith([]), { x: 5, y: 8 }, "right under the heading's words");
  assert.deepEqual(await gapWith([[2, 10], [14, 16]]), { x: 5, y: 10 }, "past the heading's button");
  assert.equal(await gapWith([[0, 20]]), null, "every spot is a control");
  assert.equal(await gapWith([], false), null, "no heading on the page");
});
