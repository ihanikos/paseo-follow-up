import { test } from "node:test";
import assert from "node:assert/strict";
import { Github } from "../server/github";
import { prRow } from "../server/agent-actions";
import { heldMerges, mergeReady, needsYou } from "../shared/attention";
import { landedReview, mergeBlockers } from "../shared/pr-actions";
import type { Pr, Snapshot } from "../shared/model";
import { pr, snapshot, workspace } from "./fixtures";

// Invariant 326 on tracked PRs: GitHub gives a PR on another open PR's branch no review decision, and Home, the panel,
// the agent tools and the merge plan read none as approved. Invented data only.
const key = (n: number) => `example/app#${n}`;
const tracked = (n: number, o: Partial<Snapshot> = {}, parent: number | null = null): Pr => pr({ key: key(n), number: n, parent: parent ? key(parent) : null,
  snapshot: snapshot({ title: `Change ${n}`, prWorkflow: "github", mergeStateStatus: "CLEAN", reviewDecision: "", failedChecks: [], threads: [], checksPending: false, headBranch: `b${n}`, base: parent ? `b${parent}` : "main", ...(parent ? { baseIsPr: true } : {}), ...o }) });
const merges = (prs: Pr[]) => needsYou(workspace({ prs })).filter(i => i.kind === "merge").map(i => "number" in i ? i.number : 0);

/** One GitHub answer for a stack: #n into main, then each on the one before. */
const node = (n: number, o: Record<string, unknown> = {}, below?: number) => ({ number: n, title: `Change ${n}`, url: `https://github.com/${"example/app"}/pull/${n}`, state: "OPEN", headRefOid: `head${n}`, headRefName: `b${n}`, baseRefName: below ? `b${below}` : "main",
  isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: null, author: { login: "kai-dev" }, reviewRequests: { pageInfo: { hasNextPage: false }, nodes: [] }, latestReviews: { pageInfo: { hasNextPage: false }, nodes: [] },
  reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } }, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes: [] } } } }] },
  baseRef: { branchProtectionRule: null, rules: { pageInfo: { hasNextPage: false }, nodes: [] }, associatedPullRequests: { nodes: below ? [{ number: below, headRefName: `b${below}`, state: "OPEN", headRepository: { nameWithOwner: "example/app" } }] : [] } }, ...o });
const review = (login: string, state: string) => ({ state, submittedAt: "2026-03-10T10:00:00Z", commit: { oid: "x" }, author: { __typename: "User", login } });
const by = (...nodes: unknown[]) => ({ latestReviews: { pageInfo: { hasNextPage: false }, nodes } });
type Row = Record<string, unknown>;
const answer = (nodes: Row[], trunk: object = {}) => JSON.stringify({ data: { repository: { defaultBranchRef: { rules: { pageInfo: { hasNextPage: false }, nodes: [] }, ...trunk, name: "main" }, ...Object.fromEntries(nodes.map((n, i) => [`p${i}`, n])) } } });
const asked = (nodes: Row[]) => nodes.map(n => pr({ key: key(n.number as number), number: n.number as number }));
async function observed(nodes: Row[], trunk: object = {}) {
  const github = new Github(async args => args[1] === "graphql" ? answer(nodes, trunk) : "[]");
  const got = await github.observe(asked(nodes));
  return nodes.map(n => { const o = got.get(key(n.number as number))!; assert.equal(o.error, null); return o.snapshot!.stackReview; });
}

test("a-pr-sits-in-one-section: a tracked read gives a stacked PR the review its stack's branch asks for", async () => {
  const approved = { reviewDecision: "APPROVED" };
  assert.deepEqual(await observed([node(4701, approved), node(4702, {}, 4701), node(4703, by(review("dana-l", "APPROVED")), 4702)]), [undefined, "REVIEW_REQUIRED", "APPROVED"]);
  assert.deepEqual(await observed([node(4701, { reviewDecision: "REVIEW_REQUIRED" }), node(4702, by(review("dana-l", "APPROVED"), review("rin-q", "CHANGES_REQUESTED")), 4701)]), [undefined, "REVIEW_REQUIRED"]);
  assert.deepEqual(await observed([node(4701), node(4702, {}, 4701)]), [undefined, undefined], "a branch that asks for no review");
  assert.deepEqual(await observed([node(4702, {}, 4701)]), ["UNKNOWN"], "the PR below was never read");
  assert.deepEqual(await observed([node(4701, { reviewDecision: "CHANGES_REQUESTED" }), node(4702, {}, 4701)]), [undefined, "UNKNOWN"]);
});

// GitHub's real shape for a stacked PR: no decision (null) and no rule on its base; the rule is the landing branch's.
const asks = (n: number) => ({ branchProtectionRule: null, refUpdateRule: null, rules: { pageInfo: { hasNextPage: false }, nodes: [{ type: "DELETION", parameters: null }, { type: "PULL_REQUEST", parameters: { requiredApprovingReviewCount: n, requireCodeOwnerReview: false } }] }, associatedPullRequests: { nodes: [] } });
const ok = (login: string, o: object = {}) => ({ ...review(login, "APPROVED"), authorCanPushToRepository: true, ...o });

test("a-pr-sits-in-one-section: a stacked PR is approved on Home only with every approval its stack's branch asks for", async () => {
  const base = (n: number, o: Row = {}) => node(4701, { reviewDecision: "APPROVED", baseRef: asks(n), ...o });
  const over = async (low: Row, ...nodes: unknown[]) => (await observed([low, node(4702, by(...nodes), 4701)]))[1];
  assert.equal(await over(base(2), ok("dana-l")), "REVIEW_REQUIRED", "one of two");
  assert.equal(await over(base(2), ok("dana-l"), ok("rin-q")), "APPROVED");
  assert.equal(await over(base(1), ok("dana-l")), "APPROVED");
  assert.equal(await over(base(1), ok("omar-v", { authorCanPushToRepository: false })), "REVIEW_REQUIRED", "an approval from someone who can't write doesn't count, as on the page");
  assert.equal(await over(base(0, { reviewDecision: null })), undefined, "a branch that asks for none");
  assert.equal(await over(base(2, { baseRef: { ...asks(0), refUpdateRule: { requiredApprovingReviewCount: 2, requiresCodeOwnerReviews: false } } }), ok("dana-l")), "REVIEW_REQUIRED", "a branch protection rule says it too");
  assert.deepEqual(await observed([base(2), node(4702, by(ok("dana-l"), ok("rin-q")), 4701), node(4703, by(ok("dana-l")), 4702)]), [undefined, "APPROVED", "REVIEW_REQUIRED"], "up the stack");
});

test("a-pr-sits-in-one-section: a ruleset on trial or switched off asks a stacked PR for nothing on Home", async () => {
  const under = (n: number, enforcement?: string) => { const b = asks(n); return { ...b, rules: { ...b.rules, nodes: b.rules.nodes.map(r => ({ ...r, ...(enforcement ? { repositoryRuleset: { enforcement } } : {}) })) } }; };
  const over = async (rule: object) => (await observed([node(4701, { reviewDecision: "APPROVED", baseRef: rule }), node(4702, by(ok("dana-l")), 4701)]))[1];
  for (const off of ["EVALUATE", "DISABLED"]) {
    assert.equal(await over(under(2, off)), "APPROVED", off);
    assert.deepEqual(await observed([node(4702, by(ok("dana-l")), 4701)], under(2, off)), ["APPROVED"], `${off} on the default branch, the PR below unread: as with no rule`);
  }
  assert.equal(await over(under(2, "ACTIVE")), "REVIEW_REQUIRED");
  assert.equal(await over(under(2)), "REVIEW_REQUIRED", "a rule that doesn't say counts");
});

test("a-pr-sits-in-one-section: with the PR below unread, the default branch's rule counts, as on the page", async () => {
  assert.deepEqual(await observed([node(4702, by(ok("dana-l")), 4701)], asks(2)), ["REVIEW_REQUIRED"]);
  assert.deepEqual(await observed([node(4702, by(ok("dana-l"), ok("rin-q")), 4701)], asks(2)), ["APPROVED"]);
  assert.deepEqual(await observed([node(4702, {}, 4701)], asks(0)), ["UNKNOWN"]);
});

test("a-pr-sits-in-one-section: a fork's PR with the parent's branch name never stands in for the parent", async () => {
  const parent = node(4701), child = node(4702, {}, 4701), fork = node(4704, { headRefName: "b4701", reviewDecision: "REVIEW_REQUIRED" });
  assert.deepEqual(await observed([parent, child, fork]), [undefined, undefined, undefined]);
  assert.deepEqual(await observed([fork, child, parent]), [undefined, undefined, undefined]);
  assert.deepEqual(await observed([fork, child]), [undefined, "UNKNOWN"], "the parent itself was never read");
});

test("a-pr-sits-in-one-section: an older read of the bottom PR landing late never decides for the PRs above it", async () => {
  const at = { now: Date.parse("2026-03-10T10:00:00Z") }; const old = [node(4701), node(4702, {}, 4701)], fresh = [node(4701, { reviewDecision: "APPROVED" })];
  let land = () => {}, begun = () => {}; const held = new Promise<void>(r => { land = r; }), started = new Promise<void>(r => { begun = r; }); let reads = 0;
  const github = new Github(async args => { if (args[1] !== "graphql") return "[]"; if (reads++) return answer(fresh); begun(); await held; return answer(old); }, undefined, undefined, undefined, () => at.now);
  const late = github.observe(asked(old)); await started; at.now += 5_000;
  await github.observe(asked(fresh)); land();
  assert.equal(reads, 2); assert.equal((await late).get(key(4702))!.snapshot!.stackReview, "REVIEW_REQUIRED");
});

test("a-pr-sits-in-one-section: reviews past the first page leave a stacked PR's approval unknown, unless changes are asked for", async () => {
  const more = (...nodes: unknown[]) => ({ latestReviews: { pageInfo: { hasNextPage: true }, nodes } });
  const child = async (o: Row) => (await observed([node(4701, { reviewDecision: "APPROVED" }), node(4702, o, 4701)]))[1];
  assert.equal(await child(more(review("dana-l", "COMMENTED"))), "UNKNOWN");
  assert.equal(await child(more(review("dana-l", "APPROVED"))), "UNKNOWN", "a later page may ask for changes");
  assert.equal(await child(more(review("dana-l", "APPROVED"), review("rin-q", "CHANGES_REQUESTED"))), "REVIEW_REQUIRED");
});

test("a-pr-sits-in-one-section: an approval from somebody asked again doesn't count, as on the page", async () => {
  const again = { reviewRequests: { pageInfo: { hasNextPage: false }, nodes: [{ requestedReviewer: { __typename: "User", login: "dana-l" } }] } };
  assert.deepEqual(await observed([node(4701, { reviewDecision: "APPROVED" }), node(4702, { ...by(review("dana-l", "APPROVED")), ...again }, 4701)]), [undefined, "REVIEW_REQUIRED"]);
});

test("a-pr-sits-in-one-section: Home, the panel, list_prs and the merge plan wait for an approval on a stacked PR nobody approved", () => {
  const prs = [tracked(4701, { reviewDecision: "APPROVED" }), tracked(4702, { stackReview: "REVIEW_REQUIRED" }, 4701)];
  assert.deepEqual(mergeBlockers(prs[1]!), ["A missing approval"]);
  assert.deepEqual(merges(prs), [4701], "the one below still asks for its merge");
  assert.equal(mergeReady(prs[1]!, workspace({ prs })), false);
  assert.equal(prRow(workspace({ prs }), prs[1]!).mergeable, false);
  prs[1] = tracked(4702, { stackReview: "APPROVED" }, 4701);
  assert.deepEqual(mergeBlockers(prs[1]!), []);
  assert.deepEqual(merges(prs), [4702], "approved: one Merge for both, as before");
});

test("a-pr-sits-in-one-section: an unknown review never asks for a merge, and never blocks one that worked", () => {
  const alone = [tracked(4702, { stackReview: "UNKNOWN" }, null)];
  assert.deepEqual(merges(alone), []);
  assert.deepEqual(heldMerges(workspace({ prs: alone })), []);
  assert.equal(prRow(workspace({ prs: alone }), alone[0]!).mergeable, false);
  assert.deepEqual(mergeBlockers(alone[0]!), [], "the Pull requests page's merge into the branch below still runs");
});

test("a-pr-sits-in-one-section: the stack's review only ever adds a wait", () => {
  // Graphite's own readiness and GitLab's approvals are theirs: nothing that waited may merge because of this field.
  const graphite = (o: Partial<Snapshot>) => mergeBlockers(tracked(4702, { prWorkflow: "graphite", graphiteMergeStatus: "READY_TO_MERGE", ...o }, 4701));
  assert.deepEqual(graphite({ stackReview: "APPROVED" }), graphite({}));
  for (const reviewDecision of ["CHANGES_REQUESTED", "REVIEW_REQUIRED", "APPROVED", ""]) {
    const before = mergeBlockers(tracked(4702, { reviewDecision }, 4701));
    for (const stackReview of ["APPROVED", "REVIEW_REQUIRED", "UNKNOWN"] as const) for (const b of before) assert.ok(mergeBlockers(tracked(4702, { reviewDecision, stackReview }, 4701)).includes(b), `${reviewDecision}/${stackReview} keeps "${b}"`);
  }
  assert.equal(landedReview("none", false), "none");
  assert.equal(landedReview(null, true), "approved");
});

test("a-pr-sits-in-one-section: a label queue still takes a stacked PR before it is approved, and only the ask waits", () => {
  const queue = { kind: "label" as const, label: "merge", from: "setting" as const };
  const prs = [tracked(4701, { reviewDecision: "APPROVED", queue }), tracked(4702, { stackReview: "REVIEW_REQUIRED", queue }, 4701)];
  assert.deepEqual(mergeBlockers(prs[1]!), []);
  assert.deepEqual(merges(prs), [4701]);
});
