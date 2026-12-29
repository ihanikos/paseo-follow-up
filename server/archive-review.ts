import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { JsonFileStore } from "./json-file-store";
import { lazySchema } from "../shared/lazy-schema";
import { guardedProvider } from "../shared/agent-settings";
import { GUARDED_PHRASE } from "../shared/provider-support";
import { MODEL_CEILING, type UsageTrigger } from "../shared/usage-record";
import { finished, type FinishGit } from "../shared/finish";
import type { Workspace } from "../shared/model";
import { REVIEW_MAX, VERDICTS, localStamp, pickRefusal, reviewDue, reviewWhen, rowOpen, type ArchiveReviewSetting, type ReviewRow, type ReviewView } from "../shared/archive-review";
import { changedSince, readVerdict, seenSchema, unread, withUnchecked, type Judged, type Seen } from "../shared/archive-verdicts";
import { heldLine } from "../shared/held";
import type { AiJobs, JobResult } from "./ai-jobs";
import type { Agent } from "./daemon";
import { isLive } from "../shared/agent-load";
import { chatBytes, gitFacts, seenNow, writeDigest, type Digest, type GitFacts, type IgnoredLimits, type Locate } from "./archive-review-digest";
import { archiveOne, UNFOLLOWED, type ArchiveResult } from "./finish-archive";
import { REVIEW_GUIDE, reviewPrompt } from "./archive-review-guide";

/**
 * The weekly archive review (shared/archive-review.ts, docs/workspaces.md "The weekly archive review"). Off unless the
 * developer chose a day and hour: no read, no job, no card, no tools.
 *
 * A run: the finished workspaces (never one only declared Done), one at a time. Each one's state is noted before its
 * chats are read, its digest goes to one AI job with no tools (`AiJobs`, `outside`), and the verdict is the job's reply:
 * data, checked, bounded, and Can't prove wherever anything is missing. The list still to read is on disk, so a run that
 * waits for budget, or a restart, carries on where it was.
 *
 * `review-archives-only-picks`: only `pick` records a pick, and only the card's own RPC calls `pick`. Everything that
 * archives here starts from a recorded pick. A run's end, an agent, a timeout, a restart, or closing the card archives nothing.
 */
const REPORTS = join("archive-review", "reports");
/** The jobs' name in the usage record (shared/usage-record.ts). */
export const REVIEW_JOB = "archive-review";
/** A weekly run's own share of the hour (invariant 203): one digest can be half the ceiling, and Summaries and AI priority need the rest. */
export const REVIEW_SHARE = { tokensPerHour: MODEL_CEILING.tokensPerHour / 2, callsPerHour: MODEL_CEILING.callsPerHour / 2 } as const;
/** A weekly run ends this long after it started, on the clock, with the verdicts it has; the rest go first in the next. */
export const REVIEW_END_MS = 12 * 3_600_000;
const JOB_MS = 5 * 60_000;
/** A digest is capped by its parts (archive-review-digest.ts); one past this has more agents than one read can hold. */
const PROMPT_CHARS = 320_000;
const REPORTS_KEPT = 8;
/** `.mcp.json` edits that couldn't go back because the file was edited since. Never pruned: they are the developer's. */
const KEPT = join("archive-review", "kept");
/** How long Review now waits for the whole answer before it says it is looking (`rpc-ack`). */
const ASK_MS = 300;
const CHARS_A_TOKEN = 4;
/** Any one part of the read before an archive; past it the workspace stays. */
export const REREAD_MS = 30_000;

const rowSchema = lazySchema(() => z.object({
  workspaceId: z.string(), title: z.string(), verdict: z.enum(VERDICTS), line: z.string(), evidence: z.array(z.string()), judged: z.boolean(), seen: seenSchema,
  /** The `.mcp.json` edit the verdict saw. */
  mcp: z.string().nullable(),
  /** The developer's click on the card, and nothing else (`pick`). */
  pick: z.object({ at: z.string(), /** A loose end's: the row asked once more. */ anyway: z.boolean().optional() }).nullable(),
  outcome: z.object({ kind: z.enum(["archived", "stayed"]), line: z.string().nullable(), at: z.string() }).nullable(),
  /** An agent asked for it; it waits for the developer's click like any other row. */
  suggested: z.object({ at: z.string(), by: z.string() }).nullable(),
  /** The file as it was, from just before `.mcp.json` is restored until the archive's answer: a crash between them puts it back. */
  mcpHeld: z.object({ path: z.string(), content: z.string() }).nullable(),
}));
type Row = z.infer<typeof rowSchema>;
/** Why a weekly run waits: its own share, the hour's ceiling, its own account near a limit, a busy host. */
const HOLDS = ["share", "ceiling", "usage", "host"] as const;
type Hold = (typeof HOLDS)[number];
const runSchema = lazySchema(() => z.object({
  /** now: the developer's click; agent: an agent's call. Neither is held or ends early. */
  id: z.string(), by: z.enum(["weekly", "now", "agent"]), state: z.enum(["running", "done", "failed"]), startedAt: z.string(), endedAt: z.string().nullable(), reason: z.string().nullable(),
  total: z.number().int(), later: z.number().int(), closed: z.boolean(),
  /** Still to read, in order. A workspace leaves it in the write that keeps its verdict. */
  todo: z.array(z.object({ workspaceId: z.string(), title: z.string() })),
  /** Jobs that gave a verdict, jobs that didn't, and the last one's error. */
  read: z.number().int(), failed: z.number().int(), error: z.string().nullable(),
  /** Why it waits now, and the last reason it did. */
  held: z.enum(HOLDS).nullable(), waited: z.enum(HOLDS).nullable(),
  /** Held by `usage`: what it waits for and until when, as every held job says it (server/account-room.ts). */
  account: z.object({ why: z.string(), until: z.string(), /** No reset is known: `until` is only when it asks again. */ retry: z.boolean().default(false) }).nullable().default(null),
}));
type Run = z.infer<typeof runSchema>;
type Held = { reason: Hold; account: Run["account"] };
const fileSchema = lazySchema(() => z.object({
  version: z.literal(1), armed: z.object({ day: z.string(), hour: z.number(), at: z.string() }).nullable(), lastWeek: z.string().nullable(),
  run: runSchema.nullable(), rows: z.array(rowSchema),
  /** Keep, and a loose end: not reviewed again until the workspace changes. */
  held: z.record(z.string(), z.object({ kind: z.enum(["keep", "loose"]), seen: seenSchema, at: z.string() })),
  /** Workspaces the last run didn't get to: the next one reads them first. */
  leftover: z.array(z.string()),
}));
type ReviewFile = z.infer<typeof fileSchema>;
const empty = (): ReviewFile => ({ version: 1, armed: null, lastWeek: null, run: null, rows: [], held: {}, leftover: [] });

const HELD_LINE: Record<Hold, string> = {
  share: "Waits for its part of the hourly AI budget, then carries on", ceiling: "Waits for room in the hourly AI budget, then carries on",
  usage: "Waits: the account background work uses is near its usage limit", host: "Waits: this computer is busy",
};
const NONE_READ: Record<Hold, string> = {
  share: "its part of the hourly AI budget was used", ceiling: "other work used the hourly AI budget", usage: "the account background work uses stayed near its usage limit", host: "this computer stayed busy",
};
const heldAs = ({ reason, why, until, retry }: { reason: "ceiling" | "usage"; why: string; until: string; retry?: boolean }): Held => ({ reason, account: reason === "usage" ? { why, until, retry: !!retry } : null });
/** Why a review can't run on this provider: chats are other people's words (`a-job-that-reads-outside-content-can-only-read`). */
export const reviewUnguarded = (label: string) => `${label} can't do the archive review. It reads other people's messages, so it runs only where Follow-up can take every tool away: pick ${GUARDED_PHRASE} for Dispatch in Settings \u2192 Agents`;
/** A failed job in the card's words. */
const jobError = (r: Extract<JobResult<unknown>, { ok: false }>) => r.reason === "timeout" ? "no answer in time" : r.reason === "invalid-json" || r.reason === "invalid-shape" ? "the answer wasn't a verdict"
  : r.reason === "too-large" ? "its chats, or the answer, are too long" : r.error.replace(/\s+/g, " ").replace(/\.$/, "").slice(0, r.reason === "model" ? 400 : 200);

export type ArchiveReviewDeps = {
  directory: string;
  setting: () => Promise<ArchiveReviewSetting | null>;
  timeZone: () => Promise<string>;
  /** Workspaces whose work is over (shared/finish.ts `finished`), with their names. */
  candidates: () => Promise<{ w: Workspace; title: string }[]>;
  workspace: (id: string) => Promise<Workspace | null>;
  /** Paseo's agents in a workspace; `fresh` asks Paseo now. Never loads one. */
  agents: (workspaceId: string, fresh: boolean) => Promise<Agent[]>;
  /** One agent by its exact id, asked of Paseo now, archived ones too. Null: Paseo has none. Throws when it can't say. */
  agent: (agentId: string) => Promise<Pick<Agent, "archivedAt"> | null>;
  cwds: (workspaceId: string) => readonly string[];
  /** Whether `cwds` has its folder, after proving it now when no pass of the worker's found one yet (server/proven-folder.ts). */
  knowsFolder: (workspaceId: string) => Promise<boolean>;
  /** Whether Paseo's archive leaves the workspace's folder in place; false when that isn't known. */
  folderStays: (workspaceId: string) => Promise<boolean>;
  readGit: (w: Workspace) => Promise<FinishGit>;
  restoreMcp: (workspaceId: string) => Promise<boolean>;
  /** Reads the workspace's PRs from their host now and returns it with them; throws when one didn't answer. */
  refreshPrs: (w: Workspace) => Promise<Workspace>;
  locate: Locate;
  /** Paseo's own archive request, never with force. */
  archive: (workspaceId: string) => Promise<ArchiveResult>;
  /** Settings -> Agents' provider for it, by its name there. Cheap: read before anything else is. */
  reviewer: () => Promise<{ provider: string; label: string }>;
  /** The model that provider reads with; "": the provider's own default. */
  model: (provider: string) => Promise<{ model: string; thinking: string | null }>;
  jobs: Pick<AiJobs, "run" | "hold" | "under">;
  /** False while the governor holds background work. */
  background?: () => boolean;
  onChange: () => void;
  log?: (line: string) => void;
  now?: () => number;
  rereadMs?: number;
  ignoredLimits?: IgnoredLimits;
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 200);
function within<T>(ms: number, what: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} took too long`)), ms); })]).finally(() => clearTimeout(timer));
}
/** Ends a stopped worker's archive; never shown, since its row is left to the next worker. */
const STOPPED = "Follow-up stopped";
/** A pick on a workspace whose folder nobody can prove: git wasn't asked, so its row never says that git failed (`review-rereads-before-archive`). */
const NOT_LOOKED = "Follow-up hasn't looked at this workspace yet, because this computer is busy. Try again later";
const NO_FOLDER = "Follow-up doesn't know this workspace's folder, so nothing was checked";
/** Work in a workspace, from Paseo's own list: a turn, a prompt that waits, or work it waits on (`waiting-is-working`). */
export const atWork = (agents: readonly Agent[]): boolean => agents.some(a => !a.archivedAt && (isLive(a) || a.pendingPermissions?.length > 0));

export class ArchiveReview {
  private store: JsonFileStore<ReviewFile>;
  private busy = new Set<string>();
  private queue: Promise<void> = Promise.resolve();
  private starting = false;
  private working: Promise<void> | null = null;
  private wasOn = false;
  /** About how many tokens a held workspace's digest came to: it is made again only once that much is free. */
  private sizes = new Map<string, number>();
  private stopped = false;
  constructor(private d: ArchiveReviewDeps) {
    this.store = new JsonFileStore({ path: join(d.directory, "archive-review.json"), schema: fileSchema, empty });
  }
  private now() { return this.d.now?.() ?? Date.now(); }
  private iso() { return new Date(this.now()).toISOString(); }
  stop() { this.stopped = true; }
  /** Settles once every picked row has its outcome (tests). */
  idle(): Promise<void> { return this.queue; }
  /** Settles once the run has nothing to do now: ended, or waiting for room (tests). */
  async worked(): Promise<void> { while (this.working) await this.working; }
  /** Settles once every queued write is on disk (tests remove its folder after). */
  flush(): Promise<void> { return this.store.mutate(() => undefined); }

  /** The setting was written: a new day or hour counts from now, so choosing one never runs a time already past. */
  async settingChanged(): Promise<void> {
    const s = await this.d.setting();
    const at = s ? localStamp(this.now(), await this.d.timeZone()) : "";
    await this.store.mutate(f => { f.armed = s ? { ...s, at } : null; });
    this.wasOn = !!s;
    if (!s) await this.turnedOff();
    this.d.onChange();
  }
  /** The settings' sync wrote Settings -> Agents: like `settingChanged`, but only when this setting is what moved. */
  async synced(): Promise<void> {
    const s = await this.d.setting(), { armed } = await this.store.read();
    if (s ? armed?.day !== s.day || armed.hour !== s.hour : armed || this.wasOn) await this.settingChanged();
  }
  private async turnedOff() {
    const { run } = await this.store.read();
    if (run?.state === "running") await this.end(run.id, { fail: true, why: "The weekly review was turned off" });
  }

  /** Once a minute. Off reads nothing past the setting. */
  async tick(): Promise<void> {
    if (this.stopped || this.starting) return;
    const s = await this.d.setting();
    if (!s) { if (this.wasOn) await this.settingChanged(); return; }
    this.wasOn = true;
    const f = await this.store.read();
    if (f.run?.state === "running") { void this.work(); return; }
    // A change that came another way (another host's settings): counts from when it is first seen.
    if (!f.armed || f.armed.day !== s.day || f.armed.hour !== s.hour) { await this.settingChanged(); return; }
    const week = reviewDue(s, { now: this.now(), timeZone: await this.d.timeZone(), armedAt: f.armed.at, lastWeek: f.lastWeek });
    if (week && (this.d.background?.() ?? true)) await this.start("weekly", week);
  }

  /** After a worker start: an edit held across a crash goes back. A run carries on with the next tick. Archives nothing. */
  async recover(): Promise<void> {
    if (!await this.d.setting() && !(await this.store.read()).rows.some(r => r.mcpHeld)) return;
    for (const r of (await this.store.read()).rows) if (r.mcpHeld) {
      const w = await this.d.workspace(r.workspaceId);
      if (!w || w.archived) { await this.patch(r.workspaceId, x => { x.mcpHeld = null; }); continue; }
      const kept = await this.putBack(r.workspaceId);
      if (kept) await this.patch(r.workspaceId, x => { x.outcome = { kind: "stayed", line: kept, at: this.iso() }; });
    }
  }

  /** Review now (`now`, or `agent`), or the weekly time. Returns what happened, in the words the caller shows. */
  async start(by: Run["by"], week: string | null = null): Promise<{ started: boolean; text: string }> {
    if (this.starting) return { started: false, text: "A review is already running." };
    this.starting = true;
    try { return await this.begin(by, week); } finally { this.starting = false; }
  }
  /**
   * `start` for a caller that waits for the reply (Review now on the card, an agent's call): finding the workspaces reads
   * Paseo, chats and git, so past `ms` it goes on behind the reply. A failure after it is on the card.
   */
  async ask(by: Exclude<Run["by"], "weekly">, ms = ASK_MS): Promise<{ started: boolean; text: string }> {
    let replied = false, timer: ReturnType<typeof setTimeout>;
    const going = this.start(by).catch(async e => {
      if (!replied) throw e;
      const at = this.iso(), reason = `The finished workspaces couldn't be read: ${errorText(e)}`;
      await this.store.mutate(f => { if (f.run?.state !== "running") f.run = { id: `r-${randomUUID().slice(0, 8)}`, by, state: "failed", startedAt: at, endedAt: at, reason, total: 0, later: f.leftover.length, closed: false, todo: [], read: 0, failed: 0, error: null, held: null, waited: null, account: null }; });
      this.d.onChange();
      return { started: false, text: `${reason}.` };
    });
    const soon = new Promise<{ started: boolean; text: string }>(done => { timer = setTimeout(() => { replied = true; done({ started: true, text: "Looking for finished workspaces. The result comes to Needs you." }); }, ms); });
    const out = await Promise.race([going, soon]).finally(() => clearTimeout(timer));
    going.catch(e => this.d.log?.(`[follow-up] archive review: ${errorText(e)}`));
    return out;
  }
  private async begin(by: Run["by"], week: string | null): Promise<{ started: boolean; text: string }> {
    const going = (await this.store.read()).run;
    if (going?.state === "running") {
      if (by === "weekly" || going.by !== "weekly") return { started: false, text: "A review is already running." };
      // The weekly run waits for budget; the one asked for doesn't. It keeps what it has read.
      await this.store.mutate(f => { if (f.run?.id === going.id && f.run.state === "running") { f.run.by = by; f.run.held = null; } });
      this.d.onChange();
      void (this.working ?? Promise.resolve()).then(() => this.work());
      return { started: true, text: "The weekly review carries on now, without waiting for budget. The result comes to Needs you." };
    }
    const id = `r-${randomUUID().slice(0, 8)}`;
    // Kept in the write that saves what came of it (`a-failed-start-keeps-the-week`): a read that throws before it leaves
    // the week open for the next minute, and the clock never starts a second one.
    const save = (change: (f: ReviewFile) => void) => this.store.mutate(f => { if (week) f.lastWeek = week; change(f); });
    await this.queue;
    // A file still held from an archive that didn't happen: its row may go with this review, so it is settled first.
    for (const r of (await this.store.read()).rows) if (r.mcpHeld && await this.putBack(r.workspaceId)) await this.keepMcp(r.workspaceId);
    const before = await this.store.read();
    const candidates = await this.d.candidates();
    const carried: Row[] = [], toRead: { w: Workspace; title: string }[] = [], held: ReviewFile["held"] = {};
    for (const c of candidates) {
      const row = before.rows.find(r => r.workspaceId === c.w.id && r.judged && r.verdict !== "loose_ends" && r.outcome?.kind !== "archived"), hold = before.held[c.w.id];
      if (row || hold) {
        const now = await this.look(c.w, false, { was: (hold ?? row)!.seen }).catch(() => null);
        if (hold && now && !changedSince(hold.seen, now.seen)) { held[c.w.id] = hold; continue; }
        if (row && now && !changedSince(row.seen, now.seen)) { carried.push({ ...structuredClone(row), title: c.title, pick: null, outcome: null }); continue; }
      }
      toRead.push(c);
    }
    // The last run's leftovers first, so none waits every week; within each, the shorter chats, so a run ends with more verdicts.
    const first = new Set(before.leftover), size = new Map<string, number>();
    for (const c of toRead) size.set(c.w.id, await chatBytes(c.w, await this.d.agents(c.w.id, false), this.d.locate).catch(() => 0));
    toRead.sort((a, b) => Number(first.has(b.w.id)) - Number(first.has(a.w.id)) || size.get(a.w.id)! - size.get(b.w.id)!);
    const todo = toRead.slice(0, REVIEW_MAX).map(c => ({ workspaceId: c.w.id, title: c.title })), leftover = toRead.slice(REVIEW_MAX).map(c => c.w.id);
    const run: Run = { id, by, state: "running", startedAt: this.iso(), endedAt: null, reason: null, total: todo.length, later: leftover.length, closed: false, todo, read: 0, failed: 0, error: null, held: null, waited: null, account: null };
    const blocked = todo.length ? await this.blocked() : null;
    if (blocked) {
      // No digest is made and no job starts. The rows of earlier reviews stay for the next one that can run.
      await save(f => { f.run = { ...run, state: "failed", endedAt: this.iso(), reason: blocked, later: 0, todo: [] }; });
      this.d.onChange();
      return { started: false, text: `${blocked}.` };
    }
    if (!todo.length) {
      await save(f => { f.held = held; f.rows = carried; f.leftover = []; f.run = carried.length ? { ...run, state: "done", endedAt: this.iso() } : null; });
      this.d.onChange();
      return { started: false, text: carried.length ? "Nothing changed since the last review; its open rows are back in Needs you." : "No finished workspace to review." };
    }
    await save(f => { f.held = held; f.rows = carried; f.leftover = leftover; f.run = run; });
    this.d.onChange();
    void this.work();
    return { started: true, text: `Reviewing ${todo.length} finished ${todo.length === 1 ? "workspace" : "workspaces"}. The result comes to Needs you.` };
  }
  /** Why no review can run on the provider Settings -> Agents names, or null. The setting shows it too. */
  async blocked(): Promise<string | null> { const r = await this.d.reviewer(); return guardedProvider(r.provider) ? null : reviewUnguarded(r.label); }

  /** A workspace as it is now: what the verdict saw, and what the read before an archive compares with it. */
  private async look(w: Workspace, fresh: boolean, o: { git?: FinishGit; /** What the verdict saw, when this is compared with it. */ was?: Seen } = {}): Promise<{ seen: Seen; agents: Agent[]; git: FinishGit; facts: GitFacts }> {
    const agents = await this.d.agents(w.id, fresh);
    // Paseo's list leaves archived agents out, so a main agent it lacks is asked about by id: archived is at rest. Not
    // there, or there and not archived, is unknown (`paseo-s-records-come-from-paseo`): nothing would say it is at work.
    if (w.mainAgentId && !agents.some(a => a.id === w.mainAgentId) && !(await this.d.agent(w.mainAgentId))?.archivedAt) throw new Error("Paseo doesn't list its main agent, so nothing says whether it is at work");
    const read = o.git ?? await this.d.readGit(w);
    const facts = await gitFacts(this.d.cwds(w.id), { limits: this.d.ignoredLimits, known: o.was?.unlisted });
    return { seen: await seenNow(w, agents, read, facts, this.d.locate), agents, git: read, facts };
  }

  /** Reads on, one workspace at a time, until the run ends or has to wait; the minute's tick calls it again. */
  private work(): Promise<void> {
    return this.working ??= this.readAll().catch(e => this.d.log?.(`[follow-up] archive review: ${errorText(e)}`)).finally(() => { this.working = null; });
  }
  private async readAll(): Promise<void> {
    while (!this.stopped) {
      const { run } = await this.store.read();
      if (run?.state !== "running") return;
      // Off can come from another host's settings: nothing past it is read, whoever wrote it.
      if (!await this.d.setting()) return this.turnedOff();
      const next = run.todo[0], weekly = run.by === "weekly";
      if (!next || weekly && this.now() - Date.parse(run.startedAt) >= REVIEW_END_MS) return this.end(run.id);
      if (weekly) {
        // Asked before the digest is made: a held run reads no chat.
        const hold = await this.hold(this.sizes.get(next.workspaceId));
        // Not on every tick: with no reset known, "until" moves on with the clock. A known one that moved a minute is said, and so is one that became known or unknown.
        const was = run.account, is = hold?.account, moved = was && is && (is.retry !== was.retry || !is.retry && Math.abs(Date.parse(is.until) - Date.parse(was.until)) >= 60_000);
        if (hold?.reason !== (run.held ?? undefined) || hold?.account?.why !== was?.why || moved || was && Date.parse(was.until) <= this.now()) await this.holds(run.id, hold);
        if (hold) return;
      }
      if (!await this.readOne(run, next)) return;
    }
  }
  /**
   * The hour's room for any background job, and the review's own half of it (`follow-up-model-use-is-bounded`): with
   * `need`, what the next job will take must fit in what is left of the half. One past the whole half runs alone.
   */
  private async hold(need = 0): Promise<Held | null> {
    if (!(this.d.background?.() ?? true)) return { reason: "host", account: null };
    const { provider } = await this.d.reviewer(), room = await this.d.jobs.hold({ provider, model: (await this.d.model(provider)).model });
    if (room) return heldAs(room);
    return await this.d.jobs.under(REVIEW_JOB, { ...REVIEW_SHARE, tokensPerHour: Math.max(1, REVIEW_SHARE.tokensPerHour - need + 1) }) ? null : { reason: "share", account: null };
  }
  private async holds(id: string, hold: Held | null): Promise<void> {
    await this.store.mutate(f => { if (f.run?.id === id && f.run.by === "weekly") { f.run.held = hold?.reason ?? null; f.run.waited = hold?.reason ?? f.run.waited; f.run.account = hold?.account ?? null; } });
    this.d.onChange();
  }

  /** One workspace, one job, one verdict. False: the run ended, waits, or the worker is stopping. */
  private async readOne(run: Run, item: Run["todo"][number]): Promise<boolean> {
    const id = item.workspaceId;
    /** Takes it off the list in the same write that keeps what came of it. */
    const settle = async (change: (f: ReviewFile & { run: Run }) => void) => {
      await this.store.mutate(f => { if (f.run?.id !== run.id || f.run.state !== "running" || !f.run.todo.some(x => x.workspaceId === id)) return; f.run.todo = f.run.todo.filter(x => x.workspaceId !== id); change(f as ReviewFile & { run: Run }); });
      this.d.onChange();
      return true;
    };
    const w = await this.d.workspace(id);
    if (!w || w.archived) return settle(() => {});
    // Settings can change during a run that waits for hours.
    const blocked = await this.blocked();
    if (blocked) { await this.end(run.id, { why: blocked }); return false; }
    let digest: Digest, seen: Seen, mcp: string | null;
    try {
      // Before a word of its chats is read (`review-rereads-before-archive`): a change during the review counts too.
      const at = await this.look(w, false);
      // Work started there again since the run was made: nothing to decide any more.
      if (atWork(at.agents) || !finished({ ...w, finishGit: at.git }).finished) return settle(() => {});
      seen = at.seen; mcp = at.facts.mcp?.diff ?? null;
      digest = await writeDigest({ w, title: item.title, agents: at.agents, git: at.git, facts: at.facts, locate: this.d.locate });
    } catch { return settle(f => { f.leftover.push(id); }); }
    if (!await this.d.setting()) { await this.turnedOff(); return false; }
    const prompt = reviewPrompt(id, digest.text);
    if (run.by === "weekly") {
      const need = Math.ceil((REVIEW_GUIDE.length + prompt.length) / CHARS_A_TOKEN), hold = await this.hold(need);
      if (hold) { this.sizes.set(id, need); await this.holds(run.id, hold); return false; }
    }
    this.sizes.delete(id);
    const { provider } = await this.d.reviewer(), { model, thinking } = await this.d.model(provider);
    const trigger: UsageTrigger = run.by === "weekly" ? "schedule" : run.by === "agent" ? "agent" : "developer";
    const out = await this.d.jobs.run<Record<string, unknown>>({
      name: REVIEW_JOB, system: REVIEW_GUIDE, prompt, schema: z.record(z.string(), z.unknown()), strict: true,
      outside: true, provider, model, thinking, trigger, workspaceId: id, timeoutMs: JOB_MS, maxPromptChars: PROMPT_CHARS,
    });
    if (this.stopped) return false;
    if (!out.ok) {
      if (out.reason === "stopped") return false;
      if (out.reason === "ceiling" || out.reason === "usage") { await this.holds(run.id, heldAs({ reason: out.reason, why: out.error, until: out.heldUntil!, retry: out.heldRetry })); return false; }
      // The provider can't be held to no tools after all: so it is for every other workspace.
      if (out.reason === "unguarded" && !out.passing) { await this.end(run.id, { why: out.error.replace(/\.$/, "") }); return false; }
    }
    const why = out.ok ? null : jobError(out), verdict = withUnchecked(out.ok ? readVerdict(out.value, { id, gap: digest.gap }) : unread(why!), seen.unlisted ?? []);
    return settle(f => {
      if (verdict.judged) f.run.read++; else { f.run.failed++; f.run.error = why ?? verdict.line; }
      f.rows.push({ workspaceId: id, title: item.title, ...verdict, seen, mcp, pick: null, outcome: null, suggested: null, mcpHeld: null });
    });
  }

  /**
   * Ends the run with the verdicts it has; what it didn't read waits for the next one, first in line. It failed only when
   * it has none to show: every job failed, or none ran (`why`, or what it waited for).
   */
  private async end(id: string, o: { why?: string; fail?: boolean } = {}): Promise<void> {
    const at = this.iso();
    const over = await this.store.mutate(f => {
      const run = f.run;
      if (run?.id !== id || run.state !== "running") return null;
      const unreached = run.todo.length;
      f.leftover = [...new Set([...run.todo.map(x => x.workspaceId), ...f.leftover])];
      run.later = f.leftover.length; run.todo = []; run.held = null; run.endedAt = at;
      run.reason = o.fail ? o.why! : run.read ? null : o.why ?? (run.failed ? `No workspace could be reviewed: ${run.error}`
        : unreached ? `No workspace was read in ${REVIEW_END_MS / 3_600_000} hours: ${run.waited ? NONE_READ[run.waited] : "Follow-up wasn't running"}` : run.later ? "No workspace could be read" : null);
      run.state = run.reason ? "failed" : "done";
      if (run.state === "done") for (const r of f.rows) if (r.verdict === "loose_ends") f.held[r.workspaceId] = { kind: "loose", seen: { ...r.seen }, at };
      return run.state;
    });
    if (over === "done") await this.report(id).catch(() => undefined);
    if (over) this.d.onChange();
  }
  /** The verdicts with their evidence and any `.mcp.json` edit, kept for the last few runs. */
  private async report(id: string): Promise<void> {
    const dir = join(this.d.directory, REPORTS), f = await this.store.read();
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(join(dir, `${f.run!.startedAt.replace(/[:.]/g, "-")}-${id}.json`), JSON.stringify({ review: id, endedAt: f.run!.endedAt, rows: f.rows.map(({ workspaceId, title, verdict, line, evidence, mcp }) => ({ workspaceId, title, verdict, line, evidence, mcp })) }, null, 2), { mode: 0o600 });
    // By name: the time each run started comes first.
    const all = (await readdir(dir)).filter(n => n.endsWith(".json")).sort();
    for (const n of all.slice(0, Math.max(0, all.length - REPORTS_KEPT))) await unlink(join(dir, n)).catch(() => undefined);
  }
  // ---------- the card ----------

  private rowState(r: Row): Pick<ReviewRow, "state" | "note"> {
    if (r.outcome) return { state: r.outcome.kind, note: r.outcome.line };
    if (r.pick) return this.busy.has(r.workspaceId) ? { state: "archiving", note: null } : { state: "stayed", note: "Follow-up restarted before archiving it" };
    return { state: "open", note: null };
  }
  /** What the card and `archive_review` show; null while Off, before the first run, and once closed. */
  async view(): Promise<ReviewView | null> {
    const s = await this.d.setting();
    if (!s) return null;
    const { run, rows } = await this.store.read();
    if (!run || run.closed) return null;
    const shown: ReviewRow[] = [];
    if (run.state === "done") for (const r of rows) {
      const w = await this.d.workspace(r.workspaceId);
      const state = this.rowState(r);
      // Archived or unfollowed some other way: nothing left to decide. One the developer picked still says why it stayed.
      if (state.state === "open" && !w?.enable_tracking || w?.archived && (state.state === "open" || state.state === "stayed")) continue;
      shown.push({ workspaceId: r.workspaceId, title: r.title, verdict: r.verdict, line: r.line, agentId: w?.mainAgentId ?? null, ...state, ...(r.suggested && state.state === "open" ? { suggested: true } : {}),
        // Only a loose end's question says it (a-loose-end-says-what-is-lost).
        ...(r.verdict === "loose_ends" && rowOpen(state) && await this.d.folderStays(r.workspaceId).catch(() => false) ? { folderStays: true } : {}) });
    }
    if (run.state === "done" && !shown.length) return null;
    return { id: run.id, state: run.state, when: reviewWhen(s), at: run.endedAt ?? run.startedAt, count: run.state === "done" ? shown.length : run.total, read: run.read + run.failed, later: run.later, reason: run.held === "usage" && run.account ? heldLine(run.account, this.now(), await this.d.timeZone()) : run.held ? HELD_LINE[run.held] : run.reason, rows: shown };
  }
  /** The evidence behind each row, for `archive_review`. */
  async evidence(): Promise<Record<string, string[]>> { return Object.fromEntries((await this.store.read()).rows.map(r => [r.workspaceId, [...r.evidence]])); }

  /**
   * The card's click. The only place a pick is recorded, reached only by follow.archive-review-pick, which no agent tool,
   * bridge or in-worker route can call (index.server.ts, `review-archives-only-picks`).
   */
  async pick(reviewId: string, ids: readonly string[], anyway = false): Promise<void> {
    const v = await this.view();
    if (!v || v.id !== reviewId || v.state !== "done") throw new Error("This review is over. Look at the card again.");
    const refused = pickRefusal(v.rows, ids, anyway);
    if (refused) throw new Error(refused);
    const at = this.iso();
    const open = new Set(v.rows.filter(r => r.state === "open" || r.state === "stayed").map(r => r.workspaceId));
    const picked = ids.filter(id => open.has(id));
    for (const id of picked) this.busy.add(id);
    await this.store.mutate(f => { for (const r of f.rows) if (picked.includes(r.workspaceId)) { r.pick = { at, ...(anyway ? { anyway } : {}) }; r.outcome = null; } });
    this.enqueue(picked);
  }
  /**
   * What an agent may do about archiving: try again a workspace the developer already picked on this card (Paseo refused
   * it, say). Any other id archives nothing; its row is marked suggested.
   */
  async retry(ids: readonly string[], by: string): Promise<{ again: string[]; suggested: string[]; refused: string[] }> {
    const v = await this.view();
    const out = { again: [] as string[], suggested: [] as string[], refused: [] as string[] };
    if (!v || v.state !== "done") return { ...out, refused: [...ids] };
    await this.store.mutate(f => {
      for (const id of new Set(ids)) {
        const r = f.rows.find(x => x.workspaceId === id), shown = v.rows.find(x => x.workspaceId === id);
        if (!r || !shown || shown.state === "archived" || shown.state === "archiving" || (r.verdict === "loose_ends" && !r.pick?.anyway)) out.refused.push(id);
        else if (r.pick) { r.outcome = null; this.busy.add(id); out.again.push(id); }
        else { r.suggested = { at: this.iso(), by }; out.suggested.push(id); }
      }
    });
    this.enqueue(out.again);
    return out;
  }
  private enqueue(ids: readonly string[]): void {
    this.d.onChange();
    for (const id of ids) this.queue = this.queue.then(() => this.archivePicked(id)).catch(e => this.d.log?.(`[follow-up] archive review: ${errorText(e)}`)).finally(() => { this.busy.delete(id); this.d.onChange(); });
  }

  /**
   * A stop at any step archives nothing and leaves the row to the next worker, which says a restart cut the pick short:
   * `gone` is asked again after each read, the last time with nothing awaited between it and Paseo's archive.
   */
  private async archivePicked(id: string): Promise<void> {
    const gone = () => this.stopped;
    if (gone()) return;
    const row = (await this.store.read()).rows.find(r => r.workspaceId === id);
    if (!row?.pick || row.outcome || (row.verdict === "loose_ends" && !row.pick.anyway)) return;
    const ms = this.d.rereadMs ?? REREAD_MS;
    const settle = async (kind: "archived" | "stayed", line: string | null) => gone() ? undefined : this.patch(id, r => { r.outcome = { kind, line, at: this.iso() }; });
    let w: Workspace | null;
    try {
      w = await this.d.workspace(id);
      if (w?.archived) return await settle("archived", "Already archived");
      if (!w?.enable_tracking) return await settle("stayed", UNFOLLOWED);
      w = await within(ms, "Reading its pull requests", this.d.refreshPrs(w));
    } catch (e) { return settle("stayed", `Couldn't check it again: ${errorText(e)}`); }
    if (gone()) return;
    // An edit an earlier try couldn't put back goes first, so it is compared, and never replaced by a later one.
    const kept = await this.putBack(id);
    if (kept) return settle("stayed", kept);
    try {
      if (!await within(ms, "Finding its folder", this.d.knowsFolder(id))) return await settle("stayed", this.d.background?.() === false ? NOT_LOOKED : NO_FOLDER);
    } catch (e) { return settle("stayed", `Couldn't check it again: ${errorText(e)}`); }
    if (gone()) return;
    const live = w;
    /** The workspace as the store has it now, with the PRs just read; null once it isn't followed. */
    const latest = async (): Promise<Workspace | null> => {
      const x = await this.d.workspace(id);
      return x?.enable_tracking ? { ...x, prs: x.prs.map(p => live.prs.find(l => l.key === p.key) ?? p).concat(live.prs.filter(l => !x.prs.some(p => p.key === l.key))) } : null;
    };
    let mcp: GitFacts["mcp"] = null;
    const out = await archiveOne(live, row.title, {
      readGit: x => within(ms, "Reading git", this.d.readGit(x)), restoreMcp: this.d.restoreMcp, archive: this.d.archive,
    }, {
      // `review-rereads-before-archive`: agents, git, PRs and tasks as they are now, against what the verdict saw.
      check: async git => {
        const now = await within(ms, "Reading its agents and git", this.look(live, true, { git, was: row.seen }));
        if (gone()) return STOPPED;
        if (atWork(now.agents)) return "An agent is at work";
        // Unfollowed while it was being read: the developer's own word on it, newer than the pick.
        const x = await latest();
        if (!x) return UNFOLLOWED;
        const f = finished({ ...x, finishGit: git });
        if (!f.finished) return f.stay.line;
        if (now.facts.failed) return "Couldn't read git status";
        mcp = now.facts.mcp;
        // Tasks and questions as the store has them after those reads, not from before them.
        return changedSince(row.seen, await seenNow(x, now.agents, git, now.facts, this.d.locate));
      },
      saveMcp: async () => { if (gone()) throw new Error(STOPPED); if (!mcp) throw new Error(".mcp.json couldn't be read, so it wasn't touched"); await this.patch(id, r => { r.mcpHeld = { path: mcp!.path, content: mcp!.content }; }); },
      putBackMcp: () => this.putBack(id),
      latest: async () => { const x = await latest(); if (gone()) throw new Error(STOPPED); return x; },
    });
    // Archived is a fact whoever asked for it; anything else is the next worker's to say.
    if (gone() && out.outcome !== "archived") return;
    await this.patch(id, r => { r.outcome = { kind: out.outcome === "archived" ? "archived" : "stayed", line: out.line, at: this.iso() }; if (out.outcome === "archived") r.mcpHeld = null; });
  }
  private patch(id: string, change: (r: Row) => void): Promise<void> { return this.store.mutate(f => { const r = f.rows.find(x => x.workspaceId === id); if (r) change(r); }); }
  /**
   * Puts a held `.mcp.json` back, only over the committed copy the archive left there: an edit made since is newer, so it
   * stays and the held one goes to a file of its own. Null when it is settled, else what the row says; never throws.
   */
  private async putBack(id: string): Promise<string | null> {
    const held = (await this.store.read()).rows.find(r => r.workspaceId === id)?.mcpHeld;
    if (!held) return null;
    try {
      const folder = dirname(held.path);
      if (await stat(folder).then(() => true, e => { if ((e as NodeJS.ErrnoException).code === "ENOENT") return false; throw e; }) && await readFile(held.path, "utf8").catch(() => null) !== held.content) {
        const now = await gitFacts([folder]);
        if (now.failed || !now.head) throw new Error("git status couldn't be read");
        if (now.mcp) return `.mcp.json was edited meanwhile, so that edit stays; the one before it is in Follow-up's data folder, ${await this.keepMcp(id)}`;
        await writeFile(held.path, held.content);
      }
      await this.patch(id, r => { r.mcpHeld = null; });
      return null;
    } catch (e) { return `.mcp.json couldn't be put back: ${errorText(e)}`; }
  }
  /** Moves a held `.mcp.json` to a file of its own, for the developer. Its name, from Follow-up's data folder. */
  private async keepMcp(id: string): Promise<string> {
    const held = (await this.store.read()).rows.find(r => r.workspaceId === id)?.mcpHeld, name = join(KEPT, `${this.iso().replace(/[:.]/g, "-")}-${id.replace(/[^\w-]/g, "_")}.mcp.json`);
    if (held) {
      await mkdir(join(this.d.directory, KEPT), { recursive: true, mode: 0o700 });
      await writeFile(join(this.d.directory, name), held.content, { mode: 0o600 });
      await this.patch(id, r => { r.mcpHeld = null; });
    }
    return name;
  }

  /** Keep: off the card, and not reviewed again until the workspace changes. */
  async keep(ids: readonly string[]): Promise<number> {
    const n = await this.store.mutate(f => {
      let n = 0;
      for (const id of new Set(ids)) {
        const at = f.rows.findIndex(r => r.workspaceId === id && r.outcome?.kind !== "archived" && !this.busy.has(id));
        if (at < 0) continue;
        f.held[id] = { kind: "keep", seen: { ...f.rows[at]!.seen }, at: this.iso() };
        f.rows.splice(at, 1); n++;
      }
      return n;
    });
    this.d.onChange();
    return n;
  }
  /** Hides the card, or shows it again. Its open rows come back with the next review. Nothing is archived. */
  async close(closed: boolean): Promise<void> { await this.store.mutate(f => { if (f.run && f.run.state !== "running") f.run.closed = closed; }); this.d.onChange(); }
}
