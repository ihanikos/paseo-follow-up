import type { BatchKind } from "./pr-inbox";
import type { ReviewComments, ReviewMode } from "./pr-workflow";

/**
 * a-pr-step-needs-permission: every step on a pull request that others can see, or that changes what happens to it. An
 * agent takes one only when the repository's PR workflow says so (`stepAllowed`), or the developer said so to that agent,
 * or pressed it. This is the one table: tools (server/pr-steps-gate.ts), settings and texts read it. A setting covers only
 * pull requests of the developer's own, never somebody else's.
 */

/**
 * The steps a workflow's `steps` can hold. `ready`: also opening one that is ready for review (opening a draft is no step),
 * and back to draft. `labels`: assignees too. `close`: reopening too. `reply`: and resolving, beside `reviewComments`.
 */
export const SETTABLE_STEPS = ["ready", "reviewers", "comment", "labels", "retarget", "close", "reply"] as const;
export type SettableStep = typeof SETTABLE_STEPS[number];
/**
 * `draft`: back to draft, with the switch of `ready`; `assignees`: with the one of `labels`. `merge`: now, when ready, through a
 * queue or by a label that merges; No review alone allows it. `review`: on somebody's PR, never by a setting. `update`: push to
 * its branch, bring the branch up to date, its title and description; free on an own pull request.
 */
export type PrStep = SettableStep | "draft" | "assignees" | "merge" | "review" | "update";
const SWITCH: Partial<Record<PrStep, SettableStep>> = { draft: "ready", assignees: "labels" };

/** What `stepAllowed` reads of a workflow. `steps` holds only what the developer set: "agent", or "ask". */
export type StepSettings = { review?: ReviewMode; reviewComments?: ReviewComments; steps?: Readonly<Record<string, string>> };

/** With No review the agent finishes its own PR: a draft is marked ready, a stack's next PR gets its new base, and labels sort it. */
const NO_REVIEW: readonly PrStep[] = ["merge", "ready", "retarget", "labels"];

/**
 * Whether agents may reply and resolve on their own: Review comments allows replies and the developer picked "Agents do
 * it". A saved "reply" alone is also what nobody picked, so it asks (answers-wait-on-one-card).
 */
const replyAllowed = (w: StepSettings): boolean => w.reviewComments === "reply" && !!w.steps && Object.hasOwn(w.steps, "reply") && w.steps.reply === "agent";
/** Whether the workflow lets agents take this step on their own, on a PR of their own work. Not set, not known or not read: no. */
export function stepAllowed(workflow: StepSettings | null | undefined, step: PrStep): boolean {
  if (!workflow || step === "review") return false;
  if (step === "update") return true;
  if (step === "reply") return replyAllowed(workflow);
  const by = SWITCH[step] ?? step, set = step === "merge" || !workflow.steps || !Object.hasOwn(workflow.steps, by) ? undefined : workflow.steps[by];
  if (set) return set === "agent"; // null in a change that isn't saved yet: as Review says
  return workflow.review === "none" && NO_REVIEW.includes(step);
}

/** The switches of Settings: every settable step but replies, which Review comments holds. */
export const STEP_SWITCHES = SETTABLE_STEPS.filter(s => s !== "reply") as Exclude<SettableStep, "reply">[];
/** What "Always in this repository" on a step's card would set; null for a step no setting allows. */
export const alwaysStep = (step: PrStep): SettableStep | null => { const s = SWITCH[step] ?? step; return (SETTABLE_STEPS as readonly string[]).includes(s) ? s as SettableStep : null; };

/** What Settings shows for replies. "open": Review comments says reply and nobody answered yet, so agents ask and the choice is shown; "off": it says fix only or off. */
export const replyChoice = (w: StepSettings): "agent" | "ask" | "open" | "off" =>
  (w.reviewComments ?? "reply") !== "reply" ? "off" : !w.steps || !Object.hasOwn(w.steps, "reply") ? "open" : w.steps.reply === "agent" ? "agent" : "ask";

/** Each step as what an agent does. */
export const STEP_CAN: Readonly<Record<Exclude<PrStep, "review" | "update">, string>> = { merge: "merge", ready: "mark ready for review", draft: "turn back into a draft", reviewers: "ask for reviews", comment: "comment", labels: "change labels", assignees: "change assignees", retarget: "change the base branch", close: "close and reopen", reply: "reply to and resolve review comments" };

/** Why something a tool does on a pull request is no step. */
export type NoStep = { free: string };
/** Each action of the Pull requests page. A label that merges in its repository is `merge` (server/pr-steps-gate.ts). */
export const BATCH_STEP: Readonly<Record<BatchKind, PrStep | NoStep>> = {
  merge: "merge", auto_merge: "merge", fast_track: "merge",
  approve: "review", unapprove: "review",
  ready: "ready", draft: "draft",
  add_reviewers: "reviewers", remove_reviewers: "reviewers",
  add_labels: "labels", remove_labels: "labels", add_assignees: "assignees", remove_assignees: "assignees",
  retarget: "retarget", unretarget: "retarget",
  auto_merge_off: { free: "Stopping a merge never waits." }, dequeue: { free: "Stopping a merge never waits." },
  rerun_checks: { free: "The same checks run again on the same commit." },
  send_fix: { free: "It starts an agent, whose own steps are asked for." },
};
