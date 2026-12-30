// A comment on code that is being changed (`a-comment-says-what-it-changes`, invariant 1465.6): what was typed is saved only
// over the words it was made from, on the lines that were picked for it, closed and opened again or not. Invented data only.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { until } from "./support/until";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReviewAct } from "../shared/pr-review";

const host = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: any) => unknown } };
const { useLineNotes, WaitingReply } = await import("../client/line-notes");
const { Conversation } = await import("../client/pr-detail");
const { ReviewDescription } = await import("../client/pr-review");
const toasts = await import("../client/toast-store");
const { forgetKept, readKept, writeKept } = await import("../client/kept");
const { draftKey, editing, editKey, openBox, putAway, typedIn } = await import("../client/open-words");

const KEY = "acme/app#4417", CODE = ["function cap() {", "return 40;", "done();", "}"], C = "c1@kiln", BOX = `pr-review:${KEY}:line-box`;
type Open = { line: { line: number; from?: number }; id?: string; own?: true } | null;
/** The PR's page with one comment waiting on line 2, as `body` says it. */
async function page(t: TestContext, body: string, compact = false) {
  forgetKept(); host.rpc.reply = (name, input) => { if (name === "follow.pr-review") return review(body); if (name === "follow.pr-line-now") return p.where(input.now); assert.equal(name, "follow.pr-patch"); p.reads++; return { path: input.path, head: s.headSha, patch: `@@ -0,0 +1,4 @@\n${CODE.map(x => `+${x}`).join("\n")}` }; };
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } }); let s: { key: string; headSha: string; repo: string; base?: string } = { key: KEY, headSha: "sha1", repo: "acme/app" }; const files = new Set(["a.ts"]), wrote: Omit<ReviewAct, "key">[] = [];
  const review = (b: string) => ({ key: KEY, summary: "", head: "", onGithub: 0, onCode: true, host: "kiln", comments: [{ id: C, body: b, at: 1, by: "developer", line: place ?? { path: "a.ts", side: "new", line: 2, code: ["return 40;"], head: "sha1" } }] });
  let place: object | null = null, now = review(body), lines!: ReturnType<typeof useLineNotes>, r!: Rendered;
  const Probe = ({ v }: { v: object }) => { lines = useLineNotes({ ctx: { theme, compact } as never, s: s as never, review: v as never, act: (async (a: never) => { wrote.push(a); await p.slow; return { review: now }; }) as never, files, open: true }); return createElement("View", null, ...lines.threads.map(x => createElement("View", { key: x.id }, lines.draw(x))), compact ? lines.rest : null); };
  const tree = () => createElement(QueryClientProvider, { client }, createElement(Probe, { v: now }));
  const rest = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise(done => setImmediate(done)); }); };
  await act(async () => { r = create(tree(), { createNodeMock: () => null } as never); }); await rest(); t.after(() => act(() => r.unmount()));
  const press = async (title: string) => { const b = r.root.findAll(n => n.type === "Pressable" && (n.props.accessibilityLabel === title || n.findAll(x => x.type === "Text" && x.children.includes(title)).length > 0)).at(-1); assert.ok(b, `a button "${title}"`); await act(async () => { b.props.onPress({ stopPropagation() {} }); }); await rest(); };
  const fields = () => r.root.findAll(n => n.type === "TextInput");
  const p = { /** Patches read. */ reads: 0, /** On another base, the same commit. */ on: async (base: string) => { s = { ...s, base }; await act(async () => { r.update(tree()); }); await rest(); }, /** A deleted line, pressed. */ old: async (line: number) => { await act(async () => { lines.press!.open({ path: "a.ts", side: "old", line, code: ["return 20;"] }); }); await rest(); },
    /** Where the worker finds the comment on a commit. */ where: (_: string): unknown => ({ first: null }), /** What a save waits for. */ slow: undefined as Promise<unknown> | undefined, press, wrote, fields, rest,
    /** Pushed to: the page is on that commit now. */ push: async (headSha: string) => { s = { ...s, headSha }; await act(async () => { r.update(tree()); }); await rest(); },
    /** The comment stands there by now. */ put: async (line: object) => { place = line; now = review(body); await act(async () => { r.update(tree()); }); await rest(); }, box: () => readKept<Open>(BOX, null), type: async (v: string, at = 0) => { await act(async () => { fields()[at]!.props.onChangeText(v); }); await rest(); },
    /** Code selected with the mouse, and Comment pressed. */ select: async (from: number, line: number) => { await act(async () => { lines.press!.open({ path: "a.ts", side: "new", line, ...(from < line ? { from } : {}), code: CODE.slice(from - 1, line) }, "new"); }); await rest(); },
    /** The lines picked in the code while the box is open. */ pick: async (from: number, line: number) => { await act(async () => { (lines.press as unknown as { open(p: object): void }).open({ path: "a.ts", side: "new", line, ...(from < line ? { from } : {}), code: CODE.slice(from - 1, line) }); }); await rest(); },
    /** The code pressed, no box open yet. */ write: async (line: number) => { await act(async () => { (lines.press as unknown as { open(p: object): void }).open({ path: "a.ts", side: "new", line, code: CODE.slice(line - 1, line) }); }); await rest(); },
    /** The lines painted in the code. */ lit: () => lines.press!.on, texts: () => r.root.findAll(n => n.type === "Text").map(n => n.children.filter(x => typeof x === "string").join("")),
    close: async () => { await act(async () => { lines.press!.close(); }); await rest(); },
    /** The comment as it is by now, changed on another computer. */ says: async (b: string) => { now = review(b); await act(async () => { r.update(tree()); }); await rest(); } };
  return p;
}
const gate = () => { let open!: (v?: unknown) => void; const wait = new Promise(done => { open = done; }); return { wait, open }; };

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
test("a save is slow, the box is closed and opened again: nothing is typed into what is going, and only the words that went are cleared", async t => {
  const p = await page(t, "Why 40?"), save = gate(), key = draftKey(KEY, { id: C } as never); await p.press("Edit"); await p.type("Why 40, and not 60?"); p.slow = save.wait; await p.press("Save"); assert.equal(p.wrote.length, 1);
  await p.close(); await p.press("Edit"); assert.equal(p.fields()[0]!.props.editable, false, "still being saved");
  // A page drawn anew knows nothing of that save, so more was typed there.
  writeKept(key, { ...readKept(key, {}), words: "Why 40, and not 60? Or 50?" }, null as never); save.open(); await p.rest();
  assert.equal(readKept(key, { words: "" }).words, "Why 40, and not 60? Or 50?"); assert.equal(p.box()?.id, C, "and its box stays open"); assert.equal(p.fields()[0]!.props.editable, true);
});
test("a save is slow and nothing more is typed: its words and its box go once it is there; refused, they can be typed in again", async t => {
  const p = await page(t, "Why 40?"), save = gate(); await p.press("Edit"); await p.type("Why 40, and not 60?"); p.slow = save.wait; await p.press("Save"); await p.close(); await p.press("Edit"); save.open(); await p.rest(); assert.equal(p.box(), null); assert.deepEqual(putAway(KEY, null), []);
  const no = gate(); await p.press("Edit"); await p.type("Why not 60?"); p.slow = no.wait.then(() => { throw new Error("away"); }); await p.press("Save"); await p.close(); await p.press("Edit"); no.open(); await p.rest(); assert.equal(p.fields()[0]!.props.editable, true); assert.equal(p.fields()[0]!.props.value, "Why not 60?");
});
test("where a comment is on an older commit comes late: it never goes over the newer place, found or picked by hand", async t => {
  const p = await page(t, "Why 40?"), old = gate(), at = (line: number, head: string) => ({ path: "a.ts", side: "new", line, code: ["return 40;"], head });
  p.where = now => now === "sha2" ? old.wait.then(() => ({ first: 2 })) : { first: 2 }; await p.push("sha2"); assert.equal(p.wrote.length, 0); await p.push("sha3"); assert.deepEqual(p.wrote.map(w => [w.op, w.line?.line]), [["edit", 2]]);
  await p.put(at(2, "sha3")); old.open(); await p.rest(); assert.deepEqual(p.wrote.map(w => [w.op, w.line?.line]), [["edit", 2]], "the one for sha2 is dropped");
  const slow = gate(); p.where = () => slow.wait.then(() => ({ first: 2 })); await p.push("sha4"); await p.put({ ...at(3, "sha4"), code: ["done();"] }); slow.open(); await p.rest(); assert.equal(p.wrote.length, 1, "put on line 3 by hand meanwhile");
});
test("a comment on a deleted line says which base it was counted on; after another one it waits until a line is picked", async t => {
  const p = await page(t, "Why 40?"); await p.on("feat/pay 0"); await p.old(2); await p.type("This was right."); await p.press("Add to review"); assert.equal(p.wrote[0]!.line!.base, "feat/pay 0");
  // As the worker shows it once the base is another one (`onBase`).
  const reads = p.reads; await p.put({ path: "a.ts", side: "old", line: 2, code: ["return 20;"], head: "sha1-", base: "feat/pay 0" }); await p.on("main 1"); assert.ok(p.reads > reads, "the patch is another one"); assert.equal(p.wrote.length, 1, "it isn't moved by itself");
  await p.press("Put it on another line"); await p.old(3); const w = p.wrote[1]!; assert.deepEqual([w.op, w.id, w.line!.line, w.line!.base, w.head], ["edit", C, 3, "main 1", "sha1"]);
});
for (const which of ["an answer on GitHub", "one that waits for the review"]) test(`a reply is slow to go, and more is typed where it is drawn anew: only what went is cleared (${which})`, async t => {
  for (const more of [true, false]) {
    forgetKept(); const go = gate(), ctx = { theme, compact: false, now: 0, openLink() {} }, asks = which === "an answer on GitHub", n = { id: "r1@kiln", reply: "PRRT_1", body: "Yes.", at: 1, by: "developer", found: true }; let sent = 0;
    const key = asks ? `prs:${KEY}:PRRT_1:reply` : editKey(KEY, n), words = () => asks ? readKept(key, "") : readKept<{ words: string } | null>(key, null)?.words ?? "", put = (w: string) => asks ? writeKept(key, w, "") : writeKept(key, { words: w, was: n.body, thread: n.reply }, null as never);
    put("Yes, per client."); writeKept(asks ? `${key}ing` : editing(n.id), true, false);
    const thread = { id: "PRRT_1", path: "a.ts", line: 2, resolved: false, outdated: false, canReply: true, canResolve: true, canUnresolve: true, more: 0, comments: [{ id: "x", author: "rin-q", body: "Why 40?", at: 1, url: "" }] };
    const slow = async () => { sent++; await go.wait; }; host.rpc.reply = async name => { assert.equal(name, "follow.pr-thread"); await slow(); return { thread }; };
    const s = { key: KEY, headSha: "sha1", repo: "acme/app", number: 4417, url: "", updatedAt: 0 }, detail = { key: KEY, files: [], threads: [thread], threadsTotal: 1, threadsCursor: null, reviews: [] };
    let r!: Rendered; await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, asks ? createElement(Conversation, { ctx, s, detail, queryKey: ["d"] }) : createElement(WaitingReply, { ctx, k: KEY, n, act: slow, redraw() {} })), { createNodeMock: () => null } as never); });
    const title = asks ? "Reply" : "Save", b = r.root.findAll(x => x.type === "Pressable" && (x.props.accessibilityLabel === title || x.findAll(y => y.type === "Text" && y.children.includes(title)).length > 0)).at(-1); assert.ok(b, title);
    try {
    const rest = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise(done => setImmediate(done)); }); }; await act(async () => { b.props.onPress({ stopPropagation() {} }); }); await rest(); assert.equal(sent, 1);
    if (more) put("Yes, per client. And per key."); go.open(); await rest(); assert.equal(words(), more ? "Yes, per client. And per key." : "");
    } finally { await act(() => r.unmount()); }
  }
});
test("a reply is slow to go, the page is closed and opened again: once it is there its box is empty and closed, so it can't go twice", async t => {
  forgetKept(); const go = gate(), thread = { id: "PRRT_1", path: "a.ts", line: 2, resolved: false, outdated: false, canReply: true, canResolve: true, canUnresolve: true, more: 0, comments: [{ id: "x", author: "rin-q", body: "Why 40?", at: 1, url: "" }] };
  let sent = 0; host.rpc.reply = async name => { assert.equal(name, "follow.pr-thread"); sent++; await go.wait; return { thread }; };
  const show = async () => { let r!: Rendered; await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(Conversation, { ctx: { theme, compact: false, now: 0, openLink() {} }, s: { key: KEY, headSha: "sha1", repo: "acme/app", number: 4417, url: "", updatedAt: 0 }, detail: { key: KEY, files: [], threads: [thread], threadsTotal: 1, threadsCursor: null, reviews: [] }, queryKey: ["d"] })), { createNodeMock: () => null } as never); }); return r; };
  const press = (r: Rendered) => act(async () => { r.root.findAll(x => x.type === "Pressable" && x.findAll(y => y.type === "Text" && y.children.includes("Reply")).length > 0).at(-1)!.props.onPress({ stopPropagation() {} }); }), field = (r: Rendered) => r.root.findAll(n => n.type === "TextInput")[0];
  let r = await show(); try {
  await press(r); await act(async () => { field(r)!.props.onChangeText("Yes, per client."); }); await press(r); assert.equal(sent, 1); await act(() => r.unmount());
  r = await show(); assert.equal(field(r)?.props.value, "Yes, per client.", "nobody has it yet"); go.open(); for (let i = 0; i < 8; i++) await act(async () => { await new Promise(done => setImmediate(done)); }); assert.ok(!field(r), "its box is closed");
  } finally { await act(() => r.unmount()); }
});
test("an Add is on its way: a press on other code, more lines or a push doesn't move its box, so what is typed next goes once", async t => {
  const p = await page(t, "Never mind."), add = gate(); await p.write(4); await p.type("Why here?"); p.slow = add.wait; await p.press("Add to review"); await p.pick(1, 1); assert.equal(p.box()?.line.line, 4);
  p.where = now => ({ first: now === "sha2" ? 1 : null }); await p.push("sha2"); assert.equal(p.box()?.line.line, 4); add.open(); await p.rest();
  assert.equal(p.box(), null); assert.deepEqual(putAway(KEY, null), []); assert.deepEqual(p.wrote.filter(w => w.op === "add").map(w => [w.line!.line, w.head]), [[4, "sha1"]]);
  const b = await page(t, "Never mind."), no = gate(); await b.write(4); await b.type("Why here?"); b.slow = no.wait.then(() => { throw new Error("away"); }); await b.press("Add to review"); await b.pick(1, 1); no.open(); await b.rest(); await b.pick(1, 1);
  assert.equal(b.box()?.line.line, 1, "refused: it can be moved again"); assert.equal(b.fields()[0]!.props.value, "Why here?");
});
test("on a phone the lines can't be made more or fewer while the Add is on its way", async t => {
  const p = await page(t, "Never mind.", true), add = gate(); await p.push("sha2"); // its diff is read by now
  await p.write(2); await p.press("Comment"); await p.type("Why here?"); await p.press("One line more"); assert.deepEqual([p.box()?.line.from, p.box()?.line.line], [2, 3]);
  p.slow = add.wait; await p.press("Add to review"); await p.press("One line more"); assert.equal(p.box()?.line.line, 3); add.open(); await p.rest(); assert.equal(p.box(), null); assert.deepEqual(putAway(KEY, null), []);
});
test("an open box that was moved and emptied holds no words: a verdict goes to those put away on another line", async t => {
  const p = await page(t, "Never mind."); await p.write(4); await p.type("Put away."); await p.close(); await p.write(1); await p.type("x"); await p.pick(3, 3); await p.type(""); assert.equal(openBox(KEY, [])?.words, "");
  assert.equal(putAway(KEY, p.box() as never).filter(x => typedIn(KEY, x.box)).length, 1);
});
for (const [what, n] of Object.entries({ "a comment on code": null, "a reply": { reply: "PRRT_1" }, "a comment on the description": { quote: { exact: "Caps the calls.", prefix: "", suffix: "" } } })) test(`${what} is changed, closed with Esc, deleted, and Undo is pressed: what was typed comes back with it`, async t => {
  toasts.hosts.push(1); t.after(() => { toasts.hosts.pop(); for (const x of [...toasts.toastsNow()]) toasts.dismissToast(x.id); });
  const p = await page(t, "Never mind."), id = n ? "n1@kiln" : C, keyOf = (id: string) => n && "quote" in n ? `pr-review:edit:${id}` : editKey(KEY, { id, ...n });
  const typed = { words: "Per client?", was: "Never mind.", ...(n ? "reply" in n ? { thread: n.reply } : {} : { code: null, line: { path: "a.ts", side: "new", line: 2, code: ["return 40;"], head: "sha1" } }) };
  let press = p.press; await act(async () => writeKept<object | null>(keyOf(id), typed, null));
  if (n) {
    const cm = { id, body: "Never mind.", at: 1, by: "developer", found: true, ...n }, view = { key: KEY, summary: "", head: "", onGithub: 0, onCode: true, host: "kiln", comments: [cm] }, doing = async (a: Omit<ReviewAct, "key">) => { p.wrote.push(a); return { review: view }; };
    host.rpc.reply = (name, input) => name === "follow.pr-review" ? view : name === "follow.pr-review-act" ? doing(input) : assert.fail(name);
    let r!: Rendered; const ctx = { theme, compact: false, now: 0, openLink() {} };
    await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, "reply" in n ? createElement(WaitingReply, { ctx, k: KEY, n: cm, act: doing, redraw() {} } as never) : createElement(ReviewDescription, { ctx, s: { key: KEY, headSha: "sha1", repo: "acme/app", number: 4417 }, body: "Caps the calls.", style: {} } as never)), { createNodeMock: () => null } as never); }); await p.rest(); t.after(() => act(() => r.unmount()));
    const button = (title: string) => r.root.findAll(x => x.type === "Pressable" && (String(x.props.accessibilityLabel ?? "").startsWith(title) || x.findAll(y => y.type === "Text" && y.children.includes(title)).length > 0)).at(-1);
    press = async title => { await until(async () => { await p.rest(); return !!button(title); }, title); const b = button(title)!; await act(async () => { b.props.onPress({ stopPropagation() {} }); }); await p.rest(); };
  }
  await press("Delete"); assert.equal(readKept(keyOf(id), null), null, "deleted: its words don't stay");
  const undo = toasts.toastsNow().flatMap(x => x.actions).find(a => a.label === "Undo"); assert.ok(undo, "the toast offers Undo"); await act(async () => { undo.onPress!(); }); await p.rest();
  const added = p.wrote.filter(w => w.op === "add").map(w => w.id!); assert.equal(added.length, 1); assert.notEqual(added[0], id); assert.deepEqual(readKept(keyOf(added[0]!), null), typed);
});
/** The description with one comment on its picture, and the box the open picture has for it, drawn at the same time: both change the same words. */
async function pictured(t: TestContext, compact = false, single?: true) {
  forgetKept(); toasts.hosts.push(1); t.after(() => { toasts.hosts.pop(); for (const x of [...toasts.toastsNow()]) toasts.dismissToast(x.id); });
  const src = "https://img.example/queue.png", cm = { id: "n1@kiln", body: "Why 40?", at: 1, by: "developer", found: true, image: { index: 1, alt: "Queue", src, box: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } } }, view = { key: KEY, summary: "", head: "", onGithub: 0, onCode: true, single, host: "kiln", comments: [cm] };
  const go = gate(), wrote: ReviewAct[] = [], rest = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise(done => setImmediate(done)); }); };
  host.rpc.reply = async (name, input) => { if (name === "follow.pr-review") return view; assert.equal(name, "follow.pr-review-act"); wrote.push(input); await go.wait; return { review: input.op === "remove" ? { ...view, comments: [] } : { ...view, comments: [{ ...cm, body: input.body }] } }; };
  const client = testQueryClient(), show = async (el: unknown) => { let r!: Rendered; await act(async () => { r = create(createElement(QueryClientProvider, { client }, el), { createNodeMock: () => null } as never); }); await rest(); t.after(() => act(() => r.unmount())); return r; };
  const page = await show(createElement(ReviewDescription, { ctx: { theme, compact, openLink() {} }, s: { key: KEY, headSha: "sha1", repo: "acme/app", number: 4417 }, body: `![Queue](${src})`, shown: { [src]: "data:image/png;base64,AAAA" }, style: {} } as never));
  const button = (r: Rendered, title: string) => r.root.findAll(n => n.type === "Pressable" && (n.props.accessibilityLabel === title || n.findAll(x => x.type === "Text" && x.children.includes(title)).length > 0)).at(-1), press = async (r: Rendered, title: string) => { await until(async () => { await rest(); return !!button(r, title); }, title); const b = button(r, title); assert.ok(b, `a button "${title}"`); await act(async () => { b.props.onPress({ stopPropagation() {} }); }); await rest(); };
  await press(page, "View image: Queue");
  const box = await show(page.root.findAll(n => !!n.props.draw?.composer)[0]!.props.draw.composer({ id: cm.id, box: cm.image.box, docked: false, done() {} }));
  await act(async () => { page.root.findAll(n => typeof n.props.onClose === "function" && !!n.props.draw)[0]!.props.onClose(); });
  const field = (r: Rendered) => r.root.findAll(n => n.type === "TextInput")[0], type = async (r: Rendered, v: string) => { await act(async () => { field(r)!.props.onChangeText(v); }); await rest(); };
  return { page, box, press, field, type, wrote, answer: async () => { go.open(); await rest(); }, words: () => readKept<{ words: string; was: string } | null>("pr-review:edit:n1@kiln", null) };
}
test("a comment on a picture is slow to save from the open picture, and changed again on the page: only the words that went are cleared", async t => {
  const p = await pictured(t); await p.type(p.box, "Why 40, and not 60?"); await p.press(p.box, "Save"); await p.press(p.page, "Edit"); await p.type(p.page, "Or 50?"); await p.answer();
  assert.deepEqual(p.words(), { words: "Or 50?", was: "Why 40, and not 60?" }); assert.equal(p.field(p.page)?.props.value, "Or 50?", "still open"); await p.press(p.page, "Save"); const w = p.wrote[1]!; assert.deepEqual([w.op, w.body, w.was], ["edit", "Or 50?", "Why 40, and not 60?"]); assert.equal(p.words(), null); assert.ok(!p.field(p.page));
});
test("a comment on the description is slow to save and more is typed in its box: the box stays open with it, over the words that were saved", async t => {
  const p = await pictured(t); await p.press(p.page, "Edit"); await p.type(p.page, "Why 40, and not 60?"); await p.press(p.page, "Save"); await p.type(p.page, "Why 40, and not 60? Or 50?"); await p.answer();
  assert.deepEqual(p.words(), { words: "Why 40, and not 60? Or 50?", was: "Why 40, and not 60?" }); assert.equal(p.field(p.page)?.props.value, "Why 40, and not 60? Or 50?");
});
test("a comment on a picture is deleted from the open picture while it is changed on the page: Undo brings back what was typed", async t => {
  const p = await pictured(t); await p.press(p.page, "Edit"); await p.press(p.box, "Delete"); await p.type(p.page, "Or 50?"); await p.answer(); assert.equal(p.words(), null);
  const undo = toasts.toastsNow().flatMap(x => x.actions).find(a => a.label === "Undo"); assert.ok(undo, "the toast offers Undo"); await act(async () => { undo.onPress!(); }); await p.answer();
  const { op, id, box } = p.wrote[1]!; assert.equal(op, "add"); assert.ok(box); assert.equal(readKept<{ words: string } | null>(`pr-review:edit:${id}`, null)?.words, "Or 50?");
});
test("a new comment on the description is slow to add, its box is closed and opened again: what is typed there since stays", async t => {
  const p = await pictured(t, true), hold = () => act(async () => { p.page.root.findAll(n => typeof n.props.onLongPress === "function")[0]!.props.onLongPress(); }), open = async () => { await hold(); await p.press(p.page, "Comment on this"); };
  await open(); await p.type(p.page, "Why here?"); await p.press(p.page, "Add to review"); assert.equal(p.wrote[0]!.op, "add"); await act(async () => { p.field(p.page)!.props.onKeyPress({ nativeEvent: { key: "Escape" } }); });
  await open(); await p.type(p.page, "Why here? Or there?"); await p.answer(); assert.equal(p.field(p.page)?.props.value, "Why here? Or there?", "its box stays open");
});
for (const [saved, deleted] of [["box", "page"], ["page", "box"]] as const) test(`a comment on a picture is saved in the ${saved === "box" ? "open picture" : "page"} and deleted in the other before the answer: Undo brings back the words that were saved`, async t => {
  const p = await pictured(t); if (saved === "page") await p.press(p.page, "Edit"); await p.type(p[saved], "Why 40, and not 60?"); await p.press(p[saved], "Save"); await p.press(p[deleted], deleted === "page" ? "Delete" : "Delete"); await p.answer();
  const undo = toasts.toastsNow().flatMap(x => x.actions).find(a => a.label === "Undo"); assert.ok(undo, "the toast offers Undo"); await act(async () => { undo.onPress!(); }); await p.answer();
  assert.deepEqual(p.wrote.map(w => [w.op, w.body]), [["edit", "Why 40, and not 60?"], ["remove", undefined], ["add", "Why 40, and not 60?"]]); assert.equal(readKept(`pr-review:edit:${p.wrote[2]!.id}`, null), null);
  assert.equal(p.wrote[1]!.was, p.wrote[0]!.was, "Delete says which words were on screen"); assert.ok(p.wrote[1]!.was);
});
test("words wait in an open box and other code is selected for a comment: they stay kept on their lines, and the new box is empty", async t => {
  const p = await page(t, "Never mind."); await p.select(4, 4); await p.type("Why here?"); await p.select(1, 2); assert.deepEqual([p.box()?.line.from, p.box()?.line.line, p.fields()[0]!.props.value], [1, 2, ""]);
  await p.type("And here?"); assert.deepEqual(putAway(KEY, p.box() as never).map(x => x.box.line.line), [4]); await p.select(4, 4); assert.equal(p.fields()[0]!.props.value, "Why here?", "selected again they are there");
});
test("the box for selected code stands on exactly the lines selected, whatever waits on the same last line", async t => {
  const at = (b: { line: { line: number; from?: number } } | null) => b && [b.line.from ?? b.line.line, b.line.line], words = (p: { fields(): { props: Record<string, any> }[] }) => p.fields()[0]!.props.value;
  for (const [first, then] of [[[4, 4], [2, 4]], [[2, 4], [4, 4]]] as [number, number][][] as [[number, number], [number, number]][]) {
    const p = await page(t, "Never mind."); await p.select(...first); await p.type("First."); await p.select(...then); assert.deepEqual([at(p.box()), words(p)], [then, ""]); await p.type("Second.");
    await p.select(...first); assert.deepEqual([at(p.box()), words(p)], [first, "First."], "the same lines again"); await p.select(...then); assert.deepEqual([at(p.box()), words(p)], [then, "Second."]);
    await p.select(3, 4); assert.deepEqual([at(p.box()), words(p)], [[3, 4], ""], "two texts wait there already"); await p.type("Third."); await p.press("Add to review");
    const add = p.wrote.find(w => w.op === "add")!; assert.deepEqual([add.line!.from, add.line!.line, add.line!.code, add.body], [3, 4, CODE.slice(2, 4), "Third."]);
    await p.select(...then); await p.press("Add to review"); assert.deepEqual(p.wrote.filter(w => w.op === "add").map(w => [w.line!.from ?? w.line!.line, w.line!.line, w.body])[1], [...then, "Second."]);
    assert.deepEqual(putAway(KEY, null).map(x => [...at(x.box)!, readKept<{ words: string }>(x.key, null as never).words]), [[...first, "First."]], "still there on its own lines");
  }
});
test("dragged over the line numbers: the box stands on exactly those lines too, and a press on one line still brings back the words that end there", async t => {
  const p = await page(t, "Never mind."); await p.select(4, 4); await p.type("On the last."); await p.close(); await p.pick(2, 4);
  assert.deepEqual([p.box()?.line.from, p.box()?.line.line, p.fields()[0]!.props.value], [2, 4, ""]); await p.type("On all three."); await p.press("Add to review");
  const add = p.wrote.find(w => w.op === "add")!; assert.deepEqual([add.line!.from, add.line!.line, add.body], [2, 4, "On all three."]); assert.equal(putAway(KEY, null).length, 1, "the other one is still there");
  const q = await page(t, "Never mind."); await q.pick(2, 4); await q.type("On all three."); await q.close(); await q.pick(4, 4); assert.deepEqual([q.box()?.line.from, q.fields()[0]!.props.value], [2, "On all three."]);
});
test("on a phone held lines offer Comment first, and only its press opens the box; Cancel lets them go", async t => {
  const p = await page(t, "Never mind.", true); await p.write(3); assert.equal(p.box(), null, "nothing covers the code yet"); assert.equal(p.lit()?.line, 3); await p.press("Cancel"); assert.equal(p.lit(), null);
  await p.write(3); await p.write(4); assert.equal(p.lit()?.line, 4, "another line held takes its place"); await p.press("Comment"); assert.equal(p.box()?.line.line, 4); assert.equal(p.fields().length, 1); await p.type("Why here?"); await p.press("Add to review"); assert.equal(p.wrote.find(w => w.op === "add")!.body, "Why here?");
  await p.write(3); await p.push("sha2"); assert.equal(p.lit(), null, "after a push the finger points at other code");
});
test("a box for one line is a field and its buttons; several lines are named; the words' field has no border of its own", async t => {
  const p = await page(t, "Never mind."), said = () => p.texts().join("|"), look = () => Object.assign({}, ...[p.fields()[0]!.props.style].flat(5)) as Record<string, unknown>;
  await p.write(3); assert.doesNotMatch(said(), /Line 3/); assert.match(said(), /Suggest a change/); assert.equal(look().borderWidth, 0); assert.equal(p.fields()[0]!.props.placeholderTextColor, (theme as { colors: Record<string, string> }).colors.foregroundMuted); await p.close();
  await p.select(2, 3); assert.match(said(), /Lines 2–3/);
});

for (const single of [undefined, true] as const) test(`the key for Send now ${single ? "sends from" : "does nothing where the computer can't send one alone, as on GitLab, in"} every box on the description`, async t => {
  const p = await pictured(t, true, single), now = (r: Rendered) => r.root.findAll(n => n.type?.name === "SubmitScope").map(n => typeof n.props.onNow === "function");
  assert.deepEqual(now(p.box), [!!single], "the open picture's"); await p.press(p.page, "Edit"); assert.deepEqual(now(p.page), [!!single], "a waiting comment's"); await p.press(p.page, "Cancel");
  await act(async () => { p.page.root.findAll(n => typeof n.props.onLongPress === "function")[0]!.props.onLongPress(); }); await p.press(p.page, "Comment on this"); assert.deepEqual(now(p.page), [!!single], "a new one's");
});
