import { githubIssueUrl, parsePrKey, prKeyOf, prKeyUrl } from "../shared/forge";
import type { BatchKind } from "../shared/pr-inbox";
import type { ReviewOp } from "../shared/pr-review";
import type { Decision } from "../shared/issue-triage";
import type { AgentTool } from "./agent-actions";
import type { Act, Target, Verb } from "./their-word";

/**
 * the-assistant-acts-on-their-word: which of Follow-up's own tools merge, post, close or archive, and what each call
 * would do. `HELD` builds the act from the call right before it runs; `FREE` names every other tool, and the batch
 * actions, review steps and decisions that do none of it. tests/their-word-list.test.ts fails on one in neither.
 */
export type ActContext = {
  /** The RPC of a button, as the acting agent. */ call(method: string, input: unknown): Promise<unknown>;
  /** A workspace's title and link. */ workspace(id: string): Promise<{ title: string; url: string | null }>;
  /** The labels that merge in a repository, or may, read now when they aren't known; null when they can't be. */ mergeLabels(repo: string): Promise<MergeLabels | null>;
};
export type MergeLabels = { merge: readonly string[]; fast: readonly string[]; /** An app merges there, and which label it reads isn't known. */ unsure?: boolean };
/**
 * What a call does: an act that waits for their word, or `null` for one that by its own arguments does none of these.
 * When that depends on what was read, `input` pins the run to it, or nothing runs and `stop` says why.
 */
type Held = { act: Act | null; /** Runs instead of the call's own input, when that left open what it is about. */ input?: unknown } | { stop: string };
type Build = (args: any, at: ActContext) => Promise<Held>;

const prTarget = (key: string): Target => ({ kind: "pr", key, name: key, ...(prKeyUrl(key) ? { url: prKeyUrl(key)! } : {}) });
const workspaceTarget = async (id: string, at: ActContext): Promise<Target> => { const w = await at.workspace(id); return { kind: "workspace", key: id, name: w.title, ...(w.url ? { url: w.url } : {}) }; };

export const BATCH_VERB: Record<BatchKind, Verb | "label" | null> = {
  merge: "merge", auto_merge: "merge-when-ready", fast_track: "fast-track", approve: "approve", unapprove: "unapprove",
  /** Held for a label its repository merges on. */ add_labels: "label",
  ready: null, add_reviewers: null, draft: null, auto_merge_off: null, remove_reviewers: null, send_fix: null, rerun_checks: null, dequeue: null, retarget: null, unretarget: null,
  remove_labels: null, add_assignees: null, remove_assignees: null,
};
export const REVIEW_SENDS: Record<ReviewOp, boolean> = { submit: true, hold: true, send: true, add: false, edit: false, remove: false, summary: false, discard: false, undo: false };
export const DECISION_CLOSES: Record<Decision, Act["reason"] | null> = { duplicate: "duplicate", not_planned: "not_planned", completed: "completed", mine: null, agent: null };

/** What a label does in the repositories it is put on: their queue's label merges, its fast one fast-tracks. One whose labels can't be read stops it. */
export async function labelVerb(keys: readonly string[], labels: readonly string[], at: ActContext): Promise<{ verb: Verb | null } | { stop: string }> {
  const has = (known: readonly string[]) => known.some(l => labels.some(x => x.toLowerCase() === l.toLowerCase()));
  let verb: Verb | null = null;
  for (const repo of new Set(keys.flatMap(k => parsePrKey(k)?.repo ?? []))) {
    const known = await at.mergeLabels(repo);
    if (!known) return { stop: `Follow-up couldn't read just now whether a label merges in ${repo}, so no label was added.` };
    if (has(known.fast)) return { verb: "fast-track" };
    if (has(known.merge)) verb = "merge";
    else if (known.unsure) return { stop: `An app merges in ${repo}, and Follow-up isn't sure which label it reads, so no label was added.` };
  }
  return { verb };
}

const mergeAct = (verb: Verb): Build => async (a: { prs: readonly string[]; top: string }) => ({ act: { verb, targets: a.prs.map(prTarget), top: a.top } });
export const HELD: Partial<Record<AgentTool, Build>> = {
  merge: mergeAct("merge"),
  enable_merge_when_ready: mergeAct("merge-when-ready"),
  pr_batch: async (a: { action: BatchKind; keys: string[]; reviewers?: string[] }, at) => {
    const kind = BATCH_VERB[a.action], label = kind === "label" ? await labelVerb(a.keys, a.reviewers ?? [], at) : null;
    if (label && "stop" in label) return label;
    const verb = label ? label.verb : kind as Verb | null;
    if (!verb) return { act: null };
    // What runs: a merge brings the pull requests under it along.
    const plan = await at.call("follow.pr-batch-plan", a) as { runs: { key: string }[] };
    const keys = [...new Set(plan.runs.map(r => r.key))];
    return { act: keys.length ? { verb, targets: keys.map(prTarget), ...(a.keys.length === 1 ? { top: a.keys[0] } : {}) } : null, input: { ...a, only: keys } };
  },
  pr_review: async (a: { key: string; op: ReviewOp; event?: string }, at) => {
    if (!REVIEW_SENDS[a.op]) return { act: null };
    const plan = await at.call("follow.pr-review-plan", a) as { refused?: string | null; event?: string; body?: string; threads?: { body: string }[]; onGithub?: number };
    // It can be refused only because GitHub didn't answer just now, so it never runs on that.
    if (plan.refused) return { stop: plan.refused };
    const texts = [plan.body, ...(plan.threads ?? []).map(t => t.body)].flatMap(t => t?.trim() ? [t] : []);
    const event = plan.event ?? a.event, waiting = plan.onGithub ?? 0;
    return { act: { verb: event === "approve" ? "approve" : event === "request_changes" ? "request-changes" : "review", targets: [prTarget(a.key)], ...(texts.length ? { texts } : {}),
      ...(waiting ? { unseen: `${waiting === 1 ? "A comment that waits" : `${waiting} comments that wait`} on GitHub would go along, and ${waiting === 1 ? "it isn't" : "they aren't"} shown here.` } : {}) } };
  },
  pr_reply: async (a: { key: string; thread: string; body: string }, at) => {
    const plan = await at.call("follow.pr-thread-plan", { key: a.key, thread: a.thread, action: "reply", body: a.body }).catch(() => null) as { where?: string } | null;
    return { act: { verb: "reply", targets: [prTarget(a.key)], texts: [a.body], ...(plan?.where ? { where: plan.where } : {}) } };
  },
  decide_issue: async (a: { repo: string; number: number; decision: Decision; duplicateOf?: number; undo?: boolean }) => {
    const reason = a.undo ? null : DECISION_CLOSES[a.decision], key = prKeyOf(a.repo, a.number);
    return { act: reason ? { verb: "close", targets: [{ kind: "issue", key, name: key, url: githubIssueUrl(a.repo, a.number) }], reason, ...(a.duplicateOf ? { of: a.duplicateOf } : {}) } : null };
  },
  archive_finished: async (a: { workspaceIds?: string[] }, at) => {
    // Without ids it takes every one that is ready: exactly the ones ready now, so none joins after the check.
    const ids = a.workspaceIds ?? (await at.call("follow.finish-status", {}) as { workspaces: { workspaceId: string; readyToArchive: boolean }[] }).workspaces.filter(w => w.readyToArchive).map(w => w.workspaceId);
    return ids.length ? { act: { verb: "archive", targets: await Promise.all(ids.map(id => workspaceTarget(id, at))) }, input: { workspaceIds: ids } } : { stop: "No workspace is ready to archive." };
  },
  dispatch_undo: async (a: { dispatchId: string }, at) => {
    const { records } = await at.call("follow.dispatch-records", {}) as { records: { id: string; state: string; workspaceId?: string | null }[] };
    const r = records.find(r => r.id === a.dispatchId);
    // One still waiting to start is only cancelled, and only while it waits: there is no workspace to archive.
    if (r?.state === "queued") return { act: null, input: { ...a, queued: true } };
    if (r?.state === "created" && r.workspaceId) return { act: { verb: "archive", targets: [await workspaceTarget(r.workspaceId, at)] } };
    return { stop: r ? "Only a created workspace can be undone. Read dispatch_records again." : "No such dispatch. It may be older than the last 50." };
  },
};
/** Held in a confirm of their own (server/report-issue/). */
export const HELD_ELSEWHERE: readonly AgentTool[] = ["report_issue"];
/** Every other tool that changes something, by name: a new one is put here or in `HELD`. */
export const FREE: readonly AgentTool[] = [
  "make_main_agent", "start_workspace", "add_reviewers", "disable_merge_when_ready", "send_repairs", "set_auto_send", "clear_hold", "retry_batch",
  "add_repair", "rerun_checks", "use_host_settings", "track", "read", "sign_off", "snooze", "snooze_workspace", "set_finish_flags", "set_priorities",
  "set_brief_settings", "set_brief_plan", "set_brief_sources", "set_compass", "read_compass", "compass_note", "set_follow_settings",
  "archive_review_act", "set_report_destination", "set_project_tracking", "set_pr_workflow", "pr_resolve", "pr_viewed", "set_pr_sections",
  "set_pr_stats", "save_reviewers", "set_agent_setting", "set_wait_for_jobs", "set_outside_runs", "turn_on_paseo_tools", "set_feature",
  "set_onboarding", "rerank_priorities", "overseer_start", "overseer_restart", "overseer_ask", "brief_action", "queue_action", "inbox_act",
  "answer_question", "reply_item", "dismiss_question", "dismiss_item", "run_recovery", "refresh", "set_workspace_spec", "set_task_trigger",
  "waive_task", "reopen_task", "keep_or_drop_task", "set_up_send_to_paseo", "install_recommended", "alert_action", "set_linked_items",
  "check_updates", "set_updates", "install_update", "set_display", "use_sidebar_view", "set_question_mode", "retry_move", "report_send",
  "request_secrets", "ai_rename", "pin_workspace", "regenerate_day", "ask_context", "question_action", "dispatch", "sweep_queue",
  "set_dispatch_actions", "set_dispatch_settings", "card_action", "retry_job", "pr_send_to_agent", "mark_important", "telegram_act", "telegram_send",
  "slack_act", "slack_send",
];
