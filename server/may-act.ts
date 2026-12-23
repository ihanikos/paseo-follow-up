import type { State } from "../shared/model";
import { roleActions } from "./mcp.mjs";
import { isRecovery } from "../shared/legacy";
import { isWorkspaceRoot, type WorkspaceAgent } from "./workspace-agent";

/**
 * Whether an agent may run an action tool (`follow.agent-act`): throws the refusal, or returns. Root agents only, the
 * same rule as `needs_you`: never a recovery session or a subagent. A contributor (another root agent of a tracked
 * workspace) runs the actions its role lists (`ROLE_TOOLS.contributor` in server/mcp.mjs) and no other, so what it is
 * offered and what it may run are one list (agent-tools-by-role).
 */
export async function mayAct(tool: string, agent: WorkspaceAgent, state: Pick<State, "workspaces">, find: Parameters<typeof isWorkspaceRoot>[1]): Promise<void> {
  if (isRecovery(agent.labels)) throw new Error("Recovery sessions can't act for the developer. Acknowledge your batch instead.");
  const contributor = state.workspaces.some(w => w.enable_tracking && !w.archived && w.contributorAgentIds?.includes(agent.id));
  if (contributor && !roleActions("contributor", true).includes(tool)) throw new Error("Contributor sessions can't act for the developer. Report to the main agent.");
  if (!await isWorkspaceRoot(agent, find)) throw new Error("Follow-up's action tools are for root agents. Ask your parent agent.");
}
