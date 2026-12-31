import { useText } from "./i18n";
import { memo, useSyncExternalStore } from "react";
import { WithFleet } from "./fleet-view";
import { ChatAnswersSeen } from "./chat-seen";
import { View } from "react-native";
import { Text } from "./text";
import type { PluginButtonIconProps, PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon, SidebarRow } from "@getpaseo/plugin/client/ui";
import { LOG_WORKSPACE_IDS_MAX, logRpc } from "../shared/contracts";
import { isMissingMethod } from "../shared/errors";
import { followUpLog, type LogLine } from "../shared/home";
import { listRead, workspacesFeedRead, keptListRead } from "./list-read";
import { LIST_FINGERPRINT } from "../shared/list-fingerprint";
import { keptListSchema, type KeptList } from "../shared/list-trust";
import { openFeed, type Feed } from "./feeds";
import { applyEntryPatch, isArchivedEntry, sameJson, listEntry, listEntrySchema, readStampsSchema, splitReadStamps, withReadStamps, type ArchivedListWorkspace, type EntryPatch, type ListEntry, type ListWorkspace, type ReadStamps } from "../shared/list";
import type { Workspace } from "../shared/model";
import { activeNeeds, needsYou } from "../shared/attention";
import { useSidebarViewActive } from "./inbox";
import { useSidebarNeeds, HostWorkspaces, type HomeSources, type PaseoWorkspaces } from "./home-data";
import { CountBadge, SidebarGear, useDisplayNow } from "./sidebar-rows";
import { catchUpRowOn, followUpRowActive, oneRowOn, sidebarBadges } from "../shared/sidebar-rows";
import { OneSidebarRow, type OneRowLinks } from "./one-row";
import { onVisible, whileVisible } from "./visibility";
import { FOLLOW_UP_ICON, NEED_DOT, needDotBox } from "./follow-up-icon";
import { WhatsNewGate } from "./release-notes";
import { SetupGate } from "./setup-gate";
import { ViewSync } from "./view-store";
import { ToastHost } from "./toasts";
import { newer, opened, resyncs } from "./live-copies";
import { pendingAnswers, pendingKey, settlePendingAnswers, subscribePendingAnswers } from "./pending-answers";
import { settledAnswers, withPendingAnswers } from "../shared/optimistic-answers";
import { pendingRemovals, settleRemovals, subscribePendingRemovals } from "./pending-removals";
import { settledRemovals, withPendingRemovals } from "../shared/optimistic-removals";
import { pendingPatches, settlePatches, subscribePendingPatches } from "./pending-patches";
import { settledPatches, withPendingPatches } from "../shared/optimistic-patches";
export { acceptWorkspace } from "./live-copies";
import { z } from "zod";
import { largeChanged, recallLastKnown, registerLastKnown } from "./last-known";
import { freeWait } from "./kept-large";
import { LARGE_WAIT_MS } from "../shared/last-known";

export { keptListSchema, type KeptList };
type KeptStamps = z.infer<typeof readStampsSchema>;
const keptEntries = (kept: KeptList): ListEntry[] => Array.isArray(kept) ? kept : kept.entries;

/** The backstop poll; agent changes `nudge` it sooner (1.4.0). Nothing while the app is hidden. */
const POLL_MS = 15_000;

/** One shared poll of tracked workspaces for the pills, header-button dots and the sidebar count. */
export function createLiveStore(client: PluginClientContext) {
  /** Each followed workspace in its list form (shared/list.ts); a surface that draws detail reads it with follow.get. */
  let workspaces = new Map<string, ListWorkspace>();
  /** Archived ones, only for search ("Archived" at the bottom of results): name and PRs only. */
  let archived: ArchivedListWorkspace[] = [];
  let version = 0;
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let nudged: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  /** The worker's list revision this store holds; each poll asks only for what changed since (1.3.0-beta.4). */
  let revision: number | undefined;
  let all = new Map<string, ListEntry>();
  const emit = () => { version++; for (const l of listeners) l(); };
  /**
   * answering-is-optimistic: what every surface reads is the worker's copy with the developer's answers in flight
   * overlaid (shared/optimistic-answers.ts). Cached per workspace object and per pending set, so selectors stay stable.
   */
  // every-remove-is-instant: the developer's removals in flight are overlaid the same way (shared/optimistic-removals.ts).
  // a-click-draws-in-its-frame: and the developer's workspace patches in flight (shared/optimistic-patches.ts).
  let shown = new Map<string, { from: ListWorkspace; pending: object; removed: object; patched: object; w: ListWorkspace }>();
  const view = (w: ListWorkspace): ListWorkspace => {
    const pending = pendingAnswers(); const removed = pendingRemovals(); const patched = pendingPatches(); const hit = shown.get(w.id);
    if (hit && hit.from === w && hit.pending === pending && hit.removed === removed && hit.patched === patched) return hit.w;
    // Frozen, as the worker's snapshots are, so what is asked of an unchanged workspace is answered once (perSnapshot).
    const out = Object.freeze(withPendingPatches(withPendingRemovals(withPendingAnswers(w, pending, pendingKey), removed), patched));
    shown.set(w.id, { from: w, pending, removed, patched, w: out });
    return out;
  };
  /** The worker's copy settled these answers (recorded, or answered or withdrawn elsewhere): drop what was kept. */
  const settle = (list: Iterable<ListEntry>) => {
    const entries = [...list];
    const removed = pendingRemovals();
    if (Object.keys(removed).length) { const gone = entries.flatMap(w => isArchivedEntry(w) ? [] : settledRemovals(w, removed)); if (gone.length) settleRemovals(gone); }
    const patched = pendingPatches();
    if (Object.keys(patched).length) { const done = entries.flatMap(w => settledPatches(w, patched)); if (done.length) settlePatches(done); }
    const pending = pendingAnswers(); if (!Object.keys(pending).length) return;
    const keys = entries.flatMap(w => isArchivedEntry(w) ? [] : settledAnswers(w, pending, pendingKey));
    if (keys.length) settlePendingAnswers(keys);
  };
  const offPending = subscribePendingAnswers(emit);
  const offRemovals = subscribePendingRemovals(emit);
  const offPatches = subscribePendingPatches(emit);
  let feed: Feed | null = null;
  const pushed = () => feed?.live === true;
  /** Each workspace's read stamps (read-stamps-never-count): they arrive apart from its entry and are filled back in here. */
  let stamps = new Map<string, ReadStamps>();
  const hold = (next: Map<string, ListEntry>) => {
    all = next;
    workspaces = new Map([...all.values()].filter((w): w is ListWorkspace => !isArchivedEntry(w)).map(w => [w.id, w]));
    archived = [...all.values()].filter(isArchivedEntry);
  };
  /**
   * a-change-sends-only-what-changed (invariant 253): each entry as the worker last sent it (bare, before stamps and
   * before a newer whole read replaced it on screen) and the revision it arrived at. A patch applies to that copy only
   * when its `from`..`to` range includes that revision; otherwise the store reads the list whole once.
   */
  let bases = new Map<string, { entry: ListEntry; at: number }>();
  /** The worker answered this store at least once (a kept list from the last client doesn't count). */
  let heard = false;
  /**
   * a-feed-resumes-from-its-revision (invariant 888): the feed's input names the revision this store holds, kept
   * current on the one object. Follow-up's own resubscribe (client/feeds.ts) and Paseo's replay after a websocket
   * reconnect both send this object, so the worker answers with what changed since instead of the whole list
   * (readout #8: a reconnect resent ~0.4-0.6 MB). A worker that restarted, or another host, has no such revision and
   * answers whole (server/list-cache.ts `floor`), as before.
   */
  const feedInput: { since?: number; patch: true; maps: true } = { patch: true, maps: true };
  const held = (next: number | undefined) => { revision = next; if (next === undefined) delete feedInput.since; else feedInput.since = next; };
  // a-client-restart-never-blanks-follow-up (invariant 213): the last client's list draws the first frame.
  // On the phone the records arrive a moment later (invariant 873): drawn then, unless the worker answered first.
  // a-feed-resumes-from-its-revision: a kept list that names its revision is the worker's copy at that revision (bare
  // entries and their read stamps), so the store holds it as if it had just read it, and the feed asks for what changed
  // since. One that arrives late (the phone's device records, after the feed has subscribed), names none (an older
  // client kept it) or names another build's fingerprint only draws; the feed's first event replaces it whole. Another
  // build parsed the worker's copy with its own schemas (a field it doesn't know is gone), so it isn't this worker's
  // copy at that revision: a delta from it would never resend the entries it dropped fields of.
  const draw = (kept: KeptList) => {
    if (Array.isArray(kept) || kept.fingerprint !== LIST_FINGERPRINT || feedOpen) { hold(new Map(keptEntries(kept).map(w => [w.id, w]))); return; }
    stamps = new Map(Object.entries(kept.stamps) as [string, ReadStamps][]);
    bases = new Map(kept.entries.map(w => [w.id, { entry: w, at: kept.revision }]));
    hold(new Map(kept.entries.map(w => [w.id, withReadStamps(w, stamps.get(w.id))])));
    held(kept.revision);
  };
  let feedOpen = false;
  const recalled = recallLastKnown("workspaces", keptListRead, kept => { if (stopped || heard || all.size) return; draw(kept); emit(); },
    () => { if (stopped || heard) return; stamps = new Map(); bases = new Map(); hold(new Map()); held(undefined); emit(); });
  if (recalled.value) draw(recalled.value);
  // Kept with its revision only while every held entry is the worker's copy at it (a stale patch is waiting on a resync).
  const offKeep = registerLastKnown("workspaces", (): KeptList | null => !all.size ? null
    : revision !== undefined && bases.size === all.size ? { revision, entries: [...bases.values()].map(b => b.entry), stamps: Object.fromEntries(stamps) as KeptStamps, fingerprint: LIST_FINGERPRINT }
    : [...all.values()], { stamp: () => revision ?? version });
  let resyncing = false;
  const resync = () => {
    if (resyncing || stopped) return;
    resyncing = true;
    void client.rpc(listRead, { patch: true, maps: true }).then(r => { if (!stopped) apply(r); }).catch(() => undefined).finally(() => { resyncing = false; });
  };
  const apply = (result: { full?: boolean; workspaces: ListEntry[]; patches?: EntryPatch[]; removed?: string[]; revision?: number; since?: number; reads?: Record<string, ReadStamps> }) => {
      heard = true;
      const diff = result.full === false;
      const reads = result.reads ?? {};
      const at = result.revision ?? 0;
      // a-delta-feed-heals-itself (invariant 290): a delta is right only on the copy it was made from. One that starts
      // past what this store holds (an event it never got) reads the list whole; one older than what it holds (late,
      // out of order) changes nothing. A worker that sends no `since` (older) is applied as before.
      if (diff && result.since !== undefined) {
        if (revision === undefined || result.since > revision) { resync(); return; }
        if (result.revision !== undefined && result.revision < revision) return;
      }
      if (diff && !result.workspaces.length && !result.patches?.length && !result.removed?.length && !Object.keys(reads).length) return;
      const next = diff ? new Map(all) : new Map<string, ListEntry>();
      const was = bases;
      if (!diff) { stamps = new Map(); bases = new Map(); }
      for (const [id, s] of Object.entries(reads)) stamps.set(id, s);
      for (const id of result.removed ?? []) { next.delete(id); stamps.delete(id); bases.delete(id); }
      const sent: ListEntry[] = [];
      // An entry a whole list resends unchanged keeps the revision it changed at, so an open view doesn't re-read it.
      for (const w of result.workspaces) { const old = was.get(w.id); bases.set(w.id, { entry: w, at: !diff && old && sameJson(old.entry, w) ? old.at : at }); sent.push(w); }
      let stale = false;
      for (const p of result.patches ?? []) {
        const base = bases.get(p.id);
        if (!base || base.at < p.from || base.at >= p.to) { stale = true; continue; }
        const parsed = listEntrySchema.safeParse(applyEntryPatch(base.entry, p));
        if (!parsed.success) { stale = true; continue; }
        bases.set(p.id, { entry: parsed.data, at }); sent.push(parsed.data);
      }
      for (const w of sent) { const filled = withReadStamps(w, stamps.get(w.id)); next.set(w.id, diff ? newer(all.get(w.id), filled) : filled); }
      // Stamps alone: the held entry with its new stamps (a new object only for those workspaces).
      const ids = new Set(sent.map(w => w.id));
      for (const id of Object.keys(reads)) { const held = next.get(id); if (held && !ids.has(id)) next.set(id, withReadStamps(held, stamps.get(id))); }
      hold(next); held(result.revision);
      largeChanged("workspaces");
      settle(sent);
      emit();
      if (stale) resync();
  };
  // Paseo 0.15: poll the revision diff. 0.16: the worker pushes the same diff (follow.workspaces-feed), and nothing polls.
  const poll = async () => {
    try {
      const result = await client.rpc(listRead, revision === undefined ? { patch: true, maps: true } : { since: revision, patch: true, maps: true });
      if (stopped || pushed()) return;
      apply(result);
    } catch { /* Keep the last answer through restarts and disconnects. */ }
    finally { if (!stopped && !pushed()) { if (timer) clearTimeout(timer); timer = whileVisible(POLL_MS, () => void poll()); } }
  };
  // The feed went down (the worker restarted): read now and poll until it is back.
  const openList = () => {
    if (feedOpen || stopped) return;
    feedOpen = true;
    feed = openFeed(client, workspacesFeedRead, feedInput, { event: event => { if (!stopped) apply(event); }, down: () => { if (timer) clearTimeout(timer); void poll(); }, up: () => { if (timer) clearTimeout(timer); timer = null; } });
    if (!feed) void poll();
  };
  // a-big-list-is-kept-too: a list kept in IndexedDB arrives a moment later, and the feed waits for it (briefly) so it
  // can ask for what changed since instead of the whole list. Nothing kept there: opened now.
  if (recalled.loading) { const stopWait = freeWait(LARGE_WAIT_MS, openList); void recalled.loading.then(() => { stopWait(); openList(); }); } else openList();
  // The store keeps list forms only: a read's full workspace is projected (shared/list.ts listEntry) before it's held.
  // A read names the list revision it was answered at (a-delta-feed-heals-itself): one older than the list copy never
  // replaces it, whatever its updatedAt says (an alert moves none). An older worker names none: updatedAt decides.
  const accept = (w: Workspace, readRevision?: number) => {
    const held = all.get(w.id);
    if (!held || Date.parse(w.updatedAt) < Date.parse(held.updatedAt)) return;
    const base = bases.get(w.id);
    if (readRevision !== undefined && base && base.at > readRevision) return;
    const entry = listEntry(w);
    // A whole read carries fresh stamps: keep them for the entries the feed sends bare after it.
    const read = splitReadStamps(entry).stamps; if (read) stamps.set(w.id, read);
    hold(new Map(all).set(w.id, entry));
    settle([entry]);
    emit();
  };
  opened.add(accept);
  resyncs.add(resync);
  const offVisible = onVisible(() => { if (pushed()) return; if (timer) clearTimeout(timer); void poll(); });
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    version: () => version,
    get: (id: string) => { const w = workspaces.get(id); return w && view(w); },
    all: () => [...workspaces.values()].map(view),
    /** The worker answered at least once (a kept list from the last client doesn't count): kept-sidebar.ts swaps then. */
    heard: () => heard,
    archived: () => archived,
    /** After an action: the feed pushes the change by itself; polling hosts read at once. */
    refresh: () => { if (pushed()) return; if (timer) clearTimeout(timer); void poll(); },
    /** Paseo reported an agent change: one diff read soon, however many updates arrive together. */
    nudge: () => { if (nudged || stopped || pushed()) return; nudged = setTimeout(() => { nudged = null; if (timer) clearTimeout(timer); void poll(); }, 1_500); },
    /** A fresh read of one workspace this store follows; kept only if newer (acceptWorkspace). */
    accept,
    /** The list revision this store's copy of a workspace changed at: an open view's read older than it is behind. */
    revisionOf: (id: string): number | undefined => bases.get(id)?.at,
    /** Read the list whole once (an action found its row already gone). */
    resync,
    /**
     * What Follow-up did on its own since `since` (the Activity page): the worker's follow.log, which reads every stored
     * batch, since the list carries no settled ones (a-list-carries-live-work). An older worker has no follow.log but
     * sends every batch in the list, so this store's own copy answers.
     */
    // The Activity page's log from the worker (follow.log). Only an older worker without it falls back to the lines its
    // whole list carries; a timeout or any other failure rejects, so it's never kept as the answer.
    log: (since: number, workspaceIds?: readonly string[]): Promise<LogLine[]> => client.rpc(logRpc, { since, ...(workspaceIds && workspaceIds.length <= LOG_WORKSPACE_IDS_MAX ? { workspaceIds: [...workspaceIds] } : {}) })
      .then(r => { const only = workspaceIds && workspaceIds.length > LOG_WORKSPACE_IDS_MAX ? new Set(workspaceIds) : undefined; return (r.lines as LogLine[]).filter(l => !only || only.has(l.workspaceId)); })
      .catch(error => { if (!isMissingMethod(error, logRpc.name)) throw error; const only = workspaceIds && new Set(workspaceIds); return followUpLog([...workspaces.values()].map(view).filter(w => !only || only.has(w.id)), since); }),
    stop() { stopped = true; offKeep(); recalled.cancel(); offPending(); offRemovals(); offPatches(); shown = new Map(); opened.delete(accept); resyncs.delete(resync); feed?.stop(); offVisible(); if (timer) clearTimeout(timer); if (nudged) clearTimeout(nudged); listeners.clear(); },
  };
}
export type LiveStore = ReturnType<typeof createLiveStore>;

export function useLive<T>(store: LiveStore, select: () => T): T {
  useSyncExternalStore(store.subscribe, store.version, store.version);
  return select();
}

/** The header button's icon: Follow-up's mark. While the workspace needs you, its end dot turns into the warning dot. */
export function headerIcon(store: LiveStore, paseo?: () => PaseoWorkspaces | undefined) {
  return function HeaderIcon(props: PluginButtonIconProps) {
    const tr = useText();
    const need = useLive(store, () => { const w = store.get(props.workspaceId); return w ? activeNeeds(w).length : 0; });
    return <View style={{ width: props.size, height: props.size }}>
      <Icon icon={FOLLOW_UP_ICON} size={props.size} color={props.color} />
      {/* On screen whenever this workspace's chats are: a chat answer that lands in view counts as read (client/chat-seen.tsx). */}
      <ChatAnswersSeen workspaceId={props.workspaceId} />
      <HostWorkspaces paseo={paseo?.()} />
      {need > 0 && <View testID="follow-up-need-dot" accessibilityLabel={tr("app.live.needYou", { count: need })} style={{ position: "absolute", ...needDotBox(props.size), width: NEED_DOT, height: NEED_DOT, borderRadius: NEED_DOT / 2, backgroundColor: props.theme.colors.statusWarning }} />}
    </View>;
  };
}

/**
 * Follow-up's one sidebar item. Its badge is the Needs-you count (agents flagged and not snoozed); with the
 * inbox off it counts workspaces that need you instead. Hidden at zero. While the Phase 2 sidebar view is
 * mounted, that view already lists the same agents right below, so the badge hides and the item stays as the
 * way into the full screen.
 */
export function sidebarItem(sources: HomeSources, screenId: string, links: { openSettings?: (category?: string) => void } & Omit<OneRowLinks, "openSettings"> = {}) {
  // With two hosts or more the count is every host's (one-needs-you-number-fleet-wide, invariant 402).
  const noOpen = () => undefined;
  const CountedRow = memo(SidebarRowBody);
  return function FollowSidebarItem(props: PluginSidebarItemProps) {
    return <><HostWorkspaces paseo={sources.paseo} /><WithFleet own={sources} openView={noOpen} dockSide={noOpen}>{f => <FollowSidebarRow {...props} counted={f.sources} />}</WithFleet></>;
  };
  // The count reads every change in Home; the row, the popups and the toasts under it are drawn again only when the
  // number moves (sidebar-row-rests-while-its-count-holds).
  function FollowSidebarRow({ counted, ...props }: PluginSidebarItemProps & { counted: HomeSources }) {
    // The same count as Home's status strip, group header and brief line (useSidebarNeeds, invariant 249).
    const { count, reader } = useSidebarNeeds(counted);
    return <>{reader}<CountedRow {...props} count={count} /></>;
  }
  function SidebarRowBody({ currentScreen, openScreen, theme, layout, count }: PluginSidebarItemProps & { count: number }) {
    const tr = useText();
    const inSidebarView = useSidebarViewActive();
    const display = useDisplayNow();
    // The count shows once (invariant 333): on Catch up while its row is on.
    const shown = sidebarBadges({ needs: count, review: 0, reviewOverDay: false, inSidebarView, catchUp: catchUpRowOn(display) }).home;
    // What's new and setup's popup mount here too (the sidebar is always there), so they show even if you live in agent chats.
    const gates = <><ViewSync /><WhatsNewGate surface="sidebar" theme={theme} compact={layout.compact} /><SetupGate surface="sidebar" theme={theme} compact={layout.compact} deps={{ openSettings: links.openSettings, openHome: () => openScreen({ screenId }) }} /><ToastHost theme={theme} compact={layout.compact} /></>;
    // One row instead of four (one-sidebar-row): this row carries the other rows as buttons.
    if (oneRowOn(display)) return <>{gates}<OneSidebarRow theme={theme} compact={layout.compact} currentScreen={currentScreen} openScreen={openScreen} screenId={screenId} display={display as Record<string, unknown> | null}
      needs={count} inSidebarView={inSidebarView} links={{ ...links, openSettings: links.openSettings ? () => links.openSettings?.() : undefined }} /></>;
    return <>{gates}<SidebarRow icon={FOLLOW_UP_ICON} active={followUpRowActive(currentScreen, screenId, catchUpRowOn(display))} onPress={() => openScreen({ screenId, params: { section: "needs" } })}
      trailing={<View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        {shown && <CountBadge theme={theme} count={shown.count} label={tr("app.live.sidebarNeed", { count: shown.count })} />}
        {links.openSettings && <SidebarGear theme={theme} compact={layout.compact} onPress={() => links.openSettings?.()} />}
      </View>} /></>;
  }
}
