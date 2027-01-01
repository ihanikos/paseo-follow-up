import { clipText } from "../shared/clip-text";
import { isBotActor } from "../shared/bot";
import { randomUUID } from "node:crypto";
import { CHECK_COUNTS, CHECK_SOURCE, checkName, checkVerdict, latestChecks, pastPage } from "../shared/latest-checks";
import { readFile } from "node:fs/promises";
import type { RerunTarget } from "./pr-actions";
import { lineNow } from "./line-moves";
import { changedFiles, MOVED_FILES, sameFile, sameSpot, type Diff, type PageFile } from "./same-changes";
import { withGithub } from "./github-usage";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { cacheAge } from "../shared/cache-age";
import { isGithubOff } from "../shared/github-setup";
import { MAX_IMAGE_BYTES } from "../shared/images";
import { GITHUB_IMAGE_HOSTS, PrImages, SIGNED_FRESH_MS, SIGNED_HOSTS, IMAGE_LIMIT_MS, fetchPublicImage, imageDataUrl, pairImages } from "./pr-images";
import { linkbacksOf, prTextLinks } from "./pr-text-links";
import { UnsettledError } from "./github-api";
import type { Tails, ThreadTail } from "./pr-answers";
import { mergedKey, samePrKey, changeNoun, forgeOf, gitlabUpload, gitlabUploadOfUrl, githubIssueUrl, isGithubRepo, NOT_ARCHIVED, parsePrKey, prKeyOf, refOf, prRef } from "../shared/forge";
import type { Pr } from "../shared/model";
import { checkSections, filtersChanged } from "../shared/pr-sections";
import {
  BATCH_ACTIONS, tagsPr, EMPTY_SECTIONS, FILES_PAGE, FILE_CHANGES, REPLY_MAX, THREAD_COMMENTS, THREADS_PAGE, REVIEWS_PAGE, REVIEW_BODY_MAX, batchPlan, buildInbox, inboxInputOf, mineOf, prKey, prSectionsSchema, threadRefusal, threadWhere,
  type BatchKind, type BatchPlan, type InboxPr, type PrSections, type Reviewer, type PrInboxView, type PrDetail, type PrFile, type PrPatch, type PrCheck, type ReviewThread, type SubmittedReview, type ThreadAction, type ThreadPlan,
  needsYourReview, patchLines, PATCH_LINES,
} from "../shared/pr-inbox";
import { AGENTS_ASK, type ReviewComments } from "../shared/pr-workflow";
import { blockedByDesign, coveredBelow, hasLabel, inQueue, labelQueue, NO_QUEUE, queueCheckOf, queueEventsOf, queueStuck, resolveQueue, splitQueueCheck, statusOnly, type RepoQueue } from "../shared/merge-queue";
import type { QueueNext } from "./queue-next";
import { withQueueRead, type QueuedPr, type QueueReads } from "./queue-reads";
import { inboxQueueState, mergesStack } from "../shared/pr-inbox";
import type { Actor } from "../shared/actor";
import { WriteBehind } from "./write-behind";
import { addsNames, afterReview, afterWrite, writeSlot, WRITE_KEEP_MS } from "../shared/pr-undo";
import { MERGED_BASE_FIELDS, mergedBase } from "../shared/pr-actions";
import type { InboxAction } from "./pr-actions";
import { PR_ISSUES_MAX, linearHome, prIssueLinks, type LinkedFile, type PrIssueLink } from "../shared/linked";
import { changeRequestAnswer } from "../shared/pr-ownership";
import { APPROVAL_RULES, approvalRule, approvalsGiven, type ApprovalRule } from "./pr-approvals";
import { baseOf, pendingOf, REBASED } from "./pr-review";
import { ALL_PATCH_LINES } from "../shared/diff-rows";
import { changedRanges, highlightPatch } from "../shared/highlight";
import { openedRanges, patchFits, unfoldPatch, type LineRange } from "./unfold";
import { REVIEW_STATE, type PendingReview, type ReviewEvent } from "../shared/pr-review";
import { lastAsked as askedNow, mergeAsked, repoKey, reviewerConfig } from "../shared/reviewers";
import { keysFromBranch } from "../shared/about";
import { nameStacks } from "../shared/stack-name";
import { ownAsked, type LastAsked } from "../shared/reviewer-preset";

/**
 * The Pull requests page's reads (docs/prs.md#the-pull-requests-page). One GraphQL request per gh account holds every
 * open PR the developer is on, their merged ones of the last day, the review-requested keys and one alias per custom
 * section (2 points measured). With the feature on, the last search is kept on disk (`pr-inbox-cache.json`) and the
 * worker keeps it warm every BADGE_MS (invariant 398, `the-pr-page-opens-on-its-last-list`), so the page draws its last
 * list at once, even right after a restart; with the feature off nothing is read or kept warm.
 */

type Node = Record<string, any>;
/**
 * The page's Rerun failed checks target for one row (invariant 476): its failed checks and the required ones cancelled
 * with nothing newer (invariant 855), counted as `refuseWhy` offers the action and `rerunTarget` builds it for a workspace.
 */
export function pageRerunTarget(key: string, head: string, p: InboxPr) {
  const cancelled = p.checks.cancelledNames ?? [];
  return { key, repo: p.repo, number: p.number, head, state: p.state, failed: p.checks.failed + cancelled.length, failedNames: [...p.checks.failedNames, ...cancelled], canWrite: p.canMerge };
}
/** A tracked PR's checks from its workspace's stored read: failed ones, and required ones cancelled with nothing newer (invariant 855). */
export type TrackedChecks = { head: string; failed: string[]; cancelled?: string[] };
export type AccountApi = { accounts(): Promise<string[]>; graphqlAs?(account: string | null, query: string, variables: Record<string, unknown>): Promise<Node> };
/** `rest` reads a REST path (a patch page, invariant 331); the real one is server/github-api.ts's. */
export type RepoApi = { graphql(repo: string, query: string, variables: Record<string, string>): Promise<Node>; rest?(repo: string, path: string): Promise<unknown> };

/** The longest a settle read waits on the queued batches before it answers with what it has. */
export const SETTLE_MAX_MS = 20_000;
/** A fresh read while the page is open: the engine's settled-PR cadence. */
export const OPEN_MS = 60_000;
/** The badge's read, and the worker's warm read while the feature is on (invariant 398). */
export const BADGE_MS = 10 * 60_000;
/** Read marks older than this, for a PR no longer on the page, are pruned. */
const SEEN_KEEP_MS = 30 * 24 * 3600_000;
/** Below this share of the account's limit the page stops reading until GitHub's reset (invariant 60's reserve). */
const RESERVE = 0.2;
/** The open page's own: what the developer looks at goes on after the badge's and the warm reads have stopped (invariant 1533). */
const PAGE_RESERVE = 0.1;
/** Under both, the PRs opened in the last LOOKED_MS, at most LOOKED_MAX, are still read every OPEN_MS. */
const LOOKED_MS = 10 * 60_000, LOOKED_MAX = 3;
/** The last search on disk (invariant 398): its copy and each account's last answer, for these accounts and sections. */
const SAVED_FILE = "pr-inbox-cache.json";
/** How long the saved copy waits for gh's account list before it shows, checked when the list arrives (invariant 398). */
const ACCOUNTS_WAIT_MS = 150;
const savedSchema = z.object({ v: z.literal(1), sig: z.string(), cache: z.record(z.string(), z.any()), replies: z.record(z.string(), z.any()) });
type Saved = z.infer<typeof savedSchema>;
/** Whose list a copy is: the gh accounts searched and the custom sections' filters. Another of either drops it. */
export const savedSig = (accounts: readonly (string | null)[], customs: readonly { id: string; filter: string }[]) =>
  JSON.stringify({ accounts: accounts.map(a => a ?? "").sort(), customs: customs.map(c => [c.id, c.filter]) });
export { SIGNED_HOSTS } from "./pr-images";



/** The approvals a PR that needs review still lacks (InboxPr `needs`), or null when GitHub doesn't tell or counts them another way. `trunk`: its stack's rule (stackRules), for a base with none of its own, where GitHub sends no decision at all (null). */
export function approvalsLeft(n: Node, trunk: ApprovalRule | null = null): NonNullable<InboxPr["needs"]> | null {
  const rule = n.reviewDecision === "REVIEW_REQUIRED" ? approvalRule(n) ?? trunk : n.reviewDecision ? null : trunk; if (!rule) return null;
  const left = rule.asked - approvalsGiven(n.latestReviews?.nodes ?? []);
  return left > 0 ? { left, ...(rule.owners ? { owners: true } : {}) } : null;
}
/**
 * GitHub gives no approvals rule for a PR based on another PR's branch. The other PRs of the same read do: down the
 * stack to the branch it lands on, then what a PR into that branch says. A stack that goes on past this read lands on
 * the default branch, as far as anyone can tell.
 */
export function stackRules(nodes: readonly Node[]): (n: Node) => ApprovalRule | null {
  const rules = new Map<string, ApprovalRule>(), byHead = new Map<string, Node>();
  const at = (n: Node, branch: unknown) => `${n?.repository?.nameWithOwner}:${branch}`;
  for (const n of nodes) {
    const rule = approvalRule(n); if (rule) rules.set(at(n, n.baseRefName), rule);
    if (n?.state === "OPEN") byHead.set(at(n, n.headRefName), n);
  }
  return n => {
    if (n.state !== "OPEN" || baseOpenPr(n) === null) return null;
    const seen = new Set<Node>(); let low = n;
    for (let below: Node | undefined; baseOpenPr(low) !== null && (below = byHead.get(at(low, low.baseRefName))) && !seen.has(below); low = below) seen.add(below);
    return rules.get(at(low, baseOpenPr(low) === null ? low.baseRefName : low.repository.defaultBranchRef.name)) ?? null;
  };
}
/** `queueEvents` reads the review requests and the pushes too (`waitingSince`): GitHub charges per list, and one more of them made a full page cost a point more. */
const TIMELINE_READ = 90;
const PR_FIELDS = `
  number title url state isDraft createdAt updatedAt mergedAt additions deletions changedFiles baseRefName headRefName headRefOid
  author { login ... on User { name } }
  repository { nameWithOwner viewerPermission defaultBranchRef { name } mergeQueue { id } queueLabels: labels(first: 10, query: "queue") { nodes { name description } } }
  baseRef { ${APPROVAL_RULES} associatedPullRequests(first: 5, states: [OPEN]) { nodes { number state } } ${MERGED_BASE_FIELDS} }
  reviewDecision mergeStateStatus mergeable isInMergeQueue autoMergeRequest { enabledAt }
  mergeQueueEntry { position state }
  queueEvents: timelineItems(last: ${TIMELINE_READ}, itemTypes: [PULL_REQUEST_COMMIT, REVIEW_REQUESTED_EVENT, READY_FOR_REVIEW_EVENT, ADDED_TO_MERGE_QUEUE_EVENT, REMOVED_FROM_MERGE_QUEUE_EVENT, LABELED_EVENT, UNLABELED_EVENT]) { nodes { __typename ... on ReviewRequestedEvent { createdAt requestedReviewer { ... on User { login } ... on Team { combinedSlug } } } ... on ReadyForReviewEvent { createdAt } ... on PullRequestCommit { commit { committedDate } } ... on AddedToMergeQueueEvent { createdAt } ... on RemovedFromMergeQueueEvent { createdAt reason } ... on LabeledEvent { createdAt label { name } actor { __typename } } ... on UnlabeledEvent { createdAt label { name } actor { __typename } } } }
  commits(last: 1) { nodes { commit { committedDate statusCheckRollup { contexts(first: 50) { ${CHECK_COUNTS} nodes {
    __typename ... on CheckRun { name status conclusion title detailsUrl databaseId startedAt ${CHECK_SOURCE} } ... on StatusContext { context state description targetUrl } } } } } } }
  reviewRequests(first: 20) { nodes { requestedReviewer { __typename ... on User { login name } ... on Team { combinedSlug } ... on Bot { login } } } }
  latestReviews(first: 20) { nodes { state authorCanPushToRepository submittedAt commit { oid } author { __typename login ... on User { name } } } }
  reviewThreads(first: 50) { totalCount pageInfo { hasNextPage endCursor } nodes { id isResolved } }
  labels(first: 20) { nodes { name } }`;

/**
 * Since when a PR waits for the developer's review: the newest request to them, or to `team`. Without one GitHub tells,
 * since it opened or left draft. Once they reviewed, since what came first after that: a new request, or the author's
 * next push; before either, it doesn't wait. A push alone never starts the wait again. Null too where events that decide it weren't read.
 */
export function waitingSince(n: Node, me: (login: unknown) => boolean, team: string | null, reviewedAt: number | null): number | null {
  const events: Node[] = n.queueEvents?.nodes ?? [], newest = (at: number[]) => at.length ? Math.max(...at) : null;
  const asks = events.filter(e => e?.__typename === "ReviewRequestedEvent" && (me(e.requestedReviewer?.login) || !!team && `@${e.requestedReviewer?.combinedSlug}` === team)).map(e => ms(e.createdAt)), asked = newest(asks);
  // Its earlier events weren't read: a request may be among them, so no start is made up.
  if (asked === null && events.length >= TIMELINE_READ && reviewedAt === null) return null;
  if (reviewedAt === null) return asked ?? newest([n.createdAt, ...events.filter(e => e?.__typename === "ReadyForReviewEvent").map(e => e.createdAt)].map(ms).filter(Boolean));
  // The same after a review, unless what was read goes back to it.
  if (events.length >= TIMELINE_READ && !events.some(e => { const at = ms(e?.createdAt ?? e?.commit?.committedDate); return at > 0 && at <= reviewedAt; })) return null;
  const after = [...asks, ...events.map(e => ms(e?.commit?.committedDate))].filter(at => at > reviewedAt);
  return after.length ? Math.min(...after) : null;
}

const KEY_FIELDS = "nodes { ... on PullRequest { number repository { nameWithOwner } } }";
const ID_FIELDS = "nodes { ... on PullRequest { id number repository { nameWithOwner } } }";

/**
 * Invariant 400 `a-heavy-account-never-times-out`: the search asks ids only, and each PR's own fields come by id in
 * requests of at most DETAIL_CHUNK PRs. One search carrying ~100 PRs' checks, threads and reviews ran into GitHub's
 * 10 s GraphQL timeout about every other read on a heavy account; a chunk of 20 reads in about 2 s.
 */
export const DETAIL_CHUNK = 20;
export const detailsQuery = `query($ids: [ID!]!) {
  rateLimit { cost remaining limit resetAt }
  nodes(ids: $ids) { ... on PullRequest { id ${PR_FIELDS} } }
}`;
/**
 * Invariant 1516 `a-refresh-pays-for-open-threads-only`: who began and who last wrote in each unresolved thread, by the
 * thread's id. GitHub charges for the threads a request may hold, not for those it finds: asked inside each PR (up to
 * 50 threads, two authors each) they were 20 of the 22 points that 20 PRs cost. A resolved thread's are never used.
 */
export const THREADS_CHUNK = 100; // the most GitHub reads by id in one request
export const threadsByIdQuery = `query($ids: [ID!]!) {
  rateLimit { cost remaining limit resetAt }
  nodes(ids: $ids) { ... on PullRequestReviewThread { id first: comments(first: 1) { nodes { author { login } } } comments(last: 1) { nodes { createdAt author { login } } } } }
}`;

/** The threads past a PR's first page, asked only for a PR that has more; `authors` for a read that asks for them nowhere else. */
export const restThreadsQuery = (authors: boolean) => `query($id: ID!, $after: String!) { rateLimit { cost } node(id: $id) { ... on PullRequest {
  reviewThreads(first: ${authors ? THREADS_PAGE : THREADS_CHUNK}, after: $after) { pageInfo { hasNextPage endCursor } nodes { id isResolved${authors ? " first: comments(first: 1) { nodes { author { login } } } comments(last: 1) { nodes { createdAt author { login } } }" : ""} } } } } }`;
/** Pages read past the first at most, so a reply that never ends does: 2,000 threads (`authors` reads half a page each). */
const REST_PAGES = 20;
/**
 * A PR's threads whole: "3/4 resolved" counts every thread, and one open thread past the first page still puts the PR
 * in its section. A page that fails comes back as `failure`, more pages than `pages` as `stopped` (reading again
 * wouldn't help); the threads not read are the last read's (`was`).
 */
export async function wholeThreads(pr: Node, ask: (variables: Record<string, string>) => Promise<Node>, was?: Node, pages = REST_PAGES): Promise<{ cost: number; failure: unknown; stopped?: Error }> {
  const first = pr?.reviewThreads; let page = first?.pageInfo, cost = 0;
  if (!page?.hasNextPage || typeof pr.id !== "string") return { cost, failure: null };
  const nodes: Node[] = [...first.nodes ?? []];
  const partly = () => {
    const seen = new Set(nodes.map(t => t?.id));
    pr.reviewThreads = { ...first, nodes: [...nodes, ...(was?.reviewThreads?.nodes ?? []).filter((t: Node) => t?.id && !seen.has(t.id))].slice(0, first.totalCount) };
  };
  try {
    for (let i = 0; i < pages && page?.hasNextPage; i++) {
      const r = await ask({ id: pr.id, after: String(page.endCursor ?? "") });
      cost += Number(r?.data?.rateLimit?.cost) || 0;
      const got = r?.data?.node?.reviewThreads;
      if (!Array.isArray(got?.nodes)) throw new Error(firstError(r) ?? "GitHub didn't return some review threads");
      nodes.push(...got.nodes); page = got.pageInfo;
    }
    if (page?.hasNextPage) { partly(); return { cost, failure: null, stopped: new Error("A pull request has more review threads than Follow-up reads") }; }
    pr.reviewThreads = { ...first, pageInfo: page, nodes };
    return { cost, failure: null };
  } catch (failure) {
    partly();
    return { cost, failure };
  }
}

/**
 * A PR's description, its rendered HTML (signed image links), the first page of review threads (invariant 329) and
 * the first page of changed files (invariant 331), in one request: still 1 point. The number is written into the
 * query, never a variable: `RepoApi.graphql` sends every variable as a string (`gh api -f`, and the REST client the
 * same values), and GitHub refuses "631" for an `Int!`.
 */
export const detailQuery = (number: number) => `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { pullRequest(number: ${Math.trunc(number)}) { id body bodyHTML headRefOid headRefName viewerDidAuthor
  linkbacks: comments(first: 5) { nodes { author { __typename login } body } }
  reviews(states: [PENDING], first: 5) { nodes { id body viewerDidAuthor comments(last: 100) { totalCount nodes { id body } } } }
  submitted: reviews(states: [APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED], last: ${REVIEWS_PAGE}) { nodes { id body bodyHTML state url submittedAt author { login ... on User { name } } } }
  reviewThreads(first: ${THREADS_PAGE}) { ${THREAD_FIELDS} }
  files(first: ${FILES_PAGE}) { ${FILE_FIELDS} }
  ${REBASED}
  ${FACT_FIELDS}
  ${ROW_FIELDS} } } }`;
/**
 * The list row's own fields (PR_FIELDS) in the description's request (invariant 462, `a-pr-link-opens-its-page`), so a
 * PR the list doesn't show (opened from a link anywhere in Follow-up) draws the same pane: its title, state, checks,
 * reviewers and merge state. Two of its connections are aliased, since the request already asks `commits` and
 * `reviewThreads` with other arguments; `rowNode` puts them back under their own names for `parsePrNode`.
 */
const ROW_FIELDS = PR_FIELDS.replace("commits(last: 1)", "rowCommits: commits(last: 1)").replace(/\n\s*reviewThreads\(first: 50\)[^\n]*/, "");
/**
 * The detail's reply as a list node: the row's checks from their alias, and its thread facts from the threads the
 * request already reads (first and last comment of each; a second threads connection doubled the request's cost to 2
 * points, measured 12-14 with rateLimit { cost }).
 */
export const rowNode = (pr: Node): Node => ({ ...pr, commits: pr.rowCommits, reviewThreads: pr.reviewThreads && {
  totalCount: pr.reviewThreads.totalCount, pageInfo: pr.reviewThreads.pageInfo,
  nodes: (pr.reviewThreads.nodes ?? []).map((t: Node) => { const c = t?.comments?.nodes ?? []; return { isResolved: !!t?.isResolved, first: { nodes: c.slice(0, 1) }, comments: { nodes: c.slice(-1) } }; }),
} });
/** GitHub's PR state as the detail keeps it: a closed PR has a title and a state, but no list row. */
const stateOf = (s: unknown): "OPEN" | "MERGED" | "CLOSED" | undefined => s === "OPEN" || s === "MERGED" || s === "CLOSED" ? s : undefined;
/** Checks the pane reads at most; the rest are a count and View all opens the forge's Checks tab. */
export const CHECKS_PAGE = 100;
/**
 * The facts column's fields (invariant 376): assignees, the issues the PR closes and up to CHECKS_PAGE checks on its head. They
 * ride the pane's request, which still costs 1 point (measured 12-09 with rateLimit { cost }: 1 before, 1 after).
 */
const FACT_FIELDS = `assignees(first: 10) { nodes { login name } }
  closingIssuesReferences(first: ${PR_ISSUES_MAX}) { nodes { number title url state repository { nameWithOwner } } }
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: ${CHECKS_PAGE}) { totalCount nodes {
    __typename ... on CheckRun { name status conclusion detailsUrl databaseId startedAt ${CHECK_SOURCE} } ... on StatusContext { context state targetUrl } } } } } } }`;

/** The facts the pane's read carries (invariant 376), in the shapes PrDetail keeps. */
export function factsOf(pr: Node, queue: RepoQueue | null = null): Pick<PrDetail, "assignees" | "checks" | "checksTotal"> & { closing: PrIssueLink[] } {
  const assignees = (pr.assignees?.nodes ?? []).filter((a: Node) => a?.login).map((a: Node) => ({ login: String(a.login), ...(a.name ? { name: String(a.name) } : {}) }));
  const closing: PrIssueLink[] = (pr.closingIssuesReferences?.nodes ?? []).filter((i: Node) => i?.repository?.nameWithOwner && i.number).map((i: Node) => ({
    kind: "issue" as const, key: prKeyOf(String(i.repository.nameWithOwner), Number(i.number)), title: i.title ? String(i.title) : null, url: i.url ? String(i.url) : null,
    status: i.state === "CLOSED" ? "Closed" : "Open", tone: i.state === "CLOSED" ? "done" as const : "active" as const,
  }));
  const rollup = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts;
  // The newest run of each check only (invariant 497); the total drops the superseded runs too.
  const split = splitQueueCheck<Node>(rollup?.nodes ?? [], queue);
  const nodes = latestChecks<Node>(split.checks);
  // A queued PR's head has its queue's check, listed or not: past this page it still isn't one of the PR's.
  const past = labelQueue(queue) && queue.check && !split.queue.length && (Number(rollup?.totalCount) || 0) > (rollup?.nodes?.length ?? 0) && hasLabel((pr.labels?.nodes ?? []).map((l: Node) => String(l?.name ?? "")), queue.label) ? 1 : 0;
  const dropped = (rollup?.nodes?.length ?? 0) - nodes.length + past;
  const checks: PrCheck[] = nodes.map((c: Node) => {
    // A cancelled run shows with the skipped ones: never failed (invariant 855).
    const verdict = checkVerdict(c);
    const kind: PrCheck["state"] = verdict === "cancelled" ? "skipped" : verdict;
    const url = c.detailsUrl ?? c.targetUrl;
    return { name: String(c.name ?? c.context ?? "check"), state: kind, url: typeof url === "string" && /^https:\/\//.test(url) ? url : null };
  });
  return { assignees, closing: [...closing, ...linkbacksOf(pr.linkbacks?.nodes ?? [])], checks, checksTotal: Math.max(checks.length, (Number(rollup?.totalCount) || 0) - dropped) };
}

/** What a chunk of PRs costs, with its share of the open threads' authors: 2 points measured, and one to spare. */
const CHUNK_POINTS = 3;
/** What the authors of THREADS_CHUNK open threads cost; how many there are is the last read's count. */
const THREADS_POINTS = 2;

/** The search: open PRs and merged ones since `since` (ids only, invariant 400), the review-requested keys and each custom section's keys. */
export function searchQuery(customs: readonly { id: string; filter: string }[]): string {
  const custom = customs.map((c, i) => `c${i}: search(type: ISSUE_ADVANCED, query: $c${i}, first: 100) { ${KEY_FIELDS} }`).join("\n  ");
  const vars = customs.map((_, i) => `, $c${i}: String!`).join("");
  return `query($open: String!, $merged: String!, $requested: String!${vars}) {
  viewer { login }
  rateLimit { cost remaining limit resetAt }
  open: search(type: ISSUE_ADVANCED, query: $open, first: 100) { ${ID_FIELDS} }
  merged: search(type: ISSUE_ADVANCED, query: $merged, first: 30) { ${ID_FIELDS} }
  requested: search(type: ISSUE_ADVANCED, query: $requested, first: 100) { ${KEY_FIELDS} }
  ${custom}
}`;
}
export function searchVariables(customs: readonly { filter: string }[], since: number): Record<string, string> {
  const day = new Date(since).toISOString().slice(0, 10);
  return {
    open: `is:pr is:open ${NOT_ARCHIVED.github} (author:@me OR review-requested:@me OR reviewed-by:@me OR assignee:@me)`,
    merged: `is:pr is:merged author:@me merged:>=${day}`,
    requested: `is:pr is:open ${NOT_ARCHIVED.github} review-requested:@me`,
    ...Object.fromEntries(customs.map((c, i) => [`c${i}`, `is:pr is:open ${NOT_ARCHIVED.github} ${c.filter}`])),
  };
}

/** What a row says when GitHub blocks it and neither review nor conflict is why. */
const RULES_BLOCK = "Required checks or rules";
const keyOf = (n: Node) => n?.repository?.nameWithOwner && n?.number ? prKeyOf(n.repository.nameWithOwner, n.number) : null;
const ms = (s: unknown) => typeof s === "string" ? Date.parse(s) || 0 : 0;

/** The open PR whose branch this one is based on. Never for the default branch, which a release PR can have as its head. */
const baseOpenPr = (n: Node): number | null => {
  const trunk = n.repository?.defaultBranchRef?.name;
  if (!trunk || n.baseRefName === trunk) return null;
  return (n.baseRef?.associatedPullRequests?.nodes ?? []).find((p: Node) => typeof p?.number === "number" && p.number !== n.number && p.state === "OPEN")?.number ?? null;
};

/** An unresolved thread whose authors GitHub didn't give: whose turn it is there isn't known. */
const threadUnread = (t: Node): boolean => !!t && !t.isResolved && !t.comments;
/** When the change request that stands on a PR was sent. */
const asksAt = (n: Node): number => Math.max(0, ...(n?.latestReviews?.nodes ?? []).map((r: Node) => r?.state === "CHANGES_REQUESTED" ? ms(r.submittedAt) : 0));
/**
 * A PR with such a thread says whose turn it is as its row did before, never a guess; its counts are the new read's. An
 * answer stays only for the change request it answered (`sameAsk`, from `threadAuthors`), never for a newer one.
 */
function keepTurn(p: InboxPr, n: Node, was: InboxPr | undefined): InboxPr {
  if (!was || !(n.reviewThreads?.nodes ?? []).some(threadUnread)) return p;
  return { ...p, threads: { ...p.threads, fromOthers: p.threads.fromOthers || was.threads.fromOthers }, ...(!p.answered && was.answered && n.sameAsk && p.decision === was.decision && p.headSha === was.headSha ? { answered: was.answered } : {}) };
}

/**
 * One search node as the page's PR. `queue`: what is known of its repository's label queue (invariant 1234), whose own
 * check is its line, never one of the PR's checks. Logins are the developer's own (every gh account); `requested` the keys asked of them.
 */
export function parsePrNode(n: Node, logins: readonly string[], requested: ReadonlySet<string>, queue: RepoQueue | null = null, stackRule: ReturnType<typeof stackRules> = () => null): InboxPr | null {
  const key = keyOf(n); if (!key) return null;
  // A closed PR has no row (closed-prs-are-settled): the page lists open and merged PRs, and a closed one never reads as open.
  if (n.state === "CLOSED") return null;
  const me = (login: unknown) => typeof login === "string" && logins.some(l => l.toLowerCase() === login.toLowerCase());
  const commit = n.commits?.nodes?.[0]?.commit;
  const split = splitQueueCheck<Node>(commit?.statusCheckRollup?.contexts?.nodes ?? [], queue);
  const queueCheck = n.state === "OPEN" ? queueCheckOf(latestChecks<Node>(split.queue, checkName).at(-1)) : null;
  const contexts: Node[] = latestChecks<Node>(split.checks);
  let passed = 0, failed = 0, running = 0; const failedNames: string[] = []; const cancelledRuns: string[] = [];
  // One rule for every reader (`checkVerdict`, invariant 855): a cancelled run counts as nothing, never as failed.
  for (const c of contexts) {
    const verdict = checkVerdict(c);
    if (verdict === "running") running++;
    else if (verdict === "failed") { failed++; failedNames.push(c.name ?? c.context ?? "check"); }
    else if (verdict === "cancelled") cancelledRuns.push(c.name ?? c.context ?? "check");
    else passed++;
  }
  // The checks past this page, by GitHub's own counts: they have no names here, but the row still says failed or running.
  const past = pastPage(commit?.statusCheckRollup?.contexts);
  // One of those running can be the queue's own check (invariant 1234): a labelled PR whose queue has none on this page.
  if (past.running && labelQueue(queue) && queue.check && !split.queue.length && hasLabel((n.labels?.nodes ?? []).map((l: Node) => String(l?.name ?? "")), queue.label)) past.running--;
  failed += past.failed; running += past.running;
  const author = n.author?.login ?? "ghost";
  const reviewers: Reviewer[] = [];
  for (const r of n.reviewRequests?.nodes ?? []) {
    const who = r.requestedReviewer; if (!who) continue;
    if (who.__typename === "Team") reviewers.push({ login: `@${who.combinedSlug}`, team: true, state: "waiting" });
    else if (who.login && who.login !== author) reviewers.push({ login: who.login, ...(who.name ? { name: who.name } : {}), ...(isBotActor(who) ? { bot: true } : {}), state: "waiting" });
  }
  let yourReview: InboxPr["yourReview"] = null;
  for (const r of n.latestReviews?.nodes ?? []) {
    const login = r.author?.login; if (!login || login === author) continue;
    const state = r.state === "APPROVED" ? "approved" : r.state === "CHANGES_REQUESTED" ? "changes" : r.state === "COMMENTED" ? "commented" : null;
    if (!state) continue;
    if (me(login)) yourReview = { state, at: ms(r.submittedAt) };
    if (!reviewers.some(x => x.login === login)) reviewers.push({ login, ...(r.author?.name ? { name: r.author.name } : {}), ...(isBotActor(r.author) ? { bot: true } : {}), state });
  }
  const threads = n.reviewThreads?.nodes ?? [];
  const resolved = threads.filter((t: Node) => t.isResolved).length;
  const fromOthers = threads.some((t: Node) => !t.isResolved && !threadUnread(t) && !me(t.comments?.nodes?.[0]?.author?.login));
  const mine = me(author);
  const ownRequest = (n.reviewRequests?.nodes ?? []).some((r: Node) => me(r.requestedReviewer?.login));
  const team = reviewers.find(r => r.team)?.login ?? null;
  const queueEvents = queueEventsOf(n.queueEvents?.nodes ?? []);
  const waits = !mine && (ownRequest || requested.has(key)) ? waitingSince(n, me, ownRequest ? null : team, (yourReview as InboxPr["yourReview"])?.at ?? null) : null;
  const merge = n.mergeStateStatus;
  // Invariant 383: whether the developer answered the change request, by the same rule the repairs read.
  const asks = (n.latestReviews?.nodes ?? []).filter((r: Node) => r.state === "CHANGES_REQUESTED" && typeof r.submittedAt === "string").sort((a: Node, b: Node) => ms(b.submittedAt) - ms(a.submittedAt));
  const answer = mine && n.reviewDecision === "CHANGES_REQUESTED" ? changeRequestAnswer({
    mine: true, reviewDecision: n.reviewDecision, head: String(n.headRefOid ?? ""),
    changesRequested: asks[0] ? { at: asks[0].submittedAt, commit: asks[0].commit?.oid ?? null, by: asks[0].author?.login ?? null } : null,
    reviewers: { requested: (n.reviewRequests?.nodes ?? []).flatMap((r: Node) => typeof r.requestedReviewer?.login === "string" ? [r.requestedReviewer.login] : []) },
    threads: threads.filter((t: Node) => !t.isResolved).map((t: Node, i: number) => {
      // Unread, it counts as the reviewer's own and unanswered: a change request never reads as answered on a guess.
      const by = threadUnread(t) ? asks[0]?.author?.login : t.first?.nodes?.[0]?.author?.login;
      return { id: String(i), updatedAt: "", ...(typeof by === "string" ? { by } : {}), ...(me(by) ? { own: true } : {}), ...(me(t.comments?.nodes?.[0]?.author?.login) ? { answered: true, ...(typeof t.comments.nodes[0].createdAt === "string" ? { answeredAt: t.comments.nodes[0].createdAt } : {}) } : {}) };
    }),
  }) : null;
  // A thread nobody read (a page failed, or the PR is past REST_PAGES) may be the one still to answer.
  const answered = answer === "replied" && n.reviewThreads?.pageInfo?.hasNextPage && threads.length < Number(n.reviewThreads.totalCount) ? null : answer;
  const decision = n.reviewDecision === "APPROVED" ? "approved" : n.reviewDecision === "CHANGES_REQUESTED" ? "changes" : n.reviewDecision === "REVIEW_REQUIRED" ? "required" : "none";
  const needs = approvalsLeft(n, stackRule(n));
  const blockedBy = merge === "BLOCKED" ? decision === "required" ? "Needs review" : decision === "changes" ? "Changes requested" : RULES_BLOCK : undefined;
  const pushedAt = ms(commit?.committedDate) || ms(n.updatedAt);
  return {
    repo: n.repository.nameWithOwner, number: n.number, title: String(n.title ?? ""), url: String(n.url ?? ""),
    author: { login: author, name: n.author?.name || author },
    state: n.state === "MERGED" ? "MERGED" : "OPEN", draft: !!n.isDraft,
    baseRef: String(n.baseRefName ?? ""), headRef: String(n.headRefName ?? ""), headSha: String(n.headRefOid ?? ""),
    // Its base is a merged PR's branch (invariant 1014): the one rule GitHub's full read uses too.
    ...(() => { const dead = n.state === "OPEN" ? mergedBase(n, n.repository?.defaultBranchRef?.name) : null; return dead ? { baseMerged: dead } : {}; })(),
    ...(() => { const on = n.state === "OPEN" ? baseOpenPr(n) : null; return on ? { basePr: on } : {}; })(),
    pushedAt, updatedAt: ms(n.updatedAt) || pushedAt, ...(n.mergedAt ? { mergedAt: ms(n.mergedAt) } : {}),
    additions: Number(n.additions) || 0, deletions: Number(n.deletions) || 0, files: Number(n.changedFiles) || 0,
    threads: { resolved, total: Number(n.reviewThreads?.totalCount) || threads.length, fromOthers },
    reviewers, requested: mine ? null : ownRequest ? "you" : requested.has(key) ? team ?? "you" : null,
    yourReview: mine ? null : yourReview, ...(waits ? { waitsSince: waits } : {}),
    decision, ...(needs ? { needs } : {}), ...(answered ? { answered } : {}),
    checks: { state: failed ? "failed" : running ? "running" : passed ? "passed" : "none", passed, failed, running, failedNames, ...(cancelledRuns.length ? { cancelledRuns: cancelledRuns.slice(0, 50) } : {}) },
    mergeable: n.mergeable === "CONFLICTING" || merge === "DIRTY" ? "conflicts" : merge === "BEHIND" ? "behind" : merge === "CLEAN" || merge === "HAS_HOOKS" || merge === "UNSTABLE" ? "clean" : "blocked",
    ...(blockedBy ? { blockedBy } : {}),
    canMerge: ["WRITE", "MAINTAIN", "ADMIN"].includes(n.repository.viewerPermission),
    // GitHub lets Triage and up request reviews ("Request pull request reviews" in its repository roles), Read not.
    canRequest: ["TRIAGE", "WRITE", "MAINTAIN", "ADMIN"].includes(n.repository.viewerPermission),
    autoMerge: !!n.autoMergeRequest, inQueue: !!n.isInMergeQueue,
    labels: (n.labels?.nodes ?? []).map((l: Node) => String(l.name)),
    // The merge queue (invariant 829): GitHub's, or a Graphite label candidate that `withQueues` confirms per repository.
    queue: resolveQueue({ githubQueue: !!n.repository?.mergeQueue?.id, labels: n.repository?.queueLabels?.nodes ?? null, graphite: true, found: queue }),
    ...(queueCheck ? { queueCheck } : {}),
    ...(n.mergeQueueEntry && typeof n.mergeQueueEntry.position === "number" ? { queueEntry: { position: n.mergeQueueEntry.position, state: String(n.mergeQueueEntry.state ?? "") } } : {}),
    ...(queueEvents.length ? { queueEvents } : {}),
  };
}

type Cache = {
  prs: InboxPr[]; logins: string[]; gitlabLogins?: string[]; customKeys: Record<string, string[]>; customErrors?: Record<string, string>; at: number; error: string | null; waitUntil: number | null;
  /** Which search these rows came from, the last whole one (`PrInbox.asks`; this worker's own, never saved): an outcome waits for a later one. */
  ask?: number;
  /** `waitUntil` holds background reads only: the open page still reads (PAGE_RESERVE). */
  waitBackground?: boolean;
  /** Rows of another read than `ask`'s: kept from an earlier one (a failed account, host or chunk, GitHub's reserve), or read again on their own since (`rereadTouched`), with the read they are from. This worker's own, never saved. */
  reused?: ReadonlyMap<string, number>;
  /** Read for review requests alone while the page is off: GitHub only, so the page reads again before it shows it. */
  partial?: boolean;
  /** A sections change gave the search something new to find: due on the next read, keeping its read time on screen. */
  stale?: boolean;
  /** The list was stale and GitHub's reserve held the read meant to settle that: due as soon as a read may go. */
  owed?: boolean;
  /** GitHub's own part of `error`: a read that leaves GitHub as it was keeps this, never GitLab's words. Absent in a copy saved before it. */
  githubError?: string | null;
  /** Why GitHub's part failed (the error itself), so a review-requests reader fails as it did rather than reading "none". */
  githubFailure?: unknown;
};
const githubErrorOf = (c: Cache): string | null => c.githubError === undefined ? c.error : c.githubError;
type Outcome = PrInboxView["outcomes"][string];
/** Actions that change no PR outside their stack. A label isn't one: it can put the PR in a merge queue. */
const ALONE: ReadonlySet<BatchKind> = new Set<BatchKind>(["approve", "unapprove", "ready", "draft", "add_reviewers", "remove_reviewers", "add_assignees", "remove_assignees", "rerun_checks"]);
/** The pane's assignees after a write. It has logins only: the author's name is known, for the most common case, the developer on their own PR. */
function assigneesAfter(list: PrDetail["assignees"], w: { action: BatchKind; reviewers: readonly string[] }, author?: { login: string; name?: string | null }): PrDetail["assignees"] {
  const is = (a: string, b: string) => a.toLowerCase() === b.toLowerCase(), rest = list.filter(a => !w.reviewers.some(l => is(l, a.login)));
  return addsNames(w.action) ? [...rest, ...w.reviewers.map(login => ({ login, ...(author?.name && is(author.login, login) ? { name: author.name } : {}) }))] : rest;
}
/** A queued PR the worker's stop reached before its write started (PrInbox.close). */
export const STOPPED_BEFORE = "Follow-up stopped before this ran, so nothing was sent. Try again.";

export type PrInboxDeps = {
  dir: string;
  api: AccountApi;
  repoApi: RepoApi;
  now?: () => number;
  /** The tracked workspace that owns a PR key, if any: its actions go through that workspace (invariant 327). */
  workspaceOf: (key: string) => Promise<string | null>;
  /** That workspace's name, which the page's search matches (invariant 379). */
  workspaceTitle?: (workspaceId: string) => Promise<string | null>;
  /** The stack name an agent registered for a PR in that workspace (not a discovered default): the stack's name (invariant 1003). */
  stackNameOf?: (workspaceId: string, key: string) => Promise<string | null>;
  /** The names in words its stacks have, by PR key (server/stack-names.ts): a file read, never a model call. */
  stackTitles?: (prs: readonly InboxPr[]) => Promise<ReadonlyMap<string, string>>;
  /** The feature's switch: off reads nothing (invariant 242, 328). */
  on: () => boolean | Promise<boolean>;
  /** Runs one action on a chain (base first): the workspace's own path for a tracked PR, else PrActions.inboxAct. */
  act: (action: InboxAction, chain: Pr[], heads: Record<string, string>, workspace: string | null, reviewers?: string[], base?: string, by?: "agent") => Promise<{ state: "submitted" | "failed" | "uncertain"; result: string; asked?: string[]; /** People GitHub wouldn't assign. */ left?: string[]; merge?: string; /** Every PR the forge said merged, on a run that failed partway too. */ merged?: string[]; from?: string }>;
  /** When each PR a tracked workspace knows merged did (invariant merged-stays-merged): merged from the panel, Home or the forge's own page. */
  mergedAt?: () => Promise<ReadonlyMap<string, number>>;
  fetchImage?: typeof fetch;
  /** One image's limit, its bytes included (IMAGE_LIMIT_MS unless a test says). */
  imageLimitMs?: number;
  /**
   * Send fix (invariant 397): how many of a tracked PR's workspace's queued repairs are about it (`repairOf`,
   * server/pr-send-fix.ts), read from stored state at every view; and the send itself, the workspace's queued message
   * to its main agent, as Send now does.
   */
  repairOf?: (workspace: string, key: string) => { tasks: number } | null | Promise<{ tasks: number } | null>;
  sendFix?: (workspace: string) => Promise<{ state: "submitted" | "failed" | "uncertain"; result: string }>;
  /**
   * Add to repairs from the pane (invariant 222): a tracked PR's failing optional checks (not required to merge) and
   * which of them the developer already added, read from the stored workspace at every view.
   */
  optionalChecks?: (workspace: string, key: string) => { failed: string[]; added: string[] } | null | Promise<{ failed: string[]; added: string[] } | null>;
  /**
   * A tracked PR's failed checks from the workspace's stored read (its head and the failed names, required and
   * optional). GitLab's list says nothing about pipelines, so a tracked GitLab MR's row takes its checks from here
   * (no extra call), and Rerun failed checks (invariant 476) can be offered on it.
   */
  trackedChecks?: (workspace: string, key: string) => TrackedChecks | null | Promise<TrackedChecks | null>;
  /** Rerun failed checks (invariant 476): `PrActions.rerunChecks`, the one path every surface reaches. */
  /** The merge queue a repository uses (invariant 829): the developer's setting, else `found` where it applies. */
  queueFor?: (repo: string, found: RepoQueue) => RepoQueue | Promise<RepoQueue>;
  /**
   * What is known of a repository's label queue without a read (invariant 1234): the developer's setting or an earlier
   * detection; and `want`, which reads a repository behind the page when a PR there is blocked and nothing says why.
   */
  labelQueues?: { known(repo: string): RepoQueue | null; want(repo: string): void };
  /** What a label queue says to do about a PR it can't land, once read (invariant 1235). */
  queueNext?: Pick<QueueNext, "of">;
  /** The narrow read of PRs in a label queue (invariant 1239), shared with the engine. */
  queueReads?: Pick<QueueReads, "of" | "looked">;
  /** Whether the PR's workspace has its agent on what the queue says (`queueFixing`). */
  queueFixingOf?: (workspace: string, key: string) => boolean | Promise<boolean>;
  /** Whether an agent may add a label queue's label to this PR (`mayLabel`, invariant 1234.3). */
  agentMayMerge?: (key: string) => boolean | Promise<boolean>;
  /** Whether a GitHub repository ships through Graphite (Shipping PRs): its rows carry `graphite`, so Copy link copies Graphite's page. */
  shipsViaGraphite?: (repo: string) => boolean | Promise<boolean>;
  rerunChecks?: (t: RerunTarget) => Promise<{ state: "submitted" | "failed" | "uncertain"; result: string }>;
  /**
   * What agents do with a repository's review comments (Settings → Pull requests → How they ship, invariant 245): an
   * agent's reply or resolve runs only under "reply" (Fix and reply). The developer's own click always runs.
   */
  reviewComments?: (repo: string) => ReviewComments;
  /** Whether GitHub is somewhere the page lists from (signed in). False skips GitHub's search. */
  listable?: () => boolean | Promise<boolean>;
  /**
   * GitLab's merge requests (invariant 347): the GitLab hosts the developer works on, and one host's list. The worker
   * loads the reader (server/gitlab.ts) on the first `list`, so a host with no GitLab never loads it (invariant 335).
   */
  /**
   * Unsent review comments per PR key (server/pr-review.ts, invariant 385): the rows' Submit review · N and Approve's
   * refusal; `prune` drops the reviews of PRs the list read merged.
   */
  reviews?: { counts(): Promise<Record<string, number>>; prune(closed: string[]): Promise<void>; /** PRs whose review waits for Undo or is being sent. */ pending?(): Promise<string[]> };
  /** linked.json (shared/linked.ts), for the pane's Linked (invariant 376): read only, never written here. */
  linkedFile?: () => Promise<LinkedFile>;
  /** The developer's Linear issues as the last sweep kept them (a file read): a linked issue's title when no workspace has it. */
  linearQueue?: () => Promise<readonly { key: string; title: string; url: string | null }[]>;
  /** Follow-up's record of who it last asked per repository (invariant 395): Add reviewers' third source. */
  lastAsked?: () => LastAsked | Promise<LastAsked>;
  gitlab?: { hosts(): readonly string[] | Promise<readonly string[]>; list(host: string, since: number): Promise<{ login: string | null; prs: InboxPr[]; bodies: Record<string, string> }>;
    /** One merge request's description, for a tracked one the list never read (invariant 377). */
    description?(key: string): Promise<string>;
    /** A file uploaded to a project at `host` (a description image), its raw bytes through glab (invariant 411). */
    image?(host: string, api: string, max: number): Promise<Uint8Array> };
};

/** GitHub has the file and doesn't send it. */
class NoText extends Error {}
export class PrInbox {
  private cache: Cache | null = null;
  private inflight: Promise<Cache> | null = null;
  /** Each account's last search answer: an account that fails a read keeps its rows and login from it (invariant 394). */
  private lastReplies = new Map<string, Node>();
  /** What the last list's read says of a stacked PR's approvals (stackRules), for a pane's own read of one PR too. */
  private stackRule: ReturnType<typeof stackRules> = () => null;
  /** The saved copy's load (once) and its writer (invariant 398). */
  private loaded: Promise<void> | null = null;
  private savedStore: WriteBehind<Saved> | null = null;
  /** The accounts the last search asked, for the saved copy's sig. */
  private searched: (string | null)[] = [];
  private persisting: Promise<void> | null = null;
  private outcomes = new Map<string, Outcome>();
  /**
   * Searches asked so far, and how many had been when each row's outcome was written. A count, never a time: a clock
   * that steps back would hold an outcome, or drop it, for as long as it stepped (invariant 309).
   */
  private asks = 0;
  private outcomeAsks = new Map<string, number>();
  /** The branch this worker's own Retarget moved it off, which Undo goes back to; null without one. */
  undoBase(key: string): string | null { const w = this.writes.get(`${key}|base`); return w?.action === "retarget" ? w.from ?? null : null; }
  /** An agent took a merge back and says why (a-pr-step-needs-permission): kept with its outcome. */
  noteStop(key: string, why: string): void { const o = this.outcomes.get(key); if (o) this.setOutcome(key, { ...o, result: why, why }); }
  private setOutcome(key: string, o: Outcome) { this.outcomes.set(key, o); this.outcomeAsks.set(key, this.asks); }
  /** Whether these rows come from a search asked after the row's outcome was written. */
  private readSince(key: string, c: Pick<Cache, "ask" | "reused"> | null): boolean { const ask = c?.reused?.get(key) ?? c?.ask; return ask !== undefined && ask > (this.outcomeAsks.get(key) ?? 0); }
  /**
   * PRs this page knows merged, with when (invariant merged-stays-merged): merged is final, so whatever a search or the
   * saved copy says after, the row never offers Merge again. Fed by the page's own merges and every read.
   */
  private merged = new Map<string, number>();
  /** Each reply's place in this boot's order: the page never draws an older reply over a newer one (olderView). */
  private replies = 0;
  /**
   * The page's own writes, per row and slot (invariant 372): a batch's plan reads them for WRITE_KEEP_MS, since GitHub's
   * search lags a write by seconds and a row still read as before would refuse its Undo. The rows themselves stay as
   * read, so a row never jumps section under the developer (its outcome word says what happened).
   */
  /** `from`: the branch a Retarget moved the PR off, which its Undo (`unretarget`) puts it back on (invariant 1014). */
  private writes = new Map<string, { key: string; action: BatchKind; reviewers: string[]; at: number; from?: string }>();
  /**
   * Reviews the developer sent from the pane (invariant 384), by row: kept on the row for WRITE_KEEP_MS, since GitHub's
   * search lags them, so a PR just reviewed leaves Needs your review at once (invariant 399) and its counts drop.
   */
  private reviewed = new Map<string, NonNullable<InboxPr["yourReview"]>>();
  /** Requests this page made since start-up, per repository: newer than the workspaces' record until it catches up. */
  private asked: LastAsked = {};
  /** The pane's reads, kept per head and per the list's update time (a new comment moves it), and updated by a write. */
  /** GitLab descriptions from the last list (the pane's read for a merge request: no request of its own). */
  private bodies = new Map<string, string>();
  /** The pane's images: what each paired address stands for, and the bytes read (invariant 443). */
  private images = new PrImages();
  private details = new Map<string, { head: string; updatedAt: number; at: number; value: PrDetail; branch: string; base: string; closing: PrIssueLink[]; pending: PendingReview | null; /** GitHub's id for it, and when its Viewed marks were last read. */ id: string; viewedAt: number; /** Some of its threads weren't read: its row's counts are an earlier read's. */ unread: boolean; /** GitHub has a newer comment than it (`readTails`): never served as fresh. */ stale?: true; /** When its change request was sent (`asksAt`). */ asks: number }>();
  /** Counts the Viewed marks sent, so a read that began before one never undoes it. */
  private marked = 0;
  /** Patches read when a file opens, by REST page, kept for the head they were read at (invariant 331). */
  private patches = new Map<string, { /** The commit and the base it is a diff of. */ of: string; pages: Map<number, Promise<Map<string, PageFile>>> }>();
  /** The diffs read, by PR and commit, also of a commit it no longer is on (`changedSince`). */
  private diffs = new Map<string, Diff>();
  /** Files read whole for their unchanged lines, by repository, commit and path. */
  private texts = new Map<string, Promise<string[]>>();
  private lefts = new Map<string, Promise<string>>();
  private seenStore: WriteBehind<Record<string, number>> | null = null;
  private seenValue: Record<string, number> | null = null;
  private sectionsValue: PrSections | null = null;
  private sectionsStore: WriteBehind<PrSections> | null = null;
  /** Searches made, for tests and the cost check. */
  readonly stats = { searches: 0 };
  private now: () => number;
  constructor(private d: PrInboxDeps) {
    // Invariant 498: "" or a relative dir joins to the working directory, so a test run wrote the repository's own copy.
    if (!isAbsolute(d.dir)) throw new Error(`PrInbox needs an absolute data dir, got ${JSON.stringify(d.dir)}`);
    this.now = d.now ?? Date.now;
  }

  private async seen(): Promise<Record<string, number>> {
    if (this.seenValue) return this.seenValue;
    this.seenStore ??= new WriteBehind<Record<string, number>>({ path: join(this.d.dir, "pr-seen.json"), encode: v => JSON.stringify(v), forget: () => { this.seenValue = null; } });
    this.seenValue = await this.seenStore.reading(readJson(join(this.d.dir, "pr-seen.json"), z.record(z.string(), z.number()), {}));
    return this.seenValue;
  }
  async sections(): Promise<PrSections> {
    if (this.sectionsValue) return this.sectionsValue;
    this.sectionsStore ??= new WriteBehind<PrSections>({ path: join(this.d.dir, "pr-sections.json"), encode: v => JSON.stringify(v), forget: () => { this.sectionsValue = null; } });
    this.sectionsValue = await this.sectionsStore.reading(readJson(join(this.d.dir, "pr-sections.json"), prSectionsSchema, EMPTY_SECTIONS));
    return this.sectionsValue;
  }

  /**
   * The page's read: a cached search under OPEN_MS old, else a fresh one (joined when one is in flight). The page never
   * waits on GitHub (an-ack-never-waits-on-the-disk's rule for reads): a due search starts and the reply is the copy it
   * has, `reading` while one runs, and the page reads again shortly. `wait` (agents' pr_inbox) waits for the search.
   */
  private async githubListable(): Promise<boolean> { try { return await (this.d.listable?.() ?? true); } catch { return true; } }
  private async gitlabHosts(): Promise<readonly string[]> { try { return await (this.d.gitlab?.hosts() ?? []); } catch { return []; } }
  /** Somewhere to list from: GitHub signed in, or a GitLab host the developer works on. */
  private async listable(): Promise<boolean> { return await this.githubListable() || (await this.gitlabHosts()).length > 0; }
  /**
   * The saved copy, once per worker (invariant 398): used only when it is these accounts' and these sections' list, so
   * another account's or another filter's rows are never kept. An account list gh can't give keeps it (unknown is not
   * a change, invariant 7); the search that follows replaces it either way.
   */
  private load(): Promise<void> {
    return this.loaded ??= (async () => {
      let saved: Saved | null = null;
      try { const parsed = savedSchema.safeParse(JSON.parse(await readFile(join(this.d.dir, SAVED_FILE), "utf8"))); saved = parsed.success ? parsed.data : null; } catch { saved = null; }
      if (!saved || this.cache) return;
      const c = saved.cache as Cache;
      if (!Array.isArray(c.prs) || typeof c.at !== "number") return;
      const customs = (await this.sections()).custom;
      const sig = saved.sig;
      // gh's account list takes about a second (a process): the copy waits for it at most ACCOUNTS_WAIT_MS, and one
      // answered later still drops it if it is another account's (as long as no search replaced it meanwhile).
      const check = (async () => await this.githubListable() ? await this.d.api.accounts().then(a => a.length ? a : [null], () => null) : [])()
        .then(accounts => !accounts || sig === savedSig(accounts, customs));
      const early = await Promise.race([check, new Promise<null>(r => setTimeout(r, ACCOUNTS_WAIT_MS, null))]);
      if (early === false || this.cache) return;
      const restored: Cache = { ...c, stale: c.stale || undefined };
      this.cache = restored;
      this.learnMerged(restored.prs);
      const replies = Object.entries(saved.replies);
      for (const [k, r] of replies) if (!this.lastReplies.has(k)) this.lastReplies.set(k, r as Node);
      if (early === null) void check.then(ok => { if (ok || this.cache !== restored) return; this.cache = null; for (const [k, r] of replies) if (this.lastReplies.get(k) === r) this.lastReplies.delete(k); }, () => undefined);
    })();
  }
  private async persist(c: Cache) {
    if (c.partial) return;
    const { githubFailure: _f, partial: _p, ask: _a, reused: _r, ...rest } = c;
    this.savedStore ??= new WriteBehind<Saved>({ path: join(this.d.dir, SAVED_FILE), encode: v => JSON.stringify(v), forget: () => undefined /* a copy of the last search: the next one replaces it */ });
    const sig = savedSig(this.searched, (await this.sections()).custom);
    // Every merge known by now is saved with it (merged-stays-merged): a restart opens on this copy.
    this.savedStore.set({ v: 1, sig, cache: { ...rest, prs: this.keepMerged(rest.prs) } as Record<string, unknown>, replies: Object.fromEntries(this.lastReplies) });
  }
  /**
   * The worker's warm read (invariant 398): with the feature on, every BADGE_MS whether or not the page was opened, so
   * the page and its badge open on a list at most that old. Off, or with nothing to list, it reads nothing.
   */
  async warm(): Promise<void> {
    if (!await this.d.on() || !await this.listable()) return;
    await this.load();
    const c = this.cache;
    if (!c || c.partial || c.stale || c.owed && !this.waiting(c) || cacheAge(this.now(), c.at) >= BADGE_MS) await this.search().catch(() => undefined);
  }
  async read(o: { fresh?: boolean; wait?: boolean; settle?: boolean } = {}): Promise<PrInboxView> {
    if (!await this.d.on()) return this.view(null);
    // The page's read right after it queued a batch: it answers once the queued batches ran (capped), so the rows'
    // final words arrive with the writes, never on the next poll (a-click-draws-in-its-frame).
    if (o.settle) await Promise.race([this.batches, new Promise<void>(r => { const t = setTimeout(r, SETTLE_MAX_MS); t.unref?.(); })]);
    if (!await this.listable()) return { ...await this.view(null), listable: false };
    await this.load();
    await this.lookAtQueues();
    const c = this.cache;
    const due = !c || o.fresh || c.partial || c.stale || c.owed && !this.waiting(c, true) || cacheAge(this.now(), c.at) >= OPEN_MS;
    // What an action changed is read on its own, unless the whole list is about to be (invariant 1533). While the list
    // waits for GitHub's reset, so are the PRs the developer has open.
    const waiting = !!c && this.waiting(c, true);
    if (waiting) this.touchLooked(c);
    if (this.touched.size && !this.inflight && (!due || waiting)) { const reread = this.rereadTouched(); if (o.wait) await reread; }
    // Rereading failed: the list is stale, and read whole.
    if (!due && !(o.wait && this.cache?.stale)) return this.view(o.wait ? this.cache : c);
    const search = this.search({ page: true });
    if (o.wait) return this.view(await search);
    search.catch(() => undefined);
    return this.view(c);
  }
  /** The open page's queued rows, read by the narrow read (invariant 1239) before the page answers; nothing queued: no read. */
  private async lookAtQueues(): Promise<void> {
    const c = this.cache; const reads = this.d.queueReads;
    if (!c || !reads || !c.prs.some(p => { const q = this.d.labelQueues?.known(p.repo) ?? p.queue; return labelQueue(q) || statusOnly(q); })) return;
    const rows = await this.queuesOf(c.prs);
    await reads.looked(rows.map((p): QueuedPr => ({ repo: p.repo, number: p.number, head: p.headSha, base: p.baseRef, labels: p.labels ?? null, queue: p.queue ?? null, state: inboxQueueState(p, this.now()), check: p.state === "OPEN" ? p.queueCheck ?? null : null })));
  }
  /** The badge's read: the cache only (the saved copy after a restart), refreshed every BADGE_MS while the feature is on. */
  async badge(): Promise<PrInboxView> {
    if (!await this.d.on()) return this.view(null);
    if (!await this.listable()) return { ...await this.view(null), listable: false };
    await this.load();
    const c = this.cache;
    // Never waits: a due search starts and the next badge read takes it.
    if (!c || c.partial || c.stale || c.owed && !this.waiting(c) || cacheAge(this.now(), c.at) >= BADGE_MS) this.search().catch(() => undefined);
    else if (this.touched.size && !this.inflight) void this.rereadTouched();
    return this.view(c);
  }
  /**
   * The developer's open review requests on GitHub, for the ranker, the daily message and the sources check
   * (invariant 373, `one-review-requested-search`): the page's last search while under BADGE_MS old, else that same
   * search once (joined when one is in flight), never a search of their own. With the page's feature off it reads
   * GitHub alone (no GitLab host) and never wakes the page or its badge. Under
   * GitHub's reserve (invariant 60) it answers from the last copy. A failed GitHub read throws its error, so the source
   * says failed (or off), never "no requests".
   */
  async reviewRequests(o: { fresh?: boolean } = {}): Promise<InboxPr[]> {
    if (!await this.githubListable()) throw await this.d.api.accounts().then(() => new Error("GitHub isn't signed in on this host."), e => e);
    const on = await this.d.on();
    if (on) await this.load();
    const c = this.cache;
    const got = c && !o.fresh && !c.githubFailure && cacheAge(this.now(), c.at) < BADGE_MS ? c : await this.search({ gitlab: on });
    if (got.githubFailure) throw got.githubFailure;
    // The page's own rule (invariant 399): an approved PR, a draft, one reviewed since its push isn't asking.
    return (await this.knownMerged(got.prs)).filter(p => isGithubRepo(p.repo) && needsYourReview(p, got.logins));
  }
  /** The last read, without reading (the ranker and the Overseer). */
  last(): PrInboxView | null { return this.cache ? this.viewSync({ ...this.cache, prs: this.keepMerged(this.cache.prs) }, {}, EMPTY_SECTIONS) : null; }

  /** `gitlab: false` (review requests with the page off) reads GitHub alone and marks the copy partial. */
  private search(o: { gitlab?: boolean; /** The open page's: it reads on under RESERVE, down to PAGE_RESERVE. */ page?: boolean } = {}): Promise<Cache> {
    // Under GitHub's reserve with no GitLab host, nothing to read until the reset. One that failed is asked again.
    const c = this.cache;
    if (c && this.waiting(c, o.page) && (!c.gitlabLogins?.length && c.error === githubErrorOf(c)
      // The list keeps its old time while GitHub waits, so it is due at every ask: GitLab keeps its own ten minutes.
      || !o.page && !c.stale && !c.partial && cacheAge(this.now(), this.gitlabAt) < BADGE_MS)) return Promise.resolve(c);
    const go = () => this.searchNow(o.gitlab ?? true, !!o.page);
    // After a reread that is on its way, never beside it: the older of the two would land last.
    if (!this.inflight) this.inflightPage = !!o.page;
    return this.inflight ??= (this.rereading ? this.rereading.then(go) : go()).finally(() => { this.inflight = null; });
  }
  /** When the GitLab hosts were last asked, whatever they said. */
  private gitlabAt = 0;
  /** Whether GitHub's reserve holds this read until the reset. */
  private waiting(c: Pick<Cache, "waitUntil" | "waitBackground"> | null, page = false): boolean { return !!c?.waitUntil && c.waitUntil > this.now() && !(page && c.waitBackground); }
  /**
   * PRs an action changed and their stacks (invariant 1533), with how many reads had been asked: the page's next ask reads these alone,
   * for a point or two, and the whole list keeps its own cadence. A read asked after the action settles it.
   */
  private touched = new Map<string, number>();
  private rereading: Promise<void> | null = null;
  /** The PRs the reread that is out brings (`readingKeys`). */
  private rereadKeys: string[] = [];
  /** Whether the search that is out, or queued behind a reread, is the open page's (`waiting`). */
  private inflightPage = false;
  /** The PRs the reads that are out bring, or undefined when that is every row: a search GitHub's reserve holds brings GitLab's alone, a reread its own. */
  private readingKeys(): string[] | undefined {
    if (!this.inflight && !this.rereading || this.inflight && !this.waiting(this.cache, this.inflightPage)) return undefined;
    return [...this.rereading ? this.rereadKeys : [], ...this.inflight ? (this.cache?.prs ?? []).filter(p => !isGithubRepo(p.repo)).map(prKey) : []];
  }
  /** The PRs the pane read last, and when they were last read on their own while the list waited. */
  private looked = new Map<string, number>();
  private lookedAt = 0;
  private touch(keys: readonly string[], prs?: InboxPr[]) {
    const listed = new Set((this.cache?.prs ?? []).filter(p => isGithubRepo(p.repo)).map(p => prKeyOf(p.repo, p.number)));
    // GitLab's, or one the list doesn't have: only a whole read finds it.
    if (!keys.length || keys.some(k => !listed.has(k))) return this.markStale(prs ? { prs } : {});
    if (prs && this.cache) this.cache = { ...this.cache, prs };
    for (const k of this.withStack(keys)) this.touched.set(k, this.asks);
  }
  /** These PRs and every open one in their stacks: what GitHub says of a PR can follow from the ones around it. */
  private withStack(keys: readonly string[]): Set<string> {
    const near = new Map<string, string[]>(), join = (a: string, b: string) => { near.set(a, [...near.get(a) ?? [], b]); near.set(b, [...near.get(b) ?? [], a]); };
    const listed = new Set((this.cache?.prs ?? []).map(p => prKeyOf(p.repo, p.number)));
    for (const p of this.cache?.prs ?? []) if (p.basePr) { const base = prKeyOf(p.repo, p.basePr); if (listed.has(base)) join(prKeyOf(p.repo, p.number), base); }
    const all = new Set(keys);
    for (const k of all) for (const n of near.get(k) ?? []) all.add(n);
    return all;
  }
  /** A read asked as `ask` holds these PRs as they are after every action before it. */
  private settleTouched(ask: number, read: (key: string) => boolean) { for (const [k, at] of this.touched) if (ask > at && read(k)) this.touched.delete(k); }
  /** While the list waits for GitHub's reset, the PRs the developer has open are read all the same. */
  private touchLooked(c: Cache) {
    const now = this.now();
    for (const [k, at] of this.looked) if (cacheAge(now, at) > LOOKED_MS) this.looked.delete(k);
    if (cacheAge(now, this.lookedAt) < OPEN_MS) return;
    const keys = [...this.looked.keys()].slice(-LOOKED_MAX).filter(k => c.prs.some(p => p.state === "OPEN" && prKeyOf(p.repo, p.number) === k));
    if (!keys.length) return;
    this.lookedAt = now;
    for (const k of keys) this.touched.set(k, this.asks);
  }
  /** Reads the touched PRs by id, each through the account that listed it, and puts them in the list where they stand. */
  private rereadTouched(): Promise<void> {
    return this.rereading ??= this.rereadNow(this.rereadKeys = [...this.touched.keys()])
      // Not read on their own: the whole list is read instead, as before.
      .catch(() => { this.touched.clear(); this.markStale(); }).finally(() => { this.rereading = null; });
  }
  private async rereadNow(keys: string[]): Promise<void> {
    const ask = ++this.asks, left = new Set(keys), fresh = new Map<string, Node>();
    const lists = (reply: Node): Node[][] => [reply?.data?.open?.nodes, reply?.data?.merged?.nodes].filter(Array.isArray);
    for (const [account, reply] of this.lastReplies) {
      const was = new Map<string, Node>();
      for (const n of lists(reply).flat()) { const key = keyOf(n); if (key && left.has(key) && typeof n.id === "string") { left.delete(key); was.set(n.id, n); } }
      const ids = [...was.keys()];
      for (let i = 0; i < ids.length; i += DETAIL_CHUNK) {
        const r = await withGithub({ path: "pr-page" }, () => this.d.api.graphqlAs!(account || null, detailsQuery, { ids: ids.slice(i, i + DETAIL_CHUNK) }));
        const nodes: Node[] = (Array.isArray(r?.data?.nodes) ? r.data.nodes : []).filter((n: Node) => was.has(n?.id));
        if (nodes.length < Math.min(DETAIL_CHUNK, ids.length - i)) throw new Error(firstError(r) ?? "GitHub didn't return the pull requests");
        const { failure } = await this.threadAuthors(account || null, nodes, was);
        if (failure) throw failure;
        for (const n of nodes) fresh.set(n.id, n);
      }
    }
    if (left.size) throw new Error("Not in the last read.");
    for (const reply of this.lastReplies.values()) for (const list of lists(reply)) list.forEach((n, i) => { const now = fresh.get(n?.id); if (now) list[i] = now; });
    const replies = [...this.lastReplies.values()];
    const logins = replies.map(r => r?.data?.viewer?.login).filter((l): l is string => typeof l === "string");
    const requested = new Set(replies.flatMap(r => (r?.data?.requested?.nodes ?? []).map(keyOf)).filter((k): k is string => !!k));
    this.stackRule = stackRules(replies.flatMap(r => lists(r).flat()));
    const rows = [...fresh.values()].flatMap(n => { const p = this.rowOf(n, logins, requested, this.cache?.prs ?? []); return p ? [p] : []; });
    for (const p of rows) await this.owner(p);
    await this.issuesOf(rows);
    this.learnMerged(rows);
    const c = this.cache;
    if (!c) return;
    const byKey = new Map(this.keepMerged(this.withReviewed(rows, c.logins)).map(p => [prKeyOf(p.repo, p.number), p]));
    const reused = new Map(c.reused); for (const k of keys) reused.set(k, ask);
    // One that closed meanwhile has no row, as in the list's own read.
    this.cache = { ...c, reused, prs: c.prs.flatMap(p => { const k = prKeyOf(p.repo, p.number); return byKey.get(k) ?? (keys.includes(k) ? [] : p); }) };
    this.settleTouched(ask, k => keys.includes(k));
    this.persisting = this.persist(this.cache).catch(() => undefined);
  }
  /** One PR node as its row, with what only the row before it knows. */
  private rowOf(n: Node, logins: readonly string[], requested: ReadonlySet<string>, prs: readonly InboxPr[]): InboxPr | null {
    const read = parsePrNode(n, logins, requested, this.d.labelQueues?.known(String(n?.repository?.nameWithOwner ?? "")) ?? null, this.stackRule);
    if (!read) return null;
    const was = prs.find(x => x.number === read.number && x.repo === read.repo), p = keepTurn(read, n, was);
    // Landing rewrites the head, and the new one has no check from the queue for a few seconds: its last line stays.
    if (!p.queueCheck && labelQueue(p.queue) && was?.queueCheck && was.headSha !== p.headSha) p.queueCheck = was.queueCheck;
    return p;
  }
  /**
   * Counts the writes that mark the copy stale. A search that started before one of them lands still stale, so a
   * search a batch started behind its saved copy never passes off the pre-write rows as fresh (fu-378's read again).
   */
  private staleMarks = 0;
  private markStale(extra: Partial<Cache> = {}) {
    this.staleMarks++;
    if (this.cache) this.cache = { ...this.cache, ...extra, stale: true };
  }
  private async searchNow(withGitlab: boolean, page = false): Promise<Cache> {
    const prev = this.cache;
    const marks = this.staleMarks;
    const ask = ++this.asks; const since = this.now() - 24 * 3600_000;
    const hosts = withGitlab ? await this.gitlabHosts() : [];
    if (hosts.length) this.gitlabAt = this.now();
    // GitLab first, host by host: a host that fails keeps the rows it had and says so (a failed read never blanks).
    const reused = new Map<string, number>();
    const reuse = (p: InboxPr) => { const key = prKeyOf(p.repo, p.number); reused.set(key, prev?.reused?.get(key) ?? prev?.ask ?? 0); return p; };
    const gitlab: InboxPr[] = []; const gitlabLogins: string[] = []; const gitlabErrors: string[] = [];
    for (const host of hosts) {
      try {
        const got = await this.d.gitlab!.list(host, since);
        gitlab.push(...got.prs); if (got.login) gitlabLogins.push(got.login);
        for (const [k, b] of Object.entries(got.bodies)) this.bodies.set(k, b);
      } catch (error) {
        gitlab.push(...(prev?.prs ?? []).filter(p => !isGithubRepo(p.repo) && p.repo.startsWith(`${host}/`)).map(reuse));
        gitlabLogins.push(...(prev?.gitlabLogins ?? []));
        const message = (error as Error)?.message ?? String(error);
        gitlabErrors.push(/\b429\b/.test(message) ? `GitLab (${host}) is rate-limiting requests; these merge requests are as of the last read.` : `GitLab (${host}) couldn't be read: ${message}`);
      }
    }
    const gh = new Set(prev?.gitlabLogins ?? []);
    const waiting = prev && this.waiting(prev, page);
    const github: Awaited<ReturnType<PrInbox["githubSearch"]>> = !await this.githubListable() ? { prs: [], logins: [], customKeys: {}, customErrors: {}, error: null, waitUntil: null }
      // GitHub's reserve: its rows stay as they were until the reset; GitLab still reads.
      : waiting ? { prs: prev.prs.filter(p => isGithubRepo(p.repo)), logins: prev.logins.filter(l => !gh.has(l)), customKeys: prev.customKeys, customErrors: prev.customErrors ?? {}, error: githubErrorOf(prev), waitUntil: prev.waitUntil, waitBackground: prev.waitBackground, githubFailure: prev.githubFailure }
      : await this.githubSearch(prev, since, page ? PAGE_RESERVE : RESERVE);
    const read = this.withReviewed([...github.prs, ...gitlab], [...github.logins, ...gitlabLogins]);
    for (const p of gitlab) await this.owner(p);
    await this.issuesOf(read);
    const held = github.githubFailure !== undefined || !!waiting;
    const background = !!github.waitUntil && (waiting ? !!prev.waitBackground : !page && (github.githubFailure === undefined || !!github.waitBackground));
    for (const p of github.prs) if (held || github.reused?.has(prKeyOf(p.repo, p.number))) reuse(p);
    const asked = { ask, ...(reused.size ? { reused } : {}) };
    // A merge that landed while this search ran is newer than what it found. A row merged from the page after this
    // search was asked keeps its place, so it is kept as it was before the merge (`view` and `mergedInPlace`).
    this.learnMerged(read);
    const before = (p: InboxPr) => p.state === "OPEN" ? p : prev?.prs.find(x => x.repo === p.repo && x.number === p.number) ?? p;
    const prs = this.keepMerged(read).map((p, i) => p.state === "MERGED" && this.mergedInPlace(p, asked) ? before(read[i]!) : p);
    const logins = [...new Set([...github.logins, ...gitlabLogins])];
    this.cache = { prs, logins, gitlabLogins: [...new Set(gitlabLogins)], customKeys: github.customKeys, customErrors: github.customErrors ?? {}, error: github.error ?? gitlabErrors[0] ?? null, githubError: github.error, waitUntil: github.waitUntil,
      // A background read the reserve held read no PR: the list is as old as it was, so the page reads it when it opens.
      at: background && prev ? prev.at : this.now(), ...background ? { waitBackground: true } : {},
      ...asked,
      ...!withGitlab ? { partial: true } : {}, ...marks !== this.staleMarks ? { stale: true } : {}, ...github.waitUntil && (!prev || prev.stale || prev.owed) ? { owed: true } : {}, ...github.githubFailure !== undefined ? { githubFailure: github.githubFailure } : {} };
    this.settleTouched(ask, k => !reused.has(k));
    void this.prune(prs);
    this.persisting = this.persist(this.cache).catch(() => undefined);
    return this.cache;
  }
  /** The issue each PR's branch names, with its title when a workspace links it (linked.json, a file read): what a stack of one issue is called (`nameOfStack`). */
  private async issuesOf(prs: readonly InboxPr[]): Promise<void> {
    const file = await this.d.linkedFile?.().catch(() => null) ?? null;
    const titles = new Map(Object.values(file?.workspaces ?? {}).flatMap(w => w.items.flatMap(i => i.kind === "linear" && i.title?.trim() ? [[i.key, i.title.trim()] as const] : [])));
    for (const p of prs) {
      const key = keysFromBranch(p.headRef).find(k => titles.has(k));
      if (key) p.issue = { key, title: titles.get(key)! }; else delete p.issue;
    }
  }
  /** The tracked workspace a PR belongs to, and its name: the row's Open workspace and the page's search. */
  private async owner(p: InboxPr): Promise<void> {
    const w = await this.d.workspaceOf(prKeyOf(p.repo, p.number)).catch(() => null);
    if (!w) return;
    p.workspace = w;
    const title = await this.d.workspaceTitle?.(w).catch(() => null);
    if (title) p.workspaceTitle = clipText(title, 200);
    const stack = await this.d.stackNameOf?.(w, prKeyOf(p.repo, p.number)).catch(() => null);
    if (stack?.trim()) p.stackName = clipText(stack.trim(), 120);
  }
  /**
   * GitHub's part of a read: one search per gh account. An account that fails leaves the others' rows; every account
   * failing, or a failure with nothing found (the failed one may hold them), keeps the GitHub rows it had.
   */
  private async githubSearch(prev: Cache | null, since: number, reserve: number): Promise<Pick<Cache, "prs" | "logins" | "customKeys" | "customErrors" | "error" | "waitUntil" | "waitBackground" | "githubFailure"> & { reused?: ReadonlySet<string> }> {
    try {
      if (!this.d.api.graphqlAs) throw new Error("GitHub search isn't available here.");
      // An account list gh couldn't give fails the read (the rows it had stay), never a search as whichever account is
      // active; an empty list comes only with an explicit token, the one search [null] makes (invariant 394).
      const accounts = await this.d.api.accounts();
      const customs = (await this.sections()).custom;
      const replies: Node[] = []; const old = new Set<Node>(); const failures: unknown[] = []; let kept = 0; let partly = 0; let low: Node | undefined;
      const asked = accounts.length ? accounts : [null];
      this.searched = asked;
      // One no longer in the list is not the developer's any more: a PR read on its own never asks it, nor counts it as theirs.
      for (const k of this.lastReplies.keys()) if (!asked.some(a => (a ?? "") === k)) this.lastReplies.delete(k);
      // Every account's read at once (invariant 398): a read costs the slowest account, not their sum. Order kept.
      // Each account's read is its ids search, then its PRs in chunks (invariant 400).
      const answers = await Promise.all(asked.map(account => {
        this.stats.searches++;
        return this.readAccount(account, customs, since, reserve).then(read => ({ read }), error => ({ error }));
      }));
      asked.forEach((account, i) => {
        const a = answers[i]!;
        if ("read" in a) {
          replies.push(a.read.reply); this.lastReplies.set(account ?? "", a.read.reply);
          for (const n of a.read.reused) old.add(n);
          if (a.read.low) low ??= a.read.reply.data.rateLimit;
          if (a.read.failure) { failures.push(a.read.failure); partly++; }
          return;
        }
        failures.push(a.error);
        const last = this.lastReplies.get(account ?? "");
        if (last) { replies.push(last); kept++; for (const n of [...last?.data?.open?.nodes ?? [], ...last?.data?.merged?.nodes ?? []]) old.add(n); }
      });
      // One our own counter held is no failure (below), so it never hides another account's.
      const failure = failures.find(e => !(e as { held?: boolean } | null)?.held) ?? failures[0];
      if (replies.length === kept) throw failure;
      const logins = [...new Set(replies.map(r => r?.data?.viewer?.login).filter((l): l is string => typeof l === "string"))];
      const requested = new Set(replies.flatMap(r => (r?.data?.requested?.nodes ?? []).map(keyOf)).filter((k): k is string => !!k));
      const byKey = new Map<string, InboxPr>(); const reused = new Set<string>();
      const nodes: Node[] = replies.flatMap(r => [...r?.data?.open?.nodes ?? [], ...r?.data?.merged?.nodes ?? []]);
      this.stackRule = stackRules(nodes);
      for (const n of nodes) {
        const p = this.rowOf(n, logins, requested, this.cache?.prs ?? []);
        if (p && isGithubRepo(p.repo) && !byKey.has(prKeyOf(p.repo, p.number))) { byKey.set(prKeyOf(p.repo, p.number), p); if (old.has(n)) reused.add(prKeyOf(p.repo, p.number)); }
      }
      const prs = [...byKey.values()];
      if (failures.length && !prs.length) throw failure;
      for (const p of prs) await this.owner(p);
      const customKeys = Object.fromEntries(customs.map((c, i) => [c.id, [...new Set(replies.flatMap(r => (r?.data?.[`c${i}`]?.nodes ?? []).map(keyOf)).filter((k): k is string => !!k))]]));
      low ??= replies.map(r => r?.data?.rateLimit).find(rl => rl && typeof rl.remaining === "number" && typeof rl.limit === "number" && rl.remaining < rl.limit * reserve);
      // A custom section's filter GitHub refuses comes back as an error on its own alias (path ["c0"]) beside the rest
      // of the answer: it belongs to that section's card (invariant 375), never to the page's error line.
      const aliasOf = (e: Node) => { const head = Array.isArray(e?.path) ? String(e.path[0] ?? "") : ""; return /^c\d+$/.test(head) ? head : null; };
      const customErrors: Record<string, string> = {};
      customs.forEach((c, i) => {
        // An account that searched it fine wins: another account may only lack access to that repository or person.
        if (replies.some(r => Array.isArray(r?.data?.[`c${i}`]?.nodes))) return;
        const refused = replies.flatMap(r => r?.errors ?? []).find((e: Node) => aliasOf(e) === `c${i}`);
        if (refused) { customErrors[c.id] = String(refused?.message ?? "GitHub refused this filter."); delete customKeys[c.id]; }
      });
      const errors = replies.flatMap(r => r?.errors ?? []).filter((e: Node) => !aliasOf(e)).map((e: Node) => String(e?.message ?? "")).filter(Boolean);
      const stale = kept + partly;
      const partial = stale ? `${(failure as { message?: string })?.message ?? "a search failed"}; ${stale === 1 ? "one account's pull requests are" : `${stale} accounts' pull requests are`} ${kept ? "" : "partly "}from the last read` : null;
      return { prs, reused, logins, customKeys, customErrors, error: !prs.length && errors.length ? errors[0]! : partial, waitUntil: low ? Date.parse(low.resetAt) || this.now() + 3_600_000 : null };
    } catch (error) {
      const e = error as { rateLimited?: boolean; held?: boolean; resetAt?: number; message?: string };
      const message = isGithubOff(error) ? "GitHub isn't set up on this host. Sign in with gh auth login to see your pull requests." : e?.rateLimited ? "GitHub limit low" : e?.message ?? String(error);
      const gh = new Set(prev?.gitlabLogins ?? []);
      const prs = (prev?.prs ?? []).filter(p => isGithubRepo(p.repo));
      // Follow-up's own counter held a background read before it was sent: as when the search itself said so, the rows
      // stay, nothing failed, and the open page still reads. With no list yet there is nothing to answer from.
      if (e?.held && prev && !prev.githubFailure) return { prs, reused: new Set(prs.map(p => prKeyOf(p.repo, p.number))), logins: prev.logins.filter(l => !gh.has(l)), customKeys: prev.customKeys, customErrors: prev.customErrors ?? {}, error: githubErrorOf(prev), waitUntil: e.resetAt ?? this.now() + 600_000 };
      return { prs, waitBackground: !!e?.held, logins: (prev?.logins ?? []).filter(l => !gh.has(l)), customKeys: prev?.customKeys ?? {}, customErrors: prev?.customErrors ?? {}, error: message, waitUntil: e?.rateLimited ? e.resetAt ?? this.now() + 600_000 : null, githubFailure: error ?? new Error(message) };
    }
  }
  /**
   * One account's read (invariant 400): the ids-only search, then each PR's fields by id in chunks of DETAIL_CHUNK, in
   * parallel, each retried once. A chunk that still fails keeps its PRs' nodes from the account's last read and comes
   * back as `failure` (the page's one-line reason); under the reserve no chunk is read and every PR keeps its last
   * node, so the read costs the search's one point and the rateLimit it carries sets `waitUntil`. Then the authors of
   * the unresolved threads (`threadsByIdQuery`), put on their PRs. The reply keeps the old one-request shape, so
   * everything after it parses as before.
   */
  private async readAccount(account: string | null, customs: readonly { id: string; filter: string }[], since: number, reserve: number): Promise<{ reply: Node; failure: unknown; reused: Node[]; low: boolean }> {
    const api = this.d.api;
    const search = await withGithub({ path: "pr-page" }, () => api.graphqlAs!(account, searchQuery(customs), searchVariables(customs, since)));
    const lastById = new Map<string, Node>();
    const last = this.lastReplies.get(account ?? "");
    // By id, and by key: a list saved before the split (pr-inbox-cache.json, invariant 398) has no node ids.
    for (const n of [...last?.data?.open?.nodes ?? [], ...last?.data?.merged?.nodes ?? []]) {
      if (typeof n?.id === "string") lastById.set(n.id, n);
      const key = keyOf(n); if (key) lastById.set(key, n);
    }
    const ids = [...new Set([...search?.data?.open?.nodes ?? [], ...search?.data?.merged?.nodes ?? []].map((n: Node) => n?.id).filter((id: unknown): id is string => typeof id === "string"))];
    const rl = search?.data?.rateLimit;
    const threads = ids.reduce((sum, id) => sum + (lastById.get(id)?.reviewThreads?.nodes ?? []).filter((t: Node) => t && !t.isResolved).length, 0);
    const points = Math.ceil(ids.length / DETAIL_CHUNK) * CHUNK_POINTS + Math.ceil(threads / THREADS_CHUNK) * THREADS_POINTS
      + ids.reduce((sum, id) => sum + Math.ceil(Math.max(0, (lastById.get(id)?.reviewThreads?.totalCount ?? 0) - 50) / THREADS_CHUNK), 0);
    const low = !!rl && typeof rl.remaining === "number" && typeof rl.limit === "number" && rl.remaining - points < rl.limit * reserve;
    const byId = new Map<string, Node>(); let behind: ReadonlySet<string> = new Set(); let failure: unknown = null; let cost = typeof rl?.cost === "number" ? rl.cost : 0;
    if (!low) {
      const chunks: string[][] = [];
      for (let i = 0; i < ids.length; i += DETAIL_CHUNK) chunks.push(ids.slice(i, i + DETAIL_CHUNK));
      await Promise.all(chunks.map(async chunk => {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const r = await withGithub({ path: "pr-page" }, () => api.graphqlAs!(account, detailsQuery, { ids: chunk }));
            if (!Array.isArray(r?.data?.nodes)) throw new Error(firstError(r) ?? "GitHub didn't return the pull requests");
            if (typeof r.data.rateLimit?.cost === "number") cost += r.data.rateLimit.cost;
            for (const n of r.data.nodes) if (typeof n?.id === "string") byId.set(n.id, n);
            return;
          } catch (error) { if (attempt === 1) failure ??= error; }
        }
      }));
      const authors = await this.threadAuthors(account, [...byId.values()], lastById);
      cost += authors.cost; failure ??= authors.failure ?? authors.stopped; behind = authors.behind;
    }
    const full = (nodes: Node[] | undefined) => (nodes ?? []).map((n: Node) => byId.get(n?.id) ?? lastById.get(n?.id) ?? lastById.get(keyOf(n) ?? "")).filter(Boolean);
    const reply = { ...search, data: { ...search?.data, rateLimit: rl ? { ...rl, cost } : rl,
      open: { nodes: full(search?.data?.open?.nodes) }, merged: { nodes: full(search?.data?.merged?.nodes) } } };
    const reused = [...reply.data.open.nodes, ...reply.data.merged.nodes].filter((n: Node) => !byId.has(n?.id) || behind.has(n.id));
    return { reply, failure, reused, low };
  }
  /**
   * Reads the threads past each PR's first page (`wholeThreads`), then puts who began and who last wrote in each
   * unresolved thread on the PRs just read. Threads GitHub doesn't give, asked twice, keep the authors the last read had
   * and come back as `failure`; one never read before stays without any (`threadUnread`), and its row says what it said
   * before (`keepTurn`). `behind`: the PRs with such a thread, or with a page of threads not read, whose rows count as the
   * last read's, so an outcome or an action since then still waits for a read.
   */
  private async threadAuthors(account: string | null, prs: readonly Node[], lastById: ReadonlyMap<string, Node>): Promise<{ cost: number; failure: unknown; stopped?: Error; behind: ReadonlySet<string> }> {
    let cost = 0, failure: unknown = null, stopped: Error | undefined; const behind = new Set<string>();
    await Promise.all(prs.map(async n => {
      const rest = await wholeThreads(n, v => withGithub({ path: "pr-page" }, () => this.d.api.graphqlAs!(account, restThreadsQuery(false), v)), lastById.get(n.id));
      cost += rest.cost; stopped ??= rest.stopped; if (rest.failure) { failure ??= rest.failure; behind.add(n.id); }
    }));
    const open = new Map<string, Node>();
    for (const n of prs) for (const t of n.reviewThreads?.nodes ?? []) if (threadUnread(t) && typeof t.id === "string") open.set(t.id, t);
    const all = [...open.keys()], chunks: string[][] = [];
    for (let i = 0; i < all.length; i += THREADS_CHUNK) chunks.push(all.slice(i, i + THREADS_CHUNK));
    await Promise.all(chunks.map(async chunk => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const ids = chunk.filter(id => open.has(id));
          const r = await withGithub({ path: "pr-page" }, () => this.d.api.graphqlAs!(account, threadsByIdQuery, { ids }));
          if (typeof r?.data?.rateLimit?.cost === "number") cost += r.data.rateLimit.cost;
          for (const t of r?.data?.nodes ?? []) { const on = open.get(t?.id); if (on && t.comments) { on.first = t.first; on.comments = t.comments; open.delete(t.id); } }
          if (chunk.some(id => open.has(id))) throw new Error(firstError(r) ?? "GitHub didn't return some review threads");
          return;
        } catch (error) { if (attempt === 1) failure ??= error; }
      }
    }));
    if (open.size) for (const n of prs) {
      if (!(n.reviewThreads?.nodes ?? []).some((t: Node) => open.has(t?.id))) continue;
      const last = lastById.get(n.id);
      behind.add(n.id); n.sameAsk = !!last && asksAt(last) === asksAt(n);
      for (const was of last?.reviewThreads?.nodes ?? []) {
        const on = open.get(was?.id);
        if (on && was.comments) { on.first = was.first; on.comments = was.comments; }
      }
    }
    return { cost, failure, stopped, behind };
  }
  private async prune(prs: InboxPr[]) {
    const seen = await this.seen(); const keys = new Set(prs.map(p => prKeyOf(p.repo, p.number)));
    let changed = false;
    for (const [k, at] of Object.entries(seen)) if (!keys.has(k) && cacheAge(this.now(), at) > SEEN_KEEP_MS) { delete seen[k]; changed = true; }
    if (changed) this.seenStore?.set({ ...seen });
  }
  private async view(c: Cache | null): Promise<PrInboxView> {
    const started = ++this.replies;
    // The page's own PRs with people on them go into the worker's record too, so Home names who the page names.
    if (c) mergeAsked(ownAsked(c.prs, c.logins));
    const v = this.viewSync(c, await this.seen(), await this.sections());
    const reviews = await this.reviewCounts();
    const rows = await this.withQueues(await this.withRepairs(v.prs));
    const whom = await this.whom();
    const titles = await this.d.stackTitles?.(rows).catch(() => null);
    const known = await this.knownMerged(rows);
    // A row merged from this page stays where it was clicked, reading "Merged" (its outcome), until a search asked after
    // the click lands: moved to its new section at once, the rows under it would jump up as the developer looks.
    const prs = known.map((p, i) => p !== rows[i] && this.mergedInPlace(p, c) ? rows[i]! : p);
    // Settled again on the resolved rows: an override's label (a Graphite queue named "ship-it") is known only now.
    this.settleOutcomes(prs);
    // Nothing waits past here: the outcomes and the reply's place in the order are one moment's. Except when a newer
    // search landed meanwhile: this reply keeps the place it started at, so one built on that search is never dropped for it.
    // PRs read again on their own keep the search's `ask` and get a new `reused` (`rereadNow`).
    const turn = c && (this.cache?.ask !== c.ask || this.cache?.reused !== c.reused) ? started : ++this.replies;
    return { ...v, prs: nameStacks(prs, titles), outcomes: Object.fromEntries(this.outcomes), turn: { [this.boot]: turn }, ...whom, ...Object.keys(reviews).length ? { reviews } : {} };
  }
  private learnMerged(prs: readonly InboxPr[]) { for (const p of prs) if (p.state === "MERGED") this.merged.set(mergedKey(prKeyOf(p.repo, p.number)), p.mergedAt ?? this.now()); }
  private keepMerged(prs: InboxPr[], also?: ReadonlyMap<string, number>): InboxPr[] {
    if (!this.merged.size && !also?.size) return prs;
    return prs.map(p => {
      const key = mergedKey(prKeyOf(p.repo, p.number)); const at = this.merged.get(key) ?? also?.get(key);
      return at === undefined || p.state === "MERGED" ? p : { ...p, state: "MERGED" as const, mergedAt: at, autoMerge: false };
    });
  }
  /** The rows with every merge known now: the page's own, and those a tracked workspace recorded. */
  private async knownMerged(prs: InboxPr[]): Promise<InboxPr[]> {
    const also = await this.d.mergedAt?.().catch(() => undefined);
    // The page keeps a workspace's merge of a PR it lists: excluding the stack there takes the PR out of `also`.
    if (also?.size) this.noteMerged(prs.map(p => mergedKey(prKeyOf(p.repo, p.number))).filter(k => also.has(k)).map(k => [k, also.get(k)]));
    return this.keepMerged(prs, also);
  }
  /** Whether the row's own outcome still says it merged, over a list read before that click. */
  private mergedInPlace(p: InboxPr, c: Pick<Cache, "ask" | "reused"> | null): boolean {
    const o = this.outcomes.get(prKeyOf(p.repo, p.number));
    return o?.action === "merge" && o.state === "submitted" && !o.queued && !o.requested && !this.readSince(prKeyOf(p.repo, p.number), c);
  }
  /** The forge said these merged: every later search keeps it, and the saved copy says so now (a restart opens on it). */
  private noteMerged(merges: readonly (readonly [key: string, at?: number])[]) {
    const news = merges.filter(([k]) => !this.merged.has(mergedKey(k)));
    for (const [k, at] of news) this.merged.set(mergedKey(k), at ?? this.now());
    if (!news.length || !this.cache) return;
    this.persisting = this.persist(this.cache).catch(() => undefined);
  }
  private async reviewCounts(): Promise<Record<string, number>> {
    if (!this.d.reviews) return {};
    const counts: Record<string, number> = await this.d.reviews.counts().catch(() => ({}));
    // A review of a PR the list read merged has nothing left to go to.
    const merged = this.keepMerged(this.cache?.prs ?? []).filter(p => p.state !== "OPEN").map(p => prKeyOf(p.repo, p.number)).filter(k => counts[k]);
    if (merged.length) { await this.d.reviews.prune(merged).catch(() => undefined); for (const k of merged) delete counts[k]; }
    return counts;
  }
  /**
   * Each row's merge queue as the worker resolves it (invariant 829): the developer's setting, else what the read found,
   * a Graphite label counting only where the repository ships through Graphite (`queueFor`).
   */
  private async withQueues(prs: InboxPr[]): Promise<InboxPr[]> {
    return this.withShipping(await this.queuesOf(prs));
  }
  /** Each GitHub row's `graphite`: its repository ships through Graphite (`shipsViaGraphite`), asked once per repository. */
  private async withShipping(prs: InboxPr[]): Promise<InboxPr[]> {
    const ships = this.d.shipsViaGraphite; if (!ships) return prs;
    const byRepo = new Map<string, Promise<boolean>>();
    return Promise.all(prs.map(async p => {
      if (forgeOf(p.repo) !== "github") return p;
      if (!byRepo.has(p.repo)) byRepo.set(p.repo, Promise.resolve(ships(p.repo)).catch(() => false));
      const graphite = await byRepo.get(p.repo)!;
      if (graphite === !!p.graphite) return p;
      const { graphite: _was, ...rest } = p;
      return graphite ? { ...rest, graphite: true } : rest;
    }));
  }
  private async queuesOf(prs: InboxPr[]): Promise<InboxPr[]> {
    const queueFor = this.d.queueFor; if (!queueFor) return prs;
    const at = this.cache?.at ?? 0;
    const settled = (await this.settledQueues(prs, queueFor)).map(p => (labelQueue(p.queue) || statusOnly(p.queue)) && p.state === "OPEN" ? withQueueRead(p, { head: p.headSha, base: p.baseRef }, this.d.queueReads?.of(p.repo, p.number, at) ?? null) : p);
    // The PRs in a label queue through one above them. A pane's lone PR takes its stack from the list.
    const others = settled.some(p => labelQueue(p.queue)) ? (this.cache?.prs ?? []).filter(x => !settled.some(p => p.number === x.number && p.repo === x.repo)).map(x => ({ ...x, queue: this.d.labelQueues?.known(x.repo) ?? x.queue })) : [];
    const above = coveredBelow([...settled, ...others].map(p => ({ key: prKey(p), repo: p.repo, number: p.number, open: p.state === "OPEN", head: p.headRef, base: p.baseRef, labels: p.labels, queue: p.queue })));
    const byKey = new Map([...above].map(([row, number]) => [row.key, number]));
    // A queue known from its history, or only from the setting's label, is read again when it's due (the worker decides).
    for (const repo of new Set(settled.filter(p => p.state === "OPEN" && blockedByDesign(p.queue)).map(p => p.repo))) this.d.labelQueues?.want(repo);
    return settled.map(p => {
      const number = byKey.get(prKey(p));
      if (number) p = { ...p, queueAbove: number };
      const next = this.d.queueNext?.of({ repo: p.repo, number: p.number, head: p.headSha, queue: p.queue, state: inboxQueueState(p, this.now()) });
      if (next) p = { ...p, queueNext: next };
      if (!blockedByDesign(p.queue)) {
        // Blocked with nothing on the PR to say why: its repository may merge through an app of its own.
        if (p.queue?.kind !== "github" && p.state === "OPEN" && !p.draft && p.canMerge && p.blockedBy === RULES_BLOCK && (p.decision === "approved" || p.decision === "none")) this.d.labelQueues?.want(p.repo);
        return p;
      }
      // GitHub calls every PR there blocked, since only the queue's app may push to main: not the PR's doing.
      if (p.mergeable !== "blocked" || p.blockedBy !== RULES_BLOCK) return p;
      const { blockedBy: _, ...rest } = p;
      return { ...rest, mergeable: "clean" as const };
    });
  }
  /** The repository's queue changed (a setting, or a detection): the rows were read with the old one's check. */
  queueChanged(): void { this.details.clear(); this.markStale(); }
  private settledQueues(prs: InboxPr[], queueFor: NonNullable<PrInboxDeps["queueFor"]>): Promise<InboxPr[]> {
    const byRepo = new Map<string, Promise<RepoQueue>>();
    return Promise.all(prs.map(async p => {
      const found = p.queue ?? NO_QUEUE;
      const key = `${p.repo}\n${JSON.stringify(found)}`;
      if (!byRepo.has(key)) byRepo.set(key, Promise.resolve(queueFor(p.repo, found)).catch(() => found));
      const queue = await byRepo.get(key)!;
      return JSON.stringify(queue) === JSON.stringify(p.queue) ? p : { ...p, queue };
    }));
  }
  /** Each tracked PR's queued repair, read now (a send or a new repair moves it between reads of GitHub). */
  private async withRepairs(prs: InboxPr[]): Promise<InboxPr[]> {
    if (!this.d.repairOf && !this.d.optionalChecks && !this.d.trackedChecks && !this.d.queueFixingOf) return prs;
    return Promise.all(prs.map(async p => {
      const workspace = p.workspace;
      if (!workspace) return p;
      const key = prKeyOf(p.repo, p.number);
      p = await this.withTrackedChecks(p, workspace, key);
      const fixing = queueStuck(inboxQueueState(p, this.now())) && !!await Promise.resolve(this.d.queueFixingOf?.(workspace, key)).catch(() => false);
      if (fixing !== !!p.queueFixing) { const { queueFixing: _q, ...rest } = p; p = fixing ? { ...rest, queueFixing: true } : rest; }
      const repair = this.d.repairOf ? await Promise.resolve(this.d.repairOf(workspace, key)).catch(() => null) : null;
      // Add to repairs from the pane (invariant 222): its failing optional checks, from the workspace's stored read.
      const optional = this.d.optionalChecks ? await Promise.resolve(this.d.optionalChecks(workspace, key)).catch(() => null) : null;
      if (!repair && !p.repair && !optional?.failed.length && !p.optionalChecks) return p;
      const { repair: _old, optionalChecks: _was, ...rest } = p;
      return { ...rest, ...repair ? { repair } : {}, ...optional?.failed.length ? { optionalChecks: optional } : {} };
    }));
  }
  /**
   * A tracked GitLab MR's row with the failed jobs its workspace last read on the same head (`trackedChecks`): GitLab's
   * list carries no pipeline, so without this the row never knows a job failed. A read on another head says nothing.
   */
  private async withTrackedChecks(p: InboxPr, workspace: string, key: string): Promise<InboxPr> {
    if (!this.d.trackedChecks || p.checks.failed > 0) return p;
    const gitlab = forgeOf(p.repo) === "gitlab";
    // The page's search knows no required checks: a cancelled one is named only from the workspace's read (invariant 855).
    if (!gitlab && p.checks.state === "running") return p;
    const t = await Promise.resolve(this.d.trackedChecks(workspace, key)).catch(() => null);
    if (!t?.head || t.head !== p.headSha) return p;
    if (gitlab && t.failed.length) return { ...p, checks: { ...p.checks, state: "failed", failed: t.failed.length, failedNames: t.failed } };
    // Only checks whose newest run in this read is still cancelled: a rerun that passed since the workspace's read wins.
    // GitLab's list carries no pipeline, so its workspace's read is the only word, as for its failed jobs.
    const cancelled = (t.cancelled ?? []).filter(name => gitlab || p.checks.cancelledRuns?.includes(name));
    return cancelled.length ? { ...p, checks: { ...p.checks, cancelledNames: cancelled } } : p;
  }
  /** Whom Add reviewers asks (invariant 395): the saved lists and the newest record of a request per repository. */
  private async whom(): Promise<Pick<PrInboxView, "reviewers" | "lastAsked">> {
    const kept = await Promise.resolve(this.d.lastAsked?.()).catch(() => undefined) ?? {};
    const lastAsked: LastAsked = { ...kept };
    for (const record of [askedNow(), this.asked]) for (const [repo, a] of Object.entries(record)) if (!lastAsked[repo] || lastAsked[repo]!.at <= a.at) lastAsked[repo] = a;
    return { reviewers: reviewerConfig(), lastAsked };
  }
  /**
   * A merge the forge never confirmed, settled by what the rows say: merged is merged, and in the merge queue
   * (invariant 829) is the merge going ahead, said as "Added to merge queue" (`queued`). `prs` are rows with their queue resolved where the caller has it (`view`), so the outcome and
   * the row's word read the same facts.
   */
  private settleOutcomes(prs: readonly InboxPr[]) {
    for (const [k, o] of this.outcomes) {
      if (o.action !== "merge" || o.state !== "uncertain") continue;
      const p = prs.find(p => prKey(p) === k);
      if (!p) continue;
      if (p.state === "MERGED") this.outcomes.set(k, { ...o, state: "submitted", result: "" });
      else if (inQueue(inboxQueueState(p, this.now()))) this.outcomes.set(k, { ...o, state: "submitted", result: "", queued: true });
    }
  }
  private viewSync(c: Cache | null, seen: Record<string, number>, sections: PrSections): PrInboxView {
    // A queued batch's "running" stays until it settles, however long the queue (a-page-batch-replies-once-queued).
    // A done one also stays until a search asked after it lands: dropped over rows read before the click, the row would
    // offer again what was already done (merged-stays-merged).
    for (const [k, o] of this.outcomes) if (o.state !== "running" && cacheAge(this.now(), o.at) > 10 * 60_000 && (o.state !== "submitted" || !c || this.readSince(k, c))) { this.outcomes.delete(k); this.outcomeAsks.delete(k); }
    for (const [k, w] of this.writes) if (cacheAge(this.now(), w.at) > WRITE_KEEP_MS) this.writes.delete(k);
    // A merge the forge never confirmed is settled by the read: the PR merged means it went through, never "failed".
    // In the merge queue (invariant 829) settles it the same way: the merge is going ahead.
    this.settleOutcomes(c?.prs ?? []);
    const readingKeys = this.readingKeys();
    return { prs: c?.prs ?? [], logins: c?.logins ?? [], seen, sections, customKeys: c?.customKeys ?? {}, customErrors: c?.customErrors ?? {}, at: c?.at ?? null, error: c?.error ?? null, waitUntil: c?.waitBackground ? null : c?.waitUntil ?? null, outcomes: Object.fromEntries(this.outcomes), reading: !!this.inflight || !!this.rereading, ...(readingKeys ? { readingKeys } : {}), boot: this.boot };
  }

  /** A row as the developer's sent review left it, until GitHub's search shows a review as new (or WRITE_KEEP_MS). */
  private withReviewed(prs: InboxPr[], logins: readonly string[]): InboxPr[] {
    for (const [k, r] of this.reviewed) if (cacheAge(this.now(), r.at) > WRITE_KEEP_MS) this.reviewed.delete(k);
    if (!this.reviewed.size) return prs;
    return prs.map(p => {
      const r = this.reviewed.get(prKeyOf(p.repo, p.number));
      if (!r || (p.yourReview && p.yourReview.at >= r.at)) return p;
      // The pane's review line reads the reviewers: the developer is no longer waiting there either.
      return afterReview(p, r, logins);
    });
  }

  private withWrites(prs: InboxPr[], logins: readonly string[] = []): InboxPr[] {
    if (!this.writes.size) return prs;
    return prs.map(p => { let q = p; const key = prKeyOf(p.repo, p.number); for (const w of this.writes.values()) if (w.key === key) q = afterWrite(q, w.action, w.reviewers, logins); return q; });
  }

  /** Opening a PR in the pane marks it read at what it showed. Per host, so every device agrees. */
  async markSeen(key: string, updatedAt: number) {
    const seen = await this.seen();
    if ((seen[key] ?? 0) >= updatedAt) return { ok: true };
    seen[key] = updatedAt; this.seenStore!.set({ ...seen });
    return { ok: true };
  }

  /** The page's gear and Add section, and `set_pr_sections`: one whole value, checked by the same rules (invariant 375). */
  async setSections(next: PrSections) {
    const parsed = checkSections(next);
    const before = await this.sections();
    this.sectionsValue = parsed; this.sectionsStore!.set(parsed);
    // A new or changed filter is one more alias in the next search: read again on the page's next ask (the page asks
    // right after the save), keeping the last read's time on screen rather than "Not read yet".
    if (filtersChanged(before, parsed)) this.markStale();
    return parsed;
  }

  /**
   * The copy a batch acts on (a-click-draws-in-its-frame): the saved list the developer clicked on, never a fresh search
   * first. A due search still starts behind it. Only with no whole copy yet (a first open, a partial read) does it wait.
   * Each run is pinned to the head that copy showed (invariant 489), so an older copy can't act on a newer push.
   */
  private async actingCopy(): Promise<PrInboxView> {
    await this.load();
    return this.cache && !this.cache.partial ? this.read() : this.read({ wait: true });
  }
  /** What one batch action would do with these keys, from the last read. */
  async plan(action: BatchKind, keys: readonly string[], reviewers?: readonly string[], by?: "agent"): Promise<BatchPlan> {
    const v = await this.actingCopy();
    const inbox = buildInbox({ ...inboxInputOf(v, this.now()), prs: this.withWrites(v.prs, v.logins) });
    return this.agentsPlan(batchPlan(action, keys, inbox, reviewers), inbox, by);
  }
  /**
   * An agent's plan without what only a person may do (invariant 1234.3): in a repository whose queue merges by a label,
   * that label is the merge, so an agent adds it only to PRs agents merge (`mayLabel`: a No review repository), the ones under
   * them included. The developer's own click is never held.
   */
  private async agentsPlan(asked: BatchPlan, inbox: ReturnType<typeof buildInbox>, by?: "agent"): Promise<BatchPlan> {
    const plan = asked.action === "approve" ? await this.withoutHeld(asked) : asked;
    if (by !== "agent" || !["merge", "auto_merge", "fast_track"].includes(plan.action)) return plan;
    const held = new Set<string>();
    for (const r of plan.runs) if (blockedByDesign(inbox.rows.get(r.key)?.pr.queue) && !await this.d.agentMayMerge?.(r.key)) held.add(inbox.stacks.get(r.key)?.id ?? r.key);
    if (!held.size) return plan;
    const isHeld = (key: string) => held.has(inbox.stacks.get(key)?.id ?? key);
    return { ...plan, runs: plan.runs.filter(r => !isHeld(r.key)), first: plan.first.filter(k => !isHeld(k)), refused: [...plan.refused, ...plan.runs.filter(r => isHeld(r.key)).map(r => ({ key: r.key, why: AGENTS_ASK }))] };
  }
  /** A PR whose review waits for Undo gets that one, never an approval beside it (`a-held-review-goes-once`). */
  private async withoutHeld(plan: BatchPlan): Promise<BatchPlan> {
    const held = new Set(await this.d.reviews?.pending?.() ?? []);
    if (!plan.runs.some(r => held.has(r.key))) return plan;
    return { ...plan, runs: plan.runs.filter(r => !held.has(r.key)), first: plan.first.filter(k => !held.has(k)), refused: [...plan.refused, ...plan.runs.filter(r => held.has(r.key)).map(r => ({ key: r.key, why: "your review is being sent" }))] };
  }
  /**
   * Runs a batch: each run in order (a merge's stack base first), one stack after another; a failure stops only its
   * own stack. Approve is pinned to each row's head. Outcomes stay on the rows (keepInPlace) for 10 minutes.
   */
  /**
   * Runs a batch from the page or an agent. With `ack` (the page) it replies once the batch is queued: every PR reads
   * "running" with the batch's id, the writes run after the reply, one batch after another, and the rows and the Undo
   * follow the outcomes (a-page-batch-replies-once-queued). Without it (an agent's pr_batch) it waits for the answers.
   */
  async batch(action: BatchKind, keys: readonly string[], reviewers?: string[], o: { ack?: boolean; by?: "agent"; only?: readonly string[]; onSettled?: (results: { key: string; state: string; result: string }[]) => void } = {}): Promise<{ results: { key: string; state: string; result: string; reviewers?: string[]; undo?: boolean }[]; refused: BatchPlan["refused"]; batch: string; boot: string }> {
    if (!BATCH_ACTIONS.includes(action)) throw new Error(`Unknown action ${action}.`);
    const adds = addsNames(action) || tagsPr(action) || action === "remove_reviewers";
    if (reviewers?.length && !adds) throw new Error("Reviewers go only with add_reviewers or remove_reviewers.");
    if (tagsPr(action) && !reviewers?.length) throw new Error(`${action} takes names: ${action.endsWith("labels") ? "labels" : "assignees"}.`);
    if (action === "remove_reviewers" && !reviewers?.length) throw new Error("remove_reviewers takes reviewers: the logins whose review request to take back.");
    const v = await this.actingCopy();
    const inbox = buildInbox({ ...inboxInputOf(v, this.now()), prs: this.withWrites(v.prs, v.logins) });
    const plan = await this.agentsPlan(batchPlan(action, keys, inbox, reviewers), inbox, o.by);
    if (o.only && plan.runs.some(r => !o.only!.some(k => samePrKey(k, r.key)))) throw new Error("The stack changed since this was checked, so nothing ran. Run the dry run again.");
    const batch = `b${++this.batchSeq}-${this.now()}`;
    for (const r of plan.runs) this.claims.set(r.key, batch);
    if (!o.ack) return { ...(await this.runBatch(action, plan, inbox, reviewers, batch, o.by)), batch, boot: this.boot };
    for (const r of plan.runs) this.setOutcome(r.key, { batch, action, state: "running", result: "", at: this.now() });
    // `onSettled`: the batch's own answers once its writes ran (an Assistant card's press is recorded with them).
    const run = this.batches.then(() => this.runBatch(action, plan, inbox, reviewers, batch, o.by)).then(r => { o.onSettled?.(r.results); }, (e: unknown) => {
      // A batch that throws as a whole: each PR still running says why, so no row spins for good.
      const why = e instanceof Error ? e.message : String(e);
      for (const r of plan.runs) if (this.outcomes.get(r.key)?.batch === batch && this.outcomes.get(r.key)?.state === "running") this.setOutcome(r.key, { batch, action, state: "failed", result: why, at: this.now() });
      o.onSettled?.(plan.runs.map(r => ({ key: r.key, state: "failed", result: why })));
    });
    this.batches = run;
    return { results: plan.runs.map(r => ({ key: r.key, state: "running", result: "" })), refused: plan.refused, batch, boot: this.boot };
  }

  /** The page's queued batches run one after another (a-page-batch-replies-once-queued); close() waits for them. */
  private batches: Promise<void> = Promise.resolve();
  /**
   * This worker's boot: on every read and batch reply. Outcomes live in memory, so a page that queued under another
   * boot (a restart, a kill, a write held past the stop's deadline) settles what it waits on as unconfirmed.
   */
  readonly boot = randomUUID().slice(0, 8);
  /** The batch each PR's outcome belongs to: the latest that claimed it. An earlier batch never writes over a later one's. */
  private claims = new Map<string, string>();
  /** A PR left its label queue, so the ones under it did too: their "Added to merge queue" goes with it (invariant 1234). */
  private clearJoined(key: string, inbox: ReturnType<typeof buildInbox>) {
    const top = inbox.rows.get(key)?.pr; if (!labelQueue(top?.queue)) return;
    const open = inbox.stacks.get(key)?.prs.filter(p => p.state === "OPEN") ?? [];
    for (const p of open.slice(0, Math.max(0, open.findIndex(p => prKey(p) === key)))) {
      const o = this.outcomes.get(prKey(p));
      if (o?.queued && o.state === "submitted" && !hasLabel(p.labels, top.queue.label)) this.outcomes.delete(prKey(p));
    }
  }
  private put(key: string, batch: string, o: Outcome) { if (this.claims.get(key) === batch) this.setOutcome(key, o); }
  private batchSeq = 0;

  private async runBatch(action: BatchKind, plan: BatchPlan, inbox: ReturnType<typeof buildInbox>, reviewers: string[] | undefined, batch: string, by?: "agent"): Promise<{ results: { key: string; state: string; result: string; reviewers?: string[]; undo?: boolean }[]; refused: BatchPlan["refused"] }> {
    const results: { key: string; state: string; result: string; reviewers?: string[]; undo?: boolean }[] = [];
    const failedStacks = new Set<string>();
    // A merge acts once per stack, on the top PR it reaches: the chain base→top merges in one githubExecute.
    const stacked = mergesStack(action, plan.runs.map(r => inbox.rows.get(r.key)?.pr));
    const targets = stacked ? plan.runs.filter((r, i) => { const next = plan.runs[i + 1]; return !next || inbox.stacks.get(next.key)?.id !== inbox.stacks.get(r.key)?.id; }) : plan.runs;
    // Send fix sends each workspace's queued message once, however many of its PRs were picked.
    const sentFix = new Map<string, { state: "submitted" | "failed" | "uncertain"; result: string }>();
    for (const run of targets) {
      // The worker is stopping (close): what hasn't started says so instead of vanishing with the process. Nothing
      // was sent for these; the page reads failed with the reason, and the Undo offers nothing for them.
      if (this.closing) {
        for (const r of plan.runs) if (this.outcomes.get(r.key)?.batch === batch && this.outcomes.get(r.key)?.state === "running" && !results.some(x => x.key === r.key)) {
          this.put(r.key, batch, { batch, action, state: "failed", result: STOPPED_BEFORE, at: this.now() });
          results.push({ key: r.key, state: "failed", result: STOPPED_BEFORE });
        }
        break;
      }
      if (action === "send_fix") {
        const workspace = await this.d.workspaceOf(run.key).catch(() => null);
        this.put(run.key, batch, { batch, action, state: "running", result: "", at: this.now() });
        const out = !workspace ? { state: "failed" as const, result: "This PR isn't in a tracked workspace." }
          : sentFix.get(workspace) ?? await (this.d.sendFix ? this.d.sendFix(workspace) : Promise.reject(new Error("Sending a fix isn't available here.")))
            .catch((e: unknown) => ({ state: "failed" as const, result: e instanceof Error ? e.message : String(e) }));
        if (workspace) sentFix.set(workspace, out);
        this.put(run.key, batch, { batch, action, state: out.state, result: out.result, at: this.now() });
        results.push({ key: run.key, state: out.state, result: out.result });
        continue;
      }
      if (action === "rerun_checks") {
        // One PR at a time, at the head the row showed: the rule and the GitHub calls are PrActions.rerunChecks's.
        const p = inbox.rows.get(run.key)!.pr;
        this.put(run.key, batch, { batch, action, state: "running", result: "", at: this.now() });
        const out = await (this.d.rerunChecks ? this.d.rerunChecks(pageRerunTarget(run.key, run.head, p)) : Promise.reject(new Error("Rerunning checks isn't available here.")))
          .catch((e: unknown) => ({ state: "failed" as const, result: e instanceof Error ? e.message : String(e) }));
        this.put(run.key, batch, { batch, action, state: out.state, result: out.result, at: this.now() });
        results.push({ key: run.key, state: out.state, result: out.result });
        continue;
      }
      const stack = inbox.stacks.get(run.key)?.id ?? run.key;
      // A merge needs the PRs below it. Leaving a queue needs nothing: each PR is tried, and says its own result.
      if (action !== "dequeue" && !tagsPr(action) && failedStacks.has(stack)) {
        const result = "Skipped: a PR below it failed.";
        this.put(run.key, batch, { batch, action, state: "failed", result, at: this.now() });
        results.push({ key: run.key, state: "failed", result });
        continue;
      }
      const chain = stacked ? plan.runs.filter(r => (inbox.stacks.get(r.key)?.id ?? r.key) === stack) : [run];
      const prs = chain.map((r, i) => asPr(r.key, i ? chain[i - 1]!.key : null));
      const heads = Object.fromEntries(chain.map(r => [r.key, r.head]));
      for (const r of chain) this.put(r.key, batch, { batch, action, state: "running", result: "", at: this.now() });
      const workspace = await this.d.workspaceOf(run.key).catch(() => null);
      // Add reviewers asks the run's own people: the pick, else this PR's preset (invariant 395), never one list for all.
      const logins = action === "add_reviewers" ? run.reviewers : reviewers;
      const picked = logins?.length ? [logins] as const : [] as const;
      // Retarget's Undo goes back to the branch this worker's own Retarget moved it off; without that record, nothing to undo.
      const back = action === "unretarget" ? this.undoBase(run.key) ?? undefined : undefined;
      const out: { state: "submitted" | "failed" | "uncertain"; result: string; asked?: string[]; left?: string[]; merge?: string; merged?: string[]; from?: string } = action === "unretarget" && !back
        ? { state: "failed", result: "Nothing to undo: Follow-up has no Retarget of this PR from the last few minutes." }
        : await (by ? this.d.act(action, prs, heads, workspace, picked[0], back, by) : back ? this.d.act(action, prs, heads, workspace, undefined, back) : this.d.act(action, prs, heads, workspace, ...picked)).catch((e: unknown) => ({ state: "failed" as const, result: e instanceof Error ? e.message : String(e) }));
      // Who was asked: what the write says it asked, else the pick (remove_reviewers takes back exactly its list).
      const who = out.asked ?? logins ?? [];
      if (action === "add_reviewers" && out.state === "submitted" && who.length) {
        const record = { logins: who, at: this.now(), key: run.key };
        this.asked[repoKey(parsePrKey(run.key)?.repo ?? "")] = record;
        mergeAsked({ [repoKey(parsePrKey(run.key)?.repo ?? "")]: record });
      }
      this.noteMerged((out.merged ?? []).map(k => [k]));
      for (const r of chain) {
        // A stack that stopped partway: the PRs that merged say so, and only the rest failed.
        const landed = out.state !== "submitted" && !!out.merged?.some(k => samePrKey(k, r.key));
        if (landed) {
          const result = `Merged ${refOf(parsePrKey(r.key)?.repo ?? "", parsePrKey(r.key)?.number ?? 0)}.`;
          this.put(r.key, batch, { batch, action, state: "submitted", result, at: this.now() });
          results.push({ key: r.key, state: "submitted", result });
          continue;
        }
        // A label queue's label went on the top PR alone, so that one row's Undo takes the whole stack out again; on each
        // PR where every one needs it (invariant 1243), so each has its own.
        const joined = inbox.rows.get(r.key)?.pr.queue;
        const undo = stacked && out.state === "submitted" && out.merge === "queued" && labelQueue(joined) && (r === chain.at(-1) || !!joined.every);
        this.put(r.key, batch, { batch, action, state: out.state, result: out.result, at: this.now(), ...(out.state === "submitted" && out.merge === "queued" ? { queued: true } : {}), ...(out.state === "submitted" && out.merge === "requested" ? { requested: true } : {}), ...(undo ? { undo: true } : {}), ...(addsNames(action) && out.state === "submitted" && who.length ? { reviewers: who } : {}), ...(out.left?.length ? { left: out.left } : {}) });
        results.push({ key: r.key, state: out.state, result: out.result, ...(addsNames(action) && out.state === "submitted" && who.length ? { reviewers: who } : {}), ...(out.left?.length ? { left: out.left } : {}), ...(undo ? { undo: true } : {}) });
        const slot = writeSlot(action, who);
        // The pane's kept read is right at once, whatever GitHub's search still says (invariant 1468).
        const pane = action.endsWith("_assignees") && out.state === "submitted" ? this.details.get(r.key) : undefined;
        if (pane) pane.value = { ...pane.value, assignees: assigneesAfter(pane.value.assignees, { action, reviewers: who }, inbox.rows.get(r.key)?.pr.author) };
        // Replaced, it goes last: the writes are replayed in the order they were made.
        if (slot && (!stacked || undo) && out.state === "submitted") { this.writes.delete(`${r.key}|${slot}`); this.writes.set(`${r.key}|${slot}`, { key: r.key, action, reviewers: who, at: this.now(), ...(out.from ? { from: out.from } : {}) }); }
      }
      if (action === "dequeue" && out.state === "submitted") this.clearJoined(run.key, inbox);
      if (out.state !== "submitted") failedStacks.add(stack);
    }
    // Every PR this batch marked running ends settled (a-page-batch-replies-once-queued): a path that answered without
    // its outcome takes the answer it gave, and one that gave none reads failed. Never a row that runs for good.
    for (const r of plan.runs) {
      const o = this.outcomes.get(r.key);
      if (o?.batch !== batch || o.state !== "running") continue;
      const given = results.find(x => x.key === r.key);
      const result = given?.result || "Follow-up didn't get to this, so nothing was sent. Try again.";
      const state = given && given.state !== "running" ? given.state as "submitted" | "failed" | "uncertain" : "failed";
      this.put(r.key, batch, { batch, action, state, result, at: this.now() });
      if (!given) results.push({ key: r.key, state, result });
    }
    // Read again on the next ask, keeping the last read's time on screen (never "Not read yet" after an action): the
    // PRs acted on alone, or the whole list after what changes other PRs too (a merge, a queue, another base).
    if (ALONE.has(action)) this.touch(plan.runs.map(x => x.key)); else this.markStale();
    return { results, refused: plan.refused };
  }

  /**
   * The pane's read: the body as markdown, the signed URL of each image GitHub signed (bodyHTML) and the first page of
   * review threads, in one request (invariant 329: 1 point measured, the same as the description alone). Kept per
   * head and per the list's update time, so a new comment reads again and an unchanged PR doesn't.
   */
  async detail(key: string, o: { head?: string; /** Read from GitHub now, whatever is kept or on its way. */ again?: boolean } = {}): Promise<PrDetail> {
    if (isGithubRepo(parsePrKey(key)?.repo ?? "")) { this.looked.delete(key); this.looked.set(key, this.now()); }
    // Invariant 807: a read of this PR already at GitHub answers this one too (a link's read with no head, then the
    // list's pane with the head, ~100 ms apart), unless it turns out to be another head's; never a second request.
    const joined = this.detailReads.get(key);
    if (joined && !o.again) {
      const d = await joined.catch(() => null);
      if (d && (!o.head || this.details.get(key)?.head === o.head)) return d;
    }
    const read = this.detailNow(key, o).then(d => this.mergedDetail(d)).then(async d => ({ ...d, links: await this.textLinks(key, d, d.linked) }));
    this.detailReads.set(key, read);
    try { return await read; } finally { if (this.detailReads.get(key) === read) this.detailReads.delete(key); }
  }
  /** What each ref in these words links to (invariant 1447), from linked.json and the PR's own repository: no request. */
  private async textLinks(key: string, words: Parameters<typeof prTextLinks>[1], linked: PrIssueLink[]): Promise<Record<string, string>> {
    const pr = parsePrKey(key);
    return pr ? prTextLinks(pr, words, linked, linearHome(await this.d.linkedFile?.().catch(() => null) ?? null)) : {};
  }
  /** The pane's read with a merge it was too early for (merged-stays-merged). */
  private async mergedDetail(d: PrDetail): Promise<PrDetail> {
    if (d.state === "MERGED") { this.noteMerged([[d.key, d.pr?.mergedAt]]); return d; }
    const key = mergedKey(d.key);
    if (!this.merged.has(key)) {
      const at = (await this.d.mergedAt?.().catch(() => undefined))?.get(key);
      if (at === undefined) return d;
      this.noteMerged([[key, at]]);
    }
    return { ...d, ...(d.state ? { state: "MERGED" as const } : {}), ...(d.pr ? { pr: this.keepMerged([d.pr])[0]! } : {}) };
  }
  /** Detail reads in flight, by PR key (`detail` joins them). */
  private readonly detailReads = new Map<string, Promise<PrDetail>>();
  private async detailNow(key: string, o: { head?: string; again?: boolean }): Promise<PrDetail> {
    const lab = parsePrKey(key);
    // A merge request's pane is its description from the list; threads and files are GitHub's only for now (absent).
    if (lab && !isGithubRepo(lab.repo)) {
      // GitLab: what the list already gave (its assignees), and the branch's and workspace's issues; checks are a count.
      const mr = this.cache?.prs.find(p => prKey(p) === key);
      // A tracked merge request the list never read (the workspace sheet after a restart): read its description once.
      if (!this.bodies.has(key) && this.d.gitlab?.description) this.bodies.set(key, await this.d.gitlab.description(key));
      const body = this.bodies.get(key) ?? "";
      // Invariant 411: the project's own uploads load through glab (follow.pr-image), as GitHub's signed images do.
      const images = gitlabImages(lab.repo, body);
      this.images.learn(images);
      return { key, body, images, ...(mr ? { mine: mineOf(mr, this.cache?.logins ?? []) } : {}), threads: [], threadsTotal: 0, threadsCursor: null, reviews: [], files: [], filesTotal: 0, filesCursor: null,
        assignees: (mr?.assignees ?? []).map(login => ({ login })), linked: await this.linkedOf(key, mr?.headRef ?? "", []), checks: [], checksTotal: 0 };
    }
    const ref = this.githubRef(key);
    const known = this.cache?.prs.find(p => p.repo === ref.repo && p.number === ref.number);
    const kept = this.details.get(key);
    // A PR the list doesn't show (opened by its link) keeps its read for the page's own cadence.
    // A check finishing moves neither the head nor the PR's update time, so a read holding a running check is kept only
    // for the page's cadence (OPEN_MS); a settled one is kept until the head or update time moves (invariant 376).
    const fresh = kept && cacheAge(this.now(), kept.at) < OPEN_MS;
    // The row's count too: a check running past the page has no name in the pane's list (invariant 1215).
    const settled = kept && !kept.unread && !kept.value.checks.some(c => c.state === "running") && !kept.value.pr?.checks.running;
    // The caller's head wins (invariant 377): the workspace can see a push the list hasn't read yet.
    // Invariant 443: GitHub's signature on a private image lasts 300 s, so a read holding one is kept only SIGNED_FRESH_MS.
    const signedFresh = !kept || cacheAge(this.now(), kept.at) < SIGNED_FRESH_MS || !Object.values(kept.value.images).some(signedImage);
    if (kept && !kept.stale && !o.again && signedFresh && (!o.head || kept.head === o.head) && (known ? kept.head === known.headSha && kept.updatedAt === known.updatedAt && (settled || fresh) : fresh)) return this.queuedDetail({ ...kept.value, linked: await this.linkedOf(key, kept.branch, kept.closing) });
    const marked = this.marked, began = this.now();
    let reply: Node;
    try { reply = await withGithub({ path: "pr-details" }, () => this.d.repoApi.graphql(ref.repo, detailQuery(ref.number), ref.vars)); } catch (error) {
      // Invariant 438: a limit never blanks a read the pane has; it shows the last one and when GitHub resets.
      const e = error as { rateLimited?: boolean; resetAt?: number } | null;
      if (kept && e?.rateLimited) return this.queuedDetail({ ...kept.value, linked: await this.linkedOf(key, kept.branch, kept.closing), ...(e.resetAt ? { limitedUntil: e.resetAt } : {}) });
      throw error;
    }
    const pr = reply?.data?.repository?.pullRequest;
    if (!pr) {
      const issue = await this.issueOf(ref);
      if (issue) return { key, ...issue, images: {}, threads: [], threadsTotal: 0, threadsCursor: null, reviews: [], files: [], filesTotal: 0, filesCursor: null, assignees: [], linked: [], checks: [], checksTotal: 0 };
      throw new Error(`${changeNoun([ref.repo]).site} didn't return ${refOf(ref.repo, ref.number)}.`);
    }
    const threads = threadsOf(pr.reviewThreads);
    const reviews = reviewsOf(pr.submitted);
    const labels = this.d.labelQueues?.known(ref.repo) ?? null;
    const { closing, ...facts } = factsOf(pr, labels);
    const branch = String(pr.headRefName ?? known?.headRef ?? "");
    // The description's first, so the pane's cap (IMAGES_MAX) never drops one of its images for a comment's.
    const images = { ...signedImages(String(pr.body ?? ""), String(pr.bodyHTML ?? "")), ...reviewImages(pr.submitted), ...threadImages(pr.reviewThreads) };
    this.images.learn(images);
    // The PR's own row (invariant 462): what the list would draw for it, so a PR opened by its link has the same pane.
    const state = stateOf(pr.state);
    // Before the list's first read, the host's gh accounts stand in for its logins (local, no GitHub request).
    const logins = this.cache?.logins ?? await this.d.api.accounts().catch(() => [] as string[]);
    const node = rowNode(pr), listed = state && state !== "CLOSED" && pr.repository?.nameWithOwner;
    // The row counts every thread too; the pane's own list of them still pages on ask.
    const rest = listed ? await wholeThreads(node, v => withGithub({ path: "pr-details" }, () => this.d.repoApi.graphql(ref.repo, restThreadsQuery(true), v)), undefined, REST_PAGES * THREADS_CHUNK / THREADS_PAGE) : null, unread = !!rest?.failure;
    const row = listed ? parsePrNode(node, logins, new Set(known?.requested ? [key] : []), labels, this.stackRule) : null;
    // Its tracked workspace too, as the list's rows have (a local lookup): the pane's Open workspace and the workspace's
    // waiting line draw from the first frame instead of arriving with the list and moving the pane (invariant 807).
    if (row) await this.owner(row);
    const asks = asksAt(pr);
    // Threads not read: the row before says how many and whose turn, and a change request never reads as answered by them.
    if (row && (unread || rest?.stopped)) {
      const inList = unread ? this.cache?.prs.find(p => prKey(p) === key) : undefined, was = inList ?? (unread ? kept?.value.pr : undefined);
      if (was) row.threads = was.threads;
      // "pushed" and "re-requested" need no thread: this read says them, or they aren't so. "replied" stays the row's
      // before, for the change request it answered (as `keepTurn`), never for a newer one.
      if (row.answered !== "pushed" && row.answered !== "re-requested") {
        if (was?.answered === "replied" && was.headSha === row.headSha && was.decision === row.decision && (inList ? this.listAsks(key, asks) : kept?.asks === asks)) row.answered = "replied"; else delete row.answered;
      }
    }
    const value: PrDetail = { key, body: String(pr.body ?? ""), images, ...threads, reviews, ...filesOf(pr.files), ...facts, linked: await this.linkedOf(key, branch, closing),
      ...(typeof pr.viewerDidAuthor === "boolean" ? { mine: pr.viewerDidAuthor } : {}), ...(baseOf(pr) ? { base: baseOf(pr) } : {}),
      ...(typeof pr.title === "string" ? { title: pr.title } : {}), ...(state ? { state } : {}), ...(row ? { pr: row, logins } : {}) };
    // Someone assigned or taken off while GitHub was answering: its answer may be from before, so the write goes on top.
    for (const w of this.writes.values()) if (w.at >= began && w.action.endsWith("_assignees") && samePrKey(w.key, key)) value.assignees = assigneesAfter(value.assignees, w, row?.author);
    // The row's own update time when the list doesn't hold it yet (a PR opened by its link before the list read), so
    // the list's read of the same PR, landing after, reuses this one instead of asking GitHub again (invariant 807).
    // The reply's own update time when it draws no row, so which of the two reads lands first never moves the kept read
    // (invariant 443: a list landing after the pane's first read re-read a signed read inside its 300 s, 12-19).
    this.details.set(key, { head: String(pr.headRefOid ?? ""), updatedAt: known?.updatedAt ?? row?.updatedAt ?? ms(pr.updatedAt), at: this.now(), value, branch, base: pr.baseRefName && pr.baseRefName === pr.repository?.defaultBranchRef?.name && pr.rebased?.filteredCount === 0 ? String(pr.baseRefName) : "", closing, pending: pendingOf(pr), id: String(pr.id ?? ""), viewedAt: marked === this.marked ? this.now() : 0, unread, asks });
    if (this.details.size > 50) this.details.delete(this.details.keys().next().value!);
    return this.queuedDetail(value);
  }
  /** Whether the list's own read of a PR had the change request sent at `asks`, and no other. */
  private listAsks(key: string, asks: number): boolean {
    const read = [...this.lastReplies.values()].flatMap(r => [...r?.data?.open?.nodes ?? [], ...r?.data?.merged?.nodes ?? []]).filter(n => keyOf(n) === key);
    return read.length > 0 && read.every(n => asksAt(n) === asks);
  }
  /** GitHub numbers issues and PRs together, so a "#12" someone pointed at may be an issue: read only once it is no PR. */
  private async issueOf(ref: { repo: string; number: number; vars: Record<string, string> }): Promise<{ title: string; body: string; issue: string } | null> {
    const reply = await withGithub({ path: "pr-details" }, () => this.d.repoApi.graphql(ref.repo, issueQuery(ref.number), ref.vars));
    const i = reply?.data?.repository?.issue;
    return i ? { title: String(i.title ?? ""), body: String(i.body ?? ""), issue: String(i.url ?? githubIssueUrl(ref.repo, ref.number)) } : null;
  }
  /**
   * The pane's row with its repository's queue resolved like the list's (`withQueues`, invariant 829), on every return,
   * kept ones included, so a PR opened by its link reads the developer's setting: the cache keeps the read's raw facts.
   */
  private async queuedDetail<T extends { pr?: InboxPr }>(value: T): Promise<T> {
    if (!value.pr) return value;
    const [pr] = await this.withQueues([value.pr]);
    return pr === value.pr ? value : { ...value, pr };
  }
  /**
   * The pane's Linked (invariant 376): the issues the PR closes, its branch's Linear keys and its workspace's linked
   * issues, from linked.json and the kept Linear queue (file reads, never a request). Read on every pane read, so a link made since shows.
   */
  private async linkedOf(key: string, branch: string, closing: PrIssueLink[]): Promise<PrIssueLink[]> {
    const file = await this.d.linkedFile?.().catch(() => null) ?? null;
    const workspace = await this.d.workspaceOf(key).catch(() => null);
    const queue = await this.d.linearQueue?.().catch(() => []) ?? [];
    return prIssueLinks({ file, workspace, branch, closing, queue });
  }
  /**
   * The description and the developer's pending github.com review the pane last read (no request), for the review
   * box (server/pr-review.ts); null when nothing is kept.
   */
  /** The last list's PRs (no read): Settings' merge queue line for a repository no tracked PR shows (invariant 829). */
  lastPrs(): readonly InboxPr[] { return this.cache?.prs ?? []; }
  kept(key: string): { body: string; pending: PendingReview | null; base?: string | undefined } | null {
    const k = this.details.get(key);
    return k ? { body: k.value.body, pending: k.pending, base: k.value.base } : null;
  }
  /** After a review is sent: the pane reads again (the review is in the conversation) and so does the list. */
  reviewSent(key: string, event?: ReviewEvent) {
    this.details.delete(key);
    if (event) this.reviewed.set(key, { state: REVIEW_STATE[event], at: this.now() });
    if (this.cache) this.touch([key], this.withReviewed(this.cache.prs, this.cache.logins));
  }
  /** The next page of a PR's review threads, on ask only (the pane's "Show more", pr_detail's threads_after). */
  async threadsPage(key: string, after: string): Promise<Pick<PrDetail, "threads" | "threadsTotal" | "threadsCursor" | "images" | "links">> {
    const ref = this.githubRef(key);
    const reply = await withGithub({ path: "pr-details" }, () => this.d.repoApi.graphql(ref.repo, threadsQuery(ref.number), { ...ref.vars, after }));
    const pr = reply?.data?.repository?.pullRequest;
    if (!pr) throw new Error(`${changeNoun([ref.repo]).site} didn't return ${refOf(ref.repo, ref.number)}.`);
    const page = threadsOf(pr.reviewThreads);
    const images = threadImages(pr.reviewThreads);
    this.images.learn(images);
    const kept = this.details.get(key);
    if (kept) kept.value = { ...kept.value, images: { ...kept.value.images, ...images }, threads: [...kept.value.threads.filter(t => !page.threads.some(n => n.id === t.id)), ...page.threads], threadsCursor: page.threadsCursor };
    return { ...page, images, links: await this.textLinks(key, page, kept?.value.linked ?? []) };
  }
  /** The next page of a PR's changed files, on ask only (the pane's "Show more files", pr_detail's files_after). */
  async filesPage(key: string, after: string): Promise<Pick<PrDetail, "files" | "filesTotal" | "filesCursor">> {
    const ref = this.githubRef(key);
    const reply = await withGithub({ path: "pr-details" }, () => this.d.repoApi.graphql(ref.repo, filesQuery(ref.number), { ...ref.vars, filesAfter: after }));
    const pr = reply?.data?.repository?.pullRequest;
    if (!pr) throw new Error(`${changeNoun([ref.repo]).site} didn't return ${refOf(ref.repo, ref.number)}.`);
    const page = filesOf(pr.files);
    const kept = this.details.get(key);
    if (kept) kept.value = { ...kept.value, files: [...kept.value.files.filter(f => !page.files.some(n => n.path === f.path)), ...page.files], filesCursor: page.filesCursor };
    return page;
  }
  /**
   * The developer's Viewed marks (invariant `viewed-is-githubs-mark`), GitHub's own, so github.com and this view agree. A
   * mark made on github.com moves neither the head nor the PR's update time, so the kept read can't tell: they are read
   * again on ask, at most every OPEN_MS (a page of files a point). With `path`, marks a file the read listed, or unmarks it.
   */
  async viewed(key: string, path?: string, on = true): Promise<{ viewed: Record<string, boolean | "changed"> }> {
    const { ref, noun } = path ? await this.listed(key, path) : { ref: this.githubRef(key), noun: null };
    if (!this.details.has(key)) await this.detail(key);
    const put = (marks: ReadonlyMap<string, PrFile["viewed"]>) => { const k = this.details.get(key); if (k) k.value = { ...k.value, files: k.value.files.map(f => marks.has(f.path) ? { ...f, viewed: marks.get(f.path) } : f) }; };
    const kept = this.details.get(key)!;
    if (path) {
      const field = on ? "markFileAsViewed" : "unmarkFileAsViewed";
      this.marked++;
      const reply = await withGithub({ path: "pr-actions" }, () => this.d.repoApi.graphql(ref.repo, viewedMutation(field), { pr: kept.id, path }));
      if (!reply?.data?.[field]?.pullRequest) throw new Error(firstError(reply) ?? `${noun!.site} didn't confirm it.`);
      this.marked++;
      put(new Map([[path, on]]));
    } else if (cacheAge(this.now(), kept.viewedAt) >= OPEN_MS) {
      const was = this.marked, marks = new Map<string, PrFile["viewed"]>();
      kept.viewedAt = this.now();
      let after: string | undefined;
      do {
        const files = (await withGithub({ path: "pr-details" }, () => this.d.repoApi.graphql(ref.repo, viewedQuery(ref.number, after), ref.vars)))?.data?.repository?.pullRequest?.files;
        for (const n of files?.nodes ?? []) if (n?.viewerViewedState in VIEWED) marks.set(String(n.path), VIEWED[n.viewerViewedState]);
        after = files?.pageInfo?.hasNextPage ? String(files.pageInfo.endCursor) : undefined;
      } while (after && marks.size < kept.value.files.length);
      if (was === this.marked) put(marks);
    }
    return { viewed: Object.fromEntries(this.details.get(key)!.value.files.flatMap(f => f.viewed === undefined ? [] : [[f.path, f.viewed]])) };
  }
  /** A changed file the PR's read listed, reading further file pages until it shows; anything else is refused unread. */
  private async listed(key: string, path: string) {
    const ref = this.githubRef(key);
    let d = this.details.get(key)?.value ?? await this.detail(key);
    let index = d.files.findIndex(f => f.path === path);
    for (let pages = 0; index < 0 && d.filesCursor && pages < 30; pages++) {
      await this.filesPage(key, d.filesCursor);
      d = this.details.get(key)!.value; index = d.files.findIndex(f => f.path === path);
    }
    const noun = changeNoun([ref.repo]);
    if (index < 0) throw new Error(`That file isn't in ${refOf(ref.repo, ref.number)} any more. Read the ${noun.short} again.`);
    if (!this.d.repoApi.rest) throw new Error(`${noun.site} patches can't be read here.`);
    const head = this.details.get(key)!.head;
    return { ref, d, index, noun, head };
  }
  /**
   * One changed file's patch, read when the file opens (invariant 331, `pr-files-ride-the-description-read`): the REST
   * files page that holds it (100 files a page, the same order as the list), read once for the PR's head and kept, so
   * every other file on that page opens without a read. Only a file the PR's read listed; nothing is read otherwise.
   */
  async patch(key: string, path: string, max = PATCH_LINES): Promise<PrPatch> {
    const { ref, d, index, noun } = await this.listed(key, path);
    const last = Math.max(1, Math.ceil(Math.max(d.filesTotal, d.files.length) / FILES_PAGE));
    const first = Math.floor(index / FILES_PAGE) + 1;
    // The page the list order puts it on first; GitHub's REST order is the same, so the others are a fallback.
    for (const page of [first, ...Array.from({ length: Math.min(last, 30) }, (_, i) => i + 1).filter(p => p !== first)]) {
      const got = await this.patchPage(key, page);
      if (got.has(path)) {
        const { patch, head: at } = got.get(path)!, of = at ? { head: at } : {};
        if (patch === null) return { key, path, patch, why: `${noun.site} shows no patch for this file (binary, or too large to show). Open it on ${noun.site}.` };
        return { key, path, patch, why: null, ...patchMarks(path, patch, max), ...of };
      }
    }
    throw new Error(`${noun.site} didn't return ${path} for ${refOf(ref.repo, ref.number)}. Read the ${noun.short} again.`);
  }
  /** One page of GitHub's list of the PR's files, with their patches, for the PR as it was read last. */
  private patchPage(key: string, page: number): Promise<Map<string, PageFile>> {
    const ref = this.githubRef(key), { head, value: d } = this.details.get(key)!, of = `${head} ${d.base}`;
    let kept = this.patches.get(key);
    if (!kept || kept.of !== of) { kept = { of, pages: new Map() }; this.patches.set(key, kept); if (this.patches.size > 20) this.patches.delete(this.patches.keys().next().value!); }
    // The read itself is kept, so two asks at once (the All view scrolling fast) share one; a failed one is asked again.
    const pages = kept.pages, reading = pages.get(page); if (reading) return reading;
    const mine = (async () => { const rows = await withGithub({ path: "pr-details" }, () => this.d.repoApi.rest!(ref.repo, `repos/${ref.repo}/pulls/${ref.number}/files?per_page=${FILES_PAGE}&page=${page}`));
      const all: Node[] = (Array.isArray(rows) ? rows : []).filter((r: Node) => r && typeof r.filename === "string"), refAt = (r: Node | undefined) => /[?&]ref=([0-9a-f]+)$/i.exec(String(r?.contents_url))?.[1];
      // A deleted file names a commit of the base, where it still was: the page is of the commit the others name, and with no other nobody can say.
      const by = refAt(all.find(r => r.status !== "removed"));
      const got = new Map(all.map(r => [String(r.filename), { patch: typeof r.patch === "string" ? r.patch as string : null, head: r.status === "removed" ? by : refAt(r),
        status: String(r.status), from: String(r.previous_filename ?? ""), plus: Number(r.additions) || 0, minus: Number(r.deletions) || 0, blob: typeof r.sha === "string" ? r.sha : null }] as const));
      this.noteDiff(key, head, d.filesTotal, got); return got; })();
    pages.set(page, mine); const drop = () => { if (pages.get(page) === mine) pages.delete(page); };
    // GitHub's files page can be a push behind (or ahead): it isn't kept as this head's.
    mine.then(m => { if ([...m.values()].some(x => x.head && x.head !== head)) setTimeout(drop, 3e3).unref?.(); }, drop);
    return mine;
  }
  /** Remembers a page of the diff on the commit it was made for. Not one of another commit than the PR was read on, nor one that names none: it isn't known whose it is. */
  private noteDiff(key: string, head: string, total: number, page: Map<string, PageFile>): void {
    if (total > DIFF_FILES || [...page.values()].some(f => f.head !== head)) return;
    const id = `${key}@${head}`, was = this.diffs.get(id), files = new Map(was?.files), diff: Diff = { total, files, ...(was && (was.torn || was.total !== total) ? { torn: true } : {}) };
    // The same commit against another base is another diff: which of them was on screen isn't known.
    for (const [path, f] of page) { const had = files.get(path); if (had && !sameFile(had, f)) diff.torn = true; files.set(path, f); }
    const sizeOf = (d: Diff) => { let n = 0; for (const f of d.files.values()) n += f.patch?.length ?? 0; return n; };
    if (sizeOf(diff) > DIFF_CHARS) { diff.torn = true; files.clear(); }
    this.diffs.delete(id); this.diffs.set(id, diff);
    // One dropped can't be compared with any more, which counts as changed.
    let all = 0; for (const d of this.diffs.values()) all += sizeOf(d);
    for (const [k, d] of this.diffs) { if (this.diffs.size <= DIFFS_KEPT && all <= DIFFS_CHARS) break; this.diffs.delete(k); all -= sizeOf(d); }
  }
  /**
   * How many of the PR's files are another change on commit `now` than on `was`, which the developer looked at
   * (`the-same-changes-need-no-second-look`): 0 only when every one was read on both and is the same. Null: nobody can
   * tell, and it counts as changed. Compared as GitHub shows each commit's diff, since a commit whose parent in a stack
   * was rewritten can't be compared with the base any more. A diff of `was` this worker never read whole asks GitHub nothing.
   */
  async changedSince(a: { key: string; was: string; now: string }): Promise<number | null> {
    const ref = this.githubRef(a.key), had = this.diffs.get(`${a.key}@${a.was}`);
    if (!had || had.torn || had.files.size !== had.total || !this.d.repoApi.rest) return null;
    if (this.details.get(a.key)?.head !== a.now) await this.detail(a.key, { head: a.now });
    const d = this.details.get(a.key); if (d?.head !== a.now || !d.value.filesTotal || d.value.filesTotal > DIFF_FILES) return null;
    await Promise.all(Array.from({ length: Math.ceil(d.value.filesTotal / FILES_PAGE) }, (_, i) => this.patchPage(a.key, i + 1)));
    const now = this.diffs.get(`${a.key}@${a.now}`), all = changedFiles(had, now); if (!all) return null;
    if (all.changed || !all.moved.length) return all.changed;
    if (all.moved.length > MOVED_FILES) return null;
    try {
      for (const path of all.moved) {
        const [was, is] = await Promise.all([this.text(ref.repo, a.was, path), this.text(ref.repo, a.now, path)]);
        if (!sameSpot(had.files.get(path)!, now!.files.get(path)!, was, is)) return null;
      }
      return 0;
    } catch (e) { if (e instanceof NoText || (e as { status?: unknown }).status === 404) return null; throw e; }
  }
  /**
   * One changed file's patch with the unchanged lines the developer opened (`unfolding-reads-one-file-once`): the file
   * whole at the patch's own head, one REST read on the first ask and kept, so its other bars open without one. After a
   * push GitHub's files page can be a head ahead of the kept detail (or behind it). It names its commit, so a patch of
   * another head is checked against the file: when they differ both are dropped and all is read again, once.
   */
  async lines(key: string, path: string, open: readonly LineRange[], again = false): Promise<PrPatch> {
    const { ref, noun, head } = await this.listed(key, path);
    const reading = this.text(ref.repo, head, path);
    const [text, p] = await Promise.all([reading, this.patch(key, path, ALL_PATCH_LINES)]);
    if (this.details.get(key)?.head !== head) return this.lines(key, path, open, again); // pushed to meanwhile: both at the new head
    if (p.patch === null) return p;
    if (p.head !== head && !patchFits(p.patch, text)) {
      this.patches.delete(key); this.texts.delete(`${ref.repo}@${head}:${path}`);
      if (again) throw new Error(`These lines can't be opened right now: ${noun.site} is still catching up with a push to this ${noun.short}. Try again in a moment.`);
      await this.detail(key, { again: true });
      return this.lines(key, path, open, true);
    }
    const opened = openedRanges(open, text.length, ALL_PATCH_LINES);
    const patch = unfoldPatch(p.patch, text, opened);
    return { ...p, patch, ...patchMarks(path, patch, Infinity), open: opened, total: text.length, head };
  }
  /** A file's lines on one commit, read once and kept. */
  private text(repo: string, head: string, path: string): Promise<string[]> {
    const id = `${repo}@${head}:${path}`;
    let reading = this.texts.get(id);
    if (!reading) {
      const mine = reading = withGithub({ path: "pr-details" }, () => this.d.repoApi.rest!(repo, `repos/${repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${head}`)).then(v => {
        const r = v as Node;
        if (r?.encoding !== "base64" || typeof r.content !== "string") throw new NoText(`GitHub doesn't send this file (too large, or not text). Open it on GitHub.`);
        const lines = Buffer.from(r.content, "base64").toString("utf8").split("\n");
        if (lines.at(-1) === "") lines.pop();
        return lines;
      });
      this.texts.set(id, mine); if (this.texts.size > TEXTS_KEPT) this.texts.delete(this.texts.keys().next().value!);
      mine.catch(() => { if (this.texts.get(id) === mine) this.texts.delete(id); });
    }
    return reading;
  }
  /** Where a commit left the base branch: what its diff starts from. One read, however many comments ask at once. */
  private leftAt(repo: string, base: string, head: string): Promise<string> {
    const id = `${repo}:${base}...${head}`, asked = this.lefts.get(id); if (asked) return asked;
    const mine = withGithub({ path: "pr-details" }, () => this.d.repoApi.rest!(repo, `repos/${repo}/compare/${encodeURIComponent(base)}...${head}?per_page=1`)).then(v => {
      const sha = (v as Node)?.merge_base_commit?.sha; if (typeof sha !== "string") throw new NoText("GitHub doesn't say where that commit left the base branch."); return sha;
    }).finally(() => { this.lefts.delete(id); });
    this.lefts.set(id, mine); return mine;
  }
  /**
   * Where a comment's lines are after a push (`a-place-that-repeats-is-no-proof`): the file whole on both commits, a read
   * each at most (the page checks that the code is there). A deleted line is counted in the file the diff starts from, which
   * a push may move as well: that one is looked at, on where both commits left the base branch. Only on the default branch, and when the PR never had another base: a parent that was amended, or merged, meets the old commit at a file the comment was never counted in. Null: gone, or nobody can tell, a file GitHub doesn't send too. Throws while GitHub can't be asked.
   */
  async lineNow(a: { key: string; path: string; side: "old" | "new"; was: string; now: string; from: number; line: number }): Promise<number | null> {
    const { ref } = await this.listed(a.key, a.path);
    try {
      let at = [a.was, a.now] as const;
      if (a.side === "old") {
        // Counted on another base (`onBase`): not a commit's file.
        if (a.was.endsWith("-")) return null;
        // The base as it is with that commit: one read before it may have been another.
        if (this.details.get(a.key)!.head !== a.now) await this.detail(a.key, { head: a.now });
        const { base, head } = this.details.get(a.key)!; if (!base || head !== a.now) return null;
        at = await Promise.all([this.leftAt(ref.repo, base, a.was), this.leftAt(ref.repo, base, a.now)]);
      }
      if (at[0] === at[1]) return a.from;
      const [was, now] = await Promise.all([this.text(ref.repo, at[0], a.path), this.text(ref.repo, at[1], a.path)]);
      return lineNow(was, now, a.from, a.line - a.from + 1);
    } catch (e) { if (e instanceof NoText || (e as { status?: unknown }).status === 404) return null; throw e; }
  }
  /** Several files' patches for the All view (`also`), whole up to ALL_PATCH_LINES: the same kept pages, no read of their own. One that can't be read says so and the rest come. */
  async severalPatches(key: string, paths: readonly string[]): Promise<PrPatch & { also: PrPatch[] }> {
    const [first, ...also] = await Promise.all([...new Set(paths)].map(path => this.patch(key, path, ALL_PATCH_LINES).catch((e: unknown): PrPatch => ({ key, path, patch: null, why: null, error: e instanceof Error ? e.message : String(e) }))));
    return { ...first!, also };
  }
  private githubRef(key: string) {
    const ref = parsePrKey(key);
    if (!ref || !isGithubRepo(ref.repo)) throw new Error("Threads and files aren't read for GitLab merge requests yet; open it on GitLab.");
    const [owner, name] = ref.repo.split("/");
    return { ...ref, vars: { owner: owner!, name: name! } };
  }

  /**
   * A thread of this PR that the pane's read returned (invariant 330, `a-thread-write-names-a-thread-it-read`): the
   * kept read, else the first page read fresh, else the next pages GitHub has. Never a guess from an id alone.
   */
  private async threadOf(key: string, id: string): Promise<ReviewThread> {
    let d = this.details.get(key)?.value ?? await this.detail(key);
    let found = d.threads.find(t => t.id === id);
    for (let pages = 0; !found && d.threadsCursor && pages < 10; pages++) {
      await this.threadsPage(key, d.threadsCursor);
      d = this.details.get(key)!.value; found = d.threads.find(t => t.id === id);
    }
    if (!found) throw new Error(`That thread isn't on ${prRef(key)} any more. Read the ${changeNoun([parsePrKey(key)?.repo ?? ""]).short} again.`);
    return found;
  }
  /** A thread as an agent's own read of it has it: `last` is the newest comment it could see, null when the thread has more. */
  async threadRead(key: string, id: string): Promise<{ where: string; last: string | null }> {
    const t = await this.threadOf(key, id);
    return { where: threadWhere(t), last: t.more ? null : t.comments.at(-1)?.id ?? null };
  }
  /**
   * These threads as GitHub has them now, with their newest comments, in one request: what is looked at right before a
   * prepared answer goes out (server/pr-answers.ts). The pane's read holds only the first comments of a thread. Throws
   * when any of it couldn't be read; one that is gone is left out.
   */
  async threadTails(key: string, ids: readonly string[]): Promise<Tails> {
    const written = new Set<string>();
    this.tailReads.add(written);
    try { return await this.readTails(key, ids, written); } finally { this.tailReads.delete(written); }
  }
  /** The reads of threads on their way, each with the threads a write went to meanwhile: what it says of those may be older. */
  private tailReads = new Set<Set<string>>();
  private async readTails(key: string, ids: readonly string[], written: ReadonlySet<string>): Promise<Tails> {
    const { repo, number } = parsePrKey(key)!;
    if (forgeOf(repo) !== "github") throw new Error("Follow-up can't answer review comments on GitLab.");
    const [owner, name] = repo.split("/"), threads: [string, ThreadTail][] = [];
    let open: boolean | null = null;
    for (let i = 0; i < ids.length; i += THREADS_CHUNK) {
      const reply = await withGithub({ path: "pr-actions" }, () => this.d.repoApi.graphql(repo, tailsQuery(number, ids.slice(i, i + THREADS_CHUNK)), { owner: owner!, name: name! }));
      const state = reply?.data?.repository?.pullRequest?.state;
      // A thread that is gone comes back as null with an error of its own; anything else that failed is no answer.
      if (typeof state !== "string" || !Array.isArray(reply.data.nodes) || (reply.errors ?? []).some((e: Node) => e?.type !== "NOT_FOUND")) throw new Error(firstError(reply) ?? "GitHub didn't return the threads.");
      open = state === "OPEN" && open !== false;
      for (const t of reply.data.nodes as Node[]) if (typeof t?.id === "string") threads.push([t.id, { resolved: !!t.isResolved, canReply: !!t.viewerCanReply, canResolve: !!t.viewerCanResolve, comments: (t.comments?.nodes ?? []).map((c: Node) => ({ ...commentOf(c), edited: ms(c.updatedAt) || ms(c.createdAt) })) }]);
    }
    // What the kept read says of them follows, so a write after this one goes by the thread as it is now.
    const kept = this.details.get(key), fresh = new Map(threads);
    if (kept) kept.value = { ...kept.value, threads: kept.value.threads.map(t => { const now = written.has(t.id) ? undefined : fresh.get(t.id); return now ? { ...t, resolved: now.resolved, canReply: now.canReply, canResolve: now.canResolve } : t; }) };
    // A comment the kept read lacks, or one deleted since: the next read of the pull request asks GitHub, whatever the list
    // knows of it by now. An agent that is sent back to read it would else be shown the same words again.
    if (kept?.value.threads.some(t => { const last = written.has(t.id) || t.more ? undefined : fresh.get(t.id)?.comments.at(-1); return last && last.id !== t.comments.at(-1)?.id; })) kept.stale = true;
    return { open: open === true, threads: fresh };
  }
  /** Why an agent can't take this action here, by the repository's Review comments setting; null for the developer. */
  private agentBlocked(key: string, actor: Actor): string | null {
    if (actor.kind !== "agent") return null;
    const repo = parsePrKey(key)?.repo ?? "";
    const mode = this.d.reviewComments?.(repo) ?? "reply";
    return mode === "reply" ? null
      : `Review comments for ${repo} are left to people (Settings → Pull requests → How they ship → Review comments: ${mode === "fix" ? "Fix only" : "Off"}), so an agent doesn't reply or resolve there.`;
  }
  /** What a thread action would do: the thread as read, the change and any refusal (the dry run; writes nothing). */
  async threadPlan(key: string, id: string, action: ThreadAction, body: string | undefined, actor: Actor): Promise<ThreadPlan> {
    const t = await this.threadOf(key, id);
    // A long thread's kept read ends before its newest comment.
    const last = t.more ? (await this.threadTails(key, [id]).catch(() => null))?.threads.get(id)?.comments.at(-1) ?? null : t.comments.at(-1) ?? null, shown = last ?? t.comments.at(-1);
    return {
      key, thread: id, where: threadWhere(t), action, resolved: t.resolved,
      last: shown ? { author: shown.author, text: shown.body.length > 280 ? `${shown.body.slice(0, 280)}…` : shown.body } : null, ...(last ? { newest: last.id } : {}),
      ...(action === "reply" ? { body: body ?? "" } : {}),
      refused: this.agentBlocked(key, actor) ?? threadRefusal(t, action) ?? (action === "reply" && !body?.trim() ? "Write a reply first." : null),
    };
  }
  /**
   * Replies to, resolves or unresolves one thread (the pane's buttons, and pr_reply / pr_resolve once confirmed). A
   * resolve that changes nothing writes nothing. The kept read takes the result, so the pane redraws without a read,
   * and the list reads again on its next ask (the row's threads column). `posted: false` on an error says that nothing
   * was written: it never went out, or GitHub refused it.
   */
  async threadAct(key: string, id: string, action: ThreadAction, body: string | undefined, actor: Actor): Promise<ReviewThread> {
    let out = false;
    const wrote = () => { for (const read of this.tailReads) read.add(id); };
    try { return await this.threadWrite(key, id, action, body, actor, () => { out = true; wrote(); }); }
    catch (error) { throw !out || error instanceof UnsettledError ? Object.assign(error as Error, { posted: false }) : error; }
  }
  private async threadWrite(key: string, id: string, action: ThreadAction, body: string | undefined, actor: Actor, goesOut: () => void): Promise<ReviewThread> {
    const blocked = this.agentBlocked(key, actor);
    if (blocked) throw new Error(blocked);
    const text = (body ?? "").trim();
    if (action === "reply" && !text) throw new Error("Write a reply first.");
    if (text.length > REPLY_MAX) throw new Error(`A reply here is at most ${REPLY_MAX} characters.`);
    const t = await this.threadOf(key, id);
    const why = threadRefusal(t, action);
    if (why) throw new Error(why);
    if ((action === "resolve" && t.resolved) || (action === "unresolve" && !t.resolved)) return t;
    const repo = parsePrKey(key)!.repo;
    let next: ReviewThread;
    goesOut();
    if (action === "reply") {
      const reply = await withGithub({ path: "pr-actions" }, () => this.d.repoApi.graphql(repo, REPLY_MUTATION, { thread: id, body: text }));
      const c = reply?.data?.addPullRequestReviewThreadReply?.comment;
      if (!c) throw notTaken(reply, `${changeNoun([repo]).site} didn't take the reply.`);
      next = { ...t, comments: [...t.comments, commentOf(c)] };
      const images = pairImages(String(c.body ?? ""), String(c.bodyHTML ?? ""));
      this.images.learn(images);
      const held = this.details.get(key);
      if (held && Object.keys(images).length) held.value = { ...held.value, images: { ...held.value.images, ...images } };
    } else {
      const field = action === "resolve" ? "resolveReviewThread" : "unresolveReviewThread";
      const reply = await withGithub({ path: "pr-actions" }, () => this.d.repoApi.graphql(repo, action === "resolve" ? RESOLVE_MUTATION : UNRESOLVE_MUTATION, { thread: id }));
      const th = reply?.data?.[field]?.thread;
      if (!th || typeof th.isResolved !== "boolean") throw notTaken(reply, `${changeNoun([repo]).site} didn't confirm it.`);
      next = { ...t, resolved: th.isResolved };
    }
    // Again: a read that began after the write went out may still have the state before it.
    goesOut();
    const kept = this.details.get(key);
    if (kept) kept.value = { ...kept.value, threads: kept.value.threads.map(x => x.id === id ? next : x) };
    // Its row is read again on the next ask (its threads column); the rest of the list keeps its own time.
    this.touch([key]);
    return next;
  }

  /**
   * One image of a PR's words as a data: URL (invariant 443): GitHub's signed hosts and its camo proxy, a GitLab
   * project's upload through glab (invariant 411), or another https host only when a read of a PR paired it (public
   * addresses only). Only image bytes, at most 5 MB; kept in memory by the source as written, never stored.
   */
  async image(url: string): Promise<{ dataUrl: string }> {
    let u: URL; try { u = new URL(url); } catch { throw new Error("Not an image link."); }
    const hit = this.images.cached(url);
    if (hit) return { dataUrl: hit };
    const github = u.protocol === "https:" && GITHUB_IMAGE_HOSTS.includes(u.hostname);
    // A GitLab project's upload on a host Follow-up follows (invariant 411): read through glab, the same caps.
    const hosts = !github && this.d.gitlab?.image ? new Set((await this.d.gitlab.hosts()).map(h => h.toLowerCase())) : null;
    const lab = hosts ? gitlabUploadOfUrl(url, h => hosts.has(h.toLowerCase())) : null;
    const other = !github && !lab && u.protocol === "https:" && this.images.known(url);
    if (!github && !lab && !other) throw new Error("Only images GitHub signed, a GitLab project's uploads or images a PR's words name load here; open the others in the browser.");
    let bytes: Uint8Array;
    if (lab) bytes = await this.d.gitlab!.image!(lab.host, lab.api, MAX_IMAGE_BYTES).catch((e: unknown) => { throw new Error(`GitLab didn't give the image: ${(e as Error).message}`); });
    else if (github || this.d.fetchImage) {
      const host = github ? "GitHub" : "The image's host", abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), this.d.imageLimitMs ?? IMAGE_LIMIT_MS);
      try {
        const response = await (this.d.fetchImage ?? fetch)(u.toString(), { redirect: "error", signal: abort.signal });
        if (!response.ok) throw new Error(github && SIGNED_HOSTS.includes(u.hostname) && (response.status === 403 || response.status === 404)
          ? "GitHub's link to the image expired. Read the PR again." : `${host} answered ${response.status} for the image.`);
        bytes = new Uint8Array(await response.arrayBuffer());
      } catch (error) {
        throw abort.signal.aborted ? new Error(`${host} didn't send the image in time.`) : error;
      } finally { clearTimeout(timer); }
    } else bytes = await fetchPublicImage(u.toString());
    const dataUrl = imageDataUrl(bytes);
    this.images.keep(url, dataUrl);
    return { dataUrl };
  }
  async flush() { await this.persisting; await Promise.all([this.seenStore?.flush(), this.sectionsStore?.flush(), this.savedStore?.flush()]); }
  /**
   * Stops taking queued work: the batch running finishes the PR it is on, the rest read failed (STOPPED_BEFORE). Waits
   * up to `ms` for that (the worker's stop bounds it by its own deadline, server/teardown.ts), then saves.
   */
  async close(ms = 500) { this.closing = true; await Promise.race([this.batches, new Promise(res => setTimeout(res, ms).unref?.())]); await this.flush().catch(() => undefined); }
  private closing = false;
}


const FILE_FIELDS = "totalCount pageInfo { hasNextPage endCursor } nodes { path additions deletions changeType viewerViewedState }";
const viewedQuery = (number: number, after?: string) => `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { pullRequest(number: ${Math.trunc(number)}) { files(first: ${FILES_PAGE}${after ? `, after: ${JSON.stringify(after)}` : ""}) { pageInfo { endCursor hasNextPage } nodes { path viewerViewedState } } } } }`;
const viewedMutation = (field: string) => `mutation($pr: ID!, $path: String!) { ${field}(input: { pullRequestId: $pr, path: $path }) { pullRequest { id } } }`;
const VIEWED: Record<string, PrFile["viewed"]> = { VIEWED: true, UNVIEWED: false, DISMISSED: "changed" };
const THREAD_FIELDS = `totalCount pageInfo { hasNextPage endCursor } nodes { id isResolved isOutdated path line startLine diffSide originalLine originalStartLine viewerCanReply viewerCanResolve viewerCanUnresolve
      first: comments(first: 1) { nodes { diffHunk } }
      comments(first: ${THREAD_COMMENTS}) { totalCount nodes { id body bodyHTML createdAt url author { login ... on User { name } } } } }`;
const issueQuery = (number: number) => `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { issue(number: ${Math.trunc(number)}) { title body url } } }`;
const filesQuery = (number: number) => `query($owner: String!, $name: String!, $filesAfter: String!) { repository(owner: $owner, name: $name) { pullRequest(number: ${Math.trunc(number)}) {
  files(first: ${FILES_PAGE}, after: $filesAfter) { ${FILE_FIELDS} } } } }`;
const threadsQuery = (number: number) => `query($owner: String!, $name: String!, $after: String!) { repository(owner: $owner, name: $name) { pullRequest(number: ${Math.trunc(number)}) {
  reviewThreads(first: ${THREADS_PAGE}, after: $after) { ${THREAD_FIELDS} } } } }`;
const COMMENT_FIELDS = "id body bodyHTML createdAt url author { login ... on User { name } }";
const REPLY_MUTATION = `mutation($thread: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) { comment { ${COMMENT_FIELDS} } } }`;
const RESOLVE_MUTATION = "mutation($thread: ID!) { resolveReviewThread(input: { threadId: $thread }) { thread { id isResolved } } }";
const UNRESOLVE_MUTATION = "mutation($thread: ID!) { unresolveReviewThread(input: { threadId: $thread }) { thread { id isResolved } } }";

/** The newest comments of some threads: enough to see whether one stands after another. The ids are in the query, as a list can't be a variable here (`RepoApi.graphql`). */
export const tailsQuery = (number: number, ids: readonly string[]) => `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { pullRequest(number: ${Math.trunc(number)}) { state } }
  nodes(ids: ${JSON.stringify(ids)}) { ... on PullRequestReviewThread { id isResolved viewerCanReply viewerCanResolve comments(last: 10) { nodes { id body createdAt updatedAt url author { login } } } } } }`;

const firstError = (reply: Node): string | null => { const m = reply?.errors?.[0]?.message; return typeof m === "string" && m ? m : null; };
/** The kinds of error with which GitHub says that it refused a write. "Something went wrong" and a timeout have none: it may be there. */
const REFUSED = new Set(["FORBIDDEN", "NOT_FOUND", "UNPROCESSABLE", "RATE_LIMITED", "INSUFFICIENT_SCOPES"]);
const notTaken = (reply: Node, otherwise: string) => Object.assign(new Error(firstError(reply) ?? otherwise), REFUSED.has(reply?.errors?.[0]?.type) ? { posted: false } : {});
function commentOf(c: Node): ReviewThread["comments"][number] {
  const login = c.author?.login ?? "ghost";
  return { id: String(c.id ?? ""), author: login, ...(c.author?.name ? { name: String(c.author.name) } : {}), body: String(c.body ?? ""), at: ms(c.createdAt), url: String(c.url ?? "") };
}
/** Sent reviews with words, oldest first (invariant 386); a body is kept up to REVIEW_BODY_MAX. */
export function reviewsOf(conn: Node | undefined): SubmittedReview[] {
  const STATE: Record<string, SubmittedReview["state"]> = { APPROVED: "approved", CHANGES_REQUESTED: "changes_requested", COMMENTED: "commented", DISMISSED: "dismissed" };
  return (conn?.nodes ?? []).filter((n: Node) => n && typeof n.id === "string" && STATE[n.state] && String(n.body ?? "").trim()).map((n: Node) => ({
    id: n.id, author: String(n.author?.login ?? "ghost"), ...(n.author?.name ? { name: String(n.author.name) } : {}), state: STATE[n.state]!,
    body: String(n.body).slice(0, REVIEW_BODY_MAX), at: ms(n.submittedAt), url: String(n.url ?? ""),
  })).sort((a: SubmittedReview, b: SubmittedReview) => a.at - b.at);
}
/** One page of review threads as the pane's. */
/** Which side and lines of the diff a thread is on, and when they are gone, the code it was about (its hunk's end). */
function placeOf(n: Node): Pick<ReviewThread, "side" | "from" | "was"> {
  const old = n.diffSide === "LEFT", num = (v: unknown) => typeof v === "number" ? v : null;
  const line = num(n.line), start = num(n.startLine), last = num(n.originalLine);
  const place: Pick<ReviewThread, "side" | "from" | "was"> = { ...(n.diffSide ? { side: old ? "old" as const : "new" as const } : {}), ...(line !== null && start !== null && start < line ? { from: start } : {}) };
  const hunk = String(n.first?.nodes?.[0]?.diffHunk ?? "");
  if (line !== null || last === null || !hunk) return place;
  const from = Math.max(num(n.originalStartLine) ?? last, last - WAS_LINES + 1);
  const lines = hunk.split("\n").slice(1).filter(l => l[0] !== (old ? "+" : "-") && l[0] !== "\\").slice(from - last - 1).map(l => l.slice(1));
  return lines.length ? { ...place, was: { from: last - lines.length + 1, lines } } : place;
}
/** Lines kept of the code a thread was about. */
const WAS_LINES = 12;
export function threadsOf(conn: Node | undefined): Pick<PrDetail, "threads" | "threadsTotal" | "threadsCursor"> {
  const threads: ReviewThread[] = (conn?.nodes ?? []).filter((n: Node) => n && typeof n.id === "string").map((n: Node) => {
    const comments = (n.comments?.nodes ?? []).map(commentOf);
    return {
      id: n.id, path: String(n.path ?? ""), line: typeof n.line === "number" ? n.line : null, ...placeOf(n), resolved: !!n.isResolved, outdated: !!n.isOutdated,
      canReply: !!n.viewerCanReply, canResolve: !!n.viewerCanResolve, canUnresolve: !!n.viewerCanUnresolve,
      comments, more: Math.max(0, (Number(n.comments?.totalCount) || comments.length) - comments.length),
    };
  });
  return { threads, threadsTotal: Number(conn?.totalCount) || threads.length, threadsCursor: conn?.pageInfo?.hasNextPage ? String(conn.pageInfo.endCursor ?? "") || null : null };
}

/** GitHub's changeType as the pane's word (DELETED reads "removed", as REST says it). */
const CHANGE: Record<string, PrFile["change"]> = { ADDED: "added", MODIFIED: "modified", DELETED: "removed", RENAMED: "renamed", COPIED: "copied", CHANGED: "changed" };
/** One page of changed files as the pane's. */
export function filesOf(conn: Node | undefined): Pick<PrDetail, "files" | "filesTotal" | "filesCursor"> {
  const files: PrFile[] = (conn?.nodes ?? []).filter((n: Node) => n && typeof n.path === "string").map((n: Node) => ({
    path: n.path, change: CHANGE[String(n.changeType)] ?? (FILE_CHANGES.includes(n.changeType) ? n.changeType : "changed"), additions: Number(n.additions) || 0, deletions: Number(n.deletions) || 0,
    ...(n.viewerViewedState in VIEWED ? { viewed: VIEWED[n.viewerViewedState] } : {}),
  }));
  return { files, filesTotal: Number(conn?.totalCount) || files.length, filesCursor: conn?.pageInfo?.hasNextPage ? String(conn.pageInfo.endCursor ?? "") || null : null };
}

/** A page PR as the Pr record PrActions reads fresh (observe fills its snapshot). */
export function asPr(key: string, parent: string | null): Pr {
  const ref = parsePrKey(key)!;
  return { key, repo: ref.repo, number: ref.number, stack: "Pull requests page", parent, disposition: null, snapshot: null, error: null };
}

/** A merge request's description images that are its project's uploads, by source as written → their GitLab link (invariant 411). */
export function gitlabImages(repo: string, body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?[^)]*\)|<img\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
    const src = m[1] ?? m[2]!; const up = gitlabUpload(repo, src);
    if (up && !(src in out)) out[src] = up.url;
  }
  return out;
}
/** A body's images paired with the addresses GitHub drew for them (`pairImages`, server/pr-images.ts; invariant 443). */
export const signedImages = pairImages;
/** Whether an address is one GitHub signed for a short time (a private attachment). */
const signedImage = (url: string) => { try { return SIGNED_HOSTS.includes(new URL(url).hostname); } catch { return false; } };
/** The images in sent reviews' and thread comments' words, paired the same way (invariant 443). */
export function reviewImages(conn: Node | undefined): Record<string, string> {
  return Object.assign({}, ...(conn?.nodes ?? []).map((n: Node) => pairImages(String(n?.body ?? ""), String(n?.bodyHTML ?? ""))));
}
export function threadImages(conn: Node | undefined): Record<string, string> {
  return Object.assign({}, ...(conn?.nodes ?? []).flatMap((t: Node) => (t?.comments?.nodes ?? []).map((c: Node) => pairImages(String(c?.body ?? ""), String(c?.bodyHTML ?? "")))));
}

async function readJson<T>(path: string, schema: z.ZodType<T>, fallback: T): Promise<T> {
  try { const parsed = schema.safeParse(JSON.parse(await readFile(path, "utf8"))); return parsed.success ? parsed.data : structuredClone(fallback); }
  catch { return structuredClone(fallback); }
}

/** Whole files kept for their unchanged lines. */
const TEXTS_KEPT = 12;
/** Diffs remembered for `changedSince`, the characters of all of them together, and the size of one that still is: files (three pages) and characters. */
const DIFFS_KEPT = 60, DIFFS_CHARS = 8_000_000, DIFF_FILES = 3 * FILES_PAGE, DIFF_CHARS = 1_000_000;

/**
 * A patch's colours and changed words, worked out here so the client ships no grammar (invariant 434): one entry per
 * line the pane draws. A language Follow-up doesn't read still gets its changed words.
 */
export function patchMarks(path: string, patch: string, max = PATCH_LINES): { marks?: string[]; changed: string[] } {
  const lines = patchLines(patch, max);
  const marks = highlightPatch(path, patch, lines);
  return { ...(marks ? { marks } : {}), changed: changedRanges(lines) };
}
