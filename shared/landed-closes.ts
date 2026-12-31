import { z } from "zod";
import type { ListObligation, ListWorkspace } from "./list";
import type { Obligation, Pr, Workspace } from "./model";
import { lazySchema } from "./lazy-schema";
import { movable, taskAgentIds, taskBacking, type MoverAgent } from "./task-movers";
import { deployState } from "./follow-up";
import { fullRefOf, repoSchema } from "./forge";
import { shortTitle } from "./coordination";

/**
 * Landed work closes itself (docs/workspaces.md "Landed work closes itself"; invariants landed-work-closes-itself and
 * 985.2 to 985.6).
 *
 * The 38-day replay (12-16): a task whose PRs all landed stayed open a median 23 h, p90 11 days, because closing it was
 * one more call nobody made. Now Follow-up closes it, once all of these hold:
 *  - every `afterPrs` entry landed: merged, or, in a repository with a release source, published in a release
 *    (an npm dist-tag, a GitHub release, the Cloud Run deploy check). A PR closed unmerged never lands;
 *  - the settle time (`settle_hours`, 6 h) passed since it landed and since the last agent write on the task;
 *  - nothing else moves it (the builder-liveness guard): no agent at work at any depth below its owner or linked agents,
 *    no Session Guard hold, no open question, no check-back, no outside wait (taskBacking), and no live check watch
 *    by those agents or on its PRs;
 *  - it is an agent's working or waiting task with no developer-timed trigger and no Slack reply to record.
 *
 * A close is never "stop": its notice says the PRs landed and that a new PR or an open question reopens the task, and
 * the owner and linked agents hear it once, in their next workspace_status or turn end, without a message that wakes
 * them. A new PR or an open question on a task Follow-up closed reopens it by itself; reopen_task reopens any.
 *
 * Ships in dry run: nothing closes; every close it would make goes to `landed-closes.jsonl` with what the shadow needs
 * to measure harm (the owner, the linked agents, the PRs, when they landed, when it would close), and each task it
 * would have closed is watched for 7 days for the owner or a linked agent still working on it (an `after` line: a new
 * PR, an open question, an agent write to the task, an agent at work on it, or the agent closing it itself).
 *
 * Pure: the worker (server/landed-closes.ts) reads the releases, keeps the book and writes the closes.
 */

export const RELEASE_KINDS = ["npm", "github-release", "cloud-run"] as const;
export type ReleaseKind = typeof RELEASE_KINDS[number];
/** A repository's release, as data: where a merged PR of `repo` is published. */
export const releaseSourceSchema = lazySchema(() => z.strictObject({
  repo: repoSchema,
  kind: z.enum(RELEASE_KINDS),
  /** npm: the package name. */
  package: z.string().trim().min(1).max(214).optional(),
  /** npm: the dist-tag (default latest). */
  tag: z.string().trim().min(1).max(64).optional(),
  /** github-release: a prerelease counts too (default: only full releases). */
  prerelease: z.boolean().optional(),
}).refine(s => s.kind !== "npm" || !!s.package, { message: "An npm release source names its package." }));
export type ReleaseSource = z.infer<typeof releaseSourceSchema>;

export type LandedSettings = { dryRun: boolean; settleHours: number; releaseSources: ReleaseSource[] };
/** Dry run ships on: the 24 h shadow logs every close before any task closes. */
export const LANDED_DEFAULTS: Readonly<LandedSettings> = /* @__PURE__ */ Object.freeze({ dryRun: true, settleHours: 6, releaseSources: [] });
/** agents.json `landed_closes` (set_agent_setting `landed_closes`): only what differs from the defaults is kept. */
export const landedSettingsSchema = lazySchema(() => z.strictObject({
  dry_run: z.boolean().optional(),
  settle_hours: z.number().min(0).max(168).optional(),
  release_sources: z.array(releaseSourceSchema).max(50).optional(),
}));
export type LandedSettingsFile = z.infer<typeof landedSettingsSchema>;
export function landedSettings(file: LandedSettingsFile | undefined | null): LandedSettings {
  const d = LANDED_DEFAULTS;
  return { dryRun: file?.dry_run ?? d.dryRun, settleHours: file?.settle_hours ?? d.settleHours, releaseSources: file?.release_sources ?? [] };
}
/** A change merged onto the saved one; a field set to its default leaves the file. */
export function mergeLandedSettings(saved: LandedSettingsFile | undefined, change: LandedSettingsFile): LandedSettingsFile | undefined {
  const next: Record<string, unknown> = { ...saved, ...change };
  if (next.dry_run === LANDED_DEFAULTS.dryRun) delete next.dry_run;
  if (next.settle_hours === LANDED_DEFAULTS.settleHours) delete next.settle_hours;
  if (Array.isArray(next.release_sources) && !next.release_sources.length) delete next.release_sources;
  for (const [k, v] of Object.entries(next)) if (v === undefined) delete next[k];
  return Object.keys(next).length ? next as LandedSettingsFile : undefined;
}

/** One release source's identity: the key its observed release is kept under. */
export const sourceKey = (s: ReleaseSource) => `${s.kind}:${s.repo.toLowerCase()}:${s.package ?? ""}:${s.kind === "npm" ? s.tag ?? "latest" : s.prerelease ? "pre" : ""}`;
/** The newest published release each source shows: its version and when it was published. Null: read, nothing published. */
export type Release = { version: string; publishedAt: string };
export type Releases = Readonly<Record<string, Release | null>>;

export type Landing =
  | { state: "landed"; at: string; how: string }
  /** Merged; its release (a source of the repository) hasn't shown it yet. */
  | { state: "release"; mergedAt: string; needs: ReleaseSource[] }
  | { state: "open" };

const time = (iso: string | null | undefined) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : null; };
const latest = (isos: readonly string[]) => isos.reduce((a, b) => (Date.parse(a) >= Date.parse(b) ? a : b));

/**
 * Whether one PR landed: merged, and for each release source of its repository, published. A release counts for a PR
 * when it was published at or after the merge (the release is cut from the branch the PR merged into).
 */
export function prLanding(p: Pr | undefined, sources: readonly ReleaseSource[], releases: Releases, now: number): Landing {
  const s = p?.snapshot;
  if (!p || !s?.complete || s.state !== "MERGED") return { state: "open" };
  const mergedAt = time(s.mergedAt) ?? time(s.observedAt);
  if (mergedAt === null) return { state: "open" };
  const merged = new Date(mergedAt).toISOString();
  const mine = sources.filter(x => x.repo.toLowerCase() === p.repo.toLowerCase());
  if (!mine.length) return { state: "landed", at: merged, how: `${fullRefOf(p.repo, p.number)} merged` };
  const needs: ReleaseSource[] = [];
  const at: string[] = [];
  const how: string[] = [];
  for (const src of mine) {
    if (src.kind === "cloud-run") {
      if (deployState(p, now) === "deployed") { at.push(p.deploymentAnchor?.at ?? s.deployment?.observedAt ?? merged); how.push("deployed"); }
      else needs.push(src);
      continue;
    }
    const r = releases[sourceKey(src)];
    const published = time(r?.publishedAt);
    if (r && published !== null && published >= mergedAt) { at.push(r.publishedAt); how.push(src.kind === "npm" ? `released as ${r.version} (npm ${src.tag ?? "latest"})` : `released in ${r.version}`); }
    else needs.push(src);
  }
  if (needs.length) return { state: "release", mergedAt: merged, needs };
  return { state: "landed", at: latest([merged, ...at]), how: `${fullRefOf(p.repo, p.number)} merged, ${how.join(", ")}` };
}

/** The words the owner and linked agents hear once (985.2). Says the PRs landed and what reopens it; never stop/halt/pause. */
export function closeNotice(o: Pick<Obligation, "id" | "title">, hows: readonly string[]): string {
  return `Follow-up closed task ${o.id.slice(0, 8)} "${shortTitle(o.title)}" because its PRs landed (${hows.join("; ")}). A new PR or an open question on it reopens it by itself; reopen_task reopens it now.`;
}
/** The evidence a close records on the task. */
export const closeEvidence = (hows: readonly string[]) => `Closed by Follow-up: its PRs landed (${hows.join("; ")}).`;

const afterKinds = ["pr", "question", "update", "turn", "agent-closed", "reopened"] as const;
export type AfterKind = typeof afterKinds[number];
/** One task Follow-up closed or, in dry run, would have closed: what it saw then, and what came after (the shadow). */
const closedRecordSchema = lazySchema(() => z.object({
  at: z.string(), landedAt: z.string(), wouldCloseAt: z.string(), dryRun: z.boolean(),
  revision: z.number().int().nonnegative(), prs: z.array(z.string()),
  owner: z.string().nullable(), linked: z.array(z.string()),
  /** The after events already logged, each once. */
  seen: z.array(z.enum(afterKinds)),
}));
export type ClosedRecord = z.infer<typeof closedRecordSchema>;
export const landedBookSchema = lazySchema(() => z.object({
  version: z.literal(1),
  /** By `<workspaceId>:<taskId>`: closed (or would-be closed) tasks, watched WATCH_DAYS for harm. */
  tasks: z.record(z.string(), closedRecordSchema),
  /** By the same key: the last reason a due close waited (each logged once). */
  held: z.record(z.string(), z.string()),
}));
export type LandedBook = z.infer<typeof landedBookSchema>;
export const emptyLandedBook = (): LandedBook => ({ version: 1, tasks: {}, held: {} });
/** How long a closed task is watched for the owner or a linked agent still working on it. */
export const WATCH_DAYS = 7;
export const landedKey = (workspaceId: string, taskId: string) => `${workspaceId}:${taskId}`;

type AgentRef = { id: string; title: string | null; state: string | null };
export type CloseLine = {
  at: string; event: "close" | "would-close"; dryRun: boolean; workspaceId: string; taskId: string; title: string;
  status: string; owner: AgentRef | null; linked: AgentRef[];
  prs: { key: string; mergedAt: string | null; landedAt: string; how: string }[];
  landedAt: string; wouldCloseAt: string; settleHours: number; notice: string;
};
export type AfterLine = { at: string; event: "after"; dryRun: boolean; kind: AfterKind; workspaceId: string; taskId: string; owner: string | null; closedAt: string; hoursAfter: number; detail: string };
export type HoldLine = { at: string; event: "held"; dryRun: boolean; workspaceId: string; taskId: string; why: string };
export type Close = { workspaceId: string; taskId: string; revision: number; landedAt: string; evidence: string; notice: string };
export type LandedWatch = { agentId: string; prKey: string; until: string };

/** A task a close may consider: an agent's working or waiting task with PRs, no developer-timed trigger, no Slack reply to record. */
export function closable(o: Obligation): boolean {
  if (!movable(o) || o.movedTo || !o.afterPrs.length || o.communication) return false;
  return !(o.trigger && o.trigger.event !== "at");
}

const agentRef = (id: string, agents: Readonly<Record<string, MoverAgent>>): AgentRef => ({ id, title: agents[id]?.title ?? null, state: agents[id]?.state ?? null });

/**
 * One pass over every tracked workspace: the closes due now (each also a log line), why a due one waits (each reason
 * once), and the shadow's after events for tasks closed (or would-be closed) in the last WATCH_DAYS. `sourcesToRead`
 * names the release sources a merged PR waits on, so the worker reads only those.
 */
export function planCloses(workspaces: readonly Workspace[], prior: LandedBook, settings: LandedSettings, releases: Releases, watches: readonly LandedWatch[], now: number) {
  const book: LandedBook = { version: 1, tasks: { ...prior.tasks }, held: {} };
  const closes: Close[] = [];
  const lines: (CloseLine | AfterLine | HoldLine)[] = [];
  const needs = new Map<string, ReleaseSource>();
  const iso = new Date(now).toISOString();
  const settleMs = settings.settleHours * 3_600_000;
  const live = watches.filter(x => Date.parse(x.until) > now);
  const seenKeys = new Set<string>();
  for (const w of workspaces) {
    if (!w.enable_tracking || w.archived) continue;
    const agents = (w.taskAgents ?? {}) as Readonly<Record<string, MoverAgent>>;
    for (const o of w.obligations) {
      const key = landedKey(w.id, o.id);
      seenKeys.add(key);
      const rec = book.tasks[key];
      if (rec) {
        const fresh = rec.prs.join(",") !== o.afterPrs.join(",") && closable(o);
        if (!fresh) { after(w, o, rec, agents, now, lines); if (now - Date.parse(rec.at) > WATCH_DAYS * 86_400_000) delete book.tasks[key]; continue; }
        // The task got new PRs since (an after line said so): it closes again only when those land.
        after(w, o, rec, agents, now, lines);
      }
      if (!closable(o)) continue;
      // A task that waits for the release (`untilReleased`) isn't over at the merge, with or without a source named here.
      if (o.untilReleased && o.afterPrs.some(k => w.prs.find(p => p.key === k)?.release?.state !== "out")) continue;
      const landings = o.afterPrs.map(k => ({ key: k, pr: w.prs.find(p => p.key === k) })).map(x => ({ ...x, l: prLanding(x.pr, settings.releaseSources, releases, now) }));
      for (const x of landings) if (x.l.state === "release") for (const s of x.l.needs) if (s.kind !== "cloud-run") needs.set(sourceKey(s), s);
      if (landings.some(x => x.l.state !== "landed")) continue;
      const landed = landings.map(x => x.l as Extract<Landing, { state: "landed" }>);
      const landedAt = latest(landed.map(l => l.at));
      // A task that waits for the release settles from the release, which can come long after the merge.
      const outAt = o.untilReleased ? landings.map(x => time(x.pr?.release?.at) ?? 0) : [];
      const from = Math.max(Date.parse(landedAt), time(o.updatedAt) ?? 0, ...outAt);
      const wouldCloseAt = new Date(from + settleMs).toISOString();
      if (now < from + settleMs) continue;
      const why = guard(o, w, agents, live, now);
      if (why) { book.held[key] = why; if (prior.held[key] !== why) lines.push({ at: iso, event: "held", dryRun: settings.dryRun, workspaceId: w.id, taskId: o.id, why }); continue; }
      const hows = landed.map(l => l.how);
      const notice = closeNotice(o, hows);
      const linked = (o.linked ?? []).map(l => l.agentId);
      lines.push({ at: iso, event: settings.dryRun ? "would-close" : "close", dryRun: settings.dryRun, workspaceId: w.id, taskId: o.id, title: o.title, status: o.status,
        owner: o.workingAgentId ? agentRef(o.workingAgentId, agents) : null, linked: linked.map(id => agentRef(id, agents)),
        prs: landings.map((x, i) => ({ key: x.key, mergedAt: x.pr?.snapshot?.mergedAt ?? null, landedAt: landed[i]!.at, how: landed[i]!.how })),
        landedAt, wouldCloseAt, settleHours: settings.settleHours, notice });
      book.tasks[key] = { at: iso, landedAt, wouldCloseAt, dryRun: settings.dryRun, revision: o.revision, prs: [...o.afterPrs], owner: o.workingAgentId ?? null, linked, seen: [] };
      if (!settings.dryRun) closes.push({ workspaceId: w.id, taskId: o.id, revision: o.revision, landedAt, evidence: closeEvidence(hows), notice });
    }
  }
  // A task gone from its workspace (pruned, the workspace untracked) leaves the book.
  for (const key of Object.keys(book.tasks)) if (!seenKeys.has(key) && now - Date.parse(book.tasks[key]!.at) > WATCH_DAYS * 86_400_000) delete book.tasks[key];
  return { book, closes, lines, sourcesToRead: [...needs.values()] };
}

/** Null when nothing else moves the task, else why the close waits (the builder-liveness guard). */
export function guard(o: Obligation, w: Workspace, agents: Readonly<Record<string, MoverAgent>>, watches: readonly LandedWatch[], now: number): string | null {
  // Without the agents' states (What moves a task off, or not read yet) nobody can say the builder stopped: no close.
  if (w.taskMovers === false || !w.taskAgents) return "agent states unknown";
  const b = taskBacking(o as unknown as ListObligation, w as unknown as Pick<ListWorkspace, "obligations" | "prs" | "questions" | "repo">, agents, now);
  if (!b.stopped) return `moving: ${[...new Set(b.movers.map(m => m.kind))].join(", ")}`;
  const prs = new Set(o.afterPrs.map(k => k.toLowerCase()));
  const ids = new Set(taskAgentIds(o as unknown as ListObligation, w as unknown as Pick<ListWorkspace, "obligations">, agents));
  if (watches.some(x => prs.has(x.prKey.toLowerCase()) || ids.has(x.agentId))) return "check watch";
  return null;
}

/** The shadow (and, live, the after-close watch): each kind of later work on a closed task is logged once. */
function after(w: Workspace, o: Obligation, rec: ClosedRecord, agents: Readonly<Record<string, MoverAgent>>, now: number, lines: (CloseLine | AfterLine | HoldLine)[]): void {
  const closedAt = Date.parse(rec.at);
  if (now - closedAt > WATCH_DAYS * 86_400_000) return;
  const say = (kind: AfterKind, detail: string) => {
    if (rec.seen.includes(kind)) return;
    rec.seen = [...rec.seen, kind];
    lines.push({ at: new Date(now).toISOString(), event: "after", dryRun: rec.dryRun, kind, workspaceId: w.id, taskId: o.id, owner: rec.owner, closedAt: rec.at, hoursAfter: Math.round((now - closedAt) / 36_000) / 100, detail });
  };
  const added = o.afterPrs.filter(k => !rec.prs.includes(k));
  if (added.length) say("pr", `new PR ${added.join(", ")}`);
  const asked = (w.questions ?? []).filter(q => q.taskId === o.id && Date.parse(q.askedAt) > closedAt);
  if (asked.length) say("question", `question ${asked.map(q => q.id).join(", ")}`);
  const wrote = (time(o.updatedAt) ?? 0) > closedAt;
  if (wrote && !o.closedBy) say("update", `task written as ${o.status}`);
  if (!rec.dryRun && !o.closedBy && movable(o)) say("reopened", `task is ${o.status} again`);
  if (rec.dryRun && (o.status === "done" || o.status === "waived")) say("agent-closed", `the task was marked ${o.status}`);
  if (movable(o) && agents && Object.keys(agents).length) {
    const ids = taskAgentIds(o as unknown as ListObligation, w as unknown as Pick<ListWorkspace, "obligations">, agents);
    const busy = ids.filter(id => agents[id]?.state === "working");
    if (busy.length) say("turn", `at work: ${busy.map(id => agents[id]?.title ?? id.slice(0, 8)).join(", ")}`);
  }
}

/** A notice line for the hook and workspace_status: `<task>@<closed at>` so each close is said once. */
export type ClosedNotice = { key: string; line: string };
/** How long a close's notice stays on offer for the owner's next turn end or status call. */
export const NOTICE_HOURS = 24;
/** Each agent's notices of tasks Follow-up closed (985.2): the owner and every linked agent. Pure. */
export function closedNotices(w: Pick<Workspace, "obligations">, now: number): Record<string, ClosedNotice[]> {
  const out: Record<string, ClosedNotice[]> = {};
  for (const o of w.obligations) {
    if (o.status !== "done" || !o.closedBy || now - Date.parse(o.closedBy.at) > NOTICE_HOURS * 3_600_000) continue;
    const entry = { key: `${o.id}@${o.closedBy.at}`, line: o.closedBy.notice };
    for (const id of new Set([o.workingAgentId, ...(o.linked ?? []).map(l => l.agentId)].filter((x): x is string => !!x))) (out[id] ??= []).push(entry);
  }
  return out;
}
/** workspace_status `closedByFollowUp`: the workspace's tasks Follow-up closed in the last NOTICE_HOURS. */
export function closedLines(w: Pick<Workspace, "obligations">, now: number): string[] {
  return w.obligations.filter(o => o.status === "done" && o.closedBy && now - Date.parse(o.closedBy.at) <= NOTICE_HOURS * 3_600_000).map(o => o.closedBy!.notice);
}

/** The words a close notice may never use: a close is not a stop (tests hold every notice to it). */
export const NOT_A_STOP = /\b(stop|stops|stopped|stopping|halt|halted|pause|paused|stand down|cease)\b/i;
