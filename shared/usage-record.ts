import { z } from "zod";
import { lazySchema } from "./lazy-schema";

/**
 * The usage record (invariant 203, follow-up-model-use-is-bounded): one row per model call Follow-up causes, in
 * `plugin-data/follow-up/usage.jsonl`. Its own jobs (`kind: "job"`: Summaries, AI priority, Compass, Ask, Rename, a job
 * agent) and the turns it starts in an agent (`kind: "agent-turn"`: an Auto-send repair, the Overseer, recovery,
 * Dispatch). A stats page reads it with `readUsage` (server/usage-record.ts). Never a prompt, reply, name or title.
 */
export const USAGE_TRIGGERS = ["background", "schedule", "open", "developer", "agent"] as const;
export type UsageTrigger = typeof USAGE_TRIGGERS[number];
/** Work nobody asked for this moment: held by the hourly ceiling. A click (open, developer) or an agent's call never is. */
export const isBackground = (t: UsageTrigger) => t === "background" || t === "schedule";

const tokens = lazySchema(() => z.number().int().nonnegative().nullable());
export const usageRowSchema = lazySchema(() => z.object({
  v: z.literal(1),
  /** When the call started (ISO). */
  at: z.string(),
  kind: z.enum(["job", "agent-turn"]),
  /** The job ("about", "rank", "rank-reasons", "rank-plan", "compass-extract", "ask-plan", "ask-items", "rename", "stack-names") or the turn ("auto-send", "overseer", "recovery", "stop-hook": the Stop hook's bookkeeping continuation). */
  name: z.string().min(1).max(40),
  trigger: z.enum(USAGE_TRIGGERS),
  provider: z.string().max(80),
  model: z.string().max(120),
  workspaceId: z.string().max(200).nullable(),
  ok: z.boolean(),
  /** Why it failed or was held ("ceiling", "usage", "timeout"...); null when it ran. */
  reason: z.string().max(40).nullable(),
  inputTokens: tokens,
  cachedInputTokens: tokens,
  outputTokens: tokens,
  costUsd: z.number().nonnegative().nullable(),
  /**
   * An agent turn's cost is the change in the agent's running total across the turn (invariant 391,
   * `a-turn-costs-its-own-delta`). Rows written before that recorded the running total itself, so an agent-turn row
   * without this mark reads as uncosted (`parseUsageLine`).
   */
  costFrom: z.literal("delta").optional(),
  durationMs: z.number().int().nonnegative(),
  /** The prompt's size, for the ceiling when a provider reports no tokens (chars / 4). */
  promptChars: z.number().int().nonnegative().nullable().optional(),
  /** A privacy-safe rule code for a parsed reply (ai-jobs.ts `diagnose`). */
  validationReason: z.string().max(80).optional(),
  /** Tool calls the job guard refused, "Tool.action" names only. */
  refused: z.array(z.string().max(80)).max(20).optional(),
}));
export type UsageRow = z.infer<typeof usageRowSchema>;

/**
 * Follow-up's own budget for model work nobody clicked (background and scheduled jobs), per rolling hour. Normal use
 * (an hourly AI priority run, a few Summaries) stays well under it; a fresh install's backfill hits it and waits for the
 * next hour instead of bursting. The developer's clicks and an agent's calls are never held, but they count.
 */
export const MODEL_CEILING = { tokensPerHour: 120_000, callsPerHour: 30 } as const;
/** Background work also waits while the account it would run on is above this share of a limit (server/account-room.ts). */
export const USAGE_CEILING_PCT = 85;
/** Background Summaries an hour: a fresh install with many workspaces in Needs you fills them over hours, not at once. */
export const SUMMARIES_PER_HOUR = 6;
/** Turns Auto-send starts in an hour, across every workspace (beside invariant 133's turns at once). */
export const AUTO_TURNS_PER_HOUR = 6;
export const HOUR_MS = 3_600_000;

/** A row's tokens: input plus output as reported, else the prompt's size estimated at 4 characters a token. */
export function rowTokens(r: Pick<UsageRow, "inputTokens" | "outputTokens" | "promptChars">): number {
  if (r.inputTokens != null || r.outputTokens != null) return (r.inputTokens ?? 0) + (r.outputTokens ?? 0);
  return Math.ceil((r.promptChars ?? 0) / 4);
}

/** Rows that spent something: a held or refused call (ceiling, usage, too large...) never counts against the hour. */
const spent = (r: UsageRow) => r.reason !== "ceiling" && r.reason !== "usage" && r.reason !== "paced";

/**
 * What a read that takes a model leaves of the hour for the step after it (one-read-keeps-the-budget): the words it
 * brings are worth nothing if the job that reads them is then held. One Compass or Ask extraction is a 24,000 character
 * prompt and a short reply.
 */
export const STEP_AFTER_READ = { tokens: 12_000, calls: 1 } as const;

export type CeilingVerdict = { allowed: boolean; tokens: number; calls: number; resetsAt: string | null };
/**
 * Whether one more background job fits this rolling hour's ceiling, from the jobs in the record. `keep`: room this job
 * must leave. `resetsAt`: when enough of the hour's jobs are over an hour old for it to fit, not just the oldest one.
 */
export function ceilingVerdict(rows: readonly UsageRow[], now: number, ceiling: { tokensPerHour: number; callsPerHour: number } = MODEL_CEILING, keep: { tokens: number; calls: number } = { tokens: 0, calls: 0 }): CeilingVerdict {
  const hour = rows.filter(r => r.kind === "job" && spent(r) && within(r, now));
  const tokens = hour.reduce((n, r) => n + rowTokens(r), 0);
  const fits = (t: number, calls: number) => t < ceiling.tokensPerHour - keep.tokens && calls < ceiling.callsPerHour - keep.calls;
  const allowed = fits(tokens, hour.length);
  let left = tokens, calls = hour.length, resetsAt: string | null = null;
  if (!allowed) for (const r of [...hour].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    left -= rowTokens(r); calls--;
    if (fits(left, calls)) { resetsAt = new Date(Date.parse(r.at) + HOUR_MS).toISOString(); break; }
  }
  return { allowed, tokens, calls: hour.length, resetsAt };
}

/** How many rows named `name` (kind, trigger) started in the last hour: the per-kind pacing. */
export function countLastHour(rows: readonly UsageRow[], now: number, match: (r: UsageRow) => boolean): number {
  return rows.filter(r => spent(r) && within(r, now) && match(r)).length;
}

const within = (r: UsageRow, now: number) => { const at = Date.parse(r.at); return Number.isFinite(at) && at > now - HOUR_MS && at <= now + 60_000; };

/** One line of the record, or null for anything that isn't a valid row (an old ai-jobs line, a torn write). */
export function parseUsageLine(line: string): UsageRow | null {
  try {
    const r = usageRowSchema.safeParse(JSON.parse(line));
    if (!r.success) return null;
    // Invariant 391: an agent turn's cost from before the delta was the agent's running total, never the turn's.
    return r.data.kind === "agent-turn" && r.data.costFrom !== "delta" && r.data.costUsd !== null ? { ...r.data, costUsd: null } : r.data;
  } catch { return null; }
}
