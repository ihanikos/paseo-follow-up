// view-choices-are-kept (invariant 500): Files' All view picked in one column, then two sides again. Two sides is the
// absence of a saved choice, so the press back has to forget the saved one; it asked to save a word the document
// refuses, and the page opened in one column ever after. Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { until } from "./support/until";
import { displayRpc } from "../shared/display";

const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: any) => unknown } };
const { Files } = await import("../client/pr-detail");
const { patchAllKey } = await import("../client/pr-files-all");
const { publishDisplay } = await import("../client/display-store");
const { forgetKept } = await import("../client/kept");

const KEY = "example/app#41", AT = { headSha: "sha1", base: "main" }, PATCH = "@@ -1,3 +1,3 @@\n function cap() {\n-return 40;\n+return limit;\n done();";
const detail = { files: [{ path: "a.ts", additions: 1, deletions: 1, change: "modified" }], filesCursor: null, threads: [], threadsCursor: null, images: {}, links: {}, base: AT.base, state: "OPEN", mine: false };

test("two sides picked again is kept: it shows, and nothing saved says one column, also when the page opens again", async () => {
  let kept: { view_choices?: Record<string, string> } = { view_choices: { prs_files: "all" } }, rev = 1, saves = 0;
  rpc.reply = (name, input) => {
    if (name === displayRpc.read.name) return { status: "ready", revision: `${rev}`, values: kept };
    if (name === displayRpc.write.name) { kept = input.values; rev++; saves++; return { status: "saved" }; }
    return { path: input?.path, patch: PATCH };
  };
  /** The Files of a PR on a wide screen, as the page opens them on what the host keeps. */
  const open = async () => {
    forgetKept(); publishDisplay(kept as never);
    const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(patchAllKey({ key: KEY, ...AT }, "a.ts"), { path: "a.ts", head: AT.headSha, patch: PATCH });
    let r!: Rendered;
    await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(Files, { ctx: { theme, compact: false }, s: { key: KEY, repo: "example/app", url: "", ...AT }, detail, queryKey: ["files-test"] }))); });
    await act(async () => { r.root.findAll(n => n.type === "View" && n.props.testID === "follow-up-pr-files")[0]!.props.onLayout({ nativeEvent: { layout: { width: 2560 } } }); });
    const button = (label: string) => r.root.findAll(n => n.type === "Pressable" && n.props.accessibilityLabel === label)[0];
    return {
      /** How the diff is drawn. */
      drawn: () => [...new Set(r.root.findAll(n => !!n.props.d?.layout).map(n => n.props.d.layout as string))],
      press: async (label: string) => { const was = saves; assert.ok(button(label), label); await act(async () => { button(label)!.props.onPress({ stopPropagation() {}, preventDefault() {} }); await until(() => saves > was, `${label} is saved`); }); },
      close: () => act(() => r.unmount()),
    };
  };
  const page = await open();
  try {
    assert.deepEqual(page.drawn(), ["split"]);
    await page.press("Old and new in one column"); assert.deepEqual(page.drawn(), ["one"]); assert.equal(kept.view_choices?.prs_diff, "one");
    await page.press("Old and new side by side"); assert.deepEqual(page.drawn(), ["split"]);
    assert.deepEqual(kept.view_choices, { prs_files: "all" }, "nothing is saved of it, and the other choices stay");
  } finally { await page.close(); }
  const again = await open();
  try { assert.deepEqual(again.drawn(), ["split"], "opened again"); } finally { await again.close(); }
});
