import { closedTaskReason } from "../shared/finished";
import { realPrError } from "../shared/pr-error";
import { followUpObligations } from "../shared/follow-up";
import { taskSchedule } from "../shared/task-trigger";
import { STOP_WAIT_MS, settleWithin, type Deadline } from "./teardown";
import { answeredBy, DEVELOPER, type Actor } from "../shared/actor";
import { randomUUID } from "node:crypto";
import { AUTO_BASELINE_MAX, AUTO_BASELINE_SETTLE_MS, completionBlockers, completionCheck, completionGate, DONE_CHECK_DECLARED, revokesDone, type CompletionGate, type Workspace, type State, type Batch, type Task, ASSISTANT_KEY, holderOf, questionHolders } from "../shared/model";
import { Store } from "./store";
import { Github } from "./github";
import { forgeOf, samePrKey, sameRepo } from "../shared/forge";
import { prRoutes } from "../shared/coordination";
import { dueOwnerRepairs, ownerPrs, planOwnerRepairs, repairAgentIds, withOwner, type RepairAgent, type RepairAgents, type RepairLeads } from "../shared/owner-repairs";
import { OwnerRepairs } from "./owner-repairs";
import type { PrOpeners } from "./pr-openers";
import { batchPrompt, messageText, openTasks, tasksFor, isRecovery, needsPrObservations, type TaskWording, sentForThisRequest } from "./tasks";
import { isDue, pressedLine, withoutPlans, type Shown } from "./held-plans";
import { answerRecipients, archivedAnswerError, developerAnswer, dismissQuestion, undoDismiss, syncTaskQuestions, type AnswerAction } from "./questions";
import { answerMessage, isOther, isOpen as isOpenQuestion, type Question } from "../shared/questions";
import { reconcileSubmittedStacks } from "./submissions";
import { applyDiscovery, interruptionHold, startsWithAutoSend, type DiscoveredWorkspace } from "./discovery";
import { ACTIVE_SCOPE_MIGRATION, followsByDefault, migrateActiveScope, turnAutoSendOn } from "../shared/settings";
import { replyRecorded } from "../shared/communication";
import type { CheckWatches } from "./check-watches";
import type { ScheduledTasks } from "./scheduled-tasks";
import type { StopClock } from "./stop-clock";
import type { TaskUpdates } from "./task-updates";
import type { WaitWakes } from "./wait-wakes";
import type { LandedCloses } from "./landed-closes";
import type { OutdatedAsks } from "./outdated-asks";
import type { MessageQueue, Resolution, Target } from "./message-queue";
import { wordsOrImages, type ImageRef } from "../shared/images";
import type { ImageStore } from "./image-store";
import { PASEO_UNREACHABLE, deliveryOf, type NewQueueItem, type QueueItem, type QueueItemInput } from "../shared/queue";
import { recordSnapshot } from "./deployment-anchor";
import { awaitedPrs, deployUnseen, RestingDeploys } from "./resting-deploys";
import { askRefusal } from "../shared/reopen";
import { pruneUnsent } from "./batch-archive";
import { holdSuperseded, liftHold } from "../shared/status";
import { agentAnswered, noteWorkSeen, autoSentLastHour, changeRequestOnly, noProgressSends, paceExempt, autoTurnsPerHour, DEFAULT_MAX_AUTO_SENDS, runningAutoTurns, changedNotGone, conditionId, holdEnded, holdsQueue, inProgressHolds, IN_PROGRESS_MAX_MS, isCapped, MAIN_WAIT, movedOnReason, personHeld, personPart, queueRetrying, QUIET_WAIT, readSince, repairWait, sendDecision, settleGoneParts, settleUnacknowledged, stillApplies, stuckRepair, UNACKNOWLEDGED_MS, type MainWait } from "../shared/send-decision";
import { isRepair } from "../shared/task-rows";
import { endedWaits, endWaits, parkedOutside } from "../shared/person-wait";
import { outsideQuestions, parseOutsideId, type OutsideRun } from "../shared/outside-run";
import { dismissItem, undoDismissItem } from "./dismiss";
import { applyOutsideRun, comebacks, outsideItemId, projectOutside, recordOutsideAnswer, resolveOutside } from "./outside-answers";
import { cacheAge } from "../shared/cache-age";
export { settleUnacknowledged, UNACKNOWLEDGED_MS, NO_PROGRESS_CAP, repairWait, QUIET_WAIT } from "../shared/send-decision";

export interface Runtime {
  busy: boolean; reason: string | null; archived: boolean; backgroundBusy?: boolean;
  /**
   * What the main agent itself is doing that holds a repair (Workspace.mainBusy, Q96 = A). `busy` and `backgroundBusy`
   * are the whole workspace (Done, "all work finished"); only this decides a repair. Undefined: unknown, so a repair
   * treats the workspace's busy as the main agent's (repairWait).
   */
  mainBusy?: MainWait | null;
  /** Live state of the agents working tasks name (Workspace.taskAgents). Undefined: unknown, so every line naming an agent says "Agent unavailable". */
  taskAgents?: Workspace["taskAgents"];
  /** Whether What moves a task was on for that read (Workspace.taskMovers). */
  taskMovers?: boolean;
  /** Whether Parked work names its wake was on for that read (Workspace.parkedWakes). */
  parkedWakes?: boolean;
  guarded?: boolean; guardedInterruptionId?: string;
  /** The main agent's runtime is loaded (see isLoaded). Undefined means unknown. Never gates a send (Q177): a send resumes it. */
  mainLoaded?: boolean;
  /** The main agent was in use (a user message or its own work) within the active window. Undefined means unknown. */
  mainRecent?: boolean;
  /** The main agent's title in Paseo. Undefined means unknown. */
  mainTitle?: string | null;
  /** The main agent's current turn id (shared/status.ts turnIdOf), when it has one. Undefined means unknown. */
  mainTurnId?: string | null;
  /** The main agent's provider conversation no longer exists. */
  gone?: string | null;
}
const GONE_REASON = "The main agent's conversation no longer exists, so Follow-up stopped sending to it. Start a new agent in this workspace to continue.";
/** A batch that asks the agent to verify it's finished and declare Done. These never go out on their own. */
export { interruptionHold };
/** What a pass read for its owner repairs: the agents, and who is above each. */
type RepairRead = { agents: RepairAgents; leads: RepairLeads };
export interface Gateway {
  /** `scope`: a nudge's pass, only those workspaces and only reads already in hand (a-nudge-costs-its-workspace). */
  discover?(state: State, workspaceId?: string, scope?: { workspaces: ReadonlySet<string> }): Promise<DiscoveredWorkspace[]>;
  observe(w: Workspace, fresh?: boolean): Promise<Runtime>;
  send(w: Workspace, batch: Batch, text: string): Promise<void>;
  prepareRecovery(w: Workspace, batch: Batch): Promise<{ agentId: string; contextPath: string }>;
  recoveryRuntime?(w: Workspace, batch: Batch): Promise<{ busy: boolean; reason: string | null }>;
  /** Whether a batch's message is in its recipient's chat (by messageId). Null: unknown, e.g. reading it would wake the agent. */
  arrived?(w: Workspace, batch: Batch): Promise<boolean | null>;
  label(w: Workspace, assigned: boolean): Promise<void>;
  /**
   * Paseo 0.17.1+ draws Follow-up's Done as a sidebar row badge (client/row-badges.tsx), so the worker writes no
   * Done label there and takes back one it wrote before (row-badges-replace-sidebar-labels). Absent or false: the label.
   */
  rowBadges?(): Promise<boolean>;
  /** A tick begins: the gateway may list agents once for it (a-send-lists-agents-at-most-once-per-tick). */
  tickStarted?(): void;
  /** Of these archived workspaces, the ids Paseo shows live again (shared/reopen.ts paseoShowsLive). */
  reopenable?(ws: readonly Workspace[]): Promise<string[]>;
  /**
   * The workspace's outside run (server/outside-runs/): null when it has none, undefined when the reader is off ("Show
   * Progress runs" off, or a format it doesn't know). One stat per call and a read only on change; the same object
   * while nothing changed, so the tick skips an unchanged run by identity.
   */
  outsideRun?(w: Workspace): Promise<OutsideRun | null | undefined>;
  /** Drops what the outside-run readers hold for workspaces no longer active (called after a full pass). */
  outsideKeep?(workspaceIds: ReadonlySet<string>): void;
  /**
   * A PR's own agent, read for its repairs (shared/owner-repairs.ts) from the agent list, never its timeline. Null: it
   * can't take one (archived, gone, failed, or not in use lately). Throws when Paseo couldn't say. Absent: none are sent.
   */
  repairAgent?(agentId: string, o?: { fresh?: boolean }): Promise<RepairAgent | null>;
  /** The agent that started this one. */
  parentOf?(agentId: string): Promise<string | null>;
}

/**
 * Plain-GitHub stacks are chains of base branches: an open PR whose base isn't trunk sits on the tracked PR whose head
 * branch is that base. Fills in parents agents didn't register; never overrides one they did. Graphite PRs are left alone.
 */
export function inferBaseChains(w: Workspace): void {
  for (const pr of w.prs) {
    const s = pr.snapshot;
    if (pr.parent || s?.prWorkflow !== "github" || s.state !== "OPEN" || !s.base || s.base === s.trunk) continue;
    const parent = w.prs.find(p => p !== pr && sameRepo(p.repo, pr.repo) && p.snapshot?.headBranch === s.base);
    if (!parent) continue;
    // No cycles: the parent must not already sit on this PR.
    let up: string | null = parent.key; const seen = new Set<string>();
    while (up && !seen.has(up)) { if (up === pr.key) break; seen.add(up); up = w.prs.find(p => p.key === up)?.parent ?? null; }
    if (up === pr.key) continue;
    pr.parent = parent.key;
  }
}
/** How long nudges gather into one read: agents often end turns within a few seconds of each other. */
export const NUDGE_MS = 2_000;
/**
 * Whether an observation carries nothing the stored snapshot lacks: primitives by value, nested fields (threads,
 * deployment, reviewers) by reference or, when the references differ, by their own JSON. A read's content can change
 * without a new observedAt (Graphite scheduling and deployments are merged into it), so observedAt alone isn't enough.
 * `ignoreReadTimes` (a workspace that isn't hot): a read that only moved observedAt is no change; the full pass every
 * OBSERVE_FULL_MS records the read time (store-writes-only-real-changes treats it as volatile too).
 */
export function sameSnapshot(a: object | null | undefined, b: object | null | undefined, ignoreReadTimes = false, waited = false): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  if (keys.length !== Object.keys(y).length) return false;
  for (const k of keys) {
    const u = x[k], v = y[k];
    // Which checks still run is only said by a wait: without one (`waited`), one of several finishing is no change by itself.
    if (u === v || ignoreReadTimes && (k === "observedAt" || k === "runningChecks" && !waited)) continue;
    if (!u || !v || typeof u !== "object" || typeof v !== "object") return false;
    if (ignoreReadTimes && k === "deployment") { if (JSON.stringify({ ...u, observedAt: null }) !== JSON.stringify({ ...v, observedAt: null })) return false; continue; }
    if (JSON.stringify(u) !== JSON.stringify(v)) return false;
  }
  return true;
}

/**
 * A workspace whose agent may act any moment, or whose decision reads PR freshness (a declaration, Done, a send in
 * flight): every tick reads its PRs and records every read, read time included.
 */
export function isHot(w: Workspace): boolean {
  return w.runtimeBusy || w.backgroundBusy || !!w.declaration || !!w.completion || w.batches.some(b => ["sending", "sent"].includes(b.state)) || w.prActions.some(a => a.state === "sending");
}

/** The longest an untouched workspace goes without a full observation pass (its time-based rules run then). */
export const OBSERVE_FULL_MS = 60_000;

/** How long who started an agent is kept: a detached agent has none any more. */
const PARENT_KEPT_MS = 10 * 60_000;
/** activate()'s refusal when the workspace was opted out while its discovery ran. */
export const FOLLOW_TURNED_OFF = "A newer Follow choice replaced this one";

export class Engine {
  error: string | null = null;
  private recoveryOperations = new Set<Promise<Workspace>>();
  private running: Promise<void> | null = null;
  private stopped = false;
  /** Set by the resource governor: while true, background refresh (scans, observation, auto-sends) waits. */
  paused: () => boolean = () => false;
  /** Set by the worker: while true (a fresh install mid-setup), batches queue but nothing is sent on its own. */
  autoSendsHeld: () => boolean = () => false;
  /** Where pruned never-sent batches go (see pruneUnsent); the worker appends them to an archive file. */
  archive: (workspaceId: string, batches: Batch[]) => Promise<void> = async () => {};
  /** Set by the worker: logs a workspace whose status surfaces contradict each other (server/status-check.ts). */
  statusCheck: ((w: Workspace, now: number, inputs?: string) => Promise<void>) & { keep?(ids: ReadonlySet<string>): void } = async () => {};
  /** Background refreshes skipped while paused, for tests and the resource check. */
  skipped = 0;
  constructor(readonly store: Store, private github: Pick<Github, "observe"> & Partial<Pick<Github, "waitUntil" | "off" | "onForgejo" | "keepTracked" | "deployChecked">>, private gateway: Gateway, private now = Date.now, private settleMs = 60_000, private nudgeMs = NUDGE_MS) {}
  async recover(): Promise<void> {
    await this.store.mutate(state => {
      for (const w of state.workspaces) {
        const eligible = tasksFor(w, this.now(), this.wording);
        for (const b of w.batches.filter(b => b.state === "pending" && !isRecovery(b))) {
          b.tasks = b.tasks.filter(t => t.kind !== "obligation" || eligible.some(e => e.key === t.key && e.fingerprint === t.fingerprint));
          if (!b.tasks.length) { b.state = "cancelled"; b.result = "No triggered task is due. Unscheduled work remains in Tasks."; }
        }
        // A batch left blocked or unconfirmed by a release before a-batch-item-leaves-once-nothing-applies, whose PRs
        // have since merged or changed, settles at start-up, dormant workspaces included (no tick observes those).
        if (w.enable_tracking && !w.archived) { settleMoot(w, eligible, this.now()); settleGoneParts(w); }
        const healed = healBatches(w);
        if (healed.restored || healed.relabelled || healed.duplicates || healed.answered) console.warn(`[follow-up] healed batches in ${w.id}: ${healed.restored} answered restored, ${healed.relabelled} relabelled as updated, ${healed.duplicates} duplicates set aside, ${healed.answered} Done checks answered`);
        for (const b of w.batches) if (isRecovery(b) && b.state === "pending" && !b.enable_manual_recovery) { b.state = "cancelled"; b.result = "Recovery is now optional. Run recovery when needed; registered work continues independently."; }
        if (["Recovery stopped or failed. Check the recovery agent before retrying.", "Recovery acknowledgment was refused. Check the identity error on this batch."].includes(w.hold ?? "")) w.hold = null;
      }

      for (const w of state.workspaces) for (const a of w.prActions) if (a.state === "sending") { a.state = "uncertain"; a.result = `Follow-up reloaded before ${a.kind === "request_reviewers" ? "GitHub confirmed the review request" : w.prs.some(p => a.prs.includes(p.key) && p.snapshot?.prWorkflow === "github") ? "GitHub confirmed the action" : "Graphite confirmed the action"}. Check state before sending another request.`; }
      // Then the ones whose PRs ended meanwhile: no tick reads a finished PR again, so an old press would wait for good.
      for (const w of state.workspaces) settleEndedPresses(w);
      // 2.0 betas before Q49 blocked a batch whose capped condition went out twice; the cap is per task now.
      for (const w of state.workspaces) for (const b of w.batches) if (b.state === "blocked" && b.unacknowledged) b.state = "completed";
      // The retired 3-strike rule blocked a message before it went out; the per-task cap decides now, so it is re-formed.
      for (const w of state.workspaces) for (const b of w.batches) if (b.state === "blocked" && !b.sentAt) { b.state = "cancelled"; b.result = "Re-formed under the per-task cap"; }
      for (const w of state.workspaces) for (const b of w.batches) if (b.state === "sending") {
        b.state = "uncertain";
        b.result = "Follow-up reloaded mid-send. It checks the agent's chat for the message and sends it only if it never arrived.";
      }
    });
  }
  /** How repair tasks are worded per repository (review-fix command, GitHub restacks). Empty: the original wording. */
  wording: TaskWording = {};
  private runningBackground = false;
  /** Per workspace: the state object its last tick left, that tick's runtime (JSON) and when it last observed in full. */
  /** The discovery rows (JSON) the last tick applied, and the state that write left: only to know it again, so held weakly. */
  private lastDiscovery: { rows: string; state: WeakRef<State>; at: number } | null = null;
  private observedPass = new Map<string, { w: Workspace; runtime: string; at: number; dueAt: number }>();
  /** The outside run each workspace's tick last read (by identity: the reader returns the same object until it changes). */
  private outsideSeen = new Map<string, OutsideRun | null | undefined>();
  /** When each agent's current turn started, for the outside comeback rule (outside-answers.ts comebacks). */
  private outsideStarts = new Map<string, number>();
  /** Writes an outside run read made (tests count them: an unchanged run writes nothing). */
  outsideWrites = 0;
  /** How many full per-workspace observation writes ran (tests). */
  observationWrites = 0;
  /**
   * One refresh at a time. The timer passes `background`, which lets PR polling back off for settled repositories;
   * the developer's Refresh gets a fresh read. Turn ends, actions and agent tools go through `nudge` instead. A fresh request that
   * arrives during a background tick runs right after it instead of being folded into it. `workspaceId` narrows a
   * fresh read to that workspace's PRs (opening its panel).
   */
  tick(o: { background?: boolean; workspaceId?: string; affected?: Set<string> } = {}): Promise<void> {
    if (this.stopped) return Promise.resolve();
    // A nudge (affected) is a background read, but it reacts to something that just happened: like a fresh request,
    // it runs after a background tick in flight instead of being folded into it.
    if (this.running) return this.runningBackground && (!o.background || o.affected) ? this.running.then(() => this.tick(o)) : this.running;
    this.runningBackground = !!o.background;
    // One tick saves and derives once (a-tick-copies-the-state-at-most-once, Store.batch).
    this.running = this.store.batch(() => this.run(o)).catch(() => { this.error = "Follow-up refresh failed. Saved work is intact; refresh will retry."; }).finally(() => { this.running = null; });
    return this.running;
  }
  /**
   * When Follow-up's GitHub reads resume for this workspace's open PRs, while the account's budget is under the reserve
   * (`Github.waitUntil`): the earliest reset among their repositories, or null when reads run. Merged and closed PRs
   * aren't read anyway, so a workspace with only those says nothing.
   */
  private githubWait(w: Workspace): string | null {
    if (!this.github.waitUntil) return null;
    const until = [...new Set(w.prs.filter(p => p.snapshot?.state !== "MERGED" && p.snapshot?.state !== "CLOSED").map(p => p.repo))]
      .map(repo => this.github.waitUntil!(repo)).filter((t): t is number => t !== null && t > this.now());
    return until.length ? new Date(Math.min(...until)).toISOString() : null;
  }
  /** Reads one workspace's PRs fresh, records what came back and settles the presses it ends, nothing else (a Refresh of a dormant workspace). */
  private async refreshPrs(w: Workspace): Promise<void> {
    // GitHub off (works-without-github) is one fact for the host; observe reads nothing then.
    const off = (await this.github.off?.().catch(() => null)) ?? null;
    const observations = await this.github.observe(w.prs, { background: true, fresh: new Set(w.prs.map(p => p.key)) });
    await this.store.mutateWorkspace(w.id, current => {
      for (const p of current.prs) {
        const observed = observations.get(p.key);
        if (!observed) continue;
        p.error = observed.error;
        if (observed.snapshot) recordSnapshot(p, observed.snapshot, this.now());
      }
      settleEndedPresses(current);
    });
  }
  /**
   * Reads one workspace's PRs from their host now and returns the workspace with them; throws when one didn't answer.
   * A reader answers with the last known status, and no error, when it held back or a closed PR's check failed: only a
   * merge is final, so anything else must have been read just now (a read others made in the last minute counts).
   */
  async readPrsNow(w: Workspace): Promise<Workspace> {
    if (!w.prs.length) return w;
    const from = this.now() - 60_000;
    const observations = await this.github.observe(w.prs, { background: true, fresh: new Set(w.prs.map(p => p.key)) });
    const failed = w.prs.find(p => { const o = observations.get(p.key); return !o || o.error || !o.snapshot || o.snapshot.state !== "MERGED" && !(Date.parse(o.checkedAt ?? o.snapshot.observedAt) >= from); });
    // GitHub off answers with its own error, for GitHub's PRs only: a GitLab or Forgejo one is read all the same.
    if (failed) { const why = observations.get(failed.key)?.error; throw new Error(why ? `${failed.key} couldn't be read: ${why}` : `${failed.key} didn't answer`); }
    await this.store.mutateWorkspace(w.id, current => { for (const p of current.prs) { const o = observations.get(p.key); if (o?.snapshot) { p.error = null; recordSnapshot(p, o.snapshot, this.now()); } } });
    return findWorkspace(await this.store.snapshot(), w.id);
  }
  private nudged: Set<string> | "all" | null = null;
  private nudgeTimer: ReturnType<typeof setTimeout> | null = null;
  private nudgeWaiters: (() => void)[] = [];
  /**
   * Something changed in a workspace (an agent's turn ended, an action ran, a tool registered a PR): read its PRs soon,
   * with the per-PR backoff, and nothing else's (a-turn-end-never-reads-other-workspaces-prs). Nudges inside
   * `nudgeMs` share one read. No workspace: every workspace, as the timer would. 2026-11-12: every turn end and
   * action ran a full fresh read of every tracked PR, and the account's shared GraphQL budget ran out.
   */
  nudge(workspaceId?: string): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (!workspaceId) this.nudged = "all";
    else if (this.nudged !== "all") { const set: Set<string> = this.nudged ?? new Set(); set.add(workspaceId); this.nudged = set; }
    return new Promise(resolve => {
      this.nudgeWaiters.push(resolve);
      this.nudgeTimer ??= setTimeout(() => {
        const scope = this.nudged, waiters = this.nudgeWaiters;
        this.nudged = null; this.nudgeWaiters = []; this.nudgeTimer = null;
        void this.tick(scope === "all" || !scope ? { background: true } : { background: true, affected: scope }).finally(() => waiters.forEach(w => w()));
      }, this.nudgeMs);
    });
  }
  private async run(o: { background?: boolean; workspaceId?: string; affected?: Set<string> } = {}): Promise<void> {
    if (this.paused()) {
      // The governor holds background work (discovery, agent reads, auto-sends), never a read the developer starts
      // (a-read-the-developer-starts-never-waits-on-the-governor, invariant 106): Refresh still reads that workspace's
      // PRs, the dormant path's read (no agent observation, repairs or sends). 2026-11-23: Refresh did nothing at all
      // while the machine was busy.
      const asked = !o.background && !o.affected && o.workspaceId ? (await this.store.snapshot()).workspaces.find(w => w.id === o.workspaceId && w.enable_tracking && !w.archived) : undefined;
      if (asked) await this.refreshPrs(asked); else this.skipped++;
      // A reminder has its time (invariant 121): the held pass still looks for due ones, which reads nothing but the
      // agent a due one is for, and ScheduledTasks says which may go on a busy machine. Nothing else runs here.
      if (this.scheduledTasks && !this.stopped) await this.scheduledTasks.evaluate(o.affected).catch(error => console.warn(`[follow-up] couldn't send the scheduled tasks: ${error instanceof Error ? error.message : String(error)}`));
      return;
    }
    this.gateway.tickStarted?.();
    const saved = await this.store.snapshot();
    if (this.stopped) return;
    if (this.gateway.discover && !(o.affected && await this.discoverScoped(saved, o.affected))) {
      const discovered = await this.gateway.discover(saved);
      // Discovery's write copies the whole state; skip it when the rows and the state are what the last one left
      // (a-tick-copies-the-state-at-most-once), at most OBSERVE_FULL_MS (its time-based rules run then). The rows are
      // ~150 small objects, so their JSON is cheap.
      const rowsKey = JSON.stringify(discovered);
      const lastDiscovery = this.lastDiscovery;
      const fresh = !lastDiscovery || lastDiscovery.rows !== rowsKey || lastDiscovery.state.deref() !== saved || cacheAge(this.now(), lastDiscovery.at) >= OBSERVE_FULL_MS;
      if (fresh) await this.store.mutate(state => {
        applyDiscovery(state, discovered.filter(row => followsByDefault(state, row) || saved.workspaces.some(w => w.id === row.id && w.enable_tracking && !w.archived)), this.now());
        migrateActiveScope(state, new Set(discovered.filter(row => row.active !== false).map(row => row.id)));
      });
      this.lastDiscovery = { rows: rowsKey, state: new WeakRef(await this.store.snapshot()), at: fresh ? this.now() : lastDiscovery!.at };
    }
    // Dormant workspaces stay listed but cost nothing: no PR or agent observation until they're active again.
    let current = await this.store.snapshot();
    if (this.gateway.reopenable && current.workspaces.some(w => w.enable_tracking && w.archived) && await this.reopenArchived(current)) current = await this.store.snapshot();
    if (await this.openers?.stamp(current, (id, work) => this.store.mutateWorkspace(id, work)).catch(() => false)) current = await this.store.snapshot();
    // a-map-by-id-forgets-what-is-gone: a PR an agent waits on is kept too, tracked or not.
    // A PR an agent's answer waits for (a-person-wait-ends-with-its-pr) is read beside the workspace's own, and kept the same way.
    const waitsFor = new Map(current.workspaces.filter(w => w.enable_tracking && !w.archived && !w.dormant).map(w => [w.id, parkedOutside(w)] as const));
    const outside = new Map([...waitsFor.values()].flat().map(p => [p.key, p] as const));
    if (!o.affected) { const all = current.workspaces; this.github.keepTracked?.(() => new Set([...all.flatMap(w => w.enable_tracking && !w.archived ? w.prs.map(p => p.key) : []), ...(this.checkWatches?.watched().keys() ?? []), ...(this.checkWatches?.outsideKeys?.() ?? []), ...outside.keys()])); }
    const active = current.workspaces.filter(w => w.enable_tracking && !w.archived && !w.dormant);
    // A workspace's last pass goes with it. One that comes back has a new state object, so its first pass is a full one anyway.
    if (!o.affected) { const ids = new Set(active.map(w => w.id)); for (const id of this.observedPass.keys()) if (!ids.has(id)) this.observedPass.delete(id); this.statusCheck.keep?.(ids); }
    // pr-events-go-to-the-pr-owner: which open PRs a coordinator owns, from this pass's starting state (no read).
    const routes = prRoutes(current.workspaces);
    // The developer's Refresh of a dormant workspace still reads its PRs (only its PRs: no agent observation, repairs or
    // sends). Before 2.0.1-beta.2 it read nothing, so a stale PR error there outlived every Refresh.
    const asleep = o.workspaceId ? current.workspaces.find(w => w.id === o.workspaceId && w.enable_tracking && !w.archived && w.dormant) : undefined;
    if (asleep) await this.refreshPrs(asleep);
    await this.readAwaited(current.workspaces, o.affected);
    if (!active.length) { await this.afterPass(o.affected); this.error = null; return; }
    // Busy workspaces keep every-tick PR reads: their agent may push or answer review at any moment.
    const keys = (ws: Workspace[]) => new Set(ws.flatMap(w => w.prs.map(p => p.key)));
    const hot = keys(active.filter(isHot));
    const read = o.affected ? active.filter(w => o.affected!.has(w.id)) : active;
    // GitHub off (works-without-github) is one fact for the host; observe reads nothing then.
    const off = (await this.github.off?.().catch(() => null)) ?? null;
    const watched = this.checkWatches?.watched();
    const observations = await this.github.observe(read.flatMap(w => [...w.prs, ...waitsFor.get(w.id) ?? []]), o.background || o.workspaceId ? { background: true, hot, fresh: keys(active.filter(w => w.id === o.workspaceId)), watched } : {});
    // A nudge observes only its workspaces (a-nudge-costs-its-workspace); the timer's tick observes every active one.
    for (const original of o.affected ? read : active) {
      if (this.stopped) return;
      const runtime = await this.gateway.observe(original).catch((): Runtime => ({ busy: false, reason: "Agent state unavailable; refresh will retry", archived: false }));
      const pruned: Batch[] = [];
      // An untouched workspace isn't copied (a-tick-copies-the-state-at-most-once): same state object as the last pass
      // left, same runtime, no PR read or error it hasn't recorded, and a full pass under OBSERVE_FULL_MS ago (time-based
      // rules, like the 120 s acknowledgement, run on that pass). The checks cost a ~200-byte JSON and a shallow compare per PR.
      const repairAgents = await this.repairAgents(original);
      const runtimeKey = JSON.stringify(repairAgents ? [runtime, repairAgents] : runtime);
      const githubWait = this.githubWait(original);
      // GitHub off speaks only for a workspace with a GitHub PR: GitLab merge requests are read without gh, and so are PRs
      // in a repository paseo-forgejo answered for (invariant 1004; observe above has just learned which those are).
      const githubOff = original.prs.some(p => forgeOf(p.repo) === "github" && !this.github.onForgejo?.(p.repo)) ? off : null;
      const last = this.observedPass.get(original.id);
      // A scheduled task due since the last pass makes it a full pass, so a trigger fires at its time, not up to a minute late.
      const routed = routes.get(original.id);
      // Nothing routed before or now (every workspace without a coordinator): no compare at all on the tick.
      const rerouted = (original.prRoutes || routed) ? JSON.stringify(original.prRoutes ?? {}) !== JSON.stringify(routed ?? {}) : false;
      const waited = (waitsFor.get(original.id) ?? []).map(p => ({ key: p.key, snapshot: observations.get(p.key)?.snapshot ?? null }));
      const untouched = !rerouted && !(waited.length && endedWaits(original, waited, this.now()).length) && (original.githubWait?.until ?? null) === githubWait && (original.githubOff ?? null) === githubOff && !!last && last.w === original && last.runtime === runtimeKey && cacheAge(this.now(), last.at) < OBSERVE_FULL_MS && this.now() < last.dueAt && o.workspaceId !== original.id &&
        sameReads(original, observations, watched);
      if (!untouched) this.observationWrites++;
      if (!untouched) await this.store.mutateWorkspace(original.id, w => {
        w.runtimeBusy = runtime.busy; w.runtimeReason = runtime.reason; w.taskAgents = runtime.taskAgents; if (runtime.taskMovers === false) w.taskMovers = false; else if (runtime.taskMovers === true) delete w.taskMovers; if (runtime.parkedWakes === false) w.parkedWakes = false; else delete w.parkedWakes;
        w.backgroundBusy = runtime.backgroundBusy ?? false; noteWorkSeen(w, this.now());
        w.mainBusy = repairWait(runtime);
        if (rerouted) { if (routed) w.prRoutes = routed; else delete w.prRoutes; }
        if ((w.githubWait?.until ?? null) !== githubWait) w.githubWait = githubWait ? { until: githubWait } : null;
        if ((w.githubOff ?? null) !== githubOff) w.githubOff = githubOff;
        if (runtime.mainTitle !== undefined && (w.mainAgentTitle ?? null) !== runtime.mainTitle) w.mainAgentTitle = runtime.mainTitle;
        if (runtime.gone && w.goneAgent?.agentId !== w.mainAgentId) w.goneAgent = { agentId: w.mainAgentId, at: new Date(this.now()).toISOString(), reason: runtime.gone };
        if (w.goneAgent?.agentId === w.mainAgentId) w.runtimeReason = GONE_REASON;
        if (runtime.guardedInterruptionId && w.interruption && w.hold === interruptionHold(w.interruption.kind)) {
          w.hold = null; w.interruption.guardPauseId = runtime.guardedInterruptionId;
        }
        if (runtime.archived) w.archived = true;
        // Repair path for a missed turn start (a reload, a restart): the main agent is on a newer turn than the failed one.
        if (runtime.mainTurnId !== undefined && holdSuperseded(w, { agentId: w.mainAgentId, turnId: runtime.mainTurnId })) liftHold(w);
        for (const p of w.prs) {
          const observed = observations.get(p.key);
          if (!observed) continue;
          p.error = observed.error;
          if (observed.snapshot) recordSnapshot(p, observed.snapshot, this.now());
        }
        // Before the pass decides what is held: a wait on a person that is over holds nothing (a-person-wait-ends-with-its-pr).
        endWaits(w, waited, this.now());
        reconcileSubmittedStacks(w);
        inferBaseChains(w);
        if (w.archived) return;
        this.reconcile(w, repairAgents ?? undefined, saved);
        pruned.push(...pruneUnsent(w));
        syncTaskQuestions(w, this.now());
        const unacknowledged = w.batches.find(b => b.state === "sent" && !isRecovery(b));
        // Other agents' work (a subagent, a background job, a turn that never ends) keeps a sent message open only up to
        // IN_PROGRESS_MAX_MS after it went out: a busy signal that can't clear never holds the queue forever. The main
        // agent's own work (its turn, Session Guard) always does.
        const othersOnly = !!unacknowledged && !runtime.guarded && !repairWait(runtime) && (runtime.busy || !!runtime.backgroundBusy);
        const othersExpired = othersOnly && this.now() - Date.parse(unacknowledged!.sentAt!) > IN_PROGRESS_MAX_MS;
        if (unacknowledged && !othersExpired && (runtime.guarded || runtime.busy || runtime.backgroundBusy || original.runtimeReason?.startsWith("Waiting for Session Guard"))) unacknowledged.activityAt = new Date(this.now()).toISOString();
        if (unacknowledged && (!runtime.busy || othersExpired) && !runtime.reason && this.now() - Date.parse(unacknowledged.activityAt ?? unacknowledged.sentAt!) > UNACKNOWLEDGED_MS) {
          if (unacknowledged.acknowledgmentError) {
            unacknowledged.state = "blocked";
            unacknowledged.result = `Acknowledgment was refused for agent ${unacknowledged.acknowledgmentError.agentId}: ${unacknowledged.acknowledgmentError.error}`;
          } else {
            // No routine retry: GitHub says what's left. Still-open tasks ride the next message at once.
            settleUnacknowledged(w, unacknowledged, tasksFor(w, this.now(), this.wording), this.now());
            this.reconcile(w);
          }
        }
        if (w.completion && revokesDone(w, this.now())) w.completion = null;
        if (w.completion) settleDoneChecks(w, this.now());
        if (w.declaration && !w.completion) {
          const gate = completionGate(w, this.now());
          if (gate.blockers.some(b => b.owner !== "wait")) w.declaration = null;
          else if (!gate.blockers.length) acceptDeclaration(w, gate, this.now());
        }
      });
      if (pruned.length) await this.archive(original.id, pruned).catch(() => undefined);
      for (const b of (await this.store.snapshot()).workspaces.find(w => w.id === original.id)!.batches.filter(b => isRecovery(b) && b.state === "sent")) {
        const status = await this.gateway.recoveryRuntime?.(original, b).catch(() => ({ busy: true, reason: "Recovery status unavailable" }));
        if (status?.busy) await this.store.mutateWorkspace(original.id, w => {
          const current = w.batches.find(x => x.id === b.id)!;
          if (current.state === "sent") current.activityAt = new Date(this.now()).toISOString();
        });
        if (!status?.busy && this.now() - Date.parse(b.activityAt ?? b.sentAt!) > UNACKNOWLEDGED_MS) await this.store.mutateWorkspace(original.id, w => {
          const current = w.batches.find(x => x.id === b.id)!;
          if (current.state !== "sent") return;
          // The same rule as repairs: the recovery's work is the PR list, so a list that caught up is done.
          if (!current.acknowledgmentError && w.inventory && w.inventory.syncedRevision >= Number(current.tasks[0]?.fingerprint ?? Infinity)) {
            current.state = "completed"; current.unacknowledged = true; current.settledAt = new Date(this.now()).toISOString();
            current.result = "Recovery ended without an acknowledgment; the PR list is up to date.";
            return;
          }
          current.state = "blocked"; current.result = current.acknowledgmentError ? `Acknowledgment was refused for agent ${current.acknowledgmentError.agentId}: ${current.acknowledgmentError.error}` : status?.reason ?? "Recovery finished without an accepted acknowledgment. Check its result before retrying.";
        });
      }
      let current = findWorkspace(await this.store.snapshot(), original.id);
      // Persist the holds that live only in this refresh, so every surface can say why repairs wait (shared/status.ts).
      // Q177: whether Paseo has the main agent loaded never decides an Auto-send (a send resumes it); the active window
      // does (stale), and so does the limit on Follow-up-started turns (invariant 133).
      let sendWait: Workspace["sendWait"] = this.autoSendsHeld() ? "setup" : runtime.mainRecent === false ? "stale" : null;
      const pending = current.batches.find(b => b.state === "pending" && !isRecovery(b));
      const sendable = !sendWait && pending && !pending.automatic && sendDecision({ ...current, sendWait: null }, this.now(), { settleMs: this.settleMs, batch: pending }).send;
      // Invariant 203: Auto-send's hourly pace, then invariant 133's turns at once. A restack counts toward both but
      // neither holds it (invariant 463, paceExempt).
      if (sendable && !paceExempt(pending) && await this.pacedOut()) sendWait = "paced";
      else if (sendable && !paceExempt(pending) && !await this.turnFree(current.id, pending)) sendWait = "limit";
      if ((current.sendWait ?? null) !== sendWait) { await this.store.mutateWorkspace(original.id, w => { w.sendWait = sendWait; }); current = findWorkspace(await this.store.snapshot(), original.id); }
      // The refresh's runtime state is persisted above, so this reads the same inputs as every surface's line
      // (shared/send-decision.ts). It never sends past the active window or the limit, or sends the Done check.
      if (pending && sendDecision(current, this.now(), { settleMs: this.settleMs, batch: pending }).send)
        await this.dispatch(current.id, pending.id, true).catch(async (error: unknown) => {
          // A refusal is the line's reason until the next try (one per settle window), never swallowed.
          const reason = error instanceof Error ? error.message : String(error);
          await this.store.mutateWorkspace(original.id, w => {
            const b = w.batches.find(b => b.id === pending.id);
            if (b?.state === "pending") b.refusal = { reason, at: new Date(this.now()).toISOString() };
          });
        });
      if (repairAgents) await this.sendOwnerRepairs(findWorkspace(await this.store.snapshot(), original.id), repairAgents.agents);
      // A repair the queue holds for its agent (a running turn, Session Guard, a permission prompt) goes as soon as this
      // tick sees the agent free, never on the retry ladder's next step (up to 5 min later; 2026-11-16 harness: a repair
      // held by Session Guard, and once one held by a turn, waited out the ladder after the agent was idle). The holds
      // this tick can't see clear on their own: Paseo unreachable (the probe), the previous message, GitHub's answer.
      const held = current.batches.find(b => b.state === "pending" && !isRecovery(b));
      const heldItem = held && this.queue?.get(repairItemId(current.id, held.id));
      // An Auto send keeps its own pace (a refusal retries once per settle window: the-send-line-matches-the-send-decision);
      // only the developer's Send, or any repair waiting out a turn, goes on this tick.
      const due = heldItem?.state === "queued" && !!heldItem.reason && (MAIN_WAITS.has(heldItem.reason) || !heldItem.ref.automatic && heldAgentSide(heldItem.reason));
      if (due && !repairWait(runtime) && !runtime.reason) await this.queue!.retry(heldItem!.id).catch(() => undefined);
      current = findWorkspace(await this.store.snapshot(), original.id);
      const done = !current.archived && !!current.completion && completionBlockers(current, this.now()).length === 0;
      // On a host with row badges the client's Done badge says it; a label we wrote before comes off once.
      const labelled = done && !(await this.gateway.rowBadges?.().catch(() => false));
      if (labelled || current.managedDoneLabel) {
        if (labelled && !current.managedDoneLabel) await this.store.mutateWorkspace(current.id, w => { w.managedDoneLabel = true; });
        await this.gateway.label(current, labelled);
        if (!labelled) await this.store.mutateWorkspace(current.id, w => { w.managedDoneLabel = false; });
      }
      // The outside run rides the same pass, after the workspace's own work: one stat, a read only when the file moved,
      // a write only when it changed (before the pass is recorded, so a run's write doesn't make the next pass a full one).
      await this.applyOutside(findWorkspace(await this.store.snapshot(), original.id));
      const after = findWorkspace(await this.store.snapshot(), original.id);
      this.observedPass.set(original.id, { w: after, runtime: runtimeKey, at: untouched ? last!.at : this.now(), dueAt: nextDue(after, this.now()) });
      await this.statusCheck(after, this.now(), runtimeKey).catch(() => undefined);
    }
    if (!o.affected) { this.gateway.outsideKeep?.(new Set(active.map(w => w.id))); for (const id of [...this.outsideSeen.keys()]) if (!active.some(w => w.id === id)) this.outsideSeen.delete(id); }
    await this.afterPass(o.affected);
    this.error = null;
  }
  /**
   * Wait for checks (server/check-watches.ts): agents waiting on a PR's checks hear from the reads this pass just made,
   * never from a read of their own (waiting-for-checks-adds-no-github-read). A nudge's pass judges only its workspaces.
   */
  checkWatches: (Pick<CheckWatches, "watched" | "evaluate"> & Partial<Pick<CheckWatches, "outsideKeys" | "awaited">>) | null = null;
  /** Scheduled tasks (server/scheduled-tasks.ts): a task's time trigger fires from the pass its due time started. */
  scheduledTasks: Pick<ScheduledTasks, "evaluate"> | null = null;
  /** Since when nothing moves each task (server/stop-clock.ts): read after every pass, at most once a minute. */
  stopClock: Pick<StopClock, "evaluate"> | null = null;
  /** The task is the report (server/task-updates.ts): looked at after every pass, at most once a minute. */
  taskUpdates: Pick<TaskUpdates, "evaluate"> | null = null;
  /** A waiting task wakes its own agent (server/wait-wakes.ts): looked at after every pass, at most once a minute. */
  waitWakes: Pick<WaitWakes, "evaluate"> | null = null;
  /** Landed work closes itself (server/landed-closes.ts): planned after every pass, at most every 5 min. */
  landedCloses: Pick<LandedCloses, "evaluate"> | null = null;
  /** Asks a fact settled (server/outdated-asks.ts): planned after every pass, at most every 5 min. */
  outdatedAsks: Pick<OutdatedAsks, "evaluate"> | null = null;
  /** The git part of `finished` (server/finish-git.ts): a few checkouts read after every pass, each at most every 10 min. */
  finishGit: { evaluate(): Promise<void> } | null = null;
  /**
   * The PRs of resting workspaces that an agent waits on with tell_me_when, at their usual pace. The workspace keeps resting:
   * somebody else's question is no use of it, so its agents aren't looked at and a parked Auto-send stays parked.
   */
  private async readAwaited(workspaces: readonly Workspace[], affected?: ReadonlySet<string>): Promise<void> {
    const keys = this.checkWatches?.awaited?.();
    if (!keys?.size) return;
    const resting = workspaces.filter(w => w.dormant && w.enable_tracking && !w.archived && (!affected || affected.has(w.id)) && w.prs.some(p => keys.has(p.key)));
    if (!resting.length) return;
    const seen = await this.github.observe(resting.flatMap(w => w.prs.filter(p => keys.has(p.key))), { background: true, watched: this.checkWatches!.watched() });
    const news = (p: Workspace["prs"][number]) => { const o = keys.has(p.key) ? seen.get(p.key) : undefined; return o && (o.error !== p.error || !!o.snapshot && JSON.stringify(o.snapshot) !== JSON.stringify(p.snapshot)) ? o : null; };
    for (const { id } of resting.filter(w => w.prs.some(news))) await this.store.mutateWorkspace(id, w => {
      for (const p of w.prs) { const o = news(p); if (!o) continue; p.error = o.error; if (o.snapshot) recordSnapshot(p, o.snapshot, this.now()); }
    });
  }
  private restingDeploys = new RestingDeploys();
  /**
   * Resting workspaces' unconfirmed deploys (a-resting-workspace-still-learns-its-deploy): only the deploy check is
   * asked, a merged PR costs no read of its own and no agent is looked at. A task that waited for one is queued, and
   * goes out on the developer's Send or once the workspace is in use again (never-wake-a-dormant-agent).
   */
  private async readRestingDeploys(): Promise<void> {
    if (!this.github.deployChecked) return;
    const { workspaces } = await this.store.snapshot();
    const due = this.restingDeploys.due(workspaces, repo => this.github.deployChecked!(repo), this.now());
    if (!due.length) return;
    const seen = await this.github.observe(due, { background: true });
    const answer = (p: Workspace["prs"][number]) => { const d = p.snapshot?.deployment; return JSON.stringify([p.snapshot?.mergeCommit, d?.state, d?.failing, !!d?.notSetUp]); };
    const moved = (p: Workspace["prs"][number]) => { const o = seen.get(p.key); return !!o?.snapshot && deployUnseen(p) && (o.snapshot.deployment?.state === "deployed" || answer(p) !== answer({ ...p, ...o })); };
    for (const { id } of workspaces.filter(w => w.dormant && w.enable_tracking && !w.archived && w.prs.some(moved))) {
      if (this.stopped) return;
      await this.store.mutateWorkspace(id, w => {
        // A turn may have started meanwhile: then the regular pass has it.
        if (!w.dormant || w.archived || !w.enable_tracking) return;
        const landed = new Set<string>();
        for (const p of w.prs) {
          if (!moved(p)) continue;
          const observed = seen.get(p.key)!;
          p.error = observed.error; recordSnapshot(p, observed.snapshot!, this.now());
          if (!deployUnseen(p)) landed.add(p.key);
        }
        if ([...awaitedPrs(w)].some(key => landed.has(key))) this.reconcile(w);
      });
    }
  }
  private async afterPass(affected?: ReadonlySet<string>): Promise<void> {
    if (this.stopped) return;
    if (!affected) await this.readRestingDeploys().catch(error => console.warn(`[follow-up] couldn't read resting workspaces' deploys: ${error instanceof Error ? error.message : String(error)}`));
    if (this.checkWatches) await this.checkWatches.evaluate(affected).catch(error => console.warn(`[follow-up] couldn't check the waits for checks: ${error instanceof Error ? error.message : String(error)}`));
    if (this.scheduledTasks && !this.stopped) await this.scheduledTasks.evaluate(affected).catch(error => console.warn(`[follow-up] couldn't send the scheduled tasks: ${error instanceof Error ? error.message : String(error)}`));
    if (this.stopClock && !this.stopped) await this.stopClock.evaluate();
    if (this.taskUpdates && !this.stopped) await this.taskUpdates.evaluate();
    if (this.waitWakes && !this.stopped) await this.waitWakes.evaluate();
    if (this.landedCloses && !this.stopped) await this.landedCloses.evaluate();
    if (this.outdatedAsks && !this.stopped) await this.outdatedAsks.evaluate();
    if (this.finishGit && !this.stopped) await this.finishGit.evaluate().catch(error => console.warn(`[follow-up] couldn't read git for finished workspaces: ${error instanceof Error ? error.message : String(error)}`));
  }
  /**
   * Archived is Paseo's state, never a latch (invariant 111, shared/reopen.ts): a tracked workspace Follow-up reads as
   * archived that Paseo shows live again (unarchived, or its main agent unarchived by a prompt) is followed again,
   * whatever path missed it (a turn start lost to a reload, an unarchive in Paseo's sidebar).
   */
  private async reopenArchived(state: State): Promise<boolean> {
    const archived = state.workspaces.filter(w => w.enable_tracking && w.archived);
    if (!archived.length || !this.gateway.reopenable) return false;
    const ids = await this.gateway.reopenable(archived).catch(() => [] as string[]);
    for (const id of ids) await this.store.mutateWorkspace(id, w => { if (w.archived) { w.archived = false; w.updatedAt = new Date(this.now()).toISOString(); } });
    if (ids.length) this.reopened?.(ids.map(id => findWorkspace(state, id).mainAgentId));
    return ids.length > 0;
  }
  /** Main agents whose workspace the engine reopened: the worker reopens their Needs-you rows. */
  reopened: ((agentIds: string[]) => void) | null = null;
  /**
   * A nudge's discovery (a-nudge-costs-its-workspace): only the nudged workspaces and their dirty agents (the kept turn
   * read, else a read of that agent), each applied with a one-workspace mutation. 2026-11-13 (run Y, the CI live shape): every turn end's nudge ran
   * discovery over all 140 workspaces and a whole-state copy, and the burst grew V8's committed pages from 87 to 165 MB.
   * False when a nudged workspace needs the whole state (not yet saved, parked by the active-scope migration, or the
   * migration not yet run): the full discovery runs instead.
   */
  private async discoverScoped(saved: State, affected: ReadonlySet<string>): Promise<boolean> {
    if (!saved.migrations?.includes(ACTIVE_SCOPE_MIGRATION)) return false;
    if ([...affected].some(id => !saved.workspaces.some(w => w.id === id) || saved.autoSendsParked?.includes(id))) return false;
    const rows = await this.gateway.discover!(saved, undefined, { workspaces: affected });
    for (const row of rows) {
      const current = await this.store.snapshot();
      if (!followsByDefault(current, row) && !current.workspaces.some(w => w.id === row.id && w.enable_tracking && !w.archived)) continue;
      await this.store.mutateWorkspace(row.id, w => applyDiscovery({ ...current, workspaces: current.workspaces.map(x => x.id === w.id ? w : x) }, [row], this.now()));
    }
    return true;
  }
  /**
   * Invariant 133: a free Auto-send turn for this batch. Turns running (runningAutoTurns) plus older batches already
   * waiting for one (sendWait "limit", still pending elsewhere) stay under the limit, so turns go oldest first.
   */
  /** Invariant 203: Auto-send already started `autoTurnsPerHour` repairs in the last hour. */
  private async pacedOut(): Promise<boolean> {
    const state = await this.store.snapshot();
    return autoSentLastHour(state.workspaces, this.now()) >= autoTurnsPerHour(state.maxAutoSends ?? DEFAULT_MAX_AUTO_SENDS);
  }
  private async turnFree(workspaceId: string, batch: Pick<Batch, "createdAt">): Promise<boolean> {
    const state = await this.store.snapshot();
    const limit = state.maxAutoSends ?? DEFAULT_MAX_AUTO_SENDS;
    const now = this.now();
    const live = state.workspaces.filter(w => w.enable_tracking && !w.archived && !w.dormant);
    const ahead = live.filter(w => w.id !== workspaceId && w.sendWait === "limit" && w.enable_auto_sends &&
      w.batches.some(b => b.state === "pending" && !isRecovery(b) && !b.automatic && b.createdAt < batch.createdAt)).length;
    // In flight: Follow-up's queue still moves it. Without a queue (never in the daemon) a dispatched batch counts until it's out.
    const inFlight = (w: { id: string }, b: { id: string; state: string }) => {
      if (!this.queue) return b.state === "pending" || b.state === "sending";
      const item = this.queue.get(repairItemId(w.id, b.id));
      return !!item && ["queued", "sending", "uncertain"].includes(item.state);
    };
    return runningAutoTurns(live, now, inFlight) + ahead < limit;
  }
  /** The agents this workspace's owner repairs need, as Paseo's list has them now. Null: none to plan for. */
  private async repairAgents(w: Workspace): Promise<RepairRead | null> {
    if (!this.gateway.repairAgent) return null;
    const ids = repairAgentIds(w);
    if (!ids.length) return w.ownerRepairs ? { agents: {}, leads: {} } : null;
    const agents: Record<string, RepairAgent | null> = {}, leads: Record<string, string[]> = {}, asked = new Set<string>();
    const read = async (id: string) => {
      if (!asked.has(id)) { asked.add(id); const a = await this.gateway.repairAgent!(id).catch(() => undefined); if (a !== undefined) agents[id] = a; }
      return agents[id];
    };
    for (const id of ids) {
      await read(id);
      // Up to the main agent: whoever stands in for this one, or hears when nothing moves, is on the way.
      const above: string[] = [], seen = new Set([id]);
      for (let at = await this.parentOf(id); at && !seen.has(at) && seen.size < 9; at = await this.parentOf(at)) {
        seen.add(at);
        if (at === w.mainAgentId || await read(at)) above.push(at);
        if (at === w.mainAgentId) break;
      }
      if (above.length) leads[id] = above;
    }
    return { agents, leads };
  }
  /** Who started each agent rarely changes (an agent can be detached), so Paseo is asked every ten minutes. Emptied when it grows past any list of agents in use. */
  private parents = new Map<string, { id: string | null; at: number }>();
  private async parentOf(id: string): Promise<string | null> {
    const known = this.parents.get(id);
    if (known && cacheAge(this.now(), known.at) < PARENT_KEPT_MS || !this.gateway.parentOf) return known?.id ?? null;
    const parent = await this.gateway.parentOf(id).catch(() => undefined);
    if (parent === undefined) return known?.id ?? null;
    if (this.parents.size >= 2_000) this.parents.clear();
    this.parents.set(id, { id: parent, at: this.now() });
    return parent;
  }
  /** Who opened each PR (server/pr-openers.ts), put on the PRs before a pass plans. */
  openers: Pick<PrOpeners, "stamp"> | null = null;
  /** Repairs to PRs' own agents: the queue's `pr-repair` channel. */
  private ownerRepairs = new OwnerRepairs({
    snapshot: () => this.store.snapshot(), mutate: (id, work) => this.store.mutateWorkspace(id, work),
    agent: id => this.gateway.repairAgent!(id, { fresh: true }), held: () => this.stopped || this.autoSendsHeld(), wording: () => this.wording, now: () => this.now(),
  });
  /** Those that are due, under the same hourly pace and turns at once as every Auto-send; a restack waits for neither (paceExempt). */
  private async sendOwnerRepairs(w: Workspace, agents: RepairAgents): Promise<void> {
    for (const r of dueOwnerRepairs(w, agents, this.now(), this.settleMs)) {
      if (!paceExempt(r) && (await this.pacedOut() || !await this.turnFree(w.id, r))) return;
      await this.ownerRepairs.send(w.id, r.id);
    }
  }
  /** The newest Follow choice per workspace (server/follow-choices.ts): taken inside the write's commit, so commit order decides. */
  private followChoices = new Map<string, number>();
  private followChoiceSeq = 0;
  chooseFollow(workspaceId: string): number { const n = ++this.followChoiceSeq; this.followChoices.set(workspaceId, n); return n; }
  /**
   * `choice`: the token of the Follow choice this activation carries out (set-follow-settings, after its reply). A newer
   * choice for the workspace (an Unfollow, or a later Follow that runs its own) makes this one stand down, whenever it
   * was made, before discovery or during it. Without it (a direct call), an opt-out made while discovery ran stands
   * this down, and an opt-out from before is ended: following an opted-out workspace directly still works.
   */
  async activate(workspaceId: string, o: { choice?: number } = {}): Promise<Workspace> {
    if (this.stopped || !this.gateway.discover) throw new Error("Workspace tracking is unavailable");
    const stale = () => o.choice !== undefined && this.followChoices.get(workspaceId) !== o.choice;
    if (stale()) throw new Error(FOLLOW_TURNED_OFF);
    const before = await this.store.snapshot();
    const optedOut = (state: { workspaceOptOuts?: string[] }) => !!state.workspaceOptOuts?.includes(workspaceId);
    const wasOptedOut = optedOut(before);
    const rows = await this.gateway.discover(before, workspaceId);
    if (!rows.some(row => row.id === workspaceId)) throw new Error("This workspace has no available main agent");
    await this.store.mutate(state => {
      // An opt-out made while discovery ran is a later choice (a quick Follow → Unfollow): it stays, and this
      // activation stands down (a-click-draws-in-its-frame; tests/follow-choice-supersedes.test.ts).
      if (stale() || !wasOptedOut && optedOut(state)) throw new Error(FOLLOW_TURNED_OFF);
      applyDiscovery(state, rows.filter(row => row.id === workspaceId), this.now());
      const w = findWorkspace(state, workspaceId);
      if (!w.enable_tracking && startsWithAutoSend(state, w)) turnAutoSendOn(w, this.now());
      w.enable_tracking = true;
      // Following again ends an opt-out.
      if (state.workspaceOptOuts?.includes(workspaceId)) state.workspaceOptOuts = state.workspaceOptOuts.filter(id => id !== workspaceId);
    });
    const activated = findWorkspace(await this.store.snapshot(), workspaceId);
    // Its PRs fresh, everything else with the usual backoff: before 2026-11-19 this was a full fresh read of every
    // tracked PR (~100 GraphQL points per follow at 100 open PRs).
    void this.tick({ background: true, workspaceId });
    return activated;
  }
  /** Parked work names its wake (index.server.ts sets it): whether a "later" answer keeps its question for later. Unset: off. */
  laterAnswers?: () => Promise<boolean>;
  /** The developer's IANA zone, for a "later" answer's "tomorrow" (index.server.ts sets it). Unset: the host's. */
  timeZone?: () => string | null | undefined;
  /** The pictures kept with recorded answers (index.server.ts sets it), so Send again on an outside answer takes them along. */
  answerPictures?: Pick<ImageStore, "kept" | "restore">;
  /** Records the developer's answer, then queues it unless they chose to copy it or put it in chat. */
  async answer(workspaceId: string, questionId: string, choice: string, words: string | undefined, action: AnswerAction, actor: Actor = DEVELOPER, images: ImageRef[] = [], asked?: string, askedText?: string, shown?: Shown): Promise<{ workspace: Workspace; question: Question }> {
    // an-image-alone-is-enough: Something else with only an image is answered by the image, said in words.
    if (isOther(choice)) words = wordsOrImages(words, images.length, "answer") || undefined;
    if (parseOutsideId(questionId)) return this.answerOutside(workspaceId, questionId, choice, words, action, actor, images);
    // parked-names-its-wake: a "later" answer keeps its question for later (Parked work names its wake, gate parked-wakes:later).
    const later = action === "send" && await (this.laterAnswers?.() ?? Promise.resolve(false)).catch(() => false);
    await this.store.mutateWorkspace(workspaceId, w => {
      if (w.archived) throw new Error(archivedAnswerError(questionId));
      if (!w.enable_tracking) throw new Error("Follow-up isn't following this workspace. Turn it back on in Follow-up settings, under Workspace exceptions.");
      developerAnswer(w, questionId, choice, words, action, this.now(), actor, { later, timeZone: this.timeZone?.() ?? null, asked, askedText, shown, images: images.length });
      const answered = w.questions.find(q => q.id === questionId)?.answer;
      if (answered && images.length) answered.images = images;
      if (!w.questions.some(isOpenQuestion)) w.updatedAt = new Date(this.now()).toISOString();
    });
    // Recorded: the reply goes back now. The message goes through the queue (server/message-queue.ts), which saves it
    // before sending, retries what never left, and reads the chat before resending what may have.
    const recorded = findWorkspace(await this.store.snapshot(), workspaceId).questions.find(q => q.id === questionId)!;
    // a-press-runs-its-plan: the starts it approved run first, and the answer then says what became of them.
    if (!isDue(recorded) && recorded.acts) void this.turnedDown?.(workspaceId);
    if (isDue(recorded)) void this.pressed?.(workspaceId, questionId);
    // Kept for later: no answer, so nothing goes to the agent.
    else if (this.queue && (action === "send" && recorded.answer || action === "resend")) {
      const id = answerItemId(workspaceId, recorded);
      const queued = this.queue.get(id);
      if (action === "resend" && queued && !["sent", "cancelled"].includes(queued.state)) await this.queue.retry(id);
      else this.queue.enqueue({ ...this.answerItem(workspaceId, recorded, action === "resend"), ...(images.length ? { images } : {}) });
    }
    return this.answered(workspaceId, questionId);
  }
  /** What the app and an agent get back: never the starts a card holds (a-press-runs-its-plan). */
  private async answered(workspaceId: string, questionId: string): Promise<{ workspace: Workspace; question: Question }> {
    const w = findWorkspace(await this.store.snapshot(), workspaceId);
    const workspace = w.questions.some(q => q.plans || q.acts) ? { ...w, questions: w.questions.map(withoutPlans) } : w;
    return { workspace, question: workspace.questions.find(q => q.id === questionId)! };
  }
  /**
   * The developer dismisses a question (or an agent for them), or undoes that. Only the record changes: nothing is
   * queued or sent, so the agent spends no turn on it (dismissing-a-question-sends-the-agent-nothing).
   */
  async dismiss(workspaceId: string, questionId: string, undo: boolean, actor: Actor = DEVELOPER): Promise<{ workspace: Workspace; question: Question }> {
    // An outside ask: Remove hides it in Follow-up only, keyed by when it was asked (server/dismiss.ts); nothing is sent.
    if (parseOutsideId(questionId)) {
      await this.store.mutateWorkspace(workspaceId, w => { if (undo) undoDismissItem(w, `question:${questionId}`, actor); else dismissItem(w, `question:${questionId}`, actor, this.now()); });
      const workspace = findWorkspace(await this.store.snapshot(), workspaceId);
      const question = outsideQuestions(workspace).find(q => q.id === questionId);
      if (!question) throw new Error(`${questionId} is no longer open.`);
      return { workspace, question };
    }
    await this.store.mutateWorkspace(workspaceId, w => {
      if (undo) undoDismiss(w, questionId); else dismissQuestion(w, questionId, actor, this.now());
      w.updatedAt = new Date(this.now()).toISOString();
    });
    return this.answered(workspaceId, questionId);
  }
  /**
   * An outside run's ask ("Progress Q1", server/outside-answers.ts): read the run fresh, record the answer, and queue
   * the owner's own message to the agent that asked. The queue re-checks the owner's answers right before it goes.
   */
  private async answerOutside(workspaceId: string, questionId: string, choice: string, words: string | undefined, action: AnswerAction, actor: Actor, images: ImageRef[]): Promise<{ workspace: Workspace; question: Question }> {
    const before = findWorkspace(await this.store.snapshot(), workspaceId);
    if (before.archived) throw new Error(archivedAnswerError(questionId));
    if (!before.enable_tracking) throw new Error("Follow-up isn't following this workspace. Turn it back on in Follow-up settings, under Workspace exceptions.");
    const fresh = this.gateway.outsideRun ? await this.gateway.outsideRun(before).catch(() => before.outsideRun) : before.outsideRun;
    const run = fresh === undefined ? before.outsideRun ?? null : fresh;
    // Send again sends the recorded answer, its pictures included.
    if (action === "resend") {
      const recorded = before.outsideAnswers?.find(a => a.questionId === questionId)?.answer.images ?? [];
      images = await this.answerPictures?.kept(recorded) ?? recorded;
    }
    let item: NewQueueItem | null = null;
    await this.store.mutateWorkspace(workspaceId, w => {
      applyOutsideRun(w, run);
      item = recordOutsideAnswer(w, run, questionId, choice, words, action, actor, this.now(), images);
    });
    if (item && action === "resend") await this.answerPictures?.restore(images);
    if (item && this.queue) this.queue.enqueue(item);
    const workspace = findWorkspace(await this.store.snapshot(), workspaceId);
    // Retry or Try now on a send still on the queue: the queue item keeps its own state and goes now.
    const waiting = !item && action === "resend" ? workspace.outsideAnswers?.find(a => a.questionId === questionId)?.answer.delivery.messageId : null;
    if (waiting && this.queue) await this.queue.retry(outsideItemId(workspaceId, questionId, waiting));
    const question = outsideQuestions(workspace).find(q => q.id === questionId);
    if (!question) throw new Error(`${questionId} is no longer open.`);
    return { workspace, question };
  }
  /** Reads the workspace's outside run and writes it when it changed (by identity, then by value once after a start). */
  private async applyOutside(w: Workspace): Promise<void> {
    if (!this.gateway.outsideRun) return;
    const run = await this.gateway.outsideRun(w).catch(() => w.outsideRun);
    if (this.outsideSeen.has(w.id) && this.outsideSeen.get(w.id) === run) return;
    this.outsideSeen.set(w.id, run);
    const next = run === undefined ? null : run;
    const current = findWorkspace(await this.store.snapshot(), w.id);
    if (JSON.stringify(current.outsideRun ?? null) === JSON.stringify(next) && !(current.outsideAnswers?.length && !next)) return;
    this.outsideWrites++;
    await this.store.mutateWorkspace(w.id, x => applyOutsideRun(x, next));
  }
  /** An agent's turn started: kept for the comeback rule. */
  outsideTurnStarted(agentId: string): void { this.outsideStarts.set(agentId, this.now()); }
  /**
   * An agent's turn ended: its workspace's run is read now (the agent may just have recorded an answer), and a
   * delivered answer the file still shows open comes back once (outside-answers.ts comebacks), unless the turn only compacted.
   */
  async outsideTurnEnded(agentId: string, compacted = false): Promise<void> {
    const startedAt = this.outsideStarts.get(agentId) ?? null;
    this.outsideStarts.delete(agentId);
    const w = (await this.store.snapshot()).workspaces.find(x => x.enable_tracking && !x.archived && (x.mainAgentId === agentId || x.contributorAgentIds?.includes(agentId)));
    if (!w || (!w.outsideRun && !this.gateway.outsideRun)) return;
    await this.applyOutside(w);
    const after = findWorkspace(await this.store.snapshot(), w.id);
    if (compacted || !after.outsideAnswers?.some(a => a.answer.delivery.state === "sent")) return;
    await this.store.mutateWorkspace(w.id, x => { comebacks(x, agentId, startedAt); });
  }
  /** Runs the starts a press made due (server/held-plans.ts; index.server.ts sets it). */
  pressed?: (workspaceId: string, questionId: string) => Promise<void>;
  /** A card that does something was answered with something else, so nothing of it runs. */
  turnedDown?: (workspaceId: string) => Promise<void>;
  /** The recorded answer to a card whose starts have run goes to the Assistant. */
  async sendAnswer(workspaceId: string, questionId: string): Promise<void> {
    const q = holderOf(await this.store.snapshot(), workspaceId)?.questions.find(q => q.id === questionId);
    if (q?.answer && !isDue(q)) this.queue?.enqueue({ ...this.answerItem(workspaceId, q), ...(q.answer.images?.length ? { images: q.answer.images } : {}) });
  }
  /** The queue that carries answers; the worker attaches it (tests may leave it off: answers are then only recorded). */
  private queue: MessageQueue | null = null;
  attachQueue(queue: MessageQueue): void {
    this.queue = queue;
    queue.register("answer", { resolve: item => this.resolveAnswer(item), project: item => this.projectAnswer(item) });
    queue.register("repair", { resolve: item => this.resolveRepair(item), project: item => this.projectRepair(item), companions: (key, target) => this.rideAlong(key, target), beforeResend: item => this.repairTasksClosed(item) });
    this.ownerRepairs.attachQueue(queue);
    queue.register("recovery", { resolve: item => this.resolveRecovery(item), project: item => this.projectRepair(item) });
  }
  private answerItem(workspaceId: string, q: Question, now = false): NewQueueItem {
    const a = q.answer!;
    return { id: answerItemId(workspaceId, q), kind: "answer", key: workspaceId, ref: { workspaceId, questionId: q.id }, messageId: a.delivery.messageId!,
      text: answerMessage({ ...q, pressed: pressedLine(q) }, a.choice, a.words), by: answeredBy(a), priority: "now", state: "queued", ...(now ? { nextAt: new Date(this.now()).toISOString() } : {}) };
  }
  /**
   * Every start: an answer its record still shows as on its way, with no queue item, joins the queue (the upgrade from
   * the per-answer sender, or a queue.json that was lost). One that may have left (sending, unconfirmed, retrying) is
   * `uncertain`, so the chat is read before it is sent again.
   */
  async adoptAnswers(): Promise<void> {
    if (!this.queue) return;
    const queue = this.queue;
    const inputs: QueueItemInput[] = [];
    const at = new Date(this.now()).toISOString();
    for (const w of questionHolders(await this.store.snapshot())) for (const q of w.questions) {
      const d = q.answer?.delivery;
      // Its starts haven't run yet: HeldPlans.open runs them, then sends it.
      if (isDue(q)) continue;
      if (!d?.messageId || !["sending", "queued", "unconfirmed", "retrying", "failed"].includes(d.state) || queue.get(answerItemId(w.id, q))) continue;
      const left = d.state !== "queued";
      inputs.push({ ...this.answerItem(w.id, q), state: d.state === "failed" ? "failed" : left ? "uncertain" : "queued", nextAt: d.state === "failed" ? null : at, reason: d.reason ?? null,
        envelope: left ? { messageId: d.messageId, to: d.to, at: d.at } : null, createdAt: d.at });
    }
    await queue.adopt("answers-v1", inputs);
  }
  private async resolveAnswer(item: QueueItem): Promise<Resolution> {
    const w = holderOf(await this.store.snapshot(), item.ref.workspaceId!);
    // An outside answer: the owner's file and answers are read again right now, so one answered there isn't sent.
    if (item.ref.askedAt) return resolveOutside(w, item, w && this.gateway.outsideRun ? await this.gateway.outsideRun(w).catch(() => undefined) : undefined);
    if (!w) return { cancel: "The workspace is gone, so the answer wasn't sent." };
    if (w.archived) return { cancel: "The workspace was archived, so the answer wasn't sent." };
    if (!w.enable_tracking) return { cancel: "Follow-up stopped following this workspace, so the answer wasn't sent." };
    const q = w.questions.find(q => q.id === item.ref.questionId);
    if (!q?.answer || q.answer.delivery.messageId !== item.messageId) return { settled: "cancelled", reason: "The answer was replaced." };
    if (["sent", "recorded", "signed-off"].includes(q.answer.delivery.state)) return { settled: "sent" };
    // Resolved now, not when queued: an asker archived or replaced since falls back to the workspace's main agent.
    // The Assistant's record has no Paseo workspace of its own to match recipients against (invariant 1153).
    return { target: { workspaceId: w.id === ASSISTANT_KEY ? null : w.id, recipients: answerRecipients(w, q) } };
  }
  private async projectAnswer(item: QueueItem): Promise<void> {
    if (item.ref.askedAt) {
      const snap = (await this.store.snapshot()).workspaces.find(w => w.id === item.ref.workspaceId);
      const a = snap?.outsideAnswers?.find(x => x.questionId === item.ref.questionId && x.askedAt === item.ref.askedAt);
      if (!a || a.answer.delivery.messageId !== item.messageId) return;
      await this.store.mutateWorkspace(item.ref.workspaceId!, w => { projectOutside(w, item, this.now()); });
      return;
    }
    const state = deliveryOf(item);
    const snapshot = holderOf(await this.store.snapshot(), item.ref.workspaceId!);
    const before = snapshot?.questions.find(q => q.id === item.ref.questionId)?.answer?.delivery;
    if (!before || before.messageId !== item.messageId || ["recorded", "signed-off"].includes(before.state)) return;
    const to = item.to ?? item.envelope?.to ?? before.to;
    const receipt = state === "sent" ? item.receipt ?? null : null;
    if (before.state === state && before.reason === item.reason && (before.nextAt ?? null) === item.nextAt && before.to === to && JSON.stringify(before.receipt ?? null) === JSON.stringify(receipt)) return;
    await this.store.mutateWorkspace(item.ref.workspaceId, w => {
      const a = w.questions.find(q => q.id === item.ref.questionId)?.answer;
      if (!a || a.delivery.messageId !== item.messageId || ["recorded", "signed-off"].includes(a.delivery.state)) return;
      const { receipt: _old, ...kept } = a.delivery;
      a.delivery = { ...kept, state, to, reason: item.reason, nextAt: item.nextAt, at: a.delivery.state === state ? a.delivery.at : new Date(this.now()).toISOString(), ...(receipt ? { receipt } : {}) };
    });
  }
  /** Background work after an RPC replied lands on its record; tests await `idle()`. */
  async idle(): Promise<void> { await this.queue?.idle(); }
  /**
   * The developer's Send on a queued message. Replies once the message is on the queue (no Paseo call): what needs
   * fresh state (the agent still idle, its tasks still due) is checked by the sender, and a refusal lands on the batch.
   */
  async sendPending(workspaceId: string, batchId: string): Promise<Workspace> {
    const before = findWorkspace(await this.store.snapshot(), workspaceId).batches.find(b => b.id === batchId);
    if (before && isRecovery(before)) return this.sendRecoveryPending(workspaceId, batchId);
    const current = findWorkspace(await this.store.snapshot(), workspaceId);
    if (!current.enable_tracking || current.archived || this.stopped) throw new Error("Follow-up isn't following this workspace. Turn it back on in Follow-up settings, under Workspace exceptions.");
    if (current.hold) throw new Error(current.hold);
    if (current.batches.some(b => !isRecovery(b) && holdsQueue(b))) throw new Error("Resolve the outstanding batch before sending another");
    const batch = current.batches.find(b => b.id === batchId && b.state === "pending");
    if (!batch) throw new Error("This batch has changed or resolved; refresh the queue");
    if (current.goneAgent?.agentId === current.mainAgentId) throw new Error(GONE_REASON);
    return this.dispatch(workspaceId, batchId, false);
  }
  /** Puts a pending repair batch on the queue (once). The sender sends it when its agent is idle. */
  private async dispatch(workspaceId: string, batchId: string, automatic: boolean): Promise<Workspace> {
    const current = findWorkspace(await this.store.snapshot(), workspaceId);
    const batch = current.batches.find(b => b.id === batchId && b.state === "pending");
    if (batch && isRecovery(batch)) throw new Error("Recovery requires its own explicit action.");
    if (!batch || !current.enable_tracking || current.archived || current.hold || this.stopped || (automatic && (!current.enable_auto_sends || this.autoSendsHeld()))) throw new Error("Workspace or queue is no longer ready to send");
    if (!this.queue) throw new Error("Follow-up's message queue isn't running.");
    const id = repairItemId(workspaceId, batchId);
    const queued = this.queue.get(id);
    // Already queued: a Send (or a due auto-send) tries it now instead of waiting out its retry time.
    if (queued && !["sent", "cancelled"].includes(queued.state)) { if (!automatic || queued.nextAt) await this.queue.retry(id); }
    else this.queue.enqueue({ ...this.repairItem(current, batch, automatic), ...(automatic ? {} : { nextAt: new Date(this.now()).toISOString() }) });
    // Invariant 133: an Auto-send takes a turn until its turn ends; the developer's Send takes none.
    if (batch.refusal || !!batch.automatic !== automatic) await this.store.mutateWorkspace(workspaceId, w => {
      const b = w.batches.find(b => b.id === batchId);
      if (!b) return;
      if (b.refusal) delete b.refusal;
      if (automatic) b.automatic = true; else if (b.automatic) delete b.automatic;
    });
    return findWorkspace(await this.store.snapshot(), workspaceId);
  }
  private repairItem(w: Workspace, b: Batch, automatic: boolean): NewQueueItem {
    return { id: repairItemId(w.id, b.id), kind: isRecovery(b) ? "recovery" : "repair", key: w.id, ref: { workspaceId: w.id, batchId: b.id, ...(automatic ? { automatic: "1" } : {}) },
      messageId: b.messageId, text: isRecovery(b) ? "" : batchPrompt(w, b), priority: isRecovery(b) ? "now" : "idle", state: "queued" };
  }
  /**
   * A repair goes out only to an idle main agent, and only while it is still due: checked here, when it goes, never in
   * the Send's reply. Waiting (busy, unread PRs, another message open) defers it; a refusal cancels it with the reason.
   */
  private async resolveRepair(item: QueueItem): Promise<Resolution> {
    const w = (await this.store.snapshot()).workspaces.find(w => w.id === item.ref.workspaceId);
    const b = w?.batches.find(b => b.id === item.ref.batchId);
    if (!w || !b) return { cancel: "The message is gone." };
    if (!["pending", "sending", "uncertain"].includes(b.state)) return { settled: "cancelled", reason: b.result || "It settled before it went out." };
    if (w.archived) return { cancel: "The workspace was archived." };
    if (!w.enable_tracking || this.stopped) return { cancel: "Follow-up stopped following this workspace." };
    if (item.state !== "queued") return { target: { workspaceId: w.id, recipients: [b.recipientAgentId ?? w.mainAgentId] } };
    if (w.hold) return { cancel: w.hold };
    if (item.ref.automatic && (!w.enable_auto_sends || this.autoSendsHeld())) return { cancel: "Auto-send was turned off." };
    if (w.goneAgent?.agentId === w.mainAgentId) return { cancel: GONE_REASON };
    if (w.batches.some(o => o.id !== b.id && !isRecovery(o) && holdsQueue(o))) return { defer: "waits for the last message to finish" };
    if (needsPrObservations(w, b) && w.prs.some(p => realPrError(p.error) || !p.snapshot?.complete)) return { defer: "waits until GitHub answers, so the message isn't based on stale PRs" };
    for (const t of b.tasks) if (t.kind === "obligation") { const closed = closedTaskReason(w, t.target); if (closed) return { cancel: closed }; }
    const eligible = tasksFor(w, this.now(), this.wording);
    if (b.tasks.some(t => t.kind === "obligation" && !eligible.some(e => e.key === t.key && e.fingerprint === t.fingerprint))) return { cancel: "Task dependencies changed or deployment evidence expired. Review the updated message." };
    let runtime: Runtime;
    try { runtime = await this.gateway.observe(w, true); }
    catch { return { defer: "Paseo unreachable" }; }
    if (runtime.archived) return { cancel: "The workspace was archived." };
    // A repair waits only for the main agent itself (Q96 = A); the Done check waits for the whole workspace to be quiet.
    if (completionCheck(b) && (runtime.busy || runtime.backgroundBusy)) return { defer: QUIET_WAIT };
    const holds = repairWait(runtime);
    if (holds) return { defer: MAIN_WAIT[holds] };
    if (runtime.reason) return { defer: runtime.reason };
    // The runtime read awaited Paseo: what the developer changed meanwhile (Auto off, a hold) still wins.
    const fresh = (await this.store.snapshot()).workspaces.find(x => x.id === w.id);
    const freshBatch = fresh?.batches.find(x => x.id === b.id);
    if (!fresh || !freshBatch || freshBatch.state !== "pending" || fresh.archived || !fresh.enable_tracking) return { cancel: "The workspace changed before it went out." };
    if (fresh.hold) return { cancel: fresh.hold };
    if (item.ref.automatic && (!fresh.enable_auto_sends || this.autoSendsHeld())) return { cancel: "Auto-send was turned off." };
    // An Auto-sent repair whose conditions cleared down to the Done check never goes out as one (done-check-waits-on-you).
    if (item.ref.automatic && completionCheck(freshBatch)) return { cancel: "The Done check waits for Ask to finish." };
    // The task list after the last wait decides what goes (invariant 349): a task closed meanwhile never reaches the agent.
    for (const t of freshBatch.tasks) if (t.kind === "obligation") { const closed = closedTaskReason(fresh, t.target); if (closed) return { cancel: closed }; }
    const freshEligible = tasksFor(fresh, this.now(), this.wording);
    if (freshBatch.tasks.some(t => t.kind === "obligation" && !freshEligible.some(e => e.key === t.key && e.fingerprint === t.fingerprint))) return { cancel: "Task dependencies changed or deployment evidence expired. Review the updated message." };
    item.text = batchPrompt(fresh, freshBatch);
    return { target: { workspaceId: w.id, recipients: [w.mainAgentId] } };
  }
  /** Invariant 349 on a resend: a repair whose send was confirmed absent goes again only while its tasks are open. */
  private async repairTasksClosed(item: QueueItem): Promise<string | null> {
    const w = (await this.store.snapshot()).workspaces.find(w => w.id === item.ref.workspaceId);
    const b = w?.batches.find(b => b.id === item.ref.batchId);
    if (!w || !b) return null;
    for (const t of b.tasks) if (t.kind === "obligation") { const closed = closedTaskReason(w, t.target); if (closed) return closed; }
    return null;
  }
  /** A recovery batch's agent is made when it goes out (a Paseo call), never in the reply. */
  private async resolveRecovery(item: QueueItem): Promise<Resolution> {
    const w = (await this.store.snapshot()).workspaces.find(w => w.id === item.ref.workspaceId);
    const b = w?.batches.find(b => b.id === item.ref.batchId);
    if (!w || !b) return { cancel: "The recovery is gone." };
    if (!["pending", "sending", "uncertain"].includes(b.state)) return { settled: "cancelled", reason: b.result || "It settled before it went out." };
    if (!w.enable_tracking || w.archived || this.stopped) return { cancel: "Follow-up stopped following this workspace." };
    if (b.recipientAgentId && b.contextPath) return { target: { workspaceId: w.id, recipients: [b.recipientAgentId] } };
    let recovery: { agentId: string; contextPath: string };
    try { recovery = await this.gateway.prepareRecovery(w, b); }
    catch (error) { return { cancel: `Could not prepare the recovery agent: ${error instanceof Error ? error.message : "Unknown error"}` }; }
    const updated = await this.store.mutateWorkspace(w.id, x => { const r = x.batches.find(r => r.id === b.id)!; r.recipientAgentId = recovery.agentId; r.contextPath = recovery.contextPath; return x; });
    item.text = batchPrompt(updated, updated.batches.find(r => r.id === b.id)!);
    return { target: { workspaceId: w.id, recipients: [recovery.agentId] } };
  }
  /** The batch's mirror of its queue item: pending while queued, then sending, sent or uncertain. */
  private async projectRepair(item: QueueItem): Promise<void> {
    const at = new Date(this.now()).toISOString();
    const snapshot = (await this.store.snapshot()).workspaces.find(w => w.id === item.ref.workspaceId)?.batches.find(b => b.id === item.ref.batchId);
    if (!snapshot || ["sent", "completed", "cancelled"].includes(snapshot.state) && item.state !== "sent") return;
    if (item.state === "queued" && snapshot.state === "pending" && (!item.reason || snapshot.refusal?.reason === item.reason)) return;
    await this.store.mutateWorkspace(item.ref.workspaceId, w => {
      const b = w.batches.find(b => b.id === item.ref.batchId);
      // Again inside the write: a pass may have settled it since the read above, and what settled never comes back.
      if (!b || ["sent", "completed", "cancelled"].includes(b.state) && item.state !== "sent") return;
      switch (item.state) {
        case "queued":
          if (b.state !== "pending") { b.state = "pending"; b.result = ""; }
          // Why it waits is the batch line's reason ("didn't send: … · tries again shortly"), as a refused send was.
          if (item.reason && b.refusal?.reason !== item.reason) b.refusal = { reason: item.reason, at };
          break;
        case "sending": b.state = "sending"; b.recipientAgentId = b.recipientAgentId ?? w.mainAgentId; delete b.refusal; break;
        case "sent": if (["sending", "uncertain", "pending"].includes(b.state)) { b.state = "sent"; b.sentAt ??= at; b.activityAt = at; b.result = ""; if (item.to) b.recipientAgentId = item.to; if (item.receipt) b.receipt = item.receipt; } break;
        case "uncertain": b.state = "uncertain"; b.result = "Delivery wasn't confirmed. Follow-up reads the agent's chat before sending it again, so it never arrives twice."; break;
        case "failed":
          if (item.gone) { b.state = "pending"; b.result = ""; b.recipientAgentId = null; w.goneAgent = { agentId: item.gone, at, reason: item.reason ?? "" }; w.runtimeReason = GONE_REASON; }
          // It waits on the developer now, so it no longer holds an Auto-send turn (invariant 133).
          else { b.state = "uncertain"; b.result = "Follow-up couldn't confirm the agent got it. Check the agent's chat, then retry."; delete b.automatic; }
          break;
        case "cancelled":
          if (isRecovery(b) && b.state !== "cancelled") { b.state = "blocked"; b.result = item.reason ?? "Recovery couldn't start."; }
          else if (["pending", "sending"].includes(b.state)) { b.state = "pending"; b.refusal = { reason: item.reason ?? "it couldn't go out", at }; delete b.automatic; }
          break;
      }
    });
  }
  /**
   * Ride-along: an answer going to an idle main agent takes the pending repair with it, when the send decision would
   * send it but for its settle window (and the idle-agent wait, since the answer resumes the agent anyway). One message,
   * one turn, instead of two. Never the Done check, never past a hold, Auto off, an open message or unread PRs.
   */
  private async rideAlong(key: string, target: Target): Promise<NewQueueItem[]> {
    const w = (await this.store.snapshot()).workspaces.find(w => w.id === key);
    if (!w || target.recipients[0] !== w.mainAgentId) return [];
    const b = w.batches.find(b => b.state === "pending" && !isRecovery(b));
    if (!b || this.queue?.get(repairItemId(w.id, b.id))) return [];
    if (!sendDecision({ ...w, sendWait: null }, this.now(), { settleMs: 0, batch: b }).send || this.autoSendsHeld()) return [];
    const runtime = await this.gateway.observe(w, true).catch(() => null);
    if (!runtime || repairWait(runtime) || runtime.reason || runtime.archived) return [];
    return [this.repairItem(w, b, true)];
  }
  /**
   * Every start: a batch its record shows as going out (sending, uncertain) with no queue item joins the queue as
   * `uncertain`, so the chat is read before it goes again (the upgrade from 2.0's sender, or a lost queue.json). A repair
   * on its way to a PR's own agent too (OwnerRepairs.missing).
   */
  async adoptBatches(): Promise<void> {
    if (!this.queue) return;
    const queue = this.queue;
    const inputs: QueueItemInput[] = [];
    const at = new Date(this.now()).toISOString();
    for (const w of (await this.store.snapshot()).workspaces) {
      for (const b of w.batches) {
        if (!["sending", "uncertain"].includes(b.state) || queue.get(repairItemId(w.id, b.id))) continue;
        inputs.push({ ...this.repairItem(w, b, false), state: "uncertain", nextAt: at, envelope: { messageId: b.messageId, to: b.recipientAgentId, at: b.sentAt ?? b.createdAt }, createdAt: b.createdAt });
      }
      inputs.push(...this.ownerRepairs.missing(w, at));
    }
    await queue.adopt("batches-v1", inputs);
  }
  async startRecovery(workspaceId: string): Promise<Workspace> {
    const batchId = randomUUID();
    await this.store.mutateWorkspace(workspaceId, w => {
      if (!w.enable_tracking || w.archived || this.stopped) throw new Error("Follow-up isn't following this workspace. Turn it back on in Follow-up settings, under Workspace exceptions.");
      if (w.batches.some(b => isRecovery(b) && (["pending", "sending", "sent", "uncertain"].includes(b.state) || b.state === "blocked" && !b.settledAt))) throw new Error("Check the existing recovery before starting another.");
      w.batches.push({ id: batchId, enable_manual_recovery: true, messageId: randomUUID(), tasks: [{ key: `inventory:${w.id}`, kind: "inventory", target: w.id, title: "Recover workspace PR stacks and remaining work", fingerprint: String(w.inventory?.revision ?? 1) }], state: "pending", attempts: 1, createdAt: new Date(this.now()).toISOString(), sentAt: null, settledAt: null, result: "", recipientAgentId: null, contextPath: null, activityAt: null, acknowledgmentError: null, recoveryHandoffs: [] });
    });
    return this.sendRecoveryPending(workspaceId, batchId);
  }
  private async sendRecoveryPending(workspaceId: string, batchId: string): Promise<Workspace> {
    const claimed = await this.store.mutateWorkspace(workspaceId, w => {
      const b = w.batches.find(b => b.id === batchId);
      if (this.stopped || !w.enable_tracking || w.archived || !b || !isRecovery(b) || b.state !== "pending" || w.batches.some(other => other.id !== b.id && isRecovery(other) && (["pending", "sending", "sent", "uncertain"].includes(other.state) || other.state === "blocked" && !other.settledAt))) throw new Error("Recovery changed or another recovery is active.");
      return { w, b };
    });
    if (!this.queue) throw new Error("Follow-up's message queue isn't running.");
    this.queue.enqueue({ ...this.repairItem(claimed.w, claimed.b, false), nextAt: new Date(this.now()).toISOString() });
    return findWorkspace(await this.store.snapshot(), workspaceId);
  }
  /**
   * Re-derives the workspace's queued message from its PRs as they are now, inside the caller's store write. A merge
   * click marks its PRs MERGED at once (a-merge-outcome-reads-the-same-everywhere); without this the queued repair for
   * a PR it just merged ("Restack #3 after #2 merged") stayed in Tasks and Needs you until the nudged tick.
   */
  settleTasks(w: Workspace): void { if (w.enable_tracking && !w.archived) this.reconcile(w); }
  private reconcile(w: Workspace, repairAgents?: RepairRead, all?: State): void {
    // Before anything plans a send, the main agent's or the PR's own agent's.
    let tasks = openTasks(w, this.now(), this.wording).filter(t => !sentForThisRequest(w, t));
    // Invariant 203: Auto-send's baseline. Turned on (an install, or the switch), it takes the conditions its first
    // complete PR read finds; those wait for the developer's Send. Off, the baseline goes, so on again takes a new one.
    if (!w.enable_auto_sends) { if (w.autoSendsBaseline) delete w.autoSendsBaseline; }
    else if (w.autoSendsBaseline) {
      // Each PR's first complete read within the settle window adds what it already shows; PRs found later are new work.
      const base = w.autoSendsBaseline;
      const repairs = tasks.filter(t => ["conflict", "review", "checks", "restack"].includes(t.kind));
      const read = w.prs.filter(p => !realPrError(p.error) && p.snapshot?.complete);
      if (base.keys === null && read.length === w.prs.length)
        w.autoSendsBaseline = { at: base.at, keys: repairs.map(conditionId).slice(0, AUTO_BASELINE_MAX), prs: read.map(p => p.key).slice(0, AUTO_BASELINE_MAX) };
      else if (base.keys !== null && this.now() - Date.parse(base.at) < AUTO_BASELINE_SETTLE_MS) {
        const seen = new Set(base.prs ?? []);
        const fresh = read.filter(p => !seen.has(p.key)).map(p => p.key);
        if (fresh.length) {
          const added = repairs.filter(t => fresh.includes(t.target)).map(conditionId);
          w.autoSendsBaseline = { at: base.at, keys: [...base.keys, ...added].slice(0, AUTO_BASELINE_MAX), prs: [...seen, ...fresh].slice(0, AUTO_BASELINE_MAX) };
        }
      }
    }
    // a-repair-goes-to-the-prs-agent: only a pass that read the agents plans; any other keeps what they have.
    if (repairAgents) planOwnerRepairs(w, tasks, repairAgents.agents, { leads: repairAgents.leads, elsewhere: (agentId, key) => !!all?.workspaces.some(x => x.id !== w.id && x.mainAgentId === agentId && x.enable_tracking && !x.archived && !x.dormant && x.enable_auto_sends && x.prs.some(p => samePrKey(p.key, key))), now: this.now(), held: this.autoSendsHeld(), onQueue: id => this.ownerRepairs.onQueue(w.id, id), unsent: id => this.ownerRepairs.unsent(w.id, id), delivered: id => this.ownerRepairs.delivered(w.id, id), mainQueued: id => ["queued", "sending", "uncertain"].includes(this.queue?.get(repairItemId(w.id, id))?.state ?? ""), id: randomUUID });
    if (w.ownerRepairs) { const theirs = withOwner(w); tasks = tasks.filter(t => !theirs.has(conditionId(t))); }
    // Hysteresis: a queued Done check survives the agent's own turns; only a real change (new work, Done) ends it.
    const queuedCheck = w.batches.find(b => b.state === "pending" && completionCheck(b));
    if (queuedCheck && w.runtimeBusy && !tasks.some(t => t.kind === "completion")) tasks.push(...tasksFor({ ...w, runtimeBusy: false }, this.now(), this.wording).filter(t => t.kind === "completion"));
    // One cap (Q49): a send that left a PR condition as it was, acknowledged or not, delivered nothing GitHub shows, so
    // the condition goes out again until it has gone out NO_PROGRESS_CAP times unchanged. An acknowledged one waits
    // for a GitHub read newer than the acknowledgment, so a fix GitHub hasn't shown yet is never sent twice.
    // A stuck batch re-checks what it asked for like a queued one: once nothing still applies, it settles and leaves
    // Needs you (a-batch-item-leaves-once-nothing-applies).
    settleMoot(w, tasks, this.now());
    settleEndedPresses(w);
    // A person part leaves with its task: once GitHub no longer shows the condition, nothing of it waits on a person
    // (a-person-part-leaves-with-its-task), and it stays gone if the condition comes back as new work.
    settleGoneParts(w);
    // A human-only outcome isn't a delivery that awaits GitHub: its still-open conditions are held as "person" at once.
    // An in-progress answer holds its unchanged conditions until the agent's work ends (inProgressHolds), then they go
    // out again like any unacknowledged condition, toward the same cap.
    // A sent Done check stays delivered once it settles, acknowledged or not, so it isn't queued again for the same
    // condition (a-settled-done-check-is-not-queued-again); Ask to finish again (a Retry) releases it.
    const stillDelivered = (b: Batch) => completionCheck(b) ? b.movedOn?.why !== "retried" && (b.state !== "completed" || !!b.sentAt || !b.unacknowledged) :
      b.state !== "completed" || !(b.unacknowledged || b.humanOnly || b.inProgress && !inProgressHolds(w, b, this.now()));
    const delivered = new Set(w.batches.filter(b => ["sending", "sent", "completed", "blocked", "uncertain"].includes(b.state) && stillDelivered(b))
      .flatMap(b => b.tasks.filter(t => b.state !== "completed" || b.inProgress || !isRepair(t) || !readSince(w, t, b.settledAt) ||
        // Invariant 305: an acknowledged answer to a thread-less change request settles that review until a newer one,
        // unless the developer handed it back since (Retry re-arms its sends, taskRetries).
        !b.unacknowledged && changeRequestOnly(t) && noProgressSends(w, t) > 0)
        // Its wait on a person ended: it goes again, once nobody in the workspace is at work on it.
        .filter(t => !holdEnded(b, t.key) || (w.runtimeBusy || w.backgroundBusy) && inProgressHolds(w, b, this.now())).map(conditionId)));
    const completion = tasks.find(t => t.kind === "completion");
    const completionId = completion && conditionId(completion);
    const check = completionId ? w.batches.findLast(b => b.state !== "cancelled" && completionCheck(b) &&
      (!b.movedOn || b.state === "completed" && b.movedOn.why === "retried") &&
      b.tasks.some(t => conditionId(t) === completionId)) : undefined;
    const result = check?.state === "completed" && check.doneCheckOutcome !== "declared" &&
      (check.doneCheckOutcome === "acknowledged" || check.sentAt && check.result !== DONE_CHECK_DECLARED)
      ? { batchId: check.id, reason: check.unacknowledged ? "" : check.result.trim().slice(0, 500) }
      : null;
    if (w.doneCheckResult?.batchId !== result?.batchId || w.doneCheckResult?.reason !== result?.reason) w.doneCheckResult = result;
    const open = tasks.filter(t => !delivered.has(conditionId(t)) && !queueRetrying(w, t, this.now()));
    // One rule for every task in a message (Q49): a task the developer keeps for themselves, or a condition that went
    // out NO_PROGRESS_CAP times unchanged, stays out of it; only that task waits, the rest go out.
    const manual = new Set(w.manualTasks ?? []);
    const held: NonNullable<Workspace["heldTasks"]> = [];
    for (const t of open) {
      if (t.kind === "completion") continue;
      const why = manual.has(t.key) ? "manual" : personHeld(w, t) ? "person" : isCapped(w, t) ? "capped" : null;
      if (why) held.push({ task: t, held: why });
    }
    // One agent per PR: while its own agent has a repair, the main agent's message carries nothing else about that PR.
    const busyPrs = ownerPrs(w);
    const fresh = open.filter(t => !held.some(h => h.task === t) && !(isRepair(t) && busyPrs.has(t.target)));
    if (held.length || w.heldTasks?.length) w.heldTasks = held;
    let pending = w.batches.find(b => b.state === "pending" && !isRecovery(b));
    if (!fresh.length) {
      if (pending) { pending.state = "cancelled"; pending.result = "Conditions resolved before delivery"; }
      if (w.nextMessage) w.nextMessage = null;
      return;
    }
    if (pending) {
      // One queued message per workspace, updated in place: the settle clock stays at the first queued task, so a
      // flapping check can't keep it "in a moment" forever. A changed list gets a fresh try after a refusal.
      if (JSON.stringify(pending.tasks) !== JSON.stringify(fresh)) { pending.tasks = fresh; delete pending.refusal; }
    } else {
      pending = { id: randomUUID(), messageId: randomUUID(), tasks: fresh, state: "pending", createdAt: new Date(this.now()).toISOString(), sentAt: null, settledAt: null, attempts: 1, result: "", recipientAgentId: null, contextPath: null, activityAt: null, acknowledgmentError: null, recoveryHandoffs: [] };
      w.batches.push(pending);
    }
    w.nextMessage = pending.state === "pending" ? messageText(w, pending) : null;
    // New repairs or tasks reopen the work; the Done check itself does not.
    if (fresh.some(t => t.kind !== "completion")) { w.completion = null; w.declaration = null; }
  }
  /**
   * Accepts Done when nothing the agent or developer must do remains. A deploy Follow-up can't confirm is not a
   * blocker: Done is recorded with a "Deploy not confirmed by Follow-up" note and the agent's summary as evidence.
   * Repeating it is a no-op (alreadyDone), and `next` tells the agent whether anything is its to fix.
   */
  async declareDone(agentId: string, message: string, workspaceId?: string): Promise<DoneResult> {
    const current = ownedWorkspace(await this.store.snapshot(), agentId, workspaceId);
    // Delivery may wait for this very turn to finish, so declarations observe independently.
    const [runtime, observations] = await Promise.all([
      this.gateway.observe(current, true),
      this.github.observe(current.prs),
    ]);
    return this.store.mutate(state => {
      const w = ownedWorkspace(state, agentId, workspaceId);
      w.runtimeBusy = runtime.busy; w.runtimeReason = runtime.reason; w.taskAgents = runtime.taskAgents; if (runtime.taskMovers === false) w.taskMovers = false; else if (runtime.taskMovers === true) delete w.taskMovers; if (runtime.parkedWakes === false) w.parkedWakes = false; else delete w.parkedWakes;
      w.backgroundBusy = runtime.backgroundBusy ?? false; noteWorkSeen(w, this.now());
      w.mainBusy = repairWait(runtime);
      if (runtime.archived) w.archived = true;
      for (const pr of w.prs) {
        const observation = observations.get(pr.key);
        pr.error = observation?.error ?? (observation?.snapshot ? null : "PR status unavailable during completion verification");
        if (observation?.snapshot) recordSnapshot(pr, observation.snapshot, this.now());
      }
      // The declaration is made inside the owner's turn; that foreground turn is allowed.
      const gate = completionGate({ ...w, runtimeBusy: false }, this.now());
      if (w.archived) gate.blockers.push({ owner: "developer", text: "Workspace is archived" });
      const blockers = gate.blockers.map(b => b.text);
      if (gate.blockers.length) {
        // Nothing left for the agent or developer: keep the declaration and let Follow-up finish it, so nobody retries.
        const stored = gate.blockers.every(b => b.owner === "wait");
        w.declaration = stored ? { summary: message, at: new Date(this.now()).toISOString() } : null;
        return { workspace: w, blockers, unconfirmed: gate.unconfirmed, alreadyDone: false, next: doneGuidance(gate, false, stored) };
      }
      w.declaration = null;
      const alreadyDone = !!w.completion;
      settleDoneChecks(w, this.now());
      // Done: nobody is working toward the goal any more, so what each agent said it was on goes (shared/now.ts).
      if (!alreadyDone) delete w.milestones;
      if (!alreadyDone) w.completion = { summary: message, declaredAt: new Date(this.now()).toISOString(), ...(gate.unconfirmed.length ? { unconfirmed: gate.unconfirmed } : {}) };
      return { workspace: w, blockers, unconfirmed: gate.unconfirmed, alreadyDone, next: doneGuidance(gate, alreadyDone) };
    });
  }
  /**
   * Records an agent's outcome. `humanOnly` (with blocked): nothing is left for an agent, only a person can move what is
   * still open. The batch settles completed and its still-open conditions wait as the developer's "person" tasks, a PR
   * item, never "The tasks didn't finish" (a-human-only-outcome-is-a-human-item).
   */
  async acknowledge(agentId: string, batchId: string, outcome: "completed" | "blocked" | "in_progress", result: string, workspaceId?: string, humanOnly?: boolean, waitingOn?: string): Promise<Workspace> {
    if (humanOnly && outcome !== "blocked") throw new Error("humanOnly goes with outcome \"blocked\": use it when nothing is left for an agent and only a person can move what is still open.");
    // Resolved on the snapshot, written to that one workspace (a-send-never-clones-the-whole-state), re-checked inside.
    const target = agentWorkspace(await this.store.snapshot(), agentId, "read", workspaceId);
    const w = await this.store.mutateWorkspace(target.id, w => {
      agentWorkspace({ version: 1, workspaces: [w] }, agentId, "read", w.id);
      requireTracking(w, agentId);
      const b = w.batches.find(b => b.id === batchId);
      // Still in progress, the agent may name its person part again or take back one set by mistake (waitingOn ""):
      // only the part and the words change, never when it settled (a-person-part-leaves-with-its-task).
      const restated = !!b?.inProgress && b.state === "completed" && outcome === "in_progress" && waitingOn !== undefined && !humanOnly;
      if (!b || !restated && !["sending", "sent", "blocked", "uncertain"].includes(b.state)) throw new Error("Batch is not awaiting acknowledgment.");
      if ((b.recipientAgentId ?? w.mainAgentId) !== agentId) throw new Error(`Only the assigned agent can acknowledge this batch: expected agent ${b.recipientAgentId ?? w.mainAgentId}, received agent ${agentId}.`);
      if (outcome === "completed" && b.tasks.some(t => t.kind === "obligation" && w.obligations.some(o => o.id === t.target && o.communication && o.status !== "waived" && (o.status !== "done" || !replyRecorded(o.communication))))) throw new Error("Record the sent reply on each communication task before completing this batch, or acknowledge blocked with the posting/access reason.");
      if (humanOnly && (isRecovery(b) || completionCheck(b))) throw new Error("humanOnly is for repair batches. Acknowledge this one blocked with the reason.");
      if (outcome === "in_progress" && (isRecovery(b) || completionCheck(b))) throw new Error("in_progress is for repair batches. Acknowledge this one completed or blocked.");
      if (restated) { b.result = result; if (waitingOn!.trim()) b.waitingOn = waitingOn!.trim(); else delete b.waitingOn; return w; }
      // in_progress: the agent (or its own subagent) is already on it. Not a failure and not finished: the batch settles
      // completed and its unchanged conditions wait for that work (inProgressHolds), never sent again meanwhile.
      // Invariant 367 (an-answered-done-check-is-never-a-failed-delivery): any answer to the Done check, blocked included,
      // is "checked, Done not declared" with its reason, never a stuck batch with Retry (#659).
      const answeredCheck = completionCheck(b);
      b.state = humanOnly || outcome === "in_progress" || answeredCheck ? "completed" : outcome; b.result = result; b.acknowledgmentError = null; b.settledAt = new Date(this.now()).toISOString();
      if (answeredCheck) b.doneCheckOutcome = "acknowledged";
      if (humanOnly) b.humanOnly = true; else delete b.humanOnly;
      // The person part is this answer's: a later answer without one says nothing waits on a person any more.
      // An in_progress answer that leaves waitingOn out carries the last one over: "already on it" isn't "nothing waits on
      // a person". An explicit empty waitingOn takes a part set by mistake back while staying in progress; a completed or
      // blocked answer without one, or Hand back to agent, clears it too.
      const carried = outcome === "in_progress" && waitingOn === undefined ? b.tasks.map(t => personPart({ ...w, batches: w.batches.filter(x => x !== b) }, t.key)?.text).find(Boolean) : undefined;
      const part = waitingOn?.trim() || carried;
      if (part && !isRecovery(b) && !completionCheck(b)) b.waitingOn = part; else delete b.waitingOn;
      if (outcome === "in_progress") b.inProgress = true; else delete b.inProgress; delete b.workSeen;
      delete b.movedOn;
      if (outcome === "completed" && w.inventory) for (const task of b.tasks.filter(t => t.kind === "inventory"))
        w.inventory.syncedRevision = Math.max(w.inventory.syncedRevision, Number(task.fingerprint));
      return w;
    });
    return w;
  }
  /** An agent's wait for a PR's checks is over: so is what its in-progress answers about that PR were waiting for (Batch.workSeen). */
  async waitEnded(x: { agentId: string; workspaceId: string; prKey: string }): Promise<void> {
    const theirs = (w: Workspace) => w.batches.filter(b => !b.workSeen && (b.recipientAgentId ?? w.mainAgentId) === x.agentId && b.tasks.some(t => t.target === x.prKey) && inProgressHolds(w, b, this.now()));
    const w = (await this.store.snapshot()).workspaces.find(w => w.id === x.workspaceId);
    if (w && theirs(w).length) await this.store.mutateWorkspace(w.id, w => { for (const b of theirs(w)) b.workSeen = true; });
  }
  /** How long stop waits on a pass or recovery in flight (worker-stop-never-waits-on-a-stuck-pass); tests shorten it. */
  stopWaitMs = STOP_WAIT_MS;
  /** Stops new passes and waits for the one in flight until the stop's deadline for the one in flight; a pass that outlives it can't write (Store.close). */
  async stop(within?: Deadline): Promise<void> { this.stopped = true; if (this.nudgeTimer) clearTimeout(this.nudgeTimer); this.nudgeTimer = null; this.nudgeWaiters.splice(0).forEach(w => w()); await settleWithin(Promise.allSettled([this.running, ...this.recoveryOperations]), within ?? this.stopWaitMs); }
}

/**
 * An acknowledged repair waits for a GitHub read newer than its acknowledgment (readSince, One cap). Until that read
 * lands, a read that only moves observedAt is a change: it is what lets the condition go out again.
 */
function awaitsRead(w: Workspace): boolean {
  return w.batches.some(b => b.state === "completed" && !b.unacknowledged && !!b.settledAt &&
    b.tasks.some(t => isRepair(t) && !!w.prs.find(p => p.key === t.target)?.snapshot && !readSince(w, t, b.settledAt)));
}
/** No PR read that says something new. What decides whether a moved read time counts is asked once, not per PR. */
function sameReads(w: Workspace, observations: ReadonlyMap<string, { snapshot: object | null; error: string | null }>, watched?: ReadonlyMap<string, number>): boolean {
  const ignoreReadTimes = !isHot(w) && !awaitsRead(w);
  return w.prs.every(p => { const seen = observations.get(p.key); return !seen || seen.error === p.error && sameSnapshot(seen.snapshot, p.snapshot, ignoreReadTimes, watched?.has(p.key)); });
}
/** The earliest scheduled task due after `now` (Infinity when none): the untouched-pass skip ends there. */
function nextDue(w: Workspace, now: number): number {
  let next = Infinity;
  for (const o of followUpObligations(w)) {
    const due = o.trigger && o.enable_follow_up ? taskSchedule(o, w, now).dueAt : null;
    const at = due ? Date.parse(due) : NaN;
    if (at > now && at < next) next = at;
  }
  return next;
}

export type DoneResult = { workspace: Workspace; blockers: string[]; unconfirmed: string[]; alreadyDone: boolean; next: string };
/** The declare_done reply in words: what's missing, who can move it, and whether calling again could help. */
/**
 * Settles every stuck (blocked or unconfirmed) repair batch that no longer asks for anything (stillApplies over `open`,
 * the tasks the PRs show now), with the reason and the blocker's own time kept for Activity. The same rule reconcile
 * applies to a queued batch ("Conditions resolved before delivery"), so a stuck one never outlives what it was about.
 */
function settleMoot(w: Workspace, open: readonly Task[], now: number): void {
  for (const b of w.batches) if (stuckRepair(b) && !stillApplies(w, b, open)) {
    // The same task with new content (a review's new threads or replies) changed; it isn't over, and the next message
    // carries what's new. "No longer needed" is only for what GitHub really stopped showing.
    const why = changedNotGone(b, open) ? "changed" : "gone";
    const at = new Date(now).toISOString();
    const reason = movedOnReason(w, b, why);
    // The agent's answer is its record: never rewritten as cancelled (invariant a-changed-review-updates-never-cancels).
    if (agentAnswered(b)) { b.movedOn = { at, why, reason }; b.settledAt ??= at; continue; }
    b.state = "cancelled"; b.result = reason; b.settledAt ??= at;
    if (why === "changed") b.movedOn = { at, why, reason };
  }
}

/**
 * An unconfirmed press on PRs that have all merged or closed is over (a-press-ends-with-its-prs): nothing is left to
 * check, so it leaves Needs you and holds neither Done nor the next press. What it became is what Check would say
 * (server/pr-actions.ts check): a merge or a switch whose PRs didn't all merge didn't happen. A PR this workspace no
 * longer lists, or never read, could still be open: that press waits.
 */
export function settleEndedPresses(w: Workspace): void {
  for (const a of w.prActions) {
    if (a.state !== "uncertain" || !a.prs.length) continue;
    const ends = a.prs.map(key => { const s = w.prs.find(p => p.key === key)?.snapshot; return s?.complete && s.state !== "OPEN" ? s.state : null; });
    if (ends.includes(null)) continue;
    const merged = ends.every(s => s === "MERGED"); const them = a.prs.length === 1 ? "the PR" : "its PRs";
    a.state = merged || a.kind === "request_reviewers" ? "submitted" : "failed";
    a.result = merged ? `Over: ${them} merged.` : `Over: ${them} closed.`;
    if (merged && a.kind === "merge") a.merge = "merged";
  }
}

/** What healBatches changed in one workspace, in counts only (logged, never titles or results). */
export type HealCounts = { restored: number; relabelled: number; duplicates: number; answered: number };
/**
 * Heals records an earlier release left (invariant a-changed-review-updates-never-cancels), idempotently:
 * - a sent batch cancelled "No longer needed" although a later batch carried the same task (it changed, it wasn't
 *   gone) is relabelled `changed`;
 * - an answered batch a Retry rewrote as cancelled gets its blocked outcome back, marked `retried`;
 * - an answered batch whose exact conditions went out again in a later sent batch is marked `duplicate`, so only the
 *   newest answer stands in Needs you and holds the queue.
 */
export function healBatches(w: Workspace): HealCounts {
  const counts: HealCounts = { restored: 0, relabelled: 0, duplicates: 0, answered: 0 };
  const conditions = (b: Batch) => b.tasks.map(conditionId).sort().join("|");
  const engineWords = (r: string) => !r || r.startsWith("Delivery wasn't confirmed") || r.startsWith("Follow-up couldn't confirm") || r.startsWith("No longer needed") || r === "Conditions resolved before delivery";
  w.batches.forEach((b, i) => {
    if (b.movedOn || isRecovery(b) || !b.sentAt) return;
    // Invariant 367: a Done check the agent answered blocked (before 2.8.0) is an answered check, not a stuck one.
    if (completionCheck(b) && agentAnswered(b)) { b.state = "completed"; b.doneCheckOutcome = "acknowledged"; counts.answered++; return; }
    const later = w.batches.slice(i + 1);
    if (b.state === "cancelled" && b.result === "No longer needed: GitHub no longer shows what it asked for." && later.some(x => x.tasks.some(t => b.tasks.some(y => y.key === t.key)))) {
      b.result = movedOnReason(w, b, "changed"); b.movedOn = { at: b.settledAt ?? b.sentAt, why: "changed", reason: b.result }; counts.relabelled++;
      return;
    }
    const retry = later.find(x => x.attempts === b.attempts + 1 && conditions(x) === conditions(b));
    if (b.state === "cancelled" && retry && !engineWords(b.result)) {
      b.state = "blocked"; b.movedOn = { at: retry.createdAt, why: "retried", reason: movedOnReason(w, b, "retried") }; counts.restored++;
      return;
    }
    if (b.state === "blocked" && agentAnswered(b) && later.some(x => !!x.sentAt && conditions(x) === conditions(b))) {
      b.movedOn = { at: later.find(x => !!x.sentAt && conditions(x) === conditions(b))!.sentAt!, why: "duplicate", reason: movedOnReason(w, b, "duplicate") }; counts.duplicates++;
    }
  });
  return counts;
}
/** Done answers every open Done check: a queued one is cancelled, a sent one counts as acknowledged. */
function settleDoneChecks(w: Workspace, now: number): void {
  for (const b of w.batches) {
    if (!completionCheck(b)) continue;
    if (b.state === "completed") b.doneCheckOutcome = "declared";
    if (!["pending", "sending", "sent", "blocked", "uncertain"].includes(b.state)) continue;
    const sent = b.state !== "pending";
    b.state = sent ? "completed" : "cancelled"; b.result = DONE_CHECK_DECLARED;
    if (sent) { b.settledAt = new Date(now).toISOString(); b.doneCheckOutcome = "declared"; }
  }
  if (w.doneCheckResult) w.doneCheckResult = null;
}
/** Records a stored declaration as Done; the Done check it answers is no longer needed. */
function acceptDeclaration(w: Workspace, gate: CompletionGate, now: number): void {
  delete w.milestones;
  w.completion = { summary: w.declaration!.summary, declaredAt: new Date(now).toISOString(), ...(gate.unconfirmed.length ? { unconfirmed: gate.unconfirmed } : {}) };
  w.declaration = null;
  settleDoneChecks(w, now);
}
export function doneGuidance(gate: CompletionGate, alreadyDone = false, stored = false): string {
  const note = gate.unconfirmed.length ? ` Follow-up couldn't confirm what production serves for ${gate.unconfirmed.join(", ")}, so Done carries "Deploy not confirmed by Follow-up" with your summary as the evidence.` : "";
  if (!gate.blockers.length) return alreadyDone ? `Already Done; nothing changed. Don't call declare_done again.${note}` : `Done accepted.${note} Nothing else to do; the developer archives the workspace.`;
  const yours = gate.blockers.filter(b => b.owner === "agent").map(b => b.text);
  const theirs = gate.blockers.filter(b => b.owner !== "agent").map(b => `${b.text} (${b.owner === "developer" ? "needs the developer" : "Follow-up rechecks on its own"})`);
  const parts = [yours.length ? `Yours to fix, then call declare_done again: ${yours.join("; ")}.` : "", theirs.length ? `Not yours to fix: ${theirs.join("; ")}.` : ""];
  if (stored) parts.push("Follow-up kept your declaration and records Done on its own once these clear. Don't call declare_done again; end the turn.");
  else if (!yours.length) parts.push("Don't call declare_done again until one of these changes; end the turn. If the developer needs to act, say so once.");
  return `Not Done yet. ${parts.filter(Boolean).join(" ")}`;
}

export function findWorkspace(state: State, id: string): Workspace {
  // The Assistant's asks answer through the same paths as a workspace's (invariant 1153).
  const w = holderOf(state, id);
  if (!w) throw new Error("Workspace tracking is initializing; try again shortly.");
  return w;
}
function relatedWorkspace(state: State, agentId: string, workspaceId?: string): Workspace | undefined {
  if (workspaceId) return state.workspaces.find(w => w.id === workspaceId);
  return state.workspaces.find(w => w.mainAgentId === agentId || w.batches.some(b => b.recipientAgentId === agentId));
}
function accessError(w: Workspace | undefined, agentId: string, access: "read" | "write", workspaceId?: string): Error {
  return new Error(`Cannot ${access} follow-up for workspace ${w?.id ?? workspaceId ?? "unknown"}: expected main agent ${w?.mainAgentId ?? "not recorded"}, received agent ${agentId}. Only the main agent or its assigned recovery agent has access. Recorded recovery recipients: ${w?.batches.filter(b => isRecovery(b)).map(b => b.recipientAgentId).filter(Boolean).join(", ") || "none"}.`);
}
function requireTracking(w: Workspace, agentId: string): void {
  if (!w.enable_tracking) throw new Error(`Tracking is inactive for workspace ${w.id}: expected main agent ${w.mainAgentId}, received agent ${agentId}. Saved ownership is intact; agent tools cannot enable tracking.`);
}
export function ownedWorkspace(state: State, agentId: string, workspaceId?: string): Workspace {
  const w = relatedWorkspace(state, agentId, workspaceId);
  if (!w || w.mainAgentId !== agentId) throw new Error(`Only the workspace's main agent can declare completion. Workspace ${w?.id ?? workspaceId ?? "unknown"}: expected main agent ${w?.mainAgentId ?? "not recorded"}, received agent ${agentId}.`);
  requireTracking(w, agentId);
  return w;
}
/**
 * The workspace an agent's tool acts on. A write in a workspace Follow-up reads as archived is refused with why and
 * what to call (askRefusal, invariant 111): it would record a task, question or PR no surface shows. The worker
 * reopens a workspace Paseo shows live before this runs (callerWorkspaceId); `reopens` is enroll_workspace's own path.
 */
export function agentWorkspace(state: State, agentId: string, access: "read" | "write" = "write", workspaceId?: string, scope: "owner" | "pr" = "owner", reopens = false): Workspace {
  const w = relatedWorkspace(state, agentId, workspaceId);
  const recovery = w?.batches.some(b => b.recipientAgentId === agentId && isRecovery(b) && (access === "read" || ["sending", "sent", "uncertain"].includes(b.state) || b.state === "blocked" && !b.settledAt));
  const contributor = scope === "pr" && w?.enable_tracking && !w.archived && w.contributorAgentIds?.includes(agentId);
  if (!w || (w.mainAgentId !== agentId && !recovery && !contributor)) throw accessError(w, agentId, access, workspaceId);
  if (access === "write") requireTracking(w, agentId);
  const refused = access === "write" && !reopens ? askRefusal(w) : null;
  if (refused) throw new Error(refused);
  return w;
}

/** A Q answer's queue item: one per answer (its messageId), so a Resend is the same item. */
export const answerItemId = (workspaceId: string, q: Pick<Question, "id" | "answer">) => `answer:${workspaceId}:${q.id}:${q.answer?.delivery.messageId ?? ""}`;
/** A batch's queue item: one per batch (a Retry makes a new batch, so a new item). */
/** A repair's hold that only the agent's runtime can clear, so a tick that sees the agent free retries it. */
/** The main agent's own waits: a repair held by one goes on the tick that sees the main agent free. */
const MAIN_WAITS = new Set<string>(Object.values(MAIN_WAIT));
export const heldAgentSide = (reason: string) => reason !== PASEO_UNREACHABLE && !reason.startsWith("waits for the last message") && !reason.startsWith("waits until GitHub answers");
export const repairItemId = (workspaceId: string, batchId: string) => `repair:${workspaceId}:${batchId}`;
