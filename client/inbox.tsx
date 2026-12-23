import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { takeOneShot } from "./one-shot";
import { View } from "react-native";
import { Text } from "./text";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { flagHeadline, type Headline } from "../shared/headline";
import { nextAfter, snoozeUntil, wakeLabel, type InboxRow } from "../shared/inbox";
import { Button, focusSoon, rowDomId, type Theme } from "./kit";
import { raised } from "./theme";
import type { InboxStore } from "./inbox-store";
import type { HomeSources } from "./home-data";
import { putOff } from "./row-actions";
import { controlRpc } from "../shared/contracts";
import { textNow, useText } from "./i18n";
import { followDisplayDoc, subscribeDisplay } from "./display-store";
import { SIDEBAR_REQUEST_FRESH_MS, SIDEBAR_VIEW_ID, sidebarRequestDue } from "../shared/sidebar-setup";
import { english, type Tr } from "../shared/i18n";


export function useInbox<T>(store: InboxStore, select: () => T): T {
  useSyncExternalStore(store.subscribe, store.version, store.version);
  return select();
}

/** The row's headline, the same one the pill and the brief card use. A snoozed row keeps its reason, in muted tones. */
export const rowHeadline = (row: InboxRow, now: number): Headline | null => flagHeadline({ ...row, snooze: null }, now);

/** "until 09:00", "until Tue 09:00", "until next event": a Later's wake time for the Undo bar. */
export const laterLabel = (until: string, now: number, t: Tr = english) => { const w = wakeLabel({ until, at: new Date(now).toISOString() }, now); return w ? t("needsYou.inbox.until", { subject: w }) : t("needsYou.inbox.snoozed"); };

/**
 * The undo bar: in-surface, so it can carry an Undo action that host toasts can't. Lasts 6 s. Says Signed off or Later.
 * It waits while its Undo has focus or the pointer (resuming with at least 2 s), and Escape closes it. After Undo,
 * focus goes to the restored row, since the bar that had it is gone.
 */
export function UndoBar({ store, theme, touch }: { store: InboxStore; theme: Theme; touch: boolean }) {
  const tr = useText();
  const c = theme.colors;
  const recent = useInbox(store, () => store.recent());
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const held = focused || hovered;
  const left = useRef<number | null>(null);
  useEffect(() => { left.current = null; setFocused(false); setHovered(false); }, [recent]);
  useEffect(() => {
    if (!recent || held) return;
    const ms = left.current ?? Math.max(0, 6_000 - (Date.now() - recent.at));
    const start = Date.now();
    const id = setTimeout(() => store.clearRecent(), ms);
    return () => { clearTimeout(id); left.current = Math.max(2_000, ms - (Date.now() - start)); };
  }, [recent, held, store]);
  useEffect(() => {
    const doc = (globalThis as { document?: { addEventListener(t: string, f: (e: { key: string }) => void): void; removeEventListener(t: string, f: (e: { key: string }) => void): void } }).document;
    if (!recent || !focused || !doc) return;
    const onKey = (e: { key: string }) => { if (e.key === "Escape") store.clearRecent(); };
    doc.addEventListener("keydown", onKey);
    return () => doc.removeEventListener("keydown", onKey);
  }, [recent, focused, store]);
  if (!recent) return null;
  const what = recent.kind === "sign_off" ? textNow()("needsYou.inbox.markedRead") : textNow()("needsYou.inbox.later", { subject: laterLabel(recent.until, Date.now(), tr) });
  const restored = recent.kind === "later_ws" ? recent.key : recent.agentIds[0] ? `agent:${recent.agentIds[0]}` : undefined;
  const undo = () => { void store.undo().then(() => { if (restored) focusSoon(rowDomId(restored)); }); };
  return <View role="status" accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: touch ? 52 : 40, paddingLeft: 12, paddingRight: 4, borderRadius: 8, backgroundColor: c.surface1, borderWidth: 1, borderColor: c.border, ...raised(c) }}>
    {recent.kind !== "sign_off"
      ? <Icon name="AlarmClock" size={15} color={c.foregroundMuted} />
      : <Icon name="CircleCheck" size={15} color={c.statusSuccess} />}
    {/* Title first and cut on its own, so the time always shows: "TKT-3101 Retry write-up · Later until tomorrow 09:00". */}
    {/* Phones stack the two, so neither is cut to a stub; wide screens keep one line. */}
    <View style={touch ? { flex: 1, minWidth: 0, paddingVertical: 6 } : { flex: 1, flexDirection: "row", alignItems: "center", minWidth: 0 }}>
      <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: touch ? 14 : 12 }}>{recent.label}</Text>
      <Text numberOfLines={1} style={{ flexShrink: 0, color: c.foregroundMuted, fontSize: touch ? 13 : 12 }}>{touch ? what : `\u00a0· ${what}`}</Text>
    </View>
    <Button theme={theme} compact={touch} kind="ghost" icon="Undo2" title={tr("needsYou.inbox.undo")} accessibilityLabel={tr("needsYou.inbox.undo2", { what: what, label: recent.label })} onPress={undo}
      onInteract={e => { if (e === "focus" || e === "blur") setFocused(e === "focus"); else setHovered(e === "hoverIn"); }} />
  </View>;
}

/**
 * Whether Follow-up's sidebar view is the sidebar: it lists the same agents, so the sidebar item's badge would repeat it.
 * Paseo 0.21+ says so itself (`client.sidebarView.isActive` + `subscribe`, invariant 801): the choice, even while the
 * phone's drawer is closed. Older Paseo has no controller, so the view's mounts are counted as before. Both count:
 * a view another host's copy drew is still on screen.
 */
const sidebarViews = { mounted: 0, listeners: new Set<() => void>() };
const notifySidebarViews = () => sidebarViews.listeners.forEach(fn => fn());
const subscribeSidebarViews = (fn: () => void) => { sidebarViews.listeners.add(fn); return () => { sidebarViews.listeners.delete(fn); }; };
export function useSidebarViewMounted() {
  useEffect(() => {
    sidebarViews.mounted += 1; notifySidebarViews();
    return () => { sidebarViews.mounted -= 1; notifySidebarViews(); };
  }, []);
}
/** Paseo 0.21's `client.sidebarView`, limited to what Follow-up uses. */
export type SidebarViewController = { isActive(viewId: string): boolean; select(viewId: string): Promise<void>; subscribe(listener: () => void): () => void; selectDefault?(): Promise<void> };
/** The host's controller, or null on Paseo < 0.21 (no `client.sidebarView`, or a shape this copy doesn't know). */
export function sidebarViewController(client: PluginClientContext): SidebarViewController | null {
  const c = (client as { sidebarView?: Partial<SidebarViewController> }).sidebarView;
  return c && typeof c.isActive === "function" && typeof c.select === "function" && typeof c.subscribe === "function" ? c as SidebarViewController : null;
}
let controller: SidebarViewController | null = null;
const controllerActive = () => { try { return controller?.isActive(SIDEBAR_VIEW_ID) === true; } catch { return false; } };
/** Whether this Paseo has sidebar views and Follow-up registered its own (setup's sidebar group, invariant 289). */
let sidebarViewOffered = false;
export function markSidebarViewOffered() { sidebarViewOffered = true; }
export function useSidebarViewOffered(): boolean { return sidebarViewOffered; }
export function useSidebarViewActive(): boolean {
  return useSyncExternalStore(subscribeSidebarViews, () => controllerActive() || sidebarViews.mounted > 0, () => false);
}
/** True on a Paseo that lets Follow-up switch the sidebar to its view (setup's one click, invariant 801). */
export function useSidebarViewSelectable(): boolean {
  return useSyncExternalStore(subscribeSidebarViews, () => controller !== null, () => false);
}
/** Makes Follow-up's view the sidebar on this device; false when this Paseo can't (or the switch failed). */
export async function selectSidebarView(): Promise<boolean> {
  if (!controller) return false;
  try { await controller.select(SIDEBAR_VIEW_ID); return true; } catch { return false; }
}

/** Puts Paseo's own sidebar list back on this device (an agent's `use_sidebar_view` view=default): `selectDefault`,
 * else `select("default")`, Paseo's id for its own list. False when this Paseo can't (or the switch failed). */
export async function selectDefaultSidebarView(): Promise<boolean> {
  if (!controller) return false;
  try { if (typeof controller.selectDefault === "function") await controller.selectDefault(); else await controller.select("default"); return true; } catch { return false; }
}

/**
 * Which agent requests this device applied: one key per request (`follow-up:sidebar-view-applied:<at>`, `<at>|default` for
 * a request for Paseo's own list), set only once the switch worked, never one
 * fixed key (shared-browser-storage-is-written-per-entry, invariant 314): each host's copy applies its own host's
 * requests over one localStorage. Keys past the fresh window are dropped when a request is applied.
 */
const APPLIED_PREFIX = "follow-up:sidebar-view-applied:";
const appliedInMemory = new Set<string>();
const local = (): Storage | undefined => { try { return (globalThis as { localStorage?: Storage }).localStorage; } catch { return undefined; } };
const inFlight = new Set<string>();
/** A request's applied id: its `at`, plus `|default` for a request to put Paseo's own list back. */
const appliedId = (at: string, view: "follow-up" | "default") => view === "default" ? `${at}|default` : at;
const appliedRequest = (id: string): string | null => {
  if (appliedInMemory.has(id)) return id;
  try { return local()?.getItem(APPLIED_PREFIX + id) != null ? id : null; } catch { return null; }
};
const markApplied = (id: string, now: number) => {
  appliedInMemory.add(id);
  const store = local();
  if (!store) return;
  try {
    const stale: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key?.startsWith(APPLIED_PREFIX) && !(now - Date.parse(key.slice(APPLIED_PREFIX.length).replace(/\|default$/, "")) <= 2 * SIDEBAR_REQUEST_FRESH_MS)) stale.push(key);
    }
    for (const key of stale) store.removeItem(key);
    store.setItem(APPLIED_PREFIX + id, "1");
  } catch { /* memory only */ }
};

/**
 * Adopts the host's controller (call once Follow-up registered its view) and applies an agent's `use_sidebar_view`
 * (Display `sidebar_view_request`): each open device switches once per request, only while it is fresh
 * (`sidebarRequestDue`). Without a controller nothing is adopted and requests are left alone.
 */
export function installSidebarViewChoice(client: PluginClientContext): () => void {
  const own = sidebarViewController(client);
  if (!own) return () => undefined;
  controller = own;
  let offController: () => void = () => undefined;
  try { offController = own.subscribe(notifySidebarViews); } catch { /* stopped */ }
  notifySidebarViews();
  const offDoc = followDisplayDoc(doc => {
    if (doc.status !== "ready") return;
    const request = (doc.values as { sidebar_view_request?: unknown } | undefined)?.sidebar_view_request;
    const now = Date.now();
    const at = (request as { at?: unknown } | undefined)?.at;
    const view = (request as { view?: unknown } | undefined)?.view === "default" ? "default" : "follow-up";
    // The applied mark names the view too, so two hosts' requests stamped the same millisecond for different views
    // both switch; a Follow-up request keeps the bare `at` key earlier copies wrote.
    const id = typeof at === "string" ? appliedId(at, view) : null;
    if (!id || inFlight.has(id) || !sidebarRequestDue(request, appliedRequest(id) ? at as string : null, now)) return;
    // Applied only once the switch worked: a refused or failed one is tried again on the request's next delivery while
    // it is fresh; the in-flight guard keeps a second delivery from switching twice meanwhile.
    inFlight.add(id);
    void (view === "default" ? selectDefaultSidebarView() : selectSidebarView())
      .then(ok => { if (ok) markApplied(id, Date.now()); })
      .finally(() => inFlight.delete(id));
  });
  return () => {
    offDoc(); try { offController(); } catch { /* already gone */ }
    if (controller === own) { controller = null; notifySidebarViews(); }
  };
}

/** ⌘K items and /ok. The keyboard path is ⌘K, "ok", Enter. */
export function contributeInboxCommands(client: PluginClientContext, store: InboxStore, live: HomeSources["live"], openNext: (from: string | null) => void) {
  // The moves' titles are in Follow-up's language (invariant 199): registered again when it changes.
  const moveItems = (t: Tr) => [
    client.addCommandCenterItem({ id: "inbox-sign-off-next", title: t("commands.signOffNext"), icon: "ArrowRight", keywords: ["ok", "done", "ack", "read", "needs you", "sign off", "next"], context: "agent",
      onSelect({ agent }) { void store.signOff([agent.id]); openNext(agent.id); } }),
    client.addCommandCenterItem({ id: "inbox-sign-off", title: t("commands.signOff"), icon: "Check", keywords: ["ok", "done", "ack", "read", "needs you", "sign off"], context: "agent",
      onSelect({ agent }) { void store.signOff([agent.id]); } }),
    client.addCommandCenterItem({ id: "inbox-later", title: t("commands.laterTomorrow"), icon: "AlarmClock", keywords: ["ok", "snooze", "later", "needs you"], context: "agent",
      // The chat of a workspace whose own needs wait (no flag on its main agent): they are what Later puts off.
      onSelect({ agent, workspace }) {
        const w = live.get(workspace.id);
        const own = w?.mainAgentId === agent.id && !store.rows().some(r => r.agentId === agent.id && r.needs);
        void putOff({ sources: { inbox: store, live }, control: input => client.rpc(controlRpc, input) },
          { key: own ? `ws:${workspace.id}` : `agent:${agent.id}`, agentId: agent.id, workspaceId: workspace.id, title: w?.title ?? agent.title ?? "" }, snoozeUntil("tomorrow", new Date()));
      } }),
  ];
  let shown = textNow();
  let moves = moveItems(shown);
  const offDisplay = subscribeDisplay(() => {
    const next = textNow();
    if (next("commands.signOffNext") === shown("commands.signOffNext") && next("commands.laterTomorrow") === shown("commands.laterTomorrow")) return;
    for (const r of moves) r();
    shown = next; moves = moveItems(next);
  });
  const removers = [
    client.addCommandCenterItem({ id: "inbox-undo", title: textNow()("needsYou.inbox.followUpUndoLastReadOrLater"), icon: "Undo2", keywords: ["ok", "undo", "needs you", "sign off", "later", "snooze"], context: "global",
      onSelect() { void store.undo(); } }),
    client.addCommandCenterItem({ id: "inbox-next", title: textNow()("needsYou.inbox.followUpNextNeedsYou"), icon: "Inbox", keywords: ["ok", "next", "needs you", "inbox"], context: "global",
      onSelect() { openNext(null); } }),
    client.addSlashCommand({ name: "ok", description: textNow()("needsYou.inbox.markThisAgentReadOkNextOpens"), argumentHint: textNow()("needsYou.inbox.next"), context: "agent",
      onSubmit({ agent, args }) { void store.signOff([agent.id]); if (/^\s*next\b/i.test(args)) openNext(agent.id); } }),
  ];
  return () => { offDisplay(); for (const r of moves) r(); for (const r of removers) r(); };
}

/** "Sign off & next" target, honouring D9 and skipping the agent just signed off. */
export function nextTarget(store: InboxStore, from: string | null, archived?: ReadonlySet<string>, keep?: (r: InboxRow) => boolean): InboxRow | null {
  return nextAfter(store.rows(), from, Date.now(), archived, keep);
}

/**
 * Follow-up's screen relays "& next": opening the screen with `next` hands off to the host's navigation. Timeline
 * items get no navigation, so the brief card and the created-agent card relay "open this agent" (`open`) and the
 * created-workspace card "open this workspace" (`openWorkspace`, which lands on that workspace's Follow-up panel).
 */
export function useNextRelay(store: InboxStore, params: Record<string, string>, openAgent: ((row: InboxRow) => void) | undefined, openWorkspace?: (workspaceId: string) => void, archived?: () => ReadonlySet<string>, keep?: (r: InboxRow) => boolean) {
  const ready = useInbox(store, () => !!store.data());
  useEffect(() => {
    const token = params.next;
    if (!token) return;
    // One-shot (invariant 452): taken once per page, so Home mounted again with this route never relays it again.
    if (params.openWorkspace) { if (!openWorkspace || !takeOneShot("next", token)) return; openWorkspace(params.openWorkspace); return; }
    if (!openAgent || !ready || !takeOneShot("next", token)) return;
    if (params.open) { openAgent({ agentId: params.open } as InboxRow); return; }
    // Display's filters (shared/filters.ts): "& next" stays inside them.
    const target = nextTarget(store, params.from ?? null, archived?.(), keep);
    if (target) openAgent(target);
  }, [params.next, params.from, params.open, params.openWorkspace, ready, openAgent, openWorkspace, archived, store, keep]);
}
