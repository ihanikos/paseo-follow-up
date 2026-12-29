import type { ListPr as Pr } from "./list";
import { deployed } from "./follow-up";
import { recordedSettled } from "./finished";
import { refOf, fullRefOf } from "./forge";
import { inQueue, prQueue, prQueueState, queueWords, statusOnly } from "./merge-queue";
import { onlyOlderReplies, threadsToFix, waitingOnWords, waitsOnReviewer } from "./pr-ownership";

/**
 * What a PR's checks are doing, the one reading every surface uses (checks-say-what-they-are-doing): failed (a required
 * check failed), running (a check is in progress), not-started (a required check hasn't reported and nothing runs:
 * an upstream fork PR whose required checks never start), passed. `checksPending` stays the merge gate (a missing
 * required check still blocks a merge), but it is never read as "running": only `checksRunning` says that. A snapshot
 * from before `checksRunning` was stored reads `checksPending` as running until its next read. cancelled: a required
 * check's newest run was cancelled with nothing newer and nothing else runs (invariant 855); never failed, never waiting.
 */
export type ChecksState = "failed" | "running" | "not-started" | "cancelled" | "passed";
export function checksState(s: { failedChecks?: readonly string[]; cancelledChecks?: readonly string[]; checksPending?: boolean; checksRunning?: boolean }): ChecksState {
  if (s.failedChecks?.length) return "failed";
  if (s.checksRunning ?? s.checksPending) return "running";
  if (s.cancelledChecks?.length) return "cancelled";
  return s.checksPending ? "not-started" : "passed";
}
/** The not-started case in plain words, on the PR row, the chip and the PR sheet. */
export const CHECKS_NOT_STARTED = "Checks not started";

/**
 * A complete snapshot always shows its own status; a failed read after it (`pr.error`) adds at most a quiet "last
 * checked" hint (staleHint). "Status unavailable" means no complete read ever (a-github-limit-never-blanks-a-known-pr).
 */
export function prPresentation(pr: Pr): { label: string; tone: "merged" | "approved" | "warning" | "neutral" } {
  const s = pr.snapshot;
  // Without a complete read, the state the agent recorded (a host Follow-up can't read; prState, invariant 442).
  if (recordedSettled(pr)) return pr.recordedState === "MERGED" ? { label: "Merged", tone: "merged" } : { label: "Closed", tone: "neutral" };
  if (!s?.complete) return { label: "Status unavailable", tone: "neutral" };
  if (s.state === "MERGED") return { label: "Merged", tone: "merged" };
  if (s.state === "CLOSED") return { label: "Closed", tone: "neutral" };
  if (s.conflict) return { label: "Conflicts", tone: "warning" };
  // The developer answered every thread and the change request: it waits on the reviewer (invariant 383).
  const reviewer = !s.failedChecks?.length && !s.draft ? waitsOnReviewer(s) : null;
  if (reviewer !== null) return { label: waitingOnWords(reviewer), tone: "neutral" };
  // Its open threads were all answered before the change request that stands now: the request is what is left, not they.
  if (s.threads?.length && (threadsToFix(s).length || !onlyOlderReplies(s))) return { label: `${s.threads?.length} review thread${s.threads?.length === 1 ? "" : "s"}`, tone: "warning" };
  if (s.failedChecks?.length) return { label: "Checks failed", tone: "warning" };
  if (s.otherFailedChecks?.length) return { label: s.otherFailedChecks.length === 1 ? "Optional check failed" : "Optional checks failed", tone: "warning" };
  if (s.draft) return { label: "Draft", tone: "neutral" };
  if (s.reviewDecision === "CHANGES_REQUESTED") return { label: "Changes requested", tone: "warning" };
  const checks = checksState(s);
  if (checks === "running") return { label: "Checks running", tone: "neutral" };
  if (checks === "not-started") return { label: CHECKS_NOT_STARTED, tone: "neutral" };
  if (checks === "cancelled") return { label: s.cancelledChecks!.length === 1 ? "Check cancelled" : "Checks cancelled", tone: "warning" };
  return s.reviewDecision === "APPROVED" ? { label: "Approved", tone: "approved" } : { label: "In review", tone: "neutral" };
}

/** One reference on the agent line and the PR row; an unknown project repository stays qualified. */
export function prReference(pr: Pick<Pr, "repo" | "number">, workspaceRepo: string | null | undefined): string {
  return `${workspaceRepo?.toLowerCase() === pr.repo.toLowerCase() ? refOf(pr.repo, pr.number) : fullRefOf(pr.repo, pr.number)}`;
}

/**
 * An in-flight PR action's row on the Pull requests card: which PR (one title, or a stack's references), then the
 * status. Five review requests in flight are five rows a developer can tell apart (#312 critique).
 */
export function inFlightLine(action: { prs: readonly string[]; result: string }, prs: readonly (Pick<Pr, "key" | "repo" | "number"> & { snapshot: { title: string } | null })[], workspaceRepo: string | null | undefined): string {
  const named = action.prs.map(k => prs.find(p => p.key === k)).filter((p): p is NonNullable<typeof p> => !!p);
  if (!named.length) return action.result;
  const which = named.length === 1 ? [prReference(named[0], workspaceRepo), named[0].snapshot?.title].filter(Boolean).join(" ") : named.map(p => prReference(p, workspaceRepo)).join(", ");
  return `${which} · ${action.result}`;
}

export const MERGE_QUEUED_STATUSES = ["QUEUED_TO_MERGE", "WAITING_TO_MERGE", "REBASING", "HANDED_OFF_TO_EXTERNAL_MERGE_QUEUE"];
export const mergeQueued = (pr: Pr): boolean => inQueue(prQueueState(pr)) || (pr.snapshot?.prWorkflow === "github" ? !!pr.snapshot.inMergeQueue : MERGE_QUEUED_STATUSES.includes(pr.snapshot?.graphiteMergeStatus ?? ""));

export const PR_CHECKING_WORD = "Checking";

export function compactPrStatus(pr: Pr): ReturnType<typeof prPresentation> {
  const status = prPresentation(pr);
  if (status.label !== "Merged" || !pr.snapshot?.deployment) return { ...status, label: status.label.replace("Status unavailable", "Unknown").replace(/review thread/, "thread").replace("Checks running", PR_CHECKING_WORD) };
  return { label: deployed(pr) ? "Deployed" : "Merged", tone: "merged" };
}

/** The exact status the PR list row draws, including its queue override. */
export function prRowStatus(pr: Pr): ReturnType<typeof prPresentation> {
  const status = compactPrStatus(pr);
  // Its place in the repository's merge queue, or why the queue let it go (invariant 829); else Graphite's own word.
  const queue = prQueueState(pr);
  if (queue) { const w = queueWords(queue); return { label: w.text, tone: w.tone === "danger" ? "warning" : status.tone }; }
  // A queue Follow-up only shows (invariant 1243.2): on a PR with nothing else to say, what its check says.
  if (status.label === "Approved" && statusOnly(prQueue(pr.snapshot)) && pr.snapshot?.queueCheck) return { label: pr.snapshot.queueCheck.title, tone: status.tone };
  return mergeQueued(pr) ? { ...status, label: "Queued to merge" } : status;
}
