import { assistantRecord } from "../shared/model";
import { assistantOpen } from "../shared/overseer";
import type { ListWorkspace } from "../shared/list";
import type { Alert } from "../shared/alerts";
import type { Question } from "../shared/questions";

/**
 * The Assistant's open asks as the record Home's Needs you block reads (invariant 1153): its questions under the
 * reserved `assistant` key and the secrets it asked for, from the Assistant's status (`asks` and `alerts`, pushed on the
 * home feed). Null with none open.
 */
export function assistantAsksWorkspace(status: { agentId: string | null; asks?: readonly object[]; alerts?: readonly object[] } | null | undefined): ListWorkspace | null {
  // Parsed by the status RPC's schema on arrival (defaults filled in), so these are whole questions.
  const asks = (status?.asks ?? []) as readonly Question[];
  const alerts = (status?.alerts ?? []) as readonly Alert[];
  if (!assistantOpen(status).length || !status?.agentId) return null;
  return { ...assistantRecord(status.agentId, 0), questions: [...asks], ...(alerts.length ? { alerts: [...alerts] } : {}) } as unknown as ListWorkspace;
}
