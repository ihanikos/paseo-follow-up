// Invariant 1122 (`a-description-comment-is-a-resolvable-thread`): every comment on a PR's description or one of its
// images is sent as its own file-level review thread, so the author can resolve it and "require conversation
// resolution" counts it. Invented data only (acme/app #4417, a rate-limit PR by alice).
import { test } from "node:test";
import assert from "node:assert/strict";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { PrReviews } from "../server/pr-review";
import { DEVELOPER, agentActor } from "../shared/actor";
import {
  DESCRIPTION_MARKER, blockOfThread, composeKey, restoreAct, descriptionBlocks, descriptionText, descriptionThread, imageFile, quoteOf, threadBody, threadFile,
} from "../shared/pr-review";

const NOW = Date.parse("2026-05-04T09:00:00Z");
const KEY = "acme/app#4417";
const SHOT = "https://github.com/user-attachments/assets/7d6c5b4a-1111-4222-8333-abcdefabcdef";
const BODY = [
  "Caps each client at 40 requests a second.",
  "",
  `<img width="600" alt="Limiter dashboard" src="${SHOT}" />`,
  "",
  "![New banner](docs/banner.png)",
  "",
  "Returns a rate-limit error with a Retry-After header.",
].join("\n");
const FILES = [
  { path: "README.md", changeType: "DELETED" },
  { path: "docs/banner.png", changeType: "ADDED" },
  { path: "src/limiter.ts", changeType: "MODIFIED" },
];

type Call = { query: string; variables: Record<string, string> };
function fake(o: { calls: Call[]; files?: typeof FILES; pending?: { id: string; body: string; comments: number } | null; failThreadOnce?: number }) {
  let threads = 0; let failed = false;
  return checkedApi({ graphql: async (_repo: string, query: string, variables: Record<string, string>) => {
    o.calls.push({ query, variables });
    if (query.includes("addPullRequestReviewThread(")) {
      threads++;
      if (o.failThreadOnce === threads && !failed) { failed = true; return { errors: [{ message: "Something went wrong" }] }; }
      return { data: { addPullRequestReviewThread: { thread: { id: `PRRT_${threads}` } } } };
    }
    if (query.includes("addPullRequestReview(")) {
      if (!/event:/.test(query)) { o.pending = { id: "PRR_new", body: "", comments: 0 }; return { data: { addPullRequestReview: { pullRequestReview: { id: "PRR_new" } } } }; }
      return { data: { addPullRequestReview: { pullRequestReview: { id: "PRR_1", url: "https://github.com/acme/app/pull/4417#pullrequestreview-1", state: "COMMENTED" } } } };
    }
    if (query.includes("submitPullRequestReview(")) return { data: { submitPullRequestReview: { pullRequestReview: { id: variables.review, url: "https://github.com/acme/app/pull/4417#pullrequestreview-2", state: "APPROVED" } } } };
    return { data: { repository: { pullRequest: {
      id: "PR_4417", state: "OPEN", headRefOid: "c0ffee1", viewerDidAuthor: false, body: BODY,
      reviews: { nodes: o.pending ? [{ id: o.pending.id, body: o.pending.body, viewerDidAuthor: true, comments: { totalCount: o.pending.comments } }] : [] },
      files: { nodes: o.files ?? FILES },
    } } } };
  } });
}
const reviews = async (t: Parameters<typeof tempDir>[0], o: Parameters<typeof fake>[0]) => {
  const dir = await tempDir(t, "pr-review-threads-");
  // The pane's kept read of the description, so a view orders comments by their place in it.
  return trackPersistence(dir, new PrReviews({ dir, now: () => NOW, graphql: fake(o).graphql, kept: () => ({ body: BODY, pending: null }) }));
};
const q = (exact: string) => { const text = descriptionText(BODY); const at = text.indexOf(exact); return quoteOf(text, at, at + exact.length); };
const writes = (calls: Call[]) => calls.filter(c => /mutation/.test(c.query));

test("a-description-comment-is-a-resolvable-thread: a pending review, one FILE thread per comment, then submit with the verdict", async t => {
  const calls: Call[] = [];
  const r = await reviews(t, { calls });
  await r.act({ key: KEY, op: "add", quote: q("Returns a rate-limit error with a Retry-After header."), body: "Which header casing?" }, DEVELOPER);
  await r.act({ key: KEY, op: "add", quote: q("40 requests a second"), body: "Per client or per token?" }, DEVELOPER);
  const out = await r.act({ key: KEY, op: "submit", event: "approve", summary: "Looks right." }, DEVELOPER);
  const w = writes(calls);
  assert.equal(w.length, 4, "start, two threads, submit");
  assert.match(w[0]!.query, /addPullRequestReview\(input: \{ pullRequestId: \$pr, commitOID: "c0ffee1" \}\)/, "pending: no verdict, pinned to the head");
  for (const th of w.slice(1, 3)) {
    assert.match(th.query, /addPullRequestReviewThread\(input: \{ pullRequestReviewId: \$review, path: \$path, body: \$body, subjectType: FILE \}\)/);
    assert.doesNotMatch(th.query, /line:/, "never a made-up line");
    assert.equal(th.variables.review, "PRR_new");
    assert.equal(th.variables.path, "docs/banner.png", "the first changed file that still exists (README.md was removed)");
    assert.ok(th.variables.body!.endsWith(DESCRIPTION_MARKER));
    assert.match(th.variables.body!, /^\*\*On the PR description, not on this file\.\*\* GitHub has no resolvable general comments/);
    assert.match(th.variables.body!, /\*\*From the description:\*\*\n> /);
  }
  assert.match(w[1]!.variables.body!, /> 40 requests a second\n\nPer client or per token\?/, "description order: the first paragraph's comment first");
  assert.match(w[2]!.variables.body!, /> Returns a rate-limit error with a Retry-After header\.\n\nWhich header casing\?/);
  assert.match(w[3]!.query, /submitPullRequestReview\(input: \{ pullRequestReviewId: \$review, body: \$body, event: APPROVE \}\)/);
  assert.equal(w[3]!.variables.review, "PRR_new");
  assert.equal(w[3]!.variables.body, "Looks right.", "the review body is the summary alone: the comments are threads");
  assert.equal(out.sent!.comments, 2);
  assert.equal((await r.view(KEY)).comments.length, 0, "sent: cleared");
});

test("an image comment sits on the image's own file when the diff has it, else on the first file", async t => {
  const calls: Call[] = [];
  const r = await reviews(t, { calls });
  await r.act({ key: KEY, op: "add", image: 2, box: { x: 0.1, y: 0.1, w: 0.3, h: 0.2 }, body: "Logo is clipped." }, DEVELOPER);
  await r.act({ key: KEY, op: "add", image: 1, body: "Axis labels missing." }, DEVELOPER);
  await r.act({ key: KEY, op: "submit", event: "comment" }, DEVELOPER);
  const th = writes(calls).filter(c => c.query.includes("addPullRequestReviewThread"));
  assert.equal(th.length, 2);
  const own = th.find(x => x.variables.body!.includes("Logo is clipped."))!;
  const other = th.find(x => x.variables.body!.includes("Axis labels missing."))!;
  assert.equal(own.variables.path, "docs/banner.png");
  assert.match(own.variables.body!, /^\*\*On this image, as the PR description shows it\.\*\*/);
  assert.match(own.variables.body!, /follow-up:box v1 image=2 x=0.1/);
  assert.equal(other.variables.path, "docs/banner.png", "a user-attachments image isn't a file: the first changed file");
  assert.match(other.variables.body!, /^\*\*On an image in the PR description, not on this file\.\*\*/);
  assert.equal(imageFile("https://github.com/acme/app/blob/feat/x/docs/banner.png?raw=true", [{ path: "banner.png" }, { path: "docs/banner.png" }]), "docs/banner.png", "the longest path wins");
  assert.equal(imageFile("./docs/banner.png", [{ path: "docs/banner.png" }]), "docs/banner.png");
  assert.equal(imageFile(SHOT, [{ path: "docs/banner.png" }]), null);
  assert.deepEqual(threadFile({}, [{ path: "gone.ts", change: "removed" }]), { path: "gone.ts", own: false }, "only removed files: the first one");
  assert.equal(threadFile({}, []), null);
});

test("a pending review started on github.com: the threads join it, its words follow the summary", async t => {
  const calls: Call[] = [];
  const r = await reviews(t, { calls, pending: { id: "PRR_mine", body: "From the diff view.", comments: 2 } });
  await r.act({ key: KEY, op: "add", quote: q("Retry-After"), body: "Seconds or a date?" }, DEVELOPER);
  const out = await r.act({ key: KEY, op: "submit", event: "comment", summary: "Two notes." }, DEVELOPER);
  const w = writes(calls);
  assert.deepEqual(w.map(c => /addPullRequestReviewThread/.test(c.query) ? "thread" : /submitPullRequestReview/.test(c.query) ? "submit" : "other"), ["thread", "submit"]);
  assert.equal(w[0]!.variables.review, "PRR_mine");
  assert.equal(w[1]!.variables.body, "Two notes.\n\n---\n\nFrom the diff view.");
  assert.equal(out.sent!.comments, 3);
});

test("a PR with no changed files falls back to quotes in the review body", async t => {
  const calls: Call[] = [];
  const r = await reviews(t, { calls, files: [] });
  await r.act({ key: KEY, op: "add", quote: q("Retry-After"), body: "Seconds or a date?" }, DEVELOPER);
  const plan = await r.plan({ key: KEY, op: "submit", event: "comment" }, DEVELOPER);
  assert.equal(plan.threads, undefined);
  assert.equal(plan.body, "> Retry-After\n\nSeconds or a date?");
  await r.act({ key: KEY, op: "submit", event: "comment" }, DEVELOPER);
  const w = writes(calls);
  assert.equal(w.length, 1);
  assert.match(w[0]!.query, /addPullRequestReview\(.*event: COMMENT/);
  assert.equal(w[0]!.variables.body, "> Retry-After\n\nSeconds or a date?");
});

test("a Submit that fails between threads keeps everything, and Submit again never adds a thread twice", async t => {
  const calls: Call[] = [];
  const r = await reviews(t, { calls, failThreadOnce: 2 });
  await r.act({ key: KEY, op: "add", quote: q("40 requests a second"), body: "First." }, DEVELOPER);
  await r.act({ key: KEY, op: "add", quote: q("Retry-After"), body: "Second." }, DEVELOPER);
  await assert.rejects(r.act({ key: KEY, op: "submit", event: "comment" }, DEVELOPER), /didn't take the comment on docs\/banner\.png: Something went wrong\. Nothing is lost/);
  const kept = await r.view(KEY);
  assert.equal(kept.comments.length, 2, "nothing lost");
  assert.equal(kept.comments.filter(c => c.sent === "PRR_new").length, 1, "the first thread is marked as added");
  calls.length = 0;
  const plan = await r.plan({ key: KEY, op: "submit", event: "comment" }, DEVELOPER);
  assert.equal(plan.threads!.length, 1, "the plan sends only what isn't there yet");
  assert.equal(plan.onGithub, 0, "our own thread isn't counted as one started on GitHub");
  const out = await r.act({ key: KEY, op: "submit", event: "comment" }, DEVELOPER);
  const th = writes(calls).filter(c => c.query.includes("addPullRequestReviewThread"));
  assert.equal(th.length, 1);
  assert.match(th[0]!.variables.body!, /Second\./);
  assert.ok(!writes(calls).some(c => /addPullRequestReview\(/.test(c.query)), "the pending review is reused, not started again");
  assert.equal(out.sent!.comments, 2);
});

test("pr_review's plan lists each thread's file and exact body; an agent's plan writes nothing", async t => {
  const calls: Call[] = [];
  const r = await reviews(t, { calls });
  const agent = agentActor("agent-3", "Reviewer");
  await r.act({ key: KEY, op: "add", quote: { exact: "Returns a rate-limit error with a Retry-After header.", prefix: "", suffix: "" }, body: "Why this error?" }, agent);
  calls.length = 0;
  const plan = await r.plan({ key: KEY, op: "submit", event: "request_changes", summary: "One question." }, agent);
  assert.equal(plan.body, "One question.");
  assert.equal(plan.threads!.length, 1);
  assert.equal(plan.threads![0]!.path, "docs/banner.png");
  assert.match(plan.threads![0]!.body, /> Returns a rate-limit error with a Retry-After header\.\n\nWhy this error\?\n<!-- follow-up:description v1 -->$/);
  assert.ok(writes(calls).length === 0, "a plan writes nothing");
});

test("a sent thread reads back to its place in the description: the quote's paragraph, the image's block", () => {
  const blocks = descriptionBlocks(BODY);
  const quoted = descriptionThread(threadBody({ quote: q("Retry-After"), body: "Seconds or a date?" }, { own: false }));
  assert.deepEqual(quoted, { quote: "Retry-After", words: "Seconds or a date?" });
  assert.equal(blockOfThread(blocks, quoted!), 3);
  const box = { x: 0.5, y: 0.5, w: 0.25, h: 0.25 };
  const img = descriptionThread(threadBody({ image: { index: 1, alt: "Limiter dashboard", src: SHOT, box }, body: "Axis labels missing." }, { own: false }));
  assert.deepEqual([img!.image!.index, img!.image!.src, img!.image!.alt, img!.image!.box, img!.words], [1, SHOT, "Limiter dashboard", box, "Axis labels missing."]);
  assert.equal(blockOfThread(blocks, img!), 1);
  const multi = descriptionThread(threadBody({ quote: { exact: "line one\nline two", prefix: "", suffix: "" }, body: "x" }, { own: false }));
  assert.equal(multi!.quote, "line one\nline two");
  assert.equal(blockOfThread(blocks, multi!), -1, "text no longer there: the end of the description");
  assert.equal(descriptionThread("Nit: rename this."), null, "anyone else's thread stays under its file");
});

test("Undo after a delete puts the comment back as it was: its quote and context, its image and box, its words, its place", async t => {
  const calls: Call[] = [];
  const r = await reviews(t, { calls });
  await r.act({ key: KEY, op: "add", quote: q("40 requests a second"), body: "Per client or per token?" }, DEVELOPER);
  await r.act({ key: KEY, op: "add", image: 1, box: { x: 0.2, y: 0.3, w: 0.25, h: 0.2 }, body: "Axis labels missing." }, DEVELOPER);
  await r.act({ key: KEY, op: "add", quote: q("Retry-After"), body: "Seconds or a date?" }, DEVELOPER);
  const shape = (v: Awaited<ReturnType<typeof r.view>>) => v.comments.map(c => ({ quote: c.quote, image: c.image, body: c.body }));
  const before = await r.view(KEY);
  for (const victim of [before.comments[1]!, before.comments[0]!]) {
    await r.act({ key: KEY, op: "remove", id: victim.id }, DEVELOPER);
    await r.act({ key: KEY, ...restoreAct(victim) }, DEVELOPER);
    assert.deepEqual(shape(await r.view(KEY)), shape(before), "restored in place, the same quote, box and words");
  }
  assert.ok(writes(calls).length === 0, "nothing reaches GitHub");
});

test("the composer keeps its words per quote: Esc keeps a draft, the same quote brings it back, another quote starts empty", () => {
  const a = q("40 requests a second"); const b = q("Retry-After");
  assert.equal(composeKey(KEY, a), composeKey(KEY, { ...a }), "the same quote, the same draft");
  assert.equal(composeKey(KEY, a), composeKey(KEY, { ...a, exact: ` ${a.exact}\n` }), "whitespace from the selection doesn't matter");
  assert.notEqual(composeKey(KEY, a), composeKey(KEY, b));
  assert.notEqual(composeKey(KEY, a), composeKey("acme/app#4418", a), "per PR");
});
