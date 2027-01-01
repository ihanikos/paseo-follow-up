// one-comment-goes-by-itself: a comment written on a PR can be sent alone, with no verdict, after 8 seconds of Undo. It goes
// once, nothing else of the review goes with it, and it is never lost or doubled, whatever happens in between.
// Invented data only (acme/app #4417).
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { FakeTimers } from "./support/fake-timers";
import { BODY, HEAD, KEY, NEXT, hub } from "./support/review-hub";
import { PrReviews } from "../server/pr-review";
import { LANDING_MS } from "../server/held-reviews";
import { UNDO_MS } from "../shared/pr-undo";
import { awaitLock, lockHeld } from "../server/write-behind";
import { DEVELOPER, agentActor } from "../shared/actor";
import { OPEN_THERE, descriptionText, quoteOf, reviewForAgent, unsent, type ReviewAct } from "../shared/pr-review";

const NOW = Date.UTC(2027, 0, 5, 10);
const LINE = { path: "src/limiter.ts", side: "new" as const, line: 12, code: ["  return tokens > 0;"] };
const add = (id: string, body: string, more: Partial<ReviewAct> = {}): ReviewAct => ({ key: KEY, op: "add", id, line: LINE, head: HEAD, body, ...more });
function worker(dir: string, h: ReturnType<typeof hub>, after = 0) {
  const timers = new FakeTimers(), told: string[] = [];
  const r = trackPersistence(dir, new PrReviews({ dir, now: () => NOW + after + timers.now, timers, graphql: h.api.graphql, sent: (_k, e) => told.push(e ?? "one") }));
  const settled = () => (r.held as unknown as { tail: Promise<void> }).tail;
  return { r, timers, told, settled, act: (a: ReviewAct) => r.act(a, DEVELOPER), pass: async () => { const ms = await timers.fire(); await settled(); return ms; },
    /** Each unsent comment's words, with where it is on its own way. */ words: async () => Object.fromEntries((await r.view(KEY)).comments.map(c => [c.body, c.alone?.state ?? "waits"])) };
}
const start = async (t: TestContext) => { const h = hub(), dir = await tempDir(t, "one-"); return { h, g: h.g, dir, w: worker(dir, h) }; };
const out = (g: ReturnType<typeof hub>["g"]) => g.sent.map(s => [s.event, s.body, s.comments.map(c => c.body)]);

test("Send now: after 8 seconds that comment goes alone, with no verdict, and the others still wait", async t => {
  const { g, w } = await start(t);
  await w.act(add("a", "Why twelve?")); await w.act({ key: KEY, op: "summary", summary: "Nearly there." });
  const { review } = await w.act(add("b", "Is zero right here?", { now: true, line: { ...LINE, line: 14 } }));
  const c = review.comments.find(c => c.id === "b")!;
  assert.deepEqual([c.alone, review.single, unsent(review.comments).map(c => c.id)], [{ state: "held", left: UNDO_MS }, true, ["a"]]);
  assert.deepEqual(await w.r.counts(), { [KEY]: 1 }, "one that is going isn't counted as waiting");
  assert.deepEqual(g.log, [], "nothing is asked of GitHub before the 8 seconds are over");
  assert.equal(await w.pass(), UNDO_MS);
  assert.deepEqual(out(g), [["COMMENT", "", ["Is zero right here?"]]]); assert.equal(g.sent[0]!.comments[0]!.line, 14); assert.equal(g.pending, null);
  assert.deepEqual(await w.words(), { "Why twelve?": "waits" }); assert.equal((await w.r.view(KEY)).summary, "Nearly there.");
  assert.deepEqual(w.told, ["one"], "it is no verdict"); assert.deepEqual(w.timers.pending, []);
  assert.equal((await w.r.ask(KEY, { id: "b", body: "Is zero right here?" })).became, "same", "another window hears that it went");
  await assert.rejects(w.act(add("b", "Is zero right here?", { now: true, line: { ...LINE, line: 14 } })), /sent or deleted already/, "asked again after a lost answer, it doesn't go twice");
});

test("Undo keeps the words; a kept comment, an edit and a reply can be sent the same way", async t => {
  const { g, w } = await start(t);
  await w.act(add("a", "Why twelve?", { now: true }));
  for (const op of ["edit", "remove"] as const) await assert.rejects(w.act({ key: KEY, op, id: "a", body: "x" }), /about to be sent. Undo it first/);
  await w.act({ key: KEY, op: "undo", id: "a" });
  assert.deepEqual([await w.words(), w.timers.pending], [{ "Why twelve?": "waits" }, []]);
  await assert.rejects(w.act({ key: KEY, op: "undo", id: "a" }));
  await assert.rejects(w.act({ key: KEY, op: "send", id: "a", was: "Why eleven?" }), /changed meanwhile, so it wasn't sent/);
  await w.act({ key: KEY, op: "send", id: "a", was: "Why twelve?" }); await w.pass();
  await w.act(add("b", "First words.")); await w.act({ key: KEY, op: "edit", id: "b", was: "First words.", body: "Better words.", now: true }); await w.pass();
  await w.act({ key: KEY, op: "add", id: "c", reply: "PRRT_9", body: "Yes, please.", now: true }); await w.pass();
  assert.deepEqual(out(g).map(x => x[2]), [["Why twelve?"], ["Better words."], ["Yes, please."]]); assert.equal(g.sent[2]!.comments[0]!.reply, "PRRT_9");
  assert.deepEqual(await w.words(), {});
});

test("the previous worker holds a comment while the new one waits for its lock: the new one sends it, once", async t => {
  for (const undone of [false, true]) {
    const { h, g, dir, w } = await start(t); await w.act(add("a", "Why twelve?")); await w.r.flush();
    // The next worker begins and an open app reads the review from it. It may not write yet.
    awaitLock(dir); const next = worker(dir, h, 1_000); assert.deepEqual(await next.words(), { "Why twelve?": "waits" });
    await assert.rejects(next.act({ key: KEY, op: "send", id: "a" }), /waiting for its previous worker/);
    await w.act({ key: KEY, op: "send", id: "a" }); if (undone) await w.act({ key: KEY, op: "undo", id: "a" }); await w.r.close();
    assert.deepEqual(next.timers.pending, [], "nothing goes before the lock is held"); await lockHeld(dir); await next.r.held.start();
    assert.deepEqual(await next.words(), { "Why twelve?": undone ? "waits" : "held" });
    while (next.timers.pending.length) await next.pass();
    assert.deepEqual(out(g), undone ? [] : [["COMMENT", "", ["Why twelve?"]]]); assert.deepEqual(await next.words(), undone ? { "Why twelve?": "waits" } : {});
  }
});

test("on the description: its own thread, or the quote itself where no file changed", async t => {
  const { g, w } = await start(t); const quote = quoteOf(descriptionText(BODY), 0, 4);
  await w.act({ key: KEY, op: "add", id: "a", quote, body: "Each user?", head: HEAD, now: true }); await w.pass();
  assert.match(g.sent[0]!.comments[0]!.body, /> Caps\n\nEach user\?/);
  g.files = []; await w.act({ key: KEY, op: "add", id: "b", quote, body: "Or each address?", head: HEAD, now: true }); await w.pass();
  assert.deepEqual(out(g)[1], ["COMMENT", "> Caps\n\nOr each address?", []]); assert.deepEqual(await w.words(), {});
});

test("a review open on GitHub: it comes back with why, and Send all takes both", async t => {
  const { g, w } = await start(t);
  g.pending = { id: "PRR_theirs", comments: [{ id: "PRRC_t", body: "Started there.", path: "src/limiter.ts", line: 2 }] };
  await w.act(add("a", "Why twelve?", { now: true })); await w.pass();
  assert.deepEqual([g.log, out(g)], [[], []], "nothing was added to it"); assert.deepEqual(w.told, ["one"], "what was read of the PR before that review is dropped");
  const c = (await w.r.view(KEY)).comments[0]!; assert.deepEqual(c.alone, { state: "returned", left: 0, why: OPEN_THERE });
  assert.deepEqual(await w.r.counts(), { [KEY]: 1 }, "it waits again");
  assert.deepEqual(reviewForAgent(await w.r.view(KEY)).comments[0]!.byItself, { state: "returned", why: OPEN_THERE });
  await w.act({ key: KEY, op: "submit", event: "comment", head: HEAD });
  assert.deepEqual(out(g), [["COMMENT", "", ["Started there.", "Why twelve?"]]]); assert.deepEqual([await w.words(), g.pending], [{}, null]);
  assert.equal((await w.r.held.ones(KEY)).size, 0, "nothing is left to say about it");
});

test("started on GitHub in that very moment: the same words", async t => {
  const { g, w } = await start(t);
  await w.act(add("a", "Why twelve?", { now: true }));
  g.on = () => { g.on = () => undefined; g.pending = { id: "PRR_theirs", comments: [] }; return undefined; };
  await w.pass(); assert.equal((await w.r.view(KEY)).comments[0]!.alone!.why, OPEN_THERE); assert.deepEqual(out(g), []);
});

test("refused for another reason: it says so once, and an edit or Delete ends it", async t => {
  const { g, w } = await start(t);
  await w.act(add("a", "Why twelve?", { now: true })); g.head = NEXT; await w.pass();
  assert.equal((await w.r.view(KEY)).comments[0]!.alone!.why, "Commits were pushed since you looked.");
  await w.act({ key: KEY, op: "edit", id: "a", was: "Why twelve?", body: "Why 12?", line: LINE, head: NEXT }); assert.deepEqual(await w.words(), { "Why 12?": "waits" });
  await w.act({ key: KEY, op: "send", id: "a" }); g.on = op => op === "addPullRequestReviewThread" ? "fail" : undefined; await w.pass();
  // GitHub's own trouble leaves it open whether it took it: asked, then back.
  assert.deepEqual(await w.words(), { "Why 12?": "sending" }); assert.equal(await w.pass(), LANDING_MS);
  assert.match((await w.r.view(KEY)).comments[0]!.alone!.why!, /didn't take the comment on src\/limiter\.ts line 12: Something went wrong\.$/);
  // What was started there for it is ours: the next try goes on in it.
  g.on = () => undefined; await w.act({ key: KEY, op: "send", id: "a" }); await w.pass();
  assert.deepEqual([out(g), g.pending], [[["COMMENT", "", ["Why 12?"]]], null]);
  await w.act(add("b", "And this?", { now: true })); await w.pass(); assert.equal((await w.words())["And this?"], "returned");
  await w.act({ key: KEY, op: "remove", id: "b" }); assert.equal((await w.r.held.ones(KEY)).size, 0);
});

for (const op of ["addPullRequestReview", "addPullRequestReviewThread", "submitPullRequestReview"]) test(`the answer to ${op} never came: it went once`, async t => {
  const { g, w } = await start(t);
  await w.act(add("a", "Why twelve?", { now: true })); await w.act(add("b", "Still here."));
  let once = true; g.on = o => { if (o !== op || !once) return undefined; once = false; return "lost"; };
  await w.pass(); await w.pass();
  if (!g.sent.length) { assert.equal((await w.words())["Why twelve?"], "returned"); await w.act({ key: KEY, op: "send", id: "a" }); await w.pass(); }
  assert.deepEqual([out(g), g.pending], [[["COMMENT", "", ["Why twelve?"]]], null]); assert.deepEqual(await w.words(), { "Still here.": "waits" });
});

for (const op of ["addPullRequestReview", "addPullRequestReviewThread", "submitPullRequestReview"]) test(`Follow-up stopped in ${op}: the next one finishes it, once`, async t => {
  const { h, g, w, dir } = await start(t);
  await w.act(add("a", "Why twelve?", { now: true })); await w.act(add("b", "Still here."));
  g.on = o => { if (o !== op) return undefined; w.r.held.stop(); return "lost"; };
  await w.pass(); await w.r.close(); g.on = () => undefined;
  const next = worker(dir, h, 60_000); await next.r.held.start(); await next.pass(); if (next.timers.pending.length) await next.pass();
  if (!g.sent.length) { await next.act({ key: KEY, op: "send", id: "a" }); await next.pass(); }
  assert.deepEqual([out(g), g.pending], [[["COMMENT", "", ["Why twelve?"]]], null]); assert.deepEqual(await next.words(), { "Still here.": "waits" });
});

test("one that opened a review on GitHub and never got into it isn't taken for sent when the next one goes out in that review", async t => {
  const { h, g, w, dir } = await start(t);
  await w.act(add("a", "Why twelve?", { now: true })); await w.act(add("b", "Is zero right?", { now: true, line: { ...LINE, line: 14 } }));
  // The first never reached GitHub; the second started a review there and wasn't taken into it.
  let first = true; g.on = op => { if (op === "addPullRequestReviewThread") return "fail"; if (op !== "addPullRequestReview" || !first) return undefined; first = false; return "fail"; };
  await w.pass(); g.on = () => undefined; assert.deepEqual([await w.words(), g.pending?.comments.length], [{ "Why twelve?": "sending", "Is zero right?": "sending" }, 0]);
  await w.r.close(); const next = worker(dir, h, 60_000); await next.r.held.start(); for (let i = 0; i < 6 && next.timers.pending.length; i++) await next.pass();
  assert.deepEqual(out(g), [["COMMENT", "", ["Why twelve?"]]]); assert.deepEqual(await next.words(), { "Is zero right?": "returned" }, "it didn't go, and is still there");
  await next.act({ key: KEY, op: "send", id: "b" }); await next.pass(); assert.deepEqual(out(g)[1], ["COMMENT", "", ["Is zero right?"]]); assert.deepEqual(await next.words(), {});
});

test("a review finished meanwhile leaves it alone, and it still goes by itself", async t => {
  const { g, w } = await start(t);
  await w.act(add("a", "Why twelve?", { now: true })); await w.act(add("b", "With the review."));
  await w.act({ key: KEY, op: "submit", event: "approve", head: HEAD });
  assert.deepEqual([out(g), await w.words()], [[["APPROVE", "", ["With the review."]]], { "Why twelve?": "held" }]);
  await w.pass(); assert.deepEqual(out(g)[1], ["COMMENT", "", ["Why twelve?"]]); assert.deepEqual(await w.words(), {});
});

test("a held approval: what is on its own way, or is taken back, never goes with it unseen", async t => {
  const { g, w } = await start(t);
  await w.act(add("a", "Why twelve?", { now: true })); await w.act(add("b", "With the review."));
  await w.act({ key: KEY, op: "hold", event: "approve", summary: "", head: HEAD, listed: ["b"] });
  await w.act({ key: KEY, op: "undo", id: "a" }); await w.pass();
  assert.deepEqual([out(g), await w.words()], [[["APPROVE", "", ["With the review."]]], { "Why twelve?": "waits" }]);
});

test("Discard and a closed PR: one that is on its way stays until it went", async t => {
  const { g, w } = await start(t);
  await w.act(add("a", "Why twelve?", { now: true })); await w.act(add("b", "Not needed."));
  await w.act({ key: KEY, op: "discard" }); await w.r.prune([KEY]); assert.deepEqual(await w.words(), { "Why twelve?": "held" });
  await w.pass(); assert.deepEqual(out(g), [["COMMENT", "", ["Why twelve?"]]]);
});

test("an agent's plan shows the exact words and why not, and names the words it read", async t => {
  const { g, w } = await start(t); const agent = agentActor("agent-7", "Reviewer");
  await w.act(add("a", "Why twelve?"));
  const plan = await w.r.plan({ key: KEY, op: "send", id: "a" }, agent);
  assert.deepEqual([plan.refused, plan.event, plan.was, plan.threads, plan.onGithub], [null, "comment", "Why twelve?", [{ path: LINE.path, body: "Why twelve?", line: 12, side: "new" }], 0]);
  g.pending = { id: "PRR_theirs", comments: [{ id: "PRRC_t", body: "Started there.", path: "src/limiter.ts", line: 2 }] };
  assert.equal((await w.r.plan({ key: KEY, op: "send", id: "a" }, agent)).refused, OPEN_THERE);
  assert.match((await w.r.plan({ key: KEY, op: "send", id: "zz" }, agent)).refused!, /isn't in this review/);
  assert.match((await w.r.plan({ key: "gitlab:acme/app!7", op: "send", id: "a" }, agent)).refused!, /isn't in this review|Only a comment on GitHub/);
  assert.deepEqual(g.log, []);
});

test("a box on an image: the dry run says a picture may stand for it, and sent alone it goes with that picture", async t => {
  const h = hub(), dir = await tempDir(t, "one-"), timers = new FakeTimers(), drawn: string[][] = [];
  const api = checkedApi({ graphql: (async (...a) => { const out = await h.api.graphql(...a) as any, pr = out.data?.repository?.pullRequest; if (pr) pr.body = "![Panel](https://example.com/panel.png)"; return out; }) as typeof h.api.graphql });
  const r = trackPersistence(dir, new PrReviews({ dir, now: () => NOW + timers.now, timers, graphql: api.graphql, pictures: async (_k, all) => { drawn.push(all.map(c => (c as { id?: string }).id ?? "?")); return all.map(c => ({ ...c, image: { ...c.image!, drawn: "https://example.com/drawn.png" } })); } }));
  const box = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, on = (id: string, more: object): ReviewAct => ({ key: KEY, op: "add", id, image: 1, body: `Words of ${id}`, ...more });
  await r.act(on("a", { box }), DEVELOPER); await r.act(on("b", { box }), DEVELOPER); await r.act(on("whole", {}), DEVELOPER);
  assert.match((await r.plan({ key: KEY, op: "send", id: "a" }, agentActor("ag"))).pictures!, /^1 box may go as a copy of its image/);
  assert.equal((await r.plan({ key: KEY, op: "send", id: "whole" }, agentActor("ag"))).pictures, undefined); assert.deepEqual(drawn, [], "a dry run uploads nothing");
  await r.act({ key: KEY, op: "send", id: "a" }, DEVELOPER); await timers.fire(); await (r.held as unknown as { tail: Promise<void> }).tail;
  assert.deepEqual(drawn, [["a"]], "only its own"); assert.equal(h.g.sent.length, 1); assert.match(JSON.stringify(h.g.sent[0]), /drawn\.png.*Words of a/); assert.deepEqual((await r.view(KEY)).comments.map(c => c.id), ["b", "whole"]);
});

// Others: SEEDS=300 FROM=5000.
test("random orders of add, change, send, Undo, delete, Send all and Approve, with lost answers and restarts: each comment goes once, as last written", async t => {
  const from = Number(process.env.FROM ?? 0), some = Array.from({ length: Number(process.env.SEEDS ?? 40) }, (_, i) => from + i);
  // The last two once lost a comment or sent it twice.
  for (const seed of process.env.SEEDS ? some : [...some, 136, 1609]) {
    let x = seed * 2654435761 >>> 0 || 1; const rnd = (n: number) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
    const h = hub(), g = h.g, dir = await tempDir(t, "one-"); let w = worker(dir, h), later = 0, n = 0; const log: string[] = [], last = new Map<string, string | null>(), /** Of those changed or deleted: what was on GitHub by then, its answer lost. */ before = new Map<string, string[]>();
    /** What was said about it: the words it has by now, null once deleted. A no, or no answer, changes nothing here. */
    const tell = async (a: ReviewAct, done?: () => void) => { try { await w.act(a); done?.(); log.push(`${a.op} ${a.id ?? a.event ?? ""}${a.now ? " now" : ""}`); return true; } catch (e) { log.push(`${a.op} ${a.id ?? a.event ?? ""}: ${(e as Error).message}`); return false; } };
    const said = () => `seed ${seed}\n${log.join("\n")}\n${JSON.stringify(out(g))}`;
    const sentOf = (id: string) => out(g).flatMap(s => s[2] as string[]).filter(b => b.startsWith(`${id} `));
    const count = (words: string) => out(g).flatMap(s => s[2] as string[]).filter(b => b === words).length;
    g.on = () => rnd(9) === 0 ? "lost" : rnd(14) === 0 ? "fail" : undefined;
    for (let i = 0; i < 22; i++) {
      const cs = (await w.r.view(KEY)).comments, c = cs[rnd(Math.max(1, cs.length))], what = rnd(12), now = rnd(2) === 0 || undefined;
      if (what < 3) { const id = `c${++n}`, body = `${id} as first written`; await tell(add(id, body, { now, line: { ...LINE, line: 10 + n } }), () => last.set(id, body)); if (!last.has(id) && (await w.r.view(KEY)).comments.some(c => c.id === id)) last.set(id, body); }
      else if (what === 3 && c) { const body = `${c.id} change ${i}`; await tell({ key: KEY, op: "edit", id: c.id, was: c.body, body, now, head: HEAD }); if ((await w.r.view(KEY)).comments.some(y => y.body === body)) { last.set(c.id, body); before.set(c.id, sentOf(c.id)); } }
      else if (what === 4 && c) await tell({ key: KEY, op: "remove", id: c.id, was: c.body }, () => { last.set(c.id, null); before.set(c.id, sentOf(c.id)); });
      else if (what === 5 && c) await tell({ key: KEY, op: "send", id: c.id, was: c.body });
      else if (what === 6 && c && await tell({ key: KEY, op: "undo", id: c.id })) { const now = (await w.r.view(KEY)).comments.find(y => y.id === c.id); assert.ok(now && !now.alone, `taken back, it waits: ${said()}`); }
      else if (what === 7) await tell({ key: KEY, op: "submit", event: "comment", head: HEAD });
      else if (what === 8) await tell({ key: KEY, op: "hold", hold: `h${i}`, event: "approve", summary: "", head: HEAD, listed: unsent(cs).map(y => y.id) });
      else if (what === 9 && await w.r.held.get(KEY)) await tell({ key: KEY, op: "undo", hold: (await w.r.held.get(KEY))!.id });
      else if (what === 10 && rnd(2)) { await w.r.close(); later += 60_000; w = worker(dir, h, later); await w.r.held.start(); log.push("restarted"); }
      else if (w.timers.pending.length) { await w.pass(); log.push("time passed"); }
    }
    g.on = () => undefined;
    for (let i = 0; i < 12 && w.timers.pending.length; i++) await w.pass(); assert.deepEqual(w.timers.pending, [], `it comes to rest: ${said()}`);
    // Nobody presses anything any more: what is left is on screen and waits, and one press takes it all.
    const left = (await w.r.view(KEY)).comments; assert.ok(left.every(c => !c.alone || c.alone.state === "returned"), said());
    for (const [id, words] of last) { const waits = left.some(c => c.id === id); if (words !== null) assert.ok(count(words) === 1 || waits && !count(words), `${id} is there, and never twice: ${said()}`); else assert.ok(!waits, `${id} was deleted: ${said()}`); }
    // A lost answer is waited out first (LANDING_MS): the worker says so until then.
    await w.r.close(); w = worker(dir, h, later + 600_000); await w.r.held.start();
    // One that arrived though its answer was lost is found by the next press, which says so.
    for (let i = 0; i < 3 && (await w.r.view(KEY)).comments.length; i++) await tell({ key: KEY, op: "submit", event: "comment", head: HEAD });
    for (const [id, words] of last) assert.deepEqual(sentOf(id), [...before.get(id) ?? [], ...words === null ? [] : [words]], `${id}: ${said()}`);
    assert.deepEqual((await w.r.view(KEY)).comments, [], said()); await w.r.close();
  }
});

// ---------- found by reading 1587's review: what is saved is built on the review as it is then, and an add names its comment ----------

/** The worker's next description read is held until `open`, or fails with `fail`; the send's own reads pass. */
const heldRead = (h: ReturnType<typeof hub>) => {
  const { graphql } = h.api; let open!: () => void, fail!: () => void, at!: () => void, armed = false; const go = new Promise<void>((r, no) => { open = r; fail = () => no(new Error("GitHub didn't answer")); }), asked = new Promise<void>(r => { at = r; });
  h.api.graphql = (async (repo: string, query: string, vars: Record<string, string>) => { if (!armed || query.startsWith("mutation")) return graphql(repo, query, vars); armed = false; const out = await graphql(repo, query, vars); at(); await go; return out; }) as never;
  return { arm: () => { armed = true; }, asked, open, fail };
};
const AGENT = agentActor("a-1", "Reviewer");

test("Submit sends the comments the page shows while another one is on its way by itself, which goes too", async t => {
  const { g, w } = await start(t);
  await w.act(add("a", "Why twelve?")); const { review } = await w.act(add("b", "Is zero right?", { now: true, line: { ...LINE, line: 14 } }));
  const submit = { key: KEY, op: "submit" as const, event: "comment" as const, summary: "", head: HEAD, shown: unsent(review.comments).map(c => c.id) };
  assert.deepEqual([submit.shown, (await w.r.plan(submit, DEVELOPER)).refused], [["a"], null]);
  await w.act(submit); await w.pass();
  assert.deepEqual(out(g).map(x => x[2]), [["Why twelve?"], ["Is zero right?"]]); assert.deepEqual(await w.words(), {});
});

for (const back of ["Undo", "it couldn't be sent"] as const) test(`a comment on its own way comes back while Submit waits its turn (${back}): the page didn't show it, so nothing is sent`, async t => {
  const h = hub(), g = h.g, gate = heldRead(h), w = worker(await tempDir(t, "one-"), h);
  await w.act(add("a", "Why twelve?"));
  // One is being sent, so Submit waits behind it. With Undo it is another one that comes back.
  await w.act(add("b", "Is zero right?", { now: true, line: { ...LINE, line: 14 } })); gate.arm(); const going = w.timers.fire(); await gate.asked;
  if (back === "Undo") await w.act(add("c", "Is one right?", { now: true, line: { ...LINE, line: 16 } }));
  const shown = unsent((await w.r.view(KEY)).comments).map(c => c.id); assert.deepEqual(shown, ["a"]);
  const submit = w.act({ key: KEY, op: "submit", event: "approve", summary: "", head: HEAD, shown }).then(() => "sent", e => (e as Error).message);
  await new Promise(r => setImmediate(r));
  if (back === "Undo") { await w.act({ key: KEY, op: "undo", id: "c" }); gate.open(); } else gate.fail();
  await going; assert.match(await submit, /added to this review since you looked/); await w.settled();
  assert.deepEqual(out(g).map(x => x[0]), back === "Undo" ? ["COMMENT"] : []);
  assert.deepEqual(await w.words(), back === "Undo" ? { "Why twelve?": "waits", "Is one right?": "waits" } : { "Why twelve?": "waits", "Is zero right?": "returned" });
});

for (const [what, mine, summary, shown] of [["only a verdict", [], "", []], ["only words", [], "Nice.", []], ["a comment", ["Why twelve?"], "", ["a"]]] as const) test(`Submit of ${what} waits its turn while the draft's other comment goes by itself: what was pressed goes, once`, async t => {
  const h = hub(), g = h.g, gate = heldRead(h), w = worker(await tempDir(t, "one-"), h);
  for (const body of mine) await w.act(add("a", body));
  await w.act(add("b", "Is zero right?", { now: true, line: { ...LINE, line: 14 } })); gate.arm(); const going = w.timers.fire(); await gate.asked;
  const submit = w.act({ key: KEY, op: "submit", event: "approve", summary, head: HEAD, shown: [...shown] }).then(() => "sent", e => (e as Error).message);
  await new Promise(r => setImmediate(r)); gate.open(); await going; assert.equal(await submit, "sent"); await w.settled();
  assert.deepEqual(out(g), [["COMMENT", "", ["Is zero right?"]], ["APPROVE", summary, [...mine]]]); assert.deepEqual(await w.words(), {});
});

for (const what of ["words", "a comment"] as const) test(`Submit of ${what} waits its turn while the list read the PR closed, and GitHub has it open: what was pressed goes, once`, async t => {
  const { g, w } = await start(t), words = what === "words"; let free!: () => void;
  await w.act(words ? { key: KEY, op: "summary", summary: "Nice." } : add("a", "Why twelve?"));
  // The line is held by nothing of this PR's: with one of its comments on the way the list leaves the draft alone.
  void w.r.held.inLine(() => new Promise<void>(go => { free = go; }));
  const submit = w.act({ key: KEY, op: "submit", event: "approve", head: HEAD, shown: words ? [] : ["a"] }).then(() => "sent", e => (e as Error).message);
  await new Promise(r => setImmediate(r)); await w.r.prune([KEY]); const { summary, comments } = await w.r.view(KEY); assert.deepEqual([summary, comments], ["", []], "the draft is gone");
  free(); assert.equal(await submit, "sent"); assert.deepEqual(out(g), [["APPROVE", words ? "Nice." : "", words ? [] : ["Why twelve?"]]]);
});

for (const where of ["waits for Undo", "is on its way", "went"] as const) test(`pressed again on a page that still says "not sent yet" while the comment ${where}: GitHub gets it once`, async t => {
  const h = hub(), g = h.g, gate = heldRead(h), w = worker(await tempDir(t, "one-"), h), body = "Why twelve?";
  await w.act(add("a", body)); await w.act({ key: KEY, op: "send", id: "a" });
  if (where === "went") await w.pass(); else if (where === "is on its way") { gate.arm(); void w.timers.fire(); await gate.asked; }
  // Its own Send now, its box's two ways to send, the bar's Send in a session and Submit on the PR's page.
  const press = (a: Partial<ReviewAct>) => w.act({ key: KEY, head: HEAD, ...a } as ReviewAct).then(() => "done", e => (e as Error).message), said: string[] = [];
  for (const a of [{ op: "send" as const, id: "a" }, add("a", body, { now: true }), { op: "edit" as const, id: "a", was: body, body, now: true }, { op: "hold" as const, event: "comment" as const, hold: "bar", listed: ["a"], summary: "" }]) said.push(await press(a));
  const all = press({ op: "submit", event: "comment", summary: "" }); gate.open(); said.push(await all); await w.settled(); while (w.timers.pending.length) await w.pass();
  assert.deepEqual(out(g), [["COMMENT", "", [body]]], said.join(" | ")); assert.deepEqual([await w.words(), g.pending], [{}, null]);
  assert.match(said[0]!, { "waits for Undo": /about to be sent/, "is on its way": /on its way/, went: /isn't in this review any more/ }[where]);
});

for (const how of ["quote", "image"] as const) test(`an agent's comment on ${how === "image" ? "an image" : "the description"} saved over a send: the one that went stays gone, and both go once`, async t => {
  const h = hub(), dir = await tempDir(t, "one-"); if (how === "image") h.g.body = `${BODY}\n\n![Limiter](https://img.example/limiter.png)`;
  const gate = heldRead(h), w = worker(dir, h), g = h.g;
  await w.act(add("a", "Why twelve?", { now: true })); await w.act(add("k", "Keep me.", { line: { ...LINE, line: 14 } }));
  gate.arm(); const agent = w.r.act({ key: KEY, op: "add", id: "b", ...(how === "image" ? { image: 1 } : { quote: { exact: "Caps", prefix: "", suffix: "" } }), body: "Each user?" }, AGENT); await gate.asked;
  await w.pass(); assert.deepEqual(out(g), [["COMMENT", "", ["Why twelve?"]]], "it went while the agent's read was on its way");
  gate.open(); await agent;
  assert.deepEqual(await w.words(), { "Keep me.": "waits", "Each user?": "waits" }, "what went doesn't come back");
  await w.act({ key: KEY, op: "submit", event: "comment", head: HEAD });
  assert.equal(g.sent.flatMap(s => s.comments).filter(c => c.body === "Why twelve?").length, 1, "once on GitHub"); assert.equal(g.sent[1]!.comments.length, 2);
});
test("a comment changed while another's send reads GitHub: what GitHub still has of it is taken back later", async t => {
  const h = hub(), dir = await tempDir(t, "one-"), gate = heldRead(h), w = worker(dir, h), g = h.g;
  // A Submit broke off before its end: all three are on a pending review of ours. One is changed, then another while a third is sent by itself.
  await w.act(add("a", "Why twelve?")); await w.act(add("b", "First words.", { line: { ...LINE, line: 14 } })); await w.act(add("c", "Third.", { line: { ...LINE, line: 16 } }));
  g.on = op => op === "submitPullRequestReview" ? "fail" : undefined; await assert.rejects(w.act({ key: KEY, op: "submit", event: "comment", head: HEAD })); g.on = () => undefined;
  await w.act({ key: KEY, op: "edit", id: "c", body: "Third, better." });
  await w.act({ key: KEY, op: "send", id: "a" }); gate.arm(); const going = w.pass(); await gate.asked;
  await w.act({ key: KEY, op: "edit", id: "b", body: "Better words." }); gate.open(); await going;
  for (let i = 0; i < 3 && (await w.r.view(KEY)).comments.length; i++) await w.act({ key: KEY, op: "submit", event: "comment", head: HEAD });
  assert.deepEqual(g.sent.flatMap(s => s.comments).map(c => c.body).sort(), ["Better words.", "Third, better.", "Why twelve?"], "no old words go out");
});

test("the same words on two lines: Send now sends the one it was pressed on, whichever is newer", async t => {
  const { g, w } = await start(t);
  await w.act(add("a", "Same here.")); await w.act(add("b", "Same here.", { line: { ...LINE, line: 14 } }));
  // Another window adds the first one again, under a name of its own.
  const { review } = await w.act(add("c", "Same here.", { now: true }));
  assert.deepEqual(review.comments.map(c => [c.id, c.alone?.state ?? "waits"]), [["a", "held"], ["b", "waits"]]);
  await w.pass(); assert.deepEqual(g.sent.map(s => s.comments.map(c => c.line)), [[12]]);
});
test("Send now on changed words that went already sends no other comment with the same words", async t => {
  const { g, w } = await start(t);
  await w.act(add("a", "Same here.", { now: true })); await w.pass(); await w.act(add("b", "Same here.", { line: { ...LINE, line: 14 } }));
  const { review } = await w.act({ key: KEY, op: "edit", id: "a", body: "Same here.", now: true });
  assert.deepEqual(review.comments.map(c => [c.id, c.alone?.state ?? "waits"]), [["b", "waits"]]); assert.equal(g.sent.length, 1);
});
test("a name another comment has already: Send now sends what was just added under its new name", async t => {
  const { g, w } = await start(t);
  await w.act(add("a", "First.")); await w.act(add("b", "Second.", { line: { ...LINE, line: 14 } }));
  await w.act(add("a", "Second.", { now: true, line: { ...LINE, line: 20 } })); await w.pass();
  assert.deepEqual(g.sent.map(s => s.comments.map(c => c.line)), [[20]]); assert.deepEqual(await w.words(), { "First.": "waits", "Second.": "waits" });
});

test("on GitLab, where none goes by itself: an add or an edit that should go at once is refused before it is kept", async t => {
  const { w } = await start(t), key = "gitlab.example/platform/app#31", quote = quoteOf(descriptionText(BODY), 0, 4), act = (a: Omit<ReviewAct, "key">) => w.r.act({ key, ...a }, DEVELOPER);
  await assert.rejects(act({ op: "add", id: "a", quote, body: "Each user?", now: true }), /Only a comment on GitHub can go by itself/); assert.deepEqual((await w.r.view(key)).comments, [], "not kept behind an error");
  await act({ op: "add", id: "a", quote, body: "Each user?" }); await assert.rejects(act({ op: "edit", id: "a", body: "Each address?", now: true }), /Only a comment on GitHub/); assert.deepEqual((await w.r.view(key)).comments.map(c => c.body), ["Each user?"]);
});

for (const from of ["the page", "an agent"] as const) test(`Submit pressed as a review's 8 seconds end (${from}): its comment is on GitHub once, whichever of the two goes`, async t => {
  // The timer at every step Submit takes: before it the held review goes, after it Submit has replaced that one.
  const ways = new Set<string>();
  for (let step = 0; step < 60; step++) {
    const { g, w } = await start(t); await w.act(add("a", "Why twelve?")); await w.act({ key: KEY, op: "hold", event: "comment", hold: "h", summary: "", head: HEAD });
    const submit = w.act({ key: KEY, op: "submit", event: "approve", summary: "", head: HEAD, ...(from === "the page" ? { shown: ["a"] } : {}) }).then(() => "sent", e => (e as Error).message);
    for (let i = 0; i < step; i++) await null;
    if (w.timers.pending.length) void w.timers.fire();
    const said = await submit; await w.settled(); ways.add(`${said}: ${JSON.stringify(out(g))}`);
  }
  assert.deepEqual([...ways], [`This review is already on its way to GitHub.: ${JSON.stringify([["COMMENT", "", ["Why twelve?"]]])}`, `sent: ${JSON.stringify([["APPROVE", "", ["Why twelve?"]]])}`]);
});
