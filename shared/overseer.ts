import { clipText } from "./clip-text";
import { prState } from "./finished";
import { checksState } from "./pr-status";
import { searchRows } from "./search";
import { sendingOf, type Sending } from "./sending";
import { ANSWER_PREFIX, PRESS_LINE, OTHER_LABEL, parseAnswerMessage, parseAnswersMessage } from "./questions";
import { onBehalfOf } from "./actor";
import { ENVELOPE_SEPARATOR, envelopeParts } from "./queue";
import { z } from "zod";
import { HOME_GROUPS, buildHome, type HomeGroupId, type PaseoWorkspaceLite, type Workstream } from "./home";
import type { InboxRow } from "./inbox";
import type { ListWorkspace as Workspace } from "./list";
import type { Priority } from "./priorities";
import { githubRefsIn, prRef, refsIn } from "./forge";
import { keysFromBranch, linearKeyMatches, linearKeysIn } from "./about";
import { lazySchema } from "./lazy-schema";
import { rowChips, type RowChips } from "./row-chips";
import { ASSISTANT_KEY } from "./assistant-key";
import { ownWords } from "./agent-text.mjs";
import { plainApostrophes } from "./apostrophes";
import { UNCHECKED_PREFIX, UNPROVEN_PREFIX } from "./message-sender";
import { nameWords } from "./words";

/**
 * The Overseer (1.4.0-beta.0): one long-lived agent the developer talks to about the work and the other agents.
 * It routes asks to the agent that owns them and never does the work itself. Everything here is pure, so routing,
 * the digest and the forwarded-message rule are tested without a host.
 */

/** The label Follow-up puts on the Overseer agent. Discovery, tracking and the inbox counts skip agents carrying it. */
export const OVERSEER_LABEL = "follow-up.overseer";
export const OVERSEER_TITLE = "Assistant";
/** The title versions before 2.8.0 gave its Paseo agent and workspace: matched to rename them, never shown. */
export const LEGACY_OVERSEER_TITLE = "Overseer";
/** Prefix on every task the Overseer forwards, so the receiving agent knows whose words they are. */
export const PRESSED_PREFIX = "From the Assistant, sent on the developer's press:";
export const FORWARD_PREFIX = "From the developer via the Assistant:";
/**
 * Every prefix a forwarded message has carried. An earlier one named the developer; old transcripts keep that spelling,
 * so anything that recognises a forward checks all of them (isForwarded).
 */
/** Before 2.8.0 the Assistant was called the Overseer: messages already in chats keep the old prefixes, still read as forwards. */
export const FORWARD_PREFIXES = [FORWARD_PREFIX, "From the developer via Overseer:", "From Tom via Overseer:"] as const;
export const isForwarded = (text: string) => FORWARD_PREFIXES.some(p => text.trimStart().startsWith(p));

export const overseerStateSchema = lazySchema(() => z.object({
  version: z.literal(1),
  agentId: z.string().nullable(),
  workspaceId: z.string().nullable(),
  startedAt: z.string().nullable(),
  /** How many times Follow-up created it (1 = the first start). Recreations carry a handoff summary. */
  generation: z.number().int().nonnegative(),
  /** Set when the last recreation failed, shown on the pinned row. */
  error: z.string().nullable().default(null),
  /** The agents it ran as before, newest first: what the developer wrote to them still counts (a-true-quote-starts-it). */
  before: z.array(z.string()).optional(),
  /**
   * What it was created with (Settings -> Agents). `key` is the setting it came from ("claude" = the default, newest
   * Opus); a different key offers a restart. Older states have none and count as the default.
   */
  agent: z.object({ key: z.string(), provider: z.string(), model: z.string(), thinking: z.string().nullable(), mode: z.string().nullable() }).nullable().optional(),
}));
export type OverseerState = z.infer<typeof overseerStateSchema>;
export const EMPTY_OVERSEER: OverseerState = { version: 1, agentId: null, workspaceId: null, startedAt: null, generation: 0, error: null };

export const isOverseerAgent = (labels: Readonly<Record<string, string>> | null | undefined): boolean => labels?.[OVERSEER_LABEL] === "1";

// ---------- workstreams: what the Overseer knows about every workspace ----------

export type WorkstreamPr = { key: string; number: number; state: string; checks: "passed" | "failed" | "pending" | "not_started" | "cancelled" | "unknown"; threads: number; url: string | null };
export type WorkstreamRow = {
  workspaceId: string;
  /** The Home row this is (`agent:<id>` or `ws:<id>`): a ranked reason is shown on this row only. */
  key?: string;
  title: string;
  project: string | null;
  branch: string | null;
  group: HomeGroupId;
  agentId: string | null;
  agentStatus: string | null;
  prs: WorkstreamPr[];
  /** What the workstream asks of the developer right now (the Home line on a Needs-you row). */
  ask: string | null;
  /** The decisive word for the ask ("Permission", "Merge"), when there is one. */
  askKind: string | null;
  /** The last activity line Home shows. */
  activity: string | null;
  activityAt: string | null;
  priority: { score: number; reason: string } | null;
  /** Linear-style keys seen in the title, branch or PR titles (ACME-2468). */
  keys: string[];
  /**
   * Resting: Follow-up's dormant flag, or untracked with nothing running, no open PR and no activity in the active
   * window. Listed compactly at the end; its agent is likely unloaded, so sending to it wakes it.
   */
  dormant: boolean;
  /** Home's Sending row (shared/sending.ts): queued or sent, when and why, and whether send_repairs would go through. */
  sending?: Sending | null;
};

/** Linear team prefixes Follow-up knows (shared/linked.ts `knownTeams`); empty or absent when none are known yet. */
export type Teams = readonly string[] | null | undefined;
/** The Linear keys in some texts, through the one matcher (shared/about.ts `linearKeyMatches`, invariant 365). */
export const linearKeys = (texts: readonly (string | null | undefined)[], teams?: Teams): string[] => linearKeysIn(texts, { teams });
/**
 * The GitHub issues and pull requests some texts name, as `owner/repo#N` in lower case: links, `owner/repo#N`, and a
 * bare `#N` (kept as `#N`, which covers that number in any repository). The start gate's other kind of key: work from a
 * GitHub issue has no Linear key, so an approval that knew only Linear keys could never cover it (invariant 417).
 */
export const workRefs = githubRefsIn;
/** Every start key in some texts: Linear keys (upper case) and GitHub refs (`workRefs`). */
export const startKeys = (texts: readonly (string | null | undefined)[], teams?: Teams) => [...linearKeys(texts, teams), ...workRefs(texts)];
/** A start's key as approvals hold it: a GitHub ref in lower case, a Linear key in upper case. */
export const startKeyOf = (key: string) => /[/#]/.test(key) ? key.toLowerCase() : key.toUpperCase();
/** Whether an approved key names this start's key: the same key, or a bare `#N` for that number. */
export const sameStart = (approved: string, key: string) => approved === key || (approved.startsWith("#") && key.endsWith(approved) && /[/]/.test(key));

/** `text` without the Linear keys the matcher finds in it. */
const withoutKeys = (text: string, teams?: Teams) => {
  let out = text;
  for (const m of linearKeyMatches(text, { teams }).reverse()) out = `${out.slice(0, m.at)} ${out.slice(m.at + m.length)}`;
  return out;
};

const prChecks = (p: Workspace["prs"][number]): WorkstreamPr["checks"] => {
  const s = p.snapshot;
  if (!s?.complete) return "unknown";
  return ({ failed: "failed", running: "pending", "not-started": "not_started", cancelled: "cancelled", passed: "passed" } as const)[checksState(s)];
};

/**
 * Every workstream as the Overseer sees it: Home's own model (so groups and lines never disagree with what the
 * developer sees), plus branch, PRs, agent status and fresh priorities. The Overseer's own workspace is left out.
 */
export function workstreams(input: {
  rows: InboxRow[]; tracked: Workspace[]; paseo: PaseoWorkspaceLite[]; priorities?: readonly Priority[];
  agentStatus?: (agentId: string) => string | null; now: number; exclude?: { agentId: string | null; workspaceId: string | null } | null;
  /** The active window (default 3 days), for workspaces Follow-up doesn't track. */
  windowMs?: number;
  /** The machine holds auto-sends (the resource governor). */
  autoSendsHeld?: boolean;
}): WorkstreamRow[] {
  const ex = input.exclude;
  const rows = input.rows.filter(r => r.agentId !== ex?.agentId && (!ex?.workspaceId || r.workspaceId !== ex.workspaceId));
  const paseo = input.paseo.filter(p => p.id !== ex?.workspaceId);
  const model = buildHome({ rows, tracked: input.tracked.filter(w => w.id !== ex?.workspaceId), paseo, now: input.now, sort: "priority", priorities: input.priorities, autoSendsHeld: input.autoSendsHeld });
  const tracked = new Map(input.tracked.map(w => [w.id, w]));
  const lite = new Map(paseo.map(p => [p.id, p]));
  const statuses = new Map(rows.map(r => [r.agentId, r.status]));
  const out: WorkstreamRow[] = [];
  const seen = new Set<string>();
  for (const g of model.groups) for (const s of g.items) {
    if (!s.workspaceId || seen.has(s.workspaceId)) continue;
    seen.add(s.workspaceId);
    const row = rowOf(s, tracked.get(s.workspaceId), lite.get(s.workspaceId), s.agentId ? statuses.get(s.agentId) ?? input.agentStatus?.(s.agentId) ?? null : null);
    row.dormant = resting(row, tracked.get(s.workspaceId), input.now, input.windowMs ?? 3 * 86_400_000);
    const w = tracked.get(s.workspaceId);
    if (s.group === "sending" && w) row.sending = sendingOf(w, input.now, { held: input.autoSendsHeld });
    out.push(row);
  }
  return out;
}

function resting(r: WorkstreamRow, w: Workspace | undefined, now: number, windowMs: number): boolean {
  if (r.group === "needs" || r.group === "running" || r.group === "sending") return false;
  if (w) return !!w.dormant;
  if (r.prs.some(p => p.state === "OPEN")) return false;
  const at = r.activityAt ? Date.parse(r.activityAt) : NaN;
  return !Number.isFinite(at) || now - at >= windowMs;
}

function rowOf(s: Workstream, w: Workspace | undefined, p: PaseoWorkspaceLite | undefined, status: string | null): WorkstreamRow {
  const prs = (w?.prs ?? []).map(pr => ({ key: pr.key, number: pr.number, state: prState(pr) ?? "unknown", checks: prChecks(pr), threads: pr.snapshot?.threads?.length ?? 0, url: pr.snapshot?.url ?? null }));
  const needs = s.group === "needs";
  return {
    workspaceId: s.workspaceId!, key: s.key, title: s.title, project: s.project, branch: p?.branch ?? null, group: s.group,
    agentId: s.agentId, agentStatus: status ?? (s.group === "running" ? "running" : null), prs,
    ask: needs ? [s.word, s.line].filter(Boolean).join(": ") || null : null, askKind: needs ? s.word : null,
    activity: needs ? null : s.line || null, activityAt: s.activityAt ?? s.at,
    priority: s.priority ? { score: s.priority.score, reason: s.priority.reason } : null,
    keys: [...new Set([...linearKeys([s.title, p?.pr?.title, ...(w?.prs ?? []).map(x => x.snapshot?.title)]), ...keysFromBranch(p?.branch)])],
    dormant: false,
  };
}

const clip = (text: string, max: number) => clipText(text.replace(/\s+/g, " ").trim(), max);
const CHECK: Record<WorkstreamPr["checks"], string> = { passed: "✓", failed: "✗", pending: "…", not_started: "○", cancelled: "⊘", unknown: "?" };

/** One compact digest line for a workstream (~ 25-40 tokens). */
export function digestLine(r: WorkstreamRow): string {
  const prs = r.prs.filter(p => !["MERGED", "CLOSED"].includes(p.state)).slice(0, 3).map(p => `${prRef(p.key)}${CHECK[p.checks]}${p.threads ? ` ${p.threads}t` : ""}`);
  const merged = r.prs.filter(p => p.state === "MERGED").length;
  return [
    `${clip(r.title, 60)}${r.branch ? ` [${clip(r.branch, 40)}]` : ""}`,
    r.ask ? `asks: ${clip(r.ask, 90)}` : r.activity ? clip(r.activity, 70) : null,
    prs.length ? prs.join(" ") : merged ? `${merged} merged` : null,
    r.agentStatus && r.agentStatus !== "idle" ? r.agentStatus : null,
    r.priority ? `P${r.priority.score} ${clip(r.priority.reason, 50)}` : null,
    `ws=${r.workspaceId}${r.agentId ? ` agent=${r.agentId}` : ""}`,
  ].filter(Boolean).join(" · ");
}

/** Group order for listings: what needs the developer first, Quiet last. */
const GROUP_RANK = /* @__PURE__ */ (() => new Map(HOME_GROUPS.map((g, i) => [g, i])))();
export function orderRows(rows: WorkstreamRow[]): WorkstreamRow[] {
  return [...rows].sort((a, b) => Number(!!a.dormant) - Number(!!b.dormant) || (GROUP_RANK.get(a.group)! - GROUP_RANK.get(b.group)!) || (b.priority?.score ?? -1) - (a.priority?.score ?? -1) || (b.activityAt ?? "").localeCompare(a.activityAt ?? "") || a.workspaceId.localeCompare(b.workspaceId));
}

export const WORKSTREAMS_PAGE = 40;
/** A page of workstreams for the `workstreams` tool, optionally narrowed by group or a text filter. */
export function pageRows(rows: WorkstreamRow[], opts: { page?: number; size?: number; group?: HomeGroupId; query?: string } = {}) {
  const size = Math.min(Math.max(opts.size ?? WORKSTREAMS_PAGE, 1), 100);
  const q = opts.query?.trim().toLowerCase();
  const grouped = orderRows(rows).filter(r => !opts.group || r.group === opts.group);
  const filtered = searchRows(grouped, r => [
    { field: "name", text: r.title }, { field: "branch", text: r.branch ?? "" },
    { field: "project", text: r.project ?? "" }, { field: "ask", text: [r.ask, r.activity].filter(Boolean).join(" ") },
    { field: "linked", text: r.keys.join(" ") }, { field: "pr", text: r.prs.map(p => `${prRef(p.key)}`).join(" ") },
  ], q ?? "");
  const pages = Math.max(1, Math.ceil(filtered.length / size));
  const page = Math.min(Math.max(opts.page ?? 1, 1), pages);
  // Resting workspaces come last and compact: no per-workspace detail, and their agents are likely unloaded.
  const slice = filtered.slice((page - 1) * size, page * size).map(r => r.dormant ? { workspaceId: r.workspaceId, title: r.title, agentId: r.agentId, dormant: true as const } : r);
  return { page, pages, total: filtered.length, resting: filtered.filter(r => r.dormant).length, rows: slice };
}

// ---------- the per-turn digest ----------

/** What the daemon writes for the hook: one line per workstream and a hash per line, so the hook can diff turns. */
export type DigestFile = {
  version: 1; agentId: string;
  /** When the content last changed. The daemon rewrites the file only when `hash` moves, or for an Overseer turn. */
  at: string; total: number; needs: number;
  /** When the worker built it (a-derived-view-is-built-when-read): the hook waits briefly for one built for its turn. */
  builtAt?: string;
  /** Over the agent id and every row hash: equal hashes mean an identical digest. */
  hash: string;
  /** Resting rows carry `resting` and a title-only line; the hook lists them in one compact line. */
  rows: { id: string; group: HomeGroupId; line: string; hash: string; resting?: true }[];
  /** Presses on the Assistant's cards since its last turn, one line each (docs/assistant-cards.md). */
  cards?: string[];
  /** Each press's id, in `cards` order: the hook shows an id once, so a press carried into two turns is read once. */
  cardIds?: string[];
  /**
   * Compass's block (compass-without-the-overseer): this week's plan and up to 12 live notes, `who · until · what ·
   * workspace or unplaced · note id`. Absent without a live note. The Overseer reads Compass here and through the
   * compass_* tools, never a source.
   */
  compass?: string[];
  /** Display's filters in words ("Project: app"), when one is on. */
  filter?: string;
};
const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };
/** The digest file. Only meaningful fields go into the hash, so a ticking age never counts as a change. */
export function digestFile(agentId: string, rows: WorkstreamRow[], now: number, compass: readonly string[] = [], filter: string | null = null, cards: readonly string[] = [], cardIds: readonly string[] = []): DigestFile {
  const ordered = orderRows(rows);
  const out = ordered.map(r => {
    if (r.dormant) { const line = `${clip(r.title, 50)} ws=${r.workspaceId}`; return { id: r.workspaceId, group: r.group, line, hash: hash(`rest|${line}`), resting: true as const }; }
    const line = digestLine(r); return { id: r.workspaceId, group: r.group, line, hash: hash(`${r.group}|${line}`) };
  });
  return {
    version: 1, agentId, at: new Date(now).toISOString(), total: ordered.length, needs: ordered.filter(r => r.group === "needs").length,
    hash: hash(`${agentId}|${out.map(r => `${r.id}:${r.hash}`).join(",")}${compass.length ? `|c:${compass.join("\n")}` : ""}${filter ? `|f:${filter}` : ""}${cards.length ? `|k:${cards.join("\n")}` : ""}`), rows: out,
    ...(compass.length ? { compass: [...compass] } : {}),
    // Display's filters (shared/filters.ts): what the developer is looking at; the Assistant still sees every workspace.
    ...(filter ? { filter } : {}),
    // What the developer pressed on the Assistant's own cards since its last turn (shared/card-prs.ts clickLine).
    ...(cards.length ? { cards: [...cards] } : {}),
    ...(cards.length && cardIds.length === cards.length ? { cardIds: [...cardIds] } : {}),
  };
}

// ---------- routing ----------

const STOP = /* @__PURE__ */ (() => new Set("the a an and or to of in on for with on at by from is are be it this that these those please can could would should you your my me we our all any some just now then them its pr prs agent agents workspace workspaces tell ask say send let make do get go look looks good".split(" ")))();
const words = (text: string | null | undefined) => nameWords(text ?? "", STOP);

export type Candidate = { workspaceId: string; agentId: string | null; title: string; score: number; reasons: string[] };
/**
 * Score every workstream for an ask, by how the developer refers to work: a Linear key or PR number (decisive), the
 * branch, words of the workspace name, words of its open ask, then recent activity as a tie-breaker.
 */
export function scoreCandidates(ask: string, rows: WorkstreamRow[], now: number): Candidate[] {
  // Any case: a key only counts when a workstream already holds it, so "the acme-12 one" finds ACME-12.
  const keys = linearKeysIn([ask], { anyCase: true });
  const prNumbers = [...ask.matchAll(/(?:#|pull\/|pr\s*)(\d{1,6})\b/gi)].map(m => Number(m[1]));
  const tokens = new Set(words(ask));
  const lowered = ask.toLowerCase();
  const out: Candidate[] = [];
  for (const r of rows) {
    let score = 0; const reasons: string[] = [];
    const hitKeys = keys.filter(k => r.keys.includes(k));
    if (hitKeys.length) { score += 60; reasons.push(`key ${hitKeys.join(", ")}`); }
    const hitPrs = prNumbers.filter(n => r.prs.some(p => p.number === n));
    if (hitPrs.length) { score += 60; reasons.push(`PR ${r.prs.filter(p => hitPrs.includes(p.number)).map(p => prRef(p.key)).join(", ")}`); }
    if (r.branch && r.branch.length >= 4 && lowered.includes(r.branch.toLowerCase())) { score += 45; reasons.push(`branch ${r.branch}`); }
    else {
      const b = words(r.branch?.replace(/^[\w.-]+\//, "")).filter(w => tokens.has(w));
      if (b.length) { score += 8 * b.length; reasons.push(`branch words ${b.join(" ")}`); }
    }
    const titleWords = new Set(words(r.title));
    const t = [...tokens].filter(w => titleWords.has(w));
    if (t.length) { score += 12 * t.length + (titleWords.size && t.length === titleWords.size ? 10 : 0); reasons.push(`name ${t.join(" ")}`); }
    const askWords = new Set(words(r.ask));
    const a = [...tokens].filter(w => askWords.has(w) && !titleWords.has(w));
    if (a.length) { score += 6 * a.length; reasons.push(`its ask mentions ${a.join(" ")}`); }
    if (!score) continue;
    const at = r.activityAt ? Date.parse(r.activityAt) : NaN;
    if (Number.isFinite(at) && now - at < 2 * 3_600_000) { score += 4; reasons.push("active in the last 2h"); }
    if (r.group === "needs") { score += 2; reasons.push("has an open ask"); }
    out.push({ workspaceId: r.workspaceId, agentId: r.agentId, title: r.title, score, reasons });
  }
  return out.sort((x, y) => y.score - x.score || x.title.localeCompare(y.title));
}

/** Confident when the best match is strong on its own and clearly ahead of the next one. */
export function routeDecision(candidates: Candidate[]): { confident: boolean; top: Candidate[] } {
  const [first, second] = candidates;
  const confident = !!first && !!first.agentId && first.score >= 40 && (!second || second.score <= first.score * 0.6);
  return { confident, top: candidates.slice(0, 3) };
}

// ---------- the forwarded-message rule ----------

/**
 * A task the developer routes through the Overseer is the developer's own words. It clears the target's Needs-you
 * flag only when it replies to that agent's open ask; a new task to an agent with an unrelated open ask leaves the
 * ask standing (the developer hasn't answered it). Returns who the inbox ledger records as the sender.
 */
export function forwardedSender(input: { replyToAsk: boolean; targetFlagged: boolean }): "developer" | "follow-up" {
  return input.replyToAsk && input.targetFlagged ? "developer" : "follow-up";
}
/** a-press-runs-any-plan: the Assistant wrote it and the developer pressed it on a card, so it is never told as their words. */
export const pressedText = (text: string) => `${PRESSED_PREFIX} ${text.trim()}`;
export const uncheckedText = (text: string) => `${UNCHECKED_PREFIX} ${text.trim()}`;
export const unprovenText = (text: string) => `${UNPROVEN_PREFIX} ${text.trim()}`;
export const forwardText = (text: string) => `${FORWARD_PREFIX} ${text.trim()}`;

/** A workspace name from a task: the Linear key first when there is one, then the first words, at most 60 chars. */
export function workspaceTitleFor(task: string, key?: string | null, teams?: Teams): string {
  const k = key ?? linearKeys([task], teams)[0] ?? null;
  const body = withoutKeys(task, teams).replace(/\s+/g, " ").replace(/^[\s:,.-]+/, "").trim();
  const title = `${k ? `${k} ` : ""}${body.charAt(0).toUpperCase()}${body.slice(1)}`;
  return clip(title, 60).replace(/[.\u2026]+$/, "");
}
/** A branch name from a title: lower-case words joined by dashes, at most 50 chars. */
export function branchFor(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/, "") || "overseer-task";
}

/** "Follow-up answer D1 (Which agent?): C - New workspace\nContinue..." as the developer sees it: "Answered: C · New workspace". */
export function answerLine(text: string): string | null {
  // A message carrying several parts (shared/queue.ts) previews by its first, the answer.
  text = envelopeParts(text)[0] ?? text;
  // Several decisions answered together first (a card with one decision also carries its decision line, which the
  // single-answer read would swallow into the label): each pick by its label, so the preview says what was decided.
  const several = parseAnswersMessage(text);
  if (several) return `Answered: ${several.answers.map((a, i) => `${i + 1}. ${a.choice ? `${a.choice} · ${a.label}` : "skipped"}`).join("; ")}`;
  const single = parseAnswerMessage(text);
  if (single) {
    const detail = single.label ?? (single.words ? `"${single.words}"` : null);
    return detail ? `Answered: ${single.choice} · ${detail}` : `Answered: ${single.choice}`;
  }
  const m = /^Follow-up answer [A-Z]*\d+(?: \(.+?\))?: ([A-Z])\s*[\u2014-]\s*([^\n]+)/.exec(text.trim());
  return m ? `Answered: ${m[1]} · ${m[2].trim()}` : null;
}

// ---------- the Overseer's start gate (the-overseer-starts-what-the-developer-asked) ----------
//
// start_workspace, and New's dispatch when the Overseer calls it, start a workspace only for work the developer
// asked for or approved. Deterministic: real grammar over clauses (imperatives, polite requests,
// plurals, wh-questions, negation), never one regex over the whole message.

/**
 * What the developer's latest message approves. `keys`: the Linear keys it approves, or null when it approves work
 * without naming any (then any start passes, except `declined`). `declined`: keys it said no to (Skip on a card,
 * "not ACME-14"). `via` says how, for the refusal text.
 */
export type StartApproval = { keys: string[] | null; declined: string[]; via: "request" | "yes" | "card"; /** Issues of a card's question whose pick names other work ("New workspace for the docs cleanup"): neither approved nor refused. */ other?: string[] };

const VERB = /* @__PURE__ */ (() => String.raw`start|create|open|spin|kick|launch|begin|fire|set|make|dispatch|work|pick`)();
/** Verbs that start work on their own ("start ACME-12", "spin these up"); open/set/make need a workspace word. */
const STRONG = new Set(["start", "create", "spin", "kick", "launch", "begin", "fire", "dispatch", "work", "pick"]);
const PARTICLE: Record<string, RegExp> = { spin: /\bup\b/, kick: /\boff\b/, fire: /\bup\b/, set: /\bup\b/, work: /\bon\b/, pick: /\bup\b/ };
const WORKSPACE = /\b(workspaces?|worktrees?|agents?)\b/;
const ANAPHOR = /\b(it|this|that|these|those|them|both|all|each|one|ones|two|three|the rest)\b/;
const NEGATION = /\b(don'?t|do not|doesn'?t|not|never|no need|hold off|wait|stop|skip|cancel|without)\b/;
/** Polite and filler openers, stripped before reading the clause's verb. */
const OPENER = /^(?:(?:and|also|then|so|ok(?:ay)?|hey|please|pls|now|just|alright|great|cool|thanks)\b[\s,]*|(?:can|could|would|will) (?:you|u)(?: please)?\b\s*|let'?s\b\s*|go ahead and\b\s*|(?:i'?d like|i want|i need|i'?d love) (?:you )?to\b\s*|(?:yes|yeah|yep|sure)\b[\s,]*)+/;
/** A question about the state of things, not a request: "which open workspaces need me?", "how many agents...". */
const WH_QUESTION = /^(which|what|how|why|where|when|who|whose|is|are|was|were|does|did|has|have|had|am|should|shall|do (?:you|we|i|they))\b/;
/** A whole message that says yes to the Overseer's proposal. */
const YES = /^(?:yes|yeah|yep|yup|ya|y|sure|ok(?:ay)?|k|go(?: ahead| for it)?|do it|do (?:both|all|them|those|these|each)|both|all of them|all|approved?|start (?:it|them|both|all)|please do|sounds good|lgtm|ship it|go on|proceed|confirmed?)\b/;

/** Clauses: sentences, lines, and "but"/";" breaks, lower-cased unless `keepCase` (keys are read in their own case). */
// A sentence ends at punctuation before a space or the end, so a link's dots never split it (invariant 417).
export const clauses = (text: string, keepCase = false) => (keepCase ? text : text.toLowerCase()).split(/[.!?;]+(?=\s|$)|\n+|,?\s+but\s+|,\s+(?=not\b)/i).map(c => c.trim()).filter(Boolean);

// ---------- a plain request for a new workspace (any-agent-starts-a-workspace) ----------
//
// Words can't tell "look into the export in a new workspace" from "check the row in a new workspace", and a wrong start
// costs a workspace and an agent while a dry run costs one call. So only two forms start at once: a start verb whose
// object is the workspace, and work sent to "a separate / dedicated / top-level workspace" or "its own workspace".

const NEW_WORD = /* @__PURE__ */ (() => String.raw`(?:(?:brand[- ])?new|separate|dedicated|top[- ]level|standalone|fresh|own|different|another|isolated|independent|clean|empty|extra|second)`)();
const PLACE_WORD = /* @__PURE__ */ (() => String.raw`(?:separate|dedicated|top[- ]level)`)();
/** What may follow the workspace, so a "workspace button", "workspace dialog" or "workspace test" is never one. */
const AFTER = /* @__PURE__ */ (() => String.raw`(?=\s*(?:$|[,:)]|[-\u2013\u2014]\s)|\s+(?:for|to|and|so|now|please|asap|today|instead|without (?:a|any) project)\b`)();
const OBJECT_AFTER = /* @__PURE__ */ (() => AFTER + String.raw`|\s+(?:that|which|where|with|about|on|in|called|named)\b)`)();
const PLACE_AFTER = AFTER + ")";
/** "spin up a separate top-level workspace ...", "create workspaces for these", "give this its own workspace". */
const STARTS_WORKSPACE = /* @__PURE__ */ (() => new RegExp(String.raw`^(?:(?:start|create|open|spin|set|fire)(?: up)?|kick off|launch|begin|make|get me|give (?:me|it|this|that|these|those|them|each)) (?:me |us )?(?:(?:(?:an?|one|two|three|some|\d+|its|their) (?:${NEW_WORD},? ){0,4}|(?:${NEW_WORD},? ){1,4})workspaces?${OBJECT_AFTER}|workspaces(?= for\b))`))();
/** The work, then its place: "look into the export in a separate workspace". */
const PLACE = /* @__PURE__ */ (() => String.raw`(?:(?:an? )?(?:${NEW_WORD},? ){0,3}?${PLACE_WORD}(?:,? ${NEW_WORD}){0,3} workspaces?|its own(?: ${NEW_WORD}){0,3} workspace)${PLACE_AFTER}`)();
const WORK_IN_PLACE = /* @__PURE__ */ (() => new RegExp(String.raw`^((?:do|look|fix|investigate|run|handle|build|try|write|review|refactor|compare|research|explore|draft|work|implement|debug|prototype|continue|tackle|dig|finish|update|upgrade|migrate|design|plan|start|move|hand|take|put|split|prepare|analy[sz]e|measure|profile|rewrite|port|redo|solve|address|pick)\b.*?) in ${PLACE}`))();
const WORK_TO_PLACE = /* @__PURE__ */ (() => new RegExp(String.raw`^((?:move|hand|take|send|split|put|pull|break|spin|pass|give|push|delegate)\b.*?) (?:in)?to ${PLACE}`))();
/** A clause about where something shows or how it behaves, and work that says it isn't to be done. */
const ABOUT = /\b(?:whether|why|how|what|that|when|where|which|who|if|is|are|was|were)\b|\b(?:ends? up|lands?|happens?|appears?|shows?|opens?|runs|lives|goes)$/;
/** "do that", "look into that", "hand that off": "that" is the whole object, so it opens no clause. */
const DOES_THAT = /^[a-z]+(?: into| on)? that(?: off| out| up| over)?$/;
/** "start one later", "once it lands": asked for, not for now. */
const LATER = /\bworkspaces?(?: for (?:this|that|it|these|those|them))?,? (?:later|tomorrow|next|when|once|after|if|unless|until|soon|at some point)\b/;
const PLAIN_CLAUSE = /[.!?;]+(?=\s|$)|\n+|,?\s+but\s+|,\s+(?=not\b)|,?\s+and\s+(?=(?:don'?t|do not|never)\b)/i;

/** One clause that plainly asks for a new workspace, past its polite opener. */
function asksForNewWorkspace(c: string): boolean {
  if (LATER.test(c)) return false;
  if (STARTS_WORKSPACE.test(c)) return true;
  const work = (WORK_IN_PLACE.exec(c) ?? WORK_TO_PLACE.exec(c))?.[1];
  return !!work && (DOES_THAT.test(work) || !ABOUT.test(work)) && !NEGATION.test(work);
}
/** A message that plainly asks for a new workspace. A list's items are often steps to reproduce, so they never do. */
export const plainlyAsks = (message: string) => message.toLowerCase().replace(/^\s*(?:\d+[.)]|[-*\u2022])\s.*$/gm, "").split(PLAIN_CLAUSE).some(c => asksForNewWorkspace(c.trim().replace(OPENER, "").trim()));

/** "... but not yet", "not now", "don't start it yet": a clause of its own that takes back the request before it. */
const NOT_YET = /^(?:(?:just|actually|maybe|please|and|ok(?:ay)?|oh|well|no|wait|hmm+)\b[\s,]*)*(?:not (?:just |quite |right )?(?:yet|now|today|away|at the moment)(?:[\s,]+(?:please|though|thanks))?$|never ?mind|hold (?:off|on)\b|scratch that|cancel (?:it|that|this)\b|wait(?:$|[\s,]+(?:until|till|for (?:me|my|us)\b))|(?:don'?t|do not) (?:start|open|create|launch|begin|do|spin|kick|run)(?: (?:it|that|this|one|them|anything))?(?: (?:up|off))?(?: (?:yet|now|until|till|before)\b|$))/;
const BUT_LATER = /\bbut (?:first|later|tomorrow|only (?:when|after|if|once)|ask me|let me)\b/;
/** Whether the developer put off, further on in the same message, what they had just asked for. */
function putOff(message: string): boolean {
  const m = message.toLowerCase();
  return BUT_LATER.test(m) || m.split(PLAIN_CLAUSE).flatMap(c => c.split(/[(\u2013\u2014]|\s-\s/)).map(c => c.replace(/\)/g, "").trim()).filter(Boolean).slice(1).some(c => NOT_YET.test(c));
}

/**
 * "No new workspace", "here instead", "yes, but in this workspace": an answer that keeps the work where it is, whatever
 * else it says. A wrong hit ("New workspace for chats without a workspace") only means that a card asks.
 */
const STAYS_HERE = /* @__PURE__ */ (() => {
  const room = "(?:workspace|worktree|agent)s?", here = String.raw`(?:right )?(?:(?:in )?here|in (?:this|your|the (?:same|current|existing|old)) (?:workspace|worktree|chat))\b(?!['\u2019]s| (?:is|are)\b)`;
  return new RegExp([
    String.raw`\b(?:no|not|not in|no need for|without|instead of|rather than|(?:don['\u2019]?t|do not) (?:start|open|create|make|use|need|want))(?: (?:an?|any|the|its own))? (?:${NEW_WORD} )*${room}\b`,
    String.raw`(?:^|[,;.!?\n(\u2013\u2014-]\s*|\b(?:and|but|yes|ok|okay|sure|just|please|do|start|continue|keep|go|on|ahead|stay|run|handle|leave|finish|fix|work|working|it|this|that|them) )${here}`,
    String.raw`\b(?:re)?use (?:this|your|the (?:same|current|existing|old)) (?:workspace|worktree)\b`,
  ].join("|"), "i");
})();
/** "I'll stay here", "don't do it here": about themselves, or against staying. */
const NOT_THE_WORK = /\b(?:i['\u2019]?(?:ll|m)|i will|i am) (?:just |still )?(?:keep|keeping|stay|staying|continue|continuing|go on|working|wait)\b[^,;.!?\n]{0,60} here\b|\b(?:don['\u2019]?t|do not) (?:do|start|continue|run|keep|stay|go on)(?: (?:it|this|that|them|working))? (?:in )?here\b/gi;
const staysHere = (words: string) => STAYS_HERE.test(words.replace(NOT_THE_WORK, ""));

// a yes that isn't one: with a condition on the start itself, with another answer behind it, or a question. Each of these
// is a part of the message that is that and nothing else. All the rest behind a yes leaves it a yes, as what isn't known here does.
const AND = String.raw`(?:(?:and|but|so|please|just|only|maybe|perhaps|first)\s+)*`;
/** The yes and what it is for, in front of a condition: "go ahead with ACME-12 once ...", "start it when ...". */
const YES_HEAD = /^(?:(?:yes|yeah|yep|yup|ya|y|sure|ok(?:ay)?|k|go(?: ahead| for it)?|do|start|begin|proceed|please|just|then|with (?:\S*\d\S*|it|this|that|them|both|all)|it|this|that|them|both|all|(?:a|the) new (?:workspace|one)|the workspace)\s+)+/;
/** Something outside that has to happen: "the checks pass", "Dana is back", "CI is green". Never "it's up" or "you think it's right". */
const COMES_TRUE = /* @__PURE__ */ (() => {
  const state = "green|red|back|merged|approved|released|deployed|landed|shipped|published|reviewed|signed off|fixed|closed|out|in|over|done|finished|ready|through|here|online|free|away";
  return String.raw`(?:(?!(?:you|i|we|they|it|this|that|there|he|she)\b)(?:[^\s,]+ ){1,4}?(?:pass(?:es|ed)?|succeeds?|fails?|(?:is|are|was|were|has|have|has been|have been|gets?|goes|comes) (?:all |back )?(?:${state}))|(?!(?:it|that|there|you|they)['\u2019])[^\s,]+(?: [^\s,]+){0,2}['\u2019](?:s|re) (?:${state})|(?:i['\u2019]?m|i am|we['\u2019]?re|we are) (?:back|done|home|here|ready|free)|you(?:['\u2019]?re| are)? (?:done|finished|finish)(?: (?:here|(?:with )?(?:this|that|it|the [\w-]+)))?|(?:it|this|that)(?:['\u2019]s| is) (?:quick|small|cheap|short|easy|simple))`;
})();
/**
 * A condition on the start, known from its first word to its last: "once the checks pass", "after the release", "not
 * until Dana is back", "tomorrow", "wait for Dana", "maybe". Words it doesn't know leave the yes a yes, as an instruction,
 * a deadline and politeness do ("once it's up send me the link", "before the release", "if you think it's right").
 */
const CONDITION = /* @__PURE__ */ (() => new RegExp(String.raw`^${AND}(?:${[
  String.raw`(?:if|once|when|as soon as|unless|provided|assuming|after) ${COMES_TRUE}`,
  String.raw`after (?:lunch|the weekend|(?:the|this|that|my|your|our|next|[\w-]+['\u2019]s) (?!is\b|are\b)[\w-]+)`,
  String.raw`not (?:until|till|before) [^,]{1,60}`, "not (?:today|now|yet)",
  String.raw`(?:later|tomorrow|tonight|next week)(?: (?:today|on|morning|evening|is (?:fine|better|ok(?:ay)?)))*`,
  String.raw`wait(?: (?:for|until|till)(?: [^\s,]+){1,3})?`,
].join("|")})(?: please| thanks)?$|^(?:but )?(?:maybe|perhaps)$`))();
/** What may stand behind it: that it is the start that waits, or how the work is to go. A thing to do once it holds may not. */
const GOES_ON = /^(?:(?:(?:and|but) )?(?:use|with)\b|otherwise\b|(?:thanks|thank you|please|ok(?:ay)?)$|(?:then |you can |please )*(?:start|begin|go ahead|go for it|do it)(?: (?:it|this|that))?$)/;
/** Whether the part at `n` of a sentence puts a condition on the start. */
const conditional = (said: readonly string[], n: number) => CONDITION.test(said[n]!.replace(YES_HEAD, "")) && (n + 1 >= said.length || GOES_ON.test(said[n + 1]!));
/** What may open a condition. Too much for a yes in the chat, where a wrong hit loses it. */
const MAY_WAIT = /^(?:(?:but|so|please|just|maybe|perhaps|and(?= (?:only|wait|hold|not)\b)|only)\s+)*(?:if|once|when(?:ever)?|(?:as|so) (?:soon|long) as|unless|provided|providing|assuming|given|pending|subject to|on condition|the (?:moment|minute|day)|after(?! all\b)|until|till|in case|not (?:until|till|before|now|yet|today)|(?:for )?(?:later|tomorrow|tonight)|next (?:week|month|sprint)|(?:on|next) (?:mon|tues|wednes|thurs|fri|satur|sun)day|in (?:an?|\d+|a few|two) (?:minutes?|hours?|days?|weeks?)|at \d+|hold|(?:first,? )?wait)\b/;
/** What comes later and is no start: "and send me the link once it's up", "then merge it once the checks pass". */
const LATER_STEP = /(?:^| )(?:(?:and|then) )*(?:send|show|ping|post|merge|let (?:me|us) know|tell(?! (?:it|them|him|her)\b))\b(?!.* (?:start|begin)\b)/;
/** Whether a typed answer may put a condition on the start: "yes unless Dana objects". Only for a question without options, where a card is what there was. */
const waits = (message: string) => message.toLowerCase().split(/[.!?]\s+|\n+|[,;(\u2013\u2014]+|\s-\s|\s(?=but\s)/).map(p => p.replace(/[.!)]+$/, "").trim()).some(p => CONDITION.test(p)
  || [0, ...[...p.matchAll(/(?<!\b(?:before|by|from|for|not|don['\u2019]t|and|then)) /g)].map(m => m.index + 1)].some(at => MAY_WAIT.test(p.slice(at)) && !LATER_STEP.test(p.slice(0, at))));
/** Any word that refuses something. Where `waits` is asked too, and for the same reason: too much for a yes in the chat. */
const REFUSES = /\b(?:no|nope|not|cannot|never|without|instead|rather)\b|n['\u2019]t\b/i;
/** "All set", "go with the old one", "go to the docs first": opens like a yes and is another answer. "Go with ACME-12" is a yes. */
const OTHER_YES = /^(?:all (?:set|done|clear)\b|go (?:to|back|over|through(?! with)|without|with (?!(?:it|this|that|these|those|them|both|all|your|a new|the (?:new|recommended))\b))\b)/;
/** One word that names an issue or a pull request, as typed or in lower case. */
const namesOne = (word: string) => linearKeyMatches(word, { anyCase: true }).length > 0 || refsIn(word).length > 0;
const otherYes = (part: string) => OTHER_YES.test(part) && !namesOne(/^go with (\S+)/.exec(part)?.[1] ?? "");
/** "Leave it", "no to the workspace": a part of its own that says no. "Leave the scope broad" and "no rush" are none. */
const DROPS = /^(?:(?:and|but|just|please|so|then|actually|oh)\s+)*(?:(?:leave|skip|drop|forget|cancel|stop) (?:it|this|that|these|those|them|both|all)(?: (?:alone|here|there|be|out|for now|as (?:it )?is))?$|(?:no|nope|nah)(?:$| to (?:the |an? |any )?(?:(?:new )?(?:workspace|worktree|one|start)|it|that|this)$)|don['\u2019]?t$|hold (?:off|on)(?: (?:for now|please))*$|never ?mind$|not needed$)/;
/** "Here", "do it in this workspace", "use the old one", "no new workspace": a part of its own that keeps the work here. "Send it here" and "and continue here" are about the rest. */
const PART_STAYS = /* @__PURE__ */ (() => {
  const old = "(?:this|your|the (?:same|current|existing|old))", end = String.raw`(?: (?:instead|please|for now|now|then))*$`;
  return new RegExp([
    String.raw`(?:(?:do|start|run|handle|fix|finish|keep|leave|make) (?:it|this|that|them) |(?:stay|continue|carry on|go on|keep (?:going|working)|work) )?(?:right )?(?:(?:in )?here|in ${old} (?:workspace|worktree|chat))${end}`,
    // With how it is to be done behind it: "do it here with the small fixture". "Continue here with the review" is about the rest.
    String.raw`(?:(?:do|start|run|handle|fix|make|build) (?:it|this|that|them) (?:right )?(?:(?:in )?here|in ${old} (?:workspace|worktree|chat))|(?:right )?(?:(?:in )?here|in ${old} (?:workspace|worktree|chat)) (?:with|using|on|from|as|and|then))\b.*$`,
    String.raw`(?:(?:go with|(?:re)?use|stay (?:in|with)|stick with|keep) ${old} (?:workspace|worktree|chat)|(?:go with|(?:re)?use|in|into|stay (?:in|with)|stick with) (?:the|that|your|my) (?:old|existing|current|same|other) one)${end}`,
    String.raw`(?:(?:i|we) )?(?:don['\u2019]?t|do not) (?:start|open|create|make|need|want) (?:(?:an?|any|its own) )?(?:${NEW_WORD} )+workspaces?(?! name)\b.*$`,
    String.raw`(?:with )?(?:no|not|not in|no need for|without|instead of|rather than|(?:(?:i|we) )?(?:don['\u2019]?t|do not) (?:start|open|create|make|use|need|want))(?: (?:an?|any|the|its own))? (?:(?:${NEW_WORD} )*(?:workspace|worktree)|(?:${NEW_WORD} )+(?:agent|one))(?: (?:for (?:it|this|that|these|now)|needed|necessary))?${end}`,
  ].map(r => `^(?:(?:but|just|please|only|yes|ok|sure|and(?! (?:(?:just|please|then) )*(?:stay|continue|carry|go|keep|leave|work|finish) )) )*${r}`).join("|"));
})();
/** "All but ACME-14": the issue named is the one that isn't meant. */
const allBut = (message: string) => [...message.matchAll(/(?:\b(?:all|both|each|everything|them|these|those),?\s+(?:but|except(?: for)?|other than|apart from)|(?:^|,)\s*(?:but )?(?:except(?: for)?|other than|apart from))\s+(\S+)/g)].some(m => namesOne(m[1]!));
/** The first words of a message, past "ok," and "great,". */
const opening = (parts: readonly string[]) => (parts[0] ?? "").replace(/^(?:ok(?:ay)?|great|cool|thanks|perfect)\b[\s,]*/, "").trim() || (parts[0] ?? "");
/**
 * Whether what reads like a yes or a request isn't one yet, or is another answer: "yes, once the checks pass", "yes?",
 * "all good, leave it", "do it here". Only for such a message: elsewhere the same words are about the work. Their yes
 * counts as said (an instruction behind it is no condition), so what isn't clear stays a yes. A request with a condition
 * ("start a new workspace when I'm back") is left to `startAsk`, which wants a plain one.
 */
function notYetAYes(message: string): boolean {
  const m = message.toLowerCase().trim(), parts = clauses(m), yes = !!parts[0] && (YES.test(parts[0]) || YES.test(opening(parts)));
  if (plainlyAsks(m) || !yes && !parts.some(requests)) return false;
  if (yes && allBut(m)) return true;
  const sentences = m.split(/(?<=[.!?])\s+|\n+/).map(text => ({ text, said: text.split(/[,;(\u2013\u2014]+|\s-\s|\s(?=but\s)/).map(p => p.replace(/[.!)]+$/, "").trim()).filter(Boolean) }));
  const plainYes = sentences.some(({ said }) => said.some(p => YES.test(p) && !otherYes(p)));
  return sentences.some(({ text, said }, i) => {
    // "Yes?" asks back.
    if (/^(?:yes|yeah|yep|yup|ya|y|sure|ok(?:ay)?|k|go(?: ahead)?|really)\s*\?+$/.test(text)) return true;
    const says = !!said[0] && (YES.test(said[0]) || YES.test(opening(said)));
    return said.some((p, n) => DROPS.test(p) || PART_STAYS.test(p) || !plainYes && otherYes(p)
      || (says ? n > 0 || YES.test(p) : i > 0 && yes && n === 0) && conditional(said, n));
  });
}

/** The work in "spin up a separate workspace for this: <the work>"; the words themselves when they don't open so. */
export function workAsked(words: string): string {
  const m = /^([^:\n]{3,160}):\s+(\S[\s\S]*)$/.exec(words.trim());
  return m && asksForNewWorkspace(m[1]!.toLowerCase().replace(OPENER, "").trim().replace(/,? without (?:a|any) project$/, "")) ? m[2]! : words;
}

/** A clause that asks for new work: an imperative or polite request with a start verb and something to start. */
function requests(clause: string): boolean {
  const c = clause.replace(OPENER, "").trim();
  if (!c || WH_QUESTION.test(c) || NEGATION.test(c)) return false;
  // "a new workspace for ACME-12", "new worktrees for these": the noun phrase alone is the ask.
  if (/^(?:(?:a|an|some|two|three|\d+)\s+)?new (?:workspaces?|worktrees?|agents?)\b/.test(c) || /^(?:workspaces?|worktrees?) for\b/.test(c)) return true;
  const m = new RegExp(String.raw`^(${VERB})\b(.*)$`).exec(c);
  if (!m) return /\bnew (?:workspaces?|worktrees?|agents?)\b/.test(c) && /^(?:i|we)\b|\bplease\b/.test(c);
  const [, verb, rest] = m;
  if (PARTICLE[verb] && !PARTICLE[verb].test(rest)) return false;
  // The verb's object, past particles, articles and counts: "spin up agents", "start a new workspace", "kick them off".
  // One object for every kind of key: a word split at spaces and commas, its edge colons trimmed, so a link's own
  // "://" stays whole. A key or a link later in the clause ("start the tests for #12") is not the object.
  const object = rest.trim().split(/[\s,]+/).map(w => w.replace(/^:+|:+$/g, "")).find(w => w && !/^(up|off|on|a|an|the|new|some|more|another|\d+|two|three|separate|fresh|working)$/.test(w)) ?? "";
  if (WORKSPACE.test(object)) return true;
  return STRONG.has(verb) && (linearKeyMatches(object, { anyCase: true }).length > 0 || workRefs([object]).length > 0 || ANAPHOR.test(object) || object === "work");
}

/** One of the developer's messages, newest first, and what the agent said between it and the one before. */
export type AskTurn = { message: string; proposal: string };
const SAYS_WORKSPACE = /\bworkspaces?\b/;
/** The agent's own offer to start one, as the last thing it asked: "Should I start a new workspace for this?" */
const OFFER = /^(?:.*[,:]\s+)?(?:(?:should|shall|can|may) i|(?:do you )?want me to|would you like me to|ok(?:ay)? (?:to|if i))\s+(.+)$/;
const DOES_THIS_THERE = /^(?:start|do|move|handle|run|look into|work on|take|put) (?:this|that|it|these|those|them)\b.{0,20} (?:in|into|to) (?:a |its own )?(?:new|separate|own|another|fresh|dedicated)\b.{0,20}\bworkspace\b/;
export function offersWorkspace(proposal: string): boolean {
  const asked = proposal.toLowerCase().match(/[^.?!\n]+\?/g)?.at(-1)?.slice(0, -1).trim();
  if (!asked) return false;
  const c = OFFER.exec(asked)?.[1] ?? asked;
  return asksForNewWorkspace(c) || DOES_THIS_THERE.test(c);
}
/** "No", "never mind", "hold off": takes back an earlier request, so nothing older than it counts. */
const TAKES_BACK = /^(?:no\b(?! (?:need to ask|problem|rush|notes))|nope|nah|never ?mind|cancel|stop|wait|hold (?:off|on)|don'?t|do not|not (?:yet|now)|forget (?:it|that))/;

/**
 * The message in which the developer asked an ordinary agent for a new workspace (any-agent-starts-a-workspace), or
 * null. Stricter than the Assistant's check (startApproval), because "start it" to an agent that does the work itself
 * means do the work: a request has to be a plain one (plainlyAsks), a "yes" counts only when the agent's last question
 * offered one, and a card answer only when the card is about one. Messages since may add to
 * the request ("and use the small fixture"), so older ones are read until one asks or one takes it back.
 */
export function startAsk(turns: readonly AskTurn[], teams?: Teams): { index: number; approval: StartApproval } | null {
  for (const [index, t] of turns.entries()) {
    const message = plainApostrophes(ownWords(t.message.trim()));
    const approval = startApproval(message, t.proposal, teams);
    const named = !approval ? false
      : approval.via === "card" ? cardStartsWorkspace(message, teams)
      : plainlyAsks(message) || (offersWorkspace(t.proposal) && YES.test(clauses(message)[0] ?? ""));
    if (approval && named) return { index, approval };
    if (putOff(message) || notYetAYes(message)) return null;
    if (TAKES_BACK.test((clauses(message)[0] ?? "").replace(/^(?:ok(?:ay)?|actually|hmm+|oh|and|but|please)\b[\s,]*/, ""))) return null;
  }
  return null;
}

/** Keys named in clauses that say no ("not ACME-14", "skip ACME-14", "don't start ACME-14"). */
const negatedKeys = (parts: string[], teams?: Teams) => parts.filter(c => NEGATION.test(c.toLowerCase())).flatMap(c => startKeys([c], teams));

/** "Should ACME-12 get its own workspace?", "Put the docs cleanup in a workspace?": one that isn't there yet. */
const GETS_ONE = /* @__PURE__ */ (() => new RegExp(String.raw`\b(?:get|have) (?:(?:an?|its|their) )?(?:${NEW_WORD},? ){1,4}workspaces?${PLACE_AFTER}|^(?:put|move|do|take|hand|fix|handle|start|work on)\b.* (?:in|into|to) (?:an?|its own) (?:${NEW_WORD},? ){0,4}workspace(?: of its own)?$|^(?:do you want|give\b.*) (?:an?|its own) (?:${NEW_WORD},? ){0,4}workspaces?${PLACE_AFTER}`))();
/** Whether a card's question asks for a start, not about a workspace that is there ("Archive the old workspace?", "Should the new one use the small fixture?"). */
const asksStart = (question: string, teams?: Teams) => {
  const issue = startKeys([question], teams).length > 0;
  const all = question.toLowerCase().split(/(?<=[.?!])\s+|\n+/).map(s => s.trim()).filter(Boolean), asked = all.filter(s => s.endsWith("?"));
  return (asked.length ? asked : all).map(s => s.replace(/[.?!]+$/, "")).some(s =>
    [s, s.slice(Math.max(s.lastIndexOf(": "), s.lastIndexOf(", ")) + 1).trim()].map(c => OFFER.exec(c)?.[1] ?? c).some(c => requests(c) || asksForNewWorkspace(c) || DOES_THIS_THERE.test(c) || GETS_ONE.test(c)
      // Work without an issue: "Start the refunds column after all?"
      || (!issue && /^start \S/.test(c) && !SAYS_WORKSPACE.test(c))));
};
/** "Go ahead with ACME-13 in a new workspace". */
const INTO_NEW = /* @__PURE__ */ (() => new RegExp(String.raw`\bin(?:to)? (?:an?|its own) (?:${NEW_WORD} )*(?:workspace|worktree)\b`, "i"))();
/** A card decision's pick that starts a workspace: "New workspace", or a yes to a question that asks for the start (a label that asks for it itself is one too). */
const startsWork = (label: string | null, question: string, teams?: Teams) => !!label && !staysHere(label) && !notYetAYes(label) && (/\bnew (workspace|worktree|agent)s?\b/i.test(label)
  || (/^(yes|start|go|do it)\b/i.test(label) && /\b(start|new|workspace|worktree)\b/i.test(question) && (asksStart(question, teams) || (startKeys([label], teams).length > 0 && requests(label.toLowerCase())))));
/** "New workspace for the docs cleanup": says what the workspace is for, and names no issue, so it isn't for the question's. */
const forOther = (label: string | null | undefined, teams?: Teams) => !!label && !startKeys([label], teams).length
  && /\bnew (?:workspace|worktree|agent)s? for (?!(?:it|this|that|these|those|them|both|all|each|one|me|now|today|the (?:issues?|work|rest))\b)/i.test(label);

type AnsweredDecision = { id: string; question: string; choice: string | null; label: string | null; words: string | null; /** The press ran or approved the start its option held. */ plan?: true };
/**
 * Every decision the developer answered in a Follow-up answer: two picks made within a moment go out as one message
 * (shared/queue.ts), answers first (envelopeRank), so only its leading run of answers is read. The run ends at an
 * answer another agent gave, at any other part, and after an answer with a separator inside it: a report has no header
 * of its own, so it reads as the tail of the part before it, and an answer it quotes is never the developer's.
 * Null: not a readable answer. `plans`: with the presses that ran or approved their own start (`plan`).
 */
export function answeredDecisions(text: string, plans = false): AnsweredDecision[] | null {
  const parts = envelopeParts(text);
  if (!parts[0]?.trim().startsWith(ANSWER_PREFIX)) return null;
  const decisions: AnsweredDecision[] = [];
  let pressed = false;
  for (const p of parts) {
    if (!p.trim().startsWith(ANSWER_PREFIX)) break;
    if (onBehalfOf(p)) return decisions;
    // a-press-runs-its-plan: that press started its own plan, or approved it by its id. It never approves another start.
    const plan = p.split("\n").some(l => l.startsWith(PRESS_LINE));
    if (plan) pressed = true;
    if (plan && !plans) { if (p.includes(ENVELOPE_SEPARATOR)) break; continue; }
    const several = parseAnswersMessage(p);
    const one = several ? null : parseAnswerMessage(p);
    decisions.push(...(several?.answers ?? (one ? [{ id: one.id, question: one.title, choice: one.choice, label: one.label, words: one.words }] : [])).map(d => plan ? { ...d, plan: true as const } : d));
    if (p.includes(ENVELOPE_SEPARATOR)) break;
  }
  return decisions.length || pressed ? decisions : null;
}

/** "Something else" in the developer's own words, or null for any other pick. */
const otherWords = (d: AnsweredDecision) => d.choice === OTHER_LABEL ? d.words ?? d.label?.replace(/^"|"$/g, "") ?? null : null;
/** A question without options takes the answer itself as `choice`, cut at its first dash like an option from its label: whole again. */
const freeWords = (d: AnsweredDecision) => d.choice && d.choice !== OTHER_LABEL && !/^[A-Z]$/.test(d.choice) ? [d.choice, d.label].filter(Boolean).join(" \u2014 ") : null;
/** The whole of a typed answer that reads like a pick ("B \u2014 not that one"): only the question's own options tell which it is. */
const eitherWords = (d: AnsweredDecision) => d.label && /^[A-Z]$/.test(d.choice ?? "") ? [`${d.choice} \u2014 ${d.label}`, d.words].filter(Boolean).join("\n") : null;
/** The words they wrote instead of a pick, on Something else or on a question without options. */
const typedWords = (d: AnsweredDecision) => otherWords(d) ?? ([freeWords(d), freeWords(d) && d.words].filter(Boolean).join("\n") || null);
/**
 * What the developer picked or typed on each question of one answer; `typed`: typedWords. Null: no answer of theirs.
 */
export const answersOf = (text: string): { id: string; question: string; typed: string | null; /** eitherWords */ either: string | null; /** What they wrote beside a pick. */ note: string | null; picked: string }[] | null =>
  answeredDecisions(text, true)?.map(d => ({ id: d.id, question: d.question, typed: typedWords(d), either: eitherWords(d), note: d.words, picked: [d.label, d.words].filter(Boolean).join(". ") })) ?? null;
/** The issues an option starts, [] for work without one, or null when it starts nothing. Issues on its label win over the question's, and "not ACME-12" there takes it out (a-press-is-remembered). */
const optionKeys = (label: string | null, asks: string, teams?: Teams): string[] | null => {
  if (!startsWork(label, asks, teams)) return null;
  if (forOther(label, teams)) return [];
  const not = negatedKeys(label!.split(/(?=\bnot\b)/i).filter(p => /^not\b/i.test(p)), teams), named = startKeys([label], teams).filter(k => !not.includes(k));
  return named.length ? named : startKeys([asks], teams).filter(k => !not.includes(k));
};
/**
 * The keys one answered decision starts, [] when it starts work without naming any, or null when it starts nothing.
 * The gate and the note that goes to the new agent both read this, so a skipped decision's note never goes along.
 */
export function decisionStart(d: AnsweredDecision, teams?: Teams): string[] | null {
  const words = typedWords(d);
  // What they typed reads like a chat message about that decision.
  const own = words ? startApproval(words, d.question, teams) : null;
  // A yes was read part by part already (notYetAYes): "yes, and continue here with the review" is one.
  if (words !== null && (!own || own.via !== "yes" && staysHere(words))) return null;
  // On a question without options whatever may be a condition is one, and whatever refuses something is a no.
  if (freeWords(d) && (waits(words!) || REFUSES.test(words!))) return null;
  // "yes" is the plain answer to any question, so it starts only what a picked "Yes" would, or what it says itself.
  if (own?.via === "yes" && !startsWork("yes", d.question, teams) && !INTO_NEW.test(words!)) return null;
  return own ? own.keys ?? (forOther(words, teams) ? [] : startKeys([d.question], teams)) : optionKeys(d.label, d.question, teams);
}

/**
 * Whether a decision answered with a start is about a workspace: never another decision in the message, or a report after
 * it. Typed on a question without options it has to ask plainly, or answer one that asks for the start, like in the chat.
 */
const cardStartsWorkspace = (text: string, teams?: Teams) => !!answeredDecisions(text)?.some(d => {
  const free = freeWords(d) && typedWords(d);
  return decisionStart(d, teams) && SAYS_WORKSPACE.test([d.question, free ?? d.label, d.words].join(" ").toLowerCase()) && (!free || plainlyAsks(free) || INTO_NEW.test(free) || startsWork("yes", d.question, teams));
});

/** A Follow-up answer from the Overseer's own card: exactly the decisions answered with a start pick. */
function cardApproval(text: string, teams?: Teams): StartApproval | null | undefined {
  const decisions = answeredDecisions(text);
  if (!decisions) return undefined;
  if (!decisions.length) return null;
  const starts = decisions.map(d => decisionStart(d, teams));
  const keys = starts.flatMap(k => k ?? []); const unnamed = starts.some(k => k?.length === 0);
  const declined = decisions.flatMap((d, i) => starts[i] ? [] : startKeys([d.question], teams));
  const other = decisions.flatMap((d, i) => starts[i] && forOther(typedWords(d) ?? d.label, teams) ? startKeys([d.question], teams) : []).filter(k => !keys.includes(k));
  if (!keys.length && !unnamed) return null;
  return { keys: unnamed ? null : [...new Set(keys)], declined: declined.filter(k => !keys.includes(k)), via: "card", ...(other.length ? { other: [...new Set(other)] } : {}) };
}

/**
 * The approval in the developer's latest message to the Overseer, or null when it approves nothing. `proposal` is
 * what the Overseer said since the developer's previous message (its reply and its card): a bare "yes", or "spin
 * these up", approves the keys it named.
 */
export function startApproval(message: string | null | undefined, proposal?: string | null, teams?: Teams): StartApproval | null {
  const m = plainApostrophes(ownWords((message ?? "").trim())); // never a message they forwarded (invariant 1282)
  if (!m) return null;
  const card = cardApproval(m, teams);
  if (card !== undefined) return card;
  if (putOff(m) || notYetAYes(m)) return null;
  // "Start a new workspace for ACME-12, and don't touch the importer" declines no issue; elsewhere a "don't" says no to its whole clause.
  const plain = plainlyAsks(m);
  const declined = negatedKeys(plain ? m.split(PLAIN_CLAUSE).filter(Boolean) : clauses(m, true), teams);
  const named = startKeys([m], teams).filter(k => !declined.includes(k));
  // What the Assistant proposed, of either kind: "start them" after a list of GitHub issues approves those issues.
  const proposed = startKeys([proposal], teams).filter(k => !declined.includes(k));
  const parts = clauses(m);
  if (plain || parts.some(requests)) {
    // Named keys win; "these"/"this"/"both" points at what the Overseer proposed; otherwise any work they described.
    const keys = named.length ? named : proposed.length && parts.some(c => (plain || requests(c)) && ANAPHOR.test(c)) ? proposed : null;
    return { keys, declined, via: "request" };
  }
  const first = opening(parts);
  if (YES.test(first) && !NEGATION.test(first)) {
    return { keys: named.length ? named : proposed.length ? proposed : null, declined, via: "yes" };
  }
  return null;
}

/** One of the Assistant's cards as the worker's record has it, for reading the developer's answers in the chat. */
export type PressCard = {
  id: string;
  /** Its short question, and that with the whole question. */
  title: string; asks: string;
  options: readonly { letter: string; label: string }[];
  /** The issues of each start an option held. */
  plans: readonly { letter: string; keys: readonly string[] }[];
  /** The developer's own answer, the newest one. */
  answer: { choice: string; words: string | null; at: number } | null;
  /** What was started on that answer. null: it can't be remembered (an agent's answer, a card that held a start, or one from before use was kept). */
  used: readonly string[] | null;
};
export const holds = (keys: readonly string[], k: string | null) => k ? keys.some(x => sameStart(startKeyOf(x), k)) : !keys.length;
/**
 * a-press-is-remembered: the developer's own pick on a card that starts this (`key` null: work without an issue), which no
 * start has used yet, or the card whose pick a start used, or null. The card's record holds its newest answer, so that one
 * counts, and nothing said elsewhere ends it: whether it still stands is the Assistant's to read. A pick that names no
 * issue counts only while it is their newest message (`latest`: the cards answered in it), and for one start.
 */
export function pressFor(key: string | null, cards: readonly PressCard[], latest: readonly string[], teams?: Teams): { id: string; once: boolean; note: string | null; /** When they answered. */ at: number } | { used: string } | null {
  const k = key ? startKeyOf(key) : null;
  let used: string | null = null;
  // Newest answer first; of two in the same millisecond, the later card.
  for (const c of [...cards].reverse().sort((a, b) => (b.answer?.at ?? 0) - (a.answer?.at ?? 0))) {
    if (!c.answer) continue;
    // A newer card held this very start: their answer there is about it, so an older press doesn't start it again.
    if (k && c.plans.some(p => holds(p.keys, k))) { if (c.plans.some(p => p.letter === c.answer!.choice && holds(p.keys, k))) used ??= c.id; break; }
    if (!c.used || c.plans.length) continue;
    const label = c.options.find(o => o.letter === c.answer!.choice)?.label ?? null, keys = optionKeys(label, c.asks, teams);
    // Several issues in the question, and the pick doesn't say which: it starts none.
    if (!keys || keys.length > 1 && !startKeys([label], teams).length) continue;
    if (!(keys.length ? !!k && holds(keys, k) : latest.includes(c.id) && !(k && forOther(label, teams)))) continue;
    if (keys.length ? c.used.some(x => sameStart(startKeyOf(x), k!)) : c.used.length) { used ??= c.id; continue; }
    return { id: c.id, once: !keys.length, note: c.answer.words, at: c.answer.at };
  }
  return used ? { used } : null;
}

/** Whether an approval covers a start with this key: a Linear key or a GitHub ref (null: work with neither). */
export function approvalCovers(a: StartApproval, key: string | null): boolean {
  const k = key ? startKeyOf(key) : null;
  if (k && [...a.declined, ...a.other ?? []].some(d => sameStart(d, k))) return false;
  if (!a.keys) return true;
  return !!k && a.keys.some(d => sameStart(d, k));
}

/**
 * The Overseer row's one subtitle while nothing is happening (not started yet, or idle): the same words on every
 * surface and width (P3-19: three variants read as three features). Start lives in the pane the row opens.
 */
export const OVERSEER_INVITE = "Ask about any workspace or agent";
/**
 * The Assistant's card kinds that ask the developer for something (invariant assistant-cards-pend-everywhere): a
 * decision and an action. One list, so the panel's card and the pinned row's "Asks you" on Home, the sidebar view and
 * phones never disagree about which cards wait on the developer (#999: an open action showed its card in the panel
 * while the row stayed idle, because the row checked decisions only).
 */
export const OVERSEER_ASK_KINDS: readonly string[] = ["decision", "action"];
/**
 * The card the Assistant panel draws after the conversation: an open brief of an asking kind, with something to act
 * on (a decision's options; an action's Done). A decision without options is answered in the chat, so it draws no card.
 */
export function overseerCard<B extends { state: string; kind: string; decisions?: readonly { options: readonly unknown[] }[] }>(brief: B | null | undefined): B | null {
  if (!brief || brief.state !== "open" || !OVERSEER_ASK_KINDS.includes(brief.kind)) return null;
  return brief.kind === "decision" && !brief.decisions?.some(d => d.options.length) ? null : brief;
}
/**
 * The Assistant's open ask that the pinned row shows as pending: an open brief of an asking kind, still flagged
 * (`needs`: Dismiss and Done clear it) and not snoozed. The one source for the row's "asks" state on every surface.
 */
export function overseerAsk(row: Pick<InboxRow, "needs" | "snooze" | "brief"> | null | undefined): NonNullable<InboxRow["brief"]> | null {
  const b = row?.brief;
  return b && b.state === "open" && OVERSEER_ASK_KINDS.includes(b.kind) && row!.needs && !row!.snooze ? b : null;
}
/** What the Assistant waits on the developer for: its open questions, then the secrets it asked for. */
export const assistantOpen = <Q extends object, A extends object>(status: { asks?: readonly Q[]; alerts?: readonly A[] } | null | undefined): readonly (Q | A)[] => [...status?.asks ?? [], ...status?.alerts ?? []];
/** The pinned row's state and line, from the Overseer's status and its own inbox row. Null: the Overseer is off. */
/**
 * The pinned Overseer row: its state, its line and the day's dot (invariant 323). While it's idle or not started yet
 * the line is today's message title (`daySignal`, shared/daily-message.ts); running, an ask and an error keep their own
 * lines. The dot (ink) shows until the developer opens today's message on any device.
 */
export function overseerRowState(status: { enabled: boolean; agentId: string | null; error: string | null; asks?: readonly { title: string }[]; alerts?: readonly { title: string }[] } | null, row: Pick<InboxRow, "status" | "needs" | "snooze" | "brief"> | null, day: { line: string; dot: boolean } | null = null):
  { state: "start" | "idle" | "running" | "asks" | "error"; line: string; dot: boolean; /** Its first open question's chips, as on any Needs-you row. */ chips?: RowChips } | null {
  if (!status?.enabled) return null;
  const dot = !!day?.dot;
  if (!status.agentId) return { state: "start", line: day?.line ?? OVERSEER_INVITE, dot };
  if (status.error) return { state: "error", line: `Couldn't bring it back: ${status.error}`, dot };
  if (row && ["running", "initializing"].includes(row.status)) return { state: "running", line: "Working on your ask…", dot };
  // Its open questions (invariant 1153) outlast the turn that asked them: the first one names the line, with the count
  // when there are more ("Asks you · 2 · …"). Put off with Later, the row waits like any other.
  // A secret it asked for waits the same way, named by the secret (assistantOpen).
  const open = row?.snooze ? [] : assistantOpen(status);
  if (open.length) {
    const first = open[0] === status.asks?.[0] && "options" in open[0]! ? rowChips({ key: "question", agentId: null, workspaceId: ASSISTANT_KEY, questions: [open[0] as never] }) : null;
    return { state: "asks", line: open.length > 1 ? `Asks you · ${open.length} · ${open[0].title}` : `Asks you · ${open[0].title}`, dot, ...(first ? { chips: first } : {}) };
  }
  const ask = overseerAsk(row);
  if (ask) return { state: "asks", line: `Asks you · ${ask.ask}`, dot };
  return { state: "idle", line: day?.line ?? OVERSEER_INVITE, dot };
}

/**
 * The pinned Overseer row on a surface with a list filter (Paseo's sidebar view; invariant one-row-everywhere): the
 * same row Home pins, from overseerRowState. While "Filter workspaces" holds a query, the row stays only when the
 * query is about it ("over", "asks", words of its line), the way Home's search keeps the Overseer reachable through
 * its Ask row; anything else hides it, so a filtered list shows only what matches.
 */
export function listOverseerRow(status: Parameters<typeof overseerRowState>[0], row: Parameters<typeof overseerRowState>[1], query: string, day: Parameters<typeof overseerRowState>[2] = null): (NonNullable<ReturnType<typeof overseerRowState>> & { ranges?: [number, number][] }) | null {
  const o = overseerRowState(status, row, day);
  if (!o || !overseerMatches(o, query)) return null;
  const ranges = overseerLineRanges(o.line, query);
  return ranges.length ? { ...o, ranges } : o;
}
/** Where the query sits in the row's line, for the filter's highlight (the same marks rows get). */
export function overseerLineRanges(line: string, query: string): [number, number][] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const out: [number, number][] = [];
  const text = line.toLowerCase();
  for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) out.push([i, i + q.length]);
  return out;
}
/** An empty query, or one found in "Assistant" (or its old name, "Overseer") plus the row's line. */
export function overseerMatches(o: { line: string }, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || `assistant overseer ${o.line}`.toLowerCase().includes(q);
}
/** What selecting the pinned row does where the list opens chats: a live Overseer opens its chat; Start and a
 * failed restart open Home's Overseer pane, where those controls live. */
export function overseerRowTarget(state: NonNullable<ReturnType<typeof overseerRowState>>["state"]): "chat" | "home" {
  return state === "start" || state === "error" ? "home" : "chat";
}
