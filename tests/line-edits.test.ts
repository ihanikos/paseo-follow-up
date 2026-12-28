// A comment on code that is being changed (`a-comment-says-what-it-changes`, invariant 1465.6): what was typed is saved only
// over the words it was made from, on the lines that were picked for it, closed and opened again or not. Invented data only.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReviewAct } from "../shared/pr-review";

const host = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: any) => unknown } };
const { useLineNotes } = await import("../client/line-notes");
const { forgetKept, readKept } = await import("../client/kept");
const { putAway } = await import("../client/open-words");

const KEY = "acme/app#4417", CODE = ["function cap() {", "return 40;", "done();", "}"], C = "c1@kiln", BOX = `pr-review:${KEY}:line-box`;
type Open = { line: { line: number; from?: number }; id?: string; own?: true } | null;
/** The PR's page with one comment waiting on line 2, as `body` says it. */
async function page(t: TestContext, body: string) {
  forgetKept(); host.rpc.reply = (name, input) => { if (name === "follow.pr-review") return review(body); assert.equal(name, "follow.pr-patch"); return { path: input.path, head: "sha1", patch: `@@ -0,0 +1,4 @@\n${CODE.map(x => `+${x}`).join("\n")}` }; };
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } }), s = { key: KEY, headSha: "sha1", repo: "acme/app" }, files = new Set(["a.ts"]), wrote: Omit<ReviewAct, "key">[] = [];
  const review = (b: string) => ({ key: KEY, summary: "", head: "", onGithub: 0, onCode: true, host: "kiln", comments: [{ id: C, body: b, at: 1, by: "developer", line: { path: "a.ts", side: "new", line: 2, code: ["return 40;"], head: "sha1" } }] });
  let now = review(body), lines!: ReturnType<typeof useLineNotes>, r!: Rendered;
  const Probe = ({ v }: { v: object }) => { lines = useLineNotes({ ctx: { theme, compact: false } as never, s: s as never, review: v as never, act: (async (a: never) => { wrote.push(a); }) as never, files, open: true }); return createElement("View", null, ...lines.threads.map(x => createElement("View", { key: x.id }, lines.draw(x)))); };
  const tree = () => createElement(QueryClientProvider, { client }, createElement(Probe, { v: now }));
  const rest = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise(done => setImmediate(done)); }); };
  await act(async () => { r = create(tree(), { createNodeMock: () => null } as never); }); await rest(); t.after(() => act(() => r.unmount()));
  const press = async (title: string) => { const b = r.root.findAll(n => n.type === "Pressable" && (n.props.accessibilityLabel === title || n.findAll(x => x.type === "Text" && x.children.includes(title)).length > 0)).at(-1); assert.ok(b, `a button "${title}"`); await act(async () => { b.props.onPress({ stopPropagation() {} }); }); await rest(); };
  const fields = () => r.root.findAll(n => n.type === "TextInput");
  return { press, wrote, fields, box: () => readKept<Open>(BOX, null), type: async (v: string, at = 0) => { await act(async () => { fields()[at]!.props.onChangeText(v); }); await rest(); },
    /** The lines picked in the code while the box is open. */ pick: async (from: number, line: number) => { await act(async () => { (lines.press as unknown as { open(p: object, m: boolean): void }).open({ path: "a.ts", side: "new", line, ...(from < line ? { from } : {}), code: CODE.slice(from - 1, line) }, true); }); await rest(); },
    close: async () => { await act(async () => { lines.press!.close(); }); await rest(); },
    /** The comment as it is by now, changed on another computer. */ says: async (b: string) => { now = review(b); await act(async () => { r.update(tree()); }); await rest(); } };
}

test("a comment being changed goes to other lines, then it is changed elsewhere: nobody's words are saved over", async t => {
  const p = await page(t, "Why 40?"); await p.press("Edit"); await p.type("Why 40, and not 60?"); await p.pick(2, 3); await p.close(); await p.says("Never mind the 40.");
  const [left] = putAway(KEY, null); assert.ok(left); assert.equal(left.box.id, undefined, "what was typed is a comment of its own by now"); assert.equal((readKept(left.key, null) as { words: string } | null)?.words, "Why 40, and not 60?");
  await p.press("Edit"); assert.equal(p.fields()[0]!.props.value, "Never mind the 40."); assert.deepEqual(p.wrote, []);
});
test("the lines picked for a comment being changed are there when it is opened again, and are saved with it", async t => {
  const p = await page(t, "Too low.\n\n```suggestion\nreturn 60;\n```"); await p.press("Edit"); await p.type("return 50;"); await p.pick(2, 3); await p.close(); await p.press("Edit");
  assert.deepEqual([p.box()?.line.from, p.box()?.line.line, p.box()?.id], [2, 3, C]); assert.equal(p.fields()[0]!.props.value, "return 50;\ndone();");
  await p.press("Save"); assert.equal(p.wrote.length, 1); const [w] = p.wrote; assert.deepEqual([w!.op, w!.id, w!.line?.from, w!.line?.line, w!.head], ["edit", C, 2, 3, "sha1"]); assert.match(w!.body!, /return 50;\ndone\(\);/);
});
test("opened to change it and nothing typed: it says what the comment says by now, and Save puts nothing old back", async t => {
  const p = await page(t, "Why 40?"); await p.press("Edit"); await p.says("Never mind the 40."); assert.equal(p.fields()[0]!.props.value, "Never mind the 40.");
  await p.press("Save"); assert.deepEqual(p.wrote.map(w => [w.body, w.was]), [["Never mind the 40.", "Never mind the 40."]]);
});
