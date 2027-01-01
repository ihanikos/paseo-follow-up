// C comments on the selected description text wherever the description is drawn (invariant 384, docs/prs.md): the page's
// pane, or the panel beside a view, which stops its keys before they reach a listener on the document.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { act, create, createElement, type Rendered } from "./support/render";

const { Platform } = await import("./support/native/react-native.mjs" as string);
Platform.OS = "web";
const { ReviewDescription } = await import("../client/pr-review");
const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string) => unknown } };
rpc.reply = name => name === "follow.pr-review" ? { key: "acme/app#4417", summary: "", head: "abc123", onGithub: 0, comments: [] } : null;

const BODY = "Adds a retry budget to the webhook sender.";
const colors = new Proxy({}, { get: () => "#888888" });

test("C comments on the selected text in the panel beside a view, where a key stops before the document", async () => {
  type On = { t: string; f: (e: object) => void; capture: boolean };
  let on: On[] = []; const text = { parentElement: null };
  const range = { startContainer: text, startOffset: 7, endContainer: text, toString: () => "retry", setStart() {}, setEnd() {}, getBoundingClientRect: () => ({ left: 0, right: 40, top: 0, bottom: 12 }) };
  const document = { activeElement: { tagName: "DIV" }, body: {}, head: { appendChild() {} }, getElementById: () => null, createElement: () => ({ style: {}, setAttribute() {} }), querySelectorAll: () => [],
    createRange: () => ({ setStart() {}, setEnd() {}, toString: () => "Adds a " }), getSelection: () => ({ isCollapsed: false, rangeCount: 1, anchorNode: text, focusNode: text, toString: () => "retry", getRangeAt: () => range, removeAllRanges() {} }),
    addEventListener: (t: string, f: On["f"], capture = false) => { on.push({ t, f, capture: !!capture }); }, removeEventListener: (t: string, f: On["f"], capture = false) => { on = on.filter(x => !(x.t === t && x.f === f && x.capture === !!capture)); } };
  const was = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: document });
  let r!: Rendered;
  try {
    const box = { contains: () => true, textContent: BODY, getBoundingClientRect: () => ({ left: 0, top: 0, width: 600 }), querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} };
    await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(ReviewDescription, { ctx: { theme: { colors }, compact: false, openLink() {} }, s: { key: "acme/app#4417", repo: "acme/app", number: 4417, headSha: "abc123" }, body: BODY, style: {}, files: 2 } as never)), { createNodeMock: () => box }); });
    await act(async () => { await new Promise(res => setTimeout(res, 0)); });
    await act(async () => { for (const x of on.filter(x => x.t === "selectionchange")) x.f({}); });
    const composer = () => r.root.findAll(n => n.type === "TextInput").length;
    assert.equal(composer(), 0);
    let taken = false;
    await act(async () => { for (const x of on.filter(x => x.t === "keydown" && x.capture)) x.f({ key: "c", target: document.activeElement, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, preventDefault() { taken = true; }, stopPropagation() {} }); });
    assert.deepEqual([composer(), taken], [1, true]);
  } finally {
    await act(async () => { r?.unmount(); });
    if (was) Object.defineProperty(globalThis, "document", was); else delete (globalThis as { document?: unknown }).document;
  }
});

test("the review box sends the comments it shows, and keeps a summary its host couldn't take", async () => {
  const { ReviewBox } = await import("../client/pr-review");
  const pr = { key: "acme/app#4418", repo: "acme/app", headSha: "abc123", url: "https://github.com/acme/app/pull/4418", mine: false, review: true, open: true };
  const review = { key: pr.key, summary: "", head: "abc123", onGithub: 0, comments: [{ id: "c1", quote: { exact: "retry", prefix: "", suffix: "" }, body: "Why?", at: 1, by: "developer", found: true },
    { id: "c2", quote: { exact: "limit", prefix: "", suffix: "" }, body: "On its way by itself", at: 2, by: "developer", found: true, alone: { state: "held", left: 5_000 } }] };
  const acts: { op: string; shown?: string[]; summary?: string }[] = []; let up = false;
  const send = async (a: { op: string }) => { acts.push(a); if (!up) throw new Error("offline"); return { review, sent: { event: "approve", comments: 1, url: null } }; };
  const open = async () => { let r!: Rendered; await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(ReviewBox, { ctx: { theme: { colors }, compact: false, openLink() {} }, pr, review, act: send, start: "approve", onClose() {} } as never))); }); return r; };
  const field = (r: Rendered) => r.root.findAll(n => n.type === "TextInput" && n.props.placeholder === "Summary (optional)")[0]!;
  let r = await open();
  await act(async () => { field(r).props.onChangeText("Two questions."); });
  await act(async () => { field(r).props.onBlur({}); });
  await act(async () => { r.unmount(); });
  r = await open(); assert.equal(field(r).props.value, "Two questions.");
  up = true;
  await act(async () => { r.root.findAll(n => typeof n.props.onPress === "function" && n.props.title === "Submit")[0]!.props.onPress({}); });
  const { seen: _, ...sent } = acts.at(-1) as typeof acts[number] & { seen: string[] };
  assert.deepEqual(sent, { op: "submit", event: "approve", summary: "Two questions.", shown: ["c1"] });
  await act(async () => { r.unmount(); });
});

test("a refused Submit reads the review again and keeps the summary, and a sent one leaves none", async () => {
  const { ReviewBox, useReview } = await import("../client/pr-review");
  const pr = { key: "acme/app#4419", repo: "acme/app", headSha: "abc123", url: "https://github.com/acme/app/pull/4419", mine: false, review: true, open: true };
  const comment = { id: "c1", quote: { exact: "retry", prefix: "", suffix: "" }, body: "Why?", at: 1, by: "developer", found: true };
  let comments = [comment], refuse = true, reads = 0; const was = rpc.reply;
  const view = () => ({ key: pr.key, summary: "", head: "abc123", onGithub: 0, comments });
  rpc.reply = name => {
    if (name === "follow.pr-review") { reads++; return view(); }
    if (name !== "follow.pr-review-act") return null;
    if (refuse) { comments = []; throw new Error("The review changed since you looked"); }
    return { review: view(), sent: { event: "approve", comments: 0, url: null } };
  };
  function Box() { const { review, act: send } = useReview(pr); return review ? createElement(ReviewBox, { ctx: { theme: { colors }, compact: false, openLink() {} }, pr, review, act: send, start: "approve", onClose() {} } as never) : null; }
  const settle = () => act(async () => { await new Promise(res => setTimeout(res, 0)); });
  const open = async () => { let r!: Rendered; await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(Box, null))); }); await settle(); return r; };
  const field = (r: Rendered) => r.root.findAll(n => n.type === "TextInput" && n.props.placeholder === "Summary (optional)")[0]!;
  const rows = (r: Rendered) => r.root.findAll(n => n.type === "Pressable" && /^Comment 1: /.test(String(n.props.accessibilityLabel))).length;
  const submit = async (r: Rendered) => { await act(async () => { r.root.findAll(n => typeof n.props.onPress === "function" && n.props.title === "Submit")[0]!.props.onPress({}); }); await settle(); };
  try {
    let r = await open(); assert.deepEqual([rows(r), reads], [1, 1]);
    // Submit by the keyboard: the field keeps the focus, so it never blurs.
    await act(async () => { field(r).props.onChangeText("Two questions."); });
    await submit(r); assert.deepEqual([rows(r), reads], [0, 2], "the box shows the review as it is now");
    await act(async () => { r.unmount(); });
    r = await open(); assert.equal(field(r).props.value, "Two questions.");
    refuse = false; await submit(r); await act(async () => { r.unmount(); });
    r = await open(); assert.equal(field(r).props.value, "", "sent, so it doesn't come back"); await act(async () => { r.unmount(); });
  } finally { rpc.reply = was; }
});
