import { checksState } from "./pr-status";
import { z } from "zod";
import { idSchema, textSchema } from "./model";
import type { ListPr as Pr, ListSnapshot as Snapshot, ListWorkspace as Workspace } from "./list";
import { findPr, forgeOf, githubRepoSchema, prRef, refOf, sameRepo } from "./forge";
import { blockedByDesign, inQueue, labelQueue, prQueue, prQueueState, statusOnly, repoQueueSchema } from "./merge-queue";
export { prQueue, prQueueState } from "./merge-queue";
import { lazySchema } from "./lazy-schema";
import { english } from "./i18n";

export const prActionKind = lazySchema(() => z.enum(["merge", "enable_mwr", "disable_mwr"]));
export const actionPrSchema = lazySchema(() => z.object({ key: idSchema, repo: z.string(), number: z.number(), title: z.string(), head: z.string(), parent: idSchema.nullable(), base: z.string(), trunk: z.string(), blockers: z.array(z.string()) }));
/** `via` and `method` (GitHub mode; GitLab passes a method only when the repository has one saved): who merges, and with which merge method, so the confirmation can say so. */
export const actionPlanSchema = lazySchema(() => z.object({ id: idSchema, workspaceId: idSchema, target: idSchema, kind: prActionKind, expiresAt: z.string(), prs: z.array(actionPrSchema), blockers: z.array(z.string()), via: z.enum(["graphite", "github", "gitlab"]).optional(), method: z.enum(["squash", "merge", "rebase"]).optional(), mergeQueue: z.boolean().optional(),
  /** The merge queue the merge goes through (invariant 829), and `pending`: refused only because an earlier request is still unconfirmed. */
  queue: repoQueueSchema.optional(), pending: z.boolean().optional() }));
export type ActionPlan = z.infer<typeof actionPlanSchema>;
export type PrActionKind = z.infer<typeof prActionKind>;

export const browserPrSchema = lazySchema(() => z.object({ repo: githubRepoSchema(), number: z.number().int().positive(), head: z.string().min(1), state: z.enum(["OPEN", "MERGED", "CLOSED"]), mergeWhenReady: z.boolean(), merging: z.boolean() }));
export type BrowserPr = z.infer<typeof browserPrSchema>;
/**
 * The most PRs one browser exchange command (and its result) carries: a DoS bound on the untrusted browser side, which
 * the Send to Paseo extension enforces too. A longer stack goes as several commands of at most this many
 * (`browserBatches`), never as one that fails the schema (invariant pr-scale-lists-batch-not-throw).
 */
export const BROWSER_BATCH = 50;
/** `items` in order, as consecutive slices of at most `size`. */
export function browserBatches<T>(items: readonly T[], size = BROWSER_BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
/**
 * PR numbers for a sentence: the first `shown`, then "+N more", so a long stack never grows a result past its text cap
 * (invariant pr-scale-lists-batch-not-throw). `prRefs(["#1", "#2", "#3"], 2)` is "#1, #2 +1 more". Each ref is
 * built by shared/forge.ts (`refOf`, `prRef`), so a GitLab stack reads "!1, !2".
 */
export function prRefs(refs: readonly string[], shown = 8): string {
  const head = refs.slice(0, shown).join(", ");
  return refs.length > shown ? `${head} +${refs.length - shown} more` : head;
}
export const browserCommandSchema = lazySchema(() => z.object({ id: idSchema, nonce: idSchema, expiresAt: z.string(), op: z.enum(["read", "enable_mwr", "disable_mwr"]), repo: githubRepoSchema(), prs: z.array(z.object({ number: z.number().int().positive(), head: z.string(), trunk: z.string() })).min(1).max(BROWSER_BATCH) }));
export type BrowserCommand = z.infer<typeof browserCommandSchema>;
export const browserResultSchema = lazySchema(() => z.object({ id: idSchema, nonce: idSchema, outcome: z.enum(["completed", "failed", "uncertain"]), prs: z.array(browserPrSchema).max(BROWSER_BATCH).default([]), applied: z.array(z.number().int().positive()).max(BROWSER_BATCH).default([]), error: z.string().max(500).default("") }));
export type BrowserResult = z.infer<typeof browserResultSchema>;
export const browserExchangeSchema = lazySchema(() => z.object({ clientId: idSchema, ready: z.boolean(), acceptJobs: z.boolean().default(true), results: z.array(browserResultSchema).max(10).default([]), repositories: z.array(browserPrSchema.shape.repo).max(100).default([]) }));
export const browserStatusSchema = lazySchema(() => z.object({ ready: z.boolean(), reason: z.string().nullable() }));
/**
 * `merge`, on a submitted merge only: how far it got. "merged" (GitHub merged every PR), "queued" (the merge queue took
 * the bottom PR), "requested" (Graphite took the request; its result comes later). Absent: nothing claims a merge.
 */
export const mergeStageSchema = lazySchema(() => z.enum(["merged", "queued", "requested"]));
export type MergeStage = z.infer<typeof mergeStageSchema>;
export const actionResultSchema = lazySchema(() => z.object({ state: z.enum(["submitted", "failed", "uncertain"]), result: textSchema, merge: mergeStageSchema.optional() }));

/**
 * For every PR at once: the lowest unmerged PR under it (its downstack, the PRs one click would merge with it) that
 * fails `ok`, null when all pass, or "unreadable" where `downstack` would throw (a cycle, a gap, another repository).
 * One pass over the stack with memoised answers, so asking it of every PR stays linear in the workspace (invariant
 * a-check-costs-linear-in-its-workspace), where calling `downstack` per PR was quadratic and a find per step cubic.
 */
export function downstackScan<P extends Pr>(prs: P[], ok: (p: P) => boolean): (key: string) => P | null | "unreadable" {
  const byKey = new Map<string, P>(); for (const p of prs) if (!byKey.has(p.key)) byKey.set(p.key, p);
  // A parent named in another case of its repository's name is that PR (invariant 418).
  for (const p of prs) if (!byKey.has(p.key.toLowerCase())) byKey.set(p.key.toLowerCase(), p);
  const memo = new Map<string, P | null | "unreadable">();
  return (target: string) => {
    if (memo.has(target)) return memo.get(target)!;
    // Walk down to a known answer or the bottom, then fill the answers back up the chain.
    const chain: P[] = []; const onChain = new Set<string>();
    let key: string | null = target; let base: P | null | "unreadable" = null;
    while (key !== null) {
      if (onChain.has(key)) { base = "unreadable"; break; }
      const pr: P | undefined = byKey.get(key) ?? byKey.get(key.toLowerCase());
      if (!pr || chain.length && !sameRepo(pr.repo, chain.at(-1)!.repo)) { base = "unreadable"; break; }
      if (memo.has(key)) {
        // A known PR below: its answer, plus the PR itself (the memo holds what is under it, not the PR).
        const known = memo.get(key)!;
        base = known !== null ? known : pr.snapshot?.state !== "MERGED" && !ok(pr) ? pr : null;
        break;
      }
      chain.push(pr); onChain.add(key); key = pr.parent;
    }
    // A cycle poisons every PR on it, and so does a gap: downstack throws for each of them.
    for (let i = chain.length - 1; i >= 0; i--) {
      const below = chain[i + 1];
      if (base !== "unreadable" && below && base === null && below.snapshot?.state !== "MERGED" && !ok(below)) base = below;
      memo.set(chain[i]!.key, base);
    }
    return memo.get(target) ?? base;
  };
}
export function downstack<P extends Pr>(prs: P[], target: string): P[] {
  const selected: P[] = []; const seen = new Set<string>();
  // One index per call, never a find per step: callers walk every PR's downstack, so a find made a 520-PR stack cubic
  // (2.5 s of one Home build; invariant a-check-costs-linear-in-its-workspace).
  const byKey = new Map<string, P>(); for (const p of prs) if (!byKey.has(p.key)) byKey.set(p.key, p);
  // A parent named in another case of its repository's name is that PR (invariant 418).
  for (const p of prs) if (!byKey.has(p.key.toLowerCase())) byKey.set(p.key.toLowerCase(), p);
  let key: string | null = target; let repo: string | null = null;
  while (key) {
    if (seen.has(key)) throw new Error("This stack has a parent cycle. Reconcile its tracking before merging.");
    seen.add(key);
    const pr: P | undefined = byKey.get(key) ?? byKey.get(key.toLowerCase());
    if (!pr || repo && !sameRepo(pr.repo, repo)) throw new Error("A downstack PR is outside this workspace's inventory. Reconcile ownership before merging.");
    repo = pr.repo;
    if (pr.snapshot?.state !== "MERGED") selected.push(pr);
    key = pr.parent;
  }
  return selected.reverse();
}

export const GRAPHITE_READY = ["READY_TO_MERGE", "READY_TO_MERGE_AS_STACK", "READY_TO_MERGE_WITHOUT_CI", "READY_TO_MERGE_AS_STACK_WITHOUT_CI"];
export const graphiteReady = (status: string | null | undefined) => GRAPHITE_READY.includes(status ?? "");
/** Says why Graphite won't merge yet and what to do about it. */
export function graphiteBlocker(status: string | null | undefined): string {
  if (!status) return "Graphite hasn't reported this PR ready to merge. Check the Graphite CLI sign-in on the daemon host, or open the PR in Graphite.";
  return `Graphite says: ${status.toLowerCase().replace(/__/g, ": ").replace(/_/g, " ")}`;
}
/**
 * Whether the forge itself merges the PR, with no Graphite between: GitHub mode, or any GitLab merge request. Both read
 * merge readiness from the forge's own verdict (`mergeStateStatus`), and When ready is the forge's auto-merge.
 * Snapshots from before workflows existed were Graphite's.
 */
/** Without a running pipeline GitLab merges at once instead of waiting, so When ready waits for one. */
export { GITLAB_LIMITED, realPrError } from "./pr-error";
import { realPrError } from "./pr-error";
export const GITLAB_NO_PIPELINE = "No pipeline is running for it, so GitLab would merge it at once. Use Merge, or wait for its pipeline.";
/**
 * GitLab's When ready waits only for a pipeline running on the MR's head: one on an older commit counts as none, so
 * GitLab would merge at once (gitlab-when-ready-needs-the-head-pipeline).
 */
export const gitlabPipelineOnHead = (s: Pick<Snapshot, "head" | "checksPending" | "checksRunning"> & { checksHead?: string | null } | null | undefined) =>
  !!s && !!(s.checksPending || s.checksRunning) && (!s.checksHead || s.checksHead === s.head);
export const forgeMerges = (s: Pick<Snapshot, "prWorkflow"> | null | undefined) => s?.prWorkflow === "github" || s?.prWorkflow === "gitlab";
/** The forge a direct-flow PR ships on, for sentences ("Waiting for GitLab to confirm."). */
export const forgeName = (s: Pick<Snapshot, "prWorkflow"> | null | undefined) => s?.prWorkflow === "gitlab" ? "GitLab" : "GitHub";
/**
 * Whether When ready (the forge's auto-merge) can be turned on: GitHub asks the repository's Allow auto-merge setting;
 * GitLab always offers it (it sets the MR to merge when its pipeline succeeds).
 */
export const autoMergeAllowed = (s: Pick<Snapshot, "prWorkflow" | "repoMerge"> | null | undefined) => s?.prWorkflow === "gitlab" || !!s?.repoMerge?.autoMerge;
/** Whether a PR ships through Graphite (the PR sheet's and prLink's rule): a GitHub repository not read in GitHub mode. Never a GitLab one. */
export const viaGraphite = (pr: { repo: string; snapshot: Pick<Snapshot, "prWorkflow"> | null }) => forgeOf(pr.repo) === "github" && pr.snapshot?.prWorkflow !== "github";
/** GitHub merges these; UNSTABLE means only optional checks failed, HAS_HOOKS that pre-receive hooks run. */
export const GITHUB_MERGEABLE = ["CLEAN", "HAS_HOOKS", "UNSTABLE"];
export type Review = "approved" | "changes" | "required" | "none";
/**
 * The review of a PR on another open PR's branch, which GitHub gives no decision (invariant 326). `root`: the decision of
 * the PR that lands its stack, null when not read; `approved`: somebody approved this one. The page's rows (`landed`)
 * and the tracked snapshots (`stackReview`) both ask here.
 */
export function landedReview(root: Review | null, approved: boolean): Exclude<Review, "changes"> | "unknown" {
  if (root === "none") return "none";
  return approved ? "approved" : root === "approved" || root === "required" ? "required" : "unknown";
}
/**
 * Approval in GitHub mode: approved, or no review required (GitHub reports no decision), except on a stacked PR whose
 * stack's branch requires one (`stackReview`). Unknown refuses nothing: `workflowReady` keeps it from being offered.
 */
export const githubApproved = (s: Pick<Snapshot, "reviewDecision" | "stackReview">) => s.reviewDecision === "APPROVED" || s.reviewDecision === "" && s.stackReview !== "REVIEW_REQUIRED";
/** Says why GitHub won't merge yet, naming the cause and the fix. Null when GitHub reports it mergeable. */
export function githubBlocker(s: Snapshot): string | null {
  const state = s.mergeStateStatus ?? "UNKNOWN";
  if (GITHUB_MERGEABLE.includes(state)) return null;
  if (state === "DIRTY" || state === "DRAFT") return null; // Reported as Merge conflicts / Draft already.
  if (state === "BEHIND") return "An out-of-date branch (update it from its base)";
  if (state === "BLOCKED") {
    if (s.threads?.length) return `${s.threads?.length} unresolved review thread${s.threads?.length === 1 ? "" : "s"}`;
    if (s.failedChecks?.length || s.checksPending || !githubApproved(s)) return null; // Already named.
    return s.prWorkflow === "gitlab" ? "A GitLab merge check" : "A branch protection rule or ruleset";
  }
  return `${forgeName(s)}’s mergeability check`;
}
/**
 * What stands between a PR and Merge, each a noun phrase (P3-18): the PR sheet reads them after "Merge opens when it
 * clears:", and the Merge confirm lists them, so "Required checks failed" read as a sentence where a thing was due.
 */
/**
 * The branch a stack lands on: its bottom PR's base when that is the default branch, or a branch no open PR has as its
 * head (a long-lived integration branch such as `dev`). Null while the base is another PR's branch or isn't known yet.
 * The default branch is one landing branch, not the only one (invariant 419).
 */
export function landingBranch(s: { base?: string; trunk?: string; baseIsPr?: boolean; baseMerged?: BaseMerged } | null | undefined): string | null {
  if (!s?.base || s.baseMerged) return null;
  return s.base === s.trunk || s.baseIsPr === false ? s.base : null;
}

/** A base branch that is a merged PR's branch: that PR and the branch it merged into (Retarget's destination). */
export type BaseMerged = { number: number; into: string };
type RefPr = { number?: unknown; state?: unknown; headRefName?: unknown; headRefOid?: unknown; baseRefName?: unknown };
type BaseRefNode = { target?: { oid?: unknown } | null; associatedPullRequests?: { nodes?: RefPr[] | null } | null; mergedPrs?: { nodes?: RefPr[] | null } | null } | null | undefined;
/**
 * Whether a PR's base is a merged PR's branch (invariant 1014, `a-pr-never-merges-into-a-merged-branch`): no open PR
 * owns it, and a merged PR had it as head and the branch's tip is still that PR's merged head. A long-lived branch such
 * as `dev` that once merged through a PR has moved on since, so it stays a landing branch (invariant 419). One rule for
 * every read that asks (GitHub's full read, the Pull requests page's read): both ask `baseRef { target { oid }
 * associatedPullRequests(states: [OPEN]) mergedPrs: associatedPullRequests(states: [MERGED]) }`. Null when not read.
 */
export function mergedBase(pr: { number?: unknown; baseRefName?: unknown; baseRef?: BaseRefNode }, trunk: string | null | undefined): BaseMerged | null {
  const ref = pr.baseRef; const base = typeof pr.baseRefName === "string" ? pr.baseRefName : "";
  const tip = typeof ref?.target?.oid === "string" ? ref.target.oid : "";
  if (!ref || !base || !tip || !trunk || base === trunk) return null;
  if ((ref.associatedPullRequests?.nodes ?? []).some(p => p?.state !== "MERGED" && p?.state !== "CLOSED" && p?.number !== pr.number)) return null;
  const merged = (ref.mergedPrs?.nodes ?? []).find(p => p?.number !== pr.number && p?.headRefOid === tip && typeof p?.number === "number" && typeof p?.baseRefName === "string" && p.baseRefName !== base);
  return merged ? { number: merged.number as number, into: merged.baseRefName as string } : null;
}
/**
 * What `mergedBase` reads beyond the open PRs a read already asks for, inside `baseRef { … }`: the branch's tip and the
 * last merged PRs that had it as head. A few nodes of plain fields: no REST call, no extra request.
 */
export const MERGED_BASE_FIELDS = "target{oid} mergedPrs:associatedPullRequests(first:3,states:[MERGED],orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number headRefOid baseRefName}}";
/** Merge's refusal on such a PR, in the words its row, sheet and confirm use. */
export const baseMergedLine = (b: BaseMerged, repo: string) => english("prs.baseMerged.blocker", { pr: refOf(repo, b.number), branch: b.into });
/** What the Pull requests page shows beside its Retarget button: what happened, never the action again. */
export const baseMergedStatus = (b: BaseMerged, repo: string) => english("prs.baseMerged.status", { pr: refOf(repo, b.number) });

/**
 * The bottom of the stack holding `key`: walking down its tracked parents, merged ones included. Null on a cycle.
 */
export function stackRoot<P extends Pick<Pr, "key" | "parent">>(prs: readonly P[], key: string): P | null {
  let pr = findPr(prs, key) ?? null; const seen = new Set<string>();
  while (pr?.parent) {
    if (seen.has(pr.key)) return null;
    seen.add(pr.key);
    const parent = findPr(prs, pr.parent);
    if (!parent) break;
    pr = parent;
  }
  return pr;
}
/**
 * Where the stack holding `key` lands: `landingBranch` of its bottom PR, merged or not. A child whose parents merged
 * lands where they did, never on a merged parent's branch, which outlives it and then belongs to no open PR (invariant 419).
 */
export const stackLanding = (prs: readonly { key: string; parent: string | null; snapshot?: Parameters<typeof landingBranch>[0] }[], key: string): string | null => landingBranch(stackRoot(prs, key)?.snapshot);

/**
 * What keeps a PR out of a label queue (invariant 1234): only what the queue itself can't wait for. GitHub calls every
 * PR there blocked, so its verdict says nothing; a missing approval and running checks are the queue's to wait for (the
 * developer's choice, 2026-12-22: a PR may be queued before it is approved). Main an unknown app merges takes no merge.
 */
function joinBlockers(pr: Pr, s: Snapshot): string[] {
  if (!labelQueue(prQueue(s))) return [english(statusOnly(prQueue(s)) ? "prs.queue.statusOnlyBlocker" : "prs.queue.otherBlocker")];
  const blockers: string[] = [];
  if (s.baseMerged) blockers.push(baseMergedLine(s.baseMerged, pr.repo));
  if (s.draft) blockers.push("Draft status");
  if (s.reviewDecision === "CHANGES_REQUESTED") blockers.push("Requested changes");
  if (s.conflict) blockers.push("Merge conflicts");
  if (s.failedChecks?.length) blockers.push("Failed required checks");
  if (inQueue(prQueueState(pr))) blockers.push(IN_QUEUE);
  return blockers;
}
const IN_QUEUE = "Already in the merge queue";
/**
 * Each PR's blockers for one merge of `prs` (a stack, base first). In a label queue a PR under the target that is
 * already queued holds nothing: the label on the target lands both.
 */
export const stackBlockers = (prs: readonly Pr[]): string[][] =>
  prs.map((p, i) => mergeBlockers(p).filter(b => !(b === IN_QUEUE && i < prs.length - 1 && labelQueue(prQueue(p.snapshot)))));
export function mergeBlockers(pr: Pr): string[] {
  const s = pr.snapshot;
  if (realPrError(pr.error) || !s?.complete) return ["An unread PR status (refresh it)"];
  if (s.state !== "OPEN") return [s.state === "MERGED" ? "Already merged" : "PR is closed"];
  if (blockedByDesign(prQueue(s))) return joinBlockers(pr, s);
  const blockers: string[] = [];
  const github = forgeMerges(s);
  // First: no other blocker matters while a merge would land in a dead branch (invariant 1014).
  if (s.baseMerged) blockers.push(baseMergedLine(s.baseMerged, pr.repo));
  if (s.draft) blockers.push("Draft status");
  if (github ? !githubApproved(s) : s.reviewDecision !== "APPROVED") blockers.push(github && s.reviewDecision === "CHANGES_REQUESTED" ? "Requested changes" : "A missing approval");
  if (s.conflict) blockers.push("Merge conflicts");
  if (s.failedChecks?.length) blockers.push("Failed required checks");
  // Not failed, but GitHub still blocks the merge until it runs again (invariant 855).
  if (s.cancelledChecks?.length) blockers.push("Cancelled required checks");
  if (s.checksPending) blockers.push(checksState(s) === "not-started" ? "Required checks yet to start" : "Pending required checks");
  if (!github && inQueue(prQueueState(pr))) blockers.push(IN_QUEUE);
  if (github) { if (s.inMergeQueue) blockers.push(IN_QUEUE); const g = githubBlocker(s); if (g) blockers.push(g); }
  else if (!graphiteReady(s.graphiteMergeStatus)) blockers.push(graphiteBlocker(s.graphiteMergeStatus));
  return blockers;
}

/**
 * Why a merge confirm was refused after the fresh readiness check: the blockers that check found and the confirmed plan
 * didn't have (all of them if none is new), in the merge sheet's words, each PR's as "#n: …" like its row.
 */
export function readinessChanged(before: Pick<ActionPlan, "blockers" | "prs">, after: Pick<ActionPlan, "blockers" | "prs">): string {
  const had = (key: string) => new Set(before.prs.find(p => p.key === key)?.blockers ?? []);
  const named = (only: boolean) => [
    ...after.prs.flatMap(p => { const old = had(p.key); const list = p.blockers.filter(b => !only || !old.has(b)); return list.length ? [`${prRef(p.key)}: ${list.join(" · ")}`] : []; }),
    ...after.blockers.filter(b => !only || !before.blockers.includes(b)),
  ];
  const changes = named(true).length ? named(true) : named(false);
  return `Merge readiness changed${changes.length ? `: ${changes.map(c => c.replace(/\.$/, "")).join("; ")}` : ""}. Refresh the confirmation.`;
}

/** Reviewer requests on other PRs do not own this PR's action slot. */
export function prActionBlocks(action: Pick<Workspace["prActions"][number], "state" | "kind" | "prs">, keys: readonly string[]): boolean {
  return ["sending", "uncertain"].includes(action.state) &&
    (action.kind !== "request_reviewers" || action.prs.some(key => keys.includes(key)));
}
