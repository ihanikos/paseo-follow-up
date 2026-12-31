// Invariant 1465.6 (`a-comment-on-code-goes-with-the-review`): comments on lines of code and answers in threads wait with
// the unsent review and go out in it, all of them, once each, on the lines they were written on, or the review stays here.
// The fake keeps GitHub's side as measured on a real pull request. Invented data only (acme/app #4417, by alice).
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { BODY, HEAD, KEY, NEXT, hub } from "./support/review-hub";
import { PrReviews } from "../server/pr-review";
import { LANDING_MS } from "../server/held-reviews";
import { DEVELOPER, agentActor } from "../shared/actor";
import { commentWhere, foundWaiting, oldCode, restoreAct, reviewForAgent, type ReviewAct } from "../shared/pr-review";
import { RPC_TOOLS } from "../server/agent-parity";
import { AgentActions } from "../server/agent-actions";
import { until } from "./support/until";

async function start(t: TestContext) {
  const { g, api } = hub(), clock = { ms: Date.now() }, dir = await tempDir(t, "comment-on-code-");
  const make = () => trackPersistence(dir, new PrReviews({ dir, now: () => clock.ms, graphql: api.graphql, kept: () => ({ body: BODY, pending: null, ...(g.base ? { base: `${g.base.name} ${g.base.changes}` } : {}) }) }));
  const w = { r: make(), again: async () => { await w.r.flush(); w.r = make(); } };
  const act = (a: Omit<ReviewAct, "key">) => w.r.act({ key: KEY, ...a }, DEVELOPER), no = async (a: Omit<ReviewAct, "key">) => { try { await act(a); } catch (e) { return (e as Error).message; } return "ok"; };
  const code = (line: number, body: string, more: object = {}) => act({ op: "add", line: { path: "src/limiter.ts", side: "new", line, code: ["const cap = 40;"], ...more }, head: HEAD, body });
  const all = async () => (await w.r.view(KEY)).comments, id = async (body: string) => (await all()).find(c => c.body === body)!.id;
  /** Pressed again once GitHub has ended the request before it. */
  const submit = (event: ReviewAct["event"] = "comment", head = HEAD) => { clock.ms += LANDING_MS; return no({ op: "submit", event, head }); };
  return { g, w, act, no, code, all, id, clock, submit };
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
  s.g.on = () => undefined; assert.equal(await s.submit("approve"), "ok"); assert.deepEqual(s.g.sent.map(x => [x.event, x.comments]), [["APPROVE", []]]);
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
test("GitHub's answer to adding one is lost, the worker starts anew, and the review is sent on github.com: nothing goes twice", async t => {
  for (const [adds, short] of [[["One.", "Two."], false], [["Two."], false], [["One.", "Two."], true]] as const) {
    const s = await start(t); for (const [i, body] of adds.entries()) await s.act({ op: "add", line: { path: "src/limiter.ts", side: "new", line: 5 + i, code: [`l${i}`] }, head: HEAD, body });
    let n = 0; s.g.on = op => op === "addPullRequestReviewThread" && ++n === adds.length ? "lost" : undefined; assert.notEqual(await s.submit("comment", HEAD), "ok"); s.g.on = () => undefined; await s.w.again();
    s.g.sent.push({ id: s.g.pending!.id, event: "COMMENT", body: "", comments: s.g.pending!.comments, commit: HEAD }); s.g.pending = null; if (short) s.g.hidden = [s.g.sent[0]!.comments.at(-1)!.id];
    const said = await s.submit("comment", HEAD); assert.match(said, short ? /isn't clear/ : /arrived on the first try/); assert.equal(s.g.sent.length, 1);
    if (short) { assert.match(await s.submit("comment", HEAD), /isn't clear/, "nothing is written while it can't be told"); assert.equal(s.g.pending, null); s.g.hidden = []; await s.submit("comment", HEAD); }
    assert.notEqual(await s.submit("comment", HEAD), "ok", "nothing is left to send"); assert.deepEqual(s.g.sent.map(x => x.comments.map(c => c.body)), [[...adds]]);
  }
});
/** A review of three comments breaks off: GitHub's answer to the second is lost, `there` or not, and the third is never asked for. Then it is finished on github.com. */
async function brokeOff(t: TestContext, { restart = false, there = true, event = "COMMENT", say = "" } = {}) {
  const s = await start(t); for (const [i, body] of ["One.", "Two.", "Three."].entries()) await s.act({ op: "add", line: { path: "src/limiter.ts", side: "new", line: 5 + i, code: [`l${i}`] }, head: HEAD, body });
  let n = 0; s.g.on = op => op === "addPullRequestReviewThread" && ++n === 2 ? there ? "lost" : "late" : undefined; assert.notEqual(await s.submit("comment", HEAD), "ok"); s.g.on = () => undefined; if (restart) await s.w.again();
  s.g.sent.push({ id: s.g.pending!.id, event, body: say, comments: s.g.pending!.comments, commit: HEAD }); s.g.pending = null; s.clock.ms += LANDING_MS; return s;
}
const left = async (s: Awaited<ReturnType<typeof start>>) => (await s.all()).map(c => c.body);
test("a-review-that-broke-off-keeps-the-rest: finished on github.com, it is said what went, and what never got there stays and goes once", async t => {
  for (const o of [{}, { restart: true }, { event: "APPROVE", say: "Fine." }]) {
    const s = await brokeOff(t, o); assert.equal(await s.submit("comment", HEAD), "Your review is on GitHub with 2 comments from here. 1 comment isn't there and still waits here: src/limiter.ts line 7. Submit again to send it.");
    assert.deepEqual(await left(s), ["Three."]); assert.equal(await s.submit("comment", HEAD), "ok"); assert.deepEqual(bodies(s.g), [["One.", "Two."], ["Three."]]); assert.deepEqual(await left(s), []);
  }
  const s = await brokeOff(t, { there: false }); assert.equal(await s.submit("comment", HEAD), "Your review is on GitHub with 1 comment from here. 2 comments aren't there and still wait here: src/limiter.ts line 6, src/limiter.ts line 7. Submit again to send them.");
  assert.equal(await s.submit("comment", HEAD), "ok"); assert.deepEqual(bodies(s.g), [["One."], ["Two.", "Three."]]);
});
test("a-review-that-broke-off-keeps-the-rest: while GitHub can't be read, or not to the end, nothing counts as sent and it is said", async t => {
  for (const down of [() => true, (v: Record<string, string>) => !!v.review]) {
    const s = await brokeOff(t); s.g.down = down; for (let i = 0; i < 3; i++) { assert.match(await s.submit("comment", HEAD), /socket hang up/); assert.deepEqual(await left(s), ["One.", "Two.", "Three."]); }
    assert.equal(s.g.sent.length, 1); s.g.down = () => false; assert.match(await s.submit("comment", HEAD), /with 2 comments from here/); assert.deepEqual(await left(s), ["Three."]);
  }
  const s = await brokeOff(t); s.g.hidden = [s.g.sent[0]!.comments[1]!.id]; for (let i = 0; i < 2; i++) { assert.match(await s.submit("comment", HEAD), /isn't clear which of yours went with it\. All of them are still here/); assert.deepEqual(await left(s), ["One.", "Two.", "Three."]); }
  assert.equal(s.g.sent.length, 1); s.g.hidden = []; assert.match(await s.submit("comment", HEAD), /with 2 comments from here/); await s.submit("comment", HEAD); assert.deepEqual(bodies(s.g), [["One.", "Two."], ["Three."]]);
});
test("Add pressed in two windows at the same moment is one comment, on a line and in a thread; a while later, elsewhere or by an agent it is another", async t => {
  const s = await start(t), line = { path: "src/limiter.ts", side: "new" as const, line: 12, code: ["const cap = 40;"] }, on = (id: string, more: object = {}) => s.act({ op: "add", id, line, head: HEAD, body: "Why 40?", ...more } as never);
  await Promise.all([on("w1"), on("w2")]); assert.equal((await s.all()).length, 1);
  await Promise.all(["r1", "r2"].map(id => s.act({ op: "add", id, reply: "PRRT_kw1", body: "Yes." }))); assert.equal((await s.all()).length, 2);
  await on("w3", { line: { ...line, line: 14 } }); await on("w4", { body: "Why 40, though?" }); await s.act({ op: "add", id: "r3", reply: "PRRT_kw2", body: "Yes." }); assert.equal((await s.all()).length, 5);
  await s.w.r.act({ key: KEY, op: "add", line, head: HEAD, body: "Why 40?" }, agentActor("a-2", "Agent")); assert.equal((await s.all()).length, 6);
  s.clock.ms += LANDING_MS; await on("w5"); assert.equal((await s.all()).length, 7, "wanted twice, it is there twice");
});
test("deleted with older words on screen than it has by now: it stays, and says so; an older page that names no words deletes as before", async t => {
  const s = await start(t); await s.code(12, "Why 40?"); const id = await s.id("Why 40?"); await s.act({ op: "edit", id, body: "Why 40, and not 60?", was: "Why 40?" });
  assert.match(await s.no({ op: "remove", id, was: "Why 40?" }), /changed meanwhile, so it wasn't deleted/); assert.deepEqual((await s.all()).map(c => c.body), ["Why 40, and not 60?"]);
  assert.equal(await s.no({ op: "remove", id, was: "Why 40, and not 60?" }), "ok"); assert.deepEqual(await s.all(), []);
  await s.code(14, "Or 50?"); assert.equal(await s.no({ op: "remove", id: await s.id("Or 50?") }), "ok");
  // An agent confirms on the words its dry run showed.
  await s.code(16, "Per key?"); const at = await s.id("Per key?"), plan = await s.w.r.plan({ key: KEY, op: "remove", id: at }, agentActor("a-2", "Agent")); assert.equal(plan.was, "Per key?"); assert.deepEqual(RPC_TOOLS.find(x => x.name === "pr_review")!.pin!(plan as never), { was: "Per key?" });
});
test("a comment was put on another line, and an edit of its words comes from a view that didn't see it: the words change, the newer line stays", async t => {
  const s = await start(t); await s.code(12, "Why 40?"); const id = await s.id("Why 40?"); await s.act({ op: "edit", id, line: { path: "src/limiter.ts", side: "new", line: 14, code: ["const cap = 40;"] }, head: HEAD });
  await s.act({ op: "edit", id, body: "Why 40, and not 60?", was: "Why 40?" }); const [c] = await s.all(); assert.deepEqual([c!.line!.line, c!.body], [14, "Why 40, and not 60?"]);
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
test("the PR gets another base without a push: a comment on a deleted line waits to be placed, one on a new line goes as it is", async t => {
  const s = await start(t), base = "feat/pay 0"; s.g.base = { name: "feat/pay", changes: 0 };
  const old = (line: number, of: string, more: Omit<ReviewAct, "key">) => s.no({ line: { path: "src/limiter.ts", side: "old", line, code: ["const cap = 20;"], base: of }, head: HEAD, ...more });
  await old(7, base, { op: "add", body: "This was right." }); await s.code(12, "Why 40?");
  const waits = async () => (await s.all()).filter(c => c.line!.head !== HEAD).map(c => c.body); assert.deepEqual(await waits(), []);
  s.g.base = { name: "main", changes: 1 }; assert.deepEqual(await waits(), ["This was right."]);
  const no = /A comment is on code from an older commit/, id = await s.id("This was right.");
  assert.match(await s.no({ op: "hold", event: "comment", head: HEAD }), no); assert.match(await s.submit(), no); assert.equal(s.g.sent.length, 0); assert.equal((await s.all()).length, 2, "nothing is lost");
  assert.equal(await old(31, "main 1", { op: "edit", id }), "ok"); assert.deepEqual(await waits(), []); assert.equal(await s.submit(), "ok");
  assert.deepEqual(s.g.sent[0]!.comments.map(c => [c.body, c.line, c.side]), [["This was right.", 31, "LEFT"], ["Why 40?", 12, "RIGHT"]]);
});
test("the base is changed between the read and Submit: GitHub's answer decides, not what the page last read", async t => {
  const s = await start(t); s.g.base = { name: "feat/pay", changes: 0 }; await s.code(7, "This was right.", { side: "old" });
  assert.equal((await s.all())[0]!.line!.base, "feat/pay 0", "an agent names no base: the one the PR was read with"); s.g.base.changes = 1;
  assert.match(await s.submit(), /code from an older commit/); assert.equal(s.g.sent.length, 0);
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
test("one that a read didn't bring isn't gone and isn't ours: with more there than are read, nothing is added twice, taken back or cleared", async t => {
  const s = await start(t); await s.act({ op: "add", reply: "PRRT_kw1", body: "One." }); await lostOn(s, "One."); s.g.hidden = [s.g.pending!.comments[0]!.id]; s.g.log.length = 0;
  assert.match((await s.w.r.plan({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER)).refused!, /too many comments/); assert.match(await s.submit(), /too many comments/); assert.deepEqual(s.g.log, []); assert.equal((await s.all()).length, 1);
  s.g.hidden = []; assert.equal(await s.submit(), "ok", "still looked for on the try after"); assert.deepEqual(bodies(s.g), [["One."]]);
  // Changed on github.com, which this read can't say.
  const b = await halfway(t); b.g.pending!.comments[0]!.body = "One, and why."; b.g.hidden = [b.g.pending!.comments[0]!.id]; await b.act({ op: "remove", id: await b.id("One.") });
  assert.match((await b.w.r.plan({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER)).refused!, /too many comments/); assert.match(await b.submit(), /too many comments/); assert.deepEqual(b.g.log, []); assert.equal(b.g.pending!.comments.length, 2);
  // Marked with its id: known to be there whether a read brings it or not, and never added again.
  const c = await halfway(t); c.g.hidden = [c.g.pending!.comments[0]!.id]; assert.equal((await c.w.r.plan({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER)).onGithub, 0); assert.equal(await c.submit(), "ok"); assert.deepEqual(bodies(c.g), [["One.", "Two."]]);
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
  assert.match(await s.submit(), /on GitHub with 1 comment from here\. 1 comment isn't there and still waits here: src\/limiter\.ts line 13/); assert.deepEqual((await s.all()).map(c => c.body), ["Two."]); assert.equal(await s.submit(), "ok"); assert.deepEqual(bodies(s.g), [["One."], ["Two."]]);
});
test("written after a Submit that had arrived: kept, said, and only that goes with the next one", async t => {
  const s = await start(t); await s.code(12, "One."); s.g.on = op => op === "submitPullRequestReview" ? "lost" : undefined; await s.submit(); s.g.on = () => undefined; await s.code(13, "Two.");
  assert.match(await s.submit(), /arrived on the first try/); assert.deepEqual((await s.all()).map(c => c.body), ["Two."]); assert.equal(await s.submit(), "ok"); assert.deepEqual(bodies(s.g), [["One."], ["Two."]]);
});
test("a verdict given here after a Submit that had arrived doesn't send it again", async t => {
  const s = await start(t); await s.code(12, "One."); s.g.on = op => op === "submitPullRequestReview" ? "lost" : undefined; await s.submit(); s.g.on = () => undefined;
  assert.equal((await s.act({ op: "hold", event: "comment", head: HEAD })).review.held?.state, "sent"); assert.deepEqual(await s.all(), []); assert.equal(s.g.sent.length, 1);
});
test("a verdict names the comments it was shown with: one added elsewhere since stops it", async t => {
  const s = await start(t); await s.code(12, "One."); const listed = [await s.id("One.")]; await s.code(13, "From another window.");
  assert.match(await s.no({ op: "hold", event: "approve", head: HEAD, listed: [] }), /added to this review since/); assert.match(await s.no({ op: "hold", event: "approve", head: HEAD, listed }), /added to this review since/);
  assert.equal(await s.no({ op: "hold", event: "approve", head: HEAD, listed: (await s.all()).map(c => c.id) }), "ok"); await s.act({ op: "undo" });
});
test("the answer to adding one never came and GitHub isn't done with it yet: nothing is added again before it can't land any more, a restart in between or not", async t => {
  for (const again of [false, true]) {
    const s = await start(t); await s.code(12, "One."); let late = false; s.g.on = op => op === "addPullRequestReviewThread" && !late ? (late = true, "late") : undefined;
    assert.match(await s.submit(), /hang up/); if (again) await s.w.again(); s.clock.ms += LANDING_MS - 1500;
    assert.match((await s.w.r.plan({ key: KEY, op: "submit", event: "comment", head: HEAD }, DEVELOPER)).refused!, /may still be taking/); assert.match(await s.no({ op: "submit", event: "comment", summary: "And this.", head: HEAD }), /may still be taking what you sent last\. Nothing is lost/);
    assert.equal((await s.all()).length, 1, "the words stay"); assert.equal(s.g.sent.length, 0); if (again) await s.w.again();
    await s.g.land(); assert.equal(await s.submit(), "ok"); assert.deepEqual(bodies(s.g), [["One."]], "once");
  }
  // It never arrived: once GitHub can't be working on it any more it is added.
  const s = await start(t); await s.code(12, "One."); let late = false; s.g.on = op => op === "addPullRequestReviewThread" && !late ? (late = true, "late") : undefined; await s.submit(); assert.equal(await s.submit(), "ok"); assert.deepEqual(bodies(s.g), [["One."]]);
  // A no is an answer: nothing to wait for.
  const n = await start(t); await n.code(99, "Far off."); await n.code(12, "One."); assert.match(await n.submit(), /no place/); await n.act({ op: "remove", id: await n.id("Far off.") }); assert.equal(await n.no({ op: "submit", event: "comment", head: HEAD }), "ok");
});
test("the answer to an Add is lost and the comment is moved in another window: the same Add again leaves it where it is; the box put on other lines moves it", async t => {
  const s = await start(t), id = "c7@kiln", add = (line: number) => s.act({ op: "add", id, line: { path: "src/limiter.ts", side: "new", line, code: ["const cap = 40;"] }, head: HEAD, body: "Why 40?" }), at = async () => (await s.all()).map(c => c.line?.line);
  await add(12); await s.act({ op: "edit", id, line: { path: "src/limiter.ts", side: "new", line: 30, code: ["const cap = 40;"] }, head: HEAD }); await add(12); assert.deepEqual(await at(), [30], "moved since, and there"); await s.w.again(); await add(12); assert.deepEqual(await at(), [30], "after a restart too");
  await add(14); assert.deepEqual(await at(), [14]); await add(12); assert.deepEqual(await at(), [12], "and back again"); assert.equal((await s.all()).length, 1);
});
test("a comment deleted on one PR says nothing about one of the same name on another", async t => {
  const s = await start(t), line = { path: "src/limiter.ts", side: "new" as const, line: 12, code: ["const cap = 40;"] }, add = { op: "add" as const, id: "comment-1", line, head: HEAD, body: "Looks good." };
  await s.act(add); await s.act({ op: "remove", id: "comment-1" }); assert.notEqual(await s.no(add), "ok", "deleted here");
  const other = "acme/app#4418"; await s.w.r.act({ key: other, ...add }, DEVELOPER); assert.deepEqual((await s.w.r.view(other)).comments.map(c => c.body), ["Looks good."]);
});
test("discarding one PR's review leaves the others' as they are, after a restart too", async t => {
  const s = await start(t), other = "acme/app#4418", line = { path: "src/limiter.ts", side: "new" as const, line: 12, code: ["const cap = 40;"] };
  await s.w.r.act({ key: other, op: "add", line, head: HEAD, body: "Waits there." }, DEVELOPER); await s.code(12, "One."); await s.act({ op: "discard" }); await s.w.again();
  assert.deepEqual((await s.w.r.view(other)).comments.map(c => c.body), ["Waits there."]); assert.deepEqual(await s.w.r.counts(), { [other]: 1 });
});
test("a review of words alone whose answer never came isn't sent again while GitHub may still be taking it", async t => {
  const s = await start(t); let late = false; s.g.on = op => op === "addPullRequestReview" && !late ? (late = true, "late") : undefined; const go = { op: "submit" as const, event: "comment" as const, summary: "Reads well.", head: HEAD };
  assert.match(await s.no(go), /hang up/); assert.match(await s.no(go), /may still be taking/); await s.g.land(); s.clock.ms += LANDING_MS; assert.equal(await s.no(go), "ok"); assert.deepEqual(s.g.sent.map(x => x.body), ["Reads well."]);
});
test("an agent's edit goes over the words its dry run showed, never over the developer's since", async t => {
  const s = await start(t), tool = RPC_TOOLS.find(x => x.name === "pr_review")! as any, agent = agentActor("a-2", "Agent"); await s.code(12, "Why 40?"); const id = await s.id("Why 40?");
  const calls: string[] = [], rpc = { validate: async (_n: string, i: unknown) => i, call: async (n: string, i: any, actor: never) => { calls.push(n); return n === "follow.pr-review-plan" ? s.w.r.plan(i, actor) : s.w.r.act(i, actor); } };
  const f = new AgentActions({ rpc, agentTitle: async () => "Agent" } as never) as any; f.note = async () => undefined; f.onTheirWord = (_c: string, _t: string, i: unknown, run: (now?: unknown) => unknown) => run(i);
  const args = { key: KEY, op: "edit", id, body: "Why 40 a second?" }, dry = async () => { let run!: () => Promise<unknown>; f.plan = (_c: string, _t: string, go: () => Promise<unknown>) => { run = go; return "p1"; }; const out = await f.runRpc("a-2", tool, tool.input.parse(args)); return { out, run }; };
  const first = await dry(); assert.equal(first.out.before.was, "Why 40?", "the agent sees what it replaces"); const mine = "Why 40? The gateway allows sixty.";
  await s.act({ op: "edit", id, body: mine, was: "Why 40?" }); await assert.rejects(first.run(), /was changed meanwhile/); assert.deepEqual((await s.all()).map(c => c.body), [mine]);
  const again = await dry(); assert.equal(again.out.before.was, mine); await again.run(); assert.deepEqual((await s.all()).map(c => c.body), ["Why 40 a second?"]); assert.ok(agent && calls.length);
});
test("while a Submit waits for GitHub: the plain read answers at once, an add is refused, and what became of a comment is said only once it is known", async t => {
  const s = await start(t); await s.code(12, "One."); const r = s.w.r as any, real = r.d.graphql; let go!: () => void, asked = 0; const gate = new Promise<void>(done => { go = done; }); r.d.graphql = checkedApi({ graphql: async (repo: string, q: string, v: Record<string, string>) => { asked++; await gate; return real(repo, q, v); } }).graphql;
  const id = await s.id("One."), sent = s.submit(); await until(() => asked > 0, "GitHub being asked"); let said = false; const became = s.w.r.ask(KEY, { id, body: "One." }).then(v => { said = true; return v; });
  assert.equal((await s.w.r.ask(KEY)).comments.length, 1); assert.match(await s.no({ op: "add", reply: "PRRT_kw1", body: "Two." }), /already on its way/); assert.equal(said, false); go(); assert.equal(await sent, "ok"); assert.equal((await became).became, "same");
});
test("a-kept-summary-opens-its-box: asked by the commit it went on, the worker says a review with these words went, after a restart too, never of other words or another commit", async t => {
  const s = await start(t), asks = async (body: string, id = HEAD) => (await s.w.r.ask(KEY, { id, body })).became;
  assert.equal(await asks("Looks right."), undefined, "never sent");
  await s.act({ op: "submit", head: HEAD, event: "comment", summary: "Looks right." });
  for (const when of ["at once", "after a restart"]) {
    assert.deepEqual([await asks("Looks right."), await asks("Looks right to me."), await asks("Looks right.", NEXT)], ["same", "other", undefined], when); await s.w.again();
  }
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
