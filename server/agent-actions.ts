import { HELD, type MergeLabels } from "./held-acts";
import type { SeenThread } from "./pr-answers";
import { HELD_VERBS, isStep, stopReason, WHY_STOPPED, LOOSENS, PR_WRITES, stepAct, type PrSteps, type StepContext } from "./pr-steps-gate";
import type { Act } from "./their-word";
import { STILL_NEEDED_CHOICES, hideStillNeeded, stillNeededValues } from "../shared/still-needed";
import { clipText } from "../shared/clip-text";
import { SECRET_LIFETIMES, requestSecretsInput, secretLifetimeOf } from "../shared/secret-requests";
import { realPrError } from "../shared/pr-error";
import { featureOffError } from "../shared/agent-text.mjs";
import { filterKeeps, filterOf, type FilterTarget, type FilterView } from "../shared/filters";
import { turnAutoSendOn } from "../shared/settings";
import type { OutsideRunsStatus } from "./outside-runs";
import { outsideQuestions, runOpen, runWork } from "../shared/outside-run";
import { checksState } from "../shared/pr-status";
import { finishedPr } from "../shared/finished";
import { searchRows } from "../shared/search";
import { sendingOf } from "../shared/sending";
import { agentActor, type Actor } from "../shared/actor";
import { approvalReply, outsideCode } from "../shared/approvals";
import { conditionId, noProgressSends, personPart } from "../shared/send-decision";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ActionPlan } from "../shared/pr-actions";
import { mergeBlockers } from "../shared/pr-actions";
import { recoveryBatch } from "../shared/follow-up";
import { prLink, type PrLink } from "../shared/presentation";
import { flagHeadline } from "../shared/headline";
import { quietFinish, resolveUntil, sectionOf, type InboxRow, withoutQuietAsk } from "../shared/inbox";
import { needKey, needsYou } from "../shared/attention";
import { completionCheck, type Pr, type State, type Workspace } from "../shared/model";
import { askedFor, reviewerLoginSchema, noReviewers, reviewerLabel, withoutAuthor, type ReviewerEntry } from "../shared/reviewers";
import { findWorkspace } from "./engine";
import { checkMainClaim, lastMainChange, setMainAgent, type MainAgentInfo } from "./discovery";
import type { InboxAction } from "./inbox";
import { priorityInputSchema, type Priority } from "../shared/priorities";
import type { AboutView } from "../shared/about";
import { ROLE_INFO, roleSummary, type RoleConfig } from "../shared/agent-settings";
import { DISPLAY_TOOLS, RPC_TOOLS, imagePaths, type RpcTool } from "./agent-parity";
import { withoutNulls } from "./rpc-bridge";
import { readImageFiles } from "./image-store";
import { base64Bytes, imageLine, imagesPlanLine, wordsOrImages, type ImageLineKind } from "../shared/images";

/** The words field of each one-RPC tool that sends the developer's words, and what those words are. */
const IMAGE_WORDS: Record<string, [field: string, kind: ImageLineKind]> = { overseer_ask: ["text", "message"], ask_context: ["ask", "question"], question_action: ["text", "message"], reply_item: ["words", "message"] };
import { triageSettingsOf } from "../shared/issue-triage";
import { clip, confirmedResult, PLAN_CHANGES_MAX, touchedBefore } from "../shared/plan-change";
import { waitNote, type WaitStatus } from "../shared/wait";
import { reportInputSchema } from "./report-issue";
import type { RenameStatus } from "../shared/rename";
import { isLanguageChoice, LOCALES, SAME_AS_PASEO } from "../shared/i18n";
import { DEFAULT_FILES_VIEW, FILES_VIEWS, filesView } from "../shared/file-tree";
import { SIDEBAR_REQUEST_FRESH_MS, SIDEBAR_SETUP_PLACE, SIDEBAR_VIEW_CHOICES, type SidebarViewChoice } from "../shared/sidebar-setup";
import { DISPLAY_KEYS, displayPreferences, HOME_DETAIL_DEFAULT, CATCH_UP_RAIL_DEFAULT, DEFAULT_OPEN_WORKSPACE_ON, OPEN_WORKSPACE_ON, DEFAULT_HEADER_BUTTON_OPENS, HEADER_BUTTON_OPENS, followUpRowOn, rankerEnabled, trustBypassEnabled } from "../shared/display";
import { mergeViewChoices } from "../shared/view-choices";
import { QUESTION_MODES, QUESTION_MODE_RULES, DEFAULT_QUESTION_MODE, type QuestionMode } from "../shared/questions";
import { DEFAULT_SEARCH_SHORTCUT, NEW_SHORTCUTS, SEARCH_SHORTCUTS } from "../shared/search-key";
import { DEFAULT_SORT, MENU_SORTS } from "../shared/sort";
import { ACTIVE_WINDOWS, DEFAULT_HOME_VIEW, GROUPINGS, parseHomeView, SHOW_ITEMS } from "../shared/home-arrange";
import { buildHome, rowFlagHeadline } from "../shared/home";
import { SCALE } from "../shared/scale";
import { boundDone, newestFirst, pageInput } from "../shared/paged";
import { boundReply } from "./bounded-reply";
import { dispatchInputSchema } from "../shared/dispatch";
import type { StartArgs, StartWorkspace } from "./start-workspace";
import { hostsForDryRun, resolveDispatchHost } from "../shared/dispatch-host";
import type { FleetRecord, OutboxItem } from "../shared/assistant-host";
import type { DispatchInput, DispatchPlan } from "./dispatch";
import { prKeySchema, fullRefOf } from "../shared/forge";
import { rerunBlock } from "../shared/rerun-checks";
import type { RerunTarget } from "./pr-actions";
import { buildInbox, type PrInboxView } from "../shared/pr-inbox";
import { AGENTS_ASK, mayLabel } from "../shared/pr-workflow";
import { blockedByDesign } from "../shared/merge-queue";
import { sendWords } from "../shared/pr-menu";

type DispatchToolInput = Partial<Omit<DispatchInput, "images">> & { images?: string[]; dry_run?: boolean; planId?: string; confirm?: boolean; host?: string };
type DispatchPreview = DispatchPlan;

/**
 * Agent parity: every action the developer can click in Follow-up has a tool that runs the same server path.
 *
 * Each tool calls the method the button's RPC calls (PrActions, Engine, Inbox.act, controlWorkspace), so the
 * inbox, briefs and state change exactly as if the developer clicked. Tools that act on a list, and merge,
 * return a dry-run plan first; `confirm: true` with that plan's id runs it. Every agent write is recorded in
 * the inbox ledger as `by: "agent:<id>"`, which never counts as the developer writing to the agent.
 */
/**
 * The PRs an inbox row is flagged about, with the link the row opens (agent parity for
 * a-row-that-names-a-pr-opens-it-in-one-click): its PR flags, and the Needs-you items of the workspace it is main agent of.
 */
export function rowPrs(state: State, r: InboxRow, now: number): PrLink[] {
  const w = r.workspaceId ? state.workspaces.find(x => x.id === r.workspaceId) : undefined;
  if (!w) return [];
  const out = new Map<string, PrLink>();
  for (const reason of r.needs?.reasons ?? []) { const pr = reason.prKey ? w.prs.find(p => p.key === reason.prKey) : undefined; if (pr) out.set(pr.key, prLink(pr)); }
  if (w.mainAgentId === r.agentId) for (const item of needsYou(w, now)) if (item.pr) out.set(item.pr.key, item.pr);
  return [...out.values()];
}

export const AGENT_TOOLS = ["make_main_agent", "start_workspace", "list_prs", "add_reviewers", "merge", "enable_merge_when_ready", "disable_merge_when_ready", "send_repairs", "set_auto_send", "clear_hold", "retry_batch", "add_repair", "rerun_checks", "assistant_host", "settings_hosts", "use_host_settings", "track", "inbox_list", "read", "sign_off", "snooze", "snooze_workspace", "set_finish_flags", "set_priorities", "workspace_about", "agent_settings", "brief_settings", "set_brief_settings", "brief_plan", "set_brief_plan", "brief_chat_search", "brief_sources", "set_brief_sources", "compass", "compass_find", "set_compass", "read_compass", "compass_note", "why_suggested", "follow_settings", "set_follow_settings", "finish_status", "archive_finished", "archive_review", "archive_review_act", "set_report_destination", "project_settings", "set_project_tracking", "pr_workflow", "set_pr_workflow", "pr_inbox", "pr_detail", "pr_patch", "pr_batch", "pr_reply", "pr_resolve", "pr_viewed", "pr_review", "set_pr_sections", "triage_issues", "decide_issue", "pr_stats", "pr_stats_settings", "set_pr_stats", "reviewer_settings", "reviewer_suggestions", "save_reviewers", "set_agent_setting", "set_wait_for_jobs", "set_outside_runs", "turn_on_paseo_tools", "features", "set_feature", "onboarding_status", "onboarding_checks", "set_onboarding", "priorities", "rank_status", "rerank_priorities", "usage", "overseer_status", "overseer_start", "overseer_restart", "overseer_ask", "inbox_brief", "brief_action", "queue_list", "queue_action", "inbox_act", "answer_question", "reply_item", "dismiss_question", "dismiss_item", "run_recovery", "refresh", "set_workspace_spec", "set_task_trigger", "waive_task", "reopen_task", "still_needed", "keep_or_drop_task", "pr_controls", "browser_status", "send_to_paseo_status", "set_up_send_to_paseo", "recommended_plugins", "install_recommended", "alert_action", "trust_bypass_status", "release_notes", "link_items", "set_linked_items", "updates_status", "check_updates", "set_updates", "install_update", "display_settings", "set_display", "use_sidebar_view", "question_settings", "set_question_mode", "retry_move", "report_issue", "report_send", "request_secrets", "ai_rename", "pin_workspace", "catch_up_deck", "daily_brief", "daily_message", "regenerate_day", "sources_scan", "source_test", "context_requests", "ask_context", "question_action", "dispatch", "linear_queue", "sweep_queue", "dispatch_sources", "dispatch_records", "dispatch_undo", "dispatch_actions", "set_dispatch_actions", "dispatch_settings", "set_dispatch_settings", "workspace_cards", "card_action", "usage_stats", "activity", "agent_tree", "retry_job", "pr_send_to_agent", "mark_important", "telegram_status", "telegram_act", "telegram_send", "slack_status", "slack_act", "slack_send"] as const;
export type AgentTool = typeof AGENT_TOOLS[number];
/** Tools that only read. */
export const READ_ONLY_TOOLS: readonly AgentTool[] = ["list_prs", "inbox_list", "workspace_about", "agent_settings", "display_settings", "question_settings", ...RPC_TOOLS.filter(t => t.kind === "read").map(t => t.name as AgentTool)];
/** Tools that can't be undone from Follow-up. */
export const DESTRUCTIVE_TOOLS: readonly AgentTool[] = ["merge"];
/** Tools that plan first and run only with `confirm: true` and the plan's id. */
export const PLANNED_TOOLS: readonly AgentTool[] = ["make_main_agent", "add_reviewers", "rerun_checks", "merge", "enable_merge_when_ready", "disable_merge_when_ready", "read", "sign_off", "snooze", "snooze_workspace", "set_finish_flags", "set_priorities", "set_display", "use_sidebar_view", "set_question_mode", "ai_rename", "pin_workspace", "dispatch", "pr_send_to_agent", ...RPC_TOOLS.filter(t => t.kind === "planned").map(t => t.name as AgentTool), "mark_important"];
/** Tools with a dry run and confirm of their own (not AgentActions' plans): report_issue (server/report-issue/). */
export const SELF_PLANNED_TOOLS: readonly AgentTool[] = ["report_issue", "start_workspace"];
const RPC_TOOL = new Map<string, RpcTool>(RPC_TOOLS.map(t => [t.name, t]));
void DISPLAY_TOOLS;

/** The developer's control panel switches (Auto-send, Resume, Retry). The button and the agent tool share it. */
/** `timeZone`: where a snooze's "tonight"/"tomorrow" are (the developer's, from their client; the host's without one). */
export function controlWorkspace(state: State, input: { workspaceId: string; repairCheck?: { prKey: string; check: string }; enable_auto_sends?: boolean; clearHold?: boolean; retryBatchId?: string; retryTask?: string; taskAuto?: { key: string; auto: boolean }; mainAgentId?: string; snooze?: { until: string } | null; important?: boolean }, now = Date.now(), timeZone?: string | null, by = "developer"): Workspace {
  const w = findWorkspace(state, input.workspaceId);
  // Important (invariant 319) is the developer's mark, so it doesn't need Follow-up to be following the workspace: an
  // unfollowed workspace's agents still raise Needs-you rows. Only an archived one has nothing left to lead.
  if (input.important !== undefined) {
    if (w.archived) throw new Error("This workspace is archived, so it has no Needs you to lead.");
    if (input.important !== !!w.important) w.important = input.important ? { at: new Date(now).toISOString(), by } : null;
    if (Object.keys(input).every(k => k === "workspaceId" || k === "important")) return w;
  }
  if (!w.enable_tracking || w.archived) throw new Error("Activate this workspace before changing follow-up controls.");
  if (input.mainAgentId && input.mainAgentId !== w.mainAgentId) {
    if (!w.contributorAgentIds?.includes(input.mainAgentId)) throw new Error("That agent isn't one of this workspace's root agents. Refresh and pick another.");
    setMainAgent(w, input.mainAgentId, "developer", now);
  }
  if (input.enable_auto_sends !== undefined) { if (input.enable_auto_sends) turnAutoSendOn(w, now); else w.enable_auto_sends = false; }
  // Later on a workspace-only Needs-you row, and Bring back now (null).
  if (input.snooze === null) w.snooze = null;
  else if (input.snooze) {
    const until = resolveUntil(input.snooze.until, new Date(now), timeZone);
    if (!until || until.startsWith("pr:")) throw new Error("snooze: give until as next-event, 1h, tonight, tomorrow or an ISO time.");
    const items = needsYou(w, now);
    if (!items.length) throw new Error("Nothing needs you on this workspace, so there's nothing to put off.");
    w.snooze = { until, at: new Date(now).toISOString(), keys: items.map(needKey) };
  }
  if (input.clearHold) w.hold = null;
  if (input.repairCheck) {
    // Add to repairs (invariant 222): only an optional check that is failing now; a required one is repaired already.
    const pr = w.prs.find(p => p.key === input.repairCheck!.prKey);
    const check = input.repairCheck.check;
    if (!pr?.snapshot || pr.snapshot.state !== "OPEN") throw new Error("That PR isn't open any more. Refresh to see its state.");
    if (pr.snapshot.failedChecks.includes(check)) throw new Error(`${check} is a required check: its repair is already in the next message.`);
    if (!pr.snapshot.otherFailedChecks?.includes(check)) throw new Error(`${check} isn't failing on ${fullRefOf(pr.repo, pr.number)} now. Refresh to see its checks.`);
    if (!pr.repairChecks?.includes(check)) pr.repairChecks = [...(pr.repairChecks ?? []), check].slice(-50);
  }
  if (input.retryTask) {
    // Re-arm one capped condition for NO_PROGRESS_CAP more sends; the next refresh puts it in the next message. A
    // person task (the agent said only a person can move it) goes back to the agent the same way: the developer
    // disagrees, so the agent's human-only outcome no longer holds it.
    const h = w.heldTasks?.find(h => (h.held === "capped" || h.held === "person") && h.task.key === input.retryTask);
    // A part only a person could move (Batch.waitingOn): Send to agent hands it back, and the next message stops
    // telling the agent to leave it (a-person-part-is-a-person-item).
    const part = !h ? personPart(w, input.retryTask) : null;
    if (part) { const b = w.batches.find(b => b.id === part.batchId)!; delete b.waitingOn; }
    else if (!h) throw new Error("That task isn't waiting for a retry. Refresh to see its state.");
  }
  if (input.retryTask && w.heldTasks?.some(h => (h.held === "capped" || h.held === "person") && h.task.key === input.retryTask)) {
    const h = w.heldTasks.find(h => (h.held === "capped" || h.held === "person") && h.task.key === input.retryTask)!;
    const id = conditionId(h.task);
    if (h.held === "person") for (const b of w.batches) if (b.humanOnly && b.tasks.some(t => conditionId(t) === id)) delete b.humanOnly;
    w.taskRetries = { ...w.taskRetries, [id]: (w.taskRetries?.[id] ?? 0) + noProgressSends(w, h.task) };
    w.heldTasks = w.heldTasks!.filter(x => x !== h);
  }
  if (input.taskAuto) {
    const keys = new Set(w.manualTasks ?? []);
    if (input.taskAuto.auto) keys.delete(input.taskAuto.key); else keys.add(input.taskAuto.key);
    w.manualTasks = [...keys];
  }
  if (input.retryBatchId) {
    const b = w.batches.find(b => b.id === input.retryBatchId);
    const askAgain = b?.state === "completed" && completionCheck(b) && w.doneCheckResult?.batchId === b.id && !w.completion && !w.declaration;
    if (!b || !askAgain && (!["blocked", "uncertain"].includes(b.state) || b.movedOn)) throw new Error("This batch cannot be retried.");
    if (!askAgain && b.attempts >= 3) throw new Error("Three delivery attempts were made. Resolve this batch with the main agent.");
    if (askAgain) {
      if (w.hold) throw new Error(w.hold);
      if (w.batches.some(previous => previous.id !== b.id && !recoveryBatch(previous) && ["pending", "sending", "sent"].includes(previous.state)))
        throw new Error("A message is already queued or with the main agent.");
      b.movedOn = { at: new Date(now).toISOString(), why: "retried", reason: "Asked again." };
      w.doneCheckResult = null;
    } else {
      // The agent's answer stays its record (invariant a-changed-review-updates-never-cancels): a blocked batch is marked
      // sent again, never rewritten as cancelled. An unconfirmed one never reached an answer, so it is cancelled.
      if (b.state === "blocked" && b.sentAt) b.movedOn = { at: new Date(now).toISOString(), why: "retried", reason: "Sent again on Retry." };
      else b.state = "cancelled";
    }
    // The copy is a new message: it carries none of the old one's outcome marks.
    const { movedOn: _movedOn, inProgress: _inProgress, workSeen: _workSeen, ...copy } = b;
    const next = { ...copy, ...(recoveryBatch(b) ? { enable_manual_recovery: true } : {}), id: randomUUID(), messageId: randomUUID(), state: "pending" as const, attempts: askAgain ? 1 : b.attempts + 1, createdAt: new Date(now).toISOString(), sentAt: null, settledAt: null, result: "", activityAt: null, acknowledgmentError: null };
    if (askAgain) {
      delete next.unacknowledged;
      delete next.automatic;
      delete next.receipt;
      delete next.doneCheckOutcome;
    }
    w.batches.push(next);
  }
  const at = new Date(now).toISOString();
  if (input.clearHold || input.retryBatchId && !recoveryBatch(w.batches.find(b => b.id === input.retryBatchId)!)) { w.completion = null; w.declaration = null; w.updatedAt = at; }
  else w.updatedAt = at;
  return w;
}

/**
 * The control panel's switches with their sends: Ask again (a Retry on a settled Done check) sends the new check at once,
 * the same click as Ask to finish. The Retry button, the row menu and the retry_batch tool all come here.
 */
export async function controlAndSend(store: { mutate<T>(fn: (state: State) => T): Promise<T> }, engine: Pick<AgentActionDeps["engine"], "sendPending" | "settleTasks">,
  input: Parameters<typeof controlWorkspace>[1], now = Date.now(), timeZone?: string | null, by = "developer"): Promise<Workspace> {
  let askAgain: string | undefined;
  const w = await store.mutate(state => {
    const asked = input.retryBatchId ? findWorkspace(state, input.workspaceId).batches.find(b => b.id === input.retryBatchId) : undefined;
    const w = controlWorkspace(state, input, now, timeZone, by);
    // An added check joins the queued message in this write (invariant 222), never on a tick the governor may hold.
    if (input.repairCheck) engine.settleTasks?.(w);
    if (asked?.state === "completed" && completionCheck(asked)) askAgain = w.batches.at(-1)?.id;
    return w;
  });
  return askAgain ? engine.sendPending(w.id, askAgain) : w;
}

type Result = { state: "submitted" | "failed" | "uncertain"; result: string };
export type AgentActionDeps = {
  /**
   * dispatch-starts-on-the-chosen-host (invariant 505, server/fleet.ts): the hosts the app told this copy about, and the
   * queue for a dispatch on another host, which the app starts through that host's own copy. Absent: one host.
   */
  /** The Assistant's own dry run for a start on another host; null for any other agent. */
  assistantElsewhere?(caller: string, target: { hostId: string; label: string }, asked: string | undefined, input: NonNullable<OutboxItem["dispatch"]>): Promise<object | null>;
  fleet?: { /** Throws for a named `host` while the hosts can't be read. */ record(host?: string): FleetRecord | null; queueDispatch(host: { hostId: string; label: string }, input: NonNullable<OutboxItem["dispatch"]>, text: string): Promise<{ id: string }> };
  /** The resource governor holds auto-sends machine-wide: queued Sending rows say they go out when it eases. */
  autoSendsHeld?: () => boolean;
  /** The developer's IANA timezone, as their Follow-up client last reported it: snooze's "tonight"/"tomorrow" use it. */
  timeZone?: () => string | null;
  store: { snapshot(): Promise<State>; mutate<T>(fn: (state: State) => T): Promise<T> };
  prActions: {
    prepare(workspaceId: string, key: string, kind: "merge" | "enable_mwr" | "disable_mwr"): Promise<ActionPlan>;
    confirm(planId: string, scope: "target" | "downstack", by?: "agent"): Promise<Result>;
    requestReviewers(workspaceId: string, key: string, logins?: string[], defaults?: string[]): Promise<Result>;
    /** Rerun failed checks (invariant 476): the target from the stored snapshot, and the one run. */
    rerunTarget?(workspaceId: string, key: string): Promise<RerunTarget>;
    rerunChecks?(t: RerunTarget): Promise<Result>;
  };
  engine: { sendPending(workspaceId: string, batchId: string): Promise<Workspace>; activate(workspaceId: string): Promise<Workspace>; /** Re-derives the queued message inside a store write (Engine.settleTasks). */ settleTasks?(w: Workspace): void };
  inbox: {
    list(): Promise<{ enabled: boolean; rows: InboxRow[] }>;
    act(input: InboxAction): Promise<{ results: { agentId: string; ok: boolean; cameBack: boolean }[] }>;
    noteAction(by: string, agentId: string, action: string): Promise<void>;
  };
  reviewersFor?: (repo: string) => ReviewerEntry[];
  priorities?: { write(batch: Priority[], replace: boolean): Promise<Priority[]> };
  /** Summary: one sentence on what a workspace is for, written now if there is none yet (or refresh). */
  about?: { view(workspaceId: string, opts: { open?: boolean; wait?: boolean; refresh?: boolean }): Promise<AboutView> };
  /** Settings -> Agents, read-only: which agent each special role uses. No write tool. */
  agentSettings?: { all(): Promise<Record<string, RoleConfig>> };
  /** Settings -> Agents -> Let long commands run in the background, for agent_settings (set_wait_for_jobs is an RPC tool). */
  wait?: { status(): Promise<WaitStatus> };
  /** Settings -> Agents -> Show Progress runs, for agent_settings (set_outside_runs is an RPC tool). */
  outsideRuns?: { status(): Promise<OutsideRunsStatus> };
  /** Providers whose last session got none of Follow-up's tools, with why and the switches Turn on can flip (agent_settings.toolsOff). */
  toolsOff?: () => Promise<readonly { provider: string; label: string; turnOn?: readonly string[] }[]>;
  /** Each known repository's PR workflow (Settings -> Pull requests -> How they ship). */
  prWorkflows?: () => Promise<{ default: string; repos: { repo: string; effective: string; setting: string; reason: string; reviewFix: unknown; reviewComments?: unknown }[]; reviewFix: unknown; reviewComments?: unknown }>;
  /** Runs a developer RPC's own handler (the button's path), and checks an input against its contract. */
  rpc?: { call(method: string, input: unknown, actor?: Actor): Promise<unknown>; /** After the gate, for `PR_WRITES`. */ callStep?(method: string, input: unknown, actor?: Actor): Promise<unknown>; validate(method: string, input: unknown): Promise<unknown> };
  /**
   * Requests for actions that install or start code from outside Follow-up (shared/approvals.ts, invariant 310): the
   * confirm files one here and runs nothing. Without it those confirms are refused.
   */
  approvals?: { request(r: { tool: string; rpc: string; input: unknown; agentId: string; agentTitle: string | null; what: string; from: string }): { id: string; what: string; from: string } };
  /** The acting agent's title, for the "on the developer's behalf" record (shared/actor.ts). The caller is live, so reading it wakes nothing. */
  agentTitle?: (agentId: string) => Promise<string | null>;
  /**
   * Paseo's workspace pin (the one Paseo's sidebar and Follow-up's lists show, shared/home-arrange.ts): read it, and set
   * it with Paseo's own setWorkspacePinned. Null `read` when the host has no pins.
   */
  pins?: { read(workspaceId: string): Promise<{ title: string; pinnedAt: string | null } | null>; set(workspaceId: string, pinned: boolean): Promise<{ pinnedAt: string | null }> };
  /** One agent's list entry for a main-agent claim (metadata; never loads it). Null when it's gone. */
  agentInfo?: (agentId: string) => Promise<MainAgentInfo>;
  /** Settings -> Display (host-scoped preferences, trust bypass among them). */
  display?: { read(): Promise<{ revision: string; values: Record<string, unknown> }>; write(revision: string, values: Record<string, unknown>): Promise<unknown> };
  /** The host settings document `questions` (Settings -> Agents -> While a question waits for you), read and written like Display. */
  questions?: { read(): Promise<{ revision: string; values: Record<string, unknown> }>; write(revision: string, values: Record<string, unknown>): Promise<unknown> };
  /**
   * Display's filters (shared/filters.ts): the saved `home_view` and each workspace's Paseo facts (project, labels), so
   * inbox_list answers inside the filters and says how many wait outside them. Absent: no filter.
   */
  filters?: () => Promise<{ view: FilterView; facts: (workspaceId: string) => FilterTarget | null | undefined }>;
  /** Fresh or existing (onboarding.json): what an unset AI priority reads as (`rankerEnabled`). */
  installKind?: () => Promise<"fresh" | "existing" | null>;
  /** Report an issue (server/report-issue/): plans and files in Follow-up's repository with its own dry run and confirm. */
  report?: { run(caller: string, args: unknown): Promise<unknown> };
  /** request_secrets (server/secret-requests.ts): one Needs-you row per secret the caller asks for. */
  secrets?: { ask(caller: string, args: Record<string, any>): Promise<unknown> };
  /** the-assistant-acts-on-their-word (server/their-word-gate.ts): the Assistant's merges, posts, closes and archives run only on the developer's own words. */
  /** a-pr-step-needs-permission: the gate every agent's step on a pull request passes. Only a press runs without one (index.server.ts, cardActions). */
  prSteps?: PrSteps;
  /** An agent stopped a merge: its reason goes where the workspace lists what was done on its pull requests. */
  stoppedMerge?(keys: readonly string[], why: string): Promise<void>;
  theirWord?: { applies(caller: string): Promise<boolean>; run(caller: string, act: Act, work: (saw: (answer: unknown) => void) => Promise<unknown>): Promise<unknown>; workspace(id: string): Promise<{ title: string; url: string | null }>; mergeLabels(repo: string): Promise<MergeLabels | null> };
  /** start_workspace (server/start-workspace.ts): the developer asked an agent for a new workspace. */
  startWorkspace?: Pick<StartWorkspace, "start">;
  now?: () => number;
};

const login = reviewerLoginSchema;
const prKey = prKeySchema();
const id = z.string().trim().min(1).max(200);
const confirm = { planId: id.optional(), confirm: z.boolean().optional() };
const agentIds = z.array(id).min(1).max(SCALE.agents);
export const TOOL_INPUT = {
  list_prs: z.strictObject({ workspace: id.optional(), needs_reviewers: z.boolean().optional(), ready_to_merge: z.boolean().optional(), include_closed: z.boolean().optional(), ...pageInput }),
  add_reviewers: z.strictObject({ prs: z.array(prKey).min(1).max(SCALE.perWorkspace).optional(), reviewers: z.array(login).min(1).max(15).optional(), ...confirm }),
  merge: z.strictObject({ pr: prKey.optional(), scope: z.enum(["target", "downstack"]).optional(), ...confirm }),
  enable_merge_when_ready: z.strictObject({ pr: prKey.optional(), scope: z.enum(["target", "downstack"]).optional(), ...confirm }),
  disable_merge_when_ready: z.strictObject({ pr: prKey.optional(), scope: z.enum(["target", "downstack"]).optional(), reason: stopReason, ...confirm }),
  send_repairs: z.strictObject({ workspace: id, batchId: id.optional(), dry_run: z.boolean().optional() }),
  set_auto_send: z.strictObject({ workspace: id, value: z.boolean(), task: z.string().max(400).optional() }),
  clear_hold: z.strictObject({ workspace: id }),
  add_repair: z.strictObject({ workspace: id, prKey, check: z.string().trim().min(1).max(200) }),
  rerun_checks: z.strictObject({ prs: z.array(prKey).min(1).max(SCALE.perWorkspace).optional(), ...confirm }),
  retry_batch: z.strictObject({ workspace: id, batchId: id.optional(), task: z.string().max(400).optional() }).refine(a => !!a.batchId !== !!a.task, "retry_batch: give batchId or task, not both"),
  track: z.strictObject({ workspace: id }),
  inbox_list: z.strictObject({ flagged_only: z.boolean().optional(), ...pageInput }),
  workspace_about: z.strictObject({ workspaceId: id, refresh: z.boolean().optional() }),
  agent_settings: z.strictObject({}),
  read: z.strictObject({ agentIds: agentIds.optional(), ...confirm }),
  /** Alias of read for one release (2.7): agents that still call it keep working. */
  sign_off: z.strictObject({ agentIds: agentIds.optional(), ...confirm }),
  snooze: z.strictObject({ agentIds: agentIds.optional(), until: z.string().trim().min(1).max(200).optional(), ...confirm }),
  dispatch: dispatchInputSchema.partial().extend({ images: imagePaths, dry_run: z.boolean().optional(), host: z.string().trim().min(1).max(200).optional(), ...confirm }),
  start_workspace: z.strictObject({ task: z.string().trim().min(1).max(12_000).optional(), brief: z.string().max(3000).optional(), title: z.string().trim().min(1).max(200).optional(), project: z.string().trim().max(200).optional(), host: id.optional(), model: z.string().trim().min(1).max(180).optional(), thinking: z.string().trim().min(1).max(60).optional(), ...confirm }),
  // The Pull requests page's Send to an agent (invariant 371): Dispatch with the PR as the source and the page's words.
  // The dry run needs key; its confirm is confirm=true and planId alone, as its plan's next line says (and as dispatch's).
  pr_send_to_agent: dispatchInputSchema.omit({ source: true }).partial().extend({ key: prKeySchema("Use owner/repo#number keys from pr_inbox.").optional(), images: imagePaths, ...confirm })
    .refine(a => !!a.key || a.confirm === true, { path: ["key"], message: "give key (owner/repo#number from pr_inbox) for the dry run." }),
  pin_workspace: z.strictObject({ workspaceId: id, pinned: z.boolean(), ...confirm }),
  mark_important: z.strictObject({ workspace: id.optional(), important: z.boolean().optional(), ...confirm }),
  ai_rename: z.strictObject({ workspaceId: id.optional(), title: z.string().trim().min(1).max(300).optional(), undo: z.boolean().optional(), ...confirm }),
  snooze_workspace: z.strictObject({ workspace: id.optional(), until: z.string().trim().min(1).max(200).optional(), bring_back: z.boolean().optional(), ...confirm }),
  set_finish_flags: z.strictObject({ agentIds: agentIds.optional(), value: z.boolean().optional(), ...confirm }),
  set_priorities: z.strictObject({ priorities: z.array(priorityInputSchema).max(SCALE.workspaces).optional(), replace: z.boolean().optional(), ...confirm }),
  display_settings: z.strictObject({}),
  use_sidebar_view: z.strictObject({ view: z.enum(SIDEBAR_VIEW_CHOICES).optional(), ...confirm }),
  question_settings: z.strictObject({}),
  set_question_mode: z.strictObject({ mode: z.enum(QUESTION_MODES).optional(), secret_lifetime: z.enum(SECRET_LIFETIMES).optional(), still_needed_after: z.enum(STILL_NEEDED_CHOICES).optional(), still_needed_hide: z.enum(["2w", "show"]).optional(), own_ideas: z.enum(["ask"], { error: "only the developer turns on own_ideas=do, in Settings → Agents → Work you didn't ask for." }).optional(), ...confirm }),
  make_main_agent: z.strictObject({ agentId: id.optional(), reason: z.string().trim().min(1).max(200).optional(), requested: z.enum(["developer", "self"]).optional(), ...confirm }),
  set_display: z.strictObject({ values: z.record(z.string(), z.union([z.boolean(), z.string(), z.number(), z.record(z.string(), z.unknown())])).optional(), ...confirm }),
  // workspace_id is the shared module's subject (followUpReportConfig): it reads and strips it before its own schema.
  report_issue: reportInputSchema.extend({ workspace_id: id.optional() }),
  // Not planned: asking the developer is the action, like ask_question. The values never pass through it.
  request_secrets: requestSecretsInput.omit({ agentId: true }),
  ...Object.fromEntries(RPC_TOOLS.map(t => [t.name, t.input])),
} as unknown as Record<AgentTool, z.ZodType>;

/** One PR as an agent sees it: enough to decide "add reviewers on all" or "merge what's ready". */
export function prRow(w: Workspace, p: Pr) {
  const s = p.snapshot;
  // Unknown refuses no merge the page can run, but nothing here may call it ready (invariant 326).
  const blockers = [...mergeBlockers(p), ...(s?.stackReview === "UNKNOWN" ? ["An unknown review (its stack's bottom PR wasn't read or has changes requested)"] : [])];
  return {
    key: p.key, workspaceId: w.id, workspace: w.title, stack: p.stack, parent: p.parent, title: s?.title ?? null, url: s?.url ?? null,
    state: realPrError(p.error) ? "unknown" : s?.state ?? "unknown", draft: !!s?.draft, error: p.error,
    checks: !s ? "unknown" : ({ failed: "failed", running: "pending", "not-started": "not_started", cancelled: "cancelled", passed: "passed" } as const)[checksState(s)], failedChecks: s?.failedChecks ?? [],
    // Required checks cancelled with nothing newer (invariant 855): not failed; rerun_checks runs them again.
    ...(s?.cancelledChecks?.length ? { cancelledChecks: s.cancelledChecks } : {}),
    openThreads: s?.threads.length ?? 0, reviewDecision: s?.reviewDecision ?? null,
    reviewers: s?.reviewers ? { requested: s.reviewers.requested, teams: s.reviewers.teams, reviewed: s.reviewers.reviewed } : null,
    // Read-only: who Add reviewers would ask here and where that list comes from (Settings -> Pull requests -> Reviewers).
    configuredReviewers: (({ reviewers, source }) => ({ source, reviewers: reviewers.map(r => ({ login: r.login, name: reviewerLabel(r) })) }))(askedFor(p.repo, null)),
    needsReviewers: noReviewers(p) && !s!.draft, mergeable: blockers.length === 0, mergeBlockers: blockers,
    // How this PR ships: "github" (gh pr merge, GitHub auto-merge) or "graphite". Older snapshots were Graphite's.
    prWorkflow: s?.prWorkflow ?? "graphite",
  };
}

type Plan = { id: string; tool: AgentTool; caller: string; expiresAt: number; /** `began`: right before each thing that can't be taken back; it throws when a press was given up on. */ run: (began?: () => void) => Promise<unknown>; /** The dry run's own arguments, for a card. */ args?: Record<string, unknown>; /** On a card: the developer's press runs it. */ carded?: true };

const PLAN_TTL_MS = 5 * 60_000;
export class AgentActions {
  private plans = new Map<string, Plan>();
  private reviewersFor: (repo: string) => ReviewerEntry[];
  private now: () => number;
  constructor(private d: AgentActionDeps) { this.reviewersFor = d.reviewersFor ?? (repo => askedFor(repo, null).reviewers); this.now = d.now ?? Date.now; }

  /**
   * Runs one tool for a verified root agent. The caller's identity is checked by the RPC before this. Every reply goes
   * through `boundReply`: a stored workspace inside it comes as workspace_status's summary (invariant 63, TOOL_BUDGET).
   */
  async run(caller: string, tool: AgentTool, raw: unknown): Promise<unknown> {
    const args = structuredClone(raw) as Record<string, unknown> | undefined, out = await this.dispatch(caller, tool, raw), plan = this.plans.get((out as { planId?: string } | null)?.planId ?? "");
    if (plan) plan.args = args ?? {};
    return boundReply(out);
  }
  /** a-press-runs-any-plan: what a dry run would do, for the card that offers it. From then on only a press runs it. */
  toCard(caller: string, planId: string): { tool: AgentTool; args: Record<string, unknown> } | null {
    const plan = this.plans.get(planId);
    if (!plan || plan.caller !== caller || !plan.args || plan.expiresAt <= this.now()) return null;
    plan.carded = true;
    return { tool: plan.tool, args: plan.args };
  }
  /**
   * The same dry run, whole, and how to run exactly it: for a press (server/card-runner.ts), on an instance of its own.
   * Making a card, checking it and looking at it afterwards all come here, so nothing is ever done from here: only `run`
   * does it. What the arguments say about that isn't asked, and a tool that would act without a plan isn't called.
   */
  async dry(caller: string, tool: AgentTool, args: Record<string, unknown>, /** What the worker adds to the call itself, that no agent gives. */ carries: Record<string, unknown> = {}): Promise<{ reply: Record<string, any>; run: (began: () => void) => Promise<unknown> }> {
    const { confirm: _c, planId: _p, dry_run: _d, ...given } = structuredClone(args);
    if ("dry_run" in ((TOOL_INPUT[tool] as { shape?: object }).shape ?? {})) given.dry_run = true;
    else if (!PLANNED_TOOLS.includes(tool)) throw new Error(`${tool} acts at once, so it can't be on a card.`);
    const reply = await this.dispatch(caller, tool, given, carries) as Record<string, any>, plan = this.plans.get(reply?.planId ?? "");
    this.plans.delete(reply?.planId ?? "");
    return { reply, run: async began => { if (!plan) throw new Error("There is nothing to run."); 
      // One that doesn't say itself when it begins counts as begun from the start.
      if (!plan.run.length) began();
      return plan.run(began); } };
  }

  private async dispatch(caller: string, tool: AgentTool, raw: unknown, carries?: Record<string, unknown>): Promise<unknown> {
    const { input, back } = withoutNulls(RPC_TOOL.get(tool)?.rpc ?? "", raw ?? {}), parsed = TOOL_INPUT[tool].safeParse(input);
    if (!parsed.success) throw new Error(`${tool}: ${parsed.error.issues.map(i => `${i.path.join(".") || "arguments"} ${i.message}`).join("; ")}`);
    const args = back(parsed.data) as Record<string, any>;
    if (PLANNED_TOOLS.includes(tool) && args.confirm) return this.confirm(caller, tool, args.planId);
    const rpcTool = RPC_TOOL.get(tool);
    if (rpcTool) return this.runRpc(caller, rpcTool, args, carries);
    if (tool === "display_settings" || tool === "set_display") return this.displayTool(caller, tool, args);
    if (tool === "use_sidebar_view") return this.planSidebarView(caller, (args.view as SidebarViewChoice | undefined) ?? "follow-up");
    if (tool === "question_settings" || tool === "set_question_mode") return this.questionTool(caller, tool, args);
    if (tool === "make_main_agent") return this.planMakeMain(caller, args);
    if (tool === "start_workspace") return this.startWorkspace(caller, args as StartArgs & { planId?: string; confirm?: boolean });
    // Its own planned flow (dry run, planId, confirm with screenshot consent), so it isn't in PLANNED_TOOLS.
    if (tool === "request_secrets") { if (!this.d.secrets) throw new Error("request_secrets isn't available in this Follow-up."); return this.d.secrets.ask(caller, args); }
    if (tool === "report_issue") { if (!this.d.report) throw new Error("report_issue isn't available in this Follow-up."); return this.d.report.run(caller, args); }
    switch (tool) {
      case "list_prs": return this.listPrs(args);
      case "inbox_list": return this.inboxList(caller, args);
      case "workspace_about": return this.workspaceAbout(args as { workspaceId: string; refresh?: boolean });
      case "agent_settings": {
        if (!this.d.agentSettings) throw new Error("agent_settings isn't available in this Follow-up.");
        const roles = await this.d.agentSettings.all();
        const workflows = await this.d.prWorkflows?.().catch(() => null);
        const wait = await this.d.wait?.status().catch(() => null);
        const outside = await this.d.outsideRuns?.status().catch(() => null);
        // turn_on_paseo_tools reads its provider and turn_on targets from here (only switches still off in Paseo).
        const toolsOff = await this.d.toolsOff?.().catch(() => null);
        return { ...(toolsOff?.length ? { toolsOff } : {}), ...(outside?.seen || outside?.enabled === false ? { showProgressRuns: { on: outside.enabled, ...(outside.unknownFormat ? { stopped: "Progress's file format changed, so Follow-up stopped reading it." } : {}), change: "set_outside_runs, only when the developer asks." } } : {}), ...(wait ? { waitForBackgroundJobs: { ...wait, note: waitNote(wait), change: "set_wait_for_jobs, only when the developer asks." } } : {}), roles: Object.values(roles).map(r => ({ ...r, summary: roleSummary(r), does: ROLE_INFO[r.role].does })), change: "The developer changes these in Follow-up settings → Agents.",
          ...(workflows ? { prWorkflow: { default: workflows.default, reviewFix: workflows.reviewFix, reviewComments: workflows.reviewComments ?? "reply", repos: workflows.repos.map(r => ({ repo: r.repo, workflow: r.effective, setting: r.setting, why: r.reason, reviewFix: r.reviewFix ?? workflows.reviewFix, reviewComments: r.reviewComments ?? workflows.reviewComments ?? "reply" })), change: "The developer changes these in Follow-up settings → Pull requests → Shipping PRs." } } : {}) };
      }
      case "add_reviewers": return this.planReviewers(caller, args);
      case "rerun_checks": return this.planRerun(caller, args);
      case "merge": return this.planPr(caller, tool, "merge", args);
      case "enable_merge_when_ready": return this.planPr(caller, tool, "enable_mwr", args);
      case "disable_merge_when_ready": return this.planPr(caller, tool, "disable_mwr", args);
      case "read": case "sign_off": case "snooze": case "set_finish_flags": return this.planInbox(caller, tool, args);
      case "set_priorities": return this.planPriorities(caller, args as { priorities?: z.infer<typeof priorityInputSchema>[]; replace?: boolean });
      case "send_repairs": return this.sendRepairs(caller, args as { workspace: string; batchId?: string; dry_run?: boolean });
      case "set_auto_send": return this.control(caller, tool, args.task ? { workspaceId: args.workspace, taskAuto: { key: args.task, auto: args.value } } : { workspaceId: args.workspace, enable_auto_sends: args.value });
      case "clear_hold": return this.control(caller, tool, { workspaceId: args.workspace, clearHold: true });
      case "ai_rename": return this.planRename(caller, args as { workspaceId?: string; title?: string; undo?: boolean });
      case "pin_workspace": return this.planPin(caller, args as { workspaceId: string; pinned: boolean });
      case "mark_important": return this.planImportant(caller, args as { workspace?: string; important?: boolean }, carries ? "developer" : `agent:${caller}`);
      case "dispatch": return this.planDispatch(caller, args as DispatchToolInput);
      case "pr_send_to_agent": return this.planSendPr(caller, args as DispatchToolInput & { key: string });
      case "snooze_workspace": return this.planWorkspaceSnooze(caller, args as { workspace?: string; until?: string; bring_back?: boolean });
      case "add_repair": return this.control(caller, tool, { workspaceId: args.workspace, repairCheck: { prKey: args.prKey, check: args.check } });
      case "retry_batch": return this.control(caller, tool, args.task ? { workspaceId: args.workspace, retryTask: args.task } : { workspaceId: args.workspace, retryBatchId: args.batchId });
      case "track": {
        const w = await this.d.engine.activate(args.workspace);
        await this.note(caller, w.mainAgentId, tool);
        return { workspaceId: w.id, title: w.title, enable_tracking: w.enable_tracking, enable_auto_sends: w.enable_auto_sends };
      }
    }
  }

  private async note(caller: string, target: string | null | undefined, action: string) {
    if (target) await this.d.inbox.noteAction(`agent:${caller}`, target, action).catch(() => undefined);
  }
  private tracked(state: State): Workspace[] { return state.workspaces.filter(w => w.enable_tracking && !w.archived); }
  private findPr(state: State, key: string): { w: Workspace; p: Pr } {
    for (const w of this.tracked(state)) { const p = w.prs.find(p => p.key.toLowerCase() === key.toLowerCase()); if (p) return { w, p }; }
    throw new Error(`${key} isn't a PR in a tracked workspace. Use a key from list_prs.`);
  }
  private plan(caller: string, tool: AgentTool, run: (began?: () => void) => Promise<unknown>, ttl = PLAN_TTL_MS): string {
    for (const [key, p] of this.plans) if (p.expiresAt <= this.now()) this.plans.delete(key);
    const planId = randomUUID();
    this.plans.set(planId, { id: planId, tool, caller, expiresAt: this.now() + ttl, run });
    return planId;
  }
  private async confirm(caller: string, tool: AgentTool, planId: string | undefined) {
    if (!planId) throw new Error(`${tool}: confirm needs the planId from the dry run. Call ${tool} without confirm first.`);
    const plan = this.plans.get(planId);
    if (!plan || plan.expiresAt <= this.now()) throw new Error("This plan expired or was already used. Run the dry run again.");
    if (plan.tool !== tool || plan.caller !== caller) throw new Error("This plan belongs to a different tool or agent. Run the dry run again.");
    if (plan.carded) throw new Error("This plan is on a card: the developer's press there runs it. If they said yes in chat instead, run the dry run again and confirm that one.");
    this.plans.delete(planId);
    if (!RPC_TOOLS.find(t => t.name === tool)?.again) return plan.run();
    try { return await plan.run(); } catch (error) {
      this.plans.set(planId, { ...plan, expiresAt: this.now() + PLAN_TTL_MS });
      throw new Error(`${error instanceof Error ? error.message : String(error)} To try again, confirm the same planId (${planId}) within 5 minutes: it never goes twice.`);
    }
  }

  /** What a tool that merges, posts, closes or archives runs: for the Assistant only on the developer's word, read right now. A step on a pull request passes its gate for every caller. `call`: the tool's own arguments. */
  private async onTheirWord(caller: string, tool: AgentTool, args: unknown, work: (input?: unknown, saw?: (answer: unknown) => void) => Promise<unknown>, call: Record<string, unknown> = {}, /** A review thread as the dry run showed it. */ thread: SeenThread = {}): Promise<unknown> {
    const gate = this.d.theirWord, build = HELD[tool], steps = this.d.prSteps;
    if (steps && LOOSENS.includes(tool)) return steps.loosen(caller, { tool, args: call }, () => steps.more(tool, args), () => work());
    if (steps && isStep(tool)) {
      const built = await stepAct(tool, args, this.stepContext(agentActor(caller, null)));
      if ("stop" in built) return { ran: false, why: built.stop };
      if (!built.act) return work(built.input);
      if (!gate || !HELD_VERBS.has(built.act.verb) || !await gate.applies(caller)) return steps.run(caller, built.act, { tool, args: call, saw: thread }, saw => work(built.input, saw));
    }
    if (!gate || !build || !await gate.applies(caller)) return work();
    const actor = agentActor(caller, await this.d.agentTitle?.(caller).catch(() => null));
    const held = await build(args, { call: (method, i) => this.d.rpc!.call(method, i, actor), workspace: id => gate.workspace(id), mergeLabels: repo => gate.mergeLabels(repo) });
    if ("stop" in held) return { ran: false, why: held.stop };
    const { act, input } = held;
    if (act?.verb === "reply" && steps) return steps.held(caller, act, call, thread, saw => work(input, saw));
    return act ? gate.run(caller, act, saw => work(input, saw)) : work(input);
  }

  private stepContext(actor: Actor): StepContext {
    const gate = this.d.theirWord, steps = this.d.prSteps;
    return { call: (method, i) => this.d.rpc!.call(method, i, actor), workspace: id => gate!.workspace(id), mergeLabels: repo => gate ? gate.mergeLabels(repo) : Promise.resolve(null),
      saved: repo => steps?.saved(repo) ?? [], into: key => steps?.into(key) ?? Promise.resolve(null), back: key => steps?.back?.(key) ?? Promise.resolve(null) };
  }

  /** A tool that is one developer RPC: reads run it; writes run it and are noted; planned writes dry-run first. */
  private async runRpc(caller: string, t: RpcTool, args: Record<string, any>, carries?: Record<string, unknown>) {
    if (!this.d.rpc) throw new Error(`${t.name} isn't available in this Follow-up.`);
    const refusal = t.guard?.(args, caller);
    if (refusal) throw new Error(refusal);
    const { planId: _p, confirm: _c, ...given } = args;
    const drops = t.drops?.(given, await this.d.store.snapshot());
    if (drops) throw new Error(drops);
    // Image paths become the uploads the RPC takes, checked now (the whole call is refused on a bad file). Only for a
    // tool whose images are the shared path list: one with its own image shape (telegram_send) loads them itself.
    const paths = (t.input as unknown as { shape?: Record<string, unknown> }).shape?.images === imagePaths;
    const images = paths ? await readImageFiles(given.images).catch((error: unknown) => { throw new Error(`${t.name}: ${error instanceof Error ? error.message : String(error)}`); }) : undefined;
    if (images) given.images = images;
    // an-image-alone-is-enough: a tool's images with no words say so in the words the RPC takes.
    const field = images?.length ? IMAGE_WORDS[t.name] : undefined;
    if (field && (t.name !== "question_action" || given.action === "reply")) given[field[0]] = wordsOrImages(given[field[0]], images!.length, field[1]);
    const own = t.toRpc ? t.toRpc(given, caller) : given, input = carries ? { ...(own as Record<string, unknown>), ...carries } : own;
    // Every RPC an agent tool runs carries the acting agent, so its handler never records the developer.
    const actor = agentActor(caller, await this.d.agentTitle?.(caller).catch(() => null));
    const seen = (out: unknown) => t.seen ? t.seen(out) : out;
    if (t.kind === "read") { const out = seen(await this.d.rpc.call(t.rpc, input, actor)); return t.view ? t.view(out, given) : out; }
    if (t.kind === "write") { const out = await this.d.rpc.call(t.rpc, input, actor); await this.note(caller, caller, t.name); return out; }
    // Planned: the RPC's own contract checks the arguments now, so a bad call fails at the dry run.
    const checked = await this.d.rpc.validate(t.rpc, input).catch((error: unknown) => { throw new Error(`${t.name}: ${error instanceof Error ? error.message : String(error)}`); });
    // `before` is what the read tool for the same RPC shows, bounded the same way (its view, first page).
    const reader = t.before ? RPC_TOOLS.find(r => r.kind === "read" && r.rpc === t.before!.rpc && r.view) : undefined;
    // Read as the acting agent, the caller its confirm runs as, so a read that answers per caller shows the agent what
    // its confirm would meet (a refusal reads as no before).
    const readBefore = () => this.d.rpc!.call(t.before!.rpc, t.before!.input ? t.before!.input(given) : {}, actor).then(seen);
    // A card says what is so now, so it gets all of it.
    let read: unknown = null;
    const before = t.before ? await readBefore().then(out => { read = out; return reader?.view && !carries ? reader.view(out, {}) : out; }).catch(() => null) : undefined;
    // On its own: a question that can't be made takes no `before` away, and says so (archive-questions-name-what-is-lost).
    let asks: string | undefined;
    try { asks = t.asks?.(given, read); } catch { asks = "Follow-up couldn't work out what this change loses. Tell the developer that before they say yes."; }
    // Invariant 310: code from outside Follow-up (an install, an update, a plugin started) runs only on the developer's
    // Approve. The confirm files the request in Needs you and runs nothing; the dry run says so up front.
    const outside = outsideCode(t.rpc, checked);
    if (outside) {
      const planId = this.plan(caller, t.name as AgentTool, async () => {
        if (!this.d.approvals) throw new Error(`${t.name} installs or starts code, and this Follow-up can't ask the developer to approve it. Ask them to use the button.`);
        const a = this.d.approvals.request({ tool: t.name, rpc: t.rpc, input: checked, agentId: caller, agentTitle: actor.kind === "agent" ? actor.title : null, what: outside.what, from: outside.from });
        await this.note(caller, caller, t.name);
        return approvalReply(a, outside.why);
      });
      return { dryRun: true, planId, tool: t.name, change: checked, ...(before !== undefined ? { before: touchedBefore(before, given) } : {}),
        needsApproval: `${outside.what}: ${outside.why ?? "installs or starts outside code"} (${outside.from}). Your confirm only asks: the developer approves or declines it in Needs you, and nothing runs until they approve.`,
        next: `Only when the developer asked for this: call ${t.name} with confirm=true and planId=${planId} within 5 minutes to send them the request.` };
    }
    // Invariant 264: the confirm answers with what changed against the read just before it ran, never the whole config.
    const going = t.pin ? { ...(checked as Record<string, unknown>), ...t.pin(before) } : checked;
    const planId = this.plan(caller, t.name as AgentTool, began => this.onTheirWord(caller, t.name as AgentTool, going, async (now = going, saw) => {
      const was = t.before ? await readBefore().catch(() => null) : undefined;
      began?.();
      const run = PR_WRITES.has(t.rpc) ? this.d.rpc!.callStep ?? this.d.rpc!.call : this.d.rpc!.call;
      const out = await run(t.rpc, now, actor); saw?.(out);
      if (t.name === "pr_batch" && given.reason && (given.action === "auto_merge_off" || given.action === "dequeue")) await this.d.stoppedMerge?.(((out as { results?: { key: string; state: string }[] }).results ?? []).filter(r => r.state === "submitted").map(r => r.key), String(given.reason)).catch(() => undefined); await this.note(caller, caller, t.name);
      // A card reads what became of each item from the whole answer; only an agent's reply is a short one.
      return carries ? seen(out) : confirmedResult(t.name, was, seen(out));
    }, given, t.rpc === "follow.pr-thread" ? { newest: (before as SeenThread | null)?.newest, resolved: (before as SeenThread | null)?.resolved } : {}));
    // a-change-keeps-what-it-does-not-name: what will be different, by its old and new value, also where the call doesn't name it.
    const will = before ? t.changes?.(checked, before) : undefined;
    // The plan names the images by name and size, never their bytes.
    const masked = t.hidden?.some(k => (checked as Record<string, unknown>)?.[k] !== undefined)
      ? { ...(checked as Record<string, unknown>), ...Object.fromEntries(t.hidden.filter(k => (checked as Record<string, unknown>)[k] !== undefined).map(k => [k, "(hidden)"])) } : checked;
    const shown = images ? { ...(masked as Record<string, unknown>), images: images.map(i => ({ name: i.name, mimeType: i.mimeType, bytes: base64Bytes(i.data) })) } : masked;
    return { dryRun: true, planId, tool: t.name, change: shown, ...(will ? { changes: will.slice(0, PLAN_CHANGES_MAX).map(c => ({ at: c.at, before: clip(c.before), after: clip(c.after) })), ...(will.length > PLAN_CHANGES_MAX ? { more: will.length - PLAN_CHANGES_MAX } : {}) } : {}), ...(images ? { images: imagesPlanLine(images.map(i => ({ name: i.name, bytes: base64Bytes(i.data) }))) } : {}), ...(before !== undefined ? { before: carries ? before : touchedBefore(before, given) } : {}), ...(asks ? { question: asks } : {}),
      next: t.rpc === "follow.pr-thread" ? `Call ${t.name} with confirm=true and planId=${planId} within 5 minutes. It is sent if that is allowed, else kept for the developer's card.` : `Only when the developer asked for this: call ${t.name} with confirm=true and planId=${planId} within 5 minutes.` };
  }

  /**
   * make_main_agent: a root agent makes itself or another root agent of its workspace the main agent
   * (~/paseo-harness/main-agent-claim.md). The current main can hand its role on; anyone else follows checkMainClaim:
   * the developer's ask is refused only mid-turn, a self-claim needs the main archived, gone, long closed or idle.
   * The rules are checked again at confirm. The old main hears on its next turn through the hook, never by a message.
   */
  private async planMakeMain(caller: string, args: Record<string, any>) {
    if (!args.reason) throw new Error("make_main_agent: give reason, one line the developer sees (\"The developer asked me to take over the release\").");
    if (!args.requested) throw new Error("make_main_agent: give requested: developer (the developer asked for it) or self (your own claim).");
    if (!this.d.agentInfo) throw new Error("make_main_agent isn't available in this Follow-up.");
    const find = (state: State) => this.tracked(state).find(w => w.mainAgentId === caller || w.contributorAgentIds?.includes(caller));
    const w = find(await this.d.store.snapshot());
    if (!w) throw new Error("Only a root agent of a tracked workspace can change its main agent.");
    const target = args.agentId ?? caller; const from = w.mainAgentId;
    const requested = caller === from ? "developer" : args.requested as "developer" | "self";
    const check = async (current: Workspace) => checkMainClaim(current, target, requested, caller === from ? null : await this.d.agentInfo!(current.mainAgentId), this.now());
    const { blockers, rule } = await check(w);
    const reason = `${args.reason}${args.requested === "developer" && caller !== from ? " (the developer asked)" : ""}`;
    const planId = blockers.length ? null : this.plan(caller, "make_main_agent", async () => {
      const fresh = find(await this.d.store.snapshot());
      if (!fresh || fresh.id !== w.id || fresh.mainAgentId !== from) throw new Error("The main agent changed since the dry run. Run make_main_agent again.");
      const again = await check(fresh);
      if (again.blockers.length) throw new Error(again.blockers.join(" "));
      await this.d.store.mutate(state => { const current = findWorkspace(state, w.id); if (current.mainAgentId !== from) throw new Error("The main agent changed since the dry run."); setMainAgent(current, target, "claim", this.now(), { by: `agent:${caller}`, reason }); });
      await this.note(caller, from, "make_main_agent");
      return { workspaceId: w.id, mainAgentId: target, previous: from, reason, undo: "The developer can undo it from the workspace panel; the previous main can't take it back on its own for 2 hours." };
    }, 2 * 60_000);
    return { dryRun: true, planId, workspaceId: w.id, workspace: w.title, from, to: target, requested, rule, blockers, lastChange: lastMainChange(w) ?? null,
      next: planId ? `Call make_main_agent with confirm=true and planId=${planId} within 2 minutes. The developer sees "Main agent changed" with Undo.` : "Blocked. Ask the developer, who can use Make main agent in the workspace panel." };
  }

  /** Settings -> Display: the host-scoped preferences the Display screen writes, trust bypass among them. */
  private async displayTool(caller: string, tool: "display_settings" | "set_display", args: Record<string, any>) {
    if (!this.d.display) throw new Error(`${tool} isn't available in this Follow-up.`);
    const current = await this.d.display.read();
    if (tool === "display_settings") return { values: { home_sort: DEFAULT_SORT, sidebar_sort: current.values.home_sort ?? DEFAULT_SORT, home_view: DEFAULT_HOME_VIEW, home_active: "any", sidebar_active: "any", home_detail_fraction: HOME_DETAIL_DEFAULT, catch_up_rail_fraction: CATCH_UP_RAIL_DEFAULT, search_shortcut: DEFAULT_SEARCH_SHORTCUT, open_workspace_on: DEFAULT_OPEN_WORKSPACE_ON, header_button_opens: DEFAULT_HEADER_BUTTON_OPENS, view_choices: {}, enable_pr_beside: false, language: SAME_AS_PASEO, sidebar_rows: "one", ...current.values, prs_files_view: filesView(current.values), enable_ranker: rankerEnabled(current.values as { enable_ranker?: boolean }, await this.d.installKind?.() ?? null), enable_trust_bypass: trustBypassEnabled(current.values as { enable_trust_bypass?: boolean }, await this.d.installKind?.() ?? null), enable_follow_up_sidebar_row: followUpRowOn(current.values as { enable_follow_up_sidebar_row?: boolean; showSidebar?: boolean }), showSidebar: undefined }, languages: [SAME_AS_PASEO, ...Object.keys(LOCALES)], sorts: MENU_SORTS, active_windows: ACTIVE_WINDOWS, groupings: GROUPINGS, show_items: SHOW_ITEMS, open_workspace_on: OPEN_WORKSPACE_ON, header_button_opens: HEADER_BUTTON_OPENS, files_views: FILES_VIEWS, search_shortcuts: SEARCH_SHORTCUTS, new_shortcuts: NEW_SHORTCUTS, change: "set_display changes these, only when the developer asked. home_sort orders Home and sidebar_sort the sidebar view (priority, recent, oldest, name); home_sort alone sets both, so give sidebar_sort too (or only it) to set them apart. home_active filters Home and sidebar_active the sidebar view to workspaces active within a window (any, 1, 7 or 30 days; rows that need the developer, run, send, are snoozed or pinned always show); each is its own, and neither sets the other. home_view arranges both: grouping (status, project, none), title (title or branch), show (branch, project, pr, labels, time: true or false), projects, hosts and labels (Display's filters: only rows of these projects, on these hosts, carrying one of these labels, and every count, the badge and Catch up follow; empty lists clear them; hosts are labels as the app names them and narrow the app's lists over two hosts or more, while this host's own tools read only its own workspaces) and show_background. home_detail_fraction is the share of Home's width its right pane takes (0.2 to 0.8, default 0.42). catch_up_rail_fraction is the share of the Catch up screen its queue rail takes on a desktop (0.16 to 0.5, default 0.28). search_shortcut is the key that opens Home's search from anywhere: mod-shift-k (the default), mod-shift-h or none. new_shortcut is the key that opens New from anywhere: mod-shift-n, mod-shift-o or none; unset, it is ⌘⇧N in Paseo's desktop app and ⌘⇧O in a browser tab (Chrome keeps Ctrl/Cmd+Shift+N). open_workspace_on is what opening a workspace from Follow-up's sidebar list and Home's Open shows: view (its workspace view as a tab, the default) or chat (its main agent's chat). enable_pr_beside opens a pressed PR beside the view it was named in (false, the default: on the Pull requests page, or a workspace's PR in its sheet). prs_files_view is how the Pull requests pane lists a PR's changed files: list (the default), tree (folders that fold) or all (every diff in one scroll). view_choices holds the choices made on Follow-up's pages, each absent for its default: prs_repo (the Pull requests page's repository, owner/name; absent: all), prs_view (list or stats), stats_period (week, last-week, 30d, 90d), stats_sort (a PR stats column) and usage_period (window, today, week); it merges, and null forgets one. language is Follow-up's own UI language: app (Same as Paseo, the default) or one of languages; it changes only Follow-up's screens, never what agents read. notices_seen holds Home's one-time notices closed with Got it (notice key → when, e.g. { \"outside-runs:progress\": \"2026-11-28\" }); it merges." };
    let values = args.values as Record<string, unknown> | undefined;
    if (!values || !Object.keys(values).length) throw new Error("set_display: give values, e.g. { enable_trust_bypass: false } or { home_sort: \"recent\" }. display_settings lists them.");
    // showSidebar is the Follow-up row's 2.8 name: accepted for a release, saved under its 2.9 name.
    // 2.9.0's name for one row (one-sidebar-row): still taken for a release, as the 2.9.1 key (true one, false four).
    if (values.enable_one_sidebar_row !== undefined) { if (typeof values.enable_one_sidebar_row !== "boolean") throw new Error("set_display: enable_one_sidebar_row is true or false; sidebar_rows (one or four) replaces it."); if (values.sidebar_rows === undefined) values.sidebar_rows = values.enable_one_sidebar_row ? "one" : "four"; delete values.enable_one_sidebar_row; }
    if (values.showSidebar !== undefined) { if (values.enable_follow_up_sidebar_row === undefined) values.enable_follow_up_sidebar_row = values.showSidebar; delete values.showSidebar; }
    // a-change-keeps-what-it-does-not-name: what is saved now with the change in it, made again right before the save.
    const asked = values, onto = (now: Record<string, unknown>) => {
      const values = structuredClone(asked);
      // home_sort alone moves the sidebar along (what it did before the sidebar had its own), unless the sidebar was set apart.
      if (values.home_sort !== undefined && values.sidebar_sort === undefined && (now.sidebar_sort === undefined || now.sidebar_sort === (now.home_sort ?? DEFAULT_SORT))) values.sidebar_sort = values.home_sort;
      // home_view merges, so { home_view: { grouping: "project" } } keeps the developer's filters and Show choices.
      if (values.home_view && typeof values.home_view === "object") { const was = parseHomeView(now.home_view), patch = values.home_view as Partial<typeof was>; values.home_view = { ...was, ...patch, show: { ...was.show, ...patch.show } }; }
      // All isn't a value Display saves there (shared/file-tree.ts): it goes in and out of view_choices.
      if (values.prs_files_view === "all" || (filesView(now) === "all" && values.prs_files_view !== undefined)) {
        values.view_choices = { ...(values.view_choices as object | undefined), prs_files: values.prs_files_view === "all" ? "all" : null };
        if (values.prs_files_view === "all") delete values.prs_files_view;
      }
      // view_choices merges too (invariant 500): one choice set keeps the others, and null forgets one.
      if (values.view_choices !== undefined) { if (!values.view_choices || typeof values.view_choices !== "object") throw new Error("set_display: view_choices is an object, e.g. { view_choices: { stats_period: \"30d\" } }."); try { values.view_choices = mergeViewChoices(now.view_choices, values.view_choices as Record<string, unknown>); } catch (e) { throw new Error(`set_display: ${(e as Error).message}`); } }
      // notices_seen merges too: an agent's Got it on one notice keeps the others seen.
      if (values.notices_seen && typeof values.notices_seen === "object") values.notices_seen = { ...(now.notices_seen as object | undefined), ...values.notices_seen };
      // issue_triage merges too: a repository added keeps the queue, the labels and the buttons.
      if (values.issue_triage && typeof values.issue_triage === "object") values.issue_triage = { ...triageSettingsOf(now.issue_triage), ...values.issue_triage };
      return values;
    };
    values = onto(current.values);
    if (values.language !== undefined && !isLanguageChoice(values.language)) throw new Error(`set_display: language must be ${[SAME_AS_PASEO, ...Object.keys(LOCALES)].join(", ")} (Follow-up ships no other yet).`);
    if (values.sidebar_view_request !== undefined) throw new Error("set_display: sidebar_view_request is use_sidebar_view's; call that to make Follow-up the sidebar.");
    const unknown = Object.keys(values).filter(k => !DISPLAY_KEYS.includes(k));
    if (unknown.length) throw new Error(`set_display: unknown setting ${unknown.join(", ")}. display_settings lists them.`);
    const parsed = displayPreferences.schema.safeParse({ ...current.values, ...values });
    if (!parsed.success) throw new Error(`set_display: ${parsed.error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    const was = (k: string, set = current.values) => k === "enable_follow_up_sidebar_row" ? followUpRowOn(set) : set[k] ?? (k === "home_sort" ? DEFAULT_SORT : k === "sidebar_sort" ? set.home_sort ?? DEFAULT_SORT : k === "home_view" ? DEFAULT_HOME_VIEW : k === "home_active" || k === "sidebar_active" ? "any" : k === "home_detail_fraction" ? HOME_DETAIL_DEFAULT : k === "catch_up_rail_fraction" ? CATCH_UP_RAIL_DEFAULT : k === "search_shortcut" ? DEFAULT_SEARCH_SHORTCUT : k === "open_workspace_on" ? DEFAULT_OPEN_WORKSPACE_ON : k === "header_button_opens" ? DEFAULT_HEADER_BUTTON_OPENS : k === "prs_files_view" ? DEFAULT_FILES_VIEW : k === "view_choices" ? {} : k === "language" ? SAME_AS_PASEO : k === "sidebar_rows" ? "one" : k === "enable_pr_beside" ? false : undefined);
    const changes = Object.entries(values).filter(([k, v]) => JSON.stringify(was(k)) !== JSON.stringify(v)).map(([key, to]) => ({ key, from: was(key), to }));
    const planId = changes.length ? this.plan(caller, "set_display", async began => {
      const now = await this.d.display!.read(), values = onto(now.values);
      const { showSidebar: _old, ...kept } = now.values;
      began?.();
      await this.d.display!.write(now.revision, { ...(values.enable_follow_up_sidebar_row !== undefined ? kept : now.values), ...values });
      await this.note(caller, caller, "set_display");
      return { changed: Object.keys(values).filter(k => JSON.stringify(was(k, now.values)) !== JSON.stringify(values[k])), values: { ...now.values, ...values } };
    }) : null;
    return { dryRun: true, planId, changes, next: planId ? `Only when the developer asked for this: call set_display with confirm=true and planId=${planId}.` : "Nothing changes." };
  }

  /**
   * Setup's and Settings' "Use Follow-up's view" (invariant 801, one-click-sidebar-where-paseo-allows-it): Paseo keeps
   * the sidebar view choice per device, so the worker can't set it. The confirm writes Display `sidebar_view_request`
   * and every open client on Paseo 0.21+ switches Follow-up's view on once (`installSidebarViewChoice`). Older Paseo
   * can't be switched by a plugin: the reply names the place for the developer.
   */
  private async planSidebarView(caller: string, view: SidebarViewChoice) {
    if (!this.d.display) throw new Error("use_sidebar_view isn't available in this Follow-up.");
    const back = view === "default";
    const planId = this.plan(caller, "use_sidebar_view", async () => {
      const at = new Date().toISOString();
      const now = await this.d.display!.read();
      await this.d.display!.write(now.revision, { ...now.values, sidebar_view_request: { at, by: caller, view } });
      await this.note(caller, caller, "use_sidebar_view");
      return { requested: at, view, applies: `Open Paseo apps (0.21 and later) switch the sidebar to ${back ? "Paseo's default list" : "Follow-up's view"} within a few seconds, each once. A device opened more than ${SIDEBAR_REQUEST_FRESH_MS / 60_000} minutes from now doesn't.`,
        older: back ? "Older Paseo can't be switched by a plugin: tell the developer to pick Paseo's default in Paseo's Settings → Sidebar → View." : `Older Paseo can't be switched by a plugin: tell the developer to pick ${SIDEBAR_SETUP_PLACE}.` };
    }, 5 * 60_000);
    return { dryRun: true, planId, view: back ? "Paseo's default sidebar" : "Follow-up: Needs you",
      next: `Only when the developer asked for this: call use_sidebar_view with confirm=true and planId=${planId} within 5 minutes.${back ? " (planned with view=default)" : " They switch back with use_sidebar_view view=default, or in Paseo's Settings → Sidebar."}` };
  }

  /**
   * Settings -> Agents -> While a question waits for you (the host document `questions`, invariant 437): what every agent does
   * until the developer answers its question. Read and set like Display: a dry run, then confirm.
   */
  private async questionTool(caller: string, tool: "question_settings" | "set_question_mode", args: Record<string, any>) {
    if (!this.d.questions) throw new Error(`${tool} isn't available in this Follow-up.`);
    const current = await this.d.questions.read();
    const mode = (QUESTION_MODES as readonly string[]).includes(current.values.mode as string) ? current.values.mode as QuestionMode : DEFAULT_QUESTION_MODE;
    const modes = QUESTION_MODES.map(id => ({ id, label: QUESTION_MODE_RULES[id].label, hint: QUESTION_MODE_RULES[id].hint }));
    const lifetime = secretLifetimeOf(current.values.secret_lifetime);
    const now = Date.now(), saved = stillNeededValues(current.values, now), stillNeeded = saved.still_needed_after;
    const ownIdeas = current.values.own_ideas === "do" ? "do" : "ask";
    if (tool === "question_settings") return { mode, modes, secret_lifetime: lifetime, secret_lifetimes: [...SECRET_LIFETIMES], still_needed_after: stillNeeded, still_needed_choices: [...STILL_NEEDED_CHOICES], still_needed_hidden_until: saved.still_needed_hidden_until, own_ideas: ownIdeas, change: "set_question_mode changes them, only when the developer asked. The mode applies to every agent's open questions from the next turn; secret_lifetime to secrets written from now on; still_needed_after to Needs you's Still needed? row at once." };
    // It lets the Assistant start what nobody asked for, so an agent can turn it off, never on (TOOL_INPUT).
    if (!args.mode && !args.secret_lifetime && !args.still_needed_after && !args.still_needed_hide && !args.own_ideas) throw new Error(`set_question_mode: give mode (${QUESTION_MODES.join(", ")}), secret_lifetime (${SECRET_LIFETIMES.join(", ")}), still_needed_after (${STILL_NEEDED_CHOICES.join(", ")}) or still_needed_hide (2w, show). question_settings lists them.`);
    // A new period shows the row again; then still_needed_hide, as the row's x and its Undo (the-still-needed-row-can-be-hidden).
    const period = args.still_needed_after ? { still_needed_after: args.still_needed_after, still_needed_hidden_until: null } : saved;
    const row = args.still_needed_hide ? hideStillNeeded(period, args.still_needed_hide, now) : period;
    const changes = [
      ...(args.mode && args.mode !== mode ? [{ key: "mode", from: mode, to: args.mode }] : []),
      ...(args.secret_lifetime && args.secret_lifetime !== lifetime ? [{ key: "secret_lifetime", from: lifetime, to: args.secret_lifetime }] : []),
      ...(args.own_ideas && args.own_ideas !== ownIdeas ? [{ key: "own_ideas", from: ownIdeas, to: args.own_ideas }] : []),
      ...(["still_needed_after", "still_needed_hidden_until"] as const).flatMap(key => row[key] === saved[key] ? [] : [{ key, from: saved[key], to: row[key] }]),
    ];
    const planId = changes.length ? this.plan(caller, "set_question_mode", async () => {
      const now = await this.d.questions!.read();
      const next = Object.fromEntries(changes.map(c => [c.key, c.to]));
      // The developer may have hidden the row since the plan: a new period shows it all the same.
      if (args.still_needed_after) next.still_needed_hidden_until = row.still_needed_hidden_until;
      await this.d.questions!.write(now.revision, { ...now.values, ...next });
      await this.note(caller, caller, "set_question_mode");
      return { changed: changes.map(c => c.key), ...next };
    }) : null;
    return { dryRun: true, planId, changes, next: planId ? `Only when the developer asked for this: call set_question_mode with confirm=true and planId=${planId}.` : "Nothing changes." };
  }

  /** The cached Summary sentence and extracted links, or a fresh sentence when none is cached or refresh is set (waits for it). */
  private async workspaceAbout(args: { workspaceId: string; refresh?: boolean }) {
    if (!this.d.about) throw new Error("workspace_about isn't available in this Follow-up.");
    const state = await this.d.store.snapshot();
    const w = this.tracked(state).find(w => w.id === args.workspaceId || w.title === args.workspaceId);
    if (!w) throw new Error(`No tracked workspace matches ${args.workspaceId}.`);
    // refresh: the panel's Rewrite. Writes a new sentence (one small model call) even when one is cached.
    const view = await this.d.about.view(w.id, { open: true, wait: true, refresh: !!args.refresh });
    // Summaries off (off-means-fully-off): the same words as any tool a switch took away.
    if (view.status === "off") throw new Error(featureOffError("workspace_about"));
    const r = view.record;
    return { workspaceId: w.id, title: w.title, status: view.status, summary: r?.gist ?? null, gist: r?.gist ?? null, generatedAt: r?.generatedAt ?? null,
      links: (r?.links ?? view.links).map(l => ({ kind: l.kind, key: l.key, url: l.url, title: l.title, state: l.state, priority: l.priority, due: l.due, who: l.who })),
      failedSources: r?.failed ?? [], error: view.error };
  }

  private async listPrs(args: { workspace?: string; needs_reviewers?: boolean; ready_to_merge?: boolean; include_closed?: boolean; offset?: number; limit?: number }) {
    const state = await this.d.store.snapshot();
    const tracked = this.tracked(state);
    // Stable ids remain exact identities. Text queries share Home's layout-aware matcher.
    const exact = tracked.find(w => w.id === args.workspace);
    const workspaces = exact ? [exact] : searchRows(tracked, w => [{ field: "name", text: w.title }], args.workspace ?? "");
    if (args.workspace && !workspaces.length) throw new Error(`No tracked workspace matches ${args.workspace}.`);
    const rows = workspaces.flatMap(w => w.prs.map(p => ({ p, r: prRow(w, p) })))
      .filter(({ p }) => args.include_closed || !finishedPr(p))
      .filter(({ r }) => !args.needs_reviewers || r.needsReviewers)
      .filter(({ r }) => !args.ready_to_merge || r.mergeable);
    // Open PRs in full; merged and closed ones (include_closed) as the newest few and a count, paged by offset/limit.
    const bounded = boundDone(rows, ({ p }) => finishedPr(p), { newestFirst: newestFirst(rows, ({ p }) => Date.parse(p.snapshot?.mergedAt ?? p.snapshot?.observedAt ?? "") || 0), hint: "list_prs include_closed offset/limit pages these (newest first)", offset: args.offset, limit: args.limit });
    return { prs: bounded.items.map(({ r }) => r), ...(args.include_closed ? { closed: bounded.done } : {}), workspaces: workspaces.map(w => ({ id: w.id, title: w.title, mainAgentId: w.mainAgentId, enable_auto_sends: w.enable_auto_sends, hold: w.hold, pendingBatches: w.batches.filter(b => b.state === "pending" && !recoveryBatch(b)).map(b => ({ id: b.id, tasks: b.tasks.length })), retryableBatches: w.batches.filter(b => ["blocked", "uncertain"].includes(b.state)).map(b => ({ id: b.id, state: b.state, result: b.result })) })) };
  }

  /** Dry run: who would be asked on each PR, and what stops it. The same checks the Add reviewers button makes. */
  private async planReviewers(caller: string, args: { prs?: string[]; reviewers?: string[] }) {
    if (!args.prs?.length) throw new Error("add_reviewers: give prs (owner/repo#number keys from list_prs).");
    const state = await this.d.store.snapshot();
    const rows = args.prs.map(key => {
      try {
        const { w, p } = this.findPr(state, key);
        const s = p.snapshot;
        const chosen = args.reviewers ?? this.reviewersFor(p.repo).map(r => r.login);
        const reviewers = withoutAuthor(chosen.map(l => ({ login: l, name: null })), s?.reviewers?.author).map(r => r.login);
        const blockers: string[] = [];
        if (realPrError(p.error) || !s?.complete || !s.reviewers?.complete) blockers.push("Reviewer status is unavailable. Refresh first.");
        else if (s.state !== "OPEN" || s.draft) blockers.push("Not an open PR that is ready for review.");
        else if (!noReviewers(p)) blockers.push("Reviewers already assigned.");
        if (!chosen.length) blockers.push(`No reviewers set for ${p.repo}. Pass reviewers, or ask the developer to set them in Settings → Pull requests → Reviewers.`);
        else if (!reviewers.length) blockers.push("Only the PR author was given.");
        return { pr: p.key, workspaceId: w.id, title: s?.title ?? null, reviewers, source: args.reviewers ? "given" : "defaults", blockers };
      } catch (error) { return { pr: key, workspaceId: null, title: null, reviewers: [] as string[], source: args.reviewers ? "given" : "defaults", blockers: [error instanceof Error ? error.message : String(error)] }; }
    });
    const ready = rows.filter(r => !r.blockers.length);
    const planId = ready.length ? this.plan(caller, "add_reviewers", began => this.onTheirWord(caller, "add_reviewers", { rows: ready }, async () => {
      const results = [];
      for (const r of ready) {
        began?.();
        try {
          const result = await this.d.prActions.requestReviewers(r.workspaceId!, r.pr, ...(args.reviewers ? [r.reviewers] as const : [undefined, r.reviewers] as const));
          await this.note(caller, findWorkspace(await this.d.store.snapshot(), r.workspaceId!).mainAgentId, "add_reviewers");
          results.push({ pr: r.pr, key: r.pr, ...result });
        } catch (error) { results.push({ pr: r.pr, key: r.pr, state: "failed" as const, result: error instanceof Error ? error.message : String(error) }); }
      }
      return { results };
    }, args)) : null;
    return { dryRun: true, planId, rows, next: planId ? `Show the developer this plan if they haven't approved it; then call add_reviewers with confirm=true and planId=${planId}. Blocked rows are skipped.` : "Nothing to request." };
  }

  /**
   * Rerun failed checks (invariant 476): the dry run names each PR and what it would rerun, or why not (`rerunBlock`,
   * the rule every surface offers the button by); the confirm runs `PrActions.rerunChecks`, the path the buttons take.
   */
  private async planRerun(caller: string, args: { prs?: string[] }) {
    if (!args.prs?.length) throw new Error("rerun_checks: give prs (owner/repo#number keys from list_prs).");
    const { rerunTarget, rerunChecks } = this.d.prActions;
    if (!rerunTarget || !rerunChecks) throw new Error("Rerunning checks isn't available here.");
    const state = await this.d.store.snapshot();
    const rows = await Promise.all([...new Set(args.prs)].map(async key => {
      try {
        const { w, p } = this.findPr(state, key);
        const target = await rerunTarget.call(this.d.prActions, w.id, p.key);
        const block = rerunBlock(target);
        return { pr: p.key, workspaceId: w.id, title: p.snapshot?.title ?? null, head: target.head, failed: target.failedNames, target, blockers: block ? [block] : [] };
      } catch (error) { return { pr: key, workspaceId: null, title: null, head: null, failed: [] as string[], target: null, blockers: [error instanceof Error ? error.message : String(error)] }; }
    }));
    const ready = rows.filter(r => !r.blockers.length);
    const planId = ready.length ? this.plan(caller, "rerun_checks", async began => {
      const results = [];
      for (const r of ready) {
        began?.();
        const out = await rerunChecks.call(this.d.prActions, r.target!).catch((e: unknown) => ({ state: "failed" as const, result: e instanceof Error ? e.message : String(e) }));
        await this.note(caller, findWorkspace(await this.d.store.snapshot(), r.workspaceId!).mainAgentId, "rerun_checks");
        results.push({ pr: r.pr, ...out });
      }
      return { results };
    }) : null;
    return { dryRun: true, planId, rows: rows.map(({ target: _t, ...r }) => r), next: planId ? `Run only if the developer asked for it: call rerun_checks with confirm=true and planId=${planId}. Blocked rows are skipped.` : "Nothing to rerun." };
  }

  /** Merge and merge-when-ready: Follow-up's own action plan (plan, then confirm), with its blockers. */
  private async planPr(caller: string, tool: AgentTool, kind: "merge" | "enable_mwr" | "disable_mwr", args: { pr?: string; scope?: "target" | "downstack"; reason?: string }) {
    if (kind === "disable_mwr" && !args.reason) throw new Error(`${tool}: ${WHY_STOPPED}`);
    if (!args.pr) throw new Error(`${tool}: give pr (an owner/repo#number key from list_prs).`);
    const { w, p } = this.findPr(await this.d.store.snapshot(), args.pr);
    const plan = await this.d.prActions.prepare(w.id, p.key, kind);
    const scope = args.scope ?? (plan.prs.length > 1 ? "downstack" : "target");
    // A label queue's label is the merge (invariant 1234.3): an agent adds it only in a No review repository.
    if (kind !== "disable_mwr" && blockedByDesign(p.snapshot?.queue) && plan.prs.some(x => !mayLabel(w.prs.find(y => y.key === x.key) ?? { repo: x.repo }))) plan.blockers.push(`Can't: ${AGENTS_ASK}`);
    const blocked = plan.blockers.length > 0 || (kind === "merge" ? (scope === "target" ? plan.prs.slice(-1) : plan.prs) : plan.prs.slice(-1)).some(p => p.blockers.length > 0);
    const prs = (scope === "target" ? plan.prs.slice(-1) : plan.prs).map(x => x.key);
    const planId = blocked ? null : this.plan(caller, tool, () => this.onTheirWord(caller, tool, { prs, top: plan.target }, async () => {
      const result = await this.d.prActions.confirm(plan.id, scope, "agent");
      if (kind === "disable_mwr" && result.state === "submitted") await this.d.stoppedMerge?.(prs, args.reason!).catch(() => undefined);
      await this.note(caller, w.mainAgentId, tool);
      return { pr: plan.target, scope, ...result };
    }, args), Math.max(1_000, Date.parse(plan.expiresAt) - this.now()));
    return { dryRun: true, planId, kind, target: plan.target, scope, expiresAt: plan.expiresAt, blockers: plan.blockers, prs: plan.prs.map(p => ({ key: p.key, title: p.title, blockers: p.blockers })),
      next: planId ? `Run only if the developer asked for it: call ${tool} with confirm=true and planId=${planId} within a minute.` : "Blocked. Resolve the blockers first." };
  }

  private async sendRepairs(caller: string, args: { workspace: string; batchId?: string; dry_run?: boolean }) {
    const w = findWorkspace(await this.d.store.snapshot(), args.workspace);
    const batchId = args.batchId ?? w.batches.find(b => b.state === "pending" && !recoveryBatch(b))?.id;
    if (!batchId) throw new Error("No repairs are waiting to send in this workspace.");
    const send = async (began?: () => void) => {
      began?.();
      const after = await this.d.engine.sendPending(w.id, batchId);
      await this.note(caller, w.mainAgentId, "send_repairs");
      const b = after.batches.find(b => b.id === batchId);
      return { workspaceId: w.id, batch: b ? { id: b.id, state: b.state, tasks: b.tasks.length, result: b.result } : null };
    };
    if (!args.dry_run) return send();
    const batch = w.batches.find(b => b.id === batchId);
    if (batch?.state !== "pending") throw new Error("Those repairs aren't waiting to be sent any more.");
    return { dryRun: true, planId: this.plan(caller, "send_repairs", send), workspaceId: w.id, workspace: w.title, batchId, tasks: batch.tasks.map(t => ({ key: t.key, title: t.title, head: w.prs.find(p => p.key === t.target)?.snapshot?.head ?? null })), next: "Nothing was sent." };
  }

  private async control(caller: string, tool: AgentTool, input: Parameters<typeof controlWorkspace>[1]) {
    const w = await controlAndSend(this.d.store, this.d.engine, input, this.now(), this.d.timeZone?.());
    await this.note(caller, w.mainAgentId, tool);
    return { workspaceId: w.id, enable_auto_sends: w.enable_auto_sends, hold: w.hold, snooze: w.snooze ?? null, batches: w.batches.filter(b => !["completed", "cancelled"].includes(b.state)).map(b => ({ id: b.id, state: b.state })) };
  }

  /** Later and Bring back now on a workspace-only Needs-you row, planned like snooze. Same mutator as the row menu. */
  /**
   * Rename title with AI (server/rename.ts): the dry run asks for a suggestion (or takes `title`, or plans Undo) and shows the
   * name now and the name after; confirm runs the dialog's Rename with that exact name.
   */
  /**
   * Mark important / Not important, the row menu's item (invariant 319): the same mutator, recorded as `agent:<id>`, or as
   * the developer's when it was their press on a card. A
   * workspace already in the asked state plans nothing.
   */
  private async planImportant(caller: string, args: { workspace?: string; important?: boolean }, by: string) {
    if (!args.workspace || args.important === undefined) throw new Error("mark_important: give workspace (an id from list_prs) and important (true or false).");
    const { workspace, important } = args as { workspace: string; important: boolean };
    const state = await this.d.store.snapshot();
    const before = !!state.workspaces.find(w => w.id === workspace)?.important;
    // The dry run runs the mutator on a copy, so an unknown or archived workspace fails here.
    const preview = controlWorkspace(structuredClone(state), { workspaceId: workspace, important: important }, this.now(), null, by);
    const planId = before === important ? null : this.plan(caller, "mark_important", async () => {
      const w = await controlAndSend(this.d.store, this.d.engine, { workspaceId: workspace, important: important }, this.now(), null, by);
      await this.note(caller, w.mainAgentId, "mark_important");
      return { workspaceId: w.id, important: !!w.important };
    });
    return { dryRun: true, planId, workspaceId: preview.id, title: preview.title, important: { from: before, to: important },
      next: planId ? `Only when the developer asked for this: call mark_important with confirm=true and planId=${planId}.` : "Nothing changes." };
  }

  /** Pin to top / Unpin, the row menu's item: Paseo's own pin, so it shows in Paseo's sidebar and in Follow-up's lists. */
  private async planPin(caller: string, args: { workspaceId: string; pinned: boolean }) {
    if (!this.d.pins) throw new Error("pin_workspace isn't available in this Follow-up.");
    const now = await this.d.pins.read(args.workspaceId);
    if (!now) throw new Error("pin_workspace: Paseo doesn't list that workspace, or this Paseo has no pins (0.17 and later have them).");
    const from = !!now.pinnedAt;
    const planId = from === args.pinned ? null : this.plan(caller, "pin_workspace", async () => {
      const out = await this.d.pins!.set(args.workspaceId, args.pinned);
      await this.note(caller, caller, "pin_workspace");
      return { workspaceId: args.workspaceId, pinnedAt: out.pinnedAt };
    });
    return { dryRun: true, planId, workspaceId: args.workspaceId, workspace: now.title, pinned: { from, to: args.pinned },
      next: planId ? `Only when the developer asked for this: call pin_workspace with confirm=true and planId=${planId} within 5 minutes.` : "Nothing changes." };
  }

  private async planRename(caller: string, args: { workspaceId?: string; title?: string; undo?: boolean }) {
    if (!this.d.rpc) throw new Error("ai_rename isn't available in this Follow-up.");
    if (!args.workspaceId) throw new Error("ai_rename: give workspaceId (a Paseo workspace id, or one from list_prs).");
    const workspaceId = args.workspaceId;
    const actor = agentActor(caller, await this.d.agentTitle?.(caller).catch(() => null));
    const status = await this.d.rpc.call("follow.rename-status", { workspaceId, suggest: !args.title && !args.undo }) as RenameStatus;
    if (args.undo && !status.last) throw new Error("Nothing to undo: no rename of this workspace in the last 24 hours.");
    const to = args.undo ? status.last!.from : args.title ?? status.suggestion!;
    const input = args.undo ? { workspaceId, undo: true } : { workspaceId, title: to };
    const planId = this.plan(caller, "ai_rename", async () => { const out = await this.d.rpc!.call("follow.rename-workspace", input, actor); await this.note(caller, caller, "ai_rename"); return out; });
    return { dryRun: true, planId, workspaceId, from: status.current, to, ...(status.last && !args.undo ? { undoable: status.last } : {}),
      next: `Only when the developer asked for this: call ai_rename with confirm=true and planId=${planId} within 5 minutes. It can be undone for 24 h with undo=true.` };
  }

  /**
   * New's dispatch (server/dispatch.ts): the dry run is the dialog's preview (project and why, base, branch, agent, the
   * exact instructions); confirm starts exactly that, refused if the instructions changed since
   * (dispatch-needs-a-click-or-a-confirmed-plan). The plan freezes the resolved project, so a rule changed in between
   * can't move the work.
   */
  /**
   * The Pull requests page's Send to an agent (invariant 371, `prs-row-menu`): the PR's link as Dispatch's source and
   * the page's words as its note (sendWords: "Fix review comments" on the developer's own with comments to fix, "Work
   * on this PR" with none, "Review this PR" on someone else's),
   * unless the agent gives its own. The dry run and confirm are dispatch's, so it starts only on confirm: true.
   */
  private async planSendPr(caller: string, args: DispatchToolInput & { key: string }) {
    if (!this.d.rpc) throw new Error("pr_send_to_agent isn't available in this Follow-up.");
    const actor = agentActor(caller, await this.d.agentTitle?.(caller).catch(() => null));
    const v = await this.d.rpc.call("follow.pr-inbox", { wait: true }, actor) as PrInboxView;
    const inbox = buildInbox({ prs: v.prs, logins: v.logins, now: this.now() });
    const row = [...inbox.rows.values()].find(r => r.key.toLowerCase() === args.key.toLowerCase());
    if (!row) throw new Error(`pr_send_to_agent: ${args.key} isn't on the Pull requests page. Use a key from pr_inbox.`);
    const { key: _key, ...rest } = args;
    const out = await this.planDispatch(caller, { ...rest, source: row.pr.url, note: args.note ?? sendWords(row) }, "pr_send_to_agent");
    return { ...out, pr: { key: row.key, title: row.pr.title, url: row.pr.url } };
  }

  private async planDispatch(caller: string, args: DispatchToolInput, tool: "dispatch" | "pr_send_to_agent" = "dispatch") {
    if (!this.d.rpc) throw new Error("dispatch isn't available in this Follow-up.");
    if (!args.source?.trim() && args.images?.length) args = { ...args, source: imageLine("task", args.images.length) };
    if (!args.source?.trim()) throw new Error("dispatch: give source (a Linear key or link, a GitHub issue or PR link, another link, or the developer's words for the work).");
    const actor = agentActor(caller, await this.d.agentTitle?.(caller).catch(() => null));
    const { dry_run: _dry, planId: _p, confirm: _c, images: paths, host, ...input } = args;
    // dispatch-starts-on-the-chosen-host (invariant 505): `host` names where it starts; another host's is queued for it.
    const fleet = this.d.fleet?.record(host) ?? null;
    const where = resolveDispatchHost(host, fleet, tool);
    if (where.kind === "refused") throw new Error(where.message);
    const hosts = hostsForDryRun(fleet);
    if (where.kind === "other") return this.planRemoteDispatch(caller, tool, where, { ...input, source: args.source }, paths, hosts);
    // The images go with the new agent's first message; checked now, named with their sizes in the plan.
    const images = await readImageFiles(paths).catch((error: unknown) => { throw new Error(`dispatch: ${error instanceof Error ? error.message : String(error)}`); });
    const plan = await this.d.rpc.call("follow.dispatch-preview", input, actor) as DispatchPreview;
    const frozen = { ...input, ...(plan.where.projectId ? { projectId: plan.where.projectId } : {}), ...(images ? { images } : {}), expectHash: plan.hash };
    const planId = plan.blockers.length ? null : this.plan(caller, tool, async () => { const out = await this.d.rpc!.call("follow.dispatch", frozen, actor); await this.note(caller, caller, tool); return out; }, 10 * 60_000);
    return {
      dryRun: true, planId, blockers: plan.blockers, ...(hosts ? { host: hosts.default, hosts: hosts.hosts } : {}),
      source: { kind: plan.source.kind, key: plan.source.key, title: plan.source.title, read: plan.source.read, state: plan.source.state },
      action: plan.action, actions: plan.actions.map(a => a.id), project: plan.where.projectName, projectId: plan.where.projectId, why: plan.where.reason,
      ...(plan.where.how === "ambiguous" ? { candidates: plan.where.candidates } : {}),
      workspace: plan.workspace, base: plan.base, branch: plan.branch, title: plan.title, agent: plan.agent, instructions: plan.instructions,
      ...(images ? { images: imagesPlanLine(images.map(i => ({ name: i.name, bytes: base64Bytes(i.data) }))) } : {}),
      ...(plan.existing ? { existing: plan.existing, note: `${plan.existing.title} already has this. Open it instead unless the developer wants a second workspace.` } : {}),
      ...(plan.said ? { said: plan.said } : {}),
      next: planId ? `Only when the developer asked for this: call ${tool} with confirm=true and planId=${planId} within 10 minutes. It starts in the background; dispatch_records shows how it went, and dispatch_undo can undo it for ${plan.assistant ? "an hour" : "10 minutes"}.` : "Blocked: resolve the blockers (a projectId, an actionId) and run the dry run again.",
    };
  }

  /**
   * A dispatch on another host (invariant 505). This worker can't reach that host (only the app sees every host), so
   * the dry run says what goes and that the host's own Dispatch resolves the rest; the confirm queues it, and the app
   * starts it through that host's copy the next time it is open with both hosts online.
   */
  private async planRemoteDispatch(caller: string, tool: "dispatch" | "pr_send_to_agent", target: { hostId: string; label: string }, input: Omit<DispatchToolInput, "images" | "dry_run" | "planId" | "confirm" | "host"> & { source: string }, paths: string[] | undefined, hosts: ReturnType<typeof hostsForDryRun>) {
    if (paths?.length) throw new Error(`${tool}: pasted images stay on this host. Start it on ${target.label} without images, or from ${target.label}'s own agents. Nothing started.`);
    if (!this.d.fleet) throw new Error(`${tool}: this Follow-up can't queue for another host.`);
    const { asked, ...queued } = dispatchInputSchema.omit({ images: true }).parse(input);
    // The Assistant's starts stand on the developer's press or words, on any host.
    const own = await this.d.assistantElsewhere?.(caller, target, asked, queued);
    if (own) return own;
    const text = clipText((queued.title ?? queued.source).replace(/\s+/g, " ").trim(), 200);
    const planId = this.plan(caller, tool, async () => {
      const item = await this.d.fleet!.queueDispatch(target, queued, text);
      await this.note(caller, caller, tool);
      return { queued: true, id: item.id, host: target.label, note: `Queued for ${target.label}. It starts there the next time the app is open with both hosts online (dispatch_records on ${target.label} shows it then); a queued item older than a day is dropped.` };
    }, 10 * 60_000);
    return {
      dryRun: true, planId, blockers: [], host: target.label, ...(hosts ? { hosts: hosts.hosts } : {}),
      source: queued.source, action: queued.actionId ?? null, project: queued.projectId ?? null,
      note: `Starts on ${target.label}, not this host, so this host can't preview it: ${target.label}'s own Dispatch picks the project (projectId may be a project name), base, branch and agent from its own settings.`,
      next: `Only when the developer asked for this: call ${tool} with confirm=true and planId=${planId} within 10 minutes. It is queued for ${target.label}.`,
    };
  }

  /**
   * any-agent-starts-a-workspace: runs at once when the developer's recent message asks for it, else a dry run.
   * `confirm` without a plan id is the plain call: an agent used to the two-step tools loses no turn over it.
   */
  private async startWorkspace(caller: string, args: StartArgs & { planId?: string; confirm?: boolean }) {
    if (!this.d.startWorkspace) throw new Error("start_workspace isn't available in this Follow-up.");
    if (args.confirm && args.planId) return this.confirm(caller, "start_workspace", args.planId);
    const { planId: _p, confirm: _c, ...input } = args;
    const { plan, done } = await this.d.startWorkspace.start(caller, input);
    if (done) { await this.note(caller, caller, "start_workspace"); return done; }
    const planId = plan.blockers.length ? null : this.plan(caller, "start_workspace", async () => { const out = await plan.run(); await this.note(caller, caller, "start_workspace"); return out; }, 10 * 60_000);
    return { dryRun: true, planId, blockers: plan.blockers, ...plan.view,
      next: planId ? `Nothing started: the developer's last messages here don't clearly ask for a new workspace. If they did, call start_workspace with confirm=true and planId=${planId} within 10 minutes; if not, ask them first.` : "Blocked: resolve the blockers and call it again." };
  }

  private async planWorkspaceSnooze(caller: string, args: { workspace?: string; until?: string; bring_back?: boolean }) {
    if (!args.workspace) throw new Error("snooze_workspace: give workspace (an id from list_prs).");
    if (!args.bring_back && !args.until) throw new Error("snooze_workspace: give until (next-event, 1h, tonight, tomorrow or an ISO time), or bring_back=true.");
    const snooze = args.bring_back ? null : { until: args.until! };
    // The dry run runs the mutator on a copy, so a bad until or a workspace with nothing to put off fails here.
    const preview = controlWorkspace(structuredClone(await this.d.store.snapshot()), { workspaceId: args.workspace, snooze }, this.now(), this.d.timeZone?.());
    const planId = this.plan(caller, "snooze_workspace", () => this.control(caller, "snooze_workspace", { workspaceId: args.workspace!, snooze }));
    return { dryRun: true, planId, workspaceId: preview.id, snooze: preview.snooze ?? null, next: `Only on the developer's request: call snooze_workspace with confirm=true and planId=${planId}.` };
  }

  private async inboxList(caller: string, args: { flagged_only?: boolean; offset?: number; limit?: number }) {
    const { enabled, rows: stored } = await this.d.inbox.list();
    // An old ask in the Still needed? row has left its row on Home, so it has here too (old-asks-join-still-needed).
    const rows = stored.map(withoutQuietAsk);
    const now = this.now();
    const state = await this.d.store.snapshot();
    const tracked = new Map(state.workspaces.map(w => [w.id, w]));
    const held = !!this.d.autoSendsHeld?.();
    // Flagged, snoozed, running and signed-off-today rows (and your own) in full; quiet ones as the newest few and a count.
    // A helper's or delegated child's quiet finish is no ask on Home either (quietFinish, invariant 249): not flagged here.
    const quiet = (r: (typeof rows)[number]) => quietFinish(r, r.workspaceId ? tracked.get(r.workspaceId)?.mainAgentId : null);
    // agents-read-homes-own-list (281.2): Home itself says where each flag is. News is an update, a closed agent's old ask is in Older,
    // and a flag Home shows nowhere is a quiet row: none of them is something the developer has to move.
    const home = new Map(buildHome({ rows, tracked: state.workspaces.filter(w => w.enable_tracking), paseo: [], now, autoSendsHeld: held }).groups.flatMap(g => g.items.flatMap(s => s.key.startsWith("agent:") ? [[s.key.slice(6), g.id] as const] : [])));
    const flagged = (r: (typeof rows)[number]) => home.get(r.agentId) === "needs";
    const gone = (r: (typeof rows)[number]) => sectionOf(r, now) === "needs" && !home.has(r.agentId);
    const listed = rows.filter(r => !args.flagged_only || flagged(r));
    const count = (group: "updates" | "older") => rows.filter(r => r.agentId !== caller && home.get(r.agentId) === group).length;
    // Display's filters: rows outside them are marked, and the flagged ones counted, so "what needs me?" answers inside them.
    const filters = await this.d.filters?.().catch(() => null) ?? null;
    const outside = (r: (typeof rows)[number]) => !!filters && !!r.workspaceId && !filterKeeps(filters.view, filters.facts(r.workspaceId));
    const outsideFilter = rows.filter(r => flagged(r) && r.agentId !== caller && outside(r)).length;
    const bounded = boundDone(listed, r => r.agentId !== caller && (sectionOf(r, now) === null || gone(r)), { newestFirst: newestFirst(listed, r => Date.parse(r.lastActivityAt ?? "") || 0), hint: "inbox_list offset/limit pages these (newest first)", offset: args.offset, limit: args.limit });
    return { enabled, you: caller, filter: filters ? filterOf(filters.view) : null, outsideFilter, updates: count("updates"), older: count("older"), quiet: bounded.done, rows: bounded.items.map(r => {
      // Home's Sending row rides its workspace's main agent: queued or sent, when and why, and whether send_repairs would go through.
      const w = r.workspaceId ? tracked.get(r.workspaceId) : undefined;
      // The same headline as Home's row (rowFlagHeadline, invariant 249).
      const head = quiet(r) || gone(r) ? null : rowFlagHeadline(r, w, now), group = home.get(r.agentId);
      const sending = w && w.mainAgentId === r.agentId ? sendingOf(w, now, { held }) : null;
      // An outside run on this agent (docs/outside-runs.md): its work line and what it holds open for the developer.
      const run = w?.outsideRun && (w.outsideRun.agentId ?? w.mainAgentId) === r.agentId ? w.outsideRun : null;
      const outsideRun = run ? { plugin: run.plugin, work: runWork(run), openAsks: outsideQuestions(w!).filter(q => !q.outside.answeredThere).map(q => q.id), stuck: runOpen(run) ? run.stuck.length : 0 } : undefined;
      return { agentId: r.agentId, title: r.title, workspace: r.workspaceTitle, workspaceId: r.workspaceId, status: r.status, flagged: !!head && flagged(r), ...(group === "updates" || group === "older" ? { group } : {}), headline: head?.label ?? null, ask: head?.line ?? null, prs: rowPrs(state, r, now), sending, ...(outsideRun ? { outsideRun } : {}),
        snoozedUntil: r.snooze ? (r.snooze as { until?: string }).until ?? "next-event" : null, enable_finish_flags: r.enable_finish_flags, self: r.agentId === caller, ...(outside(r) ? { outsideFilter: true } : {}) };
    }) };
  }

  /**
   * Read (sign_off, its alias for one release), snooze and finish flags, for other agents only. Seqs pin the flag that
   * was shown, like the UI. Read is the inbox's sign-off, so its audit and undo are the same.
   */
  private async planInbox(caller: string, given: "read" | "sign_off" | "snooze" | "set_finish_flags", args: { agentIds?: string[]; until?: string; value?: boolean }) {
    const tool = given === "read" ? "sign_off" : given;
    if (!args.agentIds?.length) throw new Error(`${given}: give agentIds (from inbox_list).`);
    if (args.agentIds.includes(caller)) throw new Error(tool === "sign_off" ? "An agent can't mark its own flag read. Only the developer clears your flag." : `${tool} is for other agents' rows, not your own.`);
    if (tool === "snooze" && !args.until) throw new Error("snooze: give until (\"next-event\", \"1h\", \"tomorrow\" or an ISO time).");
    const until = tool === "snooze" ? resolveUntil(args.until!, new Date(this.now()), this.d.timeZone?.()) : null;
    if (tool === "snooze" && !until) throw new Error(`snooze: until "${args.until}" isn't one of next-event, 1h, tonight, tomorrow, pr:<repo#n> or an ISO time.`);
    const { rows } = await this.d.inbox.list();
    // later-goes-where-the-need-is: a workspace's own needs carry no flag, so the refusal names the tool that puts them off.
    const waiting = tool === "snooze" ? new Set((await this.d.store.snapshot()).workspaces.filter(w => w.enable_tracking && !w.archived && w.mainAgentId && needsYou(w, this.now()).length).map(w => w.mainAgentId)) : null;
    const plan = args.agentIds.map(agentId => {
      const r = rows.find(r => r.agentId === agentId);
      const blockers = !r ? ["Not in the inbox."] : tool === "sign_off" && !r.needs ? ["Nothing to mark read."] : tool === "snooze" && !r.needs ? [waiting?.has(agentId) ? "Not flagged: what waits is the workspace's own. Put it off with snooze_workspace." : "Not flagged."] : [];
      return { agentId, title: r?.title ?? null, workspace: r?.workspaceTitle ?? null, headline: r ? flagHeadline(r, this.now())?.label ?? null : null, seq: (r as { seq?: number } | undefined)?.seq, blockers };
    });
    const ready = plan.filter(p => !p.blockers.length);
    const planId = ready.length ? this.plan(caller, given, async () => {
      const ids = ready.map(p => p.agentId);
      const input: InboxAction = tool === "sign_off" ? { action: "sign_off", agentIds: ids, seqs: Object.fromEntries(ready.filter(p => p.seq !== undefined).map(p => [p.agentId, p.seq!])) }
        : tool === "snooze" ? { action: "snooze", agentIds: ids, until: until! } : { action: "set_finish_flags", agentIds: ids, value: args.value ?? true };
      const { results } = await this.d.inbox.act(input);
      for (const r of results) if (r.ok) await this.note(caller, r.agentId, tool);
      return { results };
    }) : null;
    return { dryRun: true, planId, rows: plan.map(({ seq: _seq, ...p }) => p), next: planId ? `Only on the developer's request: call ${given} with confirm=true and planId=${planId}.` : "Nothing to do." };
  }

  /**
   * Externally supplied priorities for Home's Priority sort. The dry run resolves each workspace (id or exact title)
   * and shows what Home will display; confirm stores them. replace=true drops workspaces the batch leaves out.
   */
  private async planPriorities(caller: string, args: { priorities?: z.infer<typeof priorityInputSchema>[]; replace?: boolean }) {
    if (!args.priorities?.length) throw new Error("set_priorities: give priorities [{ workspace, score 0-100, reason (one line), sources [{ kind: linear|slack|planning|github|paseo, label, url? }] }].");
    if (!this.d.priorities) throw new Error("set_priorities is unavailable on this host.");
    const state = await this.d.store.snapshot();
    const live = state.workspaces.filter(w => !w.archived);
    const at = new Date(this.now()).toISOString();
    const rows = args.priorities.map(p => {
      const matches = live.filter(w => w.id === p.workspace || w.title === p.workspace);
      const blockers = !matches.length ? ["No workspace has this id or title."] : matches.length > 1 ? ["Several workspaces have this title; use the id."] : [];
      return { workspace: p.workspace, workspaceId: matches.length === 1 ? matches[0].id : null, title: matches.length === 1 ? matches[0].title : null, score: p.score, reason: p.reason, sources: p.sources, blockers };
    });
    const ready = rows.filter(r => !r.blockers.length);
    const replace = !!args.replace;
    const planId = ready.length ? this.plan(caller, "set_priorities", async () => {
      const stored = await this.d.priorities!.write(ready.map(r => ({ workspaceId: r.workspaceId!, score: r.score, reason: r.reason, sources: r.sources, at, by: `agent:${caller}` })), replace);
      return { stored: ready.length, total: stored.length, rankedAt: at };
    }) : null;
    return { dryRun: true, planId, replace, rows, next: planId ? `Call set_priorities with confirm=true and planId=${planId} to store them. Home's Priority sort uses them for 6 hours.` : "Nothing to store." };
  }
}
