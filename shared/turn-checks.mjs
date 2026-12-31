/**
 * The turn-end checks, decided once for every provider (one-turn-end-decision): the sync reminder after a turn that
 * changed something, the needs_you nudge after one too, and the due tasks. Two triggers run this one function: Claude Code's and
 * Codex's Stop hook (server/agent-hook.mjs, in the turn, free), and Paseo's turn-end event for every other provider
 * (server/turn-end.ts, one queued message). They differ only in what each can see, passed in as facts.
 *
 * Plain JS that imports only ./agent-text.mjs, so scripts/build.mjs can inline it into the hook (types:
 * turn-checks.d.mts). Internal helpers carry a `tc` prefix so the inlined copy can't collide with the file it lands in.
 */
import { UPDATES_SHOWN, closedHeader, doneRollupLine, mergedRollupLine, dueHeader, named, nothingMovingAsk, nothingMovingHeader, restartToolsLine, ownerDueHeader, ownerDueUpdateHeader, nudgeReasonFor, stillOpenLine, stopReason, syncBookkeeping, syncCall, turnEndPrefix } from "./agent-text.mjs";

import { toolsMissingLine } from "./agent-text.mjs";
const tcRecord = v => typeof v === "object" && v !== null && !Array.isArray(v);
const tcAsks = v => tcRecord(v) && typeof v.question === "string" && v.question.trim().length > 0 && Array.isArray(v.options) && v.options.length > 0;
/**
 * Another tool's ask to the developer (other-ask-tool-counts-as-asked): a question with choices, `{question, options[]}`
 * or `{questions: [{question, options[]}, …]}`, told by shape, never by tool name. A bare `question` with no choices is
 * a lookup (a docs or code search), not an ask.
 */
/**
 * A tool that only reads or loads tool schemas: calling it changes nothing, so it doesn't make a turn "changed"
 * (sync-only-after-a-changing-turn). A closed list: any other tool, Codex's code-mode exec included, counts as a change.
 */
export const READ_ONLY_TOOL = /^(ToolSearch|Read|Grep|Glob|LS|WebFetch|WebSearch|view_image)$/;
/**
 * Shell tools, by provider: Claude's Bash, Codex's shell and exec_command. Their call is judged by its command
 * (`readOnlyCommand`); typing into a running process (write_stdin) never is.
 */
const TC_SHELL = /^(bash|shell|exec_command|local_shell|shell_command)$/i;
/** Commands that only read, whatever their arguments, unless a flag below says otherwise. */
const TC_READERS = new Set(["cat", "head", "tail", "grep", "egrep", "fgrep", "rg", "ls", "wc", "find", "sed", "sort", "uniq", "cut", "tr", "jq", "diff", "stat", "file", "pwd", "echo", "printf", "which", "du", "df", "tree", "basename", "dirname", "realpath", "readlink", "date", "true", "nl", "column", "cd", "less", "more", "test", "["]);
/** Per command, what makes it write: find's actions, sed's in-place edit, sort's output file. */
const TC_WRITES = { find: /^-(?:exec|execdir|ok|okdir|delete|fprint\w*|fls)$/, sed: /^(?:-i\S*|--in-place\S*)$/, sort: /^(?:-o\S*|--output\S*)$/ };
const TC_GIT_READS = new Set(["log", "show", "diff", "status", "blame", "grep", "rev-parse", "ls-files", "ls-tree", "cat-file", "describe", "shortlog", "merge-base", "rev-list", "show-ref", "whatchanged"]);
const TC_GH_READS = /^(?:view|list|search|status|diff|checks)$/;
/** One segment of a command line (no pipes or chains left in it, quoted text removed): whether it only reads. */
function tcReads(segment) {
  const words = segment.trim().split(/\s+/).filter(Boolean);
  while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift();
  if (words[0] === "timeout" && /^\d+[smh]?$/.test(words[1] ?? "")) words.splice(0, 2);
  const [cmd, ...rest] = words;
  if (!cmd) return true;
  if (cmd === "git") {
    let i = 0; while (rest[i] === "-C" || rest[i] === "-c" || rest[i] === "--no-pager") i += rest[i] === "--no-pager" ? 1 : 2;
    const sub = rest[i]; const args = rest.slice(i + 1);
    if (TC_GIT_READS.has(sub)) return true;
    // `git branch` lists only with no name: a bare word creates one, -d/-m/-c change them.
    if (sub === "branch") return args.every(a => /^(?:-a|-r|-v|-vv|--all|--remotes|--list|--show-current|--merged|--no-merged|--contains|--sort=\S+|--format=\S+)$/.test(a));
    if (sub === "remote") return args.length === 0 || (args.length === 1 && args[0] === "-v");
    if (sub === "stash" || sub === "worktree" || sub === "tag") return args[0] === "list" || (sub === "tag" && args.length === 0);
    return false;
  }
  if (cmd === "gh") {
    const flagless = rest.filter(a => !a.startsWith("-"));
    if (flagless[0] === "search") return true;
    if (flagless[0] === "api") {
      // A GET only: no other method, and no field or input (either turns gh api into a POST).
      for (let i = 0; i < rest.length; i++) {
        const m = /^(?:-X|--method=?)(.*)$/.exec(rest[i]);
        if (m && (m[1] || rest[++i] || "").toUpperCase() !== "GET") return false;
        if (!m && /^(?:-f|-F|--field|--raw-field|--input)(?:=|$)/.test(rest[i])) return false;
      }
      return true;
    }
    return TC_GH_READS.test(flagless[1] ?? "");
  }
  if (cmd === "uniq") return rest.filter(a => !a.startsWith("-")).length <= 1;
  if (!TC_READERS.has(cmd)) return false;
  const writes = TC_WRITES[cmd];
  return !writes || !rest.some(a => writes.test(a));
}
/**
 * Whether a shell command only reads (a-read-only-shell-call-changes-nothing, invariant 420): every segment of its
 * pipes and chains is a known reader, and nothing in it writes or runs other code (a redirect to a file, a here-doc,
 * a command or process substitution). Anything not known for sure is a change.
 */
export function readOnlyCommand(command) {
  if (typeof command !== "string" || !command.trim() || command.length > 4000) return false;
  if (/`|\$\(|<\(|>\(|<<|\bxargs\b|\btee\b/.test(command)) return false;
  // Quoted text is an argument (a pattern, a jq filter), never a separator or a redirect.
  const bare = command.replace(/\\./g, "_").replace(/'[^']*'|"[^"]*"/g, "_");
  if (/['"]/.test(bare)) return false;
  const cleaned = bare.replace(/\d?>&\d/g, " ").replace(/&>\s*\/dev\/null|\d?>{1,2}\s*\/dev\/null/g, " ");
  if (/[>]/.test(cleaned)) return false;
  return cleaned.split(/\|\||&&|[|;&\n]/).every(tcReads);
}
/** The command a shell tool call runs: Bash's `command`, Codex's `cmd`, or the script in `["bash", "-lc", script]`. */
function tcCommandOf(input) {
  if (!input || typeof input !== "object") return null;
  const c = input.command ?? input.cmd;
  if (typeof c === "string") return c;
  if (Array.isArray(c) && c.every(x => typeof x === "string")) return /^(?:\/\S*\/)?(?:ba|z)?sh$/.test(c[0] ?? "") && /^-l?c$/.test(c[1] ?? "") && c.length === 3 ? c[2] : c.join(" ");
  return null;
}
/**
 * Whether a tool call changes nothing (sync-only-after-a-changing-turn): a reader by name (`READ_ONLY_TOOL`), or a shell
 * call whose command only reads (`readOnlyCommand`). The one rule for the Stop hook and the turn-end check.
 */
export function readOnlyCall(tool, input) {
  const name = String(tool ?? "");
  if (READ_ONLY_TOOL.test(name)) return true;
  return TC_SHELL.test(name) && readOnlyCommand(tcCommandOf(input));
}
export function isAskInput(input) {
  if (tcAsks(input)) return true;
  return tcRecord(input) && Array.isArray(input.questions) && input.questions.length > 0 && input.questions.every(tcAsks);
}

const tcSettled = s => s === "completed" || s === "failed" || s === "canceled";
/**
 * The turn's tool calls, one per call (a-turn-end-check-reads-only-its-turn): a timeline can carry the same call twice,
 * an unfinished copy read mid-turn and its finished copy, under one `callId`. The finished copy decides (else the
 * later one), so an ask that finished is never also counted as an unfinished call that changed something. Items
 * without a `callId` are their own call.
 */
export function turnCalls(items) {
  const calls = [];
  const at = new Map();
  for (const i of items ?? []) {
    if (!tcRecord(i) || i.type !== "tool_call") continue;
    const id = typeof i.callId === "string" && i.callId ? i.callId : null;
    const seen = id === null ? undefined : at.get(id);
    if (seen === undefined) { if (id !== null) at.set(id, calls.length); calls.push(i); continue; }
    if (!tcSettled(calls[seen].status) || tcSettled(i.status)) calls[seen] = i;
  }
  return calls;
}

/**
 * The due tasks to name at this turn end (due-by-fact): due entries whose time passed, not yet named twice for this
 * fact and revision and not within a day, oldest first, at most 3; and the receipt counting them.
 */
export function pickNudges(entries, receipt, now) {
  const next = { ...receipt };
  const lines = [];
  for (const e of [...entries].sort((x, y) => String(x.dueAt).localeCompare(String(y.dueAt)))) {
    if (lines.length >= 3 || Date.parse(e.dueAt) > now) continue;
    const r = receipt[e.id];
    const same = r && r.key === e.key && r.revision === e.revision;
    if (same && (r.count >= 2 || now - Date.parse(r.at) < 86_400_000)) continue;
    next[e.id] = { key: e.key, revision: e.revision, count: same ? r.count + 1 : 1, at: new Date(now).toISOString() };
    lines.push(e.line);
  }
  return { lines, receipt: next };
}

/**
 * One nudge list (a-nudge-checks-the-leaf-first): at most one list an hour (NOTHING_MOVING_EVERY_MS), each entry once
 * for its key (task + the moment nothing started moving it), at most NOTHING_MOVING_MAX lines; the rest wait for the
 * next hour. `receipt` is `{ at, said: { key: at } }`; said keys are kept NOTHING_MOVING_KEEP_MS so a task that leaves
 * the list and comes back with the same stop is never said twice. Pure.
 */
export const NOTHING_MOVING_EVERY_MS = 3_600_000;
export const NOTHING_MOVING_KEEP_MS = 7 * 86_400_000;
export const NOTHING_MOVING_MAX = 10;
export function pickNothingMoving(entries, receipt, now) {
  const said = tcRecord(receipt?.said) ? receipt.said : {};
  const last = typeof receipt?.at === "string" ? Date.parse(receipt.at) : NaN;
  if (!Array.isArray(entries) || !entries.length || Number.isFinite(last) && now - last < NOTHING_MOVING_EVERY_MS) return { lines: [], receipt: null };
  const fresh = entries.filter(e => tcRecord(e) && typeof e.key === "string" && typeof e.line === "string" && !Object.hasOwn(said, e.key)).slice(0, NOTHING_MOVING_MAX);
  if (!fresh.length) return { lines: [], receipt: null };
  const at = new Date(now).toISOString();
  const next = {};
  for (const [k, v] of Object.entries(said)) if (typeof v === "string" && now - Date.parse(v) < NOTHING_MOVING_KEEP_MS) next[k] = v;
  for (const e of fresh) next[e.key] = at;
  return { lines: fresh.map(e => e.line), receipt: { at, said: next } };
}
/**
 * 985.2 (a-close-notice-reaches-its-owner-without-waking-it): each task Follow-up closed that this agent owns or is linked
 * to, said once at its next turn end (any role; no hourly cap, a close is news for this agent). `receipt` is
 * `{ said: { key: at } }`, kept CLOSED_KEEP_MS. Nothing is sent to an idle agent: it hears this when it next runs. Pure.
 */
export const CLOSED_KEEP_MS = 3 * 86_400_000;
export function pickClosed(entries, receipt, now) {
  const said = tcRecord(receipt?.said) ? receipt.said : {};
  if (!Array.isArray(entries) || !entries.length) return { lines: [], receipt: null };
  const fresh = entries.filter(e => tcRecord(e) && typeof e.key === "string" && typeof e.line === "string" && !Object.hasOwn(said, e.key));
  if (!fresh.length) return { lines: [], receipt: null };
  const at = new Date(now).toISOString();
  const next = {};
  for (const [k, v] of Object.entries(said)) if (typeof v === "string" && now - Date.parse(v) < CLOSED_KEEP_MS) next[k] = v;
  for (const e of fresh) next[e.key] = at;
  return { lines: fresh.map(e => e.line), receipt: { said: next } };
}
/** The closes' block: a header and one line each. */
export const closedBlock = lines => `${closedHeader(lines.length)}\n${lines.map(l => `- ${l}`).join("\n")}`;

/** The list's block, named for the agent's tools. */
export const nothingMovingBlock = (lines, native) => `${nothingMovingHeader(lines.length)}\n${lines.map(l => `- ${l}`).join("\n")}\n${named(nothingMovingAsk, native)}`;

/**
 * What a turn end says, from facts either trigger can give. Pure.
 * - sync: a tracked agent (main or contributor) whose turn changed something it didn't sync_workspace after.
 * - nudge: after a turn that changed something (the work, a question, an answer, a task or batch, or a card the
 *   developer replied to; needs-you-only-after-a-changing-turn), a root agent that isn't a contributor (a tracked main,
 *   or a root agent outside any tracked workspace), with the inbox and its nudge on and no permission prompt showing, that didn't call needs_you this turn and didn't ask
 *   the developer through another tool. The same for every provider: the provider never decides it. The event trigger
 *   costs the agent a whole turn, so there it also needs a turn the developer started (`developerTurn`).
 * - due: the tracked agent's due tasks (pickNudges).
 * - stillOpen: questions the agent's card links that are still open after the developer wrote free text this turn
 *   (invariant 280); only for the agent that owns the card (a main or root agent), and the line names them. "card"
 *   (the card itself, no stored question) is dropped once the turn called needs_you (invariant 432).
 */
/**
 * The paths `git status --porcelain=v2 --branch` names (changed, renamed, unmerged, untracked), so a fingerprint can
 * add each one's size and mtime: the status alone doesn't change when an already-changed file changes again.
 */
export function statusPaths(text) {
  const paths = [];
  for (const line of String(text ?? "").split("\n")) {
    const skip = line.startsWith("1 ") ? 8 : line.startsWith("2 ") ? 9 : line.startsWith("u ") ? 10 : line.startsWith("? ") ? 1 : -1;
    if (skip < 0) continue;
    const parts = line.split(" ");
    paths.push(parts.slice(skip).join(" ").split("\t")[0]);
  }
  return paths.slice(0, 200);
}
/**
 * The working tree's fingerprint for a bookkeeping turn: git status with the branch line (a commit or push changes it),
 * plus each changed path's size and mtime. One implementation for the hook and the worker, which pass their own IO
 * (`exists`, `git` running `git status --porcelain=v2 --branch` in a directory, `stat`, `hash`, `dirname`, `join`).
 * Null without a checkout or git.
 */
export async function treeFingerprint(cwd, io) {
  if (typeof cwd !== "string" || !cwd) return null;
  let top = cwd;
  for (;;) { if (await io.exists(io.join(top, ".git"))) break; const up = io.dirname(top); if (up === top) return null; top = up; }
  const out = await io.git(top);
  if (typeof out !== "string") return null;
  const parts = [out];
  for (const p of statusPaths(out)) { const s = await io.stat(io.join(top, p)); parts.push(`${p} ${s?.size ?? "-"} ${s?.mtimeMs ?? "-"}`); }
  return io.hash(parts.join("\n"));
}
/**
 * a-bookkeeping-turn-asks-nothing: a turn that moved only the outside run's file (its ticket moves, activity,
 * deliverables, finish) changed nothing Follow-up follows. Told by the run file moving while the working tree's
 * fingerprint (status, branch, each changed path's size and mtime) stayed the same and no Follow-up tool ran; never by
 * tool names. A run file that didn't exist at the turn's start reads as RUN_ABSENT (runStat), so the turn that starts
 * the run counts too; facts that couldn't be read (a stat error other than absence, git unavailable) never do.
 */
export const RUN_ABSENT = /* @__PURE__ */ Object.freeze({ size: -1, mtimeMs: -1 });
/**
 * The tree print's git budget. A timeout or a git error is a fact unknown (tree null), so the turn is judged as it would
 * be without a run (the usual reminder), never as bookkeeping. Run with GIT_OPTIONAL_LOCKS=0: it never takes the index lock
 * in the developer's repo (git status's opportunistic index refresh), so it can't collide with the agent's own git.
 */
export const TREE_GIT_TIMEOUT_MS = 1000;
/** The run file's size and mtime; RUN_ABSENT when it doesn't exist; null when it couldn't be read. */
export async function runStat(file, stat) {
  try { const s = await stat(file); return { size: s.size, mtimeMs: s.mtimeMs }; }
  catch (error) { return error?.code === "ENOENT" ? RUN_ABSENT : null; }
}
export function bookkeepingTurn(before, after, followToolRan) {
  if (followToolRan || !before?.run || !after?.run || !before.tree || before.tree !== after.tree) return false;
  return before.run.size !== after.run.size || before.run.mtimeMs !== after.run.mtimeMs;
}
/**
 * coordination (docs/coordination.md): a tool call that tells another agent where work stands: update_obligation, or a
 * message to an agent (Paseo's send_agent_prompt, a `paseo send` shell call, Claude Code's SendMessage, send_to_agent).
 * A turn with one says nothing about the tasks it owns.
 */
export function isAgentReport(tool, input) {
  const name = String(tool ?? "");
  if (/update_obligation|send_agent_prompt|send_to_agent|^SendMessage$/i.test(name)) return true;
  const cmd = typeof input?.command === "string" ? input.command : typeof input?.cmd === "string" ? input.cmd : "";
  return /\bpaseo\s+(?:agent\s+)?send\b/.test(cmd) || /\bupdate_obligation\b/.test(cmd);
}

/**
 * The owner lines at a turn end (quiet-hand-offs-are-said-at-the-source): tasks handed to this agent that nobody
 * updated since the turn started, at most 3 a turn and each at most twice for the same last update. Pure.
 */
export function pickOwnerLines(tasks, receipt, startedAt, now) {
  const next = { ...receipt };
  const lines = [];
  for (const t of tasks) {
    if (lines.length >= 3) break;
    if (t.updatedAt && Date.parse(t.updatedAt) >= startedAt) continue;
    const key = `${t.workspaceId}:${t.id}`;
    const r = receipt[key];
    const same = r && r.updatedAt === (t.updatedAt ?? null);
    if (same && r.count >= 2) continue;
    next[key] = { updatedAt: t.updatedAt ?? null, count: same ? r.count + 1 : 1, at: new Date(now).toISOString() };
    lines.push(t.line);
  }
  return { lines, receipt: next };
}

/**
 * needs-you-only-after-a-changing-turn: a Follow-up call that changes what the developer's report says (an
 * ask_question, a record_answer, a task or batch update), under any spelling (native, bridge, run_action's action name),
 * told from the call's name and input text. One copy for the Stop hook and the turn-end event.
 */
export const REPORT_CALL = /(?<![a-z])(?:ask_question|record_answer|update_obligation|acknowledge_batch)(?![a-z])/;
export const reportCall = text => REPORT_CALL.test(String(text ?? ""));
/** A prompt that carries the developer's answer from a card ("Follow-up answer Q<n> …", alone or as an envelope's part): already recorded, so the card it answered is stale. */
export const answerPrompt = text => /(?:^|\n)Follow-up answer\b/.test(String(text ?? ""));

/**
 * Whether a prompt holds the developer's own words (issue #928, the open ask said at the turn's start): not another
 * agent's message or Paseo's own prompt (`<paseo-message …/>`, `<paseo-system>`), not Follow-up's own message (an
 * answer already recorded, a batch, a recovery, the hook's texts). A forward through the Assistant is the developer's. Pure.
 */
export const developerPrompt = text => {
  const t = String(text ?? "").trim();
  if (!t || /<paseo-(?:message|system)\b/.test(t)) return false;
  return !/^(?:Workspace )?Follow-up\b/.test(t);
};
export function turnEndDecision(f) {
  // an-explicit-off-is-respected: a session with Follow-up's tools off can't sync, file Needs you or record an answer,
  // and its prompt says so; every continuation below asks for one of those, so none is sent.
  if (f.toolsOff) return { sync: false, nudge: false, due: [], receipt: null, stillOpen: [], owner: { lines: [], due: [], receipt: null }, rollup: null, updates: [], any: false };
  const tracked = f.role === "main" || f.role === "contributor";
  // checks-ask-only-for-tools-the-session-has (invariant 921): each part is said only to a session that can call its tool.
  const can = part => hasPartTool(f.tools, part);
  const sync = tracked && f.changed && !f.synced && !f.bookkeeping && can("sync");
  // needs-you-only-after-a-changing-turn (Q235): the report follows sync's rule. A turn changed what the developer's
  // report says when it changed the work, asked or answered a question, updated a task or batch, or left the agent's
  // card stale (the developer replied to it this turn, invariant 280's "card"). A words-only turn keeps the last item.
  const reportable = f.changed || f.reportChanged === true || (Array.isArray(f.stillOpen) && f.stillOpen.includes("card"));
  const nudge = reportable && f.role !== "contributor" && f.role !== "recovery" && f.root && f.nudgeOn && !f.needsYouCalled && !f.askedElsewhere && !f.bookkeeping
    && (f.trigger === "hook" || f.developerTurn === true) && can("nudge");
  const picked = tracked && f.due?.length && can("due") ? pickNudges(f.due, f.receipt ?? {}, f.now) : { lines: [], receipt: null };
  // no-record-answer-loop (invariant 432): "card" is the card the developer wrote to; a turn that called needs_you
  // replaced it, so there is nothing left to record. Stored questions outlive the card and stay named (invariant 280).
  // Issue #928 (invariant 995): with the hook, the open ask was said at the turn's start, so the turn end never names
  // it: a continuation here makes its reply the turn's last message and hides the agent's answer. Only the event path
  // (a provider without hooks, nothing said at the start) still names it.
  const stillOpen = f.trigger !== "hook" && f.role !== "contributor" && f.role !== "recovery" && (f.role === "main" || f.root) && can("stillOpen") && Array.isArray(f.stillOpen) ? f.stillOpen.filter(id => id !== "card" || !f.needsYouCalled) : [];
  // coordination: an agent that owns tasks handed to it, after a turn that did work and told nobody where they stand.
  const owns = (f.ownerTasks?.length || f.ownerDue?.length) && f.changed && !f.reported && !f.bookkeeping && f.startedAt > 0;
  const lines = owns && f.ownerTasks?.length ? pickOwnerLines(f.ownerTasks, f.ownerReceipt?.lines ?? {}, f.startedAt, f.now) : { lines: [], receipt: null };
  const ownerDue = owns && f.ownerDue?.length ? pickNudges(f.ownerDue, f.ownerReceipt?.due ?? {}, f.now) : { lines: [], receipt: null };
  const owner = { lines: lines.lines, due: ownerDue.lines, receipt: lines.lines.length || ownerDue.lines.length ? { lines: lines.receipt ?? f.ownerReceipt?.lines ?? {}, due: ownerDue.receipt ?? f.ownerReceipt?.due ?? {} } : null };
  const ownerAny = owner.lines.length > 0 || owner.due.length > 0;
  // pr-events-go-to-the-pr-owner: the main agent hears its coordinators' PRs once per change of what's green or failing.
  const said = f.rollupSaid && typeof f.rollupSaid === "object" ? f.rollupSaid : {};
  const prNews = f.role === "main" && !!f.rollup?.line && Object.entries(f.rollup.prs ?? {}).some(([k, v]) => said[k] !== v);
  // a-nudge-checks-the-leaf-first: the main agent's one list of tasks nothing moves, at most once an hour.
  const moving = f.role === "main" && f.nothingMoving?.length ? pickNothingMoving(f.nothingMoving, f.nothingMovingSaid ?? {}, f.now) : { lines: [], receipt: null };
  // 985.2: tasks Follow-up closed that this agent owns or is linked to, each once.
  const closed = f.closed?.length ? pickClosed(f.closed, f.closedSaid ?? {}, f.now) : { lines: [], receipt: null };
  // every-developer-turn-has-a-disposition: the main agent's turn the developer started with a request, which recorded
  // nothing (no task, question or hand-off naming a task). a-disposition-is-asked-once: once per turn (`dispositionSaid`).
  // In dry run (`dispositionDry`) it is only logged for the shadow (`shadow`): the agent hears nothing and no turn is
  // held for it, so `any` leaves it out.
  const due9 = f.role === "main" && f.developerAsk && !f.disposed && f.dispositionSaid !== f.developerAsk.turn ? f.developerAsk : null;
  const disposition = due9 && !f.dispositionDry ? due9 : null;
  const shadow = due9 && f.dispositionDry ? due9 : null;
  const others = sync || nudge || picked.lines.length > 0 || stillOpen.length > 0 || ownerAny || prNews || moving.lines.length > 0 || closed.lines.length > 0 || !!disposition;
  // 876.2: how many tasks its coordinators finished that it hasn't heard of (`rollupDoneSaid`, the receipt's `done`).
  // a-count-never-costs-a-turn: it rides only on a turn end that continues for something else; otherwise the next
  // prompt's hook text says it (`promptDone`), so it never makes a turn of its own.
  const fresh = f.role === "main" && others ? freshDone(f.rollup, f.rollupDoneSaid) : 0;
  // 876.4: a merge it hasn't heard of rides the same way.
  const merges = f.role === "main" && others ? freshMerges(f.rollup, f.rollupMergedSaid) : [];
  const rollup = [prNews ? f.rollup.line : null, merges.length ? mergedRollupLine(merges) : null, fresh ? doneRollupLine(fresh) : null].filter(Boolean).join(" ") || null;
  // the-task-is-the-report: the task updates it hasn't heard ride on a turn end that continues for something else.
  const updates = f.role === "main" && others && f.updates?.length ? f.updates : [];
  // The nudge's update_obligation clause only for a session that has it (nudgeReasonFor).
  return { sync, nudge, nudgeTasks: can("due"), due: picked.lines, receipt: picked.lines.length ? picked.receipt : null, stillOpen, owner, rollup, updates, moving, closed, disposition, shadow, any: others };
}

/** 876.2: the finished-task keys in the roll-up (`rollup.done`) the agent hasn't heard counted (`heard`, the receipt's `done`). */
export function freshDone(rollup, heard) {
  const done = rollup?.done && typeof rollup.done === "object" ? rollup.done : {};
  const said = heard && typeof heard === "object" ? heard : {};
  return Object.keys(done).filter(k => !Object.hasOwn(said, k)).length;
}

/** 876.4: the merged PRs in the roll-up (`rollup.merged`) the agent hasn't heard of (`heard`, the receipt's `merged`). */
export function freshMerges(rollup, heard) {
  const merged = rollup?.merged && typeof rollup.merged === "object" ? rollup.merged : {};
  const said = heard && typeof heard === "object" ? heard : {};
  return Object.keys(merged).filter(k => !Object.hasOwn(said, k));
}

const record = v => v && typeof v === "object" && !Array.isArray(v) ? v : null;
/** How long a said merge stays in the receipt: longer than the roll-up lists it (DONE_ROLLUP.hours). */
const MERGED_KEEP_MS = 7 * 24 * 3_600_000;
/**
 * The next roll-up receipt (hook-state/rollup-<agent>.json) after saying `said`: each part it says is replaced, `merged`
 * is added to (the worker writes it too), and a part it doesn't say stays as heard. Every writer goes through here.
 */
export function rollupReceipt(heard, said, now) {
  const done = record(said.done) ?? record(heard?.done);
  const merged = Object.fromEntries(Object.entries({ ...record(heard?.merged), ...record(said.merged) }).filter(([, at]) => !(now - Date.parse(at) > MERGED_KEEP_MS)));
  return { prs: record(said.prs) ?? record(heard?.prs) ?? {}, ...(done ? { done } : {}), ...(Object.keys(merged).length ? { merged } : {}), at: now };
}

/**
 * a-count-never-costs-a-turn (876.2): the main agent's finished-task count for the hook text at its next prompt, when a
 * turn end didn't carry it, and the merges it hasn't heard of (876.4). `line` null when nothing is new; `receipt` the roll-up receipt to save with the count said.
 */
export function promptDone(role, rollup, heard) {
  if (role !== "main") return { line: null, receipt: null };
  const n = freshDone(rollup, heard?.done), merges = freshMerges(rollup, heard?.merged);
  if (!n && !merges.length) return { line: null, receipt: null };
  return { line: [merges.length ? mergedRollupLine(merges) : null, n ? doneRollupLine(n) : null].filter(Boolean).join(" "), receipt: rollupReceipt(heard, { done: rollup.done, merged: rollup.merged }, Date.now()) };
}

/**
 * the-task-is-the-report: the updates in scopes.json (`list`) this workspace's main agent hasn't heard. Two receipts,
 * one writer each: the hook's (`said`, hook-state/updates-<workspace>.json) and the worker's (`sent`,
 * hook-state/updates-sent-<workspace>.json: a message or a tool reply). Both are the workspace's, not the agent's, so a
 * new main agent hears what the last one didn't and nothing twice.
 */
export function freshUpdates(list, said, sent) {
  const heard = [said?.said, sent?.keys].filter(k => k && typeof k === "object");
  return (Array.isArray(list) ? list : []).filter(u => u && typeof u.key === "string" && typeof u.line === "string" && !heard.some(k => Object.hasOwn(k, u.key)));
}
/** The updates one text names. Only these are heard: the rest stay unheard and come next time. */
export const namedUpdates = fresh => fresh.slice(0, UPDATES_SHOWN);
/** The hook's receipt with these updates said. A key that left scopes.json was heard and cleared, so it leaves here too. */
export function updatesReceipt(list, said, fresh, now) {
  const listed = new Set((list ?? []).map(u => u.key)), at = new Date(now).toISOString();
  const kept = Object.entries(said?.said && typeof said.said === "object" ? said.said : {}).filter(([k]) => listed.has(k));
  return { said: { ...Object.fromEntries(kept), ...Object.fromEntries(fresh.map(u => [u.key, at])) }, at };
}

/**
 * Invariant 921, checks-ask-only-for-tools-the-session-has: the Follow-up tool each turn-end part asks the agent to
 * call. A session's tools are fixed when it opens, while its role (and the inbox, and Display switches) can change
 * mid-session, so a part goes only to a session that has its tool (`tools`, from hook-state/tools-<agent>.json,
 * server/session-tools.ts). A part that names a Follow-up tool has an entry here (tests/checks-follow-session-tools.test.ts).
 */
export const PART_TOOLS = /* @__PURE__ */ (() => Object.freeze({ sync: "sync_workspace", nudge: "needs_you", due: "update_obligation", stillOpen: "record_answer" }))();
/** Whether a session with these tools can do this part; `tools` null or absent: not recorded (an older session), the role decides. */
export const hasPartTool = (tools, part) => !Array.isArray(tools) || tools.includes(PART_TOOLS[part]);
/**
 * The Follow-up tools a session can call now: its record's list for the role it has now (null: not recorded). `role`:
 * "main", "contributor", "recovery", or null for a root agent outside any tracked workspace ("untracked").
 */
/**
 * The once-per-role notice for tools the agent's role lists now that its session wasn't opened with (record.missing,
 * computed at open with Paseo's tool policy applied, so a blocked tool is never promised), or null. needs_you counts
 * only while the inbox is on. `told`: the record's roles with this one added, for the caller to save.
 */
export function restartNoticeFor(record, role, { inbox = true, native = true } = {}) {
  if (role === "recovery" || !record || typeof record !== "object") return null;
  const key = role ?? "untracked";
  const told = Array.isArray(record.told) ? record.told.filter(r => typeof r === "string") : [];
  if (told.includes(key)) return null;
  const list = record.missing && typeof record.missing === "object" ? record.missing[key] : null;
  const names = Array.isArray(list) ? list.filter(n => typeof n === "string" && (inbox || n !== "needs_you")) : [];
  return names.length ? { text: named(restartToolsLine(names), native), told: [...told, key] } : null;
}
/**
 * Invariant 1378, a-check-works-without-the-tools: no Follow-up tool was called in this session yet, so it may not have
 * them, or the agent hasn't found them, whatever its open attached; a check then adds unprovenLine.
 */
export const toolsUnproven = record => !!record && typeof record === "object" && record.proven === false;
/** Where the tools this decision asks for are, and the bridge (toolsMissingLine); null when it asks for none. */
export function unprovenLine(d, provider) {
  const asked = Object.keys(PART_TOOLS).filter(part => Array.isArray(d[part]) ? d[part].length : d[part]);
  return asked.length ? toolsMissingLine(asked.map(part => PART_TOOLS[part]), provider) : null;
}
export function sessionToolsFor(record, role) {
  const byRole = record && typeof record === "object" ? record.byRole : null;
  const list = byRole && typeof byRole === "object" ? byRole[role ?? "untracked"] : null;
  return Array.isArray(list) ? list.filter(n => typeof n === "string") : null;
}

/** The owner lines and the owned tasks that came due, as one block (coordination). `updatesHeard`: the main agent hears task updates by itself. */
export const ownerBlock = (owner, native, updatesHeard = false) => [owner.lines.join("\n"), owner.due.length ? named(updatesHeard ? ownerDueUpdateHeader : ownerDueHeader, native) + "\n" + owner.due.map(l => `- ${l}`).join("\n") : ""].filter(Boolean).join("\n");

/** The due tasks' block, named for the agent's tools. */
export const dueBlock = (lines, native) => named(dueHeader, native) + "\n" + lines.map(l => `- ${l}`).join("\n");

/** The turn-end message a provider without the hook gets (server/turn-end.ts): one message, its first line the prefix. */
export function turnEndMessage(d, native = true, unproven = false, provider = null) {
  const parts = [
    d.due.length ? dueBlock(d.due, native) : null,
    d.sync ? `${stopReason} ${syncBookkeeping} ${named(syncCall, native)}` : null,
    d.nudge ? named(nudgeReasonFor(d.nudgeTasks !== false), native) : null,
    d.stillOpen?.length ? named(stillOpenLine(d.stillOpen), native) : null,
  ].filter(Boolean);
  const where = unproven ? unprovenLine(d, provider) : null;
  if (where) parts.push(where);
  return `${turnEndPrefix} your turn ended with this still open. Handle it, then stop without repeating your reply.\n\n${parts.join("\n\n")}`;
}

/**
 * a-hand-off-carries-its-task (shared/task-links.ts): the brief of a call that starts another agent, or null. Paseo's
 * create_agent (`initialPrompt`, any provider's spelling of the tool) and a shell `paseo run` (the whole command: the
 * brief is in it). Told by name and shape, read from the hook's own event; nothing is fetched.
 */
export function handoffBrief(tool, input) {
  const name = String(tool ?? "");
  if (/^(?:mcp__)?paseo(?:__|\.|\/|:)create_agent$/.test(name)) return typeof input?.initialPrompt === "string" ? input.initialPrompt : null;
  const cmd = typeof input?.command === "string" ? input.command : typeof input?.cmd === "string" ? input.cmd : "";
  return /\bpaseo\s+(?:agent\s+)?run\b/.test(cmd) ? cmd : null;
}
const TC_ID = /(?<![0-9a-z-])([0-9a-f]{8})(?:-([0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?(?![0-9a-z])/gi;
/** How many characters of a brief are searched for task ids (a brief names its task near the top). */
export const BRIEF_SCAN_CHARS = 20_000;
/** The id-shaped words of a text, in order, lowercased: a full id whole, any other as its 8-character head. */
export function idWords(text) {
  const out = [];
  for (const m of String(text ?? "").slice(0, BRIEF_SCAN_CHARS).matchAll(TC_ID)) out.push(m[2] ? `${m[1]}-${m[2]}`.toLowerCase() : m[1].toLowerCase());
  return out;
}
/** Whether a brief names any of these task ids (their first 8 characters, full or short in the brief). */
export function namesAnyTask(text, ids) {
  if (!ids?.length) return false;
  const heads = new Set(ids.map(id => String(id).slice(0, 8).toLowerCase()));
  return idWords(text).some(word => heads.has(word.slice(0, 8)));
}
/**
 * The hook's check (a-hand-off-carries-its-task): this call starts another agent, the caller has open tasks (its
 * workspace's from scopes.json `tasks`, and the tasks handed to it), and the brief names none of them. `tasks` absent
 * means Hand-offs link their task is off: nothing is said.
 */
export function unlinkedHandoff(tool, input, tasks, workspaceId, owned) {
  if (!tcRecord(tasks)) return false;
  const brief = handoffBrief(tool, input);
  if (brief === null) return false;
  const ids = [...(workspaceId && Array.isArray(tasks[workspaceId]) ? tasks[workspaceId] : []), ...(Array.isArray(owned) ? owned.map(t => String(t?.id ?? "")).filter(Boolean) : [])];
  return ids.length > 0 && !namesAnyTask(brief, ids);
}

// ── every-developer-turn-has-a-disposition (design cause 9) ─────────────────────────────────────────────────────────
/**
 * The developer's own words in a prompt, or null when someone else wrote it: another agent's envelope or marked
 * message, a Paseo or harness wrapper, a provider's hook feedback, or Follow-up's own batch, recovery, answer or hook
 * text. The Assistant's forward is the developer's words. The hook's copy of shared/message-sender.ts's rule (that
 * module is TypeScript the hook can't carry); tests/turn-disposition.test.ts holds the two to the same answer.
 */
// An older forward prefix is left as it is: its text still reads as the developer's words, prefix and all.
const TC_FORWARDS = ["From the developer via the Assistant:"];
// The Assistant's own message (shared/message-sender.ts ASSISTANT_PREFIXES): nobody's words but its.
const TC_ASSISTANT = ["From the Assistant. Follow-up couldn\x27t check whether the developer wrote this:", "From the Assistant. Nobody can say that the developer wrote this, so it is no yes and no answer of theirs:"];
const TC_HOOK_TEXT = ["Silently complete this workspace's sidebar bookkeeping", "Before you stop, call ", "Follow-up was updated while this session was open", "Do routine bookkeeping silently.", "Maintain this tracked workspace's Follow-up sidebar", "Follow-up turn-end check:"];
export function developerText(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const forward = TC_FORWARDS.find(p => text.startsWith(p));
  if (forward) return text.slice(forward.length).trim() || null;
  if (TC_ASSISTANT.some(p => text.startsWith(p))) return null;
  // Paseo 0.18.1+: bodies followed by a <paseo-message …/> marker; only kind="user-message" is the developer's.
  const marker = /\n\n<paseo-message((?:\s+[a-z-]+=\x22[^\x22<>]*\x22)+)\/>\s*$/.exec(text);
  if (marker) return /\bkind=\x22user-message\x22/.test(marker[1]) ? text.slice(0, marker.index).trim() || null : null;
  const envelope = /^<paseo-system((?:\s+[a-z-]+=\x22[^\x22<>]*\x22)*)\s*>([\s\S]*?)(?:<\/paseo-system>\s*)?$/.exec(text);
  if (envelope) return /\bkind=\x22user-message\x22/.test(envelope[1]) ? envelope[2].trim() || null : null;
  if (/^(?:Stop|PostToolUse|UserPromptSubmit|SessionStart) hook feedback:/.test(text) || /^<hook_prompt\b/.test(text)) return null;
  if (TC_HOOK_TEXT.some(p => text.startsWith(p))) return null;
  if (/^(?:Workspace )?Follow-up batch\b|^Follow-up (?:recovery|answer)\b/.test(text)) return null;
  if (/^(?:<([A-Za-z][\w-]*)\b[^>]*>[\s\S]*<\/[A-Za-z][\w-]*>\s*$|# AGENTS\.md instructions|<INSTRUCTIONS>|Caveat: The messages below)/.test(text)) return null;
  return text;
}
/**
 * Whether the developer's words carry a request (design §9 "not the next paperwork loop"). Not: a Needs-you Done click
 * ("Done: <ask>", the agent's own ask answered), an acknowledgement (6 words or fewer with no verb of request), a
 * status or opinion question (ends in "?", 25 words or fewer, not "can you…"), or a short remark with no request verb.
 * Replayed against a long session's typed developer messages, under 10% of the lines fell on messages with no ask.
 */
const TC_REQUEST = /\b(?:please|pls|make|fix|add|remove|build|change|update|release|ship|install|merge|create|send|show|hide|move|rename|write|draft|post|credit|spin|turn|open|close|delete|put|let\x27?s|lets|should|(?:i|we) (?:need|want)|needs? to|want (?:you|to|an?|the))\b|(?:^|[.!?\n,]\s*)(?:don\x27?t|do not)\b/i;
const TC_CAN_YOU = /^(?:\W*)(?:can|could|would|will) (?:you|we)\b|\b(?:can|could|would) you\b/i;
const TC_OPINION = /^(?:\W*)(?:so |and |also |ok |okay )?(?:what do you think|wdyt|thoughts)\b/i;
export function developerAsk(words) {
  const text = String(words ?? "").trim();
  if (!text) return { ask: false, why: "empty" };
  if (/^Done: /.test(text)) return { ask: false, why: "done" };
  const count = (text.match(/[\p{L}\p{N}\x27\u2019]+/gu) ?? []).length;
  const request = TC_REQUEST.test(text) || TC_CAN_YOU.test(text);
  if (count <= 6 && !request) return { ask: false, why: "ack" };
  if (TC_OPINION.test(text)) return { ask: false, why: "question" };
  if (/\?\s*$/.test(text) && count <= 25 && !TC_CAN_YOU.test(text) && !/^(?:please|pls)\b/i.test(text)) return { ask: false, why: "question" };
  if (count < 12 && !request) return { ask: false, why: "short" };
  return { ask: true, why: "" };
}
/** A developer turn's short id: 4 hex characters of the agent and the turn's start, the same in the line and the clear. */
export function turnId(agentId, startedAt) {
  let h = 2166136261;
  for (const c of `${agentId}:${startedAt}`) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return (h & 0xffff).toString(16).padStart(4, "0");
}
/** The brief or message a call sends another agent (a start or a send), or null. */
function tcHandoffText(tool, input) {
  const started = handoffBrief(tool, input);
  if (started !== null) return started;
  const name = String(tool ?? "");
  if (/send_agent_prompt|send_to_agent|^SendMessage$/i.test(name)) return JSON.stringify(input ?? {});
  const cmd = tcCommandOf(input) ?? "";
  return /\bpaseo\s+(?:agent\s+)?send\b/.test(cmd) ? cmd : null;
}
/**
 * Whether a call gives the developer's turn its disposition: a task write (update_obligation, also through run_action),
 * a question asked or noted, an answer recorded, sync_workspace with `answered`, or a hand-off whose words name one of
 * the caller's open tasks (`tasks`; null when Hand-offs link their task is off, and then any hand-off counts). A hand-off
 * naming no task is the untracked hand-off this rule exists for.
 */
export function disposingCall(tool, input, tasks) {
  const name = String(tool ?? "");
  const args = JSON.stringify(input ?? {});
  if (/(?<![a-z])(?:update_obligation|ask_question|note_question|record_answer)(?![a-z])/.test(`${name} ${/run_action/.test(name) ? args : ""}`)) return true;
  if (/sync_workspace/.test(name) && tcRecord(input) && typeof input.answered === "string" && input.answered.trim()) return true;
  const sent = tcHandoffText(tool, input);
  if (sent === null) return false;
  return !Array.isArray(tasks) || namesAnyTask(sent, tasks);
}
/** The turn a call clears by name: sync_workspace `answered` or update_obligation `fromTurn` (also through run_action). */
export function clearedTurn(tool, input) {
  if (!tcRecord(input)) return null;
  const args = tcRecord(input.args) ? input.args : input;
  const v = /sync_workspace/.test(String(tool)) ? input.answered : args.fromTurn;
  return typeof v === "string" && /^[0-9a-f]{4}$/.test(v) ? v : null;
}
/**
 * The developer turns still without a disposition (hook-state/dispositions-<agent>.json, the hook its one writer): at
 * most DISPOSITION_MAX, none older than DISPOSITION_KEEP_MS. `add` records a turn the line named; `clear` drops one a
 * call disposed of. Read before a compaction (request_compaction, S3). Pure.
 */
export const DISPOSITION_MAX = 20;
export const DISPOSITION_KEEP_MS = 7 * 86_400_000;
export function pickDisposition(file, change, now) {
  const kept = (Array.isArray(file?.pending) ? file.pending : []).filter(p => tcRecord(p) && typeof p.turn === "string" && now - Date.parse(p.at) < DISPOSITION_KEEP_MS && p.turn !== change?.clear && p.turn !== change?.add?.turn);
  if (change?.add) kept.push(change.add);
  return { pending: kept.slice(-DISPOSITION_MAX) };
}
/**
 * What a call leaves open at the turn's end, for the dry run's shadow log (which signal, if any, tells a request that
 * needed a task from one done in the turn): a hand-off, a background job, a PR opened or pushed, a scheduled or
 * deferred message, or a question put to the developer. Null for anything else. Pure.
 */
export function openWork(tool, input) {
  const name = String(tool ?? "");
  const cmd = tcCommandOf(input) ?? "";
  if (tcHandoffText(tool, input) !== null) return "handoff";
  if ((tcRecord(input) && input.run_in_background === true) || /^(?:mcp__paseo__)?(?:follow_)?wait_/.test(name) || /\bnohup\b|\bharness-slot\b/.test(cmd)) return "background";
  if (/register_pr/.test(name) || /\bgh\s+pr\s+create\b|\bgit\s+push\b|\bgt\s+(?:submit|ss)\b/.test(cmd)) return "pr";
  if (/schedule|heartbeat|CronCreate|ScheduleWakeup/i.test(name) || /\bpaseo\s+(?:schedule|heartbeat)\b/.test(cmd)) return "scheduled";
  if (/AskUserQuestion|needs_you/.test(name) || isAskInput(input)) return "asked";
  return null;
}
/** Whether the turn's last reply promises later work ("I'll …", "once it lands"), for the shadow log. Pure. */
const TC_LATER = /\b(?:I\x27ll|I\u2019ll|I will|will (?:do|add|build|fix|ship|open|send|look|check|merge|release|install|start|move|write|draft|post|make)|next (?:release|beta|version|turn)|later|once (?:it|that|the|#)|when (?:it|that|the) (?:lands|merges|finishes|is ready)|after (?:it|that|the|#))\b/i;
export const promisesLater = text => TC_LATER.test(String(text ?? ""));

/** Words that say nothing about which ask a message is about, however often both hold them. */
const TC_PLAIN = /* @__PURE__ */ (() => new Set("about after again also always another anything back been before being both change could does done each every first from give going good have here into just keep know last later like look made make maybe more much need next only open other over please question really right same should since some something start still stop sure take tell than thanks that their them then there these they thing think this those today tomorrow want well were what when where which while will with work workspace would yesterday your".split(" ")))();
/** A message that is only a yes or a no, a few words long. */
const TC_YES_NO = /^(?:yes|yep|yeah|yup|ok|okay|sure|no|nope|go ahead|do it|not now|not yet|don\x27?t)(?![\p{L}\p{N}])/iu;
const tcWords = text => new Set((String(text ?? "").toLowerCase().match(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu) ?? []).filter(w => (w.length > 3 || /\d/.test(w)) && !TC_PLAIN.has(w)).map(w => w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w));
/**
 * a-touched-ask-is-settled: which open asks the developer's own words are about, by the words alone. An ask is touched
 * when they name its number, when they share two words with its title or options that no other open ask has, or when
 * they are only a yes or a no and it is the one thing open. Unsure means not touched: a wrong one costs a needless line,
 * a missed one stays in the list. `words`: developerText and ownWords already applied; `asks`: shownAsks. Pure.
 */
export function touchedAsks(words, asks) {
  const text = String(words ?? "").trim();
  if (!text) return [];
  const own = asks.map(a => tcWords([a.title, ...(Array.isArray(a.options) ? a.options : [])].join(" ")));
  const said = tcWords(text), short = (text.match(/[\p{L}\p{N}\x27\u2019]+/gu) ?? []).length <= 5;
  return asks.filter((a, i) => {
    if (!a.id) return false;
    if (new RegExp(`(?<![\\p{L}\\p{N}])${a.id}(?![\\p{L}\\p{N}])`, "iu").test(text)) return true;
    if (asks.length === 1 && short && TC_YES_NO.test(text)) return true;
    return [...own[i]].filter(w => said.has(w) && !own.some((o, j) => j !== i && o.has(w))).length >= 2;
  }).map(a => a.id);
}
/**
 * How a turn left the asks it touched: `settled` (no longer shown), `kept` (still open and the reply names it) and
 * `left` (still open, not a word). `reply` null: the provider didn't give it, so what is open can't be judged.
 */
export function settledAsks(touched, asks, reply) {
  const open = touched.filter(id => asks.some(a => a.id === id));
  const named = id => new RegExp(`(?<![\\p{L}\\p{N}])${id}(?![\\p{L}\\p{N}])`, "u").test(reply);
  return { settled: touched.filter(id => !open.includes(id)), kept: reply === null ? [] : open.filter(named), left: reply === null ? [] : open.filter(id => !named(id)), unseen: reply === null ? open : [] };
}
/** The most days assistant-asks-count.json keeps. */
const TC_COUNT_DAYS = 60;
/** The counts file with one turn added on its day (UTC): numbers only, never a word of the chat. */
export function countAsks(file, day, add) {
  const days = file?.days && typeof file.days === "object" ? file.days : {}, was = days[day] ?? {};
  const now = Object.fromEntries(["turns", "touching", "settled", "kept", "left", "unseen"].map(k => [k, (Number.isFinite(was[k]) ? was[k] : 0) + (add[k] ?? 0)]));
  return { version: 1, days: Object.fromEntries(Object.entries({ ...days, [day]: now }).sort(([a], [b]) => a < b ? -1 : 1).slice(-TC_COUNT_DAYS)) };
}
