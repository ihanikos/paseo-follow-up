import { STOPPED_REASON } from "./stopped-prompt";
import { COMMAND_ASKS } from "./terminal-run";
import { MERGE_QUEUED_STATUSES as QUEUED, checksState } from "./pr-status";
import { dateText } from "./kept-intl";
export { mergeQueued } from "./pr-status";
import { sendItems } from "./send-words";
import { githubOffLine } from "./github-setup";
import { openOwnerRepair, ownerLine } from "./owner-line";
import { batchView, doneCheckLine, FINISH_LINE, perSnapshot, stuckLine, unconfirmedRefs } from "./status";
import { deliveryStatus } from "./queue";
import { sentence } from "./errors";
import { completionCheck, liveWorkingTask, quotaHold, statusKnown, summary, type State, type Task, type Status } from "./model";
import { finishedPr, prState } from "./finished";
import { finished } from "./finish";
import type { ListBatch as Batch, ListPr as Pr, ListWorkspace as Workspace } from "./list";
import { BASELINE_REASON, backlogOnly, MAIN_CLOSED_FINISH, MAIN_CLOSED_SEND, STALE_REASON, MAIN_WAIT, NO_PROGRESS_CAP, QUIET_WAIT, holdsQueue, mainWait, personPart, repairable, QUEUE_TASK, queueAskedAgain, queueRetrying, queueTask, reviewAsks, stuckBatch } from "./send-decision";
import { mainClosed } from "./main-closed";
import { movingLine, waitingOn, workingLine } from "./task-status";
import { owedTask } from "./task-view";
import { taskDue } from "./task-due";
import { clockLabel } from "./task-trigger";
import { pendingAt } from "./task-due";
import { followUpObligations, recoveryBatch } from "./follow-up";
import { orderedStacks, prLink, settledForDisplay, type PrLink } from "./presentation";
import { blockedByDesign, inQueue, labelQueue, prQueue, prQueueState, queueStuck } from "./merge-queue";
import { downstackScan, forgeName, githubApproved, graphiteReady, forgeMerges, mergeBlockers, prActionBlocks, realPrError } from "./pr-actions";
import { groupNeeds, waitingItems, waitsOnOthers } from "./needs-group";
import { repliedAt } from "./item-reply";
import { askedFor, askedFrom, noReviewers, reviewerLabel, reviewersAsk } from "./reviewers";
import { developerMerges, maintainersWait, whoMerges } from "./pr-workflow";
import { isOpen as questionOpen, questionState, type QuestionState, deferredNow, commandRunning, runsNow } from "./questions";
import { isOutsideId, outsideQuestions, runOpen } from "./outside-run";
import { flagFate, sectionOf, type InboxRow } from "./inbox";
import { alertFailed, alertLive, alertNeedKey, alertOrder, type Alert, type AlertField } from "./alerts";
import { alertCard } from "./one-ask";
import { SCALE } from "./scale";
import { fixHandled, shownTone } from "./overview-waits";
import { refOf, prRef, changeNoun, refsIn, hasRef, dropRepoFromRefs } from "./forge";
import { type PrTone, prTone } from "./pr-tone";

/** PRs that still need repairs from the agent: conflicts, required checks or review feedback. */
export function needsRepair(pr: Pr): boolean {
  const s = pr.snapshot;
  // repairable: the one ownership check (invariant 381), so someone else's PR never reads as the agent's to fix.
  return repairable(pr) && !!s && (s.conflict || !!s.failedChecks?.length || reviewAsks(s) || queueStuck(prQueueState(pr)));
}

/**
 * Each PR's distance from its stack's root, every one in one pass (invariant a-check-costs-linear-in-its-workspace).
 * 2026-11-13: depth walked parents with a linear find inside the sort's comparator, O(n² log n) on a 153-PR
 * workspace, run by every status check and Home row. A cycle counts from where it closes, as before.
 */
function depths<P extends { key: string; parent: string | null }>(prs: readonly P[]): Map<string, number> {
  const byKey = new Map<string, P>();
  for (const p of prs) if (!byKey.has(p.key)) byKey.set(p.key, p);
  const out = new Map<string, number>();
  for (const start of prs) {
    if (out.has(start.key)) continue;
    const chain: string[] = []; const onChain = new Set<string>();
    let p: P | undefined = start, base = -1;
    while (p) {
      const known = out.get(p.key);
      if (known !== undefined) { base = known; break; }
      if (onChain.has(p.key)) break;
      chain.push(p.key); onChain.add(p.key);
      p = p.parent === null ? undefined : byKey.get(p.parent);
    }
    // The chain runs child → root: the last key is the root (or where a cycle closed), at base + 1.
    for (let i = chain.length - 1; i >= 0; i--) out.set(chain[i]!, base + chain.length - i);
  }
  return out;
}
/** Parents before children, then by number: the order a stack merges in. */
export function stackOrder<P extends Pr>(prs: readonly P[]): P[] {
  const d = depths(prs);
  return [...prs].sort((a, b) => d.get(a.key)! - d.get(b.key)! || a.number - b.number);
}

export type Segment = { key: string; number: number; stack: string; tone: PrTone };
/** The header bar: one segment per PR in active stacks, or every PR once everything has settled. */
export function stackBar(w: Workspace, now = Date.now()): { segments: Segment[]; merged: number; closed: number; total: number } {
  const stacks = orderedStacks(w.prs);
  const active = stacks.filter(s => !s.prs.every(settledForDisplay));
  const shown = (active.length ? active : stacks).flatMap(s => stackOrder(s.prs));
  return {
    segments: shown.map(p => ({ key: p.key, number: p.number, stack: p.stack, tone: shownTone(p, w, now) })),
    merged: shown.filter(p => prState(p) === "MERGED").length,
    closed: shown.filter(p => prState(p) === "CLOSED").length,
    total: shown.length,
  };
}

/** The most marks the stack bar draws: at the panel's ~370 px that is about 7 px each, still readable and clickable. */
export const STACK_BAR_BUDGET = 40;
/** How loud a tone is in the stack bar: what needs fixing first, settled work last. */
const BAR_RANK: Record<PrTone, number> = { danger: 0, warning: 1, unknown: 2, draft: 3, pending: 4, approved: 5, closed: 6, merged: 7 };
/** One mark on the stack bar: `count` PRs in stack order from #`from` to #`to`, painted `tone`; it opens `key`. */
export type BarMark = { key: string; number: number; tone: PrTone; count: number; from: number; to: number };
/**
 * The stack bar's marks (`stack-bar-reads-at-any-size`): one per PR up to STACK_BAR_BUDGET; past it, runs of
 * neighbouring PRs in the same state, each as wide as its share of the stack; and when even the runs are too many, the
 * stack in equal slices, each painted its loudest PR's tone. The order is kept, a failing PR is never averaged away,
 * and a mark opens its loudest PR. 2026-11-22: a 126-PR workspace drew 126 segments about 1 px wide, a dotted hairline.
 */
export function barMarks(segments: readonly Segment[], budget = STACK_BAR_BUDGET): BarMark[] {
  const one = (s: Segment): BarMark => ({ key: s.key, number: s.number, tone: s.tone, count: 1, from: s.number, to: s.number });
  if (segments.length <= budget) return segments.map(one);
  const merge = (group: readonly Segment[]): BarMark => {
    const loud = group.reduce((a, b) => BAR_RANK[b.tone] < BAR_RANK[a.tone] ? b : a);
    return { key: loud.key, number: loud.number, tone: loud.tone, count: group.length, from: group[0]!.number, to: group.at(-1)!.number };
  };
  const runs: Segment[][] = [];
  for (const s of segments) { const last = runs.at(-1); if (last && last[0]!.tone === s.tone) last.push(s); else runs.push([s]); }
  if (runs.length <= budget) return runs.map(merge);
  const size = Math.ceil(segments.length / budget);
  const slices: Segment[][] = [];
  for (let i = 0; i < segments.length; i += size) slices.push(segments.slice(i, i + size));
  return slices.map(merge);
}

/** A stack longer than this folds its quiet runs in the Pull requests card. */
export const QUIET_FOLD_FROM = 20;
/** The shortest run of quiet PRs worth a fold: shorter ones show as they are. */
export const QUIET_FOLD_MIN = 4;
export type StackItem<P> = { kind: "pr"; pr: P } | { kind: "quiet"; key: string; prs: P[] };
/**
 * The Pull requests card's rows for one stack (`a-long-stack-shows-its-problems`): past QUIET_FOLD_FROM PRs, each run
 * of at least QUIET_FOLD_MIN neighbouring PRs that are only in review (pending: nothing failing, no threads, not
 * approved, not a draft) folds into one "+N in review" row that `isOpen(key)` expands in place. Everything else (a
 * failure, a thread, an approval, a draft, an unknown status) keeps its own row, in stack order, so problems are on
 * screen without scrolling past the quiet ones. 2026-11-22: a 120-PR stack drew every row, about 8000 px, and its
 * seven PRs to fix were scattered through it.
 */
export function quietFold<P extends Pr>(prs: readonly P[], isOpen: (key: string) => boolean, from = QUIET_FOLD_FROM, min = QUIET_FOLD_MIN): StackItem<P>[] {
  if (prs.length <= from) return prs.map(pr => ({ kind: "pr", pr }));
  const out: StackItem<P>[] = [];
  let run: P[] = [];
  const flush = () => {
    if (run.length >= min) { const key = `quiet:${run[0]!.key}`; out.push({ kind: "quiet", key, prs: run }); if (isOpen(key)) out.push(...run.map(pr => ({ kind: "pr" as const, pr }))); }
    else out.push(...run.map(pr => ({ kind: "pr" as const, pr })));
    run = [];
  };
  for (const pr of prs) { if (prTone(pr) === "pending") run.push(pr); else { flush(); out.push({ kind: "pr", pr }); } }
  flush();
  return out;
}

const pendingSends = (w: Workspace) => w.batches.filter(b => !recoveryBatch(b) && b.state === "pending");

/** Snapshot-only merge readiness. Pr controls add the browser's live "merging" read on top. */
export function mergeReady(pr: Pr, w: Pick<Workspace, "prActions">, now = Date.now()): boolean {
  const s = pr.snapshot;
  const queued = QUEUED.includes(s?.graphiteMergeStatus ?? "");
  const recentlySubmitted = w.prActions.some(a => a.kind === "merge" && a.state === "submitted" && a.heads[pr.key] === s?.head && now - Date.parse(a.createdAt) < 30_000);
  // A label queue, or a main only an app may push to: what keeps the PR out of the queue, whatever ships it.
  if (blockedByDesign(prQueue(s))) return mergeBlockers(pr).length === 0 && !recentlySubmitted;
  // GitHub mode: the same verdict Needs you and the merge plan use, so the sheet never offers Merge on a draft, conflict or red check.
  if (forgeMerges(s)) return mergeBlockers(pr).length === 0 && !recentlySubmitted;
  return !realPrError(pr.error) && !!s?.complete && s.state === "OPEN" && s.reviewDecision === "APPROVED" && !s.draft && !s.conflict && !s.failedChecks?.length && !s.checksPending && !queued && !recentlySubmitted;
}
/**
 * Whether the workflow that ships this PR says it can merge now: Graphite's readiness, or GitHub's own verdict. A label
 * queue takes a PR earlier than that, but the developer is asked only for one that would land now: approved, its
 * required checks done.
 */
export const workflowReady = (pr: Pr) => blockedByDesign(prQueue(pr.snapshot)) ? mergeBlockers(pr).length === 0 && githubApproved({ reviewDecision: "", ...pr.snapshot }) && pr.snapshot?.stackReview !== "UNKNOWN" && !pr.snapshot?.checksPending
  : forgeMerges(pr.snapshot) ? mergeBlockers(pr).length === 0 && pr.snapshot?.stackReview !== "UNKNOWN" : graphiteReady(pr.snapshot?.graphiteMergeStatus);

/** Why a pending batch cannot be sent right now, or null when Send is available. Mirrors the server's guards. */
export function sendBlocker(w: Workspace, batch: Batch): string | null {
  if (w.hold) return "Resume follow-up first";
  // The Done check waits for the whole workspace; a repair only for the main agent's own wait (Q96 = A), said in the
  // send decision's words.
  if (completionCheck(batch) && (w.runtimeBusy || w.backgroundBusy)) return capitalize(QUIET_WAIT);
  const main = mainWait(w);
  if (main) return capitalize(MAIN_WAIT[main]);
  if (w.runtimeReason) return w.runtimeReason;
  if (w.batches.some(other => other.id !== batch.id && holdsQueue(other))) return "Another batch is still open";
  return null;
}

type NeedItemBase =
  | { kind: "hold"; key: string; title: string; detail: string }
  | { kind: "retry"; key: string; batchId: string; title: string; detail: string; exhausted: boolean }
  /** One task that went out NO_PROGRESS_CAP times with no change (Q49): Retry sends that task again; the rest of the queue moves on. */
  | { kind: "capped"; key: string; taskKey: string; title: string; detail: string }
  /**
   * A task the agent said only a person can move (Batch.humanOnly): the developer's, never an agent failure
   * (a-human-only-outcome-is-a-human-item). `review`: a review only its reviewer can change, so the item asks for a
   * re-review (the PR sheet's reviewers). Send to agent hands it back (retryTask, the retry_batch tool).
   */
  | { kind: "person"; key: string; taskKey: string; prKey: string | null; review: boolean; /** Only part of the task (Batch.waitingOn): the agent goes on with the rest. */ part: boolean; title: string; detail: string }
  /**
   * The Done check (invariant 291, a-done-check-is-never-a-send): its own kind, never a `send`, so no surface can count
   * or word it as "Send N tasks". It never auto-sends, so it always waits on you; Ask to finish sends it. `detail` says
   * what that does when the main agent is closed (it opens it again).
   */
  | { kind: "finish"; key: string; batchId: string; title: string; detail: string | null; blocker: string | null }
  | { kind: "send"; key: string; batchId: string; title: string; tasks: string[]; /** "2 repairs": what the message holds, in the developer's words (send-words). */ what: string; blocker: string | null;
    /** What Send does that the title doesn't say: it opens a closed main agent again (MAIN_CLOSED_SEND). */ detail?: string;
    /** The PRs its repairs are about: Follow-up's own PR-event brief for one of them folds into this row (shared/needs-block.ts). */ prKeys?: string[];
    /** Only the backlog Auto-send found when it turned on (invariant 203): Home folds these into one line (invariant 249). */ backlog?: true }
  | { kind: "question"; key: string; questionId: string; title: string; detail: string; state: QuestionState; big: string | null;
      /**
       * one-request-one-item: other plugins' items about this same blocked ask (`alertCard`), folded into this card, every
       * one of them: each with its words and its button (pressed through the plugin's own item, `key` alert:<source>/<key>)
       * beside the card's own answer.
       */
      alerts?: Alert[] }
  /**
   * An outside run's stuck item (shared/outside-run.ts): a ticket blocked on something that isn't another ticket, or one
   * the agent set stuck; never overdue. Open chat, never a question. `plugin` names the owner ("From Progress · …").
   */
  | { kind: "stuck"; key: string; plugin: string; title: string; detail: string }
  /**
   * What another plugin needs the developer for (shared/alerts.ts, `follow.attention-set`): its title and detail as the
   * plugin wrote them, and at most one button that runs the plugin's own RPC (`label`; null: none). `failed`: the
   * button's last failure, shown on the row until the plugin clears the item.
   */
  | { kind: "alert"; key: string; source: string; alertKey: string; severity: "warning" | "critical"; label: string | null; failed: string | null; agentId: string | null; title: string; detail: string;
      /** The button opens the link its plugin answers; `field`: one input on the row (shared/alerts.ts). */
      opens?: "link"; field?: AlertField }
  | { kind: "answer"; key: string; questionId: string; title: string; detail: string }
  | { kind: "check"; key: string; actionId: string; title: string; detail: string }
  /** A forward or report to an agent that didn't go out (Workspace.undelivered): Retry or Cancel its queue item. */
  | { kind: "message"; key: string; itemId: string; title: string; detail: string; /** It got to the agent and never ran: its button is Resend. */ stopped?: true }
  | { kind: "merge"; key: string; prKey: string; number: number; title: string; detail: string }
  | { kind: "reviewers"; key: string; prKey: string; number: number; /** Whom Follow-up suggests (reviewerLabel). */ suggested: string[]; title: string; detail: string }
  /**
   * Alike items folded into one row (alike-asks-are-one-row, shared/needs-group.ts): `of` is their kind, `members` each
   * one, still actionable alone. Its one action does all of them.
   */
  | { kind: "group"; key: string; of: NeedItemBase["kind"]; members: NeedItem[]; title: string; detail: string };
/**
 * Every Needs-you item that is about one PR carries `pr`: the row's one-click open of it, and what an agent hands the
 * developer (invariant a-row-that-names-a-pr-opens-it-in-one-click).
 */
export type NeedItem = NeedItemBase & { pr?: PrLink; /** When the developer replied about it (shared/item-reply.ts); it still waits on its own action. */ replied?: string };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** The main agent as the developer knows it: its Paseo title, else "the main agent". */
const capitalize = (s: string) => s[0].toUpperCase() + s.slice(1);
/** The Needs-you Send while Auto is off: how much waits and why, never the workspace's title (say it once, Q51). */
export const autoOffLine = (items: readonly Pick<Task, "kind">[]) => `${sendItems(items)} ready · auto-send is off here`;
export const agentName = (w: Pick<Workspace, "mainAgentTitle">) => w.mainAgentTitle?.trim() || "the main agent";
/** A person task's Needs-you title: whom it waits on, never "didn't finish". */
export function personTitle(t: Pick<Task, "kind" | "title">, ref?: string): string {
  if (ref === undefined) return `${t.title}: waits on a person, not the agent`;
  return t.kind === "review" ? `${ref} waits on its reviewer` : `${ref} waits on a person, not the agent`;
}
/** A task part only a person can move (Batch.waitingOn): the agent goes on with the rest. */
export function partTitle(t: Pick<Task, "kind" | "title">, ref?: string): string {
  if (ref === undefined) return `Part of ${t.title} waits on a person`;
  return t.kind === "review" ? `Part of ${ref} waits on its reviewer` : `Part of ${ref} waits on a person`;
}
/**
 * What the queue says about a PR it can't land, for the developer's item: its line and its next step. A label that never
 * came off is named too: the line may say no failure by then ("Testing in batch 14"), or nothing.
 */
function queueAsk(w: Workspace, key: string, now: number): string {
  const s = w.prs.find(p => p.key === key); const q = s ? prQueueState(s, now) : null;
  const said = queueStuck(q) ? [q.line, q.next].filter(Boolean).map(x => /[.!?\u2026]$/.test(x!) ? x! : `${x}.`).join(" ") : "";
  return `${said ? `${said} ` : ""}The agent tried once${queueAskedAgain(w, key) ? "" : `, and the queue's label ${prQueue(s?.snapshot).needsYou ?? ""} is still on`}.`;
}
/** A capped task's Needs-you title: what is still wrong, in plain words. */
export function cappedTitle(t: Pick<Task, "kind" | "target" | "title"> & Partial<Pick<Task, "key">>): string {
  const pr = `${prRef(t.target)}`;
  if (t.key && queueTask({ key: t.key })) return `The merge queue still can't merge ${pr}`;
  const still = `still there after ${NO_PROGRESS_CAP} messages`;
  switch (t.kind) {
    case "conflict": return `Conflicts on ${pr} are ${still}`;
    case "review": return `Review feedback on ${pr} is ${still}`;
    case "checks": return `Failing checks on ${pr} are ${still}`;
    case "restack": return `${pr} still needs a restack after ${NO_PROGRESS_CAP} messages`;
    default: return `${t.title}: ${still}`;
  }
}

/** Everything waiting on the developer, most urgent first. Each item has exactly one action. */
/** One need as a workspace snooze remembers it: its key plus what it says, so a different hold or blocker is news. */
export const needKey = (i: NeedItem) => `${i.key}|${"detail" in i ? i.detail : i.title}`;

/** A workspace's Later still stands: its time hasn't come and every need it covers was already there when it was set. */
export function workspaceSnoozed(w: Pick<Workspace, "snooze">, items: readonly NeedItem[], now: number): boolean {
  const z = w.snooze;
  if (!z || !items.length) return false;
  if (z.until !== "next-event" && !(Date.parse(z.until) > now)) return false;
  const known = new Set(z.keys);
  return items.every(i => known.has(needKey(i)));
}

/**
 * later-goes-where-the-need-is: what a Later on this row puts off. The agent's inbox flag, when it has one; else the
 * workspace's own needs, on the workspace's own row; null when there is nothing to put off, so no Later is offered. The
 * inbox ignores a Later on an agent it holds no flag for, so a surface never sends one without asking this first.
 */
export function laterTarget(s: { key: string }, row: { needs: unknown } | null | undefined, w: Pick<Workspace, "id"> | null | undefined, needs: readonly NeedItem[]): "agent" | "workspace" | null {
  if (row?.needs) return "agent";
  return w && s.key === `ws:${w.id}` && needs.length ? "workspace" : null;
}

/** The needs that count right now: none while the workspace is in Later. Every count (dot, pill, Home) uses this. */
export function activeNeeds(w: Workspace, now = Date.now()): NeedItem[] {
  const items = needsYou(w, now);
  return workspaceSnoozed(w, items, now) ? [] : items;
}

const withoutQuiet = (w: Pick<Workspace, "questions">, items: NeedItem[]): NeedItem[] => {
  const quiet = new Set(w.questions.flatMap(q => q.quiet ? [q.id] : []));
  return quiet.size ? items.filter(i => !(i.kind === "question" && quiet.has(i.questionId))) : items;
};
/** What `eligibleNeeds` reads of an inbox row: whose it is, whether it is in Later and what its open brief links. */
export type ParkingRow = { agentId: string; workspaceId: string | null; needs: { since: string } | null; snooze: { at: string } | null; brief?: { state: string; questionIds?: string[] } | null };

/**
 * one-eligibility-for-needs-you (invariant 300, #570): what a workspace asks of the developer in Needs you right now.
 * Home, the sidebar, Catch up's deck (the client's and the worker's `catch_up_deck`) all read this one rule, so a
 * question is never dropped by one surface and dealt by another. It is `activeNeeds` (the workspace's own Later) less
 * what an agent's Later put off:
 * - the main agent's row in Later carries the workspace's items, so they wait with it, except a question asked after
 *   that Later was set: a new ask is news, and it shows on its own (the parked items stay parked);
 * - another root agent's row in Later puts off the questions its open brief links, and nothing else.
 * An old question Still needed? asks about (`Question.quiet`, shared/outdated-closes.ts) is in that row instead.
 * A question that waits for one Later is never dealt through another row's brief: a brief that links it is no card of
 * its own (`rowCards`). The workspace view still lists every open item, as before, under its own Later line.
 */
export function eligibleNeeds(w: Workspace, rows: readonly ParkingRow[], now = Date.now(), all: NeedItem[] = needsYou(w, now)): NeedItem[] {
  // `all`: the workspace's needsYou, when the caller already has it (a-check-costs-linear-in-its-workspace: one pass).
  const items = workspaceSnoozed(w, all, now) ? [] : withoutQuiet(w, all);
  if (!items.length) return items;
  const later = rows.filter(r => r.workspaceId === w.id && r.needs && r.snooze);
  if (!later.length) return items;
  const askedAt = new Map(w.questions.map(q => [q.id, Date.parse(q.askedAt)]));
  const parked = new Set<string>();
  let mainSince: number | null = null;
  for (const r of later) {
    if (r.agentId === w.mainAgentId) mainSince = Date.parse(r.snooze!.at);
    if (r.brief?.state === "open") for (const id of r.brief.questionIds ?? []) parked.add(id);
  }
  return items.filter(i => {
    if (i.kind === "question" && parked.has(i.questionId)) return false;
    if (mainSince === null) return true;
    return i.kind === "question" && (askedAt.get(i.questionId) ?? -Infinity) > mainSince;
  });
}

/**
 * The questions another root agent's own Needs-you row carries (invariant 300): its open brief links them, it shows in
 * Needs you (flagged, not in Later, not dropped or Older), and the main agent's brief doesn't link them. That row is
 * the one that shows and deals them, so a question is one row and one card: the workspace's row (or the main agent's)
 * carries every other eligible item. Keyed by agent id.
 */
export function carriedQuestions(w: Workspace, rows: readonly InboxRow[], now = Date.now(), items: readonly NeedItem[] = eligibleNeeds(w, rows, now)): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const eligible = new Set(items.flatMap(i => i.kind === "question" ? [i.questionId] : []));
  if (!eligible.size) return out;
  const mine = rows.filter(r => r.workspaceId === w.id);
  const main = mine.find(r => r.agentId === w.mainAgentId);
  const mainLinks = new Set(main?.brief?.state === "open" && sectionOf(main, now) === "needs" ? main.brief.questionIds ?? [] : []);
  const taken = new Set<string>();
  for (const r of mine) {
    if (r.agentId === w.mainAgentId || r.brief?.state !== "open" || sectionOf(r, now) !== "needs" || flagFate(r, now) !== "show") continue;
    const ids = (r.brief.questionIds ?? []).filter(id => eligible.has(id) && !mainLinks.has(id) && !taken.has(id));
    if (!ids.length) continue;
    ids.forEach(id => taken.add(id));
    out.set(r.agentId, new Set(ids));
  }
  return out;
}

/**
 * The workspace's eligible items less the questions another root agent's row carries (`carriedQuestions`), from one
 * `needsYou` run (`all`, returned too), so a pass over a workspace builds its items once.
 */
export function workspaceNeeds(w: Workspace, rows: readonly InboxRow[], now = Date.now()): { all: NeedItem[]; items: NeedItem[]; carried: Map<string, NeedItem[]> } {
  const all = withoutQuiet(w, needsYou(w, now));
  const items = eligibleNeeds(w, rows, now, all);
  const by = carriedQuestions(w, rows, now, items);
  if (!by.size) return { all, items, carried: new Map() };
  const owner = new Map([...by].flatMap(([agentId, ids]) => [...ids].map(id => [id, agentId] as const)));
  const carried = new Map<string, NeedItem[]>();
  for (const i of items) if (i.kind === "question" && owner.has(i.questionId)) carried.set(owner.get(i.questionId)!, [...carried.get(owner.get(i.questionId)!) ?? [], i]);
  return { all, items: items.filter(i => !(i.kind === "question" && owner.has(i.questionId))), carried };
}

/**
 * Whether a PR asks the developer to add reviewers. The one predicate for Needs you's reviewers item and the inbox's
 * "Add reviewers" flag (server/inbox.ts followUpEvents), so the two never disagree: an open, non-draft PR with no
 * reviewers, in a repository someone is set up to review (a saved list, or people asked there before: invariant 395), that the agent doesn't merge itself, with no reviewer
 * request or merge already in flight. Status invariant reviewers-ask-agrees.
 */
export function asksForReviewers(pr: Pr, w: Pick<Workspace, "prActions">): boolean {
  return developerMerges(pr) && noReviewers(pr) && !pr.snapshot!.draft && askedFor(pr.repo, null).reviewers.length > 0 && !w.prActions.some(a => prActionBlocks(a, [pr.key]));
}

/**
 * What an item's dismissal is pinned to (dismissing-anything-in-needs-you-sends-the-agent-nothing): Dismiss hides the
 * item while this print matches, and a change to what it is about makes a new print, so a real new problem comes back.
 * Per kind, what "changed" means:
 * - merge, reviewers: the PR's head commit (a new push asks again).
 * - retry: the batch, its state, attempts and result (a new failure, or the next attempt failing).
 * - capped, person: the task's fingerprint (what GitHub shows for it) and why it is held.
 * - send: the batch and its tasks' fingerprints (a new batch, or a task added or changed).
 * - decision: the task's revision and ask. hold: the pause's reason. check: the action and its result.
 * - answer: the delivery state and the answer (failed again after a Retry).
 * - message: the queue item and its state (queued past the stuck mark, then failed).
 * A question never needs a print: its dismissal closes it (server/questions.ts dismissQuestion).
 */
export function dismissPrint(i: NeedItem, w: Workspace): string {
  switch (i.kind) {
    case "hold": return `${w.hold ?? ""}`;
    case "retry": { const b = w.batches.find(b => b.id === i.batchId); return `${i.batchId}|${b?.state ?? ""}|${b?.attempts ?? 0}|${b?.result ?? ""}`; }
    case "capped": case "person": { const h = (w.heldTasks ?? []).find(h => h.task.key === i.taskKey); return `${i.taskKey}|${h?.task.fingerprint ?? ""}|${i.detail}`; }
    case "send": case "finish": { const b = w.batches.find(b => b.id === i.batchId); return `${i.batchId}|${(b?.tasks ?? []).map(t => `${t.key}:${t.fingerprint}`).sort().join(",")}`; }
    // An outside ask is keyed by when it was asked too: Remove hides that ask, and a re-ask (new askedAt) comes back.
    case "question": { const q = isOutsideId(i.questionId) ? outsideQuestions(w).find(q => q.id === i.questionId) : undefined; return q ? `${i.questionId}|${q.askedAt}` : i.questionId; }
    case "stuck": return `${i.key}|${i.detail}`;
    // An alert comes back when the plugin says something new about it (its title or how urgent it is).
    case "alert": return `${i.key}|${i.title}|${i.severity}`;
    case "answer": { const a = (w.questions ?? []).find(q => q.id === i.questionId)?.answer; return `${i.questionId}|${a?.delivery.state ?? ""}|${a?.at ?? ""}|${a?.choice ?? ""}|${a?.words ?? ""}`; }
    case "check": return `${i.actionId}|${i.detail}`;
    case "message": { const m = (w.undelivered ?? []).find(m => m.id === i.itemId); return `${i.itemId}|${m?.state ?? ""}`; }
    case "merge": case "reviewers": return `${i.prKey}|${w.prs.find(p => p.key === i.prKey)?.snapshot?.head ?? ""}`;
    // A group is dismissed member by member (its x removes each), so its print is theirs.
    case "group": return i.members.map(m => dismissPrint(m, w)).join("\u0000");
  }
}
/** The developer dismissed this item and it hasn't changed since (dismissPrint). */
export const isDismissedNeed = (w: Pick<Workspace, "dismissed">, key: string, print: string) => !!w.dismissed?.some(d => d.key === key && d.print === print);
/**
 * Whether the reviewers ask for this PR stands: it asks (asksForReviewers) and the developer hasn't dismissed it since
 * its last push. The inbox's "Add reviewers" flag reads this, so dismissing the ask in Needs you drops the agent row's
 * flag too, and the two never disagree (reviewers-ask-agrees).
 */
export function reviewersAskStands(pr: Pr, w: Pick<Workspace, "prActions" | "dismissed">): boolean {
  return asksForReviewers(pr, w) && !isDismissedNeed(w, `reviewers:${pr.key}`, `${pr.key}|${pr.snapshot?.head ?? ""}`);
}

/**
 * Every Needs-you item, dismissed ones included: what Dismiss looks an item up in (server/dismiss.ts) and what
 * workspace_status reads to say what the developer dismissed. Every count and surface reads needsYou.
 */
const allNeedsOnce = perSnapshot((w: Workspace, now: number): NeedItem[] => {
  const items = computeAllNeeds(w, now);
  return markReplied(w, items);
});
const markReplied = (w: Pick<Workspace, "replies">, items: NeedItem[]): NeedItem[] => !w.replies ? items : items.map(i => { const at = repliedAt(w.replies, i.key, i.title); return at ? { ...i, replied: at } : i; });
/** A workspace's rows with alike asks folded (groupNeeds), each group with its own "You replied": it is a new item, so it has no mark until it is looked up. */
export const groupedNeeds = (w: Pick<Workspace, "replies">, items: readonly NeedItem[]): NeedItem[] => markReplied(w, groupNeeds(items));
export const allNeeds = (w: Workspace, now = Date.now()): NeedItem[] => [...allNeedsOnce(w, now)];
/** What needs the developer, most urgent first, without what they dismissed. Answered once per store snapshot and clock reading (perSnapshot); each caller gets its own array. */
const needsYouOnce = perSnapshot((w: Workspace, now: number) => {
  const all = allNeedsOnce(w, now);
  // alike-asks-are-one-row: alike items fold into one row, and items waiting on others leave the list (waitingOnOthers).
  return groupedNeeds(w, liveNeeds(w, all));
});
const liveNeeds = (w: Workspace, all: readonly NeedItem[]) => w.dismissed?.length ? all.filter(i => !isDismissedNeed(w, i.key, dismissPrint(i, w))) : [...all];
/**
 * Every live item one by one: not dismissed, not grouped, waiting-on-others included. For checks about single items
 * (the status invariants); surfaces and counts read `needsYou`.
 */
export const liveNeedItems = (w: Workspace, now = Date.now()): NeedItem[] => liveNeeds(w, allNeedsOnce(w, now));
/** `needsYou` before grouping: what a surface holds in place (a clicked row) before it groups (groupNeeds). */
export const ungroupedNeeds = (w: Workspace, now = Date.now()): NeedItem[] => liveNeedItems(w, now).filter(i => !waitsOnOthers(i));
/** What waits on someone else (a reviewer, another person): the quiet "N waiting on others" line, never counted. */
export const waitingOnOthers = (w: Workspace, now = Date.now()): NeedItem[] => waitingItems(liveNeeds(w, allNeedsOnce(w, now)));
export const needsYou = (w: Workspace, now = Date.now()): NeedItem[] => [...needsYouOnce(w, now)];
/**
 * The send that waits on the developer and can go now (invariant 317, a-send-that-waits-on-you-has-its-send): the one
 * decision every surface reads to offer its Send (Home's and the sidebar view's row chip, the new view's index chip and
 * page, NeedsYouList). A blocked send names its blocker instead, so no surface offers a Send the server refuses.
 */
export const sendAsk = (items: readonly NeedItem[]): Extract<NeedItem, { kind: "send" }> | null =>
  items.find((i): i is Extract<NeedItem, { kind: "send" }> => i.kind === "send" && !i.blocker) ?? null;
/**
 * one-request-one-item: which live alerts are a blocked task's card (`alertCard`), by question id, every one that
 * matches (two plugins, or one plugin's two items, about the same ask all ride the one card). Such an alert is that
 * card in every list and count: never a row of its own. One the developer dismissed (and the plugin hasn't changed
 * since, the alert row's own print) rides nowhere: its button doesn't come back on the card without Undo.
 */
export function alertsOnCards(w: Pick<Workspace, "alerts" | "questions" | "obligations" | "dismissed">, now: number): Map<string, Alert[]> {
  const out = new Map<string, Alert[]>();
  for (const a of liveAlerts(w, now)) {
    const key = alertNeedKey(a);
    if (isDismissedNeed(w, key, `${key}|${a.title}|${a.severity}`)) continue;
    const card = alertCard(a, w.questions ?? [], w.obligations);
    if (card) out.set(card.id, [...out.get(card.id) ?? [], a]);
  }
  return out;
}
/** A workspace's live alerts (shared/alerts.ts), critical first, then the oldest. */
export const liveAlerts = (w: Pick<Workspace, "alerts">, now: number): Alert[] => (w.alerts ?? []).filter(a => alertLive(a, now)).sort(alertOrder);
/** The Assistant's own open rows (a secret it asked for): live and not removed. Its questions are `assistantAsks`. */
export const assistantAlerts = (state: Pick<State, "assistant">, now: number): Alert[] => !state.assistant ? []
  : liveAlerts(state.assistant, now).filter(a => !isDismissedNeed(state.assistant!, alertNeedKey(a), dismissPrint(alertItem(a), state.assistant!))).slice(0, SCALE.perWorkspace)
    // The app gets these rows without the record, so the developer's Reply travels on them.
    .map(a => { const at = repliedAt(state.assistant!.replies, alertNeedKey(a), a.title); return at ? { ...a, repliedAt: at } : a; });
const alertItem = (a: Alert): NeedItem => ({ kind: "alert", key: alertNeedKey(a), source: a.source, alertKey: a.key, severity: a.severity, label: a.action?.label ?? null,
  failed: alertFailed(a), agentId: a.agentId, title: a.title, detail: a.detail ?? "",
  ...(a.action?.opens ? { opens: a.action.opens } : {}), ...(a.action?.field ? { field: a.action.field } : {}), ...(a.repliedAt ? { replied: a.repliedAt } : {}) });
/** The asks whose command runs (a-running-command-needs-nobody), as items: never listed or counted, only drawn where their card is. */
export const runningItems = (w: Pick<Workspace, "questions">): NeedItem[] => (w.questions ?? []).filter(q => questionOpen(q) && runsNow(q))
  .map(q => ({ kind: "question", key: `question:${q.id}`, questionId: q.id, title: q.title, detail: q.question, state: questionState(q), big: q.big }));
/** A workspace whose Needs you is shown: tracked and not archived. Every other one lists nothing, on purpose. */
export const needsYouShown = (w: Pick<Workspace, "enable_tracking" | "archived">): boolean => !!w.enable_tracking && !w.archived;
function computeAllNeeds(w: Workspace, now: number): NeedItem[] {
  if (!needsYouShown(w)) return [];
  const items: NeedItem[] = [];
  // Follow-up's own questions, then an open outside run's asks ("Progress Q1"): one list, one answer flow. An ask
  // answered in its owner's UI is on its way there and counts nowhere (outsideAskOpen).
  const outside = outsideQuestions(w);
  const questions = outside.length ? [...(w.questions ?? []), ...outside.filter(q => !q.outside.answeredThere)] : w.questions ?? [];
  // A capped task or an uncertain action about one tracked PR links it like the merge and reviewers rows do.
  const linkFor = (key: string) => { const pr = w.prs.find(p => p.key === key); return pr ? { pr: prLink(pr) } : {}; };
  // A question that stopped the agent outranks everything: nothing moves until it's answered.
  // parked-names-its-wake: a question the developer answered "later" is out of Needs you until its time (shared/question-later.ts).
  const open = questions.filter(q => questionOpen(q) && !deferredNow(q as { later?: { until: string } | null }, now));
  // one-request-one-item: another plugin's item about a blocked task's ask is that task's card, with the plugin's button.
  const onCards = alertsOnCards(w, now);
  const carried = new Set([...onCards.values()].flat());
  const questionItem = (q: (typeof open)[number], state: QuestionState): NeedItem => {
    const on = onCards.get(q.id);
    return { kind: "question", key: `question:${q.id}`, questionId: q.id, title: q.title, detail: `${(q as { running?: { asks?: boolean } }).running?.asks ? COMMAND_ASKS : ""}${q.question}`, state, big: q.big, ...(on ? { alerts: on } : {}) };
  };
  for (const q of open.filter(q => questionState(q) === "stopped")) items.push(questionItem(q, "stopped"));
  // Another plugin's urgent item comes next: the machine or a guard needs a person before work can move.
  const alerts = liveAlerts(w, now).filter(a => !carried.has(a));
  for (const a of alerts.filter(a => a.severity === "critical")) items.push(alertItem(a));
  if (w.hold && !quotaHold(w)) items.push({ kind: "hold", key: "hold", title: "Follow-up is paused", detail: w.hold });
  // A batch whose review changed, went away or was sent again (Batch.movedOn) isn't stuck: it never shows as failing.
  for (const b of w.batches.filter(b => !recoveryBatch(b) && stuckBatch(b) && !(w.completion && completionCheck(b)))) {
    items.push({ kind: "retry", key: `retry:${b.id}`, batchId: b.id, exhausted: b.attempts >= 3,
      title: stuckLine(b),
      detail: b.result || (b.state === "uncertain" ? "Delivery wasn't confirmed." : "The main agent reported a blocker.") });
  }
  for (const h of (w.heldTasks ?? []).filter(h => h.held === "capped"))
    items.push({ kind: "capped", key: `capped:${h.task.key}`, taskKey: h.task.key, title: cappedTitle(h.task), ...linkFor(h.task.target),
      detail: queueTask(h.task) ? queueAsk(w, h.task.target, now) : `Sent ${NO_PROGRESS_CAP} times and GitHub shows no change. Check ${agentName(w)}'s chat, then retry.` });
  for (const h of (w.heldTasks ?? []).filter(h => h.held === "person")) {
    const why = [...w.batches].reverse().find(b => b.humanOnly && b.state === "completed" && b.tasks.some(t => t.key === h.task.key))?.result;
    const pr = w.prs.find(p => p.key === h.task.target);
    items.push({ kind: "person", key: `person:${h.task.key}`, taskKey: h.task.key, prKey: pr?.key ?? null, review: h.task.kind === "review", part: false, title: personTitle(h.task, pr ? prRef(pr.key) : undefined), ...linkFor(h.task.target),
      detail: why || `${capitalize(agentName(w))} says nothing is left for an agent here.` });
  }
  // a-person-part-is-a-person-item: the part of a task the agent said only a person can move, while its PR is open and
  // the whole task isn't already a person item. The rest of the task goes on with the agent.
  const parts = new Map<string, Task>();
  for (const b of w.batches) for (const t of b.tasks) parts.set(t.key, t);
  for (const t of parts.values()) {
    const part = personPart(w, t.key);
    const pr = part ? w.prs.find(p => p.key === t.target) : undefined;
    if (!part || (pr && pr.snapshot?.state && pr.snapshot.state !== "OPEN") || (w.heldTasks ?? []).some(h => h.held === "person" && h.task.key === t.key)) continue;
    items.push({ kind: "person", key: `person:${t.key}`, taskKey: t.key, prKey: pr?.key ?? null, review: t.kind === "review", part: true, title: partTitle(t, pr ? prRef(pr.key) : undefined), ...linkFor(t.target), detail: part.text });
  }
  for (const a of w.prActions.filter(a => a.state === "uncertain")) {
    const numbers = a.prs.map(key => `${prRef(key)}`).join(", ");
    items.push({ kind: "check", key: `check:${a.id}`, actionId: a.id, ...(a.prs.length === 1 ? linkFor(a.prs[0]) : {}), title: `Check the ${a.kind === "merge" ? "merge" : a.kind === "request_reviewers" ? "reviewer request" : "merge-when-ready change"} on ${numbers}`, detail: a.result });
  }
  // The queue's rare loud case (a-message-is-saved-before-sent-and-arrives-once): the agent's conversation is gone, so
  // it is the developer's to check and Retry. Everything else, an unknown arrival included, retries on its own
  // (a-queued-message-never-stops-short).
  for (const q of questions.filter(q => q.answer?.delivery.state === "failed"))
    items.push({ kind: "answer", key: `answer:${q.id}`, questionId: q.id, title: `Your ${q.id} answer: Failed`, detail: deliveryStatus({ state: "failed", reason: q.answer!.delivery.reason }).detail });
  // A message with no card of its own that didn't go out (a-message-is-saved-before-sent-and-arrives-once).
  for (const m of w.undelivered ?? [])
    if (m.text !== undefined) items.push({ kind: "message", key: `message:${m.id}`, itemId: m.id, title: STOPPED_REASON, detail: `To ${m.agentTitle?.trim() || "an agent"}: ${m.text.replace(/\s+/g, " ").trim()}`, stopped: true });
    else items.push({ kind: "message", key: `message:${m.id}`, itemId: m.id, title: `A message to ${m.agentTitle?.trim() || "an agent"} didn't go out`,
      detail: m.state === "failed" ? deliveryStatus({ state: "failed", reason: m.reason }).detail : `${m.reason ? `${sentence(m.reason)} ` : ""}Follow-up keeps retrying; Retry tries now, Cancel drops it.` });
  // An answer delivered to the agent that its owner's file still shows open after the agent's next turn: back once for
  // that delivery, with Send again (server/outside-answers.ts comebacks).
  for (const q of outside.filter(q => q.outside.comeback && q.answer?.delivery.state === "sent" && !q.outside.answeredThere))
    items.push({ kind: "answer", key: `answer:${q.id}`, questionId: q.id, title: `Your ${q.id} answer was sent; ${q.outside.plugin} still shows it open`, detail: "Send it again, or check the agent's chat." });
  for (const q of open.filter(q => questionState(q) !== "stopped")) items.push(questionItem(q, questionState(q)));
  // The open run's stuck items (blocked, or set stuck by the agent; overdue stays off Needs you).
  if (runOpen(w.outsideRun)) for (const st of w.outsideRun.stuck)
    items.push({ kind: "stuck", key: `stuck:${st.id}`, plugin: w.outsideRun.plugin, title: st.ticket ? `Stuck · ${st.ticket}` : "Stuck", detail: `From ${w.outsideRun.plugin} · ${st.text}` });
  for (const a of alerts.filter(a => a.severity !== "critical")) items.push(alertItem(a));
  // A blocked task asks through its card (the question above), or the question that covers it (one-decision-one-card).
  // There is no second, unanswerable kind of row for it: the worker's store makes the card on every commit and load
  // (a-task-ask-is-always-answerable, server/questions.ts settleTaskAsks).
  // Repairs Auto won't send (an agent the developer hasn't messaged within the active window) wait on you just like hand-sent ones (shared/status.ts).
  const view = batchView(w, now);
  const idleWait = (b: Batch) => view?.batch.id === b.id && view.phase === "queued" && view.waitingOn === "you" && !w.hold && !w.goneAgent && !w.dormant;
  // finished-is-one-function: a finished workspace skips Ready to finish and goes to Ready to archive (Ask to finish
  // stays in the row menu).
  for (const b of pendingSends(w).filter(b => completionCheck(b) ? !w.completion && !finished(w).finished : !w.enable_auto_sends || idleWait(b))) {
    items.push(completionCheck(b)
      ? { kind: "finish", key: `send:${b.id}`, batchId: b.id, blocker: sendBlocker(w, b), title: FINISH_LINE, detail: mainClosed(w) ? MAIN_CLOSED_FINISH : null }
      : { kind: "send", key: `send:${b.id}`, batchId: b.id, tasks: b.tasks.map(t => t.title), what: sendItems(b.tasks), blocker: sendBlocker(w, b),
      ...(mainClosed(w) ? { detail: MAIN_CLOSED_SEND } : {}),
      prKeys: [...new Set(b.tasks.flatMap(t => t.target.includes("#") ? [t.target] : []))],
      // Say it once: the tasks are rows in Tasks; the send item says only why it waits on you, and its button how many.
      ...(w.enable_auto_sends && w.sendWait !== "stale" && w.sendWait !== "unloaded" && backlogOnly(w, b) ? { backlog: true as const } : {}),
      title: w.enable_auto_sends ? capitalize(w.sendWait !== "stale" && w.sendWait !== "unloaded" && backlogOnly(w, b) ? BASELINE_REASON : STALE_REASON) : autoOffLine(b.tasks) });
  }
  const blocking = (pr: Pr) => w.prActions.some(a => prActionBlocks(a, [pr.key]));
  // One click merges the PR and its unmerged downstack (a-click-on-merge-merges), so Merge is offered only when every
  // PR it would merge can merge: never a button the plan will refuse. A stack it can't read keeps the PR's own verdict.
  // Each PR's own verdict once: every PR's stack check reads the PRs under it, so recomputing made a long stack's
  // check cubic (invariant a-check-costs-linear-in-its-workspace; tests/pr-scale.test.ts).
  const own = new Map<string, boolean>();
  const canMerge = (p: Pr) => { let v = own.get(p.key); if (v === undefined) own.set(p.key, v = mergeReady(p, w, now) && workflowReady(p) && !blocking(p)); return v; };
  const holding = downstackScan(w.prs, p => canMerge(p) || queuedBelow(p));
  const stackReady = (pr: Pr) => { const by = holding(pr.key); return by === "unreadable" || by === null; };
  for (const pr of stackOrder(w.prs)) {
    // Only offer Merge here when the PR's workflow (Graphite, or GitHub itself) agrees; otherwise the PR sheet explains what is missing.
    // A PR the agent merges itself (its own register_pr answer, else a No review repository) is the agent's work in
    // flight, never the developer's merge or review. Invariant a-no-review-repo-never-asks-for-review-or-merge. A PR in
    // a repository the developer can't merge in waits on its maintainers (a-pr-you-cant-merge-never-asks-you).
    if (!developerMerges(pr)) continue;
    if (canMerge(pr) && stackReady(pr)) items.push({ kind: "merge", key: `merge:${pr.key}`, prKey: pr.key, number: pr.number, pr: prLink(pr), title: forgeMerges(pr.snapshot) && pr.snapshot!.reviewDecision !== "APPROVED" ? `${refOf(pr.repo, pr.number)} is ready to merge` : `${refOf(pr.repo, pr.number)} is approved`, detail: pr.snapshot!.title });
    // One ask per PR (one-reviewers-ask-per-pr): it names whom Follow-up suggests, so Follow-up's own reviewers brief
    // folds into it (shared/needs-block.ts) instead of drawing a second ask for the same PR.
    else if (asksForReviewers(pr, w)) { const pick = askedFor(pr.repo, pr.snapshot!.reviewers?.author); const suggested = pick.reviewers.map(reviewerLabel); items.push({ kind: "reviewers", key: `reviewers:${pr.key}`, prKey: pr.key, number: pr.number, pr: prLink(pr), suggested, title: reviewersAsk(refOf(pr.repo, pr.number), suggested, `${refOf(pr.repo, pr.number)} has no reviewers`, pick.source === "recent" ? askedFrom(pick.source, pick.key) : null), detail: pr.snapshot!.title }); }
  }
  // One Merge per stack: the topmost ready PR's Merge names and merges the PRs under it ("Merge 3 PRs"), so a ready PR
  // under it isn't a second ask for the same decision. Merging only a lower one stays in its PR sheet.
  const merges = items.filter((i): i is Extract<NeedItem, { kind: "merge" }> => i.kind === "merge");
  // Walk each Merge's parents only until a PR another Merge already covers: everything under it is covered too, so
  // the whole pass reads each PR once (a downstack per Merge was quadratic on a long, all-ready stack).
  const covered = new Set<string>();
  const parentOf = merges.length > 1 ? new Map(w.prs.map(p => [p.key, p.parent] as const)) : new Map<string, string | null>();
  if (merges.length > 1) for (const m of merges) {
    if (holding(m.prKey) === "unreadable") continue;
    for (let k = parentOf.get(m.prKey) ?? null; k !== null && !covered.has(k); k = parentOf.get(k) ?? null) covered.add(k);
  }
  return items.filter(i => i.kind !== "merge" || !covered.has(i.prKey));
}

/**
 * An agent is on what the merge queue says about this PR (invariant 1235), the main one or the PR's own: its message is
 * on the way or with the agent, or the queue still has its time to try the fix. Not while the message waits for the developer, nor
 * once a fix didn't help: then the PR is the developer's.
 */
export function queueFixing(w: Workspace, key: string, now = Date.now()): boolean {
  const id = `${QUEUE_TASK}${key}`;
  if (!w.enable_tracking || w.archived || w.heldTasks?.some(h => h.task.key === id)) return false;
  if (w.ownerRepairs?.some(r => openOwnerRepair(r) && r.tasks.some(t => t.key === id))) return true;
  const batch = w.batches.findLast(b => b.tasks.some(t => t.key === id) && b.state !== "cancelled");
  if (batch?.state === "pending") return !w.hold && !w.goneAgent && !allNeeds(w, now).some(i => i.kind === "send" && i.batchId === batch.id);
  return !!batch && ["sending", "sent"].includes(batch.state) || queueRetrying(w, { key: id, target: key }, now);
}
/** Already in a label queue: the PRs above it join on their own, so it never holds their merge (invariant 1234). */
const queuedBelow = (p: Pr): boolean => labelQueue(prQueue(p.snapshot)) && inQueue(prQueueState(p));
/** Why a downstack PR holds a merge, in a few words, in the rows' words ("checks failed"). */
function holdReason(p: Pr): string {
  const s = p.snapshot;
  if (!s?.complete || realPrError(p.error)) return "status unknown";
  if (s.conflict) return "conflicts";
  if (s.failedChecks?.length) return "checks failed";
  if (checksState(s) === "running") return "checks running";
  if (checksState(s) === "not-started") return "checks not started";
  if (checksState(s) === "cancelled") return "a check cancelled";
  if (s.draft) return "a draft";
  if (s.threads?.length) return "open threads";
  if (s.reviewDecision !== "APPROVED") return "not approved yet";
  return forgeMerges(s) ? `${forgeName(s)} can't merge it yet` : "Graphite can't merge it yet";
}
/**
 * Approved PRs that Merge isn't offered on because a PR under them can't merge yet (a-click-on-merge-merges: a Merge
 * row merges its whole downstack). Needs you leaves them out (the PR below is the agent's repair), so the panel's
 * Pull requests card and Home's detail pane say it: "#143 approved · waits on #142 (checks failed)". An approved PR
 * never goes quiet.
 */
export function heldMerges(w: Workspace, now = Date.now()): { pr: Pr; by: Pr; line: string }[] {
  if (!w.enable_tracking || w.archived) return [];
  const blocking = (pr: Pr) => w.prActions.some(a => prActionBlocks(a, [pr.key]));
  const own = new Map<string, boolean>();
  const canMerge = (p: Pr) => { let v = own.get(p.key); if (v === undefined) own.set(p.key, v = mergeReady(p, w, now) && workflowReady(p) && !blocking(p)); return v; };
  const holding = downstackScan(w.prs, p => canMerge(p) || queuedBelow(p));
  const out: { pr: Pr; by: Pr; line: string }[] = [];
  for (const pr of stackOrder(w.prs)) {
    if (!developerMerges(pr) || !canMerge(pr)) continue;
    const by = holding(pr.key);
    if (by && by !== "unreadable") out.push({ pr, by, line: `${refOf(pr.repo, pr.number)} ${forgeMerges(pr.snapshot) && pr.snapshot!.reviewDecision !== "APPROVED" ? "is ready" : "approved"} · waits on ${refOf(by.repo, by.number)} (${holdReason(by)})` });
  }
  return out;
}

/** `landed`: on the PR count part only, how many of its PRs merged or closed (a header leaves out a count of 0). */
export type HeadlinePart = { text: string; tone?: "warning" | "danger" | "success"; landed?: number };
/**
 * Where a set of PRs stands, merged and closed both counted as done (`closed-prs-are-settled`): "2 of 6 PRs merged,
 * 1 closed", "All 3 PRs closed", "4 PRs merged, 2 closed". `noun` false drops "PRs" for a stack row ("2 of 6 merged").
 * `short`: the short noun (shared/forge.ts `changeNoun(...).short`): "MR" when every PR counted is on GitLab.
 */
export function prCountText({ merged, closed, total }: { merged: number; closed: number; total: number }, noun = true, short = "PR"): string {
  const prs = (n: number) => noun ? plural(n, short) : `${n}`;
  if (merged + closed < total) return `${merged} of ${prs(total)} merged${closed ? `, ${closed} closed` : ""}`;
  if (!closed || !merged) {
    const word = closed ? "closed" : "merged";
    return total === 1 ? (noun ? `${short} ${word}` : `1 ${word}`) : `All ${prs(total)} ${word}`;
  }
  return `${prs(merged)} merged, ${closed} closed`;
}
/**
 * A stack's fold of its finished PRs, merged and closed counted apart (`closed-prs-are-settled`): "3 more merged",
 * "3 more: 2 merged, 1 closed", "2 more closed"; opened, "Hide merged", "Hide merged and closed", "Hide closed".
 */
export function doneFoldWords(merged: number, closed: number): { show: string; hide: string; spoken: string } {
  const n = merged + closed;
  const what = merged && closed ? "merged and closed" : closed ? "closed" : "merged";
  return { show: merged && closed ? `${n} more: ${merged} merged, ${closed} closed` : `${n} more ${what}`, hide: `Hide ${what}`, spoken: `${n} ${what} PR${n === 1 ? "" : "s"}` };
}
/**
 * "2 of 6 PRs merged, 3 need you, 1 to fix": counts that say where the work stands. `needs`: the Needs-you count to
 * say, when the caller already has it (the new workspace view passes shared/view-r.ts needsCount, so its header, its
 * section and its overview say one number, `one-needs-you-count`); a count also shows beside Done then.
 */
export function headline(w: Workspace, now = Date.now(), needs?: number): HeadlinePart[] {
  const bar = stackBar(w, now);
  const parts: HeadlinePart[] = [];
  const state = summary(w, now);
  const needPart = (n: number): HeadlinePart[] => n ? [{ text: `${n} need${n === 1 ? "s" : ""} you`, tone: "warning" }] : [];
  const short = changeNoun(w.prs.map(p => p.repo)).short;
  if (state.status === "done") {
    const unconfirmed = w.completion?.unconfirmed ?? [];
    const closed = w.prs.filter(p => prState(p) === "CLOSED").length, shipped = w.prs.length - closed;
    const done = (verb: string) => `Done · ${shipped || !closed ? `${plural(shipped, short)} ${verb}${closed ? `, ${closed} closed` : ""}` : `${plural(closed, short)} closed`}`;
    return unconfirmed.length ? [{ text: done("merged"), tone: "success" }, { text: `deploy unconfirmed for ${unconfirmedRefs(unconfirmed)}`, tone: "warning" }, ...needPart(needs ?? 0)]
      : [{ text: done("shipped"), tone: "success" }, ...needPart(needs ?? 0)];
  }
  parts.push(bar.total ? { text: prCountText(bar, true, short), landed: bar.merged + bar.closed } : { text: "No PRs registered yet" });
  parts.push(...needPart(needs ?? needsYou(w, now).length));
  // A PR whose only open condition waits on a person (a-human-only-outcome-is-a-human-item) isn't the agent's to fix.
  const personOnly = (p: Pr) => !p.snapshot?.conflict && !p.snapshot?.failedChecks?.length && !!w.heldTasks?.some(h => h.held === "person" && h.task.target === p.key);
  const repair = w.prs.filter(p => needsRepair(p) && !personOnly(p));
  // Red only when one of them is in nobody's hands (shared/overview-waits.ts fixHandled, invariant 295).
  if (repair.length) parts.push({ text: `${repair.length} to fix`, ...(repair.some(p => !fixHandled(p, w, now)) ? { tone: "danger" as const } : {}) });
  return parts;
}

export type LiveIcon = "spinner" | "sent" | "done" | "paused" | "waiting" | "alert" | "failing" | "idle";
/** What is happening right now, in one line, with the time it started when known. */
/**
 * The panel header's live line. Say it once (Q49): while a message is queued, the Messages to the agent card below carries when
 * and why, so the header says only who and what. Home has no strip and keeps liveLine's full line.
 */
export function headerLine(w: Workspace, now = Date.now()): { icon: LiveIcon; text: string; since: string | null } {
  const live = liveLine(w, now);
  const view = batchView(w, now);
  if (view?.phase !== "queued" || view.kind !== "repairs" || live.text !== view.line) return live;
  const to = w.mainAgentTitle?.trim() || "the main agent";
  return { icon: live.icon, text: `${sendItems(view.batch.tasks)} queued for ${to}`, since: null };
}

export const liveLine = perSnapshot(computeLiveLine);
function computeLiveLine(w: Workspace, now: number): { icon: LiveIcon; text: string; since: string | null } {
  const state = summary(w, now);
  if (state.status === "done") {
    const unconfirmed = w.completion?.unconfirmed ?? [];
    return { icon: "done", text: unconfirmed.length ? `Ready to archive once you've checked ${unconfirmed.length === 1 ? `${unconfirmedRefs(unconfirmed)}'s deploy` : `the deploys of ${unconfirmedRefs(unconfirmed)}`}` : "Ready to archive", since: w.completion?.declaredAt ?? null };
  }
  if (w.hold) return { icon: "paused", text: "Paused until you resume", since: w.interruption?.at ?? null };
  const stopped = (w.questions ?? []).find(q => questionOpen(q) && !runsNow(q) && questionState(q) === "stopped");
  if (stopped) return { icon: "paused", text: `Main agent stopped until you answer ${stopped.id}`, since: stopped.askedAt };
  const view = batchView(w, now);
  if (view?.phase === "sent" && view.kind !== "recovery") return { icon: "sent", text: view.line, since: view.batch.activityAt ?? view.batch.sentAt };
  // A repair with the PR's own agent (shared/owner-line.ts), said like the main agent's.
  const own = ownerLine(w);
  if (own?.phase === "sent") return { icon: "sent", text: own.line, since: own.since };
  if (w.runtimeReason) return { icon: "waiting", text: w.runtimeReason, since: null };
  // Queued work, in the same words as the agent card and Home (shared/status.ts). Repairs you send by hand live in Needs you.
  if (view?.phase === "queued" && (view.kind === "finish" || w.enable_auto_sends)) return { icon: "waiting", text: view.line, since: view.batch.createdAt };
  if (own) return { icon: "waiting", text: own.line, since: null };
  // Say who: the main agent only when it is its own turn (Q96 = A), never for a subagent at work beside an idle main.
  if (w.runtimeBusy) return { icon: "spinner", text: mainWait(w) === "turn" ? "Main agent is working" : "Agents in this workspace are working", since: null };
  // A working task spins only while its recorded agent is running (invariant `a-task-only-says-working-when-its-agent-is`).
  // Otherwise it says what the task row says: "<agent> idle", "<agent> closed", "Agent unavailable" or "In progress", with no spinner.
  const live = liveWorkingTask(w);
  if (live) return { icon: "spinner", text: live.title, since: null };
  const runs = commandRunning(w.questions);
  if (runs) return { icon: "spinner", text: runs, since: null };
  // A due task is what the agent owes next, so the line names it, not whichever task comes first (a waiting one whose
  // PR is still in review). Stale says so: the agent was told twice and didn't answer.
  const owed = owedTask(w, now);
  if (owed) return { icon: "waiting", text: `${owed.stale ? "Stale" : "Due"}: ${owed.o.title}`, since: null };
  // A task moved to another host is finished here (finishedTask): never this line.
  const working = followUpObligations(w).find(o => o.status === "working" && !o.movedTo);
  // The row's own words (working-means-something-is-moving: what moves it, or "Stopped 20m ago · <agent> idle").
  if (working) return { icon: "waiting", text: `${working.title} · ${(movingLine(working, w, w.taskAgents ?? {}, now) ?? workingLine(working, w.taskAgents ?? {})).text}`, since: null };
  // A wait the agent declared (a waiting task: a release, a reload window, a detached job) says what it waits on. The
  // waiting icon, Home's Waiting group and the brief's "Waiting on others" already say it waits, so the line doesn't.
  // With what moves it ("· after #232 merges"), so the line never reads as if that task were happening now.
  // A wait with its own check-back time names the time (the soonest one): "Registry publish · checks back 12:15".
  const timed = followUpObligations(w).filter(o => o.status === "waiting" && !o.movedTo && o.enable_follow_up && pendingAt(o.trigger)).sort((a, b) => a.trigger!.at!.localeCompare(b.trigger!.at!))[0];
  // A running agent recorded on it comes first (waitingOn, a-waiting-task-names-its-blocker).
  const named = (o: typeof timed, moves: string | null) => { const on = waitingOn(o!, w, w.taskAgents ?? {}, moves)?.text ?? moves; return { icon: "waiting" as const, text: on ? `${o!.title} · ${on[0].toLowerCase()}${on.slice(1)}` : o!.title, since: null }; };
  if (timed) return named(timed, `Checks back ${clockLabel(timed.trigger!.at!, now)}`);
  const waiting = followUpObligations(w).find(o => o.status === "waiting" && !o.movedTo);
  if (waiting) { const d = taskDue(waiting, w, now); return named(waiting, d && !d.due && !titleSaysTrigger(waiting.title, d.label) ? d.label : null); }
  // GitHub off (works-without-github): nothing is retrying and the statuses below are from before, so the line says
  // why, in the Pull requests card's words (githubOffLine), never "retrying".
  if (w.githubOff && w.prs.some(p => !finishedPr(p))) return { icon: "waiting", text: githubOffLine(w.githubOff)!.title, since: null };
  if (w.prs.some(p => !statusKnown(p))) return { icon: "alert", text: "Some PR status is unavailable · retrying", since: null };
  // The worst open PR first (a-pr-summary-says-the-worst): failing checks before running ones, never the reverse.
  const failing = w.prs.filter(p => p.snapshot?.state === "OPEN" && p.snapshot.failedChecks?.length);
  // Red, in the rows' words ("Checks failed"): a failed check is a repair, not something waiting on the developer.
  if (failing.length) return { icon: "failing", text: failing.length === 1 ? `Checks failed on ${refOf(failing[0]!.repo, failing[0]!.number)}` : `Checks failed on ${failing.length} ${changeNoun(failing.map(p => p.repo)).shorts}`, since: null };
  if (w.prs.some(p => p.snapshot?.state === "OPEN" && checksState(p.snapshot) === "running")) return { icon: "waiting", text: "Checks are running", since: null };
  const open = w.prs.filter(p => p.snapshot?.state === "OPEN");
  // Every open PR is a draft: it is not waiting on review or merges yet.
  if (open.length && open.every(p => p.snapshot?.draft)) {
    if (open.length === 1) {
      const p = open[0]!;
      const checks = checksState(p.snapshot!);
      const detail = checks === "passed" ? "checks passed" : null;
      const ref = refOf(p.repo, p.number);
      return { icon: "waiting", text: detail ? `${ref} is a draft · ${detail}` : `${ref} is a draft`, since: null };
    }
    return { icon: "waiting", text: `${open.length} draft ${changeNoun(open.map(p => p.repo)).shorts}`, since: null };
  }
  // Every open PR is one only its repository's maintainers can merge: say who it waits on (a-pr-you-cant-merge-never-asks-you).
  if (open.length && open.every(p => whoMerges(p) === "maintainers")) return { icon: "waiting", text: maintainersWait(open.map(p => p.repo)), since: null };
  if (open.length) return { icon: "waiting", text: "Waiting on review and merges", since: null };
  return { icon: "idle", text: doneCheckLine(w) ?? "Waiting for the main agent to declare Done", since: null };
}

/**
 * The waiting task's title already names what moves it (P3-15: "Check retries in staging after the deploy · after #143
 * deploys"): the same PR, or the same kind of event (a merge, a deploy). Then the line says the title alone.
 */
export function titleSaysTrigger(title: string, trigger: string): boolean {
  const t = title.toLowerCase(); const l = trigger.toLowerCase();
  if (refsIn(l).some(r => hasRef(t, r.ref))) return true;
  return (/\bdeploys?\b/.test(l) && /\bdeploy/.test(t)) || (/\bmerges?\b/.test(l) && /\bmerg/.test(t));
}

export const statusGroups: { status: Status; title: string; short: string }[] = [
  { status: "needs-you", title: "Needs you", short: "Needs you" },
  { status: "handling", title: "Agent working", short: "Working" },
  { status: "waiting", title: "Waiting", short: "Waiting" },
  { status: "active", title: "In progress", short: "In progress" },
  { status: "done", title: "Done · ready to archive", short: "Done" },
];

/** Overview grouping: anything with a developer action counts as Needs you, even when the agent is busy. */
export function overviewStatus(w: Workspace, now = Date.now()): Status {
  const status = summary(w, now).status;
  if (status === "done") return status;
  return needsYou(w, now).length ? "needs-you" : status;
}

export function ago(iso: string | null | undefined, now = Date.now()): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return "";
  // one-age-per-ask: whole minutes elapsed, floored, as `age` (shared/inbox.ts) counts them, so "Asked 39m ago" and a
  // row's "39m" never disagree by a rounding (2026-11-29 polish audit P2-3: 39m, 34m and 40m for one question).
  const m = Math.max(0, Math.floor((now - at) / 60_000));
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 && h < 6 ? `${h}h ${m % 60}m ago` : `${h}h ago`;
  const d = Math.floor(h / 24);
  return d < 30 ? `${d}d ago` : dateText(new Date(at), [], { month: "short", day: "numeric" });
}

/** "Fix checks on acme/app#4" reads as "Fix checks on #4" when the workspace only has one repository. */
export function shortRefs(text: string, w: Pick<Workspace, "prs">): string {
  const repos = new Set(w.prs.map(p => p.repo));
  if (repos.size !== 1) return text;
  const [repo] = repos;
  return dropRepoFromRefs(text, repo);
}
