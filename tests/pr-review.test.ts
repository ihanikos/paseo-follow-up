import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { PrReviews, type PrReviewsDeps } from "../server/pr-review";
import { DEVELOPER, agentActor } from "../shared/actor";
import {
  areaWords, blockOfQuote, boxMarker, boxWhere, commentWhere, descriptionBlocks, descriptionImages, descriptionText, fitBox, imageSection, locateQuote, parseBoxMarker, quoteOf, reviewBody, reviewForAgent,
  drawnWords, reviewRefusal, reviewSections, reviewView, sentWords, submitLabel, unsentWhy,
} from "../shared/pr-review";
import { batchPlan, buildInbox, conversationCount, type InboxPr } from "../shared/pr-inbox";
import { KEY_BOX, boxAt, boxFromDrag, composerSpot, coverRect, nudgeBox } from "../shared/image-fit";
import { boxKey, prsKeysSheet } from "../shared/prs-keys";
import { detailQuery, reviewsOf } from "../server/pr-inbox";

// Invented data only (example/app #2210, a webhook retry PR): invariants 384 and 385.
const NOW = Date.parse("2026-03-10T12:00:00Z");
const KEY = "example/app#2210";
const BODY = [
  "Retries a failed webhook delivery.",
  "",
  "## Schedule",
  "",
  "- 1 min, 5 min, then every 30 min for a day",
  "- Gives up after **48** tries",
  "",
  "Logs each try in the delivery log.",
].join("\n");

type Call = { query: string; variables: Record<string, string> };
function fake(o: { calls: Call[]; head?: string; mine?: boolean; state?: string; pending?: { id: string; body: string; comments: number } | null; fail?: string; body?: string }) {
  return checkedApi({ graphql: async (_repo: string, query: string, variables: Record<string, string>) => {
    o.calls.push({ query, variables });
    if (query.includes("addPullRequestReview(")) return o.fail ? { errors: [{ message: o.fail }] } : { data: { addPullRequestReview: { pullRequestReview: { id: "PRR_1", url: "https://github.com/example/app/pull/2210#pullrequestreview-1", state: /event: (\w+)/.exec(query)?.[1] } } } };
    if (query.includes("submitPullRequestReview(")) return { data: { submitPullRequestReview: { pullRequestReview: { id: o.pending!.id, url: "https://github.com/example/app/pull/2210#pullrequestreview-2", state: /event: (\w+)/.exec(query)?.[1] } } } };
    return { data: { repository: { pullRequest: {
      id: "PR_kw2210", state: o.state ?? "OPEN", headRefOid: o.head ?? "abc1234", viewerDidAuthor: o.mine ?? false, body: o.body ?? BODY,
      reviews: { nodes: o.pending ? [{ id: o.pending.id, body: o.pending.body, viewerDidAuthor: true, comments: { totalCount: o.pending.comments } }] : [] },
    } } } };
  } });
}
function reviews(dir: string, o: Parameters<typeof fake>[0] & Partial<PrReviewsDeps>) {
  const api = fake(o);
  return trackPersistence(dir, new PrReviews({ dir, now: () => NOW, graphql: api.graphql, ...Object.fromEntries(Object.entries(o).filter(([k]) => ["reviewComments", "kept", "sent"].includes(k))) }));
}
const q = (exact: string) => { const text = descriptionText(BODY); const at = text.indexOf(exact); return quoteOf(text, at, at + exact.length); };

test("review-body-quotes-each-comment: the summary, then each quote and its words in description order, rules between", () => {
  const late = { quote: q("Logs each try in the delivery log."), body: "Which log?", at: NOW - 1000 };
  const early = { quote: q("1 min, 5 min, then every 30 min for a day"), body: "A day feels long for payment hooks. Can we stop after 6 hours?", at: NOW };
  const gone = { quote: { exact: "Retries forever", prefix: "", suffix: "" }, body: "Old note.", at: NOW - 5000 };
  assert.equal(reviewBody("Looks good overall.", [late, gone, early], BODY), [
    "Looks good overall.",
    "> 1 min, 5 min, then every 30 min for a day\n\nA day feels long for payment hooks. Can we stop after 6 hours?",
    "> Logs each try in the delivery log.\n\nWhich log?",
    "> Retries forever\n\nOld note.",
  ].join("\n\n---\n\n"));
  assert.equal(reviewBody("", [{ quote: { exact: "line one\nline two", prefix: "", suffix: "" }, body: "x", at: 1 }], BODY), "> line one\n> line two\n\nx", "every line of a quote is quoted");
  assert.equal(reviewBody("Top.", [], BODY, "Started on GitHub."), "Top.\n\n---\n\nStarted on GitHub.", "a pending review's own words are kept");
});

test("a quote finds its place again: a text-quote selector, blocks for the pane", () => {
  const text = descriptionText(BODY);
  const sel = q("every 30 min");
  assert.ok(sel.prefix.endsWith("5 min, then"));
  assert.ok(sel.suffix.startsWith("for a day"));
  assert.ok(locateQuote(text, sel) > 0);
  assert.equal(locateQuote(text, { exact: "every 45 min" }), -1);
  // Two matches: the context picks the second "min".
  const twice = quoteOf(text, text.indexOf("min", text.indexOf("5 min")), text.indexOf("min", text.indexOf("5 min")) + 3);
  assert.equal(locateQuote(text, twice), text.replace(/\s+/g, " ").indexOf("min", text.replace(/\s+/g, " ").indexOf("5 min")));
  const blocks = descriptionBlocks(BODY);
  assert.deepEqual(blocks.map(b => b.plain.split("\n")[0]), ["Retries a failed webhook delivery.", "Schedule", "• 1 min, 5 min, then every 30 min for a day", "Logs each try in the delivery log."]);
  assert.equal(blockOfQuote(blocks, sel), 2);
  assert.equal(blockOfQuote(blocks, q("Logs each try")), 3);
  assert.equal(blockOfQuote(blocks, { exact: "nowhere here", prefix: "", suffix: "" }), -1);
  assert.equal(descriptionBlocks("```\na\n\nb\n```\n\nafter").length, 2, "a blank line inside a fence doesn't split it");
});

test("pending-comments-live-on-the-host: added, edited and removed comments survive a reload and touch no GitHub", async t => {
  const dir = await tempDir(t, "pr-review-");
  const calls: Call[] = [];
  const r = reviews(dir, { calls });
  const added = await r.act({ key: KEY, op: "add", quote: q("every 30 min for a day"), body: "Too long?", head: "abc1234" }, DEVELOPER);
  assert.equal(added.review.comments.length, 1);
  const id = added.review.comments[0]!.id;
  await r.act({ key: KEY, op: "edit", id, body: "A day feels long." }, DEVELOPER);
  await r.act({ key: KEY, op: "add", quote: q("Logs each try"), body: "Which log?" }, DEVELOPER);
  await r.act({ key: KEY, op: "summary", summary: "Nice." }, DEVELOPER);
  assert.equal(calls.length, 0, "nothing reaches GitHub until Submit");
  await r.flush();
  const saved = JSON.parse(await readFile(join(dir, "pr-review-drafts.json"), "utf8"));
  assert.equal(saved[KEY].comments.length, 2);
  const again = reviews(dir, { calls });
  const v = await again.view(KEY, BODY);
  assert.deepEqual(v.comments.map(c => c.body), ["A day feels long.", "Which log?"]);
  assert.equal(v.summary, "Nice.");
  assert.equal(v.head, "abc1234", "pinned to the head the developer saw");
  assert.deepEqual(await again.counts(), { [KEY]: 2 });
  await again.act({ key: KEY, op: "remove", id }, DEVELOPER);
  assert.deepEqual(await again.counts(), { [KEY]: 1 });
  await assert.rejects(again.act({ key: KEY, op: "edit", id, body: "x" }, DEVELOPER), /isn't in this review/);
  await again.prune([KEY]);
  assert.deepEqual(await again.counts(), {}, "a closed PR's review goes");
});

test("a quote no longer in the description says so and still sends", () => {
  const v = reviewView(KEY, { summary: "", head: "", at: NOW, comments: [{ id: "a", quote: { exact: "Retries forever", prefix: "", suffix: "" }, body: "x", at: NOW, by: "developer" }] }, BODY);
  assert.equal(v.comments[0]!.found, false);
  assert.match(reviewBody("", v.comments, BODY), /> Retries forever/);
});

test("Submit sends exactly the comments the developer was shown", async t => {
  const dir = await tempDir(t, "pr-review-");
  const calls: Call[] = []; const r = reviews(dir, { calls });
  const { review } = await r.act({ key: KEY, op: "add", quote: q("every 30 min for a day"), body: "Stop after 6 hours?", head: "abc1234" }, DEVELOPER);
  const shown = [review.comments[0]!.id];
  await assert.rejects(r.act({ key: KEY, op: "submit", event: "approve", shown: [...shown, "elsewhere"] }, DEVELOPER), /changed since you looked, so nothing was sent/);
  assert.equal(calls.filter(c => /mutation/.test(c.query)).length, 0); assert.deepEqual(await r.counts(), { [KEY]: 1 });
  // One written elsewhere since (a second window, an agent) waits until the page shows it.
  const more = (await r.act({ key: KEY, op: "add", quote: q("every 30 min for a day"), body: "Or 12?", head: "abc1234" }, DEVELOPER)).review.comments.map(c => c.id);
  await assert.rejects(r.act({ key: KEY, op: "submit", event: "approve", shown }, DEVELOPER), /added to this review since you looked/);
  assert.equal(calls.filter(c => /mutation/.test(c.query)).length, 0); assert.deepEqual(await r.counts(), { [KEY]: 2 });
  assert.equal((await r.act({ key: KEY, op: "submit", event: "approve", shown: more }, DEVELOPER)).sent?.comments, 2);
});

test("one-review-one-notification: Submit sends one review, pinned to the head seen, and clears the comments", async t => {
  const dir = await tempDir(t, "pr-review-");
  const calls: Call[] = []; const sent: string[] = [];
  const r = reviews(dir, { calls, sent: (k, e) => sent.push(`${k} ${e}`) });
  await r.act({ key: KEY, op: "add", quote: q("every 30 min for a day"), body: "Stop after 6 hours?", head: "abc1234" }, DEVELOPER);
  await r.act({ key: KEY, op: "add", quote: q("Logs each try"), body: "Which log?", head: "abc1234" }, DEVELOPER);
  const out = await r.act({ key: KEY, op: "submit", event: "approve", summary: "Ship it." }, DEVELOPER);
  const writes = calls.filter(c => /mutation/.test(c.query));
  assert.equal(writes.length, 1, "one write: one review, one notification");
  assert.match(writes[0]!.query, /addPullRequestReview/);
  assert.deepEqual({ ...writes[0]!.variables, body: undefined }, { pr: "PR_kw2210", body: undefined });
  assert.match(writes[0]!.query, /commitOID: "abc1234", body: \$body, event: APPROVE \}/, "pinned to the head read, the verdict in the text");
  assert.equal(writes[0]!.variables.body, "Ship it.\n\n---\n\n> every 30 min for a day\n\nStop after 6 hours?\n\n---\n\n> Logs each try\n\nWhich log?");
  assert.deepEqual(out.sent, { event: "approve", comments: 2, url: "https://github.com/example/app/pull/2210#pullrequestreview-1" });
  assert.equal(out.review.comments.length, 0);
  assert.deepEqual(await r.counts(), {});
  assert.deepEqual(sent, [`${KEY} approve`]);
  assert.equal(sentWords(KEY, "approve", 2), "Approved #2210 with 2 comments");
  assert.equal(sentWords(KEY, "request_changes", 1), "Asked for changes on #2210 with 1 comment");
});

test("a push since refuses Approve and Request changes, keeps every comment; Comment still sends", async t => {
  const dir = await tempDir(t, "pr-review-");
  const calls: Call[] = [];
  const r = reviews(dir, { calls, head: "def5678" });
  await r.act({ key: KEY, op: "add", quote: q("Logs each try"), body: "Which log?", head: "abc1234" }, DEVELOPER);
  await assert.rejects(r.act({ key: KEY, op: "submit", event: "approve" }, DEVELOPER), /Commits were pushed since you looked/);
  await assert.rejects(r.act({ key: KEY, op: "submit", event: "request_changes" }, DEVELOPER), /Commits were pushed since/);
  assert.deepEqual(await r.counts(), { [KEY]: 1 }, "kept");
  assert.ok(calls.every(c => !/mutation/.test(c.query)));
  await r.act({ key: KEY, op: "submit", event: "comment" }, DEVELOPER);
  assert.match(calls.filter(c => /mutation/.test(c.query))[0]!.query, /event: COMMENT \}/);
});

test("your own PR: Comment only, in GitHub's words; a failure keeps everything and quotes GitHub", async t => {
  const dir = await tempDir(t, "pr-review-");
  const calls: Call[] = [];
  const r = reviews(dir, { calls, mine: true, fail: "Something went wrong while executing your query." });
  await r.act({ key: KEY, op: "add", quote: q("Logs each try"), body: "Note to self." }, DEVELOPER);
  await assert.rejects(r.act({ key: KEY, op: "submit", event: "approve" }, DEVELOPER), /You can't approve your own pull request/);
  await assert.rejects(r.act({ key: KEY, op: "submit", event: "comment" }, DEVELOPER), /GitHub didn't take the review: Something went wrong/);
  assert.deepEqual(await r.counts(), { [KEY]: 1 });
  assert.equal(reviewRefusal({ key: KEY, event: "comment", mine: false, open: true, pinned: "a", head: "a", comments: 0, onGithub: 0, summary: " " }), "Write a comment or a summary first.");
  // GitLab reviews are built (invariant 410, tests/pr-review-gitlab.test.ts): the same rules, GitLab's words.
  assert.equal(reviewRefusal({ key: "gitlab.example.com/acme/app#4", event: "comment", mine: false, open: true, pinned: "", head: "", comments: 1, onGithub: 0, summary: "" }), null);
  assert.equal(reviewRefusal({ key: "gitlab.example.com/acme/app#4", event: "comment", mine: false, open: false, pinned: "", head: "", comments: 1, onGithub: 0, summary: "" }), "This merge request isn't open any more.");
});

test("a review started on github.com goes along: submitPullRequestReview on it, with its words", async t => {
  const dir = await tempDir(t, "pr-review-");
  const calls: Call[] = [];
  const r = reviews(dir, { calls, pending: { id: "PRR_pending", body: "From the diff view.", comments: 3 } });
  await r.act({ key: KEY, op: "add", quote: q("Logs each try"), body: "Which log?" }, DEVELOPER);
  const plan = await r.plan({ key: KEY, op: "submit", event: "comment" }, DEVELOPER);
  assert.equal(plan.onGithub, 3);
  const out = await r.act({ key: KEY, op: "submit", event: "comment" }, DEVELOPER);
  const w = calls.filter(c => /mutation/.test(c.query));
  assert.equal(w.length, 1);
  assert.match(w[0]!.query, /submitPullRequestReview/);
  assert.equal(w[0]!.variables.review, "PRR_pending");
  assert.equal(w[0]!.variables.body, "From the diff view.\n\n---\n\n> Logs each try\n\nWhich log?");
  assert.equal(out.sent!.comments, 4);
});

test("pr_review: the plan shows the exact body and writes nothing; an agent quotes the description as written and follows Review comments", async t => {
  const dir = await tempDir(t, "pr-review-");
  const calls: Call[] = [];
  const agent = agentActor("agent-7", "Reviewer");
  const r = reviews(dir, { calls });
  const bad = await r.plan({ key: KEY, op: "add", quote: { exact: "Retries forever", prefix: "", suffix: "" }, body: "x" }, agent);
  assert.match(bad.refused ?? "", /isn't in the description/);
  await assert.rejects(r.act({ key: KEY, op: "add", quote: { exact: "Retries forever", prefix: "", suffix: "" }, body: "x" }, agent), /isn't in the description/);
  const good = await r.plan({ key: KEY, op: "add", quote: { exact: "Gives up after 48 tries", prefix: "", suffix: "" }, body: "Why 48?" }, agent);
  assert.equal(good.refused, null);
  const added = await r.act({ key: KEY, op: "add", quote: { exact: "Gives up after 48 tries", prefix: "", suffix: "" }, body: "Why 48?" }, agent);
  assert.equal(added.review.comments[0]!.by, "agent:agent-7", "audited");
  assert.equal(added.review.comments[0]!.byName, "Reviewer");
  assert.ok(added.review.comments[0]!.quote!.prefix.length > 0, "the agent's quote gets its context from the description");
  const plan = await r.plan({ key: KEY, op: "submit", event: "request_changes", summary: "One question." }, agent);
  assert.equal(plan.body, "One question.\n\n---\n\n> Gives up after 48 tries\n\nWhy 48?");
  assert.equal(plan.refused, null);
  assert.ok(calls.every(c => !/mutation/.test(c.query)), "a plan writes nothing");

  const fixOnly = reviews(dir, { calls: [], reviewComments: () => "fix" });
  assert.match((await fixOnly.plan({ key: KEY, op: "submit", event: "comment" }, agent)).refused ?? "", /Review comments/);
  await assert.rejects(fixOnly.act({ key: KEY, op: "submit", event: "comment" }, agent), /Review comments/);
  await fixOnly.act({ key: KEY, op: "add", quote: q("Logs each try"), body: "Mine." }, DEVELOPER);
});

const pr = (o: Partial<InboxPr> = {}): InboxPr => ({
  repo: "example/app", number: 2210, title: "Retry failed webhooks", url: "https://github.com/example/app/pull/2210", author: { login: "dana-lee", name: "Dana Lee" }, state: "OPEN", draft: false,
  baseRef: "main", headRef: "dana/retries", headSha: "abc1234", pushedAt: NOW - 3_600_000, updatedAt: NOW - 60_000, additions: 40, deletions: 3, files: 2,
  threads: { resolved: 0, total: 0, fromOthers: false }, reviewers: [{ login: "kai-dev", state: "waiting" }], requested: "you", yourReview: null,
  decision: "required", checks: { state: "passed", passed: 3, failed: 0, running: 0, failedNames: [] }, mergeable: "clean", canMerge: true, autoMerge: false, inQueue: false,
  ...o,
});

test("unsent-comments-never-go-behind-your-back: Approve skips a PR with unsent comments and says why; its row reads Submit review · N", () => {
  const inbox = buildInbox({ prs: [pr(), pr({ number: 2211, headSha: "fff" })], logins: ["kai-dev"], now: NOW, reviews: { [KEY]: 2 } });
  const row = inbox.rows.get(KEY)!;
  assert.equal(row.reviewing, 2);
  assert.deepEqual(row.primary, { action: "approve", label: submitLabel(2) });
  const plan = batchPlan("approve", [KEY, "example/app#2211"], inbox);
  assert.deepEqual(plan.runs.map(r => r.key), ["example/app#2211"]);
  assert.deepEqual(plan.refused, [{ key: KEY, why: unsentWhy(2) }]);
  assert.equal(unsentWhy(2), "has 2 comments not sent");
  assert.equal(buildInbox({ prs: [pr()], logins: ["kai-dev"], now: NOW }).rows.get(KEY)!.primary!.label, "Approve", "nothing written: Approve as before");
});

// ---------- part 2: boxes on description images (invariant 386) ----------

const SHOT = "https://github.com/user-attachments/assets/0f1e2d3c-aaaa-4bbb-8ccc-123456789abc";
const IMG_BODY = [
  "Retries a failed webhook delivery.",
  "",
  `<img width="640" alt="Delivery log with retries" src="${SHOT}" />`,
  "",
  "Logs each try in the delivery log.",
].join("\n");
const TOP_RIGHT = { x: 0.62, y: 0.08, w: 0.32, h: 0.24 };

test("a box in plain words and a hidden marker that reads back", () => {
  assert.equal(areaWords(TOP_RIGHT), "top right, about a third of the width");
  assert.equal(boxWhere(TOP_RIGHT), "the top right");
  assert.equal(boxWhere({ x: 0.4, y: 0.4, w: 0.2, h: 0.2 }), "the middle");
  assert.equal(boxWhere({ x: 0, y: 0.4, w: 0.2, h: 0.2 }), "the left side");
  assert.equal(areaWords({ x: 0.02, y: 0.02, w: 0.96, h: 0.95 }), "most of the image");
  assert.equal(boxMarker(1, TOP_RIGHT), "<!-- follow-up:box v1 image=1 x=0.62 y=0.08 w=0.32 h=0.24 -->");
  assert.deepEqual(parseBoxMarker(boxMarker(2, TOP_RIGHT)), { image: 2, box: TOP_RIGHT });
  assert.deepEqual(parseBoxMarker(boxMarker(3)), { image: 3 }, "the whole image has no box");
  assert.equal(parseBoxMarker("no marker here"), null);
  assert.deepEqual(fitBox({ x: 0.9, y: -0.1, w: 0.4, h: 0.5 }), { x: 0.9, y: 0, w: 0.09999999999999998, h: 0.5 }, "kept inside the image");
  assert.equal(fitBox({ x: 0.5, y: 0.5, w: 0.001, h: 0.3 }), null, "a click isn't a box");
});

test("box-section-embeds-the-raw-source: the image again from the body's own link, width 360, the area, the words, the marker", () => {
  const [img] = descriptionImages(IMG_BODY);
  assert.deepEqual({ ...img, at: undefined }, { index: 1, alt: "Delivery log with retries", src: SHOT, at: undefined });
  const body = reviewBody("Two things.", [
    { image: { index: 1, alt: img!.alt, src: SHOT, box: TOP_RIGHT }, body: "These should show when the next retry is due.", at: NOW },
    { quote: q("Retries a failed webhook delivery."), body: "Which ones?", at: NOW + 1 },
    { quote: { exact: "Logs each try", prefix: "", suffix: "" }, body: "Where?", at: NOW + 2 },
  ], IMG_BODY);
  assert.equal(body, [
    "Two things.",
    "> Retries a failed webhook delivery.\n\nWhich ones?",
    `<img src="${SHOT}" width="360" alt="Delivery log with retries">\n\n**In the image above, top right, about a third of the width:** These should show when the next retry is due.\n<!-- follow-up:box v1 image=1 x=0.62 y=0.08 w=0.32 h=0.24 -->`,
    "> Logs each try\n\nWhere?",
  ].join("\n\n---\n\n"), "in description order: the image sits between the two paragraphs");
  assert.doesNotMatch(body, /private-user-images|jwt=/, "never the signed bodyHTML link, which expires");
  assert.match(imageSection({ index: 2, alt: 'a "quoted" <name>', src: SHOT }, "Hm."), /alt="a &quot;quoted&quot; &lt;name>">\n\n\*\*On the image above:\*\* Hm\.\n<!-- follow-up:box v1 image=2 -->/);
});

test("Follow-up reads its own review back: boxes on images, quotes, the rest as Markdown", () => {
  const body = reviewBody("Ship it.", [
    { image: { index: 1, alt: "Delivery log with retries", src: SHOT, box: TOP_RIGHT }, body: "Next retry time too.", at: NOW },
    { quote: q("Logs each try in the delivery log."), body: "Which log?", at: NOW + 1 },
  ], IMG_BODY);
  assert.deepEqual(reviewSections(body), [
    { kind: "text", markdown: "Ship it." },
    { kind: "box", image: 1, src: SHOT, at: SHOT, alt: "Delivery log with retries", box: TOP_RIGHT, words: "Next retry time too." },
    { kind: "quote", quote: "Logs each try in the delivery log.", words: "Which log?" },
  ]);
  assert.deepEqual(reviewSections("LGTM"), [{ kind: "text", markdown: "LGTM" }], "someone else's review is plain Markdown");
  // The pane draws the box, so the words' lead (GitHub's stand-in for it) is left out there; other bold text stays.
  assert.equal(drawnWords("**In the image above, top right, about a third of the width:** Next retry time too."), "Next retry time too.");
  assert.equal(drawnWords("**On the image above:** Too small to read."), "Too small to read.");
  assert.equal(drawnWords("**Blocking:** fix the log."), "**Blocking:** fix the log.");
});

test("an image comment lives on the host with its box, its source and its name; an image gone keeps its comment", async t => {
  const dir = await tempDir(t, "pr-review-");
  const calls: Call[] = [];
  const r = reviews(dir, { calls, body: IMG_BODY, kept: () => ({ body: IMG_BODY, pending: null }) });
  const out = await r.act({ key: KEY, op: "add", image: 1, box: TOP_RIGHT, body: "Next retry time too.", head: "abc1234" }, DEVELOPER);
  assert.equal(calls.length, 0, "the pane's kept read names the image: no GitHub request");
  const cm = out.review.comments[0]!;
  assert.deepEqual(cm.image, { index: 1, alt: "Delivery log with retries", src: SHOT, box: TOP_RIGHT });
  assert.equal(cm.found, true);
  assert.equal(commentWhere(cm), "Delivery log with retries · box at the top right");
  await r.act({ key: KEY, op: "edit", id: cm.id, body: "Next retry time.", box: { x: 0.5, y: 0.6, w: 0.3, h: 0.3 } }, DEVELOPER);
  await r.act({ key: KEY, op: "add", image: 1, body: "Whole thing is nice." }, DEVELOPER);
  await assert.rejects(r.act({ key: KEY, op: "add", image: 2, body: "x" }, DEVELOPER), /no image 2 \(it has 1 image/);
  await assert.rejects(r.act({ key: KEY, op: "add", image: 1, box: { x: 0.2, y: 0.2, w: 0.001, h: 0.1 }, body: "x" }, DEVELOPER), /too small/);
  const v = await r.view(KEY, IMG_BODY);
  assert.deepEqual(v.comments.map(c => [c.body, c.image?.box ?? "whole"]), [["Next retry time.", { x: 0.5, y: 0.6, w: 0.3, h: 0.3 }], ["Whole thing is nice.", "whole"]]);
  // The image leaves the description: the comment stays, says so, and still sends with its image.
  const gone = await r.view(KEY, "Retries a failed webhook delivery.");
  assert.deepEqual(gone.comments.map(c => c.found), [false, false]);
  assert.match(reviewBody("", gone.comments, "Retries a failed webhook delivery."), new RegExp(`<img src="${SHOT.replace(/[.?]/g, "\\$&")}"`));
  assert.match(JSON.stringify(reviewForAgent(gone)), /This image \(Delivery log with retries\) isn't in the description anymore/);
  // An image that moves keeps its comment: found by its source, numbered where it is now.
  const moved = await r.view(KEY, `![Other](https://github.com/user-attachments/assets/aaaa)\n\n${IMG_BODY}`);
  assert.deepEqual(moved.comments.map(c => [c.found, c.image?.index]), [[true, 2], [true, 2]]);
});

test("pr_review add takes image (1-based) and box; the plan names the image and the area; the body embeds it", async t => {
  const dir = await tempDir(t, "pr-review-");
  const calls: Call[] = [];
  const agent = agentActor("agent-7", "Reviewer");
  const r = reviews(dir, { calls, body: IMG_BODY });
  const plan = await r.plan({ key: KEY, op: "add", image: 1, box: TOP_RIGHT, body: "Next retry time too." }, agent);
  assert.equal(plan.refused, null);
  assert.equal(plan.where, 'on image 1 ("Delivery log with retries"), top right, about a third of the width');
  assert.match((await r.plan({ key: KEY, op: "add", image: 4, body: "x" }, agent)).refused ?? "", /no image 4/);
  assert.match((await r.plan({ key: KEY, op: "add", image: 1, quote: { exact: "Retries", prefix: "", suffix: "" }, body: "x" }, agent)).refused ?? "", /not both/);
  const added = await r.act({ key: KEY, op: "add", image: 1, box: TOP_RIGHT, body: "Next retry time too." }, agent);
  assert.equal(added.review.comments[0]!.by, "agent:agent-7");
  const out = await r.act({ key: KEY, op: "submit", event: "comment" }, DEVELOPER);
  const w = calls.filter(c => /mutation/.test(c.query));
  assert.equal(w.length, 1);
  assert.match(w[0]!.variables.body!, /<img src="https:\/\/github\.com\/user-attachments\/assets\/0f1e2d3c[^"]*" width="360" alt="Delivery log with retries">/);
  assert.match(w[0]!.variables.body!, /<!-- follow-up:box v1 image=1 x=0\.62 y=0\.08 w=0\.32 h=0\.24 -->/);
  assert.equal(out.sent!.comments, 1);
  assert.deepEqual(reviewForAgent(reviewView(KEY, { summary: "", head: "", at: NOW, comments: [{ id: "i", image: { index: 1, alt: "Delivery log with retries", src: SHOT, box: TOP_RIGHT }, body: "x", at: NOW, by: "developer" }] }, IMG_BODY)).comments[0],
    { id: "i", image: 1, alt: "Delivery log with retries", box: TOP_RIGHT, area: "top right, about a third of the width", body: "x", by: "developer" });
});

test("drawing a box: a drag, B and the arrows, the composer beside it, a thumbnail's crop", () => {
  const size = { width: 800, height: 400 };
  assert.deepEqual(boxFromDrag({ x: 600, y: 300 }, { x: 900, y: 100 }, size), { x: 0.75, y: 0.25, w: 0.25, h: 0.5 }, "any direction, stopped at the edge");
  assert.deepEqual(nudgeBox({ x: 0.9, y: 0.1, w: 0.1, h: 0.2 }, "ArrowRight", false), { x: 0.9, y: 0.1, w: 0.1, h: 0.2 }, "never past the edge");
  const moved = nudgeBox(KEY_BOX, "ArrowDown", false);
  assert.ok(Math.abs(moved.y - (KEY_BOX.y + 0.02)) < 1e-9 && moved.x === KEY_BOX.x);
  const grown = nudgeBox(KEY_BOX, "ArrowRight", true);
  assert.ok(Math.abs(grown.w - (KEY_BOX.w + 0.02)) < 1e-9 && grown.x === KEY_BOX.x, "⇧ resizes");
  assert.equal(boxAt([TOP_RIGHT, { x: 0.7, y: 0.1, w: 0.1, h: 0.1 }], { x: 0.75, y: 0.15 }), 1, "the last drawn on top");
  assert.equal(boxAt([TOP_RIGHT], { x: 0.1, y: 0.9 }), -1);
  const image = { left: 120, top: 110, width: 960, height: 540 };
  const right = composerSpot({ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, image, { width: 1440, height: 900 }, { width: 340, height: 220 });
  assert.equal(right.side, "right");
  const left = composerSpot(TOP_RIGHT, image, { width: 1440, height: 900 }, { width: 340, height: 220 });
  assert.equal(left.side, "right", "room on the right of a box at 0.94 in a 960 image at 1440");
  const tight = composerSpot({ x: 0.7, y: 0.1, w: 0.29, h: 0.2 }, { left: 40, top: 60, width: 1360, height: 765 }, { width: 1440, height: 900 }, { width: 340, height: 220 });
  assert.equal(tight.side, "left", "left of the box when the right has no room");
  assert.ok(tight.left + 340 <= image.left + 0.7 * 1360 + 40);
  // A 2:1 image on a 220×96 cover thumbnail fills it exactly; a 1:1 image is cropped top and bottom.
  assert.deepEqual(coverRect({ x: 0.5, y: 0, w: 0.5, h: 0.5 }, { width: 192, height: 96 }, 2), { left: 96, top: 0, width: 96, height: 48 });
  assert.deepEqual(coverRect({ x: 0, y: 0, w: 1, h: 0.1 }, { width: 96, height: 96 * 0.5 }, 1), { left: 0, top: 0, width: 96, height: 0 }, "a box above the crop isn't drawn");
});

test("the pane's read carries sent reviews with words, oldest first, in the same request", () => {
  assert.match(detailQuery(2210), /submitted: reviews\(states: \[APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED\], last: 20\) \{ nodes \{ id body bodyHTML state url submittedAt author \{ login \.\.\. on User \{ name \} \} \} \}/);
  const got = reviewsOf({ nodes: [
    { id: "R2", body: "Ship it.", state: "APPROVED", url: "https://github.com/example/app/pull/2210#pullrequestreview-2", submittedAt: "2026-03-10T11:00:00Z", author: { login: "kai-dev", name: "Kai Doe" } },
    { id: "R1", body: "  ", state: "APPROVED", url: "u", submittedAt: "2026-03-10T10:00:00Z", author: { login: "rin-q" } },
    { id: "R0", body: "Two things.", state: "CHANGES_REQUESTED", url: "u0", submittedAt: "2026-03-10T09:00:00Z", author: { login: "rin-q" } },
    { id: "RP", body: "Pending", state: "PENDING", url: "u", submittedAt: null, author: { login: "kai-dev" } },
  ] });
  assert.deepEqual(got.map(r => [r.id, r.state, r.author]), [["R0", "changes_requested", "rin-q"], ["R2", "approved", "kai-dev"]], "a bare approval and a pending review aren't drawn");
  assert.equal(got[1]!.name, "Kai Doe");
  assert.equal(conversationCount([], 0, 2), "2 reviews");
  assert.equal(conversationCount([{ resolved: true }, { resolved: false }] as never, 4, 1), "1 review · 1 of 4 comments resolved");
  assert.equal(conversationCount([], 0), "No comments");
});

test("B draws a box only in the viewer and never while typing; the keys sheet lists it where it works", () => {
  const k = (key: string, o: Partial<{ metaKey: boolean; shiftKey: boolean }> = {}) => ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...o });
  assert.equal(boxKey(k("b"), false), true);
  assert.equal(boxKey(k("b"), true), false);
  assert.equal(boxKey(k("b", { metaKey: true }), false), false);
  const base = { rows: 3, sections: 1, pane: true, selected: 0, merge: null, approve: null, cursor: null };
  const listed = (s: object) => prsKeysSheet({ ...base, ...s }).flatMap(g => g.keys.map(x => x.key));
  assert.ok(!listed({}).includes("B"));
  assert.ok(listed({ image: true }).includes("B"));
});
