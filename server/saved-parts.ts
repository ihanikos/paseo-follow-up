import { EMPTY_AGENT_SETTINGS, outdatedAskSettings, resolveRole, taskUpdateSettings, turnDispositionSettings, type AgentRole, type AgentSettingsFile, type AgentSettingsView, type OutdatedAskSettingsFile, type RoleConfig, type SavedRole, type TaskUpdateSettingsFile, type TurnDispositionSettingsFile } from "../shared/agent-settings";
import { LOAD } from "../shared/coordination";
import type { DispatchAction } from "../shared/dispatch";
import { mergeQueueSettingSchema } from "../shared/merge-queue";
import type { Obligation, State } from "../shared/model";
import { runnableRole } from "../shared/job-rows";
import { landedSettings, mergeLandedSettings, type LandedSettingsFile } from "../shared/landed-closes";
import { changedValues, type Changed } from "../shared/plan-change";
import { repoKey } from "../shared/reviewers";
import { applyChange, workflowFor, type PrWorkflowConfig, type PrWorkflowView, type SetPrWorkflowInput } from "../shared/workflows";
import { FULL_TRUST_MODES } from "./trust-bypass";

/**
 * a-change-keeps-what-it-does-not-name (docs/rpcs-and-tools.md#a-change-keeps-what-it-does-not-name): an agent's tool
 * names the fields to change, and every other saved field stays. The app sends whole records, so its own saves replace.
 */

/** A provider, and what is picked from it. */
type Picked = { provider?: string | null; model?: string | null; thinking?: string | null; mode?: string | null };
/** A record as it is saved: a part a call clears with null (CLEARS, server/rpc-bridge.ts) is gone. */
const whole = <T extends object>(parts: T): T => Object.fromEntries(Object.entries(parts).filter(([, v]) => v !== null)) as T;
/**
 * `given` over `saved`. A model, an effort and a mode are one provider's, so another provider starts without them; a mode
 * that held the agent back (one with full access never did) is never lost that way: the change has to say the new one. An effort is one model's too:
 * another model may not have it, and Claude then refuses to start, so it starts again unless the change names it.
 */
function over<T extends Picked>(saved: T, given: T, { provider: now, model: runs }: Picked, what: string): T {
  const { thinking: _thinking, ...sameProvider } = saved;
  if (given.provider === undefined || (given.provider ?? undefined) === now) return { ...given.model === undefined || (given.model ?? null) === (runs ?? null) ? saved : sameProvider, ...given } as T;
  const { model: _model, mode, ...rest } = sameProvider;
  if (mode && !FULL_TRUST_MODES.has(mode) && given.mode === undefined) throw new Error(`Name the mode ${given.provider ? `for ${given.provider} ` : ""}too: ${what} is set to "${mode}" now, which goes with ${now ?? "the agent it has"}, and without one it may do more without asking.`);
  return { ...rest, ...given } as T;
}
/**
 * A role's saved entry after an agent's change. `runs`: the role as it runs on its own pick, which is on another provider
 * than the one it is set to when this computer lacks that one (runnableRole). A pick made there is that provider's, and one
 * saved without its provider would never be used, so the call has to name the provider: it is never saved unasked. The
 * rest of what the role runs with there is saved beside it, and the dry run lists it (roleChanges).
 */
export function roleAfter(file: AgentSettingsFile, role: AgentRole, entry: SavedRole, runs: RoleConfig = resolveRole(file, role)): SavedRole {
  const saved = file.roles[role] ?? {}, own = resolveRole(file, role), what = `the ${role} agent`, { provider, model, thinking, mode } = runs;
  if ((entry as Picked).provider === null) return withoutProvider(file, role, entry, runs);
  if (saved.provider !== undefined || provider === own.provider || !PICKS.some(k => entry[k] !== undefined)) return over(saved, entry, own, what);
  const held = !!saved.mode && !FULL_TRUST_MODES.has(saved.mode) && entry.mode === undefined;
  if (entry.provider === undefined) throw new Error(`Name the provider${held ? " and the mode" : ""} too: ${own.provider} isn't on this computer, so ${what} runs on ${provider}, and a model, an effort or a mode without a provider would not be used.${held ? ` The mode is set to "${saved.mode}" now.` : ""}`);
  if (own.same || held || entry.provider !== provider) return over(saved, entry, own, what);
  return over({ ...saved, provider, model, thinking, mode }, entry, runs, what);
}
/** The file as a change of a role that clears its provider finds it: what the role runs on then is what its other picks go with. */
export const providerCleared = (file: AgentSettingsFile, role: AgentRole, entry: SavedRole): AgentSettingsFile => {
  const { provider, ...rest } = file.roles[role] ?? {};
  return (entry as Picked).provider === null && provider !== undefined ? { ...file, roles: { ...file.roles, [role]: rest } } : file;
};
/** `runs`: as it runs without a provider of its own. Its other picks stay when that is the provider it had, and are refused when that isn't its default, where they would not be used. */
function withoutProvider(file: AgentSettingsFile, role: AgentRole, { provider: _null, ...entry }: SavedRole, runs: RoleConfig): SavedRole {
  const saved = file.roles[role] ?? {}, own = resolveRole(file, role), what = `the ${role} agent`;
  if (saved.provider === undefined) return roleAfter(file, role, entry, runs);
  const usual = resolveRole(null, role).provider, held = !!saved.mode && !FULL_TRUST_MODES.has(saved.mode) && entry.mode === undefined;
  if (runs.provider !== usual && (held || [entry.model, entry.thinking, entry.mode].some(v => v !== undefined && v !== null))) throw new Error(`Name the provider${held ? " and the mode" : ""}, not null: ${usual} isn't on this computer, so without one ${what} runs on ${runs.provider}, and a model, an effort or a mode would not be used.${held ? ` The mode is set to "${saved.mode}" now.` : ""}`);
  const { provider: _gone, ...rest } = over(saved, { ...entry, provider: runs.provider }, own, what);
  return rest;
}
const PICKS = ["provider", "model", "thinking", "mode"] as const;
/** An action of New after an agent's change: its agent is the one part a call can name in part. null: New's own agent. */
export const actionAfter = <T extends AgentOf<DispatchAction>>(prior: AgentOf<DispatchAction> | null | undefined, action: T): T =>
  action.agent ? { ...action, agent: ownAgent(whole(over(prior?.agent ?? {}, action.agent, prior?.agent ?? {}, `"${prior?.name ?? action.name}"`))) } : action;
const ownAgent = <T extends object>(agent: T): T | null => Object.keys(agent).length ? agent : null;
type AgentOf<A extends DispatchAction> = { [K in "agent" | "name"]: A[K] };

/** A repository's deploy check and merge queue after an agent's change. Another kind of queue starts without the old one's labels. */
export function workflowInput(config: Pick<PrWorkflowConfig, "repos">, input: SetPrWorkflowInput): SetPrWorkflowInput {
  const { deploy, mergeQueue } = input, saved = input.repo ? config.repos[repoKey(input.repo)] : undefined;
  const parsed = mergeQueue ? mergeQueueSettingSchema.safeParse(whole({ ...saved?.mergeQueue?.kind === mergeQueue.kind ? saved.mergeQueue : {}, ...mergeQueue })) : null;
  if (parsed?.error) throw new Error(`With the rest of the merge queue as it is saved, this can't be: ${parsed.error.issues.map(i => i.message).join(" ")}`);
  return { ...input, ...(deploy ? { deploy: whole({ ...saved?.deploy, ...deploy }) } : {}),
    ...(parsed ? { mergeQueue: parsed.data } : {}) };
}
/**
 * Every value a change of how pull requests ship makes other than it is, by running it on a copy of what is saved now: the
 * named repository's own, the rule, the workflows, and which one another repository is picked onto. It refuses what the save would.
 */
export function workflowChanges(input: SetPrWorkflowInput, { workflows, rule, repos, logins = [] }: Partial<PrWorkflowView>): Changed[] | undefined {
  if (!workflows || !rule || !repos) return undefined;
  const was: PrWorkflowConfig = { version: 2, workflows: workflows.map(({ repos: _n, ...w }) => w), rule: { ...rule },
    repos: Object.fromEntries(repos.map(r => [repoKey(r.repo), { ...(r.workflowFrom === "repo" ? { workflow: r.workflow } : {}), ...(r.deploy ? { deploy: r.deploy } : {}), ...(r.queueSetting ? { mergeQueue: r.queueSetting } : {}) }])) };
  const next = structuredClone(was), own = input.repo ? repoKey(input.repo) : null;
  applyChange(next, workflowInput(was, input), logins);
  const all = [...new Set([...Object.keys(was.repos), ...Object.keys(next.repos)])].filter(r => r !== own);
  const seen = (c: PrWorkflowConfig) => {
    const { id: _id, name: _name, ship: setting, ...settings } = workflowFor(c, own, logins).workflow, entry = own ? c.repos[own] : undefined;
    // `workflow`: the one picked for it, null while the rule picks.
    return { ...(own ? { workflow: entry?.workflow ?? null, setting, ...settings, deploy: entry?.deploy ?? null, mergeQueue: entry?.mergeQueue ?? null } : {}), rule: c.rule, workflows: c.workflows, repos: all.map(repo => ({ repo, workflow: c.repos[repo]?.workflow ?? null })) };
  };
  return changedValues(seen(was), seen(next));
}
/** What a task waits for is saved whole, and a time to run isn't a pull request to wait for: one named without the other, which the task has, is asked for, never dropped. */
export function halfAWait(c: { workspaceId?: string; obligationId?: string; trigger?: unknown; afterPrs?: unknown }, state: State): string | null {
  const o: Obligation | undefined = state.workspaces.find(w => w.id === c.workspaceId)?.obligations.find(o => o.id === c.obligationId);
  if (c.trigger === undefined && o?.trigger) return `set_task_trigger: say trigger too. That task has one now (${o.trigger.event}); pass it to keep it, or null to clear it.`;
  if (c.afterPrs === undefined && o?.afterPrs.length) return `set_task_trigger: say afterPrs too. That task waits for ${o.afterPrs.join(", ")} now; pass them to keep them, or [] to clear them.`;
  return null;
}

/** A link pasted for this week's plan is the plan from then on (applyPlanChange), so the call says that too. */
export const planNamed = (c: Record<string, any>): Record<string, any> => c.link && c.mode === undefined ? { ...c, mode: "link" } : c;

// ---------- what a dry run says will change ----------

const ROLE_FIELDS = ["provider", "model", "thinking", "mode", "same", "dailyCap", "maxPromptChars", "cadenceMinutes", "renameWords", "renameChars"] as const;
const fields = (r: RoleConfig) => Object.fromEntries(ROLE_FIELDS.map(k => [k, r[k]]));
/** What an agent's tools read beside the view (index.server.ts): each role's saved entry, where the rows show how it runs. */
export type SavedRoles = { saved?: AgentSettingsFile["roles"] };
/**
 * Every value a change of a role makes other than it is: as the role runs, on a provider this computer has, and what is
 * saved for it that running doesn't show (a mode set for a provider that isn't here).
 */
function roleChanges(role: AgentRole, entry: SavedRole | null, { saved, catalog }: SavedRoles & Partial<AgentSettingsView>, out: Changed[]): void {
  const holding = (e: SavedRole | undefined): AgentSettingsFile => ({ ...EMPTY_AGENT_SETTINGS, roles: e ? { [role]: e } : {} });
  const runs = (file: AgentSettingsFile, own = {}) => runnableRole({ ...resolveRole(file, role), ...own }, file.roles[role], catalog);
  const was = holding(saved?.[role]), is = holding(entry === null ? undefined : roleAfter(was, role, entry, runs(providerCleared(was, role, entry), { same: false })));
  const [set, then] = [was, is].map(f => fields(resolveRole(f, role))) as [Record<string, unknown>, Record<string, unknown>], [ran, will] = [was, is].map(f => fields(runs(f))) as [Record<string, unknown>, Record<string, unknown>];
  for (const k of ROLE_FIELDS) { const at = `${role}.${k}`; if (changedValues(ran[k], will[k], at, out).every(c => c.at !== at)) changedValues(set[k], then[k], at, out); }
  // It runs on the same one without it: only what is saved changes.
  const at = `${role}.provider`, before = saved?.[role]?.provider;
  if (entry && (entry as Picked).provider === null && before !== undefined && out.every(c => c.at !== at)) out.push({ at, before, after: null });
}
type AgentChange = { role?: AgentRole; entry?: SavedRole | null; agent_messages_per_hour?: number | null; landed_closes?: LandedSettingsFile | null; turn_dispositions?: TurnDispositionSettingsFile | null; task_updates?: TaskUpdateSettingsFile | null; parked_wakes?: TaskUpdateSettingsFile | null; outdated_asks?: OutdatedAskSettingsFile | null };
/** Every value set_agent_setting changes, the ones that go back to a default too. */
export function agentSettingChanges(c: AgentChange, now: Partial<AgentSettingsView> & SavedRoles): Changed[] {
  const out: Changed[] = [], dry = (saved: boolean, is: { dry_run?: boolean } | null) => is === null ? null : { dry_run: is.dry_run ?? saved };
  if (c.role && c.entry !== undefined && now.roles) roleChanges(c.role, c.entry, now, out);
  if (c.agent_messages_per_hour !== undefined && now.agentMessagesPerHour !== undefined) changedValues(now.agentMessagesPerHour, c.agent_messages_per_hour ?? LOAD.agentMessagesPerHour, "agent_messages_per_hour", out);
  if (c.landed_closes !== undefined && now.landedCloses) {
    const { dryRun, settleHours, releaseSources } = now.landedCloses, was = { dry_run: dryRun, settle_hours: settleHours, release_sources: releaseSources };
    const is = landedSettings(c.landed_closes === null ? null : mergeLandedSettings(was, c.landed_closes));
    changedValues(was, { dry_run: is.dryRun, settle_hours: is.settleHours, release_sources: is.releaseSources }, "landed_closes", out);
  }
  if (c.turn_dispositions !== undefined && now.turnDispositions) changedValues(now.turnDispositions.dryRun, turnDispositionSettings(dry(now.turnDispositions.dryRun, c.turn_dispositions)).dryRun, "turn_dispositions.dry_run", out);
  if (c.parked_wakes !== undefined && now.parkedWakes) changedValues(now.parkedWakes.dryRun, taskUpdateSettings(dry(now.parkedWakes.dryRun, c.parked_wakes)).dryRun, "parked_wakes.dry_run", out);
  if (c.task_updates !== undefined && now.taskUpdates) changedValues(now.taskUpdates.dryRun, taskUpdateSettings(dry(now.taskUpdates.dryRun, c.task_updates)).dryRun, "task_updates.dry_run", out);
  if (c.outdated_asks !== undefined && now.outdatedAsks) changedValues(now.outdatedAsks.dryRun, outdatedAskSettings(dry(now.outdatedAsks.dryRun, c.outdated_asks)).dryRun, "outdated_asks.dry_run", out);
  return out;
}
/** Every value an action written again changes; a new one, and what isn't a rewrite, says itself. */
export function actionChanges(change: { op: string; action?: Omit<DispatchAction, "by" | "builtin"> } | undefined, now: { actions?: DispatchAction[] }): Changed[] | undefined {
  const next = change?.op === "upsert" ? change.action : undefined, prior = next && now.actions?.find(a => a.id === next.id);
  if (!next || !prior) return undefined;
  const { by: _by, builtin: _builtin, ...was } = prior;
  return changedValues(was, actionAfter(prior, next), prior.id);
}
