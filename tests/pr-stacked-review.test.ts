import { test } from "node:test";
import assert from "node:assert/strict";
import { batchPlan, buildInbox, linkedRow, mergeGlyph, mergeState, railPill, reviewGlyph, type InboxPr } from "../shared/pr-inbox";
import { parsePrNode } from "../server/pr-inbox";
import { H, NOW, pr } from "./support/inbox-pr";

// Invariant 326: a PR stacked on another open PR has no review decision on GitHub (its base isn't the protected branch),
// so it takes the requirement of the branch its stack lands on. Invented data only.
const ME = ["kai-dev"];
const dana = { login: "dana-l", name: "Dana Lind" };
const approvedBy = (login: string) => [{ login, state: "approved" as const }];
const keyOf = (n: number) => `example/app#${n}`;
/** #4601 into main, then #4602 and #4603, each on the one before; GitHub gives a decision only for the first. */
const stack = (root: InboxPr["decision"], over: Partial<InboxPr> = {}, upper: Partial<InboxPr> = {}) => [
  pr({ number: 4601, decision: root, headRef: "a", ...over }),
  pr({ number: 4602, decision: "none", baseRef: "a", basePr: 4601, headRef: "b", ...over, ...upper }),
  pr({ number: 4603, decision: "none", baseRef: "b", basePr: 4602, headRef: "c", ...over, ...upper }),
];
const build = (prs: InboxPr[]) => buildInbox({ prs, logins: ME, now: NOW });
const rowOf = (prs: InboxPr[], n: number) => build(prs).rows.get(keyOf(n))!;
/** Every word the page says about a PR's review and whether it can merge, in one string. */
const says = (prs: InboxPr[], n: number) => {
  const r = rowOf(prs, n); const below = prs.find(p => p.number === r.pr.basePr) ?? null;
  return [r.word.text, reviewGlyph(r.pr, ME).words, mergeGlyph(r.pr).words, mergeState(r).text, railPill(r.pr, below).text].join(" | ");
};

test("a-pr-sits-in-one-section: a PR stacked on one that needed an approval needs one too, never No review needed or Ready", () => {
  for (const root of ["approved", "required"] as const) for (const over of [{}, { author: dana, canMerge: false, requested: "you", reviewers: [{ login: "kai-dev", state: "waiting" as const }] }]) for (const n of [4602, 4603]) {
    const prs = stack(root, over);
    assert.equal(rowOf(prs, n).pr.decision, "required");
    assert.doesNotMatch(says(prs, n), /No review needed|Ready|Can merge/, `${root} #${n}`);
  }
});

test("a-pr-sits-in-one-section: once somebody approved it, a stacked PR is approved, whoever that was", () => {
  const own = stack("approved", {}, { reviewers: approvedBy("rin-q") });
  assert.equal(rowOf(own, 4602).word.text, "Ready · after #4601");
  assert.equal(reviewGlyph(rowOf(own, 4602).pr, ME).words, "Approved by rin-q");
  assert.equal(rowOf(own, 4603).primary?.label, "Merge 3");
  // The developer's own approval of a colleague's counts until a push or a new request asks again.
  const theirs = (o: Partial<InboxPr>) => stack("approved", { author: dana, canMerge: false }, { reviewers: approvedBy("kai-dev"), yourReview: { state: "approved", at: NOW - 6 * H }, pushedAt: NOW - 5 * H, ...o });
  assert.equal(rowOf(theirs({}), 4602).pr.decision, "approved");
  assert.equal(rowOf(theirs({ requested: "@example/web" }), 4602).section, "review", "asked again after a push");
  // An approval beside an open change request isn't one.
  assert.equal(rowOf(stack("approved", {}, { reviewers: [...approvedBy("rin-q"), { login: "dana-l", state: "changes" }] }), 4602).pr.decision, "required");
});

test("a-pr-sits-in-one-section: where the branch the stack lands on asks for no review, nothing changes", () => {
  const prs = stack("none");
  assert.equal(rowOf(prs, 4603).pr.decision, "none");
  assert.equal(reviewGlyph(rowOf(prs, 4603).pr, ME).words, "No review needed");
  assert.equal(rowOf(prs, 4603).word.text, "Ready · after #4602");
  assert.equal(rowOf(prs, 4603).primary?.label, "Merge 3");
  // A PR into a branch no open PR owns (`dev`) lands there: GitHub's word is its own.
  assert.equal(rowOf([pr({ number: 4604, decision: "none", baseRef: "dev" })], 4604).section, "ready");
});

test("a-pr-sits-in-one-section: with the PR below not read, its review is unknown: no words, and the merge that works stays", () => {
  const alone = [pr({ number: 4602, decision: "none", baseRef: "a", basePr: 4601, headRef: "b" })];
  const r = rowOf(alone, 4602);
  assert.equal(r.pr.decision, "unknown");
  assert.equal(r.section, "waiting");
  assert.equal(reviewGlyph(r.pr, ME).unknown, true);
  assert.doesNotMatch(says(alone, 4602), /No review needed|Ready/);
  assert.equal(r.word.text, "Waits on #4601");
  assert.equal(mergeState(r).text, "Waits on #4601 below it");
  assert.equal(r.primary?.label, "Merge");
  assert.deepEqual(batchPlan("merge", [r.key], build(alone)).runs.map(x => x.key), [r.key]);
  // The chain is broken further down, and a PR opened from a link has no list at all.
  assert.doesNotMatch(says(stack("approved").slice(1), 4603), /No review needed|Ready/);
  assert.equal(rowOf(stack("approved").slice(1), 4603).primary?.label, "Merge 2");
  assert.equal(linkedRow(pr({ number: 4602, author: dana, decision: "none", basePr: 4601 }), ME, NOW).pr.decision, "unknown");
  // Changes asked on the PR into main say nothing of whether an approval is required.
  assert.equal(rowOf(stack("changes"), 4602).pr.decision, "unknown");
});

test("a-pr-sits-in-one-section: Merge on the developer's own stack stops at the first PR nobody approved, and the ones under it still merge", () => {
  const prs = stack("approved");
  prs[1] = { ...prs[1]!, reviewers: approvedBy("rin-q") };
  const inbox = build(prs);
  assert.deepEqual([4601, 4602, 4603].map(n => inbox.rows.get(keyOf(n))!.primary?.label ?? null), ["Merge", "Merge 2", null]);
  assert.equal(inbox.rows.get(keyOf(4603))!.word.text, "Needs review · after #4602");
  assert.deepEqual(batchPlan("merge", [keyOf(4603)], inbox).refused, [{ key: keyOf(4603), why: "needs review" }]);
});

test("a-pr-sits-in-one-section: the read says which open PR a PR sits on, never for the default branch", () => {
  const node = (base: string, on: number[]) => parsePrNode({ number: 4602, state: "OPEN", baseRefName: base, repository: { nameWithOwner: "example/app", viewerPermission: "WRITE", defaultBranchRef: { name: "main" } },
    baseRef: { associatedPullRequests: { nodes: on.map(number => ({ number, state: "OPEN" })) } } }, ME, new Set())!;
  assert.equal(node("a", [4601]).basePr, 4601);
  assert.equal(node("main", [4605]).basePr, undefined, "main is the head of a release PR");
  assert.equal(node("dev", []).basePr, undefined);
  assert.equal(node("a", [4602]).basePr, undefined, "never itself");
});
