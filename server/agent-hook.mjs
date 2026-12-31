#!/usr/bin/env node
import { readFile, writeFile, mkdir, rename, stat, appendFile, rm } from "node:fs/promises";
import { execFile } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { realpathSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
// One place for Follow-up's words and the one turn-end decision (shared/agent-text.mjs, shared/turn-checks.mjs).
// scripts/build.mjs inlines both into hook-source.ts, so the copy in the data directory still imports nothing else.
import { heardWords, spokenMayCount, assistantAsksText, shownAsks, touchedAsksLine, ownWorkspaceNudge, mentionsNewWorkspace, makesWorkspace, assistantSubagentNudge, startsSubagent, featuresOff, named, detachedNotice, quietInstruction, stopReason, nudgeReasonFor, syncBookkeeping, syncCall, checksLineFor, pollNudge, workspaceText, demotedNotice, needsYouInstruction, actionInstruction, overseerInstruction, waitInstruction, backgroundWorkInstruction, runLineChange, stillOpenLine, openAskLine, unlinkedBriefLine, dispositionLine, taskUpdatesText, onlyForwarded, ownWords } from "../shared/agent-text.mjs";
import { rollupReceipt, namedUpdates, unlinkedHandoff, isAskInput, isAgentReport, ownerBlock, readOnlyCall, pickNudges, nothingMovingBlock, closedBlock, turnEndDecision, reportCall, answerPrompt, developerPrompt, hasPartTool, sessionToolsFor, restartNoticeFor, dueBlock, bookkeepingTurn, treeFingerprint, runStat, TREE_GIT_TIMEOUT_MS, developerText, developerAsk, turnId, disposingCall, clearedTurn, pickDisposition, openWork, promisesLater, promptDone, freshUpdates, updatesReceipt, touchedAsks, settledAsks, countAsks } from "../shared/turn-checks.mjs";
import { ProgressLog, progressLines, reduceProgressRun } from "../shared/progress-run.mjs";
import { toolsUnproven, unprovenLine } from "../shared/turn-checks.mjs";
import { openedLinks } from "../shared/opened-prs.mjs";

/** Set by the worker's prelude (shared/legacy.ts withRuntimePrelude); absent when a test imports this file. */
const runtime = globalThis.followUpRuntime ?? {};
/** FOLLOW_UP_<name>, or the 1.x name a session opened before the upgrade still carries. */
const env = name => process.env[`FOLLOW_UP_${name}`] ?? (runtime.legacyEnvPrefix ? process.env[runtime.legacyEnvPrefix + name] : undefined);

const directory = dirname(fileURLToPath(import.meta.url));
/** 1.4.0-beta.2: launched with Follow-up's tools served by Paseo's MCP (follow_<name>), or the follow-up bridge (<name>). Agents opened before the upgrade carry no flag and keep the bridge names. */
let native = env("TOOLS") === "native";
/**
 * Paseo 0.17: the parts of the static session text the worker put in this session's system prompt (appendSystemPrompt,
 * server/session-prompt.ts), by name. The hook leaves exactly those out, so the agent reads each once.
 */
const inPrompt = new Set(String(env("SYSTEM_PROMPT") ?? "").split(",").filter(Boolean));
/** Whether a tool call is Follow-up's own, under either name set (mcp__follow-up__x, follow-up.x, mcp__paseo__follow_x, paseo.follow_x). */
export function isFollowTool(tool) { return [ "follow-up", runtime.legacyMcpServer].some(server => server && new RegExp(`^(?:mcp__)?${server}(?:__|[.:/])[a-z_]+$`).test(tool)) || /^(?:mcp__paseo__|paseo[.:/])follow_[a-z_]+$/.test(tool); }
/** Whether a shell call runs the bridge, however it names it ($FOLLOW_UP_CLI, as the skill says, or the path). */
export function isBridgeCall(args, bridgePath) { return args.includes(bridgePath) || ["FOLLOW_UP_", runtime.legacyEnvPrefix].some(prefix => prefix && new RegExp(`\\$\\{?${prefix}CLI\\b`).test(args)) || /mcp\.mjs["']?\s+call\b/.test(args); }
/**
 * Native tools are attached by one worker; a plugin reload or update drops them from open sessions until each reopens
 * (before that agent's next prompt). The worker records its instance and the instance that attached each session's tools;
 * a mismatch means this session's follow_ tools are gone, unless this Paseo attaches them again at the agent's next
 * request (`reattaches`, Paseo 0.17.5+). Pure, so it's testable.
 */
export function toolsDetached(isNative, current, mine) { return isNative && !!current?.instance && !current.reattaches && mine?.instance !== current.instance; }

/**
 * The Overseer's per-turn digest (1.4.0-beta.0). The daemon rewrites overseer-digest.json only when it changes (one line and a hash
 * per workspace); this diffs it against what the Overseer saw last turn. Pure, so size and paging are testable.
 * Kept to about 3k tokens: at most 20 needs lines and 30 changes, then a pointer to the workstreams tool.
 */
export function overseerDigest(file, seen, now = Date.now(), { needsMax = 20, changedMax = 30, restingMax = 40, chars = 12_000 } = {}) {
  const all = Array.isArray(file?.rows) ? file.rows : [];
  const rows = all.filter(r => !r.resting);
  const resting = all.filter(r => r.resting);
  const prior = seen && typeof seen.rows === "object" && seen.rows ? seen.rows : null;
  const age = Math.max(0, Math.round((now - Date.parse(file?.at ?? "")) / 1000));
  const lines = [`Follow-up digest (last change ${Number.isFinite(age) ? `${age}s` : "?"} ago): ${file?.total ?? all.length} workspaces, ${file?.needs ?? 0} need the developer. Paging: workstreams(page, group, query).`];
  const needs = rows.filter(r => r.group === "needs");
  if (needs.length) {
    lines.push(`Needs the developer (${needs.length}):`);
    for (const r of needs.slice(0, needsMax)) lines.push(`- ${r.line}`);
    if (needs.length > needsMax) lines.push(`- …${needs.length - needsMax} more: workstreams(group="needs")`);
  } else lines.push("Nothing needs the developer right now.");
  if (!prior) {
    const active = rows.filter(r => r.group === "running" || r.group === "sending");
    lines.push(`First turn. Running now (${active.length}):`);
    for (const r of active.slice(0, changedMax)) lines.push(`- ${r.line}`);
    if (active.length > changedMax) lines.push(`- …${active.length - changedMax} more: workstreams(group="running")`);
  } else {
    const current = new Set(all.map(r => r.id));
    const changed = rows.filter(r => prior[r.id] !== r.hash && r.group !== "needs");
    const gone = Object.keys(prior).filter(id => !current.has(id));
    lines.push(changed.length || gone.length ? `Changed since your last turn (${changed.length + gone.length}):` : "No other changes since your last turn.");
    for (const r of changed.slice(0, changedMax)) lines.push(`- [${r.group}] ${r.line}`);
    if (changed.length > changedMax) lines.push(`- …${changed.length - changedMax} more changed: workstreams()`);
    if (gone.length) lines.push(`- ${gone.length} workspace${gone.length === 1 ? "" : "s"} archived or removed: ${gone.slice(0, 5).join(", ")}`);
  }
  if (resting.length) lines.push(`Resting (${resting.length}; agents likely unloaded, sending wakes them): ${resting.slice(0, restingMax).map(r => r.line).join("; ")}${resting.length > restingMax ? `; …${resting.length - restingMax} more: workstreams()` : ""}`);
  // Compass (compass-without-the-overseer): what the developer's priority sources said, as notes. compass lists them all
  // with links; compass_note pins, edits, unpins or tells (dry run, then confirm).
  const compass = Array.isArray(file?.compass) ? file.compass.filter(l => typeof l === "string") : [];
  if (compass.length) { lines.push("Compass (the developer's priority sources, as notes: who · until · what · where · note id; run_action compass for all, compass_note to act):"); for (const l of compass) lines.push(`- ${l}`); }
  // Presses on the Assistant's own cards since its last turn (docs/assistant-cards.md): first, so truncation never drops them.
  // Each press once: a press carried into two turns (a rebuild before the hook read) is skipped by its id.
  const shownBefore = new Set(Array.isArray(seen?.cards) ? seen.cards : []);
  const ids = Array.isArray(file?.cardIds) ? file.cardIds : [];
  const fresh = Array.isArray(file?.cards) ? file.cards.map((l, i) => ({ l, id: typeof ids[i] === "string" && ids[i] ? ids[i] : null })).filter(x => typeof x.l === "string" && !(x.id && shownBefore.has(x.id))).slice(0, 20) : [];
  const pressed = fresh.map(x => x.l);
  const shown = [...shownBefore, ...fresh.flatMap(x => x.id ? [x.id] : [])].slice(-60);
  if (pressed.length) lines.unshift("On your cards since your last turn (what the developer pressed and what happened; show_card {id} reads a card back):", ...pressed.map(l => `- ${l}`));
  // Display's filters (shared/filters.ts): what the developer is looking at; the rule for it is in the Assistant's prompt.
  if (typeof file?.filter === "string" && file.filter) lines.unshift(`Display filter: ${file.filter}.`);
  let text = "";
  for (const l of lines) { if (text.length + l.length + 1 > chars) { text += "- …truncated: use workstreams()\n"; break; } text += l + "\n"; }
  return { text: text.trimEnd(), seen: { at: now, rows: Object.fromEntries(all.map(r => [r.id, r.hash])), ...(shown.length ? { cards: shown } : {}) } };
}
/**
 * a-derived-view-is-built-when-read: the worker builds overseer-digest.json when the Overseer's turn starts, usually before
 * this hook runs. The file is fresh for this turn when its builtAt is newer than the one the Overseer last saw and
 * within windowMs of now; otherwise poll every stepMs for up to waitMs, then use what is there (the last build, at most
 * the worker's 10-min backstop old). A worker that writes no builtAt is taken as is. Pure apart from read and sleep.
 */
export async function freshDigest(read, seen, { now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), waitMs = 1500, stepMs = 100, windowMs = 5000 } = {}) {
  const fresh = file => {
    if (!file?.builtAt) return true;
    const built = Date.parse(file.builtAt);
    const last = Date.parse(seen?.builtAt ?? "");
    return (!Number.isFinite(last) || built > last) && now() - built <= windowMs;
  };
  let file = await read();
  const until = now() + waitMs;
  let waited = 0;
  while (!fresh(file) && now() < until) { await sleep(stepMs); waited += stepMs; file = (await read()) ?? file; }
  return { file, fresh: fresh(file), waited };
}
const SHELL_TOOL = /(bash|shell|exec_command|write_stdin|monitor|terminal)/i;
const GH_QUERY = /\bgh\s+(?:pr\s+(?:checks|view|status|list)\b|run\s+(?:list|view)\b|api\b[^\n;|&]*(?:graphql|\/pulls\b|\/deployments\b|check-runs|check-suites|\/statuses\b|\/status\b|\/actions\/runs))/;
const GH_WATCH = /\bgh\s+(?:pr\s+checks\b[^\n;|&]*--watch\b|run\s+watch\b)/;
// A for loop over PRs (reading each one once) isn't polling; a wait between reads is.
const LOOP = /(?:^|[\s;&|({])(?:while|until)\b[\s\S]*?\bdo\b|\bsleep\s+\d|\bwatch\s+-n\b|\bsetInterval\b|\btime\.sleep\(/;
/** The text a tool call runs: every string in its input (Bash command, Codex cmd, Monitor's command, a script). */
function commandText(input) {
  const out = [];
  const walk = v => { if (typeof v === "string") out.push(v); else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") Object.values(v).forEach(walk); };
  walk(input);
  return out.join("\n").slice(0, 20_000);
}
/** Whether the command names a PR, in words that say which (a number is read before this) or not ("$PR", a branch). */
function namesPr(text) {
  if (/github\.com\/[^\s"']+\/pull\/|\brepos\/[^\s"']+\/pulls\/[^\s"']/.test(text)) return true;
  for (const [, rest] of text.matchAll(/\bgh\s+pr\s+(?:view|checks)\b([^\n;|&]*)/g)) {
    const words = rest.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
    for (let i = 0; i < words.length; i++) {
      if (/^(?:-[RqtiB]|--(?:repo|json|jq|template|interval))$/.test(words[i])) i++;
      else if (!/^-|[<>]/.test(words[i]) && /[\w$]/.test(words[i])) return true;
      else if (/^\d*[<>]+$/.test(words[i])) i++;
    }
  }
  return false;
}
/** Whether a shell tool call polls GitHub for CI: a watch command, or a loop or sleep around a gh status read. */
export function pollsGithub(tool, input) {
  if (!SHELL_TOOL.test(String(tool ?? ""))) return false;
  const text = commandText(input);
  if (GH_WATCH.test(text)) return true;
  return GH_QUERY.test(text) && LOOP.test(text);
}
/**
 * What a polling command looks for (PollAsk, shared/agent-text.d.mts): a PR that isn't there yet, a deploy, an approval, a
 * merge, else checks; and the PRs it names outright. One it names by a shell variable is the agent's to fill in, never every open PR.
 */
export function pollFor(input) {
  const text = commandText(input);
  const about = [];
  const add = ref => { if (!about.includes(ref) && about.length < 5) about.push(ref); };
  // gh's own commands and URLs, so always GitHub's "#" (this hook can't import shared/forge.ts, which is TypeScript).
  const onGithub = (repo, number) => add(repo ? [repo, number].join("#") : number);
  for (const m of text.matchAll(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g)) onGithub(m[1], m[2]);
  for (const m of text.matchAll(/\brepos\/([\w.-]+\/[\w.-]+)\/pulls\/(\d+)/g)) onGithub(m[1], m[2]);
  for (const m of text.matchAll(/\bgh\s+pr\s+(?:view|checks)\s+(\d+)\b([^\n;|&]*)/g)) onGithub(/(?:-R|--repo)[\s=]+([\w.-]+\/[\w.-]+)/.exec(m[2])?.[1], m[1]);
  if (!about.length && namesPr(text)) about.push("<the PR>");
  if (/\/deployments\b|\bgh\s+run\s+(?:list|watch|view)\b[^\n;|&]*deploy/i.test(text)) return { events: ["live"], about };
  // A PR that isn't there yet: its branch and repository, each only when the command says it outright.
  const list = /\bgh\s+pr\s+list\b[^\n;|&]*?(?:--head|-H)[\s=]+["']?([^\s"';|&]*)/.exec(text), pulls = /\brepos\/([\w.-]+\/[\w.-]+)?[^\s"']*\/pulls\?[^\s"']*?head=(?:[\w.-]+:)?([^\s"'&]*)/.exec(text);
  if (list || pulls) {
    const named = v => v && !v.includes("$") ? v : null;
    const repo = pulls ? pulls[1] : /(?:-R|--repo)[\s=]+([\w.-]+\/[\w.-]+)/.exec(/\bgh\s+pr\s+list\b[^\n;|&]*/.exec(text)[0])?.[1];
    return { events: [], about: [`${named(repo) ?? "<owner/repo>"}:${named(list ? list[1] : pulls[2]) ?? "<branch>"}`] };
  }
  const events = [];
  if (/\bgh\s+pr\s+checks\b|\bgh\s+run\b|check-runs|check-suites|statusCheckRollup|\/status(?:es)?\b/.test(text)) events.push("checks");
  if (/reviewDecision|latestReviews|\bAPPROVED\b|\/reviews\b/.test(text)) events.push("approved");
  if (/mergedAt|\bMERGED\b|\bmerged\b|mergeCommit/.test(text)) events.push("merged");
  return { events: events.length ? events : ["checks"], about };
}
/**
 * The gh commands a shell tool call runs, as words only (`gh pr view`, `gh api`): invariant 439 counts agents' GitHub
 * use by command, never an argument, a repository or output. `gh auth` and `gh help` spend nothing and aren't counted.
 */
const GH_COMMAND = /(?:^|[\s;&|()\x60$])gh\s+([a-z][a-z-]{0,20})(?:\s+([a-z][a-z-]{0,20}))?/g;
const GH_ONE_WORD = new Set(["api", "status", "browse", "search"]);
export function ghCommands(tool, input) {
  if (!SHELL_TOOL.test(String(tool ?? ""))) return [];
  const out = [];
  for (const m of commandText(input).matchAll(GH_COMMAND)) {
    const [, group, verb] = m;
    if (group === "auth" || group === "help") continue;
    out.push(GH_ONE_WORD.has(group) || !verb ? `gh ${group}` : `gh ${group} ${verb}`);
  }
  return out;
}
/**
 * The links of the PRs a finished shell call opened (a-repair-goes-to-the-prs-agent), said when the command runs, so the
 * PR's repairs find its agent while its turn still goes on. Only the links leave here, never the command or its output.
 */
export function openedBy(tool, input, response) {
  if (!SHELL_TOOL.test(String(tool ?? ""))) return [];
  const asked = input?.command ?? input?.cmd, command = Array.isArray(asked) ? asked.at(-1) : asked;
  if (typeof command !== "string") return [];
  let r = response;
  if (typeof r === "string" && r.startsWith("{")) try { r = JSON.parse(r); } catch { /* plain output */ }
  if (r?.interrupted || r?.is_error || Number(r?.exit_code ?? r?.metadata?.exit_code ?? 0)) return [];
  const output = typeof r === "string" ? r : r?.stdout ?? r?.output ?? (Array.isArray(r?.content) ? r.content.map(c => c?.text ?? "").join("\n") : "");
  return typeof output === "string" ? openedLinks(command, output) : [];
}
/** The same for GitLab's CLI: a live pipeline watch, or a glab pipeline read inside a loop. A single glab ci status never nudges. */
const GLAB_QUERY = /\bglab\s+(?:ci\s+(?:status|view|get|list)\b|mr\s+view\b|api\b[^\n;|&]*(?:pipelines|\/jobs\b|merge_requests))/;
const GLAB_WATCH = /\bglab\s+ci\s+(?:status|view)\b[^\n;|&]*(?:--live\b|--wait\b|\s-[lw]\b)/;
export function pollsGitlab(tool, input) {
  if (!SHELL_TOOL.test(String(tool ?? ""))) return false;
  const text = commandText(input);
  return GLAB_WATCH.test(text) || GLAB_QUERY.test(text) && LOOP.test(text);
}
async function json(path) { return JSON.parse(await readFile(path, "utf8")); }
async function save(path, value) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = path + "." + randomUUID();
  await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
  await rename(temporary, path);
}
/** The quiet paragraph's revision: an agent whose turn marker predates it is told it once (PostToolUse). */
const quietRevision = 1;
/** Follow-up's words with this session's tool names. */
const say = text => named(text, native);
/**
 * The tracked workspace's instructions (shared/agent-text.mjs workspaceText), with the bridge in this data directory.
 * The worker builds the same text for a provider without the hook (server/session-prompt.ts).
 */
export function workspaceInstructions({ contributor = false, workflow, native: isNative = native, clientEntry, dir = directory, off = [] }) {
  return workspaceText({ contributor, workflow, native: isNative, clientEntry, bridge: join(dir, "mcp.mjs"), off });
}

/** With native tools there's no MCP initialize reply, so the role text it carried comes from the hook instead. */
function nativeExtras(brief) {
  if (!native) return [];
  return [
    brief?.enable_inbox && env("BRIEF") && env("OVERSEER") !== "1" && !inPrompt.has("needsYou") ? needsYouInstruction : null,
    env("ROOT") === "1" && !inPrompt.has("action") ? actionInstruction : null,
    env("OVERSEER") === "1" && !inPrompt.has("overseer") ? overseerInstruction : null,
  ].filter(Boolean).map(say);
}
/**
 * Wait's guidance (server/wait.ts attaches its tools natively, so there is no MCP initialize text to carry it). On
 * Paseo 0.16 Wait attaches no tools and sets FOLLOW_UP_BACKGROUND_WORK instead: background it, end the turn.
 */
function waitExtras() {
  if (env("WAIT") === "1") return inPrompt.has("wait") ? [] : [waitInstruction];
  if (env("BACKGROUND_WORK") === "1") return inPrompt.has("backgroundWork") ? [] : [backgroundWorkInstruction];
  return [];
}
/**
 * The Stop hook's facts for the one turn-end decision (shared/turn-checks.mjs turnEndDecision). A turn counts as
 * changed when it called a tool that isn't Follow-up's, read-only (`readOnlyCall`: a reader, or a shell call that only reads) or an ask to the developer (`workAt`, set in PostToolUse),
 * the same rule as the turn-end event's (server/turn-end.ts changedSomething), or when the working tree moved since the
 * turn's start (`treeMoved`: PostToolUse never sees a call that failed part way, and an unreadable tree counts as moved).
 * A turn that only answered in words, or only did Follow-up bookkeeping, isn't asked to sync
 * (sync-only-after-a-changing-turn: measured at two extra requests per such turn). The needs_you nudge takes the same
 * rule, plus a Follow-up call that changed the developer's report (`reportAt`: an ask_question, a record_answer, a
 * task or batch update) or a card the developer replied to (needs-you-only-after-a-changing-turn, Q235). A root agent is one launched with FOLLOW_UP_BRIEF (a tracked main, or a root agent outside any tracked
 * workspace); a turn whose start the hook never saw (no UserPromptSubmit) is not nudged.
 */
export function stopDecision({ workspace, contributor, root, brief, agentId, turn, synced, called, settled = null, due, receipt, now, askedRun = false, bookkeeping = false, treeMoved = false, replied = null, owner = null, ownerReceipt = {}, rollup = null, rollupSaid = null, rollupDoneSaid = null, rollupMergedSaid = null, nothingMoving = null, nothingMovingSaid = null, closed = null, closedSaid = null, dispositionDry = false, tools = null, toolsOff = false, updates = [] }) {
  const startedAt = turn?.startedAt ?? 0;
  return turnEndDecision({
    trigger: "hook", role: workspace ? (contributor ? "contributor" : "main") : null, root: root && !!startedAt && !turn?.stopped,
    nudgeOn: brief?.enable_inbox === true && brief?.enable_brief_nudge === true && !(Array.isArray(brief.pending) && brief.pending.includes(agentId)),
    changed: !!turn?.workAt || treeMoved, reportChanged: !!(turn?.reportAt && turn.reportAt >= startedAt), synced: !!(turn && workspace && synced?.workspaceId === workspace.id && synced.at >= Math.max(startedAt, turn.dirtyAt ?? 0)),
    // An open outside ask from this agent counts as asked on every turn (one-decision-one-card), read from the file.
    // Invariant 203: a turn that settled its batch (acknowledge_batch completed or blocked) already told the developer
    // what happened, so it draws no needs_you nudge either: no forced continuation after a repair that reported back.
    needsYouCalled: !!(called && called.at >= startedAt) || !!(settled && settled.at >= startedAt), askedElsewhere: !!(turn?.askedAt && turn.askedAt >= startedAt) || askedRun, bookkeeping,
    due, receipt, now, stillOpen: repliedStillOpen(replied, turn, contributor),
    // coordination: tasks handed to this agent; a turn that told another agent where they stand says nothing of them.
    ownerTasks: owner?.tasks ?? [], ownerDue: owner?.due ?? [], ownerReceipt, startedAt,
    reported: !!(turn?.reportedAt && turn.reportedAt >= startedAt),
    rollup, rollupSaid, rollupDoneSaid, rollupMergedSaid, nothingMoving, nothingMovingSaid, closed, closedSaid, toolsOff, updates,
    // every-developer-turn-has-a-disposition: read from the turn record (UserPromptSubmit, PostToolUse).
    developerAsk: turn?.ask && typeof turn.ask.turn === "string" ? { turn: turn.ask.turn, at: turn.ask.at } : null, disposed: !!(turn?.disposedAt && turn.disposedAt >= startedAt), dispositionSaid: turn?.dispositionSaid ?? null, dispositionDry,
    // Invariant 921: what this session can call now (hook-state/tools-<agent>.json, its role now); null: not recorded.
    tools,
  });
}
/**
 * Invariant 280: the worker's note (hook-state/replied-<agent>.json, server/replied-open.ts) that the developer's free
 * text this turn left these linked questions open. Kept current by the worker; this turn's own record_answer
 * (`answeredAt`, PostToolUse) or a note from before the turn (30 s slack, REPLIED_SLACK_MS) says nothing.
 */
export function repliedStillOpen(replied, turn, contributor) {
  const startedAt = turn?.startedAt ?? 0;
  if (contributor || !startedAt || !replied || !Array.isArray(replied.ids) || typeof replied.at !== "number") return [];
  if (replied.at < startedAt - 30_000 || (turn.answeredAt && turn.answeredAt >= startedAt)) return [];
  return replied.ids.filter(id => typeof id === "string" && /^(Q\d+|card)$/.test(id));
}
/**
 * Issue #928 (invariant 995): the open ask on this agent's card, as one line for the turn's start, when the prompt is
 * the developer's own words. The worker keeps `hook-state/asks-<agent>.json` ({ ids }) current: written when a card
 * opens, gone once its asks settle. The agent decides in the same reply whether the words answered it, so nothing
 * continues the turn after its answer (a continuation's reply is the turn's last message, and Paseo folds the rest).
 */
export async function openAsk(agentId, prompt, dir = directory) {
  if (!/^[\w-]+$/.test(String(agentId)) || !developerPrompt(prompt) || onlyForwarded(developerText(prompt)) || heardWords(developerText(prompt)) !== null && !spokenMayCount(developerText(prompt))) return null; // a forward answers nothing (invariant 1282), nor words that were only heard
  const note = await json(join(dir, "hook-state", `asks-${agentId}.json`)).catch(() => null);
  const ids = Array.isArray(note?.ids) ? note.ids.filter(id => typeof id === "string" && /^(Q\d+|card)$/.test(id)) : [];
  return ids.length ? say(openAskLine(ids)) : null;
}
/** R2: whether the Stop hook nudges this root agent to call needs_you; the provider never decides it. Pure, so every skip is testable. */
export function shouldNudge({ brief, agentId, contributor, recovery, subagent, stopHookActive, turn, called }) {
  if (recovery || subagent || stopHookActive) return false;
  return stopDecision({ workspace: contributor ? { id: "w" } : null, contributor, root: true, brief, agentId, turn, synced: null, called, due: [], receipt: {}, now: Date.now() }).nudge;
}
/**
 * Claude Code keeps hook context for the whole session and re-runs SessionStart after compaction, so the same text
 * on every prompt only costs tokens (~1.3k per turn for a tracked main agent): send it once per session and again
 * only when it changes. Other providers keep the per-prompt text.
 */
export function shouldRepeat(provider, turn, hash) { return provider !== "claude" || turn?.contextHash !== hash; }
const digest = text => createHash("sha256").update(text).digest("hex").slice(0, 16);
/** The outside run file's size and mtime (server/scopes.ts Entry.runFile); RUN_ABSENT before a run starts; null unread. */
export const runPrint = file => runStat(file, stat);
/**
 * The working tree's fingerprint for a bookkeeping turn (shared/turn-checks.mjs bookkeepingTurn): git status with the
 * branch line (a commit or push changes it), plus each changed path's size and mtime. Null without git.
 */
export function treePrint(cwd) {
  return treeFingerprint(cwd, {
    exists: path => stat(path).then(() => true, () => false), dirname, join, hash: text => createHash("sha256").update(text).digest("hex").slice(0, 24),
    stat: path => stat(path).then(s => ({ size: s.size, mtimeMs: s.mtimeMs }), () => null),
    git: top => new Promise(ok => execFile("git", ["status", "--porcelain=v2", "--branch"], { cwd: top, timeout: TREE_GIT_TIMEOUT_MS, maxBuffer: 4_000_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }, (error, stdout) => ok(error ? null : String(stdout)))),
  });
}
/**
 * Whether the working tree moved since the turn's start (sync-only-after-a-changing-turn). Unknown counts as moved
 * (invariant 7: an unseen change is not "no change"): no print at the start (no git, a turn whose prompt the hook never
 * saw) or none now.
 */
export async function treeMovedSince(turn, cwd) {
  if (!turn?.tree) return true;
  const now = await treePrint(cwd);
  return !now || now !== turn.tree;
}
/** This agent's open asks in the run file as it is now (the worker may not have read it yet this turn). */
export async function runAsks(file, workspaceId, agentId, main) {
  const text = await readFile(file, "utf8").catch(() => "");
  const log = new ProgressLog(); log.feed(progressLines(text).lines);
  if (log.unknown) return [];
  const run = reduceProgressRun(log.view(workspaceId));
  return run && !run.finished ? run.asks.filter(a => (a.askedBy ?? (main ? agentId : null)) === agentId).map(a => a.id) : [];
}
/** Whether the agent was launched by this data dir's worker (`FOLLOW_UP_DATA_DIR`); unstamped counts as ours. Pure. */
export function ownAgent(stamp, own) { return !stamp || resolve(stamp) === resolve(own); }
/** The CLIs whose hooks or shells this file knows: an agent on one of them never runs another's as its own session. */
const CLIS = ["claude", "codex", "pi", "omp", "opencode"];
/**
 * a-hook-acts-only-for-the-agents-own-session: a model CLI the agent runs itself (`codex exec`, `claude -p`) inherits
 * PASEO_AGENT_ID, and its hooks run here too. Its environment also names the session it was started from: Codex's shell
 * sets CODEX_THREAD_ID, Claude Code's sets CLAUDE_CODE_SESSION_ID, and FOLLOW_UP_SESSION is ours (nameSession), because
 * Claude Code gives its hooks its own id. Every launch starts with all three empty (NO_SESSION, server/session-mcp.ts);
 * an agent opened before that (no FOLLOW_UP_SESSION) is served as before. Pure.
 */
export function nestedSession(event, e) {
  if (e.session === undefined || !event.session_id) return false;
  if ([e.session, e.codex, e.claude].some(id => id && id !== event.session_id)) return true;
  const cli = e.claude ? "claude" : event.turn_id || /[\\/]rollout-[^\\/]*$/.test(event.transcript_path ?? "") ? "codex" : null;
  return !!cli && CLIS.includes(e.provider) && cli !== e.provider;
}
/** Claude Code sources this file before every command it runs, so a CLI started there carries this session's id. */
async function nameSession(event) {
  const file = process.env.CLAUDE_ENV_FILE;
  if (event.hook_event_name === "SessionStart" && file && /^[\w-]+$/.test(event.session_id ?? "")) await appendFile(file, `\nexport FOLLOW_UP_SESSION=${event.session_id}\n`).catch(() => undefined);
}
async function main() {
  const agentId = process.env.PASEO_AGENT_ID;
  if (!agentId || !/^[\w-]+$/.test(agentId) || env("RECOVERY") === "1") return;
  // a-user-level-file-is-shared-by-every-daemon: every daemon of this OS user installs its own hook in the same settings
  // file, so this runs for other daemons' agents too. The worker that launched the agent stamped its data dir; an agent
  // of another daemon gets nothing from this one. An unstamped agent (opened before the update) is served as before.
  if (!ownAgent(env("DATA_DIR"), directory)) return;
  let input = "";
  for await (const chunk of process.stdin) { input += chunk; if (input.length > 2_000_000) return; }
  const event = JSON.parse(input);
  if (event.agent_id || event.hook_event_name === "SubagentStop") return;
  if (nestedSession(event, { session: env("SESSION"), codex: process.env.CODEX_THREAD_ID, claude: process.env.CLAUDE_CODE_SESSION_ID, provider: env("PROVIDER") })) return;
  await nameSession(event);
  const lease = await json(join(directory, "hooks-enabled.json"));
  if (lease.expiresAt < Date.now() || !lease.clientEntry) return;
  // A Paseo 0.16 background agent (another plugin's helper) gets nothing from Follow-up: no context, no Stop-hook
  // nudge. The worker lists them as it learns of them (server/background-agents.ts); Paseo doesn't say so at launch.
  const background = await json(join(directory, "background-agents.json")).catch(() => null);
  if (Array.isArray(background?.agents) && background.agents.includes(agentId)) return;
  const instance = native ? await json(join(directory, "tools-instance.json")).catch(() => null) : null;
  const detached = toolsDetached(native, instance, native ? await json(join(directory, "hook-state", `native-${agentId}.json`)).catch(() => null) : null);
  // Detached: name the bridge's tools everywhere below, and include the bridge paragraph.
  if (detached) native = false;
  // The Overseer: a fresh digest at the start of every turn; no sidebar bookkeeping and no Stop-hook nudge.
  if (env("OVERSEER") === "1") {
    if (event.hook_event_name === "SessionStart") {
      // Its own role text only (invariant 1153): no done-per-turn needs_you and no Wait, which it never uses.
      const extras = await nativeExtras(await json(join(directory, "brief.json")).catch(() => null));
      if (extras.length) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: extras.join("\n\n") } }) + "\n");
      return;
    }
    // assistant-hands-big-work-to-a-workspace: one plain nudge when it starts a subagent anyway, at most once in 10 minutes.
    if (event.hook_event_name === "PostToolUse") {
      // It waits on other agents' PRs: the same nudge as any root agent's, at most once in 10 minutes (it has no turn marker).
      if (/^[\w-]+$/.test(agentId) && pollsGithub(event.tool_name, event.tool_input)) {
        const saidPath = join(directory, "hook-state", `overseer-polled-${agentId}.json`);
        const said = (await json(saidPath).catch(() => null))?.at;
        if (typeof said === "number" && Date.now() - said < 10 * 60_000) return;
        await save(saidPath, { at: Date.now() }).catch(() => undefined);
        process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: named(pollNudge(pollFor(event.tool_input)), native) } }) + "\n");
        return;
      }
      if (!startsSubagent(event.tool_name, event.tool_input) || !/^[\w-]+$/.test(agentId)) return;
      const nudgedPath = join(directory, "hook-state", `overseer-nudged-${agentId}.json`);
      const last = (await json(nudgedPath).catch(() => null))?.at;
      if (typeof last === "number" && Date.now() - last < 10 * 60_000) return;
      await save(nudgedPath, { at: Date.now() }).catch(() => undefined);
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: assistantSubagentNudge } }) + "\n");
      return;
    }
    const askedPath = join(directory, "hook-state", `assistant-touched-${agentId}.json`);
    const openAsks = async () => { const f = await json(join(directory, "assistant-asks.json")).catch(() => null); return f?.agentId === agentId ? shownAsks(f.asks, Date.now()) : []; };
    // a-touched-ask-is-settled: how the turn left the asks the developer's words touched. Never a word here (invariant 995):
    // what was left is said at the next turn's start, once.
    if (event.hook_event_name === "Stop") {
      const turn = await json(askedPath).catch(() => null);
      if (!turn?.open) return;
      const reply = typeof event.last_assistant_message === "string" && event.last_assistant_message.trim() ? event.last_assistant_message : null;
      const touched = Array.isArray(turn.touched) ? turn.touched : [], out = settledAsks(touched, touched.length ? await openAsks() : [], reply);
      await save(askedPath, { left: out.left });
      const countPath = join(directory, "assistant-asks-count.json");
      await save(countPath, countAsks(await json(countPath).catch(() => null), new Date().toISOString().slice(0, 10), { turns: 1, touching: touched.length ? 1 : 0, ...Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.length])) }));
      return;
    }
    if (event.hook_event_name !== "UserPromptSubmit") return;
    const seenPath = join(directory, "hook-state", `overseer-seen-${agentId}.json`);
    const seen = await json(seenPath).catch(() => null);
    const { file } = await freshDigest(() => json(join(directory, "overseer-digest.json")).catch(() => null), seen);
    const digest = file?.agentId === agentId ? overseerDigest(file, seen) : null;
    if (digest) await save(seenPath, { ...digest.seen, ...(file.builtAt ? { builtAt: file.builtAt } : {}) });
    // the-assistant-sees-its-open-asks: a file of its own, so it is current when the digest is old or skipped.
    const open = await openAsks(), asks = assistantAsksText(open, Date.now());
    const before = await json(askedPath).catch(() => null), still = ids => (Array.isArray(ids) ? ids : []).filter(id => open.some(a => a.id === id));
    const theirs = open.length ? ownWords(developerText(event.prompt) ?? "").trim() : "";
    // A message that joins a running turn: what the turn already touched stays with it, settled or not.
    const running = before?.open ? before.touched ?? [] : [], now = touchedAsks(theirs, open);
    const touched = [...new Set([...running, ...now])], left = before?.open ? [] : still(before?.left).filter(id => !now.includes(id));
    if (theirs || before) await save(askedPath, { open: before?.open === true || !!theirs, touched }).catch(() => undefined);
    const text = [[asks, asks ? touchedAsksLine(now, left) : null].filter(Boolean).join("\n"), digest?.text].filter(Boolean).join("\n\n");
    if (text) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: text } }) + "\n");
    return;
  }
  // scopes.json is a few KB; this hook runs on every tool call. Older workers don't write it: read state.json.
  const scopes = await json(join(directory, "scopes.json")).catch(() => null);
  let workspace = null; let contributor = false; let workflow; let demoted = null; let due = []; let run = null; let runFile = null; let rollup = null; let nothingMoving = null; let updates = []; let howTo = null;
  // coordination: tasks handed to this agent in a workspace it isn't main or contributor of (server/scopes.ts ownerScopes).
  const ownerEntry = scopes?.owners?.[agentId];
  const owner = ownerEntry && typeof ownerEntry === "object" ? { tasks: Array.isArray(ownerEntry.tasks) ? ownerEntry.tasks : [], due: Array.isArray(ownerEntry.due) ? ownerEntry.due : [] } : null;
  // 985.2: tasks Follow-up closed that this agent owns or is linked to, in any workspace and any role.
  const closedList = Array.isArray(scopes?.closed?.[agentId]) && scopes.closed[agentId].length ? scopes.closed[agentId] : null;
  // every-developer-turn-has-a-disposition: scopes.json says `dispositions: true` only while the switch is on.
  const dispositionsOn = scopes?.dispositions === true || scopes?.dispositions === "dry-run";
  // Its dry run (on by default): the line is logged to turn-dispositions.jsonl for the shadow, never said.
  const dispositionDry = scopes?.dispositions === "dry-run";
  const pendingPath = /^[\w-]+$/.test(agentId) ? join(directory, "hook-state", `dispositions-${agentId}.json`) : null;
  const pendingChange = async change => { if (pendingPath) await save(pendingPath, pickDisposition(await json(pendingPath).catch(() => null), change, Date.now())).catch(() => undefined); };
  if (scopes?.agents) { const entry = scopes.agents[agentId]; if (entry && entry.role !== "recovery") { workspace = { id: entry.workspaceId }; contributor = entry.role === "contributor"; workflow = entry.workflow; demoted = contributor ? demotedNotice(entry.demoted) : null; due = Array.isArray(entry.due) ? entry.due : []; run = entry.run && typeof entry.run === "object" ? entry.run : null; runFile = typeof entry.runFile === "string" && entry.runFile ? entry.runFile : null; rollup = entry.role === "main" && entry.rollup && typeof entry.rollup.line === "string" && entry.rollup.prs && typeof entry.rollup.prs === "object" ? entry.rollup : null; nothingMoving = entry.role === "main" && Array.isArray(entry.nothingMoving) && entry.nothingMoving.length ? entry.nothingMoving : null; updates = entry.role === "main" && Array.isArray(entry.updates) ? entry.updates : []; howTo = entry.role === "main" && typeof entry.howTo === "string" && entry.howTo ? entry.howTo : null; } }
  else {
    const state = await json(join(directory, "state.json")).catch(() => ({ workspaces: [] }));
    workspace = state.workspaces.find(w => (w.mainAgentId === agentId || w.contributorAgentIds?.includes(agentId)) && w.enable_tracking && !w.archived) ?? null;
    contributor = !!workspace && workspace.mainAgentId !== agentId;
  }
  // the-task-is-the-report: the task updates the main agent hasn't heard, and saying them (once: this hook's receipt). In
  // its dry run (scopes.json `updates: "dry-run"`) the text only goes to task-updates.jsonl.
  const updatesPath = updates.length && /^[\w-]+$/.test(workspace.id) ? join(directory, "hook-state", `updates-${workspace.id}.json`) : null;
  const unheard = async () => updatesPath ? freshUpdates(updates, await json(updatesPath).catch(() => null), await json(join(directory, "hook-state", `updates-sent-${workspace.id}.json`)).catch(() => null)) : [];
  const sayUpdates = async (fresh, how) => {
    if (!fresh.length) return null;
    const text = taskUpdatesText(fresh.map(u => u.line)), heard = namedUpdates(fresh), live = scopes.updates === true, now = Date.now();
    await save(updatesPath, updatesReceipt(updates, await json(updatesPath).catch(() => null), heard, now)).catch(() => undefined);
    await appendFile(join(directory, "task-updates.jsonl"), JSON.stringify({ at: new Date(now).toISOString(), dryRun: !live, how, workspaceId: workspace.id, agentId, keys: heard.map(u => u.key), text }) + "\n").catch(() => undefined);
    return live ? text : null;
  };
  // An agent below a main agent that runs agents itself (scopes.json `howTo`, by agent).
  if (!howTo && typeof scopes?.howTo?.[agentId] === "string") howTo = scopes.howTo[agentId];
  // Compacted or cleared: its context no longer has the text, so the next start of one of its agents makes it due again.
  if (event.hook_event_name === "SessionStart" && ["compact", "clear"].includes(event.source) && /^[\w-]+$/.test(agentId)) await rm(join(directory, "hook-state", `how-to-${agentId}.json`), { force: true }).catch(() => undefined);
  // the-how-to-comes-once: scopes.json carries it only while a second agent this agent started made it due; the
  // receipt is made first and only once (`wx`), so two tool calls that end together say it once.
  const sayHowTo = async () => howTo && /^[\w-]+$/.test(agentId) && await writeFile(join(directory, "hook-state", `how-to-${agentId}.json`), JSON.stringify({ at: new Date().toISOString(), by: "hook" }), { flag: "wx", mode: 0o600 }).then(() => true, () => false) ? howTo : null;
  // The brief nudge applies to root agents launched with FOLLOW_UP_BRIEF, tracked or not.
  const provider = env("BRIEF") || null;
  const brief = provider ? await json(join(directory, "brief.json")).catch(() => null) : null;
  if (!workspace && !(brief?.enable_inbox && brief?.enable_brief_nudge) && !(native && env("ROOT") === "1")) {
    // Every other Claude session with Wait (subagents, untracked agents) still gets Wait's guidance, once per session.
    if (["PostToolUse", "UserPromptSubmit"].includes(event.hook_event_name)) { const text = await sayHowTo(); if (text) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event.hook_event_name, additionalContext: text } }) + "\n"); }
    if (event.hook_event_name === "SessionStart") { const extras = await waitExtras(); if (extras.length) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: extras.join("\n\n") } }) + "\n"); }
    return;
  }
  // Display switches that take a feature from agents (brief.json; unreadable: none off, invariant 7).
  const off = featuresOff(brief ?? (workspace ? await json(join(directory, "brief.json")).catch(() => null) : null));
  const context = () => workspaceInstructions({ contributor, workflow, clientEntry: lease.clientEntry, off });
  // Paseo 0.17: the workspace text is in the system prompt (part "workspace"), and hook-state/prompt-<agent>.json records
  // which. Left out while it is still that text; a changed one (a role or workflow change, an enrollment) is said once,
  // here or in the next Follow-up tool result, whichever comes first, and recorded (server/session-prompt.ts).
  const recordPath = join(directory, "hook-state", `prompt-${agentId}.json`);
  const workspacePart = async () => {
    if (!workspace) return null;
    const text = context();
    if (!inPrompt.has("workspace")) return text;
    const record = await json(recordPath).catch(() => null);
    // Only offered by an open the hook can't see launch (server/prompt-offers.ts): the next Follow-up tool result settles it.
    return record && [record.hash, record.offered].includes(digest(text)) ? null : text;
  };
  const recordSaid = async text => { if (inPrompt.has("workspace") && workspace && text.includes(context())) await save(recordPath, { hash: digest(context()), at: Date.now() }).catch(() => undefined); };
  const sessionText = async () => [await workspacePart(), ...await nativeExtras(brief), ...await waitExtras(), (workspace || env("ROOT") === "1") && !inPrompt.has("checks") ? say(checksLineFor(workflow)) : null].filter(Boolean).join("\n\n");
  const name = event.hook_event_name;
  if (!["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop"].includes(name)) return;
  const session = createHash("sha256").update(String(event.session_id ?? agentId)).digest("hex").slice(0, 24);
  const path = join(directory, "hook-state", `${agentId}-${session}.json`);
  const turn = await json(path).catch(() => null);
  const emit = text => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: name, additionalContext: text } }) + "\n");
  // The outside run's line, only when it changes (docs/outside-runs.md#what-agents-hear): every SessionStart (a fresh or
  // compacted context), then the first prompt after the run opens or closes. Recorded per agent.
  const runLinePath = join(directory, "hook-state", `run-line-${agentId}.json`);
  const runSay = async fresh => {
    const said = await json(runLinePath).catch(() => null);
    const change = runLineChange(run, fresh ? null : said);
    if ((change.record?.line ?? null) !== (said?.line ?? null)) await save(runLinePath, change.record ?? {}).catch(() => undefined);
    return change.text ? say(change.text) : null;
  };
  if (name === "SessionStart") {
    const text = await sessionText();
    const line = await runSay(true);
    if (text) { await save(path, { ...turn, contextHash: digest(text) }); await recordSaid(text); }
    if (text || line) emit([text, line].filter(Boolean).join("\n\n"));
    return;
  }
  if (name === "UserPromptSubmit") {
    if (turn?.stopped && String(event.prompt ?? "").startsWith(stopReason)) return;
    const text = await sessionText(); const hash = text ? digest(text) : null;
    // Lost the main role (make_main_agent, Make main agent, or a handover): said once, on the next turn.
    const tellDemoted = demoted && turn?.demotedNotice !== demoted.at;
    const line = await runSay(false);
    // The turn's start, for a bookkeeping turn at Stop: the run file and the working tree as they were.
    // The working tree as it was, for a tracked agent: a turn whose tools left no trace (a call that failed part way)
    // still counts as changed at Stop when the tree moved (sync-only-after-a-changing-turn).
    const tree = workspace || runFile ? await treePrint(event.cwd) : null;
    const print = runFile ? { run: await runPrint(runFile), tree } : null;
    // needs-you-only-after-a-changing-turn: a card's answer arriving (already recorded) changed the developer's report.
    const startedAt = Date.now();
    // every-developer-turn-has-a-disposition: the main agent's turn the developer started with a request (never the
    // continuation Follow-up's own line caused: a provider that replays it as a prompt names the turn it asked about).
    const words = dispositionsOn && workspace && !contributor && !(turn?.dispositionSaid && String(event.prompt ?? "").includes(`(turn ${turn.dispositionSaid})`)) ? ownWords(developerText(event.prompt)) : null;
    const request = words && developerAsk(words).ask ? { turn: turnId(agentId, startedAt), at: startedAt, words: words.replace(/\s+/g, " ").slice(0, 120) } : null;
    // any-agent-starts-a-workspace: only a main agent that has the tool hears about it.
    const wantsWorkspace = workspace && !contributor && !off.includes("start_workspace") && mentionsNewWorkspace(ownWords(developerText(event.prompt)));
    await save(path, { startedAt, ...(wantsWorkspace ? { wantsWorkspace: true } : {}), ...(request ? { ask: request } : {}), dirtyAt: null, workAt: null, ...(answerPrompt(event.prompt) ? { reportAt: startedAt } : {}), tree, lastToolAt: null, stopped: false, quietRevision, contextHash: hash, ...(print ? { print } : {}), ...(turn?.detachedNotice ? { detachedNotice: turn.detachedNotice } : {}), ...(tellDemoted || turn?.demotedNotice ? { demotedNotice: tellDemoted ? demoted.at : turn.demotedNotice } : {}) });
    // a-count-never-costs-a-turn (876.2): the finished-task count a turn end didn't carry rides on this prompt's text.
    const donePath = (rollup?.done || rollup?.merged) && /^[\w-]+$/.test(agentId) ? join(directory, "hook-state", `rollup-${agentId}.json`) : null;
    const done = donePath ? promptDone("main", rollup, await json(donePath).catch(() => null)) : { line: null, receipt: null };
    // Invariant 921: a role that lists tools this session wasn't opened with, said once per role (the record's `told`).
    const toolsPath = /^[\w-]+$/.test(agentId) ? join(directory, "hook-state", `tools-${agentId}.json`) : null;
    const toolsRecord = toolsPath ? await json(toolsPath).catch(() => null) : null;
    const restart = restartNoticeFor(toolsRecord, workspace ? (contributor ? "contributor" : "main") : null, { inbox: (brief ?? await json(join(directory, "brief.json")).catch(() => null))?.enable_inbox === true, native });
    if (restart) await save(toolsPath, { ...toolsRecord, told: restart.told }).catch(() => undefined);
    // Issue #928 (invariant 995): the card's open ask, named here at the turn's start, never by a Stop continuation;
    // only to a session that can call record_answer (invariant 921).
    const ask = !contributor && provider && hasPartTool(sessionToolsFor(toolsRecord, workspace ? "main" : null), "stillOpen") ? await openAsk(agentId, event.prompt) : null;
    const out = [text && shouldRepeat(env("PROVIDER"), turn, hash) ? text : null, tellDemoted ? demoted.text : null, restart?.text, line, done.line ? say(done.line) : null, await sayUpdates(await unheard(), "prompt"), await sayHowTo(), ask].filter(Boolean);
    if (out.length) { emit(out.join("\n\n")); await recordSaid(out.join("\n\n")); }
    if (done.receipt) await save(donePath, done.receipt).catch(() => undefined);
    return;
  }
  if (name === "PostToolUse") {
    // Said once per session per worker: the tools stay detached until the session reopens.
    const notice = detached && turn?.detachedNotice !== instance.instance;
    // Once per turn (the turn's start, or the session's when no prompt was seen), and never a block.
    const turnId = turn?.startedAt || 0;
    const pollsLab = (workspace || env("ROOT") === "1") && turn?.pollNudged !== turnId && pollsGitlab(event.tool_name, event.tool_input);
    const polling = pollsLab || (workspace || env("ROOT") === "1") && turn?.pollNudged !== turnId && pollsGithub(event.tool_name, event.tool_input);
    const nudge = polling ? pollNudge(pollsLab ? undefined : pollFor(event.tool_input), { lab: pollsLab }) : "";
    const tool = String(event.tool_name ?? "");
    const args = JSON.stringify(event.tool_input ?? {});
    const trackedTool = isFollowTool(tool) || isBridgeCall(args, join(directory, "mcp.mjs"));
    // Invariant 439: agents' gh commands, one line each (minute and command words), appended for the worker to count.
    const gh = ghCommands(event.tool_name, event.tool_input);
    if (gh.length) { const m = Math.floor(Date.now() / 60_000); await appendFile(join(directory, "hook-state", "gh-commands.jsonl"), gh.map(c => JSON.stringify({ m, c })).join("\n") + "\n").catch(() => undefined); }
    const links = openedBy(event.tool_name, event.tool_input, event.tool_response);
    if (links.length) await appendFile(join(directory, "hook-state", "opened-prs.jsonl"), JSON.stringify({ a: agentId, l: links }) + "\n").catch(() => undefined);
    // Another tool asked the developer this turn (PostToolUse fires only on success): the Stop nudge stays quiet.
    const asked = !trackedTool && isAskInput(event.tool_input) ? { askedAt: Date.now() } : {};
    // coordination: a call that tells another agent where work stands (update_obligation, a message to an agent).
    const reported = isAgentReport(event.tool_name, event.tool_input);
    // needs-you-only-after-a-changing-turn: a Follow-up call that changes the developer's report (reportCall).
    const reportChange = trackedTool && reportCall(`${tool} ${args}`);
    // a-hand-off-carries-its-task: a brief that starts another agent and names none of the caller's open tasks gets one
    // line. scopes.json carries `tasks` only while Hand-offs link their task is on.
    const unlinked = unlinkedHandoff(event.tool_name, event.tool_input, scopes?.tasks, workspace?.id ?? null, owner?.tasks ?? []) ? say(unlinkedBriefLine) : null;
    if (!workspace) {
      // An owner outside any tracked workspace: its turn's work and reports count for the owner line at Stop. A root
      // agent's work and report changes count for its needs_you nudge (needs-you-only-after-a-changing-turn).
      const owning = !!(owner?.tasks.length || owner?.due.length);
      const rooted = !!provider;
      const worked = (owning || rooted) && !trackedTool && !asked.askedAt && !readOnlyCall(tool, event.tool_input);
      const changedReport = rooted && reportChange;
      if (notice || polling || asked.askedAt || worked || changedReport || (owning && reported)) await save(path, { ...turn, ...asked, ...(worked ? { workAt: Date.now() } : {}), ...(changedReport ? { reportAt: Date.now() } : {}), ...(owning && reported ? { reportedAt: Date.now() } : {}), ...(notice ? { detachedNotice: instance.instance } : {}), ...(polling ? { pollNudged: turnId } : {}) });
      if (notice || polling || unlinked) emit([notice ? detachedNotice : null, polling ? say(nudge) : null, unlinked].filter(Boolean).join("\n\n"));
      return;
    }
    // every-developer-turn-has-a-disposition: a call that records the ask (or hands it off naming a task) disposes of it;
    // after the line, the call that answers it clears the turn from the pending list (a-disposition-is-asked-once).
    const disposing = dispositionsOn && disposingCall(event.tool_name, event.tool_input, Array.isArray(scopes?.tasks?.[workspace.id]) ? [...scopes.tasks[workspace.id], ...(owner?.tasks ?? []).map(t => String(t?.id ?? ""))] : null);
    const cleared = dispositionsOn ? clearedTurn(tool, event.tool_input) ?? (disposing && turn?.dispositionSaid ? turn.dispositionSaid : null) : null;
    if (cleared) await pendingChange({ clear: cleared });
    // The shadow's signals: what this call leaves open, unless it named a task (then it's the disposition).
    const opened = dispositionsOn && turn?.ask && !disposing ? openWork(event.tool_name, event.tool_input) : null;
    const dirty = !trackedTool && /(bash|shell|exec_command|write_stdin|edit|write|apply_patch|notebook)/i.test(tool);
    const upgrade = turn?.quietRevision !== quietRevision;
    const madeOwn = !!turn?.wantsWorkspace && !contributor && makesWorkspace(tool, event.tool_input, workspace.id);
    // A dirty call is dated from when it could have started (the previous tool's end), not when it ended: a call that
    // itself confirms sync, through any bridge spelling, then still satisfies the Stop check, which reads the
    // sync record the RPC handler wrote rather than tool names.
    const now = Date.now();
    const callStart = turn?.lastToolAt || turn?.startedAt || now;
    await save(path, { ...turn, ...asked, ...(madeOwn ? { wantsWorkspace: false } : {}), startedAt: turn?.startedAt ?? (dirty ? callStart : 0), stopped: turn?.stopped ?? false, ...(dirty ? { dirtyAt: callStart } : {}), ...(!trackedTool && !asked.askedAt && !readOnlyCall(tool, event.tool_input) ? { workAt: now } : {}), ...(trackedTool ? { followAt: now } : {}), ...(disposing ? { disposedAt: now } : {}), ...(opened && !(turn?.open ?? []).includes(opened) ? { open: [...(turn?.open ?? []), opened] } : {}), ...(trackedTool && /record_answer/.test(`${tool} ${args}`) ? { answeredAt: now } : {}), ...(reportChange ? { reportAt: now } : {}), quietRevision, lastToolAt: now, ...(reported ? { reportedAt: now } : {}), ...(notice ? { detachedNotice: instance.instance } : {}), ...(polling ? { pollNudged: turnId } : {}) });
    const text = [upgrade ? quietInstruction : null, notice ? detachedNotice : null, polling ? say(nudge) : null, unlinked, madeOwn ? say(ownWorkspaceNudge) : null, await sayHowTo()].filter(Boolean).join("\n\n");
    if (text) emit(text);
    return;
  }
  if (event.stop_hook_active || turn?.stopped || event.background_tasks?.length) return;
  const synced = await json(join(directory, "hook-state", `sync-${agentId}.json`)).catch(() => null);
  const called = await json(join(directory, "hook-state", `needs-you-${agentId}.json`)).catch(() => null);
  const settled = await json(join(directory, "hook-state", `settled-${agentId}.json`)).catch(() => null);
  const replied = await json(join(directory, "hook-state", `replied-${agentId}.json`)).catch(() => null);
  // due-by-fact: the receipt is the workspace's, so the main agent and the task's worker share the cap.
  const receiptPath = workspace && /^[\w-]+$/.test(workspace.id) ? join(directory, "hook-state", `task-nudges-${workspace.id}.json`) : null;
  // The outside run: this agent's open ask counts as asked; a turn that moved only the run's file is bookkeeping.
  let askedRun = !!(run?.open && Array.isArray(run.asks) && run.asks.length);
  let bookkeeping = false;
  if (runFile && turn?.print?.run) {
    const after = await runPrint(runFile);
    if (after && (after.size !== turn.print.run.size || after.mtimeMs !== turn.print.run.mtimeMs)) {
      if (!askedRun && workspace) askedRun = (await runAsks(runFile, workspace.id, agentId, !contributor)).length > 0;
      bookkeeping = bookkeepingTurn(turn.print, { run: after, tree: await treePrint(event.cwd) }, !!(turn.followAt && turn.followAt >= (turn.startedAt ?? 0)));
    }
  }
  // Changed: a tool that isn't Follow-up's ran, or the working tree moved; a tree that can't be read counts as moved.
  const treeMoved = workspace && !turn?.workAt ? await treeMovedSince(turn, event.cwd) : false;
  // coordination: the owner's receipt is its own (it may own tasks in several workspaces).
  const ownerPath = owner && /^[\w-]+$/.test(agentId) ? join(directory, "hook-state", `owner-nudges-${agentId}.json`) : null;
  const ownerReceipt = ownerPath ? await json(ownerPath).catch(() => ({})) : {};
  // pr-events-go-to-the-pr-owner: the receipt holds each PR's state this agent last heard (the worker adds what its watch told).
  const rollupPath = rollup && /^[\w-]+$/.test(agentId) ? join(directory, "hook-state", `rollup-${agentId}.json`) : null;
  const rollupHeard = rollupPath ? await json(rollupPath).catch(() => null) : null;
  const rollupSaid = rollupHeard?.prs ?? null, rollupDoneSaid = rollupHeard?.done ?? null, rollupMergedSaid = rollupHeard?.merged ?? null;
  // a-nudge-checks-the-leaf-first: the main agent's one list of tasks nothing moves, once an hour, each task once.
  const movingPath = nothingMoving && /^[\w-]+$/.test(agentId) ? join(directory, "hook-state", `nothing-moving-${agentId}.json`) : null;
  const nothingMovingSaid = movingPath ? await json(movingPath).catch(() => null) : null;
  // 985.2: each close this agent hasn't heard, once (its own receipt).
  const closedPath = closedList && /^[\w-]+$/.test(agentId) ? join(directory, "hook-state", `closed-${agentId}.json`) : null;
  const closedSaid = closedPath ? await json(closedPath).catch(() => null) : null;
  const decision = stopDecision({ toolsOff: env("TOOLS") === "off", workspace, contributor, root: !!provider, brief, agentId, turn, synced, called, settled, due: receiptPath ? due : [], receipt: receiptPath && due.length ? await json(receiptPath).catch(() => ({})) : {}, now: Date.now(), askedRun, bookkeeping, treeMoved, replied, owner: ownerPath ? owner : null, ownerReceipt, rollup: rollupPath ? rollup : null, rollupSaid, rollupDoneSaid, rollupMergedSaid, nothingMoving: movingPath ? nothingMoving : null, nothingMovingSaid, closed: closedPath ? closedList : null, closedSaid, dispositionDry, updates: await unheard(), tools: /^[\w-]+$/.test(agentId) ? sessionToolsFor(await json(join(directory, "hook-state", `tools-${agentId}.json`)).catch(() => null), workspace ? (contributor ? "contributor" : "main") : null) : null });
  // every-developer-turn-has-a-disposition, dry run: the turn the line would name goes to the shadow log and the pending
  // list (the compaction check reads it); the agent hears nothing and its turn ends as it would have.
  if (decision.shadow) {
    const row = { v: 1, at: new Date().toISOString(), agentId, workspaceId: workspace?.id ?? null, turn: decision.shadow.turn, askedAt: new Date(decision.shadow.at).toISOString(), words: String(turn?.ask?.words ?? ""), open: [...(turn?.open ?? []), ...(promisesLater(event.last_assistant_message) ? ["promise"] : [])], line: dispositionLine(new Date(decision.shadow.at).toISOString().slice(11, 16) + " UTC", decision.shadow.turn) };
    await appendFile(join(directory, "turn-dispositions.jsonl"), JSON.stringify(row) + "\n").catch(() => undefined);
    await pendingChange({ add: { turn: decision.shadow.turn, at: row.askedAt, words: row.words } });
    if (!decision.any) { await save(path, { ...turn, dispositionSaid: decision.shadow.turn }); return; }
  }
  if (!decision.any) return;
  if (decision.receipt) await save(receiptPath, decision.receipt).catch(() => undefined);
  if (decision.owner?.receipt && ownerPath) await save(ownerPath, decision.owner.receipt).catch(() => undefined);
  if (decision.rollup && rollupPath) await save(rollupPath, rollupReceipt(rollupHeard, { prs: rollup.prs, done: rollup.done, merged: rollup.merged }, Date.now())).catch(() => undefined);
  if (decision.moving?.receipt && movingPath) await save(movingPath, decision.moving.receipt).catch(() => undefined);
  if (decision.closed?.receipt && closedPath) await save(closedPath, decision.closed.receipt).catch(() => undefined);
  if (decision.disposition) await pendingChange({ add: { turn: decision.disposition.turn, at: new Date(decision.disposition.at).toISOString(), words: String(turn?.ask?.words ?? "") } });
  await save(path, { ...turn, startedAt: turn?.startedAt ?? Date.now(), stopped: true, ...(decision.nudge ? { nudgedAt: Date.now() } : {}), ...(decision.disposition || decision.shadow ? { dispositionSaid: (decision.disposition ?? decision.shadow).turn } : {}) });
  // The reply this Stop interrupts is the agent's real answer; what it says after the bookkeeping continuation answers
  // Follow-up. The inbox reports this one as the Finished reason (server/inbox-classifier.ts finishedReply).
  if (typeof event.last_assistant_message === "string" && event.last_assistant_message.trim()) await save(join(directory, "hook-state", `bookkeeping-${agentId}.json`), { at: Date.now(), reply: event.last_assistant_message.slice(0, 4000) }).catch(() => undefined);
  const reasons = [detached ? detachedNotice : null, decision.due.length ? dueBlock(decision.due, native) : null, decision.sync ? `${stopReason} ${syncBookkeeping} ${say(syncCall)}` : null, decision.nudge ? say(nudgeReasonFor(decision.nudgeTasks !== false)) : null, decision.stillOpen.length ? say(stillOpenLine(decision.stillOpen)) : null, decision.owner && (decision.owner.lines.length || decision.owner.due.length) ? ownerBlock(decision.owner, native, scopes?.updates === true) : null, decision.rollup, await sayUpdates(decision.updates ?? [], "turn-end"), decision.moving?.lines.length ? nothingMovingBlock(decision.moving.lines, native) : null, decision.closed?.lines.length ? closedBlock(decision.closed.lines) : null, decision.disposition ? say(dispositionLine(new Date(decision.disposition.at).toISOString().slice(11, 16) + " UTC", decision.disposition.turn)) : null].filter(Boolean);
  // Invariant 1378: detached already names the bridge.
  const where = native ? unprovenLine(decision, env("PROVIDER")) : null;
  if (where && /^[\w-]+$/.test(agentId) && toolsUnproven(await json(join(directory, "hook-state", `tools-${agentId}.json`)).catch(() => null))) reasons.push(where);
  // Invariant 203: this continuation is a model call Follow-up causes in the agent's turn (the developer's own turns too),
  // so it is one row of the usage record. Its tokens are inside the agent's turn; the row counts it and sizes the ask.
  const usageRow = { v: 1, at: new Date().toISOString(), kind: "agent-turn", name: "stop-hook", trigger: "background", provider: "claude", model: "", workspaceId: workspace?.id ?? null, ok: true, reason: null, inputTokens: null, cachedInputTokens: null, outputTokens: null, costUsd: null, durationMs: 0, promptChars: reasons.join("\n\n").length };
  await appendFile(join(directory, "usage.jsonl"), JSON.stringify(usageRow) + "\n").catch(() => undefined);
  process.stdout.write(JSON.stringify(stopOutput(env("PROVIDER"), event, reasons.join("\n\n"))) + "\n");
}
/**
 * Invariant 246, a-turn-end-reminder-is-never-an-error: how the Stop hook keeps a turn going. Claude Code shows any
 * `decision: "block"` to the user as "Stop hook error occurred", while Stop's `additionalContext` continues the turn
 * with the same words and shows nothing (proven on Claude Code 2.1.323). Codex's Stop hook can only block, and its
 * continuation is a hidden hook prompt Paseo doesn't draw. Codex is told by its provider or by the `turn_id` its Stop
 * input carries (Claude Code's has none), so a Codex-based provider never gets a field it would ignore.
 */
export function stopOutput(provider, event, text) {
  const codex = provider === "codex" || typeof event?.turn_id === "string";
  return codex ? { decision: "block", reason: text } : { hookSpecificOutput: { hookEventName: "Stop", additionalContext: text } };
}
// Tests import shouldNudge without running the hook; the worker imports workspaceInstructions the same way.
/**
 * hook-import-never-runs-main: main() reads a hook event from stdin, so it runs only when this file is the script node
 * was started with (the hook command, `node <path>`). An import (a test, the worker's system-prompt copy) only loads
 * the functions, with or without FOLLOW_UP_HOOK_IMPORT: inside an agent's shell stdin never closes, and an import that
 * ran main() waited on it forever.
 */
function runAsHook() {
  if (env("HOOK_IMPORT") === "1" || globalThis.followUpHookLibrary) return false;
  try { return !!process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
}
if (runAsHook()) main().catch(() => {});
