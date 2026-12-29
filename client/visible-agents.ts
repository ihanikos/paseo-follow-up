import { useEffect, type ComponentType } from "react";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { noteLastKnownHost } from "./last-known";

/**
 * The agents whose composer is on screen, on Paseo 0.20+ (pill-registers-only-agents-on-screen).
 *
 * Paseo 0.20.0 added declarative composer pill items (`addComposerPillItem`, getpaseo/paseo#12019): the host mounts one
 * component on each *visible* agent composer and tells it which agent it is on. The Follow-up pill used to register a
 * descriptor pill (`addComposerPill`) for every inbox row and tracked workspace's main agent at app open, hundreds on a
 * busy host, each a contribution the host stores and diffs. On a host with pill items one item is registered instead:
 * it draws nothing and reports its agent as on screen, and `contributeFollowUpPill` registers the descriptor pill only
 * for agents both on screen and wanted. The descriptor stays on purpose: its title ("Follow-up · Decision 4m") is the
 * phone sheet's title and follows the ask live, while a pill item's sheet title is its fixed registration title.
 * An older host keeps registering a pill per wanted agent.
 */
interface PillItemProps { workspaceId: string; agentId: string; host?: { id: string } }
type PillItemHost = { addComposerPillItem?: (item: { id: string; title: string; Component: ComponentType<PillItemProps> }) => () => void | Promise<void> };

export interface VisibleAgents {
  /** Whether the agent's composer is on screen in that workspace. */
  has(agentId: string, workspaceId: string): boolean;
  /** Every agent whose composer is on screen, with its workspace. */
  list(): { agentId: string; workspaceId: string }[];
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

/** One pill item that tracks the composers on screen, or null on a host without pill items (before Paseo 0.20). */
export function visibleAgents(client: PluginClientContext, title: string): VisibleAgents | null {
  const host = client as unknown as PillItemHost;
  if (typeof host.addComposerPillItem !== "function") return null;
  /** `${agentId}\n${workspaceId}` -> how many mounted items (panes) show it. */
  const shown = new Map<string, number>();
  const listeners = new Set<() => void>();
  const changed = () => { for (const listener of [...listeners]) listener(); };

  function show(key: string): () => void {
    const mounts = shown.get(key) ?? 0;
    shown.set(key, mounts + 1);
    if (!mounts) changed();
    return () => {
      const left = (shown.get(key) ?? 1) - 1;
      if (left > 0) { shown.set(key, left); return; }
      shown.delete(key);
      changed();
    };
  }

  function FollowUpPillItem({ agentId, workspaceId, host }: PillItemProps) {
    // A page opened straight on a chat has no Follow-up screen to name the host (Open in terminal needs it).
    noteLastKnownHost(host?.id);
    useEffect(() => show(`${agentId}\n${workspaceId}`), [agentId, workspaceId]);
    return null;
  }

  const remove = host.addComposerPillItem({ id: "follow-up-composers", title, Component: FollowUpPillItem });
  return {
    has: (agentId, workspaceId) => shown.has(`${agentId}\n${workspaceId}`),
    list: () => [...shown.keys()].map(key => { const [agentId = "", workspaceId = ""] = key.split("\n"); return { agentId, workspaceId }; }),
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    dispose() { void remove(); listeners.clear(); shown.clear(); },
  };
}
