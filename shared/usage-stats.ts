import { z } from "zod";
import { ROLE_COST, ROLE_INFO, type AgentRole, type SavedRole } from "./agent-settings";
import type { FeatureId } from "./features.mjs";
import { AUTO_TURNS_PER_HOUR, MODEL_CEILING, USAGE_CEILING_PCT, type UsageRow } from "./usage-record";
import { lazySchema } from "./lazy-schema";
import { dateText } from "./kept-intl";

/**
 * Follow-up's own model use (docs/usage.md): the page's model and its words, from the usage
 * record (`usage.jsonl`, shared/usage-record.ts). Pure: the page, the RPC and the agent tool `usage_stats` read the same
 * `usageStats(...)`. Feature names are Settings -> Agents' (ROLE_INFO) and the empty state's cost words are ROLE_COST,
 * so there is one copy of each.
 */
export const FEATURES = ["autosend", "overseer", "summaries", "priority", "compass", "brief", "recovery", "dispatch", "names", "archive-review", "reminders"] as const;
export type Feature = typeof FEATURES[number];
export type UsageRecord = UsageRow;

/** The feature a call was for, from its name; an unknown turn counts with Auto-send, an unknown job with the brief. */
export function featureOf(r: Pick<UsageRecord, "name" | "kind">): Feature {
  const n = r.name;
  if (n === "overseer") return "overseer";
  if (n === "about" || n === "stack-names") return "summaries";
  if (n.startsWith("rank")) return "priority";
  if (n.startsWith("compass")) return "compass";
  if (n.startsWith("ask-")) return "brief";
  if (n === "rename") return "names";
  if (n === "dispatch") return "dispatch";
  if (n === "archive-review") return n;
  if (n === "recovery") return "recovery";
  if (n === "stop-hook") return "reminders";
  return r.kind === "job" ? "brief" : "autosend";
}
/** A call Follow-up held back instead of making (invariant 203): it spent nothing. */
export const HELD_REASONS = ["ceiling", "usage", "paced"] as const;
export const isHeld = (r: Pick<UsageRecord, "ok" | "reason">) => !r.ok && (HELD_REASONS as readonly string[]).includes(r.reason ?? "");

/** "Ran by itself" vs "you asked": a click or an open is the developer's; the rest happened on its own. */
export const ranByItself = (r: Pick<UsageRecord, "trigger">) => r.trigger === "background" || r.trigger === "schedule" || r.trigger === "agent";

/** What a feature is called on screen (Settings -> Agents' name where it has one) and, in a few words, what it does. */
export const FEATURE_INFO: Record<Feature, { title: string; does: string }> = {
  overseer: { title: ROLE_INFO.overseer.title, does: "Answers what you ask from Home's search" },
  summaries: { title: ROLE_INFO.about.title, does: "The line under each workspace's title" },
  priority: { title: ROLE_INFO.ranker.title, does: "Sorts Home by what matters most" },
  compass: { title: "Compass", does: "Reads the sources you connect for your priorities" },
  brief: { title: "Brief sources", does: "Reads sources no recipe fits" },
  autosend: { title: "Auto-send repairs", does: "Turns of your agents Follow-up started to fix checks, conflicts and threads" },
  recovery: { title: ROLE_INFO.recovery.title, does: "Rebuilds a workspace's tracking when you ask" },
  dispatch: { title: ROLE_INFO.dispatch.title, does: "The first turn of work you start from it" },
  names: { title: "Workspace names", does: "Rename with AI" },
  "archive-review": { title: "Archive review", does: "Checks finished workspaces" },
  reminders: { title: "End-of-turn reminders", does: "Your agents' extra step when Follow-up asks them to update the sidebar" },
};
export const PERIODS = ["window", "today", "week"] as const;
export type UsagePeriod = typeof PERIODS[number];
export const PERIOD_LABEL: Record<UsagePeriod, string> = { window: "This 5-hour window", today: "Today", week: "7 days" };

/**
 * Each feature's own on/off: the feature registry's switch (shared/features.mjs, `follow.set-feature`, the switch
 * Settings shows), or for Auto-send the default for newly tracked workspaces (Settings -> Agents -> Send fixes to agents).
 */
export type FeatureSwitch = { kind: "feature"; id: FeatureId } | { kind: "autosend-default" };
export const SWITCH_OF: Partial<Record<Feature, FeatureSwitch>> = {
  overseer: { kind: "feature", id: "overseer" }, priority: { kind: "feature", id: "ranker" }, summaries: { kind: "feature", id: "summaries" },
  compass: { kind: "feature", id: "compass" }, dispatch: { kind: "feature", id: "dispatch" }, autosend: { kind: "autosend-default" },
};
export const COMPASS_CADENCES = ["off", "1h", "2h", "4h"] as const;
export type CompassCadence = typeof COMPASS_CADENCES[number];

/** The settings a tip can change, read from Settings -> Agents, the feature switches, Following and Compass. */
export type TipContext = {
  /** Each role as used (its model and its limits) and as saved: a tip's write keeps every other saved field. */
  overseerModel: string | null;
  rankerCadence: number | null;
  summariesCap: number | null;
  saved: Partial<Record<AgentRole, SavedRole>>;
  compassCadence: CompassCadence | null;
  /** Each feature switch, as resolved (AI priority's already resolved for a fresh install). */
  on: Partial<Record<FeatureId, boolean>>;
  /** Auto-send for newly tracked workspaces, and every tracked workspace's own switch. */
  enable_auto_sends_default: boolean;
  workspaces: Record<string, { title: string; enable_auto_sends: boolean }>;
};
/**
 * A tip's one click and its undo. `role`: Settings -> Agents' write (set_agent_setting) of the role's whole saved entry,
 * the one change merged in; `undo` is the entry before (null: it was the default). `compass`: Settings -> Connections's
 * daytime read (set_compass). `autosend`: each workspace's own Auto-send switch (set_follow_settings), set to `on` in
 * `workspaceIds`. It comes from the saved switches, not the click: with Auto-send off in every workspace that sent
 * repairs, the tip offers "Turn back on in N" on any load, not only as the undo right after "Turn off".
 */
export type TipAction =
  | { kind: "role"; role: AgentRole; entry: SavedRole; undo: SavedRole | null; label: string; done: string }
  | { kind: "compass"; cadence: CompassCadence; undo: CompassCadence; label: string; done: string }
  | { kind: "autosend"; on: boolean; workspaceIds: string[]; label: string; done: string };
export type Tip = { text: string; action: TipAction | null };
/** A workspace's part of a line (Auto-send): its repairs, their tokens and its own switch. */
export type WorkspaceShare = { id: string; title: string; calls: number; tokens: number; unknown: number; enable_auto_sends: boolean | null;
  /** With several hosts (the-usage-page-sums-every-host, invariant 508): the host it's on, whose copy its switch writes to. */
  hostId?: string; host?: string };

export type FeatureLine = {
  feature: Feature; title: string; does: string;
  tokens: number; calls: number; costUsd: number | null;
  /** Calls with no price, left out of `costUsd` (invariant 391). */
  uncosted?: number;
  /** Calls whose provider reported no tokens: shown as such, never as 0. */
  unknown: number;
  /** Calls counted from the ask's size (a Stop-hook reminder: its tokens are part of the agent's turn). */
  estimated: number;
  byItself: number;
  share: number;
  models: string[];
  heavy: boolean;
  tip: Tip | null;
  /** The feature's own on/off, when it has one. */
  switch: (FeatureSwitch & { on: boolean }) | null;
  /** Off: no tip; the row keeps its history and says when its last call was ("Off · no background work since 14:02"). */
  offSince: string | null;
  workspaces: WorkspaceShare[];
  /** With several hosts (invariant 508): each host's part of the line, named only when asked (the tokens' hover). */
  hosts?: HostPart[];
};
/** One host's part of a line or of the whole page (invariant 508). */
export type HostPart = { hostId: string; label: string; tokens: number; calls: number };
/**
 * Every host Follow-up's usage page covers (invariant 508): counted, or why not (offline, unread, older copy, not yet
 * seen by this host). `seenAt`: when the app last handed this host that host's numbers (an agent's read); null when live.
 */
export const usageHostSchema = lazySchema(() => z.object({
  hostId: z.string(), label: z.string(), here: z.boolean(),
  counted: z.boolean(), reason: z.enum(["offline", "unread", "unseen"]).nullable(),
  tokens: z.number(), calls: z.number(), costUsd: z.number().nullable(), seenAt: z.string().nullable(),
  /** For an agent: why this host isn't counted, in plain words ("laptop isn't counted: not read in the last 30 min..."). */
  note: z.string().nullable().optional(),
}));
export type UsageHost = z.infer<typeof usageHostSchema>;
export type Bucket = { from: string; tokens: number; top: Feature | null };
export type LimitShare = { account: string; windowPct: number; ourPct: number; resetsAt: string | null; ourCostUsd: number; machineCostUsd: number; uncosted: number };

export const usageStatsSchema = lazySchema(() => z.object({
  period: z.enum(PERIODS),
  from: z.string(), to: z.string(),
  tokens: z.number(), calls: z.number(), costUsd: z.number().nullable(),
  /** Calls with no price (invariant 391): left out of `costUsd`, which then says how many it covers. Never $0. */
  uncosted: z.number().default(0),
  unknown: z.number(), byItself: z.number(),
  held: z.object({ ceiling: z.number(), usage: z.number(), paced: z.number() }),
  limit: z.custom<LimitShare>().nullable(),
  /** The account's 5-hour meter (Smart Session), shown beside the tokens when there's no share. */
  meter: z.custom<MeterWindow>().nullable(),
  features: z.array(z.custom<FeatureLine>()),
  buckets: z.array(z.custom<Bucket>()),
  bucketMs: z.number(),
  busiest: z.object({ from: z.string(), to: z.string(), tokens: z.number(), feature: z.enum(FEATURES), calls: z.number() }).nullable(),
  /** Features that are on and would call a model, for the empty state, in Settings -> Agents' own cost words. */
  idle: z.array(z.object({ feature: z.enum(FEATURES), when: z.string() })),
  first: z.string().nullable(),
  /** 7 days on a quiet install: the first recorded day when it's inside the week (the bars start there). */
  recordedSince: z.string().nullable(),
  now: z.string(),
  /** Today only: today's tokens over the average full day before it; null until 3 full days are recorded. */
  vsAverage: z.number().nullable(),
  autoTurnsPerHour: z.number(),
  /** Today only: the average full day before today (vsAverage's divisor), so several hosts' ratios can be summed. */
  averageDay: z.number().nullable().optional(),
  /** Two hosts or more (the-usage-page-sums-every-host, invariant 508): every host, counted or why not. Absent with one. */
  hosts: z.array(usageHostSchema).optional(),
}));
export type UsageStats = z.infer<typeof usageStatsSchema>;

const HOUR = 3600_000, DAY = 24 * HOUR;
/** Full days of history before today's needed before "N times an average day" means anything. */
export const MIN_FULL_DAYS = 3;
/** A call's tokens: input (cached input included, as the record keeps it) plus output; null when the provider said nothing. */
export const tokensOf = (r: UsageRecord): number | null => r.inputTokens === null && r.outputTokens === null ? null : (r.inputTokens ?? 0) + (r.outputTokens ?? 0);
/** A Stop-hook reminder's tokens are part of the agent's turn: counted from the ask's size (4 characters a token). */
const estimate = (r: UsageRecord) => r.name === "stop-hook" && tokensOf(r) === null && r.promptChars ? Math.ceil(r.promptChars / 4) : null;
const tok = (r: UsageRecord) => tokensOf(r) ?? estimate(r) ?? 0;
const reported = (r: UsageRecord) => tokensOf(r) !== null || estimate(r) !== null;
const MODEL_WORD: [RegExp, string][] = [[/opus/i, "Opus"], [/sonnet/i, "Sonnet"], [/haiku/i, "Haiku"], [/fable/i, "Fable"], [/gpt|codex|luna|sol/i, "Codex"]];
export const modelWord = (m: string) => MODEL_WORD.find(([re]) => re.test(m))?.[1] ?? "another model";

export const HEAVY_SHARE = 0.25;
export const HEAVY_MIN_TOKENS = 200_000;
const dayStart = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };

export function periodRange(period: UsagePeriod, now: number, windowResetsAt: string | null, first: number | null = null): { from: number; to: number; bucketMs: number } {
  if (period === "window") {
    const reset = windowResetsAt ? Date.parse(windowResetsAt) : NaN;
    const from = Number.isFinite(reset) && reset > now ? reset - 5 * HOUR : now - 5 * HOUR;
    return { from, to: from + 5 * HOUR, bucketMs: 15 * 60_000 };
  }
  const today = dayStart(now);
  if (period === "today") return { from: today, to: today + DAY, bucketMs: HOUR };
  // Quiet install: the week starts on the first recorded day, so no empty bars stand for days nothing was recorded.
  const from = Math.max(today - 6 * DAY, first !== null ? dayStart(first) : -Infinity);
  return { from, to: today + DAY, bucketMs: DAY };
}

const roleChange = (ctx: TipContext, role: AgentRole, change: SavedRole, label: string, done: string): TipAction => {
  const before = ctx.saved[role] ?? null;
  return { kind: "role", role, entry: { ...before, ...change }, undo: before, label, done };
};
const everyWords = (minutes: number) => minutes === 60 ? "hour" : minutes % 60 ? `${minutes} minutes` : `${minutes / 60} hours`;

/** Auto-send's tip button for these workspaces: one wording, so a tip summed over several hosts (invariant 508) reads the same. */
export function autosendAction(on: boolean, workspaceIds: string[]): TipAction {
  const k = workspaceIds.length === 1 ? "1 workspace" : `${workspaceIds.length} workspaces`;
  return on ? { kind: "autosend", on, workspaceIds, label: `Turn back on in ${workspaceIds.length}`, done: `Auto-send is on in ${k}` }
    : { kind: "autosend", on, workspaceIds, label: `Turn off in ${workspaceIds.length === 1 ? "1 workspace" : `all ${workspaceIds.length} workspaces`}`, done: `Auto-send is off in ${k}` };
}
function tipFor(f: Feature, ctx: TipContext, line: { models: string[]; workspaces: WorkspaceShare[] }, autoTurnsPerHour: number): Tip | null {
  switch (f) {
    case "autosend": {
      const on = Object.entries(ctx.workspaces).filter(([, w]) => w.enable_auto_sends).map(([id]) => id);
      const model = line.models[0] && line.models[0] !== "another model" ? ` (${line.models[0]} here)` : "";
      const ran = line.workspaces.filter(w => w.enable_auto_sends !== null);
      if (ran.length && !ran.some(w => w.enable_auto_sends)) {
        return { text: `Auto-send is off in every workspace that sent repairs, so repairs there wait for your Send. ${ctx.enable_auto_sends_default ? "Workspaces Follow-up starts tracking still get it on." : "New workspaces start with it off."}`,
          action: autosendAction(true, ran.map(w => w.id)) };
      }
      return { text: `Each repair is a full turn of that workspace's main agent, with its whole context, on its own model${model}. Auto-send only sends for problems that appear after it's on (what was already broken waits for your Send in Needs you), and at most ${autoTurnsPerHour} repairs start an hour, across every workspace.`,
        action: on.length ? autosendAction(false, on) : null };
    }
    case "overseer": return line.models[0] === "Opus" || line.models[0] === "Fable"
      ? { text: `Runs on ${line.models[0]}, the largest model, and reads every workspace each turn. Sonnet answers most questions for about a fifth of the tokens.`,
        action: roleChange(ctx, "overseer", { provider: "claude", model: "sonnet" }, "Use Sonnet", "The Assistant uses Sonnet from its next start") }
      : { text: "Reads every workspace each turn it answers.", action: null };
    case "priority": {
      const every = ctx.rankerCadence ?? 60;
      return every < 240
        ? { text: `Ranks Home every ${everyWords(every)} on workdays. Every ${everyWords(every * 2)} uses about half.`,
          action: roleChange(ctx, "ranker", { cadenceMinutes: every * 2 }, `Every ${everyWords(every * 2)}`, `AI priority ranks every ${everyWords(every * 2)}`) }
        : { text: `Ranks Home every ${everyWords(every)} on workdays.`, action: null };
    }
    case "summaries": {
      const cap = ctx.summariesCap ?? 60;
      return cap > 20 ? { text: `Writes a summary for each workspace that needs you, up to ${cap} a day. 20 a day still covers the ones you open.`,
        action: roleChange(ctx, "about", { dailyCap: 20 }, "Up to 20 a day", "Summaries: up to 20 a day") } : null;
    }
    case "compass": {
      const c = ctx.compassCadence;
      if (c !== "1h" && c !== "2h") return null;
      return { text: `Reads your sources every ${c === "1h" ? "hour" : "2 hours"} while the app is open. Every 4 hours uses about ${c === "1h" ? "a quarter" : "half"}.`,
        action: { kind: "compass", cadence: "4h", undo: c, label: "Every 4 hours", done: "Compass reads every 4 hours" } };
    }
    default: return null;
  }
}

/** A feature's switch: whether it's on, from the context. Auto-send is on while any tracked workspace has it on. */
function switchOf(f: Feature, ctx: TipContext): FeatureLine["switch"] {
  const sw = SWITCH_OF[f];
  if (!sw) return null;
  if (sw.kind === "autosend-default") return { ...sw, on: Object.values(ctx.workspaces).some(w => w.enable_auto_sends) || ctx.enable_auto_sends_default };
  return { ...sw, on: ctx.on[sw.id] !== false };
}

/** The account's 5-hour window as Smart Session reports it (the meter on Home). */
export type MeterWindow = { account: string; pct: number; resetsAt: string | null };

/**
 * Follow-up's part of the 5-hour meter, weighted by API price (decided 2026-12-02): its Claude calls' cost in the
 * window over what every Claude call on this machine cost in it (Smart Session's window cost), times the meter. Null
 * without the meter or the machine's cost: the page then shows tokens and the meter side by side, no share.
 */
/**
 * The machine's API-priced cost of this window from Smart Session's `window-usage.json`, or null. Smart Session counts
 * from when it started watching (`since`): a total that began after this window did is short, so it is left out and
 * the page shows tokens instead.
 */
export function machineCostOf(text: string, window: MeterWindow | null): number | null {
  if (!window?.resetsAt) return null;
  try {
    const f = JSON.parse(text) as { costUsd?: unknown; since?: unknown };
    if (typeof f.costUsd !== "number" || !(f.costUsd > 0) || typeof f.since !== "string") return null;
    return Date.parse(f.since) <= Date.parse(window.resetsAt) - 5 * HOUR + 5 * 60_000 ? f.costUsd : null;
  } catch { return null; }
}

export function limitShare(records: readonly UsageRecord[], now: number, window: MeterWindow | null, machineWindowCostUsd: number | null): LimitShare | null {
  if (!window || !machineWindowCostUsd) return null;
  const w = periodRange("window", now, window.resetsAt);
  const mine = records.filter(r => r.provider === "claude" && !isHeld(r) && Date.parse(r.at) >= w.from && Date.parse(r.at) <= now);
  const ours = mine.reduce((a, r) => a + (r.costUsd ?? 0), 0);
  // Smart Session's total holds Paseo agents' turns (Follow-up's agent turns among them) but not Follow-up's own jobs,
  // which run as CLI processes of their own: they are added here.
  const jobs = mine.filter(r => r.kind === "job").reduce((a, r) => a + (r.costUsd ?? 0), 0);
  const machine = Math.max(ours, machineWindowCostUsd + jobs);
  return { account: window.account, windowPct: window.pct, ourPct: Math.min(window.pct, window.pct * ours / machine), resetsAt: window.resetsAt,
    ourCostUsd: ours, machineCostUsd: machine, uncosted: mine.filter(r => r.costUsd === null).length };
}

/** Home's meter line: Follow-up's tokens in the current 5-hour window and, with Smart Session's window cost, its part. */
export const ownWindowSchema = lazySchema(() => z.object({ tokens: z.number(), calls: z.number(), ourPct: z.number().nullable(), windowPct: z.number().nullable() }));
export type OwnWindow = z.infer<typeof ownWindowSchema>;
export function ownWindow(records: readonly UsageRecord[], now: number, window: MeterWindow | null, machineWindowCostUsd: number | null): OwnWindow {
  const w = periodRange("window", now, window?.resetsAt ?? null);
  const rows = records.filter(r => !isHeld(r) && Date.parse(r.at) >= w.from && Date.parse(r.at) <= now);
  const limit = limitShare(records, now, window, machineWindowCostUsd);
  return { tokens: rows.reduce((a, r) => a + tok(r), 0), calls: rows.length, ourPct: limit?.ourPct ?? null, windowPct: window?.pct ?? null };
}
/** "Follow-up: about 17 of the 62%", or "Follow-up 1.2M tokens in 5h" without the share; null when it used nothing. */
export function ownWindowWords(o: OwnWindow | null | undefined): { text: string; warning: boolean } | null {
  if (!o || !o.calls) return null;
  if (o.ourPct !== null && o.windowPct !== null) return { text: o.ourPct < 1 ? `Follow-up: under 1 of the ${o.windowPct}%` : `Follow-up: about ${Math.round(o.ourPct)} of the ${o.windowPct}%`, warning: o.ourPct >= 10 };
  return o.tokens ? { text: `Follow-up ${tokenWords(o.tokens)} tokens in 5h`, warning: false } : null;
}

export function usageStats(records: readonly UsageRecord[], opts: {
  period: UsagePeriod; now: number; ctx: TipContext;
  window: MeterWindow | null;
  machineWindowCostUsd: number | null;
  autoTurnsPerHour?: number;
}): UsageStats {
  const { period, now, ctx } = opts;
  const autoTurnsPerHour = opts.autoTurnsPerHour ?? AUTO_TURNS_PER_HOUR;
  const firstMs = records.length ? Math.min(...records.map(r => Date.parse(r.at))) : null;
  const range = periodRange(period, now, opts.window?.resetsAt ?? null, firstMs);
  const inPeriod = records.filter(r => { const t = Date.parse(r.at); return t >= range.from && t < Math.min(range.to, now + 1); });
  const heldRows = inPeriod.filter(isHeld);
  const inRange = inPeriod.filter(r => !isHeld(r));
  const tokens = inRange.reduce((a, r) => a + tok(r), 0);
  const costs = inRange.map(r => r.costUsd).filter((v): v is number => v !== null);
  const by = new Map<Feature, UsageRecord[]>();
  for (const r of inRange) by.set(featureOf(r), [...(by.get(featureOf(r)) ?? []), r]);
  const features: FeatureLine[] = [...by.entries()].map(([feature, rs]): FeatureLine => {
    const t = rs.reduce((a, r) => a + tok(r), 0);
    const perModel = new Map<string, number>();
    for (const r of rs) if (r.model) perModel.set(modelWord(r.model), (perModel.get(modelWord(r.model)) ?? 0) + tok(r) + 1);
    const models = [...perModel.entries()].sort((a, b) => b[1] - a[1]).map(([m]) => m);
    const share = tokens ? t / tokens : 0;
    const c = rs.map(r => r.costUsd).filter((v): v is number => v !== null);
    const sw = switchOf(feature, ctx);
    const off = sw && !sw.on;
    return { feature, ...FEATURE_INFO[feature], tokens: t, calls: rs.length, unknown: rs.filter(r => !reported(r)).length, estimated: rs.filter(r => estimate(r) !== null).length,
      byItself: rs.filter(ranByItself).length, costUsd: c.length ? c.reduce((a, b) => a + b, 0) : null, uncosted: rs.length - c.length, share, models,
      heavy: share >= HEAVY_SHARE && t >= HEAVY_MIN_TOKENS, tip: null, switch: sw,
      offSince: off ? rs.reduce((a, r) => r.at > a ? r.at : a, rs[0]!.at) : null, workspaces: [] };
  }).map(line => {
    if (line.feature === "autosend") {
      const per = new Map<string, UsageRecord[]>();
      for (const r of by.get("autosend") ?? []) per.set(r.workspaceId ?? "", [...(per.get(r.workspaceId ?? "") ?? []), r]);
      line.workspaces = [...per.entries()].map(([id, rs]) => ({ id, title: ctx.workspaces[id]?.title ?? (id ? "A workspace no longer tracked" : "No workspace"), calls: rs.length,
        tokens: rs.reduce((a, r) => a + tok(r), 0), unknown: rs.filter(r => !reported(r)).length, enable_auto_sends: ctx.workspaces[id]?.enable_auto_sends ?? null }))
        .sort((a, b) => b.tokens - a.tokens || b.calls - a.calls);
    }
    // A feature that's off keeps its history row, with no tip: there is nothing cheaper than off.
    const wantsTip = line.heavy || line.feature === "autosend" && line.share >= 0.5;
    line.tip = wantsTip && !line.offSince ? tipFor(line.feature, ctx, line, autoTurnsPerHour) : null;
    return line;
  }).sort((a, b) => b.tokens - a.tokens || b.calls - a.calls);

  const n = Math.round((range.to - range.from) / range.bucketMs);
  const buckets: Bucket[] = Array.from({ length: n }, (_, i) => {
    const from = range.from + i * range.bucketMs;
    const rs = inRange.filter(r => { const t = Date.parse(r.at); return t >= from && t < from + range.bucketMs; });
    const per = new Map<Feature, number>();
    for (const r of rs) per.set(featureOf(r), (per.get(featureOf(r)) ?? 0) + tok(r));
    const top = [...per.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    return { from: new Date(from).toISOString(), tokens: rs.reduce((a, r) => a + tok(r), 0), top };
  });
  const step = period === "week" ? range.bucketMs : HOUR;
  const group = step / range.bucketMs;
  let busiest: UsageStats["busiest"] = null;
  for (let i = 0; i + group <= buckets.length; i += group) {
    const slice = buckets.slice(i, i + group); const t = slice.reduce((a, b) => a + b.tokens, 0);
    if (!t || (busiest && t <= busiest.tokens)) continue;
    const from = Date.parse(slice[0]!.from);
    const rs = inRange.filter(r => { const x = Date.parse(r.at); return x >= from && x < from + step; });
    const per = new Map<Feature, number>(); for (const r of rs) per.set(featureOf(r), (per.get(featureOf(r)) ?? 0) + 1);
    const feature = [...rs.reduce((m, r) => m.set(featureOf(r), (m.get(featureOf(r)) ?? 0) + tok(r)), new Map<Feature, number>()).entries()].sort((a, b) => b[1] - a[1])[0]![0];
    busiest = { from: new Date(from).toISOString(), to: new Date(from + step).toISOString(), tokens: t, feature, calls: per.get(feature) ?? 0 };
  }
  // Named only when it stands out, and never on a one- or two-bar week (a quiet install's "busiest" says nothing).
  if (busiest && (busiest.tokens < tokens / 3 || buckets.length < 3)) busiest = null;

  const limit = limitShare(records, now, opts.window, opts.machineWindowCostUsd);
  // The empty state: what will use tokens, in Settings -> Agents' own words (ROLE_COST, ROLE_INFO) where a job has them.
  const autoOn = Object.values(ctx.workspaces).filter(w => w.enable_auto_sends).length;
  const idle: UsageStats["idle"] = [
    ...(autoOn ? [{ feature: "autosend" as const, when: `As soon as one of the ${autoOn === 1 ? "workspace" : `${autoOn} workspaces`} with Auto-send on has failing checks, conflicts or review threads: a full turn of its agent each, at most ${autoTurnsPerHour} an hour.` }] : []),
    ...(ctx.on.ranker !== false && ROLE_COST.ranker ? [{ feature: "priority" as const, when: ROLE_COST.ranker }] : []),
    ...(ctx.on.summaries !== false && ROLE_COST.about ? [{ feature: "summaries" as const, when: ROLE_COST.about }] : []),
    ...(ctx.on.compass !== false && ctx.compassCadence && ctx.compassCadence !== "off" ? [{ feature: "compass" as const, when: `Reads your sources each workday morning and every ${ctx.compassCadence === "1h" ? "hour" : ctx.compassCadence.replace("h", " hours")} while the app is open.` }] : []),
    ...(ctx.on.overseer !== false ? [{ feature: "overseer" as const, when: ROLE_INFO.overseer.does }] : []),
  ];
  const first = firstMs === null ? null : new Date(firstMs).toISOString();
  const recordedSince = period === "week" && firstMs !== null && dayStart(firstMs) > dayStart(now) - 6 * DAY ? new Date(dayStart(firstMs)).toISOString() : null;
  return { period, from: new Date(range.from).toISOString(), to: new Date(range.to).toISOString(), tokens, calls: inRange.length, costUsd: costs.length ? costs.reduce((a, b) => a + b, 0) : null, uncosted: inRange.length - costs.length,
    unknown: inRange.filter(r => !reported(r)).length, byItself: inRange.filter(ranByItself).length,
    held: { ceiling: heldRows.filter(r => r.reason === "ceiling").length, usage: heldRows.filter(r => r.reason === "usage").length, paced: heldRows.filter(r => r.reason === "paced").length },
    limit, meter: opts.window, features, buckets, bucketMs: range.bucketMs, busiest, idle, first, recordedSince, now: new Date(now).toISOString(), ...dayRatio(records, now, period, firstMs), autoTurnsPerHour };
}

/** Today against the average full day before it, over up to 6 days; nothing until MIN_FULL_DAYS full days exist. */
function dayRatio(records: readonly UsageRecord[], now: number, period: UsagePeriod, firstMs: number | null): { vsAverage: number | null; averageDay: number | null } {
  if (period !== "today" || firstMs === null) return { vsAverage: null, averageDay: null };
  const today = dayStart(now);
  const full = Math.min(6, Math.floor((today - firstMs) / DAY));
  if (full < MIN_FULL_DAYS) return { vsAverage: null, averageDay: null };
  const from = today - full * DAY;
  const counted = records.filter(r => !isHeld(r));
  const before = counted.filter(r => { const t = Date.parse(r.at); return t >= from && t < today; }).reduce((a, r) => a + tok(r), 0) / full;
  const now_ = counted.filter(r => Date.parse(r.at) >= today && Date.parse(r.at) <= now).reduce((a, r) => a + tok(r), 0);
  return { vsAverage: before > 0 ? now_ / before : null, averageDay: before };
}

export function tokenWords(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1).replace(/\.0$/, "")}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}
export const pctWords = (p: number) => p < 1 && p > 0 ? "under 1%" : `${Math.round(p)}%`;
/** "$1.20 at API prices", with "for 3 of 5 calls" when some have no price (invariant 391): never a partial sum as the whole. */
export const priceWords = (usd: number | null, calls: number, uncosted = 0): string | null => {
  const c = costWords(usd); return c ? `${c} at API prices${uncosted ? ` for ${calls - uncosted} of ${calls} calls` : ""}` : null;
};
export const costWords = (usd: number | null) => usd === null ? null : usd < 0.01 ? "under $0.01" : `$${usd.toFixed(usd < 10 ? 2 : 0)}`;
const weekday = (iso: string) => dateText(new Date(iso), "en-US", { weekday: "long" });
export const clockWords = (iso: string) => dateText(new Date(iso), "en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });

export function headline(s: UsageStats): { big: string; line: string; tone: "ok" | "warning" } {
  const what = s.period === "window" ? "in this 5-hour window" : s.period === "today" ? "today" : s.recordedSince ? `since ${weekday(s.recordedSince)}` : "in the last 7 days";
  if (s.calls && !s.tokens) return { big: `${s.calls} model ${s.calls === 1 ? "call" : "calls"}`, line: `The provider didn't report tokens for ${s.calls === 1 ? "it" : "them"}, so there's no count to show.`, tone: "ok" };
  if (!s.calls) return { big: "Nothing yet", line: `Follow-up hasn't called a model ${what}.`, tone: "ok" };
  // Unpriced calls are left out of the share (invariant 391), so with any it is a floor and says so.
  if (s.limit && s.period === "window") return { big: s.limit.uncosted && s.limit.ourPct >= 1 ? `At least ${pctWords(s.limit.ourPct)} of your 5-hour limit` : s.limit.ourPct < 1 ? "Under 1% of your 5-hour limit" : `About ${pctWords(s.limit.ourPct)} of your 5-hour limit`, line: `${tokenWords(s.tokens)} tokens in ${s.calls} calls, ${selfWords(s)}. Your ${s.limit.account} meter is at ${s.limit.windowPct}%, so the other ${pctWords(s.limit.windowPct - s.limit.ourPct)} is your own agents.`, tone: s.limit.ourPct >= 10 ? "warning" : "ok" };
  const ratio = s.vsAverage !== null && s.vsAverage >= 1.5 ? ` That's ${s.vsAverage >= 10 ? Math.round(s.vsAverage) : s.vsAverage.toFixed(1)} times an average day this week.` : s.vsAverage !== null && s.vsAverage < 0.75 ? " Less than an average day this week." : "";
  return { big: `${tokenWords(s.tokens)} tokens`, line: `${s.calls} model calls ${what}, ${selfWords(s)}${priceWords(s.costUsd, s.calls, s.uncosted) ? ` · ${priceWords(s.costUsd, s.calls, s.uncosted)}` : ""}.${ratio}`, tone: s.vsAverage !== null && s.vsAverage >= 3 ? "warning" : "ok" };
}
/** "Recorded since Tuesday": a quiet install's 7 days, under the period control. */
export const recordedWords = (s: Pick<UsageStats, "recordedSince">) => s.recordedSince ? `Recorded since ${weekday(s.recordedSince)}` : null;

export function selfWords(s: { calls: number; byItself: number }): string {
  if (s.byItself === s.calls) return s.calls === 1 ? "on its own" : "all on their own";
  if (!s.byItself) return "all on your clicks";
  return `${s.byItself} on ${s.byItself === 1 ? "its" : "their"} own`;
}
export function heldLines(s: UsageStats): string[] {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  return [
    s.held.paced ? `Auto-send held ${n(s.held.paced, "repair", "repairs")} for a later hour: at most ${s.autoTurnsPerHour} start an hour, across every workspace.` : null,
    s.held.ceiling ? `Follow-up held back ${n(s.held.ceiling, "background call", "background calls")} to stay under its own hourly limit (${tokenWords(MODEL_CEILING.tokensPerHour)} tokens or ${MODEL_CEILING.callsPerHour} calls an hour). They run once there's room.` : null,
    s.held.usage ? `Follow-up held back ${n(s.held.usage, "call", "calls")} while an AI account was above ${USAGE_CEILING_PCT}% of a usage limit.` : null,
  ].filter((l): l is string => !!l);
}
export function shareHover(l: LimitShare): string {
  return `Weighted by API price, because limits count large models more than small ones: Follow-up's calls in this window cost ${costWords(l.ourCostUsd)} of the ${costWords(l.machineCostUsd)} every Claude call on this machine cost, so about ${pctWords(l.ourPct)} of the ${l.windowPct}% used.${l.uncosted ? ` ${l.uncosted} ${l.uncosted === 1 ? "call has" : "calls have"} no price and ${l.uncosted === 1 ? "isn't" : "aren't"} counted.` : ""}`;
}
export const lineTokens = (f: Pick<FeatureLine, "tokens" | "calls" | "unknown">) => f.unknown === f.calls ? "—" : tokenWords(f.tokens);
export const unknownWords = (f: Pick<FeatureLine, "calls" | "unknown" | "estimated">) => f.unknown ? f.unknown === f.calls ? "tokens not reported by the provider" : `${f.unknown} not reported by the provider`
  : f.estimated ? "counted from the ask's size" : null;
/** "Off · no background work since 14:02" (yesterday or earlier: the weekday). */
export function offWords(f: Pick<FeatureLine, "offSince">, now: string): string | null {
  if (!f.offSince) return null;
  const same = new Date(f.offSince).toDateString() === new Date(now).toDateString();
  return `Off · no background work since ${same ? clockWords(f.offSince) : weekday(f.offSince)}`;
}
export const SMALL_SHARE = 0.03;
