import { ASSISTANT_KEY, assistantRecord, type Workspace } from "../shared/model";
import { isOverseerAgent } from "../shared/overseer";

/**
 * The one answer to "is this caller the Assistant?" for the tools that act on the caller's own workspace: `needs_you`,
 * `show_card` and `request_secrets` (invariant 1246). The Assistant's workspace is
 * never tracked, so those tools use its own record (`state.assistant`) instead of looking for a workspace it can't have.
 *
 * Only the Assistant Follow-up runs now counts (`current`, overseer.json's agent). An agent that carries the
 * Assistant's label but isn't that one is an earlier Assistant: it is refused, so it never takes over the record. Any
 * other agent, a subagent of the Assistant included, answers null and takes the usual path with its usual refusals.
 */
export async function assistantCaller(agent: { id: string; labels?: Readonly<Record<string, string>> | null }, current: () => Promise<string | null>): Promise<boolean> {
  const running = await current().catch(() => null);
  if (running && running === agent.id) return true;
  if (isOverseerAgent(agent.labels)) throw new Error(`Only the Assistant that runs now can do this, and agent ${agent.id} is an earlier one. Ask in the current Assistant's chat.`);
  return false;
}

/** The current Assistant's record, made on first use; null for every other caller (`assistantCaller`'s rules). */
export async function assistantHolder(agent: Parameters<typeof assistantCaller>[0], current: () => Promise<string | null>,
  store: { ensureAssistant(agentId: string, make: () => Workspace): Promise<Workspace> }, now: () => number = Date.now): Promise<Workspace | null> {
  return await assistantCaller(agent, current) ? store.ensureAssistant(agent.id, () => assistantRecord(agent.id, now())) : null;
}

/**
 * The Assistant's asks live under their own key, not under the Paseo workspace it runs in. A question tool given that
 * workspace is told so at once, with the id to use: it used to hear "tracking is initializing, try again shortly".
 */
export function askWorkspaceRefusal(args: Readonly<Record<string, unknown>>, assistantWorkspace: string | null): string | null {
  if (!assistantWorkspace || args.workspaceId !== assistantWorkspace) return null;
  const id = typeof args.questionId === "string" ? args.questionId : typeof args.key === "string" && args.key.startsWith("question:") ? args.key.slice(9) : null;
  return id ? `The Assistant's questions aren't kept under its workspace. Use workspaceId "${ASSISTANT_KEY}" for ${id}. The Assistant closes its own with record_answer or withdraw_question, which need no workspaceId.` : null;
}

/** Where a stored ask's message goes: the Assistant's to the one that runs now, any other to the agent that asked. */
export const assistantOr = (r: { workspaceId: string; agentId: string }, running: string | null): string => r.workspaceId === ASSISTANT_KEY && running ? running : r.agentId;
