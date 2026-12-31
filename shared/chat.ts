import { onBehalfOf } from "./actor";
import { BRIDGE_TOOL, BRIDGE_SHELL_CALL, MCP_SERVERS, splitBatchText, isRecoveryText } from "./legacy";
import { z } from "zod";
import { toolResult } from "./tool-result";
import { mcpIdentity } from "./tool-name";
import { prOfUrl, prRef, refOf } from "./forge";
import { lazySchema } from "./lazy-schema";

/** Follow-up's own messages and tool calls, recognised in agent chats so they render as compact rows. */
export const FOLLOW_TOOLS = ["workspace_status", "sync_workspace", "enroll_workspace", "register_pr", "exclude_stack", "update_obligation", "acknowledge_batch", "declare_done", "ask_question", "record_answer", "withdraw_question", "set_spec", "note_question", "show_card", "context_reply"] as const;
export type FollowTool = (typeof FOLLOW_TOOLS)[number];

/**
 * Claude records mcp__follow-up__register_pr; Codex records follow-up.register_pr. Since 1.4.0-beta.2 the
 * tools are served through Paseo's own MCP as follow_register_pr: mcp__paseo__follow_register_pr / paseo.follow_register_pr.
 */
export function followToolName(name: string): FollowTool | null {
  const match = BRIDGE_TOOL.exec(name) ?? /^(?:mcp__)?paseo(?:__|\.|\/|:)follow_([a-z_]+)$/.exec(name);
  return match && (FOLLOW_TOOLS as readonly string[]).includes(match[1]) ? match[1] as FollowTool : null;
}

/**
 * A timeline call's Follow-up tool. With Paseo's MCP identity (0.20.3+, getpaseo/paseo#12492) by server and tool: a
 * `follow_` tool on Paseo's server, or a tool on Follow-up's own stdio server; another server's tool of the same name is
 * never ours. Without it, the provider's name (`followToolName`).
 */
export function followToolOf(item: { name?: unknown; mcp?: unknown }): FollowTool | null {
  const mcp = mcpIdentity(item);
  if (!mcp) return typeof item.name === "string" ? followToolName(item.name) : null;
  const bare = mcp.server === "paseo" && mcp.tool.startsWith("follow_") ? mcp.tool.slice("follow_".length) : (MCP_SERVERS as readonly string[]).includes(mcp.server) ? mcp.tool : null;
  return bare !== null && (FOLLOW_TOOLS as readonly string[]).includes(bare) ? bare as FollowTool : null;
}

/** The CLI fallback agents run when MCP is unavailable: node …/follow-up/mcp.mjs call <tool> '<json>'. */
export function followShellCall(command: string): { tool: FollowTool; input: Record<string, unknown> } | null {
  const match = BRIDGE_SHELL_CALL.exec(command);
  if (!match || !(FOLLOW_TOOLS as readonly string[]).includes(match[1])) return null;
  let input: Record<string, unknown> = {};
  try { const parsed = JSON.parse((match[2] ?? "{}").replace(/'"'"'/g, "'")); if (record(parsed)) input = parsed; } catch {}
  return { tool: match[1] as FollowTool, input };
}

export const batchCardSchema = lazySchema(() => z.object({ kind: z.enum(["batch", "recovery"]), tasks: z.array(z.string()), text: z.string() }));
export type BatchCard = z.infer<typeof batchCardSchema>;

/** A repair batch or recovery brief that Follow-up sent as a user message. */
export function parseBatchPrompt(text: string): BatchCard | null {
  const batch = splitBatchText(text);
  if (batch) {
    const tasks = batch.body.split("\n").map(line => /^\d+\.\s+(.+)$/.exec(line.trim())?.[1]).filter((t): t is string => !!t);
    return tasks.length ? { kind: "batch", tasks, text } : null;
  }
  if (isRecoveryText(text)) return { kind: "recovery", tasks: [], text };
  return null;
}

/** The icon a Follow-up tool's row draws, where it isn't the PR one: Your questions' own for the developer's question. */
export const FOLLOW_TOOL_ICON: Partial<Record<FollowTool, string>> = { ask_question: "MessageCircleQuestion", note_question: "MessageSquareReply" };

export const toolRowSchema = lazySchema(() => z.object({
  tool: z.enum(FOLLOW_TOOLS),
  state: z.enum(["running", "done", "failed", "canceled"]),
  line: z.string(),
  tone: z.enum(["muted", "warning", "danger", "success"]),
  more: z.string().nullable(),
  done: z.object({ summary: z.string(), /** PRs whose deploy Follow-up could not confirm. */ unconfirmed: z.array(z.string()).optional() }).nullable(),
}));
export type ToolRow = z.infer<typeof toolRowSchema>;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
/** The JSON object in a result's text (toolResult's text: Claude's { output }, MCP content, or a plain string). */
export function json(text: string | undefined): Record<string, unknown> | null {
  if (!text) return null;
  const parse = (body: string) => { try { const value = JSON.parse(body); return record(value) ? value : null; } catch { return null; } };
  // Some providers wrap the reply in extra text; the receipt is the outermost JSON object.
  return parse(text) ?? (text.indexOf("{") >= 0 ? parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) : null);
}
const str = (value: unknown) => typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
const firstLine = (text: string) => text.split("\n").map(l => l.trim()).find(Boolean) ?? "";
const specHost = (url: string) => { try { return new URL(url).host.replace(/^www\./, ""); } catch { return url; } };
const prKey = prRef;

const RUNNING: Record<FollowTool, string> = {
  workspace_status: "Reading Follow-up status…", sync_workspace: "Syncing Follow-up…", enroll_workspace: "Updating the goal…",
  register_pr: "Registering a PR…", exclude_stack: "Excluding a stack…", update_obligation: "Updating a task…",
  acknowledge_batch: "Reporting back on the message…", declare_done: "Checking whether the work is done…",
  ask_question: "Asking you a question…", record_answer: "Recording your answer…", withdraw_question: "Withdrawing a question…", set_spec: "Saving the spec link…",
  show_card: "Showing it in Follow-up…",
  note_question: "Adding to Your questions…", context_reply: "Answering your question…"
};
const NAMES: Record<FollowTool, string> = {
  workspace_status: "Follow-up status", sync_workspace: "Follow-up sync", enroll_workspace: "Goal update", register_pr: "PR registration",
  exclude_stack: "Stack exclusion", update_obligation: "Task update", acknowledge_batch: "Message report", declare_done: "Done check",
  ask_question: "Question", record_answer: "Answer record", withdraw_question: "Question withdrawal", set_spec: "Spec link", note_question: "Your questions", show_card: "Shown in Follow-up", context_reply: "Question reply",
};

/** One line for a finished Follow-up tool call, plus the text it opens to. */
export function toolRow(tool: FollowTool, status: "running" | "completed" | "failed" | "canceled", input: Record<string, unknown>, output: string | undefined, error?: string): ToolRow {
  const base = { tool, done: null, more: null, tone: "muted" as const };
  if (status === "running") return { ...base, state: "running", line: RUNNING[tool] };
  if (status === "canceled") return { ...base, state: "canceled", line: `${NAMES[tool]} canceled` };
  if (status === "failed") return { ...base, state: "failed", tone: "danger", line: firstLine(error ?? "") || `${NAMES[tool]} failed`, more: error?.trim() || null };
  const result = json(output);
  const more = output?.trim() || null;
  switch (tool) {
    case "workspace_status": return { ...base, state: "done", line: "Read Follow-up status", more };
    case "sync_workspace": return { ...base, state: "done", line: str(input.summary) ? `Synced Follow-up · ${firstLine(str(input.summary))}` : "Synced Follow-up", more: str(input.summary) || more };
    case "enroll_workspace": return { ...base, state: "done", line: `Goal: ${firstLine(str(input.goal) || str(result?.goal))}`, more };
    case "register_pr": {
      // A GitLab MR is registered by its URL: its reference reads "!12" (forge-refs).
      const linked = str(input.url) ? prOfUrl(str(input.url)) : null;
      const repo = linked?.repo ?? str(input.repo), number = linked?.number ?? str(input.number);
      const parent = input.parentNumber ? ` on ${refOf(repo, str(input.parentNumber))}` : "";
      return { ...base, state: "done", line: `Registered ${repo ? `${repo.split("/").at(-1)} ` : ""}${refOf(repo, number)}${input.stack ? ` in ${str(input.stack)}` : ""}${parent}`, more };
    }
    case "exclude_stack": return { ...base, state: "done", tone: "warning", line: `Excluded stack ${str(input.stack)}`, more: str(input.reason) || more };
    case "update_obligation": {
      const status = str(input.status);
      const verb = status === "done" ? "Task done" : status === "waived" ? "Task waived" : status === "blocked" ? "Task needs a decision" : input.id ? "Task updated" : "Task added";
      const after = Array.isArray(input.afterPrs) && input.afterPrs.length ? ` · after ${input.afterPrs.map(k => prKey(str(k))).join(", ")}` : "";
      return { ...base, state: "done", tone: status === "blocked" ? "warning" : "muted", line: `${verb}: ${firstLine(str(input.title))}${after}`, more: str(input.evidence) || more };
    }
    case "acknowledge_batch": {
      const blocked = input.outcome === "blocked";
      return { ...base, state: "done", tone: blocked ? "warning" : "muted", line: `${blocked ? "Message blocked" : "Message handled"} · ${firstLine(str(input.result))}`, more: str(input.result) || more };
    }
    case "ask_question": {
      const question = record(result?.question) ? result!.question as Record<string, unknown> : null;
      const id = str(question?.id);
      return { ...base, state: "done", tone: "warning", line: `${id ? `${id} · ` : ""}${firstLine(str(input.title) || str(question?.title))} · asked`, more: [str(input.question), str(result?.instruction)].filter(Boolean).join("\n\n") || more };
    }
    case "note_question": return { ...base, state: "done", line: "Added to Your questions", more: [str(input.question), "The answer is kept when this turn ends."].filter(Boolean).join("\n\n") };
    case "context_reply": return { ...base, state: "done", line: "Answered your question", more: str(input.text) || more };
    case "record_answer": return { ...base, state: "done", line: `${str(input.id)} · answer recorded: ${firstLine(str(input.choice))}`, more: str(input.words) || more };
    case "withdraw_question": return { ...base, state: "done", line: `${input.id === "card" ? "Its ask" : str(input.id)} · withdrawn: ${firstLine(str(input.reason))}`, more };
    case "set_spec": {
      const kept = result?.applied === false;
      return { ...base, state: "done", line: kept ? "Spec link kept · the developer chose it" : `Spec link: ${firstLine(str(input.title)) || specHost(str(input.url))}`, more: str(result?.message) || more };
    }
    case "show_card": {
      // set_spec (retired in 2.6) still reads from old transcripts above; show_card says what the developer now sees.
      if (input.remove === true) return { ...base, state: "done", line: `Removed from the workspace view: ${firstLine(str(input.id))}`, more };
      return { ...base, state: "done", line: `In the workspace view: ${firstLine(str(input.title)) || firstLine(str(input.id))}`, more: Array.isArray(result?.notes) ? result!.notes.map(str).join("\n") || more : more };
    }
    case "declare_done": {
      // Only a reply Follow-up wrote can show Done: never the agent's own summary when the result is missing or unreadable.
      const blockers = Array.isArray(result?.blockers) ? result!.blockers.map(str).filter(Boolean) : [];
      const workspace = record(result?.workspace) ? result!.workspace as Record<string, unknown> : null;
      const completionRecord = record(result?.completion) ? result!.completion : record(workspace?.completion) ? workspace!.completion as Record<string, unknown> : null;
      const next = str(result?.next);
      if (blockers.length) return { ...base, state: "done", tone: "warning", line: `Not done yet · ${blockers.length} blocker${blockers.length === 1 ? "" : "s"}`, more: [blockers.map(b => `• ${b}`).join("\n"), next].filter(Boolean).join("\n\n") };
      if (!completionRecord) return { ...base, state: "done", line: "Done check", more };
      if (result?.alreadyDone === true) return { ...base, state: "done", line: "Already done · nothing changed", more: next || more };
      const unconfirmed = Array.isArray(completionRecord.unconfirmed) ? completionRecord.unconfirmed.map(str).filter(Boolean) : [];
      return { ...base, state: "done", tone: "success", line: "Declared done", more, done: { summary: str(completionRecord.summary) || str(input.summary), ...(unconfirmed.length ? { unconfirmed } : {}) } };
    }
  }
}

/**
 * How each of Follow-up's agent tools (and Wait's) shows in a chat. Paseo 0.15.2 groups a run only from tool_call and
 * thought items, and a timeline transform can only return plugin items, so a transformed call always leaves Paseo's
 * group and sits loose. Routine bookkeeping therefore stays an ordinary tool call; only a moment the developer should
 * see on its own becomes a row or card. A new tool must be added here (tests/chat-grouping.test.ts fails otherwise).
 * The client reads only MOMENTS, so this table never ships in it: keep it a plain literal nothing at runtime reads.
 */
export const TOOL_PRESENTATION: Record<string, "routine" | "moment"> = {
  workspace_status: "routine", workspace_now: "routine", agent_tree: "routine", sync_workspace: "routine", enroll_workspace: "routine", register_pr: "routine", exclude_stack: "routine",
  update_obligation: "routine", acknowledge_batch: "routine", record_answer: "routine", withdraw_question: "routine", workspace_cards: "routine", card_action: "routine",
  workspace_about: "routine", agent_settings: "routine", needs_you: "routine", list_prs: "routine", add_reviewers: "routine",
  enable_merge_when_ready: "routine", disable_merge_when_ready: "routine", send_repairs: "routine", set_auto_send: "routine", clear_hold: "routine", snooze_workspace: "routine", ai_rename: "routine", pin_workspace: "routine", mark_important: "routine", use_sidebar_view: "routine",
  linear_queue: "routine", brief_settings: "routine", set_brief_settings: "routine", brief_plan: "routine", set_brief_plan: "routine", brief_chat_search: "routine", brief_sources: "routine", set_brief_sources: "routine", compass_find: "routine", compass_note: "routine", why_suggested: "routine", set_compass: "routine", read_compass: "routine", sweep_queue: "routine", dispatch_sources: "routine", dispatch_records: "routine", dispatch_undo: "routine", dispatch_actions: "routine", set_dispatch_actions: "routine", dispatch_settings: "routine", set_dispatch_settings: "routine",
  retry_batch: "routine", add_repair: "routine", rerun_checks: "routine", inbox_list: "routine", sign_off: "routine", set_finish_flags: "routine", set_priorities: "routine", agent_digest: "routine",
  route_candidates: "routine", send_to_agent: "routine", start_workspace: "routine", display_settings: "routine", set_display: "routine", settings_hosts: "routine", use_host_settings: "routine", question_settings: "routine", set_question_mode: "routine",
  follow_settings: "routine", finish_status: "routine", archive_finished: "routine", archive_review: "routine", archive_review_act: "routine", set_follow_settings: "routine", set_report_destination: "routine", project_settings: "routine", set_project_tracking: "routine", pr_workflow: "routine",
  set_pr_workflow: "routine", pr_inbox: "routine", pr_detail: "routine", pr_patch: "routine", pr_batch: "routine", pr_send_to_agent: "routine", pr_reply: "routine", pr_resolve: "routine", pr_viewed: "routine", pr_review: "routine", set_pr_sections: "routine", triage_issues: "routine", decide_issue: "routine", pr_stats: "routine", usage_stats: "routine", assistant_host: "routine", retry_job: "routine", pr_stats_settings: "routine", set_pr_stats: "routine", reviewer_settings: "routine", reviewer_suggestions: "routine", save_reviewers: "routine", set_agent_setting: "routine",
  set_wait_for_jobs: "routine", turn_on_paseo_tools: "routine", set_feature: "routine", set_outside_runs: "routine", onboarding_status: "routine", onboarding_checks: "routine", set_onboarding: "routine", rank_status: "routine",
  // 985.5: reopening a task is bookkeeping, like waiving one.
  reopen_task: "routine",
  // one-row-for-old-tasks: the Still needed? row read and answered, bookkeeping like waive_task.
  still_needed: "routine", keep_or_drop_task: "routine",
  rerank_priorities: "routine", overseer_status: "routine", overseer_start: "routine", overseer_restart: "routine", overseer_ask: "routine", catch_up_deck: "routine", daily_brief: "routine", daily_message: "routine", regenerate_day: "routine", sources_scan: "routine", source_test: "routine", context_requests: "routine", ask_context: "routine", context_reply: "routine", question_action: "routine", tell_me_when: "routine",
  request_secrets: "routine", inbox_brief: "routine", brief_action: "routine", reply_item: "routine", queue_list: "routine", queue_action: "routine", inbox_act: "routine", answer_question: "routine", dismiss_question: "routine", dismiss_item: "routine", alert_action: "routine", run_recovery: "routine",
  set_workspace_spec: "routine", link_item: "routine", unlink_item: "routine", link_items: "routine", set_linked_items: "routine", set_task_trigger: "routine", waive_task: "routine", pr_controls: "routine", browser_status: "routine", trust_bypass_status: "routine",
  release_notes: "routine", updates_status: "routine", check_updates: "routine", set_updates: "routine", install_update: "routine", send_to_paseo_status: "routine", set_up_send_to_paseo: "routine", telegram_status: "routine", telegram_act: "routine", telegram_send: "routine", slack_status: "routine", slack_act: "routine", slack_send: "routine", recommended_plugins: "routine", install_recommended: "routine", retry_move: "routine", report_issue: "routine", report_send: "routine", make_main_agent: "routine", find_action: "routine", run_action: "routine", wait_prepare_job: "routine", wait_for_job: "routine", wait_get_job: "routine",
  // The developer's moments: the workspace is done, or the agent asked them something. needs_you runs every turn, so a
  // card there would be noise; the inbox already carries it.
  // note_question: the developer's chat question went on Your questions, one quiet line under their message.
  // show_card: the first show of each card, a card that opens it (shared/moments.ts); later shows and removes fold into it,
  // as do record_answer, withdraw_question and context_reply for a drawn question (foldsIntoMoment).
  declare_done: "moment", ask_question: "moment", note_question: "moment", show_card: "moment",
};

/** The moments of TOOL_PRESENTATION, which is all the app has to know of it: the table itself stays out of its bundle. */
export const MOMENTS: readonly string[] = ["declare_done", "ask_question", "note_question", "show_card"];

/** The fields of Paseo's tool_call timeline item that the transform reads. */
export type TimelineToolCall = { type: "tool_call"; callId: string; name: string; status: "running" | "completed" | "failed" | "canceled"; error: unknown; detail: unknown; /** Paseo 0.20.3+ (shared/tool-name.ts). */ mcp?: unknown };

/** Done cards already shown, by workspace and summary, so a repeated declare_done doesn't draw a second card. */
export type MomentLedger = Map<string, string>;
export const createMomentLedger = (): MomentLedger => new Map();
const LEDGER_LIMIT = 500;

/** One of Follow-up's tool calls, by tool name or the CLI bridge's shell form: its tool, input and result text. */
export function followCall(item: TimelineToolCall): { tool: FollowTool; input: Record<string, unknown>; output: string | undefined; isError: boolean } | null {
  const detail = item.detail;
  const tool = followToolOf(item);
  if (tool) {
    const input = record(detail) && record(detail.input) ? detail.input : {};
    const output = record(detail) && "output" in detail ? toolResult(detail.output).text : undefined;
    return { tool, input, output, isError: record(detail) && toolResult(detail.output).isError };
  }
  if (!record(detail) || detail.type !== "shell" || typeof detail.command !== "string") return null;
  const call = followShellCall(detail.command);
  if (!call) return null;
  return { tool: call.tool, input: call.input, output: toolResult(detail.output).text || undefined, isError: toolResult(detail.output).isError };
}

/**
 * The plugin row for a Follow-up tool call, or undefined to leave it as Paseo's own grouped tool call. Pure apart from
 * the ledger, which keeps the first call that drew each Done card.
 */
export function followTimelineItem(item: TimelineToolCall, ledger: MomentLedger): ToolRow | undefined {
  const call = followCall(item);
  if (!call) return undefined;
  const { tool, input, output } = call;
  if (!MOMENTS.includes(tool) || item.status !== "completed" || call.isError) return undefined;
  const row = toolRow(tool, "completed", input, output);
  if (tool !== "declare_done") return row;
  if (!row.done) return undefined;
  const result = json(output);
  const workspace = record(result?.workspace) && typeof result!.workspace.id === "string" ? result!.workspace.id : str(result?.workspaceId);
  const key = `${workspace}\0${row.done.summary}`;
  const first = ledger.get(key);
  if (first !== undefined && first !== item.callId) return undefined;
  if (first === undefined) { if (ledger.size >= LEDGER_LIMIT) ledger.delete(ledger.keys().next().value!); ledger.set(key, item.callId); }
  return row;
}

export const answerCardSchema = lazySchema(() => z.object({ id: z.string(), title: z.string(), choice: z.string(), label: z.string().nullable(), words: z.string().nullable(), text: z.string(),
  /** 1.4.0: a multi-decision answer, one entry per decision with its question; `choice: null` was skipped. */
  answers: z.array(z.object({ id: z.string(), question: z.string(), choice: z.string().nullable(), label: z.string().nullable(), words: z.string().nullable().optional() })).optional() }));
export type AnswerCard = z.infer<typeof answerCardSchema>;
/**
 * Whose answer a chat answer card shows: "Your answer", or "<agent>'s answer" when another agent answered for the
 * developer (brief_action, answer_question name themselves in the message, shared/actor.ts). Plural for several.
 */
export function answerCardWhose(card: Pick<AnswerCard, "text" | "answers">): string {
  const agent = onBehalfOf(card.text);
  const one = agent ? `${agent.title}'s answer` : "Your answer";
  return card.answers ? `${one}s` : one;
}
