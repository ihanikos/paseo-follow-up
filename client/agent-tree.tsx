/**
 * The agents pill's tree (docs/client.md#the-agents-pill, invariant 907 `the-agents-pill-counts-the-whole-tree`): every
 * agent under a chat, at every depth, with its state, age and one line on what it is doing.
 *
 * Two ways in, one pill per chat:
 *  - Follow-up's own pill (client/pill.tsx) carries it under the ask whenever the chat has subagents. With Paseo's
 *    subagents pill still on screen (the default), it shows only when something needs the developer, so the counts
 *    are never said twice.
 *  - On a Paseo that lets a plugin stand in for its subagents pill (`addComposerPillItem({ replaces: "subagents" })`),
 *    Follow-up offers one; once the developer picks it in Paseo's Settings → Chat, Paseo mounts it in the subagents
 *    pill's slot and Follow-up's own pill steps aside in that chat (`replacedHere`).
 *
 * The counts come from the inbox list the pill already polls (`subagents[id].states`, no extra request); the tree and
 * its lines from `follow.agent-tree` with `lines`, only while it is open, every 15 s. Nothing here wakes an agent.
 */
import { Row } from "./settings-rows";
import { useEffect, useMemo, useState, useSyncExternalStore, type ComponentType } from "react";
import { View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PluginClientContext, PluginComposerPillPopoverProps } from "@getpaseo/plugin/client";
import { useRoutedRpc as useRpc } from "./fleet";
import { ComposerPill, Icon } from "@getpaseo/plugin/client/ui";
import { agentTreeRpc } from "../shared/contracts";
import { age, agentsPillOfferShown, capRows, countStates, firstSentence, leadState, MAX_INDENT, ROWS_ABOVE_MOVES, PILL_MARK, pillLabel, pillSegments, pillTitle, stateOf, treeAgentOf, treeHeading, treeRows, withAsk, type TreeRow, type TreeState } from "../shared/agent-tree";
import { treeCountsOf } from "../shared/inbox";
import type { InboxStore } from "./inbox-store";
import type { LiveStore } from "./live";
import { Pressable, Text } from "./text";
import { text, type Theme } from "./kit";
import { runningColor } from "./theme";
import { Spinner } from "./motion";
import { textNow, useText } from "./i18n";
import { useViewChoice } from "./view-choice";

export const AGENTS_ITEM_ID = "follow-up-agents";

/** Whether this Paseo takes Follow-up's stand-in for its subagents pill, and whether the developer picked it there. */
type Offer = { offered: boolean; picked: boolean };
const offer = (() => {
  let value: Offer = { offered: false, picked: false };
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: Offer) { if (next.offered === value.offered && next.picked === value.picked) return; value = next; for (const l of [...listeners]) l(); },
    subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
  };
})();
export const useReplaceOffer = (): Offer => useSyncExternalStore(offer.subscribe, offer.get, offer.get);
/** Tests and renders: set what the host offers. */
export const setReplaceOffer = (next: Offer) => offer.set(next);

/**
 * Settings → Display → Chats: the one place the stand-in is offered for good (`agentsPillOfferShown`),
 * shown only on a Paseo that takes it and until the developer picked it. Paseo keeps the switch in its own settings and
 * gives plugins no way to set it, so the row names the place in Paseo's words.
 */
export function AgentsPillSetup({ theme, compact }: { theme: Theme; compact: boolean }) {
  const tr = useText();
  const o = useReplaceOffer();
  if (!o.offered) return null;
  return <Row theme={theme} compact={compact} testID="follow-up-agents-pill-setup" title={tr("app.agentTree.replaceTitle")} line={o.picked ? tr("app.agentTree.replaceOn") : tr("app.agentTree.replaceHint")} />;
}

/** The tree's one-time line offering the stand-in: until picked or dismissed (kept per developer, `agents_pill_offer`). */
function OfferLine({ theme, compact }: { theme: Theme; compact: boolean }) {
  const tr = useText(); const c = theme.colors; const t = text(c, compact);
  const o = useReplaceOffer();
  const [answer, setAnswer] = useViewChoice<"dismissed" | null>("agents_pill_offer", null);
  if (!agentsPillOfferShown({ ...o, dismissed: answer === "dismissed" })) return null;
  return <View testID="follow-up-agents-pill-offer" style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, padding: 8, borderRadius: 8, backgroundColor: c.surface2 }}>
    <Icon name="ListTree" size={14} color={c.foregroundMuted} />
    <View style={{ flex: 1, gap: 2 }}>
      <Text style={[t.small, { color: c.foreground, fontWeight: "600" }]}>{tr("app.agentTree.replaceTitle")}</Text>
      <Text style={t.small}>{tr("app.agentTree.replaceHint")}</Text>
    </View>
    <Pressable accessibilityRole="button" onPress={() => setAnswer("dismissed")} hitSlop={6}
      style={(s: { pressed: boolean; hovered?: boolean }) => ({ paddingHorizontal: 6, minHeight: compact ? 44 : 22, justifyContent: "center", borderRadius: 6, backgroundColor: s.hovered || s.pressed ? c.surface1 : "transparent" })}>
      <Text style={t.small}>{tr("app.agentTree.offerDismiss")}</Text>
    </Pressable>
  </View>;
}
/** How often an open tree re-reads its rows and lines (a `stat` per row; a tail read only where a transcript changed). */
export const TREE_REFRESH_MS = 15_000;
export const treeKey = (agentId: string) => ["follow-up", "agent-tree", agentId] as const;

type Colors = Theme["colors"];

/** Paseo's marks, drawn the way its own pill draws them: a spinning ring, a hollow ring, an amber or red dot, a check. */
export function Mark({ state, c, size = 10 }: { state: TreeState; c: Colors; size?: number }) {
  const s = Math.max(8, Math.min(size, 12));
  const box = { width: 14, height: 18, alignItems: "center" as const, justifyContent: "center" as const };
  if (state === "working") return <View style={box}><Spinner color={runningColor(c)} size={s + 1} /></View>;
  if (state === "waiting") return <View style={box}><View style={{ width: s, height: s, borderRadius: s, borderWidth: 1.5, borderColor: runningColor(c) }} /></View>;
  if (state === "needs_input") return <View style={box}><View style={{ width: s - 1, height: s - 1, borderRadius: s, backgroundColor: c.statusWarning }} /></View>;
  if (state === "failed") return <View style={box}><View style={{ width: s - 1, height: s - 1, borderRadius: s, backgroundColor: c.statusDanger }} /></View>;
  return <View style={box}><Icon name="Check" size={s + 2} color={c.foregroundMuted} /></View>;
}

const STATE_KEY = { needs_input: "needsInput", failed: "failed", working: "working", waiting: "waiting", done: "done" } as const;

export type TreeDeps = { live: LiveStore; openAgent: (agentId: string) => void; archive: ((agentId: string) => Promise<void>) | null };

/**
 * The tree under the ask: "Agents · N", then each agent, live branches open and finished ones folded, then Archive N
 * finished. Reads `follow.agent-tree` with lines while mounted (shared by every mounted copy through one query key).
 */
export function AgentTreeSection({ agentId, workspaceId, theme, compact, close, deps, divided = false, capped = false, sheetTitled = false }: { agentId: string; workspaceId: string; theme: Theme; compact: boolean; close: () => void; deps: TreeDeps; divided?: boolean; capped?: boolean; sheetTitled?: boolean }) {
  const c = theme.colors; const t = text(c, compact); const tr = useText();
  const read = useRpc(agentTreeRpc);
  const queries = useQueryClient();
  const tree = useQuery({ queryKey: treeKey(agentId), queryFn: () => read({ agentId, lines: true }), refetchInterval: TREE_REFRESH_MS, staleTime: TREE_REFRESH_MS / 2 });
  useSyncExternalStore(deps.live.subscribe, deps.live.version, deps.live.version);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [archiving, setArchiving] = useState(false);
  const titleOf = (id: string) => deps.live.get(id)?.title ?? null;
  const agents = useMemo(() => (tree.data?.nodes ?? []).map(n => treeAgentOf(n, workspaceId, titleOf)), [tree.data, workspaceId]);
  const rows = useMemo(() => treeRows(agents, agentId, open, tr), [agents, agentId, open, tr]);
  const [all, setAll] = useState(false);
  const { shown, hidden, held } = capRows(rows, capped && !all ? ROWS_ABOVE_MOVES[compact ? "phone" : "desktop"] : null);
  const now = Date.now();
  const finished = agents.filter(a => stateOf(a) === "done");
  const archiveFinished = deps.archive && finished.length > 0 ? async () => {
    setArchiving(true);
    try { for (const a of finished) await deps.archive!(a.agentId).catch(() => undefined); }
    finally { setArchiving(false); void queries.invalidateQueries({ queryKey: treeKey(agentId) }); }
  } : null;
  return <View testID="follow-up-agent-tree" style={{ gap: 6, ...(divided ? { paddingTop: 12, borderTopWidth: 1, borderTopColor: c.border } : {}) }}>
    <Text accessibilityRole="header" style={compact ? t.section : [t.small, { fontWeight: "600" }]}>{treeHeading(countStates(agents), tr, compact && sheetTitled)}</Text>
    {!tree.data && (tree.isLoading ? <View style={{ paddingVertical: 4 }}><Spinner color={c.foregroundMuted} size={12} /></View> : <Text style={t.meta}>{tr("app.agentTree.empty")}</Text>)}
    {tree.data && !agents.length && <Text style={t.meta}>{tr("app.agentTree.empty")}</Text>}
    <View>{shown.map(r => <TreeRowView key={r.key} r={r} theme={theme} compact={compact} now={now}
      onOpen={id => { close(); deps.openAgent(id); }} onUnfold={k => setOpen(prev => new Set([...prev, k]))} />)}
      {hidden > 0 && <Pressable testID="follow-up-agent-tree-show-all" accessibilityRole="button" accessibilityState={{ expanded: all }} onPress={() => setAll(true)}
        style={(s: { pressed: boolean; hovered?: boolean }) => ({ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 6, minHeight: compact ? 44 : 26, borderRadius: 6, backgroundColor: s.hovered || s.pressed ? c.surface2 : "transparent" })}>
        <Icon name="ChevronDown" size={13} color={c.foregroundMuted} />
        <Text style={t.meta}>{held.length
          ? tr("app.agentTree.showAllLive", { more: tr("app.agentTree.showAll", { count: hidden }), live: pillSegments(countStates(held), tr).map(s => s.text).join(" · ") })
          : tr("app.agentTree.showAll", { count: hidden })}</Text>
      </Pressable>}
    </View>
    {!!tree.data?.more && <Text style={t.small}>{tr("app.agentTree.more", { count: tree.data.more })}</Text>}
    <OfferLine theme={theme} compact={compact} />
    {archiveFinished && !hidden && <View style={{ flexDirection: "row", marginHorizontal: -6 }}>
      <Pressable testID="follow-up-agent-tree-archive" accessibilityRole="button" disabled={archiving} onPress={() => void archiveFinished()}
        style={(s: { pressed: boolean; hovered?: boolean }) => ({ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 6, minHeight: compact ? 44 : 26, borderRadius: 6, backgroundColor: s.hovered || s.pressed ? c.surface2 : "transparent" })}>
        <Icon name="Archive" size={13} color={c.foregroundMuted} />
        <Text style={t.meta}>{archiving ? tr("app.agentTree.archiving") : tr("app.agentTree.archiveFinished", { count: finished.length })}</Text>
      </Pressable>
    </View>}
  </View>;
}

function TreeRowView({ r, theme, compact, now, onOpen, onUnfold }: { r: TreeRow; theme: Theme; compact: boolean; now: number; onOpen: (id: string) => void; onUnfold: (key: string) => void }) {
  const c = theme.colors; const t = text(c, compact); const tr = useText();
  const step = compact ? 12 : 16;
  const level = Math.min(r.depth, MAX_INDENT) - 1;
  const guides = Array.from({ length: level }, (_, i) => <View key={i} style={{ position: "absolute", left: 12 + i * step, top: 0, bottom: 0, width: 1, backgroundColor: c.border }} />);
  const pressable = (s: { hovered?: boolean; pressed?: boolean }) => ({ flexDirection: "row" as const, gap: 6, paddingLeft: 6 + level * step, paddingRight: 8, paddingVertical: compact ? 8 : 4, minHeight: compact ? 44 : undefined, borderRadius: 6, backgroundColor: s.hovered || s.pressed ? c.surface2 : "transparent" });
  if (r.kind === "more-done") return <View>{guides}<Pressable accessibilityRole="button" onPress={() => onUnfold(r.key)} style={pressable}>
    <Mark state="done" c={c} /><Text style={[t.meta, { paddingTop: 1 }]}>{tr("app.agentTree.moreDone", { count: r.count })}</Text></Pressable></View>;
  const a = r.agent;
  const state = tr(`app.agentTree.state.${STATE_KEY[r.state]}`);
  const asking = r.state === "needs_input" ? (typeof a.asking === "string" ? tr("app.agentTree.asking", { text: firstSentence(a.asking, 90) ?? a.asking }) : tr("app.agentTree.askingPermission")) : null;
  const second = asking ?? (r.folded ? tr("app.agentTree.foldedDone", { count: r.folded }) : a.line ?? state);
  const name = a.title ?? tr("app.pill.thisAgent");
  return <View>{guides}<Pressable testID={`follow-up-agent-tree-row-${a.agentId}`} accessibilityRole="button" accessibilityLabel={`${name}, ${state}${second !== state ? `: ${second}` : ""}`}
    onPress={() => r.folded ? onUnfold(r.key) : onOpen(a.agentId)} style={pressable}>
    <Mark state={r.state} c={c} />
    <View style={{ flex: 1, minWidth: 0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        {r.folded != null && <Icon name="ChevronRight" size={12} color={c.foregroundMuted} />}
        <Text numberOfLines={1} style={[t.label, { flexShrink: 1, fontWeight: r.state === "done" ? "500" : "600", color: r.state === "done" ? c.foregroundMuted : c.foreground }]}>{name}</Text>
        {!!a.elsewhere && <Text numberOfLines={1} style={[t.small, { flexShrink: 2 }]}>{a.elsewhere}</Text>}
        {(a.backgroundWork ?? 0) > 0 && <Text style={t.small}>{tr("app.agentTree.bgWork", { count: a.backgroundWork })}</Text>}
        <View style={{ flex: 1 }} />
        <Text style={[t.small, r.state === "needs_input" ? { color: c.statusWarning } : null]}>{age(a.lastActivityAt, now)}</Text>
      </View>
      <Text numberOfLines={1} style={[t.meta, asking ? { color: c.foreground } : null]}>{second}</Text>
    </View>
  </Pressable></View>;
}

/** Archive one agent through Paseo's client API (the same as Paseo's own pill), or null on a host without it. */
export function archiveAgent(client: PluginClientContext): ((agentId: string) => Promise<void>) | null {
  const agents = (client as unknown as { paseo?: { agents?: { ref?: (id: string) => { archive?: () => Promise<unknown> } } } }).paseo?.agents;
  if (typeof agents?.ref !== "function") return null;
  // A ref is a handle, no request: a host whose handle has no archive gets no Archive button.
  try { if (typeof agents.ref("follow-up-probe")?.archive !== "function") return null; } catch { return null; }
  return async agentId => {
    const ref = agents.ref!(agentId);
    if (typeof ref?.archive !== "function") throw new Error("This Paseo can't archive agents from a plugin.");
    await ref.archive();
  };
}

/**
 * Whether this Paseo lets a plugin pill stand in for its subagents pill. A host that lists what may be replaced says
 * so; otherwise an unknown `replaces` value is refused at registration only on a host that knows the field, so a probe
 * that registers one tells them apart (an older host takes it as a plain item that draws nothing, removed at once).
 */
export function replacesSupported(client: PluginClientContext): boolean {
  if (renderPreview()) return true;
  const host = client as unknown as { replaceablePills?: readonly string[]; addComposerPillItem?: (item: Record<string, unknown>) => () => void | Promise<void> };
  if (Array.isArray(host.replaceablePills)) return host.replaceablePills.includes("subagents");
  if (typeof host.addComposerPillItem !== "function") return false;
  try { const off = host.addComposerPillItem({ id: `${AGENTS_ITEM_ID}-probe`, title: textNow()("app.index.followUp"), Component: () => null, replaces: "follow-up-probe" }); void off(); return false; }
  catch { return true; }
}

/**
 * Render-only (scripts/screenshots.mjs `agent-tree`): draw the stand-in as a plain pill item, as a Paseo that took the
 * pick would in the subagents slot, on a harness Paseo that predates `replaces`. Never set outside the harness.
 */
const renderPreview = () => { try { return globalThis.localStorage?.getItem("follow-up:agents-pill-preview") === "1"; } catch { return false; } };

/** The agents Paseo mounted Follow-up's replacement on: Follow-up's own pill steps aside there. */
export interface Replaced { has(agentId: string): boolean; subscribe(listener: () => void): () => void; ever(): boolean }

type ItemDeps = TreeDeps & { inbox: InboxStore; ask: (agentId: string, workspaceId: string) => { label: string } | null; Popover: ComponentType<PluginComposerPillPopoverProps> };

/**
 * The replacement for Paseo's subagents pill, offered on a host that supports it (`replacesSupported`). Paseo mounts it
 * only where the developer picked it, so a mount is itself the pick. It draws the pill: Paseo's marks and words with
 * `segments` (the ask first), else the one most urgent state within the label cap; it opens the same popover as
 * Follow-up's own pill (the ask on top, the tree under it).
 */
export function contributeAgentsPillItem(client: PluginClientContext, deps: ItemDeps): { replaced: Replaced; dispose: () => void } | null {
  if (!replacesSupported(client)) return null;
  offer.set({ offered: true, picked: offer.get().picked });
  const mounted = new Map<string, number>();
  const listeners = new Set<() => void>();
  let picked = false;
  const changed = () => { for (const l of [...listeners]) l(); };

  function AgentsPill(props: { agentId: string; workspaceId: string; theme: Theme; openPopover: (C: ComponentType<PluginComposerPillPopoverProps>) => void }) {
    useEffect(() => {
      picked = true; if (!offer.get().picked) offer.set({ offered: true, picked: true });
      mounted.set(props.agentId, (mounted.get(props.agentId) ?? 0) + 1); changed();
      return () => { const n = (mounted.get(props.agentId) ?? 1) - 1; if (n > 0) mounted.set(props.agentId, n); else mounted.delete(props.agentId); changed(); };
    }, [props.agentId]);
    useSyncExternalStore(deps.inbox.subscribe, deps.inbox.version, deps.inbox.version);
    const tr = useText();
    const counts = treeCountsOf(deps.inbox.subagents(), props.agentId);
    const ask = deps.ask(props.agentId, props.workspaceId);
    if (!counts.all && !ask) return null;
    const shown = withAsk(counts, !!ask);
    const segments = [...(ask ? [{ mark: null, text: ask.label }] : []), ...pillSegments(counts, tr).map(s => ({ mark: s.state ? PILL_MARK[s.state] : null, text: s.text }))];
    const Pill = ComposerPill as unknown as ComponentType<Record<string, unknown>>;
    return <Pill icon={({ size }: { size: number }) => <Mark state={leadState(shown)} c={props.theme.colors} size={size} />} label={pillLabel(shown, tr)} segments={segments}
      title={pillTitle(counts, ask?.label ?? null, tr)} onPress={() => props.openPopover(deps.Popover)} />;
  }

  const off = (client as unknown as { addComposerPillItem: (item: Record<string, unknown>) => () => void | Promise<void> })
    .addComposerPillItem({ id: AGENTS_ITEM_ID, title: textNow()("app.index.followUp"), Component: AgentsPill, ...(renderPreview() ? {} : { replaces: "subagents" }) });
  return {
    replaced: { has: id => mounted.has(id), subscribe(l) { listeners.add(l); return () => { listeners.delete(l); }; }, ever: () => picked },
    dispose() { void off(); listeners.clear(); mounted.clear(); offer.set({ offered: false, picked: false }); },
  };
}

