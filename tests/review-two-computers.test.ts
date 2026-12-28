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
import { PrReviews } from "../server/pr-review";
import { DEVELOPER } from "../shared/actor";
import { prInboxRpc, prPatchRpc, prReviewActRpc, prReviewRpc } from "../shared/contracts";

const host = await import("./support/native/plugin-client.mjs" as string) as any;
const { useLineNotes, WaitingReply } = await import("../client/line-notes"); const { undoable, useReview } = await import("../client/pr-review"); const { toastsNow: toasts } = await import("../client/toast-store");
const { createPrsFleet, PrsFleetRouter } = await import("../client/prs-fleet"); const { forgetKept, keptKeys, readKept, writeKept } = await import("../client/kept"); const W = await import("../client/open-words");

/** Until no worker is answering, and what its answers start has run. */
let busy = 0; const rest = async () => { await act(async () => { let calm = 0; await until(() => (calm = busy ? 0 : calm + 1) > 2, "the workers' answers"); }); };
const PATCH: Record<string, string> = { [HEAD]: "@@ -0,0 +1,4 @@\n+a();\n+b();\n+charge(card);\n+d();", [NEXT]: "@@ -0,0 +1,6 @@\n+new1();\n+new2();\n+a();\n+b();\n+charge(card);\n+d();" };
async function worker(t: TestContext) { const { g, api } = hub(), dir = await tempDir(t, "two-computers-"); const make = () => trackPersistence(dir, new PrReviews({ dir, graphql: api.graphql, kept: () => ({ body: BODY, pending: null }) })); const w = { g, r: make(), again: async () => { await w.r.flush(); w.r = make(); } }; return w; }
type Worker = Awaited<ReturnType<typeof worker>>;
const answer = async (w: Worker, c: unknown, i: any, head: string) => { busy++; try { return await said(w, c, i, head); } finally { busy--; } };
const said = async (w: Worker, c: unknown, i: any, head: string) => c === prReviewRpc ? w.r.view(KEY) : c === prReviewActRpc ? w.r.act(i, DEVELOPER) : c === prPatchRpc ? { key: KEY, path: i.path, patch: PATCH[head]!, why: null, head } : {};
const BY = { [prReviewRpc.name]: prReviewRpc, [prReviewActRpc.name]: prReviewActRpc, [prPatchRpc.name]: prPatchRpc } as Record<string, unknown>;
/** `lose`: the worker does it, and the page never hears. */
const over = (w: Worker, head: () => string, lose: (i: any) => boolean = () => false) => async (name: string, i: any) => { const out = await answer(w, BY[name], i, head()); if (i.op && lose(i)) throw new Error("The connection was lost."); return out; };
async function page(t: TestContext, o: { rpc?: (name: string, i: any) => unknown; fleet?: any }) {
  let api: any; const client = testQueryClient({ defaultOptions: { queries: { retry: false } } }); if (o.rpc) host.rpc.reply = o.rpc;
  const Probe = ({ head }: { head: string }) => {
    const s = { key: KEY, repo: "acme/app", number: 4417, url: "", headSha: head, updatedAt: 1 }, rv = useReview(s as never), ctx = { theme, compact: false, now: NOW, openLink() {} };
    const l = useLineNotes({ ctx: ctx as never, s: s as never, review: rv.review, act: rv.act, files: new Set(["src/limiter.ts"]), open: true }); api = { ...rv, l };
    return createElement("View", {}, l.rest, ...l.threads.map(x => createElement("View", { key: x.id }, l.draw(x))), ...(l.replies?.of("PRRT_kw1") ?? []).map(n => createElement(WaitingReply, { key: n.id, ctx: ctx as never, k: KEY, n, act: rv.act } as never)));
  };
  const tree = (head: string) => createElement(QueryClientProvider, { client }, createElement(PrsFleetRouter as never, { fleet: o.fleet ?? null, alone: o.fleet ? "harbor" : undefined }, createElement(Probe, { head })));
  let r!: Rendered; await act(async () => { r = create(tree(HEAD), { createNodeMock: () => null }); }); await rest(); let up = true; const close = () => { if (up) act(() => r.unmount()); up = false; }; t.after(close);
  const p = { client, close, get api() { return api; }, push: async (h: string) => { await act(async () => r.update(tree(h))); await rest(); }, do: async (f: () => unknown) => { await act(async () => { await Promise.resolve(f()).catch(() => undefined); }); await rest(); },
    read: () => p.do(() => client.invalidateQueries({ queryKey: ["follow-up", "pr-review", KEY] })), fields: () => r.root.findAll((n: TestNode) => n.type === "TextInput").map((n: TestNode) => n.props.value as string),
    press: (title: string) => p.do(() => r.root.findAll((n: TestNode) => n.type === "Pressable" && JSON.stringify(n.findAll((x: TestNode) => x.type === "Text").map((x: TestNode) => x.children)).includes(`"${title}"`)).at(-1)!.props.onPress({ stopPropagation() {}, preventDefault() {} })),
    type: (v: string) => p.do(() => r.root.findAll((n: TestNode) => n.type === "TextInput").at(-1)!.props.onChangeText(v)) };
  return p;
}
const CODE = ["a();", "b();", "charge(card);", "d();"], lineAt = (code: string, head: string) => CODE.indexOf(code) + (head === HEAD ? 1 : 3);
const on = (code: string, head = HEAD) => { const i = CODE.indexOf(code); return { path: "src/limiter.ts", side: "new" as const, line: lineAt(code, head), code: [code], around: [CODE.slice(0, i).reverse(), CODE.slice(i + 1)] as [string[], string[]] }; };
const bodies = async (w: Worker) => (await w.r.view(KEY)).comments.map(c => c.body), boxOn = (b: object) => writeKept(`pr-review:${KEY}:line-box`, b, null as never);
const open = (code: string, words: string) => { const b = { line: { ...on(code), head: HEAD } }; boxOn(b); writeKept(W.draftKey(KEY, b), { words, code: null, line: b.line }, null as never); };

test("the answer to Add is lost and it is pressed again: one comment, with the words as they are now", async t => {
  for (const change of [false, true]) { forgetKept(); const w = await worker(t); let n = 0; open("charge(card);", "Only once."); const p = await page(t, { rpc: over(w, () => HEAD, i => i.op === "add" && n++ === 0) });
    await p.press("Add"); assert.deepEqual(p.fields(), ["Only once."], "the box stays with its words"); if (change) await p.type("Only once, please."); await p.press("Add"); assert.equal(n, 2);
    assert.deepEqual(await bodies(w), [change ? "Only once, please." : "Only once."]); assert.deepEqual(p.fields(), []); p.close(); }
});
test("the answer to a reply or to Undo of a delete is lost: pressed again it is there once", async t => {
  forgetKept(); const w = await worker(t); let n = 0; const p = await page(t, { rpc: over(w, () => HEAD, i => i.op === "add" && n++ % 2 === 0) });
  await p.do(() => p.api.act({ op: "add", reply: "PRRT_kw1", body: "Yes." })); await p.do(() => p.api.act({ op: "add", reply: "PRRT_kw1", body: "Yes." })); assert.deepEqual(await bodies(w), ["Yes."]);
  await p.do(() => p.api.act({ op: "add", reply: "PRRT_kw1", body: "And more." })); await p.do(() => p.api.act({ op: "add", reply: "PRRT_kw1", body: "And more." })); assert.deepEqual(await bodies(w), ["Yes.", "And more."], "a second one is its own");
  const c = p.api.review.comments[0]; await p.do(() => p.api.act({ op: "remove", id: c.id })); undoable(p.api.act, c, ((k: string) => k) as never); const undo = toasts().at(-1)!.actions![0]!.onPress; await p.do(undo); await p.do(undo); await p.do(undo); assert.deepEqual((await bodies(w)).sort(), ["And more.", "Yes."]);
});
test("a comment whose adding was heard late never comes back once it was deleted or sent, after a restart too", async t => {
  const w = await worker(t), add = (id: string) => w.r.act({ key: KEY, op: "add", id, line: on("a();"), head: HEAD, body: id }, DEVELOPER); await add("one"); await add("two"); await w.r.act({ key: KEY, op: "remove", id: "one" }, DEVELOPER); await add("one"); assert.deepEqual(await bodies(w), ["two"]);
  await w.r.act({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER); await w.again(); await add("one"); await add("two"); assert.deepEqual(await bodies(w), []); assert.equal(w.g.sent.length, 1);
});
test("a comment sent or deleted elsewhere while it is edited here: its words stay in view as a new one on the same lines, and count", async t => {
  for (const how of ["submit", "remove"] as const) for (const shut of [false, true]) { forgetKept(); const words = `Why here, and not after the check? ${how} ${shut}`, w = await worker(t), p = await page(t, { rpc: over(w, () => HEAD) });
    await p.do(() => p.api.act({ op: "add", line: on("charge(card);"), head: HEAD, body: "Why here?" })); const [c] = p.api.review.comments; await p.press("Edit"); await p.type(words); if (shut) await p.do(() => p.api.l.press.close());
    await w.r.act({ key: KEY, op: how, ...(how === "submit" ? { event: "comment", head: HEAD } : { id: c.id }) }, DEVELOPER); await p.read();
    if (!shut) { assert.deepEqual(p.fields(), [words]); assert.ok(W.openBox(KEY, p.api.review.comments)?.words); }
    let asks = false; await p.do(() => { asks = W.unadded(KEY, p.api.review.comments, ((k: string) => k) as never); }); assert.equal(asks, true); assert.deepEqual(p.fields(), [words]);
    await p.press("Add"); assert.deepEqual(await bodies(w), [words]); assert.equal(keptKeys(`pr-review:${KEY}:`).filter(k => /:(line|edit-line):/.test(k)).length, 0); p.close(); }
});
test("a verdict asks about a changed comment whose box was put away", async t => {
  forgetKept(); const w = await worker(t), p = await page(t, { rpc: over(w, () => HEAD) }); await p.do(() => p.api.act({ op: "add", line: on("charge(card);"), head: HEAD, body: "Why here?" })); await p.press("Edit"); await p.type("Better."); await p.do(() => p.api.l.press.close()); assert.deepEqual(p.fields(), []);
  let asks = false; await p.do(() => { asks = W.unadded(KEY, p.api.review.comments, ((k: string) => k) as never); }); assert.equal(asks, true); assert.deepEqual(p.fields(), ["Better."]); await p.press("Save"); assert.deepEqual(await bodies(w), ["Better."]);
});
test("a waiting reply sent elsewhere while it is edited here: its words stay in its thread, and go as a new reply", async t => {
  forgetKept(); const w = await worker(t), p = await page(t, { rpc: over(w, () => HEAD) }); await p.do(() => p.api.act({ op: "add", reply: "PRRT_kw1", body: "Yes." })); await p.press("Edit"); await p.type("Yes, per client.");
  await w.r.act({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER); await p.read(); assert.deepEqual(p.fields(), ["Yes, per client."]); assert.deepEqual(W.openBox(KEY, p.api.review.comments), { at: "PRRT_kw1", words: "Yes, per client." });
  await p.press("Add reply"); assert.deepEqual((await w.r.view(KEY)).comments.map(c => [c.reply, c.body]), [["PRRT_kw1", "Yes, per client."]]); assert.deepEqual(p.fields(), []); assert.equal(W.openBox(KEY, p.api.review.comments), null);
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
