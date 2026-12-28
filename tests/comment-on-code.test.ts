// Invariant 1465.6 (`a-comment-on-code-goes-with-the-review`): comments on lines of code and answers in threads wait with
// the unsent review and go out in it, all of them, once each, on the lines they were written on, or the review stays here.
// The fake keeps GitHub's side as measured on a real pull request. Invented data only (acme/app #4417, by alice).
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { PrReviews } from "../server/pr-review";
import { DEVELOPER, agentActor } from "../shared/actor";
import { commentWhere, foundWaiting, oldCode, restoreAct, reviewForAgent, type ReviewAct } from "../shared/pr-review";
import { RPC_TOOLS } from "../server/agent-parity";

const KEY = "acme/app#4417", HEAD = "c0ffee1", NEXT = "c0ffee2", BODY = "Caps each client at 40 requests a second.";
type There = { id: string; body: string; path: string; line: number | null; from?: number; side?: string; reply?: string };
/** GitHub: one pending review, which goes away with its last comment; a line it has no place for is an empty thread. */
function hub() {
  const g = { head: HEAD, pending: null as null | { id: string; commit?: string; comments: There[] }, sent: [] as { id: string; event: string; body: string; comments: There[]; commit: string }[], n: 0, /** Comments past the ones a read brings. */ unread: 0, log: [] as string[], files: ["src/limiter.ts"],
    /** Runs before each write; "lost": it is done but the answer never comes. */ on: (_: string, _v?: Record<string, string>) => undefined as undefined | "lost" | "fail" };
  const api = checkedApi({ graphql: async (_r: string, q: string, v: Record<string, string>) => {
    if (v.thread && !q.startsWith("mutation")) return { data: { node: { comments: { nodes: [{ id: `first_${v.thread}` }] } } } };
    if (!q.startsWith("mutation")) return { data: { repository: { pullRequest: { id: "PR_1", state: "OPEN", headRefOid: g.head, viewerDidAuthor: false, body: BODY,
      reviews: { nodes: g.pending ? [{ id: g.pending.id, body: "", viewerDidAuthor: true, commit: { oid: g.pending.commit ?? g.head }, comments: { totalCount: g.pending.comments.length + g.unread, nodes: g.pending.comments.map(c => ({ ...c, originalLine: c.line, line: g.pending!.commit && g.pending!.commit !== g.head ? null : c.line, replyTo: c.reply ? { id: `first_${c.reply}` } : null })) } }] : [] },
      submitted: { nodes: g.sent.map((x, i) => ({ id: x.id, state: ({ APPROVE: "APPROVED", REQUEST_CHANGES: "CHANGES_REQUESTED" } as Record<string, string>)[x.event] ?? "COMMENTED", submittedAt: new Date(Date.UTC(2027, 0, 5, 9, i)).toISOString(), viewerDidAuthor: true, url: `https://github.com/acme/app/pull/4417#${x.id}`, body: x.body, commit: { oid: x.commit } })), pageInfo: { hasPreviousPage: false } },
      files: { nodes: g.files.map(path => ({ path, changeType: "MODIFIED" })) } } } } };
    const op = /\{ (\w+)\(/.exec(q)![1]!; g.log.push(op); const how = g.on(op, v);
    if (how === "fail") return { errors: [{ message: "Something went wrong" }] };
    const done = (data: object) => { if (how === "lost") throw new Error("socket hang up"); return { data: { [op]: data } }; };
    if (op === "addPullRequestReview") { g.pending = { id: `PRR_${++g.n}`, commit: g.head, comments: [] }; return done({ pullRequestReview: { id: g.pending.id } }); }
    if (op === "deletePullRequestReviewComment") {
      const had = g.pending?.comments.some(c => c.id === v.id); if (!had) return { errors: [{ type: "NOT_FOUND", message: "Could not resolve to a node" }] };
      g.pending!.comments = g.pending!.comments.filter(c => c.id !== v.id); const id = g.pending!.id; if (!g.pending!.comments.length) g.pending = null; return done({ pullRequestReview: { id } });
    }
    if (op === "deletePullRequestReview") { const id = g.pending!.id; g.pending = null; return done({ pullRequestReview: { id } }); }
    if (!g.pending || g.pending.id !== v.review) return { errors: [{ type: "NOT_FOUND", message: "Could not resolve to a node" }] };
    if (op === "submitPullRequestReview") { g.sent.push({ id: g.pending.id, event: /event: (\w+)/.exec(q)![1]!, body: v.body!, comments: g.pending.comments, commit: g.pending.commit ?? g.head }); const id = g.pending.id; g.pending = null; return done({ pullRequestReview: { id, url: "https://github.com/acme/app/pull/4417#r", state: "COMMENTED" } }); }
    const num = (k: string) => { const m = new RegExp(`\\b${k}: (\\d+)`).exec(q); return m ? Number(m[1]) : undefined; }, id = `PRRC_${++g.n}`;
    if (op === "addPullRequestReviewThreadReply") { g.pending.comments.push({ id, body: v.body!, path: "src/limiter.ts", line: 3, reply: v.thread! }); return done({ comment: { id } }); }
    const line = num("line"), from = num("startLine"); if (line && line > 40) return done({ thread: null });
    g.pending.comments.push({ id, body: v.body!, path: v.path!, line: line ?? null, ...(from ? { from } : {}), ...(line ? { side: / side: (\w+)/.exec(q)![1]! } : {}) });
    return done({ thread: { id: `PRRT_${g.n}`, comments: { nodes: [{ id, commit: { oid: g.head } }] } } });
  } });
  return { g, api };
}
async function start(t: TestContext) {
  const { g, api } = hub(), dir = await tempDir(t, "comment-on-code-");
  const make = () => trackPersistence(dir, new PrReviews({ dir, graphql: api.graphql, kept: () => ({ body: BODY, pending: null }) }));
  const w = { r: make(), again: async () => { await w.r.flush(); w.r = make(); } };
  const act = (a: Omit<ReviewAct, "key">) => w.r.act({ key: KEY, ...a }, DEVELOPER), no = async (a: Omit<ReviewAct, "key">) => { try { await act(a); } catch (e) { return (e as Error).message; } return "ok"; };
  const code = (line: number, body: string, more: object = {}) => act({ op: "add", line: { path: "src/limiter.ts", side: "new", line, code: ["const cap = 40;"], ...more }, head: HEAD, body });
  const all = async () => (await w.r.view(KEY)).comments, id = async (body: string) => (await all()).find(c => c.body === body)!.id;
  return { g, w, act, no, code, all, id, submit: (event: ReviewAct["event"] = "comment", head = HEAD) => no({ op: "submit", event, head }) };
}
const bodies = (g: ReturnType<typeof hub>["g"]) => g.sent.map(s => s.comments.map(c => c.body));

test("a-comment-on-code-goes-with-the-review: on a line, on several, on the old side, an answer and one on the description go as one review", async t => {
  const s = await start(t);
  await s.code(12, "Why 40?"); await s.code(20, "These three can go.", { from: 18 }); await s.code(7, "This was right.", { side: "old", from: 7 });
  await s.act({ op: "add", reply: "PRRT_kw1", body: "Yes, per client." }); await s.act({ op: "add", quote: { exact: "40 requests a second", prefix: "", suffix: "" }, body: "Per token?" });
  assert.equal(s.g.log.length, 0, "nothing reaches GitHub before Submit"); assert.equal((await s.w.r.counts())[KEY], 5); await s.w.again(); assert.equal((await s.all()).length, 5, "kept over a restart");
  assert.equal(await s.submit("request_changes"), "ok");
  assert.equal(s.g.sent.length, 1); const [{ event, comments }] = s.g.sent as [typeof s.g.sent[0]]; assert.equal(event, "REQUEST_CHANGES");
  assert.deepEqual(comments.slice(1).map(({ id: _, ...c }) => c), [
    { body: "Why 40?", path: "src/limiter.ts", line: 12, side: "RIGHT" }, { body: "These three can go.", path: "src/limiter.ts", line: 20, from: 18, side: "RIGHT" },
    { body: "This was right.", path: "src/limiter.ts", line: 7, side: "LEFT" }, { body: "Yes, per client.", path: "src/limiter.ts", line: 3, reply: "PRRT_kw1" }]);
  assert.match(comments[0]!.body, /On the PR description/); assert.equal(comments[0]!.line, null); assert.deepEqual(await s.all(), []);
});
test("a line GitHub has no place for: the review doesn't go without it, and once it is deleted the rest goes, once", async t => {
  const s = await start(t); await s.code(12, "One."); await s.code(99, "Far off."); await s.code(13, "Two.");
  assert.match(await s.submit("approve"), /no place for the comment on src\/limiter\.ts line 99, so your review wasn't sent/); assert.equal(s.g.sent.length, 0); assert.equal((await s.all()).length, 3);
  await s.act({ op: "remove", id: await s.id("Far off.") }); assert.equal(await s.submit("approve"), "ok"); assert.deepEqual(bodies(s.g), [["One.", "Two."]]);
});
test("changed or deleted after a try that failed halfway: GitHub gets what is written now, never the old words", async t => {
  const s = await start(t); await s.code(12, "One."); await s.code(13, "Two."); await s.code(99, "Far off."); await s.submit();
  await s.act({ op: "edit", id: await s.id("One."), body: "One, better." }); await s.act({ op: "remove", id: await s.id("Two.") }); await s.act({ op: "remove", id: await s.id("Far off.") }); await s.w.again();
  assert.equal(await s.submit(), "ok"); assert.deepEqual(bodies(s.g), [["One, better."]]);
});
test("every comment deleted after a try that failed halfway: a later approval takes none of them along", async t => {
  const s = await start(t); await s.code(12, "One."); await s.code(99, "Far off."); await s.submit(); assert.equal(s.g.pending!.comments.length, 1);
  await s.act({ op: "discard" }); assert.deepEqual(await s.w.r.counts(), {}); await s.w.again(); assert.equal((await s.w.r.view(KEY)).onGithub, 0);
  const plan = await s.w.r.plan({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER); assert.equal(plan.onGithub, 0); assert.match(plan.refused!, /Write a comment/);
  s.g.on = () => undefined; await s.no({ op: "submit", event: "approve", head: HEAD }); assert.deepEqual(s.g.sent.flatMap(x => x.comments), []);
});
for (const what of ["addPullRequestReviewThread", "addPullRequestReviewThreadReply", "deletePullRequestReviewComment"]) test(`GitHub's answer to ${what} is lost: the next Submit neither repeats nor drops anything`, async t => {
  const s = await start(t); await s.code(12, "Same words."); await s.code(13, "Same words."); await s.act({ op: "add", reply: "PRRT_kw1", body: "Yes." }); let want = ["Same words.", "Same words.", "Yes."];
  if (what.startsWith("delete")) { await s.code(99, "Far off."); await s.submit(); await s.act({ op: "remove", id: await s.id("Far off.") }); await s.act({ op: "remove", id: await s.id("Yes.") }); want = want.slice(0, 2); }
  let lost = false; s.g.on = op => op === what && !lost ? (lost = true, "lost") : undefined;
  await s.submit(); assert.equal(lost, true); if (what.startsWith("delete")) s.g.on = () => undefined;
  const mid = await s.w.r.plan({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER); if (!s.g.sent.length) assert.equal(mid.onGithub, 0, "ours, not started on github.com");
  await s.w.again(); if (!s.g.sent.length) assert.equal(await s.submit(), "ok"); assert.deepEqual(bodies(s.g), [want]);
  assert.deepEqual(s.g.sent[0]!.comments.filter(c => c.body === "Same words.").map(c => c.line), [12, 13]);
});
/** The answer to adding `body` is lost: GitHub has it, this side only knows that it asked. */
async function lostOn(s: Awaited<ReturnType<typeof start>>, body: string, head = HEAD) {
  let lost = false; s.g.on = (op, v) => op.startsWith("addPullRequestReviewThread") && !lost && v!.body === body ? (lost = true, "lost") : undefined;
  assert.match(await s.submit("comment", head), /hang up/); assert.equal(lost, true); s.g.on = () => undefined;
}
test("GitHub's answer to adding one is lost, then it is changed or deleted here: the old words never go out, a restart in between or not", async t => {
  for (const again of [false, true]) for (const change of ["edit", "remove", "discard"] as const) {
    const s = await start(t); await s.act({ op: "add", reply: "PRRT_kw1", body: "Old words." }); await lostOn(s, "Old words."); if (again) await s.w.again();
    if (change === "discard") await s.act({ op: "discard" }); else await s.act({ op: change, id: await s.id("Old words."), ...(change === "edit" ? { body: "New words." } : {}) }); if (again) await s.w.again();
    assert.equal((await s.w.r.plan({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER)).onGithub, 0, "ours, though nobody saw it arrive");
    assert.equal(await s.submit("approve"), "ok"); assert.deepEqual(bodies(s.g).flat(), change === "edit" ? ["New words."] : []);
  }
});
test("GitHub's answer to one of two same answers is lost: each thread gets its own", async t => {
  const s = await start(t); await s.act({ op: "add", reply: "PRRT_kw1", body: "Done." }); await s.act({ op: "add", reply: "PRRT_kw2", body: "Done." }); await lostOn(s, "Done.");
  await s.act({ op: "remove", id: (await s.all()).find(c => c.reply === "PRRT_kw1")!.id }); assert.equal(await s.submit(), "ok"); assert.deepEqual(s.g.sent[0]!.comments.map(c => c.reply), ["PRRT_kw2"]);
  const b = await start(t); await b.act({ op: "add", reply: "PRRT_kw1", body: "Done." }); b.g.on = op => op === "addPullRequestReviewThreadReply" ? "fail" : undefined; await b.submit(); b.g.on = () => undefined;
  b.g.pending!.comments.push({ id: "PRRC_hub", body: "Done.", path: "src/limiter.ts", line: 3, reply: "PRRT_kw2" }); await b.act({ op: "remove", id: await b.id("Done.") });
  await b.submit("approve"); assert.deepEqual(b.g.sent[0]!.comments.map(c => c.id), ["PRRC_hub"], "the developer's own answer in the other thread stays");
});
test("GitHub's answer to adding one is lost, then a push: everything goes once on the new commit", async t => {
  const s = await start(t); await s.code(12, "One."); await s.act({ op: "add", reply: "PRRT_kw1", body: "Yes." }); await lostOn(s, "One."); s.g.head = NEXT;
  await s.act({ op: "edit", id: await s.id("One."), line: { path: "src/limiter.ts", side: "new", line: 14, code: [] }, head: NEXT });
  assert.equal(await s.submit("comment", NEXT), "ok"); assert.deepEqual(s.g.sent[0]!.comments.map(c => [c.body, c.line]), [["One.", 14], ["Yes.", 3]]);
  const b = await start(t); await b.code(12, "One."); b.g.on = op => op === "addPullRequestReview" ? "lost" : undefined; await b.submit(); b.g.on = () => undefined; b.g.head = NEXT;
  await b.act({ op: "edit", id: await b.id("One."), line: { path: "src/limiter.ts", side: "new", line: 14, code: [] }, head: NEXT });
  assert.equal(await b.submit("comment", NEXT), "ok", "an empty review there holds nobody's words"); assert.deepEqual(bodies(b.g), [["One."]]);
});
test("the developer wrote the same words on the same line on github.com: theirs is never taken for ours", async t => {
  const s = await start(t); s.g.pending = { id: "PRR_hub", comments: [{ id: "PRRC_hub", body: "One.", path: "src/limiter.ts", line: 12 }] }; await s.code(12, "One.");
  s.g.on = op => op === "addPullRequestReviewThread" ? "fail" : undefined; await s.submit(); s.g.on = () => undefined; await s.act({ op: "remove", id: await s.id("One.") });
  assert.equal(await s.submit("approve"), "ok"); assert.deepEqual(s.g.sent[0]!.comments.map(c => c.id), ["PRRC_hub"]);
});
test("a push since the comment was written: refused until it is put on the new commit, for a plain Comment too", async t => {
  const s = await start(t); await s.code(12, "One."); s.g.head = NEXT;
  assert.match(await s.submit(), /Commits were pushed/); assert.match(await s.submit("comment", NEXT), /on code from an older commit/); assert.match(await s.no({ op: "hold", event: "comment", head: NEXT }), /older commit/);
  assert.deepEqual(s.g.log, []); const id = await s.id("One.");
  await s.act({ op: "edit", id, line: { path: "src/limiter.ts", side: "new", line: 14, code: ["const cap = 40;"] }, head: NEXT, body: "One." }); assert.equal(await s.submit("comment", NEXT), "ok"); assert.deepEqual(s.g.sent[0]!.comments.map(c => c.line), [14]);
});
test("a push between the read and the comment: GitHub put it on other lines, so the review stays here and that comment is taken back", async t => {
  const s = await start(t); await s.code(12, "One."); s.g.on = op => { if (op === "addPullRequestReviewThread") s.g.head = NEXT; return undefined; };
  assert.match(await s.submit("approve"), /Commits were pushed/); assert.equal(s.g.sent.length, 0); s.g.on = () => undefined;
  await s.act({ op: "edit", id: await s.id("One."), line: { path: "src/limiter.ts", side: "new", line: 14, code: [] }, head: NEXT, body: "One." }); assert.equal(await s.submit("approve", NEXT), "ok"); assert.deepEqual(s.g.sent[0]!.comments.map(c => c.line), [14]);
});
test("a try that failed halfway, then a push: our own half on the older commit is cleared, and everything goes once on the new one", async t => {
  const s = await start(t); await s.act({ op: "add", reply: "PRRT_kw1", body: "Yes." }); await s.code(12, "One."); await s.code(99, "Far off."); await s.submit(); assert.equal(s.g.pending!.comments.length, 2); s.g.head = NEXT;
  await s.act({ op: "remove", id: await s.id("Far off.") }); await s.act({ op: "edit", id: await s.id("One."), line: { path: "src/limiter.ts", side: "new", line: 14, code: [] }, head: NEXT, body: "One." });
  assert.equal((await s.w.r.plan({ key: KEY, op: "submit", event: "approve", head: NEXT }, DEVELOPER)).refused, null); assert.equal(await s.submit("approve", NEXT), "ok"); assert.deepEqual(bodies(s.g), [["Yes.", "One."]]);
});
test("an unsent review the developer started on github.com on an older commit is never cleared: refused, with what to do", async t => {
  const s = await start(t); await s.code(12, "One."); await s.code(99, "Far off."); await s.submit(); s.g.pending!.comments.push({ id: "PRRC_a", body: "Started there.", path: "src/limiter.ts", line: 12 }); s.g.head = NEXT;
  await s.act({ op: "discard" }); await s.act({ op: "add", line: { path: "src/limiter.ts", side: "new", line: 14, code: [] }, head: NEXT, body: "Now." }); assert.match(await s.submit("comment", NEXT), /unsent review on GitHub from an older commit/); assert.deepEqual(s.g.pending!.comments.map(c => c.body), ["Started there."]);
});
/** Two answers on the pending review there, whose Submit failed. */
async function halfway(t: TestContext) {
  const s = await start(t); await s.act({ op: "add", reply: "PRRT_kw1", body: "One." }); await s.act({ op: "add", reply: "PRRT_kw2", body: "Two." });
  s.g.on = op => op === "submitPullRequestReview" ? "fail" : undefined; assert.match(await s.submit(), /didn't take the review/); s.g.on = () => undefined; s.g.log.length = 0; return s;
}
const MINE = { id: "PRRC_hub", body: "Mine on GitHub.", path: "src/limiter.ts", line: 12 };
test("what the developer wrote into our own half on github.com is never cleared: counted by which comments they are, not by how many", async t => {
  const s = await halfway(t); s.g.pending!.comments = [s.g.pending!.comments[1]!, MINE];
  assert.equal((await s.w.r.plan({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER)).onGithub, 1, "one of theirs, though there are two as we sent two");
  s.g.head = NEXT; assert.match((await s.w.r.plan({ key: KEY, op: "submit", event: "comment", head: NEXT }, DEVELOPER)).refused!, /unsent review on GitHub from an older commit/);
  assert.match(await s.submit("comment", NEXT), /unsent review on GitHub from an older commit/); assert.deepEqual(s.g.pending!.comments.map(c => c.body), ["Two.", "Mine on GitHub."]); assert.deepEqual(s.g.log, []);
});
test("one of ours the developer changed on github.com is their words now: never cleared, and never taken back for a change made here", async t => {
  const a = await halfway(t); a.g.pending!.comments[0]!.body = "One, and why."; a.g.head = NEXT;
  assert.match(await a.submit("comment", NEXT), /unsent review on GitHub from an older commit/); assert.equal(a.g.pending!.comments[0]!.body, "One, and why.");
  const b = await halfway(t); b.g.pending!.comments[0]!.body = "One, and why."; await b.act({ op: "remove", id: await b.id("One.") });
  assert.equal((await b.w.r.plan({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER)).onGithub, 1); assert.equal(await b.submit(), "ok"); assert.deepEqual(bodies(b.g), [["One, and why.", "Two."]]);
  const c = await halfway(t); c.g.pending!.comments[0]!.body = "One, and why."; await c.act({ op: "remove", id: await c.id("One.") }); c.g.head = NEXT;
  assert.match(await c.submit("comment", NEXT), /unsent review on GitHub from an older commit/); assert.equal(c.g.pending!.comments.length, 2);
});
test("more there than one read brings: nobody knows whose the rest are, so nothing is cleared", async t => {
  const s = await halfway(t); s.g.unread = 1; s.g.head = NEXT; assert.match(await s.submit("comment", NEXT), /unsent review on GitHub from an older commit/); assert.equal(s.g.pending!.comments.length, 2);
});
test("comments the developer started on github.com go along and are never taken for ours", async t => {
  const s = await start(t); s.g.pending = { id: "PRR_hub", comments: [{ id: "PRRC_a", body: "Started there.", path: "src/limiter.ts", line: 12 }] }; await s.code(12, "One.");
  assert.equal((await s.w.r.plan({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER)).onGithub, 1); assert.equal(await s.submit(), "ok"); assert.deepEqual(bodies(s.g), [["Started there.", "One."]]);
});
test("a PR with no changed files: an answer is still an answer, the description's comment goes in the review's words", async t => {
  const s = await start(t); s.g.files = []; await s.act({ op: "add", reply: "PRRT_kw1", body: "Yes." }); await s.act({ op: "add", quote: { exact: "40 requests", prefix: "", suffix: "" }, body: "Per token?" });
  assert.equal(await s.submit(), "ok"); assert.deepEqual(bodies(s.g), [["Yes."]]); assert.match(s.g.sent[0]!.body, /> 40 requests\n\nPer token\?/);
});
test("what can't be asked for is refused before anything is kept", async t => {
  const s = await start(t), line = { path: "a.ts", side: "new" as const, line: 3, code: [] };
  assert.match(await s.no({ op: "add", line, body: "x" }), /Name the commit/); assert.match(await s.no({ op: "add", line: { ...line, from: 9 }, head: HEAD, body: "x" }), /first line comes after/);
  assert.match(await s.no({ op: "add", line, reply: "T", head: HEAD, body: "x" }), /one thing/); assert.match(await s.no({ op: "add", line, head: HEAD, body: " " }), /Write the comment/);
  assert.match(await s.w.r.act({ key: "gitlab.com/acme/app!7", op: "add", line, head: HEAD, body: "x" }, DEVELOPER).then(() => "ok", e => e.message), /only on GitHub/);
  await s.act({ op: "add", reply: "PRRT_kw1", body: "Yes." }); assert.match(await s.no({ op: "edit", id: await s.id("Yes."), line, head: HEAD, body: "Yes." }), /isn't on a line/); assert.equal((await s.all()).length, 1);
});
test("an agent writes the same through pr_review, and its plan shows where each goes", async t => {
  const s = await start(t), tool = RPC_TOOLS.find(x => x.name === "pr_review")! as unknown as { input: { parse(a: object): Record<string, unknown>; safeParse(a: object): { success: boolean } }; toRpc(a: object): ReviewAct };
  const add = tool.toRpc(tool.input.parse({ key: KEY, op: "add", path: "src/limiter.ts", line: 12, from: 10, head: HEAD, body: "Why?" })), me = agentActor("a1", "Reader");
  assert.equal((await s.w.r.plan(add, me)).where, "on src/limiter.ts lines 10–12"); assert.equal((await s.w.r.plan({ ...add, head: NEXT }, me)).refused?.slice(0, 20), "Commits were pushed ");
  await s.w.r.act(add, me); await s.w.r.act(tool.toRpc(tool.input.parse({ key: KEY, op: "add", thread: "PRRT_kw1", body: "Yes." })), me);
  assert.deepEqual((await s.w.r.plan({ key: KEY, op: "submit", event: "comment", head: HEAD }, me)).threads, [{ path: "src/limiter.ts", body: "Why?", line: 12, from: 10, side: "new" }, { path: "", body: "Yes.", reply: "PRRT_kw1" }]);
  const seen = reviewForAgent(await s.w.r.view(KEY)).comments; assert.deepEqual([seen[0]!.path, seen[0]!.line, seen[0]!.commit, seen[1]!.thread], ["src/limiter.ts", 12, HEAD, "PRRT_kw1"]);
  for (const bad of [{ path: "a.ts" }, { line: 3 }, { side: "old" }]) assert.equal(tool.input.safeParse({ key: KEY, op: "add", body: "x", head: HEAD, ...bad }).success, false);
});
test("the words for them, and putting a deleted one back", () => {
  const line = { path: "src/a.ts", side: "new" as const, line: 12, from: 10, code: ["x"], head: HEAD };
  assert.equal(commentWhere({ line }), "src/a.ts lines 10–12"); assert.equal(commentWhere({ line: { ...line, from: 12 } }), "src/a.ts line 12");
  const { head: _, ...place } = line; assert.deepEqual(restoreAct({ line, body: "Hm." }), { op: "add", line: place, head: HEAD, body: "Hm." }); assert.deepEqual(restoreAct({ reply: "T", body: "Hm." }), { op: "add", reply: "T", body: "Hm." });
  assert.equal(oldCode([{ line }, {}], HEAD), null); assert.match(oldCode([{ line }, { line }], NEXT)!, /^2 comments are/);
  // A mark from before 2.12 says only which review it is on.
  const cs: { line: typeof line; body: string; at: number; sent?: string; sentId?: string }[] = [{ line, body: "Hm.", at: 1, sent: "R" }], there = [{ id: "c1", body: "Hm.\r\n", path: "src/a.ts", line: 12, replyTo: null }];
  assert.equal(foundWaiting(cs, "R", there, "", [])[0]!.sentId, "c1"); assert.equal(foundWaiting(cs, "R", [{ ...there[0]!, path: "src/b.ts" }], "", [])[0]!.sentId, undefined); assert.equal(foundWaiting([{ ...cs[0]!, sent: undefined }], "R", there, "", [])[0]!.sentId, undefined);
});

test("two changes at the same moment are both kept: two comments, and two that move after a push", async t => {
  const s = await start(t); await Promise.all([s.code(12, "One."), s.code(13, "Two."), s.act({ op: "summary", summary: "All in all." })]); assert.deepEqual((await s.all()).map(c => c.body), ["One.", "Two."]); assert.equal((await s.w.r.view(KEY)).summary, "All in all.");
  const [a, b] = [await s.id("One."), await s.id("Two.")], at = (line: number) => ({ path: "src/limiter.ts", side: "new" as const, line, code: ["const cap = 40;"] });
  await Promise.all([s.act({ op: "edit", id: a, line: at(14), head: NEXT }), s.act({ op: "edit", id: b, line: at(15), head: NEXT })]); assert.deepEqual((await s.all()).map(c => [c.line!.line, c.line!.head]), [[14, NEXT], [15, NEXT]]);
});
test("a comment moved by a window with older words keeps the newer ones", async t => {
  const s = await start(t); await s.code(12, "One."); const id = await s.id("One."); await s.act({ op: "edit", id, body: "One, better." });
  await s.act({ op: "edit", id, line: { path: "src/limiter.ts", side: "new", line: 14, code: [] }, head: NEXT }); const [c] = await s.all(); assert.deepEqual([c!.body, c!.line!.line], ["One, better.", 14]);
  assert.match(await s.no({ op: "edit", id }), /Write the comment/); assert.match(await s.no({ op: "edit", id, body: " ", line: { path: "a.ts", side: "new", line: 1, code: [] }, head: NEXT }), /Write the comment/);
});
test("written while Submit is sending: refused, so it stays in its box and never goes away with the review", async t => {
  const s = await start(t); await s.code(12, "One."); const id = await s.id("One."); let said: Promise<string>[] = [];
  s.g.on = op => { if (op === "addPullRequestReviewThread") said = [s.no({ op: "add", reply: "PRRT_kw1", body: "Late." }), s.no({ op: "edit", id, body: "Late." }), s.no({ op: "summary", summary: "Late." }), s.submit()]; return undefined; };
  assert.equal(await s.submit(), "ok"); assert.equal(said.length, 4); for (const x of await Promise.all(said)) assert.match(x, /on its way/); assert.deepEqual(bodies(s.g), [["One."]]); await s.code(13, "After."); assert.equal((await s.all()).length, 1);
});
test("GitHub took the review but its answer was lost: the next Submit finds it and sends nothing", async t => {
  const s = await start(t); await s.code(12, "One."); s.g.on = op => op === "submitPullRequestReview" ? "lost" : undefined; assert.match(await s.submit("approve"), /hang up/); s.g.on = () => undefined; assert.equal(s.g.sent.length, 1);
  assert.equal(await s.submit("approve"), "ok"); assert.equal(s.g.sent.length, 1); assert.deepEqual(await s.all(), []);
});
test("GitHub took the review, its answer was lost and the worker started anew: nothing goes twice, and what was written since stays", async t => {
  const s = await start(t); await s.code(12, "One."); s.g.on = op => op === "submitPullRequestReview" ? "lost" : undefined; await s.submit(); s.g.on = () => undefined; await s.w.again(); await s.code(13, "Two.");
  assert.match(await s.submit(), /arrived on the first try/); assert.deepEqual((await s.all()).map(c => c.body), ["Two."]); assert.equal(await s.submit(), "ok"); assert.deepEqual(bodies(s.g), [["One."], ["Two."]]);
});
test("written after a Submit that had arrived: kept, said, and only that goes with the next one", async t => {
  const s = await start(t); await s.code(12, "One."); s.g.on = op => op === "submitPullRequestReview" ? "lost" : undefined; await s.submit(); s.g.on = () => undefined; await s.code(13, "Two.");
  assert.match(await s.submit(), /arrived on the first try/); assert.deepEqual((await s.all()).map(c => c.body), ["Two."]); assert.equal(await s.submit(), "ok"); assert.deepEqual(bodies(s.g), [["One."], ["Two."]]);
});
test("a verdict given here after a Submit that had arrived doesn't send it again", async t => {
  const s = await start(t); await s.code(12, "One."); s.g.on = op => op === "submitPullRequestReview" ? "lost" : undefined; await s.submit(); s.g.on = () => undefined;
  assert.match(await s.no({ op: "hold", event: "comment", head: HEAD }), /arrived on the first try/); assert.deepEqual(await s.all(), []); assert.equal(s.g.sent.length, 1);
});
test("a verdict names the comments it was shown with: one added elsewhere since stops it", async t => {
  const s = await start(t); await s.code(12, "One."); const listed = [await s.id("One.")]; await s.code(13, "From another window.");
  assert.match(await s.no({ op: "hold", event: "approve", head: HEAD, listed: [] }), /added to this review since/); assert.match(await s.no({ op: "hold", event: "approve", head: HEAD, listed }), /added to this review since/);
  assert.equal(await s.no({ op: "hold", event: "approve", head: HEAD, listed: (await s.all()).map(c => c.id) }), "ok"); await s.act({ op: "undo" });
});
// SEEDS=250 FROM=0 for more of them.
test("random orders of writing, changing, deleting, a push, a restart and lost or failed answers: each goes once, with its newest words, on its own code or in its own thread, and nothing deleted goes", async t => {
  const from = Number(process.env.FROM ?? 0), heads = [HEAD, NEXT, "c0ffee3", "c0ffee4"], shift = [0, 1, 0, 2];
  for (let seed = from; seed < from + Number(process.env.SEEDS ?? 40); seed++) {
    let z = seed * 7919 + 13; const rnd = (n: number) => { z = (Math.imul(z, 1103515245) + 12345) & 0x7fffffff; return (z >> 8) % n; };
    const s = await start(t), steps: string[] = [], live = new Map<string, { code: number; body: string; reply?: string }>(), dead = new Set<string>(), hub: string[] = [], theirs = seed % 3 === 0; let h = 0, n = 0;
    const at = (code: number) => ({ path: "src/limiter.ts", side: "new" as const, line: code + shift[h]!, code: [`l${code}`] }), sent = () => s.g.sent.flatMap(x => x.comments);
    // A Submit that had arrived is found by the next one.
    const submit = async () => { const r = await s.submit("comment", heads[h]!); for (const [id, v] of [...live]) if (sent().some(c => c.body === v.body)) { const c = sent().find(x => x.body === v.body)!; assert.equal(v.reply ? c.reply : c.line, v.reply ?? v.code + shift[h]!, `${seed} ${steps.join("; ")}`); live.delete(id); } steps.push(`submit ${r.slice(0, 60)}`); return r; };
    for (let i = 0; i < 9; i++) {
      const k = rnd(8), ids = [...live.keys()], id = ids[rnd(ids.length || 1)]!;
      if (k < 2 || !ids.length) { const code = 5 + rnd(20), reply = rnd(3) ? undefined : `PRRT_kw${rnd(2)}`, body = `w${n++}`; const r = await s.no({ op: "add", ...(reply ? { reply } : { line: at(code), head: heads[h]! }), body }); if (r === "ok") live.set(await s.id(body), { code, body, ...(reply ? { reply } : {}) }); steps.push(`add ${body} ${r}`); }
      else if (k === 2) { const v = live.get(id)!, body = `w${n++}`, r = await s.no({ op: "edit", id, body }); if (r === "ok") { dead.add(v.body); live.set(id, { ...v, body }); } steps.push(`edit ${v.body}>${body} ${r}`); }
      else if (k === 3) { const r = await s.no({ op: "remove", id }); if (r === "ok") { dead.add(live.get(id)!.body); live.delete(id); } steps.push(`remove ${r}`); }
      else if (k === 4) { if (theirs && s.g.pending) { s.g.pending.comments.push({ id: `PRRC_hub${n}`, body: `hub${n}`, path: "src/limiter.ts", line: 12 }); hub.push(`hub${n++}`); steps.push("hub"); } else if (!theirs && h < 3) { h++; s.g.head = heads[h]!; for (const [id, v] of live) if (!v.reply) await s.no({ op: "edit", id, line: at(v.code), head: heads[h]! }); steps.push("push"); } }
      else if (k === 5) { await s.w.again(); steps.push("restart"); }
      else { s.g.on = () => { const x = rnd(8); return x === 0 ? "lost" : x === 1 ? "fail" : undefined; }; await submit(); s.g.on = () => undefined; }
    }
    let last = ""; for (let i = 0; i < 3 && live.size; i++) last = await submit();
    const why = `seed ${seed}: ${steps.join("; ")}`; assert.equal(live.size, 0, `${last} ${why}`); const all = sent().map(c => c.body);
    assert.equal(new Set(all).size, all.length, `twice, ${why}`); assert.deepEqual(all.filter(b => dead.has(b)), [], `old or deleted words, ${why}`);
    for (const b of hub) assert.ok(all.includes(b) || s.g.pending?.comments.some(c => c.body === b), `the developer's own on github.com is gone, ${why}`);
  }
});
