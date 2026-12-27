import { z } from "zod";
import { BUCKET_LABEL, countWords, githubUsageSchema, leftWords, type GithubUsageView } from "./github-usage";
import { clockWords, PERIODS, pctWords, tokenWords, usageStatsSchema, type UsagePeriod, type UsageStats } from "./usage-stats";
import { resourceLevels } from "./resources";
import { lazySchema } from "./lazy-schema";
import { dateText } from "./kept-intl";
import { heldLine } from "./held";

/**
 * Follow-up activity (docs/usage.md#activity): what Follow-up is doing behind the scenes, on one page. It answers, in
 * order: is it healthy right now (the headline and Right now), what runs and what's next (the job register,
 * server/job-runs.ts), what it did, and what that cost (AI from `usageStats`, GitHub from `githubUsageView`, the machine
 * from the governor). Pure: the page, the RPC `follow.plugin-activity` and the agent tool `activity` read the same
 * `followUpActivity(...)`. No new AI or GitHub spend: everything here is a count Follow-up already keeps.
 */

/** Follow-up's background jobs, in the page's order. */
export const JOB_IDS = ["pr-check", "summaries", "ranker", "compass", "morning", "open-prs", "pr-stats", "updates", "scheduled-tasks", "waits"] as const;
export type JobId = typeof JOB_IDS[number];
export const JOB_LABEL: Record<JobId, string> = {
  "pr-check": "Checking PRs",
  summaries: "Summaries",
  ranker: "AI priority",
  compass: "Compass",
  morning: "Morning round",
  "open-prs": "Open pull requests",
  "pr-stats": "PR statistics",
  updates: "Update check",
  "scheduled-tasks": "Scheduled task messages",
  waits: "Wait jobs",
};
/** What a job does, in one short line (the row's second line on a phone, its hover on desktop). */
export const JOB_DOES: Record<JobId, string> = {
  "pr-check": "Reads each tracked PR's checks, reviews and conflicts",
  summaries: "Writes the summary of each workspace in Needs you",
  ranker: "Orders Home by what matters most",
  compass: "Reads your sources for this week's priorities",
  morning: "Sources, the Linear queue and the daily message",
  "open-prs": "Keeps the Pull requests page and its badge current",
  "pr-stats": "Syncs review times for PR statistics",
  updates: "Looks for a newer Follow-up on npm",
  "scheduled-tasks": "Sends the task messages your agents scheduled",
  waits: "Watches long shell jobs agents started",
};
/** The feature switch that turns a job off (shared/features.mjs), when one does. */
export const JOB_FEATURE: Partial<Record<JobId, string>> = { summaries: "summaries", ranker: "ranker", compass: "compass", morning: "compass", "open-prs": "prs", waits: "wait" };
/** What holds a due job: Paseo short on memory (the governor), a GitHub limit, or its feature off. */
export const JOB_HOLDS = ["memory", "github", "off"] as const;
export type JobHold = typeof JOB_HOLDS[number];
export const HOLD_LABEL: Record<JobHold, string> = { memory: "waits: Paseo memory", github: "waits: GitHub limit", off: "off" };

export const jobRunSchema = lazySchema(() => z.object({
  id: z.enum(JOB_IDS),
  lastStartedAt: z.number().nullable(), lastOkAt: z.number().nullable(), lastFailedAt: z.number().nullable(),
  /** The last failure, in a few words (server/job-runs.ts failureWords): never data. */
  failure: z.string().max(120).nullable(),
  nextAt: z.number().nullable(), running: z.boolean(), runs: z.number().int(), failures: z.number().int(),
  heldBy: z.enum(JOB_HOLDS).nullable(),
  /** Runs per hour (`h`: the hour's start), the last 8 days: the counts line for the period. */
  hours: z.array(z.object({ h: z.number(), runs: z.number().int(), failures: z.number().int() })).default([]),
}));
export type JobRun = z.infer<typeof jobRunSchema>;

/** One governor level change: background work was held from `from` to `to` (null: still held). */
export const levelSpanSchema = lazySchema(() => z.object({ level: z.enum(resourceLevels), from: z.number(), to: z.number().nullable() }));
export type LevelSpan = z.infer<typeof levelSpanSchema>;

export const machineSchema = lazySchema(() => z.object({
  /** Follow-up's own process: resident memory and CPU over the last minute as a share of one core. */
  rssMb: z.number().nullable(), cpuPct: z.number().nullable(),
  /** Paseo's cgroup memory (share of memory.high) and the host's CPU, from the governor: not Follow-up's. */
  paseoMemoryPct: z.number().nullable(), hostCpuPct: z.number().nullable(),
  level: z.enum(resourceLevels),
  /** Background work held today (ms), and the spans behind it. */
  heldTodayMs: z.number(), spans: z.array(levelSpanSchema),
}));
export type Machine = z.infer<typeof machineSchema>;

const TONES = ["ok", "hold", "failing", "starting"] as const;
export type Tone = typeof TONES[number];
const tileSchema = lazySchema(() => z.object({ title: z.string(), line: z.string(), sub: z.string(), tone: z.enum(TONES) }));
export const ATTENTION_ACTIONS = ["retry", "sources", "settings", "turn-off", "github"] as const;
export const activityPageSchema = lazySchema(() => z.object({
  period: z.enum(PERIODS), now: z.number(),
  headline: z.object({ tone: z.enum(TONES), title: z.string(), line: z.string() }),
  tiles: z.object({ now: tileSchema, ai: tileSchema, github: tileSchema, machine: tileSchema }),
  /** Right now: what is failing, backing off or held, worst first. Empty when nothing is wrong. */
  attention: z.array(z.object({ key: z.string(), tone: z.enum(TONES), what: z.string(), since: z.number(), doing: z.string(),
    action: z.object({ kind: z.enum(ATTENTION_ACTIONS), label: z.string(), job: z.enum(JOB_IDS).optional(), feature: z.string().optional() }).nullable() })),
  /** Running and coming up: every job that is on. */
  jobs: z.array(z.object({ id: z.enum(JOB_IDS), label: z.string(), does: z.string(), running: z.boolean(), last: z.string(), lastTone: z.enum(TONES), next: z.string().nullable(), held: z.string().nullable(), feature: z.string().nullable() })),
  /** Jobs whose feature is off, folded into one line. */
  off: z.array(z.string()),
  /** What it did in the period, as counts; the log rows come from the workspaces (`followUpLog`). */
  did: z.object({ line: z.string(), repairs: z.number().int(), answers: z.number().int(), summaries: z.number().int(), ranked: z.number().int(), prChecks: z.number().int() }),
  /** One time axis for the When chart: AI tokens and GitHub requests per bucket. */
  when: z.object({ bucketMs: z.number(), buckets: z.array(z.object({ from: z.number(), tokens: z.number(), requests: z.number() })), busiest: z.string().nullable() }),
  cost: z.object({ ai: usageStatsSchema, github: githubUsageSchema.nullable(), machine: machineSchema }),
  workspaces: z.number().int(),
}));
export type ActivityPage = z.infer<typeof activityPageSchema>;
export type Attention = ActivityPage["attention"][number];
export type JobRow = ActivityPage["jobs"][number];

const MIN = 60_000, HOUR = 60 * MIN;
/** "20 s", "4 min", "2 h", "3 d". */
export function spanWords(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : s < 86_400 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86_400)} d`;
}
export const agoWords = (at: number, now: number) => now - at < 5_000 ? "just now" : `${spanWords(now - at)} ago`;
export const inWords = (at: number, now: number) => at <= now + 5_000 ? "now" : `in ${spanWords(at - now)}`;
const clock = (ms: number) => clockWords(new Date(ms).toISOString());
/** "since 10:42" today, else "since Tue 10:42". */
export function sinceWords(at: number, now: number): string {
  const d = new Date(at);
  return d.toDateString() === new Date(now).toDateString() ? `since ${clock(at)}` : `since ${dateText(d, "en-US", { weekday: "short" })} ${clock(at)}`;
}
const plural = (n: number, one: string, many = `${one}s`) => `${countWords(n)} ${n === 1 ? one : many}`;

/** Background AI work an account's limit has held for a day or more (server/day-hold.ts). */
export type AiHold = { since: number; why: string; until: string; /** No reset is known: `until` is when it is asked again. */ retry: boolean; /** The jobs that wait. */ jobs: readonly JobId[] };
/** Why and until when, as sentences of their own: without the "Waiting:" a row starts with. */
export const heldSentence = (h: Pick<AiHold, "why" | "until" | "retry">, now: number, timeZone?: string) =>
  heldLine({ ...h, why: cap(h.why.replace(/^Waiting: /, "")) }, now, timeZone);

export type ActivityInput = {
  period: UsagePeriod; now: number;
  jobs: readonly JobRun[];
  /** Feature switches by id (shared/features.mjs); a missing id is on (unknown is not off, invariant 7). */
  on: Record<string, boolean>;
  ai: UsageStats; github: GithubUsageView | null;
  machine: Omit<Machine, "heldTodayMs" | "spans"> & { spans: readonly LevelSpan[] };
  /** Holds of background AI work that have lasted a day. */
  aiHolds?: readonly AiHold[];
  /** The period's own log lines' keys (`followUpLog`): `sent:` repairs, `answered:` and the rest. */
  log: readonly { key: string; at: string }[];
  workspaces: number;
  /** When the period starts (ms). */
  from: number;
};

/** The page from what Follow-up already keeps. */
export function followUpActivity(i: ActivityInput): ActivityPage {
  const { now } = i;
  const isOn = (job: JobId) => { const f = JOB_FEATURE[job]; return !f || i.on[f] !== false; };
  const byId = new Map(i.jobs.map(j => [j.id, j]));
  const run = (id: JobId) => byId.get(id) ?? null;
  const failing = (j: JobRun | null) => !!j && j.lastFailedAt !== null && (j.lastOkAt === null || j.lastFailedAt > j.lastOkAt);
  const attention: Attention[] = [];
  // GitHub holds, per account and bucket: the bucket's own words and when it resets.
  for (const a of i.github?.accounts ?? []) for (const b of a.buckets) if (b.hold && b.hold.until > now)
    attention.push({ key: `github:${a.account}:${b.bucket}`, tone: "hold", since: b.hold.since,
      what: `GitHub ${BUCKET_LABEL[b.bucket]} limit · ${b.hold.words}`,
      doing: b.hold.reason === "critical" ? `Only your clicks go until it resets at ${clock(b.hold.until)}` : `Background reads wait until it resets at ${clock(b.hold.until)}. Your clicks and your agents' tools still go`,
      action: { kind: "github", label: "See GitHub use" } });
  const memorySpan = i.machine.level !== "ok" ? [...i.machine.spans].reverse().find(s => s.to === null) : undefined;
  if (i.machine.level !== "ok") attention.push({ key: "machine", tone: "hold", since: memorySpan?.from ?? now,
    what: `Paseo is short on memory${i.machine.paseoMemoryPct !== null ? ` (${i.machine.paseoMemoryPct}%)` : ""}`,
    doing: i.machine.level === "critical" ? "Background work and extras are paused until memory comes back under 85%" : "Background work waits until Paseo's memory is under 75%", action: null });
  for (const h of i.aiHolds ?? []) attention.push({ key: `ai:${h.since}:${h.jobs.join("+")}`, tone: "hold", since: h.since, what: "Background AI work is waiting",
    doing: heldSentence(h, now).replace(/\.$/, ""), action: { kind: "settings", label: "Open Settings → Agents" } });
  for (const id of JOB_IDS) {
    const j = run(id);
    if (!isOn(id) || !j || !failing(j)) continue;
    attention.push({ key: `job:${id}`, tone: "failing", since: firstFailure(j), what: `${JOB_LABEL[id]} failing: ${j.failure ?? "no answer"}`,
      doing: j.nextAt && j.nextAt > now ? `Retrying at ${clock(j.nextAt)}` : "Retrying on the next pass",
      action: id === "compass" || id === "morning" ? { kind: "sources", label: "Open Settings → Connections" } : { kind: "retry", label: "Retry", job: id } });
  }
  // By impact, not by tone: a pause of all background work, then of all its AI work, then a GitHub limit used up, then one job failing.
  const rank = (a: Attention) => a.key === "machine" ? 0 : a.key.startsWith("ai:") ? 1 : a.key.startsWith("github:") ? 2 : 3;
  attention.sort((a, b) => rank(a) - rank(b) || a.since - b.since);

  const jobs: JobRow[] = JOB_IDS.filter(isOn).map(id => {
    const j = run(id);
    const fail = failing(j);
    const last = !j || (j.lastOkAt === null && j.lastFailedAt === null) ? (j?.running ? "Running now" : "Not run yet")
      : fail ? `Failed ${agoWords(j.lastFailedAt!, now)}` : `Ran ${agoWords(j.lastOkAt!, now)}`;
    const held = i.machine.level !== "ok" && id !== "updates" && id !== "waits" ? HOLD_LABEL.memory : i.aiHolds?.some(h => h.jobs.includes(id)) ? "waits: AI limit" : j?.heldBy && j.heldBy !== "off" ? HOLD_LABEL[j.heldBy] : null;
    return { id, label: JOB_LABEL[id], does: JOB_DOES[id], running: !!j?.running, last, lastTone: fail ? "failing" : "ok",
      next: j?.running ? null : j?.nextAt ? (j.nextAt <= now ? "due now" : `next ${inWords(j.nextAt, now)}`) : null, held, feature: JOB_FEATURE[id] ?? null };
  });
  const off = [...new Set(JOB_IDS.filter(id => !isOn(id)).map(id => JOB_LABEL[id]))];

  // What it did, for the period.
  const inPeriod = (at: number) => at >= i.from && at <= now;
  const repairs = i.log.filter(l => l.key.includes(":sent:") || l.key.startsWith("sent:")).length;
  const answers = i.log.filter(l => /(^|:)(answered|done):/.test(l.key)).length;
  const okCalls = (names: string[]) => i.ai.features.filter(f => names.includes(f.feature)).reduce((a, f) => a + f.calls, 0);
  const summaries = okCalls(["summaries"]), ranked = okCalls(["priority"]);
  // A pass over no followed workspace checked no PR: it isn't counted.
  const prChecks = !i.workspaces ? 0 : (run("pr-check")?.hours ?? []).filter(h => inPeriod(h.h) || inPeriod(h.h + HOUR - 1)).reduce((a, h) => a + h.runs, 0);
  const didParts = [repairs || answers ? `Sent ${plural(repairs, "repair")}${answers ? ` and ${plural(answers, "answer")}` : ""}` : null,
    summaries ? `wrote ${plural(summaries, "summary", "summaries")}` : null, ranked ? `ranked Home ${plural(ranked, "time")}` : null,
    prChecks ? `checked PRs ${plural(prChecks, "time")}` : null].filter((x): x is string => !!x);
  const didLine = didParts.length ? cap(didParts.join(" · ")) : "Nothing yet in this period";

  // When: the AI buckets, with GitHub's hours laid onto them.
  const bucketMs = i.ai.bucketMs;
  const buckets = i.ai.buckets.map(b => ({ from: Date.parse(b.from), tokens: b.tokens, requests: 0 }));
  for (const h of i.github?.hours ?? []) {
    const b = [...buckets].reverse().find(x => x.from <= h.h + HOUR / 2);
    if (b && h.h + HOUR > b.from && b.from + bucketMs > h.h) b.requests += h.calls;
  }
  const top = buckets.reduce<typeof buckets[number] | null>((a, b) => (b.tokens + b.requests * 200) > (a ? a.tokens + a.requests * 200 : 0) ? b : a, null);
  const busiest = top && (top.tokens || top.requests) ? `Busiest ${i.period === "week" ? dateText(new Date(top.from), "en-US", { weekday: "long" }) : `${clock(top.from)}–${clock(top.from + bucketMs)}`}: ${tokenWords(top.tokens)} tokens and ${plural(top.requests, "GitHub request")}` : null;

  // The machine: hold time today.
  const dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0);
  const heldTodayMs = i.machine.spans.reduce((a, s) => a + Math.max(0, (s.to ?? now) - Math.max(s.from, dayStart.getTime())), 0);

  // Tiles: one line each.
  const failingN = attention.filter(a => a.tone === "failing").length, heldN = attention.length - failingN;
  const nowTile = { title: "Right now", tone: (failingN ? "failing" : heldN ? "hold" : "ok") as Tone,
    line: failingN ? `${failingN} failing${heldN ? ` · ${heldN} held` : ""}` : heldN ? `${heldN} held` : "Nothing failing",
    // The same lists as Running and coming up and its "Off:" line, so the two never disagree.
    sub: attention.length ? cap(sinceWords(Math.min(...attention.map(a => a.since)), now)) : `${jobs.length} on${off.length ? ` · ${off.length} off` : ""}` };
  const ai = i.ai;
  const aiTile = { title: "AI", tone: (ai.limit && ai.limit.ourPct >= 10 ? "hold" : "ok") as Tone,
    line: ai.limit && ai.period === "window" && ai.tokens ? `${cap(pctWords(ai.limit.ourPct))} of your 5-hour limit` : ai.calls ? `${tokenWords(ai.tokens)} tokens` : "No model calls yet",
    sub: ai.calls ? `${tokenWords(ai.tokens)} tokens · ${plural(ai.calls, "call")}` : "Nothing used in this period" };
  const core = i.github?.accounts.flatMap(a => a.buckets.filter(b => b.bucket === "core")).sort((a, b) => a.remaining / a.limit - b.remaining / b.limit)[0];
  const gql = i.github?.accounts.flatMap(a => a.buckets.filter(b => b.bucket === "graphql")).sort((a, b) => a.remaining / a.limit - b.remaining / b.limit)[0];
  const ghHeld = attention.some(a => a.key.startsWith("github:"));
  const githubTile = { title: "GitHub", tone: (ghHeld ? "hold" : "ok") as Tone,
    line: core ? `REST ${leftWords(core)}` : gql ? `GraphQL ${leftWords(gql)}` : "No requests yet",
    sub: core && gql ? `GraphQL ${countWords(gql.remaining)} left` : i.github?.day.calls ? `${plural(i.github.day.calls, "request")} today` : "Counts start with the first read" };
  const m = i.machine;
  const machineTile = { title: "Machine", tone: (m.level !== "ok" ? "hold" : "ok") as Tone,
    line: m.rssMb !== null ? `Follow-up ${Math.round(m.rssMb)} MB` : "Follow-up memory unknown",
    sub: m.paseoMemoryPct !== null ? `Paseo memory ${m.paseoMemoryPct}%${m.level !== "ok" ? " · paused" : ""}` : m.cpuPct !== null ? `CPU ${m.cpuPct}% of a core` : "Paseo's memory isn't readable here" };

  // The headline: the worst problem first, else running normally, else starting up.
  // A fresh install: no workspace to follow yet, no model call, no GitHub request (the PR check's empty passes don't count).
  const nothingRan = i.workspaces === 0 && !ai.calls && !i.github?.day.calls && i.jobs.every(j => j.id === "pr-check" || (j.lastOkAt === null && j.lastFailedAt === null));
  const worst = attention[0];
  const dueSoon = jobs.filter(j => { const r = run(j.id); return r?.nextAt && r.nextAt > now && r.nextAt <= now + HOUR; }).length;
  const check = run("pr-check");
  const headline = worst ? { tone: worst.tone, title: headlineTitle(worst, now), line: `${worst.doing}.${attention.length > 1 ? ` ${plural(attention.length - 1, "more thing")} below.` : ""}` }
    : nothingRan ? { tone: "starting" as Tone, title: "Starting up", line: "No workspace is followed yet. Its jobs start once you follow one." }
    : { tone: "ok" as Tone, title: "Running normally", line: [check?.lastOkAt ? `Checked ${plural(i.workspaces, "workspace")} ${agoWords(check.lastOkAt, now)}` : null,
        check?.nextAt && check.nextAt > now ? `next check ${inWords(check.nextAt, now)}` : null, dueSoon ? `${plural(dueSoon, "job")} due in the next hour` : null].filter(Boolean).join(" · ") };
  return { period: i.period, now, headline, tiles: { now: nowTile, ai: aiTile, github: githubTile, machine: machineTile }, attention, jobs, off,
    did: { line: didLine, repairs, answers, summaries, ranked, prChecks }, when: { bucketMs, buckets, busiest },
    cost: { ai, github: i.github, machine: { rssMb: m.rssMb, cpuPct: m.cpuPct, paseoMemoryPct: m.paseoMemoryPct, hostCpuPct: m.hostCpuPct, level: m.level, heldTodayMs, spans: [...m.spans] } }, workspaces: i.workspaces };
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** When a failing streak began: the first failure after the last success (the register keeps the last of each). */
function firstFailure(j: JobRun): number {
  const fails = j.hours.filter(h => h.failures && (j.lastOkAt === null || h.h + HOUR > j.lastOkAt)).map(h => Math.max(h.h, j.lastOkAt ?? 0));
  return fails.length ? Math.min(j.lastFailedAt!, ...fails) : j.lastFailedAt!;
}
function headlineTitle(a: Attention, now: number): string {
  if (a.key.startsWith("github:")) return `GitHub is limiting Follow-up ${sinceWords(a.since, now)}`;
  if (a.key === "machine") return `Paused: Paseo is short on memory ${sinceWords(a.since, now)}`;
  if (a.key.startsWith("ai:")) return `Background AI work has waited ${sinceWords(a.since, now)}`;
  return `${a.what.split(" failing:")[0]} failing ${sinceWords(a.since, now)}`;
}
/** The tile a section scrolls to (`?section=`): the page's index. */
export const SECTIONS = ["now", "jobs", "did", "cost", "ai", "github", "machine"] as const;
export type Section = typeof SECTIONS[number];
/** "1 h 20 min" of held time. */
export function heldWords(ms: number): string {
  if (ms <= 0) return "none";
  if (ms < MIN) return "under 1 min";
  const h = Math.floor(ms / HOUR), m = Math.round((ms % HOUR) / MIN);
  return h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`;
}

/** Home's Activity dot from what the worker holds anyway: red while a job that is on is failing, amber while held. */
export function activityTone(jobs: readonly JobRun[], on: Record<string, boolean>, held: boolean): "ok" | "hold" | "failing" {
  const failing = jobs.some(j => { const f = JOB_FEATURE[j.id]; return (!f || on[f] !== false) && j.lastFailedAt !== null && (j.lastOkAt === null || j.lastFailedAt > j.lastOkAt); });
  return failing ? "failing" : held ? "hold" : "ok";
}
