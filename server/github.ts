import { isBotActor } from "../shared/bot";
import { CHECK_COUNTS, CHECK_SOURCE, checkName, checkVerdict, latestChecks, waitsForStack } from "../shared/latest-checks";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Graphite } from "./graphite";
import type { PrWorkflow } from "../shared/pr-workflow";
import type { Pr, Snapshot } from "../shared/model";
import type { Deployments } from "./deployments";
import { notSetUpEvidence } from "../shared/task-trigger";
import { budgetTier, cadence, dueForRead, FULL_READ_POINTS_PER_PR, FULL_READ_SHARE, FULL_READ_WINDOW_MS, lowestCounter, noteCounter, OWED_MAX_MS, probeVerdict, SAFETY_READ_MS, UNREAD_FIRST_MS, UNREAD_MAX_MS, unreadPace, type Budget, type Fingerprint } from "../shared/poll";
import { GithubAuthError, UnsettledError, cliApi, githubApi, noTokenSays, type GithubApi } from "./github-api";
import { ReadBackoff } from "./read-backoff";
import { githubUsage, withGithub } from "./github-usage";
import { githubSetup, type GithubSetup } from "./github-setup";
import { githubOffText, type GithubOff } from "../shared/github-setup";
import { splitReviewers, TEAM_SLUG, USER_LOGIN } from "../shared/reviewers";
import { prKeyOf, forgeOf, gitlabMrApi, numberOfKey, repoOfKey } from "../shared/forge";
import type { Forgejo } from "./forgejo";
import { realPrError } from "../shared/pr-error";
import { RERUN_CONCLUSIONS } from "../shared/rerun-checks";
import { coveredBelow, hasLabel, inQueue, labelQueue, landing, needsCheck, prQueueState, queueCheckOf, queueEventsOf, requeue, resolveQueue, splitQueueCheck, statusOnly, type MergeQueueSetting, type RepoQueue } from "../shared/merge-queue";
import { pushRestricted, type LabelQueues } from "./label-queues";
import type { QueueNext } from "./queue-next";
import { withQueueRead, type QueueReads } from "./queue-reads";
import type { Gitlab } from "./gitlab";
import { approvalRule, approvalsGiven, enforced } from "./pr-approvals";
import { landedReview, MERGED_BASE_FIELDS, mergedBase, type Review } from "../shared/pr-actions";
import { mergeUnread, supersedes } from "./deployment-anchor";
const exec = promisify(execFile);
type Node = Record<string, any>;
export type Observation = { snapshot: Snapshot | null; error: string | null; /** When the host last said a closed PR is still closed: its kept snapshot has an older `observedAt`. */ checkedAt?: string };
/** `action`: a PR action's readiness read (prepare, confirm); on GitLab under the reserve it reuses a read REFRESH_REUSE_MS old or newer. */
export type ObserveOptions = { background?: boolean; fresh?: Set<string>; hot?: Set<string>; watched?: ReadonlyMap<string, number>; action?: boolean };
export class ReviewRequestError extends Error { constructor(message: string, readonly uncertain: boolean) { super(message); } }
export function ghEnvironment(repo: string, environment = process.env): NodeJS.ProcessEnv {
  return { ...environment, GH_REPO: repo };
}
/** A gh CLI write's environment: the token of the first account that can see the repository, never whichever gh account is active (invariant 394). */
export async function ghWriteEnvironment(repo: string, tokenFor: (repo: string) => Promise<string>, environment = process.env): Promise<NodeJS.ProcessEnv> {
  return { ...ghEnvironment(repo, environment), GH_TOKEN: await tokenFor(repo) };
}

const METHODS = { SQUASH: "squash", MERGE: "merge", REBASE: "rebase" } as const;
/** The repository's merge settings from the same query. Missing fields (older fixtures, GHES) read as unknown/none. */
/** GitHub permissions that can merge a PR (`RepositoryPermission`); READ and TRIAGE can't. */
const CAN_MERGE = new Set(["ADMIN", "MAINTAIN", "WRITE"]);
export function repoMerge(repository: Node): NonNullable<Snapshot["repoMerge"]> {
  const methods = ([["squash", repository.squashMergeAllowed], ["merge", repository.mergeCommitAllowed], ["rebase", repository.rebaseMergeAllowed]] as const).filter(([, on]) => on === true).map(([m]) => m);
  const preferred = METHODS[repository.viewerDefaultMergeMethod as keyof typeof METHODS] ?? null;
  return { methods, preferred: preferred && methods.includes(preferred) ? preferred : methods[0] ?? null, autoMerge: repository.autoMergeAllowed === true, mergeQueue: !!repository.mergeQueue?.id };
}

/** The newest CHANGES_REQUESTED review among each reviewer's latest, bot or person (invariant 305), else null. */
function changesRequested(reviews: Node[]): { at: string; commit: string | null; by?: string } | null {
  const asks = reviews.filter(r => r.state === "CHANGES_REQUESTED" && typeof r.submittedAt === "string").sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt));
  const by = asks[0]?.author?.login;
  return asks[0] ? { at: asks[0].submittedAt, commit: asks[0].commit?.oid ?? null, ...(typeof by === "string" ? { by } : {}) } : null;
}
/** Whose approval stands on an open PR and on which commit, newest first (a few: the message names them). */
function approvedBy(pr: Node): Pick<Snapshot, "approvedBy"> {
  // More reviews than were read: one of the others may ask for changes, so this list says nothing of an approval.
  if (pr.state !== "OPEN" || pr.latestReviews?.pageInfo?.hasNextPage) return {};
  const given = (pr.latestReviews?.nodes ?? []).filter((r: Node) => r?.state === "APPROVED" && r.authorCanPushToRepository !== false && typeof r.author?.login === "string" && r.author.login !== pr.author?.login)
    .sort((a: Node, b: Node) => (Date.parse(b.submittedAt) || 0) - (Date.parse(a.submittedAt) || 0)).slice(0, 5);
  return given.length ? { approvedBy: given.map((r: Node) => ({ by: r.author.login, ...(r.commit?.oid ? { commit: r.commit.oid } : {}) })) } : {};
}
/**
 * An open thread with who started it and whether the developer did, or wrote its newest comment (invariant 382), from
 * `viewerDidAuthor` on its first and last comment. A field GitHub didn't send is left out: unknown still asks.
 */
function threadOf(t: Node, observedAt: string): Snapshot["threads"][number] {
  const first = t.first?.nodes?.[0]; const last = t.comments?.nodes?.[0];
  return {
    id: t.id, updatedAt: last?.updatedAt ?? observedAt,
    ...(typeof first?.author?.login === "string" ? { by: first.author.login } : {}),
    ...(first?.viewerDidAuthor === true ? { own: true } : {}),
    ...(last?.viewerDidAuthor === true ? { answered: true, ...(typeof last.createdAt === "string" ? { answeredAt: last.createdAt } : {}) } : {}),
  };
}
/** The workflow run a check belongs to; null for a status, another app's check, or a read without it. */
const runOf = (c: Node): { workflow: number; run: number } | null => {
  const r = c.checkSuite?.workflowRun;
  return typeof r?.databaseId === "number" && typeof r.workflow?.databaseId === "number" ? { workflow: r.workflow.databaseId, run: r.databaseId } : null;
};
/** `queue`: the repository's merge queue, whose own check is taken out of the PR's (invariant 1234) and read as its line. `stacked`: its base is an open PR's branch. */
export function parsePr(pr: Node, trunk: string, observedAt: string, required: string[], queue: RepoQueue | null = null, stacked = false): Snapshot {
  const threads = pr.reviewThreads;
  // The head comes from headRefOid, the checks from the PR's last listed commit: two fields GitHub updates apart. After
  // a push the commit list can still end at the old head, whose results then read as the new head's
  // (checks-belong-to-the-current-head). Results for any other commit count as nothing reported on the head yet.
  const checksHead: string | null = pr.commits.nodes[0]?.commit.oid ?? null;
  const foreign = !!checksHead && checksHead !== pr.headRefOid;
  const contexts = foreign ? undefined : pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts;
  const own = splitQueueCheck<Node>(contexts?.nodes ?? [], queue);
  const queueCheck = pr.state === "OPEN" ? queueCheckOf(latestChecks<Node>(own.queue, checkName).at(-1)) : null;
  const requiredSet = new Set(splitQueueCheck(required.map(name => ({ name })), queue).checks.map(c => c.name));
  // Only the newest run of each check decides it (invariant 497): a stale or superseded run on the same head is dropped.
  // Each one is then judged by the one rule (`checkVerdict`, invariant 855): a cancelled run is never a failure.
  const checks = latestChecks<Node>(own.checks);
  const seen = new Set<string>();
  // Cancellations dedupe on their own: a passing status context of the same name never hides a cancelled check run.
  const cancelledSet = new Set<string>();
  const failedChecks: string[] = [];
  const otherFailedChecks: string[] = [];
  const cancelledChecks: string[] = [];
  const optionalCancelled: Node[] = [];
  const runningChecks = new Set<string>();
  const stackChecks = new Set<string>();
  let checksPending = false;
  let checksRunning = false;
  let checksSeen = 0;
  for (const c of checks) {
    const name = c.name ?? c.context;
    const verdict = checkVerdict(c);
    // Cancelled with no newer run (latestChecks kept the newest): a required one is its own final state, any other is
    // left out. Skipped: reported, not counted as seen.
    if (verdict === "cancelled") {
      if (requiredSet.has(name) && !cancelledSet.has(name)) { seen.add(name); cancelledSet.add(name); cancelledChecks.push(name); checksSeen++; }
      else if (!requiredSet.has(name)) optionalCancelled.push(c);
      continue;
    }
    if (verdict !== "skipped") checksSeen++;
    if (verdict === "running") { checksRunning = true; (stacked && waitsForStack(c) ? stackChecks : runningChecks).add(name); }
    if (!requiredSet.has(name)) {
      if (verdict === "failed") otherFailedChecks.push(name);
      continue;
    }
    seen.add(name);
    if (verdict === "running") checksPending = true;
    else if (verdict === "failed") failedChecks.push(name);
  }
  const missing = [...requiredSet].filter(name => !seen.has(name));
  if (missing.length) {
    checksPending = true;
    // Nothing runs, a required check never reported and other checks were cancelled: the cancel is why (a job that needs
    // a cancelled one is never listed, or only under its unexpanded name), so it is the head's result, not silent. Not
    // when a newer run of the same workflow is on the head (a draft's run cancelled by the ready PR's): that one decides.
    const newest = new Map<number, number>();
    for (const c of checks) { const r = runOf(c); if (r) newest.set(r.workflow, Math.max(newest.get(r.workflow) ?? 0, r.run)); }
    if (!runningChecks.size) cancelledChecks.push(...new Set(optionalCancelled.filter(c => { const r = runOf(c); return !r || r.run >= newest.get(r.workflow)!; }).map(c => c.name ?? c.context)));
  }
  if (foreign) { checksPending = true; checksRunning = true; }
  const cancelled = cancelledChecks.filter(name => !failedChecks.includes(name));
  return {
    title: pr.title, url: pr.url, state: pr.state, head: pr.headRefOid, mergeCommit: pr.mergeCommit?.oid ?? null, mergedAt: pr.mergedAt ?? null, closedAt: pr.closedAt ?? (pr.state === "OPEN" ? null : undefined), headBranch: pr.headRefName ?? "", base: pr.baseRefName, graphiteMergeStatus: null,
    trunk, draft: pr.isDraft, conflict: pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY",
    reviewDecision: pr.reviewDecision ?? "",
    changesRequested: changesRequested(pr.latestReviews?.nodes ?? []), ...approvedBy(pr),
    reviewers: {
      author: pr.author?.login ?? null,
      requested: (pr.reviewRequests?.nodes ?? []).flatMap((r: Node) => r.requestedReviewer?.__typename === "User" && r.requestedReviewer.login !== pr.author?.login && !isBotActor(r.requestedReviewer) ? [r.requestedReviewer.login] : []),
      teams: (pr.reviewRequests?.nodes ?? []).flatMap((r: Node) => r.requestedReviewer?.__typename === "Team" ? [r.requestedReviewer.slug] : []),
      reviewed: [...new Set<string>((pr.latestReviews?.nodes ?? []).flatMap((r: Node) => r.author?.__typename === "User" && r.author.login !== pr.author?.login && !isBotActor(r.author) && ["APPROVED", "CHANGES_REQUESTED", "COMMENTED"].includes(r.state) ? [r.author.login] : []))],
      complete: !!pr.author?.login && pr.reviewRequests?.pageInfo?.hasNextPage === false && pr.latestReviews?.pageInfo?.hasNextPage === false && // A requested bot is read and set aside, not an unknown (invariant 1067): the read stays complete.
        pr.reviewRequests.nodes.every((r: Node) => ["User", "Team", "Bot"].includes(r.requestedReviewer?.__typename)),
    },
    mergeWhenReady: "unknown",
    threads: threads.nodes.filter((t: Node) => !t.isResolved).map((t: Node) => threadOf(t, observedAt)),
    ...(typeof pr.viewerDidAuthor === "boolean" ? { mine: pr.viewerDidAuthor } : {}),
    // Coordination's lanes and hot files: an open PR's changed paths (none kept once it merges or closes).
    ...(pr.state === "OPEN" && Array.isArray(pr.files?.nodes) ? { files: pr.files.nodes.map((f: Node) => String(f?.path ?? "")).filter((f: string) => f && f.length <= 500).slice(0, 100) } : {}),
    // Names, once each: two workflows' checks of one name can both fail, or one fail and one be cancelled.
    failedChecks: [...new Set(failedChecks)], otherFailedChecks: [...new Set(otherFailedChecks)], ...(cancelled.length ? { cancelledChecks: cancelled } : {}), ...(missing.length && !runningChecks.size && !foreign ? { missingChecks: missing } : {}), checksPending, checksRunning, ...(runningChecks.size ? { runningChecks: [...runningChecks] } : {}), ...(stackChecks.size ? { stackChecks: [...stackChecks] } : {}), ...(checksHead ? { checksHead } : {}), checksSeen,
    // Merged or closed is final whatever is missing (`an-unread-pr-never-spins`): nothing on it feeds a repair.
    complete: pr.state !== "OPEN" || !threads.pageInfo.hasNextPage && !contexts?.pageInfo.hasNextPage && pr.mergeable !== "UNKNOWN", observedAt,
    ...(typeof pr.mergeStateStatus === "string" ? { mergeStateStatus: pr.mergeStateStatus } : {}),
    ...(typeof pr.isInMergeQueue === "boolean" ? { inMergeQueue: pr.isInMergeQueue } : {}),
    ...queueFactsOf(pr), ...(queueCheck ? { queueCheck } : {}),
  };
}

/** Nodes per page of a connection; an open PR's checks and threads are read to their last page (`Github.readRest`). */
const PAGE = 100;
/** Pages one read follows at most, far past any real PR: a server that never ends its list can't hold the read. */
const MAX_PAGES = 50;
/**
 * A probe's fields (shared/poll.ts, change-first reads): everything the full read decides on that GitHub can report
 * without per-check or per-comment nodes. ~3 requests per PR, so ~1 point per 33 PRs; the full read is ~107 per PR.
 */
const PROBE = `updatedAt state headRefOid baseRefName isDraft mergeable mergeStateStatus reviewDecision isInMergeQueue mergeQueueEntry{position} autoMergeRequest{enabledAt}
reviewThreads(first:${PAGE}){totalCount pageInfo{hasNextPage} nodes{id isResolved}}
commits(last:1){nodes{commit{oid statusCheckRollup{contexts(first:1){${CHECK_COUNTS}}}}}}`;
/** PRs per probe query (one account, any number of its repositories): ~300 requests, about 3 points. */
const PROBE_CHUNK = 100;
const RUNNING_STATES = new Set(["QUEUED", "IN_PROGRESS", "PENDING", "WAITING", "REQUESTED", "EXPECTED"]);
const FAILED_STATES = new Set(["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
/**
 * The fingerprint of a PR as a probe or a full read returned it, or null when it can't be compared (threads past one
 * page with no total, no updatedAt or no check counts: an older GitHub), which leaves that PR on full reads. Threads past
 * one page compare by their first page and total, whether the read stopped there (a probe) or went on (a full read).
 */
export function fingerprint(pr: Node): Fingerprint | null {
  const threads = pr.reviewThreads;
  if (typeof pr.updatedAt !== "string" || !threads || !Array.isArray(threads.nodes)) return null;
  const total = Number(threads.totalCount) || 0;
  const partial = total > PAGE;
  if (!partial && threads.pageInfo?.hasNextPage !== false) return null;
  const contexts = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts;
  if (contexts && (!Array.isArray(contexts.checkRunCountsByState) || !Array.isArray(contexts.statusContextCountsByState))) return null;
  const counts: [string, number][] = [
    ...(contexts?.checkRunCountsByState ?? []).map((c: Node): [string, number] => [`run:${c.state}`, Number(c.count) || 0]),
    ...(contexts?.statusContextCountsByState ?? []).map((c: Node): [string, number] => [`status:${c.state}`, Number(c.count) || 0]),
  ].filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b));
  const sum = (states: Set<string>) => counts.reduce((total, [key, n]) => total + (states.has(key.slice(key.indexOf(":") + 1)) ? n : 0), 0);
  const unresolved = threads.nodes.slice(0, PAGE).filter((t: Node) => !t.isResolved).map((t: Node) => String(t.id)).sort();
  // The rollup's commit (checks-belong-to-the-current-head): a lagged commit list catching up to the head is a change
  // even when its counts read the same.
  const checksHead = pr.commits?.nodes?.[0]?.commit?.oid ?? null;
  return {
    core: JSON.stringify([pr.updatedAt, pr.state, pr.headRefOid, ...(checksHead ? [checksHead] : []), pr.baseRefName, !!pr.isDraft, pr.mergeable ?? null, pr.mergeStateStatus ?? null, pr.reviewDecision ?? null, pr.isInMergeQueue ?? null, ...(pr.mergeQueueEntry ? [pr.mergeQueueEntry.position ?? null] : []), !!pr.autoMergeRequest, unresolved, ...(partial ? [total] : [])]),
    checks: JSON.stringify(counts), running: sum(RUNNING_STATES), failed: sum(FAILED_STATES), ...(partial ? { partial } : {}),
  };
}

/**
 * Where a PR stands in its repository's merge queue (invariant 829): GitHub's entry, its labels (Graphite's queue
 * label) and its latest queue and label events (how a removal and its reason are known). A few nodes per PR.
 */
export const QUEUE_FIELDS = `mergeQueueEntry{position state} labels(first:30){nodes{name}}
queueEvents:timelineItems(last:6,itemTypes:[ADDED_TO_MERGE_QUEUE_EVENT,REMOVED_FROM_MERGE_QUEUE_EVENT,LABELED_EVENT,UNLABELED_EVENT]){nodes{__typename ...on AddedToMergeQueueEvent{createdAt} ...on RemovedFromMergeQueueEvent{createdAt reason} ...on LabeledEvent{createdAt label{name} actor{__typename}} ...on UnlabeledEvent{createdAt label{name} actor{__typename}}}}`;
/** The repository's labels that may be Graphite's queue label (`graphiteLabelOf`), read with its PRs. */
/** What a label write is about when it isn't a merge queue's. */
const PLAIN_LABEL = "label";
export const QUEUE_LABELS = `queueLabels:labels(first:10,query:"queue"){nodes{name description}}`;
/** The queue facts of one PR as GitHub returned them (`QUEUE_FIELDS`). */
export function queueFactsOf(pr: Node): Pick<Snapshot, "queueEntry" | "labels" | "queueEvents"> {
  const out: Pick<Snapshot, "queueEntry" | "labels" | "queueEvents"> = {};
  if (pr.mergeQueueEntry !== undefined) out.queueEntry = pr.mergeQueueEntry && typeof pr.mergeQueueEntry.position === "number" ? { position: pr.mergeQueueEntry.position, state: String(pr.mergeQueueEntry.state ?? "") } : null;
  if (Array.isArray(pr.labels?.nodes)) out.labels = pr.labels.nodes.map((l: Node) => String(l?.name ?? "")).filter(Boolean).slice(0, 100);
  if (Array.isArray(pr.queueEvents?.nodes)) out.queueEvents = queueEventsOf(pr.queueEvents.nodes);
  return out;
}
/** Ruleset rules for a ref (GraphQL `Ref.rules`), the same set REST `rules/branches/<branch>` returns, and the approvals asked for (server/pr-approvals.ts). */
const RULES = "rules(first:100){pageInfo{hasNextPage} nodes{type repositoryRuleset{enforcement} parameters{...on RequiredStatusChecksParameters{requiredStatusChecks{context}} ...on PullRequestParameters{requiredApprovingReviewCount requireCodeOwnerReview}}}} refUpdateRule{requiredApprovingReviewCount requiresCodeOwnerReviews}";
/** One review thread and one check as every page of a full read asks for them. */
const THREAD_NODE = "id isResolved first:comments(first:1){nodes{author{login} viewerDidAuthor}} comments(last:1){nodes{createdAt updatedAt viewerDidAuthor}}";
const CHECK_NODE = `...on CheckRun{name status conclusion title detailsUrl databaseId startedAt ${CHECK_SOURCE}} ...on StatusContext{context state description targetUrl}`;
const fields = `number title url state updatedAt viewerDidAuthor headRefOid headRefName baseRefName isDraft mergeable mergeStateStatus reviewDecision mergedAt closedAt mergeCommit{oid} isInMergeQueue autoMergeRequest{enabledAt}
author{login}
${QUEUE_FIELDS}
reviewRequests(first:100){pageInfo{hasNextPage} nodes{requestedReviewer{__typename ...on User{login} ...on Team{slug}}}}
latestReviews(first:100){pageInfo{hasNextPage} nodes{state authorCanPushToRepository submittedAt commit{oid} author{__typename login}}}
baseRef{branchProtectionRule{requiredStatusCheckContexts} ${RULES} associatedPullRequests(first:100,states:[OPEN]){nodes{number headRefName state headRepository{nameWithOwner}}} ${MERGED_BASE_FIELDS}}
reviewThreads(first:${PAGE}){totalCount pageInfo{hasNextPage endCursor} nodes{${THREAD_NODE}}}
commits(last:1){nodes{commit{oid statusCheckRollup{contexts(first:${PAGE}){${CHECK_COUNTS} pageInfo{hasNextPage endCursor} nodes{${CHECK_NODE}}}}}}}`;

/**
 * An open PR's changed paths (coordination's lanes and hot files, `Snapshot.files`). Asked only of a PR that needs them
 * (`needsFiles`): only a push changes them, and asking on every full read cost up to a point more per chunk (measured
 * with rateLimit(dryRun:true): 15 PRs 31 -> 32 points, one PR 2 -> 2).
 */
export const FILES_FIELD = "files(first:100){nodes{path}}";
/**
 * Whether a full read asks for a PR's files: it may be open and either has none stored or a probe saw its head move
 * since they were read. A head that moves unseen (no probe this pass) drops the stored files on the read (`keptFiles`),
 * and the next read asks: the files are current or absent, never another head's.
 */
export function needsFiles(stored: Pr["snapshot"], probedHead: string | undefined): boolean {
  if (stored?.state === "MERGED" || stored?.state === "CLOSED") return false;
  return !stored?.files || (probedHead !== undefined && probedHead !== stored.head);
}
/** The stored files a read that didn't ask for them keeps: only for the same head of a PR that's still open. */
export function keptFiles(stored: Pr["snapshot"], data: Node): string[] | undefined {
  return data.state === "OPEN" && stored?.files && stored.head === data.headRefOid ? stored.files : undefined;
}

/**
 * Merged or closed with a complete snapshot: final. Never read in full again, and never in error. Closed joined merged
 * on 2026-11-19: closed PRs were re-read every minute forever. A merged PR can't change, not even on a Refresh (its
 * deploy status comes from `deployments`, not from this read); a closed one can be reopened, so its workspace's
 * Refresh checks its state in the probe (`closedCheck`) and reads it in full only when it's open again
 * (`a-full-read-never-bursts`, 2026-12-16: a Refresh read every merged PR of a 1000-PR workspace in full). A merge
 * Follow-up recorded at the click is read once more, for its merge commit (`mergeUnread`).
 */
const finalMerged = (p: Pr): boolean => (p.snapshot?.state === "MERGED" || p.snapshot?.state === "CLOSED") && !!p.snapshot.complete && !mergeUnread(p.snapshot);
const finalClosed = (p: Pr): boolean => finalMerged(p) && p.snapshot!.state === "CLOSED";

/** `limited`: the forge refused it for its rate limit (certain); retrying soon only meets the same pause. */
export class GithubWriteError extends Error { constructor(message: string, readonly uncertain: boolean, readonly limited = false) { super(message); } }
type Method = "squash" | "merge" | "rebase";
/** `gh pr merge` for one PR, pinned to the reviewed head. A merge queue picks its own method, so none is passed. */
export function mergeArgs(number: number, o: { method: Method; head: string; mergeQueue?: boolean }): string[] {
  return ["pr", "merge", String(number), ...(o.mergeQueue ? [] : [`--${o.method}`]), "--match-head-commit", o.head];
}
/** GitHub auto-merge on (with the method it will use) or off. */
export function autoMergeArgs(number: number, o: { enable: true; method: Method; head: string; mergeQueue?: boolean } | { enable: false }): string[] {
  return o.enable ? ["pr", "merge", String(number), "--auto", ...(o.mergeQueue ? [] : [`--${o.method}`]), "--match-head-commit", o.head] : ["pr", "merge", String(number), "--disable-auto"];
}
export const retargetArgs = (number: number, base: string) => ["pr", "edit", String(number), "--base", base];
/** The method to merge with: the repository's saved choice when GitHub still allows it, else GitHub's preferred, else squash. */
export function chooseMethod(repoMerge: { methods: Method[]; preferred: Method | null } | undefined, saved: Method | null | undefined): Method {
  if (saved && (!repoMerge?.methods.length || repoMerge.methods.includes(saved))) return saved;
  return repoMerge?.preferred ?? repoMerge?.methods[0] ?? "squash";
}
function writeError(error: unknown, fallback: string): GithubWriteError {
  if (error instanceof UnsettledError) return new GithubWriteError(error.message, false);
  const stderr = String((error as { stderr?: string }).stderr ?? "").trim();
  const timedOut = (error as { killed?: boolean; signal?: string }).killed || /timed? ?out|ETIMEDOUT|ECONNRESET|EAI_AGAIN|connection/i.test(stderr);
  const line = stderr.split("\n").find(l => l.trim())?.replace(/^(?:GraphQL|X|!)\s*:?\s*/i, "").slice(0, 300);
  if (!timedOut && line) return new GithubWriteError(`GitHub refused it: ${line}`, false);
  return new GithubWriteError(fallback, true);
}

/** PRs per aliased GraphQL query: well inside GitHub's node (500k) and cost limits with every connection at 100. */
const CHUNK = 15;
/** Ruleset checks for a branch ride the batched query; REST is a per-branch fallback cached this long. */
export const RULES_TTL_MS = 10 * 60_000;
/** Active ruleset required checks from a ref's `rules`, or null when they didn't come back whole (fall back to REST). */
export function ruleChecks(ref: Node | null | undefined): string[] | null {
  const rules = ref?.rules;
  if (!rules || !Array.isArray(rules.nodes) || rules.pageInfo?.hasNextPage) return null;
  return rules.nodes.filter((r: Node) => r?.type === "REQUIRED_STATUS_CHECKS" && enforced(r))
    .flatMap((r: Node) => (r.parameters?.requiredStatusChecks ?? []).map((c: Node) => c.context as string));
}

/** Follow-up held the read back for its priority (invariant 439): the account isn't spent, so the poller's budget stays as read. */
const heldBack = (error: unknown) => !!(error as { held?: boolean } | null)?.held;
function rateLimited(error: unknown): boolean {
  const e = error as { rateLimited?: boolean; stderr?: string; message?: string };
  return !!e?.rateLimited || /rate limit|RATE_LIMITED/i.test(`${e?.stderr ?? ""} ${e?.message ?? ""}`);
}

export class Github {
  private ruleCache = new Map<string, { until: number; contexts: Promise<string[]> }>();
  /** A failing rules read rests (invariant 438), never retried on every tick. */
  private ruleBackoff = new ReadBackoff(() => this.now());
  private readAt = new Map<string, number>();
  /** PRs whose last read failed or came back incomplete, GitLab's too: each rests longer every time (`unreadPace`). */
  private unread = new ReadBackoff(() => this.now(), { firstMs: UNREAD_FIRST_MS, maxMs: UNREAD_MAX_MS });
  private budgets = new Map<string, Budget>();
  /** Each owner's GraphQL counters by reset (invariant 955); `budgets` holds their lowest for the GitLab reader's map. */
  private counters = new Map<string, Budget[]>();
  /** The owner's bucket: its lowest counter still running (invariant 955, `a-bucket-is-its-lowest-counter`). */
  private budgetOf(owner: string): Budget | undefined { return lowestCounter(this.counters.get(owner), this.now()) ?? this.budgets.get(owner); }
  private keepCounter(owner: string, next: Budget): void {
    this.counters.set(owner, noteCounter(this.counters.get(owner), next, this.now()));
    this.budgets.set(owner, this.budgetOf(owner)!);
  }
  /** Points each owner's full reads spent, newest last, kept for FULL_READ_WINDOW_MS (`a-full-read-never-bursts`). */
  private fullSpent = new Map<string, { at: number; cost: number }[]>();
  /** What a full read cost per PR on each owner's account, from the last answer. */
  private perPr = new Map<string, number>();
  /** PRs asked for fresh that the cap left for later, with when they were asked: read on the next ticks as if fresh. */
  private owed = new Map<string, number>();
  private last = new Map<string, Observation>();
  private prints = new Map<string, string>();
  private changedAt = new Map<string, number>();
  /** When each PR was first observed in this process: how long its checks have been running, at least. */
  private seenAt = new Map<string, number>();
  /** Closed PRs: when the newest check that still found one closed was asked. */
  private closedAt = new Map<string, number>();
  private api: GithubApi;
  /** Each repository's PR workflow; Graphite is asked only about PRs in Graphite repositories. Absent: all Graphite, as before. */
  workflow: ((repo: string) => Promise<PrWorkflow>) | null = null;
  /** The developer's merge queue setting per repository (invariant 829); null: detect. */
  queueSetting: ((repo: string) => MergeQueueSetting | null) | null = null;
  /** What a repository's own rule and landed PRs say about its queue (invariant 1234). Null in tests that don't set it. */
  labelQueues: Pick<LabelQueues, "known" | "detect" | "forget"> | null = null;
  /** What the queue says to do about a PR it can't land (invariant 1235). */
  queueNext: Pick<QueueNext, "of"> | null = null;
  /** The narrow read of PRs in a label queue (invariant 1239). */
  queueReads: Pick<QueueReads, "of" | "forget"> | null = null;
  /**
   * The queue the repository itself shows. Its rules ride this read, so a repository people push to costs nothing; one
   * whose main takes pushes from an app only is read once (server/label-queues.ts).
   */
  private async foundQueue(repo: string, rulesRead: boolean, trunk: Node): Promise<RepoQueue | null> {
    const queues = this.labelQueues; if (!queues) return null;
    if (!rulesRead || !Array.isArray(trunk?.rules?.nodes)) return queues.known(repo);
    if (!pushRestricted(trunk)) { queues.forget(repo); return null; }
    const setting = this.queueSetting?.(repo);
    return setting && !needsCheck(setting) ? queues.known(repo) : queues.detect(repo);
  }
  private run: (args: string[], repo: string) => Promise<string>;
  /**
   * `run` is the gh CLI, kept for writes. Reads go through `api`: in-process HTTPS by default, or `run` itself when
   * a test injects one.
   */
  constructor(run?: (args: string[], repo: string) => Promise<string>, private graphite?: Pick<Graphite, "observe" | "status">, private deployments?: Pick<Deployments, "observe"> & Partial<Pick<Deployments, "configured">>, api?: GithubApi, private now = Date.now) {
    // Writes through gh count with the rest (invariant 439): `gh api` spends REST, `gh pr ...` GraphQL; the account is the repository's owner.
    this.run = run ?? (async (args, repo) => {
      const record = (outcome: "ok" | "failed") => githubUsage().record({ path: "pr-actions", bucket: args[0] === "api" ? "core" : "graphql", account: repo.split("/")[0] ?? "", outcome });
      try { const out = (await exec("gh", args, { env: await ghWriteEnvironment(repo, r => githubApi().tokenFor(r)), timeout: 25_000, maxBuffer: 4 * 1024 * 1024 })).stdout; record("ok"); return out; } catch (error) { record("failed"); throw error; }
    });
    this.api = api ?? (run ? cliApi(run) : githubApi());
    if (!api && !run) this.settle = repo => githubApi().settle(repo);
    this.setup = api || run ? null : githubSetup();
  }
  /** Whose the writes on a repository are (invariant 394). */
  settle: (repo: string) => Promise<unknown> = async () => null;
  /** Whether GitHub is on for the host (works-without-github); null in tests that inject their own GitHub. */
  setup: (Pick<GithubSetup, "current" | "writeOff"> & Partial<Pick<GithubSetup, "off" | "binary">>) | null;
  /** Why GitHub is off right now, or null: what every PR surface and agent tool says instead of reading. */
  async off(): Promise<GithubOff | null> { if (!this.setup) return null; const state = await this.setup.current(); return state.on ? null : state.off; }
  /**
   * Why GitHub is off as last known, without waiting: what a GitHub action's gate answers from, so an RPC never waits
   * on a gh check before it replies (an-ack-never-waits-on-the-disk). Unknown is not off (invariant 7): it starts the
   * check and goes on, and the read or write itself answers if GitHub turns out to be off.
   */
  offNow(): GithubOff | null {
    const off = this.setup?.off?.() ?? null;
    if (this.setup && off === null) void this.setup.current().catch(() => undefined);
    return off;
  }
  /** offNow for a write, which also needs a gh binary to run (a stat, no spawn). */
  writeOffNow(): GithubOff | null { return this.offNow() ?? (this.setup?.binary && !this.setup.binary() ? "missing" : null); }
  /** Why a write can't run (no GitHub, or no gh to run it), or null. */
  async writeOff(): Promise<GithubOff | null> { return this.setup ? this.setup.writeOff() : null; }
  async requestReviewers(pr: Pr, reviewers: string[]): Promise<void> {
    if (forgeOf(pr.repo) === "gitlab") return (await this.gitlabWriter()).requestReviewers(pr, reviewers);
    if (!reviewers.length || reviewers.some(login => !USER_LOGIN.test(login) && !TEAM_SLUG.test(login))) throw new Error("No eligible reviewers selected.");
    // People go in reviewers[], teams (org/slug) in team_reviewers[] by slug; GitHub resolves the slug in the repository's org.
    const { users, teams } = splitReviewers(reviewers);
    try {
      await this.run(["api", "--method", "POST", `repos/${pr.repo}/pulls/${pr.number}/requested_reviewers`, ...users.flatMap(login => ["-f", `reviewers[]=${login}`]), ...teams.flatMap(slug => ["-f", `team_reviewers[]=${slug}`])], pr.repo);
    } catch (error) {
      if (error instanceof UnsettledError) throw new ReviewRequestError(error.message, false);
      const denied = /HTTP (400|401|403|404|405|409|410|422|429)\b/.test(String((error as { stderr?: string }).stderr ?? ""));
      throw new ReviewRequestError(denied ? "GitHub refused the review request. Check repository write access and reviewer eligibility." : "GitHub did not confirm the review request. Check state before retrying.", !denied);
    }
  }
  private async write(args: string[], repo: string, uncertain: string): Promise<void> {
    try { await this.run(args, repo); } catch (error) { throw writeError(error, uncertain); }
  }
  /**
   * The GitLab module for a write on a GitLab merge request (`glab api .../merge`, `glab mr update`), loaded on demand like its reader
   * (invariant 335): every write funnels through here, so pr-actions never imports GitLab code. Tests replace it.
   */
  gitlabWriter: () => Promise<Pick<Gitlab, "merge" | "autoMerge" | "retarget" | "requestReviewers" | "removeReviewers" | "approve" | "unapprove" | "retryPipeline" | "readNow" | "bytesNow" | "writeOn">> = () => this.gitlabLoad ??= import("./gitlab").then(m => new m.Gitlab(undefined, this.now, this.budgets, undefined, undefined, this.unread));
  /**
   * Merge one PR in a plain-GitHub repository, or a GitLab merge request. `method` null: GitHub's squash default; on
   * GitLab, no strategy flag, so the project's own squash setting applies.
   */
  async merge(pr: Pick<Pr, "repo" | "number">, o: { method: Method | null; head: string; mergeQueue?: boolean }): Promise<void> {
    if (forgeOf(pr.repo) === "gitlab") return (await this.gitlabWriter()).merge(pr, o);
    return this.write(mergeArgs(pr.number, { ...o, method: o.method ?? "squash" }), pr.repo, "GitHub did not confirm the merge. Check state before trying again.");
  }
  async autoMerge(pr: Pick<Pr, "repo" | "number">, o: { enable: true; method: Method | null; head: string; mergeQueue?: boolean } | { enable: false }): Promise<void | { merged: true }> {
    if (forgeOf(pr.repo) === "gitlab") return (await this.gitlabWriter()).autoMerge(pr, o);
    return this.write(autoMergeArgs(pr.number, o.enable ? { ...o, method: o.method ?? "squash" } : o), pr.repo, "GitHub did not confirm the auto-merge change. Check state before trying again.");
  }
  /**
   * A queue joined by a label (invariant 829): Graphite's, or a label queue's. Adding it to the top PR queues the PR
   * and the ones below it (Graphite labels those too); taking it off removes them from the queue. The label is always
   * the resolved queue's (`resolveQueue`), never one only guessed. `also`: a second label added in the same request (fast-track).
   */
  async queueLabel(pr: Pick<Pr, "repo" | "number">, label: string, add: boolean, also: readonly string[] = [], what = "merge queue label"): Promise<void> {
    if (forgeOf(pr.repo) !== "github") throw new Error("Merge queues are on GitHub repositories only.");
    if (add) for (const l of [label, ...also]) await this.needLabel(pr.repo, l, what);
    const args = add ? ["api", "--method", "POST", `repos/${pr.repo}/issues/${pr.number}/labels`, ...[label, ...also].flatMap(l => ["-f", `labels[]=${l}`])]
      : ["api", "--method", "DELETE", `repos/${pr.repo}/issues/${pr.number}/labels/${encodeURIComponent(label)}`];
    // Before and after: a narrow read asked while the write runs may still have the old labels (invariant 1239).
    const forget = () => this.queueReads?.forget(prKeyOf(pr.repo, pr.number)); forget();
    try { await this.write(args, pr.repo, add ? `GitHub did not confirm the ${what}. Check the PR before trying again.` : `GitHub did not confirm removing the ${what}. Check the PR before trying again.`); } catch (error) {
      // Already off the PR (a try before this one, or the queue): what was asked for holds.
      if (add || !/label does not exist/i.test(error instanceof Error ? error.message : "")) throw error;
    } finally { forget(); }
  }
  /**
   * Labels on or off a PR (the + beside Labels, invariant 1468): the same request as a queue's, each checked to exist
   * first. Answers which changed, by every label the PR has (one full page holds GitHub's most; `observe` reads 30): one
   * that was there before isn't Undo's to take off.
   */
  async setLabels(pr: Pick<Pr, "repo" | "number">, labels: readonly string[], add: boolean): Promise<string[]> {
    let on: string[];
    try { on = JSON.parse(await this.run(["api", `repos/${pr.repo}/issues/${pr.number}/labels?per_page=100`, "--jq", "[.[].name]"], pr.repo)) as string[]; } catch (error) { throw writeError(error, "GitHub didn't answer. Nothing was sent; try again."); }
    const want = labels.filter(l => hasLabel(on, l) !== add);
    if (add) { if (want.length) await this.queueLabel(pr, want[0]!, true, want.slice(1), PLAIN_LABEL); }
    else for (const l of want) await this.queueLabel(pr, l, false, [], PLAIN_LABEL);
    return want;
  }
  /**
   * Assign people, or take them off (invariant 1468). Answers who changed (`done`) and who GitHub left out (`left`): it
   * drops anyone it can't assign without an error, so its own answer is read. Someone assigned before is in neither:
   * they aren't Undo's to take off.
   */
  async setAssignees(pr: Pick<Pr, "repo" | "number">, logins: readonly string[], add: boolean): Promise<{ done: string[]; left: string[] }> {
    if (forgeOf(pr.repo) !== "github") throw new Error("Assigning is on GitHub repositories only.");
    if (!logins.length || logins.some(l => !USER_LOGIN.test(l))) throw new Error("Assignees are GitHub logins, never a team.");
    const path = `repos/${pr.repo}/issues/${pr.number}`;
    const read = async (args: string[], failed: string) => { try { return (await this.run(["api", ...args, "--jq", "[.assignees[].login]"], pr.repo)); } catch (error) { throw writeError(error, failed); } };
    const on = (raw: string) => { const l = (JSON.parse(raw) as string[]).map(x => x.toLowerCase()); return (login: string) => l.includes(login.toLowerCase()); };
    const before = on(await read([path], "GitHub didn't answer. Nothing was sent; try again."));
    const want = logins.filter(l => before(l) !== add);
    if (!want.length) return { done: [], left: [] };
    const after = on(await read(["--method", add ? "POST" : "DELETE", `${path}/assignees`, ...want.flatMap(l => ["-f", `assignees[]=${l}`])], "GitHub did not confirm the assignees. Check the PR before trying again."));
    const done = want.filter(l => after(l) === add);
    if (!done.length) throw new GithubWriteError(`GitHub can't assign ${want.join(", ")} here. Only people with access to ${pr.repo} can be assigned.`, false);
    return { done, left: want.filter(l => !done.includes(l)) };
  }
  /** GitHub makes a label it doesn't have, on the PR too: one renamed or deleted is refused, and what is known of the queue read again. */
  private async needLabel(repo: string, label: string, what: string): Promise<void> {
    try { await this.api.rest(repo, `repos/${repo}/labels/${encodeURIComponent(label)}`); } catch (error) {
      if ((error as { status?: number } | null)?.status !== 404) throw new GithubWriteError(`GitHub didn't say whether the ${what} is still there, so nothing was added. Try again.`, false);
      if (what === PLAIN_LABEL) throw new GithubWriteError(`${repo} has no label ${label}, so nothing was added. Make it on GitHub first.`, false);
      void this.labelQueues?.detect(repo, true).catch(() => undefined);
      throw new GithubWriteError(`${repo} has no label ${label} any more, so nothing was added. Set its merge queue in Settings → Pull requests.`, false);
    }
  }
  /**
   * GitHub's merge queue: add a PR pinned to the head the developer saw (`expectedHeadOid`); `jump` puts it at the front
   * (GitHub allows that to admins). `gh pr merge` can't jump, so this is the GraphQL mutation.
   */
  async enqueue(pr: Pick<Pr, "repo" | "number">, o: { head: string; jump: boolean }): Promise<void> {
    const [owner, name] = pr.repo.split("/");
    const id = await this.prNodeId(pr, owner, name);
    // The head and the flag go into the query text (only String and ID variables reach GitHub typed); the head is a hex oid.
    if (!/^[0-9a-f]{7,64}$/i.test(o.head)) throw new GithubWriteError("This PR's head commit couldn't be read. Refresh and try again.", false);
    return this.write(["api", "graphql", "-f", `query=mutation($id:ID!){enqueuePullRequest(input:{pullRequestId:$id,expectedHeadOid:"${o.head}",jump:${o.jump ? "true" : "false"}}){mergeQueueEntry{position}}}`, "-f", `id=${id}`], pr.repo, "GitHub did not confirm adding the PR to the merge queue. Check the PR before trying again.");
  }
  /** Take a PR out of GitHub's merge queue. */
  async dequeue(pr: Pick<Pr, "repo" | "number">): Promise<void> {
    const [owner, name] = pr.repo.split("/");
    const id = await this.prNodeId(pr, owner, name);
    return this.write(["api", "graphql", "-f", "query=mutation($id:ID!){dequeuePullRequest(input:{id:$id}){clientMutationId}}", "-f", `id=${id}`], pr.repo, "GitHub did not confirm removing the PR from the merge queue. Check the PR before trying again.");
  }
  private async prNodeId(pr: Pick<Pr, "repo" | "number">, owner: string, name: string): Promise<string> {
    let out: string;
    try { out = await this.run(["api", "graphql", "-f", `query=query($owner:String!,$name:String!){repository(owner:$owner,name:$name){pullRequest(number:${Math.trunc(Number(pr.number))}){id}}}`, "-f", `owner=${owner}`, "-f", `name=${name}`, "--jq", ".data.repository.pullRequest.id"], pr.repo); }
    catch (error) { throw writeError(error, "GitHub didn't answer. Nothing was sent; try again."); }
    const id = out.trim();
    if (!id) throw new GithubWriteError("GitHub couldn't find this PR. Refresh and try again.", false);
    return id;
  }
  /** Approve a PR, pinned to the head the developer saw (`commit_id`): a push since is never approved (the Pull requests page). */
  async approve(pr: Pick<Pr, "repo" | "number">, head: string): Promise<void> {
    if (forgeOf(pr.repo) === "gitlab") return (await this.gitlabWriter()).approve(pr, head);
    return this.write(["api", "--method", "POST", `repos/${pr.repo}/pulls/${pr.number}/reviews`, "-f", "event=APPROVE", "-f", `commit_id=${head}`], pr.repo, "GitHub did not confirm the approval. Check state before trying again.");
  }
  /** Take the developer's approval back: GitLab only (invariant 409); GitHub can't take an approval back. */
  async unapprove(pr: Pick<Pr, "repo" | "number">): Promise<void> {
    if (forgeOf(pr.repo) !== "gitlab") throw new Error("GitHub can't take an approval back.");
    return (await this.gitlabWriter()).unapprove(pr);
  }
  /** Ready for review, or back to draft (`undo`). */
  ready(pr: Pick<Pr, "repo" | "number">, undo = false): Promise<void> {
    return this.write(["pr", "ready", String(pr.number), ...(undo ? ["--undo"] : [])], pr.repo, "GitHub did not confirm the draft change. Check state before trying again.");
  }
  /** Take review requests back (Undo of Add reviewers on the Pull requests page). */
  async removeReviewers(pr: Pick<Pr, "repo" | "number">, reviewers: string[]): Promise<void> {
    if (forgeOf(pr.repo) === "gitlab") return (await this.gitlabWriter()).removeReviewers(pr, reviewers);
    if (!reviewers.length || reviewers.some(login => !USER_LOGIN.test(login) && !TEAM_SLUG.test(login))) throw new Error("No eligible reviewers selected.");
    const { users, teams } = splitReviewers(reviewers);
    return this.write(["api", "--method", "DELETE", `repos/${pr.repo}/pulls/${pr.number}/requested_reviewers`, ...users.flatMap(login => ["-f", `reviewers[]=${login}`]), ...teams.flatMap(slug => ["-f", `team_reviewers[]=${slug}`])], pr.repo, "GitHub did not confirm removing the review request. Check state before trying again.");
  }
  /**
   * Rerun failed checks on one commit (invariant 476): the commit's latest check runs, a page of 100 a read, then GitHub Actions'
   * rerun-failed-jobs once per failed workflow run and a check-suite rerequest once per other app's failed suite. A
   * commit status (the old statuses API) has no rerun on GitHub, so its names come back for the caller to say so. Every
   * request is counted under PR actions at the caller's priority (invariant 439): a click stays a click. On GitLab it is
   * the head pipeline's retry instead (Gitlab.retryPipeline), counted against the host's own pace.
   */
  async rerunFailed(pr: Pick<Pr, "repo" | "number">, head: string, failedNames: readonly string[] = []): Promise<{ reran: string[]; external: string[]; statuses: string[]; refused: string[] }> {
    if (!/^[0-9a-f]{7,64}$/i.test(head)) throw new Error("This PR's latest commit isn't read yet. Refresh first.");
    // GitLab: one read of the MR, then its head pipeline's retry (Gitlab.retryPipeline), through glab.
    if (forgeOf(pr.repo) === "gitlab") return (await this.gitlabWriter()).retryPipeline(pr, head, failedNames);
    if (!/^[0-9a-f]{7,64}$/i.test(head)) throw new Error("This PR's latest commit isn't read yet. Refresh first.");
    type Run = { id?: number; started_at?: string | null; name?: string; status?: string; conclusion?: string | null; details_url?: string | null; app?: { id?: number; slug?: string } | null; check_suite?: { id?: number } | null };
    // Every page: a failed check past the first hundred reruns too.
    const all: Run[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const read = await withGithub({ path: "pr-actions" }, () => this.api.rest(pr.repo, `repos/${pr.repo}/commits/${head}/check-runs?filter=latest&per_page=${PAGE}${page > 1 ? `&page=${page}` : ""}`)) as { check_runs?: Run[] };
      all.push(...read.check_runs ?? []);
      if ((read.check_runs?.length ?? 0) < PAGE) break;
    }
    // filter=latest is per check suite; a superseded workflow run's failure never reruns (invariant 497).
    const failing = (r: Run) => r.status === "completed" && RERUN_CONCLUSIONS.has(r.conclusion ?? "");
    const inActions = (r: Run) => r.app?.slug === "github-actions";
    // REST doesn't say a check run's workflow: asked only when a failed job shares its name with another run's.
    const shared = all.some(r => failing(r) && inActions(r) && all.some(o => inActions(o) && o.name === r.name && o.check_suite?.id !== r.check_suite?.id));
    const workflows = new Map<number, { databaseId?: number; workflow: { databaseId: number } }>();
    if (shared) {
      const read = await withGithub({ path: "pr-actions" }, () => this.api.rest(pr.repo, `repos/${pr.repo}/actions/runs?head_sha=${head}&per_page=${PAGE}`)) as { workflow_runs?: { id?: number; check_suite_id?: number; workflow_id?: number }[] };
      for (const w of read.workflow_runs ?? []) if (w.check_suite_id && w.workflow_id) workflows.set(w.check_suite_id, { databaseId: w.id, workflow: { databaseId: w.workflow_id } });
    }
    const failed = latestChecks(all.map(r => ({ ...r, checkSuite: { app: { databaseId: r.app?.id }, workflowRun: workflows.get(r.check_suite?.id ?? 0) } }))).filter(failing);
    const runs = new Map<string, string[]>(); const suites = new Map<number, string[]>();
    for (const r of failed) {
      const name = r.name ?? "check";
      const run = inActions(r) ? /\/actions\/runs\/(\d+)/.exec(r.details_url ?? "")?.[1] : undefined;
      if (run) runs.set(run, [...runs.get(run) ?? [], name]);
      else if (r.check_suite?.id) suites.set(r.check_suite.id, [...suites.get(r.check_suite.id) ?? [], name]);
    }
    const reran: string[] = []; const external: string[] = []; const refused: string[] = [];
    const post = async (path: string, names: string[], into: string[]) => {
      try { await this.run(["api", "--method", "POST", path], pr.repo); into.push(...names); }
      catch (error) { const e = writeError(error, "GitHub did not confirm the rerun."); if (!e.uncertain) refused.push(`${names.join(", ")} (${e.message.replace(/^GitHub refused it: /, "")})`); else throw e; }
    };
    for (const [id, names] of runs) await post(`repos/${pr.repo}/actions/runs/${id}/rerun-failed-jobs`, names, reran);
    for (const [id, names] of suites) await post(`repos/${pr.repo}/check-suites/${id}/rerequest`, names, external);
    // Only a name no check run has is a commit status: one that runs again or has passed since the row was read is not.
    const runNames = new Set(all.map(r => r.name ?? "check"));
    const statuses = failedNames.filter(n => !runNames.has(n));
    if (!reran.length && !external.length && refused.length) throw new GithubWriteError(`GitHub refused the rerun: ${refused.join("; ")}`, false);
    return { reran, external, statuses, refused };
  }
  /** Point a stacked PR at a new base after its parent merged, when GitHub (or GitLab) didn't already. */
  async retarget(pr: Pick<Pr, "repo" | "number">, base: string): Promise<void> {
    if (forgeOf(pr.repo) === "gitlab") return (await this.gitlabWriter()).retarget(pr, base);
    return this.write(retargetArgs(pr.number, base), pr.repo, "GitHub did not confirm the new base branch. Check state before trying again.");
  }
  /** REST fallback for one branch's ruleset checks (GraphQL `Ref.rules` missing, truncated or refused). */
  private ruleContexts(repo: string, branch: string): Promise<string[]> {
    const key = `${repo}:${branch}`;
    const cache = this.ruleCache.get(key);
    if (cache && cache.until > this.now()) return cache.contexts;
    const contexts = this.api.rest(repo, `repos/${repo}/rules/branches/${encodeURIComponent(branch)}`).then(rules => {
      if (!Array.isArray(rules)) throw new Error("Branch rules were unavailable");
      return rules.filter((r: Node) => r.type === "required_status_checks").flatMap((r: Node) => r.parameters.required_status_checks.map((c: Node) => c.context as string));
    });
    // One lookup per branch per RULES_TTL_MS, shared by every PR (and concurrent tick) that targets it.
    // A failure is kept for its backoff (invariant 438): a minute, doubling to 30, or until a limit's reset.
    const entry = { until: this.now() + RULES_TTL_MS, contexts };
    this.ruleCache.set(key, entry);
    void contexts.then(() => this.ruleBackoff.succeeded(key), error => { entry.until = this.ruleBackoff.failed(key, error); });
    return contexts;
  }
  /**
   * Whether a PR must be read on this tick rather than reuse its last observation (see POLL_IDLE_MS). Anything
   * still moving is hot: no observation yet, an error, incomplete data, checks pending (finishing checks do NOT bump
   * a PR's updatedAt), a merge queue or merge-when-ready in flight, unknown mergeability, or a change seen recently.
   */
  hot(p: Pr): boolean {
    const last = this.last.get(p.key);
    return cadence(last?.snapshot, p.error || last?.error, this.changedAt.get(p.key) ?? null, this.now()) !== "idle";
  }
  /** Requests GitHub reads made, for tests and the poll-cost harness. `probes`: probe queries; `unchanged`: PRs a probe settled. */
  readonly stats = { graphql: 0, rest: 0, skipped: 0, points: 0, probes: 0, unchanged: 0 };
  /** Each PR's fingerprint from its last full read, and when that read was (change-first reads, shared/poll.ts). */
  private fingerprints = new Map<string, Fingerprint>();
  private fullAt = new Map<string, number>();
  /** A setting a read applies changed (a repository's merge queue, invariant 829): its PRs' next read is a full one. */
  fullReadNext(repo: string): void {
    const want = repo.trim().toLowerCase();
    for (const key of [...this.fullAt.keys()]) if (repoOfKey(key).toLowerCase() === want) this.fullAt.delete(key);
  }
  /** These PRs' next background read is a full one, now: the narrow read saw one land, leave its queue or move (invariant 1239). */
  readNext(keys: readonly string[]): void { for (const key of keys) if (this.last.has(key)) this.owed.set(key, this.now()); }
  /** Background reads on this account wait for its reset (`budgetTier`). */
  resting(owner: string): boolean { const tier = budgetTier(this.budgetOf(owner), this.now()); return tier === "reserve" || tier === "critical"; }
  /** What a read outside `observe` cost, from its own answer. */
  noteBudget(owner: string, rate: Node | undefined): void {
    if (!rate || typeof rate.remaining !== "number") return;
    this.keepCounter(owner, { remaining: rate.remaining, resetAt: Date.parse(rate.resetAt) || this.now() + 3_600_000, ...(typeof rate.limit === "number" ? { limit: rate.limit } : {}) });
    this.stats.points += Number(rate.cost) || 0;
  }
  /**
   * A rateLimit another reader saw for this owner's account (PR statistics, server/pr-stats-gate.ts): it moves the same
   * budget this poller reads, so a burst either one sees throttles both (`stats-feed-the-shared-budget`). Its cost is
   * not counted in `stats.points`, which measures the poller's own reads.
   */
  noteRateLimit(owner: string, rate: { remaining?: number; resetAt?: string; limit?: number }): void {
    if (typeof rate.remaining !== "number") return;
    this.keepCounter(owner, { remaining: rate.remaining, resetAt: Date.parse(rate.resetAt ?? "") || this.now() + 3_600_000, ...(typeof rate.limit === "number" ? { limit: rate.limit } : {}) });
  }
  /** GitHub refused another reader for the limit: nothing on this account is read until `resetAt`. */
  noteLimited(owner: string, resetAt: number): void { this.outOfBudget(owner, { resetAt }); }
  private outOfBudget(owner: string, error: unknown): void {
    // A refusal for the limit is a counter at zero until its reset, kept beside the others.
    this.keepCounter(owner, { remaining: 0, resetAt: (error as { resetAt?: number }).resetAt ?? this.now() + 10 * 60_000 });
  }
  /** A due PR that a probe may settle: read in full before, nothing wrong with that read, not asked for fresh. */
  private probeable(p: Pr, o: { background?: boolean; fresh?: Set<string> }): boolean {
    const last = this.last.get(p.key);
    return !!o.background && !o.fresh?.has(p.key) && !this.owed.has(p.key) && !!last?.snapshot?.complete && !last.error && !p.error && this.fingerprints.has(p.key) && this.now() - (this.fullAt.get(p.key) ?? 0) < SAFETY_READ_MS;
  }
  /**
   * Reads every PR fresh, unless `background` (the engine's timer tick) allows backoff. Then only `fresh` keys,
   * `hot` keys (busy workspaces) and hot PRs force their repository to be read this tick.
   *
   * Change-first (invariant `github-reads-scale-with-change`): a due PR read in full before is probed first, one query
   * per account for every such PR, and read in full only when the probe saw a change that matters (`probeVerdict`).
   * A fresh request (Refresh, opening the panel) and a foreground read (agent tools, actions) read in full.
   */
  async observe(prs: Pr[], o: ObserveOptions = {}): Promise<Map<string, Observation>> {
    this.reading++;
    try { return await this.observeAll(prs, o); }
    finally { this.reading--; }
  }
  private async observeAll(prs: Pr[], o: ObserveOptions): Promise<Map<string, Observation>> {
    // GitLab merge requests go to their own reader (invariant 335), loaded on first use; GitHub's off state, budget,
    // Graphite and deploy checks never apply to them, and a host with none never loads that reader.
    const lab = prs.filter(p => forgeOf(p.repo) === "gitlab");
    if (!lab.length) return this.withSettledQueues(await this.withForgejo(prs, o), prs);
    const hub = prs.filter(p => forgeOf(p.repo) !== "gitlab");
    const [result, gitlab] = await Promise.all([hub.length ? this.withForgejo(hub, o) : new Map<string, Observation>(), this.observeGitlab(lab, o)]);
    for (const [key, value] of gitlab) { this.remember(key, value); result.set(key, value); }
    return this.withSettledQueues(result, prs);
  }
  /** The Forgejo reader (server/forgejo.ts, invariant 1004); null when the worker has none (tests, no daemon). */
  forgejo: Pick<Forgejo, "known" | "available" | "observe" | "forget" | "keep"> | null = null;
  /**
   * The engine's regular pass says which PRs are still tracked (a-map-by-id-forgets-what-is-gone): what this reader, the
   * GitLab one and the Forgejo one remember of any other PR goes. Never while a read is running, which counts on what it
   * found when it started: the next pass does it.
   */
  keepTracked(tracked: () => ReadonlySet<string>): void {
    if (this.reading) return;
    let asked: ReadonlySet<string> | null = null;
    const keys = () => asked ??= tracked();
    this.forgejo?.keep(keys);
    this.lab?.keep?.(keys);
    if (!this.last.size) return;
    for (const key of this.last.keys()) if (!keys().has(key)) {
      this.last.delete(key); this.prints.delete(key); this.changedAt.delete(key); this.seenAt.delete(key); this.closedAt.delete(key);
      this.readAt.delete(key); this.fingerprints.delete(key); this.fullAt.delete(key); this.owed.delete(key);
    }
  }
  /** Whether `repo` has a deploy check here (GitLab's merge requests never do). */
  deployChecked(repo: string): boolean { return forgeOf(repo) !== "gitlab" && !!this.deployments?.configured?.(repo); }
  /** Reads running now (`observe`). */
  private reading = 0;
  /** The GitLab reader once a merge request was observed. */
  private lab: Partial<Pick<Gitlab, "keep">> | null = null;
  /** How many PRs are remembered, for tests. */
  held(): number { return this.last.size; }
  /** Whether an `owner/name` repository is read through paseo-forgejo, not GitHub (invariant 1004): GitHub off says nothing for it. */
  onForgejo(repo: string): boolean { return !!this.forgejo?.known(repo); }
  /**
   * `owner/name` PRs: GitHub's read, then paseo-forgejo for what GitHub couldn't read (invariant 1004,
   * `forgejo-reads-through-its-plugin`). A repository the plugin answered for skips GitHub. Without the plugin installed
   * (or no reader) this is exactly observeGithub: nothing else is asked.
   */
  private async withForgejo(prs: Pr[], o: ObserveOptions): Promise<Map<string, Observation>> {
    const forgejo = this.forgejo;
    if (!forgejo) return this.observeGithub(prs, o);
    let onForgejo = prs.filter(p => forgejo.known(p.repo));
    // Known Forgejo repositories, but the plugin is gone: forget them and read them on GitHub again.
    if (onForgejo.length && !(await forgejo.available())) { forgejo.forget(); onForgejo = []; }
    const rest = onForgejo.length ? prs.filter(p => !forgejo.known(p.repo)) : prs;
    const result = rest.length ? await this.observeGithub(rest, o) : new Map<string, Observation>();
    const unread = rest.filter(p => { const seen = result.get(p.key); return !!realPrError(seen?.error) && !seen?.snapshot?.complete; });
    const ask = [...onForgejo, ...(unread.length && (onForgejo.length || await forgejo.available()) ? unread : [])];
    if (!ask.length) return result;
    const answers = await forgejo.observe(ask, o, p => result.get(p.key) ?? { snapshot: null, error: null });
    for (const [key, value] of answers) { this.remember(key, value); result.set(key, value); }
    return result;
  }
  /**
   * Every observation leaves with the merge queue the developer's setting gives now (invariant 829), whatever path made
   * it: a full read resolved it then, but a backed-off tick, a stand-in or a read that began before the setting changed
   * carries the queue of its time, and writing it would undo the re-resolve a saved setting just did. Unchanged setting:
   * the same queue (`requeue` keeps what the read found), so this only ever applies a change. Where a PR stands in a
   * label queue is settled here too, since it takes the whole stack (`withStandings`).
   */
  private withSettledQueues(result: Map<string, Observation>, prs: readonly Pr[]): Map<string, Observation> {
    this.withSettings(result);
    this.withStackReviews(result);
    this.withStandings(result, prs);
    return result;
  }
  /**
   * The review each stacked PR's stack asks for (`stackReview`), over every PR known: GitHub answers it only for the PR
   * into the protected branch, and that one can change with no change on the PRs above it.
   */
  private withStackReviews(result: Map<string, Observation>): void {
    if (![...result.values()].some(v => v.snapshot?.baseIsPr || v.snapshot?.stackReview)) return;
    // The read on record wins over this tick's: `remember` keeps a newer one when an older read lands late.
    const known = new Map<string, Snapshot>();
    for (const [key, { snapshot: s }] of [...result, ...this.last]) if (s) known.set(key.toLowerCase(), s);
    const below = (key: string, s: Snapshot) => s.basePr ? known.get(prKeyOf(repoOfKey(key), s.basePr).toLowerCase()) : undefined;
    const word: Record<string, Review> = { APPROVED: "approved", CHANGES_REQUESTED: "changes", REVIEW_REQUIRED: "required", "": "none" };
    // Each branch's landing PR once, so a long stack is one pass (invariant a-check-costs-linear-in-its-workspace).
    const roots = new Map<Snapshot, Snapshot | null>();
    const rootOf = (key: string, s: Snapshot): Snapshot | null => {
      const path: Snapshot[] = []; let q: Snapshot | undefined = s;
      while (q?.baseIsPr && !roots.has(q) && !path.includes(q)) { path.push(q); q = below(key, q); }
      const root = !q ? null : roots.has(q) ? roots.get(q)! : q.baseIsPr ? null : q;
      for (const p of path) roots.set(p, root);
      return root;
    };
    for (const [key, value] of result) {
      const s = value.snapshot; if (!s) continue;
      const own = s.state === "OPEN" && s.baseIsPr && !s.reviewDecision && forgeOf(repoOfKey(key)) === "github";
      const root = own ? rootOf(key, s) : null;
      // The page's count (`needs`): what the branch the stack lands on asks for, or the default branch with that PR unread.
      const asked = (root ?? s).approvals?.asked, given = s.approvals?.given, lacks = asked !== undefined && given !== undefined && given < asked;
      const review = !own ? "none" : lacks ? "required" : landedReview(root && (word[root.reviewDecision] ?? null), !!s.approvedByAnyone);
      const stackReview = review === "none" ? undefined : ({ approved: "APPROVED", required: "REVIEW_REQUIRED", unknown: "UNKNOWN" } as const)[review];
      // Before the first full read by this version nobody knows whether it was approved: not a reason to refuse yet.
      const next = stackReview === "REVIEW_REQUIRED" && s.approvedByAnyone === undefined ? "UNKNOWN" : stackReview;
      if (next === s.stackReview) continue;
      const { stackReview: _, ...rest } = s; result.set(key, { ...value, snapshot: next ? { ...rest, stackReview: next } : rest });
    }
  }
  /**
   * What one PR's own read can't say about its merge queue (invariants 1234, 1234.2): that a PR above it in the stack
   * carries the queue's label (`queueAbove`), that the queue moved its head or base since the stored read
   * (`queueMovedAt`: it is landing), and the queue's last line while the new head has no check from it yet.
   */
  private withStandings(result: Map<string, Observation>, prs: readonly Pr[]): void {
    const now = this.now();
    // The narrow read's labels and line, where it is newer than this read (invariant 1239).
    if (this.queueReads) for (const [key, value] of result) {
      const s = value.snapshot; if (!s || s.state !== "OPEN" || !labelQueue(s.queue) && !statusOnly(s.queue)) continue;
      const read = withQueueRead(s, s, this.queueReads.of(repoOfKey(key), Number(numberOfKey(key)), Date.parse(s.observedAt)));
      if (read !== s) result.set(key, { ...value, snapshot: read });
    }
    if ([...result.values()].some(v => labelQueue(v.snapshot?.queue))) {
      const rows = [...new Map([...this.last, ...result])].flatMap(([key, { snapshot: s }]) => s ? [{ key, repo: repoOfKey(key), number: Number(numberOfKey(key)), open: s.state === "OPEN", head: s.headBranch ?? "", base: s.base, labels: s.labels, queue: s.queue }] : []);
      const above = new Map([...coveredBelow(rows)].map(([row, number]) => [row.key, number]));
      for (const [key, value] of result) {
        const s = value.snapshot; const number = above.get(key);
        if (s && s.queueAbove !== number) { const { queueAbove: _, ...rest } = s; result.set(key, { ...value, snapshot: number ? { ...rest, queueAbove: number } : rest }); }
      }
    }
    for (const p of prs) {
      const value = result.get(p.key); const s = value?.snapshot; const before = p.snapshot;
      if (!s || !before || s.state !== "OPEN" || before.state !== "OPEN") continue;
      const moved = s.head !== before.head || s.base !== before.base;
      const add: Partial<Snapshot> = {};
      if (moved && inQueue(prQueueState({ snapshot: before }, now))) {
        add.queueMovedAt = new Date(now).toISOString();
        if (!s.queueCheck && before.queueCheck && inQueue(prQueueState({ snapshot: s }, now))) add.queueCheck = before.queueCheck;
      } else if (landing(before, now) && !s.queueMovedAt) add.queueMovedAt = before.queueMovedAt;
      if (Object.keys(add).length) result.set(p.key, { ...value!, snapshot: { ...s, ...add } });
    }
    for (const [key, value] of result) {
      const s = value.snapshot; if (!s) continue;
      const next = this.queueNext?.of({ repo: repoOfKey(key), number: Number(numberOfKey(key)), head: s.head, queue: s.queue, state: prQueueState({ snapshot: s }, now) }) ?? undefined;
      if (next === s.queueNext) continue;
      const { queueNext: _, ...rest } = s; result.set(key, { ...value, snapshot: next ? { ...rest, queueNext: next } : rest });
    }
  }
  private withSettings(result: Map<string, Observation>): Map<string, Observation> {
    if (!this.queueSetting) return result;
    for (const [key, value] of result) {
      const snap = value.snapshot;
      if (!snap || forgeOf(repoOfKey(key)) === "gitlab") continue;
      const setting = this.queueSetting(repoOfKey(key));
      if (snap.queue === undefined && !setting) continue;
      const queue = requeue(snap, setting, this.labelQueues?.known(repoOfKey(key)) ?? null);
      if (JSON.stringify(queue) !== JSON.stringify(snap.queue)) result.set(key, { ...value, snapshot: { ...snap, queue } });
    }
    return result;
  }
  /**
   * Whether a PR register_pr is about to store exists (invariant 1059, `register-checks-the-pr-exists`): one read, cost 1,
   * only for a PR not tracked yet. "no-repo": no signed-in account sees the repository (every account was asked, as
   * reads do); "no-pr": it has no such number. Anything uncertain (GitHub off, out of budget, a failed read, glab
   * missing) is "unknown", and register_pr stores the PR as before: a refusal needs the host's own answer.
   */
  async prExists(repo: string, number: number): Promise<"found" | "no-repo" | "no-pr" | "unknown"> {
    if (forgeOf(repo) === "gitlab") {
      try {
        const lab = await this.gitlab();
        if (!lab.readNow) return "unknown";
        await lab.readNow(repo, gitlabMrApi(repo, number));
        return "found";
      } catch (error) { return (error as { status?: number })?.status === 404 ? "no-pr" : "unknown"; }
    }
    // A Forgejo repository is `owner/name` too and GitHub never sees it (invariant 1004): only its plugin can say.
    if (this.onForgejo(repo)) return "unknown";
    if (await this.off()) return "unknown";
    const [owner, name] = repo.split("/");
    if (budgetTier(this.budgetOf(owner), this.now()) === "critical") return "unknown";
    try {
      const payload = await withGithub({ path: "pr-check" }, () => this.api.graphql(repo, `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){pullRequest(number:${Math.trunc(number)}){number}}}`, { owner, name }));
      const errors = (payload?.errors ?? []) as Node[];
      if (errors.some(e => e.type === "RATE_LIMITED" || e.type === "RATE_LIMIT")) return "unknown";
      const notFound = (at: number) => errors.some(e => e.type === "NOT_FOUND" && Array.isArray(e.path) && e.path.length === at);
      const repository = payload?.data?.repository;
      // GitHub not seeing a repository proves nothing while paseo-forgejo could serve it (invariant 1004).
      if (repository === null && notFound(1)) return this.forgejo && await this.forgejo.available() ? "unknown" : "no-repo";
      if (repository && repository.pullRequest === null) return "no-pr";
      return repository?.pullRequest ? "found" : "unknown";
    } catch { return "unknown"; }
  }
  /** The GitLab reader, imported the first time a GitLab PR is observed. Tests replace it. */
  gitlab: () => Promise<Pick<Gitlab, "observe"> & Partial<Pick<Gitlab, "readNow" | "keep">>> = () => this.gitlabLoad ??= import("./gitlab").then(m => new m.Gitlab(undefined, this.now, this.budgets, undefined, undefined, this.unread));
  private gitlabLoad: Promise<Gitlab> | null = null;
  private async observeGitlab(prs: Pr[], o: ObserveOptions): Promise<Map<string, Observation>> {
    try { const lab = this.lab = await this.gitlab(); return await lab.observe(prs, o); }
    catch {
      const why = "GitLab status unavailable; Follow-up couldn't load its GitLab reader";
      return new Map(prs.map(p => { const last = this.last.get(p.key)?.snapshot ?? (p.snapshot?.complete ? p.snapshot : null); return [p.key, { snapshot: last ? { ...last } : null, error: why }]; }));
    }
  }
  private async observeGithub(prs: Pr[], o: ObserveOptions): Promise<Map<string, Observation>> {
    const result = new Map<string, Observation>();
    // GitHub off (works-without-github): nothing is read. A PR keeps what is known; the workspace says why in one line.
    const off = await this.off();
    if (off) {
      const why = githubOffText(off, "PR status");
      for (const p of prs) { const known = this.standIn(p, p.repo.split("/")[0], why); result.set(p.key, known.snapshot ? { ...known, error: why } : known); }
      return result;
    }
    const repositories = [...new Set(prs.map(p => p.repo))];
    // What an action checks is what the account that will act may do. One that can't be told says so when the write asks.
    if (o.action) for (const repo of repositories) await withGithub({ path: "pr-actions" }, () => this.settle(repo)).catch(() => undefined);
    const modes = new Map<string, PrWorkflow>();
    for (const repo of repositories) modes.set(repo, this.workflow ? await this.workflow(repo).catch((): PrWorkflow => "github") : "graphite");
    const full = new Map<string, Pr[]>();
    const probes = new Map<string, Pr[]>();
    // The heads this pass's probes saw for PRs they send to a full read (needsFiles): made only when one does, dropped with the pass.
    let probedHeads: Map<string, string> | null = null;
    for (const repo of repositories) {
      const targets = [...new Map(prs.filter(p => p.repo === repo).map(p => [p.key, p])).values()];
      const owner = repo.split("/")[0];
      const tier = budgetTier(this.budgetOf(owner), this.now());
      const pinned = (p: Pr) => o.hot?.has(p.key) || o.fresh?.has(p.key);
      const repoUrgent = targets.some(p => pinned(p) || this.hot(p));
      // Per-PR backoff (shared/poll.ts): only due PRs go into this tick's queries; the rest reuse their last
      // observation.
      const asked = (p: Pr) => !!o.fresh?.has(p.key) || this.owed.has(p.key);
      const due = targets.filter(p => {
        // Merged or closed is final: one whose status is known isn't read again, not even on a cold start or a Refresh.
        // Only a closed one asked for fresh is checked (cheaply, in the probe) for a reopen.
        // A stored error doesn't undo that (2.0.1-beta.0 left some behind): the skip below reports no error, clearing it.
        // An agent's wait on one that was closed before it began is the other check: it may have been reopened since.
        const recheck = this.recheckClosed(p, o);
        if (finalMerged(p) && !(finalClosed(p) && o.fresh?.has(p.key)) && !recheck) return false;
        if (tier === "critical") return false;
        // Under the reserve, background reads stop; the developer's Refresh and foreground reads (agent tools) still go.
        if (tier === "reserve" && o.background && !asked(p)) return false;
        if (!o.background || !this.last.has(p.key) || asked(p) || recheck) return true;
        const unread = unreadPace(this.unread.failing(p.key), o.watched?.get(p.key), this.now());
        if (unread) return unread === "read"; // before `hot`: a busy workspace reads every tick
        if (o.hot?.has(p.key)) return true;
        const last = this.last.get(p.key)!;
        return dueForRead({ snapshot: last.snapshot, error: p.error || last.error, changedAt: this.changedAt.get(p.key) ?? null, readAt: this.readAt.get(p.key) ?? 0, now: this.now(), tier, repoUrgent, since: this.changedAt.get(p.key) ?? this.seenAt.get(p.key) ?? null, watchedSince: o.watched?.get(p.key) ?? null });
      });
      const dueKeys = new Set(due.map(p => p.key));
      for (const p of targets) if (!dueKeys.has(p.key)) { this.stats.skipped++; result.set(p.key, finalMerged(p) ? { snapshot: { ...p.snapshot! }, error: null } : this.standIn(p, owner)); }
      for (const p of due) { const into = finalClosed(p) || this.probeable(p, o) ? probes : full; into.set(into === probes ? owner : repo, [...(into.get(into === probes ? owner : repo) ?? []), p]); }
    }
    // Probes: one query per owner for up to PROBE_CHUNK PRs across its repositories; one per account where those are read as different ones.
    for (const [owner, group] of [...probes].flatMap(([owner, all]) => { const repos = [...new Set(all.map(p => p.repo))]; return (this.api.groups?.(repos) ?? [repos]).map(g => [owner, all.filter(p => g.includes(p.repo))] as const); })) {
      for (let offset = 0; offset < group.length; offset += PROBE_CHUNK) {
        const chunk = group.slice(offset, offset + PROBE_CHUNK);
        const byRepo = [...new Set(chunk.map(p => p.repo))];
        const query = `query{rateLimit{cost remaining resetAt limit} ${byRepo.map((repo, r) => {
          const [o, n] = repo.split("/");
          return `r${r}:repository(owner:${JSON.stringify(o)},name:${JSON.stringify(n)}){${chunk.filter(p => p.repo === repo).map(p => `p${p.number}:pullRequest(number:${p.number}){${PROBE}}`).join(" ")}}`;
        }).join(" ")}}`;
        const reread = (p: Pr, head?: unknown) => { if (typeof head === "string") (probedHeads ??= new Map()).set(p.key, head); full.set(p.repo, [...(full.get(p.repo) ?? []), p]); };
        try {
          this.stats.graphql++; this.stats.probes++;
          // A read counts from when it was asked, never answered: an answer that lands after an agent's push and wait
          // may describe the PR before the push (checks-belong-to-the-current-head).
          const askedAt = new Date(this.now()).toISOString();
          const payload = await withGithub({ path: "pr-check" }, () => this.api.batch?.(byRepo, query) ?? this.api.graphql(byRepo[0], query, {}));
          if (((payload.errors ?? []) as Node[]).some(e => e.type === "RATE_LIMITED" || e.type === "RATE_LIMIT")) throw Object.assign(new Error("rate limited"), { rateLimited: true });
          this.noteBudget(owner, payload.data?.rateLimit);
          for (const p of chunk) {
            const data = payload.data?.[`r${byRepo.indexOf(p.repo)}`]?.[`p${p.number}`];
            // A closed PR on its workspace's Refresh: still closed (or not found) keeps its final status; reopened reads.
            if (finalClosed(p)) {
              if (data?.state && data.state !== "CLOSED") { reread(p, data.headRefOid); continue; }
              if (data?.state) { this.closedAt.set(p.key, Date.parse(askedAt)); this.unread.succeeded(p.key); }
              else if (o.watched?.has(p.key)) this.unread.failed(p.key, "not found");
              result.set(p.key, { snapshot: { ...p.snapshot! }, error: null, ...(data?.state ? { checkedAt: askedAt } : {}) }); continue;
            }
            const seen = data ? fingerprint(data) : null;
            const before = this.fingerprints.get(p.key)!;
            if (!seen || probeVerdict(before, seen, this.now() - (this.fullAt.get(p.key) ?? 0)) === "read") { reread(p, data?.headRefOid); continue; }
            // Nothing the full read decides on moved: the last observation is current as of now.
            this.unread.succeeded(p.key); this.stats.unchanged++; this.readAt.set(p.key, this.now());
            result.set(p.key, { snapshot: { ...this.last.get(p.key)!.snapshot!, observedAt: askedAt }, error: null });
          }
        } catch (error) {
          if (rateLimited(error)) { if (!heldBack(error)) this.outOfBudget(owner, error); for (const p of chunk) result.set(p.key, this.standIn(p, owner)); continue; }
          // Any other probe failure: the full read decides (and reports) for these PRs; a closed one stays final.
          for (const p of chunk) if (finalClosed(p)) { if (o.watched?.has(p.key)) this.unread.failed(p.key, error); result.set(p.key, { snapshot: { ...p.snapshot! }, error: null }); } else reread(p);
        }
      }
    }
    // A full read never bursts (`a-full-read-never-bursts`): hot, watched and open PRs are read at once (what the
    // developer sees); every other full read fits its owner's room, never-read first.
    for (const [key, at] of this.owed) if (this.now() - at > OWED_MAX_MS) this.owed.delete(key);
    const urgent = (p: Pr) => !!(o.hot?.has(p.key) || o.watched?.has(p.key) || (this.last.get(p.key)?.snapshot ?? p.snapshot)?.state === "OPEN");
    const rank = (p: Pr) => urgent(p) ? 0 : !this.last.has(p.key) && !p.snapshot ? 1 : 2;
    const ordered = [...full].map(([repo, due]) => [repo, [...due].sort((a, b) => rank(a) - rank(b))] as const).sort(([, a], [, b]) => rank(a[0]!) - rank(b[0]!));
    for (const [repo, due] of ordered) {
      const owner = repo.split("/")[0];
      for (let offset = 0; offset < due.length; offset += CHUNK) {
        let group = due.slice(offset, offset + CHUNK);
        const now = group.filter(urgent).length; // sorted first: they never wait, but they count against the room
        const fit = now + this.fullRoom(owner, group.length - now);
        if (fit < group.length) {
          for (const p of [...group.slice(fit), ...due.slice(offset + CHUNK)]) this.defer(p, o, result);
          group = group.slice(0, fit);
          if (!group.length) break;
          offset = due.length;
        }
        // A probe (or an earlier chunk) that hit the limit stops the rest of this tick's reads on that account.
        if (budgetTier(this.budgetOf(owner), this.now()) === "critical") { for (const p of group) result.set(p.key, this.standIn(p, owner)); continue; }
        const [, name] = repo.split("/");
        const query = `query($owner:String!,$name:String!){rateLimit{cost remaining resetAt limit} repository(owner:$owner,name:$name){defaultBranchRef{name branchProtectionRule{requiredStatusCheckContexts} ${RULES}} squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed autoMergeAllowed viewerDefaultMergeMethod viewerPermission mergeQueue{id} ${QUEUE_LABELS} ${group.map((p, i) => `p${i}:pullRequest(number:${p.number}){${fields}${needsFiles(p.snapshot, probedHeads?.get(p.key)) ? ` ${FILES_FIELD}` : ""}}`).join(" ")}}}`;
        try {
          this.stats.graphql++;
          const askedAt = new Date(this.now()).toISOString(); // asked, not answered (checks-belong-to-the-current-head)
          const payload = await withGithub({ path: "pr-read" }, () => this.api.graphql(repo, query, { owner, name }));
          this.noteBudget(owner, payload.data?.rateLimit);
          this.noteFullCost(owner, group.length, Number(payload.data?.rateLimit?.cost));
          for (const p of group) this.owed.delete(p.key);
          for (const p of group) this.readAt.set(p.key, this.now());
          // A partial response fails only the PRs its errors point at. An error outside any PR fails the group.
          const broken = new Set<string>(); const rulesBroken = new Set<string>();
          for (const e of (payload.errors ?? []) as Node[]) {
            const path: unknown[] = Array.isArray(e.path) ? e.path : [];
            const at = typeof path[1] === "string" ? path[1] : null;
            if (e.type === "RATE_LIMITED" || e.type === "RATE_LIMIT") throw Object.assign(new Error("rate limited"), { rateLimited: true });
            if (path[0] !== "repository" || !at) throw new Error("GitHub response error");
            (path.includes("rules") || path.includes("refUpdateRule") ? rulesBroken : broken).add(at);
          }
          const repository = payload.data?.repository;
          if (!repository) throw new Error("Repository unavailable");
          if (broken.has("defaultBranchRef")) throw new Error("Default branch unavailable");
          const cut = await this.readRest(repo, group.flatMap((p, i) => { const data = repository[`p${i}`]; return data?.state === "OPEN" && !broken.has(`p${i}`) ? [{ p, data }] : []; }));
          const trunk: string = repository.defaultBranchRef.name;
          const parentOf = (data: Node): Node | undefined => data.baseRefName === trunk ? undefined :
            data.baseRef?.associatedPullRequests?.nodes.find((parent: Node) => parent.state === "OPEN" && parent.number !== data.number && parent.headRefName === data.baseRefName && parent.headRepository?.nameWithOwner?.toLowerCase() === repo.toLowerCase());
          const stacked = (data: Node) => !!parentOf(data);
          // Ruleset checks: inline from GraphQL's Ref.rules; REST only for a branch whose rules didn't come back whole.
          const trunkRules = rulesBroken.has("defaultBranchRef") ? null : ruleChecks(repository.defaultBranchRef);
          const rules = new Map<string, Promise<string[]>>();
          const rulesFor = (branch: string, inline: string[] | null) => {
            if (inline) return Promise.resolve(inline);
            if (!rules.has(branch)) { this.stats.rest++; rules.set(branch, withGithub({ path: "branch-rules" }, () => this.ruleContexts(repo, branch))); }
            return rules.get(branch)!;
          };
          const setting = this.queueSetting?.(repo) ?? null;
          const found = await this.foundQueue(repo, !rulesBroken.has("defaultBranchRef"), repository.defaultBranchRef);
          const observed = await Promise.all(group.map(async (p, i) => {
            const alias = `p${i}`; const data = repository[alias];
            if (!data) return [p, { snapshot: null, error: "PR unavailable; check access and its number" }] as const;
            if (broken.has(alias)) return [p, { snapshot: null, error: "GitHub status unavailable; check gh authentication and repository access" }] as const;
            if (cut.has(p.key)) return [p, this.standIn(p, owner, "GitHub didn't return all of this PR's checks and review threads; Follow-up reads it again")] as const;
            const open = data.state === "OPEN";
            const base = open ? await rulesFor(data.baseRefName, rulesBroken.has(alias) ? null : ruleChecks(data.baseRef)) : [];
            // A stacked PR is eventually checked against trunk. An unprotected parent
            // branch must not erase the required checks that apply to the stack.
            const trunkChecks = open && stacked(data) ? [...(repository.defaultBranchRef.branchProtectionRule?.requiredStatusCheckContexts ?? []), ...await rulesFor(trunk, trunkRules)] : [];
            const required = [...new Set([...(data.baseRef?.branchProtectionRule?.requiredStatusCheckContexts ?? []), ...base, ...trunkChecks])];
            // The merge queue the repository uses (invariant 829): the developer's setting, GitHub's queue, what the
            // repository itself shows, or Graphite's label. Known before the checks are, since its own check isn't one.
            const queue = resolveQueue({ setting, githubQueue: !!repository.mergeQueue?.id, labels: repository.queueLabels?.nodes ?? null, graphite: !!this.workflow && modes.get(repo) !== "github", found });
            const snapshot = parsePr(data, trunk, askedAt, required, queue, stacked(data));
            snapshot.queue = queue;
            if (!data.files) { const kept = keptFiles(p.snapshot, data); if (kept) snapshot.files = kept; }
            // Whether the base is another open PR's branch: a stack may land on a base no PR owns (invariant 419).
            if (data.baseRefName !== trunk && data.baseRef?.associatedPullRequests) snapshot.baseIsPr = stacked(data);
            if (snapshot.baseIsPr) snapshot.basePr = parentOf(data)!.number;
            if (snapshot.baseIsPr && !snapshot.reviewDecision) {
              // Somebody asked again counts as waiting, as on the page (invariant 399); GitHub leaves them out of latestReviews too.
              const again = new Set((data.reviewRequests?.nodes ?? []).flatMap((r: Node) => r.requestedReviewer?.login ?? []));
              const said = (data.latestReviews?.nodes ?? []).filter((r: Node) => r.author?.login !== data.author?.login && !again.has(r.author?.login)), states = said.map((r: Node) => r.state);
              // With more reviews than one page, only a request for changes settles it: the rest may hold one, or an approval.
              if (states.includes("CHANGES_REQUESTED")) snapshot.approvedByAnyone = false;
              else if (!data.latestReviews?.pageInfo?.hasNextPage) snapshot.approvedByAnyone = states.includes("APPROVED");
              const asked = approvalRule({ baseRef: repository.defaultBranchRef })?.asked;
              if (!data.latestReviews?.pageInfo?.hasNextPage) snapshot.approvals = { given: approvalsGiven(said), ...(asked ? { asked } : {}) };
            } else if (open && !snapshot.baseIsPr) { const asked = approvalRule(data)?.asked; if (asked) snapshot.approvals = { asked }; }
            // Or a merged PR's branch, which a merge must never land in (invariant 1014).
            if (open && !snapshot.baseIsPr) { const dead = mergedBase(data, trunk); if (dead) snapshot.baseMerged = dead; }
            const print = fingerprint(data);
            if (print) this.fingerprints.set(p.key, print); else this.fingerprints.delete(p.key);
            this.fullAt.set(p.key, this.now());
            // Below WRITE the developer can't merge here: the repository's maintainers do (no extra request).
            if (typeof repository.viewerPermission === "string" && !CAN_MERGE.has(repository.viewerPermission)) snapshot.maintainersMerge = true;
            if (modes.get(repo) === "github") {
              // GitHub mode: merge-when-ready is GitHub's auto-merge, and the repository's merge settings travel with the PR.
              snapshot.prWorkflow = "github"; snapshot.repoMerge = repoMerge(repository);
              if (open) snapshot.mergeWhenReady = data.autoMergeRequest ? "on" : "off";
            } else if (this.workflow) snapshot.prWorkflow = "graphite";
            return [p, { snapshot, error: null }] as const;
          }));
          for (const [p, value] of observed) {
            result.set(p.key, value);
            if (cut.has(p.key) || value.error || !value.snapshot?.complete) this.unread.failed(p.key, value.error); else this.unread.succeeded(p.key);
          }
        } catch (error) {
          // Out of GraphQL budget: don't fail. Keep the last observations and wait for the reset.
          if (rateLimited(error)) {
            if (!heldBack(error)) this.outOfBudget(owner, error);
            for (const p of group) result.set(p.key, this.standIn(p, owner));
            continue;
          }
          // Any other failure (a timeout, a 5xx, a refused token) keeps what is known too: a PR with a status keeps it
          // until a read succeeds (a-github-limit-never-blanks-a-known-pr); only a never-read PR says it has none.
          for (const p of group) { this.unread.failed(p.key, error); result.set(p.key, this.standIn(p, owner, error instanceof GithubAuthError ? error.noToken ? noTokenSays() : "GitHub refused the sign-in for this repository; sign in again from Follow-up's settings (Pull requests) or with gh auth login" : "GitHub status unavailable; check gh authentication and repository access")); }
        }
      }
    }
    if (this.graphite) {
      // Never call Graphite for a repository that ships through plain GitHub.
      const open = prs.filter(p => result.get(p.key)?.snapshot?.state === "OPEN" && modes.get(p.repo) === "graphite");
      const scheduling = open.length ? await this.graphite.observe(open) : new Map<string, Snapshot["mergeWhenReady"]>();
      for (const p of open) {
        result.get(p.key)!.snapshot!.mergeWhenReady = scheduling.get(p.key) ?? "unknown";
        result.get(p.key)!.snapshot!.graphiteMergeStatus = this.graphite.status(p.key);
      }
    }
    if (this.deployments) {
      const stored = new Map(prs.map(p => [p.key, p]));
      const targets = prs.flatMap(p => { const observed = result.get(p.key); return observed?.snapshot && !observed.error ? [{ ...p, snapshot: observed.snapshot }] : []; });
      const deployment = await this.deployments.observe(targets);
      for (const [key, value] of deployment) result.get(key)!.snapshot!.deployment = value;
      // No deploy check for the repository: keep the last observation (it returns when the check does), marked.
      for (const p of targets) if (p.snapshot.state === "MERGED" && !deployment.has(p.key)) {
        const before = p.snapshot.deployment ?? this.last.get(p.key)?.snapshot?.deployment ?? stored.get(p.key)?.snapshot?.deployment;
        result.get(p.key)!.snapshot!.deployment = before
          ? { ...before, notSetUp: true }
          : { state: "unknown", environment: "", commits: [], evidence: notSetUpEvidence(p.repo), observedAt: new Date(this.now()).toISOString(), notSetUp: true };
      }
    }
    for (const [key, value] of result) this.remember(key, value);
    return result;
  }
  /**
   * The rest of these open PRs' checks and review threads, past the first page, appended to `data` in place
   * (`an-unread-pr-never-spins`): one query a round for every PR with more, so 15 PRs with 150 checks each cost one more
   * request. Returns the keys it couldn't finish: an error, a list that doesn't end, or a head that moved between two
   * pages (half of each commit's checks says nothing about either). A rate limit throws, like the first page's.
   */
  private async readRest(repo: string, rows: { p: Pr; data: Node }[]): Promise<Set<string>> {
    const [owner, name] = repo.split("/");
    const cut = new Set<string>();
    const commitOf = (data: Node): Node | undefined => data.commits?.nodes?.[0]?.commit;
    const more = (c: Node | null | undefined): Node | null => c?.pageInfo?.hasNextPage ? c : null;
    const lists = (data: Node) => ({ checks: more(commitOf(data)?.statusCheckRollup?.contexts), threads: more(data.reviewThreads) });
    const after = (c: Node) => `first:${PAGE},after:${JSON.stringify(c.pageInfo.endCursor)}`;
    for (let page = 2; ; page++) {
      const left = rows.filter(({ p, data }) => {
        const { checks, threads } = lists(data);
        if (cut.has(p.key) || !checks && !threads) return false;
        if (page <= MAX_PAGES && [checks, threads].every(c => !c || typeof c.pageInfo.endCursor === "string")) return true;
        cut.add(p.key);
        return false;
      });
      if (!left.length) return cut;
      const query = `query($owner:String!,$name:String!){rateLimit{cost remaining resetAt limit} repository(owner:$owner,name:$name){${left.map(({ p, data }, i) => {
        const { checks, threads } = lists(data);
        return `m${i}:pullRequest(number:${p.number}){${threads ? `reviewThreads(${after(threads)}){pageInfo{hasNextPage endCursor} nodes{${THREAD_NODE}}} ` : ""}commits(last:1){nodes{commit{oid ${checks ? `statusCheckRollup{contexts(${after(checks)}){pageInfo{hasNextPage endCursor} nodes{${CHECK_NODE}}}}` : ""}}}}}`;
      }).join(" ")}}}`;
      this.stats.graphql++;
      let payload: Node;
      try { payload = await withGithub({ path: "pr-read" }, () => this.api.graphql(repo, query, { owner, name })); }
      catch (error) { if (rateLimited(error)) throw error; for (const { p } of left) cut.add(p.key); return cut; }
      const errors = (payload?.errors ?? []) as Node[];
      if (errors.some(e => e.type === "RATE_LIMITED" || e.type === "RATE_LIMIT")) throw Object.assign(new Error("rate limited"), { rateLimited: true });
      this.noteBudget(owner, payload?.data?.rateLimit);
      this.noteFullCost(owner, 0, Number(payload?.data?.rateLimit?.cost));
      const broken = new Set(errors.map(e => Array.isArray(e.path) && typeof e.path[1] === "string" ? e.path[1] : "*"));
      left.forEach(({ p, data }, i) => {
        const got = payload?.data?.repository?.[`m${i}`];
        const { checks, threads } = lists(data);
        const next = { checks: commitOf(got ?? {})?.statusCheckRollup?.contexts, threads: got?.reviewThreads };
        const bad = (want: Node | null, page: Node | undefined) => !!want && (!Array.isArray(page?.nodes) || typeof page?.pageInfo?.hasNextPage !== "boolean");
        if (!got || broken.has("*") || broken.has(`m${i}`) || commitOf(got)?.oid !== commitOf(data)?.oid || bad(checks, next.checks) || bad(threads, next.threads)) { cut.add(p.key); return; }
        for (const [list, page] of [[checks, next.checks], [threads, next.threads]] as const) if (list) { list.nodes.push(...page!.nodes); list.pageInfo = page!.pageInfo; }
      });
    }
  }
  /**
   * What is known without a read: the last observation, else the stored snapshot (after a restart nothing is in
   * memory), else an error: `why`, or (out of budget) when reads resume.
   * What the last read said was wrong stays beside the status until a read works, so it doesn't come and go between tries.
   */
  private standIn(p: Pr, owner: string, why?: string): Observation {
    const last = this.last.get(p.key);
    if (last?.snapshot) return { snapshot: { ...last.snapshot }, error: last.error };
    if (p.snapshot?.complete) return { snapshot: { ...p.snapshot }, error: last?.error ?? null };
    if (last) return { snapshot: null, error: last.error };
    if (why) return { snapshot: null, error: why };
    const reset = this.budgetOf(owner)?.resetAt;
    return { snapshot: null, error: `GitHub's API limit for this account is used up${reset ? `; Follow-up reads again after ${new Date(reset).toISOString().slice(11, 16)} UTC` : ""}` };
  }
  /**
   * How many of the next `want` PRs a full read on this owner's account may take now (`a-full-read-never-bursts`):
   * what FULL_READ_SHARE of its limit leaves in the last FULL_READ_WINDOW_MS, at what a PR cost there last.
   */
  private fullRoom(owner: string, want: number): number {
    const from = this.now() - FULL_READ_WINDOW_MS;
    const spent = (this.fullSpent.get(owner) ?? []).filter(s => s.at > from);
    this.fullSpent.set(owner, spent);
    const limit = this.budgetOf(owner)?.limit || 5000;
    const room = limit * FULL_READ_SHARE - spent.reduce((a, s) => a + s.cost, 0);
    return Math.max(0, Math.min(want, Math.floor(room / (this.perPr.get(owner) ?? FULL_READ_POINTS_PER_PR))));
  }
  private noteFullCost(owner: string, prs: number, cost: number): void {
    const points = Number.isFinite(cost) && cost > 0 ? cost : prs * (this.perPr.get(owner) ?? FULL_READ_POINTS_PER_PR);
    (this.fullSpent.get(owner) ?? this.fullSpent.set(owner, []).get(owner)!).push({ at: this.now(), cost: points });
    if (prs > 0) this.perPr.set(owner, points / prs);
  }
  /** A PR the cap leaves for later: its last answer stands, without an error, and it's read on a coming tick. */
  private defer(p: Pr, o: ObserveOptions, result: Map<string, Observation>): void {
    if (o.fresh?.has(p.key) && !this.owed.has(p.key)) this.owed.set(p.key, this.now());
    const known = this.last.get(p.key)?.snapshot ?? (p.snapshot?.complete ? p.snapshot : null);
    // Never read yet: nothing to show and nothing wrong; it goes first on the next tick (`rank`).
    result.set(p.key, known ? { snapshot: { ...known }, error: this.last.get(p.key)?.error ?? null } : { snapshot: null, error: null });
  }
  /** Each owner's GraphQL budget from the last query's rateLimit (owners on one account report the same). */
  budget(owner: string): Budget | undefined { return this.budgetOf(owner); }
  /**
   * While Follow-up holds back reads on this repository's account for the budget (the reserve or less), when they
   * resume (GitHub's reset); null when reads run. Feeds the workspace's "GitHub budget low" line (Workspace.githubWait).
   */
  /** When this PR's content last changed, else when this worker first read it; null before any read (wait for checks' settle rule). */
  quietSince(key: string): number | null { return this.changedAt.get(key) ?? this.seenAt.get(key) ?? null; }
  /** A person signed in to GitHub again: the PRs the old login couldn't read are due now, not when their wait ends. */
  signedIn(): void { this.unread.clear(); this.ruleBackoff.clear(); }
  /** Since when every read of this PR failed or came back incomplete; null when the last one worked (wait for checks' `unread`). */
  unreadSince(key: string): number | null { return this.unread.failing(key)?.since ?? null; }
  /** When the PR's newest read that worked was asked, a closed one's check included; null before any (wait for checks). */
  askedAt(key: string): number | null {
    const snapshot = this.last.get(key)?.snapshot;
    return Math.max(snapshot ? Date.parse(snapshot.observedAt) : 0, this.closedAt.get(key) ?? 0) || null;
  }
  /**
   * An agent waits on a closed PR nothing has checked since its wait began: it may have been reopened (a closed PR is
   * otherwise checked only on a Refresh). One check, retried like any read that fails.
   */
  private recheckClosed(p: Pr, o: ObserveOptions): boolean {
    const since = o.watched?.get(p.key);
    return since !== undefined && finalClosed(p) && Math.max(Date.parse(p.snapshot!.observedAt), this.closedAt.get(p.key) ?? 0) < since
      && unreadPace(this.unread.failing(p.key), since, this.now()) !== "rest";
  }
  waitUntil(repo: string): number | null {
    const budget = this.budgetOf(repo.split("/")[0]);
    const tier = budgetTier(budget, this.now());
    return tier === "reserve" || tier === "critical" ? budget!.resetAt : null;
  }
  /** Keeps each PR's last observation for backoff, and when its content last changed (observedAt aside). */
  private remember(key: string, value: Observation): void {
    // An older read landing late never becomes the last one, which later ticks repeat (merged-stays-merged).
    const had = this.last.get(key);
    if (had?.snapshot && value.snapshot && !supersedes(value.snapshot, had.snapshot, this.now())) return;
    const { observedAt: _, deployment: __, ...content } = value.snapshot ?? ({} as Partial<Snapshot>);
    const print = JSON.stringify([value.error, value.snapshot ? content : null]);
    // A first read is not a change: otherwise every PR stays hot for RECENT_CHANGE_MS after each worker start.
    const previous = this.prints.get(key);
    if (previous !== print) { if (previous !== undefined) this.changedAt.set(key, this.now()); this.prints.set(key, print); }
    this.last.set(key, value);
    if (value.snapshot?.state !== "CLOSED") this.closedAt.delete(key);
    else this.closedAt.set(key, Math.max(this.closedAt.get(key) ?? 0, Date.parse(value.snapshot.observedAt)));
    if (!this.seenAt.has(key)) this.seenAt.set(key, this.now());
  }
}
