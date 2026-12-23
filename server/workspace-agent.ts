import { isHelperAgent } from "../shared/helper-workspaces";
import { homedir } from "node:os";
import { join } from "node:path";
import { serverIdFrom } from "./send-to-paseo";

// The worker serves one daemon. Avoid reading its identity on every discovery tick.
let fileServerId: string | null = null;
export async function localServerId(): Promise<string | null> {
  const configured = process.env.PASEO_SERVER_ID?.trim();
  if (configured) return configured;
  return fileServerId ??= await serverIdFrom(process.env.PASEO_HOME ?? join(homedir(), ".paseo"))();
}

export type WorkspaceAgent = {
  id: string;
  workspaceId?: string | null;
  archivedAt?: string | null;
  labels: Record<string, string>;
  /** Paseo 0.16: a helper another plugin runs for itself (or one with the helper label). Never a root (server/background-agents.ts). */
  background?: boolean;
};

/**
 * Why an agent is a root: `local` (no parent, or a parent in another workspace here) or `remote` (its parent runs on
 * another host). Null: not a root. The parent is looked for here first, because `paseo.parent-server-id` can be out of
 * date: Paseo keeps it when it re-imports an agent under a new local parent, and a new daemon id makes every label
 * foreign. So only a parent Paseo says isn't here counts as remote; a failed lookup grants nothing.
 */
export async function workspaceRootOrigin(
  agent: WorkspaceAgent,
  findParent: (id: string) => Promise<WorkspaceAgent | null | undefined>,
): Promise<"local" | "remote" | null> {
  if (!agent.workspaceId || agent.archivedAt || isHelperAgent(agent)) return null;
  const parentId = agent.labels["paseo.parent-agent-id"];
  if (!parentId) return "local";
  if (parentId === agent.id) return null;
  let parent: WorkspaceAgent | null | undefined;
  try { parent = await findParent(parentId); } catch { return null; }
  if (parent && parent.id === parentId) return parent.workspaceId && parent.workspaceId !== agent.workspaceId ? "local" : null;
  // Unknown parent membership does not grant a new ownership or tool scope, unless the parent is on another host:
  // workspaces belong to a single daemon, so that parent cannot share this one.
  const parentServerId = agent.labels["paseo.parent-server-id"]?.trim();
  if (!parentServerId) return null;
  const local = await localServerId();
  return local && parentServerId !== local ? "remote" : null;
}

/** Parent labels record who launched an agent, including launches into another workspace. */
export async function isWorkspaceRoot(
  agent: WorkspaceAgent,
  findParent: (id: string) => Promise<WorkspaceAgent | null | undefined>,
): Promise<boolean> {
  return await workspaceRootOrigin(agent, findParent) !== null;
}
