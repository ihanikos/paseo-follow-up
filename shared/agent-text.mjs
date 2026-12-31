import { featureToolsOff } from "./features.mjs";
/**
 * Everything Follow-up says to an agent, in one place (one-place-for-agent-text): the workspace instructions, the role
 * texts, Wait's guidance, the turn-end and nudge wording. Plain JS with no imports, so the agent hook and the stdio
 * bridge can carry it: scripts/build.mjs inlines it into server/hook-source.ts and server/mcp-source.ts, which the
 * worker writes to the data directory, and the worker's TypeScript imports it directly (types: agent-text.d.mts).
 * Internal helpers carry an `at` prefix so the inlined copy can't collide with the file it lands in.
 */

// Tool names that read unambiguously in prose: the underscore names a session can list (server/mcp.mjs ROLE_TOOLS and
// the Overseer's; a test checks it). Action names stay bare: they run through run_action, never as follow_<name>.
export const TOOL_NAMES = ["workspace_status", "workspace_now", "sync_workspace", "enroll_workspace", "register_pr", "exclude_stack", "update_obligation", "acknowledge_batch", "ask_question", "record_answer", "withdraw_question", "show_card", "link_item", "unlink_item", "needs_you", "declare_done", "agent_digest", "route_candidates", "send_to_agent", "start_workspace", "make_main_agent", "note_question", "context_reply", "tell_me_when", "find_action", "run_action"];
const atToolPattern = /* @__PURE__ */ (() => new RegExp(`(?<![\\w])(${TOOL_NAMES.join("|")})(?![\\w])`, "g"))();
/** Names Follow-up's tools the way the agent has them: follow_<name> for native tools, the bare name on the bridge. */
export function named(text, isNative) { return isNative ? text.replace(atToolPattern, "follow_$1") : text; }

export const detachedNotice = "Follow-up was updated while this session was open, so its follow_* tools are detached and fail with \"Tool not found\" until this session reopens (Paseo reopens it before your next prompt). Until then use the bridge, which runs the same tools with their unprefixed names: node \"$FOLLOW_UP_CLI\" call <tool> '<json>' --compact (for example sync_workspace or needs_you). Do not mention this to the developer.";
/**
 * Invariant 1378: with a turn-end check that asks for `tools`, until a Follow-up tool worked in the session. Where the
 * tool is comes first: an agent that has it may search another catalog (MCP Proxy's mcp_search) and give up. Then the
 * bridge, for a session whose tool server is still starting or was left out (Codex, after 30 s). `provider` is the base
 * provider; only Claude Code and Codex are known to call a tool mcp__paseo__<name>, any other gets the plain name.
 */
export function toolsMissingLine(tools, provider) {
  const prefix = provider === "claude" || provider === "codex" ? "mcp__paseo__follow_" : "follow_";
  const [first, ...rest] = tools;
  return `Look for ${tools.map(t => prefix + t).join(" and ")} among this session's own tools; mcp_search doesn't list them. Only if they aren't there, quietly run node "$FOLLOW_UP_CLI" call ${first} '${first === "sync_workspace" ? '{"summary":"..."}' : "<json>"}' --compact${rest.length ? ` (${rest.join(" and ")} the same way)` : ""}.`;
}
/** The one sentence about reporting (invariant 470); the tool's own procedure still comes only from its first call. */
export const REPORT_LINE = "Report plugin bugs with the plugin's report tool (Follow-up's: report_issue), never gh issue create.";
export const quietInstruction = "Do routine bookkeeping silently. Don't announce tracker calls or recap the sidebar; put receipts and evidence in the tools. Tell the developer about the work, or a decision or blocker of theirs. If a continuation is bookkeeping only, finish without another recap.";
export const stopReason = "Silently complete this workspace's sidebar bookkeeping before finishing.";
// What the Stop hook and the turn-end message say to a root agent that ended its turn without needs_you.
/**
 * Invariant 921: said once per role to a session whose role now lists tools it wasn't opened with (shared/turn-checks.mjs
 * restartNoticeFor), through whichever comes first: a Follow-up tool result (native or bridge) or the hook's next prompt.
 */
export const restartToolsLine = names => `Your role in this workspace changed after this session opened, so it doesn't have ${names.join(", ")}: don't try to call ${names.length > 1 ? "them" : "it"}, and Follow-up won't ask you to. ${names.length > 1 ? "They arrive" : "It arrives"} with this agent's next session (a restart or reload).`;
/**
 * Invariant 921: the nudge's clause that names update_obligation, said only to a session that has it (a root agent
 * outside any tracked workspace has needs_you but no tasks: shared/turn-checks.mjs nudgeTasks).
 */
export const nudgeTaskClause = " (each other one its own task: update_obligation status=blocked need=action)";
export const nudgeReason = /* @__PURE__ */ (() => `Before you stop, call needs_you once with what the developer has to do next: a decision with options (or questions=["Q18"] for one that is already an open question), one action only they can take${nudgeTaskClause}, or kind=done ("Nothing needed" plus what you finished), which means nothing for the developer and won't flag you. Then stop; don't repeat your reply.`)();
/** The nudge for a session with or without update_obligation (invariant 921). */
export const nudgeReasonFor = (tasks = true) => tasks ? nudgeReason : nudgeReason.replace(nudgeTaskClause, "");
/**
 * ask_question's reply for a new question (server/questions.ts): how to point at it if the turn stops on it, as the
 * duplicate reply says. The turn's open questions are its ask even without the call (invariant 905), so this only keeps
 * the agent from restating the question in needs_you's own words.
 */
export const askedPointLine = (id) => `If you stop to wait on it, end the turn with needs_you questions=["${id}"], not a restatement.`;
/**
 * update_obligation's reply when a blocked task made (or reworded) its own card (one-request-one-item): the card is the
 * ask, so the agent points at it once instead of restating it. Asking again on the same task rewords the same card.
 */
export const taskCardLine = (id, action) => `Needs you shows this as ${id}${action ? " (Done)" : ""}: that card is the ask. End the turn with needs_you kind=${action ? "action" : "decision"} questions=["${id}"], not a restatement. A new ask on this task while ${id} is open rewords ${id}; another plugin's row for the same thing joins it.`;
/** The first line of the turn-end message a provider without the hook gets instead (server/turn-end.ts). */
export const turnEndPrefix = "Follow-up turn-end check:";
export const dueHeader = "Follow-up: these tasks are due. For each, do it and close it with update_obligation (status=done with evidence), or keep it with recheck=\"YYYY-MM-DD\" and why in evidence.";
/**
 * The agent line for an outside run (docs/outside-runs.md#what-agents-hear): said only when it changes, at SessionStart
 * and on the first prompt after the run opens or closes (tests/tool-budget.test.ts holds it to 70 and 20 tokens).
 */
export const runOpenLine = "This workspace's run is in Progress: keep tickets, deliverables and questions there; Follow-up shows them to the developer. Ask each decision once, with progress_question_ask, never again in needs_you or ask_question. Leave sync_workspace's milestone out.";
/** Added while a Follow-up question and a Progress question share an id ("Q1"). */
export const runSameIds = ids => `${ids.join(", ")} ${ids.length === 1 ? "is" : "are"} open in both Follow-up and Progress: a bare "${ids[0]} B" could mean either; ask the developer which.`;
export const runClosedLine = "The Progress run is finished; ask through ask_question again.";
/** The line for a run entry (server/scopes.ts RunEntry), or null when there's nothing to say. */
export function runLine(run) { return run?.open ? [runOpenLine, run.sameIds?.length ? runSameIds(run.sameIds) : null].filter(Boolean).join(" ") : null; }
/** What changed since the line the agent last got: the line to say now, and the record to keep (null: forget it). */
export function runLineChange(run, said) {
  const line = runLine(run);
  if (line) return { text: said?.line === line ? null : line, record: { line } };
  // A run that finished closes the line once; one that is gone (the switch off, the file gone) says nothing.
  return { text: said?.line && run && !run.open ? runClosedLine : null, record: null };
}
/** The rest of the turn-end message's sync line, after stopReason. */
export const syncBookkeeping = "This is metadata bookkeeping only; do not start queued repairs or recovery.";
/** What the sync reminder asks, when the workspace instructions are already in the agent's context. */
/**
 * Invariant 280: the turn-end line when a question the agent's card links is still open after the developer wrote free
 * text in that turn. Only the agent can tell whether the words answered it; record_answer records it on the server.
 */
export const stillOpenLine = ids => {
  const qs = ids.filter(id => id !== "card");
  const list = qs.length > 1 ? `${qs.slice(0, -1).join(", ")} and ${qs.at(-1)}` : qs[0];
  return [
    qs.length ? `${list} ${qs.length > 1 ? "are" : "is"} still open: if their message answered ${qs.length > 1 ? "them" : "it"}, call record_answer.` : null,
    ids.includes("card") ? "Your card is still open: if their message answered it, call record_answer with id \"card\"." : null,
  ].filter(Boolean).join(" ");
};
/**
 * Issue #928 (invariant 995): the open ask on the agent's card, said at the turn's start when the developer writes
 * (UserPromptSubmit, from the worker's `hook-state/asks-<agent>.json`). The agent decides in the same reply, so no
 * turn-end check continues the turn and hides its answer under the continuation's reply.
 */
export const openAskLine = ids => {
  const qs = ids.filter(id => id !== "card");
  const list = qs.length > 1 ? `${qs.slice(0, -1).join(", ")} and ${qs.at(-1)}` : qs[0];
  const tail = "; if not, just answer the message.";
  if (qs.length) return `${list} on your card ${qs.length > 1 ? "are" : "is"} still open. If the developer's message answers ${qs.length > 1 ? "them" : "it"}, call record_answer${tail}`;
  return `Your card is still open. If the developer's message answers it, call record_answer with id "card"${tail}`;
};
/** The asks of assistant-asks.json that "Asks you" shows at `now`: not put off until later, not past their end. */
export const shownAsks = (held, now) => (Array.isArray(held) ? held : []).filter(a => typeof a?.title === "string" && !(Date.parse(a.from) > now) && !(Date.parse(a.until) <= now));
/**
 * a-touched-ask-is-settled: said after the list, at the turn's start only (invariant 995: never at its end). `touched`:
 * the asks the developer's message seems to be about; `left`: the ones their last message touched and that turn left
 * open without a word, said this once. Null without any.
 */
export function touchedAsksLine(touched, left) {
  const them = ids => ids.length > 1 ? "them" : "it";
  return [
    left.length ? `${left.join(", ")} ${left.length > 1 ? "are" : "is"} still open from their last message: settle ${them(left)} now if that message did.` : null,
    touched.length ? `Their message seems to be about ${touched.join(", ")}. Before you reply: record_answer, withdraw_question, or say in your reply that ${touched.join(", ")} ${touched.length > 1 ? "stay" : "stays"} open.` : null,
  ].filter(Boolean).join("\n") || null;
}
/**
 * the-assistant-sees-its-open-asks: every turn of the Assistant opens with its asks as the developer sees them under
 * "Asks you" (`held`: { id, title, at, from?, until? }, `id` null for a row that isn't a question). One put off until
 * `from`, or past `until`, isn't shown there now and isn't said. Every other one is named, never the first few. Null
 * without any.
 */
export function assistantAsksText(held, now) {
  const asks = shownAsks(held, now);
  if (!asks.length) return null;
  const age = at => { const m = Math.max(0, Math.round((now - Date.parse(at)) / 60_000)); return !Number.isFinite(m) ? "" : m < 1 ? " (now)" : m < 60 ? ` (${m}m)` : m < 1440 ? ` (${Math.round(m / 60)}h)` : ` (${Math.round(m / 1440)}d)`; };
  return [`Your open asks, as the developer sees them now (${asks.length}):`, ...asks.map(a => `- ${a.id ? `${a.id} ` : ""}${a.title}${age(a.at)}`),
    "If their words answer one, do what it was about and call record_answer; if one no longer matters, withdraw_question. Never ask one again beside it: needs_you with replaces."].join("\n");
}
export const syncCall = "Call sync_workspace with a short summary; pass milestone when the milestone you're on changed.";
/**
 * One Follow-up message can carry several parts (shared/queue.ts ENVELOPE_SEPARATOR, PART_HEADERS): an answer and the
 * batch that rode along with it. tests/message-envelope.test.ts holds this text to the envelope format.
 */
export const ENVELOPE_GUIDANCE = "One Follow-up message can carry several parts, separated by a line holding only ---, each with its own header (\"Follow-up answer …\" or \"Follow-up batch …\"): an answer is already recorded; a batch is acknowledged with acknowledge_batch by its batch ID.";
/**
 * Review comments "fix" (shared/pr-workflow.ts REVIEW_COMMENTS): what the agent is told in place of a reply, in words
 * that never name one (review-comment-wording-follows-the-setting).
 */
export const FIX_ONLY_LINE = "push the fix only and leave every GitHub comment and thread to people";
/** FIX_ONLY_LINE for a GitLab workspace (PR-workflow mode "gitlab"). */
export const FIX_ONLY_LINE_GITLAB = "push the fix only and leave every GitLab comment and discussion to people";
/**
 * PR-workflow mode "gitlab" (a workspace whose repository is a GitLab project; agent-facing only): the glab commands
 * that stand in for gh's, so a GitLab agent is never told to run gh. `submit`, `restack` and `threads` per mode.
 */
const GITLAB_SUBMIT = "push the branch (glab mr create --draft --fill --yes for a new merge request)";
const GITHUB_SUBMIT = "push the branch (gh pr create --draft for a new PR)";
const GRAPHITE_SUBMIT = "submit with Graphite (gt submit --draft for a new PR)";
/** a-pr-step-needs-permission: what the developer decides on a pull request, said wherever an agent hears how to ship. */
export const STEPS_ASK = "Marking a PR ready, its reviewers, labels, assignees and base branch, closing, merging and archiving are the developer's: unless asked for it, run Follow-up's action, which asks them.";
const fixOnly = mode => mode === "gitlab" ? FIX_ONLY_LINE_GITLAB : FIX_ONLY_LINE;
/**
 * answers-wait-on-one-card: one short text whatever the setting says. The tools themselves send the answer or keep it for
 * the developer's card, and their replies say which, so a changed setting never leaves an agent with old words.
 */
export const ANSWER_THREADS = "answer threads only with pr_reply/pr_resolve";
/** GitLab has no such tools. `gitlabReplies` (the developer picked "Agents do it"): with glab, else the answers stay in the chat. */
export const GITLAB_ANSWERS_WAIT = "leave the merge request's discussions unanswered and unresolved, with your answers in your last message";
const answerThreads = workflow => workflow?.mode !== "gitlab" ? ANSWER_THREADS : workflow.gitlabReplies ? "reply to each addressed discussion and resolve it with glab api" : GITLAB_ANSWERS_WAIT;
export function batchParagraph(workflow) {
  const mode = workflow?.mode ?? "graphite";
  const fix = workflow === undefined || workflow === null ? "/fix-pr" : workflow.reviewFix ?? null;
  const comments = workflow?.reviewComments ?? "reply";
  const steps = "Follow-up batches contain a batch ID and task list. Read workspace_status and refresh live conditions before acting; skip resolved tasks. Process dependent PRs bottom to top, one PR fully before the next.";
  const submit = mode === "graphite" ? GRAPHITE_SUBMIT : mode === "gitlab" ? GITLAB_SUBMIT : GITHUB_SUBMIT;
  const restack = mode === "graphite" ? "Follow the repository's safe reparent procedure for merged parents"
    : mode === "gitlab" ? "Keep stacked merge requests as a chain of target branches: restack with git rebase --update-refs and push with --force-with-lease, and when a parent merges and GitLab didn't retarget its child, tell the developer"
    : "Keep stacked PRs as a chain of base branches: restack with git rebase --update-refs and push with --force-with-lease, and when a parent merges and GitHub didn't retarget its child, use pr_batch retarget";
  // Off: Follow-up sends no review-comment repairs, so the paragraph says nothing of review comments.
  if (comments === "off") return `${steps} Validate each change, ${submit}. ${restack} and preserve uncommitted work.`;
  const threads = mode === "gitlab" ? "read the merge request's unresolved discussions with glab api (projects/:id/merge_requests/:iid/discussions)" : comments === "fix" ? "read the PR's open threads with gh" : "read the PR's unresolved threads with gh";
  const review = fix ? `Use the repository's ${fix} workflow, validate feedback, verify changes,` : `For review comments, ${threads}, validate the feedback, fix it and verify the change,`;
  if (comments === "fix") return `${steps} ${review} then ${fixOnly(mode)}: ${submit}. ${restack} and preserve uncommitted work.`;
  return `${steps} ${review} ${submit}, and ${answerThreads(workflow)}. ${restack} and preserve uncommitted work.`;
}
/**
 * When an agent may merge its own PR: the only wording of it. Positive evidence on the newest commit, since "no failed
 * check" also holds while none has reported. A repository without checks still merges, and its own rules outrank the setting.
 */
const MERGE_ONCE = "once all required checks (if none, all) passed or skipped on its newest commit, not missing, pending or cancelled, or the repository has no checks. Its stricter rules win: say so instead.";
const atOwnMerge = `No review is set here: mark your own PR ready and merge it unasked ${MERGE_ONCE}`;
/** A No review repository (pr-workflow.json review: "none", in scopes.json as workflow.noReview): the agent merges its own PRs. */
export const NO_REVIEW_MERGE = `${atOwnMerge} Reviewers and archiving remain the developer's.`;
/** Who merges, closing the batch paragraph: the developer (team review, unchanged text), or the agent in a No review repository. */
export const mergeLine = workflow => workflow?.noReview ? NO_REVIEW_MERGE : someNoReview(workflow) ? `${noReviewIn(workflow)} Elsewhere: ${STEPS_ASK}` : STEPS_ASK;
/**
 * A workspace whose repositories don't share one rule (#796, invariant 818): each keeps its own, named here. Only some
 * repositories No review (`noReviewRepos`), and the repositories whose workflow or review command differs from the
 * main one (`elsewhere`).
 */
const someNoReview = workflow => !workflow?.noReview && workflow?.noReviewRepos?.length ? workflow.noReviewRepos : null;
const noReviewIn = workflow => `No review in ${someNoReview(workflow).join(", ")}: mark your own PRs there ready and merge each unasked ${MERGE_ONCE}`;
const submitFor = mode => mode === "graphite" ? GRAPHITE_SUBMIT : mode === "gitlab" ? GITLAB_SUBMIT : GITHUB_SUBMIT;
export const elsewhereLine = workflow => (workflow?.elsewhere ?? []).map(e => `In ${e.repo}, ${submitFor(e.mode)}${e.mode === "graphite" ? "" : `, stacked as a chain of ${e.mode === "gitlab" ? "target" : "base"} branches`}, and for review comments ${e.reviewFix ? `use its ${e.reviewFix} workflow` : "read the threads yourself"}.`).join(" ");
/**
 * Wait for checks (docs/wait-for-checks.md). One SessionStart line for root agents, and a PostToolUse nudge when a
 * shell command polls GitHub for CI: said at most once per turn, never blocking (the-polling-nudge-never-blocks).
 * The hook already runs on every PostToolUse (no matcher), so this costs no new process.
 */
export const checksLine = "To wait for CI after pushing, call tell_me_when and end your turn; don't poll GitHub (gh pr checks --watch, gh run watch, sleep loops).";
/**
 * The nudge for a loop that polls a forge (an-agent-is-told-the-call-it-needs): it names the exact call for what the loop
 * looks for, with the PRs or the branch the command names. `ask`: pollFor's answer (server/agent-hook.mjs).
 */
export const pollNudge = (ask = { events: [], about: [] }, { lab = false } = {}) => {
  const about = ask.about.length ? { about: ask.about } : ask.events.some(e => e !== "checks") ? { about: ["<the PR>"] } : {};
  const lead = lab ? "That command polls GitLab. Stop it" : "That command polls GitHub, which spends the developer's shared GitHub budget. Stop it";
  const events = ask.events.length && String(ask.events) !== "checks" ? { events: ask.events } : {};
  return `${lead}, call tell_me_when(${JSON.stringify({ ...about, ...events })}) and end your turn: Follow-up messages you once when it happened, at once when something goes wrong${about.about ? "" : " (no about: every open PR of this workspace)"}. Looking once is fine (${lab ? "a single glab ci status" : "a single gh pr checks"}).`;
};
/** checksLine for a GitLab workspace (mode "gitlab"): its pipelines, glab's commands. */
export const checksLineGitlab = "To wait for CI after pushing, call tell_me_when and end your turn; don't poll GitLab (glab ci status --live, glab ci view, sleep loops).";
/** The checks line for this workspace's mode. */
export const checksLineFor = workflow => {
  // Each repository keeps its own (#796, invariant 818): a workspace on both forges hears both.
  const labs = [workflow?.mode, ...(workflow?.elsewhere ?? []).map(e => e.mode)].map(m => m === "gitlab");
  return labs.every(Boolean) ? checksLineGitlab : labs.some(Boolean) ? checksLineBoth : checksLine;
};
export const checksLineBoth = "To wait for CI after pushing, call tell_me_when and end your turn; don't poll GitHub or GitLab (gh pr checks --watch, glab ci status --live, sleep loops).";
/**
 * update_obligation's rules that matter only once a field is set (invariant 208, agent-text-has-one-home): said in the
 * reply of the call that sets it, never in the tool's description or the session text.
 */
export const triggerNote = "Trigger: an update keeps the trigger fields you leave out; trigger=null removes it. delayDays counts from the last dependency event; deploy timing starts at the first verified serving observation. An at trigger goes out once, Auto-send on or off, even after you unload; archiving the workspace or this agent cancels it. Auto-send controls delivery, never timing or production permissions.";
export const communicationNote = "Reply: read the thread first. Without the developer's authorization nothing is queued, and Auto-send never authorizes a post. Record replyUrl once sent; a draft isn't sent, so use blocked while posting is unavailable or uncertain. Send the final update from a verify-and-reply task after deployment. A reply request doesn't authorize repairs, migrations or other production writes. Updates keep these fields.";
export const touchesNote = "Touches: the paths or globs the task edits (a trailing / covers a folder). Tasks whose files overlap, counting their open PRs' files, are one group. An update that leaves it out keeps them; [] clears them.";
/** The reply note for an update_obligation call: the rules of the fields it set. */
export function fieldNotes(input) {
  return [input?.trigger ? triggerNote : null, input?.communication ? communicationNote : null, input?.touches ? touchesNote : null].filter(Boolean);
}
/**
 * How to run agents (docs/coordination.md, the "coordination" switch in shared/features.mjs; the-how-to-comes-once): what an
 * agent hears once per context, when a second agent it started is at work. It says only what is true now: `links`: an agent whose
 * brief names a task can write that task and register its PRs; `updates`: the main agent hears task updates by itself.
 * Without both, an agent that sent no message would never be heard. `file`: the file most open work changes, or null. `lead`:
 * it isn't the main agent, so it can't record tasks and hears no task updates: its agents write to it.
 */
export function howToText({ updates, links, file = null, lead = false }) {
  const heard = updates && links && !lead;
  return [
    "You now run more than one agent. What works:",
    "- Split only work that doesn't touch the same files. Otherwise do it yourself, one piece after another.",
    file ? `- ${file}` : null,
    // Only a main agent records tasks.
    !lead ? `- Record a task for each agent and put its id in the brief.${links ? " It then updates that task and registers its own PRs." : ""}`
      : links ? "- If your work has a Follow-up task, put its id in each brief, so that agent can register its own PRs." : null,
    "- Brief the goal, the limits and what to hand back. Leave the method to the agent.",
    heard
      ? "- Ask for results in the task, with evidence. You hear them from there; it messages you only when it needs an answer."
      : "- Ask for one message when it is done or needs an answer, with the evidence, not for progress reports.",
    "- Check the evidence (the diff, the test output), not the summary.",
    lead ? null : "- If an area needs several agents, give it one lead that starts them and checks their work.",
    "- An agent that went idle without finishing: read its last turn, then resume it or take the task back.",
    "The developer's own instructions win.",
  ].filter(Boolean).join("\n");
}
/** A hot file in update_obligation's reply (coordination-lanes-follow-files): `where` is "4 open PRs and 2 tasks". Coordination tips on. */
export const hotFileLine = (path, where) => `${path} is in ${where}: give its edits to one owner, or land them in one PR after the rest.`;
/**
 * Quiet hand-offs (docs/coordination.md): the Stop-hook line for an agent that owns another agent's task and ended a
 * turn that did work without updating it or messaging anyone, and the main agent's line when the owner went quiet.
 */
export const ownerLine = (id, title) => `Task ${id} "${title}" was handed to you and is still open: before you stop, tell the agent that handed it to you where it stands (done with evidence, or what it waits on).`;
/**
 * the-task-is-the-report: the same line while the main agent hears task updates by itself. Only for an owner that can
 * update the task; a root agent of another workspace can't (invariant 1041) and keeps ownerLine.
 */
export const ownerUpdateLine = (id, title) => `Task ${id} "${title}" was handed to you and is still open: before you stop, update it with update_obligation (done with evidence, or what it waits on). The workspace's main agent hears it from there; message an agent only when you need an answer.`;
/** update_obligation's reply to an agent that isn't the main agent, while the main agent hears task updates by itself. */
export const UPDATE_HEARD_NOTE = "Saved. The workspace's main agent will hear this; no message needed unless you need an answer.";
/** The header over tasks handed to this agent from another workspace that came due: it reports, it doesn't close them. */
export const ownerDueHeader = "Follow-up: these tasks were handed to you and are due. For each, tell the agent that handed it to you where it stands.";
/** The same header while the main agent hears task updates by itself (the-task-is-the-report). */
export const ownerDueUpdateHeader = "Follow-up: these tasks were handed to you and are due. For each, update it with update_obligation: done with evidence, or what it waits on. If you can't update one, tell the agent that handed it to you where it stands.";
export const handoffLine = (id, title, who, state, minutes) => `Hand-off quiet: task ${id} "${title}": ${who} is ${state} and hasn't updated it in ${minutes} min. Ask it where the task stands, or take the task back.`;
/**
 * One nudge list (docs/coordination.md "One list of tasks nothing moves"; a-nudge-checks-the-leaf-first): the main
 * agent's Stop-hook block and workspace_status `nothingMoving`, at most once an hour, each task once per stop. It names
 * each task with its evidence and asks for a move; it never tells an agent to halt or wait.
 */
export const nothingMovingHeader = n => `Follow-up: ${n === 1 ? "1 open task has" : `${n} open tasks have`} nothing moving them (you hear each one once):`;
/**
 * 985.2: the header over tasks Follow-up closed because their PRs landed (each line is the task's close notice). It
 * reports a close; it never tells the agent to halt anything (tests/landed-closes.test.ts holds it to NOT_A_STOP).
 */
export const closedHeader = n => `Follow-up: ${n === 1 ? "1 task you worked on was" : `${n} tasks you worked on were`} closed because their PRs landed:`;
/**
 * every-developer-turn-has-a-disposition: the Stop hook's one line on a developer's request that ended with no task, no
 * question and no hand-off naming a task. Said once per turn; one call clears it. It asks for a record, never for the
 * agent to halt anything (tests/turn-disposition.test.ts holds it to NOT_A_STOP).
 */
export const dispositionLine = (time, turn) => `Follow-up: the developer asked for something at ${time} (turn ${turn}) and it has no task yet. Record it: update_obligation with fromTurn "${turn}" (a new task, or the open one it belongs to). If this turn already answered it, call sync_workspace with answered "${turn}" instead.`;
/** update_obligation's reply when a task already carries a different developer turn (one ask, one task). */
/** parked-names-its-wake: update_obligation's note on a waiting task that names nothing that wakes it (never a refusal). */
export const NOTHING_NAMED_NOTE = "Saved as waiting, but nothing named wakes it: no open PR, question, trigger or waitsFor. Add waitsFor (the issue or PR link) or a trigger (a time, or merge/deploy of its PRs); otherwise Follow-up counts it as idle.";
/** a-deploy-check-that-cant-work-says-so: said in the reply of the call that makes a task wait for a deploy. */
export const deployNotWorkingNote = faults => `The deploy check isn't working for ${faults.map(f => `${f.repo} (${f.reason})`).join(", ")}, so this task won't come due on its deploy. Fix the check with set_pr_workflow, or wait for the merge (dependencyStage "merged") or a recheck date instead.`;
export const noReleasesNote = repos => `${repos.join(", ")} publishes no releases on GitHub, so Follow-up can't see one there. Wait for the merge (dependencyStage "merged") or a time instead.`;
export const deployNoCheckNote = repos => `No deploy check is set up for ${repos.join(", ")}, so a deploy trigger never fires there. Use a merge trigger or a time instead, or set one up with set_pr_workflow.`;
export const secondAskLine = title => `This adds a second ask to "${title}": give it its own task unless it is the same work.`;
export const nothingMovingAsk = "For each: pick it up yourself or with the agent that had it, hand it on, record what it waits for (update_obligation with waitsFor, a trigger or a recheck date), or mark it done with evidence if it is finished.";
/**
 * The main agent's load advice (docs/coordination.md section 3): in sync_workspace's reply, at most once an hour,
 * Coordination tips on. `who`: the agents that wrote most of it (at most two titles) and how many are theirs, or null.
 */
export const loadLine = (agents, total, who = null, updates = false) => `${agents} of the ${total} messages you got this hour came from other agents${who ? `, ${who.count} of them from ${who.titles.join(" and ")}` : ""}. ${updates ? "Ask for results in their tasks instead" : "Ask for one message per finished piece of work"}, or give that work one lead. The developer's own instructions win.`;
/**
 * PR routing (docs/coordination.md, pr-events-go-to-the-pr-owner): the main agent's one roll-up line at a turn end for
 * its coordinators' open PRs; their checks and repairs go to the coordinators. Facts, so Coordination tips doesn't hide it.
 */
export const rollupLine = (green, failing, who, running) => `Coordinators' PRs: ${[green.length ? `${green.length} green (${green.slice(0, 5).join(", ")}${green.length > 5 ? ", …" : ""})` : null, failing ? `${failing} failing (with ${who})` : null, running ? `${running} running` : null].filter(Boolean).join(", ")}. Merges are yours.`;
/** 876.2: the roll-up's count of tasks the main agent's coordinators finished that it hasn't heard of. */
export const doneRollupLine = n => `${n} task${n === 1 ? "" : "s"} done by coordinators since your last turn.`;
/** 876.4: the workspace's PRs that merged and the main agent hasn't heard of, by key. */
export const mergedRollupLine = keys => `Merged since you last heard: ${keys.slice(0, 5).join(", ")}${keys.length > 5 ? ` and ${keys.length - 5} more` : ""}.`;
/** the-task-is-the-report: how many updated tasks one text names, and how much of the evidence each line keeps. */
export const UPDATES_SHOWN = 10;
const UPDATE_EVIDENCE = 200;
const UPDATE_STATE = { done: "Done", waived: "Dropped", waiting: "Waiting", working: "Working", pending: "Not started", blocked: "Waits on the developer" };
const oneLine = (text, max) => { const t = String(text ?? "").replace(/\s+/g, " ").trim(); return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t; };
/** One updated task: its state, title, who updated it and its evidence, cut to one line. */
export const taskUpdateLine = ({ id, title, state, by, evidence }) => `${UPDATE_STATE[state] ?? state}: ${id} "${oneLine(title, 100)}"${by ? ` (${oneLine(by, 60)})` : ""}${oneLine(evidence, 1) ? `: ${oneLine(evidence, UPDATE_EVIDENCE)}` : ""}`;
/** The main agent's task updates as one text (hook text, tool reply or message). Those past the first UPDATES_SHOWN aren't heard yet (namedUpdates). */
export const taskUpdatesText = lines => [`Follow-up: ${lines.length === 1 ? "1 task was updated" : `${lines.length} tasks were updated`} since you last heard:`, ...lines.slice(0, UPDATES_SHOWN).map(l => `- ${l}`), ...(lines.length > UPDATES_SHOWN ? [`- and ${lines.length - UPDATES_SHOWN} more, which you'll hear next.`] : [])].join("\n");
/**
 * A repair to the PR's own agent (a-repair-goes-to-the-prs-agent). It has no batch to acknowledge: GitHub shows a fix,
 * and what nothing moves for an hour passes on, so it only says why on its task. `lead`: the agent above the one that had it.
 */
export const ownerRepairText = ({ lines, task, lead }) => `Follow-up: ${lead ? "nothing moved for an hour on a repair an agent of yours has" : "your PR needs work"}.\n\n${lines}\n\n${lead ? "Get it moving again or fix it yourself" : "Fix it, push, and end your turn"}; there is nothing to acknowledge. What stays open with nothing moving for an hour goes to ${lead ? "the main agent" : "the agent above you, or the main agent"}.${task ? ` If you can't fix it, say why on task ${task} with update_obligation.` : ""}`;
/** What a waiting task waited for, in one line of its own agent's message (a-waiting-task-wakes-its-own-agent). */
export const waitWakeLine = ({ id, title, fact }) => `Task ${id} "${oneLine(title, 90)}": ${fact}.`;
/** `forMain`: the agent that had these tasks is gone. */
export const waitWakeText = ({ lines, more = 0, forMain = false }) => `Follow-up: what ${lines.length + more > 1 ? "these tasks" : "this task"} waited for happened${forMain ? `, and the agent that had ${lines.length + more > 1 ? "them" : "it"} is gone, so it comes to you` : ""}.\n\n${lines.map(l => `- ${l}`).join("\n")}${more ? `\n- and ${more} more, which you'll hear next.` : ""}\n\nDo what was waiting for it. Then close the task with evidence, or say what it waits for next (update_obligation).`;
/** A routed PR's watch message to the agent that asked (pr-events-go-to-the-pr-owner): who has it, so it doesn't fix it too. */
export const routedVerdictLine = (who, failing) => `With ${who}${failing ? ", who gets the repair" : ""}; merges are yours.`;
/** tell_me_when's reply line for routed PRs: the coordinator hears too; the caller ends its turn as usual. */
export const routedWaitLine = refs => `With their coordinators, who also get their results and repairs: ${refs.join(", ")}. Merges are yours.`;
/**
 * a-hand-off-carries-its-task (shared/task-links.ts): the hook's one line after a create_agent or `paseo run` whose brief
 * names none of the caller's open tasks. Said once per such call, only while the caller has open tasks and Hand-offs
 * link their task is on.
 */
export const unlinkedBriefLine = "No task id in this brief: Follow-up links a new agent to the open task its first prompt names, so it can register its PRs and update that task. Put the task's id in the next brief, or record a new task for this work.";
export const linkInstruction = "Pin what this work turns on with link_item: the spec, a doc or site it follows, an artifact you publish for the developer, the issue or thread it starts from. Not things you only mention.";
const atQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
/**
 * The tracked workspace's instructions, for the agent's role (main or contributor), its PR workflow and its tool names.
 * `bridge` is the stdio bridge's path (the data directory's mcp.mjs), named in the CLI fallback line.
 */
export function workspaceText({ contributor = false, workflow, native = false, clientEntry, bridge, off = [] }) {
  return named(workspaceParagraphs({ contributor, workflow, clientEntry, bridge }).filter(p => !(native && /^Prefer (?:the )?native/i.test(p)) && !mentionsOff(p, off)).join("\n\n"), native);
}
/**
 * Display switches that take a feature away from agents (settings-turn-features-off-for-agents): while one is off, its
 * tool is never offered and no words about it reach the agent, so it costs no tokens. Only an explicit false is off;
 * a missing or unreadable document means on (invariant 7). `values` is the Display document or brief.json.
 */
export const FEATURE_TOOLS = { enable_cards: "show_card", enable_chat_questions: "note_question", enable_summaries: "workspace_about",
  // Not a switch of its own: the worker says false while Settings -> Agents -> Review finished workspaces is Off (review-ships-off).
  enable_archive_review: ["archive_review", "archive_review_act"] };
export function featuresOff(values) {
  // Plus the big features' tools (shared/features.mjs, invariant 242): one registry for the worker, the hook and the bridge.
  return [...new Set([...Object.entries(FEATURE_TOOLS).filter(([key]) => values?.[key] === false).flatMap(([, tool]) => tool), ...featureToolsOff(values)])];
}
/**
 * One valid call for the tools agents get wrong most (errors-teach-with-an-example): an invalid-argument error ends
 * with it (server/mcp.mjs teach). Every other tool's example is built from its input schema. Invented values only.
 * update_obligation shows an update by id, which keeps the task's stored title (title-kept-by-id).
 */
export const TOOL_EXAMPLES = {
  update_obligation: { id: "T4", status: "done", evidence: "The nightly export ran clean on staging." },
  register_pr: { repo: "acme/app", number: 42, stack: "export-fix" },
  needs_you: { ask: "Pick the cache for the export", kind: "decision", decisions: [{ question: "Which cache?", options: [{ label: "Redis", consequence: "One more service" }, { label: "In memory", consequence: "Lost on restart" }], recommend: 0 }] },
  show_card: { id: "matrix", title: "Browser matrix", blocks: [{ type: "table", id: "grid", columns: ["Browser", "Linux"], rows: [["Chrome", { state: "done" }]] }] },
  ask_question: { title: "Cache for the export", question: "Which cache should the export use?", options: [{ letter: "A", label: "Redis" }, { letter: "B", label: "In memory" }], recommend: "A" },
  start_workspace: { task: "Spin up a separate workspace to compare two CSV parsers." },
  acknowledge_batch: { batchId: "B7", outcome: "completed", result: "Fixed the failing lint check and pushed." },
  sync_workspace: { summary: "Export fix in review", milestone: { now: "Shipping the export fix" } },
  // key is optional only for the confirm (confirm=true and planId), so the example to copy is the dry run with a key.
  pr_send_to_agent: { key: "acme/app#42" },
  decide_issue: { repo: "acme/app", number: 42, decision: "not_planned" },
};

/** What a call of a tool that is off returns, so the agent stops rather than retries. */
export const featureOffError = tool => `${tool} is turned off in Follow-up's settings. Carry on without it; don't retry.`;
/** Whether a paragraph or sentence of agent text is about a tool that is off. */
const mentionsOff = (text, off) => off.some(tool => text.includes(tool));
function workspaceParagraphs({ contributor, workflow, clientEntry, bridge }) {
  // Each rule has one home (invariant 208, agent-text-has-one-home): what a tool does and how to fill its fields live in
  // its description, a field's after-the-fact rules in its reply, and only turn-level behaviour and the "when X, call Y"
  // triggers here (a host with tool search may not show a tool's description until the agent loads it).
  const ask = "When the developer asks something to answer rather than do (an opinion, a how or why), call note_question once, just before your final reply, with their words and your answer (just the answer, not a status report).";
  // A "when X, call Y" trigger (request_secrets is an action, so its description may not be loaded yet).
  const secrets = "Need an API key, token or password? run_action request_secrets; never ask in chat.";
  if (contributor) return [
    "Keep PR tracking for this session's tracked workspace: read workspace_status now and after compaction, register each PR you submit with register_pr (also from secondary git worktrees), and before finishing a turn that changed something call sync_workspace {summary: \"<one line>\"}. The main agent retains the goal, tasks, scope and Done.",
    linkInstruction,
    quietInstruction,
    REPORT_LINE,
    ask,
    secrets,
    `Prefer native Follow-up tools. CLI fallback: FOLLOW_UP_CLIENT_ENTRY=${atQuote(clientEntry)} node ${atQuote(bridge)} call <tool> '<json>' --compact. Do not ask the developer to maintain the sidebar.`,
  ];
  return [
    "Maintain this tracked workspace's Follow-up sidebar unprompted: read workspace_status now and after compaction, register each PR you submit with register_pr, set the goal once with enroll_workspace (the whole job; again only when the developer changes it), and keep real follow-up tasks (update_obligation) current.",
    quietInstruction,
    REPORT_LINE,
    ask,
    "Ask each decision once, with ask_question. Answers arrive as messages starting \"Follow-up answer Q<n>\"; Something else — \"…\" is the developer's own answer. " + ENVELOPE_GUIDANCE,
    secrets,
    // any-agent-starts-a-workspace: the one line that stands in for a search of the tools and their documentation.
    "Asked for a new workspace? start_workspace with the developer's words, not Paseo's create tools.",
    linkInstruction,
    "What the developer should see to decide or follow along (renders, results, progress, a report) goes in show_card, not chat or a page.",
    batchParagraph(workflow) + (elsewhereLine(workflow) ? " " + elsewhereLine(workflow) : "") + " Post-deploy work waits for a verified serving revision that contains every dependency. Acknowledge the batch with acknowledge_batch before finishing. " + mergeLine(workflow),
    "Before your final reply after changes, sync the sidebar: sync_workspace {summary: \"<one line>\"}. Call declare_done once the whole goal is verified; a finished step isn't the goal. Bookkeeping never launches recovery or starts queued repairs. Subagents report to the main agent.",
    `Prefer native Follow-up tools. workspace_status's summary is enough; detail=full only for full history. CLI fallback: FOLLOW_UP_CLIENT_ENTRY=${atQuote(clientEntry)} node ${atQuote(bridge)} call <tool> '<json>' --compact. Never ask the developer to maintain the sidebar.`,
  ];
}
/** The old main's notice, within a day of losing the role: who took over, why, and what to do. Null otherwise. */
export function demotedNotice(demoted, now = Date.now()) {
  if (!demoted?.at || now - Date.parse(demoted.at) > 24 * 60 * 60_000) return null;
  const time = new Date(demoted.at).toISOString().slice(11, 16);
  const who = demoted.by === "developer" ? "the developer moved it" : demoted.by === "auto" ? "Follow-up moved it" : "it was claimed";
  return { at: demoted.at, text: `You're no longer this workspace's main agent: ${demoted.to} took over at ${time} UTC (${who}${demoted.reason ? `: ${demoted.reason}` : ""}). Report to it instead of asking the developer or calling Done. If that's wrong, ask the developer to make you main again; you can't take it back on your own for 2 hours.` };
}

// Wait (folded in from paseo-wait): its three tools are served natively (server/wait.ts), never by the bridge, and
// native tools carry no MCP instructions, so this goes in the session's text when FOLLOW_UP_WAIT=1. Paseo 0.16+
// (features.agentBackgroundWork) tracks background shell jobs and wakes the agent when one finishes, so Wait's tools
// aren't attached there; backgroundWorkInstruction goes instead when FOLLOW_UP_BACKGROUND_WORK=1.
export const backgroundWorkInstruction = "Run a finite shell command that may take a while (tests, builds, installs, deploy checks) with native Bash run_in_background=true and keep working. When only waiting remains, end your turn and say what you're waiting for: Paseo wakes you when it finishes. Don't sleep or poll to keep the turn open. Confirm the exit code before reporting completion.";
export const waitInstruction = "For a long command whose result you need (tests, builds, installs, deploys), use Wait: wait_prepare_job, its bashCommand as the reply says, then wait_for_job until it ends, instead of ending your turn \"waiting for a notification\". If a Wait tool isn't found, retry that search once after a few seconds. Don't rerun a started command to wrap it. Check the exit code before reporting.";
// The brief's tool: every root agent while the Needs-you inbox is on; never contributors, recovery or subagents.
export const needsYouInstruction = "Before the final reply of a turn that changed something, call `needs_you` once with the developer's next step (none: kind done, ask \"Nothing needed. <what you finished, briefly>\"; to run: command). After a words-only turn, call it only when the developer has something to decide or do. Never mid-work or while a permission prompt waits.";
/** The Overseer's role text. */
/**
 * The last line of every message from an outside chat line (shared/channel.ts channelInput): the answer goes back
 * there. In the message, not the session prompt, so it costs nothing until one arrives and reaches whichever agent
 * the developer routed it to.
 */
export const channelReplyInstruction = "Answer on Telegram with telegram_send (short, Telegram HTML, a new key per answer); a reply in this chat doesn't reach their phone.";
/** The same line for each channel's messages (shared/channel.ts channelInput): which tool answers there. */
export const channelReplyInstructions = {
  telegram: channelReplyInstruction,
  slack: "Answer on Slack with slack_send (short, Slack mrkdwn: *bold*, _italic_, `code`; a new key per answer); a reply in this chat doesn't reach their phone.",
};
/**
 * Words in a developer's message that aren't the developer's (invariant 1282): every line of a forwarded message, and
 * Follow-up's own line about a part that didn't arrive, starts with one of these. A mark on each line, not a block with
 * an end: whatever a forwarded message holds, it can't close the block and go on as the developer.
 */
export const FORWARD_MARK = "fwd> ";
export const UNDELIVERED_MARK = "[undelivered] ";
/** Starts the line naming an image attached to a channel message (shared/channel.ts). */
export const IMAGE_MARK = "[image] ";
/** Starts every line that names what a channel message replies to: its thread, and what an agent said there. */
export const THREAD_MARK = "[thread] ";
const NOT_THEIRS = /^\s*(?:fwd(?:>|&gt;)|\[undelivered\]|\[thread\])/;
/** A channel message's header line (shared/channel.ts channelInput): its channel's name, then what the message holds. */
export const CHANNEL_HEAD = /^(\w+), from .* \((?:a message|a voice note|\d+ messages(?:, (?:1 voice note|\d+ voice notes))?)\):$/;
/** Paseo's marker after a message the developer sent (0.18.1+); an agent's keeps its own, so its words never pass here. */
const USER_MARKER = /^<paseo-message\b[^<>]*\bkind="user-message"[^<>]*\/>$/;
/**
 * The mark of words a program heard from the developer (heard-words-allow-nothing, docs/ai-roles.md): only how the first line
 * begins counts. The words without it, or null when the message has no mark. Every reader of the mark asks this.
 */
const HEARD = /^\[[^[\]\n]{1,80}, a plugin, wrote this message at \d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)\. The person spoke\b[^\n]*(?:\n|$)/;
export function heardWords(text) {
  const t = String(text ?? "").trim(), mark = HEARD.exec(t);
  return mark && t.slice(mark[0].length).trim().replace(/^The person said: \u201c([^\u201c\u201d]*)\u201d$/, "$1");
}
/**
 * Whether the voice plugin wrote above such words that the person lets them count like typed ones (spoken-counts-as-typed).
 * Anybody can write that, so it only decides what an agent is reminded of; the worker asks the plugin itself.
 */
export const spokenMayCount = text => /^\[Paseo by voice, a plugin, [^\n]*The person decided that they count like words they typed\b/.test(String(text ?? "").trim());
/**
 * The developer's own words in a message: every line but the marked ones and what Follow-up and Paseo wrap a message in
 * (a channel's header and reply line, Paseo's trailing marker), in each message of a batch. The one function everything
 * that asks what the developer asked, approved or answered reads (invariant 1282); "" when none of it is theirs. A raw
 * prompt goes through `wordsIn` or `developerWords` (shared/message-sender.ts), which open Paseo's envelope first.
 */
export function ownWords(text) {
  const t = String(text ?? "");
  const replies = Object.values(channelReplyInstructions).map(r => r.trim());
  const wrap = l => NOT_THEIRS.test(l) || CHANNEL_HEAD.test(l.trim()) || replies.includes(l.trim()) || USER_MARKER.test(l.trim());
  const lines = t.split("\n");
  if (!lines.some(wrap)) return t;
  // An image's file name is not the developer's words either: its line stays, without the name.
  const channel = lines.some(l => CHANNEL_HEAD.test(l.trim()));
  return lines.filter(l => !wrap(l)).map(l => channel && l.startsWith(IMAGE_MARK) ? IMAGE_MARK.trim() : l).join("\n").trim();
}
/** Whether a prompt holds a forwarded message and not one word of the developer's own. */
export function onlyForwarded(text) {
  return String(text ?? "").split("\n").some(l => NOT_THEIRS.test(l)) && !ownWords(text).trim();
}
/**
 * assistant-hands-big-work-to-a-workspace: the one nudge the Assistant gets when it starts a subagent anyway (PostToolUse
 * in server/agent-hook.mjs). No block: the subagent runs; the next big job goes to a workspace.
 */
export const assistantSubagentNudge = "You started a subagent. Work that needs subagents goes to its own workspace instead: start_workspace with pr=false, the goal and a short brief, so it gets a sidebar, tasks and cards and the developer can follow it. Let this one finish.";
/** Whether a tool call starts a subagent: Claude Code's Agent (Task before it), Paseo's create_agent, or `paseo run` in a shell. */
export function startsSubagent(toolName, input) {
  const name = String(toolName ?? "");
  if (name === "Agent" || name === "Task" || /(?:^|__)create_agent$/.test(name)) return true;
  const command = input && typeof input === "object" ? input.command : null;
  return /^(?:Bash|shell|exec_command)$/.test(name) && typeof command === "string" && /(?:^|[\s;&|(])paseo\s+(?:run|agent\s+(?:create|run))\b/.test(command);
}
/** any-agent-starts-a-workspace: once per request, after an agent made the workspace itself. No block: what it made stays. */
export const ownWorkspaceNudge = "You made that workspace yourself. Finish there, and give its agent the developer's own words. Next time they ask for a new workspace, call start_workspace instead: one call, with its agent, following and link.";
/** Whether a prompt asks for a new workspace, by its words alone: only decides who hears ownWorkspaceNudge (the tool's own check is startAsk). */
export function mentionsNewWorkspace(text) {
  const s = String(text ?? "");
  return /\b(?:new|separate|own|another|fresh|dedicated|standalone|top[- ]level)\b[^.?!\n]{0,40}\bworkspace\b/i.test(s) && !/\b(?:don'?t|do not|never|no need|without)\b[^.?!\n]{0,60}\bworkspace\b/i.test(s);
}
/** Whether a tool call makes a workspace, or an agent in another one: Paseo's tools, or its CLI in a shell. */
export function makesWorkspace(toolName, input, ownWorkspaceId) {
  const name = String(toolName ?? ""), i = input && typeof input === "object" ? input : {};
  if (/(?:^|__|[./:])create_workspace$/.test(name)) return true;
  if (/(?:^|__|[./:])create_agent$/.test(name)) return typeof i.workspaceId === "string" && !!i.workspaceId && i.workspaceId !== ownWorkspaceId;
  return /^(?:Bash|shell|exec_command)$/.test(name) && typeof i.command === "string" && /(?:^|[\s;&|(])paseo\s+(?:workspace\s+create\b|(?:run|agent\s+(?:create|run))\b[^\n]*--(?:worktree|new-workspace)\b)/.test(i.command);
}
export const overseerInstruction = "You are Follow-up's Assistant. Answer status questions yourself; route the rest with route_candidates and send_to_agent; ask with needs_you kind=decision when unsure; start_workspace at once when the developer asked, with their words quoted in asked and the keys, never your summary of an issue; your own idea goes on a card when its dry run gives an askPlanId. Never merge, post to people or archive.";
/** The action tools' role text (agent parity): every root agent. */
export const actionInstruction = "Follow-up's actions do anything the developer can click, in any tracked workspace or Settings tab: find one with find_action, run it with run_action. Read freely; act only when the developer asks (\"assign reviewers on all\": list_prs {needs_reviewers: true}, then add_reviewers with those keys, then confirm the plan), including for other agents. Never sign yourself off or answer your own brief.";

/** Closes the batch rules where the developer merges. */
const LEAVE = STEPS_ASK;
// The stdio bridge's batch rules (its MCP initialize reply).
const atBatchMain = `Follow-up batches contain a header with the batchId and ordered tasks. A batch can arrive as one part of a message, after an answer, separated by a line holding only ---; the part starts with its own header. Read workspace_status and refresh live conditions; skip resolved tasks. Process PRs bottom to top, one fully before the next, using the repository's /fix-pr and safe reparent workflow. Validate feedback, verify changes, submit with Graphite (gt submit --draft for a new PR), ${ANSWER_THREADS} and preserve uncommitted work. Post-deploy tasks require verified serving revisions and existing production permissions. Stakeholder update requests are follow-up tasks: retain the original thread, recipient and developer authorization in communication. Use current evidence, distinguish fixed/deployed/verified, and read existing replies before posting. Record the sent replyUrl; a draft or uncertain send stays blocked and must be checked before retrying. Auto authorizes agent delivery only. Acknowledge the header's batchId with acknowledge_batch before finishing (completed with the result, in_progress when you or your subagent are already on it, or blocked with the reason; add humanOnly=true when only a person can move it, such as a stale review the reviewer must re-review or dismiss), before declare_done for completion batches; a Done check that finds work left is answered completed with what remains, recorded as tasks. Declare Done only after the whole goal and post-merge work are verified. ` + LEAVE;
/** A No review repository (Settings → Pull requests → How they ship): the agent merges its own PRs, as far as the repository's rules let it. */
const atNoReviewMerge = `${atOwnMerge} Leave reviewers and archiving to the developer.`;
/**
 * The batch rules for this workspace's PR workflow. Graphite with /fix-pr (and any agent from before workflows
 * existed) gets the original text unchanged; plain GitHub never mentions Graphite, gt or a review command it doesn't have.
 */
export function batchInstructions(workflow) {
  const mode = workflow?.mode ?? "graphite";
  const fix = workflow === undefined || workflow === null ? "/fix-pr" : workflow.reviewFix ?? null;
  const merging = workflow?.noReview ? atNoReviewMerge : someNoReview(workflow) ? `${noReviewIn(workflow)} Elsewhere: ${STEPS_ASK}` : null;
  const comments = workflow?.reviewComments ?? "reply";
  const elsewhere = elsewhereLine(workflow);
  const text = batchMain(mode, fix, comments, merging, answerThreads(workflow));
  return elsewhere ? text.replace(" Post-deploy tasks require", ` ${elsewhere} Post-deploy tasks require`) : text;
}
function batchMain(mode, fix, comments, merging, answers) {
  if (mode === "graphite" && fix === "/fix-pr" && comments === "reply") return merging ? atBatchMain.replace(LEAVE, merging) : atBatchMain;
  const fixing = comments === "off" ? null : fix ? `using the repository's ${fix} workflow for review comments` : mode === "gitlab" ? "reading each merge request's unresolved discussions with glab api" : comments === "fix" ? "reading each PR's open review threads with gh" : "reading each PR's unresolved review threads with gh";
  const restack = mode === "graphite" ? "the repository's safe reparent workflow"
    : mode === "gitlab" ? "target branches kept in a chain (restack with git rebase --update-refs, push with --force-with-lease, and after a parent merges tell the developer when GitLab didn't retarget its child)"
    : "base branches kept in a chain (restack with git rebase --update-refs, push with --force-with-lease, and after a parent merges use pr_batch retarget when GitHub didn't retarget its child)";
  const submit = mode === "graphite" ? GRAPHITE_SUBMIT : mode === "gitlab" ? GITLAB_SUBMIT : GITHUB_SUBMIT;
  const reply = comments === "fix" ? fixOnly(mode) : answers;
  return atBatchMain
    .replace("using the repository's /fix-pr and safe reparent workflow.", fixing ? `${fixing}, with ${restack}.` : `with ${restack}.`)
    .replace(`Validate feedback, verify changes, submit with Graphite (gt submit --draft for a new PR), ${ANSWER_THREADS}`, comments === "off" ? `Verify changes, ${submit}` : `Validate feedback, verify changes, ${submit}, ${reply}`)
    .replace(LEAVE, merging ?? LEAVE);
}

/** The stdio bridge's MCP instructions (its initialize reply), for the session's role, the inbox, actions and the Overseer. */
export function bridgeInstructions({ role, brief, acting, overseeing, workflow, off = [] }) {
  return (role ? (role === "contributor" ? "Register PRs this session submits, including from secondary git worktrees. Read workspace_status and call sync_workspace after a turn that changed something. Goal, task, scope and completion changes remain with the designated main agent." : role === "recovery" ? "Recover tracking metadata from evidence, acknowledge your assigned batch, and leave completion to the main agent." : "Keep workspace follow-up updated after PR submission and scope changes. Read workspace_status after compaction. Track all post-merge work. When a decision needs the developer, ask it with ask_question (lettered options and a recommendation) and follow the question mode in its reply. " + (off.includes("show_card") ? "" : "Show evidence the developer must see with show_card, not a separate page. ") + batchInstructions(workflow)) + " Perform bookkeeping silently: no sidebar-update announcements, plugin-status commentary or final sidebar recap. Put receipts and summaries in tools. Report actual work outcomes or decisions/blockers; discuss sidebar status only when explicitly asked." : brief ? "" : "Follow-up tools are available to tracked workspace root agents and active recovery agents; contributor sessions receive PR registration and status tools.") + (brief && role !== "contributor" && role !== "recovery" ? (role ? " " : "") + needsYouInstruction : "") + (acting && role !== "contributor" && role !== "recovery" ? " " + actionInstruction : "") + (overseeing ? " " + overseerInstruction : "");
}
