import { clipText } from "./clip-text";
import { fullRefOf } from "./forge";
import { finishedTask } from "./finished";
import { mergeQueued } from "./pr-status";
import type { Obligation, Workspace } from "./model";
import { BAND_NOTES, handoffLine, ownerLine, rollupLine, routedVerdictLine } from "./agent-text.mjs";

/**
 * Coordination (docs/coordination.md): sizing advice for a main agent's open tasks, and quiet hand-offs. Pure; the
 * worker, scopes.json and the agent hook read it. The sizes are data here, never a screen (no new terms in the UI).
 */
export const COORDINATION = {
  /** Open tasks from which a band starts. Solo (1-2) says nothing: doing the work yourself is the default. */
  bands: { team: 3, coordinators: 6 },
  /** How long a handed-off task may sit unchanged with its owner not running before the main agent hears of it. */
  handoffQuietMinutes: 30,
  /** Pieces of work (open PRs and open tasks) a file is in from which it's hot (coordination-lanes-follow-files). */
  hotFile: 3,
} as const;

export type Band = "solo" | "team" | "coordinators";
const RANK: Record<Band, number> = { solo: 0, team: 1, coordinators: 2 };

/** The open (unfinished) tasks of a workspace. */
export const openTasks = (w: Pick<Workspace, "obligations">): Obligation[] => w.obligations.filter(o => !finishedTask(o));

/** `bandOf` counts lanes (lanesOf below); a lane is at least one open task, so the open-task count caps it. */
export function bandOf(open: number): Band {
  return open >= COORDINATION.bands.coordinators ? "coordinators" : open >= COORDINATION.bands.team ? "team" : "solo";
}

/**
 * The note for a write that moved the lane count from `before` to `after`: only a move up into Team or
 * Coordinators says anything, once (coordination-tips-say-it-once). A move down, or within a band, says nothing.
 */
export function bandNote(before: number, after: number): string | null {
  const from = bandOf(before), to = bandOf(after);
  if (RANK[to] <= RANK[from] || to === "solo") return null;
  return BAND_NOTES[to];
}

/** A title of at most 60 characters, cut at a word (the due line's rule). */
export const shortTitle = (title: string) => clipText(title, 60);

/** A task handed to another agent: open, not blocked on the developer, its recorded agent isn't the main agent. */
export function handedOff(w: Pick<Workspace, "mainAgentId">, o: Obligation): o is Obligation & { workingAgentId: string } {
  return !finishedTask(o) && o.status !== "blocked" && !!o.workingAgentId && o.workingAgentId !== w.mainAgentId;
}

export type OwnedTask = { workspaceId: string; id: string; updatedAt: string | null; line: string };
/**
 * Every handed-off task by its owner, for scopes.json's `owners` (any agent, in any workspace): the hook says
 * `ownerLine` to an owner that ends a turn which did work without updating the task or messaging another agent.
 */
export function ownedByAgent(workspaces: readonly Workspace[]): Record<string, OwnedTask[]> {
  const out: Record<string, OwnedTask[]> = {};
  for (const w of workspaces) {
    if (!w.enable_tracking || w.archived) continue;
    for (const o of w.obligations) {
      if (!handedOff(w, o)) continue;
      (out[o.workingAgentId] ??= []).push({ workspaceId: w.id, id: o.id, updatedAt: o.updatedAt ?? null, line: ownerLine(o.id.slice(0, 8), shortTitle(o.title)) });
    }
  }
  return out;
}

/**
 * a-parked-hand-off-waits-for-its-wake (invariant 964): a task that names its wake (open `afterPrs`, or `waiting` with a re-check date
 * ahead) is parked until a PR merges or closes, or the date passes. An owner idle meanwhile is the plan, not a stall.
 */
export function parkedHandoff(w: Pick<Workspace, "prs">, o: Obligation, now: number): boolean {
  // A PR queued to merge (a merge queue, or merge when ready) is the wait, past any re-check date.
  if (o.afterPrs.some(key => { const p = w.prs.find(p => p.key === key); return !!p && p.snapshot?.state === "OPEN" && queuedToMerge(p); })) return true;
  const recheck = o.recheckAt ? Date.parse(o.recheckAt) : NaN;
  if (recheck <= now) return false;
  if (!o.afterPrs.length) return o.status === "waiting" && recheck > now;
  return !o.afterPrs.some(key => { const state = w.prs.find(p => p.key === key)?.snapshot?.state; return state === "MERGED" || state === "CLOSED"; });
}

/** Queued to merge: in a merge queue, or merge when ready is on (it merges by itself once it may). */
export const queuedToMerge = (p: Workspace["prs"][number]): boolean => mergeQueued(p) || p.snapshot?.mergeWhenReady === "on";

/**
 * The main agent's quiet hand-off entries, in the due list's shape (shared/task-due.ts DueEntry), so the Stop hook's
 * pickNudges caps them like any due task (at most 3 a turn, each twice, once a day): a handed-off task whose owner
 * isn't running (idle, closed, archived), which nobody updated for `handoffQuietMinutes`, and which isn't parked on
 * its own wake (parkedHandoff). A task without `updatedAt` (written before 2.9) or whose owner's state isn't known
 * says nothing: no guess. The key is the task and its owner, with a fixed revision: a write or an idle turn moves
 * when it comes due, never re-arms one already said (only a new owner does).
 */
export function quietHandoffs(w: Workspace, now = Date.now()): Array<{ id: string; key: string; revision: number; dueAt: string; line: string }> {
  const minutes = COORDINATION.handoffQuietMinutes;
  const out = [];
  for (const o of w.obligations) {
    if (!handedOff(w, o) || !o.updatedAt || parkedHandoff(w, o, now)) continue;
    const live = w.taskAgents?.[o.workingAgentId];
    if (!live || live.state === "working") continue;
    const dueAt = new Date(Date.parse(o.updatedAt) + minutes * 60_000).toISOString();
    out.push({ id: o.id, key: `handoff:${o.id}:${o.workingAgentId}`, revision: 0, dueAt, line: handoffLine(o.id.slice(0, 8), shortTitle(o.title), live.title ?? "its agent", live.state, minutes) });
  }
  return out;
}

/**
 * The main agent's load (docs/coordination.md, section 3; invariant `the-main-agents-load-is-counted`): the messages it got
 * in the last hour by who sent them, whether one started a turn or joined a running one, from the inbox's own
 * classification (no read of its own).
 * The developer: their message (or a decision they clicked). Agents: another agent's message or a child's report.
 * Follow-up: its batch, recovery, hook continuation, an Assistant forward or a scheduled start. Other: anything else
 * (Paseo's system prompts, a session continuation, a deferred message, a start nobody can name).
 */
/** Messages per agent kept for the window; a busier hour counts the newest (the inbox row's bound too). */
export const LOAD_TURNS_MAX = 200;
export const LOAD = {
  windowMs: 3_600_000,
  cap: LOAD_TURNS_MAX,
  /** Agents' messages an hour from which the advice and the developer's phrase speak (agents.json can change it). */
  agentMessagesPerHour: 12,
} as const;
export const LOAD_SOURCES = ["developer", "agents", "followUp", "other"] as const;
export type LoadSource = typeof LOAD_SOURCES[number];
export type LoadCounts = Record<LoadSource, number> & { total: number };

/** The inbox classifier's sender (server/inbox-classifier.ts) as a load source. */
export function loadSource(sender: string): LoadSource {
  return sender === "tom" ? "developer" : sender === "agent" ? "agents" : sender === "follow-up" || sender === "schedule" ? "followUp" : "other";
}
/** Counts of messages (`[at, source]`) within the window ending `now`. */
export function loadCounts(turns: readonly (readonly [number, LoadSource])[], now: number): LoadCounts {
  const out: LoadCounts = { developer: 0, agents: 0, followUp: 0, other: 0, total: 0 };
  for (const [at, source] of turns) if (now - at < LOAD.windowMs && at <= now) { out[source]++; out.total++; }
  return out;
}
/** The developer's phrase on the main agent's line, only at or above the threshold: "20 messages in the last hour · 14 from agents". */
export function loadPhrase(counts: Pick<LoadCounts, "agents" | "total"> | null, threshold: number): string | null {
  if (!counts || counts.agents < threshold) return null;
  return `${counts.total} messages in the last hour · ${counts.agents} from agents`;
}
/** Hand-offs waiting: open tasks of the workspace whose owner isn't the main agent. */
export const handoffsWaiting = (w: Workspace): number => w.obligations.filter(o => handedOff(w, o)).length;

/**
 * Why the engine's read found a workspace's main agent unavailable (server/daemon.ts observe): archived, gone, or moved.
 * A coordinator in that state can't take its PRs' repairs, so they stay with the main agent.
 */
export const MAIN_UNAVAILABLE = "Main agent is unavailable or moved to another workspace";

/** Where a routed PR's checks and repairs go: the coordinator that owns it, in its own workspace (Workspace.prRoutes). */
export type PrRoute = { agentId: string; workspaceId: string; title: string | null };

const activeWorkspace = (w: Workspace) => w.enable_tracking && !w.archived && !w.dormant;
/** A main agent that can take messages: its workspace is followed and awake, and the last read found it neither gone nor moved. */
const mainLive = (w: Workspace) => activeWorkspace(w) && w.goneAgent?.agentId !== w.mainAgentId && w.runtimeReason !== MAIN_UNAVAILABLE;
const handsTo = (w: Workspace, agentId: string) => w.obligations.some(o => handedOff(w, o) && o.workingAgentId === agentId);

/**
 * Each workspace's coordinators (pr-events-go-to-the-pr-owner): the live main agents of other active workspaces that
 * own one of its open handed-off tasks (`workingAgentId`), where the hand-off runs one way (two workspaces that hand
 * tasks to each other have no coordinator between them).
 */
export function coordinatorsOf(workspaces: readonly Workspace[]): Map<string, Workspace[]> {
  const out = new Map<string, Workspace[]>();
  // One pass over the tasks, no allocation when nothing is handed off (the common case: every engine pass runs this).
  let mains: Map<string, Workspace> | null = null;
  for (const w of workspaces) {
    if (!activeWorkspace(w)) continue;
    for (const o of w.obligations) {
      if (!handedOff(w, o)) continue;
      mains ??= new Map(workspaces.filter(mainLive).map(c => [c.mainAgentId, c]));
      const c = mains.get(o.workingAgentId);
      if (!c || c.id === w.id || handsTo(c, w.mainAgentId)) continue;
      const found = out.get(w.id) ?? [];
      if (!found.includes(c)) { found.push(c); out.set(w.id, found); }
    }
  }
  return out;
}

const samePr = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const openPr = (p: Workspace["prs"][number]) => p.snapshot?.state !== "MERGED" && p.snapshot?.state !== "CLOSED" && p.recordedState !== "MERGED" && p.recordedState !== "CLOSED";

/**
 * pr-events-go-to-the-pr-owner: a workspace's open PRs that exactly one of its coordinators also registered, by PR key.
 * That coordinator's own workspace already repairs them, so this one sends none and wait_for_checks answers its owner.
 * A PR two coordinators registered is ambiguous and stays (prOwner's rule: never route by recency).
 */
export function prRoutes(workspaces: readonly Workspace[]): Map<string, Record<string, PrRoute>> {
  const out = new Map<string, Record<string, PrRoute>>();
  for (const [id, coordinators] of coordinatorsOf(workspaces)) {
    const w = workspaces.find(x => x.id === id)!;
    const routes: Record<string, PrRoute> = {};
    for (const p of w.prs) {
      if (!openPr(p)) continue;
      const owners = coordinators.filter(c => c.prs.some(q => samePr(q.key, p.key)));
      if (owners.length === 1) routes[p.key] = { agentId: owners[0].mainAgentId, workspaceId: owners[0].id, title: owners[0].mainAgentTitle ?? owners[0].title ?? null };
    }
    if (Object.keys(routes).length) out.set(id, routes);
  }
  return out;
}

/** `prs`: each green or failing PR's state by PR key (running ones aren't news). The Stop hook says the line when one differs
 * from what the agent last heard, by the roll-up or by its own watch (`hook-state/rollup-<agent>.json` `prs`). */
export type RollupState = "green" | "failing";
/** `done` (876.2): the tasks the main agent's coordinators finished lately, `<id8>@<finishedAt>` to finishedAt (`coordinatorsDone`); the hook counts the keys it hasn't said (receipt `done`). `line` is "" when no PR is green or failing. */
export type Rollup = { line: string; prs: Record<string, RollupState>; done?: Record<string, string> };
/**
 * The main agent's one roll-up line (pr-events-go-to-the-pr-owner): its coordinators' open PRs, green, failing (with
 * whom) and running, said at its turn end when the green or failing set changed. Null when none is green or failing.
 */
export function rollupOf(coordinators: readonly Workspace[]): Rollup | null {
  const seen = new Set<string>();
  const green: string[] = [], failing: { ref: string; who: string }[] = [];
  const prs: Record<string, RollupState> = {};
  let running = 0;
  for (const c of coordinators) for (const p of c.prs) {
    const s = p.snapshot;
    if (!openPr(p) || !s?.complete || seen.has(p.key.toLowerCase())) continue;
    seen.add(p.key.toLowerCase());
    const ref = fullRefOf(p.repo, p.number);
    if (s.conflict || s.failedChecks.length) { failing.push({ ref, who: c.mainAgentTitle ?? c.title }); prs[p.key] = "failing"; }
    else if (s.checksPending) running++;
    else { green.push(ref); prs[p.key] = "green"; }
  }
  if (!green.length && !failing.length) return null;
  const who = [...new Set(failing.map(f => f.who))].join(", ");
  return { line: rollupLine(green, failing.length, who, running), prs };
}

/** How far back the roll-up's finished tasks reach, and how many it keeps (876.2). */
export const DONE_ROLLUP = { hours: 72, max: 30 } as const;
/**
 * 876.2: the workspace's tasks an agent other than its main agent owned and finished (status done, not waived or moved)
 * in the last DONE_ROLLUP.hours, newest first: a coordinator's own done and Follow-up's landed-work close alike. A
 * dry-run close changes no task, so it never shows here. A task done again after a reopen has a new key. `since`: when
 * the count first ran (`rollup-done-since.json`); nothing finished before it counts, so turning it on says no backlog.
 */
export function coordinatorsDone(w: Pick<Workspace, "mainAgentId" | "obligations">, now: number, since: string | null = null): Record<string, string> {
  const from = since ? Date.parse(since) : NaN;
  const found: [string, string][] = [];
  for (const o of w.obligations) {
    if (o.status !== "done" || o.movedTo || !o.finishedAt || !o.workingAgentId || o.workingAgentId === w.mainAgentId) continue;
    const at = Date.parse(o.finishedAt);
    if (!(now - at <= DONE_ROLLUP.hours * 3_600_000) || at < from) continue;
    found.push([`${o.id.slice(0, 8)}@${o.finishedAt}`, o.finishedAt]);
  }
  return Object.fromEntries(found.sort((a, b) => b[1].localeCompare(a[1])).slice(0, DONE_ROLLUP.max));
}

/** What a watch verdict tells the roll-up: passed is green, a failure or a conflict failing; anything else nothing. */
export const toldState = (kind: string): RollupState | null => kind === "passed" ? "green" : kind === "failed" || kind === "conflict" ? "failing" : null;
/** A routed PR's watch message to an agent other than its owner names who has it (pr-events-go-to-the-pr-owner). */
export function routedVerdictText(text: string, kind: string, route: PrRoute | undefined, agentId: string): string {
  if (!route || route.agentId === agentId) return text;
  return `${text} ${routedVerdictLine(route.title ?? "its coordinator", toldState(kind) === "failing")}`;
}

/**
 * Lanes and hot files (docs/coordination.md section 2; coordination-lanes-follow-files). A task's files are the paths or
 * globs it declares (update_obligation `touches`) plus the files its open afterPrs change (GitHub's full read). Open
 * tasks whose files overlap are one lane; a task with no files is a lane of its own (nothing says it overlaps), so
 * lanes never outnumber open tasks. A hot file is a path in COORDINATION.hotFile or more pieces of work: open PRs that
 * change it, and open tasks that declare it and don't already count through one of those PRs.
 */
export type Lane = { tasks: string[]; owners: string[]; shared: string[] };
export type HotFile = { path: string; prs: number; tasks: number };
export type Lanes = { band: Band; lanes: Lane[]; hot: HotFile[] };

/** A declared path as compared: no leading "./" or "/", and a trailing "/" means everything under it. */
export function normPath(p: string): string {
  const s = p.trim().replace(/^(\.\/)+/, "").replace(/^\/+/, "");
  return s.endsWith("/") ? `${s}**` : s;
}
const WILD = /[*?]/;
const globCache = new Map<string, RegExp>();
/** `**` any path, `*` within one segment, `?` one character. Compiled once per pattern, bounded. */
function globRe(glob: string): RegExp {
  let re = globCache.get(glob);
  if (re) return re;
  const body = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\/|\*\*|\*|\?/g, m => m === "?" ? "[^/]" : m === "*" ? "[^/]*" : m === "**" ? ".*" : "(?:.*/)?");
  re = new RegExp(`^${body}$`);
  if (globCache.size > 500) globCache.clear();
  globCache.set(glob, re);
  return re;
}
/** Whether two declared paths can name the same file: equal, one matches the other, or a `**` covers the other's start. */
export function overlaps(a: string, b: string): boolean {
  if (a === b) return true;
  const wa = WILD.test(a), wb = WILD.test(b);
  if (!wa && !wb) return false;
  if (wa && globRe(a).test(b)) return true;
  if (wb && globRe(b).test(a)) return true;
  if (wa && wb) {
    const pa = a.slice(0, a.search(WILD)), pb = b.slice(0, b.search(WILD));
    return (a.slice(pa.length).startsWith("**") && pb.startsWith(pa)) || (b.slice(pb.length).startsWith("**") && pa.startsWith(pb));
  }
  return false;
}

const openPrState = (p: Workspace["prs"][number]) => !!p.snapshot && p.snapshot.state === "OPEN" && p.recordedState !== "MERGED" && p.recordedState !== "CLOSED";

/**
 * A workspace's lanes, band and hot files. Pure and on demand (workspace_status, update_obligation's write, the tasks
 * fold): nothing is kept between calls, and a workspace with no open task and no PR files allocates nothing past the
 * empty result.
 */
export function lanesOf(w: Pick<Workspace, "obligations" | "prs" | "mainAgentId">): Lanes {
  const open = openTasks(w);
  const prFiles = new Map<string, readonly string[]>();
  for (const p of w.prs) if (openPrState(p) && p.snapshot?.files?.length) prFiles.set(p.key, p.snapshot.files);
  if (!open.length && !prFiles.size) return { band: "solo", lanes: [], hot: [] };
  // Each task's own patterns, and the PRs it counts through.
  const declared = open.map(o => (o.touches ?? []).map(normPath).filter(Boolean));
  const through = open.map(o => o.afterPrs.filter(k => prFiles.has(k)));
  const filesOf = (i: number) => [...declared[i], ...through[i].flatMap(k => prFiles.get(k)!)];
  // Union-find over open tasks: a shared concrete path joins directly; a glob joins whatever it overlaps.
  const parent = open.map((_, i) => i);
  const find = (i: number): number => parent[i] === i ? i : (parent[i] = find(parent[i]));
  const why = new Map<number, Set<string>>();
  const join = (i: number, j: number, path: string) => {
    const a = find(i), b = find(j);
    const s = why.get(a) ?? why.get(b) ?? new Set<string>();
    if (a !== b) { parent[b] = a; for (const x of why.get(b) ?? []) s.add(x); why.delete(b); }
    s.add(path); why.set(a, s);
  };
  const byPath = new Map<string, number>();
  const globs: Array<[string, number]> = [];
  for (let i = 0; i < open.length; i++) for (const f of filesOf(i)) {
    if (WILD.test(f)) { globs.push([f, i]); continue; }
    const at = byPath.get(f);
    if (at === undefined) byPath.set(f, i); else if (at !== i) join(at, i, f);
  }
  for (const [g, i] of globs) {
    for (const [f, j] of byPath) if (j !== i && overlaps(g, f)) join(i, j, f);
    for (const [h, j] of globs) if (j !== i && overlaps(g, h)) join(i, j, g);
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < open.length; i++) { const r = find(i); const g = groups.get(r); if (g) g.push(i); else groups.set(r, [i]); }
  const lanes: Lane[] = [...groups.entries()].map(([r, ids]) => ({
    tasks: ids.map(i => open[i].id),
    owners: [...new Set(ids.map(i => open[i].workingAgentId ?? w.mainAgentId))],
    shared: ids.length > 1 ? [...(why.get(r) ?? [])].slice(0, 3) : [],
  }));
  // Hot files: concrete paths only (a PR's, or a task's literal one), counted by piece of work.
  const counts = new Map<string, { prs: Set<string>; tasks: number }>();
  for (const [key, files] of prFiles) for (const f of files) {
    const c = counts.get(f); if (c) c.prs.add(key); else counts.set(f, { prs: new Set([key]), tasks: 0 });
  }
  for (let i = 0; i < open.length; i++) for (const d of declared[i]) if (!WILD.test(d) && !counts.has(d)) counts.set(d, { prs: new Set(), tasks: 0 });
  const hot: HotFile[] = [];
  for (const [path, c] of counts) {
    let tasks = 0;
    for (let i = 0; i < open.length; i++) {
      if (through[i].some(k => c.prs.has(k))) continue;
      if (declared[i].some(d => d === path || (WILD.test(d) && overlaps(d, path)))) tasks++;
    }
    if (c.prs.size + tasks >= COORDINATION.hotFile) hot.push({ path, prs: c.prs.size, tasks });
  }
  hot.sort((a, b) => (b.prs + b.tasks) - (a.prs + a.tasks) || a.path.localeCompare(b.path));
  return { band: bandOf(lanes.length), lanes, hot };
}
/** Lanes counted for the band note: each open task's lane, so lanes never outnumber open tasks. */
export const laneCount = (w: Pick<Workspace, "obligations" | "prs" | "mainAgentId">): number => lanesOf(w).lanes.length;

/** Where a hot file is, in plain words: "4 open PRs", "2 tasks", "4 open PRs and 2 tasks". */
export function hotWhere(h: Pick<HotFile, "prs" | "tasks">): string {
  const prs = h.prs ? `${h.prs} open PR${h.prs === 1 ? "" : "s"}` : "", tasks = h.tasks ? `${h.tasks} task${h.tasks === 1 ? "" : "s"}` : "";
  return prs && tasks ? `${prs} and ${tasks}` : prs || tasks;
}
/** The tasks fold's line (facts, shown with Coordination tips off): "AGENTS.md is in 4 open PRs · docs/x.md is in 3 tasks". Null when none. */
export function hotFilesLine(hot: readonly HotFile[]): string | null {
  return hot.length ? hot.map(h => `${h.path} is in ${hotWhere(h)}`).join(" · ") : null;
}
/**
 * The hot file for a write's note (advice, Coordination tips on): the first one this write made hot, else, when the
 * band note speaks, the hottest. Said once: a file that was already hot says nothing on its own.
 */
export function hotNote(before: readonly HotFile[], after: readonly HotFile[], banded: boolean): HotFile | null {
  const was = new Set(before.map(h => h.path));
  return after.find(h => !was.has(h.path)) ?? (banded ? after[0] ?? null : null);
}
