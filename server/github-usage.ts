import { AsyncLocalStorage } from "node:async_hooks";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { capCounters, lowestCounter, noteCounter } from "../shared/poll";
import { bucketKey, budgetSchema, commandRowSchema, githubUsageView, holds, holdSchema, KEEP_MS, minuteRowSchema, pathTimesSchema, tierOf, type CommandRow, type GithubBucket, type GithubBudget, type GithubHold, type GithubPath, type GithubPriority, type GithubUsageView, type HoldReason, type MinuteRow, type Outcome, type PathTimes } from "../shared/github-usage";

/**
 * Every GitHub request Follow-up makes, counted (invariant 439, `every-github-request-is-counted`): per minute, path,
 * bucket and account, kept 24 hours. The request context says what a request is for and who asked (`withGithub`,
 * AsyncLocalStorage, so a read deep in a call chain needs no new argument): the RPC wiring marks the developer's
 * clicks and agents' tools, the read paths name themselves, and anything unmarked is Follow-up's own background work.
 */
export type GithubContext = { priority?: GithubPriority; path?: GithubPath };
const context = new AsyncLocalStorage<GithubContext>();
/** Runs `fn` with these fields added to the request context; an outer priority is kept (a click stays a click). */
export function withGithub<T>(fields: GithubContext, fn: () => T): T {
  const outer = context.getStore() ?? {};
  return context.run({ path: fields.path ?? outer.path, priority: outer.priority ?? fields.priority }, fn);
}
/** The request context now: unmarked requests are Follow-up's own background reads, path "other". */
export function githubContext(): Required<GithubContext> {
  const c = context.getStore();
  return { priority: c?.priority ?? "background", path: c?.path ?? "other" };
}

/** Of the times two workers saw for the same thing, the later one: the previous worker goes on while the new one waits for its lock. */
export const laterOf = (a: number | null | undefined, b: number | null | undefined): number | null => a == null ? b ?? null : b == null ? a : Math.max(a, b);

const FILE = "github-usage.json";
const SAVE_MS = 60_000;
const savedSchema = z.object({ v: z.literal(1), rows: z.array(minuteRowSchema), budgets: z.array(budgetSchema), commands: z.array(commandRowSchema), holds: z.array(holdSchema).default([]), times: z.array(pathTimesSchema).default([]) });

export class GithubUsage {
  private rows = new Map<string, MinuteRow>();
  /** Each bucket's counters (invariant 955): GitHub can charge one bucket on several at once, each with its own reset. */
  private counters = new Map<string, GithubBudget[]>();
  private commands = new Map<string, CommandRow>();
  private holdsNow = new Map<string, GithubHold>();
  private times = new Map<string, PathTimes>();
  private dirty = false;
  private timer: NodeJS.Timeout | null = null;
  constructor(private o: { dir?: string | null; now?: () => number } = {}) {}
  private now() { return (this.o.now ?? Date.now)(); }
  /** One request's outcome. `units`: what the bucket was charged (a GraphQL query's cost, 1 for REST; 0 for a 304 or a held one). */
  record(r: { path: GithubPath; bucket: GithubBucket; account: string; outcome: Outcome; units?: number }): void {
    const m = Math.floor(this.now() / 60_000);
    const key = `${m}|${r.path}|${r.bucket}|${r.account}`;
    const row = this.rows.get(key) ?? { m, path: r.path, bucket: r.bucket, account: r.account, calls: 0, units: 0, failed: 0, notModified: 0, held: 0 };
    if (r.outcome === "held") row.held++;
    else { row.calls++; row.units += r.units ?? (r.outcome === "not-modified" ? 0 : 1); if (r.outcome === "failed") row.failed++; if (r.outcome === "not-modified") row.notModified++; }
    this.rows.set(key, row);
    if (r.outcome === "ok" || r.outcome === "not-modified" || r.outcome === "failed") {
      const tk = `${r.path}|${r.bucket}`;
      const t = this.times.get(tk) ?? { path: r.path, bucket: r.bucket, lastOkAt: null, lastFailedAt: null };
      if (r.outcome === "failed") t.lastFailedAt = this.now(); else t.lastOkAt = this.now();
      this.times.set(tk, t);
    }
    this.touch();
  }
  /** A bucket's requests wait until `until` (a hold that is still on keeps its `since`). */
  noteHold(account: string, bucket: GithubBucket, until: number, reason: HoldReason): void {
    const key = `${account}|${bucket}`, was = this.holdsNow.get(key);
    const since = was && was.until > this.now() ? was.since : this.now();
    this.holdsNow.set(key, { account, bucket, since, until, reason }); this.touch();
  }
  /** A bucket as a response's headers reported it. */
  noteBudget(account: string, resource: string, limit: number, remaining: number, resetAt: number): void {
    if (!(limit > 0) || !Number.isFinite(remaining)) return;
    const bucket = bucketKey(resource);
    const key = `${account}|${bucket}`;
    this.counters.set(key, noteCounter(this.counters.get(key), { account, bucket, limit, remaining, resetAt, at: this.now() }, this.now()));
    // The tier reads the lowest counter still running (invariant 955), never just the one this reply came from.
    const budget = lowestCounter(this.counters.get(key), this.now())!;
    // The tier's hold (reserve, critical) is a hold like GitHub's own: shown with when it began and until the reset.
    const tier = tierOf(budget, this.now()), was = this.holdsNow.get(key);
    if (tier === "reserve" || tier === "critical") { if (!was || was.until <= this.now() || was.reason === "reserve" || was.reason === "critical") this.noteHold(account, bucket, budget.resetAt, tier); }
    else if (was && (was.reason === "reserve" || was.reason === "critical")) this.holdsNow.delete(key);
    this.touch();
  }
  /** The bucket as Settings shows it and the tier reads it: its lowest counter still running (invariant 955). */
  budget(account: string, bucket: GithubBucket): GithubBudget | undefined { return lowestCounter(this.counters.get(`${account}|${bucket}`), this.now()); }
  private shownBudgets(): GithubBudget[] { return [...this.counters.values()].map(c => lowestCounter(c, this.now())).filter((b): b is GithubBudget => !!b); }
  /** Whether a request of this priority waits for the reset (invariant 439's order: clicks, then agents, then background). */
  held(account: string, bucket: GithubBucket, priority: GithubPriority): GithubBudget | null {
    const b = this.budget(account, bucket);
    return b && holds(tierOf(b, this.now()), priority) ? b : null;
  }
  /** Agents' gh commands, counted by the provider hook (counts only). */
  noteCommands(lines: readonly { m: number; command: string }[]): void {
    for (const l of lines) {
      const key = `${l.m}|${l.command}`;
      const row = this.commands.get(key) ?? { m: l.m, command: l.command, count: 0 };
      row.count++; this.commands.set(key, row);
    }
    if (lines.length) this.touch();
  }
  view(): GithubUsageView {
    this.prune();
    return githubUsageView([...this.rows.values()], this.shownBudgets(), [...this.commands.values()], this.now(), { holds: [...this.holdsNow.values()], times: [...this.times.values()] });
  }
  private prune(): void {
    const from = Math.floor((this.now() - KEEP_MS) / 60_000);
    for (const [k, r] of this.rows) if (r.m < from) this.rows.delete(k);
    for (const [k, c] of this.commands) if (c.m < from) this.commands.delete(k);
    for (const [k, list] of this.counters) {
      const kept = list.filter(b => b.resetAt >= this.now() - KEEP_MS);
      if (kept.length) this.counters.set(k, kept); else this.counters.delete(k);
    }
    for (const [k, h] of this.holdsNow) if (h.until <= this.now()) this.holdsNow.delete(k);
  }
  private touch(): void {
    this.dirty = true;
    if (!this.o.dir || this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; void this.save(); }, SAVE_MS); this.timer.unref?.();
  }
  /** Keeps the counts in `dir` (github-usage.json), read back once: they join what was counted since this worker started. */
  async attach(dir: string): Promise<void> { this.o.dir = dir; await this.load(); if (this.dirty) this.touch(); }
  async load(): Promise<void> {
    if (!this.o.dir) return;
    const raw = await readFile(join(this.o.dir, FILE), "utf8").catch(() => null);
    const parsed = raw ? savedSchema.safeParse((() => { try { return JSON.parse(raw); } catch { return null; } })()) : null;
    if (!parsed?.success) return;
    for (const r of parsed.data.rows) {
      const key = `${r.m}|${r.path}|${r.bucket}|${r.account}`, now = this.rows.get(key);
      this.rows.set(key, now ? { ...r, calls: r.calls + now.calls, units: r.units + now.units, failed: r.failed + now.failed, notModified: r.notModified + now.notModified, held: r.held + now.held } : r);
    }
    for (const b of parsed.data.budgets) {
      const key = `${b.account}|${b.bucket}`, now = this.counters.get(key) ?? [], same = now.find(c => c.resetAt === b.resetAt);
      if (!same || same.at <= b.at) this.counters.set(key, capCounters([...now.filter(c => c !== same), b]));
    }
    for (const c of parsed.data.commands) { const key = `${c.m}|${c.command}`; this.commands.set(key, { ...c, count: c.count + (this.commands.get(key)?.count ?? 0) }); }
    for (const h of parsed.data.holds) {
      const key = `${h.account}|${h.bucket}`, now = this.holdsNow.get(key);
      // One hold both workers saw began when the first of them saw it; two apart from each other stay apart, the later one kept.
      const last = now && now.until > h.until ? now : h, one = now && h.until > now.since && now.until > h.since;
      this.holdsNow.set(key, one ? { ...last, since: Math.min(now.since, h.since) } : last);
    }
    for (const t of parsed.data.times) { const key = `${t.path}|${t.bucket}`, now = this.times.get(key); this.times.set(key, { ...t, lastOkAt: laterOf(now?.lastOkAt, t.lastOkAt), lastFailedAt: laterOf(now?.lastFailedAt, t.lastFailedAt) }); }
    this.prune();
  }
  async save(): Promise<void> {
    if (!this.o.dir || !this.dirty) return;
    this.dirty = false; this.prune();
    const path = join(this.o.dir, FILE);
    const body = JSON.stringify({ v: 1, rows: [...this.rows.values()], budgets: [...this.counters.values()].flat(), commands: [...this.commands.values()], holds: [...this.holdsNow.values()], times: [...this.times.values()] });
    await writeFile(`${path}.tmp`, body, { mode: 0o600 }).then(() => rename(`${path}.tmp`, path)).catch(() => { this.dirty = true; });
  }
  async stop(): Promise<void> { if (this.timer) { clearTimeout(this.timer); this.timer = null; } await this.save(); }
  /** The worker's stop flushes it like every other file (server/teardown.ts). */
  flush(): Promise<void> { return this.stop(); }
}

/** The worker's one counter; tests build their own. */
let shared: GithubUsage | null = null;
export function githubUsage(): GithubUsage { return shared ??= new GithubUsage(); }

/** The provider hook's command counts (`hook-state/gh-commands.jsonl`, one `{"m":<minute>,"c":"gh pr view"}` a line). */
export const COMMANDS_FILE = "gh-commands.jsonl";
/** Moves the file aside and counts its lines, so lines appended meanwhile land in a fresh file and none counts twice. */
export async function ingestCommands(hookDir: string, usage: GithubUsage): Promise<number> {
  const path = join(hookDir, COMMANDS_FILE), taken = `${path}.${process.pid}.reading`;
  if (!await rename(path, taken).then(() => true, () => false)) return 0;
  const text = await readFile(taken, "utf8").catch(() => "");
  const { rm } = await import("node:fs/promises"); await rm(taken, { force: true }).catch(() => undefined);
  const lines: { m: number; command: string }[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try { const j = JSON.parse(line) as { m?: unknown; c?: unknown }; if (typeof j.m === "number" && typeof j.c === "string" && /^gh( [a-z][a-z-]{0,20}){1,2}$/.test(j.c)) lines.push({ m: Math.floor(j.m), command: j.c }); } catch { /* a torn line */ }
  }
  usage.noteCommands(lines);
  return lines.length;
}
