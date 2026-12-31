// Two windows of one browser may stand on two commits of a PR, and share the box that is open and its words
// (`hearing-writes-nothing`, invariant 1465.7): what one hears of the other it draws on its own lines and never writes, or
// they would answer each other without end. Invented data only (acme/app #4417).
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { lineNow } from "../server/line-moves";
import type { CodeLine } from "../shared/pr-review";

const disk = new Map<string, string>(), g = globalThis as { localStorage?: unknown; addEventListener?: unknown }; let writes: string[] = [], hear: (e: { key: string | null }) => void = () => undefined;
g.localStorage = { get length() { return disk.size; }, key: (i: number) => [...disk.keys()][i] ?? null, getItem: (k: string) => disk.get(k) ?? null, removeItem: (k: string) => { writes.push(`- ${k}`); disk.delete(k); }, setItem: (k: string, v: string) => { writes.push(`+ ${k}`); disk.set(k, v); } };
g.addEventListener = (name: string, f: typeof hear) => { if (name === "storage") hear = f; };
const host = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: any) => unknown } };
const { useLineNotes } = await import("../client/line-notes"), { draftKey } = await import("../client/open-words"), { forgetKept } = await import("../client/kept");

const KEY = "acme/app#4417", AT = "follow-up:written:", BOX = `pr-review:${KEY}:line-box`, C = "c1@kiln";
const FILES: Record<string, string[]> = { sha1: ["// Limits.", "function cap() {", "return 40;", "done();"], sha2: ["// Limits.", "import x;", "const y = 1;", "function cap() {", "return 40;", "done();"] };
const on = (head: string, code = "return 40;"): CodeLine => ({ path: "a.ts", side: "new", line: FILES[head]!.indexOf(code) + 1, code: [code], head });
/** The other window writes these, null: clears them; the browser tells this one. */
const other = (all: Record<string, unknown>) => act(async () => { for (const [k, v] of Object.entries(all)) { if (v === null) disk.delete(AT + k); else disk.set(AT + k, JSON.stringify(v)); hear({ key: AT + k }); } });
const typed = (line: CodeLine, words: string, more: { id?: string; was?: string } = {}) => { const { id, ...of } = more, box = { line, ...(id ? { id } : {}) }; return { [draftKey(KEY, box)]: { words, code: null, line, ...of }, [BOX]: box }; };

/** This window: the PR's page on commit `head`. `files`: what the PR changes there; `comments`: what waits in its review. */
async function page(t: TestContext, head: string, o: { files?: string[]; comments?: object[]; client?: ReturnType<typeof testQueryClient> } = {}) {
  const p = { asked: 0 }; host.rpc.reply = (name, i) => { if (name === "follow.pr-line-now") { p.asked++; return { first: lineNow(FILES[i.was]!, FILES[i.now]!, i.from, i.line - i.from + 1) }; } assert.equal(name, "follow.pr-patch"); return { path: i.path, head, patch: `@@ -0,0 +1,${FILES[head]!.length} @@\n${FILES[head]!.map(x => `+${x}`).join("\n")}` }; };
  const client = o.client ?? testQueryClient({ defaultOptions: { queries: { retry: false } } }), s = { key: KEY, headSha: head, repo: "acme/app" }, files = new Set(o.files ?? ["a.ts"]), added: any[] = [];
  const review = { key: KEY, summary: "", head: "", comments: o.comments ?? [], onGithub: 0, onCode: true, host: "kiln" }; let lines!: ReturnType<typeof useLineNotes>, r!: Rendered;
  const Probe = () => { lines = useLineNotes({ ctx: { theme, compact: false } as never, s: s as never, review: review as never, act: (async (a: never) => { added.push(a); return { review }; }) as never, files, open: true }); return createElement("View", null, ...lines.threads.map(x => createElement("View", { key: x.id }, lines.draw(x)))); };
  const rest = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise(done => setImmediate(done)); }); };
  await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(Probe, null)), { createNodeMock: () => null } as never); }); await rest(); let up = true; const close = () => { if (up) act(() => r.unmount()); up = false; }; t.after(close);
  const field = () => r.root.findAll(n => n.type === "TextInput")[0];
  return Object.assign(p, { client, added, rest, close, /** The line its open box stands under, and what it says. */ shows: () => [lines.threads.find(x => field() && x.comments[0]!.at === Infinity)?.line, field()?.props.value], type: async (v: string) => { await act(async () => { field()!.props.onChangeText(v); }); await rest(); },
    add: async () => { const b = r.root.findAll(n => n.type === "Pressable" && n.findAll(x => x.type === "Text" && x.children.includes("Add to review")).length > 0).at(-1)!; await act(async () => { b.props.onPress({ stopPropagation() {} }); }); await rest(); } });
}
/** The app is closed and opened: only what is on disk is left. */
const reload = () => { for (const k of [...disk.keys()]) hear({ key: k }); };
const fresh = () => { forgetKept(); disk.clear(); writes = []; };

for (const [mine, theirs, line] of [["sha2", "sha1", 5], ["sha1", "sha2", 3]] as const) test(`hearing-writes-nothing: this window is on ${mine}, the other one writes in a box on ${theirs}`, async t => {
  fresh(); const p = await page(t, mine); await other(typed(on(theirs), "Why 40?")); await p.rest(); assert.deepEqual(p.shows(), [line, "Why 40?"], "on its own code, with the words"); assert.equal(p.asked, 1);
  await other(typed(on(theirs), "Why 40, not 60?")); await p.rest(); assert.deepEqual(p.shows(), [line, "Why 40, not 60?"]);
  assert.equal(p.asked, 1, "asked once where that line is"); assert.deepEqual(writes, []);
  await p.type("Why 40, not 60 here?"); assert.equal(JSON.parse(disk.get(AT + draftKey(KEY, { line: on(theirs) }))!).words, "Why 40, not 60 here?", "typed on here, the other window has it too"); assert.equal([...disk.keys()].filter(k => k.includes(":line:")).length, 1);
  await p.add(); assert.deepEqual(p.added.map(a => [a.op, a.body, a.line.line, a.head]), [["add", "Why 40, not 60 here?", line, mine]], "added on the commit this window shows"); assert.deepEqual([...disk.keys()], []);
});
test("hearing-writes-nothing: an open box with nothing typed in it is drawn on this window's lines, and typed in there", async t => {
  fresh(); const p = await page(t, "sha2"), line = on("sha1"); await other({ [BOX]: { line } }); await p.rest(); assert.deepEqual(p.shows(), [5, ""]); assert.deepEqual(writes, []); assert.equal(p.asked, 1);
  await p.type("Why 40?"); assert.equal(JSON.parse(disk.get(AT + draftKey(KEY, { line }))!).words, "Why 40?"); await other({ [BOX]: null }); assert.deepEqual(p.shows(), [undefined, undefined], "put away there: it is here too");
});
test("hearing-writes-nothing: a box this window can't draw stays open in the other one", async t => {
  fresh(); let p = await page(t, "sha1", { files: ["b.ts"] }); await other(typed(on("sha2"), "Why 40?")); await p.rest(); assert.deepEqual(p.shows(), [undefined, undefined]); assert.deepEqual(writes, [], "its file isn't in the PR here"); p.close();
  // The comment being changed was added over there, and this window's review is from before it.
  fresh(); p = await page(t, "sha1"); await other({ [BOX]: { line: on("sha1"), id: C } }); await p.rest(); assert.deepEqual(p.shows(), [undefined, undefined]); assert.deepEqual(writes, []); p.close();
  // The other window changes the comment's newest words; this one still knows the ones before.
  fresh(); p = await page(t, "sha1", { comments: [{ id: C, body: "Before.", at: 1, by: "developer", line: on("sha1") }] }); await other(typed(on("sha1"), "Newest, and more.", { id: C, was: "Newest." })); await p.rest(); assert.equal(p.shows()[1], "Newest, and more."); assert.deepEqual(writes, []);
});
test("words in an open box go along with their code after a push, and a page closed before anything is typed finds them there again", async t => {
  fresh(); let p = await page(t, "sha1"); await other(typed(on("sha1"), "Why 40?")); await p.rest(); assert.deepEqual(p.shows(), [3, "Why 40?"]); p.close();
  p = await page(t, "sha2"); assert.deepEqual(p.shows(), [5, "Why 40?"]); assert.equal(p.asked, 1); p.close();
  p = await page(t, "sha2", { client: p.client }); assert.deepEqual(p.shows(), [5, "Why 40?"], "drawn again"); assert.equal(p.asked, 0, "the worker said it already"); p.close();
  reload(); p = await page(t, "sha2"); assert.deepEqual(p.shows(), [5, "Why 40?"], "the app opened again"); assert.deepEqual(writes, [], "a move is only drawn");
  await p.type("Why 40, not 60?"); p.close(); reload(); p = await page(t, "sha2"); assert.deepEqual(p.shows(), [5, "Why 40, not 60?"]); p.close(); reload(); p = await page(t, "sha1"); assert.deepEqual(p.shows(), [3, "Why 40, not 60?"], "on the older commit too");
});
