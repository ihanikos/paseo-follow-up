// A line of code held on a phone, with its Comment button (a-comment-on-code-goes-with-the-review, invariant 1465.6): the
// button is there only while the line's number is counted in the diff on screen, and in the app the line is marked with it. Invented data.
import test, { mock, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { QueryClientProvider } from "@tanstack/react-query";

const host = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: any) => unknown } };
const { useLineNotes } = await import("../client/line-notes");
const { FilesAll, patchAllKey } = await import("../client/pr-files-all");
const { HOLD_MS } = await import("../client/line-press");
const { forgetKept, readKept } = await import("../client/kept");

const KEY = "acme/app#4417", PATCH = "@@ -1,3 +1,3 @@\n function cap() {\n-return 40;\n+return limit;\n done();";
const FILES = [{ path: "a.ts", additions: 1, deletions: 1, change: "modified" }], PATHS = new Set(["a.ts"]);
const review = { key: KEY, summary: "", head: "", comments: [], onGithub: 0, onCode: true };
type At = { headSha: string; base: string };

/** The PR's files in the phone app, as its page draws them. */
async function phone(t: TestContext) {
  forgetKept(); host.rpc.reply = (_, input) => ({ path: input.path, patch: PATCH });
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } }), ctx = { theme, compact: true } as never;
  const Page = ({ at }: { at: At }) => {
    const s = { key: KEY, repo: "acme/app", url: "", ...at }, notes = useLineNotes({ ctx, s: s as never, review: review as never, act: (async () => undefined) as never, files: PATHS, open: true });
    return createElement(FilesAll, { ctx, s, files: FILES, tree: [], filter: null, layout: "one", width: 390, closed: new Set(), onFolder: () => {}, threads: notes.threads, thread: notes.draw, writing: notes.press });
  };
  const draw = (at: At) => { client.setQueryData(patchAllKey({ key: KEY, ...at }, "a.ts"), { path: "a.ts", head: at.headSha, patch: PATCH }); return createElement(QueryClientProvider, { client }, createElement(Page, { at })); };
  const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise(done => setImmediate(done)); }); };
  let r!: Rendered; await act(async () => { r = create(draw({ headSha: "sha1", base: "main" })); }); await settle(); t.after(() => act(() => r.unmount()));
  const text = (n: TestNode | string): string => typeof n === "string" ? n : n.children.map(text).join("");
  const button = (name: string) => r.root.findAll(n => typeof n.type === "string" && !!n.props.accessibilityRole && text(n).startsWith(name), { deep: false })[0];
  return {
    settle, to: async (at: At) => { await act(async () => { r.update(draw(at)); }); await settle(); },
    hold: async (code: string) => {
      const line = r.root.findAll(n => typeof n.type === "string" && !!n.props.onTouchStart && text(n).includes(code))[0]!; assert.ok(line, `${code} is drawn`);
      mock.timers.enable({ apis: ["setTimeout"] }); try { await act(async () => { line.props.onTouchStart({ nativeEvent: { pageX: 0, pageY: 0 } }); mock.timers.tick(HOLD_MS + 1); }); } finally { mock.timers.reset(); } await settle();
    },
    offered: () => !!button("Comment"),
    /** The code of the lines that are marked. */ marked: () => r.root.findAll(n => typeof n.type === "string" && n.props.pointerEvents === "none" && n.props.style?.borderLeftWidth === 3).map(n => { let up = n.parent!; while (typeof up.type !== "string") up = up.parent!; return text(up); }),
    press: async (name: string) => { const b = button(name); assert.ok(b, name); await act(async () => { let n: TestNode | null = b; while (n && !n.props.onPress && !n.props.onClick) n = n.parent; (n!.props.onPress ?? n!.props.onClick)({ stopPropagation() {}, preventDefault() {} }); }); await settle(); },
  };
}
const box = () => (readKept(`pr-review:${KEY}:line-box`, null) as { line: { line: number; base?: string } } | null)?.line;

test("a deleted line held on a phone is offered only while the PR's base is the one it was counted in", async t => {
  const p = await phone(t); await p.hold("return 40;"); assert.ok(p.offered());
  await p.to({ headSha: "sha1", base: "release" }); assert.equal(p.offered(), false, "its number is another line's now");
  await p.hold("return 40;"); await p.press("Comment"); assert.equal(box()?.base, "release");
});
test("a line that is there now keeps its offer when only the base changes, and loses it with a push", async t => {
  const p = await phone(t); await p.hold("return limit;"); await p.to({ headSha: "sha1", base: "release" }); assert.ok(p.offered());
  await p.to({ headSha: "sha2", base: "release" }); assert.equal(p.offered(), false);
});
test("in the phone app the held line is marked until Cancel, Comment or a push", async t => {
  const p = await phone(t), one = (l: string[]) => { assert.equal(l.length, 1); assert.match(l[0]!, /return limit;$/); };
  assert.deepEqual(p.marked(), []); await p.hold("return limit;"); one(p.marked());
  await p.press("Cancel"); assert.deepEqual(p.marked(), []); assert.equal(p.offered(), false);
  await p.hold("return limit;"); one(p.marked()); await p.to({ headSha: "sha2", base: "main" }); assert.deepEqual(p.marked(), []);
  await p.hold("return limit;"); one(p.marked()); await p.press("Comment"); assert.deepEqual(p.marked(), []); assert.equal(box()?.line, 2);
});
