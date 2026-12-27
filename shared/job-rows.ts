import { providerSettling, EMPTY_AGENT_SETTINGS, ROLE_DEFAULTS, guardedProvider, needsGuard, ROLE_INFO, ROLE_COST, SAME_LABEL, hasSame, isJobRole, labelsFor, resolveRole, roleSummary, type AgentRole, type AgentSettingsView, type Catalog, type RoleConfig, type SavedRole } from "./agent-settings";
import { ROLE_NEED, isRecommended, recommend, type Recommendation } from "./recommend";
import { guardAction } from "./provider-support";
import { NEW_NAME } from "./new-name";

/**
 * One job row, as Settings → Agents shows it (client/job-rows.tsx renders it).
 * Everything a row says comes from here (tests/job-rows.test.ts).
 */
export const SETTINGS_ORDER: readonly AgentRole[] = ["overseer", "ranker", "about", "dispatch", "recovery"];

type RoleView = AgentSettingsView["roles"][number];
export type JobRowModel = {
  role: AgentRole;
  title: string;
  does: string;
  /** What it costs in model calls (ROLE_COST), jobs only; null for the Paseo agents. */
  cost: string | null;
  need: string;
  /** What the job uses now: "Codex · GPT-6-Luna · Low". */
  pick: string;
  recommended: boolean;
  rec: Recommendation | null;
  /** The recommendation's own label, when there is one and it differs. */
  recPick: string | null;
  /** Under the need line: amber when the saved provider can't run, muted when it only differs. */
  notice: { tone: "warning" | "muted"; text: string } | null;
  /** Said after the need line while the job is on the provider-default fallback. */
  hint: string | null;
  /** No available provider can run this job (needsGuard): the row shows it off, with the notice saying why. */
  blocked: boolean;
};

/** The provider each Paseo agent role switches to without prompting. */
export const NO_PROMPT_MODE: Record<string, string> = { claude: "bypassPermissions", codex: "full-access" };

const WONT_RUN: Record<AgentRole, string> = {
  about: "this won't run", ranker: "this won't run", overseer: "the Assistant can't start", recovery: "recovery agents won't start", dispatch: `${NEW_NAME} can't start work`,
};

/** A recommendation's label, in the same words as a saved pick. */
export function recLabel(rec: Recommendation, catalog: Catalog | null | undefined): string | null {
  if (rec.same) return SAME_LABEL[rec.role] ?? "Same as main agent";
  if (!rec.provider) return null;
  const config: RoleConfig = { role: rec.role, provider: rec.provider, model: rec.model, thinking: rec.thinking, mode: null, same: false, dailyCap: null, maxPromptChars: null, cadenceMinutes: null, renameWords: null, renameChars: null, isDefault: false };
  const label = roleSummary(config, labelsFor(config, catalog));
  // A fallback pick is the provider's own default model: say which, when the catalog knows.
  if (!rec.model && !((rec.role === "overseer" || rec.role === "dispatch") && rec.provider === "claude")) {
    const d = catalog?.providers.find(p => p.id === rec.provider)?.models.find(m => m.isDefault);
    if (d) return label.replace(/Default$/, `Default (${d.label})`);
  }
  return label;
}

/** A row's content. `catalog` null or empty: nothing is known yet, so no recommendation and no warnings. */
export function jobRow(r: RoleView, catalog: Catalog | null | undefined): JobRowModel {
  const role = r.role;
  const providers = catalog?.providers ?? [];
  // A provider Paseo is still loading (or hasn't reached yet) makes the whole catalog unknown, and unknown is not off: no "can't run" yet.
  const known = providers.length > 0 && !catalog?.error && !stillLoading(catalog);
  const rec = known ? recommend(role, providers) : null;
  const usable = rec && rec.source !== "none" ? rec : null;
  const recommended = !!usable && isRecommended(r, usable);
  const recPick = usable && !recommended ? recLabel(usable, catalog) : null;
  const current = providers.find(p => p.id === r.provider);
  const broken = known && !r.same && !current?.available;
  let notice: JobRowModel["notice"] = null;
  const title = ROLE_INFO[role].title;
  const blocked = known && needsGuard(role) && !providers.some(p => p.available && guardedProvider(p.base ?? p.id));
  if (blocked) {
    notice = { tone: "warning", text: `${title} reads other people's messages, so it runs only where Follow-up can keep it read-only. ${guardAction(providers)} to use it.` };
  } else if (broken) {
    const name = current?.label ?? roleSummary(r).split(" · ")[0];
    notice = { tone: "warning", text: `${name} isn't available here, so ${WONT_RUN[role]}.${recPick ? ` Recommended: ${recPick}.` : ""}` };
  } else if (known && needsGuard(role) && !r.same && !guardedProvider(current?.base ?? r.provider)) {
    notice = { tone: "warning", text: `${title} reads other people's messages, so it runs only where Follow-up can keep it read-only.${recPick ? ` Recommended: ${recPick}.` : ""}` };
  } else if (recPick) notice = { tone: "muted", text: `Recommended: ${recPick}` };
  return {
    role, title: ROLE_INFO[role].title, does: ROLE_INFO[role].does, cost: ROLE_COST[role] ?? null, need: ROLE_NEED[role],
    // A blocked job shows no pick it can't run on (never a provider the developer lacks), only that nothing here runs it.
    pick: blocked ? "No provider here can run it" : r.summary, recommended, rec: usable, recPick, notice,
    hint: recommended && usable?.source === "fallback" ? usable.hint : null, blocked,
  };
}

/**
 * What Use recommended saves for one job: provider, model and effort only. Limits and schedule stay as they are
 * (Reset to defaults in the row's More does that). The permissions mode moves only when the provider does, to that
 * provider's no-prompt mode, since a mode from another provider doesn't apply.
 */
export function recommendedEntry(r: RoleView, rec: Recommendation): SavedRole {
  const keep: SavedRole = {
    ...(r.dailyCap !== null ? { dailyCap: r.dailyCap } : {}), ...(r.maxPromptChars !== null ? { maxPromptChars: r.maxPromptChars } : {}),
    ...(r.cadenceMinutes !== null ? { cadenceMinutes: r.cadenceMinutes } : {}),
    ...(r.renameWords !== null ? { renameWords: r.renameWords } : {}), ...(r.renameChars !== null ? { renameChars: r.renameChars } : {}),
  };
  if (rec.same) return { ...keep, provider: r.provider, model: r.model, thinking: r.thinking, ...(r.mode ? { mode: r.mode } : {}), same: true };
  const provider = rec.provider ?? r.provider;
  const mode = provider === r.provider ? r.mode : provider === ROLE_DEFAULTS[r.role].provider ? ROLE_DEFAULTS[r.role].mode : NO_PROMPT_MODE[provider] ?? null;
  return { ...keep, provider, model: rec.model, thinking: rec.thinking, ...(mode && !isJobRole(r.role) ? { mode } : {}), ...(hasSame(r.role) ? { same: false } : {}) };
}

/**
 * What Reset to defaults saves. Normally nothing (the declared defaults, limits and schedule too). When the declared
 * default can't run here but something can, the recommendation instead, with the default limits and schedule, so a
 * reset never leaves a job that won't run. `label` names that pick for the row's copy.
 */
export function resetEntry(role: AgentRole, catalog: Catalog | null | undefined): { entry: SavedRole | null; label: string | null } {
  const d = resolveRole(EMPTY_AGENT_SETTINGS, role);
  const row = jobRow({ ...d, summary: roleSummary(d) }, catalog);
  if (!(row.notice?.tone === "warning" && row.rec)) return { entry: null, label: null };
  // Only the pick is saved; limits and schedule stay unsaved, which is their default.
  const { dailyCap: _c, maxPromptChars: _m, cadenceMinutes: _k, renameWords: _w, renameChars: _n, ...pick } = recommendedEntry({ ...d, summary: row.pick }, row.rec);
  return { entry: pick, label: row.recPick };
}

/** Whether Reset to defaults has nothing left to do for this job. */
export function isReset(r: RoleView, catalog: Catalog | null | undefined): boolean {
  const { entry } = resetEntry(r.role, catalog);
  if (!entry) return r.isDefault;
  const d = resolveRole(EMPTY_AGENT_SETTINGS, r.role);
  return jobRow(r, catalog).recommended && r.dailyCap === d.dailyCap && r.maxPromptChars === d.maxPromptChars && r.cadenceMinutes === d.cadenceMinutes
    && r.renameWords === d.renameWords && r.renameChars === d.renameChars;
}

const stillLoading = (catalog: Catalog | null | undefined) => !!catalog?.providers.some(providerSettling);

/** What a reader hears while the provider catalog is read; on screen it's a skeleton (invariant 819). */
export const READING_PROVIDERS = "Reading your providers…";
/** The header while the catalog is still being read (drawn as its shape, not its words). */
export const loadingHeader = (h: JobsHeader): boolean => h.text === READING_PROVIDERS;

export type JobsHeader = { text: string; tone: "muted" | "warning"; action: "use" | "retry" | "check" | null; differ: number };
/** The line above the rows, and its one action. */
export function jobsHeader(rows: readonly JobRowModel[], catalog: Catalog | null | undefined, loading: boolean): JobsHeader {
  if (loading && !catalog) return { text: READING_PROVIDERS, tone: "muted", action: null, differ: 0 };
  if (catalog?.error && !catalog.providers.length) return { text: "Couldn't read Paseo's providers. The current picks still work.", tone: "warning", action: "retry", differ: 0 };
  if (catalog?.providers.some(p => p.reason === "Still loading")) return { text: "Paseo is still checking your providers…", tone: "muted", action: null, differ: 0 };
  const unreached = catalog?.providers.filter(providerSettling) ?? [];
  if (unreached.length) return { text: `Paseo hasn't reached ${unreached.map(p => p.label).join(" or ")} yet, so these picks may change. Check again in a moment.`, tone: "muted", action: "check", differ: 0 };
  // Recovery and Dispatch copy another agent, so they never decide whether any provider is ready.
  const picks = rows.filter(r => !hasSame(r.role));
  if (picks.length && picks.every(r => !r.rec)) return { text: "No provider in Paseo is ready, so these helpers can't run yet. Following PRs and Needs you still work.", tone: "warning", action: "check", differ: 0 };
  const differ = rows.filter(r => r.rec && !r.recommended).length;
  if (!differ) return { text: "Picked for the models Paseo has here.", tone: "muted", action: null, differ: 0 };
  // One job: its own row's Use recommended does the same, so the header only says it. Two or more: one click for all.
  return { text: `${differ} job${differ === 1 ? "" : "s"} ${differ === 1 ? "differs" : "differ"} from the recommendation.`, tone: "muted", action: differ >= 2 ? "use" : null, differ };
}

/**
 * Setup's preselect: the jobs with nothing saved whose default can't run here (only when Claude isn't available), with
 * what to save. A saved choice is never in this list.
 */
export function preselect(roles: readonly RoleView[], catalog: Catalog | null | undefined): { role: AgentRole; entry: SavedRole }[] {
  if (!catalog || catalog.error || !catalog.providers.length || catalog.providers.some(p => p.reason === "Still loading")) return [];
  return roles.flatMap(r => {
    if (!r.isDefault) return [];
    const row = jobRow(r, catalog);
    return row.rec && !row.recommended && row.notice?.tone === "warning" ? [{ role: r.role, entry: recommendedEntry(r, row.rec) }] : [];
  });
}

/**
 * A role as it runs (helpers-run-on-a-provider-you-have). A role whose provider the developer never picked runs on its
 * declared default (Claude) while Paseo has it. When Paseo's catalog says the default can't run here and another
 * provider can, it runs on the recommendation (recommend.ts), the same pick Settings → Agents and setup show, so a
 * developer with no Claude never has a helper that fails on a missing CLI. A picked provider is never moved, and an
 * unknown catalog (not read, failed, still loading) keeps the default: unknown is not off.
 */
export function runnableRole(r: RoleConfig, saved: SavedRole | undefined, catalog: Catalog | null | undefined): RoleConfig {
  if (saved?.provider !== undefined || (hasSame(r.role) && r.same)) return r;
  if (!catalog || catalog.error || !catalog.providers.length || catalog.providers.some(p => p.reason === "Still loading")) return r;
  if (catalog.providers.find(p => p.id === r.provider)?.available) return r;
  const rec = recommend(hasSame(r.role) ? "overseer" : r.role, catalog.providers);
  if (!rec.provider || rec.provider === r.provider) return r;
  return { ...r, provider: rec.provider, model: rec.model, thinking: rec.thinking, mode: isJobRole(r.role) ? null : NO_PROMPT_MODE[rec.provider] ?? null };
}
