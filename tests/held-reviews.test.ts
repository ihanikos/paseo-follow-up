// a-held-review-goes-once: the worker holds a finished review for 8 seconds, then sends it once, to the commit the
// developer saw, or gives it back with its words. The fake GitHub keeps the reviews it took, so "once" is counted there.
// Invented data only (acme/app #512, a retry PR).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rename, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { FakeTimers } from "./support/fake-timers";
import { until } from "./support/until";
import { checkedApi } from "./support/checked-graphql";
import { PrInbox, type PrInboxDeps } from "../server/pr-inbox";
import { PrReviews } from "../server/pr-review";
import { ASK_AGAIN_MS, LANDING_MS } from "../server/held-reviews";
import { UNDO_MS } from "../shared/pr-undo";
import { DEVELOPER, agentActor } from "../shared/actor";
import { NEW_COMMITS, STARTED_EARLIER, descriptionText, quoteOf, reviewForAgent, type ReviewAct } from "../shared/pr-review";

const NOW = Date.parse("2026-04-07T10:00:00Z");
const KEY = "acme/app#512";
const SEEN = "a1b2c3d4";
const BODY = "Retries a failed upload three times.";
const HOLD: ReviewAct = { key: KEY, op: "hold", event: "request_changes", summary: "Please cap the wait.", head: SEEN };

type Sent = { id: string; state: string; commit: string; body: string; at?: number };
/**
 * GitHub's side of one PR: `reviews` is what it took. `cut`: it takes the review but the answer never arrives. `late`: the
 * answer never arrives and the review only does when `land()` runs. `reply()`: the developer answers a thread there.
 */
function github(o: { head?: string; state?: string; files?: number } = {}) {
  const hub = { head: o.head ?? SEEN, state: o.state ?? "OPEN", reviews: [] as Sent[], threads: [] as string[], pending: null as string | null, /** The commit it was started on; null once GitHub no longer has that commit. */ startedOn: SEEN as string | null,
    refuse: "", why: "" as string, cut: false, late: false, land: () => {}, clock: 0,
    /** Every review gets the next second, in the order GitHub took them. */ take: (r: Sent) => { hub.reviews.push({ ...r, at: ++hub.clock }); },
    reply: () => hub.take({ id: `PRR_reply${hub.clock}`, state: "COMMENTED", commit: SEEN, body: "" }), others: 0,
    lost: false, down: false, onWrite: null as (() => Promise<void>) | null, onRead: null as (() => unknown) | null, reads: 0 };
  const STATE: Record<string, string> = { APPROVE: "APPROVED", REQUEST_CHANGES: "CHANGES_REQUESTED", COMMENT: "COMMENTED" };
  const api = checkedApi({ graphql: async (_repo: string, query: string, variables: Record<string, string>) => {
    if (hub.down) throw new Error("connect ECONNREFUSED");
    if (!/mutation/.test(query)) {
      hub.reads++; await hub.onRead?.();
      const iso = (s: number) => new Date(NOW + s * 1e3).toISOString();
      const others = Array.from({ length: hub.others }, (_, i) => ({ id: `PRR_bot${i}`, state: "COMMENTED", submittedAt: iso(hub.clock + 1 + i), viewerDidAuthor: false }));
      // As GitHub: the words and the commit come only when the query asks for them.
      const all = [...hub.reviews.map(r => ({ id: r.id, state: r.state, submittedAt: iso(r.at ?? 0), viewerDidAuthor: true,
        ...(/submitted:.*url body commit/.test(query) ? { body: r.body, commit: { oid: r.commit }, url: `https://github.com/acme/app/pull/512#${r.id}` } : {}) })), ...others];
      return { data: { repository: { pullRequest: { id: "PR_512", state: hub.state, headRefOid: hub.head, viewerDidAuthor: false, body: BODY,
        submitted: { pageInfo: { hasPreviousPage: all.length > 50 }, nodes: all.slice(-50) },
        reviews: { nodes: hub.pending ? [{ id: hub.pending, body: "", viewerDidAuthor: true, comments: { totalCount: hub.threads.length },
          ...(/\[PENDING\][^}]*commit \{ oid \}/.test(query) ? { commit: hub.startedOn && { oid: hub.startedOn } } : {}) }] : [] },
        files: { nodes: Array.from({ length: o.files ?? 0 }, (_, i) => ({ path: `src/f${i}.ts`, changeType: "MODIFIED" })) } } } } };
    }
    await hub.onWrite?.();
    if (hub.lost) throw new Error("socket hang up");
    if (hub.refuse) return { errors: [{ message: hub.refuse, ...(hub.why ? { type: hub.why } : {}) }] };
    if (query.includes("addPullRequestReviewThread(")) { hub.threads.push(variables.body!); return { data: { addPullRequestReviewThread: { thread: { id: "T" } } } }; }
    const event = /event: (\w+)/.exec(query)?.[1];
    if (!event) { hub.pending = "PRR_pending"; return { data: { addPullRequestReview: { pullRequestReview: { id: hub.pending } } } }; }
    const pending = hub.pending;
    const review: Sent = { id: pending ?? `PRR_${hub.reviews.length + 1}`, state: STATE[event]!, commit: /commitOID: "(\w+)"/.exec(query)?.[1] ?? (pending ? SEEN : ""), body: variables.body! };
    if (hub.late) { hub.land = () => { hub.take(review); hub.pending = null; }; throw new Error("socket hang up"); }
    hub.take(review); hub.pending = null;
    if (hub.cut) throw new Error("socket hang up");
    const answer = { pullRequestReview: { id: review.id, url: `https://github.com/acme/app/pull/512#${review.id}`, state: review.state } };
    return { data: { addPullRequestReview: answer, submitPullRequestReview: answer } };
  } });
  return { hub, graphql: api.graphql };
}
/** One worker on `dir`. A second one on the same directory is the next worker, `after` ms later. */
function worker(dir: string, g: ReturnType<typeof github>, o: { after?: number; blocked?: boolean } = {}) {
  const timers = new FakeTimers(); const sent: string[] = [];
  const r = trackPersistence(dir, new PrReviews({ dir, now: () => NOW + (o.after ?? 0) + timers.now, timers, graphql: g.graphql, sent: (k, e) => sent.push(`${k} ${e}`), ...(o.blocked ? { reviewComments: () => "off" as const } : {}) }));
  /** Fires the next timer and waits for what it started. */
  const pass = async () => { const ms = await timers.fire(); await (r.held as unknown as { tail: Promise<void> }).tail; return ms; };
  return { r, timers, sent, pass, held: () => r.held.view(KEY), onDisk: async () => { await r.flush(); return JSON.parse(await readFile(join(dir, "pr-review-held.json"), "utf8"))[KEY]; } };
}

test("a held review goes after 8 seconds, once, to the commit seen, and its words are gone from the unsent ones", async t => {
  const g = github(); const w = worker(await tempDir(t, "held-"), g);
  const out = await w.r.act(HOLD, DEVELOPER);
  assert.equal(out.review.held?.state, "held"); assert.equal(out.review.held?.left, UNDO_MS); assert.equal(UNDO_MS, 8_000);
  assert.equal(g.hub.reads, 0, "holding asks GitHub nothing: the next PR shows at once");
  assert.equal(await w.pass(), UNDO_MS);
  assert.deepEqual(g.hub.reviews.map(r => [r.state, r.commit, r.body]), [["CHANGES_REQUESTED", SEEN, "Please cap the wait."]]);
  assert.equal((await w.held())?.state, "sent"); assert.match((await w.held())!.url!, /PRR_1/);
  assert.equal((await w.r.view(KEY)).summary, ""); assert.deepEqual(w.sent, [`${KEY} request_changes`]);
  assert.deepEqual(w.timers.pending, [], "nothing left to fire");
});

test("Undo: nothing went, the words are still there, and a new verdict waits its own 8 seconds", async t => {
  const g = github(); const w = worker(await tempDir(t, "held-"), g);
  await w.r.act(HOLD, DEVELOPER);
  const undone = await w.r.act({ key: KEY, op: "undo" }, DEVELOPER);
  assert.equal(undone.review.held, undefined); assert.equal(undone.review.summary, "Please cap the wait.");
  assert.deepEqual(w.timers.pending, []); assert.equal(g.hub.reviews.length, 0);
  await assert.rejects(w.r.act({ key: KEY, op: "undo" }, DEVELOPER), /No review is waiting/);
  await w.r.act(HOLD, DEVELOPER);
  await w.r.act({ ...HOLD, event: "approve", summary: "Fine." }, DEVELOPER);
  assert.deepEqual(w.timers.pending, [UNDO_MS], "a second verdict replaces the first and starts again");
  await w.pass();
  assert.deepEqual(g.hub.reviews.map(r => [r.state, r.body]), [["APPROVED", "Fine."]]);
});

test("Undo ends the moment the review leaves, and nothing changes under it", async t => {
  const g = github(); const w = worker(await tempDir(t, "held-"), g);
  await w.r.act(HOLD, DEVELOPER);
  await assert.rejects(w.r.act({ key: KEY, op: "summary", summary: "x" }, DEVELOPER), /Undo it first/);
  await assert.rejects(w.r.act({ key: KEY, op: "discard" }, DEVELOPER), /Undo it first/);
  g.hub.onWrite = async () => {
    g.hub.onWrite = null;
    assert.deepEqual([(await w.held())!.state, (await w.held())!.left], ["sending", 0]);
    for (const op of ["undo", "hold", "submit", "discard"] as const) await assert.rejects(w.r.act({ ...HOLD, op }, DEVELOPER), /already on its way/, op);
  };
  await w.pass();
  assert.equal(g.hub.onWrite, null, "checked while it was being sent");
  assert.equal(g.hub.reviews.length, 1);
  await assert.rejects(w.r.act({ key: KEY, op: "undo" }, DEVELOPER), /No review is waiting/);
});

for (const event of ["comment", "approve", "request_changes"] as const) test(`new commits: ${event} is not sent, and comes back with its words`, async t => {
  const g = github({ head: "e5f6a7b8" }); const w = worker(await tempDir(t, "held-"), g);
  await w.r.act({ ...HOLD, event }, DEVELOPER); await w.pass();
  assert.equal(g.hub.reviews.length, 0);
  assert.deepEqual([(await w.held())!.state, (await w.held())!.why], ["returned", NEW_COMMITS]);
  assert.equal((await w.r.view(KEY)).summary, "Please cap the wait.");
  // Looked at again, it goes to the new commit.
  await w.r.act({ ...HOLD, event, head: "e5f6a7b8" }, DEVELOPER); await w.pass();
  assert.deepEqual(g.hub.reviews.map(r => r.commit), ["e5f6a7b8"]); assert.equal((await w.held())!.state, "sent");
});

test("GitHub says no, or the PR was closed: it comes back with GitHub's words and its own", async t => {
  const g = github(); const w = worker(await tempDir(t, "held-"), g);
  g.hub.refuse = "Something went wrong"; g.hub.why = "UNPROCESSABLE";
  await w.r.act(HOLD, DEVELOPER); await w.pass();
  assert.equal((await w.held())!.state, "returned"); assert.match((await w.held())!.why!, /Something went wrong/);
  assert.equal((await w.r.view(KEY)).summary, "Please cap the wait.");
  g.hub.refuse = ""; g.hub.state = "MERGED";
  await w.r.act(HOLD, DEVELOPER); await w.pass();
  assert.match((await w.held())!.why!, /isn't open/); assert.equal(g.hub.reviews.length, 0);
  // Discarding the words, or the list reading the PR merged, ends it.
  await w.r.prune([KEY]); assert.equal(await w.held(), null); assert.equal((await w.r.view(KEY)).summary, "");
});

test("a reload while it waits: the next worker sends it, once", async t => {
  const dir = await tempDir(t, "held-"); const g = github();
  const first = worker(dir, g);
  await first.r.act(HOLD, DEVELOPER); await first.r.close();
  assert.deepEqual(first.timers.pending, [], "a stopped worker sends nothing"); assert.equal(g.hub.reviews.length, 0);
  const soon = worker(dir, g, { after: 3_000 });
  await soon.r.held.start();
  assert.equal((await soon.held())!.left, 5_000, "Undo keeps what was left of its time");
  assert.equal(await soon.pass(), 5_000); assert.equal(g.hub.reviews.length, 1);
  await soon.r.close();
  const later = worker(dir, g, { after: 60_000 }); await later.r.held.start();
  assert.deepEqual(later.timers.pending, []); assert.equal((await later.held())!.state, "sent"); assert.equal(g.hub.reviews.length, 1);
});

test("its file can't be read when the worker starts: it is read again a little later, and the review goes, once", async t => {
  const dir = await tempDir(t, "held-"), g = github(), first = worker(dir, g), path = join(dir, "pr-review-held.json"); t.mock.method(console, "warn", () => {});
  await first.r.act(HOLD, DEVELOPER); await first.r.close(); await rename(path, `${path}.away`); await mkdir(path);
  const next = worker(dir, g, { after: 3_000 }); await next.r.held.start(); assert.deepEqual(next.timers.pending, [ASK_AGAIN_MS[0]]);
  await rmdir(path); await rename(`${path}.away`, path); await next.pass(); await next.held(); await until(() => next.timers.pending.length === 1 && g.hub.reviews.length === 0);
  await next.pass(); assert.equal(g.hub.reviews.length, 1); assert.equal((await next.held())!.state, "sent"); assert.deepEqual(next.timers.pending, []);
});

test("the mark is on disk before GitHub is asked, and a mark that can't be saved sends nothing", async t => {
  const dir = await tempDir(t, "held-"); const g = github(); const w = worker(dir, g);
  g.hub.onWrite = async () => {
    const saved = JSON.parse(await readFile(join(dir, "pr-review-held.json"), "utf8"))[KEY];
    assert.deepEqual([saved.state, saved.before], ["sending", null]); g.hub.onWrite = null;
  };
  await w.r.act(HOLD, DEVELOPER); await w.pass();
  assert.equal(g.hub.onWrite, null); assert.equal(g.hub.reviews.length, 1);
  const store = (w.r.held as unknown as { store: { flush(): Promise<void> } }).store; const flush = store.flush.bind(store);
  await w.r.act({ ...HOLD, event: "approve", summary: "Fine." }, DEVELOPER);
  store.flush = async () => { throw new Error("ENOSPC"); };
  await w.pass(); store.flush = flush;
  assert.equal(g.hub.reviews.length, 1); assert.equal((await w.held())!.state, "returned");
});

/** What a worker killed in the middle of sending leaves on disk. */
async function killedWhileSending(dir: string, g: ReturnType<typeof github>, act: ReviewAct = HOLD) {
  const w = worker(dir, g); let left = "";
  g.hub.onWrite = async () => { left = await readFile(join(dir, "pr-review-held.json"), "utf8"); g.hub.onWrite = null; };
  await w.r.act(act, DEVELOPER); await w.r.flush();
  const drafts = await readFile(join(dir, "pr-review-drafts.json"), "utf8");
  await w.pass(); await w.r.close();
  await writeFile(join(dir, "pr-review-held.json"), left); await writeFile(join(dir, "pr-review-drafts.json"), drafts);
}
test("killed after GitHub took it: the next worker finds it there and sends nothing", async t => {
  const dir = await tempDir(t, "held-"); const g = github();
  g.hub.take({ id: "PRR_old", state: "CHANGES_REQUESTED", commit: "0ld", body: "Last week's." });
  await killedWhileSending(dir, g);
  assert.equal(g.hub.reviews.length, 2);
  const next = worker(dir, g, { after: 60_000 }); await next.r.held.start();
  assert.equal(await next.pass(), LANDING_MS, "the last request gets time to land first");
  assert.equal(g.hub.reviews.length, 2); assert.equal((await next.held())!.state, "sent");
  assert.equal((await next.r.view(KEY)).summary, "", "its words went with it"); assert.deepEqual(next.sent, [`${KEY} request_changes`]);
});
test("killed before GitHub got it: the next worker sends it, once", async t => {
  const dir = await tempDir(t, "held-"); const g = github();
  g.hub.lost = true; await killedWhileSending(dir, g); g.hub.lost = false;
  const next = worker(dir, g, { after: 60_000 }); await next.r.held.start(); await next.pass();
  assert.equal(g.hub.reviews.length, 1); assert.equal((await next.held())!.state, "sent");
});
test("another review of the developer's arrived meanwhile: this one comes back instead of going on top of it", async t => {
  const dir = await tempDir(t, "held-"); const g = github();
  g.hub.lost = true; await killedWhileSending(dir, g); g.hub.lost = false;
  g.hub.take({ id: "PRR_web", state: "APPROVED", commit: SEEN, body: "" });
  const next = worker(dir, g, { after: 60_000 }); await next.r.held.start(); await next.pass();
  assert.equal(g.hub.reviews.length, 1); assert.match((await next.held())!.why!, /newer review of yours/);
  assert.equal((await next.r.view(KEY)).summary, "Please cap the wait.");
});

test("the answer got lost: GitHub is asked before anything is said, and asked again while it's away", async t => {
  const g = github(); const w = worker(await tempDir(t, "held-"), g);
  g.hub.cut = true; await w.r.act(HOLD, DEVELOPER); await w.pass();
  assert.equal((await w.held())!.state, "sending", "it may still be landing, and Undo is over"); assert.equal(await w.pass(), LANDING_MS);
  assert.equal(g.hub.reviews.length, 1); assert.equal((await w.held())!.state, "sent", "it was there");
  const g2 = github(); const w2 = worker(await tempDir(t, "held-"), g2);
  g2.hub.cut = true; g2.hub.onWrite = async () => { g2.hub.onWrite = null; g2.hub.down = true; };
  await w2.r.act(HOLD, DEVELOPER); await w2.pass(); await w2.pass();
  assert.equal((await w2.held())!.state, "sending", "nobody knows yet, so nothing is claimed");
  for (const ms of [...ASK_AGAIN_MS, ASK_AGAIN_MS.at(-1)!]) assert.equal(await w2.pass(), ms);
  g2.hub.down = false; await w2.pass();
  assert.equal(g2.hub.reviews.length, 1); assert.equal((await w2.held())!.state, "sent");
  // It never arrived: back with its words, not sent again on its own.
  const g3 = github(); const w3 = worker(await tempDir(t, "held-"), g3);
  g3.hub.lost = true; await w3.r.act(HOLD, DEVELOPER); await w3.pass(); await w3.pass();
  assert.equal(g3.hub.reviews.length, 0); assert.match((await w3.held())!.why!, /socket hang up/);
  assert.equal((await w3.r.view(KEY)).summary, "Please cap the wait.");
});

// 2026-12-27, review of #1442: a reply on a thread is a review of the developer's too (COMMENTED, no words).
const restarted = async (dir: string, g: ReturnType<typeof github>) => { const w = worker(dir, g, { after: 60_000 }); await w.r.held.start(); return w; };
test("cut off and not there, but the developer replied on a thread meanwhile: a held Comment isn't taken for sent, and keeps its words", async t => {
  const comment: ReviewAct = { ...HOLD, event: "comment" };
  // The connection broke.
  const g = github(); const w = worker(await tempDir(t, "held-"), g);
  g.hub.lost = true; await w.r.act(comment, DEVELOPER); await w.pass(); g.hub.lost = false; g.hub.reply();
  await w.pass();
  assert.deepEqual([(await w.held())!.state, g.hub.reviews.length], ["returned", 1]); assert.match((await w.held())!.why!, /isn't clear whether this one arrived/);
  assert.equal((await w.r.view(KEY)).summary, "Please cap the wait."); assert.deepEqual(w.sent, []);
  // The worker was killed.
  const dir = await tempDir(t, "held-"); const g2 = github();
  g2.hub.lost = true; await killedWhileSending(dir, g2, comment); g2.hub.lost = false; g2.hub.reply();
  const next = await restarted(dir, g2); await next.pass();
  assert.deepEqual([(await next.held())!.state, g2.hub.reviews.length], ["returned", 1]);
  assert.equal((await next.r.view(KEY)).summary, "Please cap the wait.");
});
test("cut off but there, and a reply came after it: it is sent, not given back", async t => {
  const g = github(); const w = worker(await tempDir(t, "held-"), g);
  g.hub.cut = true; await w.r.act({ ...HOLD, event: "approve" }, DEVELOPER); await w.pass(); g.hub.reply(); await w.pass();
  assert.equal((await w.held())!.state, "sent"); assert.match((await w.held())!.url!, /PRR_1$/); assert.equal((await w.r.view(KEY)).summary, "");
  const dir = await tempDir(t, "held-"); const g2 = github();
  await killedWhileSending(dir, g2, { ...HOLD, event: "approve" }); g2.hub.reply();
  const next = await restarted(dir, g2); await next.pass();
  assert.equal((await next.held())!.state, "sent"); assert.equal(g2.hub.reviews.length, 2);
});
test("only this very review counts: not one with other words, on another commit, or from before", async t => {
  for (const other of [{ body: "Something else." }, { commit: "0ld0ld0" }, { state: "APPROVED" }]) {
    const g = github(); const w = worker(await tempDir(t, "held-"), g);
    g.hub.lost = true; await w.r.act(HOLD, DEVELOPER); await w.pass();
    g.hub.take({ id: "PRR_web", state: "CHANGES_REQUESTED", commit: SEEN, body: "Please cap the wait.", ...other }); await w.pass();
    assert.equal((await w.held())!.state, "returned", JSON.stringify(other)); assert.equal((await w.r.view(KEY)).summary, "Please cap the wait.");
  }
  // The same words on the same commit from before it was sent: not this one. GitHub never got it, so it goes now.
  const dir = await tempDir(t, "held-"); const g = github();
  g.hub.take({ id: "PRR_same", state: "CHANGES_REQUESTED", commit: SEEN, body: "Please cap the wait." });
  g.hub.lost = true; await killedWhileSending(dir, g); g.hub.lost = false;
  const next = await restarted(dir, g); await next.pass();
  assert.equal(g.hub.reviews.length, 2); assert.equal((await next.held())!.state, "sent");
  // GitHub dismissed it, or changed its line ends: still this one.
  const g2 = github(); const w2 = worker(await tempDir(t, "held-"), g2);
  g2.hub.cut = true; await w2.r.act({ ...HOLD, summary: "One.\nTwo." }, DEVELOPER); await w2.pass();
  Object.assign(g2.hub.reviews[0]!, { state: "DISMISSED", body: "One.\r\nTwo.\r\n" }); await w2.pass();
  assert.equal((await w2.held())!.state, "sent");
  // More reviews by others since than one read holds: nobody can tell.
  const g3 = github(); const w3 = worker(await tempDir(t, "held-"), g3);
  g3.hub.cut = true; await w3.r.act(HOLD, DEVELOPER); await w3.pass(); g3.hub.others = 60; await w3.pass();
  assert.match((await w3.held())!.why!, /isn't clear/); assert.equal((await w3.r.view(KEY)).summary, "Please cap the wait.");
});
for (const startedOn of ["0ld0ld00", null]) test(`a review started on GitHub on ${startedOn ? "an older commit" : "a commit that is gone"}: nothing goes, it comes back and says so`, async t => {
  const g = github(); g.hub.pending = "PRR_theirs"; g.hub.startedOn = startedOn; g.hub.threads.push("Started there");
  let writes = 0; g.hub.onWrite = async () => { writes++; }; const w = worker(await tempDir(t, "held-"), g);
  const plan = await w.r.plan({ ...HOLD, event: "approve" }, DEVELOPER); assert.equal(plan.refused, STARTED_EARLIER, "an agent's dry run says it before");
  await w.r.act({ ...HOLD, event: "approve" }, DEVELOPER); await w.pass();
  assert.deepEqual([(await w.held())!.state, (await w.held())!.why, writes], ["returned", STARTED_EARLIER, 0]);
  assert.equal((await w.r.view(KEY)).summary, "Please cap the wait.", "its words are kept");
  // Discarded there, it goes, to the commit seen.
  g.hub.pending = null; await w.r.act({ ...HOLD, event: "approve" }, DEVELOPER); await w.pass();
  assert.equal((await w.held())!.state, "sent"); assert.deepEqual(g.hub.reviews.map(r => [r.state, r.commit]), [["APPROVED", SEEN]]);
});
test("a review started on GitHub on the commit seen goes along", async t => {
  const g = github(); g.hub.pending = "PRR_theirs"; g.hub.threads.push("Started there"); const w = worker(await tempDir(t, "held-"), g);
  await w.r.act(HOLD, DEVELOPER); await w.pass();
  assert.equal((await w.held())!.state, "sent"); assert.deepEqual(g.hub.reviews.map(r => r.id), ["PRR_theirs"]);
});
test("with comments on the description it is told by its own pending review: an empty reply isn't it", async t => {
  const text = descriptionText(BODY); const at = text.indexOf("three times");
  for (const landed of [false, true]) {
    const g = github({ files: 2 }); const w = worker(await tempDir(t, "held-"), g);
    await w.r.act({ key: KEY, op: "add", quote: quoteOf(text, at, at + 11), body: "Why three?", head: SEEN }, DEVELOPER);
    let writes = 0; g.hub.onWrite = async () => { if (++writes === 3) g.hub[landed ? "cut" : "lost"] = true; };
    await w.r.act({ ...HOLD, event: "comment", summary: "" }, DEVELOPER); await w.pass(); g.hub.reply(); await w.pass();
    assert.equal((await w.held())!.state, landed ? "sent" : "returned"); assert.equal((await w.r.view(KEY)).comments.length, landed ? 0 : 1);
  }
});
test("GitHub takes it 10 seconds later: nothing is asked or said before 12, then it is there, once", async t => {
  assert.ok(LANDING_MS >= 12_000, "GitHub works on a request for up to 10 seconds");
  const g = github(); const w = worker(await tempDir(t, "held-"), g);
  g.hub.late = true; await w.r.act(HOLD, DEVELOPER); await w.pass(); const reads = g.hub.reads;
  assert.deepEqual([(await w.held())!.state, w.timers.pending], ["sending", [LANDING_MS]]);
  await assert.rejects(w.r.act(HOLD, DEVELOPER), /already on its way/); assert.equal(g.hub.reads, reads);
  g.hub.land(); await w.pass();
  assert.equal(g.hub.reviews.length, 1); assert.equal((await w.held())!.state, "sent");
  // GitHub's own time limit is no refusal either: its answer has no type.
  const g2 = github(); const w2 = worker(await tempDir(t, "held-"), g2);
  g2.hub.refuse = "Something went wrong while executing your query."; await w2.r.act(HOLD, DEVELOPER); await w2.pass();
  assert.deepEqual([(await w2.held())!.state, w2.timers.pending], ["sending", [LANDING_MS]]);
});
test("a second try looks in the read right before its write, and still knows what was there before the first", async t => {
  const dir = await tempDir(t, "held-"); const g = github(); g.hub.take({ id: "PRR_old", state: "COMMENTED", commit: "0ld", body: "Hm." });
  g.hub.late = true; await killedWhileSending(dir, g); g.hub.late = false;
  const next = await restarted(dir, g); const reads = g.hub.reads;
  // It lands just as the worker reads: the last read before a write has it, so nothing is written.
  g.hub.onRead = () => { g.hub.onRead = null; g.hub.land(); };
  await next.pass();
  assert.equal(g.hub.reads, reads + 1, "one read answers both"); assert.equal(g.hub.reviews.length, 2); assert.equal((await next.held())!.state, "sent");
  // Cut off twice: the second try keeps the first one's "before", so the first is found when it lands last.
  const dir2 = await tempDir(t, "held-"); const g2 = github(); g2.hub.take({ id: "PRR_old", state: "COMMENTED", commit: "0ld", body: "Hm." });
  g2.hub.late = true; await killedWhileSending(dir2, g2); const land = g2.hub.land;
  const second = await restarted(dir2, g2); g2.hub.late = false; g2.hub.lost = true; await second.pass();
  assert.equal((await second.onDisk()).before, "PRR_old"); land(); await second.pass();
  assert.equal(g2.hub.reviews.length, 2); assert.equal((await second.held())!.state, "sent");
  // GitHub away at that read: it stays on its way, and is asked again.
  const dir3 = await tempDir(t, "held-"); const g3 = github();
  await killedWhileSending(dir3, g3); const third = await restarted(dir3, g3); g3.hub.down = true; await third.pass();
  assert.deepEqual([(await third.held())!.state, third.timers.pending], ["sending", [ASK_AGAIN_MS[0]]]);
  g3.hub.down = false; await third.pass(); assert.equal(g3.hub.reviews.length, 1); assert.equal((await third.held())!.state, "sent");
});

test("stopped between the read and the write: still held, and the next worker sends it", async t => {
  const dir = await tempDir(t, "held-"); const g = github(); const w = worker(dir, g);
  await w.r.act(HOLD, DEVELOPER);
  g.hub.onRead = () => { g.hub.onRead = null; w.r.held.stop(); };
  await w.pass(); await w.r.close();
  assert.equal(g.hub.reviews.length, 0); assert.equal((await w.onDisk()).state, "held");
  const next = worker(dir, g, { after: 30_000 }); await next.r.held.start(); await next.pass();
  assert.equal(g.hub.reviews.length, 1);
});

test("comments on the description go with it, each once, after a failure too", async t => {
  const g = github({ files: 2 }); const w = worker(await tempDir(t, "held-"), g);
  const text = descriptionText(BODY); const at = text.indexOf("three times");
  await w.r.act({ key: KEY, op: "add", quote: quoteOf(text, at, at + 11), body: "Why three?", head: SEEN }, DEVELOPER);
  let writes = 0; g.hub.onWrite = async () => { if (++writes === 3) { g.hub.refuse = "Try again"; g.hub.why = "FORBIDDEN"; } };
  await w.r.act(HOLD, DEVELOPER); await w.pass();
  assert.equal((await w.held())!.state, "returned"); assert.equal((await w.r.view(KEY)).comments.length, 1); assert.equal(g.hub.threads.length, 1);
  g.hub.refuse = ""; g.hub.onWrite = null;
  await w.r.act(HOLD, DEVELOPER); await w.pass();
  assert.equal(g.hub.threads.length, 1, "its thread isn't added again"); assert.equal(g.hub.reviews.length, 1);
});

test("several PRs in a row: each waits its own 8 seconds, one is sent at a time", async t => {
  const g = github(); const w = worker(await tempDir(t, "held-"), g);
  let now = 0, most = 0; g.hub.onWrite = async () => { most = Math.max(most, ++now); await Promise.resolve(); now--; };
  for (const n of [1, 2, 3]) await w.r.act({ ...HOLD, key: `acme/app#${n}` }, DEVELOPER);
  await w.r.act({ key: "acme/app#2", op: "undo" }, DEVELOPER);
  assert.deepEqual(await w.r.held.pending(), ["acme/app#1", "acme/app#3"]);
  await w.pass(); await (w.r.held as unknown as { tail: Promise<void> }).tail;
  assert.equal(g.hub.reviews.length, 2); assert.equal(most, 1); assert.deepEqual(await w.r.held.pending(), []);
  assert.deepEqual((await w.r.held.list()).map(h => h.state), ["sent", "sent"]);
});

test("a review sent while another PR's comment is being written doesn't come back with it", async t => {
  const g = github(); const w = worker(await tempDir(t, "held-"), g);
  await w.r.act(HOLD, DEVELOPER);
  g.hub.onRead = async () => { g.hub.onRead = null; await w.pass(); };
  await w.r.act({ key: "acme/app#9", op: "add", quote: { exact: "three times", prefix: "", suffix: "" }, body: "Why three?" }, agentActor("agent-7", "Reviewer"));
  assert.equal(g.hub.reviews.length, 1);
  assert.equal((await w.r.view(KEY)).summary, ""); assert.equal((await w.r.view("acme/app#9")).comments.length, 1);
});

test("what can't be held says so at once, for people and agents, and an agent hears what became of one", async t => {
  const g = github(); const w = worker(await tempDir(t, "held-"), g);
  await assert.rejects(w.r.act({ ...HOLD, summary: "" }, DEVELOPER), /Write a comment or a summary/);
  await assert.rejects(w.r.act({ ...HOLD, head: undefined }, DEVELOPER), /commit you looked at/);
  await assert.rejects(w.r.act({ ...HOLD, key: "gitlab.example.com/acme/app!5" }, DEVELOPER), /Only a review on GitHub/);
  const agent = agentActor("agent-7", "Reviewer");
  assert.match((await w.r.plan({ ...HOLD, head: "0000000" }, agent)).refused!, /Commits were pushed/);
  const plan = await w.r.plan(HOLD, agent);
  assert.equal(plan.refused, null); assert.equal(plan.body, "Please cap the wait."); assert.equal(g.hub.reviews.length, 0);
  assert.equal((await w.r.plan({ key: KEY, op: "undo" }, agent)).refused, "No review is waiting to be sent on this PR.");
  await w.r.act(HOLD, agent);
  assert.deepEqual(reviewForAgent(await w.r.view(KEY)).held, { state: "held", event: "request_changes", undoLeftMs: UNDO_MS });
  const off = worker(await tempDir(t, "held-"), g, { blocked: true });
  await assert.rejects(off.r.act(HOLD, agent), /left to people/);
});

test("batch Approve skips a PR whose review waits or is going, until it settles", async t => {
  const dir = await tempDir(t, "held-"); const g = github(); const w = worker(dir, g);
  const node = (number: number) => ({ number, title: `Change ${number}`, url: `https://github.com/acme/app/pull/${number}`, state: "OPEN", isDraft: false,
    updatedAt: "2026-04-07T09:00:00Z", additions: 4, deletions: 1, changedFiles: 1, baseRefName: "main", headRefName: `b-${number}`, headRefOid: SEEN,
    author: { login: "nia-v", name: "Nia Vale" }, repository: { nameWithOwner: "acme/app", viewerPermission: "WRITE" }, reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED", mergeable: "MERGEABLE", isInMergeQueue: false, autoMergeRequest: null,
    commits: { nodes: [{ commit: { committedDate: "2026-04-07T07:00:00Z", statusCheckRollup: { contexts: { nodes: [] } } } }] },
    reviewRequests: { nodes: [{ requestedReviewer: { __typename: "User", login: "kai-dev", name: "Kai Doe" } }] }, latestReviews: { nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] }, labels: { nodes: [] } });
  const reply = { data: { viewer: { login: "kai-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 2, resetAt: "2026-04-07T11:00:00Z" }, open: { nodes: [node(512), node(513)] }, merged: { nodes: [] },
    requested: { nodes: [512, 513].map(number => ({ number, repository: { nameWithOwner: "acme/app" } })) } } };
  const box = trackPersistence(dir, new PrInbox({ dir, now: () => NOW, on: () => true, workspaceOf: async () => null, repoApi: checkedApi({ graphql: async () => ({ data: {} }) }),
    api: checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => reply }), act: async () => ({ state: "submitted", result: "ok" }),
    reviews: { counts: () => w.r.counts(), prune: k => w.r.prune(k), pending: () => w.r.held.pending() } } as PrInboxDeps));
  await box.read({ fresh: true, wait: true });
  const plan = async () => { const p = await box.plan("approve", [KEY, "acme/app#513"]); return { runs: p.runs.map(r => r.key), refused: p.refused }; };
  await w.r.act({ ...HOLD, event: "approve", summary: "" }, DEVELOPER);
  assert.deepEqual(await plan(), { runs: ["acme/app#513"], refused: [{ key: KEY, why: "your review is being sent" }] });
  await w.r.act({ key: KEY, op: "undo" }, DEVELOPER);
  assert.deepEqual((await plan()).runs, [KEY, "acme/app#513"]);
});

test("an Undo names its hold: it stops that one even before it arrives, and never another window's", async t => {
  const g = github(); const w = worker(await tempDir(t, "held-"), g); const undo = (hold: string) => w.r.act({ key: KEY, op: "undo", hold }, DEVELOPER);
  assert.equal((await undo("mine")).undone, true, "not here yet");
  await w.r.act({ key: KEY, op: "summary", summary: "Typed since", head: SEEN }, DEVELOPER);
  await w.r.act({ ...HOLD, hold: "mine" }, DEVELOPER);
  assert.equal(await w.held(), null); assert.equal((await w.r.view(KEY)).summary, "Typed since", "the stopped one's words replace nothing");
  await w.r.act({ ...HOLD, event: "approve", summary: "", hold: "first" }, DEVELOPER); await w.r.act({ ...HOLD, hold: "second" }, DEVELOPER);
  const out = await undo("first"); assert.equal(out.undone, true); assert.equal(out.review.held?.id, "second");
  await w.pass(); assert.deepEqual(g.hub.reviews.map(r => r.state), ["CHANGES_REQUESTED"]);
  assert.equal((await undo("second")).undone, false, "it went");
  await w.r.act({ ...HOLD, summary: "Once more.", hold: "third" }, DEVELOPER); assert.equal((await undo("second")).undone, false, "it went, whatever waits now"); assert.equal((await w.held())?.id, "third");
  assert.equal((await undo("third")).undone, true); assert.equal((await undo("third")).undone, true, "asked again: the same answer"); assert.equal(g.hub.reviews.length, 1);
});
test("an Undo that names its hold and comes while it is sent: too late, no error", async t => {
  const g = github(); const w = worker(await tempDir(t, "held-"), g); let out: unknown;
  await w.r.act({ ...HOLD, hold: "mine" }, DEVELOPER);
  g.hub.onWrite = async () => { out = await w.r.act({ key: KEY, op: "undo", hold: "mine" }, DEVELOPER); }; await w.pass();
  assert.equal((out as { undone: boolean }).undone, false); assert.equal(g.hub.reviews.length, 1);
});
test("the same approval of the same commit goes once; new words, a new commit or a dismissed one go again", async t => {
  const g = github(); const w = worker(await tempDir(t, "held-"), g); const a: ReviewAct = { key: KEY, op: "hold", event: "approve", summary: "", head: SEEN };
  await w.r.act(a, DEVELOPER); await w.pass();
  await assert.rejects(w.r.act(a, DEVELOPER), /already approved this commit/); assert.match((await w.r.plan(a, agentActor("agent-7", "Reviewer"))).refused!, /already approved/);
  await w.r.act({ ...a, summary: "And thanks." }, DEVELOPER); await w.pass(); assert.equal(g.hub.reviews.length, 2);
  g.hub.head = "b2c3d4e5"; await w.r.act({ ...a, head: "b2c3d4e5" }, DEVELOPER); await w.pass(); assert.equal(g.hub.reviews.length, 3);
  (w.r as unknown as { d: { approved: () => boolean } }).d.approved = () => false;
  await w.r.act({ ...a, head: "b2c3d4e5" }, DEVELOPER); await w.pass(); assert.equal(g.hub.reviews.length, 4);
});
test("what waits on GitHub isn't known until the PR was read there", async t => {
  const g = github(); const w = worker(await tempDir(t, "held-"), g); const d = (w.r as unknown as { d: { kept?: unknown } }).d;
  assert.equal((await w.r.view(KEY)).unread, true);
  d.kept = () => ({ body: BODY, pending: { id: "P", body: "", comments: 2 } });
  const v = await w.r.view(KEY); assert.deepEqual([v.unread, v.onGithub], [undefined, 2]);
});

test("a hold undone while it is still looked at leaves what was written since", async t => {
  const g = github(); const w = worker(await tempDir(t, "held-"), g), held = w.r.held as unknown as { get: (k: string) => Promise<unknown> }, get = held.get.bind(held); let go!: () => void, looked = 0;
  held.get = async k => { held.get = get; await new Promise<void>(r => { go = r; looked++; }); return get(k); };
  const hold = w.r.act({ ...HOLD, hold: "h1" }, DEVELOPER); await until(() => looked === 1, "the first hold looking at what is held");
  assert.equal((await w.r.act({ key: KEY, op: "undo", hold: "h1" }, DEVELOPER)).undone, true); const said = w.r.act({ key: KEY, op: "summary", summary: "Newer words." }, DEVELOPER);
  go(); await hold; await said; assert.equal((await w.r.view(KEY)).summary, "Newer words."); assert.equal(await w.held(), null);
  // Not undone: what comes meanwhile waits its turn, and is told that the review is about to go.
  held.get = async k => { held.get = get; await new Promise<void>(r => { go = r; looked++; }); return get(k); };
  const next = w.r.act({ ...HOLD, hold: "h2" }, DEVELOPER); await until(() => looked === 2, "the second hold looking at what is held"); const add = assert.rejects(w.r.act({ key: KEY, op: "add", quote: { exact: "wait", prefix: "", suffix: "" }, body: "How long?" }, DEVELOPER), /about to be sent/);
  go(); await next; await add; assert.equal((await w.r.view(KEY)).summary, "Please cap the wait.");
});
test("a later worker still knows which holds went and which were taken back", async t => {
  const dir = await tempDir(t, "held-"), g = github(), first = worker(dir, g);
  await first.r.act({ ...HOLD, hold: "h1" }, DEVELOPER); await first.pass(); await first.r.act({ ...HOLD, hold: "h2", summary: "And this." }, DEVELOPER);
  assert.equal((await first.r.act({ key: KEY, op: "undo", hold: "h3" }, DEVELOPER)).undone, true); await first.r.close();
  const next = worker(dir, g, { after: 1_500 }); assert.equal((await next.r.act({ key: KEY, op: "undo", hold: "h1" }, DEVELOPER)).undone, false, "it went, though h2 stands in its place");
  await next.r.act({ key: KEY, op: "undo", hold: "h2" }, DEVELOPER); await next.r.act({ ...HOLD, hold: "h3" }, DEVELOPER); assert.equal(await next.held(), null, "taken back before it came: it never waits"); assert.equal(g.hub.reviews.length, 1); assert.deepEqual(await next.r.held.pending(), []);
  await next.r.close(); await writeFile(join(dir, "pr-review-held.json"), JSON.stringify({ [KEY]: { ...JSON.parse(await readFile(join(dir, "pr-review-held.json"), "utf8"))[KEY], id: "h9", key: KEY, event: "comment", summary: "x", head: SEEN, at: NOW, sendAt: NOW, state: "sent", by: "you" } }));
  assert.equal((await worker(dir, g, { after: 3_000 }).r.act({ key: KEY, op: "undo", hold: "h9" }, DEVELOPER)).undone, false, "a file without them loads as before");
});
