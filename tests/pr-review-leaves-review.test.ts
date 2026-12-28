// Invariant 384 with 399: a review the developer just sent from the pane takes its PR out of Needs your review at
// once, before GitHub's search shows the review (it lags by seconds to minutes). The submit records the developer's
// review on the row (`PrInbox.reviewSent`), and every search in the next WRITE_KEEP_MS keeps it. Invented data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { buildInbox, foldedFacts, landed, needsYourReview, reviewCount, reviewWords, sectionOf, SECTION_IDS, type SectionId } from "../shared/pr-inbox";
import { PrInbox, type PrInboxDeps } from "../server/pr-inbox";
import { WRITE_KEEP_MS } from "../shared/pr-undo";

const NOW = Date.parse("2026-03-10T12:00:00Z");
const node = (number: number) => ({
  number, title: `Change ${number}`, url: `https://github.com/example/app/pull/${number}`, state: "OPEN", isDraft: false,
  updatedAt: "2026-03-10T09:00:00Z", additions: 4, deletions: 1, changedFiles: 1, baseRefName: "main", headRefName: `b-${number}`, headRefOid: `sha${number}`,
  author: { login: "nia-v", name: "Nia Vale" }, repository: { nameWithOwner: "example/app", viewerPermission: "WRITE" },
  reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED", mergeable: "MERGEABLE", isInMergeQueue: false, autoMergeRequest: null,
  commits: { nodes: [{ commit: { committedDate: "2026-03-10T07:00:00Z", statusCheckRollup: { contexts: { nodes: [] } } } }] },
  reviewRequests: { nodes: [{ requestedReviewer: { __typename: "User", login: "kai-dev", name: "Kai Doe" } }] },
  latestReviews: { nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] }, labels: { nodes: [] },
});

test("a review sent from the pane leaves Needs your review before GitHub's search shows it", async t => {
  const dir = await tempDir(t, "pr-review-leaves-");
  let now = NOW;
  // GitHub's search still shows no review from the developer on every read.
  const reply = { data: {
    viewer: { login: "kai-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 2, resetAt: "2026-03-10T13:00:00Z" },
    open: { nodes: [node(6301), node(6302)] }, merged: { nodes: [] },
    requested: { nodes: [6301, 6302].map(number => ({ number, repository: { nameWithOwner: "example/app" } })) },
  } };
  const d = {
    dir, now: () => now, on: () => true, workspaceOf: async () => null,
    repoApi: checkedApi({ graphql: async () => ({ data: {} }) }),
    api: checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => reply }),
    act: async () => ({ state: "submitted", result: "ok" }),
  } as PrInboxDeps;
  const box = trackPersistence(dir, new PrInbox(d));
  const before = await box.read({ fresh: true, wait: true });
  assert.equal(reviewCount(buildInbox({ prs: before.prs, logins: before.logins, now }), now).count, 2);

  now += 1000;
  box.reviewSent("example/app#6301", "approve");
  const after = await box.read({ wait: true });
  const row = after.prs.find(p => p.number === 6301)!;
  assert.deepEqual(row.yourReview, { state: "approved", at: now });
  assert.equal(needsYourReview(row, after.logins), false);
  assert.equal(sectionOf(row, after.logins, now), "author");
  assert.notEqual(reviewWords(row, after.logins), "Needs your review", "the pane's review line agrees");
  assert.equal(row.reviewers.find(r => r.login === "kai-dev")!.state, "approved");
  assert.equal(reviewCount(buildInbox({ prs: after.prs, logins: after.logins, now }), now).count, 1, "the count drops");
  assert.deepEqual((await box.reviewRequests()).map(p => p.number), [6302], "the ranker's read agrees");
  // It moves, never vanishes (invariant 326): every open PR sits in exactly one built-in section, in Waiting for author
  // now, and the sections' counts add up to All's before and after.
  const sectionsOf = (prs: typeof after.prs) => {
    const inbox = buildInbox({ prs, logins: after.logins, now });
    const at = new Map<string, string[]>();
    for (const s of inbox.sections) if (SECTION_IDS.includes(s.id as SectionId)) for (const r of s.rows) at.set(r.key, [...at.get(r.key) ?? [], s.id]);
    const all = inbox.sections.find(s => s.id === "all")!.count;
    const counted = inbox.sections.filter(s => SECTION_IDS.includes(s.id as SectionId) && s.id !== "merging").reduce((n, s) => n + s.rows.length, 0);
    return { at, all, counted };
  };
  for (const [when, prs] of [["before", before.prs], ["after", after.prs]] as const) {
    const { at, all, counted } = sectionsOf(prs);
    for (const p of prs.filter(p => p.state === "OPEN")) assert.equal(at.get(`${p.repo}#${p.number}`)?.length, 1, `${when}: #${p.number} sits in ${at.get(`${p.repo}#${p.number}`) ?? "no section"}`);
    assert.equal(counted, all, `${when}: the sections add up to All`);
  }
  assert.deepEqual(sectionsOf(after.prs).at.get("example/app#6301"), ["author"]);
  assert.deepEqual(sectionsOf(before.prs).at.get("example/app#6301"), ["review"]);
  // The developer is "you" on the reviewers line, never their own name (docs/prs.md).
  assert.equal(foldedFacts(row, undefined, after.logins).find(f => f.id === "reviewers")!.text, "You approved");

  // A fresh search that still lags keeps it out.
  now += 5000;
  const lagged = await box.read({ fresh: true, wait: true });
  assert.equal(sectionOf(lagged.prs.find(p => p.number === 6301)!, lagged.logins, now), "author");

  // Past the keep window GitHub's own read decides again.
  now += WRITE_KEEP_MS + 1000;
  const later = await box.read({ fresh: true, wait: true });
  assert.equal(later.prs.find(p => p.number === 6301)!.yourReview, null);
});

test("an approval sent from the pane counts on a stacked PR at once, and once", async t => {
  const dir = await tempDir(t, "pr-review-stacked-"); let now = NOW;
  // #6302 on #6301's branch: no rule and no decision (null) of its own. Main asks for `asks` approvals.
  const repository = { ...node(6301).repository, defaultBranchRef: { name: "main" } };
  const stack = (asks: number, mine = false) => [{ ...node(6301), repository, reviewDecision: "APPROVED", headRefName: "low", baseRef: { refUpdateRule: { requiredApprovingReviewCount: asks, requiresCodeOwnerReviews: false }, rules: { nodes: [] } } },
    { ...node(6302), repository, reviewDecision: null, baseRefName: "low", baseRef: { refUpdateRule: null, rules: { nodes: [] }, associatedPullRequests: { nodes: [{ number: 6301, state: "OPEN" }] } },
      ...(mine ? { reviewRequests: { nodes: [] }, latestReviews: { nodes: [{ state: "APPROVED", authorCanPushToRepository: true, submittedAt: new Date(NOW + 2_500).toISOString(), author: { __typename: "User", login: "kai-dev", name: "Kai Doe" } }] } } : {}) }];
  let nodes = stack(1);
  const box = trackPersistence(dir, new PrInbox({ dir, now: () => now, on: () => true, workspaceOf: async () => null, repoApi: checkedApi({ graphql: async () => ({ data: {} }) }),
    api: checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => ({ data: { viewer: { login: "kai-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 2, resetAt: "2026-03-10T13:00:00Z" }, open: { nodes }, merged: { nodes: [] }, requested: { nodes: [] } } }) }),
    act: async () => ({ state: "submitted", result: "ok" }) } as PrInboxDeps));
  const row = async (fresh: boolean) => { const v = await box.read({ fresh, wait: true }); return landed(v.prs, v.logins).find(p => p.number === 6302)!; };
  assert.deepEqual([(await row(true)).decision, (await row(false)).needs], ["required", { left: 1 }]);
  now += 3_000; box.reviewSent("example/app#6302", "approve");
  assert.equal((await row(false)).decision, "approved");
  now += 5000; nodes = stack(2); assert.deepEqual((await row(true)).needs, { left: 1 }, "two asked for, and a read that doesn't show it yet");
  now += 5000; nodes = stack(2, true); const p = await row(true);
  assert.deepEqual([p.decision, p.needs], ["required", { left: 1 }], "a read that counts it itself");
});
