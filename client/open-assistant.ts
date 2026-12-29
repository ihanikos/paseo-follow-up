import { Dimensions } from "react-native";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { assistantOpen } from "../shared/overseer";
import type { HeaderLayout } from "../shared/header-press";
import { assistantChoice, assistantCopy } from "./assistant-host";
import { copyOf } from "./fleet-view";
import type { HomeSources } from "./home-data";
import { newOneShot } from "./one-shot";

type Copy = { client?: PluginClientContext; sources: HomeSources };
type Layout = HeaderLayout & { open?(t: { panelId: string }, o: object): unknown; get(): { tabs: readonly { panelId: string }[] }; subscribe?(f: () => void): () => void };
/** Paseo's layout handle for a workspace of this client's host (Paseo 0.19+), or null. */
export const layoutOf = (client: PluginClientContext, workspaceId: string): Layout | null => {
  try { return (client as { workspaceLayout?: (id: string) => Layout }).workspaceLayout?.(workspaceId) ?? null; } catch { return null; }
};
const phoneWidth = () => Dimensions.get("window").width < 768;

/**
 * The Assistant (docs/assistant-cards.md, Part 2): its real chat with today's panel beside it (Paseo 0.21's layout; a
 * phone has no splits, so the panel is the Explorer overlay). `chat` is false where Paseo can't, or before the Assistant
 * runs; `open` then shows the panel alone, full width (client/overseer-panel.tsx).
 *
 * a-press-on-the-assistant-goes-to-its-host: an older worker's status still names the Assistant it had before another
 * host's took over, archived since. So with two hosts or more the status, the chat and the layout are all those of the copy on
 * the Assistant's host, whichever copy drew what was pressed; that host off the page, no chat opens, never an old one.
 */
export function createOpenAssistant(own: { client: PluginClientContext; sources: HomeSources }, screenId: string, panelId: string) {
  /** Whether Paseo can put today's panel in the Assistant's workspace. */
  const can = (workspaceId: string, client = own.client) => !!layoutOf(client, workspaceId)?.open;
  const panel = (workspaceId: string, client = own.client, more?: object) => {
    try { layoutOf(client, workspaceId)!.open!({ panelId }, { placement: { type: phoneWidth() ? "explorer" : "beside" }, ...more }); } catch { /* not known yet */ }
  };
  // The chat opens first, in the main pane; the panel goes beside it in the background once the chat's tab is there
  // (opened first, the side pane took focus and the chat landed in it). A phone keeps the chat alone, the panel one tap
  // away on the header's Follow-up button.
  const chat = (): boolean => {
    const at: Copy | undefined = assistantChoice() ? copyOf(assistantCopy()?.key) : own, client = at?.client, status = at?.sources.extras.overseer();
    const workspaceId = status?.workspaceId;
    if (!client || !status?.agentId || !workspaceId || !can(workspaceId, client)) return false;
    client.openScreen({ screenId, params: { next: newOneShot(), open: status.agentId } });
    if (!phoneWidth()) {
      const layout = layoutOf(client, workspaceId)!;
      let off: (() => void) | undefined, timer: ReturnType<typeof setTimeout> | null = null;
      const place = () => { if (!timer) return; clearTimeout(timer); timer = null; off?.(); panel(workspaceId, client, { intent: "background" }); };
      const look = () => { if (layout.get().tabs.some(t => !t.panelId.endsWith(panelId) && !t.panelId.includes("launcher"))) place(); };
      timer = setTimeout(place, 4000); off = layout.subscribe?.(look); look();
    } else if (assistantOpen(status).length) {
      // A phone with an open ask, a secret it asked for included (invariants 1153, 1246): the panel opens over the chat (Explorer), its asks first.
      setTimeout(() => panel(workspaceId, client), 1200);
    }
    return true;
  };
  const open = () => { if (!chat()) own.client.openScreen({ screenId, params: { view: "overseer", n: String(Date.now()) } }); };
  return { can, panel, chat, open };
}
