// What is written on a PR's code from two computers, with answers that never come (a-comment-on-code-goes-with-the-review,
// invariant 1465.6): the page's own useReview and useLineNotes over real workers. Invented data only (acme/app #4417).
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { QueryClientProvider } from "@tanstack/react-query";
import { NOW, pr } from "./support/inbox-pr";
import { BODY, HEAD, KEY, NEXT, hub } from "./support/review-hub";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { until } from "./support/until";
import { lineNow } from "../server/line-moves";
import { PrReviews } from "../server/pr-review";
import { DEVELOPER } from "../shared/actor";
import { prInboxRpc, prLineNowRpc, prPatchRpc, prReviewActRpc, prReviewRpc } from "../shared/contracts";

const host = await import("./support/native/plugin-client.mjs" as string) as any;
const { useLineNotes, WaitingReply } = await import("../client/line-notes"); const { undoable, useReview } = await import("../client/pr-review"); const { toastsNow: toasts, dismissToast } = await import("../client/toast-store");
const { createPrsFleet, PrsFleetRouter } = await import("../client/prs-fleet"); const { forgetKept, keptKeys, readKept, writeKept } = await import("../client/kept"); const W = await import("../client/open-words"), { askDone } = await import("../client/thread-keys");

/** Until no worker is answering, and what its answers start has run. */
let busy = 0; const rest = async () => { await act(async () => { let calm = 0; await until(() => (calm = busy ? 0 : calm + 1) > 2, "the workers' answers"); }); };
const PATCH: Record<string, string> = { [HEAD]: "@@ -0,0 +1,4 @@\n+a();\n+b();\n+charge(card);\n+d();", [NEXT]: "@@ -0,0 +1,6 @@\n+new1();\n+new2();\n+a();\n+b();\n+charge(card);\n+d();" };
const FILE = (head: string) => PATCH[head]!.split("\n").slice(1).map(l => l.slice(1));
async function worker(t: TestContext) { const { g, api } = hub(), dir = await tempDir(t, "two-computers-"); let ms = Date.now(); /* Each thing is done long after the one before: GitHub has ended every request by then. */ const make = () => trackPersistence(dir, new PrReviews({ dir, now: () => ms += 20_000, graphql: api.graphql, kept: () => ({ body: BODY, pending: null }) })); const w = { g, r: make(), again: async () => { await w.r.flush(); w.r = make(); } }; return w; }
type Worker = Awaited<ReturnType<typeof worker>>;
const answer = async (w: Worker, c: unknown, i: any, head: string) => { busy++; try { return await said(w, c, i, head); } finally { busy--; } };
const said = async (w: Worker, c: unknown, i: any, head: string) => c === prReviewRpc ? w.r.ask(KEY, i.of) : c === prReviewActRpc ? w.r.act(i, DEVELOPER) : c === prPatchRpc ? { key: KEY, path: i.path, patch: PATCH[head]!, why: null, head } : c === prLineNowRpc ? { first: lineNow(FILE(i.was), FILE(i.now), i.from, i.line - i.from + 1) } : {};
const BY = { [prReviewRpc.name]: prReviewRpc, [prReviewActRpc.name]: prReviewActRpc, [prPatchRpc.name]: prPatchRpc, [prLineNowRpc.name]: prLineNowRpc } as Record<string, unknown>;
/** `lose`: the worker does it, and the page never hears. `cut`: nor does it hear the read that comes after. */
const over = (w: Worker, head: () => string, lose: (i: any) => boolean = () => false, cut = false) => { let off = false; return async (name: string, i: any) => { if (off && name === prReviewRpc.name) { off = false; throw new Error("The connection was lost."); } const out = await answer(w, BY[name], i, head()); if (i.op && lose(i)) { off = cut; throw new Error("The connection was lost."); } return out; }; };
async function page(t: TestContext, o: { rpc?: (name: string, i: any) => unknown; fleet?: any; files?: string[]; threads?: string[]; /** Closed or merged. */ closed?: boolean }) {
  let api: any; const client = testQueryClient({ defaultOptions: { queries: { retry: false } } }); if (o.rpc) host.rpc.reply = o.rpc;
  const Probe = ({ head }: { head: string }) => {
    const s = { key: KEY, repo: "acme/app", number: 4417, url: "", headSha: head, updatedAt: 1 }, rv = useReview(s as never), ctx = { theme, compact: false, now: NOW, openLink() {} };
    const l = useLineNotes({ ctx: ctx as never, s: s as never, review: rv.review, act: rv.act, files: new Set(o.files ?? ["src/limiter.ts"]), threads: new Set(o.threads ?? ["PRRT_kw1"]), open: !o.closed }); api = { ...rv, l };
    return createElement("View", {}, l.rest, ...l.threads.map(x => createElement("View", { key: x.id }, l.draw(x))), ...(l.replies?.of("PRRT_kw1") ?? []).map(n => createElement(WaitingReply, { key: n.id, ctx: ctx as never, k: KEY, n, act: rv.act, redraw: l.replies!.redraw } as never)));
  };
  const tree = (head: string) => createElement(QueryClientProvider, { client }, createElement(PrsFleetRouter as never, { fleet: o.fleet ?? null, alone: o.fleet ? "harbor" : undefined }, createElement(Probe, { head })));
  let r!: Rendered; await act(async () => { r = create(tree(HEAD), { createNodeMock: () => null }); }); await rest(); let up = true; const close = () => { if (up) act(() => r.unmount()); up = false; }; t.after(close);
  const p = { client, close, get api() { return api; }, push: async (h: string) => { await act(async () => r.update(tree(h))); await rest(); }, do: async (f: () => unknown) => { await act(async () => { await Promise.resolve(f()).catch(() => undefined); }); await rest(); },
    read: () => p.do(() => client.invalidateQueries({ queryKey: ["follow-up", "pr-review", KEY] })), fields: () => r.root.findAll((n: TestNode) => n.type === "TextInput").map((n: TestNode) => n.props.value as string),
    texts: () => r.root.findAll((n: TestNode) => n.type === "Text").flatMap((n: TestNode) => n.children.filter(x => typeof x === "string")).join(" | "),
    press: (title: string) => p.do(() => r.root.findAll((n: TestNode) => n.type === "Pressable" && JSON.stringify(n.findAll((x: TestNode) => x.type === "Text").map((x: TestNode) => x.children)).includes(`"${title}"`)).at(-1)!.props.onPress({ stopPropagation() {}, preventDefault() {} })),
    type: (v: string) => p.do(() => r.root.findAll((n: TestNode) => n.type === "TextInput").at(-1)!.props.onChangeText(v)) };
  return p;
}
const CODE = ["a();", "b();", "charge(card);", "d();"], lineAt = (code: string, head: string) => CODE.indexOf(code) + (head === HEAD ? 1 : 3);
const on = (code: string, head = HEAD) => ({ path: "src/limiter.ts", side: "new" as const, line: lineAt(code, head), code: [code] });
const bodies = async (w: Worker) => (await w.r.view(KEY)).comments.map(c => c.body), boxOn = (b: object) => writeKept(`pr-review:${KEY}:line-box`, b, null as never);
const open = (code: string, words: string) => { const b = { line: { ...on(code), head: HEAD } }; boxOn(b); writeKept(W.draftKey(KEY, b), { words, code: null, line: b.line }, null as never); };

test("a-comment-says-what-it-changes: the answer to Add is lost. The page looks: it is there, and its box is done", async t => {
  forgetKept(); const w = await worker(t); open("charge(card);", "Only once."); const p = await page(t, { rpc: over(w, () => HEAD, i => i.op === "add") });
  await p.press("Add to review"); assert.deepEqual(p.fields(), []); assert.deepEqual(await bodies(w), ["Only once."]); assert.deepEqual(p.api.review.comments.map((c: any) => c.body), ["Only once."]);
});
test("the answer to Add is lost and so is the look: pressed again it is one comment, and other words are another one", async t => {
  for (const change of [false, true]) { forgetKept(); const w = await worker(t); let n = 0; open("charge(card);", "Only once."); const p = await page(t, { rpc: over(w, () => HEAD, i => i.op === "add" && n++ === 0, true) });
    await p.press("Add to review"); assert.deepEqual(p.fields(), ["Only once."], "the box stays with its words"); if (change) await p.type("Only once, please."); await p.press("Add to review"); assert.equal(n, 2);
    assert.deepEqual(await bodies(w), ["Only once.", ...change ? ["Only once, please."] : []]); assert.deepEqual(p.fields(), []); p.close(); }
});
const add = (body: string) => ({ op: "add", reply: "PRRT_kw1", body });
test("a later reply never replaces an earlier one that waits, whatever became of its answer", async t => {
  for (const cut of [false, true]) { forgetKept(); const w = await worker(t); let n = 0; const p = await page(t, { rpc: over(w, () => HEAD, i => i.op === "add" && n++ === 0, cut) });
    await p.do(() => p.api.act(add("Yes, per client."))); await p.read(); await p.do(() => p.api.act(add("And the cap is per region."))); assert.deepEqual(await bodies(w), ["Yes, per client.", "And the cap is per region."]); p.close(); }
});
test("the same words once more after the first were sent or deleted are never said to be added when they aren't", async t => {
  for (const how of ["submit", "remove"]) { forgetKept(); const w = await worker(t); let n = 0; const p = await page(t, { rpc: over(w, () => HEAD, i => i.op === "add" && n++ === 0, true) });
    await p.do(() => p.api.act(add("Done."))); await p.read(); const c = p.api.review.comments[0]; await p.do(() => p.api.act(how === "submit" ? { op: "submit", event: "comment", head: HEAD } : { op: "remove", id: c.id }));
    let said = ""; await p.do(async () => { said = await p.api.act(add("Done.")).then(() => "ok", (e: Error) => e.message); }); assert.match(said, /already/); assert.deepEqual(await bodies(w), []);
    await p.do(() => p.api.act(add("Done."))); assert.deepEqual(await bodies(w), ["Done."], "asked for again, it is another one"); p.close(); }
});
test("words put away before a newer version of that comment was saved never go over it: both are there", async t => {
  forgetKept(); const w = await worker(t); let n = 0; open("charge(card);", "First words."); const p = await page(t, { rpc: over(w, () => HEAD, i => i.op === "add" && n++ === 0, true) });
  await p.press("Add to review"); const [c] = (await w.r.view(KEY)).comments; await w.r.act({ key: KEY, op: "edit", id: c!.id, body: "Longer words from the laptop." }, DEVELOPER); await p.press("Add to review"); assert.deepEqual(await bodies(w), ["Longer words from the laptop.", "First words."]);
});
test("a change made from words that are others by now is refused, and both are in view", async t => {
  for (const reply of [false, true]) { forgetKept(); const w = await worker(t), p = await page(t, { rpc: over(w, () => HEAD) }); await p.do(() => p.api.act(reply ? add("Why here?") : { op: "add", line: on("charge(card);"), head: HEAD, body: "Why here?" }));
    await p.press("Edit"); await p.type("Why here, and not later?"); const [c] = p.api.review.comments; await w.r.act({ key: KEY, op: "edit", id: c.id, body: "From the laptop." }, DEVELOPER); await p.press("Save");
    assert.match(toasts().at(-1)!.message, /changed meanwhile/); assert.deepEqual(await bodies(w), ["From the laptop."]); assert.deepEqual(p.fields(), ["Why here, and not later?"]); assert.ok(p.texts().includes("From the laptop."));
    await p.press("Add to review"); assert.deepEqual(await bodies(w), ["From the laptop.", "Why here, and not later?"]); assert.deepEqual(p.fields(), []); p.close(); }
});
test("the answer to Save is lost and the review was sent with those words: they are never offered as a new comment", async t => {
  for (const reply of [false, true]) { forgetKept(); const w = await worker(t); let n = 0; const p = await page(t, { rpc: over(w, () => HEAD, i => i.op === "edit" && n++ === 0, true) }); await p.do(() => p.api.act(reply ? add("Why here?") : { op: "add", line: on("charge(card);"), head: HEAD, body: "Why here?" }));
    await p.press("Edit"); await p.type("Why here, and not later?"); await p.press("Save"); assert.equal(p.fields().length, 1); await w.r.act({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER); await p.read(); await p.read();
    assert.deepEqual(p.fields(), []); assert.equal(W.openBox(KEY, p.api.review.comments), null); assert.deepEqual(w.g.sent.map(x => x.comments.map(c => c.body)), [["Why here, and not later?"]]); assert.deepEqual(await bodies(w), []); p.close(); }
});
test("another computer answers after a reload: a change is never made a new comment there, and nothing is added twice", async t => {
  for (const known of [true, false]) { forgetKept(); const kiln = await worker(t), harbor = await worker(t); let heard = true;
    const list = (h: string) => ({ prs: [{ ...pr({ number: 4417 }), repo: "acme/app", ...(h === "kiln" ? { workspace: "ws-k" } : {}) }], logins: ["kai-dev"], seen: {}, sections: { custom: [], prefs: {} }, customKeys: {}, at: 1, error: null, waitUntil: null, outcomes: {}, boot: h });
    const copy = (h: string) => ({ hostId: h, rpc: (async (c: unknown, i: any) => { if (c === prInboxRpc) { if (h === "kiln" && !heard) throw new Error("lost"); return list(h); } return answer(h === "kiln" ? kiln : harbor, c, i, HEAD); }) as never });
    const f1 = createPrsFleet([copy("harbor"), copy("kiln")] as never, () => "harbor")!; await f1.read({} as never); const p = await page(t, { fleet: f1 }), a = { op: "add", line: on("charge(card);"), head: HEAD, body: "Why here?" };
    // One written by an agent has no computer in its name.
    if (known) await p.do(() => p.api.act(a)); else { await kiln.r.act({ key: KEY, id: "agents-own", ...a } as never, DEVELOPER); await p.read(); }
    await p.press("Edit"); await p.type("Why here, and not later?"); p.close();
    heard = false; const f2 = createPrsFleet([copy("harbor"), copy("kiln")] as never, () => "harbor")!; await f2.read({} as never); const q = await page(t, { fleet: f2 }); assert.deepEqual(q.fields(), ["Why here, and not later?"], "nobody pressed Save, so it is still being written");
    if (!known) { await q.press("Save"); assert.match(toasts().at(-1)!.message, /on this computer/); }
    assert.deepEqual(await bodies(harbor), []); assert.deepEqual(await bodies(kiln), ["Why here?"]); q.close(); }
});
const LIST = (h: string, at = "kiln") => ({ prs: [{ ...pr({ number: 4417 }), repo: "acme/app", ...(h === at ? { workspace: "ws-k" } : {}) }], logins: ["kai-dev"], seen: {}, sections: { custom: [], prefs: {} }, customKeys: {}, at: 1, error: null, waitUntil: null, outcomes: {}, boot: h });
/** Two computers; `off()`: the list misses kiln. `at()`: where the PR's review is by the list. */
const both = (kiln: Worker, harbor: Worker, off: () => boolean, at = () => "kiln") => async () => { const copy = (h: string) => ({ hostId: h, rpc: (async (c: unknown, i: any) => { if (c === prInboxRpc) { if (h === "kiln" && off()) throw new Error("lost"); return LIST(h, at()); } return answer(h === "kiln" ? kiln : harbor, c, i, HEAD); }) as never });
  const f = createPrsFleet([copy("harbor"), copy("kiln")] as never, () => "harbor")!; await f.read({} as never); return f; };
test("asking-changes-nothing: half a change is typed, not saved, and the page loads while the list misses its computer; the comment stays as it was, and the verdict asks", async t => {
  for (const reply of [false, true]) for (const shut of [false, true]) { forgetKept(); const mark = JSON.stringify([reply, shut]), kiln = await worker(t), harbor = await worker(t); let off = false; const fleet = both(kiln, harbor, () => off), said = "This leaks the lock when charge throws.";
    const p = await page(t, { fleet: await fleet() }); await p.read(); await p.do(() => p.api.act(reply ? add(said) : { op: "add", line: on("charge(card);"), head: HEAD, body: said })); await p.press("Edit"); await p.type(`Actually I am not su ${mark}`); if (shut) { if (reply) writeKept(W.editing(p.api.review.comments[0].id), false, false); else boxOn(null as never); } p.close();
    off = true; const q = await page(t, { fleet: await fleet() }); assert.deepEqual(await bodies(kiln), [said], mark); q.close();
    off = false; const r = await page(t, { fleet: await fleet() }); assert.deepEqual(await bodies(kiln), [said], mark); assert.deepEqual(await bodies(harbor), []); let asks = false; await r.do(() => { asks = W.unadded(KEY, r.api.review.comments, ((k: string) => k) as never); }); if (!reply || !shut) assert.ok(asks, `the verdict goes to them first ${mark}`); r.close(); }
});
test("the question what became of a comment isn't answered: the next Save finds out, and then its words can be added", async t => {
  for (const reply of [false, true]) { forgetKept(); const w = await worker(t); let cut = false; const net = over(w, () => HEAD), p = await page(t, { rpc: async (n, i) => { if (cut && i.of) throw new Error("The connection was lost."); return net(n, i); } });
    await p.do(() => p.api.act(reply ? add("Why here?") : { op: "add", line: on("charge(card);"), head: HEAD, body: "Why here?" })); await p.press("Edit"); await p.type("Why here, and not later?"); await w.r.act({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER); cut = true; await p.read(); assert.deepEqual(p.fields(), ["Why here, and not later?"]);
    await p.press("Save"); assert.deepEqual(p.fields(), ["Why here, and not later?"]); await p.press("Add to review"); assert.deepEqual(await bodies(w), ["Why here, and not later?"]); assert.deepEqual(p.fields(), []); p.close(); }
});
test("left words whose Add was answered by nobody, sent since: pressed again they say so, and once more they are added", async t => {
  for (const reply of [false, true]) { forgetKept(); const w = await worker(t); let lose = false; const p = await page(t, { rpc: over(w, () => HEAD, i => lose && i.op === "add", true) });
    await p.do(() => p.api.act(reply ? add("Yes.") : { op: "add", line: on("charge(card);"), head: HEAD, body: "Yes." })); await p.press("Edit"); await p.type("Yes, per client."); await w.r.act({ key: KEY, op: "remove", id: p.api.review.comments[0].id }, DEVELOPER); await p.read(); const go = () => p.press("Add to review");
    lose = true; await go(); lose = false; await w.r.act({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER); await p.read(); await go(); assert.match(toasts().at(-1)!.message, /Press again/); assert.deepEqual(await bodies(w), []);
    await go(); assert.deepEqual(await bodies(w), ["Yes, per client."]); assert.deepEqual(p.fields(), []); p.close(); }
});
test("words left from a comment that went out from one computer are added on the one the review is on now", async t => {
  for (const reply of [false, true]) for (const seen of [true, false]) { forgetKept(); const kiln = await worker(t), harbor = await worker(t); let at = "kiln"; const fleet = both(kiln, harbor, () => false, () => at);
    const p = await page(t, { fleet: await fleet() }); await p.read(); await p.do(() => p.api.act(reply ? add("First.") : { op: "add", line: on("charge(card);"), head: HEAD, body: "First." })); await p.press("Edit"); await p.type("Second thoughts."); await kiln.r.act({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER); if (seen) await p.read(); p.close();
    at = "harbor"; await harbor.r.act({ key: KEY, op: "add", id: "agents-own", line: on("d();"), head: HEAD, body: "On harbor." } as never, DEVELOPER);
    const q = await page(t, { fleet: await fleet() }), mark = JSON.stringify([reply, seen]); assert.deepEqual(q.api.review.comments.map((c: any) => c.body), ["On harbor."], `the review that waits stays on screen ${mark}`); await q.press("Add to review"); assert.deepEqual([await bodies(kiln), await bodies(harbor)], [[], ["On harbor.", "Second thoughts."]], mark); q.close(); }
});
test("an Add nobody answered on one computer, pressed again once the review waits on another: one review, on that one", async t => {
  for (const arrived of [false, true]) { forgetKept(); const kiln = await worker(t), harbor = await worker(t); let at = "kiln", cut = false; const a = { op: "add", line: on("charge(card);"), head: HEAD, body: "First." };
    const net = (w: Worker) => async (c: unknown, i: any) => { if (c === prInboxRpc) return LIST(w === kiln ? "kiln" : "harbor", at); if (cut && w === kiln) { if (arrived && i.op) await answer(w, c, i, HEAD); throw new Error("lost"); } return answer(w, c, i, HEAD); };
    const f = createPrsFleet([{ hostId: "harbor", rpc: net(harbor) }, { hostId: "kiln", rpc: net(kiln) }] as never, () => "harbor")!; await f.read({} as never); const p = await page(t, { fleet: f });
    cut = true; await p.do(() => p.api.act(a)); cut = false; if (arrived) await kiln.r.act({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER);
    at = "harbor"; await harbor.r.act({ key: KEY, op: "add", id: "agents-own", line: on("d();"), head: HEAD, body: "On harbor." } as never, DEVELOPER); await p.do(() => f.read({} as never)); await p.read();
    await p.do(() => p.api.act(a)); assert.deepEqual([await bodies(kiln), await bodies(harbor)], [[], arrived ? ["On harbor."] : ["On harbor.", "First."]], `arrived: ${arrived}`); assert.ok(p.api.review.comments.some((c: any) => c.body === "On harbor."), "and it is on screen"); p.close(); }
});
test("kept-words-can-be-seen: on a file or a thread that left the PR, or on a closed one, they are listed to copy and delete, and no letter is held back", async t => {
  for (const how of [{ files: ["src/other.ts"] }, { closed: true }]) for (const shut of [false, true]) { forgetKept(); const mark = JSON.stringify([how, shut]), w = await worker(t); open("charge(card);", `Is this still needed? ${mark}`); if (shut) boxOn(null as never);
    writeKept(W.editKey(KEY, { id: "x1", reply: "PRRT_kw9" }), { words: "In a thread that is gone.", was: "Yes.", thread: "PRRT_kw9" }, null as never); writeKept(`prs:${KEY}:PRRT_kw9:line-reply`, "And this one.", ""); writeKept(`prs:${KEY}:PRRT_kw9:line-replying`, true, false);
    const p = await page(t, { rpc: over(w, () => HEAD), ...how }); assert.equal(W.openBox(KEY, p.api.review.comments), null, "letters are keys"); for (const x of [`Is this still needed? ${mark}`, "In a thread that is gone.", "And this one."]) assert.ok(p.texts().includes(x), x);
    let asks = false; await p.do(() => { asks = W.unadded(KEY, p.api.review.comments, ((k: string) => k) as never); }); assert.equal(asks, true, "a verdict says so once");
    for (let i = 0; i < 3; i++) await p.press("Delete"); assert.deepEqual(W.strays(KEY), []); assert.equal(keptKeys(`pr-review:${KEY}:line:`).length + keptKeys(`prs:${KEY}:PRRT_kw9:line-reply`).filter(k => k.endsWith("reply")).length, 0); p.close(); }
});
test("the answer to a reply or to Undo of a delete is lost: pressed again it is there once", async t => {
  forgetKept(); const w = await worker(t); let n = 0; const p = await page(t, { rpc: over(w, () => HEAD, i => i.op === "add" && n++ % 2 === 0, true) });
  await p.do(() => p.api.act({ op: "add", reply: "PRRT_kw1", body: "Yes." })); await p.do(() => p.api.act({ op: "add", reply: "PRRT_kw1", body: "Yes." })); assert.deepEqual(await bodies(w), ["Yes."]);
  await p.do(() => p.api.act({ op: "add", reply: "PRRT_kw1", body: "And more." })); await p.do(() => p.api.act({ op: "add", reply: "PRRT_kw1", body: "And more." })); assert.deepEqual(await bodies(w), ["Yes.", "And more."], "a second one is its own");
  const c = p.api.review.comments[0]; await p.do(() => p.api.act({ op: "remove", id: c.id })); for (const x of toasts()) dismissToast(x.id); undoable(p.api.act, c, ((k: string) => k) as never, id => `edit:${id}`, null); const undo = toasts().findLast(x => x.actions?.length)!.actions![0]!.onPress; await p.do(undo); await p.do(undo); await p.do(undo); assert.deepEqual((await bodies(w)).sort(), ["And more.", "Yes."]);
});
/** "First." waits, "Second thoughts." is typed over it and put away, then it is deleted. `undo`: presses the newest toast's Undo as the toast does. */
const deletedWithWords = async (p: Awaited<ReturnType<typeof page>>, reply: boolean) => {
  for (const x of [...toasts()]) dismissToast(x.id); await p.do(() => p.api.act(reply ? add("First.") : { op: "add", line: on("charge(card);"), head: HEAD, body: "First." }));
  const keyOf = (id: string) => W.editKey(KEY, { id, ...(reply ? { reply: "PRRT_kw1" } : {}) }), [c] = p.api.review.comments, typed = { words: "Second thoughts.", was: "First.", ...(reply ? { thread: "PRRT_kw1" } : { code: null, line: { ...on("charge(card);"), head: HEAD } }) };
  await p.do(() => writeKept(keyOf(c.id), typed, null as never)); await p.press("Delete"); assert.equal(readKept(keyOf(c.id), null), null);
  return { keyOf, typed, undo: () => { const x = toasts().findLast(x => x.actions.some(a => a.label === "Undo")); assert.ok(x, "Undo is offered"); dismissToast(x.id); return p.do(() => x.actions.find(a => a.label === "Undo")!.onPress()); } };
};
test("Undo of a delete gets no answer: it is offered again, and the comment is back once, with what was typed over it", async t => {
  for (const reply of [false, true]) for (const arrived of [true, false]) for (const newer of arrived ? [false, true] : [false]) { forgetKept(); const mark = JSON.stringify([reply, arrived, newer]), w = await worker(t); let lost = false, off = false;
    const real = over(w, () => HEAD), p = await page(t, { rpc: async (name, i) => { if (off || lost && i.op === "add") { const read = off; off = !read; if (read) lost = false; else if (arrived) await real(name, i); throw new Error("The connection was lost."); } return real(name, i); } });
    const d = await deletedWithWords(p, reply); lost = true; await d.undo(); assert.equal(toasts().at(-1)?.tone, "error", mark); await p.read(); assert.deepEqual(await bodies(w), arrived ? ["First."] : [], mark);
    const now = { ...d.typed, words: "Third thoughts." }; if (newer) await p.do(() => writeKept(d.keyOf(p.api.review.comments[0].id), now, null as never));
    await d.undo(); assert.deepEqual(await bodies(w), ["First."], mark); assert.deepEqual(readKept(d.keyOf(p.api.review.comments[0].id), null), newer ? now : d.typed, mark); p.close(); }
});
test("the review is on another computer by the time Undo of a delete is pressed: what was typed is with the comment there", async t => {
  for (const reply of [false, true]) { forgetKept(); const kiln = await worker(t), harbor = await worker(t); let at = "kiln"; const f = await both(kiln, harbor, () => false, () => at)(), p = await page(t, { fleet: f }); await p.read();
    const d = await deletedWithWords(p, reply); at = "harbor"; await harbor.r.act({ key: KEY, op: "add", id: "agents-own", line: on("d();"), head: HEAD, body: "On harbor." } as never, DEVELOPER); await f.read({} as never); await p.read(); assert.equal(p.api.review.comments[0]?.body, "On harbor.");
    await d.undo(); assert.deepEqual([await bodies(kiln), await bodies(harbor)], [[], ["On harbor.", "First."]]); const back = p.api.review.comments.find((c: any) => c.body === "First."); assert.deepEqual(readKept(d.keyOf(back.id), null), d.typed); assert.equal(keptKeys(d.keyOf("")).length, 1, "nowhere else"); p.close(); }
});
test("a comment whose adding was heard late never comes back once it was deleted or sent, after a restart too", async t => {
  const w = await worker(t), add = (id: string) => w.r.act({ key: KEY, op: "add", id, line: on("a();"), head: HEAD, body: id }, DEVELOPER); await add("one"); await add("two"); await w.r.act({ key: KEY, op: "remove", id: "one" }, DEVELOPER); await assert.rejects(add("one"), /already/); assert.deepEqual(await bodies(w), ["two"]);
  await w.r.act({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER); await w.again(); await assert.rejects(add("one"), /already/); await assert.rejects(add("two"), /already/); assert.deepEqual(await bodies(w), []); assert.equal(w.g.sent.length, 1);
});
test("a comment sent or deleted elsewhere while it is edited here: its words stay in view as a new one on the same lines, and count", async t => {
  for (const how of ["submit", "remove"] as const) for (const shut of [false, true]) { forgetKept(); const words = `Why here, and not after the check? ${how} ${shut}`, w = await worker(t), p = await page(t, { rpc: over(w, () => HEAD) });
    await p.do(() => p.api.act({ op: "add", line: on("charge(card);"), head: HEAD, body: "Why here?" })); const [c] = p.api.review.comments; await p.press("Edit"); await p.type(words); if (shut) await p.do(() => p.api.l.press.close());
    await w.r.act({ key: KEY, op: how, ...(how === "submit" ? { event: "comment", head: HEAD } : { id: c.id }) }, DEVELOPER); await p.read();
    if (!shut) { assert.deepEqual(p.fields(), [words]); assert.ok(W.openBox(KEY, p.api.review.comments)?.words); }
    let asks = false; await p.do(() => { asks = W.unadded(KEY, p.api.review.comments, ((k: string) => k) as never); }); assert.equal(asks, true); assert.deepEqual(p.fields(), [words]);
    await p.press("Add to review"); assert.deepEqual(await bodies(w), [words]); assert.equal(keptKeys(`pr-review:${KEY}:`).filter(k => /:(line|edit-line):/.test(k)).length, 0); p.close(); }
});
test("a verdict asks about a changed comment whose box was put away", async t => {
  forgetKept(); const w = await worker(t), p = await page(t, { rpc: over(w, () => HEAD) }); await p.do(() => p.api.act({ op: "add", line: on("charge(card);"), head: HEAD, body: "Why here?" })); await p.press("Edit"); await p.type("Better."); await p.do(() => p.api.l.press.close()); assert.deepEqual(p.fields(), []);
  let asks = false; await p.do(() => { asks = W.unadded(KEY, p.api.review.comments, ((k: string) => k) as never); }); assert.equal(asks, true); assert.deepEqual(p.fields(), ["Better."]); await p.press("Save"); assert.deepEqual(await bodies(w), ["Better."]);
});
test("a waiting reply sent elsewhere while it is edited here: its words stay in its thread, and go as a new reply", async t => {
  forgetKept(); const w = await worker(t), p = await page(t, { rpc: over(w, () => HEAD) }); await p.do(() => p.api.act({ op: "add", reply: "PRRT_kw1", body: "Yes." })); await p.press("Edit"); await p.type("Yes, per client.");
  await w.r.act({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER); await p.read(); assert.deepEqual(p.fields(), ["Yes, per client."]); assert.deepEqual(W.openBox(KEY, p.api.review.comments), { at: "PRRT_kw1", words: "Yes, per client." });
  await p.press("Add to review"); assert.deepEqual((await w.r.view(KEY)).comments.map(c => [c.reply, c.body]), [["PRRT_kw1", "Yes, per client."]]); assert.deepEqual(p.fields(), []); assert.equal(W.openBox(KEY, p.api.review.comments), null);
});
test("one read of the list misses a computer: a review stays whole on the one it was started on", async t => {
  forgetKept(); const kiln = await worker(t), harbor = await worker(t); let heard = true;
  const list = (h: string) => ({ prs: [{ ...pr({ number: 4417 }), repo: "acme/app", ...(h === "kiln" ? { workspace: "ws-k" } : {}) }], logins: ["kai-dev"], seen: {}, sections: { custom: [], prefs: {} }, customKeys: {}, at: 1, error: null, waitUntil: null, outcomes: {}, boot: h });
  const copy = (h: string) => ({ hostId: h, rpc: (async (c: unknown, i: any) => { if (c === prInboxRpc) { if (h === "kiln" && !heard) throw new Error("lost"); return list(h); } return answer(h === "kiln" ? kiln : harbor, c, i, HEAD); }) as never });
  const fleet = createPrsFleet([copy("harbor"), copy("kiln")], () => "harbor")!; await fleet.read({} as never); const p = await page(t, { fleet });
  await p.do(() => p.api.act({ op: "add", line: on("a();"), head: HEAD, body: "First." })); heard = false; await p.do(() => fleet.read({} as never)); await p.do(() => p.api.act({ op: "add", line: on("b();"), head: HEAD, body: "Second." }));
  assert.deepEqual(await bodies(kiln), ["First.", "Second."]); assert.deepEqual(await bodies(harbor), []); assert.deepEqual(p.api.review.comments.map((c: any) => c.body), ["First.", "Second."]);
});
// SEEDS=200 FROM=0 for more of them.
test("a comment is saved in the review on one computer while the one on screen is on another: it says on which, by its name", async t => {
  host.refHost.set({ hosts: [{ serverId: "kiln", label: "Kiln in the attic", status: "online" }, { serverId: "harbor", label: "Harbor", status: "online" }], workspaces: [], titles: {} }); t.after(() => host.refHost.set({ hosts: [], workspaces: [], titles: {} }));
  const SAYS = /in the review on Kiln in the attic/, told = () => toasts().filter(x => SAYS.test(x.message)), quiet = () => { for (const x of toasts()) dismissToast(x.id); };
  const agents = (w: Worker) => w.r.act({ key: KEY, op: "add", id: "agents-own", line: on("d();"), head: HEAD, body: "On harbor." } as never, DEVELOPER);
  // An Add that had arrived there and was never answered, and a change of a comment that waits there.
  askDone(); // What an earlier test asked to be shown.
  for (const change of [false, true]) { forgetKept(); quiet(); const kiln = await worker(t), harbor = await worker(t); let at = "kiln", cut = false;
    const net = (w: Worker) => async (c: unknown, i: any) => { if (c === prInboxRpc) return LIST(w === kiln ? "kiln" : "harbor", at); if (cut && w === kiln && c !== prPatchRpc) { if (i.op) await answer(w, c, i, HEAD); throw new Error("lost"); } return answer(w, c, i, HEAD); };
    const f = createPrsFleet([{ hostId: "harbor", rpc: net(harbor) }, { hostId: "kiln", rpc: net(kiln) }] as never, () => "harbor")!; await f.read({} as never); if (!change) open("charge(card);", "First."); let p = await page(t, { fleet: f });
    if (change) { await p.read(); await p.do(() => p.api.act({ op: "add", line: on("charge(card);"), head: HEAD, body: "First." })); await p.press("Edit"); await p.type("Second."); p.close(); } else { cut = true; await p.press("Add to review"); cut = false; }
    assert.equal(told().length, 0, "nothing to say yet"); at = "harbor"; await agents(harbor); await f.read({} as never); if (change) p = await page(t, { fleet: f }); await p.read();
    await p.press(change ? "Save" : "Add to review"); assert.deepEqual([await bodies(kiln), await bodies(harbor)], [[change ? "Second." : "First."], ["On harbor."]]); assert.deepEqual(p.api.review.comments.map((c: any) => c.body), ["On harbor."]); assert.equal(told().length, 1, `change: ${change}`);
    // One saved in the review on screen says nothing.
    quiet(); await p.do(() => p.api.act({ op: "add", line: on("a();"), head: HEAD, body: "Here." })); assert.deepEqual(await bodies(harbor), ["On harbor.", "Here."]); assert.equal(told().length, 0); p.close(); }
});
test("random orders on two computers, one of them at times a push behind and answers lost: each goes once, with its newest words, on its own code", async t => {
  const from = Number(process.env.FROM ?? 0);
  for (let seed = from; seed < from + Number(process.env.SEEDS ?? 6); seed++) {
    let z = seed * 7919 + 13; const rnd = (n: number) => { z = (Math.imul(z, 1103515245) + 12345) & 0x7fffffff; return (z >> 8) % n; }; forgetKept();
    const w = await worker(t), at = [HEAD, HEAD], live = new Map<string, string>(), steps: string[] = []; let n = 0, lossy = true;
    const mk = async (i: number) => { const p = await page(t, { rpc: over(w, () => at[0]!, i => lossy && !!i.op && rnd(4) === 0) }); return p; }, ps = [await mk(0), await mk(1)];
    const put = (i: number) => ps[i]!.client.setQueryData(["follow-up", "pr-patch-all", KEY, at[i], "src/limiter.ts"], { key: KEY, path: "src/limiter.ts", patch: PATCH[at[i]!], why: null, head: at[i] }); put(0); put(1);
    /** As the developer does: pressed until the page says it worked. */
    const till = async (i: number, a: object) => { let ok = false; for (let k = 0; k < 12 && !ok; k++) await ps[i]!.do(async () => { await ps[i]!.api.act(a); ok = true; }); return ok; };
    for (let j = 0; j < 8; j++) { const i = rnd(2), k = rnd(6), ids = [...live.keys()], id = ids[rnd(ids.length || 1)]!;
      if (k < 2 || !ids.length) { const c = CODE[rnd(4)]!, body = `${c}#${n++}`; assert.ok(await till(i, { op: "add", line: on(c, at[i]!), head: at[i], body })); const there = (await w.r.view(KEY)).comments.filter(x => x.body === body); assert.equal(there.length, 1, `seed ${seed}`); live.set(there[0]!.id, body); steps.push(`${i} add ${body}`); }
      else if (k === 2) { const body = `${live.get(id)!.split("#")[0]}#${n++}`; assert.ok(await till(i, { op: "edit", id, body })); live.set(id, body); steps.push(`${i} edit ${body}`); }
      else if (k === 3) { await ps[i]!.do(() => ps[i]!.api.act({ op: "remove", id })); live.delete(id); steps.push(`${i} remove`); }
      else if (k === 4) { at[i] = NEXT; w.g.head = NEXT; put(i); await ps[i]!.push(NEXT); steps.push(`${i} push`); } else { await ps[i]!.read(); steps.push(`${i} read`); } }
    lossy = false; w.g.head = NEXT; for (const i of [0, 1]) { at[i] = NEXT; put(i); await ps[i]!.push(NEXT); await ps[i]!.read(); await ps[i]!.read(); }
    const why = `seed ${seed}: ${steps.join("; ")}`; if (live.size) { let r = ""; for (let i = 0; i < 6; i++) { w.g.on = () => i < 4 && rnd(5) === 0 ? "lost" : undefined; r = await w.r.act({ key: KEY, op: "submit", event: "comment", head: NEXT }, DEVELOPER).then(() => "ok", e => e.message); if (r === "ok" || !(await bodies(w)).length) break; } assert.ok(w.g.sent.length, `${r} ${why}`); }
    const out = w.g.sent.flatMap(x => x.comments); assert.deepEqual(out.map(c => c.body).sort(), [...live.values()].sort(), why); for (const c of out) assert.equal(c.line, lineAt(c.body.split("#")[0]!, NEXT), why); ps.forEach(p => p.close());
  }
});
/**
 * What a developer does while answers get lost: the same words again or other ones in that place, a change begun earlier
 * and saved later, half a change nobody saves, a send from the other computer or from github.com, a new start of the worker. After each step every text
 * a page said was kept is there or went out, unless this very step changed or deleted it; and none ever goes out twice.
 */
test("random orders with lost answers and reads: no text a page said was kept is replaced, dropped or sent twice", async t => {
  const from = Number(process.env.FROM ?? 0);
  for (let seed = from; seed < from + Number(process.env.SEEDS ?? 8); seed++) {
    let z = seed * 6151 + 7; const rnd = (n: number) => { z = (Math.imul(z, 1103515245) + 12345) & 0x7fffffff; return (z >> 8) % n; }; forgetKept();
    const w = await worker(t), steps: string[] = [], must = new Set<string>(), begun: { i: number; id: string; was: string; body: string }[] = []; let n = 0, lossy = true;
    const net = over(w, () => HEAD, () => lossy && rnd(3) === 0), rpc = async (name: string, i: any) => { const out = await net(name, i); if (name === prReviewRpc.name && lossy && rnd(3) === 0) throw new Error("The connection was lost."); return out; };
    const ps = [await page(t, { rpc }), await page(t, { rpc })], places = [...CODE.map(c => ({ line: on(c), head: HEAD })), { reply: "PRRT_kw1" }, { reply: "PRRT_kw2" }];
    const why = () => `seed ${seed}: ${steps.join("; ")}`, sent = () => w.g.sent.flatMap(x => x.comments.map(c => c.body)), there = async (b: string) => sent().includes(b) || (await bodies(w)).includes(b);
    /** Pressed up to `times`; whether the page said it is done, else what it said last. */
    const press = async (i: number, a: object, times = 1) => { let said = ""; for (let k = 0; k < times && said !== "ok"; k++) await ps[i]!.do(async () => { said = await ps[i]!.api.act(a).then(() => "ok", (e: Error) => e.message); }); return said; };
    /** `was`: the one text this step may take away. */
    const check = async (was?: string, body?: string) => { for (const b of [...must]) if (!await there(b)) { assert.equal(b, was, `"${b}" is gone, ${why()}`); assert.ok(body === undefined || await there(body), `neither "${b}" nor "${body}", ${why()}`); must.delete(b); } assert.equal(new Set(sent()).size, sent().length, `twice, ${why()}`); };
    const add = async (i: number, body: string, at: object, times: number) => { const said = await press(i, { op: "add", ...at, body }, times); steps.push(`${i} add ${body} ${said.slice(0, 20)}`); if (said === "ok") { assert.ok(await there(body), `said to be added, ${why()}`); must.add(body); } await check(); };
    const save = async (e: typeof begun[number]) => { const said = await press(e.i, { op: "edit", id: e.id, body: e.body, was: e.was }, 1 + rnd(4)); steps.push(`${e.i} save ${e.was}>${e.body} ${said.slice(0, 20)}`); if (said === "ok") { assert.ok(await there(e.body), `said to be saved, ${why()}`); must.add(e.body); } await check(e.was, e.body); };
    for (let j = 0; j < 14; j++) {
      const i = rnd(2), k = rnd(10), seen = (ps[i]!.api.review?.comments ?? []) as { id: string; body: string }[], c = seen[rnd(seen.length || 1)];
      if (k < 3) { const at = places[rnd(places.length)]!; await add(i, `w${n++}`, at, 1 + rnd(3)); if (rnd(2)) await add(i, `w${n++}`, at, 1 + rnd(3)); }
      else if (k === 3 && c) begun.push({ i, id: c.id, was: c.body, body: `w${n++}` });
      else if (k === 4 && begun.length) await save(begun.splice(rnd(begun.length), 1)[0]!);
      else if (k === 5 && c) { const said = await press(i, { op: "remove", id: c.id }); steps.push(`${i} remove ${c.body} ${said.slice(0, 20)}`); const now = (await w.r.view(KEY)).comments; assert.ok(!now.some(x => x.id === c.id), why()); for (const b of [...must]) if (!await there(b)) must.delete(b); }
      else if (k === 6) { w.g.on = () => rnd(4) === 0 ? "lost" : undefined; steps.push(`${i} submit ${(await press(i, { op: "submit", event: "comment", head: HEAD })).slice(0, 30)}`); w.g.on = () => undefined; await check(); }
      else if (k === 7) { await w.again(); const p = w.g.pending; if (p) { w.g.sent.push({ id: p.id, event: "COMMENT", body: "", comments: p.comments, commit: HEAD }); w.g.pending = null; } steps.push(`restart${p ? ", sent on github.com" : ""}`); assert.equal(new Set(sent()).size, sent().length, why()); }
      // Half a change is typed and a page is opened anew: whatever is asked and however it is answered, nothing in the review or on GitHub changes.
      else if (k === 8 && (c as any)?.line) {
        const b = { line: (c as any).line, id: c!.id }, half = `half${n++}`, was = [await bodies(w), sent()]; writeKept(W.draftKey(KEY, b), { words: half, code: null, line: b.line, was: c!.body }, null as never); if (rnd(2)) boxOn(b);
        steps.push(`half a change of ${c!.body}`); const q = await page(t, { rpc }); await q.read(); assert.deepEqual([await bodies(w), sent()], was, why()); assert.ok([...keptKeys(`pr-review:${KEY}:line:`), ...keptKeys(`pr-review:${KEY}:edit-line:`)].some(x => (readKept(x, null) as any)?.words === half), `the words typed are gone, ${why()}`);
        q.close(); boxOn(null as never); for (const x of [...keptKeys(`pr-review:${KEY}:line:`), ...keptKeys(`pr-review:${KEY}:edit-line:`)]) writeKept(x, null as never, null as never); await ps[i]!.read();
      }
      else await ps[i]!.read();
    }
    lossy = false; for (const e of begun) await save(e); for (let i = 0; i < 6 && (await bodies(w)).length; i++) await press(0, { op: "submit", event: "comment", head: HEAD });
    assert.deepEqual(await bodies(w), [], why()); assert.deepEqual([...must].filter(b => !sent().includes(b)), [], why()); assert.equal(new Set(sent()).size, sent().length, why()); ps.forEach(p => p.close());
  }
});
/** The PR's review moves to the other computer whenever nothing waits; answers get lost, pages close with half a change typed. The list and the read after a move always come: nobody can tell of a review on a computer that was never heard. */
test("random orders while the review moves between two computers: it is never on both, and no text is lost or there twice", async t => {
  const from = Number(process.env.FROM ?? 0);
  for (let seed = from; seed < from + Number(process.env.SEEDS ?? 8); seed++) {
    let z = seed * 4759 + 11; const rnd = (n: number) => { z = (Math.imul(z, 1103515245) + 12345) & 0x7fffffff; return (z >> 8) % n; }; forgetKept();
    const on2 = { kiln: await worker(t), harbor: await worker(t) }, names = ["kiln", "harbor"] as const, steps: string[] = [], must = new Set<string>(); let at: "kiln" | "harbor" = "kiln", n = 0, lossy = true; const why = () => `seed ${seed}: ${steps.join("; ")}`;
    const net = (h: "kiln" | "harbor") => async (c: unknown, i: any) => { if (c === prInboxRpc) return LIST(h, at); const k = lossy && c !== prPatchRpc && c !== prLineNowRpc ? rnd(6) : 9; if (k === 0) throw new Error("lost"); const out = await answer(on2[h], c, i, HEAD); if (k === 1) throw new Error("lost"); return out; };
    const make = async () => { const f = createPrsFleet(names.map(h => ({ hostId: h, rpc: net(h) })) as never, () => "harbor")!; await f.read({} as never); return { f, p: await page(t, { fleet: f }) }; }; let v = await make();
    const waits = async () => ({ kiln: await bodies(on2.kiln), harbor: await bodies(on2.harbor) }), sent = () => names.flatMap(h => on2[h].g.sent.flatMap(x => x.comments.map(c => c.body)));
    const check = async () => { const w = await waits(), all = [...w.kiln, ...w.harbor, ...sent()]; assert.ok(!w.kiln.length || !w.harbor.length, `on both, ${why()}`); assert.equal(new Set(all).size, all.length, `twice, ${why()}`); for (const b of must) assert.ok(all.includes(b), `"${b}" is gone, ${why()}`); };
    for (let j = 0; j < 12; j++) {
      const k = rnd(7), w = await waits(), free = !w.kiln.length && !w.harbor.length;
      if (k < 2) { const a = { op: "add", ...(rnd(3) ? { line: on(CODE[rnd(4)]!), head: HEAD } : { reply: "PRRT_kw1" }), body: `w${n++}` }; let ok = false; for (let i = 0; i <= rnd(3) && !ok; i++) { await v.p.do(async () => { await v.p.api.act(a); ok = true; }); if (!ok && rnd(3) === 0) await v.p.read(); } if (ok) must.add(a.body); steps.push(`add ${a.body} ${ok}`); }
      else if (k === 2 && free) { at = at === "kiln" ? "harbor" : "kiln"; const body = `agent${n++}`; await on2[at].r.act({ key: KEY, op: "add", id: body, line: on("d();"), head: HEAD, body } as never, DEVELOPER); must.add(body); lossy = false; await v.p.do(() => v.f.read({} as never)); await v.p.read(); lossy = true; steps.push(`an agent on ${at}`); }
      else if (k === 3 && !free) { const h = w.kiln.length ? "kiln" : "harbor"; await on2[h].r.act({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER); steps.push(`sent from ${h}`); }
      else if (k === 4) { v.p.close(); v = await make(); steps.push("opened anew"); }
      else if (k === 5) { const c = v.p.api.review?.comments.find((x: any) => x.line); if (c && !v.p.fields().length) { writeKept(W.draftKey(KEY, { line: c.line, id: c.id }), { words: `half${n++}`, code: null, line: c.line, was: c.body }, null as never); steps.push(`half a change of ${c.body}`); v.p.close(); v = await make(); } }
      else await v.p.read();
      await check();
    }
    lossy = false; await v.p.do(() => v.f.read({} as never)); await v.p.read(); await v.p.read(); const w = await waits(), left = [...w.kiln, ...w.harbor]; if (left.length) assert.deepEqual(v.p.api.review.comments.map((c: any) => c.body).sort(), left.sort(), `on screen, ${why()}`); v.p.close();
  }
});
