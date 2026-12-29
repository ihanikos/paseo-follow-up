// The Pull requests page's polish (invariants 447, 448): one segmented control for its choices, a narrow stack rail
// that keeps titles readable. Source-level checks; the renders are `scripts/screenshots.mjs --only prs-polish`.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createElement as ce } from "react";
import { act, create } from "./support/render";

const root = join(import.meta.dirname, "..");
const src = (f: string) => readFile(join(root, f), "utf8");

test("one-segmented-control: List | Stats, the sections and List | Tree all draw through Segmented", async () => {
  const prs = await src("client/prs.tsx"), detail = await src("client/pr-detail.tsx");
  const body = (s: string, fn: string) => s.slice(s.indexOf(`function ${fn}(`), s.indexOf("\n}\n", s.indexOf(`function ${fn}(`)));
  assert.match(body(prs, "ViewSwitch"), /<Segmented /);
  assert.match(body(detail, "ViewSwitch"), /<Segmented [^>]*role="radiogroup"/);
  assert.match(body(detail, "AnchorLine"), /<Segmented /);
  for (const [name, s] of [["prs", prs], ["pr-detail", detail]] as const) assert.doesNotMatch(s, /accessibilityRole="(tab|radio)"/, `${name} draws no segment of its own`);
});

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
type Rendered = { root: Node & { findAll(f: (n: Node) => boolean): Node[] }; unmount(): void };
const colors = new Proxy({}, { get: () => "#888888" }) as never;

test("one-segmented-control: a phone segment is 44 px, the picked one is selected, a radio group checks", async () => {
  const { Segmented } = await import("../client/kit");
  const draw = async (props: Record<string, unknown>) => { let r!: Rendered; await act(async () => { r = create(ce(Segmented as never, { theme: { colors }, value: "b", onChange() {}, options: [{ value: "a", label: "First" }, { value: "b", label: "Second", count: 3 }], ...props } as never)); }); return r; };
  const tabs = await draw({ compact: true });
  const presses = tabs.root.findAll(n => n.props?.accessibilityRole === "tab" && typeof n.props.style === "function");
  assert.ok(presses.length >= 2);
  for (const p of presses) assert.ok(p.props.style({}).minHeight >= 44, "44 px on a phone");
  assert.deepEqual([...new Set(tabs.root.findAll(n => n.props?.accessibilityRole === "tab" && n.props["aria-selected"] === true).map(n => n.props.accessibilityLabel))], ["Second, 3"]);
  tabs.unmount();
  const radios = await draw({ role: "radiogroup" });
  assert.deepEqual([...new Set(radios.root.findAll(n => n.props?.accessibilityRole === "radio" && n.props["aria-checked"] === true).map(n => n.props.accessibilityLabel))], ["Second, 3"]);
  radios.unmount();
});

test("a-narrow-stack-rail-stacks: below the width a rail's pill goes under the title, which may take two lines", async () => {
  const prs = await src("client/prs.tsx");
  const rail = prs.slice(prs.indexOf("function StackRail("), prs.indexOf("\n}\n", prs.indexOf("function StackRail(")));
  assert.match(prs, /const RAIL_STACK_BELOW = \d+;/);
  assert.match(rail, /const stacked = compact \|\| \(w > 0 && w < RAIL_STACK_BELOW\)/);
  assert.match(rail, /numberOfLines=\{stacked \? 2 : 1\}/);
  assert.equal(rail.match(/railLine\(c\)/g)?.length, 4, "its line is the list's own, above and below each PR and the merged fold");
  assert.doesNotMatch(rail, /width: 2, flex: 1/, "never a line of its own color");
  const paged = await src("client/paged-list.tsx");
  assert.match(paged, /focusRing\(enabled && /, "a disabled pager arrow draws no ring");
});
