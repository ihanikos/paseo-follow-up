import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { laterOf } from "./github-usage";
import { JOB_IDS, jobRunSchema, type JobHold, type JobId, type JobRun } from "../shared/activity-page";

/**
 * Follow-up's background jobs, as they run (docs/usage.md#activity): when each last started, last finished well, last
 * failed and with what short words, when it runs next, and what holds it. In memory; the existing loops report to it at
 * the points where they already start, finish and catch errors, so it adds no timer, read or call of its own. Saved
 * with the same dirty flag and 60 s flush the GitHub counters use (server/github-usage.ts), so "failing since" survives
 * a restart. Never data: a failure is a few words, never a URL, a repository or a response.
 */
const FILE = "job-runs.json";
const SAVE_MS = 60_000;
const savedSchema = z.object({ v: z.literal(1), jobs: z.array(jobRunSchema) });
/** At most this many characters of failure words: enough to say what went wrong, never a dump. */
const FAILURE_CHARS = 120;

const blank = (id: JobId): JobRun => ({ id, lastStartedAt: null, lastOkAt: null, lastFailedAt: null, failure: null, nextAt: null, running: false, runs: 0, failures: 0, heldBy: null, hours: [] });
const HOUR_MS = 3_600_000, KEEP_HOURS = 8 * 24;
/** One run counted in its hour; hours older than 8 days drop. */
function countHour(j: JobRun, at: number, failed: boolean): void {
  const h = Math.floor(at / HOUR_MS) * HOUR_MS;
  const last = j.hours.at(-1);
  if (last && last.h === h) { last.runs++; if (failed) last.failures++; }
  else j.hours.push({ h, runs: 1, failures: failed ? 1 : 0 });
  while (j.hours.length && j.hours[0]!.h < h - KEEP_HOURS * HOUR_MS) j.hours.shift();
}

/** When a job's latest run ended, well or not; -1 before its first. */
const endedAt = (j: JobRun): number => laterOf(j.lastOkAt, j.lastFailedAt) ?? -1;

export class JobRuns {
  private jobs = new Map<JobId, JobRun>();
  private dirty = false;
  private timer: NodeJS.Timeout | null = null;
  constructor(private o: { dir?: string | null; now?: () => number } = {}) {}
  private now() { return (this.o.now ?? Date.now)(); }
  private get(id: JobId): JobRun { let j = this.jobs.get(id); if (!j) { j = blank(id); this.jobs.set(id, j); } return j; }
  start(id: JobId): void { const j = this.get(id); j.lastStartedAt = this.now(); j.running = true; j.heldBy = null; this.touch(); }
  ok(id: JobId, nextAt: number | null = null): void {
    const j = this.get(id); j.running = false; j.lastOkAt = this.now(); j.runs++; countHour(j, this.now(), false); j.failure = null; if (nextAt !== null) j.nextAt = nextAt; this.touch();
  }
  fail(id: JobId, failure: unknown, nextAt: number | null = null): void {
    const j = this.get(id); j.running = false; j.lastFailedAt = this.now(); j.runs++; j.failures++; countHour(j, this.now(), true);
    j.failure = failureWords(failure); if (nextAt !== null) j.nextAt = nextAt; this.touch();
  }
  /** The job is due but waits: on Paseo's memory, a GitHub limit, or its feature being off. Null lets it go again. */
  hold(id: JobId, by: JobHold | null, nextAt: number | null = null): void {
    const j = this.get(id); if (j.heldBy === by && (nextAt === null || j.nextAt === nextAt)) return;
    j.heldBy = by; if (nextAt !== null) j.nextAt = nextAt; this.touch();
  }
  next(id: JobId, at: number | null): void { const j = this.get(id); if (j.nextAt === at) return; j.nextAt = at; this.touch(); }
  /** Runs one job's pass and reports it: started, then finished well or failed (rethrown). */
  async track<T>(id: JobId, fn: () => Promise<T>, nextAt?: (result: T | null) => number | null): Promise<T> {
    this.start(id);
    try { const out = await fn(); this.ok(id, nextAt ? nextAt(out) : null); return out; }
    catch (error) { this.fail(id, error, nextAt ? nextAt(null) : null); throw error; }
  }
  list(): JobRun[] { return JOB_IDS.map(id => { const j = this.jobs.get(id) ?? blank(id); return { ...j, hours: j.hours.map(h => ({ ...h })) }; }); }
  private touch(): void {
    this.dirty = true;
    if (!this.o.dir || this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; void this.save(); }, SAVE_MS); this.timer.unref?.();
  }
  /** Keeps the register in `dir` (job-runs.json), read back once: it joins what ran since this worker started. A job that was running when the previous worker stopped isn't. */
  async attach(dir: string): Promise<void> { this.o.dir = dir; await this.load(); if (this.dirty) this.touch(); }
  async load(): Promise<void> {
    if (!this.o.dir) return;
    const raw = await readFile(join(this.o.dir, FILE), "utf8").catch(() => null);
    const parsed = raw ? savedSchema.safeParse((() => { try { return JSON.parse(raw); } catch { return null; } })()) : null;
    if (!parsed?.success) return;
    for (const j of parsed.data.jobs) {
      const now = this.jobs.get(j.id);
      if (!now) { this.jobs.set(j.id, { ...j, running: false }); continue; }
      const hours = new Map(j.hours.map(h => [h.h, h]));
      for (const h of now.hours) { const was = hours.get(h.h); hours.set(h.h, was ? { h: h.h, runs: was.runs + h.runs, failures: was.failures + h.failures } : h); }
      this.jobs.set(j.id, { ...now, lastStartedAt: laterOf(now.lastStartedAt, j.lastStartedAt), lastOkAt: laterOf(now.lastOkAt, j.lastOkAt), lastFailedAt: laterOf(now.lastFailedAt, j.lastFailedAt),
        failure: endedAt(now) >= endedAt(j) ? now.failure : j.failure, nextAt: now.nextAt ?? j.nextAt, runs: j.runs + now.runs, failures: j.failures + now.failures, hours: [...hours.values()].sort((a, b) => a.h - b.h) });
    }
  }
  async save(): Promise<void> {
    if (!this.o.dir || !this.dirty) return;
    this.dirty = false;
    const file = join(this.o.dir, FILE), tmp = `${file}.tmp`;
    try { await writeFile(tmp, JSON.stringify({ v: 1, jobs: [...this.jobs.values()] })); await rename(tmp, file); }
    catch { this.dirty = true; }
  }
  /** Worker stop: the last minute's runs are kept (stopWorker's files flush). */
  async flush(): Promise<void> { if (this.timer) { clearTimeout(this.timer); this.timer = null; } await this.save(); }
}

/** A failure as a few plain words: the error's first line, cut short. */
export function failureWords(failure: unknown): string {
  const raw = failure instanceof Error ? failure.message : typeof failure === "string" ? failure : "Failed";
  const line = raw.split("\n")[0]!.replace(/https?:\/\/\S+/g, "a link").trim() || "Failed";
  return line.length > FAILURE_CHARS ? `${line.slice(0, FAILURE_CHARS - 1)}…` : line;
}

let shared: JobRuns | null = null;
/** The worker's one register. */
export const jobRuns = (): JobRuns => shared ??= new JobRuns();
