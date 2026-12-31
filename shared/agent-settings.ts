import { guardedProvider, TOOLS_OFF_REASONS } from "./provider-support";
import { toolsOffRowSchema } from "./tools-off";
import { z } from "zod";
import { waitStatusSchema } from "./wait";
import { NEW_NAME, NEW_WORK } from "./new-name";
import { NAME_CHARS, NAME_WORDS } from "./rename";
import { lazySchema } from "./lazy-schema";
import { landedSettingsSchema, releaseSourceSchema, type LandedSettingsFile } from "./landed-closes";
import { wordsIn } from "./words";

/**
 * Which agent each of Follow-up's special roles uses (Settings -> Agents), kept in `agents.json` next to state.json.
 *
 * - `about`: Summaries, a one-shot job (server/ai-jobs.ts).
 * - `ranker`: AI priority, the ranker behind Home's Priority sort, a one-shot job.
 * - `overseer`: the long-lived Overseer agent in Paseo.
 * - `recovery`: the agent Follow-up starts to rebuild a workspace's tracking; "Same as main agent" by default.
 * - `dispatch`: "Dispatch", the agent Dispatch starts for an action without its own; "Same as the Overseer" by default.
 *
 * Every entry is optional and parsed on its own: a missing or invalid entry (or field) falls back to today's default,
 * so nothing changes for anyone who never opens the screen.
 */

export const AGENT_ROLES = ["about", "overseer", "recovery", "ranker", "dispatch"] as const;
export type AgentRole = typeof AGENT_ROLES[number];
/**
 * One-shot jobs run on any Paseo provider. Claude, Codex and Pi run through their own headless CLI (server/ai-jobs.ts);
 * every other provider runs the job as a short-lived hidden agent (server/job-agent.ts).
 */
export const CLI_JOB_PROVIDERS = ["claude", "codex", "pi"] as const;
export const isJobRole = (role: AgentRole) => role === "about" || role === "ranker";
/**
 * Whether Follow-up can take every tool away from a job on this provider (shared/provider-support.ts providerCaps:
 * Claude under the job guard, Codex in its read-only sandbox, Pi with no tools, OpenCode with every permission denied).
 * On any other a job that reads words someone else wrote doesn't run (a-job-that-reads-outside-content-can-only-read).
 */
export { guardedProvider };
/**
 * A job whose whole work reads words other people wrote (AI priority), so it runs only on a guarded provider: it's never
 * recommended on any other, and with no guarded provider available its row says so and shows it off.
 */
export const needsGuard = (role: AgentRole) => role === "ranker";
/** The roles that can copy another agent: recovery (the workspace's main agent) and dispatch (the Overseer). */
export const hasSame = (role: AgentRole) => role === "recovery" || role === "dispatch";
/** What a role's "same" copies, in the picker's words. */
export const SAME_LABEL: Partial<Record<AgentRole, string>> = { recovery: "Same as main agent", dispatch: "Same as the Assistant" };

const name = lazySchema(() => z.string().trim().min(1).max(120).regex(/^[\w.:@/[\]-]+$/));
/** What the developer saved for one role. `model: null` means the provider's default; `same` is recovery and dispatch only. */
export const savedRoleSchema = lazySchema(() => z.object({
  provider: name.optional(),
  model: name.nullable().optional(),
  thinking: name.nullable().optional(),
  mode: name.nullable().optional(),
  same: z.boolean().optional(),
  dailyCap: z.number().int().min(0).max(500).optional(),
  maxPromptChars: z.number().int().min(4000).max(200_000).optional(),
  cadenceMinutes: z.number().int().min(5).max(24 * 60).optional(),
  /** Summaries only: Rename title with AI's longest name, in words (issue keys not counted) and characters. */
  renameWords: z.number().int().min(NAME_WORDS.min).max(NAME_WORDS.max).optional(),
  renameChars: z.number().int().min(NAME_CHARS.min).max(NAME_CHARS.max).optional(),
}));
export type SavedRole = z.infer<typeof savedRoleSchema>;
/** `enable_wait`: Wait for background jobs (shared/wait.ts); absent means on. */
/** `enable_outside_runs`: Show Progress runs (docs/outside-runs.md); absent means on. */
/** `enable_coordination_tips`: Coordination tips (docs/coordination.md); absent means on. */
/** `enable_task_links`: Hand-offs link their task (shared/task-links.ts); absent means on. */
/** `enable_task_movers`: What moves a task (shared/task-movers.ts); absent means on. */
/** `enable_turn_dispositions`: a request with no task gets one turn-end line (shared/turn-checks.mjs developerAsk); absent means on. */
/** `enable_parked_wakes`: Parked work names its wake (shared/parked.ts); absent means on. */
/** `turn_dispositions` (every-developer-turn-has-a-disposition): its dry run, on by default (the line is logged for the
 * shadow, never said); only what differs from the default is saved. */
export const turnDispositionSettingsSchema = lazySchema(() => z.strictObject({ dry_run: z.boolean().optional() }));
export type TurnDispositionSettingsFile = z.infer<typeof turnDispositionSettingsSchema>;
export const turnDispositionSettings = (file: TurnDispositionSettingsFile | undefined | null) => ({ dryRun: file?.dry_run ?? true });
/** `task_updates` (the-task-is-the-report, shared/task-updates.ts): its dry run, on by default (every text is logged, nothing
 * is said); only what differs from the default is saved. `enable_task_updates`: absent means on. */
export const taskUpdateSettingsSchema = lazySchema(() => z.strictObject({ dry_run: z.boolean().optional() }));
export type TaskUpdateSettingsFile = z.infer<typeof taskUpdateSettingsSchema>;
export const taskUpdateSettings = (file: TaskUpdateSettingsFile | undefined | null) => ({ dryRun: file?.dry_run ?? true });
/** `parked_wakes` (a-waiting-task-wakes-its-own-agent, shared/wait-wakes.ts): its dry run, on by default (every message is
 * logged, none is sent); only what differs from the default is saved. */
export const parkedWakeSettingsSchema = taskUpdateSettingsSchema;
export type ParkedWakeSettingsFile = TaskUpdateSettingsFile;
export const parkedWakeSettings = taskUpdateSettings;
/** `outdated_asks` (an-ask-closes-only-on-a-fact, shared/outdated-closes.ts): its dry run, off by default (on, what it would
 * close or ask about again is only logged); only what differs from the default is saved. */
export const outdatedAskSettingsSchema = lazySchema(() => z.strictObject({ dry_run: z.boolean().optional() }));
export type OutdatedAskSettingsFile = z.infer<typeof outdatedAskSettingsSchema>;
export const outdatedAskSettings = (file: OutdatedAskSettingsFile | undefined | null) => ({ dryRun: file?.dry_run ?? false });
/** `landed_closes`: landed work closes itself (shared/landed-closes.ts): dry run, settle time and release sources, only what differs from the defaults. */
/** `agent_messages_per_hour`: the load threshold (docs/coordination.md section 3); absent means LOAD.agentMessagesPerHour. */
export type AgentSettingsFile = { version: 1; roles: Partial<Record<AgentRole, SavedRole>>; enable_wait?: boolean; enable_outside_runs?: boolean; enable_keep_tasks?: boolean; enable_coordination_tips?: boolean; enable_task_links?: boolean; enable_task_movers?: boolean; enable_task_nudges?: boolean; enable_landed_closes?: boolean; enable_turn_dispositions?: boolean; enable_parked_wakes?: boolean; enable_task_updates?: boolean; task_updates?: TaskUpdateSettingsFile; parked_wakes?: ParkedWakeSettingsFile; outdated_asks?: OutdatedAskSettingsFile; landed_closes?: LandedSettingsFile; turn_dispositions?: TurnDispositionSettingsFile; agent_messages_per_hour?: number };
/** The load threshold's bounds: whole turns an hour. */
export const agentMessagesPerHourSchema = lazySchema(() => z.number().int().min(1).max(200));
export const EMPTY_AGENT_SETTINGS: AgentSettingsFile = { version: 1, roles: {} };

/** A role as used: every field filled in. `model: null` is the provider's default (for the Overseer: the newest Opus). */
export type RoleConfig = {
  role: AgentRole;
  provider: string;
  model: string | null;
  thinking: string | null;
  /** Paseo agents only (overseer, recovery, dispatch). */
  mode: string | null;
  /** Recovery: copy the main agent's provider, model, mode and thinking. Dispatch: copy the Overseer's. */
  same: boolean;
  /** Jobs only. */
  dailyCap: number | null;
  maxPromptChars: number | null;
  cadenceMinutes: number | null;
  /** Summaries only: Rename title with AI's name limits (shared/rename.ts nameLimits). */
  renameWords: number | null;
  renameChars: number | null;
  /** True when nothing saved differs from the default. */
  isDefault: boolean;
};

export const ROLE_DEFAULTS: Record<AgentRole, Omit<RoleConfig, "role" | "isDefault">> = {
  about: { provider: "claude", model: "haiku", thinking: null, mode: null, same: false, dailyCap: 60, maxPromptChars: 40_000, cadenceMinutes: null, renameWords: NAME_WORDS.default, renameChars: NAME_CHARS.default },
  overseer: { provider: "claude", model: null, thinking: null, mode: "bypassPermissions", same: false, dailyCap: null, maxPromptChars: null, cadenceMinutes: null, renameWords: null, renameChars: null },
  recovery: { provider: "claude", model: null, thinking: null, mode: "bypassPermissions", same: true, dailyCap: null, maxPromptChars: null, cadenceMinutes: null, renameWords: null, renameChars: null },
  ranker: { provider: "claude", model: "sonnet", thinking: null, mode: null, same: false, dailyCap: 24, maxPromptChars: 120_000, cadenceMinutes: 60, renameWords: null, renameChars: null },
  dispatch: { provider: "claude", model: null, thinking: null, mode: "bypassPermissions", same: true, dailyCap: null, maxPromptChars: null, cadenceMinutes: null, renameWords: null, renameChars: null },
};

/** Each job's name and what it does: the one copy setup's step, Settings -> Agents and agent tools share. */
export const ROLE_INFO: Record<AgentRole, { title: string; does: string }> = {
  about: { title: "Summaries", does: "One line under each workspace's title, saying what it's for." },
  overseer: { title: "Assistant", does: "Answers you about everything here, once you start it on Home." },
  recovery: { title: "Recovery", does: "Rebuilds a lost workspace, when you ask." },
  ranker: { title: "AI priority", does: "Puts Home in order, from the sources you connect." },
  dispatch: { title: NEW_WORK, does: "Starts the work you ask for, unless an action picks its own agent." },
};

/**
 * What a job costs, in plain words (off-means-fully-off: setup and Settings -> Agents say it beside the switch). Jobs only;
 * the Paseo agents start on a click and cost what that agent's turns cost.
 */
export const ROLE_COST: Partial<Record<AgentRole, string>> = {
  about: "Up to 6 short calls an hour and 60 a day, for workspaces in Needs you or that you open.",
  ranker: "About one call an hour on workdays, only when what it reads changed. At most 24 a day.",
};

/** Reads the file leniently: anything unreadable becomes empty, each role and field is checked on its own. */
export function parseAgentSettings(raw: unknown): { file: AgentSettingsFile; invalid: AgentRole[] } {
  const roles: AgentSettingsFile["roles"] = {};
  const invalid: AgentRole[] = [];
  const source = raw && typeof raw === "object" && (raw as { roles?: unknown }).roles && typeof (raw as { roles: unknown }).roles === "object" ? (raw as { roles: Record<string, unknown> }).roles : {};
  for (const role of AGENT_ROLES) {
    const entry = source[role];
    if (entry === undefined) continue;
    if (!entry || typeof entry !== "object") { invalid.push(role); continue; }
    const kept: SavedRole = {};
    let bad = false;
    for (const [key, value] of Object.entries(entry as Record<string, unknown>)) {
      const field = (savedRoleSchema.shape as Record<string, z.ZodType>)[key];
      if (!field) continue;
      const parsed = field.safeParse(value);
      if (parsed.success) Object.assign(kept, { [key]: parsed.data }); else bad = true;
    }
    if (bad) invalid.push(role);
    if (Object.keys(kept).length) roles[role] = kept;
  }
  const wait = raw && typeof raw === "object" ? (raw as { enable_wait?: unknown }).enable_wait : undefined;
  const outside = raw && typeof raw === "object" ? (raw as { enable_outside_runs?: unknown }).enable_outside_runs : undefined;
  const keepTasks = raw && typeof raw === "object" ? (raw as { enable_keep_tasks?: unknown }).enable_keep_tasks : undefined;
  const tips = raw && typeof raw === "object" ? (raw as { enable_coordination_tips?: unknown }).enable_coordination_tips : undefined;
  const links = raw && typeof raw === "object" ? (raw as { enable_task_links?: unknown }).enable_task_links : undefined;
  const movers = raw && typeof raw === "object" ? (raw as { enable_task_movers?: unknown }).enable_task_movers : undefined;
  const taskNudges = raw && typeof raw === "object" ? (raw as { enable_task_nudges?: unknown }).enable_task_nudges : undefined;
  const landedOn = raw && typeof raw === "object" ? (raw as { enable_landed_closes?: unknown }).enable_landed_closes : undefined;
  const dispositions = raw && typeof raw === "object" ? (raw as { enable_turn_dispositions?: unknown }).enable_turn_dispositions : undefined;
  const parked = raw && typeof raw === "object" ? (raw as { enable_parked_wakes?: unknown }).enable_parked_wakes : undefined;
  const updatesOn = raw && typeof raw === "object" ? (raw as { enable_task_updates?: unknown }).enable_task_updates : undefined;
  const updates = taskUpdateSettingsSchema.safeParse(raw && typeof raw === "object" ? (raw as { task_updates?: unknown }).task_updates : undefined);
  const outdated = outdatedAskSettingsSchema.safeParse(raw && typeof raw === "object" ? (raw as { outdated_asks?: unknown }).outdated_asks : undefined);
  const wakes = parkedWakeSettingsSchema.safeParse(raw && typeof raw === "object" ? (raw as { parked_wakes?: unknown }).parked_wakes : undefined);
  const landed = landedSettingsSchema.safeParse(raw && typeof raw === "object" ? (raw as { landed_closes?: unknown }).landed_closes : undefined);
  const turnDisp = turnDispositionSettingsSchema.safeParse(raw && typeof raw === "object" ? (raw as { turn_dispositions?: unknown }).turn_dispositions : undefined);
  const perHour = agentMessagesPerHourSchema.safeParse(raw && typeof raw === "object" ? (raw as { agent_messages_per_hour?: unknown }).agent_messages_per_hour : undefined);
  return { file: { version: 1, roles, ...(typeof wait === "boolean" ? { enable_wait: wait } : {}), ...(typeof outside === "boolean" ? { enable_outside_runs: outside } : {}), ...(typeof keepTasks === "boolean" ? { enable_keep_tasks: keepTasks } : {}), ...(typeof tips === "boolean" ? { enable_coordination_tips: tips } : {}), ...(typeof links === "boolean" ? { enable_task_links: links } : {}), ...(typeof movers === "boolean" ? { enable_task_movers: movers } : {}), ...(typeof taskNudges === "boolean" ? { enable_task_nudges: taskNudges } : {}), ...(typeof landedOn === "boolean" ? { enable_landed_closes: landedOn } : {}), ...(typeof dispositions === "boolean" ? { enable_turn_dispositions: dispositions } : {}), ...(typeof parked === "boolean" ? { enable_parked_wakes: parked } : {}), ...(typeof updatesOn === "boolean" ? { enable_task_updates: updatesOn } : {}), ...(outdated.success && outdated.data ? { outdated_asks: outdated.data } : {}), ...(updates.success && updates.data && Object.keys(updates.data).length ? { task_updates: updates.data } : {}), ...(wakes.success && wakes.data && Object.keys(wakes.data).length ? { parked_wakes: wakes.data } : {}), ...(landed.success && landed.data && Object.keys(landed.data).length ? { landed_closes: landed.data } : {}), ...(turnDisp.success && turnDisp.data && Object.keys(turnDisp.data).length ? { turn_dispositions: turnDisp.data } : {}), ...(perHour.success ? { agent_messages_per_hour: perHour.data } : {}) }, invalid };
}

/** The role as used. A provider that changed without a model drops the old model, thinking and mode. */
export function resolveRole(file: AgentSettingsFile | null | undefined, role: AgentRole): RoleConfig {
  const base = ROLE_DEFAULTS[role];
  const saved = file?.roles?.[role] ?? {};
  const provider = saved.provider ?? base.provider;
  const sameProvider = provider === base.provider;
  const pick = <K extends "model" | "thinking" | "mode">(key: K) => saved[key] !== undefined ? saved[key] ?? null : sameProvider ? base[key] : null;
  const jobs = isJobRole(role);
  const out: RoleConfig = {
    role, provider, model: pick("model"), thinking: pick("thinking"),
    mode: jobs ? null : pick("mode") ?? (sameProvider ? base.mode : null),
    same: hasSame(role) ? saved.same ?? base.same : false,
    dailyCap: jobs ? saved.dailyCap ?? base.dailyCap : null,
    maxPromptChars: jobs ? saved.maxPromptChars ?? base.maxPromptChars : null,
    cadenceMinutes: role === "ranker" ? saved.cadenceMinutes ?? base.cadenceMinutes : null,
    renameWords: role === "about" ? saved.renameWords ?? base.renameWords : null,
    renameChars: role === "about" ? saved.renameChars ?? base.renameChars : null,
    isDefault: false,
  };
  out.isDefault = (["provider", "model", "thinking", "mode", "same", "dailyCap", "maxPromptChars", "cadenceMinutes", "renameWords", "renameChars"] as const).every(k => out[k] === base[k]);
  return out;
}



const PROVIDER_NAMES: Record<string, string> = { claude: "Claude", codex: "Codex", opencode: "OpenCode", copilot: "Copilot" };
const titleWord = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const providerName = (id: string, label?: string | null) => label || PROVIDER_NAMES[id] || titleWord(id);
/** "haiku" -> "Haiku", "claude-opus-5-5" -> "Opus 5.5", "gpt-6-luna" -> "GPT-6-Luna" (catalog labels win when known). */
export function modelName(model: string | null, label?: string | null): string {
  if (label) return label;
  if (!model) return "Default";
  const claude = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d+))?/.exec(model);
  if (claude) return `${titleWord(claude[1])} ${claude[2]}${claude[3] ? `.${claude[3]}` : ""}`;
  if (/^gpt-/i.test(model)) return model.replace(/^gpt/i, "GPT").split("-").map((p, i) => i === 0 ? p : titleWord(p)).join("-");
  return titleWord(model);
}
/** "Claude · Haiku", "Same as main agent", "Codex · GPT-6-Luna · low". */
export function roleSummary(c: RoleConfig, labels?: { provider?: string | null; model?: string | null; thinking?: string | null }): string {
  if (hasSame(c.role) && c.same) return SAME_LABEL[c.role]!;
  const parts = [providerName(c.provider, labels?.provider), c.model || (c.role !== "overseer" && c.role !== "dispatch") || c.provider !== "claude" ? modelName(c.model, labels?.model) : "Newest Opus"];
  if (c.thinking) parts.push(labels?.thinking ?? c.thinking);
  return parts.join(" · ");
}

/** What the Settings screen gets from the live provider catalog. */
export type CatalogModel = { id: string; label: string; isDefault: boolean; description?: string; thinking: { id: string; label: string; isDefault: boolean }[] };
export type CatalogProvider = { id: string; label: string; available: boolean; reason: string | null; models: CatalogModel[]; modes: { id: string; label: string; tier?: string; unattended?: boolean }[]; defaultMode: string | null; acp?: boolean; base?: string };
export type Catalog = { providers: CatalogProvider[]; error: string | null; fetchedAt: string | null };
/** Paseo's reasons for a provider that isn't there at all; any other reason means it's there and hasn't answered yet. */
const ABSENT = /not installed|turned off|disabled|not found|doesn't have/i;
/**
 * A provider Paseo hasn't settled on: still loading, or installed but not answering yet (a slow start, a timeout).
 * Unknown is not off, so nothing says it's missing while it settles (setup's checks and its Helper agents step alike).
 */
export const providerSettling = (p: { available: boolean; reason: string | null }) => !p.available && (p.reason === "Still loading" || (!!p.reason && !ABSENT.test(p.reason)));

export const roleConfigSchema = lazySchema(() => z.object({
  role: z.enum(AGENT_ROLES), provider: z.string(), model: z.string().nullable(), thinking: z.string().nullable(), mode: z.string().nullable(), same: z.boolean(),
  dailyCap: z.number().nullable(), maxPromptChars: z.number().nullable(), cadenceMinutes: z.number().nullable(),
  // Optional so an older worker's reply still parses.
  renameWords: z.number().nullable().default(null), renameChars: z.number().nullable().default(null), isDefault: z.boolean(),
}));
const catalogModelSchema = lazySchema(() => z.object({ id: z.string(), label: z.string(), isDefault: z.boolean(), description: z.string().optional(), thinking: z.array(z.object({ id: z.string(), label: z.string(), isDefault: z.boolean() })) }));
export const catalogSchema = lazySchema(() => z.object({
  providers: z.array(z.object({ id: z.string(), label: z.string(), available: z.boolean(), reason: z.string().nullable(), models: z.array(catalogModelSchema), modes: z.array(z.object({ id: z.string(), label: z.string(), tier: z.string().optional(), unattended: z.boolean().optional() })), defaultMode: z.string().nullable(), acp: z.boolean().optional(), base: z.string().optional(), blockedTools: z.union([z.array(z.string()), z.literal("all")]).optional(), toolsWhy: z.object({ reasons: z.array(z.enum(TOOLS_OFF_REASONS)), sure: z.boolean() }).optional() })),
  error: z.string().nullable(), fetchedAt: z.string().nullable(),
}));
/** Settings -> Agents: every role as used, which saved entries were invalid, and (when asked) the live catalog. */
export const agentSettingsViewSchema = lazySchema(() => z.object({
  roles: z.array(roleConfigSchema.extend({ summary: z.string() })),
  invalid: z.array(z.enum(AGENT_ROLES)),
  catalog: catalogSchema.nullable(),
  /**
   * The lines Settings -> Agents draws under the rows (shared/provider-support.ts providerNotes): what a provider can't
   * do, and what Paseo's tool policy blocks there. Only with the catalog; optional so an older worker's reply parses.
   */
  notes: z.array(z.string()).optional(),
  /** Wait for background jobs; optional so an older worker's reply still parses. */
  wait: waitStatusSchema.optional(),
  /**
   * Show Progress runs (docs/outside-runs.md): the switch, whether a Progress file was seen on this host (the row shows
   * only then), why the reader stopped (a format it doesn't know), whether only the answered-in-Progress check is off,
   * and Progress's own question mode for the Questions line. Optional so an older worker's reply still parses.
   */
  outsideRuns: z.object({ plugin: z.string().default("Progress"), enabled: z.boolean(), seen: z.boolean(), unknownFormat: z.string().nullable(), answersUnknown: z.boolean(), ownerQuestionMode: z.enum(["stop", "work-around", "keep-building"]) }).optional(),
  /**
   * Providers whose last session got none of Follow-up's tools, newest first, with why and the `notices_seen` key that
   * closes Home's notice and the chat card (shared/tools-off.ts). Optional so an older worker's reply still parses.
   */
  toolsOff: z.array(toolsOffRowSchema).optional(),
  /** Agent-started turns an hour from which the main agent's load speaks (docs/coordination.md section 3); set_agent_setting `agent_messages_per_hour`. */
  agentMessagesPerHour: z.number().optional(),
  /** Landed work closes itself: dry run (on by default: logged, nothing closed), the settle time, the release sources and the log; set_agent_setting `landed_closes`. */
  landedCloses: z.object({ dryRun: z.boolean(), settleHours: z.number(), releaseSources: z.array(releaseSourceSchema), log: z.string() }).optional(),
  /** A request with no task: dry run (on by default: logged for the shadow, nothing said) and its log; set_agent_setting `turn_dispositions`. */
  turnDispositions: z.object({ dryRun: z.boolean(), log: z.string() }).optional(),
  /** Task updates heard together: dry run (on by default: logged, nothing said) and its log; set_agent_setting `task_updates`. */
  taskUpdates: z.object({ dryRun: z.boolean(), log: z.string() }).optional(),
  /** A waiting task wakes its own agent: dry run (on by default: logged, nothing sent) and its log; set_agent_setting `parked_wakes`. */
  parkedWakes: z.object({ dryRun: z.boolean(), log: z.string() }).optional(),
  /** Outdated asks: dry run (off by default; on: logged, nothing closed or moved) and its log; set_agent_setting `outdated_asks`. */
  outdatedAsks: z.object({ dryRun: z.boolean(), log: z.string() }).optional(),
}));
export type AgentSettingsView = z.infer<typeof agentSettingsViewSchema>;

/** Display labels for a role from the catalog, when it has them ("Opus 5.5" instead of "claude-opus-5-5"). */
export function labelsFor(c: RoleConfig, catalog: Catalog | null | undefined): { provider?: string; model?: string; thinking?: string } {
  const p = catalog?.providers.find(x => x.id === c.provider);
  if (!p) return {};
  const m = c.model ? p.models.find(x => x.id === c.model) : null;
  const t = c.thinking ? m?.thinking.find(x => x.id === c.thinking) : null;
  return { provider: p.label, ...(m ? { model: m.label } : {}), ...(t ? { thinking: t.label } : {}) };
}

/** A one-off agent pick (Dispatch's Agent chip, an action's agent, start_workspace's provider/model/thinking). */
export type AgentPick = { provider?: string; model?: string; mode?: string; thinking?: string };
const loose = (s: string) => wordsIn(s).join("");
const named = <T extends { id: string; label: string }>(list: readonly T[], want: string): T | undefined =>
  list.find(x => x.id === want) ?? list.find(x => x.label === want) ?? (loose(want) ? list.find(x => loose(x.id) === loose(want) || loose(x.label) === loose(want)) : undefined);
const some = (list: readonly { id: string; label: string }[]) => list.slice(0, 8).map(x => x.label && x.label !== x.id ? `${x.label} (${x.id})` : x.id).join(", ");

/**
 * The one check of an agent pick against Paseo's catalog (invariant 369): the provider, model and thinking level each
 * by its id or its label in any spelling ("Opus 5.5", "extra high"), handed back as ids, or the reason it can't run
 * here, naming what can. "provider/model" in `model` names both. `base`: the agent the pick overrides (the action's
 * own, else New's default), so a partial pick keeps the configured rest: thinking alone keeps the provider and model,
 * a model of the same provider keeps its mode and thinking (dropping a thinking level the new model lacks), and only a
 * change of provider (named, or a model only another provider has) starts from what the pick says. Without a base a
 * model alone finds its one provider. Unknown is not off: no catalog (not read, or a read that failed) still lays the
 * pick over the base and passes it through, and Paseo decides when the agent starts.
 */
export function resolveAgentPick(pick: AgentPick, catalog: Catalog | null | undefined, base?: AgentPick | null): { pick: AgentPick; refusal: string | null } {
  let out: AgentPick = { ...pick };
  if (out.model?.includes("/") && !out.provider) { const [p, ...m] = out.model.split("/"); out.provider = p; out.model = m.join("/"); }
  const providers = catalog && !catalog.error ? catalog.providers : [];
  const inherited = new Set<keyof AgentPick>();
  if (base?.provider && (out.provider || out.model || out.thinking || out.mode)) {
    const baseProvider = named(providers, base.provider);
    const sameProvider = out.provider ? (named(providers, out.provider)?.id ?? out.provider) === (baseProvider?.id ?? base.provider)
      : !out.model || !providers.length || !baseProvider || !!named(baseProvider.models, out.model) || !providers.some(p => named(p.models, out.model!));
    if (sameProvider) {
      const laid: AgentPick = { provider: base.provider };
      for (const k of ["model", "mode", "thinking"] as const) {
        if (out[k]) laid[k] = out[k];
        // A new model keeps the configured mode; its thinking only if that model offers it (checked below).
        else if (base[k] && (k !== "model" || !out.model)) { laid[k] = base[k]; inherited.add(k); }
      }
      out = laid;
    }
  }
  if (!providers.length || (!out.provider && !out.model && !out.thinking)) return { pick: out, refusal: null };
  let provider = out.provider ? named(providers, out.provider) : undefined;
  if (out.provider && !provider) return { pick: out, refusal: `No agent provider "${out.provider}" here. Providers: ${some(providers)}.` };
  if (!provider && out.model) {
    const has = providers.filter(p => named(p.models, out.model!));
    if (has.length !== 1) return { pick: out, refusal: has.length ? `"${out.model}" is a model of ${has.map(p => p.label).join(" and ")}; give provider too.` : `No model "${out.model}" here. Give provider and model (agent_settings lists them).` };
    provider = has[0];
  }
  if (!provider) return { pick: out, refusal: "Give provider with thinking (agent_settings lists them)." };
  out.provider = provider.id;
  if (!provider.available && !providerSettling(provider)) return { pick: out, refusal: `${provider.label} isn't available here${provider.reason ? `: ${provider.reason}` : ""}.` };
  let model = out.model ? named(provider.models, out.model) : provider.models.find(m => m.isDefault) ?? provider.models[0];
  // A configured model the catalog no longer lists isn't the pick's fault: the provider's default stands in.
  if (out.model && !model && inherited.has("model")) { delete out.model; model = provider.models.find(m => m.isDefault) ?? provider.models[0]; }
  if (out.model && !model) return { pick: out, refusal: provider.models.length ? `${provider.label} has no model "${out.model}". Models: ${some(provider.models)}.` : null };
  if (out.model && model) out.model = model.id;
  if (out.thinking) {
    const level = model ? named(model.thinking, out.thinking) : undefined;
    if (level) out.thinking = level.id;
    else if (inherited.has("thinking")) delete out.thinking;
    else return { pick: out, refusal: model?.thinking.length ? `${model.label} has no thinking level "${out.thinking}". Levels: ${some(model.thinking)}.` : `${model?.label ?? provider.label} has no thinking levels.` };
  }
  return { pick: out, refusal: null };
}
