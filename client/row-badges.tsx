import type { PluginClientContext } from "@getpaseo/plugin/client";
import * as uiApi from "@getpaseo/plugin/client/ui";
import { useSyncExternalStore, type ComponentType } from "react";
import { DONE_BADGE, doneBadge, WAITING_BADGE, waitingBadge, type RowBadge } from "../shared/row-badges";
import { subscribeClock } from "./home-data";
import type { InboxStore } from "./inbox-store";
import type { LiveStore } from "./live";

/**
 * Paseo 0.17.1's sidebar workspace-row badges (shared/row-badges.ts). Each row reads the live store and the inbox Home, the pill
 * and the header dots already share (the worker's feeds on 0.16+), so a badge adds no poll and no request. Each row
 * re-renders only when its own answer changes. Hiding one is the Show menu's toggle (the item's title).
 */
type RowBadgeItemProps = { workspaceId: string };
type RowBadgeHost = { addWorkspaceRowBadgeItem(c: { id: string; title: string; icon: string; Component: ComponentType<RowBadgeItemProps> }): (() => void) | undefined };

/** Whether this host draws workspace-row badges (Paseo 0.17.1 and later). */
export function supportsRowBadges(client: PluginClientContext): boolean {
  return typeof (client as unknown as Partial<RowBadgeHost>).addWorkspaceRowBadgeItem === "function"
    && typeof (uiApi as unknown as { WorkspaceRowBadge?: unknown }).WorkspaceRowBadge !== "undefined";
}

/** Registers Follow-up's row badges on a host that has them; on older hosts nothing registers (the worker keeps the Done label). */
export function contributeRowBadges(client: PluginClientContext, store: LiveStore, inbox: Pick<InboxStore, "rows" | "subscribe">): () => void {
  if (!supportsRowBadges(client)) return () => undefined;
  const Badge = (uiApi as unknown as { WorkspaceRowBadge: ComponentType<RowBadge> }).WorkspaceRowBadge;
  // The stores and the shared minute clock (Done can clear when a deploy window ends), as one subscription.
  const subscribe = (listener: () => void) => { const offs = [store.subscribe(listener), inbox.subscribe(listener), subscribeClock(listener)]; return () => { for (const off of offs) off(); }; };

  // Each row's badge as text, so a row re-renders only when its own badge changes.
  const add = (item: { id: string; title: string; icon: string }, read: (workspaceId: string) => RowBadge | null) => (client as unknown as RowBadgeHost).addWorkspaceRowBadgeItem({ ...item, Component({ workspaceId }) {
    const badge = JSON.parse(useSyncExternalStore(subscribe, () => JSON.stringify(read(workspaceId)))) as RowBadge | null;
    return badge && <Badge {...badge} />;
  } });
  const offs = [
    add(DONE_BADGE, id => doneBadge(store.get(id), Date.now(), inbox.rows())),
    // Invariant 463: a queued send past its settle minute that still waits, with since when (the label) and why (the tooltip).
    add(WAITING_BADGE, id => waitingBadge(store.get(id), Date.now())),
  ];
  return () => { for (const off of offs) off?.(); };
}
