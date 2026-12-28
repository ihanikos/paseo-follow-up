import type { PluginClientContext } from "@getpaseo/plugin/client";
import * as uiApi from "@getpaseo/plugin/client/ui";
import { useCallback, useSyncExternalStore, type ComponentType } from "react";
import { DONE_BADGE, doneBadge, WAITING_BADGE, waitingBadge, type RowBadge } from "../shared/row-badges";
import { subscribeClock } from "./home-data";
import type { LiveStore } from "./live";
import type { InboxStore } from "./inbox-store";

/**
 * Paseo 0.17.1's sidebar workspace-row badges (shared/row-badges.ts). Each row reads the live store Home, the pill and
 * the header dots already share (the worker's feed on 0.16+), so a badge adds no poll and no request. Each row
 * re-renders only when its own answer changes. Hiding one is the Show menu's toggle (the item's title).
 */
type RowBadgeItemProps = { workspaceId: string };
type RowBadgeHost = { addWorkspaceRowBadgeItem(c: { id: string; title: string; icon: string; Component: ComponentType<RowBadgeItemProps> }): (() => void) | void };

/** Whether this host draws workspace-row badges (Paseo 0.17.1 and later). */
export function supportsRowBadges(client: PluginClientContext): boolean {
  return typeof (client as unknown as Partial<RowBadgeHost>).addWorkspaceRowBadgeItem === "function"
    && typeof (uiApi as unknown as { WorkspaceRowBadge?: unknown }).WorkspaceRowBadge !== "undefined";
}

/** Registers Follow-up's row badges on a host that has them; on older hosts nothing registers (the worker keeps the Done label). */
export function contributeRowBadges(client: PluginClientContext, store: LiveStore, inbox?: Pick<InboxStore, "subscribe" | "rows">): () => void {
  if (!supportsRowBadges(client)) return () => undefined;
  const Badge = (uiApi as unknown as { WorkspaceRowBadge: ComponentType<RowBadge> }).WorkspaceRowBadge;
  // The store and the shared minute clock (Done can clear when a deploy window ends), as one subscription.
  const subscribe = (listener: () => void) => { const a = store.subscribe(listener), b = subscribeClock(listener), c = inbox?.subscribe(listener); return () => { a(); b(); c?.(); }; };
  const doneOf = (id: string) => doneBadge(store.get(id), Date.now(), inbox?.rows());

  function DoneRowBadge({ workspaceId }: RowBadgeItemProps) {
    const done = useSyncExternalStore(subscribe, useCallback(() => !!doneOf(workspaceId), [workspaceId]));
    const badge = done ? doneOf(workspaceId) : null;
    return badge ? <Badge {...badge} /> : null;
  }

  // Invariant 463: a queued send past its settle minute that still waits, with since when (the label) and why (the tooltip).
  function WaitingRowBadge({ workspaceId }: RowBadgeItemProps) {
    const key = useSyncExternalStore(subscribe, useCallback(() => { const b = waitingBadge(store.get(workspaceId), Date.now()); return b ? `${b.tone}|${b.label}|${b.accessibilityLabel}` : ""; }, [workspaceId]));
    const badge = key ? waitingBadge(store.get(workspaceId), Date.now()) : null;
    return badge ? <Badge {...badge} /> : null;
  }

  const host = client as unknown as RowBadgeHost;
  const removes = [host.addWorkspaceRowBadgeItem({ ...DONE_BADGE, Component: DoneRowBadge }), host.addWorkspaceRowBadgeItem({ ...WAITING_BADGE, Component: WaitingRowBadge })];
  return () => { for (const remove of removes) if (typeof remove === "function") remove(); };
}
