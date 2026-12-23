import { english } from "./i18n";
import { queueButton } from "./merge-queue";
import { downstack, forgeMerges, prQueue, type ActionPlan, type MergeStage } from "./pr-actions";
import type { ListPr as Pr, ListWorkspace as Workspace } from "./list";
import { refOf, prRef, changeNoun } from "./forge";

/**
 * a-click-on-merge-merges (2026-11-13): Merge on a Needs-you row opened the PR sheet, which ran a read-only check and
 * asked "Merge this PR?" with a second Merge #N: two clicks for one decision. A Merge button now names everything its
 * click merges before the click (the stack under the PR included), and the click prepares that exact plan, pinned to
 * the heads the button showed, and confirms it at once when nothing blocks it. Agent tools keep their dry run and
 * confirm=true; only the developer's click is one step.
 */

/** What one click on Merge does, known when the button draws. */
export type MergeScope = {
  /** The PRs the click merges, bottom of the stack first; the button's PR last. */
  prs: { key: string; number: number; head: string }[];
  /** Graphite's queue (invariant 829): the click queues the whole stack at once. */
  graphite?: true;
  /** GitHub's merge queue: the click adds the bottom PR, and the queue merges it; the rest follow after it lands. */
  queue: boolean;
  /** The button: "Merge #43", "Merge 3 PRs", "Add #41 to merge queue". */
  label: string;
  /** A screen reader's name for the button, with the order. */
  a11y: string;
  /** The row's line for a stack: "Merges #41, #42, then #43". Null for one PR. */
  detail: string | null;
};

/** References in merge order, built by shared/forge.ts: "!48, then !49" on GitLab, "#48, then #49" on GitHub. */
const list = (refs: string[]) => refs.length < 2 ? refs.join("") : `${refs.slice(0, -1).join(", ")}, then ${refs.at(-1)}`;

/**
 * The click's scope from the workspace the button draws from, or null when it can't be known (a parent cycle or a
 * downstack PR outside the inventory: `downstack` throws). Null falls back to the PR sheet's confirm, which explains.
 */
export function mergeScope(w: Pick<Workspace, "prs">, prKey: string): MergeScope | null {
  let prs: Pr[];
  try { prs = downstack(w.prs, prKey); } catch { return null; }
  if (!prs.length || prs.at(-1)!.key !== prKey) return null;
  const numbers = prs.map(p => refOf(p.repo, p.number));
  const noun = changeNoun(prs.map(p => p.repo));
  // The repository's merge queue (invariant 829): GitHub's takes the stack's base and the rest after it lands;
  // Graphite's takes the whole stack at once, by its label on the top PR.
  const q = prQueue(prs.at(-1)!.snapshot);
  const rows = prs.map(p => ({ key: p.key, number: p.number, head: p.snapshot?.head ?? "" }));
  const first = numbers[0];
  if (q.kind === "graphite" && q.label) return { prs: rows, queue: true, graphite: true, label: prs.length > 1 ? queueButton(prs.length) : english("prs.queue.addPr", { pr: first }),
    a11y: prs.length > 1 ? `Add ${prs.length} ${noun.many} to the merge queue on Graphite, in order: ${list(numbers)}` : `Add ${noun.one} ${first} to the merge queue on Graphite`,
    detail: prs.length > 1 ? `Queues ${list(numbers)} in order` : null };
  const queue = q.kind === "github"; // whatever the workflow: Merge goes through GitHub then (mergeRoute)
  if (queue) return { prs: rows, queue, label: `Add ${first} to merge queue`,
    a11y: prs.length > 1 ? `Add ${noun.one} ${first} to the merge queue, the first of ${list(numbers)}` : `Add ${noun.one} ${first} to the merge queue`,
    detail: prs.length > 1 ? `${first} goes in first; merge ${list(numbers.slice(1))} after it lands` : null };
  return { prs: rows, queue, label: prs.length > 1 ? `Merge ${prs.length} ${noun.shorts}` : `Merge ${first}`,
    a11y: prs.length > 1 ? `Merge ${prs.length} ${noun.many} in order: ${list(numbers)}` : `Merge ${noun.one} ${first}`,
    detail: prs.length > 1 ? `Merges ${list(numbers)}` : null };
}

/** Why a prepared plan isn't the one the button named: blockers, or a different set of PRs or heads. Empty: confirm. */
export function planBlockers(scope: MergeScope, plan: Pick<ActionPlan, "prs" | "blockers">): string[] {
  const out = [...plan.blockers];
  for (const p of plan.prs) for (const b of p.blockers) out.push(plan.prs.length > 1 ? `${prRef(p.key)}: ${b}` : b);
  const named = scope.prs.map(p => p.key).join(" "), planned = plan.prs.map(p => p.key).join(" ");
  if (named !== planned) out.push(`The stack changed since you saw it: it now merges ${list(plan.prs.map(p => prRef(p.key)))}`);
  else for (const [i, p] of plan.prs.entries()) if (scope.prs[i].head && p.head !== scope.prs[i].head) out.push(`${prRef(p.key)} has new commits since you saw it`);
  return out;
}

/** What preparing a merge says when the fresh read found the PR merged; the click shows it as the good news it is. */
export const ALREADY_MERGED = "This PR is already merged.";
export const alreadyMergedText = (ref: string) => `${ref} was already merged.`;

export type MergeClickResult =
  | { state: "submitted"; result: string; stage: MergeStage; /** Merged before the click. */ already?: true }
  | { state: "uncertain"; result: string }
  | { state: "blocked"; blockers: string[] }
  | { state: "failed"; result: string };

/**
 * One click: prepare a fresh plan, check it is what the button showed (same PRs, same heads), then confirm it at once when it is exactly the
 * click's scope with no blockers. A blocker merges nothing and comes back for the row to show.
 */
export async function mergeClick(io: {
  prepare: (prKey: string) => Promise<ActionPlan>;
  confirm: (input: { planId: string; scope: "target" | "downstack" }) => Promise<{ state: "submitted" | "failed" | "uncertain"; result: string; merge?: MergeStage }>;
}, prKey: string, scope: MergeScope): Promise<MergeClickResult> {
  // The plan carries each PR's head; the server pins it from prepare to confirm (PrActions.execute re-checks it), and
  // planBlockers refuses a plan whose heads aren't the ones the button showed.
  let plan: ActionPlan;
  try { plan = await io.prepare(prKey); } catch (e) {
    // Merged before this click (another device, an earlier click): the outcome Merge asked for, never "Not merged".
    if (String((e as Error)?.message ?? e).includes(ALREADY_MERGED)) return { state: "submitted", result: alreadyMergedText(prRef(prKey)), stage: "merged", already: true };
    throw e;
  }
  const blockers = planBlockers(scope, plan);
  if (blockers.length) return { state: "blocked", blockers };
  const reply = await io.confirm({ planId: plan.id, scope: plan.prs.length > 1 ? "downstack" : "target" });
  // A submit that doesn't say it merged is only a request: never "Merged" without the server saying so.
  return reply.state === "submitted" ? { state: "submitted", result: reply.result, stage: reply.merge ?? "requested", ...(reply.result === alreadyMergedText(prRef(prKey)) ? { already: true as const } : {}) } : { state: reply.state, result: reply.result };
}

/**
 * One source for the button and the toast after a click (a-click-on-merge-merges): the button's word starts the toast,
 * so "Merged" never sits beside a toast that only queued or requested, nor "Submitted" beside "Merged #151.".
 * `running`: the click is in flight. Null outcome and not running: the button's own label. `compact`: a phone's
 * button keeps one short word ("Requested"); the toast says it in full and still contains it.
 */
export function mergeWords(scope: MergeScope, outcome: MergeClickResult | null, running = false, compact = false): { button: string; toast: { text: string; variant: "success" | "warning" } | null } {
  const numbers = scope.prs.map(p => prRef(p.key));
  if (running) return { button: scope.queue ? "Queuing…" : "Merging…", toast: null };
  if (outcome?.state === "uncertain") return { button: "Unconfirmed", toast: { text: `Unconfirmed: ${outcome.result}`, variant: "warning" } };
  if (outcome?.state !== "submitted") return { button: scope.label, toast: null };
  switch (outcome.stage) {
    case "merged": if (outcome.already) return { button: "Merged", toast: { text: outcome.result, variant: "success" } };
      return { button: "Merged", toast: { text: `Merged ${list(numbers)}.`, variant: "success" } };
    case "queued": if (scope.graphite) return { button: "Queued", toast: { text: `Queued ${list(numbers)} in the merge queue on Graphite.`, variant: "success" } };
      return { button: "Queued", toast: { text: `Queued ${numbers.length > 1 ? `${numbers[0]} to merge; ${list(numbers.slice(1))} follow after it lands` : `${numbers[0]} to merge`}.`, variant: "success" } };
    case "requested": return { button: compact ? "Requested" : "Merge requested", toast: { text: `Merge requested: ${list(numbers)}. Waiting for the merge result.`, variant: "success" } };
  }
}
