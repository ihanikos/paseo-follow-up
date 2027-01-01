/**
 * The Pull requests page's model (docs/prs.md#the-pull-requests-page): every open PR the developer is on, sorted into
 * sections by what each one needs from them, with stacks kept whole. Pure: the page, the batch bar, the pane, the
 * sidebar row's count and the `pr_inbox` / `pr_batch` agent tools all read it, so a row's section, its word, its
 * status words and the actions it offers are decided once (invariant 326, `a-pr-sits-in-one-section`).
 *
 * Input is the search result of every GitHub account, already flattened into `InboxPr`s (server/pr-inbox.ts).
 * Nothing here reads GitHub.
 */
import { clipText } from "./clip-text";
import { english } from "./i18n";
import { RERUN_DONE, RERUN_RUNNING, RERUN_SHORT, rerunBlock } from "./rerun-checks";
import { z } from "zod";
import { realPrError } from "./pr-error";
import { foldHides, PAGE } from "./paged";
import { changeNoun, copyLinks, forgeOf, isGithubRepo, prKeyOf, repoOfKey, type ChangeNoun, type Forge, refOf, prRef } from "./forge";
import { baseMergedStatus, landedReview } from "./pr-actions";
import { waitingOnWords } from "./pr-ownership";
import { hasReviewers, reviewerConfig, reviewerConfigSchema, type ReviewerConfig } from "./reviewers";
import { NO_PRESET, lastAskedSchema, presetWords, reviewerPreset, type LastAsked, type ReviewerPreset } from "./reviewer-preset";
import { filterItems } from "./search";
import { blockedByDesign, hasLabel, inQueue, labelQueue, lineMoves, otherWords, queueLabelIn, queueButton, queueStuck, queueCheckSchema, queueEntrySchema, queueEventSchema, queueState, queueWords, removeButton, repoQueueSchema, statusOnly, type QueueState } from "./merge-queue";
import { lazySchema } from "./lazy-schema";
import { dateText } from "./kept-intl";

/** The page's name before any read, and in Settings (the feature's own name; the settings index reads static labels). */
export const PRS_NAME = "Pull requests";

export type ReviewState = "approved" | "changes" | "waiting" | "commented";
export type Reviewer = { login: string; name?: string; team?: boolean; bot?: boolean; state: ReviewState };
export type ChecksState = "passed" | "failed" | "running" | "none";

export const inboxPrSchema = lazySchema(() => z.object({
  repo: z.string(), number: z.number().int(), title: z.string(), url: z.string(),
  author: z.object({ login: z.string(), name: z.string() }),
  state: z.enum(["OPEN", "MERGED"]),
  draft: z.boolean(),
  baseRef: z.string(), headRef: z.string(), headSha: z.string(),
  /**
   * Its base is a merged PR's branch (invariant 1014, `mergedBase`): that PR and where it merged. The row offers
   * Retarget to that branch instead of Merge, and a merge is refused. Absent: a live base, or not read.
   */
  baseMerged: z.object({ number: z.number().int(), into: z.string() }).optional(),
  /** The open PR whose branch it is based on (never the default branch): GitHub gives such a PR no review decision. */
  basePr: z.number().int().optional(),
  /** Last push (ms). */
  pushedAt: z.number(),
  /** Since when it waits for the developer's review (server/pr-inbox.ts `waitingSince`); none for a PR not asked of them, or where the forge doesn't say. */
  waitsSince: z.number().optional(),
  /** Last push, review or comment (ms): the Updated column, but in Needs your review (`waitsSince`). */
  updatedAt: z.number(),
  mergedAt: z.number().optional(),
  additions: z.number(), deletions: z.number(), files: z.number(),
  threads: z.object({ resolved: z.number(), total: z.number(), fromOthers: z.boolean() }),
  reviewers: z.array(z.object({ login: z.string(), name: z.string().optional(), team: z.boolean().optional(), bot: z.boolean().optional(), state: z.enum(["approved", "changes", "waiting", "commented"]) })),
  /** The developer or one of their teams is asked: "you" or the team's handle ("@example/web"). */
  requested: z.string().nullable(),
  /** The developer's own latest review on someone else's PR. */
  yourReview: z.object({ state: z.enum(["approved", "changes", "commented"]), at: z.number() }).nullable(),
  /** GitHub's review decision. `none`: its base needs no review. `unknown`: stacked, and what its stack needs isn't known (`landed`). */
  decision: z.enum(["approved", "changes", "required", "none", "unknown"]),
  /**
   * The developer answered the change request (invariant 383, `changeRequestAnswer` in shared/pr-ownership.ts): pushed
   * past the reviewed commit, asked the reviewer again, or replied on each of their threads. It then waits on them.
   */
  answered: z.enum(["pushed", "re-requested", "replied"]).optional(),
  checks: z.object({ state: z.enum(["passed", "failed", "running", "none"]), passed: z.number(), failed: z.number(), running: z.number(), failedNames: z.array(z.string()),
    /** A tracked PR's required checks cancelled with nothing newer, from its workspace's read on this head (invariant 855): Rerun runs them. */
    cancelledNames: z.array(z.string()).optional(),
    /** Checks whose newest run in this read was cancelled, required or not: `cancelledNames` keeps only these. */
    cancelledRuns: z.array(z.string()).optional() }),
  mergeable: z.enum(["clean", "conflicts", "behind", "blocked"]),
  /** Approvals it still lacks, when the forge says how many it takes; `owners`: code owners must be among them, so not just anyone asked will do. */
  needs: z.object({ left: z.number().int().positive(), owners: z.boolean().optional() }).optional(),
  /** What blocks it, on every row the forge blocks ("Needs 1 more approval"; `UNEXPLAINED` when GitHub doesn't say). A "blocked" row without it: `mergeUnknown`. */
  blockedBy: z.string().optional(),
  /** The developer can merge it (whoMerges is the developer). */
  canMerge: z.boolean(),
  /**
   * The developer can request reviews here: GitHub gives it to Triage and up, so below Write too (invariant 395). An
   * older read without it falls back to canMerge (`canAsk`).
   */
  canRequest: z.boolean().optional(),
  autoMerge: z.boolean(),
  inQueue: z.boolean(),
  /** A tracked workspace owns it: the pane offers Open workspace instead of Send to an agent. */
  workspace: z.string().optional(),
  /** That workspace's name, so the page's search finds a PR by it (invariant 379). */
  workspaceTitle: z.string().max(200).optional(),
  /**
   * The host its actions and Open workspace go to, set by the client where it merges several hosts (invariant 938),
   * never by a worker: on the row, so a cached or kept list still knows it. Absent with one host.
   */
  host: z.string().optional(),
  /** The stack name its agent registered (register_pr's `stack`): the stack's name on the page (invariant 1003). */
  stackName: z.string().max(120).optional(),
  /** Its stack's one name, worked out by the worker over the whole stack (`nameStacks`, shared/stack-name.ts); absent off a stack. */
  stackLabel: z.string().optional(),
  /** The issue its branch names and that issue's title, when a workspace links it: a stack of one issue takes that title (`nameOfStack`). */
  issue: z.object({ key: z.string(), title: z.string().max(200) }).optional(),
  /**
   * Its workspace has a repair queued about it (invariant 397): how many of the queued message's repairs are about this
   * PR. Send fix sends that message to the workspace's main agent, as Send now does.
   */
  repair: z.object({ tasks: z.number().int().positive() }).optional(),
  /**
   * A tracked PR's failing optional checks (not required to merge) and which the developer already added to its repairs
   * (invariant 222): the pane draws Add to repairs beside each, the same follow.control the workspace sheet sends.
   */
  optionalChecks: z.object({ failed: z.array(z.string().max(200)), added: z.array(z.string().max(200)) }).optional(),
  labels: z.array(z.string()).optional(),
  assignees: z.array(z.string()).optional(),
  /**
   * The merge queue its repository uses (invariant 829, shared/merge-queue.ts) as the worker resolved it, GitHub's
   * queue entry for it, and its latest queue and label events. Absent (an older read): no queue known.
   */
  queue: repoQueueSchema.optional(),
  queueEntry: queueEntrySchema.optional(),
  queueEvents: z.array(queueEventSchema).max(10).optional(),
  /** A label queue (invariant 1234): what its own check says on this PR, and the PR above whose label covers this one. */
  queueCheck: queueCheckSchema.optional(),
  queueAbove: z.number().int().positive().optional(),
  /** Why its queue can't land it, as the queue says it (`nextStepOf`), and whether its workspace's agent is on it (invariant 1235). */
  queueNext: z.string().max(300).optional(),
  queueFixing: z.boolean().optional(),
  /** Its repository ships through Graphite (Shipping PRs): Copy link copies its Graphite page (`copyLinks`). */
  graphite: z.boolean().optional(),
}));
export type InboxPr = z.infer<typeof inboxPrSchema>;

export const SECTION_IDS = ["review", "returned", "ready", "noreviewers", "waiting", "author", "drafts", "merging"] as const;
export type SectionId = typeof SECTION_IDS[number];
/** A built-in section, All, or a custom one (`custom:<id>`). */
export type AnySection = SectionId | "all" | `custom:${string}` | `stack:${string}`;
export const SECTION_NAMES: Record<SectionId | "all", string> = {
  review: "Needs your review", returned: "Returned to you", ready: "Ready to merge", noreviewers: "No reviewers yet",
  waiting: "Waiting on others", author: "Waiting for author", drafts: "Drafts", merging: "Merging and recently merged", all: "All",
};
/**
 * The section nav's names (the 200 px column and the count line once a PR is open): short enough that no name is ever
 * cut, the full name in its accessibility label and tooltip.
 */
export const SECTION_NAV: Record<SectionId | "all", string> = {
  review: "Needs your review", returned: "Returned to you", ready: "Ready to merge", noreviewers: "No reviewers yet",
  waiting: "Waiting on others", author: "Waiting for author", drafts: "Drafts", merging: "Merging, merged", all: "All",
};
/** Sections that start folded. */
export const FOLDED: readonly SectionId[] = ["merging"];
export const RECENT_MS = 24 * 3600_000;
/** At most this many custom sections: each is one more alias in the same search request. */
export const CUSTOM_MAX = 6;

export type Action = "approve" | "open" | "merge" | "add_reviewers" | "auto_merge" | "ready" | "send_fix" | "rerun_checks" | "dequeue" | "fast_track" | "retarget"
  /** Opens Settings where the repository's merge queue is set: nothing is sent to the forge. */
  | "set_queue"
  /** The Undo runs: each reads as its own pending and done words on the row (a-click-draws-in-its-frame), never nothing. */
  | "draft" | "auto_merge_off" | "remove_reviewers" | "unretarget" | "unapprove"
  /** The + beside Labels and Assignees (invariant 1468), and its Undo. */
  | "add_labels" | "remove_labels" | "add_assignees" | "remove_assignees";
/**
 * pr_batch's actions; `draft`, `auto_merge_off` and `remove_reviewers` are also the Undo of Ready for review, Auto-merge
 * and Add reviewers, and `unapprove` (GitLab only, invariant 409) the Undo of Approve on GitLab (shared/pr-undo.ts).
 */
/** PRs one pr_batch call takes: a screen of selected rows, never every PR the developer is on (the bar sends what is selected). */
/** The Undo runs (shared/pr-undo.ts): a done one leaves its row free for its action again. */
export const isUndoAction = (a: Action) => a === "draft" || a === "auto_merge_off" || a === "remove_reviewers" || a === "unretarget" || a === "unapprove";
export const BATCH_KEYS_MAX = 100;
export const BATCH_ACTIONS = ["merge", "approve", "auto_merge", "ready", "add_reviewers", "draft", "auto_merge_off", "remove_reviewers", "send_fix", "unapprove", "rerun_checks", "dequeue", "fast_track", "retarget", "unretarget", "add_labels", "remove_labels", "add_assignees", "remove_assignees"] as const;
export type BatchKind = typeof BATCH_ACTIONS[number];
/** What the + adds to (invariant 1468): one picker, one path. Their actions take names (`reviewers`): logins, or labels. */
export type AddKind = "reviewers" | "labels" | "assignees";
/** The actions on a PR's labels and assignees: they need write access, whoever's PR it is. */
export const tagsPr = (a: string) => /_(labels|assignees)$/.test(a);
export type Tone = "danger" | "warning" | "approved" | "merged" | "muted";
export const SORT_KEYS = ["updated", "waiting", "title", "changes"] as const;
export type SortKey = typeof SORT_KEYS[number];
export const SORTS: Record<SortKey, string> = { updated: "Updated", waiting: "Waiting longest", title: "Title", changes: "Changes" };
/** A sort's name in a section: only Needs your review waits for the developer, elsewhere the same order goes by the last activity. */
export const sortName = (s: SortKey, section: string) => s === "waiting" && section !== "review" ? "Oldest update" : SORTS[s];

/** The per-host section settings (`pr-sections.json`): custom sections, and each section's sort, fold and hide. */
export const customSectionSchema = lazySchema(() => z.object({ id: z.string().regex(/^[a-z0-9-]{1,24}$/), name: z.string().trim().min(1).max(40), filter: z.string().trim().min(1).max(200) }));
export const sectionPrefSchema = lazySchema(() => z.object({ sort: z.enum(SORT_KEYS).optional(), folded: z.boolean().optional(), hidden: z.boolean().optional() }));
export const prSectionsSchema = lazySchema(() => z.object({ custom: z.array(customSectionSchema).max(CUSTOM_MAX), prefs: z.record(z.string(), sectionPrefSchema) }));
export type PrSections = z.infer<typeof prSectionsSchema>;
export type CustomSection = z.infer<typeof customSectionSchema>;
export type SectionPref = z.infer<typeof sectionPrefSchema>;
export const EMPTY_SECTIONS: PrSections = { custom: [], prefs: {} };

/** What the page reads (`follow.pr-inbox`): every account's PRs, the developer's logins, read marks, sections and outcomes. */
export const prInboxViewSchema = lazySchema(() => z.object({
  prs: z.array(inboxPrSchema), logins: z.array(z.string()), seen: z.record(z.string(), z.number()),
  sections: prSectionsSchema, customKeys: z.record(z.string(), z.array(z.string())),
  /** A custom section whose filter GitHub refused: its id -> GitHub's words (invariant 375; never an empty card). */
  customErrors: z.record(z.string(), z.string()).optional(),
  at: z.number().nullable(), error: z.string().nullable(),
  /** GitHub's limit is low: the page updates again at this time (ms). */
  waitUntil: z.number().nullable(),
  /** Outcomes of actions run from the page in the last 10 minutes, by PR key. */
  outcomes: z.record(z.string(), z.object({ action: z.string(), state: z.enum(["running", "submitted", "failed", "uncertain"]), result: z.string(), at: z.number(),
    /** The page's batch this outcome belongs to (a-page-batch-replies-once-queued), and whom an add asked. */
    batch: z.string().optional(), reviewers: z.array(z.string()).optional(), /** People GitHub wouldn't assign. */ left: z.array(z.string()).optional(), queued: z.boolean().optional(),
    /** A merge Graphite took but hasn't made yet: said as "Merge requested", never "Merged". */ requested: z.boolean().optional(),
    /** A merge that put a label queue's label on this PR: Undo takes it off here. */ undo: z.boolean().optional(),
    /** Why an agent stopped this merge, for the row (a-pr-step-needs-permission). */ why: z.string().optional() })),
  /** A search is running: the page reads again shortly instead of waiting for it (the reply never waits on GitHub). */
  reading: z.boolean().optional(),
  /** While the reads that are out bring only some rows, those PRs: the worker reads an action's own PRs again (invariant 1533), GitHub's limit leaves a search GitLab alone, or, merged over several hosts, not every host reads (mergeInboxViews). */
  readingKeys: z.array(z.string()).optional(),
  /** Merged over several hosts: each GitHub PR whose row's host waits for GitHub's limit, and until when (`githubHeld`). */
  waits: z.record(z.string(), z.number()).optional(),
  /** The worker's boot (PrInbox.boot): a page batch queued under another boot settles as unconfirmed (invariant 871). */
  boot: z.string().optional(),
  /** The reply's place in each worker's order, by boot: a page never draws an older reply over a newer (`olderView`). */
  turn: z.record(z.string(), z.number()).optional(),
  /**
   * Whether this host has somewhere the page lists from (GitHub signed in; LISTED_FORGES). False: the page isn't
   * offered (no sidebar row, no CmdK item) and its route draws a plain empty state. Absent reads as listable (invariant 7).
   */
  listable: z.boolean().optional(),
  /** Unsent review comments per PR key (invariant 385): the row's Submit review - N and Approve's refusal. */
  reviews: z.record(z.string(), z.number()).optional(),
  /**
   * Whom Add reviewers asks (invariant 395): the saved lists as the worker holds them and Follow-up's record of the last
   * request per repository, so the page names the same people the worker's batch asks. Absent: the client's own lists.
   */
  reviewers: reviewerConfigSchema.optional(),
  lastAsked: lastAskedSchema.optional(),
}));
export type PrInboxView = z.infer<typeof prInboxViewSchema>;
/** Whether the page is offered for a read: only a host with nothing to list says no (unknown is listable). */
export const pageOffered = (v: Pick<PrInboxView, "listable"> | null | undefined) => v?.listable !== false;
/**
 * The list's read failed and there is nothing to show: the page shows the error with Retry, never "nothing needs you"
 * (no read, no claim). The worker stamps `at` on a failed read too, so this reads the error and the rows, not `at`.
 * A GitLab rate-limit pause isn't a failed read (`realPrError`, pause-gates-read-the-real-error).
 */
export const readFailedEmpty = (v: Pick<PrInboxView, "error" | "prs"> | null | undefined) => !!v && !!realPrError(v.error) && v.prs.length === 0;
/** One comment on a review thread. `author` is the login, `name` the display name when GitHub gives one. */
export const threadCommentSchema = lazySchema(() => z.object({ id: z.string(), author: z.string(), name: z.string().optional(), body: z.string(), at: z.number(), url: z.string() }));
/**
 * One review thread as the pane draws it and an agent reads it (pr_detail). `line` is null for a thread on a file or
 * on lines the PR no longer has (`outdated`). `more` counts comments past the ones read (THREAD_COMMENTS).
 */
export const reviewThreadSchema = lazySchema(() => z.object({
  id: z.string(), path: z.string(), line: z.number().nullable(), resolved: z.boolean(), outdated: z.boolean(),
  canReply: z.boolean(), canResolve: z.boolean(), canUnresolve: z.boolean(),
  comments: z.array(threadCommentSchema), more: z.number(),
  /** Which side of the diff `line` counts on, the first of several lines, and for a thread whose lines are gone the code it was about. */
  side: z.enum(["old", "new"]).optional(), from: z.number().optional(), was: z.object({ from: z.number(), lines: z.array(z.string()) }).optional(),
}));
export type ReviewThread = z.infer<typeof reviewThreadSchema>;
/**
 * The pane's read (invariant 329, `pr-threads-ride-the-description-read`): the description, its signed images and the
 * first THREADS_PAGE review threads, in one request. `threadsCursor` pages the rest on ask.
 */
export const FILE_CHANGES = ["added", "modified", "removed", "renamed", "copied", "changed"] as const;
/** GitHub's own Viewed mark on a file, the developer's (invariant `viewed-is-githubs-mark`): "changed" once a push touched it since. Absent: this forge keeps none. */
export const viewedSchema = lazySchema(() => z.union([z.boolean(), z.literal("changed")]));
/** One changed file as the pane lists it and an agent reads it (pr_detail): its path, what changed and its +/-. */
export const prFileSchema = lazySchema(() => z.object({ path: z.string(), change: z.enum(FILE_CHANGES), additions: z.number(), deletions: z.number(), viewed: viewedSchema.optional() }));
export type PrFile = z.infer<typeof prFileSchema>;
/** One check run or status on the PR's head, as the pane's View all lists it (invariant 376). */
export const CHECK_STATES = ["failed", "running", "passed", "skipped"] as const;
export const prCheckSchema = lazySchema(() => z.object({ name: z.string(), state: z.enum(CHECK_STATES), url: z.string().nullable() }));
export type PrCheck = z.infer<typeof prCheckSchema>;
/**
 * An issue the PR is about (invariant 376): a GitHub issue it closes, a Linear key in its branch, or an issue its
 * workspace has linked (shared/linked.ts `prIssueLinks`). `url` null: nothing says where it lives, so it isn't a link.
 */
export const prIssueSchema = lazySchema(() => z.object({ kind: z.enum(["issue", "linear"]), key: z.string(), title: z.string().nullable(), url: z.string().nullable(), status: z.string().nullable(), tone: z.enum(["done", "active", "todo", "cancelled"]).nullable() }));
export type PrIssue = z.infer<typeof prIssueSchema>;
export const prPersonSchema = lazySchema(() => z.object({ login: z.string(), name: z.string().optional() }));
/**
 * A review someone sent on the PR, with words (a bare approval says nothing to read): the pane's Conversation shows its
 * body, and Follow-up draws its own sections back (boxes on images, quotes that jump to their place; invariant 386).
 */
export const REVIEW_STATES = ["approved", "changes_requested", "commented", "dismissed"] as const;
export const submittedReviewSchema = lazySchema(() => z.object({ id: z.string(), author: z.string(), name: z.string().optional(), state: z.enum(REVIEW_STATES), body: z.string(), at: z.number(), url: z.string() }));
export type SubmittedReview = z.infer<typeof submittedReviewSchema>;
/** Sent reviews the pane's read carries (the newest), and the longest body kept of each. */
export const REVIEWS_PAGE = 20;
export const REVIEW_BODY_MAX = 20_000;
export const prDetailSchema = lazySchema(() => z.object({
  key: z.string(), body: z.string(), images: z.record(z.string(), z.string()),
  // Invariant 376 (`pr-facts-ride-the-pane-read`): assignees, the issues it closes and every check on its head ride the
  // pane's one request; `linked` adds the branch's Linear keys and the workspace's linked issues from linked.json.
  assignees: z.array(prPersonSchema).default([]),
  linked: z.array(prIssueSchema).default([]),
  // Invariant 1447: what each "#12" and issue key in the PR's words links to. `issue`: the number is no PR but this issue, whose title and body these are.
  links: z.record(z.string(), z.string()).optional(), issue: z.string().optional(),
  checks: z.array(prCheckSchema).default([]), checksTotal: z.number().default(0),
  threads: z.array(reviewThreadSchema).default([]), threadsTotal: z.number().default(0), threadsCursor: z.string().nullable().default(null),
  // Invariant 386: the developer's and others' sent reviews with words, oldest first, in the same request.
  reviews: z.array(submittedReviewSchema).default([]),
  // Invariant 331 (`pr-files-ride-the-description-read`): the first FILES_PAGE changed files ride the same request.
  files: z.array(prFileSchema).default([]), filesTotal: z.number().default(0), filesCursor: z.string().nullable().default(null),
  // Invariant 377: whether the developer opened it, from the forge (GitHub's viewerDidAuthor, GitLab's author among the
  // developer's logins), so the sheet's Edit follows the pane's rule; absent when unknown (no Edit).
  mine: z.boolean().optional(),
  /** Its base branch and how often that was changed or rewritten: what the old side of its diff starts from. Absent: not known. */ base: z.string().optional(),
  // Invariant 438: GitHub's limit stopped a fresh read, so this is the last one, until GitHub's reset (epoch ms).
  limitedUntil: z.number().optional(),
  // Invariant 462 (`a-pr-link-opens-its-page`): the PR's title, state and list row ride the same request, so a PR the
  // list doesn't show (opened from a link) draws the same pane. No row for a closed PR (the list has no such state).
  title: z.string().optional(), state: z.enum(["OPEN", "MERGED", "CLOSED"]).optional(), pr: inboxPrSchema.optional(),
  // Invariant 807: the logins that row was built with, so the pane drawn before the list (no list logins yet) builds
  // the row the list will (your review, your PR), and nothing in the pane's head changes when the list lands.
  logins: z.array(z.string()).optional(),
}));
export type PrDetail = z.infer<typeof prDetailSchema>;
/** The pane's line over a kept read while GitHub's limit holds (invariant 438). */
export function limitLine(until: number, at: (ms: number) => string = ms => dateText(new Date(ms), [], { hour: "numeric", minute: "2-digit" })): string { return `GitHub limit reached, updates again at ${at(until)}`; }
/** Threads per read, and comments per thread (GitHub's own page sizes; the rest is a count). */
export const THREADS_PAGE = 50;
export const THREAD_COMMENTS = 30;
/** Changed files per read (GitHub's REST files page is the same 100, so one page of patches covers one page of files). */
export const FILES_PAGE = 100;
/** One file's patch, read when it opens (`follow.pr-patch`). `patch` is null when GitHub gives none (binary, too large). */
export const prPatchSchema = lazySchema(() => z.object({ key: z.string(), path: z.string(), patch: z.string().nullable(), why: z.string().nullable(),
  // Invariant 434: the worker's highlighting, one entry per drawn line (`patchLines`): its runs (`k6_1f4`, the kinds
  // in shared/highlight.ts) and its changed range (`start,length`, else ""). Absent: an older worker, or a language
  // Follow-up doesn't read; the client draws the line plain.
  marks: z.array(z.string()).optional(), changed: z.array(z.string()).optional(),
  // Asked for with others (`also`) and couldn't be read: why, so the rest still come.
  error: z.string().optional(),
  // The All view's opened lines (`follow.pr-lines`): the unchanged lines now in the patch, by new line number, the file's length, and the head both are of.
  open: z.array(z.tuple([z.number(), z.number()])).optional(), total: z.number().optional(), head: z.string().optional() }));
/** `also`: the other files the All view asked for in the same read; an older worker leaves it out and is asked again. */
export const prPatchesSchema = lazySchema(() => prPatchSchema.extend({ also: z.array(prPatchSchema).optional() }));
/** Files one patch read may answer: what is near a tall screen. */
export const PATCHES_PER_READ = 12;
/** Stretches of one file's opened lines in one ask; the worker answers with those that touch as one (`openedRanges`), so presses never add up to it. */
export const OPEN_RANGES_MAX = 500;
export type PrPatch = z.infer<typeof prPatchSchema>;
/** Lines of a patch the pane draws; the rest is a line saying how many, with the file on GitHub. */
export const PATCH_LINES = 400;
/** A reply's longest body (GitHub takes 65536; a reply here is a few lines). */
export const REPLY_MAX = 10_000;
export const THREAD_ACTIONS = ["reply", "resolve", "unresolve"] as const;
export type ThreadAction = typeof THREAD_ACTIONS[number];
/** What a thread action would do (`follow.pr-thread-plan`, pr_reply's and pr_resolve's dry run). */
export const threadPlanSchema = lazySchema(() => z.object({
  key: z.string(), thread: z.string(), where: z.string(), action: z.enum(THREAD_ACTIONS), resolved: z.boolean(),
  last: z.object({ author: z.string(), text: z.string() }).nullable(), body: z.string().optional(), refused: z.string().nullable(),
  /** The id of the newest comment, as the caller could see it; missing when it couldn't be read. The confirm goes by it (an-answer-goes-out-once). */ newest: z.string().optional(),
}));
export type ThreadPlan = z.infer<typeof threadPlanSchema>;

/** What an action on a row is doing or did (drawn on the row; rows keep their place: keepInPlace). */
/** `unconfirmed`: a failed phase whose write may have gone through (the forge never answered): no Retry, a Check instead. */
export type Outcome = { action: Action; phase: "running" | "done" | "failed"; reason?: string; unconfirmed?: boolean; queued?: boolean; requested?: boolean; /** Why an agent stopped the merge. */ why?: string;
  /** Pressed on the kept list (client/prs.tsx): it waits for the server's read, and nothing was sent yet. */ held?: boolean };

/** The row's and the pane's button once review comments are written (invariant 385): "Submit review - 2". */
export const submitLabel = (n: number) => `Submit review · ${n}`;
/** A batch's refusal for a PR with unsent review comments (invariant 385). */
export const unsentWhy = (n: number) => `has ${n} ${n === 1 ? "comment" : "comments"} not sent`;
export const prKey = (p: Pick<InboxPr, "repo" | "number">) => prKeyOf(p.repo, p.number);
export const mineOf = (p: InboxPr, logins: readonly string[]) => logins.some(l => l.toLowerCase() === p.author.login.toLowerCase());
/**
 * The forges the page lists changes from (invariant 347, `gitlab-mrs-on-the-pr-page`): GitHub's PRs and GitLab's merge
 * requests, read through glab. The page's words follow changeNoun over what it lists.
 */
export const LISTED_FORGES: readonly Forge[] = ["github", "gitlab"];
/**
 * What the page can do to a change on each forge. GitLab's merge, auto-merge, reviewers and approve go through glab
 * (invariants 336, 409); draft or ready isn't built for GitLab yet, so it is absent on its rows (no button, a batch's
 * refusal names it: "is on GitLab, where Follow-up can't mark it ready yet"), never a button that fails. Only GitLab can
 * take an approval back (`unapprove`, Approve's Undo there); GitHub can't.
 */
export const FORGE_ACTIONS: Record<Forge, readonly BatchKind[]> = {
  github: BATCH_ACTIONS.filter(a => a !== "unapprove"),
  gitlab: ["merge", "approve", "unapprove", "auto_merge", "auto_merge_off", "add_reviewers", "remove_reviewers", "send_fix", "rerun_checks"],
};
/** Where a row's PR stands in its repository's merge queue (invariant 829), from the page's read. */
export function inboxQueueState(p: InboxPr, now: number): QueueState | null {
  return queueState({ open: p.state === "OPEN", inMergeQueue: p.inQueue, entry: p.queueEntry, labels: p.labels, events: p.queueEvents, check: p.queueCheck, above: p.queueAbove, next: p.queueNext }, p.queue, now);
}
/** Whether a queue's line on a PR moves with nothing else on it: in a label queue (invariant 1239), or one only shown (1243.2). */
export const queueMoving = (prs: readonly InboxPr[], now: number): boolean => prs.some(p => labelQueue(p.queue) ? inQueue(inboxQueueState(p, now)) : p.state === "OPEN" && lineMoves(p.queue, p.queueCheck));
/** Whether the page can take this action on a change in `repo`. */
export const forgeActs = (repo: string, action: BatchKind) => FORGE_ACTIONS[forgeOf(repo)].includes(action);
/**
 * Every word the page uses for a change and where it lives, from changeNoun over the repositories the page lists
 * (`listed`, LISTED_FORGES): once GitLab is listed, a GitLab-only setup reads "Merge requests", "MRs", "this MR" and
 * "Open on GitLab"; none or mixed reads GitHub's words, and a mixed page's site names both ("Read GitHub and GitLab
 * now"), since it reads both. A repository the page doesn't list never names the page, so a GitLab-only host never
 * sees an empty "Merge requests" page. One change's words are its own (changeNoun([repo])), never the page's.
 */
export type PageNoun = ChangeNoun;
export function pageNoun(repos: readonly string[], listed: readonly Forge[] = LISTED_FORGES): PageNoun {
  const shown = repos.filter(r => listed.includes(forgeOf(r)));
  const sites = [...new Set(shown.map(r => changeNoun([r]).site))].sort();
  const n = changeNoun(shown);
  return sites.length > 1 ? { ...n, site: sites.join(" and ") } : n;
}
/** One PR's own abbreviation, by its forge. */
const abbrOf = (repo: string) => changeNoun([repo]).short;

/** Each PR's stack: base->head chains inside the result (a PR whose base is another PR's head in the same repo). */
export type Stack = { id: string; prs: InboxPr[] };
export function stacksOf(prs: readonly InboxPr[]): Map<string, Stack> {
  const byHead = new Map(prs.map(p => [`${p.repo}:${p.headRef}`, p]));
  const parent = (p: InboxPr) => { const q = byHead.get(`${p.repo}:${p.baseRef}`); return q && q !== p ? q : undefined; };
  const depth = new Map<string, number>();
  const rootOf = (p: InboxPr): InboxPr => {
    let root = p; let d = 0; const seen = new Set<string>([prKey(p)]);
    for (let q = parent(root); q && !seen.has(prKey(q)); q = parent(q)) { seen.add(prKey(q)); root = q; d++; }
    depth.set(prKey(p), d);
    return root;
  };
  const out = new Map<string, Stack>();
  for (const p of prs) {
    const id = prKey(rootOf(p));
    const s = out.get(id) ?? { id, prs: [] };
    s.prs.push(p); out.set(id, s);
  }
  for (const s of out.values()) s.prs.sort((a, b) => depth.get(prKey(a))! - depth.get(prKey(b))!);
  const byPr = new Map<string, Stack>();
  for (const s of out.values()) for (const p of s.prs) byPr.set(prKey(p), s);
  return byPr;
}

/** A stack's name as the worker sent it; from a worker that sent none, its lowest PR's title. */
export const stackLabel = (prs: readonly InboxPr[]): string => prs.find(p => p.stackLabel)?.stackLabel ?? prs[0]?.title ?? "";

/**
 * GitHub gives no review decision to a PR based on another PR's branch, only to the one into the protected branch. So a
 * stacked PR takes the requirement of the branch its stack lands on (invariant 326): the stack's PR there needs or got an
 * approval, so this one needs one too until somebody approved it. A count that branch's rule still lacks (`needs`) says
 * so by itself. Else that PR not read, or asked for changes: unknown,
 * which no reader may show as "No review needed" or "Ready". Every reader gets its rows through here (`buildInbox`).
 */
export function landed(prs: readonly InboxPr[], logins: readonly string[]): InboxPr[] {
  if (!prs.some(p => p.basePr)) return [...prs];
  const byKey = new Map(prs.map(p => [prKey(p), p]));
  return prs.map(p => {
    if (!p.basePr || p.state !== "OPEN" || p.decision !== "none") return p;
    let root: InboxPr | undefined = p; const seen = new Set<InboxPr>();
    while (root?.basePr && !seen.has(root)) { seen.add(root); root = byKey.get(prKey({ repo: p.repo, number: root.basePr })); }
    // The developer's own approval counts until they are asked again after a push (invariant 399).
    const mine = p.yourReview?.state === "approved" && (!p.requested || p.yourReview.at >= p.pushedAt);
    const approved = (mine || othersApproved(p, logins).length > 0) && !p.reviewers.some(r => r.state === "changes");
    const decision = p.needs ? "required" : landedReview(!root || root.basePr || root.decision === "unknown" ? null : root.decision, approved);
    if (decision === "none") return p;
    if (decision !== "required") return { ...p, decision };
    // GitHub calls it clean, for the merge into the branch below. It reads as a PR into the stack's branch does: blocked by its review.
    return { ...p, decision: "required", ...(p.mergeable === "clean" ? { mergeable: "blocked" as const, blockedBy: "Needs review" } : {}) };
  });
}

/** The developer's PR has a change request they haven't answered yet (invariant 383). */
export const changesAsk = (p: Pick<InboxPr, "decision" | "answered">) => p.decision === "changes" && !p.answered;

/** The section a lone PR takes (the developer's own stack then takes its lowest open PR's, buildInbox). Null: nothing asks the developer. */
const isLogin = (logins: readonly string[], login: string) => logins.some(l => l.toLowerCase() === login.toLowerCase());
/** Someone other than the developer approved it (their latest review), named as the review words name them. */
const othersApproved = (p: InboxPr, logins: readonly string[]) => p.reviewers.filter(r => r.state === "approved" && !isLogin(logins, r.login));

/**
 * Its review requirement is met without the developer (invariant 399): GitHub says approved, or the repository asks for
 * no review and someone else approved with no change request open. Two approvals or a code owner still owed keep
 * GitHub's decision at required, so it stays.
 */
export function reviewMet(p: InboxPr, logins: readonly string[]): boolean {
  if (p.decision === "approved") return true;
  return p.decision === "none" && othersApproved(p, logins).length > 0 && !p.reviewers.some(r => r.state === "changes");
}

/**
 * Someone else's open PR asks the developer's review now (invariant 399, one rule for every reader: the page's Needs
 * your review, the sidebar's and Home's count, pr_inbox, and the review requests of invariant 373): they are asked,
 * it isn't a draft, they haven't reviewed since its last push, and its review requirement isn't met yet.
 */
export function needsYourReview(p: InboxPr, logins: readonly string[]): boolean {
  if (p.state !== "OPEN" || !p.requested || p.draft) return false;
  if (p.yourReview && p.yourReview.at >= p.pushedAt) return false;
  return !reviewMet(p, logins);
}

/**
 * Where a listed PR sits (invariant 485, `a-draft-sits-only-in-drafts`): an open draft goes to Drafts before any
 * other rule, so no section that reads something else first (changes asked, open threads, auto-merge, a review the
 * developer left, the stack it sits in) can list one. Every section assignment passes through here: `sectionOf`, a
 * stacked PR following its base in `buildInbox`, and the row a link opens (`linkedRow`). 2026-12-15, the developer:
 * Returned to you listed drafts that looked exactly like ready PRs.
 */
export function placed(p: Pick<InboxPr, "state" | "draft">, section: SectionId | null): SectionId | null {
  return section !== null && p.state === "OPEN" && p.draft ? "drafts" : section;
}

export function sectionOf(p: InboxPr, logins: readonly string[], now: number): SectionId | null {
  return placed(p, needOf(p, logins, now));
}

/** What a PR needs, before the draft rule: callers read `sectionOf`. */
function needOf(p: InboxPr, logins: readonly string[], now: number): SectionId | null {
  if (p.state === "MERGED") return p.mergedAt && now - p.mergedAt <= RECENT_MS && mineOf(p, logins) ? "merging" : null;
  if (!mineOf(p, logins)) {
    if (needsYourReview(p, logins)) return "review";
    // Reviewed, or its requirement met without the developer: it waits on its author.
    if (p.yourReview || p.requested && !p.draft && reviewMet(p, logins)) return "author";
    return null;
  }
  if (changesAsk(p) || p.threads.fromOthers && p.threads.total > p.threads.resolved) return "returned";
  // Its queue can't land it (invariant 1235): back with the developer, unless its workspace's agent is fixing it now.
  if (!p.queueFixing && queueStuck(inboxQueueState(p, now))) return "returned";
  if (p.inQueue || p.autoMerge || inQueue(inboxQueueState(p, now))) return "merging";
  // An unknown app merges here (invariant 1234): ready as any other, with its merge queue to set in place of Merge.
  if (p.mergeable === "clean" && p.canMerge && (p.decision === "approved" || p.decision === "none") && p.checks.state !== "failed" && p.checks.state !== "running") return "ready";
  if (!hasReviewers(p) && p.decision === "required") return "noreviewers";
  return "waiting";
}

export type Row = {
  key: string; pr: InboxPr; section: SectionId; mine: boolean;
  stack: { at: number; of: number; id: string } | null;
  /** The open PR right under it in its stack, when there is one. */
  parent: InboxPr | null;
  /** `queue`: a merge queue word (invariant 829), which says more than its section, so narrow rows keep it. */
  word: { text: string; tone: Tone; queue?: true; /** The queue's own page about this PR: the word is its link. */ url?: string };
  /** What to do about it, in its merge queue's words, on a line of its own (invariant 1235). */
  next?: string;
  primary: { action: Action; label: string } | null;
  /** The primary shows at rest (else on hover). Send fix always does: it is the one thing to do there (invariant 397). */
  restful: boolean;
  /** Whom Add reviewers asks on this row in one click (invariant 395); null: nobody to suggest, the click picks. */
  preset: ReviewerPreset | null;
  unread: boolean;
  /** The developer's logins, so the review words say "you" for them (`reviewWords`). */
  me?: readonly string[];
  /** Review comments written on it and not sent yet (invariant 385): its Approve is "Submit review - N". */
  reviewing?: number;
};

export type Section = { id: AnySection; name: string; nav: string; rows: Row[]; count: number; folded: boolean; hidden: boolean; sort: SortKey; custom?: CustomSection;
  /** A custom section GitHub refused the filter of, in GitHub's words. */ filterError?: string;
  /** A custom section not searched yet (just added or its filter changed). */ reading?: boolean;
};

export const ago = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${Math.max(1, m)}m`;
  const h = Math.round(m / 60); if (h < 24) return `${h}h`;
  return `${Math.round(h / 24)}d`;
};
/** Since when a row waits for the developer: in Needs your review only. */
export const waits = (p: InboxPr, section?: string) => section === "review" && p.waitsSince;
/** A row's time: its last activity, and in Needs your review how long it waits for the developer, said as that ("waiting 1d"). */
export const age = (p: InboxPr, now: number, section?: string) => { const w = waits(p, section); return w ? `waiting ${ago(now - w)}` : ago(now - p.updatedAt); };
const UNITS: Record<string, string> = { m: " minute", h: " hour", d: " day" };
const spelled = (ms: number) => ago(ms).replace(/\D/, u => UNITS[u]!).replace(/^(?!1 ).*/, "$&s");
/** The wait in full with the last commit's age, for its tooltip and a screen reader. */
export const waitWords = (p: InboxPr, now: number, section: string) => { const w = waits(p, section); return w ? `Waiting for you ${spelled(now - w)} · last commit ${spelled(now - p.pushedAt)} ago` : null; };

export function initials(name: string): string {
  const parts = name.replace(/^@/, "").split(/[\s/._-]+/).filter(Boolean);
  if (!parts.length) return "?";
  return ((parts[0]![0] ?? "") + (parts.length > 1 ? parts[parts.length - 1]![0] ?? "" : parts[0]![1] ?? "")).toUpperCase();
}
const firstName = (r: Reviewer) => r.name?.split(" ")[0] ?? r.login;
const reviewerOf = (p: InboxPr, s: ReviewState) => { const r = p.reviewers.find(x => x.state === s); return r ? firstName(r) : null; };

/**
 * A stacked PR's word in its base's section: its own state, then the PR below it. Green "Ready" only when it is
 * approved (or needs no review) with no failed check; one that still needs review never reads as ready.
 */
function stackedWord(p: InboxPr, parent: InboxPr): { text: string; tone: Tone } {
  const after = `after ${refOf(parent.repo, parent.number)}`;
  if (p.checks.state === "failed") return { text: `Checks failed · ${after}`, tone: "danger" };
  if (p.decision === "required") return { text: `Needs review · ${after}`, tone: "muted" };
  if (p.decision === "unknown") return { text: `Waits on ${refOf(parent.repo, parent.number)}`, tone: "muted" };
  return { text: `Ready · ${after}`, tone: "approved" };
}

/** The row's word, in its tone; empty when the section's name already says it (red to fix, amber needs you, green approved, purple merged). */
export function wordOf(p: InboxPr, section: SectionId, parent: InboxPr | null, now: number, logins: readonly string[] = []): Row["word"] {
  if (p.state === "MERGED") return { text: `Merged ${ago(now - (p.mergedAt ?? now))} ago`, tone: "merged" };
  // Above everything else on the developer's own PR: a merge now would land in a dead branch (invariant 1014).
  if (p.baseMerged && mineOf(p, logins)) return { text: baseMergedStatus(p.baseMerged, p.repo), tone: "warning" };
  const queue = inboxQueueState(p, now);
  if (section === "merging") return queue && inQueue(queue) ? { ...queueWords(queue), queue: true, ...("url" in queue && queue.url ? { url: queue.url } : {}) } : { text: p.inQueue ? "In merge queue" : "Auto-merge on", tone: "muted" };
  // Let go by its queue (invariant 829): said in red until it's queued again or the removal is old.
  if (queue?.state === "removed" && (section === "ready" || section === "waiting")) return queueWords(queue);
  if (section === "review") return p.checks.state === "failed" ? { text: "Checks failed", tone: "danger" } : { text: p.requested && p.requested !== "you" ? `via ${p.requested}` : "", tone: "warning" };
  if (section === "returned" && queueStuck(queue) && !changesAsk(p) && !(p.threads.fromOthers && p.threads.total > p.threads.resolved)) return { ...queueWords(queue), queue: true, ...(queue.url ? { url: queue.url } : {}) };
  if (section === "returned") {
    const open = p.threads.total - p.threads.resolved;
    const who = reviewerOf(p, "changes");
    return changesAsk(p) ? { text: `Changes requested${who ? ` · ${who}` : ""}`, tone: "warning" } : { text: `${open} unresolved`, tone: "warning" };
  }
  if (section === "ready" && p.queue?.kind === "other") return { ...otherWords(p.queue, p.queueCheck), tone: "muted", queue: true };
  if (section === "ready") return parent ? stackedWord(p, parent) : { text: p.decision === "none" ? "" : "Approved", tone: "approved" };
  if (section === "noreviewers") return parent ? { text: `No reviewers · after ${refOf(parent.repo, parent.number)}`, tone: "muted" } : { text: "", tone: "muted" };
  if (section === "author") {
    const r = p.yourReview;
    // Its requirement met by others since the developer last looked (invariant 399): who approved.
    const by = othersApproved(p, logins).map(firstName);
    if (by.length && (!r || r.at < p.pushedAt)) return { text: `Approved by ${by.slice(0, 2).join(", ")}${by.length > 2 ? ` and ${by.length - 2} more` : ""}`, tone: "approved" };
    return { text: `${r?.state === "changes" ? "You asked for changes" : r?.state === "approved" ? "You approved" : "You commented"} · ${ago(now - (r?.at ?? now))}`, tone: "muted" };
  }
  if (section === "drafts") return { text: "", tone: "muted" };
  if (p.mergeable === "conflicts") return { text: "Conflicts", tone: "danger" };
  if (p.checks.state === "failed") return { text: `Checks failed${p.checks.failedNames[0] ? `: ${p.checks.failedNames[0]}` : ""}`, tone: "danger" };
  if (p.checks.state !== "running" && p.checks.cancelledNames?.length) return { text: `Check cancelled: ${p.checks.cancelledNames[0]}`, tone: "warning" };
  if (parent) return { text: `Waits on ${refOf(parent.repo, parent.number)}`, tone: "muted" };
  if (p.decision === "unknown" && p.basePr) return { text: `Waits on ${refOf(p.repo, p.basePr)}`, tone: "muted" };
  const merge = mergeGlyph(p);
  if (behindOnly(p)) return { text: merge.words, tone: merge.tone };
  if (p.decision === "approved" && p.checks.state === "running") return { text: "Approved · checks running", tone: "approved" };
  if (p.checks.state === "running") return { text: "Checks running", tone: "muted" };
  if (!p.canMerge && p.decision === "approved") return { text: "Waits on maintainers", tone: "muted" };
  if (p.decision === "changes" && p.answered) return { text: waitingOnWords(reviewerOf(p, "changes") ?? ""), tone: "muted" };
  const waiting = peopleFirst(p.reviewers).filter(r => r.state === "waiting").map(firstName);
  const why = waiting.length ? `Waiting on ${waiting.slice(0, 2).join(", ")}` : blockReason(p);
  if (why || p.decision === "required" || p.mergeable === "clean") return { text: why ?? "Waiting on review", tone: "muted" };
  return { text: merge.words, tone: merge.tone };
}

/**
 * A PR in a stack is ready to merge on its own terms: the developer can merge it, it isn't a draft, its checks don't
 * fail or run, its review doesn't block, and it doesn't conflict. GitHub may still call it blocked while its base is
 * another PR's branch; that is the stack's order, which Merge N handles base first. An unknown review holds no merge.
 */
export function stackReady(p: InboxPr): boolean {
  return p.state === "OPEN" && p.canMerge && !p.draft && !p.baseMerged && p.mergeable !== "conflicts" && (p.decision === "approved" || p.decision === "none" || p.decision === "unknown")
    && p.checks.state !== "failed" && p.checks.state !== "running";
}

/**
 * A PR its repository's label queue would take now (invariant 1234): nothing but what the queue can't wait for keeps it
 * out, so checks still running or an approval still missing don't (`joinBlockers` is the tracked PRs' same rule).
 */
export function joinable(p: InboxPr): boolean {
  return labelQueue(p.queue) && p.state === "OPEN" && p.canMerge && !p.draft && !p.baseMerged && p.mergeable !== "conflicts" && p.decision !== "changes" && p.checks.state !== "failed";
}
/**
 * How many PRs a Merge on this row merges: every open one from the stack's base up to it. 0 when one of them (this
 * one included) isn't ready on its own terms, so the row never offers a Merge the batch would refuse (invariant 8).
 * In a label queue: how many it adds, those already in the queue not counted; 0 where the label isn't known.
 */
export function mergeCount(p: InboxPr, stacks: Map<string, Stack>, now = Date.now()): number {
  if (p.queue?.kind === "other") return 0;
  const s = stacks.get(prKey(p));
  if (labelQueue(p.queue)) {
    const open = s?.prs.filter(x => x.state === "OPEN") ?? [p];
    const under = open.slice(0, open.findIndex(x => prKey(x) === prKey(p)) + 1);
    const queued = (x: InboxPr) => inQueue(inboxQueueState(x, now));
    return queued(p) || !under.every(x => queued(x) || joinable(x)) ? 0 : under.filter(x => !queued(x)).length;
  }
  if (!s) return 1;
  const open = s.prs.filter(x => x.state === "OPEN");
  const i = open.findIndex(x => prKey(x) === prKey(p));
  if (i < 0) return 1;
  return open.slice(0, i + 1).every(stackReady) ? i + 1 : 0;
}

/**
 * The PRs Remove from merge queue takes out, top first: this one, and where every PR has the label itself (invariant
 * 1243), the labelled ones stacked on it. Left in, they would merge on their own once this one lands some other way.
 */
export function leavesWith(p: InboxPr, stacks: Map<string, Stack>): InboxPr[] {
  const q = p.queue;
  if (!labelQueue(q) || !q.every) return [p];
  const open = stacks.get(prKey(p))?.prs.filter(x => x.state === "OPEN") ?? [p];
  return open.slice(open.findIndex(x => prKey(x) === prKey(p))).filter(x => prKey(x) === prKey(p) || x.author.login === p.author.login && hasLabel(x.labels, q.label)).reverse();
}

/** Whether the developer may request reviews on it (Triage and up; canMerge on an older read). */
export const canAsk = (p: Pick<InboxPr, "canMerge" | "canRequest">) => p.canRequest ?? p.canMerge;
/** A row the developer can't request reviews on says who can, instead of a button GitHub would refuse. */
export const ONLY_MAINTAINERS_ASK = "Only maintainers can add reviewers here";
/** A tracked PR whose repair is queued: one click sends it to the workspace's main agent (invariant 397). */
const SEND_FIX = { action: "send_fix" as const, label: "Send fix" };
function primaryOf(section: SectionId, p: InboxPr, n: number, asks = true, bottom: InboxPr = p): { action: Action; label: string } | null {
  // A PR on a merged PR's branch: Retarget in place of whatever it would offer (invariant 1014), in every section of
  // the developer's own PRs, since that is the one thing that moves it.
  if (p.baseMerged && p.state === "OPEN" && p.canMerge && forgeActs(p.repo, "retarget") && section !== "review" && section !== "author") return { action: "retarget", label: english("prs.baseMerged.retarget", { branch: p.baseMerged.into }) };
  // An action the forge can't take here is absent (FORGE_ACTIONS): Approve reads Open, Ready for review nothing.
  if (section === "review" && !forgeActs(p.repo, "approve")) return { action: "open", label: "Open" };
  if (section === "drafts" && !forgeActs(p.repo, "ready")) return null;
  // On an open PR that wasn't read: nothing says it's ready, but the merge into that branch works, so it stays offered.
  if (section === "waiting" && n > 0 && bottom.decision === "unknown" && bottom.mergeable === "clean" && stackReady(p)) section = "ready";
  switch (section) {
    case "review": return { action: "approve", label: "Approve" };
    case "returned": return p.workspace && p.repair ? SEND_FIX : { action: "open", label: "Open" };
    // A queued repository's Merge adds to its queue and says so (invariant 829), the scope still in the label.
    // GitHub's queue takes the stack's base only, the rest after it lands, so the label names that PR; Graphite's takes
    // the whole stack at once.
    case "ready": return statusOnly(p.queue) ? null : p.queue?.kind === "other" ? { action: "set_queue", label: english("prs.queue.settings.open") } : n === 0 ? null : { action: "merge", label: p.queue?.kind === "github" && n > 1 ? english("prs.queue.addPr", { pr: refOf(bottom.repo, bottom.number) }) : p.queue && p.queue.kind !== "none" ? queueButton(n) : n > 1 ? `Merge ${n}` : "Merge" };
    // Nobody to suggest: the same button opens the picker (invariant 395), never a click that fails.
    case "noreviewers": return canAsk(p) ? { action: "add_reviewers", label: asks ? "Add reviewers" : "Pick reviewers…" } : null;
    case "waiting": if (p.workspace && p.repair && p.checks.state === "failed") return SEND_FIX;
      // Only the queue may push to main there, so auto-merge does nothing; the queue itself waits (invariant 1234).
      if (blockedByDesign(p.queue)) return labelQueue(p.queue) && n > 0 ? { action: "merge", label: queueButton(n) } : null;
      return p.draft ? null : { action: "auto_merge", label: p.autoMerge ? "Auto-merge on" : "Auto-merge" };
    case "drafts": return { action: "ready", label: "Ready for review" };
    case "merging": return labelQueue(p.queue) && p.state === "OPEN" && !p.queueAbove && hasLabel(p.labels, p.queue.label) ? { action: "dequeue", label: removeButton(n) } : null;
    default: return null;
  }
}
const RESTFUL: readonly SectionId[] = ["review", "ready", "noreviewers"];

export type InboxInput = {
  prs: readonly InboxPr[]; logins: readonly string[]; now: number;
  /** PR key -> the updatedAt the developer last opened it at (`pr-seen.json`). */
  seen?: Record<string, number>;
  repo?: string | null;
  sections?: PrSections;
  /** Each custom section's PR keys, from its own search alias. */
  customKeys?: Record<string, readonly string[]>;
  /** A custom section's refused filter, in GitHub's words. */
  customErrors?: Record<string, string>;
  /** Unsent review comments per PR key (`pr-review-drafts.json`, invariant 385). */
  reviews?: Record<string, number>;
  /** The saved reviewer lists (default: this process's) and the last request per repository (invariant 395). */
  reviewers?: ReviewerConfig;
  lastAsked?: LastAsked;
};
export type Inbox = { sections: Section[]; rows: Map<string, Row>; stacks: Map<string, Stack>; repos: string[]; oneRepo: boolean; all: Row[]; noun: PageNoun;
  /** While searching: a row the search found by a field the row doesn't show says it ("Workspace - Billing retries"). */
  matchedBy?: Map<string, string> };

/** Every section with its rows. The developer's own stack sits whole in the section of its lowest open PR, base first; a colleague's PR always sits in its own. */
export function buildInbox({ prs, logins, now, seen = {}, repo = null, sections: prefs = EMPTY_SECTIONS, customKeys = {}, customErrors = {}, reviewers = reviewerConfig(), lastAsked = {}, reviews = {} }: InboxInput): Inbox {
  const repos = [...new Set(prs.map(p => p.repo))].sort();
  const shown = landed(repo ? prs.filter(p => p.repo === repo) : prs, logins);
  const stacks = stacksOf(shown);
  const rows = new Map<string, Row>();
  for (const p of shown) {
    const s = stacks.get(prKey(p))!;
    const lowest = s.prs.find(x => x.state === "OPEN");
    // The developer's own open PR in a stack follows its lowest open PR, which says what merges next, unless that one is
    // a colleague's or either is returned with changes. A colleague's PR sits by what it asks of the developer, whatever
    // its stack does (invariant 326): the ones still asking their review sat under Waiting for author.
    const own = sectionOf(p, logins, now);
    const lowestSection = lowest && lowest !== p ? sectionOf(lowest, logins, now) : null;
    const section = placed(p, p.state === "OPEN" && lowestSection && mineOf(p, logins) && mineOf(lowest!, logins) && own !== null && own !== "returned" && lowestSection !== "returned"
      // In a label queue the PRs above the label aren't in it: one of them never reads as merging with its base.
      && !(labelQueue(p.queue) && lowestSection === "merging" && own !== "merging") ? lowestSection : own);
    if (!section) continue;
    const open = s.prs.filter(x => x.state === "OPEN");
    const i = open.indexOf(p);
    const parent = i > 0 ? open[i - 1]! : null;
    const stack = open.length > 1 && p.state === "OPEN" ? { at: i + 1, of: open.length, id: s.id } : null;
    const n = section === "ready" || section === "waiting" && (labelQueue(p.queue) || open[0]?.decision === "unknown") ? mergeCount(p, stacks, now) : section === "merging" ? leavesWith(p, stacks).length : 1;
    const key = prKey(p);
    // Only a PR Add reviewers can take gets whom it would ask (the developer's own, open, ready, with nobody on it).
    const preset = mineOf(p, logins) && p.state === "OPEN" && !p.draft && !hasReviewers(p) && canAsk(p) ? reviewerPreset({ pr: p, prs, logins, config: reviewers, lastAsked }) : null;
    const word = section === "noreviewers" && !parent ? { text: !canAsk(p) ? ONLY_MAINTAINERS_ASK : preset ? presetWords(preset) : NO_PRESET, tone: "muted" as const } : wordOf(p, section, parent, now, logins);
    const reviewing = p.state === "OPEN" ? reviews[key] ?? 0 : 0;
    // Ready for review is the author's: someone else's draft in Drafts has no primary.
    const first = section === "drafts" && !mineOf(p, logins) ? null : primaryOf(section, p, n, !!preset, n > 1 ? open[0] : p);
    // Written comments go with the review (invariant 385): the row's Approve reads Submit review - N.
    const primary = first?.action === "approve" && reviewing ? { action: "approve" as const, label: submitLabel(reviewing) } : first;
    rows.set(key, {
      key, pr: p, section, mine: mineOf(p, logins), stack, parent, me: logins, preset, ...(reviewing ? { reviewing } : {}),
      word, ...(section === "returned" && word.queue && p.queueNext ? { next: p.queueNext } : {}), primary, restful: RESTFUL.includes(section) || primary?.action === "send_fix" || primary?.action === "retarget",
      unread: p.state === "OPEN" && (seen[key] ?? 0) < p.updatedAt,
    });
  }
  const pref = (id: string) => prefs.prefs[id] ?? {};
  const make = (id: AnySection, name: string, nav: string, list: Row[], custom?: CustomSection): Section => {
    const sort = pref(id).sort ?? "updated";
    return { id, name, nav, rows: sortRows(list, sort, stacks, id), count: list.length, // Open while anything is in a merge queue: a stack just queued stays in sight until it lands.
      folded: pref(id).folded ?? (FOLDED.includes(id as SectionId) && !list.some(r => inQueue(inboxQueueState(r.pr, now)))), hidden: pref(id).hidden ?? false, sort, ...(custom ? { custom } : {}) };
  };
  const sections = SECTION_IDS.map(id => make(id, SECTION_NAMES[id], SECTION_NAV[id], [...rows.values()].filter(r => r.section === id)));
  const all = [...rows.values()].filter(r => r.pr.state === "OPEN");
  sections.push(make("all", SECTION_NAMES.all, SECTION_NAV.all, all));
  for (const c of prefs.custom) {
    const keys = new Set(customKeys[c.id] ?? []);
    const s = make(`custom:${c.id}`, c.name, clipText(c.name, 18), all.filter(r => keys.has(r.key)), c);
    const error = customErrors[c.id];
    sections.push(error ? { ...s, filterError: error } : c.id in customKeys ? s : { ...s, reading: true });
  }
  return { sections, rows, stacks, repos, oneRepo: repos.length <= 1 || !!repo, all: sortRows(all, "updated", stacks, "all"), noun: pageNoun(repos) };
}

/**
 * The row a PR opened from a link draws (invariant 462): the list's own row when the list would show it, else one with
 * no section action (someone else's PR the developer isn't on, an older merged one), so the pane draws its facts the
 * same way and offers nothing the server would refuse.
 */
export function linkedRow(p: InboxPr, logins: readonly string[], now: number): Row {
  const key = prKey(p);
  const built = buildInbox({ prs: [p], logins, now }).rows.get(key);
  if (built) return built;
  return { key, pr: landed([p], logins)[0]!, section: placed(p, p.state === "MERGED" ? "merging" : "waiting")!, mine: mineOf(p, logins), stack: null, parent: null, me: logins, preset: null,
    word: { text: p.state === "MERGED" ? "Merged" : p.draft ? "Draft" : "Open", tone: "muted" }, primary: null, restful: true, unread: false };
}

/**
 * Rows in a sort. Updated and Waiting longest keep a stack whole and in order (head first, base last), placed by its newest
 * (or oldest) PR; Title and Changes go flat unless `blocks` (Group by stack on, invariant 1101), when every sort keeps a
 * stack whole and places it by its best PR under that sort. Ties fall to the best PR's key, never the input's order.
 * Merged rows sort by when they merged, newest first.
 */
export function sortRows(rows: Row[], sort: SortKey, stacks: Map<string, Stack>, section: AnySection, blocks = sort === "updated" || sort === "waiting"): Row[] {
  const when = (r: Row) => sort === "waiting" && waits(r.pr, section) || section === "merging" && r.pr.mergedAt || r.pr.updatedAt;
  const size = (r: Row) => r.pr.additions + r.pr.deletions;
  // Before: a sorts ahead of b under the section's sort.
  const by = (a: Row, b: Row) => sort === "title" ? a.pr.title.localeCompare(b.pr.title)
    : sort === "changes" ? size(b) - size(a)
    : sort === "waiting" ? when(a) - when(b) : when(b) - when(a);
  const tie = (a: Row, b: Row) => by(a, b) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  if (!blocks) return [...rows].sort(tie);
  const groups = new Map<string, Row[]>();
  for (const r of rows) { const id = stacks.get(r.key)?.id ?? r.key; groups.set(id, [...groups.get(id) ?? [], r]); }
  const ordered = [...groups.values()].map(g => {
    const order = stacks.get(g[0]!.key)?.prs.map(prKey) ?? [];
    // Head first, base last by its trunk: the order the PR pane's Stack rail draws (bottom = next to merge).
    return { rows: g.sort((a, b) => order.indexOf(b.key) - order.indexOf(a.key)), best: [...g].sort(tie)[0]! };
  });
  ordered.sort((a, b) => tie(a.best, b.best));
  return ordered.flatMap(g => g.rows);
}

/** The one-line index while a PR is open ("Needs your review 4 - Ready to merge 3"): built-in sections with rows. */
export const countLine = (sections: readonly Section[]) =>
  sections.filter(s => s.count && !s.hidden && s.id !== "all" && !s.custom).map(s => ({ id: s.id, text: `${s.nav} ${s.count}`, name: s.name }));

// ---------- the columns ----------

// Stack and threads are sparse, so they ride on the row's meta line ("Approved - 1/3 - 2/3 - Kai Doe - #12"), as
// the phone's row has them, and the title keeps the width.
export const COLUMNS = ["unread", "author", "title", "reviewers", "status", "changes", "updated", "action"] as const;
/** A roomy row's title (px): what it keeps before the reviewers' names take any, and what it grows to (about 110 letters). */
const TITLE_ROOM = 810, TITLE_MAX = 1000;
/** A list this wide (px) has room past its columns for real ones: reviewer names beside their faces, and the repository. */
export const ROOMY_LIST = 1600;
/**
 * A wide row's layout for its list's width (view rulings: use the whole width; the developer reviews at 2560). Below
 * `ROOMY_LIST` the title takes the free room. A roomy list (2560) also names its reviewers, gives a page that mixes
 * repositories a Repository column (the second line then leaves the repository out), keeps the action's column, so a
 * hovered row's button covers nothing, and shares its free room between the columns (`shareRoom`).
 */
export function wideLayout(listWidth: number, mixed: boolean): { roomy: boolean; repo: boolean } {
  const roomy = listWidth >= ROOMY_LIST;
  return { roomy, repo: roomy && mixed };
}
/**
 * How a roomy row shares its `free` room (px: what its columns at their narrowest leave), so no single hole opens in it:
 * the title first, then three reviewers' names, then the title up to about 110 letters; of the rest Reviewers takes the
 * largest part (five names) and the other `columns` the same each, once the longest button has its room (`action`). From
 * the width alone: a filter or a refresh that changes the rows moves no column.
 */
export function shareRoom(free: number, columns: number): { reviewers: number; action: number; each: number } {
  const names = Math.min(130, Math.max(0, free - TITLE_ROOM)), past = Math.max(0, free - names - TITLE_MAX);
  const action = Math.min(48, past), more = Math.min(180, (past - action) / 2);
  return { reviewers: Math.floor(names + more), action, each: Math.floor((past - action - more) / columns) };
}
/** A text's widest likely width at 12 px (px): a little over the real one, so what it says fits does. */
const textWidth = (s: string) => [...s].reduce((n, ch) => n + (/[a-z0-9 .+\-\u2212]/.test(ch) && !/[mw]/.test(ch) ? 7.4 : 12), 0);
/** The Reviewers cell with every drawn reviewer's first name whole (px): a disc, a gap and the name each, then "+N". */
export const reviewersWidth = (names: readonly string[], more: number) => Math.ceil(names.reduce((n, x) => n + 24 + textWidth(x), 8 * Math.max(0, names.length - 1)) + (more ? 8 + textWidth(`+${more}`) : 0));
/** How many reviewers a cell this wide names, every name whole and then "+N" (five at most); 0: draw faces alone. */
export function namedReviewers(names: readonly string[], width: number): number {
  let n = Math.min(5, names.length);
  while (n && reviewersWidth(names.slice(0, n), names.length - n) > width) n--;
  return n < Math.min(3, names.length) ? 0 : n;
}
/** What `n` reviewers take drawn as faces alone, three and then a whole "+N" (never less than the column's 72). */
export const facesWidth = (n: number) => Math.ceil(Math.max(72, 23 * Math.min(3, n) + (n > 3 ? textWidth(`+${n - 3}`) : 0)));
/** The order reviewers show in where only a few fit (the Reviewers column, a row's and the pane's words): people, then teams, then review bots, so a bot never pushes a person into "+1". Each group keeps the forge's order. */
export const peopleFirst = (rs: InboxPr["reviewers"]): InboxPr["reviewers"] => { const rank = (r: Reviewer) => r.bot ? 2 : r.team ? 1 : 0; return [...rs].sort((a, b) => rank(a) - rank(b)); };
/** The Changes column: as wide as its longest "+6240 -3170", so it never breaks in two lines. */
export const changesWidth = (prs: readonly Pick<InboxPr, "additions" | "deletions">[]) => Math.ceil(Math.max(72, ...prs.map(p => textWidth(`+${p.additions} −${p.deletions}`))));
export type Column = typeof COLUMNS[number];
/** Columns a row may leave empty; the page drops each one no row of a visible section fills. */
const FILLS: Partial<Record<Column, (r: Row) => boolean>> = {
  reviewers: r => r.pr.reviewers.length > 0,
  changes: r => r.pr.additions + r.pr.deletions > 0,
  action: r => !!r.primary,
};
/** The columns some row of `rows` fills: the title takes the free width, and a column no row fills is left out. */
export function columnsFor(rows: readonly Row[]): Column[] {
  return COLUMNS.filter(c => !FILLS[c] || rows.some(FILLS[c]!));
}
/**
 * The one column template every section card on the page draws, so each column sits at the same x in every section
 * and the page scans down: a column drops only when no row of any visible (drawn, unfolded) section fills it, and a
 * section with nothing in it leaves that column blank.
 */
export function pageColumns(sections: readonly Section[]): Column[] {
  return columnsFor(sections.filter(s => !s.hidden && !s.folded).flatMap(s => s.rows));
}

// ---------- the status glyphs ----------

/** Every glyph's kind: `GLYPH_ICON` (client/pr-detail.tsx) has an icon for each. */
export type GlyphKind = "approved" | "changes" | "required" | "none" | "merged" | "passed" | "failed" | "cancelled" | "running" | "clean" | "conflicts" | "behind" | "blocked" | "unknown";
/** One status glyph: `words` is its hover tip, its part of the row's accessibility label, and the pane's fact. */
/** `unknown`: a slot the forge's read didn't fill (a GitLab MR's pipeline or review): drawn blank, said nowhere. */
export type Glyph = { kind: GlyphKind; tone: Tone; words: string; what: "checks" | "review" | "merge"; unknown?: true };
/** Reviewers' first names, two and then "+N": "Dana", "Dana and Rin", "Dana, Rin +1". */
function whoNames(names: readonly string[], word = "and"): string {
  const first = names.map(n => n.replace(/^@/, "").split(" ")[0]!);
  if (first.length <= 2) return first.join(` ${word} `);
  return `${first.slice(0, 2).join(", ")} +${first.length - 2}`;
}
export const isMe = (login: string, me: readonly string[]) => me.some(l => l.replace(/^@/, "").toLowerCase() === login.replace(/^@/, "").toLowerCase());
/** Who is in a review state, the developer first as "you" (never their own name). */
const reviewersIn = (p: InboxPr, state: InboxPr["reviewers"][number]["state"], me: readonly string[] = []) => {
  const there = peopleFirst(p.reviewers).filter(r => r.state === state);
  const you = there.some(r => isMe(r.login, me));
  return [...(you ? ["you"] : []), ...there.filter(r => !isMe(r.login, me)).map(r => r.name ?? r.login)];
};
/**
 * The review decision once, with who: "Changes requested by Dana", "Approved by Dana and Rin", "Review required from
 * Kai". The pane says it in this one line, never again as its state, a merge blocker or a reviewer's line. The
 * developer (`me`, their logins) is "you", never their own name: "Needs your review", "Approved by you and Dana".
 */
export function reviewWords(p: InboxPr, me: readonly string[] = []): string {
  if (p.decision === "required") { const w = reviewersIn(p, "waiting", me); if (w.length === 1 && w[0] === "you" && (p.needs?.left ?? 1) === 1) return "Needs your review"; }
  const by = (state: InboxPr["reviewers"][number]["state"]) => { const n = reviewersIn(p, state, me); return n.length ? whoNames(n) : ""; };
  switch (p.decision) {
    case "approved": { const w = by("approved"); return w ? `Approved by ${w}` : "Approved"; }
    case "changes": { const w = by("changes"); return w ? `Changes requested by ${w}` : "Changes requested"; }
    case "required": {
      const w = reviewersIn(p, "waiting", me), left = p.needs?.left;
      if (!left) return w.length ? `Review required from ${whoNames(w)}` : "Review required";
      // Anyone asked will do, or exactly these: named as the answer. Else (code owners, too few asked) only who was asked.
      const enough = !p.needs!.owners && w.length >= left;
      return `${left} ${left === 1 ? "approval" : "approvals"} needed${w.length ? `${enough ? ":" : ", asked"} ${whoNames(w, enough && w.length > left ? "or" : "and")}` : ""}`;
    }
    case "unknown": return "";
    default: return "No review needed";
  }
}
/**
 * What a row's `blockedBy` says when GitHub answers BLOCKED and gives no reason (only the worker writes it, on every
 * version). A mark, never shown on a GitHub row: the words are `mergeNoReason`, no rule being known.
 */
const UNEXPLAINED = "Required checks or rules";
/**
 * What the row says blocks it. A GitLab row from an older host has no `blockedBy` for a running pipeline, but its
 * checks are running only then; its other gaps (status checks, a blocking merge request) read exactly as "still checking".
 */
const blockedByOf = (p: InboxPr) => p.blockedBy ?? (p.mergeable === "blocked" && p.checks.state === "running" && forgeOf(p.repo) === "gitlab" ? "Pipeline running" : undefined);
/**
 * The forge hasn't said whether it can merge (GitHub's UNKNOWN, none, or a state Follow-up doesn't know). Read from the
 * row as every version sends it: a real blocker carries `blockedBy` (on an older GitLab host, unless `blockedByOf` says). `mergeable` stays "blocked", so nothing offers a merge.
 */
export const mergeUnknown = (p: InboxPr) => p.mergeable === "blocked" && !blockedByOf(p);
/**
 * Behind its base with no review in the way: only an update of the branch moves it on, so the row and the head both say
 * so, before running checks (an update runs them again), a reviewer nobody requires and who may merge.
 */
const behindOnly = (p: InboxPr) => p.mergeable === "behind" && (p.decision === "approved" || p.decision === "none");
/** GitHub's limit holds this PR's row until the reset: a read that is out asks GitLab only and brings nothing new for it, unless the worker names it (`readingKeys`: the open PR is read all the same, invariant 1533, also with that read queued behind). */
export function githubHeld(v: Pick<PrInboxView, "waitUntil" | "waits" | "readingKeys">, key: string, now: number): boolean {
  const until = v.waits ? v.waits[key] : v.readingKeys?.includes(key) ? null : isGithubRepo(repoOfKey(key)) ? v.waitUntil : null;
  return !!until && until > now;
}
/** The merge is blocked by the review alone (GitHub's BLOCKED with a review decision that explains it). */
export const reviewBlocks = (p: InboxPr) => p.mergeable === "blocked" && (p.decision === "changes" || p.decision === "required") && p.blockedBy !== UNEXPLAINED;
export function reviewGlyph(p: InboxPr, me: readonly string[] = []): Glyph {
  const what = "review" as const;
  if (p.state === "MERGED") return { what, kind: "merged", tone: "merged", words: "Merged" };
  switch (p.decision) {
    case "approved": return { what, kind: "approved", tone: "approved", words: reviewWords(p, me) };
    case "changes": return { what, kind: "changes", tone: "warning", words: reviewWords(p, me) };
    case "required": return { what, kind: "required", tone: "muted", words: reviewWords(p, me) };
    // GitLab's list doesn't say whether approval is required, nor GitHub on a stacked PR: a blank slot, never "No review needed".
    default: return p.decision === "unknown" || forgeOf(p.repo) === "gitlab" ? { what, kind: "none", tone: "muted", words: "", unknown: true } : { what, kind: "none", tone: "muted", words: "No review needed" };
  }
}
export function checksGlyph(p: InboxPr): Glyph {
  const c = p.checks; const what = "checks" as const;
  if (c.state === "failed") return { what, kind: "failed", tone: "danger", words: `Checks failed${c.failedNames.length ? `: ${c.failedNames.slice(0, 3).join(", ")}` : ""}` };
  if (c.state === "running") return { what, kind: "running", tone: "muted", words: "Checks running" };
  // A required check cancelled with nothing newer (invariant 855): not failed, said in place of passed or none.
  if (c.cancelledNames?.length) return { what, kind: "cancelled", tone: "warning", words: `Check${c.cancelledNames.length === 1 ? "" : "s"} cancelled: ${c.cancelledNames.slice(0, 3).join(", ")}` };
  if (c.state === "passed") return { what, kind: "passed", tone: "approved", words: "Checks passed" };
  // GitLab's list says nothing of pipelines: unknown, never "No checks" (a blank slot; the pane leaves it out).
  return forgeOf(p.repo) === "gitlab" ? { what, kind: "none", tone: "muted", words: "", unknown: true } : { what, kind: "none", tone: "muted", words: "No checks" };
}
/**
 * Why a blocked PR can't merge, as far as it is known: the forge's reason, else a required check that was cancelled
 * (`cancelledNames` holds only required ones). A failed or running check may be optional, so it is never named as the
 * reason. Null: nothing says.
 */
export function blockReason(p: InboxPr): string | null {
  const said = blockedByOf(p);
  if (said && !(said === UNEXPLAINED && forgeOf(p.repo) === "github")) return said;
  const c = p.checks;
  return p.mergeable === "blocked" && c.state !== "running" && c.cancelledNames?.length ? `${c.cancelledNames.length} check${c.cancelledNames.length === 1 ? "" : "s"} cancelled` : null;
}
export function mergeGlyph(p: InboxPr): Glyph {
  const what = "merge" as const;
  if (p.state === "MERGED") return { what, kind: "merged", tone: "merged", words: "Merged" };
  // Never "Can merge" beside a queue that says it can't (invariant 1235).
  const queue = inboxQueueState(p, Date.now());
  if (queueStuck(queue) && p.mergeable !== "conflicts") return { what, kind: "blocked", tone: "danger", words: queueWords(queue).text };
  // A draft never reads "Can merge" (invariant 446): GitHub's merge state for one can still be CLEAN or UNSTABLE, but
  // it can't merge until it is marked ready. Conflicts still say so: the author has that work either way.
  if (p.draft && p.mergeable !== "conflicts") return { what, kind: "blocked", tone: "muted", words: "Draft" };
  // GitHub calls a merge into a merged PR's branch clean; it would land nowhere (invariant 1014).
  if (p.baseMerged) return { what, kind: "blocked", tone: "warning", words: baseMergedStatus(p.baseMerged, p.repo) };
  switch (p.mergeable) {
    case "clean": return { what, kind: "clean", tone: "approved", words: "Can merge" };
    case "conflicts": return { what, kind: "conflicts", tone: "danger", words: "Conflicts with the base branch" };
    case "behind": return { what, kind: "behind", tone: "warning", words: p.baseRef ? english("prs.mergeBehind", { base: p.baseRef }) : "Behind the base branch" };
    default: {
      if (mergeUnknown(p)) return { what, kind: "unknown", tone: "muted", words: english("prs.mergeUnknown") };
      const why = blockReason(p);
      return { what, kind: "blocked", tone: "muted", words: why ? `Blocked: ${why}` : english("prs.mergeNoReason") };
    }
  }
}
/** The row's three status glyphs, in column order: checks, review, mergeable. `me`: the developer's logins ("you"). */
export const statusGlyphs = (p: InboxPr, me: readonly string[] = []): Glyph[] => [checksGlyph(p), reviewGlyph(p, me), mergeGlyph(p)];
/**
 * The pane's facts: the row's glyphs in the same words, less what the pane head already says. A review decision is
 * said once, with who (`reviewWords`): the head's state word, or else its glyph line, and a merge "Blocked" that only
 * repeats the review is left out. Checks are said once too: when there are any, the pane's Checks block (or its
 * folded Checks line) says them, so Status doesn't.
 */
export function paneFacts(r: Row, /** The head above says the PR's state. */ headed = true): Glyph[] {
  const head = headed && mergeState(r).text;
  return statusGlyphs(r.pr, r.me).filter(g => !g.unknown && g.words !== head && !(g.what === "checks" && r.pr.checks.state !== "none") && !(g.what === "merge" && g.kind === "blocked" && reviewBlocks(r.pr)));
}
/** The reviewer state `reviewWords` already names for the decision ("Approved by Rin" names the approvers). */
const namedState = (p: InboxPr): ReviewState | null => p.decision === "approved" ? "approved" : p.decision === "changes" ? "changes" : p.decision === "required" ? "waiting" : null;
/** The reviewers a pane lists apart from the review line: those whose state `reviewWords` doesn't already name. */
export function reviewersBesideWords(p: InboxPr): InboxPr["reviewers"] {
  const named = namedState(p);
  return p.reviewers.filter(r => r.state !== named);
}
/** A reviewer's state word in the pane's Reviewers block, written in full; everyone has one, also whom Status names. */
export const reviewerStateWord = (r: InboxPr["reviewers"][number]) => r.state === "approved" ? "Approved" : r.state === "changes" ? "Changes requested" : r.state === "commented" ? "Commented" : "Requested";
export const threadsTone = (p: InboxPr): Tone => p.threads.total > p.threads.resolved && p.threads.fromOthers ? "warning" : "muted";
/** A PR's comment threads in words, the same on every row, head and in Conversation: "3 of 4 comments resolved". */
export const threadsWords = ({ threads: t }: Pick<InboxPr, "threads">) => `${t.resolved} of ${t.total} ${t.total === 1 ? "comment" : "comments"} resolved`;
/** And as it is drawn: resolved of all, "3/4". */
export const threadsShort = ({ threads: t }: Pick<InboxPr, "threads">) => `${t.resolved}/${t.total}`;

/** The row's words for a screen reader. */
export function rowLabel(r: Row, now: number): string {
  const p = r.pr;
  const parts = [`${refOf(p.repo, p.number)} ${p.title}`, `by ${r.mine ? "you" : p.author.name}`, r.word.text || SECTION_NAMES[r.section], ...statusGlyphs(p, r.me).filter(g => !g.unknown).map(g => g.words)];
  if (p.threads.total) parts.push(threadsWords(p));
  if (r.stack) parts.push(`${r.stack.at} of ${r.stack.of} in its stack`);
  // GitLab's list has no line counts: none is said rather than "+0 -0".
  if (p.additions + p.deletions > 0) parts.push(`+${p.additions} −${p.deletions}`);
  parts.push(waitWords(p, now, r.section) ?? `updated ${age(p, now)} ago`);
  if (r.unread) parts.unshift("Unread");
  return parts.join(", ");
}

// ---------- outcomes ----------

const RUNNING: Record<Action, string> = { approve: "Approving…", open: "Opening…", merge: "Merging…", add_reviewers: "Adding…", auto_merge: "Turning on…", ready: "Marking ready…", send_fix: "Sending…", rerun_checks: RERUN_RUNNING, set_queue: "Opening…", dequeue: "Removing…", fast_track: "Queueing…", retarget: "Retargeting…", draft: "Moving to draft…", auto_merge_off: "Turning off…", remove_reviewers: "Taking back…", unretarget: "Retargeting…", unapprove: "Taking back…", add_labels: "Adding…", remove_labels: "Removing…", add_assignees: "Assigning…", remove_assignees: "Removing…" };
/** An action with no words here is over once done, so its row has nothing to say (`outcomeOver`). */
const DONE: Partial<Record<Action, { text: string; tone: Tone }>> = {
  approve: { text: "Approved", tone: "approved" }, open: { text: "Opened", tone: "muted" }, merge: { text: "Merged", tone: "merged" },
  add_reviewers: { text: "Reviewers asked", tone: "muted" }, auto_merge: { text: "Auto-merge on", tone: "muted" }, ready: { text: "Ready for review", tone: "muted" },
  send_fix: { text: "Fix sent to its agent", tone: "muted" },
  rerun_checks: { text: RERUN_DONE, tone: "muted" },
  set_queue: { text: "Opened", tone: "muted" }, dequeue: { text: "Removed from merge queue", tone: "muted" }, fast_track: { text: "Added to merge queue", tone: "muted" },
  retarget: { text: "Retargeted", tone: "muted" },
  draft: { text: "Back to draft", tone: "muted" }, auto_merge_off: { text: "Auto-merge off", tone: "muted" },
  remove_reviewers: { text: "Review request taken back", tone: "muted" }, unretarget: { text: "Base restored", tone: "muted" },
  unapprove: { text: "Approval taken back", tone: "muted" },
};
/**
 * Whether a read is older than what the page already holds (invariant `merged-stays-merged`): the same worker answered
 * it before. A slow reply landing after a click's would put the row back as it was and offer the action again.
 */
export function olderView(next: Pick<PrInboxView, "turn">, had: Pick<PrInboxView, "turn"> | undefined): boolean {
  return Object.entries(next.turn ?? {}).some(([boot, n]) => n < (had?.turn?.[boot] ?? 0));
}
/** The row's word while an action runs or after it ran: it replaces the section's word in place. */
export function outcomeWord(o: Outcome): { text: string; tone: Tone; running: boolean } {
  if (o.phase === "running") return { text: o.held ? english("prs.steady.heldWord") : RUNNING[o.action], tone: "muted", running: true };
  if (o.phase === "failed") return { text: o.reason ?? "Failed", tone: "danger", running: false };
  // A merge that went into the repository's merge queue says so, never "Merged" (invariant 829).
  if (o.action === "merge" && o.queued) return { text: "Added to merge queue", tone: "muted", running: false };
  if (o.action === "merge" && o.requested) return { text: "Merge requested", tone: "muted", running: false };
  return { ...(DONE[o.action] ?? { text: "Done", tone: "muted" }), running: false };
}
/**
 * Whether a done outcome has nothing left to say (invariant 1234): the PR joined its queue, and the row now reads as
 * queued, so the queue's own line, its link and the row's button show instead of "Added to merge queue". A label or
 * an assignee changes nothing the row asks for, so its own button is back at once (invariant 1468).
 */
export const outcomeOver = (o: Outcome, row: Pick<Row, "section" | "word"> | undefined): boolean =>
  o.phase === "done" && (tagsPr(o.action) || (o.action === "merge" && !!o.queued || o.action === "fast_track") && row?.section === "merging" && !!row.word.queue);
/** What the row's own action is called on its button (the section's primary words). */
const ACTION_LABEL: Record<Action, string> = { approve: "Approve", open: "Open", merge: "Merge", add_reviewers: "Add reviewers", auto_merge: "Auto-merge", ready: "Ready for review", send_fix: "Send fix", rerun_checks: RERUN_SHORT, set_queue: "Set merge queue…", dequeue: "Remove from merge queue", fast_track: "Fast-track", retarget: "Retarget", draft: "Draft", auto_merge_off: "Auto-merge off", remove_reviewers: "Remove reviewers", unretarget: "Restore base", unapprove: "Take back approval", add_labels: "Add labels", remove_labels: "Remove labels", add_assignees: "Assign", remove_assignees: "Unassign" };
/**
 * The row's action cell while an action runs or after it ran. The row's word already says what is happening
 * (`outcomeWord`), so the cell never says it again: running, the button keeps its own name and spins; done, the cell
 * only marks it (an empty label: the icon, with the word for a screen reader).
 */
export function outcomeButton(o: Outcome): { label: string; spinning: boolean } {
  if (o.phase === "running") return { label: ACTION_LABEL[o.action], spinning: true };
  if (o.phase === "failed") return { label: "Retry", spinning: false };
  return { label: "", spinning: false };
}

// ---------- batches: the bar, pr_batch and the row's own button ----------

export type Refusal = { key: string; why: string };
/** What one action does with some PRs: the runs in order (merges base first, each pinned to the head shown), and what it refuses and why. */
/** `reviewers`: whom an add_reviewers run asks (the pick, else the row's own preset, invariant 395). */
export type BatchPlan = { action: BatchKind; runs: { key: string; head: string; reviewers?: string[] }[]; refused: Refusal[]; first: string[] };
/** Why a row with nobody to suggest is left out of an Add reviewers with no pick. */
export const NOBODY_TO_ASK = "nobody to suggest: pick reviewers";

const bareLogin = (login: string) => login.replace(/^@/, "").toLowerCase();
/** What a refusal says Follow-up can't do on a forge yet (`FORGE_ACTIONS`), as "...where Follow-up can't <verb> yet". */
const UNBUILT_VERB: Partial<Record<BatchKind, string>> = { merge: "merge", approve: "approve", auto_merge: "turn on auto-merge", auto_merge_off: "turn off auto-merge",
  ready: "mark it ready", draft: "mark it as a draft", add_reviewers: "ask reviewers", remove_reviewers: "take back a review request", send_fix: "send a fix", unapprove: "take an approval back", rerun_checks: "rerun checks", dequeue: "remove it from a merge queue", fast_track: "fast-track it", retarget: "retarget it", unretarget: "retarget it" };
const NEEDS_WRITE = "needs write access to the repository";
export function refuseWhy(action: BatchKind, r: Row, picked?: readonly string[]): string | null {
  const p = r.pr;
  if (p.state !== "OPEN") return "already merged";
  if (!forgeActs(p.repo, action)) return `is on ${forgeOf(p.repo) === "gitlab" ? "GitLab" : "GitHub"}, where Follow-up can't ${UNBUILT_VERB[action] ?? ACTION_LABEL[action].toLowerCase()} yet`;
  const theirs = `someone else's ${abbrOf(p.repo)}`;
  switch (action) {
    case "merge":
      if (!r.mine) return theirs;
      if (p.baseMerged) return english("prs.baseMerged.refused");
      if (p.queue?.kind === "other") return "merges another way here";
      if (labelQueue(p.queue)) return joinable(p) ? inQueue(inboxQueueState(p, Date.now())) ? "already in the merge queue" : null
        : p.draft ? "draft" : p.checks.state === "failed" ? "checks failed" : p.mergeable === "conflicts" ? "conflicts" : !p.canMerge ? "waits on maintainers" : "changes requested";
      if (r.section === "ready" && p.decision !== "required" || r.primary?.action === "merge") return null;
      return p.draft ? "draft" : p.checks.state === "failed" ? "checks failed" : p.mergeable === "conflicts" ? "conflicts" : p.checks.state === "running" ? "checks running" : !p.canMerge ? "waits on maintainers" : p.decision === "changes" ? "changes requested" : p.decision === "required" ? "needs review" : "not ready";
    case "approve":
      if (r.mine) return `your own ${abbrOf(p.repo)}`;
      // Nothing written is sent or dropped behind the developer's back (invariant 385): Submit review sends it.
      if (r.reviewing) return unsentWhy(r.reviewing);
      return r.section === "review" ? null : "already reviewed";
    case "auto_merge":
      if (!r.mine) return theirs;
      if (blockedByDesign(p.queue)) return "merges through a queue";
      return p.autoMerge ? "already on" : p.draft ? "draft" : r.section === "ready" || r.primary?.action === "merge" ? "ready now" : null;
    case "ready":
      if (!r.mine) return theirs;
      return p.draft ? null : "not a draft";
    case "add_reviewers":
      if (!r.mine) return theirs;
      if (!canAsk(p)) return "can't request reviews here";
      if (p.draft) return "draft";
      // The pane's Add (invariant 376) asks the people picked beside those already there; only a pick of nobody new is refused.
      // GitHub lists a team as @org/team and the picker sends org/team, so both sides drop the @ before comparing.
      if (picked?.length) return picked.every(l => p.reviewers.some(x => x.state === "waiting" && bareLogin(x.login) === bareLogin(l))) ? "already asked" : null;
      return hasReviewers(p) ? "has reviewers" : null;
    case "draft":
      if (!r.mine) return theirs;
      return p.draft ? "already a draft" : null;
    case "auto_merge_off":
      if (!r.mine) return theirs;
      return p.autoMerge ? null : "auto-merge is off";
    case "send_fix":
      // The queued message goes to the workspace's main agent; only the developer's own tracked PRs have one.
      if (!r.mine) return theirs;
      if (!p.workspace) return "not in a workspace";
      return p.repair ? null : "no fix queued";
    case "rerun_checks":
      // One rule for every surface (invariant 476): anyone's PR, given write access to its repository.
      return rerunBlock({ repo: p.repo, state: p.state, failed: p.checks.failed + (p.checks.cancelledNames?.length ?? 0), head: p.headSha, canWrite: p.canMerge });
    case "remove_reviewers":
      if (!r.mine) return theirs;
      return p.reviewers.some(x => x.state === "waiting") ? null : "no review requests";
    case "dequeue":
      // Remove from merge queue (invariant 829): the developer's own PR, in its repository's queue now.
      if (!r.mine) return theirs;
      if (!inQueue(inboxQueueState(p, Date.now()))) return "not in the merge queue";
      return labelQueue(p.queue) && p.queueAbove && !hasLabel(p.labels, p.queue.label) ? `in the queue with ${refOf(p.repo, p.queueAbove)}` : null;
    case "fast_track":
      // GitHub's queue only: Graphite fast-tracks from its own queue dialog (the menu opens it there instead).
      if (!r.mine) return theirs;
      if (p.queue?.kind === "graphite") return "Graphite fast-tracks from its queue dialog";
      // A label queue jumps the line by a second label, only where the developer named it (invariant 1235).
      if (labelQueue(p.queue)) {
        if (!p.queue.fast) return "its merge queue has no fast-track";
        if (hasLabel(p.labels, p.queue.fast)) return "already fast-tracked";
        if (p.queueAbove && !hasLabel(p.labels, p.queue.label)) return `in the queue with ${refOf(p.repo, p.queueAbove)}`;
        return inQueue(inboxQueueState(p, Date.now())) ? null : r.section === "ready" && r.primary?.action === "merge" ? null : "not ready";
      }
      if (p.queue?.kind !== "github") return "no merge queue";
      if (r.parent) return "waits on the PRs below it";
      return r.section === "ready" ? null : inQueue(inboxQueueState(p, Date.now())) ? "already in the merge queue" : "not ready";
    case "retarget":
      // Invariant 1014: only a PR whose base is a merged PR's branch, moved to where that PR merged.
      if (!r.mine) return theirs;
      if (!p.canMerge) return "waits on maintainers";
      return p.baseMerged ? null : english("prs.baseMerged.notMerged");
    case "add_labels": case "remove_labels":
      if (!p.canMerge) return NEEDS_WRITE;
      // A label that joins the merge queue is a merge (invariant 1234): Merge and Remove from merge queue do that, with their own checks.
      return picked && queueLabelIn(p.queue, picked) ? english("prs.add.queueLabel") : null;
    case "add_assignees": case "remove_assignees": return p.canMerge ? null : NEEDS_WRITE;
    case "unretarget":
      // Retarget's Undo: the worker checks it has the branch this PR left (its own write), else refuses there.
      return r.mine ? null : theirs;
    case "unapprove":
      // Approve's Undo on GitLab (invariant 409): only the developer's own approval, which the page's write shows at once.
      if (r.mine) return `your own ${abbrOf(p.repo)}`;
      return p.yourReview?.state === "approved" ? null : "not approved by you";
  }
}

/** Whether a batch acts once per stack, on the top PR it reaches: a merge, and a label queue's fast-track. */
export const mergesStack = (action: BatchKind, prs: readonly (InboxPr | undefined)[]): boolean => action === "merge" || action === "fast_track" && prs.some(p => labelQueue(p?.queue));
/** The plan for one batch action on these keys (unknown keys are refused). */
export function batchPlan(action: BatchKind, keys: readonly string[], inbox: Pick<Inbox, "rows" | "stacks">, picked?: readonly string[]): BatchPlan {
  const refused: Refusal[] = []; const take: Row[] = []; const first: string[] = [];
  for (const key of [...new Set(keys)]) {
    const r = inbox.rows.get(key);
    if (!r) { refused.push({ key, why: "not on the page" }); continue; }
    const why = refuseWhy(action, r, picked) ?? (action === "add_reviewers" && !picked?.length && !r.preset ? NOBODY_TO_ASK : null);
    if (why) refused.push({ key, why }); else take.push(r);
  }
  // Fast-track in a label queue is that merge with a second label, so it takes the same PRs (invariant 1235.2).
  if (mergesStack(action, take.map(r => r.pr))) {
    // Each stack merges from its base: a taken PR brings its open parents along, in order.
    const chosen = new Set(take.map(r => r.key));
    for (const r of take) {
      const s = inbox.stacks.get(r.key); if (!s) continue;
      const open = s.prs.filter(p => p.state === "OPEN");
      // In a label queue a parent already queued stays as it is, unless each PR needs the fast-track label itself.
      for (const p of open.slice(0, open.findIndex(p => prKey(p) === r.key))) if (!(labelQueue(p.queue) && inQueue(inboxQueueState(p, Date.now())) && !(action === "fast_track" && p.queue.every && p.queue.fast && !hasLabel(p.labels, p.queue.fast))) && !chosen.has(prKey(p))) { chosen.add(prKey(p)); first.push(prKey(p)); }
    }
    const order = (key: string) => { const s = inbox.stacks.get(key); return [s?.id ?? key, s ? s.prs.findIndex(p => prKey(p) === key) : 0] as const; };
    const runs = [...chosen].sort((a, b) => { const [sa, ia] = order(a); const [sb, ib] = order(b); return sa === sb ? ia - ib : sa.localeCompare(sb); });
    return { action, runs: runs.map(key => ({ key, head: inbox.rows.get(key)?.pr.headSha ?? "" })), refused, first };
  }
  if (action === "dequeue") {
    const chosen = new Set(take.flatMap(r => leavesWith(r.pr, inbox.stacks).map(prKey)));
    // The top of each stack first, whatever order they were asked for in (the Undo of a join names the lowest first).
    const height = (key: string) => inbox.stacks.get(key)?.prs.findIndex(p => prKey(p) === key) ?? 0;
    return { action, runs: [...chosen].sort((a, b) => height(b) - height(a)).map(key => ({ key, head: inbox.rows.get(key)?.pr.headSha ?? "" })), refused, first };
  }
  if (action === "add_reviewers") return { action, runs: take.map(r => ({ key: r.key, head: r.pr.headSha, reviewers: picked?.length ? [...picked] : r.preset!.reviewers.map(x => x.login) })), refused, first };
  return { action, runs: take.map(r => ({ key: r.key, head: r.pr.headSha })), refused, first };
}

/**
 * What pressing `action` on this PR would do now, as one comparable string: the PRs it runs on in order (a merge brings
 * the ones under it), each at its head and base, whom it asks, or why it is refused. A press held on the kept list runs
 * only when this is the same in the server's read (a-click-draws-in-its-frame).
 */
export function offerOf(action: BatchKind, key: string, inbox: Pick<Inbox, "rows" | "stacks">, picked?: readonly string[]): string {
  const { runs, refused } = batchPlan(action, [key], inbox, picked);
  return JSON.stringify([runs.map(r => [r, inbox.rows.get(r.key)?.pr.baseRef]), refused]);
}

/** The No reviewers yet card's own button (invariant 395): every row on it that has someone to ask, in the card's order. */
export const sectionAsks = (section: Pick<Section, "rows">) => section.rows.filter(r => r.preset && refuseWhy("add_reviewers", r) === null).map(r => r.key);

export type BatchAction = { action: "merge" | "approve" | "auto_merge" | "add_reviewers" | "send_fix" | "rerun_checks"; label: string; keys: string[]; refused: Refusal[]; first: string[] };
const BAR_LABEL = { merge: "Merge", approve: "Approve", auto_merge: "Auto-merge", add_reviewers: "Add reviewers", send_fix: "Send fix", rerun_checks: "Rerun checks" } as const;
/** The batch bar's buttons for a selection: each counts the PRs it applies to (a merge's parents included). */
export function batchOf(selected: readonly string[], inbox: Pick<Inbox, "rows" | "stacks">): BatchAction[] {
  return (["merge", "approve", "auto_merge", "add_reviewers", "send_fix", "rerun_checks"] as const).map(action => {
    const plan = batchPlan(action, selected, inbox);
    const keys = plan.runs.map(r => r.key).filter(k => !plan.first.includes(k));
    return { action, label: `${BAR_LABEL[action]} ${plan.runs.length}`, keys, refused: plan.refused, first: plan.first };
  }).filter(b => b.keys.length);
}

/** A refusal's reason as the batch bar says it: whose PR in a word ("not yours", "yours"), else its own words. */
const shortWhy = (why: string) => /^someone else's \w+$/.test(why) ? "not yours" : /^your own \w+$/.test(why) ? "yours" : why.replace(/^is /, "");
/**
 * The PRs an action skips, each reason said once after its PRs: "Auto-merge skips #318, #2215 (not yours)",
 * "Approve skips #2201 (yours), #2210 (already reviewed)".
 */
export function refusedLine(b: Pick<BatchAction, "action" | "refused">): string | null {
  if (!b.refused.length) return null;
  const groups = new Map<string, string[]>();
  for (const r of b.refused) { const why = shortWhy(r.why); groups.set(why, [...(groups.get(why) ?? []), prRef(r.key)]); }
  return `${BAR_LABEL[b.action as keyof typeof BAR_LABEL] ?? b.action} skips ${[...groups].map(([why, refs]) => `${refs.join(", ")} (${why})`).join(", ")}`;
}

/** Rows shown before Load more. */
export const PREVIEW = PAGE.preview;
/** What a section takes on the desktop list besides its rows, a row, and Show all's line (px, about). */
const CARD_PX = 52, ROW_PX = 49, FOLD_PX = 36;
/**
 * The rows each folded section shows on a desktop list `height` px tall: five, and where the window has room for more
 * (a 2560 one), the sections from the top take it, so rows aren't behind Show all over an empty half page.
 */
export function previews(sections: readonly { id: string; folded: boolean; rows: readonly unknown[] }[], height: number): ReadonlyMap<string, number> {
  const open = sections.filter(s => !s.folded);
  const drawn = (n: number, shown: number) => foldHides(n, shown) ? shown * ROW_PX + FOLD_PX : n * ROW_PX;
  let room = height - sections.length * CARD_PX - open.reduce((sum, s) => sum + drawn(s.rows.length, PREVIEW), 0);
  return new Map(open.map(s => {
    const n = s.rows.length;
    let shown = Math.min(PAGE.size, PREVIEW + (foldHides(n, PREVIEW) ? Math.max(0, Math.floor(room / ROW_PX)) : 0));
    if (!foldHides(n, shown)) shown = n; // drawn whole, so the rows a press may land on are the ones on screen
    room -= drawn(n, shown) - drawn(n, PREVIEW);
    return [s.id, shown];
  }));
}

// ---------- the pane ----------

/** The merge state's word in the pane head: what blocks it, in plain words. `refreshing`: a read that brings this row is out right now, so an unknown one is `checking` (a spinner). */
export function mergeState(r: Row, now = Date.now(), refreshing = false): { text: string; tone: Tone; checking?: true } {
  const p = r.pr;
  if (p.state === "MERGED") return { text: "Merged", tone: "merged" };
  // Its place in the merge queue, or why the queue let it go (invariant 829): the pane head and the hover preview.
  const queue = inboxQueueState(p, now);
  if (queue) return queueWords(queue);
  // The pane head says what the row says: a merge would land in a dead branch (invariant 1014).
  if (p.baseMerged) return { text: baseMergedStatus(p.baseMerged, p.repo), tone: "warning" };
  // Merge N's scope takes the PRs below it, so a ready row's word says what its button does, not that it's blocked.
  if (r.section === "ready" && p.queue?.kind === "other") return { text: otherWords(p.queue, p.queueCheck).text, tone: "muted" };
  if (r.parent && r.section === "ready" && r.primary?.action === "merge" && !inQueue(inboxQueueState(r.parent, now))) return { text: `Merges ${refOf(r.parent.repo, r.parent.number)} first`, tone: "approved" };
  // Its own blocker first (a review it still needs), then the PR below it.
  if (r.parent && stackReady(p)) return { text: `Waits on ${refOf(r.parent.repo, r.parent.number)} below it`, tone: "muted" };
  if (p.draft) return { text: "Draft", tone: "muted" };
  if (p.mergeable === "conflicts") return { text: "Conflicts with the base branch", tone: "danger" };
  if (p.checks.state === "failed") return { text: `${p.checks.failed} check${p.checks.failed === 1 ? "" : "s"} failed`, tone: "danger" };
  if (p.checks.state !== "running" && p.checks.cancelledNames?.length) return { text: `${p.checks.cancelledNames.length} check${p.checks.cancelledNames.length === 1 ? "" : "s"} cancelled`, tone: "warning" };
  if (p.decision === "changes") return p.answered ? { text: waitingOnWords(reviewerOf(p, "changes") ?? ""), tone: "muted" } : { text: reviewWords(p, r.me), tone: "warning" };
  const merge = mergeGlyph(p);
  if (behindOnly(p)) return { text: merge.words, tone: merge.tone };
  if (!p.canMerge) return { text: "Waits on its maintainers", tone: "muted" };
  if (reviewBlocks(p)) return { text: reviewWords(p, r.me), tone: "muted" };
  const why = blockReason(p);
  if (why) return { text: why, tone: "muted" };
  if (p.checks.state === "running") return { text: "Checks running", tone: "muted" };
  if (p.mergeable === "clean" && (p.decision === "approved" || p.decision === "none")) return { text: "Ready to merge", tone: "approved" };
  if (p.decision === "required") return { text: reviewWords(p, r.me), tone: "muted" };
  if (p.decision === "unknown" && p.basePr) return { text: `Waits on ${refOf(p.repo, p.basePr)} below it`, tone: "muted" };
  if (mergeUnknown(p) && refreshing) return { text: english("prs.mergeChecking"), tone: "muted", checking: true };
  return { text: merge.words, tone: merge.tone };
}

/** A stack rail row's pill, in plain words. */
/**
 * The word a narrow row (pane open, phone) shows: muted words repeat their section there and are left out, except one
 * that names the open PR below it (`... after #N`, `Waits on #N`): the section doesn't say the order. A running action's word always shows.
 */
export function narrowWord(row: Pick<Row, "word" | "parent">, running: boolean): Row["word"] | null {
  const w = row.word;
  if (!w.text) return null;
  if (running || w.tone !== "muted" || w.queue) return w;
  return row.parent && w.text.includes(refOf(row.parent.repo, row.parent.number)) ? w : null;
}

/** A stack rail's rows, head first: a PR, or one row standing for a run of merged PRs (invariant 488). */
export type RailItem = { kind: "pr"; pr: InboxPr } | { kind: "merged"; count: number; expanded: boolean };

/** Merged PRs fold from this many in a row; one alone keeps its own row, as tall as the fold would be. */
export const RAIL_FOLD_MIN = 2;

/**
 * The rail's rows (invariant 488, `a-stack-folds-its-merged-prs`), head at the top: each run of at least
 * `RAIL_FOLD_MIN` merged PRs is one "N merged" row where the run sits, open PRs and the trunk as they are. The PR on
 * screen is never folded away: it splits its run. `expanded` draws every PR, with the run's row on top to fold it again.
 */
export function railItems(prs: readonly InboxPr[], current: string, expanded: boolean): RailItem[] {
  const out: RailItem[] = []; const top = [...prs].reverse();
  for (let i = 0; i < top.length;) {
    const run: InboxPr[] = [];
    while (i + run.length < top.length && top[i + run.length]!.state === "MERGED" && prKey(top[i + run.length]!) !== current) run.push(top[i + run.length]!);
    if (run.length >= RAIL_FOLD_MIN) {
      out.push({ kind: "merged", count: run.length, expanded });
      if (expanded) for (const pr of run) out.push({ kind: "pr", pr });
      i += run.length;
    } else { out.push({ kind: "pr", pr: top[i]! }); i++; }
  }
  return out;
}

export function railPill(p: InboxPr, parent: InboxPr | null, now = Date.now()): { text: string; tone: Tone } {
  if (p.state === "MERGED") return { text: "Merged", tone: "merged" };
  // In a queue it says what the row says, never "Ready to merge" beside it (invariant 829).
  const queue = inboxQueueState(p, now);
  if (queue && inQueue(queue)) return queueWords(queue);
  // On a merged PR's branch (invariant 1014): what the rail's Retarget fixes, above every other state.
  if (p.baseMerged) return { text: baseMergedStatus(p.baseMerged, p.repo), tone: "warning" };
  if (p.draft) return { text: "Draft", tone: "muted" };
  if (p.threads.fromOthers && p.threads.total > p.threads.resolved) return { text: "Unresolved comments", tone: "warning" };
  if (p.checks.state === "failed") return { text: "Checks failed", tone: "danger" };
  if (!p.reviewers.length && p.decision === "required") return { text: "No reviewers", tone: "muted" };
  if (parent && parent.state === "OPEN") return p.decision === "approved" || p.decision === "none" ? { text: `Ready · after ${refOf(parent.repo, parent.number)}`, tone: "approved" } : { text: `Waits on ${refOf(parent.repo, parent.number)}`, tone: "muted" };
  if (p.decision === "unknown" && p.basePr) return { text: `Waits on ${refOf(p.repo, p.basePr)}`, tone: "muted" };
  if ((p.decision === "approved" || p.decision === "none") && p.mergeable === "clean") return p.queue?.kind === "other" ? { text: otherWords(p.queue, p.queueCheck).text, tone: "muted" } : { text: "Ready to merge", tone: "approved" };
  return { text: "In review", tone: "muted" };
}

/** Needs your review's count for the sidebar: muted, amber once one has waited over a day. Hidden on the page, it counts nothing. */
export function reviewCount(inbox: Pick<Inbox, "sections">, now: number): { count: number; overDay: boolean } {
  const rows = inbox.sections.find(s => s.id === "review" && !s.hidden)?.rows ?? [];
  return { count: rows.length, overDay: rows.some(r => now - r.pr.pushedAt > RECENT_MS) };
}

// ---------- search (invariant 379) ----------

/** What the page's search reads on a row: its title, number, author, repository and connected workspace's name. */
export function prSearchFields(r: Row) {
  const p = r.pr;
  return [
    { label: "Title", text: p.title, shown: true },
    { label: "Number", text: `${refOf(p.repo, p.number)} ${p.number}`, shown: true },
    { label: "Author", text: `${p.author.name} ${p.author.login}`, shown: true },
    { label: "Repository", text: p.repo, shown: true },
    { label: "Workspace", text: p.workspaceTitle ?? "", shown: false },
  ];
}

/**
 * The page's "/" search and pr_inbox's `query` (invariant 379): every section keeps the rows that match, in its own
 * order, and counts them. One matcher, Home's (`filterItems`, `tokenMatch`). No query: the inbox as it was.
 */
export function searchInbox(inbox: Inbox, query: string): Inbox {
  if (!query.trim()) return inbox;
  const found = filterItems([...inbox.rows.values()], prSearchFields, query) ?? [];
  const hits = new Set(found.map(h => h.item.key));
  const matchedBy = new Map(found.flatMap(h => h.hit.via ? [[h.item.key, `${h.hit.via.label} · ${h.hit.via.text}`] as const] : []));
  return { ...inbox, matchedBy, sections: inbox.sections.map(s => {
    const rows = s.rows.filter(r => hits.has(r.key));
    return { ...s, rows, count: rows.length };
  }) };
}

/**
 * The section cards the page draws: the focused one alone; else every built-in section with PRs and every custom one
 * (even empty: its card says why), unless hidden. All is the sections column's, never a card unless focused, so a
 * search draws each hit once (invariant 379); while searching, a section with no match isn't drawn.
 */
export function drawnSections(inbox: Pick<Inbox, "sections">, focus: string | null, query: string): Section[] {
  if (focus) return inbox.sections.filter(s => s.id === focus);
  const typed = !!query.trim();
  return inbox.sections.filter(s => !s.hidden && s.id !== "all" && (typed ? s.count > 0 : !s.custom ? s.count > 0 : true));
}

// ---------- pr_inbox: what an agent reads ----------

/** Rows per section in pr_inbox's answer; the rest is a count (every-tool-reply-is-bounded). */
export const AGENT_ROWS = 25;
/** pr_inbox's answer: each section with each PR's key, url, word, status words and the pr_batch actions it takes. */
/** buildInbox's input from a read of the page, with the reviewer lists the read carries (invariant 395). */
export const inboxInputOf = (v: PrInboxView, now: number): InboxInput => ({ prs: v.prs, logins: v.logins, now, seen: v.seen, sections: v.sections, customKeys: v.customKeys, customErrors: v.customErrors,
  ...(v.reviewers ? { reviewers: v.reviewers } : {}), ...(v.lastAsked ? { lastAsked: v.lastAsked } : {}), ...(v.reviews ? { reviews: v.reviews } : {}) });

export function inboxForAgent(v: PrInboxView, now: number, query?: string) {
  const q = query?.trim() ? query.trim() : undefined;
  const inbox = searchInbox(buildInbox(inboxInputOf(v, now)), q ?? "");
  return {
    noun: inbox.noun.Many, ...(q ? { query: q } : {}), logins: v.logins, readAt: v.at ? new Date(v.at).toISOString() : null, error: v.error,
    ...(v.waitUntil ? { githubWait: `GitHub limit low · updates again at ${new Date(v.waitUntil).toISOString()}` } : {}),
    // A custom section shows even when empty, with its filter and GitHub's refusal (invariant 375).
    sections: inbox.sections.filter(s => (s.count || s.custom) && s.id !== "all").map(s => ({
      id: s.id, name: s.name, count: s.count,
      ...(s.custom ? { filter: s.custom.filter, ...(s.filterError ? { filterError: s.filterError } : {}), ...(s.reading ? { reading: true } : {}) } : {}),
      prs: s.rows.slice(0, AGENT_ROWS).map(r => ({
        key: r.key, url: r.pr.url, ...(copyLinks(r.pr).github ? { graphiteUrl: copyLinks(r.pr).url } : {}), title: r.pr.title, author: r.pr.author.login, state: r.pr.state,
        word: r.word.text || null, status: statusGlyphs(r.pr, r.me).filter(g => !g.unknown).map(g => g.words),
        ...(r.stack ? { stack: `${r.stack.at} of ${r.stack.of}`, stackName: stackLabel(inbox.stacks.get(r.key)!.prs) } : {}),
        ...(r.pr.threads.total ? { threads: threadsWords(r.pr) } : {}),
        ...(s.id === "review" && r.pr.waitsSince ? { waitingForYouSince: new Date(r.pr.waitsSince).toISOString() } : {}),
        ...(r.pr.workspace ? { workspace: r.pr.workspace } : {}),
        ...(r.pr.workspaceTitle ? { workspaceTitle: r.pr.workspaceTitle } : {}),
        ...(r.reviewing ? { unsentReviewComments: r.reviewing } : {}),
        // unretarget is only Retarget's Undo, never a row's own action. Labels and assignees go on any PR where the developer may write (pr_batch says so), so no row repeats them.
        actions: BATCH_ACTIONS.filter(a => a !== "unretarget" && !tagsPr(a) && !refuseWhy(a, r)),
        ...(r.pr.repair ? { repair: r.pr.repair } : {}),
        // Whom add_reviewers without reviewers asks here (invariant 395); nobody: pass reviewers, as Pick reviewers... does.
        ...(!refuseWhy("add_reviewers", r) ? { addReviewers: r.preset ? { asks: r.preset.reviewers.map(x => x.login), from: presetWords(r.preset) } : { asks: [], from: `${NO_PRESET}: pass reviewers` } } : {}),
        ...(v.outcomes[r.key] ? { outcome: v.outcomes[r.key]!.result || v.outcomes[r.key]!.state } : {}),
      })),
      ...(s.count > AGENT_ROWS ? { more: s.count - AGENT_ROWS } : {}),
    })),
  };
}

/**
 * A PR body as the page's Markdown draws it: GitHub bodies mix in HTML, which the page never renders as HTML (invariant
 * 145's rule: no HTML). An `<img>` becomes a Markdown image (so it loads through follow.pr-image like any other), a
 * `<br>` a line break, comments go, `<details>` and `<summary>` stay for the parser's fold (invariant 374, a `<details>`
 * starting its own line), and any other tag is dropped with its words kept.
 */
export function bodyMarkdown(body: string): string {
  return body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/[ \t]*(<details\b[^>]*>)/gi, (_tag, open: string, at: number, all: string) => at === 0 || all[at - 1] === "\n" ? open : `\n${open}`)
    .replace(/<img\b[^>]*>/gi, tag => {
      const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
      const alt = /\balt\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1] ?? "Image";
      return src ? `![${alt.replace(/[[\]]/g, "")}](${src.replace(/&amp;/g, "&")})` : "";
    })
    // A link around an image (a review bot's "Fix with ..." button, invariant 490) stays its link: `[![alt](src)](href)`.
    .replace(/<a\b[^>]*?\bhref\s*=\s*["'](https?:\/\/[^"']+)["'][^>]*>((?:(?!<\/?a\b)[\s\S])*?)<\/a>/gi, (whole, href: string, inner: string) => {
      const words = inner.replace(/<\/?(?:picture|source|span|b|strong|i|em|sub|sup|kbd|code)\b[^>]*>/gi, "").trim();
      return /!\[[^\]]*\]\([^)]*\)/.test(words) && !/[\n[\]]/.test(words.replace(/!\[[^\]]*\]\([^)]*\)/g, "")) ? `[${words}](${href.replace(/&amp;/g, "&").replace(/[()\s]/g, c => encodeURIComponent(c))})` : whole;
    })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(?:p|div|span|sub|sup|picture|source|kbd|b|strong|i|em|code|a|h[1-6]|ul|ol|li|table|thead|tbody|tr|td|th)\b[^>]*>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ---------- the pane's conversation (review threads) ----------

/** Where a thread sits: "src/app.ts:42", or "src/app.ts - outdated" when its lines are gone. */
export function threadWhere(t: Pick<ReviewThread, "path" | "line" | "outdated">): string {
  if (t.line !== null && !t.outdated) return `${t.path}:${t.line}`;
  return t.outdated ? `${t.path} · outdated` : t.path;
}
const startedAt = (t: ReviewThread) => t.comments[0]?.at ?? 0;
/** The pane's order: open threads first, oldest first, then the resolved ones (folded on screen). */
export function conversation(threads: readonly ReviewThread[]): { open: ReviewThread[]; resolved: ReviewThread[] } {
  const by = (a: ReviewThread, b: ReviewThread) => startedAt(a) - startedAt(b);
  return { open: threads.filter(t => !t.resolved).sort(by), resolved: threads.filter(t => t.resolved).sort(by) };
}
/** Why GitHub would refuse this action on this thread, in plain words; null when it can run (a no-op resolve included). */
export function threadRefusal(t: ReviewThread, action: ThreadAction): string | null {
  if (action === "reply") return t.canReply ? null : "You can't reply on this thread.";
  if (action === "resolve") return t.resolved || t.canResolve ? null : "Only someone with write access can resolve this thread.";
  return !t.resolved || t.canUnresolve ? null : "Only someone with write access can unresolve this thread.";
}
/** The Conversation block's count: every thread of the PR, as its row counts them, also those that stand elsewhere on the page. */
export function conversationCount(threads: readonly ReviewThread[], total: number, reviews = 0): string {
  return [reviews ? `${reviews} ${reviews === 1 ? "review" : "reviews"}` : "", total ? threadsWords({ threads: { resolved: threads.filter(t => t.resolved).length, total, fromOthers: false } }) : ""].filter(Boolean).join(" · ") || "No comments";
}

/** Comments an agent reads per open thread, and the longest comment it reads whole (every-tool-reply-is-bounded). */
export const AGENT_THREAD_COMMENTS = 10;
export const AGENT_COMMENT_CHARS = 1500;
const clip = (s: string, n: number) => clipText(s, n);
/** pr_detail's threads: each open one with its newest comments (thread ids for pr_reply / pr_resolve), each resolved one a line. */
/** The verdict as the pane says it: "approved", "requested changes", "commented", "dismissed". */
export const REVIEW_STATE_WORDS: Record<SubmittedReview["state"], string> = { approved: "approved", changes_requested: "requested changes", commented: "commented", dismissed: "review dismissed" };
/** pr_detail's `reviews`: who sent which verdict when, and the words, bounded. */
export function reviewsForAgent(d: PrDetail) {
  return d.reviews.slice(-REVIEWS_PAGE).map(r => ({ author: r.author, state: r.state, at: new Date(r.at).toISOString(), body: clip(r.body, AGENT_COMMENT_CHARS), url: r.url }));
}
export function threadsForAgent(d: PrDetail) {
  const c = conversation(d.threads);
  return {
    open: c.open.map(t => {
      const shown = t.comments.slice(-AGENT_THREAD_COMMENTS);
      const earlier = t.comments.length - shown.length + t.more;
      return {
        id: t.id, where: threadWhere(t), canReply: t.canReply, canResolve: t.canResolve,
        comments: shown.map(x => ({ author: x.author, at: new Date(x.at).toISOString(), body: clip(x.body, AGENT_COMMENT_CHARS) })),
        ...(earlier ? { earlier } : {}),
      };
    }),
    resolved: c.resolved.map(t => ({ id: t.id, where: threadWhere(t), comments: t.comments.length + t.more })),
    ...(d.threadsCursor ? { more: d.threadsTotal - d.threads.length, threadsAfter: d.threadsCursor } : {}),
  };
}

/** A path as the files list draws it: the folder muted, then the name. */
export function fileName(path: string): { dir: string; name: string } {
  const i = path.lastIndexOf("/");
  return i < 0 ? { dir: "", name: path } : { dir: path.slice(0, i + 1), name: path.slice(i + 1) };
}
export type PatchLine = { kind: "hunk" | "context" | "add" | "del" | "note"; text: string; old: number | null; new: number | null };
/** A unified-diff patch as drawn lines, each with its old and new line numbers, cut at `max` (PATCH_LINES; the All view asks for more). */
export function patchLines(patch: string, max = PATCH_LINES): PatchLine[] {
  const out: PatchLine[] = [];
  let o = 0, n = 0;
  for (const raw of patch.split("\n")) {
    if (out.length >= max) break;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) { o = Number(hunk[1]); n = Number(hunk[2]); out.push({ kind: "hunk", text: raw, old: null, new: null }); continue; }
    const c = raw[0], text = raw.slice(1);
    if (c === "+") out.push({ kind: "add", text, old: null, new: n++ });
    else if (c === "-") out.push({ kind: "del", text, old: o++, new: null });
    else if (c === "\\") out.push({ kind: "note", text: raw.slice(2), old: null, new: null });
    else out.push({ kind: "context", text, old: o++, new: n++ });
  }
  return out;
}
/** One gutter cell of a patch line: its number, and whether it is drawn dimmed. */
export type GutterCell = { text: string; dim: boolean };
/**
 * A patch line's gutter. "two" (desktop) is old | new, as a unified diff reads: a context line shows both, a
 * removed line only its old number, an added line only its new one. "one" (a phone) is the new numbers, and a
 * removed line shows its old number dimmed, so one column never reads old and new as one sequence.
 */
export function patchGutter(l: PatchLine, layout: "two" | "one"): GutterCell[] {
  const cell = (n: number | null, dim = false): GutterCell => ({ text: n === null ? "" : String(n), dim });
  if (layout === "two") return [cell(l.old), cell(l.new)];
  return [l.kind === "del" ? cell(l.old, true) : cell(l.new)];
}
/** How many digits a gutter column needs for these lines (at least 1). */
export function gutterDigits(lines: PatchLine[], side: "old" | "new"): number {
  return Math.max(1, ...lines.map(l => String(l[side] ?? "").length));
}
/**
 * A diff line's hanging indent: how many columns its leading whitespace takes (a tab goes to the next `tab` stop),
 * and the rest, so a wrapped continuation lines up under the code, not the column's left edge. Past `cap` columns
 * the rest keeps its whitespace, so nothing of the line is lost. A blank line hangs nothing.
 */
export function hangingIndent(text: string, tab = 4, cap = Infinity): { columns: number; rest: string } {
  let col = 0, i = 0;
  for (; i < text.length; i++) {
    const ch = text[i];
    const next = ch === " " ? col + 1 : ch === "\t" ? (Math.floor(col / tab) + 1) * tab : -1;
    if (next < 0 || next > cap) break;
    col = next;
  }
  const rest = text.slice(i);
  return rest.trim() === "" ? { columns: 0, rest: "" } : { columns: col, rest };
}
/** The longest patch an agent reads whole (every-tool-reply-is-bounded); past it, `clipped`. */
export const AGENT_PATCH_CHARS = 20_000;
/** pr_detail's files: each changed file with its +/-, and how to page the rest. */
// ---------- the pane's facts column (invariant 376) ----------

const CHECK_ORDER: Record<PrCheck["state"], number> = { failed: 0, running: 1, passed: 2, skipped: 3 };
/** View all's list: failed first, then running, passed and skipped, each in GitHub's order. */
export const checksInOrder = (checks: readonly PrCheck[]) => checks.map((c, i) => [c, i] as const).sort((a, b) => CHECK_ORDER[a[0].state] - CHECK_ORDER[b[0].state] || a[1] - b[1]).map(([c]) => c);
/** Where View all opens when the pane hasn't every check: GitHub's Checks tab, GitLab's pipelines. */
export const checksUrl = (p: Pick<InboxPr, "repo" | "url">) => `${p.url}/${forgeOf(p.repo) === "gitlab" ? "pipelines" : "checks"}`;
/** The Checks line: "5 passed - 1 failed: lint - 2 running", or "No checks". */
export function checksWords(ck: InboxPr["checks"]): string {
  if (ck.state === "none") return "No checks";
  return [ck.passed && `${ck.passed} passed`, ck.failed && `${ck.failed} failed${ck.failedNames.length ? `: ${ck.failedNames.join(", ")}` : ""}`, ck.running && `${ck.running} running`].filter(Boolean).join(" · ");
}
/** A reviewer as the page names them: the developer is "You", never their own name (docs/prs.md). */
export const reviewerName = (r: Pick<InboxPr["reviewers"][number], "login" | "name" | "team">, me: readonly string[]) => !r.team && isMe(r.login, me) ? "You" : r.name ?? r.login;
export const reviewerWord = (s: ReviewState) => s === "approved" ? "approved" : s === "changes" ? "asked for changes" : s === "commented" ? "commented" : "requested";
/**
 * Edit on the developer's own open PR's description: the forge's editor, as a link (DESIGN.md phase 2a; editing in
 * place comes later). GitHub has no address for the editor itself, so it opens the PR, whose description has Edit;
 * GitLab's merge request has its edit page.
 */
export function editLink(r: { mine: boolean; pr: Pick<InboxPr, "state" | "url" | "repo"> }): { label: string; url: string } | null {
  if (!r.mine || r.pr.state !== "OPEN" || !r.pr.url) return null;
  const site = changeNoun([r.pr.repo]).site;
  return { label: `Edit on ${site}`, url: forgeOf(r.pr.repo) === "gitlab" ? `${r.pr.url}/edit` : r.pr.url };
}
/**
 * The pane's Merge when ready switch: the developer's own open, ready PR they may merge, or someone else's only while
 * it is on, so it can be turned off. Never on a PR in a merge queue, nor where only the queue may push to main (the
 * queue is what waits there, invariant 1234). A reviewer never sees a switch to auto-merge the author's PR.
 */
export const mergeWhenReadyShown = (r: Pick<Row, "mine" | "pr">, now = Date.now()) => r.pr.state === "OPEN" && !inQueue(inboxQueueState(r.pr, now)) && (!blockedByDesign(r.pr.queue) || r.pr.autoMerge) && !r.pr.draft && r.pr.canMerge && (r.mine || r.pr.autoMerge);
/** A row's second line on a wide row: who (left out on the developer's own PR), the repository on a mixed page, #N. */
export const rowSubLine = (row: Pick<Row, "mine" | "pr">, oneRepo: boolean, via?: string) => {
  const p = row.pr;
  return [via, row.mine ? "" : p.author.name, `${oneRepo ? "" : `${p.repo} `}${refOf(p.repo, p.number)}`].filter(Boolean).join(" · ");
};
/** A compact row's number: with a short repository name when the page mixes repositories ("web#318"). */
export const compactRef = (p: Pick<InboxPr, "repo" | "number">, oneRepo: boolean) => `${oneRepo ? "" : p.repo.split("/").pop()}${refOf(p.repo, p.number)}`;
/** The Reviewers block's Add: the developer's own open, ready PR, on a forge that can ask reviewers. */
export const canAddReviewers = (r: Pick<Row, "mine" | "pr">) => r.mine && r.pr.state === "OPEN" && !r.pr.draft && canAsk(r.pr) && forgeActs(r.pr.repo, "add_reviewers");
export type FoldedFact = { id: "checks" | "reviewers" | "linked" | "assignees" | "labels"; label: string; text: string };
/**
 * The facts column folded into lines under the head (narrow pane and phone): Checks - Reviewers - Linked - Assignees,
 * each one line that opens its block in place. A line that would say nothing (no checks, nothing linked, nobody
 * assigned) is left out; Reviewers always shows, since Add lives there, and where the developer may write (`edit`) so
 * do Assignees and Labels.
 */
export function foldedFacts(p: InboxPr, d: (Pick<PrDetail, "linked"> & Partial<Pick<PrDetail, "assignees">>) | undefined, me: readonly string[] = [], edit = false): FoldedFact[] {
  const out: FoldedFact[] = [];
  if (p.checks.state !== "none") out.push({ id: "checks", label: "Checks", text: checksWords(p.checks) });
  // "Dana requested" would say Dana asked: who is still awaited is their name alone.
  const who = p.reviewers.map(r => reviewerName(r, me).split(" ")[0] + (r.state === "waiting" ? "" : ` ${reviewerWord(r.state)}`));
  out.push({ id: "reviewers", label: "Reviewers", text: who.join(" · ") || "Nobody asked yet" });
  const linked = d?.linked ?? [];
  const lead = linked[0];
  if (lead) out.push({ id: "linked", label: "Linked", text: `${issueRef(lead)}${lead.title ? ` ${lead.title}` : ""}${linked.length > 1 ? ` · +${linked.length - 1}` : ""}` });
  const assigned = d?.assignees ?? [];
  if (assigned.length || edit && d) out.push({ id: "assignees", label: "Assignees", text: assigned.map(a => a.name ?? a.login).join(", ") || english("prs.add.nobody") });
  if (p.labels?.length || edit) out.push({ id: "labels", label: "Labels", text: p.labels?.join(", ") || english("prs.add.noLabels") });
  return out;
}
/**
 * A linked issue's state in sentence case, as every other label on the page ("In Progress" -> "In progress"); a word
 * in capitals (an acronym) keeps them.
 */
export const issueStateWord = (status: string | null) => status && status.replace(/(\s)([A-Z])([a-z]+)/g, (_m, sp: string, a: string, rest: string) => `${sp}${a.toLowerCase()}${rest}`);
/**
 * A linked issue's colour (DESIGN.md: colour carries meaning): done is green, everything else pending (muted). Never
 * the merged purple, which means a merged PR.
 */
export const issueTone = (t: PrIssue["tone"]): Tone => t === "done" ? "approved" : "muted";
/** The sheet's reviewers (a tracked PR's snapshot: logins only): each with a name where the detail read knows one, and whether they reviewed. */
export function sheetReviewers(r: { author?: string | null; requested: readonly string[]; teams: readonly string[]; reviewed: readonly string[]; complete: boolean } | undefined, d: { assignees?: readonly { login: string; name?: string }[]; threads?: readonly { comments: readonly { author: string; name?: string }[] }[] } | undefined): { login: string; name: string; state: "requested" | "reviewed"; team: boolean }[] {
  if (!r?.complete) return [];
  const names = new Map<string, string>();
  for (const a of d?.assignees ?? []) if (a.name) names.set(a.login.toLowerCase(), a.name);
  for (const t of d?.threads ?? []) for (const c of t.comments) if (c.name) names.set(c.author.toLowerCase(), c.name);
  const out: { login: string; name: string; state: "requested" | "reviewed"; team: boolean }[] = [];
  const seen = new Set<string>();
  const add = (login: string, state: "requested" | "reviewed", team: boolean) => {
    const k = `${team ? "team/" : ""}${login.toLowerCase()}`; if (seen.has(k)) return; seen.add(k);
    out.push({ login, name: team ? login : names.get(login.toLowerCase()) ?? login, state, team });
  };
  for (const l of r.requested) add(l, "requested", false);
  for (const t of r.teams) add(t, "requested", true);
  for (const l of r.reviewed) add(l, "reviewed", false);
  return out;
}
/** How an issue reads on screen: a GitHub issue as its `#N` (prRef), a Linear issue as its key. */
export const issueRef = (i: Pick<PrIssue, "kind" | "key">) => i.kind === "issue" ? prRef(i.key) : i.key;
/** pr_detail's facts: who is assigned, the issues it is about and every check on its head (the pane's facts column). */
export function factsForAgent(d: PrDetail) {
  return {
    assignees: d.assignees.map(a => a.login),
    linked: d.linked.map(i => ({ key: i.key, kind: i.kind, title: i.title, url: i.url, status: i.status })),
    checks: checksInOrder(d.checks).map(c => ({ name: c.name, state: c.state, ...(c.url ? { url: c.url } : {}) })),
    ...(d.checksTotal > d.checks.length ? { moreChecks: d.checksTotal - d.checks.length } : {}),
  };
}

export function filesForAgent(d: PrDetail) {
  return { files: d.files, ...(d.filesCursor ? { more: d.filesTotal - d.files.length, filesAfter: d.filesCursor } : {}) };
}
/** pr_patch's answer, bounded. */
export function patchForAgent(p: PrPatch) {
  if (!p.patch) return { key: p.key, path: p.path, patch: null, why: p.why };
  return p.patch.length > AGENT_PATCH_CHARS ? { key: p.key, path: p.path, patch: `${p.patch.slice(0, AGENT_PATCH_CHARS)}…`, clipped: true } : { key: p.key, path: p.path, patch: p.patch };
}
