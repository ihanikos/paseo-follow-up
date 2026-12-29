// Words of a review saved from another window or device are never written over by one that hasn't seen them (`words-nobody-saw-stay`,
// invariant 1465.3): a verdict with others is refused, a save keeps both. Invented data only (acme/app #4417, example/app #41).
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { act as drawn, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { notifyManager, QueryClientProvider } from "@tanstack/react-query";
import { A, holds, host, openReal } from "./support/session-screen";
import { until as waitFor } from "./support/until";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { BODY, HEAD, KEY, NEXT, hub } from "./support/review-hub";
import { PrReviews } from "../server/pr-review";
import { DEVELOPER, agentActor } from "../shared/actor";
import { RPC_TOOLS } from "../server/agent-parity";
import { AgentActions } from "../server/agent-actions";
import { reviewActSchema, SUMMARY_MAX, type ReviewAct } from "../shared/pr-review";

const { ReviewBox, useReview } = await import("../client/pr-review"), { toastsNow } = await import("../client/toast-store"), { forgetKept } = await import("../client/kept"), { alsoTold } = await import("../client/review-words");
const THEIRS = "The queue is never emptied.", MINE = "And the cap is too low.", BOTH = `${THEIRS}\n\n${MINE}`, NO = /written in this review since you looked/;

async function worker(t: TestContext, now = Date.now) {
  const { g, api } = hub(), dir = await tempDir(t, "words-seen-"), r = trackPersistence(dir, new PrReviews({ dir, now, graphql: api.graphql, kept: () => ({ body: BODY, pending: null }) }));
  const act = (a: Omit<ReviewAct, "key">) => r.act({ key: KEY, ...a }, DEVELOPER), no = (a: Omit<ReviewAct, "key">) => act(a).then(() => "ok", e => (e as Error).message);
  const again = async () => { (r as any).held.stop(); await r.flush(); const x = trackPersistence(dir, new PrReviews({ dir, now, graphql: api.graphql, kept: () => ({ body: BODY, pending: null }) })); return (a: Omit<ReviewAct, "key">) => x.act({ key: KEY, ...a }, DEVELOPER).then(() => "ok", e => (e as Error).message); };
  return { g, r, act, no, again, words: async () => (await r.view(KEY)).summary };
}
test("words-nobody-saw-stay: a verdict or a save that hasn't seen the review's words changes nothing", async t => {
  const w = await worker(t); await w.act({ op: "summary", summary: THEIRS });
  for (const summary of ["", MINE]) for (const op of ["hold", "submit"] as const) assert.match(await w.no({ op, event: "approve", head: HEAD, summary, seen: ["", summary] }), NO);
  const saved = await w.act({ op: "summary", summary: MINE, seen: ["", MINE] }); assert.equal(saved.unseen, true); assert.equal(saved.review.summary, THEIRS); assert.equal(await w.words(), THEIRS); assert.equal(w.g.sent.length, 0);
});
test("words that were seen, or go along, or a page of an older version that says nothing: as before", async t => {
  for (const a of [{ summary: MINE, seen: [THEIRS] }, { summary: BOTH, seen: [""] }, { summary: MINE }]) for (const op of ["summary", "hold", "submit"] as const) {
    const w = await worker(t); await w.act({ op: "summary", summary: THEIRS }); assert.equal(await w.no({ op, ...a, ...(op === "summary" ? {} : { event: "comment", head: HEAD }) }), "ok"); if (op !== "submit") assert.equal(await w.words(), a.summary); else assert.equal(w.g.sent[0]!.body, a.summary);
  }
});
test("an agent's summary goes over the words its dry run showed, never over the developer's since", async t => {
  for (const op of ["summary", "submit", "hold"]) for (const first of ["", "Old words."]) {
    const w = await worker(t), tool = RPC_TOOLS.find(x => x.name === "pr_review")! as any; if (first) await w.act({ op: "summary", summary: first });
    const rpc = { validate: async (_n: string, i: unknown) => i, call: async (n: string, i: any, actor: never) => n === "follow.pr-review-plan" ? w.r.plan(i, actor) : w.r.act(i, actor) };
    const f = new AgentActions({ rpc, agentTitle: async () => "Agent" } as never) as any; f.note = async () => undefined; f.onTheirWord = (_c: string, _t: string, _i: unknown, run: (now?: unknown) => unknown) => run(_i);
    const args = { key: KEY, op, summary: MINE, ...(op === "summary" ? {} : { event: "comment", head: HEAD }) }, dry = async () => { let run!: () => Promise<unknown>; f.plan = (_c: string, _t: string, go: () => Promise<unknown>) => { run = go; return "p1"; }; const out = await f.runRpc("a-2", tool, tool.input.parse(args)); return { out, run }; };
    const plan = await dry(); assert.equal(plan.out.before.was, first, "the agent sees what it replaces"); await w.act({ op: "summary", summary: THEIRS }); await assert.rejects(plan.run(), NO); assert.equal(await w.words(), THEIRS); assert.equal(w.g.sent.length, 0);
    const again = await dry(); assert.equal(again.out.before.was, THEIRS); await again.run(); if (op === "submit") assert.equal(w.g.sent[0]!.body, MINE); else assert.equal(await w.words(), MINE);
  }
});
test("in the session: Undo before the verdict is answered, and another window's words are there: both are in the box", async t => {
  let free!: () => void; const slow = new Promise<void>(done => { free = done; }), { m, s } = await openReal(t, { onAct: (m, a) => a.op === "hold" ? slow.then(() => m.act(a)) : m.act(a) });
  await s.pass(2000); await s.press("Comment"); await s.type(MINE); m.sum[A] = THEIRS; await s.press("Comment"); await s.press("Undo"); await s.settle(); free(); await s.pass(8000);
  assert.equal(m.has[A], undefined); assert.equal(m.sum[A], BOTH); assert.equal(s.field(), BOTH);
});
test("a text that is too long to save isn't remembered as sent, so the shorter one after it can be saved", () => {
  const long = "x".repeat(SUMMARY_MAX + 1), fits = "y".repeat(SUMMARY_MAX);
  assert.deepEqual(alsoTold(["What was there."], long), ["What was there."]); assert.deepEqual(alsoTold(["What was there.", long], fits), ["What was there.", fits], "one remembered before goes too");
});
test("many saves that fail: the texts that are remembered stay few, the first one among them", () => {
  let had = ["What was there."]; for (let i = 0; i < 90; i++) had = alsoTold(alsoTold(had, `Text ${i}`), `Text ${i}`);
  assert.equal(had.length, 20); assert.equal(had[0], "What was there."); assert.equal(had.at(-1), "Text 89"); assert.equal(new Set(had).size, had.length);
});
test("in the session: a verdict pressed in a window that hasn't seen them doesn't go, and all the words are in its box", async t => {
  for (const mine of ["", MINE]) {
    const { m, s } = await openReal(t); await s.pass(2000); if (mine) { await s.press("Comment"); await s.type(mine); } m.sum[A] = THEIRS;
    await s.press(mine ? "Comment" : "Approve"); await s.pass(3000); assert.equal(holds(s.writes).length, 1); assert.equal(m.has[A], undefined, "nothing waits to go"); assert.equal(m.sum[A], mine ? BOTH : THEIRS);
    await s.press("Back"); assert.match(s.texts(), NO, "it is said why"); await s.press("Comment"); assert.equal(s.field(), mine ? BOTH : THEIRS); await s.leave(); t.mock.timers.reset(); t.mock.restoreAll();
  }
});
test("in the session: words typed and saved in a window that hasn't seen them go under the others, once", async t => {
  const { m, s } = await openReal(t); await s.pass(2000); m.sum[A] = THEIRS; await s.press("Comment"); await s.type(MINE); await s.pass(5000); assert.equal(m.sum[A], BOTH); assert.equal(s.field(), BOTH);
  await s.type(`${BOTH} Per key.`); await s.pass(5000); assert.equal(m.sum[A], `${BOTH} Per key.`);
});
/** The review box on the PR's own page, over a worker that answers as `reply` says. */
async function prPage(t: TestContext, w: Awaited<ReturnType<typeof worker>>, reply: (a: ReviewAct) => unknown = a => w.r.act(a, DEVELOPER)) {
  const s = { key: KEY, repo: "acme/app", headSha: HEAD }; host.rpc.reply = (name, a) => name === "follow.pr-review" ? w.r.view(KEY) : reply(a);
  const Page = () => { const r = useReview(s as never); return r.review ? createElement(ReviewBox, { ctx: { theme, compact: false, now: 0, openLink() {} }, pr: { ...s, number: 4417, url: "", open: true, mine: false }, review: r.review, act: r.act, start: "approve", onClose() {} }) : null; };
  let r!: Rendered, open = true; await drawn(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(Page, null)), { createNodeMock: () => null }); });
  const close = async () => { if (open) { open = false; await drawn(() => r.unmount()); } }; t.after(close);
  const until = (what: string, yes: () => unknown) => waitFor(async () => { if (await yes()) return true; await drawn(async () => { await new Promise(done => setImmediate(done)); }); return !!await yes(); }, what);
  const said = (n: TestNode): string => n.children.map(x => typeof x === "string" ? x : said(x)).join(""), button = (title = /^Submit/) => r.root.findAll(n => n.type === "Pressable" && title.test(said(n)))[0], field = () => r.root.findAll(n => n.type === "TextInput")[0]!;
  await until("its box", button);
  return { close, until, button, words: () => field().props.value as string, type: (v: string) => drawn(async () => { field().props.onChangeText(v); }), blur: () => drawn(async () => { field().props.onBlur(); }), press: (title?: RegExp) => drawn(async () => { button(title)!.props.onPress({ stopPropagation() {} }); }) };
}
test("on the PR's own page a save that fails is said, and the words are in the box again when the page is opened again", async t => {
  forgetKept(); const w = await worker(t); let away = true; const net = (a: ReviewAct) => { if (away) throw new Error("The connection was lost."); return w.r.act(a, DEVELOPER); };
  let p = await prPage(t, w, net); await p.type(MINE); await p.blur(); await p.until("said", () => toastsNow().some(x => /Not saved: The connection was lost/.test(x.message))); await p.close(); assert.equal(await w.words(), "");
  // Saved elsewhere meanwhile: both are there, once each.
  await w.act({ op: "summary", summary: THEIRS }); away = false; p = await prPage(t, w, net); await p.until("both", () => p.words() === BOTH); await p.blur(); await p.until("saved", async () => await w.words() === BOTH); await p.close();
  p = await prPage(t, w, net); assert.equal(p.words(), BOTH); await p.press(); await p.until("sent", () => w.g.sent.length); assert.equal(w.g.sent[0]!.body, BOTH); await p.close(); p = await prPage(t, w, net); assert.equal(p.words(), "", "nothing is left of them");
});
test("on the PR's own page a Summary that was too long to save is made shorter: it is saved and sent", async t => {
  forgetKept(); const w = await worker(t), sent = (a: ReviewAct) => w.r.act(reviewActSchema.parse(a) as ReviewAct, DEVELOPER); let p = await prPage(t, w, sent); const n = toastsNow().length;
  await p.type("x".repeat(SUMMARY_MAX + 1)); await p.blur(); await p.until("said", () => toastsNow().length > n); await p.close(); assert.equal(await w.words(), "");
  p = await prPage(t, w, sent); await p.type(MINE); await p.blur(); await p.until("saved", async () => await w.words() === MINE); await p.press(); await p.until("sent", () => w.g.sent.length); assert.equal(w.g.sent[0]!.body, MINE);
});
test("on the PR's own page Submit is pressed while a save is on its way, or right after its answer: the box is never empty in between, and the words go", async t => {
  // The page hears of what the worker answered a moment later than the box: held back here, so it doesn't depend on which comes first.
  const later: (() => void)[] = []; t.after(() => notifyManager.setScheduler(f => setTimeout(f, 0)));
  for (const when of ["on its way", "answered"]) {
    forgetKept(); const w = await worker(t); let answer!: () => void; const slow = new Promise<void>(done => { answer = done; }), n = toastsNow().length;
    const p = await prPage(t, w, async a => { const out = await w.r.act(a, DEVELOPER); if (a.op === "summary") await slow; return out; });
    await p.type(MINE); await p.blur(); await p.until("saved", async () => await w.words() === MINE);
    if (when === "answered") { notifyManager.setScheduler(f => { later.push(f); }); answer(); await p.until("the answer", () => later.length); for (let i = 0; i < 20; i++) { await drawn(async () => { await new Promise(done => setImmediate(done)); }); assert.equal(p.words(), MINE); } }
    await p.press(); notifyManager.setScheduler(f => setTimeout(f, 0)); for (const f of later.splice(0)) f();
    await p.until("sent, or why not", () => w.g.sent.length || toastsNow().length > n); assert.deepEqual(w.g.sent.map(x => x.body), [MINE], toastsNow().at(-1)?.message); answer(); await p.close();
  }
});
test("on the PR's own page more is typed while Discard review is on its way: only what was there is cleared", async t => {
  for (const more of [true, false]) {
    forgetKept(); const w = await worker(t); await w.act({ op: "summary", summary: THEIRS }); let free!: () => void; const slow = new Promise<void>(done => { free = done; });
    let p = await prPage(t, w, a => a.op === "discard" ? slow.then(() => w.r.act(a, DEVELOPER)) : w.r.act(a, DEVELOPER)); await p.type(`${THEIRS} Per key.`); await p.press(/^Discard review/); await p.press(/^Discard 0/);
    if (more) await p.type(MINE); free(); await p.until("discarded", async () => await w.words() === "" && !p.button(/^Discard 0/)); await p.close(); p = await prPage(t, w); assert.equal(p.words(), more ? MINE : "");
    // They were typed over what is discarded by now: that never holds them back.
    if (more) { await p.press(); await p.until("sent", () => w.g.sent.length); assert.equal(w.g.sent[0]!.body, MINE); } await p.close();
  }
});
test("on the PR's own page the app is killed before the field is left: the words are there again", async t => {
  forgetKept(); const w = await worker(t); let p = await prPage(t, w); await p.type(MINE); await p.close(); p = await prPage(t, w); assert.equal(p.words(), MINE);
});
test("on the PR's own page: Submit doesn't go past them, and the box has all the words for the next one", async t => {
  for (const mine of ["", MINE]) {
    forgetKept(); const w = await worker(t), p = await prPage(t, w); await w.act({ op: "summary", summary: THEIRS }); if (mine) await p.type(mine);
    await p.press(); const want = mine ? BOTH : THEIRS; await p.until("all the words", () => p.words() === want); assert.equal(w.g.sent.length, 0); assert.ok(toastsNow().some(x => NO.test(x.message)));
    await p.until("not busy", () => !p.button()?.props.disabled); await p.press(); await p.until("sent", () => w.g.sent.length); assert.equal(w.g.sent[0]!.body, want); await p.close();
  }
});
/** A worker whose first Submit gets no answer though it arrives, and a clock that is past the time GitHub needs for it. */
async function unanswered(t: TestContext, summary = MINE) {
  const clock = { at: Date.now() }, w = await worker(t, () => clock.at); w.g.on = op => op === "addPullRequestReview" ? "lost" : undefined;
  await assert.rejects(w.act({ op: "submit", event: "comment", head: HEAD, summary, seen: ["", summary] }), /socket hang up/); w.g.on = () => undefined; clock.at += 60_000; assert.equal(w.g.sent.length, 1); return w;
}
test("a Submit that got no answer is pressed again, and another window saved other words meanwhile: those stay in the review", async t => {
  const w = await unanswered(t); await w.act({ op: "summary", summary: THEIRS, seen: [""] });
  const out = await w.act({ op: "submit", event: "comment", head: HEAD, summary: MINE, seen: ["", MINE] }); assert.equal(out.sent?.event, "comment", "it had arrived"); assert.equal(w.g.sent.length, 1); assert.equal(await w.words(), THEIRS);
  // More typed here as well: both are kept. Words this window had seen are what it typed over.
  const b = await unanswered(t); await b.act({ op: "summary", summary: THEIRS, seen: [""] }); assert.match(await b.no({ op: "submit", event: "comment", head: HEAD, summary: "Per key.", seen: ["", MINE] }), /arrived on the first try/); assert.equal(await b.words(), `${THEIRS}\n\nPer key.`);
  const c = await unanswered(t); await c.act({ op: "summary", summary: THEIRS, seen: [""] }); await c.no({ op: "submit", event: "comment", head: HEAD, summary: "Per key.", seen: ["", MINE, THEIRS] }); assert.equal(await c.words(), "Per key."); assert.equal(c.g.sent.length, 1);
});
test("a Submit that got no answer, then the same verdict in the session: it has gone, and nothing is sent again", async t => {
  const w = await unanswered(t), out = await w.act({ op: "hold", hold: "h1", event: "comment", head: HEAD, summary: MINE, seen: ["", MINE] });
  assert.deepEqual([out.review.held?.id, out.review.held?.state, out.review.held?.event], ["h1", "sent", "comment"]); assert.equal(out.review.summary, ""); assert.equal(w.g.sent.length, 1);
});
test("words that were sent on this commit already are asked about once before they go again, whoever still has them in a box", async t => {
  const again = /sent already. Press again to send them once more/;
  // The page was closed before the answer came, so its box still has them.
  const w = await worker(t); await w.act({ op: "submit", event: "comment", head: HEAD, summary: MINE }); for (const op of ["submit", "hold"] as const) {
    const a = { op, event: "comment" as const, head: HEAD, summary: `${MINE} `, seen: ["", MINE] }; if (op === "submit") { assert.match(await w.no(a), again); assert.equal(w.g.sent.length, 1); assert.equal(await w.no(a), "ok", "pressed again they go"); assert.equal(w.g.sent.length, 2); } else assert.match(await w.no(a), again);
  }
  assert.equal(await w.no({ op: "submit", event: "comment", head: HEAD, summary: "Per key." }), "ok"); assert.equal(await w.no({ op: "submit", event: "approve", head: HEAD, summary: "" }), "ok", "an approval without words has none to ask about");
  // Another verdict after one that arrived without its answer: it is said, and the words are asked about too.
  const b = await unanswered(t), approve = { op: "submit" as const, event: "approve" as const, head: HEAD, summary: MINE, seen: ["", MINE] }; assert.match(await b.no(approve), /arrived on the first try/); assert.match(await b.no(approve), again); assert.equal(b.g.sent.length, 1);
  b.g.head = NEXT; assert.equal(await b.no({ ...approve, head: NEXT }), "ok", "on a new commit the same words are new");
});
test("the same words with another verdict are another review: they go, and each verdict is asked about for itself", async t => {
  const again = /sent already. Press again to send them once more/, a = (event: ReviewAct["event"], summary = MINE) => ({ op: "submit" as const, event, head: HEAD, summary, seen: ["", MINE] });
  const w = await worker(t); await w.act(a("comment")); assert.equal(await w.no(a("approve")), "ok"); assert.equal(await w.no(a("request_changes", "Per key.")), "ok"); assert.equal(w.g.sent.length, 3);
  for (const event of ["comment", "approve"] as const) assert.match(await w.no(a(event)), again); assert.equal(w.g.sent.length, 3); assert.equal(await w.no(a("approve")), "ok"); assert.equal(await w.no(a("comment")), "ok");
});
test("a verdict that waits is replaced by another one with its words: the first one's window still has them, so they are asked about", async t => {
  const again = /sent already. Press again to send them once more/, a = (op: "hold" | "submit", event: ReviewAct["event"], hold?: string) => ({ op, event, head: HEAD, summary: MINE, seen: ["", MINE], ...(hold ? { hold } : {}) });
  const w = await worker(t); await w.act(a("hold", "comment", "h1")); assert.equal(await w.no(a("submit", "approve")), "ok"); assert.equal(w.g.sent.length, 1);
  assert.match(await w.no(a("hold", "comment", "h2")), again); assert.equal(await w.no(a("hold", "comment", "h3")), "ok", "pressed again it waits to go");
  // The worker was started again while it waited.
  const k = await worker(t); await k.act(a("hold", "comment", "h1")); const next = await k.again(); assert.equal(await next(a("submit", "approve")), "ok"); assert.match(await next(a("hold", "comment", "h2")), again);
  const b = await worker(t); await b.act(a("hold", "comment", "h1")); await b.act({ op: "undo", hold: "h1" }); await b.act(a("submit", "approve")); assert.match(await b.no(a("submit", "comment")), again); 
  // Whatever is pressed next: the box that kept them offers all three.
  const c = await worker(t); await c.act(a("hold", "request_changes", "h1")); await c.act(a("submit", "approve")); assert.match(await c.no(a("hold", "comment", "h2")), again); assert.equal(c.g.sent.length, 1); assert.equal(await c.no(a("hold", "comment", "h3")), "ok");
});
test("words went from another computer while more was typed after them here: whatever the verdict, the first part is asked about", async t => {
  const w = await worker(t), a = (event: ReviewAct["event"], summary: string) => ({ op: "submit" as const, event, head: HEAD, summary, seen: ["", MINE] }); await w.act({ op: "summary", summary: MINE }); await w.act(a("approve", MINE));
  for (const event of ["comment", "request_changes"] as const) assert.match(await w.no(a(event, `${MINE} Per key.`)), /Part of this was sent already/); assert.equal(w.g.sent.length, 1);
  assert.equal(await w.no(a("comment", "Per key.")), "ok"); assert.match(await w.no(a("approve", `${MINE} Per key.`)), /Part of this/, "a review since then changes nothing");
});
test("an agent that sends words which went already is asked the same, and gets through the same way; its answer is never the developer's", async t => {
  const again = /sent already. Press again to send them once more/, agent = agentActor("a-2", "Agent"), a = { key: KEY, op: "submit" as const, event: "comment" as const, head: HEAD, summary: MINE };
  const w = await worker(t); await w.act({ op: "submit", event: "comment", head: HEAD, summary: MINE });
  const tool = RPC_TOOLS.find(x => x.name === "pr_review")! as any, rpc = { validate: async (_n: string, i: unknown) => i, call: async (n: string, i: any, actor: never) => n === "follow.pr-review-plan" ? w.r.plan(i, actor) : w.r.act(i, actor) };
  const f = new AgentActions({ rpc, agentTitle: async () => "Agent" } as never) as any; f.note = async () => undefined; f.onTheirWord = (_c: string, _t: string, _i: unknown, run: (now?: unknown) => unknown) => run(_i);
  const dry = async () => { let run!: () => Promise<unknown>; f.plan = (_c: string, _t: string, go: () => Promise<unknown>) => { run = go; return "p1"; }; await f.runRpc("a-2", tool, tool.input.parse(a)); return run; };
  await assert.rejects((await dry())(), again); assert.equal(w.g.sent.length, 1);
  assert.match(await w.no({ op: "submit", event: "comment", head: HEAD, summary: MINE }), again, "the developer wasn't asked yet"); await assert.rejects(w.r.act(a, agent), again);
  await (await dry())(); assert.equal(w.g.sent.length, 2, "confirmed again it goes");
});
test("refused, the words stay in the box: in the session and on the PR's own page the second press sends them", async t => {
  const again = /sent already. Press again to send them once more/; forgetKept();
  const w = await worker(t); await w.act({ op: "submit", event: "approve", head: HEAD, summary: MINE }); await w.act({ op: "submit", event: "comment", head: HEAD, summary: MINE });
  const p = await prPage(t, w); await p.type(MINE); await p.press(); await p.until("said", () => toastsNow().some(x => again.test(x.message))); await p.until("not busy", () => !p.button()?.props.disabled); assert.equal(p.words(), MINE); assert.equal(w.g.sent.length, 2);
  await p.press(); await p.until("sent", () => w.g.sent.length === 3); assert.equal(w.g.sent[2]!.body, MINE); await p.close();
  let asked = false; const { m, s } = await openReal(t, { onAct: (m, a) => { if (a.op === "hold" && !asked) { asked = true; throw new Error("These very words were sent already. Press again to send them once more."); } return m.act(a); } });
  await s.pass(2000); await s.press("Comment"); await s.type(MINE); await s.press("Comment"); await s.pass(3000); assert.equal(m.has[A], undefined);
  await s.press("Back"); assert.match(s.texts(), again, "it is said why"); await s.press("Comment"); assert.equal(s.field(), MINE); await s.press("Comment"); await s.pass(1000); assert.equal(holds(s.writes).length, 2); assert.equal(holds(s.writes)[1]!.summary, MINE); assert.ok(m.has[A], "and it waits to go");
});
test("words that went while more was typed after them are asked about too: only the new ones go once the first part is taken out", async t => {
  const start = /Part of this was sent already/, more = { op: "submit" as const, event: "comment" as const, head: HEAD, seen: [MINE] };
  const w = await worker(t); await w.act({ op: "submit", event: "comment", head: HEAD, summary: MINE });
  assert.match(await w.no({ ...more, summary: `${MINE} Per key.` }), start); assert.equal(w.g.sent.length, 1); assert.equal(await w.no({ ...more, summary: "Per key." }), "ok"); assert.equal(w.g.sent[1]!.body, "Per key.");
  const b = await worker(t); await b.act({ op: "submit", event: "comment", head: HEAD, summary: "Fix this" }); assert.equal(await b.no({ ...more, summary: "Fix these" }), "ok"); assert.equal(await b.no({ ...more, summary: "Fix thesert" }), "ok", "only whole words that went count");
  assert.match(await b.no({ ...more, summary: "Fix thesert\nand that" }), start); assert.equal(await b.no({ ...more, summary: "Fix thesert\nand that" }), "ok", "pressed again it goes as it is");
  // Put under another window's words and sent there: here they are still in the box.
  const c = await worker(t); await c.act({ op: "submit", event: "comment", head: HEAD, summary: BOTH }); assert.match(await c.no({ ...more, summary: MINE }), /These very words were sent already/); assert.match(await c.no({ ...more, summary: `Hm. ${BOTH}` }), start); assert.equal(c.g.sent.length, 1);
});
