import { ASSISTANT_KEY, assistantRecord } from "../shared/model";
import type { LiveStore } from "./live";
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

/**
 * What a chat card reads its workspace from, and the one source it subscribes to: the workspace store, plus the
 * Assistant's own asks (invariant 1153), which ride its status, so an answer from Telegram or Slack redraws its card.
 * `revisionOf` is the store's: a full read with no listed revision beside it is never read again (invariant 290).
 */
export function chatSource(store: Pick<LiveStore, "get" | "subscribe" | "version" | "revisionOf">, extras: { overseer(): Parameters<typeof assistantAsksWorkspace>[0]; subscribe(listener: () => void): () => void; version(): number }) {
  return {
    get: (id: string) => id === ASSISTANT_KEY ? assistantAsksWorkspace(extras.overseer()) ?? undefined : store.get(id),
    subscribe(listener: () => void) { const a = store.subscribe(listener), b = extras.subscribe(listener); return () => { a(); b(); }; },
    version: () => store.version() + extras.version(),
    revisionOf: store.revisionOf,
  };
}
