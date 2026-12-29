// A box that picks its layout from its own width reads that width before the first paint. A pull request opened directly
// drew folded first and wide when onLayout came, seconds later on a slow computer: its links moved from under the
// pointer, and a hover opened nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { act, colors, create, createElement } from "./support/render";

const { PrDetailBody } = await import("../client/pr-detail");
const { useFirstWidth } = await import("../client/first-width");
const { useState } = await import("react");
const { Platform } = await import("./support/native/react-native.mjs" as string) as { Platform: { OS: string } };

const os = Platform.OS;
test.beforeEach(() => { Platform.OS = "web"; });
test.after(() => { Platform.OS = os; });
/** The page as the browser would measure it: every box this wide, with no onLayout sent. */
const box = (width: number) => ({ createNodeMock: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, right: width, bottom: 400, width, height: 400 }), addEventListener() {}, removeEventListener() {}, style: {} }) });

// Invented: a fictional repository and words.
const s = { key: "example/app#41", repo: "example/app", number: 41, url: "https://github.com/example/app/pull/41", headSha: "abc", updatedAt: 1 };
for (const [width, wide] of [[960, true], [500, false]] as const) test(`a PR opened directly is ${wide ? "wide" : "narrow"} from its first paint in a ${width} px pane`, async () => {
  const client = testQueryClient();
  const drawn: boolean[] = [];
  let r!: ReturnType<typeof create>;
  await act(async () => {
    r = create(createElement(QueryClientProvider, { client }, createElement(PrDetailBody, { ctx: { theme: { colors }, compact: false, now: 0, openLink() {} }, s,
      description: { enabled: true, body: "Words.", loading: false, error: null, detail: undefined, queryKey: ["k"] },
      facts: (w: boolean) => { drawn.push(w); return null; }, initialWidth: -40 })), box(width));
  });
  try { assert.equal(drawn.at(-1), wide, "with no onLayout yet"); } finally { r.unmount(); client.clear(); }
});

test("once the width is known the page is not measured again: onLayout keeps it", async () => {
  let reads = 0, set!: (w: number) => void;
  const Box = () => { const [w, setW] = useState(0); set = setW; return createElement("box", { ref: useFirstWidth(w, setW), w }); };
  let r!: ReturnType<typeof create>;
  await act(async () => { r = create(createElement(Box, null), { createNodeMock: () => ({ getBoundingClientRect: () => { reads++; return { width: 700, height: 10 }; } }) }); });
  const w = () => (r.toJSON() as { props: { w: number } }).props.w;
  try {
    assert.equal(w(), 700);
    await act(async () => { set(320); });
    assert.equal(w(), 320); assert.equal(reads, 1);
  } finally { r.unmount(); }
});

for (const [what, system, px] of [["a phone app", "ios", 700], ["a page not shown", "web", 0]] as const) test(`${what} leaves its width to onLayout`, async () => {
  Platform.OS = system;
  const Box = () => { const [w, setW] = useState(0); return createElement("box", { ref: useFirstWidth(w, setW), w }); };
  let r!: ReturnType<typeof create>;
  await act(async () => { r = create(createElement(Box, null), { createNodeMock: () => ({ getBoundingClientRect: () => ({ width: px, height: px }) }) }); });
  try { assert.equal((r.toJSON() as { props: { w: number } }).props.w, 0); } finally { r.unmount(); }
});

/** Boxes that draw one layout until they are measured and change it only when they turn out too narrow, or only draw a detail from it (keyboard: the PR beside a view, placed from its own read before the paint). */
const ROWS = new Set(["alert-rows", "keyboard", "needs-you", "questions", "brief", "field", "your-questions", "label-tip", "catch-up", "archive-review", "row-chips", "copy-text", "kit", "home-list", "pr-review", "source-strip", "shown-cards", "home-chrome", "card-link", "rich-text", "split", "command-row"]);
test("every page and pane that picks its layout from a measured width reads it first", () => {
  const dir = new URL("../client/", import.meta.url);
  const measures = readdirSync(dir).filter(f => /\.tsx$/.test(f) && /onLayout[\s\S]{0,140}layout\.width/.test(readFileSync(new URL(f, dir), "utf8")));
  const bare = measures.filter(f => !ROWS.has(f.replace(".tsx", "")) && !readFileSync(new URL(f, dir), "utf8").includes("useFirstWidth("));
  assert.deepEqual(bare, [], "use useFirstWidth (client/first-width.ts), or add a row's file to ROWS");
});

test("the pull requests list reads its height with its width: the rows a tall window adds are there from the first paint", async () => {
  let r!: ReturnType<typeof create>;
  const Box = () => { const [size, set] = useState([0, 0]); return createElement("box", { ref: useFirstWidth(size[0]!, (w, h) => set([w, h])), size }); };
  await act(async () => { r = create(createElement(Box, null), box(960)); });
  assert.deepEqual((r.toJSON() as { props: { size: number[] } }).props.size, [960, 400]);
  r.unmount();
  const src = readFileSync(new URL("../client/prs.tsx", import.meta.url), "utf8");
  assert.match(src, /const sized = \(w: number, h: number\) => \{ setWidth\(w\); setHeight\(h\); \}/);
  assert.match(src, /useFirstWidth\(compact \? 1 : width, sized, rootRef\)/);
});
