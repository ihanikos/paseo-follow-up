// Words typed on a line of code and put away, not added (a-comment-on-code-goes-with-the-review, invariant 1465.6): after
// a push they stand on the same code, or come back in view when it is gone; never on what is at that number now. Invented data.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { QueryClientProvider } from "@tanstack/react-query";
import { lineNow } from "../server/line-moves";
import type { CodeLine } from "../shared/pr-review";

const host = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: any) => unknown } };
const { useLineNotes } = await import("../client/line-notes");
const { draftKey, openBox, unadded } = await import("../client/open-words");
const { forgetKept, keptKeys, readKept, writeKept } = await import("../client/kept");

const KEY = "acme/app#4417", on = (line: number, code: string, head = "sha1"): CodeLine => ({ path: "a.ts", side: "new", line, code: [code], head });
const words = (l: CodeLine) => (readKept(draftKey(KEY, { line: l }), null) as { words: string } | null)?.words;
const box = () => (readKept(`pr-review:${KEY}:line-box`, null) as { line: CodeLine } | null)?.line;
const put = (l: CodeLine, text: string) => writeKept(draftKey(KEY, { line: l }), { words: text, code: null, line: l }, null as never);

/** The PR's page on commit `head`, whose a.ts is `now`, all of it in its diff; `was` on the commit before. */
async function page(t: TestContext, head: string, now: string[], was = ["function cap() {", "return 40;", "done();"]) {
  host.rpc.reply = (name, input) => { if (name === "follow.pr-line-now") { assert.deepEqual([input.was, input.now], ["sha1", head]); return { first: lineNow(was, now, input.from, input.line - input.from + 1) }; } assert.equal(name, "follow.pr-patch"); return { path: input.path, head, patch: `@@ -0,0 +1,${now.length} @@\n${now.map(x => `+${x}`).join("\n")}` }; };
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } }), s = { key: KEY, headSha: head, repo: "acme/app" }, files = new Set(["a.ts"]);
  const review = { key: KEY, summary: "", head: "", comments: [], onGithub: 0, onCode: true }; let press!: { open(p: object): void; close(): boolean };
  const Probe = () => { press = useLineNotes({ ctx: { theme, compact: false } as never, s: s as never, review: review as never, act: (async () => undefined) as never, files, open: true }).press as never; return null; };
  let r!: Rendered; const rest = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise(done => setImmediate(done)); }); };
  await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(Probe, null)), {} as never); }); await rest();
  t.after(() => act(() => r.unmount())); return { rest, open: async (line: number, code: string, at: string) => { await act(async () => { press.open({ path: "a.ts", side: "new", line, code: [code], head: at }); }); await rest(); }, close: async () => { await act(async () => { press.close(); }); await rest(); } };
}

test("words put away go along with their code after a push, and the number they were on is empty", async t => {
  forgetKept(); put(on(2, "return 40;"), "Why 40?"); const p = await page(t, "sha2", ["import x;", "const y = 1;", "function cap() {", "return 40;", "done();"]);
  assert.equal(box(), undefined, "nothing opens by itself"); assert.equal(keptKeys(`pr-review:${KEY}:line:`).length, 1);
  await p.open(2, "const y = 1;", "sha2"); assert.equal(words(box()!), undefined, "another line's"); await p.close();
  await p.open(4, "return 40;", "sha2"); assert.equal(words(box()!), "Why 40?");
});
test("words put away whose code is gone are never on what is at that number now, and a verdict goes to them first", async t => {
  forgetKept(); put(on(2, "return 40;"), "Why 40?"); const p = await page(t, "sha2", ["function cap() {", "return limit;", "done();"]);
  assert.equal(box(), undefined, "nothing opens by itself"); assert.equal(words(on(2, "return limit;", "sha2")), undefined); assert.equal(openBox(KEY, []), null, "no letter is held back for it");
  const ask = async () => { let yes = false; await act(async () => { yes = unadded(KEY, [], ((k: string) => k) as never); }); return yes; };
  assert.equal(await ask(), true); await p.rest(); assert.deepEqual(box()?.code, ["return 40;"], "its box is open, on the code it was written on"); assert.equal(await ask(), false, "the next press sends");
  await p.close(); assert.equal(words(on(2, "return 40;")), "Why 40?", "and they are kept");
});
test("two texts that come to the same line are never put together", async t => {
  forgetKept(); put(on(4, "return 40;"), "Older."); put(on(3, "return 40;", "sha2"), "Newer."); const p = await page(t, "sha2", ["// Limits.", "function cap() {", "return 40;", "done();"], ["// Limits.", "import x;", "function cap() {", "return 40;", "done();"]);
  const texts = () => keptKeys(`pr-review:${KEY}:line:`).map(k => (readKept(k, null) as any).words).sort(); assert.deepEqual(texts(), ["Newer.", "Older."]);
  await p.open(3, "return 40;", "sha2"); assert.equal(words(box()!), "Newer.", "the one written on this commit first"); await p.close();
  put(on(3, "return 40;", "sha2"), ""); await p.open(3, "return 40;", "sha2"); assert.equal(words(box()!), "Older.", "then the other"); await p.close();
});
