// Invariant 1122, item 4 on a phone (2026-12-20, the orchestrator's ruling c): pressing a comment's quote lands on it
// in the description on every platform. The web scrolls the DOM and marks the text; a phone has no DOM, so the pane
// that holds the description scrolls the comment's block under its held line (both measured in the window) and the
// card wears its accent outline. The real ReviewDescription under the native stand-in.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { act, create, createElement, type Rendered, type TestNode } from "./support/render";

const { ReviewDescription, RevealContext, landOn } = await import("../client/pr-review");
const { scrollToView } = await import("../client/pr-detail");
const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown } };

const KEY = "acme/app#4417";
const ACCENT = "#3366ff";
const colors = new Proxy({}, { get: (_t, k) => (k === "accent" ? ACCENT : "#888888") });
const BODY = "Adds a retry budget to the webhook sender.\n\nA burst of failures now backs off for a minute before the next try.";
const at = 1_765_000_000_000;
const comment = (id: string, exact: string, found: boolean) => ({ id, quote: { exact, prefix: "", suffix: "" }, body: "Why a minute?", at, by: "developer", found });
rpc.reply = name => name === "follow.pr-review"
  ? { key: KEY, summary: "", head: "abc123", onGithub: 0, comments: [comment("c1", "backs off for a minute", true), comment("c2", "an old sentence", false)] } : null;

const clients: QueryClient[] = [];
test.after(() => { for (const c of clients) c.clear(); });

test("a landed comment on a phone scrolls its block into view through the pane, and its card is outlined", async () => {
  const revealed: unknown[] = [];
  let r!: Rendered;
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } }); clients.push(client);
  // Each host view's ref is a stand-in that says which block it draws.
  const mock = (el: { props: Record<string, any> }) => ({ block: el.props.dataSet?.reviewBlock ?? (el.props.collapsable === false ? "view" : null) });
  await act(async () => {
    r = create(createElement(QueryClientProvider, { client },
      createElement(RevealContext.Provider, { value: (v: unknown) => { revealed.push(v); } },
        createElement(ReviewDescription, { ctx: { theme: { colors }, compact: true, openLink() {} }, s: { key: KEY, repo: "acme/app", number: 4417, headSha: "abc123" }, body: BODY, style: {}, files: 2 }))), { createNodeMock: mock });
  });
  await act(async () => { await new Promise(res => setTimeout(res, 0)); });
  const card = (id: string) => r.root.find((n: TestNode) => n.props.nativeID === `follow-up-review-${id}` && typeof n.type === "string");
  assert.notEqual(card("c1").props.style.borderColor, ACCENT, "no outline before the landing");

  await act(async () => { landOn({ key: KEY, id: "c1" }); });
  assert.deepEqual(revealed, [{ block: "1" }], "the second paragraph (the quote's block) scrolls into view");
  assert.equal(card("c1").props.style.borderColor, ACCENT, "its card wears the accent outline");

  // A comment whose text is gone lands on the cards at the end, which say so (plus the toast).
  await act(async () => { landOn({ key: KEY, id: "c2" }); });
  assert.equal(revealed.length, 2);
  assert.deepEqual(revealed[1], { block: "view" }, "the gone cards' group scrolls into view");

  // Pressing the same quote again lets go of the mark and scrolls nowhere.
  await act(async () => { landOn({ key: KEY, id: "c2" }); });
  assert.equal(revealed.length, 2);
  await act(() => r.unmount());
});

test("scrollToView puts the target the given gap under the scroller's top, from where it has scrolled", () => {
  const calls: { y: number; animated?: boolean }[] = [];
  const root = { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => cb(0, 100, 0, 0), scrollTo: (o: { y: number; animated?: boolean }) => { calls.push(o); } };
  // The block sits 640 px down the window; the pane's top is at 100 and it has scrolled 220; the held line is 49 + 8.
  scrollToView(root, { measureInWindow: cb => cb(0, 640, 0, 0) }, 220, 57);
  assert.deepEqual(calls, [{ y: 220 + 640 - 100 - 57, animated: true }]);
  // Never above the top.
  scrollToView(root, { measureInWindow: cb => cb(0, 120, 0, 0) }, 0, 57);
  assert.equal(calls[1]!.y, 0);
});

test("the Pull requests pane gives the description its scroller", async () => {
  const { readFile } = await import("node:fs/promises");
  const prs = await readFile(new URL("../client/prs.tsx", import.meta.url), "utf8");
  assert.match(prs, /<RevealContext\.Provider value=\{reveal\}><PrDetailBody/, "the pane's PR detail is wrapped in its reveal");
  const detail = await readFile(new URL("../client/pr-detail.tsx", import.meta.url), "utf8");
  assert.match(detail, /scrollToView\(root, target, scrollY\.current/, "the section jumps share the same measure");
});
