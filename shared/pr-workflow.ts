import { rulesChanged } from "./rules-version";
import { z } from "zod";
import { noReviewers, repoKey } from "./reviewers";
import type { Pr } from "./model";
import { parsePrKey, repoOfKey } from "./forge";
import { lazySchema } from "./lazy-schema";

/**
 * How a repository ships PRs. "auto" picks Graphite only where Graphite is actually set up (the CLI on PATH, its
 * sign-in, and the repository initialised with `gt`); everywhere else it is plain GitHub, which is a full mode:
 * readiness, merge, auto-merge and base-branch stacks all come from GitHub itself.
 */
export const PR_WORKFLOWS = ["auto", "graphite", "github"] as const;
export type PrWorkflowSetting = typeof PR_WORKFLOWS[number];
export type PrWorkflow = Exclude<PrWorkflowSetting, "auto">;
export const prWorkflowSettingSchema = lazySchema(() => z.enum(PR_WORKFLOWS));
export const prWorkflowSchema = lazySchema(() => z.enum(["graphite", "github"]));

/** The same plain words Settings and onboarding show. The github hint never mentions Graphite. */
export const PR_WORKFLOW_LABELS: Record<PrWorkflowSetting, { label: string; hint: string }> = {
  auto: { label: "Auto", hint: "Works it out per repository from what's installed and how the repository is set up." },
  graphite: { label: "Graphite", hint: "Merge, merge when ready and stack readiness through Graphite. Needs the gt CLI signed in on this machine." },
  github: { label: "GitHub", hint: "Readiness, merge and auto-merge straight from GitHub. Stacks follow each PR's base branch." },
};
export const workflowName = (w: PrWorkflow) => w === "graphite" ? "Graphite" : "GitHub";

export const MERGE_METHODS = ["squash", "merge", "rebase"] as const;
export type MergeMethod = typeof MERGE_METHODS[number];
export const mergeMethodSchema = lazySchema(() => z.enum(MERGE_METHODS));
export const MERGE_METHOD_SHORT: Record<MergeMethod, string> = { squash: "Squash", merge: "Merge commit", rebase: "Rebase" };
export const MERGE_METHOD_LABELS: Record<MergeMethod, string> = { squash: "Squash and merge", merge: "Merge commit", rebase: "Rebase and merge" };

/**
 * How agents address review comments: Follow-up's built-in steps (read unresolved threads with gh, fix, push, reply
 * and resolve), or a named skill or slash command such as `/fix-pr`.
 */
export const reviewFixSchema = lazySchema(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("builtin") }),
  z.object({ kind: z.literal("command"), command: z.string().trim().regex(/^\/?[\w:.-]{1,80}$/, "Use a skill or command name such as /fix-pr.") }),
]));
export type ReviewFix = z.infer<typeof reviewFixSchema>;
export const BUILTIN_REVIEW_FIX: ReviewFix = { kind: "builtin" };
export const commandName = (fix: ReviewFix): string | null => fix.kind === "command" ? (fix.command.startsWith("/") ? fix.command : `/${fix.command}`) : null;

/**
 * What agents do with review comments (review-comment-wording-follows-the-setting): "reply" (the default, today's
 * behaviour) fixes, pushes, then replies to and resolves the threads it addressed; "fix" pushes the fix and leaves every
 * GitHub comment and thread to people, so no repair, hook or batch text asks for one; "off" sends no review-comment
 * repairs at all (the threads still show on the PR). With a custom command and "fix", a team's command can open a PR
 * against the feature branch instead.
 */
export const REVIEW_COMMENTS = ["reply", "fix", "off"] as const;
export type ReviewComments = typeof REVIEW_COMMENTS[number];
export const reviewCommentsSchema = lazySchema(() => z.enum(REVIEW_COMMENTS));
export const REVIEW_COMMENTS_LABELS: Record<ReviewComments, { label: string; hint: string }> = {
  reply: { label: "Fix and reply", hint: "Agents fix, push, then answer and close the threads they addressed on GitHub." },
  fix: { label: "Fix only", hint: "Agents push the fix. People write every GitHub comment and close threads." },
  off: { label: "Off", hint: "Follow-up sends no review-comment repairs. Threads still show on the PR." },
};
/** The words that would have an agent post or close a thread on GitHub; none may reach an agent under "fix". */
export const THREAD_REPLY_WORDS = /reply\/resolve|reply to each|reply and resolve|resolve (it|the|addressed)|unresolved|replies? to (the |each )?thread|pr_reply|pr_resolve/i;
/** What a "fix" agent is told instead, in words that don't name a reply (one home: shared/agent-text.mjs). */
export { FIX_ONLY_LINE } from "./agent-text.mjs";

/**
 * Who reviews and merges a repository's PRs. "team" (the default): the developer adds reviewers and merges, so
 * Follow-up asks for both. "none": the agent reviews and merges its own PRs once checks pass, so Follow-up never asks.
 */
export const REVIEW_MODES = ["team", "none"] as const;
export type ReviewMode = typeof REVIEW_MODES[number];
export const reviewModeSchema = lazySchema(() => z.enum(REVIEW_MODES));
/** One sentence per mode, said the same way everywhere: Settings, its menu and the undo bar. */
export const REVIEW_MODE_LABELS: Record<ReviewMode, { label: string; hint: string }> = {
  team: { label: "Team review", hint: "Follow-up asks you to add reviewers and to merge." },
  none: { label: "No review", hint: "The agent merges its own PRs once checks pass." },
};
/**
 * A repository's deploy check (Cloud Run): which production services to read and how their images name the commit
 * they were built from. Host settings only, never in the code (invariant public-code-carries-no-host-identifiers):
 * an agent sets it with set_pr_workflow. A repository without one has no deploy check.
 */
const word = /^[a-z][a-z0-9-]*[a-z0-9]$/;
export const deployConfigSchema = lazySchema(() => z.strictObject({
  /** The GCP project the production services run in. */
  gcpProject: z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/, "A GCP project ID, such as acme-prod."),
  /** The label every production service carries, as key=value (gcloud --filter metadata.labels.<key>=<value>). */
  serviceLabel: z.string().regex(/^[a-z][a-z0-9_-]*=[a-z0-9_-]+$/, "A label as key=value, such as app=shop."),
  /** Service names are <servicePrefix><role>-...; every role must have a ready service. */
  servicePrefix: z.string().regex(/^[a-z][a-z0-9-]*-$/, "A service name prefix ending in a hyphen, such as acme-shop-."),
  roles: z.array(z.string().regex(word)).min(1).max(20),
  /** Artifact Registry host and repository path: <registry>/<imagePath>/<image>@sha256:... */
  registry: z.string().regex(/^[a-z0-9-]+-docker\.pkg\.dev$/, "An Artifact Registry host, such as us-central1-docker.pkg.dev."),
  imagePath: z.string().regex(/^[a-z][a-z0-9-]*\/[a-z][a-z0-9_-]*$/, "project/repository, such as acme-prod/shop-images."),
  images: z.array(z.string().regex(word)).min(1).max(20),
  /** An env var the image bakes its commit into, besides the OCI revision label and GIT_SHA. */
  buildShaEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
}));
export type DeployConfig = z.infer<typeof deployConfigSchema>;

/** What the machine and the repository say, gathered without running gt. */
export type Detection = { gtInstalled: boolean; signedIn: boolean; path: string | null; initialised: boolean };
export function detect(d: Detection): { workflow: PrWorkflow; reason: string } {
  if (!d.gtInstalled) return { workflow: "github", reason: "Using GitHub. Graphite isn’t set up on this machine." };
  if (!d.signedIn) return { workflow: "github", reason: "Using GitHub. Graphite isn’t set up on this machine." };
  if (!d.path) return { workflow: "github", reason: "No local checkout to check; using GitHub" };
  if (!d.initialised) return { workflow: "github", reason: "Using GitHub. This repository isn’t set up for Graphite." };
  return { workflow: "graphite", reason: "Using Graphite. The gt CLI is signed in and this repository is initialised." };
}

export function resolveWorkflow(setting: PrWorkflowSetting, detected: PrWorkflow): PrWorkflow {
  return setting === "auto" ? detected : setting;
}
/**
 * What decides each repository's review mode in this process: the Review of the rule's workflows (`own` for
 * repositories under the developer's GitHub logins, `other` for the rest), the logins, and the Review of the workflow
 * picked for each repository (`repos`, and its id in `assigned`). The server fills it from pr-workflow.json before the
 * first engine tick, on every save and when the gh logins are read; the client fills it from `follow.reviewer-settings`.
 * Hot paths read it through `agentMerges`: a map lookup and a login compare, nothing more.
 */
export type ReviewRules = { own: ReviewMode; other: ReviewMode; logins: readonly string[]; repos: Readonly<Record<string, ReviewMode>>; assigned?: Readonly<Record<string, string>> };
let rules: ReviewRules = { own: "team", other: "team", logins: [], repos: {}, assigned: {} };
let noReviewVersion = 0;
const noReviewListeners = new Set<() => void>();
const sameMap = (a: Readonly<Record<string, string>> = {}, b: Readonly<Record<string, string>> = {}) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v);
const sameRules = (a: ReviewRules, b: ReviewRules) => a.own === b.own && a.other === b.other && a.logins.join() === b.logins.join() && sameMap(a.repos, b.repos) && sameMap(a.assigned, b.assigned);
/** Replaces the parts given; the rest stays. Logins and repository keys are lower-cased. */
export function setReviewRules(next: Partial<ReviewRules>): void {
  const merged: ReviewRules = {
    own: next.own ?? rules.own,
    other: next.other ?? rules.other,
    logins: next.logins ? [...new Set(next.logins.map(l => l.trim().toLowerCase()).filter(Boolean))].sort() : rules.logins,
    repos: next.repos ? Object.fromEntries(Object.entries(next.repos).map(([k, v]) => [repoKey(k), v])) : rules.repos,
    assigned: next.assigned ? Object.fromEntries(Object.entries(next.assigned).map(([k, v]) => [repoKey(k), v])) : rules.assigned,
  };
  if (sameRules(merged, rules)) return;
  rules = merged; noReviewVersion++; rulesChanged();
  for (const l of noReviewListeners) l();
}
export const reviewRules = (): ReviewRules => rules;
/** Tests and the old callers: exactly these repositories on a No review workflow, the rule and logins kept. */
export function setNoReviewRepos(repos: Iterable<string>): void { setReviewRules({ repos: Object.fromEntries([...repos].map(r => [repoKey(r), "none" as const])) }); }
/** For the client: re-render what computed Needs you when the rules change (useSyncExternalStore). */
export function onNoReviewRepos(listener: () => void): () => void { noReviewListeners.add(listener); return () => { noReviewListeners.delete(listener); }; }
export const noReviewReposVersion = () => noReviewVersion;
/** The repositories set to No review on the repository itself. */
export const noReviewRepoList = (): string[] => Object.entries(rules.repos).filter(([, m]) => m === "none").map(([r]) => r).sort();
/** Whether any repository can be No review: a rule's workflow is, or one is picked onto one. */
export const anyNoReview = (): boolean => rules.own === "none" || rules.other === "none" || Object.values(rules.repos).includes("none");
/** Whether the repository sits under one of the developer's GitHub logins (a user account, so never an org). */
export const isOwnRepo = (repo: string, logins: readonly string[] = rules.logins): boolean => { const owner = repoKey(repo).split("/")[0]; return !!owner && logins.includes(owner); };
/**
 * A repository's review mode and why: the workflow picked for it wins; else the rule's, by whether it sits under one
 * of the developer's logins. Pure over `r`, so the server's view and the client agree.
 */
export function reviewOf(repo: string, r: ReviewRules = rules): { mode: ReviewMode; from: "repo" | "own" | "other" } {
  const set = r.repos[repoKey(repo)];
  if (set) return { mode: set, from: "repo" };
  return isOwnRepo(repo, r.logins) ? { mode: r.own, from: "own" } : { mode: r.other, from: "other" };
}
const isNoReview = (repo: string) => reviewOf(repo).mode === "none";
export const repoReview = (repo: string): ReviewMode => reviewOf(repo).mode;
/**
 * Whether the agent merges this PR itself, so Follow-up never asks the developer to add reviewers or merge it and its
 * merge flags nobody. The PR's own register_pr answer wins (false hands a merge back even in a No review repository);
 * otherwise the repository's review mode decides. The ONE reader of `pr.agentMerges`: every consumer goes through it
 * (tests/review-mode.test.ts scans for direct reads). Invariant a-no-review-repo-never-asks-for-review-or-merge.
 */
export function agentMerges(pr: { repo: string; agentMerges?: boolean }): boolean {
  return pr.agentMerges ?? isNoReview(pr.repo);
}
/**
 * Whether an agent may put a label queue's label on this PR (invariant 1234.3, `agents-never-add-the-merge-label`): that
 * label is the merge, so only in a No review repository, and never on a PR handed back (register_pr agentMerges false).
 * Stricter than `agentMerges`: an agent's own word that it merges a PR doesn't unlock the label where a person merges.
 */
export const mayLabel = (pr: { repo: string; agentMerges?: boolean }): boolean => pr.agentMerges !== false && isNoReview(pr.repo);
/** Why an agent's merge is refused where a label merges the PR and a person decides that. */
export const AGENTS_ASK = "the merge queue's label merges it, and the developer merges here: ask them with needs_you";
/**
 * Who merges this PR. `maintainers`: the developer's GitHub permission in its repository is below WRITE
 * (`snapshot.maintainersMerge`), so neither they nor their agent can, whatever the review mode or register_pr says.
 * `agent`: `agentMerges`. Else `developer`, the only one Follow-up asks to add reviewers or merge.
 * Invariant a-pr-you-cant-merge-never-asks-you.
 */
export type Merger = "developer" | "agent" | "maintainers";
export function whoMerges(pr: { repo: string; agentMerges?: boolean; snapshot?: { maintainersMerge?: boolean } | null }): Merger {
  if (pr.snapshot?.maintainersMerge) return "maintainers";
  return agentMerges(pr) ? "agent" : "developer";
}
/** What a PR only its repository's maintainers can merge says in its sheet and to agents (merge plans); the sheet shows the repository just above it. */
export const maintainersLine = (repo: string): string => `Waits on ${repo}'s maintainers. Your GitHub access there can't merge it.`;
/** The PR row's fragment for it, the same words as the sheet and the header. */
export const MAINTAINERS_FRAGMENT = "Waits on maintainers";
/** The workspace's live line when every open PR waits on its maintainers: "Waiting on acme/registry's maintainers". */
export const maintainersWait = (repos: readonly string[]): string => { const all = [...new Set(repos.map(repoKey))]; return all.length === 1 ? `Waiting on ${repos.find(r => repoKey(r) === all[0])}'s maintainers` : "Waiting on the repositories' maintainers"; };
/** Whether Follow-up may ask the developer to add reviewers or merge this PR, and whether its merge flags them. */
export const developerMerges = (pr: Parameters<typeof whoMerges>[0]): boolean => whoMerges(pr) === "developer";
/** A PR in a No review repository whose register_pr said agentMerges false: Follow-up still asks about it. */
export const handsMergeBack = (pr: { repo: string; agentMerges?: boolean }): boolean => !agentMerges(pr) && isNoReview(pr.repo);

/**
 * The PRs that hand their merge back (`handsMergeBack`), for the client: it sees inbox rows by PR key, not the PRs, so
 * `agentMergesKey` needs them to keep "false wins". The client fills this from every inbox read.
 */
let handedBack: ReadonlySet<string> = new Set();
export function setHandedBackPrs(keys: Iterable<string>): void {
  const next = new Set(keys);
  if (next.size === handedBack.size && [...next].every(k => handedBack.has(k))) return;
  handedBack = next; noReviewVersion++; rulesChanged();
  for (const l of noReviewListeners) l();
}
/**
 * `agentMerges` for a PR known only by its key ("owner/name#123"): an inbox reason or a brief. The same rule, so an
 * add-reviewers ask leaves every client surface the moment the repository flips to No review, before the daemon's next
 * tick withdraws it, and comes back on Undo.
 */
export function agentMergesKey(prKey: string): boolean {
  return !!parsePrKey(prKey) && !handedBack.has(prKey) && isNoReview(repoOfKey(prKey));
}

/**
 * Whether a PR's "No reviewers" shows (the panel's PR rows, the PR sheet): an open PR without reviewers that someone
 * will be asked to review. A PR the agent merges itself never will, so the fragment would be noise there.
 * Surfaces read this, never `noReviewers` directly (tests/review-mode.test.ts).
 */
export const reviewersMissing = (pr: Pr): boolean => developerMerges(pr) && noReviewers(pr);

/**
 * One workspace's hook text covers every repository it touches: all off says nothing of review comments, any "fix"
 * repository keeps every reply out (a reply in the wrong repository is the harm), otherwise "reply".
 */
export function workspaceReviewComments(each: readonly ReviewComments[]): ReviewComments {
  if (each.length && each.every(r => r === "off")) return "off";
  return each.includes("fix") ? "fix" : "reply";
}

export const reviewFixLabel = (fix: ReviewFix) => fix.kind === "builtin" ? "Built-in steps" : commandName(fix)!;

/** What an agent's instructions depend on: the workspace's workflow and its review-fix command (null: built-in). */
/** What an agent is told it ships with: the repository's workflow, or "gitlab" for a GitLab project (agent-facing only; glab, never gh). */
export type AgentMode = PrWorkflow | "gitlab";
/**
 * `noReview`: every repository the workspace touches is No review. `noReviewRepos`: only some are (#796, invariant 818):
 * the agent text names them, so each repository keeps its own merge rule. `elsewhere`: the workspace's other
 * repositories whose workflow or review command differs from `mode`/`reviewFix`, named with their own. Both absent when
 * one rule covers every repository, so scopes.json and the hook text stay what they were.
 */
export type AgentWorkflow = {
  mode: AgentMode; reviewFix: string | null; noReview?: boolean; noReviewRepos?: string[];
  elsewhere?: { repo: string; mode: AgentMode; reviewFix: string | null }[];
  /** Absent: "reply". */ reviewComments?: ReviewComments;
  /** GitLab only, where no tool of Follow-up replies: the developer lets agents do it with glab. Absent: they may not. */ gitlabReplies?: true;
};

