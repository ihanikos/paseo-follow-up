import { Reporter, environment, manualIssueLink, type Diagnostics, type DiagnosticsSection, type ReportKind, type ReportPluginConfig } from "./report-issue";
import { withGithub } from "./github-usage";
import type { DaemonDirectory } from "./directory";
import type { LogRing } from "./report-issue/diagnostics";
import { reportPrompt as kitReportPrompt } from "./report-issue/session";
import type { RestSend } from "./github-api";
import { cacheAge } from "../shared/cache-age";
import { summary, type State, type Workspace } from "../shared/model";
import { checksState } from "../shared/pr-status";
import type { Resources } from "../shared/resources";
import type { UpdatesView } from "../shared/updates";
import { agentView } from "../shared/history";
import { finishedAgent } from "../shared/finished";
import { PAGE, TOOL_BUDGET } from "../shared/paged";
import { httpStatusOf } from "./http-status";
import { fullRefOf, githubIssueUrl } from "../shared/forge";
import { newIssueUrl } from "./report-issue/render";
import { reasonForReport } from "./report-reason";
import { deliverLocalReport, reportTarget, type ReportLocalDeps } from "./report-local";

/**
 * Follow-up's adapter for the shared Report-an-issue module (server/report-issue/): its repository, its tool name,
 * and what it knows about itself for the diagnostics block and for redaction. Everything is read only while a report
 * is being prepared; nothing here runs in the background.
 */
export const REPORT_REPO = "tomgrin10/paseo-follow-up";
export const REPORT_TOOL = "report_issue";

export type FollowUpReportDeps = {
  github: RestSend;
  updates: () => Promise<UpdatesView>;
  /** A developer RPC's own handler, for settings (best effort). */
  call: (method: string, input?: unknown) => Promise<unknown>;
  snapshot: () => Promise<State>;
  resources: () => Resources;
  /** The daemon's server_info (its version, when it says). */
  serverInfo: () => Promise<{ version?: unknown; serverVersion?: unknown } | null | undefined>;
  logs: LogRing;
  /** Whether native tools are served (Paseo's agent MCP) or the stdio bridge. */
  toolTransport: () => string;
  startedAt: number;
  /** A workspace's agents from the directory (metadata only; never loads one), for a report about that workspace. */
  agents?: (workspaceId: string) => Promise<ReportAgent[]>;
  /** The titles of all its agents, archived ones too, to hide in that report. Both reads throw when Paseo can't be asked. */
  agentTitles?: (workspaceId: string) => Promise<string[]>;
  /** Report workspaces (server/report-send.ts): their agents ask through the question card and end the report. */
  session?: ReportPluginConfig["session"];
  /** Reports to a workspace on this host (Settings → General → Help, server/report-local.ts). */
  local?: ReportLocalDeps;
  /** What a confirm goes through right before it reaches GitHub (server/their-word-gate.ts). */
  gate?: ReportGate;
  now?: () => number;
};

/** One agent of the workspace, from the directory: `archived` and `closed` ones are history (`finishedAgent`). */
export type ReportAgent = { id: string; title: string | null; provider: string; status: string; archived?: boolean; lastActivityAt?: string | null };

/** A workspace's agents from the shared directory, without other plugins' background helpers. Throws when it can't be read. */
export async function reportAgents(directory: Pick<DaemonDirectory, "read">, workspaceId: string): Promise<ReportAgent[]> {
  return (await directory.read()).agents.map(r => r.agent).filter(a => a.workspaceId === workspaceId && !a.background)
    .map(a => ({ id: a.id, title: a.title ?? null, provider: a.provider, status: a.status, archived: !!a.archivedAt, lastActivityAt: a.lastUserMessageAt ?? a.createdAt }));
}

/**
 * The room a report's local view may take: TOOL_BUDGET less what the first reply carries beside it (the procedure,
 * the issueGets rows, the note; ~6k). tests/report-subject-budget.test.ts measures the whole reply.
 */
export const REPORT_LOCAL_ROOM = TOOL_BUDGET - 10_000;

const ago = (ms: number) => { const m = Math.round(ms / 60_000); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`; };
const onOff = (v: unknown) => v === true ? "on" : v === false ? "off" : "unknown";

/** Versions and install: also what the sheet's Open on GitHub link carries (no GitHub call needed). */
export async function versionsSection(d: FollowUpReportDeps): Promise<DiagnosticsSection> {
  // Both read through the daemon connection: when it fails, say why instead of a bare "unknown".
  let why: string | null = null;
  const reason = (error: unknown) => { why ??= unknownReason(error); return null; };
  const u = await d.updates().catch(reason);
  const info = await d.serverInfo().catch(reason);
  const daemon = typeof info?.version === "string" ? info.version : typeof info?.serverVersion === "string" ? info.serverVersion : null;
  const last = u?.history?.[0];
  const lastReason = reasonForReport(last?.reason);
  const unknown = why ? `unknown (${why})` : "unknown";
  return { title: "Versions and install", level: "versions", rows: [
    ["Follow-up", u ? `${u.version} (${u.channel} channel, installed from ${u.installKind}, updates: ${u.mode})` : unknown],
    ...(last ? [["Last update", `${last.from ?? "?"} → ${last.to ?? "?"}, ${String(last.result)}${lastReason ? `: ${lastReason}` : ""}`] as [string, string]] : []),
    ["Paseo", daemon ? `daemon ${daemon}` : `daemon ${unknown}`],
  ] };
}

/** Why a version read failed, in one short line (a connection failure already reads "can't connect to Paseo at …"). */
export function unknownReason(error: unknown): string {
  return String(error instanceof Error ? error.message : error ?? "no answer").replace(/\s+/g, " ").trim().slice(0, 200) || "no answer";
}

async function stateSection(d: FollowUpReportDeps): Promise<DiagnosticsSection> {
  const now = (d.now ?? Date.now)();
  const rows: [string, string][] = [];
  const s = await d.snapshot().catch(() => null);
  if (s) {
    const tracked = s.workspaces.filter(w => w.enable_tracking && !w.archived);
    const open = tracked.flatMap(w => w.prs.filter(p => p.snapshot?.state === "OPEN"));
    rows.push(["Tracked workspaces", `${tracked.length} (${tracked.filter(w => w.enable_auto_sends).length} with Auto-send)`]);
    rows.push(["Open PRs followed", `${open.length} in ${new Set(open.map(p => p.repo.toLowerCase())).size} repositories`]);
    const stuck = tracked.flatMap(w => w.batches.filter(b => ["blocked", "uncertain"].includes(b.state) && !b.movedOn));
    if (stuck.length) rows.push(["Blocked or uncertain batches", String(stuck.length)]);
    const errors = tracked.flatMap(w => w.prs.filter(p => p.error)).length;
    if (errors) rows.push(["PRs that failed to refresh", String(errors)]);
  }
  const follow = await d.call("follow.follow-settings", {}).catch(() => null) as { enable_follow_every?: boolean; enable_auto_sends_default?: boolean; activeWindowDays?: number; maxAutoSends?: number } | null;
  if (follow) rows.push(["Following", `follow every workspace: ${onOff(follow.enable_follow_every)} · Auto-send default: ${onOff(follow.enable_auto_sends_default)} · active window: ${follow.activeWindowDays ?? "?"} days · repairs at once: ${follow.maxAutoSends ?? "?"}`]);
  const display = await d.call("settings.display", {}).catch(() => null) as { values?: Record<string, unknown> } | null;
  if (display?.values) rows.push(["Display", `Needs-you inbox: ${onOff(display.values.enable_inbox)}`]);
  const u = await d.updates().catch(() => null);
  if (u) rows.push(["Update phase", `${u.phase.kind}${u.registryError ? ` · last check failed: ${u.registryError}` : ""}`]);
  const r = d.resources();
  const mem = process.memoryUsage().rss;
  rows.push(["Worker", `up ${ago(now - d.startedAt)} · RSS ${Math.round(mem / 1_048_576)} MB · governor ${r.level}${r.memoryPct != null ? ` (working set ${Math.round(r.memoryPct)} %)` : ""}`]);
  rows.push(["Agent tools", d.toolTransport()]);
  return { title: "Follow-up state", level: "state", rows };
}

/**
 * Repository names and PR titles Follow-up knows: private ones become repo-N and PR-N in a report. Throws when they can't
 * be read, and the kit then makes no plan, issue or link (no-report-without-the-names-to-hide).
 */
async function redaction(d: FollowUpReportDeps) {
  const s = await d.snapshot();
  const repos = new Set<string>(); const titles = new Set<string>();
  for (const w of s.workspaces) {
    if (w.repo) repos.add(w.repo);
    for (const p of w.prs) { repos.add(p.repo); if (p.snapshot?.title) titles.add(p.snapshot.title); }
    if (w.title) titles.add(w.title);
    if (w.goal) titles.add(w.goal);
  }
  return { privateRepos: [...repos], privateTitles: [...titles] };
}

const count = <T>(list: readonly T[], key: (x: T) => string) => {
  const m = new Map<string, number>();
  for (const x of list) m.set(key(x), (m.get(key(x)) ?? 0) + 1);
  return [...m].map(([k, n]) => `${n} ${k}`).join(", ") || "none";
};
const age = (iso: string | undefined, now: number) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? `${ago(Math.max(0, now - t))} ago` : "unknown"; };
/** An error's code, never its words: "RATE_LIMIT", "HTTP 502" (read the one way GitLab's reader does, server/http-status.ts), else "error". */
const errorCode = (e: string) => { const status = httpStatusOf(e); return /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/.exec(e)?.[0] ?? (status ? `HTTP ${status}` : "error"); };

/**
 * A report about one workspace (subject-is-structural-only, invariant 154). `local` is Follow-up's view of it for the
 * reporting agent to diagnose with, and stays on this machine. `section` is all the public issue gets: states, counts,
 * timings, check and conflict states and error codes, built from structure only, so no title, goal, summary, task or
 * question text, branch or repository name can reach it. `privateTitles` adds the workspace's own text to the
 * redaction list, in case the agent quotes it in a field, and its agents' titles. Null: no such workspace; throws when
 * that, or its agents, can't be read (no-report-without-the-names-to-hide).
 */
export async function workspaceSubject(d: FollowUpReportDeps, workspaceId: string) {
  const w = (await d.snapshot()).workspaces.find(x => x.id === workspaceId);
  if (!w) return null;
  const now = (d.now ?? Date.now)();
  const [agents, titles] = await Promise.all([d.agents?.(workspaceId) ?? [], d.agentTitles?.(workspaceId) ?? []])
    .catch((error: unknown) => { throw new Error(`its agents couldn't be listed (${unknownReason(error)})`); });
  const logs = d.logs.recent(40).filter(l => l.includes(workspaceId));
  return { local: workspaceLocal(w, agents, logs, now), section: workspaceSection(w, agents.filter(a => !a.archived), logs, now), privateTitles: [...workspaceTexts(w), ...[...agents.map(a => a.title ?? ""), ...titles].filter(namesSomething)] };
}

/**
 * Follow-up's view of the workspace, bounded like workspace_status (invariant 63's TOOL_BUDGET): `agentView` decides
 * what comes (live work whole while it fits, finished items the newest `PAGE.recentDone` plus a count in `history`,
 * glances when needed) and this only reshapes it into short rows. Live agents are rows (the main agent first, then
 * running ones, newest first, at most `PAGE.toolPage`); closed and archived ones are counts. 2026-11-28, 2.6.0-beta.6:
 * built from the raw lists, one busy workspace's view was 168,664 characters (every PR, agent and task it ever had).
 */
function workspaceLocal(w: Workspace, agents: ReportAgent[], logs: string[], now: number) {
  const st = summary(w, now);
  const at = (a: ReportAgent) => { const t = Date.parse(a.lastActivityAt ?? ""); return Number.isFinite(t) ? t : 0; };
  const live = agents.filter(a => !finishedAgent(a))
    .sort((a, b) => Number(b.id === w.mainAgentId) - Number(a.id === w.mainAgentId) || Number(b.status === "running") - Number(a.status === "running") || at(b) - at(a));
  const head = {
    workspaceId: w.id, title: w.title, goal: w.goal, status: `${st.status}: ${st.label}${st.reason ? ` (${st.reason})` : ""}`,
    following: w.enable_tracking, autoSend: w.enable_auto_sends, hold: w.hold, archived: w.archived, sendWait: w.sendWait ?? null, mainBusy: w.mainBusy ?? null,
  };
  const rest = {
    agents: live.slice(0, PAGE.toolPage).map(a => ({ id: a.id, title: a.title, provider: a.provider, status: a.status, main: a.id === w.mainAgentId })),
    ...(live.length > PAGE.toolPage ? { agentsMore: live.length - PAGE.toolPage } : {}),
    agentsFinished: { closed: agents.filter(a => !a.archived && finishedAgent(a)).length, archived: agents.filter(a => a.archived).length },
    recentWarnings: logs,
  };
  type V = ReturnType<typeof agentView<Workspace>>;
  const rows = (v: V) => ({
    ...head,
    prs: v.prs.map(p => {
      const g = p as typeof p & { glance?: true; snapshot: (typeof p.snapshot & { failedChecksCount?: number }) | null };
      return { pr: fullRefOf(p.repo, p.number), title: p.snapshot?.title ?? null, state: p.snapshot?.state ?? "unknown", draft: p.snapshot?.draft ?? null,
        checks: !p.snapshot ? "unknown" : g.glance ? (g.snapshot?.failedChecksCount ? "failed" : "not read here") : checksState(p.snapshot),
        conflict: p.snapshot?.conflict ?? null, review: p.snapshot?.reviewDecision ?? null, error: p.error, observed: age(p.snapshot?.observedAt, now) };
    }),
    tasks: v.obligations.map(o => ({ id: o.id, title: o.title, status: o.status })),
    questions: v.questions.map(q => ({ id: q.id, title: q.title, ...(typeof (q as { question?: unknown }).question === "string" ? { question: (q as { question: string }).question } : {}),
      state: q.closed ? "closed" : q.answer ? "answered" : "open" })),
    batches: v.batches.map(b => ({ id: b.id, state: b.state, tasks: b.tasks.length })),
    history: v.history,
    ...(v.live && Object.values(v.live).some(x => x.more) ? { live: v.live } : {}),
    ...rest,
  });
  return rows(agentView(w, { budget: REPORT_LOCAL_ROOM }, undefined, rows));
}

function workspaceSection(w: Workspace, agents: { id: string; provider: string; status: string }[], logs: string[], now: number) {
  const st = summary(w, now);
  const snaps = w.prs.map(p => p.snapshot).filter(x => !!x);
  const open = snaps.filter(p => p.state === "OPEN");
  const rows: [string, string][] = [
    ["Status", `${st.status} · following ${w.enable_tracking ? "on" : "off"} · Auto-send ${w.enable_auto_sends ? "on" : "off"}${w.hold ? " · on hold" : ""}${w.archived ? " · archived" : ""}${w.sendWait ? ` · repairs wait: ${w.sendWait}` : ""}${w.mainBusy ? ` · main agent: ${w.mainBusy}` : ""}`],
    ["PRs", `${w.prs.length} (${count(w.prs, p => (p.snapshot?.state ?? "unknown").toLowerCase())})${open.length ? ` · ${open.filter(p => p.draft).length} draft` : ""}`],
  ];
  if (open.length) {
    rows.push(["Checks (open PRs)", count(open, p => checksState(p))]);
    rows.push(["Conflicts (open PRs)", String(open.filter(p => p.conflict).length)]);
    rows.push(["Reviews (open PRs)", count(open, p => (p.reviewDecision || "none").toLowerCase())]);
    rows.push(["Workflow", count(open, p => p.prWorkflow ?? "graphite")]);
  }
  const errors = w.prs.filter(p => p.error);
  if (errors.length) rows.push(["PR refresh errors", count(errors, p => errorCode(p.error!))]);
  if (snaps.length) rows.push(["Last PR read", age(snaps.map(p => p.observedAt).sort().at(-1), now)]);
  rows.push(["Tasks", count(w.obligations, o => o.status)]);
  rows.push(["Questions", `${w.questions.filter(q => !q.closed && !q.answer).length} open · ${w.questions.filter(q => q.answer).length} answered · ${w.questions.filter(q => q.closed).length} closed`]);
  if (w.batches.length) rows.push(["Repair batches", count(w.batches, b => b.state)]);
  rows.push(["Agents", agents.length ? `${agents.length} (${count(agents, a => a.provider)}) · main ${agents.find(a => a.id === w.mainAgentId)?.status ?? "unknown"}` : `${1 + (w.contributorAgentIds?.length ?? 0)} (from Follow-up's record)`]);
  if (w.completion) rows.push(["Done", `declared ${age(w.completion.declaredAt, now)}`]);
  if (logs.length) rows.push(["Recent warnings about it", `${logs.length} (${count(logs, l => errorCode(l))})`]);
  return { title: "This workspace", level: "state" as const, rows };
}

/** Every bit of the workspace's own text, for the redaction list: never in the section, and replaced if quoted. */
function workspaceTexts(w: Workspace): string[] {
  return [w.id, w.title, w.goal, w.completion?.summary, w.declaration?.summary,
    ...w.prs.flatMap(p => [p.snapshot?.title, p.snapshot?.headBranch, p.snapshot?.head, p.stack]),
    ...w.obligations.flatMap(o => [o.title, o.evidence]),
    ...w.questions.flatMap(q => [q.title, q.question, q.background, q.big])].filter((x): x is string => typeof x === "string" && !!x.trim());
}

/** Words that say what an agent does, not what for. Only for `namesSomething`: a word missing here costs a gap, never a name. */
const EVERYDAY = new Set(`a an and the of for in on to with my new old main sub first second last next quick small big
  agent agents assistant helper worker lead reviewer reviewers tester builder planner writer coder developer coordinator orchestrator subagent
  review reviews reviewing fix fixes fixing test tests testing check checks checking build builds building plan plans planning
  write writing read reading research explore investigate debug debugging refactor cleanup clean update updates updating upgrade
  release releases deploy merge rebase commit push branch pull request pr prs ci lint docs documentation notes summary report reports
  bug bugs issue issues error errors failure failing flaky feature features task tasks work question questions answer answers idea ideas
  code codebase repo repository workspace project app server client api ui ux design backend frontend database script scripts tool tools
  settings session chat message messages general misc untitled setup install performance security follow up send`.split(/\s+/));
/**
 * False for an agent title of one or two everyday words ("Reviewer", "Fix tests", "Agent 2"): it names nothing private,
 * and the redactor would take those words out of the whole report. Every other title is hidden.
 */
export function namesSomething(title: string): boolean {
  const words = title.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.length > 2 || words.some(w => !EVERYDAY.has(w) && !/^\d+$/.test(w));
}

export function followUpReportConfig(d: FollowUpReportDeps): ReportPluginConfig {
  return {
    name: "Follow-up", repo: REPORT_REPO, toolName: `follow_${REPORT_TOOL}`, assetsFolder: "follow-up",
    github: { request: (method, path, body) => withGithub({ path: "issue-reports" }, () => d.github.send(REPORT_REPO, method, path, body)) },
    diagnostics: async (): Promise<Diagnostics> => {
      const [versions, env, state] = await Promise.all([versionsSection(d), environment({ clis: [["Paseo CLI", "paseo", ["--version"]], ["Claude Code", "claude", ["--version"]], ["Codex", "codex", ["--version"]], ["Graphite", "gt", ["--version"]]] }), stateSection(d)]);
      return { sections: [versions, env, state], logs: d.logs.recent(20) };
    },
    redaction: () => redaction(d),
    subject: { param: "workspace_id", read: id => workspaceSubject(d, id) },
    ...(d.session ? { session: d.session } : {}),
    // While a workspace is set, reports go there instead of GitHub (invariant 470); read on every call.
    ...(d.local ? { local: { target: async () => reportTarget(await d.local!.snapshot().catch((error: unknown) => { throw new Error(`Follow-up couldn't read where reports go, so nothing was filed: ${unknownReason(error)}`); })), deliver: report => deliverLocalReport(d.local!, report) } } : {}),
    now: d.now,
  };
}

/** `applies`: whether this caller's confirm is held. `run` posts it, or answers with why nothing was posted. */
export type ReportGate = { applies(caller: string): Promise<boolean>; run(caller: string, report: { id: string; title: string; body: string; url: string; /** How many pictures would become public with it. */ images: number }, post: () => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> };
/** How long a dry run is remembered: at least as long as the kit keeps its plan. */
const SHOWN_MS = 60 * 60_000;
/** The kit's own words for a confirm that certainly posted nothing. */
const NOT_POSTED = /\bnothing was (?:filed|posted|delivered)\b|this plan expired or was already used/i;
/** The kit's reporter with the gate around its confirm: what the dry run showed is what the gate is asked about. */
export function gated(kit: Pick<Reporter, "run">, gate: ReportGate, now: () => number = Date.now): Pick<Reporter, "run"> {
  const shown = new Map<string, { at: number; report: Parameters<ReportGate["run"]>[1] }>();
  const post = (caller: string, raw: unknown) => kit.run(caller, raw).catch((error: unknown) => { throw NOT_POSTED.test(error instanceof Error ? error.message : "") ? Object.assign(error as Error, { posted: false }) : error; });
  return {
    async run(caller, raw) {
      const a = (raw ?? {}) as { confirm?: unknown; end?: unknown; planId?: unknown; kind?: ReportKind; fields?: { comment_on?: number }; screenshot_consent?: unknown };
      if (a.confirm && !a.end && await gate.applies(caller)) {
        const seen = shown.get(String(a.planId ?? ""));
        if (!seen) throw new Error(`follow_${REPORT_TOOL}: this plan expired or was already used. Run the dry run again.`);
        // The kit asks for the answer about its pictures first, so nobody's words are used up on that.
        if (seen.report.images && a.screenshot_consent === undefined) return kit.run(caller, raw);
        return gate.run(caller, { ...seen.report, images: a.screenshot_consent === true ? seen.report.images : 0 }, () => post(caller, raw));
      }
      const out = await kit.run(caller, raw);
      if (typeof out.planId === "string" && typeof out.body === "string") {
        for (const [id, s] of shown) if (cacheAge(now(), s.at) > SHOWN_MS) shown.delete(id);
        const mark = /\s*<!-- report:(\w+) -->\s*$/.exec(out.body), body = mark ? out.body.slice(0, mark.index) : out.body, on = a.fields?.comment_on;
        const title = typeof out.title === "string" ? out.title : String(out.action ?? "a comment");
        shown.set(out.planId, { at: now(), report: { id: mark?.[1] ?? out.planId, title, body, url: on ? githubIssueUrl(REPORT_REPO, on) : newIssueUrl(REPORT_REPO, title, body, (out.labels as string[] | undefined) ?? []).url, images: (out.screenshots as { files?: unknown[] } | undefined)?.files?.length ?? 0 } });
      }
      return out;
    },
  };
}

export function followUpReporter(d: FollowUpReportDeps) {
  const config = followUpReportConfig(d);
  const kit = new Reporter(config), reporter = d.gate ? gated(kit, d.gate, d.now) : kit;
  return {
    reporter,
    /** The sheet's Open on GitHub (no agent to send to): a prefilled link with the redacted versions block. */
    manualLink: (kind: ReportKind, text: string) => manualIssueLink({ ...config, diagnostics: async () => ({ sections: [await versionsSection(d), await environment({ clis: [] })] }) }, kind, text),
  };
}

/**
 * What a report agent starts with: the kit's `reportPrompt` in Follow-up's words. `session`: it runs in a report
 * workspace of its own, where the developer isn't watching, so it asks through the question card.
 */
export function reportPrompt(kind: ReportKind, text: string, error?: string | null, workspaceId?: string | null, o: { session?: boolean; local?: boolean } = {}): string {
  return kitReportPrompt(REPORT_PROMPT_NAMES, kind, text, error, workspaceId, o);
}
const REPORT_PROMPT_NAMES = { name: "Follow-up", toolName: `follow_${REPORT_TOOL}`, askTool: "follow_ask_question", subject: { param: "workspace_id", noun: "workspace" } };
