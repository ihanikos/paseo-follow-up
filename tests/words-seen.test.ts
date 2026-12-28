// Words of a review saved from another window or device are never written over by one that hasn't seen them (`words-nobody-saw-stay`,
// invariant 1465.3): a verdict with others is refused, a save keeps both. Invented data only (acme/app #4417, example/app #41).
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { act as drawn, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { QueryClientProvider } from "@tanstack/react-query";
import { A, holds, host, openReal } from "./support/session-screen";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { BODY, HEAD, KEY, hub } from "./support/review-hub";
import { PrReviews } from "../server/pr-review";
import { DEVELOPER } from "../shared/actor";
import type { ReviewAct } from "../shared/pr-review";

const { ReviewBox, useReview } = await import("../client/pr-review"), { toastsNow } = await import("../client/toast-store");
const THEIRS = "The queue is never emptied.", MINE = "And the cap is too low.", BOTH = `${THEIRS}\n\n${MINE}`, NO = /written in this review since you looked/;

async function worker(t: TestContext) {
  const { g, api } = hub(), dir = await tempDir(t, "words-seen-"), r = trackPersistence(dir, new PrReviews({ dir, graphql: api.graphql, kept: () => ({ body: BODY, pending: null }) }));
  const act = (a: Omit<ReviewAct, "key">) => r.act({ key: KEY, ...a }, DEVELOPER), no = (a: Omit<ReviewAct, "key">) => act(a).then(() => "ok", e => (e as Error).message);
  return { g, r, act, no, words: async () => (await r.view(KEY)).summary };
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
test("on the PR's own page: Submit doesn't go past them, and the box has all the words for the next one", async t => {
  for (const mine of ["", MINE]) {
    const w = await worker(t), s = { key: KEY, repo: "acme/app", headSha: HEAD }; host.rpc.reply = (name, a) => name === "follow.pr-review" ? w.r.view(KEY) : w.r.act(a, DEVELOPER);
    const Page = () => { const r = useReview(s as never); return r.review ? createElement(ReviewBox, { ctx: { theme, compact: false, now: 0, openLink() {} }, pr: { ...s, number: 4417, url: "", open: true, mine: false }, review: r.review, act: r.act, start: "approve", onClose() {} }) : null; };
    let r!: Rendered; await drawn(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(Page, null)), { createNodeMock: () => null }); }); t.after(() => drawn(() => r.unmount()));
    const until = async (what: string, yes: () => unknown) => { for (let i = 0; i < 500; i++) { if (yes()) return; await drawn(async () => { await new Promise(done => setImmediate(done)); }); } assert.fail(what); };
    const said = (n: TestNode): string => n.children.map(x => typeof x === "string" ? x : said(x)).join(""), button = () => r.root.findAll(n => n.type === "Pressable" && /^Submit/.test(said(n)))[0], field = () => r.root.findAll(n => n.type === "TextInput")[0]!;
    await until("its box", button); await w.act({ op: "summary", summary: THEIRS }); if (mine) await drawn(async () => { field().props.onChangeText(mine); });
    const press = () => drawn(async () => { button()!.props.onPress({ stopPropagation() {} }); });
    await press(); const want = mine ? BOTH : THEIRS; await until("all the words", () => field().props.value === want); assert.equal(w.g.sent.length, 0); assert.ok(toastsNow().some(x => NO.test(x.message)));
    await until("not busy", () => !button()?.props.disabled); await press(); await until("sent", () => w.g.sent.length); assert.equal(w.g.sent[0]!.body, want);
  }
});
