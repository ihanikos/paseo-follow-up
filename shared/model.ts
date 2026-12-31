import { archiveReviewSettingSchema } from "./archive-review";
import { realPrError } from "./pr-error";
import { finishedPr, finishedTask, recordedSettled } from "./finished";
import { sendItems } from "./send-words";
import { ownerLine } from "./owner-line";
import { GITHUB_OFF } from "./github-setup";
import { z } from "zod";
import { ALERT_ITEMS_MAX, ALERT_SOURCES_MAX, alertSchema } from "./alerts";
import { OUTSIDE_ASKS_MAX, outsideAnswerSchema, outsideRunSchema } from "./outside-run";
import { deliveryReceiptSchema } from "./queue";
import { OBSERVATION_FRESH_MS } from "./poll";
import { followUpObligations, deployState, recoveryBatch } from "./follow-up";
import { communicationSchema, replyRecorded } from "./communication";
import { taskTriggerSchema } from "./task-trigger";
import { queueCheckSchema, queueEntrySchema, queueEventSchema, repoQueueSchema } from "./merge-queue";
import { blockedOnDeveloper, deferredNow, isOpen as questionOpen, questionLinkSchema, questionSchema, commandRunning, runsNow, taskQuestion, waitsOnDeveloper, type Question } from "./questions";
/** The most conditions an Auto-send baseline keeps (invariant 203); past it, the rest count as new. */
export const AUTO_BASELINE_MAX = 2000;
/**
 * Invariant 203: how long after Auto-send turns on a PR's first complete read still joins the baseline. A fresh install
 * follows its workspaces before their PRs are found or registered; without this the baseline closed empty and every PR
 * found a minute later counted as new (harness, 2026-12-02: 6 backlog repairs went on their own, the rest queued).
 */
export const AUTO_BASELINE_SETTLE_MS = 30 * 60_000;
export { blockedOnDeveloper, waitsOnDeveloper };
import { artifactSchema, specSchema } from "./spec";
import { CARD_LIMITS } from "./cards";
import { storedMilestoneSchema } from "./now";
import type { ListPr, ListWorkspace } from "./list";
import { repoSchema, fullRefOf } from "./forge";
import { lazySchema } from "./lazy-schema";
import { SCALE } from "./scale";
import { TEXT_MAX } from "./ask-text";
import { finishGitSchema } from "./finish";
import { ASSISTANT_KEY } from "./assistant-key";
import { repliesSchema } from "./item-reply";

/** Why a main-agent turn ended canceled (shared/status.ts cancelCause). */
export const CANCEL_CAUSES = ["stop", "replaced", "compaction", "reload", "closed"] as const;
export const textSchema = lazySchema(() => z.string().trim().min(1).max(2000));
export const idSchema = lazySchema(() => z.string().min(1).max(200));
export const deploymentSchema = lazySchema(() => z.object({
  state: z.enum(["deployed", "pending", "partial", "unknown"]), environment: z.string(),
  commits: z.array(z.string()), evidence: z.string(), observedAt: z.string(),
  /**
   * The repository has no deploy check on this machine (host settings). The rest is the last observation, kept so it
   * comes back unchanged when the check is set up again; a deploy-triggered task waits, saying why (shared/task-trigger.ts).
   */
  notSetUp: z.boolean().optional(),
  /** Why the deploy check itself can't be read now ("no Cloud Run service for site"), with state "unknown". */
  failing: z.string().max(400).optional(),
}));
export const snapshotSchema = lazySchema(() => z.object({
  title: z.string(), url: z.string(), state: z.enum(["OPEN", "MERGED", "CLOSED"]),
  head: z.string(), base: z.string(), trunk: z.string(), draft: z.boolean(),
  headBranch: z.string().default(""), graphiteMergeStatus: z.string().nullable().default(null),
  /**
   * Whether the base branch is another open PR's head branch (the PR is stacked on it). Read by GitHub's full read for a
   * base other than the default branch; absent when not known. False means a long-lived branch such as `dev`, which a
   * stack may land on like the default branch (invariant 419, `landingBranch`).
   */
  baseIsPr: z.boolean().optional(),
  /** That open PR's number, in the same repository: a fork's PR can have a branch of the same name. */
  basePr: z.number().int().optional(),
  /**
   * The base is a merged PR's branch (its tip still that PR's merged head, no open PR owning it): that PR and where it
   * merged. Merge is refused and Retarget offered (invariant 1014, `mergedBase` in shared/pr-actions.ts). Absent: live.
   */
  baseMerged: z.object({ number: z.number().int(), into: z.string() }).optional(),
  conflict: z.boolean(), reviewDecision: z.string(),
  /** Stacked with no review decision of its own: somebody approved it and nobody asks for changes, as the last full read saw it. Absent when it had more reviews than one page and couldn't tell. */
  approvedByAnyone: z.boolean().optional(),
  /** Approvals counted as the pull request page does (server/pr-approvals.ts): `asked` by its base branch, for a stacked PR by the default branch, and a stacked PR's own `given`. Each absent when GitHub didn't tell. */
  approvals: z.object({ asked: z.number().int().optional(), given: z.number().int().optional() }).optional(),
  /** Whose approval stands, newest first, and the commit each approved: what a wait for an approval says (shared/tell-me.ts). Absent: none, or not read since this was added. */
  approvedBy: z.array(z.object({ by: z.string(), commit: z.string().optional() })).optional(),
  /**
   * What its stack's branch asks of a PR on another open PR's branch, which GitHub gives no decision (invariant 326,
   * `landedReview`): worked out over every PR known after each read. Absent when GitHub's own word stands. UNKNOWN: the
   * PR that lands the stack wasn't read, or has changes requested; never shown as ready, never a reason to refuse.
   */
  stackReview: z.enum(["APPROVED", "REVIEW_REQUIRED", "UNKNOWN"]).optional(),
  /**
   * The newest CHANGES_REQUESTED review (any author, a bot included): when it was submitted and the commit it reviewed.
   * A head past that commit, or an acknowledged repair carrying it, answers it until a newer one arrives (invariant 305,
   * `reviewAsks`). Absent on older snapshots and when GitHub didn't say.
   */
  changesRequested: z.object({ at: z.string(), commit: z.string().nullable(),
    /** Who asked for the changes (their login), when the forge said (invariant 383). */
    by: z.string().nullable().optional() }).nullable().optional(),
  /**
   * The signed-in developer opened this PR (invariant 381): GitHub's `viewerDidAuthor`, GitLab's author against the
   * signed-in user. Push rights are not ownership. Absent: not read yet (shared/pr-ownership.ts reads it as the
   * developer's, as every PR was before).
   */
  mine: z.boolean().optional(),
  reviewers: z.object({ author: z.string().nullable(), requested: z.array(z.string()), teams: z.array(z.string()), reviewed: z.array(z.string()), complete: z.boolean() }).optional(),
  mergeWhenReady: z.enum(["on", "off", "unknown"]).default("unknown"),
  threads: z.array(z.object({ id: z.string(), updatedAt: z.string(),
    /** Who started the thread (login), `own`: the developer did, `answered`: its newest comment is the developer's (invariant 382). */
    by: z.string().optional(), own: z.boolean().optional(), answered: z.boolean().optional(),
    /** When that newest comment was written (never when it was edited), where the forge says and it is the developer's (invariant 383). */
    answeredAt: z.string().optional(),
    /** An agent's answer to it waits for the developer, or they said not now (a-prepared-answer-is-no-repair). */ held: z.boolean().optional() })),
  failedChecks: z.array(z.string()), otherFailedChecks: z.array(z.string()).optional(), checksPending: z.boolean(),
  /**
   * Required checks whose newest run was cancelled, with no newer run of them (invariant 855): a timeout-minutes limit or
   * a hand-cancel; or the optional ones whose cancel kept a required check from reporting (invariant 1170). Never failed and never awaited: its own final state, which Rerun failed checks offers to run again.
   */
  cancelledChecks: z.array(z.string()).optional(),
  /** Required checks that never reported on the head, while nothing runs (invariant 1170): what `wait_for_checks` names. */
  missingChecks: z.array(z.string()).optional(),
  /** Any check still running, required or not (a non-required one can still fail). Drives polling cadence (shared/poll.ts). */
  checksRunning: z.boolean().optional(),
  /** The names of what runs (`checksRunning`), without `stackChecks`: what `wait_for_checks` says (invariant 876.5). */
  runningChecks: z.array(z.string()).optional(),
  /** Checks in progress that only wait for the open PR below to merge (Graphite's). They still count in `checksRunning`; only a wait ends without them (invariant 876.5). */
  stackChecks: z.array(z.string()).optional(),
  /**
   * The commit the check results were read for (`commits(last:1)`), when GitHub said. Only results for `head` count
   * (checks-belong-to-the-current-head): parsePr reads another commit's results as nothing reported yet.
   */
  checksHead: z.string().nullable().optional(),
  /**
   * Checks that count on the head (`checksHead`): every check run and status except a skipped or neutral one (a review
   * bot that skips). 0 right after a push, before CI has created its runs. Absent on older snapshots.
   */
  checksSeen: z.number().int().nonnegative().optional(),
  complete: z.boolean(), observedAt: z.string(),
  mergeCommit: z.string().nullable().optional(), deployment: deploymentSchema.nullable().optional(),
  mergedAt: z.string().nullable().optional(),
  /** When GitHub says the PR merged or closed (`pr-linked-asks-expire`). Only a GitHub read sets it, unlike `mergedAt`. */
  closedAt: z.string().nullable().optional(),
  /**
   * 1.4.0-beta.14: which workflow observed this PR. Absent (older snapshots) means Graphite, as before. "gitlab": a
   * GitLab merge request read by server/gitlab.ts (never Graphite, never GitHub's writes).
   */
  prWorkflow: z.enum(["graphite", "github", "gitlab"]).optional(),
  /** GitHub's own merge verdict (CLEAN, BLOCKED, BEHIND, DIRTY, UNSTABLE, HAS_HOOKS, DRAFT, UNKNOWN). */
  mergeStateStatus: z.string().optional(),
  inMergeQueue: z.boolean().optional(),
  /**
   * The merge queue the PR's repository uses and where the PR stands in it (invariant 829, shared/merge-queue.ts), read
   * with the PR (no extra request): the resolved queue (the developer's setting, GitHub's queue, or Graphite's label
   * found on GitHub), GitHub's queue entry, the PR's labels and its latest queue and label events.
   */
  queue: repoQueueSchema.optional(),
  queueEntry: queueEntrySchema.nullable().optional(),
  labels: z.array(z.string().max(100)).max(100).optional(),
  queueEvents: z.array(queueEventSchema).max(10).optional(),
  /** A label queue (invariant 1234): what its own check says on this PR (never one of the PR's checks). */
  queueCheck: queueCheckSchema.optional(),
  /** In a label queue through the label on a PR above it in the stack: that PR's number. */
  queueAbove: z.number().int().positive().optional(),
  /** What the queue says to do about this PR, read only while it has the queue's needs-a-person label (invariant 1235). */
  queueNext: z.string().max(300).optional(),
  /** When a read saw the head or base of a PR in a queue move: the queue is landing it, so nothing starts (`landing`). */
  queueMovedAt: z.string().optional(),
  /**
   * An open PR's changed files (paths, the first 100), asked on GitHub's full read only when none are stored or a
   * probe saw the head move (server/github.ts needsFiles; a push is what changes them). Coordination's lanes and hot
   * files read them (shared/coordination.ts). Absent when merged or closed, on GitLab, and before the first such read.
   */
  files: z.array(z.string().max(500)).max(100).optional(),
  /** What the repository allows, read with the PR (no extra request): merge methods, auto-merge and a merge queue. */
  repoMerge: z.object({ methods: z.array(z.enum(["squash", "merge", "rebase"])), preferred: z.enum(["squash", "merge", "rebase"]).nullable(), autoMerge: z.boolean(), mergeQueue: z.boolean() }).optional(),
  /** The developer's GitHub permission in the PR's repository is below WRITE (`viewerPermission`, read with the PR): only the
   * repository's maintainers can merge it. Absent: the developer can merge (or it wasn't read yet). shared/pr-workflow.ts whoMerges. */
  maintainersMerge: z.literal(true).optional(),
}));
export const prObjectSchema = lazySchema(() => z.object({
  key: idSchema, repo: repoSchema, number: z.number().int().positive(),
  stack: textSchema, parent: idSchema.nullable(), disposition: z.string().nullable(),
  snapshot: snapshotSchema.nullable(), error: z.string().nullable(),
  registeredAgentId: idSchema.optional(),
  /** The agent whose command opened it (server/pr-openers.ts), whoever registered it: its repairs go there. */
  openedBy: idSchema.optional(),
  discoveredFromSubmission: z.boolean().optional(),
  /** The agent merges this PR itself (register_pr agentMerges): Follow-up never asks the developer to review or merge it. */
  agentMerges: z.boolean().optional(),
  /** The state the agent recorded (register_pr `state`): read only while no complete read of the PR exists, as on a host
   * Follow-up can't read (`prState`, invariant 442). OPEN is an explicit "still open". */
  recordedState: z.enum(["OPEN", "MERGED", "CLOSED"]).optional(),
  /** Optional checks the developer added to repairs (Add to repairs, `add_repair`; invariant 222): while one fails, the PR's checks repair names it. */
  repairChecks: z.array(z.string().min(1).max(200)).max(50).optional(),
  /** Review threads whose prepared answer waits for the developer, or was turned down, by id: since when (server/pr-answers.ts). */
  answering: z.record(z.string(), z.string()).optional(),
  deploymentAnchor: z.object({ mergeCommit: z.string(), at: z.string() }).optional(),
  /** The first published version that contains it (server/pr-releases.ts), read only while a task waits for it; `none`: the repository publishes no releases. */
  release: z.object({ state: z.enum(["out", "waiting", "none"]), version: z.string().max(200).optional(), at: z.string().optional() }).optional(),
}));
/**
 * A merged PR with a complete snapshot is final: an error from a later failed read means nothing about it. 2.0.1-beta.0's
 * RATE_LIMIT failures left such errors in state.json, and merged-is-final never reads those PRs again, so the error is
 * dropped wherever the state is parsed (load included): existing installs heal without a Refresh.
 * Invariant a-github-limit-never-blanks-a-known-pr.
 */
export const prSchema = lazySchema(() => prObjectSchema.transform(pr => liftedState(pr.error && pr.snapshot?.complete && pr.snapshot.state === "MERGED" ? { ...pr, error: null } : pr)));
/**
 * Before register_pr took a `state`, an agent could only say a PR on an unreadable host was settled in its disposition
 * text ("merged into main", "closed: superseded"). Such a PR is lifted once, where the state is parsed, into the
 * recorded state when nothing was recorded and no complete read exists; new records use `state` (invariant 442).
 */
export const LEGACY_SETTLED = /^\s*(merged|closed)\b/i;
function liftedState<P extends { disposition: string | null; snapshot: { complete: boolean } | null; recordedState?: "OPEN" | "MERGED" | "CLOSED" }>(pr: P): P {
  if (pr.recordedState || pr.snapshot?.complete) return pr;
  const m = LEGACY_SETTLED.exec(pr.disposition ?? "");
  return m ? { ...pr, recordedState: m[1]!.toUpperCase() as "MERGED" | "CLOSED" } : pr;
}
/** A PR's status is known when its last read was complete. A later failed read (`error`) never blanks it; it only makes it older. */
export const statusKnown = <P extends { snapshot: { complete: boolean } | null }>(pr: P): pr is P & { snapshot: NonNullable<P["snapshot"]> } => !!pr.snapshot?.complete;
/** The most agents one task keeps linked (a-hand-off-carries-its-task); the oldest drop first. */
export const TASK_LINKS_MAX = 20;
/** The most agent writes one task keeps in its audit (a-task-s-agent-updates-its-task); the oldest drop first. */
export const TASK_AUDIT_MAX = 20;
export const obligationSchema = lazySchema(() => z.object({
  id: idSchema, title: textSchema,
  status: z.enum(["pending", "waiting", "working", "blocked", "done", "waived"]),
  afterPrs: z.array(idSchema), evidence: z.string().max(4000),
  /** While blocked: the question the developer must answer. Without one, a blocked task waits on nothing of theirs. */
  ask: z.string().max(1000).optional(),
  /**
   * While blocked on the developer: the question that already asks this decision (one-decision-one-card), so the task
   * makes no card of its own. Set by syncTaskQuestions, kept while the ask is unchanged (an answered one still covers it:
   * the agent has the answer), dropped when the ask changes or the task leaves blocked.
   */
  coveredBy: z.string().regex(/^Q\d+$/).optional(),
  /**
   * While blocked on the developer: what the ask wants, a decision or an action they take and report back
   * (one-ask-one-item). Set by update_obligation `need`; without it Follow-up reads the ask (shared/questions.ts taskNeed).
   */
  need: z.enum(["decision", "action"]).optional(),
  /** With need=action: the one line the developer runs (`ask-to-run-shows-the-command`); its card shows Copy and Open in terminal. */
  command: z.string().max(2000).optional(),
  /** While blocked on the developer: what the ask is about (a shown card, a page, a file), drawn on its card (an-ask-carries-what-it-points-at). */
  links: z.array(questionLinkSchema).max(10).optional(),
  /** While blocked on the developer: what they send or paste, whole, on its card with Copy (an-ask-carries-its-text). */
  text: z.string().max(TEXT_MAX).optional(),
  /** What earlier evidence linked under the same ask, while the ask names it or says links are below; the card reads it after `links` (an-ask-shows-its-links). */
  pastLinks: z.array(questionLinkSchema).max(10).optional(),
  /** Background the task carries for whoever works it: Make a task from Your questions puts the question and its answer here. */
  note: z.string().max(2000).optional(),
  /**
   * A plugin report delivered to this workspace (Settings -> General -> Help, invariants 470 and 471): the same
   * bug's fingerprint (kind and title), the local file holding every occurrence's full record, and how many came in.
   */
  report: z.object({ fingerprint: z.string().max(64), file: z.string().max(4096), occurrences: z.number().int().positive(), lastAt: z.string() }).optional(),
  enable_follow_up: z.boolean().default(false), revision: z.number().int().nonnegative(),
  dependencyStage: z.enum(["merged", "deployed"]).optional(), category: z.enum(["follow_up", "pr_lifecycle"]).optional(),
  /**
   * It waits for the release, which comes after `dependencyStage` "deployed" (read both with `taskStage`). A field of its own:
   * an older version drops one it doesn't know, but refuses the whole state, bundle or list over an unknown stage.
   */
  untilReleased: z.boolean().optional(),
  previousTitles: z.array(z.string()).optional(),
  communication: communicationSchema.optional(),
  trigger: taskTriggerSchema.nullable().optional(),
  /**
   * Who is working on it: the agent that last set status=working through update_obligation, or the agent it named
   * (workingAgentId, e.g. an orchestrator's subagent). The task's line reads that agent's live state (shared/task-status.ts).
   */
  workingAgentId: idSchema.optional(),
  /**
   * The files the task edits, as paths or globs (update_obligation `touches`; docs/coordination.md section 2). With its
   * open PRs' changed files, it sets the task's lane and the workspace's hot files (shared/coordination.ts lanesOf).
   */
  touches: z.array(z.string().max(300)).max(50).optional(),
  /** The agent whose update_obligation made it (a-new-task-is-checked-once): its exact-title repeat updates this task. */
  createdBy: idSchema.optional(),
  /**
   * due-by-fact: when a task with no PRs comes due (default 3 days after its last update), or, set by the agent, the
   * earliest a PR-made due fact nudges it again. ISO time.
   */
  recheckAt: z.string().optional(),
  /**
   * While blocked on the developer: when it became blocked with its current ask (ISO). Its card takes this as its asked
   * time, so a card made later (a-task-ask-is-always-answerable: at load, for a resting workspace) keeps the ask's age.
   * Tasks saved before 2.7.0 have none; their card is asked at the time it is made.
   */
  blockedAt: z.string().optional(),
  /**
   * When an agent's update_obligation last wrote it (ISO), whatever changed (coordination: a handed-off task unchanged
   * for COORDINATION.handoffQuietMinutes while its agent isn't running is a quiet hand-off). Absent before 2.9.
   */
  updatedAt: z.string().optional(),
  /** When it was done or waived (ISO). Finished tasks are pruned 30 days later (shared/task-due.ts pruneFinished). */
  finishedAt: z.string().optional(),
  /**
   * Waived through Not needed (follow.waive-task): who marked it, `actorBy` form ("developer" for a click,
   * "agent:<id>" for a confirmed waive_task); absent for a main agent's own update_obligation waive. Dropped when the
   * task reopens. Its reason is the evidence.
   */
  waivedBy: z.string().max(200).optional(),
  /** Moved with its workspace to another host (`follow.workspace-moved`): finished here, live there (shared/workspace-transfer.ts). */
  movedTo: z.object({ host: z.string().trim().min(1).max(120), at: z.string() }).optional(),
  /**
   * The turn-end nudges about this task's current due fact (`key`), as the agent hook recorded them: how many, the last
   * one, and the task's revision then. Two with no change since make the task stale (shared/task-due.ts).
   */
  nudged: z.object({ key: z.string(), count: z.number().int().nonnegative(), at: z.string(), revision: z.number().int().nonnegative() }).optional(),
  /**
   * a-hand-off-carries-its-task (shared/task-links.ts): the agents whose first prompt named this task's id, oldest first,
   * at most TASK_LINKS_MAX. Each may call register_pr and update_obligation for this task; workspace_status lists them.
   */
  linked: z.array(z.object({ agentId: idSchema, title: z.string().max(200).nullable(), at: z.string() })).max(TASK_LINKS_MAX).optional(),
  /**
   * a-task-s-agent-updates-its-task (shared/task-links.ts): every update_obligation write made by a non-root agent
   * through its link (`linked`) or as the task's working agent or one of its descendants (`owner`): who called, the
   * status it set and when, oldest first, at most TASK_AUDIT_MAX.
   */
  audit: z.array(z.object({ agentId: idSchema, via: z.enum(["linked", "owner"]), status: z.string().max(20), at: z.string() })).max(TASK_AUDIT_MAX).optional(),
  /**
   * working-means-something-is-moving (shared/task-movers.ts): an outside wait the agent named, an upstream issue or PR
   * link (update_obligation `waitsFor`). While set it counts as what moves the task; the row reads "Waits for owner/repo#12".
   */
  waitsFor: z.object({ url: z.string().url().max(500), at: z.string() }).optional(),
  /**
   * landed-work-closes-itself (shared/landed-closes.ts): Follow-up closed it because its PRs landed. `landedAt` is when
   * the last one landed (merged, or released for a repository with a release source), `notice` the words its owner and
   * linked agents hear once. Dropped when the task reopens (a new PR, an open question, reopen_task).
   */
  closedBy: z.object({ at: z.string(), landedAt: z.string(), notice: z.string().max(600) }).optional(),
  /**
   * one-row-for-old-tasks (shared/still-needed.ts): the last Keep on the Still needed? row, the developer's or an agent's
   * (`actorBy` form). It counts as a change, so the task is quiet again only after another period.
   */
  kept: z.object({ at: z.string(), by: z.string().max(200) }).optional(),
  /**
   * the-task-is-the-report (shared/task-updates.ts): the last update by anyone but the main agent, until the main agent
   * hears it: when, by whom (null: Follow-up closed it), and since when an unheard update leaves something to do.
   */
  unheard: z.object({ at: z.string(), by: idSchema.nullable(), wakeAt: z.string().optional() }).optional(),
  /** PRs this task's agents opened, from before a PR kept its own opener (Pr.openedBy). Only read. */
  opened: z.array(z.string()).optional(),
  /** every-developer-turn-has-a-disposition: the developer turns (4 hex characters) this task records, oldest first, at most 10. */
  turns: z.array(z.string().max(8)).max(10).optional(),
}));
// blockedOnDeveloper and waitsOnDeveloper live in shared/questions.ts (task-due reads them too; no import cycle).
export const taskSchema = lazySchema(() => z.object({
  key: idSchema, kind: z.enum(["conflict", "review", "checks", "restack", "obligation", "inventory", "completion"]),
  target: idSchema, title: z.string(), fingerprint: z.string(),
  /**
   * What the condition is made of, when it has parts that change on their own: a review's open threads as
   * `id@updatedAt`. A later message about the same task says only what moved since the last one (taskUpdate in
   * shared/send-decision.ts). Absent on older records and on tasks without parts.
   */
  parts: z.array(z.string().max(300)).optional(),
}));
export const batchSchema = lazySchema(() => z.object({
  id: idSchema, tasks: z.array(taskSchema),
  enable_manual_recovery: z.boolean().optional(),
  state: z.enum(["pending", "sending", "sent", "completed", "blocked", "cancelled", "uncertain"]),
  createdAt: z.string(), sentAt: z.string().nullable(), settledAt: z.string().nullable(),
  messageId: idSchema, attempts: z.number().int().nonnegative(), result: z.string(),
  recipientAgentId: idSchema.nullable().default(null), contextPath: z.string().nullable().default(null),
  activityAt: z.string().nullable().default(null),
  acknowledgmentError: z.object({ agentId: idSchema, at: z.string(), error: z.string() }).nullable().default(null),
  recoveryHandoffs: z.array(z.object({ fromAgentId: idSchema, toAgentId: idSchema, at: z.string() })).default([]),
  /** Paseo 0.17.2+: what Paseo did with the send (held until the agent's turn ends, or the turn stopped). Absent before. */
  receipt: deliveryReceiptSchema.nullable().optional(),
  /** The last automatic send Follow-up refused for this queued batch (shared/send-decision.ts). Cleared on a send or a task change. */
  refusal: z.object({ reason: z.string(), at: z.string() }).nullable().optional(),
  /**
   * Auto-send put it on its way, so its turn counts against the limit (invariant 133, autoTurnRunning). Never set by the
   * developer's Send, a ride-along or a recovery; cleared when the developer sends it or the queue hands it back.
   */
  automatic: z.boolean().optional(),
  /** The agent's turn ended without acknowledge_batch; Follow-up settled it from GitHub instead (settleUnacknowledged). */
  unacknowledged: z.boolean().optional(),
  /** Explicit evidence for a Done check, including acknowledgments saved before the delivery receipt. */
  doneCheckOutcome: z.enum(["acknowledged", "declared"]).optional(),
  /**
   * The agent acknowledged it blocked with nothing left for an agent: only a person can move what is still open (a
   * reviewer re-reviews or dismisses a stale review, access is granted). Settled completed, and its still-open
   * conditions wait as the developer's held "person" tasks (invariant a-human-only-outcome-is-a-human-item).
   */
  humanOnly: z.boolean().optional(),
  /**
   * The part of this batch only a person can move, in the agent's words ("thread 2 needs the reviewer's call"), with
   * any outcome. A person item in Needs you until a later answer for the same task drops it, and the next message
   * tells the agent to leave that part (a-person-part-is-a-person-item).
   */
  waitingOn: z.string().max(500).optional(),
  /**
   * Keys of this batch's tasks whose condition went away after the answer named `waitingOn` (the conflict resolved, the
   * PR merged): the part no longer waits on a person for them, even if the condition comes back as new work
   * (a-person-part-leaves-with-its-task, settleGoneParts in shared/send-decision.ts).
   */
  partGone: z.array(z.string().max(500)).optional(),
  /**
   * Tasks whose wait on a person is over (a PR the answer named merged or closed, or failed checks got their one look
   * again), so they go out once more (a-person-wait-ends-with-its-pr, shared/person-wait.ts). `why` is the message's words.
   */
  holdEnded: z.array(z.object({ key: z.string().max(500), at: z.string(), why: z.string().max(500) })).optional(),
  /**
   * The agent acknowledged it in_progress: it (or its own subagent) is already working on it. Settled completed, not a
   * failure; its unchanged conditions are not sent again until that work ends or the condition changes
   * (inProgressHolds, shared/send-decision.ts; invariant a-changed-review-updates-never-cancels).
   */
  inProgress: z.boolean().optional(),
  /** After the in-progress answer, background work ran (noteWorkSeen) or the agent's wait for the PR's checks ended (waitEnded): once the workspace is quiet, the answer holds nothing. */
  workSeen: z.boolean().optional(),
  /**
   * A sent batch whose conditions moved on after it went out: `changed` (the same task, new content on GitHub, which the
   * next message carries), `gone` (nothing it asked for still applies), `retried` (the developer sent it again) or
   * `duplicate` (the same conditions went out again while this one stood). A batch the agent answered keeps its state and
   * result; this only takes it out of Needs you and the queue (holdsQueue, stuckRepair). Never a failure on screen.
   */
  movedOn: z.object({ at: z.string(), why: z.enum(["changed", "gone", "retried", "duplicate"]), reason: z.string() }).optional(),
}));
/**
 * a-repair-goes-to-the-prs-agent (shared/owner-repairs.ts): repairs the PR's own agent has instead of the main agent.
 * queued (waits for that agent's turn to end), sending (on the queue), sent, then done (GitHub shows them fixed) or
 * returned (nothing moved for an hour, or it can't be sent: its lead's next, else the main agent's).
 */
export const ownerRepairSchema = lazySchema(() => z.object({
  id: idSchema, agentId: idSchema, title: z.string().nullable(), tasks: z.array(taskSchema),
  state: z.enum(["queued", "sending", "sent", "done", "returned"]),
  createdAt: z.string(), sentAt: z.string().nullable(), activityAt: z.string().nullable(), settledAt: z.string().nullable(),
  /** The PR's opener, when `agentId` stands in for it (it is archived or gone). */
  opener: idSchema.optional(),
  /** Its turn ended and GitHub still shows one of them: it keeps them, but holds none of Auto-send's turns any more. */
  triedAt: z.string().optional(),
  /** Since when only a job its agent left running moves, its own turn over. */
  jobSince: z.string().optional(),
  /** What the PRs looked like (`print`), and when that last changed: a push or any other change is movement. */
  print: z.string().optional(), changedAt: z.string().optional(),
  /** Planned by a version that kept neither the opener nor `print`: its message goes as it was planned. */
  earlier: z.boolean().optional(),
  /** While it is on its way: its message's words, by which the chat of an agent that isn't loaded shows whether it arrived. */
  text: z.string().optional(),
  /** Returned: the agent above it, which hears next. */
  lead: idSchema.optional(),
  /** `agentId` hears because this agent had it since then and it is still open. */
  from: z.object({ agentId: idSchema, title: z.string().nullable(), since: z.string() }).optional(),
}));
export type OwnerRepair = z.infer<typeof ownerRepairSchema>;
/**
 * One exclude_stack record (the audit). `name` is the stack's slug as the agent gave it; `prsOnly`: only these PRs of
 * it were taken out (exclude_stack `prs`), so the stack itself stays registrable. Records from before 2.10 named a
 * PR-only exclusion after its PR keys and have no `prsOnly`; a key list never equals a slug, so they read the same.
 */
export const excludedStackSchema = lazySchema(() => z.object({ name: textSchema, reason: textSchema, excludedAt: z.string(), prsOnly: z.boolean().optional(), prs: z.array(prSchema), obligations: z.array(obligationSchema) }));
export type ExcludedStack = z.infer<typeof excludedStackSchema>;
export const workspaceSchema = lazySchema(() => z.object({
  id: idSchema, title: textSchema, goal: textSchema, mainAgentId: idSchema,
  /** Workspace project repository from discovery, independent of its PRs (shared/now.ts). */
  repo: repoSchema.nullable().optional(),
  contributorAgentIds: z.array(idSchema).optional(),
  /** When discovery first saw the recorded main agent closed, cleared once it reads live again (see successorMainAgent). */
  mainClosedSince: z.string().optional(),
  /** A main agent closed for MAIN_CLOSED_HANDOVER_MS handed the workspace to `mainAgentId`; until that agent does main-agent work, a live `from` takes it back. */
  handover: z.object({ from: idSchema, at: z.string(), worked: z.boolean() }).optional(),
  /** Every change of main agent, newest last, at most 20 (1.4.0-beta.22). by: developer, auto, or agent:<id>. */
  mainHistory: z.array(z.object({ from: idSchema, to: idSchema, by: z.string(), reason: z.string().nullable(), at: z.string() })).optional(),
  /** When the main agent last made a main-agent call (sync, tasks, questions, needs_you, Done), hourly at most. */
  mainWorkAt: z.string().optional(),
  /** The main agent's own use other than the developer's message (server/agent-load.ts markInUse), hourly at most. */
  mainUseAt: z.string().optional(),
  enable_tracking: z.boolean().default(false), enable_auto_sends: z.boolean().default(false), hold: z.string().nullable(), archived: z.boolean(),
  /**
   * Later on a workspace-only Needs-you row (no inbox flag to snooze): `until` an ISO time or "next-event", over the
   * needs it was set on (`keys`, needKey). A new need or the time ends it (workspaceSnoozed). Null: not snoozed.
   */
  snooze: z.object({ until: z.string(), at: z.string(), keys: z.array(z.string()) }).nullable().optional(),
  /**
   * Marked important by the developer (the row menu's Mark important, or an agent's confirmed `mark_important`): its
   * Needs-you rows lead Needs you on every surface, after blocking asks (invariant 319, `important-leads-needs-you`).
   * `at` is when it was marked, `by` who (developer, or agent:<id>). Null or absent: not important.
   */
  important: z.object({ at: z.string(), by: z.string().max(200) }).nullable().optional(),
  /**
   * Needs-you items the developer dismissed (dismissing-anything-in-needs-you-sends-the-agent-nothing): the item's key
   * and its print (shared/attention.ts dismissPrint), what it said, when and by whom. An item stays hidden while its
   * print matches; a change (a new head, a new failure, a new batch) is a new print, so it comes back. Nothing here is
   * ever sent to an agent. A question's dismissal lives on the question (closed.dismissed), not here.
   */
  dismissed: z.array(z.object({ key: z.string().max(400), print: z.string().max(2000), title: z.string().max(400), at: z.string(), by: z.string() })).max(100).optional(),
  prs: z.array(prSchema), obligations: z.array(obligationSchema), batches: z.array(batchSchema),
  excludedStacks: z.array(excludedStackSchema).default([]),
  prActions: z.array(z.object({ id: idSchema, kind: z.enum(["merge", "enable_mwr", "disable_mwr", "request_reviewers"]), reviewers: z.array(z.string()).optional(), prs: z.array(idSchema), heads: z.record(z.string(), z.string()), createdAt: z.string(), state: z.enum(["sending", "submitted", "failed", "uncertain"]), result: z.string(), /** A submitted merge: how far it got (mergeStageSchema). */ merge: z.enum(["merged", "queued", "requested"]).optional() })).default([]),
  completion: z.object({ summary: textSchema, declaredAt: z.string(),
    /** PRs whose deploy Follow-up could not confirm when Done was accepted ("Deploy not confirmed by Follow-up"). */
    unconfirmed: z.array(z.string()).optional() }).nullable(),
  /** The main agent declared Done while only Follow-up's own waits remained (a rollout, a refresh); recorded as Done once they clear. */
  declaration: z.object({ summary: textSchema, at: z.string() }).nullable().optional(),
  /** The completed check for the current completion condition, kept on the row even when its history is paged. */
  doneCheckResult: z.object({ batchId: idSchema, reason: z.string().max(500) }).nullable().optional(),
  /** Why the worker holds queued repairs although nothing in this record blocks them (unloaded/long-idle agent, setup). */
  sendWait: z.enum(["stale", "limit", "setup", "unloaded", "paced"]).nullable().optional(),
  /**
   * Invariant 203: what was already wrong when Auto-send turned on for this workspace (an install, or the switch turned
   * on). `keys` are the repair conditions ("<key>:<fingerprint>") the first complete PR read after `at` found; null
   * until that read. Those wait for the developer's Send; Auto-send acts only on conditions that appear later.
   * Removed when Auto-send turns off, so turning it on again takes a new baseline.
   */
  autoSendsBaseline: z.object({ at: z.string(), keys: z.array(z.string().max(400)).max(AUTO_BASELINE_MAX).nullable(), prs: z.array(z.string().max(400)).max(AUTO_BASELINE_MAX).optional() }).optional(),
  updatedAt: z.string(), managedDoneLabel: z.boolean(),
  runtimeReason: z.string().nullable(), runtimeBusy: z.boolean(), backgroundBusy: z.boolean().default(false),
  /**
   * What the main agent itself is doing that holds a repair (Q96 = A, invariant a-repair-goes-to-a-free-main-agent): its
   * own turn, its own background job while Wait for background jobs is on, a permission prompt or question, a Session
   * Guard pause or a compaction. Set with runtimeBusy, by the same read
   * (server/daemon.ts observe). runtimeBusy and backgroundBusy stay the whole workspace (Done, "all work finished");
   * other agents and subagents never land here. Absent (a record no refresh has read yet): unknown, so the send
   * decision treats the workspace's busy as the main agent's (Unknown is not off).
   */
  mainBusy: z.enum(["turn", "jobs", "permission", "guard", "compacting"]).nullable().optional(),
  /** Live state of the agents this workspace's working tasks name, refreshed with runtimeBusy from Paseo's agent list
   * (metadata only). Every surface that says a task's agent is working reads this, never the stored status alone. */
  taskAgents: z.record(z.string(), z.object({ title: z.string().nullable(), state: z.enum(["working", "idle", "closed", "archived"]),
    /** working-means-something-is-moving (shared/task-movers.ts): Paseo's parent, the last activity, a Session Guard
     * pause, and a background job that ended unheard (the agent then reads idle). Absent while What moves a task is off. */
    parentAgentId: idSchema.nullable().optional(), since: z.string().nullable().optional(), paused: z.literal(true).optional(), jobEnded: z.literal(true).optional() })).optional(),
  /** What moves a task (`enable_task_movers`) as the last pass read it; absent: on (unknown is not off). */
  taskMovers: z.boolean().optional(),
  /** Parked work names its wake (`enable_parked_wakes`, shared/parked.ts) as the last pass read it; absent: on. */
  parkedWakes: z.boolean().optional(),
  /** pr-events-go-to-the-pr-owner (shared/coordination.ts prRoutes): open PRs a coordinator owns in its own workspace, by
   * PR key, written by the engine's pass. Their repairs and check results go there; this workspace sends none. */
  prRoutes: z.record(z.string(), z.object({ agentId: idSchema, workspaceId: idSchema, title: z.string().nullable() })).optional(),
  /** Repairs a PR's own agent has (shared/owner-repairs.ts). Absent: none, ever or lately. */
  ownerRepairs: z.array(ownerRepairSchema).optional(),
  interruption: z.object({ turnId: z.string().nullable(), at: z.string(), kind: z.enum(["canceled", "failed"]), /** Why a canceled turn stopped (shared/status.ts cancelCause); only "stop" holds. */ cause: z.enum(CANCEL_CAUSES).optional(), guardPauseId: z.string().optional(), /** The agent whose turn stopped (since 1.4.0-beta.16). */ agentId: idSchema.optional(), /** Invariant 494: its provider's usage limit stopped it; the hold waits with the quota row, never a Needs-you item. */ quota: z.boolean().optional(), /** Its conversation is full: the card or the compaction says so, never the hold as well. */ full: z.boolean().optional() }).optional(),
  // Added with questions; older saved states parse with none.
  questions: z.array(questionSchema).default([]),
  /**
   * Another plugin's run in this workspace (shared/outside-run.ts), reduced by its reader on the tick: the latest run
   * only, never the plugin's log. Absent or null: none, or "Show Progress runs" is off.
   */
  outsideRun: outsideRunSchema.nullable().optional(),
  /**
   * What other plugins need the developer for in this workspace (shared/alerts.ts, `follow.attention-set`), kept by the
   * worker's Alerts (server/alerts.ts): each source's live set, expired ones read as gone (`liveAlerts`).
   */
  alerts: z.array(alertSchema).max(ALERT_SOURCES_MAX * ALERT_ITEMS_MAX).optional(),
  /** The developer's Replies about this workspace's Needs-you rows, cards and old tasks (shared/item-reply.ts), by item. */
  replies: repliesSchema.optional(),
  /** The developer's answers to the run's asks sent from Follow-up, until the owner's file stops showing the ask open. */
  outsideAnswers: z.array(outsideAnswerSchema).max(OUTSIDE_ASKS_MAX).optional(),
  // Added with spec links; older saved states parse with none.
  spec: specSchema.nullable().default(null),
  artifacts: z.array(artifactSchema).default([]),
  /**
   * What the workspace's agents show the developer (show_card, shared/cards.ts), as the view lists it: id, title, when,
   * who and Keep. The cards themselves live in cards.json (follow.cards); this copy moves the workspace's updatedAt, so
   * the view knows to read them again, places them before the read answers and points the header and questions at them.
   */
  shownCards: z.array(z.object({ id: z.string(), title: z.string(), updatedAt: z.string(), by: z.string(), keep: z.boolean().default(false) })).max(CARD_LIMITS.cards).optional(),
  inventory: z.object({
    revision: z.number().int().positive(), syncedRevision: z.number().int().nonnegative(),
    candidates: z.array(idSchema), historyComplete: z.boolean(), historyError: z.string().nullable(),
    scannedMessageAt: z.string().nullable(),
  }).nullable().default(null),
  /** 1.3.0-beta.3: outside the active scope (no loaded agent, no recent message, no open PR). Absent means active. */
  dormant: z.boolean().optional(),
  /** The main agent's provider conversation no longer exists; Follow-up stops sending to it. */
  goneAgent: z.object({ agentId: idSchema, at: z.string(), reason: z.string() }).nullable().optional(),
  /**
   * Messages to this workspace's agents with no card of their own (Overseer forwards, reports handed to an agent) that
   * didn't go out: Failed, or Queued past MESSAGE_STUCK_MS. The message queue writes it (server/message-queue.ts) and
   * clears an entry once its item is sent or cancelled; Needs you shows each with Retry and Cancel.
   */
  undelivered: z.array(z.object({ id: z.string().max(400), agentId: idSchema, agentTitle: z.string().nullable(), state: z.enum(["queued", "failed"]), reason: z.string().nullable(), since: z.string(),
    /** Only a message stopped before it ran (STOPPED_REASON): its words, so the row shows what Resend sends. */
    text: z.string().max(1_000).optional() })).max(20).optional(),
  /**
   * Follow-up is holding back its GitHub reads for this workspace's PRs until `until` (GitHub's reset): the account's
   * GraphQL budget is under the reserve Follow-up leaves for agents (shared/poll.ts). Null or absent: reads run.
   */
  githubWait: z.object({ until: z.string() }).nullable().optional(),
  /**
   * GitHub is off on the host (works-without-github): the CLI is missing or signed out, so this workspace's PRs aren't
   * read. Set only on a workspace with PRs. Null or absent: GitHub is on.
   */
  githubOff: z.enum(GITHUB_OFF).nullable().optional(),
  /** The main agent's title from Paseo, for "Next message to <title>". Absent: "the main agent". */
  mainAgentTitle: z.string().nullable().optional(),
  /** Open tasks kept out of the next message (reconcile): capped (sent NO_PROGRESS_CAP times unchanged), manual (Auto off for that task) or person (the agent said only a person can move it: Batch.humanOnly). */
  heldTasks: z.array(z.object({ task: taskSchema, held: z.enum(["capped", "manual", "person"]) })).optional(),
  /** Task keys the developer keeps for themselves: never auto-sent (shared/send-decision.ts). */
  manualTasks: z.array(z.string()).optional(),
  /** Per condition ("<key>:<fingerprint>"), the unacknowledged sends counted when the developer pressed Retry. */
  taskRetries: z.record(z.string(), z.number().int().nonnegative()).optional(),
  /** The exact text of the next message (the pending batch's prompt without its id line), for Preview and workspace_status. */
  nextMessage: z.string().nullable().optional(),
  /**
   * What each agent said it is working on toward the goal (sync_workspace `milestone`), by agent id. Read by `nowOf`
   * (shared/now.ts) for the line on every surface. Cleared at Done and when the agent leaves the workspace.
   */
  milestones: z.record(z.string(), storedMilestoneSchema).optional(),
  /**
   * The worker's last git read of this workspace's checkout for `finished` (shared/finish.ts, server/finish-git.ts):
   * written only when the result changes. Absent: not read yet, so not finished (`finished-fails-closed`).
   */
  finishGit: finishGitSchema.nullable().optional(),
}));
export const stateSchema = lazySchema(() => z.object({
  version: z.literal(1), workspaces: z.array(workspaceSchema),
  /**
   * The Assistant's own asks (invariant 1153): its needs_you decisions and actions as questions, under the reserved
   * `assistant` key. Kept beside `workspaces`, never in it, so no list, count or repair ever sees it as a workspace.
   */
  assistant: workspaceSchema.optional(),
  /** Per-project opt-outs (false) and, with Follow every workspace off, opt-ins (true). */
  projectDefaults: z.record(z.string(), z.boolean()).optional(),
  /** 1.3.0-beta.2: tracking is invisible. Absent means on. */
  enable_follow_every: z.boolean().optional(),
  /** Auto-send for a newly followed workspace. Absent means on. */
  enable_auto_sends_default: z.boolean().optional(),
  /** Workspaces the developer opted out of following, the rare exception. */
  workspaceOptOuts: z.array(idSchema).optional(),
  /** One-time migrations already applied, so they never run twice. */
  migrations: z.array(z.string()).optional(),
  /**
   * Days without a user message to the main agent before a followed workspace goes dormant and its repairs wait for the
   * developer's Send (Q177; Settings -> Agents -> What Follow-up does by itself). Absent means 3.
   */
  activeWindowDays: z.number().int().min(1).max(60).optional(),
  /** Invariant 133: the most Auto-send turns running at once, machine-wide (Settings -> Agents -> What Follow-up does by itself). Absent means 2. */
  maxAutoSends: z.number().int().min(1).max(10).optional(),
  /** The weekly archive review's day and hour (Settings -> Agents). Absent means Off; only the developer's choice writes it. */
  archive_review: archiveReviewSettingSchema.optional(),
  /** Workspaces whose auto-send the active-scope migration turned off; it turns back on when they become active. */
  autoSendsParked: z.array(idSchema).optional(),
  /**
   * Settings -> General -> Help: the workspace on this host Follow-up's reports go to instead of GitHub issues
   * (invariant 470). Absent: GitHub. A workspace no longer followed, or archived, reads as GitHub.
   */
  reportWorkspaceId: idSchema.optional(),
}));
export type Snapshot = z.infer<typeof snapshotSchema>;
export type Deployment = z.infer<typeof deploymentSchema>;
export type Pr = z.infer<typeof prSchema>;
export type Obligation = z.infer<typeof obligationSchema>;
export type Task = z.infer<typeof taskSchema>;
export type Batch = z.infer<typeof batchSchema>;
export type Workspace = z.infer<typeof workspaceSchema>;
export type State = z.infer<typeof stateSchema>;
/** The reserved key the Assistant's asks are kept under (its cards use the same one, shared/cards.ts ASSISTANT_CARDS). */
export { ASSISTANT_KEY };
/** The Assistant's record, made on its first ask: only its questions are ever filled in. */
export const assistantRecord = (agentId: string, now: number): Workspace => workspaceSchema.parse({
  id: ASSISTANT_KEY, title: "Assistant", goal: "Asks you", mainAgentId: agentId, enable_tracking: true, enable_auto_sends: false, hold: null, archived: false,
  prs: [], obligations: [], batches: [], prActions: [], excludedStacks: [], questions: [], spec: null, artifacts: [], completion: null,
  updatedAt: new Date(now).toISOString(), managedDoneLabel: false, runtimeReason: null, runtimeBusy: false, backgroundBusy: false, inventory: null,
}) as Workspace;
/** The Assistant's open asks, oldest first: open and not put off for later (shared/questions.ts deferredNow). */
export const assistantAsks = (state: Pick<State, "assistant">, now: number): Question[] => (state.assistant?.questions ?? []).filter(q => questionOpen(q) && !deferredNow(q, now)).slice(0, SCALE.perWorkspace);
/** Every record that holds questions: the followed workspaces, then the Assistant's own (invariant 1153). */
export const questionHolders = (state: Pick<State, "workspaces" | "assistant">): Workspace[] => state.assistant ? [...state.workspaces, state.assistant] : state.workspaces;
/** A workspace by id, the Assistant's record included (`assistant`). */
export const holderOf = (state: Pick<State, "workspaces" | "assistant">, id: string): Workspace | undefined => id === ASSISTANT_KEY ? state.assistant : state.workspaces.find(w => w.id === id);

/**
 * A PR nothing waits on any more: merged or closed (`closed-prs-are-settled`). A disposition on a closed PR is optional
 * context the agent may give; nothing waits for it. The same fact as history's `finishedPr`, one definition.
 */
export function settled(pr: Pick<ListPr, "snapshot" | "recordedState">): boolean {
  return finishedPr(pr);
}
/**
 * What stands between a workspace and Done, and who can move it:
 * - agent: the main agent can resolve it with its tools (record a task, acknowledge a batch, withdraw a question);
 * - developer: needs Tom (merge, answer, resume, check a PR action);
 * - wait: time or Follow-up's own observation (agent busy, deploy rollout, status refresh). Never revokes a Done.
 * `unconfirmed` is not a blocker: PRs whose deploy Follow-up could not confirm. Done is accepted with a note.
 */
export type BlockerOwner = "agent" | "developer" | "wait";
/** `contrary`: positive evidence that shipped work regressed (a rollback). It takes back a Done even though nobody acts. */
export type Blocker = { text: string; owner: BlockerOwner; contrary?: true };
export type CompletionGate = { blockers: Blocker[]; unconfirmed: string[] };
export const DONE_CHECK_DECLARED = "The main agent declared Done.";
/** A completion check is the nudge to declare Done; it never blocks Done itself. */
export const completionCheck = (b: Pick<Batch, "tasks">): boolean => b.tasks.length > 0 && b.tasks.every(t => t.kind === "completion");
export function completionGate(w: ListWorkspace, now = Date.now()): CompletionGate {
  const blockers: Blocker[] = [];
  const unconfirmed: string[] = [];
  const add = (owner: BlockerOwner, text: string, contrary?: true) => blockers.push(contrary ? { owner, text, contrary } : { owner, text });
  for (const pr of w.prs) {
    const ref = fullRefOf(pr.repo, pr.number);
    // Merged or closed is permanent: a later observation failure can't undo it.
    // Settled on the agent's word where no read can say (invariant 442): nothing to refresh, no deploy to check.
    if (recordedSettled(pr)) continue;
    if (pr.snapshot?.complete && settled(pr)) {
      const deploy = deployState(pr, now);
      if (deploy === "not-deployed") add("wait", `Wait for ${ref} to reach ${pr.snapshot.deployment?.environment || "production"}`, true);
      else if (deploy === "unconfirmed") unconfirmed.push(ref);
      continue;
    }
    if (realPrError(pr.error) || !pr.snapshot?.complete || !pr.snapshot.observedAt || now - Date.parse(pr.snapshot.observedAt) > OBSERVATION_FRESH_MS) { add("wait", `Refresh status for ${ref}`); continue; }
    add("developer", `Settle ${ref}`);
  }
  for (const o of followUpObligations(w).filter(o => !finishedTask(o))) add(waitsOnDeveloper(o, w.questions ?? []) ? "developer" : "agent", o.title);
  for (const o of followUpObligations(w).filter(o => o.status === "done" && o.communication && !replyRecorded(o.communication))) add("agent", `Record the sent reply for ${o.title}`);
  const open = w.batches.filter(b => !recoveryBatch(b) && !completionCheck(b));
  if (open.some(b => ["sending", "sent"].includes(b.state))) add("agent", "Acknowledge the open follow-up batch");
  if (open.some(b => ["blocked", "uncertain"].includes(b.state) && !b.movedOn)) add("developer", "Retry or dismiss the stuck follow-up batch");
  if (open.some(b => b.state === "pending")) add("developer", "Send or dismiss the queued repairs");
  if (w.prActions.some(a => ["sending", "uncertain"].includes(a.state))) add("developer", "Check the outstanding PR action");
  for (const q of (w.questions ?? []).filter(questionOpen)) add("developer", `Answer or withdraw ${q.id} (${q.title})`);
  if (w.hold) add(quotaHold(w) ? "wait" : "developer", w.hold);
  if (w.runtimeBusy) add("wait", "Wait for active agent work to finish");
  if (w.backgroundBusy) add("wait", "Wait for background agents and jobs to finish");
  if (w.runtimeReason) add("wait", w.runtimeReason);
  return { blockers, unconfirmed };
}
export function completionBlockers(w: ListWorkspace, now = Date.now()): string[] {
  return completionGate(w, now).blockers.map(b => b.text);
}
/** Only new work or contrary evidence takes a Done back; waiting and observation gaps never do. */
export function revokesDone(w: ListWorkspace, now = Date.now()): boolean {
  return completionGate(w, now).blockers.some(b => b.owner !== "wait" || b.contrary);
}
/** Follow-up's automatic hold after the main agent's failed turn (shared/status.ts interruptionHold). */
export const FAILED_TURN_HOLD = "The main agent's turn failed. Check it before resuming follow-up.";
/**
 * Invariant 494 (a-quota-stop-waits): Follow-up's automatic hold from a turn the provider's usage limit stopped. It still
 * holds auto-sends, but it waits with the agent's quota row (Waiting on others), never a Needs-you item or count; the
 * developer's message or the agent's next turn lifts it as any automatic hold.
 */
export const quotaHold = (w: { hold?: string | null; interruption?: { kind: string; quota?: boolean; full?: boolean } }): boolean =>
  w.hold === FAILED_TURN_HOLD && w.interruption?.kind === "failed" && !!(w.interruption.quota || w.interruption.full);
export type Status = "active" | "handling" | "waiting" | "needs-you" | "done";
/** The first working task whose recorded agent is running right now (invariant `a-task-only-says-working-when-its-agent-is`). */
export function liveWorkingTask<W extends ListWorkspace>(w: W): W["obligations"][number] | undefined {
  return followUpObligations(w).find(o => o.status === "working" && !o.movedTo && !!o.workingAgentId && w.taskAgents?.[o.workingAgentId]?.state === "working");
}
export function summary(w: ListWorkspace, now = Date.now()): { status: Status; label: string; reason: string } {
  const obligations = followUpObligations(w);
  if (w.hold) return quotaHold(w) ? { status: "waiting", label: "Waiting", reason: w.hold } : { status: "needs-you", label: "Needs you", reason: w.hold };
  const blocked = w.batches.find(b => !recoveryBatch(b) && ["blocked", "uncertain"].includes(b.state) && !b.movedOn && !(w.completion && completionCheck(b)));
  if (blocked) return { status: "needs-you", label: "Needs you", reason: blocked.result || "Follow-up needs a decision" };
  const question = (w.questions ?? []).find(q => questionOpen(q) && !runsNow(q));
  if (question) return { status: "needs-you", label: "Needs you", reason: `${question.id}: ${question.title}` };
  const obligation = obligations.find(o => waitsOnDeveloper(o, w.questions ?? []) && !runsNow(taskQuestion(o, w.questions ?? [])));
  if (obligation) return { status: "needs-you", label: "Needs you", reason: obligation.title };
  if (w.completion && completionBlockers(w, now).length === 0) return { status: "done", label: "Done", reason: w.completion.summary };
  if (w.runtimeReason) return { status: "waiting", label: "Waiting", reason: w.runtimeReason };
  const batch = w.batches.find(b => !recoveryBatch(b) && ["pending", "sending", "sent"].includes(b.state) && !(b.state === "pending" && completionCheck(b)));
  // A PR's own agent has its repair (shared/owner-line.ts): the same words, its name. What is out comes before what waits.
  const own = ownerLine(w);
  if (own && (!batch || batch.state === "pending" && own.phase === "sent")) return { status: own.phase === "queued" ? "active" : "handling", label: own.phase === "queued" ? "Auto queued" : "Agent handling", reason: `${own.what} ${own.phase === "queued" ? "queued for" : "sent to"} ${own.to}` };
  if (batch) return { status: batch.state === "pending" ? "active" : "handling", label: batch.state === "pending" ? w.enable_auto_sends ? "Auto queued" : "Ready to send" : "Agent handling", reason: `${sendItems(batch.tasks)} ${batch.state === "pending" ? "queued" : batch.recipientAgentId && batch.recipientAgentId !== w.mainAgentId ? "sent to the recovery agent" : "sent to the main agent"}` };
  const live = liveWorkingTask(w);
  if (w.runtimeBusy || live) return { status: "handling", label: "Agent handling", reason: live?.title ?? (w.mainBusy === null ? "Agents in this workspace are working" : "The main agent is working") };
  const runs = commandRunning(w.questions);
  if (runs) return { status: "handling", label: "Running", reason: runs };
  if (w.prs.some(pr => !statusKnown(pr) && !recordedSettled(pr))) return { status: "waiting", label: "Waiting", reason: "PR status unavailable; refresh will retry" };
  const pending = obligations.find(o => !finishedTask(o));
  if (pending) return { status: pending.status === "waiting" ? "waiting" : "active", label: pending.status === "waiting" ? "Waiting" : "Active", reason: pending.title };
  if (w.prs.some(pr => !settled(pr))) return { status: "waiting", label: "Waiting", reason: "Waiting for PR review, checks, or merge" };
  return { status: "active", label: "Active", reason: "The main agent has not declared completion" };
}
