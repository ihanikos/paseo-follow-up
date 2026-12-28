import { EMPTY_AGENT_SETTINGS, outdatedAskSettings, resolveRole, taskUpdateSettings, turnDispositionSettings, type AgentRole, type AgentSettingsFile, type AgentSettingsView, type OutdatedAskSettingsFile, type RoleConfig, type SavedRole, type TaskUpdateSettingsFile, type TurnDispositionSettingsFile } from "../shared/agent-settings";
import { LOAD } from "../shared/coordination";
import type { DispatchAction } from "../shared/dispatch";
import { mergeQueueSettingSchema } from "../shared/merge-queue";
import type { Obligation, State } from "../shared/model";
import { landedSettings, mergeLandedSettings, type LandedSettingsFile } from "../shared/landed-closes";
import { changedValues, type Changed } from "../shared/plan-change";
import { repoKey } from "../shared/reviewers";
import type { PrWorkflowConfig, SetPrWorkflowInput } from "../shared/workflows";

/**
 * a-change-keeps-what-it-does-not-name (docs/rpcs-and-tools.md#a-change-keeps-what-it-does-not-name): an agent's tool
 * names the fields to change, and every other saved field stays. The app sends whole records, so its own saves replace.
 */

/** A provider, and what is picked from it. */
type Pick = { provider?: string; model?: string | null; thinking?: string | null; mode?: string | null };
/** The default of every agent Follow-up starts on Claude, so losing it never allows more. */
const FREE_MODE = "bypassPermissions";
/**
 * `given` over `saved`. A model, an effort and a mode are one provider's, so another provider starts without them; a mode
 * that held the agent back is never lost that way: the change has to say the new one.
 */
function over<T extends Pick>(saved: T, given: T, now: string | undefined, what: string): T {
  if (given.provider === undefined || given.provider === now) return { ...saved, ...given };
  const { model: _model, thinking: _thinking, mode, ...rest } = saved;
  if (mode && mode !== FREE_MODE && given.mode === undefined) throw new Error(`Name the mode for ${given.provider} too: ${what} runs in "${mode}" now, which goes with ${now ?? "the agent it has"}, and without one it may do more without asking.`);
  return { ...rest, ...given };
}
/** A role's saved entry after an agent's change. */
export const roleAfter = (file: AgentSettingsFile, role: AgentRole, entry: SavedRole): SavedRole => over(file.roles[role] ?? {}, entry, resolveRole(file, role).provider, `the ${role} agent`);
/** An action of New after an agent's change: its agent is the one part a call can name in part. null: New's own agent. */
export const actionAfter = <T extends AgentOf<DispatchAction>>(prior: AgentOf<DispatchAction> | null | undefined, action: T): T =>
  prior?.agent && action.agent ? { ...action, agent: over(prior.agent, action.agent, prior.agent.provider, `"${prior.name}"`) } : action;
type AgentOf<A extends DispatchAction> = { [K in "agent" | "name"]: A[K] };

/** A repository's deploy check and merge queue after an agent's change. Another kind of queue starts without the old one's labels. */
export function workflowInput(config: PrWorkflowConfig, input: SetPrWorkflowInput): SetPrWorkflowInput {
  const { deploy, mergeQueue } = input, saved = input.repo ? config.repos[repoKey(input.repo)] : undefined;
  return { ...input, ...(deploy && saved?.deploy ? { deploy: { ...saved.deploy, ...deploy } } : {}),
    ...(mergeQueue && saved?.mergeQueue?.kind === mergeQueue.kind ? { mergeQueue: mergeQueueSettingSchema.parse({ ...saved.mergeQueue, ...mergeQueue }) } : {}) };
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
type AgentChange = { role?: AgentRole; entry?: SavedRole | null; agent_messages_per_hour?: number | null; landed_closes?: LandedSettingsFile | null; turn_dispositions?: TurnDispositionSettingsFile | null; task_updates?: TaskUpdateSettingsFile | null; outdated_asks?: OutdatedAskSettingsFile | null };
/** Every value set_agent_setting changes, the ones that go back to a default too. */
export function agentSettingChanges(c: AgentChange, now: Partial<AgentSettingsView>): Changed[] {
  const out: Changed[] = [], row = now.roles?.find(r => r.role === c.role), dry = (saved: boolean, is: { dry_run?: boolean } | null) => is === null ? null : { dry_run: is.dry_run ?? saved };
  if (c.role && c.entry !== undefined && row) {
    const saved = Object.fromEntries(Object.entries(fields(row)).filter(([k, v]) => v !== null || k === "model" || k === "thinking" || k === "mode")) as SavedRole;
    const file: AgentSettingsFile = { ...EMPTY_AGENT_SETTINGS, roles: { [c.role]: saved } };
    changedValues(fields(row), fields(resolveRole(c.entry === null ? null : { ...file, roles: { [c.role]: roleAfter(file, c.role, c.entry) } }, c.role)), c.role, out);
  }
  if (c.agent_messages_per_hour !== undefined && now.agentMessagesPerHour !== undefined) changedValues(now.agentMessagesPerHour, c.agent_messages_per_hour ?? LOAD.agentMessagesPerHour, "agent_messages_per_hour", out);
  if (c.landed_closes !== undefined && now.landedCloses) {
    const { dryRun, settleHours, releaseSources } = now.landedCloses, was = { dry_run: dryRun, settle_hours: settleHours, release_sources: releaseSources };
    const is = landedSettings(c.landed_closes === null ? null : mergeLandedSettings(was, c.landed_closes));
    changedValues(was, { dry_run: is.dryRun, settle_hours: is.settleHours, release_sources: is.releaseSources }, "landed_closes", out);
  }
  if (c.turn_dispositions !== undefined && now.turnDispositions) changedValues(now.turnDispositions.dryRun, turnDispositionSettings(dry(now.turnDispositions.dryRun, c.turn_dispositions)).dryRun, "turn_dispositions.dry_run", out);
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
