import { z } from "zod";
import { repoKey } from "./reviewers";
import { LIKELY_LABELS_MAX, queueOthersSchema, mergeQueueSettingSchema, repoQueueSchema } from "./merge-queue";
import { forgeOf, repoSchema } from "./forge";
import {
  BUILTIN_REVIEW_FIX, commandName, deployConfigSchema, isOwnRepo, MERGE_METHOD_SHORT, mergeMethodSchema, PR_WORKFLOW_LABELS, prWorkflowSchema,
  prWorkflowSettingSchema, REVIEW_COMMENTS_LABELS, REVIEW_MODE_LABELS, reviewCommentsSchema, reviewFixSchema, reviewModeSchema, reviewRules, workflowName,
  type MergeMethod, type PrWorkflowSetting, type ReviewComments, type ReviewFix, type ReviewRules,
} from "./pr-workflow";
import { lazySchema } from "./lazy-schema";
import type { SettableStep } from "./pr-steps";

/**
 * Workflows: how a repository ships its PRs, as one named bundle (`pr-workflow.json` version 2). A workflow holds every
 * shipping setting that used to repeat per repository: the shipping tool (Auto, Graphite, GitHub), the merge method,
 * Review (Team review or No review), Review comments and the fix command. Each repository uses exactly one workflow:
 * the one picked for it, else the rule's (your own repositories, everything else). A repository that should differ
 * gets a workflow of its own (Duplicate, then edit); there are no per-field overrides. The deploy check stays per
 * repository, since it names that repository's services.
 *
 * 2026-12-05, the developer: two ways of working, "team review, merge by hand" for work and "agent does everything" for
 * their public repositories, set once per repository field by field (16 identical No review entries), and new
 * repositories always started on Team review.
 */
export const WORKFLOW_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const workflowSettings = {
  /** The shipping tool: "auto" picks Graphite where it's set up, else GitHub. */
  ship: lazySchema(() => prWorkflowSettingSchema.default("auto")),
  /** null: the repository's own default on GitHub. A method a repository doesn't allow falls back to that default. */
  mergeMethod: lazySchema(() => mergeMethodSchema.nullable().default(null)),
  review: lazySchema(() => reviewModeSchema.default("team")),
  reviewComments: lazySchema(() => reviewCommentsSchema.default("reply")),
  reviewFix: lazySchema(() => reviewFixSchema.default(BUILTIN_REVIEW_FIX)),
  /**
   * What agents may do on the developer's own pull requests without asking (shared/pr-steps.ts): only the steps the
   * developer set, each "agent" or "ask". Any other word or id, a newer version's too, is kept and allows nothing.
   */
  steps: lazySchema(() => z.record(z.string(), z.string()).optional().catch(undefined)),
};
export const workflowSchema = lazySchema(() => z.object({ id: z.string().regex(WORKFLOW_ID), name: z.string().trim().min(1).max(40), ...workflowSettings,
  /** Made by the developer's "Always in this repository" on a card: the repositories they said it in. Settings names them; it decides nothing. */
  answered: lazySchema(() => z.array(z.string()).optional().catch(undefined)) }));
export type Workflow = z.infer<typeof workflowSchema>;
export type WorkflowSettings = Omit<Workflow, "id" | "name" | "answered">;
/** Which workflow new repositories get: those under the developer's GitHub logins (`own`), and every other. */
export const workflowRuleSchema = lazySchema(() => z.object({ own: z.string(), other: z.string() }));
export type WorkflowRule = z.infer<typeof workflowRuleSchema>;
export const repoEntrySchema = lazySchema(() => z.object({
  /** Picked for this repository; absent: the rule's. */
  workflow: z.string().optional(),
  deploy: deployConfigSchema.optional(),
  /** The merge queue the developer set for it (invariant 829); absent: detected. Per repository, like the deploy check. */
  mergeQueue: mergeQueueSettingSchema.optional(),
}));
/** `plugin-data/follow-up/pr-workflow.json`, version 2. Version 1 (fields per repository) is moved on read (`parseConfig`). */
export const prWorkflowConfigSchema = lazySchema(() => z.object({
  version: z.literal(2),
  workflows: z.array(workflowSchema).min(1),
  rule: workflowRuleSchema,
  repos: z.record(z.string(), repoEntrySchema).default({}),
  /** The one-time review-fix seed ran (see server/pr-workflow.ts). */
  migratedAt: z.string().optional(),
}));
export type PrWorkflowConfig = z.infer<typeof prWorkflowConfigSchema>;

/** Version 1: one default plus fields per repository. Read only to move it (`fromV1`). */
const v1RepoSchema = lazySchema(() => z.object({
  workflow: prWorkflowSettingSchema.optional(), mergeMethod: mergeMethodSchema.optional(), reviewFix: reviewFixSchema.optional(),
  reviewComments: reviewCommentsSchema.optional(), review: reviewModeSchema.optional(), deploy: deployConfigSchema.optional(),
}));
export const v1ConfigSchema = lazySchema(() => z.object({
  version: z.literal(1).default(1),
  default: prWorkflowSettingSchema.default("auto"),
  reviewFix: reviewFixSchema.default(BUILTIN_REVIEW_FIX),
  reviewComments: reviewCommentsSchema.default("reply"),
  /** Only ever on an unreleased branch of 2.7 (No review in your own repos); read so such a file moves too. */
  review: z.enum(["team", "own", "none"]).default("team"),
  repos: z.record(z.string(), v1RepoSchema).default({}),
  migratedAt: z.string().optional(),
}));
export type V1Config = z.infer<typeof v1ConfigSchema>;

export const TEAM_REVIEW = "team-review";
export const AGENT_MERGES = "agent-merges";
/** Steps in one order, and none at all when nothing is set, so two workflows compare by what they hold. */
const stepsOf = (steps: WorkflowSettings["steps"]): Pick<WorkflowSettings, "steps"> => { const set = Object.entries(steps ?? {}).filter(([, v]) => v).sort(([a], [b]) => a < b ? -1 : 1); return set.length ? { steps: Object.fromEntries(set) } : {}; };
const settingsOf = (w: WorkflowSettings): WorkflowSettings => ({ ship: w.ship, mergeMethod: w.mergeMethod ?? null, review: w.review, reviewComments: w.reviewComments, reviewFix: w.reviewFix.kind === "builtin" ? BUILTIN_REVIEW_FIX : { kind: "command", command: w.reviewFix.command }, ...stepsOf(w.steps) });
export const sameSettings = (a: WorkflowSettings, b: WorkflowSettings): boolean => JSON.stringify(settingsOf(a)) === JSON.stringify(settingsOf(b));
const TEAM_SETTINGS: WorkflowSettings = { ship: "auto", mergeMethod: null, review: "team", reviewComments: "reply", reviewFix: BUILTIN_REVIEW_FIX };

/**
 * A fresh install: "Team review" and "Agent merges", and every repository, your own included, on Team review until
 * the developer picks otherwise (opt-in: nothing starts merging itself).
 */
export function emptyPrWorkflowConfig(): PrWorkflowConfig {
  return { version: 2, workflows: [{ id: TEAM_REVIEW, name: "Team review", ...TEAM_SETTINGS }, { id: AGENT_MERGES, name: "Agent merges", ...TEAM_SETTINGS, review: "none" }], rule: { own: TEAM_REVIEW, other: TEAM_REVIEW }, repos: {} };
}

/** "Agent merges", or what differs from the base: "Graphite · Rebase", "No review · Fix only". */
export function workflowNameFor(s: WorkflowSettings, base: WorkflowSettings): string {
  if (sameSettings(s, { ...base, review: "none" }) && base.review === "team") return "Agent merges";
  const parts = [
    s.ship !== base.ship ? PR_WORKFLOW_LABELS[s.ship].label : "",
    s.mergeMethod !== base.mergeMethod ? (s.mergeMethod ? MERGE_METHOD_SHORT[s.mergeMethod] : "Repository merge method") : "",
    s.review !== base.review ? REVIEW_MODE_LABELS[s.review].label : "",
    s.reviewComments !== base.reviewComments ? (s.reviewComments === "off" ? "Review comments off" : REVIEW_COMMENTS_LABELS[s.reviewComments].label) : "",
    JSON.stringify(s.reviewFix) !== JSON.stringify(base.reviewFix) ? (commandName(s.reviewFix) ?? "Built-in steps") : "",
    JSON.stringify(stepsOf(s.steps)) !== JSON.stringify(stepsOf(base.steps)) ? (Object.values(s.steps ?? {}).includes("agent") ? "Agents do more" : "Agents ask first") : "",
  ].filter(Boolean);
  return (parts.join(" · ") || "Workflow").slice(0, 40);
}
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "workflow";
/** Adds a workflow with a unique id and name (a number added on a clash) and returns it. */
function add(config: PrWorkflowConfig, name: string, s: WorkflowSettings): Workflow {
  const names = new Set(config.workflows.map(w => w.name.toLowerCase())); const ids = new Set(config.workflows.map(w => w.id));
  let unique = name.trim().slice(0, 40); for (let n = 2; names.has(unique.toLowerCase()); n++) unique = `${name.trim().slice(0, 36)} ${n}`; // blind-cut-ok: a workflow name is a key, kept unique
  let id = slug(unique); for (let n = 2; ids.has(id); n++) id = `${slug(unique)}-${n}`;
  const w: Workflow = { id, name: unique, ...settingsOf(s) };
  config.workflows.push(w);
  return w;
}

/**
 * Version 1 → 2, keeping every repository's effective settings exactly: the default becomes "Team review" (and the
 * rule for both kinds of repository), "Agent merges" is the same with No review, and each repository that set
 * anything of its own is grouped with every other repository whose settings come out the same, into one workflow
 * named after what differs (16 repositories set to No review → one "Agent merges"). The deploy check stays.
 */
export function fromV1(old: V1Config, logins: readonly string[] = reviewRules().logins): PrWorkflowConfig {
  const base: WorkflowSettings = { ship: old.default, mergeMethod: null, review: old.review === "none" ? "none" : "team", reviewComments: old.reviewComments, reviewFix: old.reviewFix };
  const config: PrWorkflowConfig = { version: 2, workflows: [{ id: TEAM_REVIEW, name: base.review === "none" ? "No review" : "Team review", ...settingsOf(base) }], rule: { own: TEAM_REVIEW, other: TEAM_REVIEW }, repos: {}, ...(old.migratedAt ? { migratedAt: old.migratedAt } : {}) };
  const find = (s: WorkflowSettings) => config.workflows.find(w => sameSettings(w, s)) ?? add(config, workflowNameFor(s, base), s);
  if (base.review === "team") find({ ...base, review: "none" });
  // The unreleased "own" default: your own repositories on the same settings with No review.
  if (old.review === "own") config.rule.own = find({ ...base, review: "none" }).id;
  // Under the unreleased "own" default a repository's review came from its owner (logins as read now).
  const baseFor = (repo: string): WorkflowSettings => old.review === "own" && logins.length > 0 && isOwnRepo(repo, logins) ? { ...base, review: "none" } : base;
  for (const [key, r] of Object.entries(old.repos).sort(([a], [b]) => a.localeCompare(b))) {
    const entry: z.infer<typeof repoEntrySchema> = {};
    if (r.workflow || r.mergeMethod || r.reviewFix || r.reviewComments || r.review) {
      const repoBase = baseFor(key);
      const s: WorkflowSettings = { ship: r.workflow ?? base.ship, mergeMethod: r.mergeMethod ?? null, review: r.review ?? repoBase.review, reviewComments: r.reviewComments ?? base.reviewComments, reviewFix: r.reviewFix ?? base.reviewFix };
      // A repository equal to what it followed keeps following the rule; a review set on it was its own pick, kept.
      if (!sameSettings(s, repoBase) || r.review) entry.workflow = find(s).id;
    }
    if (r.deploy) entry.deploy = r.deploy;
    if (entry.workflow || entry.deploy) config.repos[repoKey(key)] = entry;
  }
  return config;
}

/**
 * Any saved file → a valid version 2: version 1 moves; a workflow id the rule or a repository names that is gone
 * falls back (the rule to the first workflow, a repository to the rule), so a hand-edited file never stops shipping.
 */
export function parseConfig(raw: unknown, logins?: readonly string[]): PrWorkflowConfig {
  const version = (raw as { version?: unknown } | null)?.version;
  const config = version === 2 ? prWorkflowConfigSchema.parse(raw) : fromV1(v1ConfigSchema.parse(raw ?? {}), logins);
  return normalise(config);
}
export function normalise(config: PrWorkflowConfig): PrWorkflowConfig {
  const ids = new Set(config.workflows.map(w => w.id));
  const first = config.workflows[0].id;
  if (!ids.has(config.rule.own)) config.rule.own = first;
  if (!ids.has(config.rule.other)) config.rule.other = first;
  for (const [key, entry] of Object.entries(config.repos)) {
    if (entry.workflow && !ids.has(entry.workflow)) delete entry.workflow;
    if (!entry.workflow && !entry.deploy && !entry.mergeQueue) delete config.repos[key];
  }
  return config;
}

export type WorkflowFrom = "repo" | "own" | "other";
export const workflowById = (config: PrWorkflowConfig, id: string): Workflow => config.workflows.find(w => w.id === id) ?? config.workflows[0];
/** The repository's workflow and why: picked for it, else the rule's for your own repositories or for the rest. */
export function workflowFor(config: PrWorkflowConfig, repo: string | null, logins: readonly string[] = reviewRules().logins): { workflow: Workflow; from: WorkflowFrom } {
  const picked = repo ? config.repos[repoKey(repo)]?.workflow : undefined;
  if (picked && config.workflows.some(w => w.id === picked)) return { workflow: workflowById(config, picked), from: "repo" };
  const own = !!repo && logins.length > 0 && isOwnRepo(repo, logins);
  return { workflow: workflowById(config, own ? config.rule.own : config.rule.other), from: own ? "own" : "other" };
}
/** Finds a workflow by id or by name (any case). */
export function findWorkflow(config: PrWorkflowConfig, ref: string): Workflow | undefined {
  const r = ref.trim().toLowerCase();
  return config.workflows.find(w => w.id === r) ?? config.workflows.find(w => w.name.toLowerCase() === r);
}
const need = (config: PrWorkflowConfig, ref: string): Workflow => {
  const w = findWorkflow(config, ref);
  if (!w) throw new Error(`No workflow "${ref}". Workflows: ${config.workflows.map(x => `${x.name} (${x.id})`).join(", ")}.`);
  return w;
};

export const repoSetting = (config: PrWorkflowConfig, repo: string): { setting: PrWorkflowSetting; inherits: boolean } => { const { workflow, from } = workflowFor(config, repo); return { setting: workflow.ship, inherits: from !== "repo" }; };
export const reviewFixFor = (config: PrWorkflowConfig, repo: string | null): ReviewFix => workflowFor(config, repo).workflow.reviewFix;
export const reviewCommentsFor = (config: PrWorkflowConfig, repo: string | null): ReviewComments => workflowFor(config, repo).workflow.reviewComments;
export const mergeMethodFor = (config: PrWorkflowConfig, repo: string): MergeMethod | null => workflowFor(config, repo).workflow.mergeMethod;
/** Repositories picked onto a No review workflow. */
export const noReviewRepos = (config: PrWorkflowConfig): string[] => Object.entries(config.repos).filter(([, r]) => r.workflow && workflowById(config, r.workflow).review === "none").map(([repo]) => repo).sort();
/** The review rules a saved config gives (the logins come from gh, not the file). */
export const configReviewRules = (config: PrWorkflowConfig): Omit<ReviewRules, "logins"> => ({
  own: workflowById(config, config.rule.own).review, other: workflowById(config, config.rule.other).review,
  repos: Object.fromEntries(Object.entries(config.repos).flatMap(([repo, r]) => r.workflow ? [[repo, workflowById(config, r.workflow).review]] : [])),
  assigned: Object.fromEntries(Object.entries(config.repos).flatMap(([repo, r]) => r.workflow ? [[repo, r.workflow]] : [])),
});

// ---- Changes: each is one step a planned set_pr_workflow makes (agent parity with every Settings control).

/** A step that is null goes back to what Review says. */
type StepsPatch = Readonly<Record<string, string | null | undefined>>;
export type WorkflowPatch = Partial<Omit<WorkflowSettings, "steps">> & { name?: string; steps?: StepsPatch };
/** A change names only the steps it changes; the others stay as they are. */
const withSteps = (was: WorkflowSettings["steps"], patch: StepsPatch = {}) => stepsOf({ ...was, ...defined(patch) as Record<string, string> }).steps;
/** What a copy of `from` with these changes holds. */
export const copyWith = (from: WorkflowSettings, patch: WorkflowPatch): WorkflowSettings => ({ ...settingsOf(from), ...defined(patch), steps: withSteps(from.steps, patch.steps) }) as WorkflowSettings;
/** A new workflow, a copy of `from` (default: the rule's for other repositories) with the changes. Returns its id. */
export function defineWorkflow(config: PrWorkflowConfig, input: WorkflowPatch & { from?: string }): string {
  const from = input.from ? need(config, input.from) : workflowById(config, config.rule.other);
  const { from: _f, name, ...patch } = input;
  return add(config, name ?? `${from.name} copy`, copyWith(from, patch)).id;
}
const defined = <T extends object>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
export function editWorkflow(config: PrWorkflowConfig, ref: string, patch: WorkflowPatch): void {
  const w = need(config, ref);
  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name) throw new Error("A workflow needs a name.");
    if (config.workflows.some(x => x !== w && x.name.toLowerCase() === name.toLowerCase())) throw new Error(`There is already a workflow named "${name}".`);
    w.name = name.slice(0, 40); // blind-cut-ok: a workflow name is a key, kept unique
  }
  Object.assign(w, defined({ ...patch, name: undefined, steps: undefined }));
  // Taking away the last one that was set leaves none.
  const steps = withSteps(w.steps, patch.steps); if (steps) w.steps = steps; else delete w.steps;
}
/**
 * Removes a workflow. Its repositories go to `moveTo`, or back to the rule; a workflow the rule names needs `moveTo`,
 * and the last one stays.
 */
export function deleteWorkflow(config: PrWorkflowConfig, ref: string, moveTo?: string): void {
  const w = need(config, ref);
  if (config.workflows.length === 1) throw new Error("The last workflow stays: every repository needs one.");
  const to = moveTo ? need(config, moveTo) : undefined;
  if (to?.id === w.id) throw new Error("Move its repositories to a different workflow.");
  const ruled = (["own", "other"] as const).filter(k => config.rule[k] === w.id);
  if (ruled.length && !to) throw new Error(`The rule uses ${w.name} for ${ruled.map(k => k === "own" ? "your own repositories" : "everyone else's").join(" and ")}. Say which workflow takes its place (moveTo).`);
  for (const k of ruled) config.rule[k] = to!.id;
  for (const entry of Object.values(config.repos)) if (entry.workflow === w.id) { if (to) entry.workflow = to.id; else delete entry.workflow; }
  config.workflows = config.workflows.filter(x => x.id !== w.id);
  normalise(config);
}
/** Picks a workflow for a repository; null puts it back on the rule. */
export function assignWorkflow(config: PrWorkflowConfig, repo: string, ref: string | null): void {
  const key = repoKey(repo);
  const entry = config.repos[key] ??= {};
  if (ref === null) delete entry.workflow; else entry.workflow = need(config, ref).id;
  normalise(config);
}
export function setRule(config: PrWorkflowConfig, rule: Partial<WorkflowRule>): void {
  if (rule.own) config.rule.own = need(config, rule.own).id;
  if (rule.other) config.rule.other = need(config, rule.other).id;
}
/**
 * One field for one repository (setup's shipping tool, the Needs-you "Let the agent merge" link, set_pr_workflow's
 * per-repository fields): the repository moves to a workflow with that change, an existing one with the same
 * settings or a new one named after the difference. null means the rule's value for that field. A result equal to
 * the rule's workflow goes back to the rule.
 */
export function changeRepo(config: PrWorkflowConfig, repo: string, patch: { [K in keyof WorkflowSettings]?: (K extends "steps" ? StepsPatch : WorkflowSettings[K]) | null }, logins?: readonly string[], /** From their "Always" on a card. */ answered = false): void {
  const now = workflowFor(config, repo, logins);
  const ruled = workflowFor({ ...config, repos: {} }, repo, logins).workflow;
  const s = { ...settingsOf(now.workflow) } as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) s[k] = v === null ? (ruled as Record<string, unknown>)[k] : k === "steps" ? withSteps(now.workflow.steps, v as StepsPatch) : v;
  const next = s as WorkflowSettings;
  const key = repoKey(repo);
  if (sameSettings(next, ruled)) { if (config.repos[key]) delete config.repos[key].workflow; normalise(config); return; }
  if (sameSettings(next, now.workflow)) return;
  let found = config.workflows.find(w => sameSettings(w, next));
  if (!found) {
    // A second "Always" for the same repository changes the workflow the first one made, while nothing else uses it.
    const own = answered && now.workflow.answered?.includes(key) && !Object.values(config.rule).includes(now.workflow.id) && !Object.entries(config.repos).some(([r, e]) => r !== key && e.workflow === now.workflow.id);
    if (own) { Object.assign(now.workflow, next, { answered: [key] }); return; }
    found = add(config, workflowNameFor(next, ruled), next);
    if (answered) found.answered = [key];
  } else if (answered && found.answered && !found.answered.includes(key)) found.answered.push(key);
  (config.repos[key] ??= {}).workflow = found.id;
}

// ---- What Settings and pr_workflow read.

export const workflowViewSchema = lazySchema(() => workflowSchema.extend({
  /** Known repositories on it (picked or by the rule). */
  repos: z.number().int(),
}));
export type WorkflowView = z.infer<typeof workflowViewSchema>;
export const repoWorkflowViewSchema = lazySchema(() => z.object({
  repo: z.string(),
  /** The repository's workflow id, and why: picked for it, or the rule's for your own repositories or the rest. */
  workflow: z.string(),
  workflowFrom: z.enum(["repo", "own", "other"]),
  /** The shipping tool its workflow sets, what Auto detected here, and what it ships with. */
  setting: prWorkflowSettingSchema, detected: prWorkflowSchema, effective: prWorkflowSchema, reason: z.string(),
  path: z.string().nullable(),
  /** Its workflow's (kept for setup and older readers): not picked for it. */
  inherits: z.boolean(),
  mergeMethod: mergeMethodSchema.nullable(), reviewFix: reviewFixSchema.nullable(), reviewComments: reviewCommentsSchema.nullable().default(null),
  review: reviewModeSchema.default("team"),
  /** The deploy check, when this machine has one for the repository (Settings shows the project, agents the whole config). */
  deploy: deployConfigSchema.nullable().default(null),
  /** Why that check can't be read now; absent while it works or was not read yet. */
  deployFailing: z.string().optional(),
  /** What GitHub allows here, from the newest PR Follow-up read in this repository; null until it has read one. */
  github: z.object({ methods: z.array(mergeMethodSchema), preferred: mergeMethodSchema.nullable(), autoMerge: z.boolean(), mergeQueue: z.boolean() }).nullable().default(null),
  /** Whether the developer's GitHub access can merge here (WRITE or above), from the newest PR Follow-up read in this
   * repository; false: its maintainers merge (`whoMerges`), so nothing here asks for a merge or reviewers. Null until read. */
  canMerge: z.boolean().nullable().default(null),
  /**
   * The merge queue Merge goes through (invariant 829): as resolved from the newest PR Follow-up read here (null until
   * one is read), and the developer's own setting (null: detect).
   */
  queue: repoQueueSchema.nullable().default(null),
  queueSetting: mergeQueueSettingSchema.nullable().default(null),
  /** Labels that may be its queue's, by what GitHub says of them, for the developer to pick from (never added by Follow-up). */
  queueLabels: z.array(z.string()).max(LIKELY_LABELS_MAX).optional(),
  /** Labels that may be the queue's needs-a-person and fast-track ones (invariant 1235). */
  queueOthers: queueOthersSchema.optional(),
}));
export type RepoWorkflowView = z.infer<typeof repoWorkflowViewSchema>;
export const prWorkflowViewSchema = lazySchema(() => z.object({
  gt: z.object({ installed: z.boolean(), signedIn: z.boolean() }),
  workflows: z.array(workflowViewSchema),
  rule: workflowRuleSchema,
  /** The developer's GitHub logins (every gh account): a repository under one of them is their own. Empty until read. */
  logins: z.array(z.string()).default([]),
  /** The rule's workflow for other repositories, its shipping tool and review comments (setup reads these). */
  default: prWorkflowSettingSchema,
  reviewFix: reviewFixSchema,
  reviewComments: reviewCommentsSchema.default("reply"),
  repos: z.array(repoWorkflowViewSchema),
  /** Codex is used here and its hook isn't reviewed in /hooks yet, so nothing stops a step in its shell. Absent: it is, or nobody can tell. */
  codexUnguarded: z.literal(true).optional(),
}));
export type PrWorkflowView = z.infer<typeof prWorkflowViewSchema>;

const workflowRef = lazySchema(() => z.string().trim().min(1).max(40));
/** null: as Review says, as if nobody had set it. Not for replies: only the developer's first answer ends that nobody chose. */
const stepSetting = lazySchema(() => z.enum(["agent", "ask"]).nullable().optional());
const stepFields = { ready: stepSetting, reviewers: stepSetting, comment: stepSetting, labels: stepSetting, retarget: stepSetting, close: stepSetting, reply: lazySchema(() => z.enum(["agent", "ask"]).optional()) } satisfies Record<SettableStep, unknown>;
const patchFields = {
  name: lazySchema(() => z.string().trim().min(1).max(40).optional()),
  ship: lazySchema(() => prWorkflowSettingSchema.optional()),
  /** null: the repository's own default on GitHub. */
  mergeMethod: lazySchema(() => mergeMethodSchema.nullable().optional()),
  review: lazySchema(() => reviewModeSchema.optional()),
  reviewComments: lazySchema(() => reviewCommentsSchema.optional()),
  reviewFix: lazySchema(() => reviewFixSchema.optional()),
  /** Only the steps to change; the rest stay. */
  steps: lazySchema(() => z.strictObject(stepFields).optional()),
};
export const setPrWorkflowInputSchema = lazySchema(() => z.strictObject({
  /** A repository to change: with `workflow` its pick (null: back to the rule); with a field, a move to a workflow with that change. */
  repo: repoSchema.optional(),
  /** With repo: the workflow (id or name) it uses; null puts it back on the rule. */
  workflow: workflowRef.nullable().optional(),
  /** A new workflow: a copy of `from` (default: the rule's for other repositories) with these settings. */
  define: z.strictObject({ ...patchFields, from: workflowRef.optional() }).optional(),
  /** Change a workflow (id or name): its name or any setting. Every repository on it follows. */
  edit: z.strictObject({ workflow: workflowRef, ...patchFields }).optional(),
  /** Remove a workflow; its repositories go to `moveTo` or back to the rule. One the rule uses needs `moveTo`. */
  delete: z.strictObject({ workflow: workflowRef, moveTo: workflowRef.optional() }).optional(),
  /** Which workflow new repositories get: `own` for those under your GitHub accounts, `other` for the rest. */
  rule: z.strictObject({ own: workflowRef.optional(), other: workflowRef.optional() }).optional(),
  /** One field for one repository (with repo): moves it to a workflow with that change; null: the rule's value. */
  setting: prWorkflowSettingSchema.nullable().optional(),
  mergeMethod: mergeMethodSchema.nullable().optional(),
  reviewFix: reviewFixSchema.nullable().optional(),
  reviewComments: reviewCommentsSchema.nullable().optional(),
  review: reviewModeSchema.nullable().optional(),
  steps: z.strictObject(stepFields).nullable().optional(),
  /** Without repo: the shipping tool of the rule's workflow for other repositories (setup's default). */
  default: prWorkflowSettingSchema.optional(),
  /** The repository's deploy check; null removes it. */
  deploy: deployConfigSchema.nullable().optional(),
  /** The repository's merge queue (invariant 829): none, github, graphite with its label, a label (with the queue's own check), or other (its check alone); null: detect again. */
  mergeQueue: mergeQueueSettingSchema.nullable().optional(),
}));
export type SetPrWorkflowInput = z.infer<typeof setPrWorkflowInputSchema>;

/** Applies one set_pr_workflow (or a Settings control) to the config. */
export function applyChange(config: PrWorkflowConfig, input: SetPrWorkflowInput, logins?: readonly string[], answered = false): void {
  const { repo } = input;
  const perRepo = input.setting !== undefined || input.mergeMethod !== undefined || input.review !== undefined || input.deploy !== undefined || input.workflow !== undefined || input.mergeQueue !== undefined || input.steps !== undefined;
  if (perRepo && !repo) throw new Error("Name the repository (owner/name) to change.");
  if (input.define) defineWorkflow(config, input.define);
  if (input.edit) { const { workflow, ...patch } = input.edit; editWorkflow(config, workflow, patch); }
  if (input.delete) deleteWorkflow(config, input.delete.workflow, input.delete.moveTo);
  if (input.rule) setRule(config, input.rule);
  if (!repo) {
    // Setup's default and the old default-level fields change the rule's workflow for other repositories.
    const patch = defined({ ship: input.default, reviewFix: input.reviewFix ?? undefined, reviewComments: input.reviewComments ?? undefined });
    if (Object.keys(patch).length) editWorkflow(config, config.rule.other, patch);
    return;
  }
  if (input.workflow !== undefined) assignWorkflow(config, repo, input.workflow);
  const fields = defined({ ship: input.setting, mergeMethod: input.mergeMethod, review: input.review, reviewComments: input.reviewComments, reviewFix: input.reviewFix, steps: input.steps });
  if (Object.keys(fields).length) changeRepo(config, repo, fields, logins, answered);
  if (input.deploy !== undefined) { const entry = config.repos[repoKey(repo)] ??= {}; if (input.deploy === null) delete entry.deploy; else entry.deploy = input.deploy; normalise(config); }
  if (input.mergeQueue !== undefined) { const entry = config.repos[repoKey(repo)] ??= {}; if (input.mergeQueue === null) delete entry.mergeQueue; else entry.mergeQueue = input.mergeQueue; normalise(config); }
}

// ---- Summary lines.

/** What a workflow does, in one line: "GitHub · Squash · No review". */
export function workflowLine(w: Pick<WorkflowView, "ship" | "mergeMethod" | "review" | "reviewComments">): string {
  const method = w.mergeMethod ? MERGE_METHOD_SHORT[w.mergeMethod] : "";
  const comments = w.reviewComments === "reply" ? "" : w.reviewComments === "off" ? "Review comments off" : "Fix only";
  return [PR_WORKFLOW_LABELS[w.ship].label, method, REVIEW_MODE_LABELS[w.review].label, comments].filter(Boolean).join(" · ");
}
/** The same, with how many repositories are on it. */
const answeredFor = ([a, b, ...more]: readonly string[]) => a ? `From your answer for ${a}${b ? ` and ${more.length ? `${more.length + 1} more` : b}` : ""} · ` : "";
export const workflowSummary = (w: WorkflowView): string => `${answeredFor(w.answered ?? [])}${workflowLine(w)} · ${w.repos} ${w.repos === 1 ? "repository" : "repositories"}`;
/** A repository's line under its picker: why it's on its workflow and what it ships with. */
export function repoWorkflowLine(row: RepoWorkflowView): string {
  const why = row.workflowFrom === "repo" ? "Picked here" : row.workflowFrom === "own" ? "Your own repo, by the rule" : "By the rule";
  // A GitLab project merges through GitLab whatever its ship setting says; the rest of the workflow (review, merge method, review comments) applies.
  if (forgeOf(row.repo) === "gitlab") return `${why} · ships with GitLab · Graphite, merge queues and deploy checks aren't on GitLab yet`;
  return `${why} · ships with ${workflowName(row.effective)}`;
}
/** The rule's sentence: whose repositories count as your own. */
export function ruleHint(logins: readonly string[]): string {
  return logins.length ? `Repositories under ${logins.join(", ")}. A repository's own pick wins.` : "Follow-up hasn't read your GitHub login yet, so repositories without a pick of their own use the workflow under Everyone else's for now.";
}
/**
 * What setup's per-repository select writes: the shipping tool for that repository. "Auto" while the default is Auto
 * means the rule's (null), so going Graphite → Auto doesn't leave the repository on a workflow of its own.
 */
export function setupWrite(view: Pick<PrWorkflowView, "default">, repo: string, choice: PrWorkflowSetting): { repo: string; setting: PrWorkflowSetting | null } {
  return { repo, setting: choice === "auto" && view.default === "auto" ? null : choice };
}
/** Setup's select value: a repository on the rule under an Auto default shows Auto. */
export const setupValue = (view: Pick<PrWorkflowView, "default">, row: Pick<RepoWorkflowView, "inherits" | "setting">): PrWorkflowSetting => row.inherits ? view.default : row.setting;
