import { pacedSubscribe } from "./count-pace";
import { autoSendHold } from "../shared/sending";
import { memo, useLayoutEffect, Component, createElement, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import * as pluginClient from "@getpaseo/plugin/client";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { buildHome, type HomeCounts, type HomeModel, type PaseoWorkspaceLite } from "../shared/home";
import { arrangeHome, arrangedCounts, type ActiveWindow, type ArrangedHome, type HomeView, type Surface } from "../shared/home-arrange";
import { filterOn, unfiltered } from "../shared/filters";
import type { ArchiveFacts } from "../shared/row-menu";
import type { InboxStore } from "./inbox-store";
import type { LiveStore } from "./live";
import type { HomeExtras } from "./home-view";
import { z } from "zod";
import { noteFleetHost, notedHost, recallLastKnown, registerLastKnown } from "./last-known";
import { countedAlerts } from "../shared/source-setup";
import { workspaceBusy } from "../shared/agent-load";
import { useText } from "./i18n";
import { lazySchema } from "../shared/lazy-schema";
import { sameJson } from "../shared/list";
import { projectLabel } from "../shared/project-label";
import { confirmRemoval, dropRemoval, hideNow, pendingRemovals, removalStoreKey, settleRemovals, subscribePendingRemovals } from "./pending-removals";
import { ARCHIVED, archivingIds, ownedArchives, settledArchives, withoutArchiving } from "../shared/optimistic-removals";
import { PASEO, settledPatches, withPendingPatches } from "../shared/optimistic-patches";
import { pendingPatches, settlePatches } from "./pending-patches";

/** What a kept Paseo row must have to draw; the rest is the row as it was kept (shared/home.ts PaseoWorkspaceLite). */
const keptLite = lazySchema(() => z.array(z.object({ id: z.string(), name: z.string() }).passthrough()));

type Descriptor = { id: string; projectId?: string | null; name?: string | null; title?: string | null; projectDisplayName?: string | null; projectCustomName?: string | null; activityAt?: string | null; archivingAt?: string | null;
  workspaceKind?: ArchiveFacts["kind"]; status?: string | null; diffStat?: { additions: number; deletions: number } | null;
  pinnedAt?: string | null; labels?: string[] | null; background?: boolean | null;
  gitRuntime?: { currentBranch?: string | null; isPaseoOwnedWorktree?: boolean; isDirty?: boolean | null; aheadOfOrigin?: number | null } | null; githubRuntime?: { pullRequest?: { number?: number; title?: string } | null } | null };
const lite = (w: Descriptor): PaseoWorkspaceLite => {
  const pr = w.githubRuntime?.pullRequest;
  return { id: w.id, name: w.title || w.name || "Workspace", project: projectLabel(w), projectId: w.projectId ?? null, activityAt: w.activityAt ?? null,
    branch: w.gitRuntime?.currentBranch ?? null, pr: pr?.title ? { number: pr.number ?? null, title: pr.title } : null,
    archive: { kind: w.workspaceKind ?? null, ownedWorktree: w.gitRuntime?.isPaseoOwnedWorktree ?? null, dirty: w.gitRuntime?.isDirty ?? null, diff: w.diffStat ?? null,
      ahead: w.gitRuntime?.aheadOfOrigin ?? null, running: workspaceBusy(w.status) },
    // Absent on a host without pins, so the lists draw no Pinned section there (shared/home-arrange.ts).
    ...("pinnedAt" in w ? { pinnedAt: w.pinnedAt ?? null } : {}), labels: w.labels ?? [], background: !!w.background };
};

/** The page that opens Paseo's workspace subscription: its updates cover every workspace, on that page or not. */
export const PASEO_FIRST_PAGE = 1;
/** A first open with nothing kept and no Follow-up surface on screen lists once, this long after the open. */
export const PASEO_LIST_FALLBACK_MS = 10_000;

/** The fields of Paseo's workspace snapshot (`PluginWorkspaceSnapshot`, 0.21+) the workspace list reads. */
type HostWorkspace = { id: string; hostId?: string; projectId?: string | null; projectDisplayName?: string | null; name?: string | null; title?: string | null;
  kind?: ArchiveFacts["kind"]; status?: string | null; statusEnteredAt?: string | null; lastPromptAt?: string | null; createdAt?: string | null; archivingAt?: string | null;
  diffStat?: { additions: number; deletions: number } | null; pinnedAt?: string | null; labels?: readonly string[] | null; background?: boolean | null; branch?: string | null };
export type HostState = { subscribe(listener: () => void): () => void; getSnapshot?: () => { workspaces?: readonly HostWorkspace[] } };

/** A row from the host's state: what its snapshot carries (no PR, no git facts beyond the branch), until details land. */
const fromHost = (w: HostWorkspace): Descriptor => ({ id: w.id, projectId: w.projectId, name: w.name ?? null, title: w.title ?? null, projectDisplayName: w.projectDisplayName ?? null,
  activityAt: w.lastPromptAt ?? w.statusEnteredAt ?? w.createdAt ?? null, archivingAt: w.archivingAt ?? null, workspaceKind: w.kind ?? null, status: w.status ?? null, diffStat: w.diffStat ?? null,
  ...("pinnedAt" in w ? { pinnedAt: w.pinnedAt ?? null } : {}), labels: w.labels ? [...w.labels] : [], background: !!w.background, gitRuntime: { currentBranch: w.branch ?? null } });

/**
 * Paseo's own workspace list, for the rows Follow-up doesn't track (they land in Quiet). One subscription per
 * client, shared with the header buttons. `onAdd` and `onRemove` let the entry point register header buttons.
 *
 * paseo-lists-come-from-the-host (invariant 881): the client never lists every workspace at open. A one-row page
 * opens the subscription (its updates cover every workspace), the last client's rows draw first (invariant 213), and
 * which workspaces exist comes from Paseo's replica-backed client state once a Follow-up surface mounts (`adopt`). The
 * snapshot draws a row whole; what it lacks is read when a surface needs it, never at open: archive facts for one row
 * when its menu opens (`details`), PRs for search when search opens (`whole`). A host without client state (no
 * `useWorkspaces`) lists as before, at the surface's mount.
 */
export function createPaseoWorkspaces(client: PluginClientContext, hooks: { onAdd?: (id: string) => void; onRemove?: (id: string) => void } = {}) {
  const map = new Map<string, PaseoWorkspaceLite>();
  let adopted = false;
  /**
   * background-only-workspaces-never-list: workspaces that only ever held helper agents (the worker's memo, on the
   * home feed). Every row `all` and `get` hand out for one is a background workspace, so it lists only with Show
   * background on (arrangeHome), like Paseo's own background workspaces.
   */
  let helpers: ReadonlySet<string> = new Set();
  const dressed = (w: PaseoWorkspaceLite | undefined) => w && helpers.has(w.id) && !w.background ? { ...w, background: true } : w;
  let version = 0;
  let stopped = false;
  let release: (() => Promise<void>) | null = null;
  /** Which workspaces exist is known: the host's state handed over, or a whole listing arrived (kept rows don't count). */
  let listedAll = false;
  const listeners = new Set<() => void>();
  let pending: ReturnType<typeof setTimeout> | null = null;
  // Coalesce bursts (a page load, many updates) into one emit so Home rebuilds once.
  const emit = () => { if (pending) return; pending = setTimeout(() => { pending = null; version++; for (const l of listeners) l(); }, 50); };
  // Rows whose details (PR, git facts) haven't come from Paseo yet: drawn from the host's state alone.
  const bare = new Set<string>();
  // an-archive-hides-the-row-at-once (invariant 1139): Paseo's word that an archive started hides the workspace from
  // every list now (not only Paseo's row), wherever the archive came from; a later descriptor without it (Undo, or a
  // refusal) brings it back. Only an archive this list saw start is brought back this way: a descriptor sent before
  // the developer's own Archive reached Paseo never shows the row again.
  const archiving = new Set<string>();
  // a-click-draws-in-its-frame: Pin / Unpin and a rename draw on Paseo's row at once (client/pending-patches.ts, `PASEO`),
  // until Paseo's own copy shows them. Kept per row and patch set, so a row keeps its identity.
  const drawn = new WeakMap<PaseoWorkspaceLite, { p: object; out: PaseoWorkspaceLite }>();
  const view = (w: PaseoWorkspaceLite | undefined) => {
    if (!w) return w;
    const p = pendingPatches(); const hit = drawn.get(w);
    if (hit?.p === p) return hit.out;
    const out = withPendingPatches(w, p, PASEO); drawn.set(w, { p, out });
    return out;
  };
  // a-copy-adopts-only-its-own-host: with several hosts, the surfaces whose state waits until this copy's own
  // connection named a workspace, which says which host is its own.
  const waiting = new Set<() => void>();
  const fromPaseo = (w: Descriptor) => { seeded.delete(w.id); put(w); for (const read of [...waiting]) read(); };
  const put = (w: Descriptor) => {
    const detailed = bare.delete(w.id);
    if (w.archivingAt) { archiving.add(w.id); hideArchived(w.id); remove(w.id); return; }
    if (archiving.delete(w.id)) dropRemoval(w.id, ARCHIVED);
    const row = lite(w), held = map.get(w.id);
    // Paseo sends a workspace again for things no list draws (several times a turn): the row held stays, and nothing is
    // told, so Home isn't built again for it (home-keeps-an-unchanged-workspace).
    if (held && !detailed && sameJson(held, row)) { settlePatches(settledPatches(row, pendingPatches(), PASEO)); return; }
    map.set(w.id, row); settlePatches(settledPatches(row, pendingPatches(), PASEO)); hooks.onAdd?.(w.id); emit();
  };
  const remove = (id: string) => { bare.delete(id); if (map.delete(id)) emit(); hooks.onRemove?.(id); };
  // a-client-restart-never-blanks-follow-up (invariant 213): the last client's rows draw the first frame and register
  // their header buttons at once; a kept row the host's state (or the first whole listing) doesn't name is removed then.
  // On the phone the records arrive a moment later (invariant 873): seeded then, unless the list was settled first.
  const seeded = new Set<string>();
  const proven = (id: string) => map.has(id) && !seeded.has(id);
  let hadKept = false, waitedOut = false;
  const seed = (kept: PaseoWorkspaceLite[]) => { for (const w of kept) if (!map.has(w.id)) { hadKept = true; map.set(w.id, w); seeded.add(w.id); hooks.onAdd?.(w.id); } };
  const recalled = recallLastKnown("paseo", keptLite, v => { if (stopped) return; seed(v as PaseoWorkspaceLite[]); emit(); },
    // Taken back after the fallback saw them and didn't list: it lists now.
    () => { if (stopped) return; hadKept = false; for (const id of [...seeded]) { seeded.delete(id); remove(id); } if (waitedOut) fallback(); });
  if (recalled.value) { seed(recalled.value as PaseoWorkspaceLite[]); if (seeded.size) version++; }
  const offKeep = registerLastKnown("paseo", () => map.size ? [...map.values()] : null);
  const unsubscribe = client.paseo.workspaces.subscribe(update => {
    // Paseo removes a workspace once its archive is done: the hiding entry now waits only for Follow-up's own list.
    if (update.kind === "remove") { archiving.delete(update.id); confirmRemoval(update.id, ARCHIVED); remove(update.id); }
    else fromPaseo(update.workspace as Descriptor);
  });
  void (async () => {
    const page = await client.paseo.workspaces.list({ subscribe: {}, page: { limit: PASEO_FIRST_PAGE } });
    if (stopped) { await page.subscription.release(); return; }
    release = () => page.subscription.release();
    for (const w of page.entries) fromPaseo(w as Descriptor);
  })().catch(() => undefined);

  // Every workspace, page by page, without a subscription: a host without client state, or many rows lacking details.
  let listing: Promise<void> | null = null;
  const listWhole = () => listing ??= (async () => {
    const named = new Set<string>();
    let cursor: string | null | undefined;
    do {
      const next = await client.paseo.workspaces.list({ page: { limit: 200, ...(cursor ? { cursor } : {}) } });
      for (const w of next.entries) { named.add((w as Descriptor).id); seeded.delete((w as Descriptor).id); put(w as Descriptor); }
      if (next.pageInfo.nextCursor === cursor) break;
      cursor = next.pageInfo.nextCursor;
    } while (cursor && !stopped);
    recalled.cancel();
    if (!stopped) for (const id of [...seeded]) if (!named.has(id)) { seeded.delete(id); remove(id); }
    listedAll = true; emit();
  })().catch(() => { listing = null; });

  const timers = new Set<ReturnType<typeof setTimeout>>();
  // One workspace's full descriptor (archive facts), read once per row the host's state drew alone.
  const asked = new Set<string>();
  const details = (id: string) => {
    if (stopped || !bare.has(id) || asked.has(id)) return;
    asked.add(id);
    void client.paseo.workspaces.ref(id).refresh().then(w => { if (w && bare.has(id) && !stopped) put(w as unknown as Descriptor); }, () => { asked.delete(id); });
  };
  // A client with nothing kept (a first open, cleared storage) and no surface on screen still needs its header
  // buttons: it lists once, after the open.
  // On the phone kept records arrive late (invariant 873), so whether any came is asked when the timer fires.
  // So does a copy that still can't tell which of several hosts is its own: it asks its own, and a surface may still
  // hand the state over when that host doesn't answer.
  const fallback = () => { if (adopted || stopped || hadKept && !waiting.size) return; const unsure = waiting.size > 0;
    adopted = true; void listWhole().then(() => { if (unsure && !listedAll) adopted = false; }); };
  { const t = setTimeout(() => { timers.delete(t); waitedOut = true; fallback(); }, PASEO_LIST_FALLBACK_MS); timers.add(t); }
  /**
   * Which workspaces exist, from Paseo's client state (a mounted surface hands it over, `useHostWorkspaces`). Read
   * until it first names a workspace on this host (the replica may still be loading), then left: updates come from the
   * subscription. `state` null (a host before 0.21) lists every workspace once instead; undefined (a surface outside
   * the host's state provider) waits for another surface. `several`: the app knows several hosts. A copy not told its
   * own (`hostId` null) then takes only the host of a workspace its own connection named (a-copy-adopts-only-its-own-host):
   * the state may have loaded nothing but another host's workspaces so far.
   */
  const adopt = (state: HostState | null | undefined, hostId?: string | null, several = false): (() => void) => {
    if (adopted || stopped || state === undefined) return () => undefined;
    if (!state || typeof state.getSnapshot !== "function") { adopted = true; void listWhole(); return () => undefined; }
    let off: (() => void) | null = null;
    const read = () => {
      if (adopted || stopped) return;
      const all = state.getSnapshot!().workspaces ?? [];
      const hosts = new Set(all.map(w => w.hostId).filter(Boolean));
      const own = hostId || (several ? all.find(w => proven(w.id))?.hostId : null);
      const mine = own ? all.filter(w => !w.hostId || w.hostId === own) : hosts.size <= 1 && !several ? all : null;
      if (!mine?.length) return;
      adopted = true; off?.(); off = null; waiting.clear();
      // The rows kept for this host come in now, so the state is read over them.
      if (several) noteFleetHost(own);
      const named = new Set<string>();
      for (const w of mine) {
        if (w.archivingAt) continue;
        named.add(w.id);
        const had = map.get(w.id);
        if (had && !seeded.has(w.id)) continue;
        seeded.delete(w.id);
        if (had) {
          // A kept row: the state's fresh name, branch, pin, labels and diff over what the last client kept (PR, git facts).
          map.set(w.id, { ...had, name: w.title || w.name || had.name, branch: w.branch ?? had.branch ?? null, labels: w.labels ? [...w.labels] : had.labels ?? [], background: !!w.background,
            ...("pinnedAt" in w ? { pinnedAt: w.pinnedAt ?? null } : {}), ...(had.archive ? { archive: { ...had.archive, diff: w.diffStat ?? had.archive.diff, running: workspaceBusy(w.status) } } : {}) });
          emit();
        } else { put(fromHost(w)); bare.add(w.id); }
      }
      recalled.cancel();
      for (const id of [...seeded]) if (!named.has(id)) { seeded.delete(id); remove(id); }
      listedAll = true; emit();
    };
    off = state.subscribe(read);
    if (several) waiting.add(read);
    read();
    return () => { off?.(); off = null; waiting.delete(read); };
  };

  /**
   * an-archive-hides-the-row-at-once: Paseo's own Archive hides the row from its client state on the click, long
   * before the host says `archivingAt`. Every change of the state's list is read here (`adopt` reads it only once): a
   * workspace this list has that leaves the state is being archived (hidden now), and one that comes back (Undo, or
   * a refused archive) shows again. An empty list is a reconnect, never an archive.
   */
  let hostIds: ReadonlySet<string> | null = null;
  const hostGone = new Set<string>();
  const watchHost = (ids: readonly string[]) => {
    if (stopped) return;
    const now = new Set(ids);
    if (!now.size) return;
    if (hostIds) for (const id of hostIds) if (!now.has(id) && map.has(id)) { hostGone.add(id); hideArchived(id); }
    for (const id of [...hostGone]) if (now.has(id)) { hostGone.delete(id); if (!archiving.has(id)) dropRemoval(id, ARCHIVED); }
    hostIds = now;
  };

  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    version: () => version,
    watchHost,
    /** The workspaces known to be on this copy's host: not the rows only the last client kept (which host is this copy?). */
    ids: () => [...map.keys()].filter(proven),
    all: () => [...map.values()].map(w => dressed(view(w))!),
    listed: () => listedAll,
    get: (id: string) => dressed(view(map.get(id))),
    /** The helper-only workspaces (the home feed's `helperOnly`), drawn as background workspaces; a change redraws every list. */
    markHelpers(ids: readonly string[]) {
      if (ids.length === helpers.size && ids.every(id => helpers.has(id))) return;
      helpers = new Set(ids); emit();
    },
    adopt,
    /** A row's archive facts, read now if the host's state drew it alone (the row menu, before its Archive confirm). */
    details,
    /** Every row's details (PRs for search), read once, only when a surface needs them (search opens). */
    whole: () => { if (bare.size) void listWhole(); },
    async stop() { stopped = true; offKeep(); recalled.cancel(); if (pending) clearTimeout(pending); for (const t of timers) clearTimeout(t); timers.clear(); listeners.clear(); unsubscribe(); await release?.(); },
  };
}
export type PaseoWorkspaces = ReturnType<typeof createPaseoWorkspaces>;

/** Hides a workspace being archived, unless an entry already does (a confirmed one stays confirmed). */
function hideArchived(id: string) { if (!(removalStoreKey(id, ARCHIVED) in pendingRemovals())) hideNow(id, ARCHIVED); }

/** Paseo 0.21+'s public `useWorkspaces`, or undefined on a host without client state (then the list reads every workspace once). */
const hostWorkspacesHook = () => (pluginClient as { useWorkspaces?: unknown }).useWorkspaces;
type UseWorkspaces = (query: { hosts?: readonly string[]; where: (w: HostWorkspace) => boolean }) => readonly unknown[];

/**
 * Reads the host's workspaces through the public `useWorkspaces` and hands them to the list. `where` sees every
 * snapshot (the hook itself returns refs only), so it records them; the effect hands over what it saw whenever the
 * refs change. The hook throws outside the host's state provider: the boundary around this draws nothing then, and
 * another surface hands the state over.
 */
function HostWorkspacesProbe({ paseo, hostId }: { paseo: Pick<PaseoWorkspaces, "adopt"> & Partial<Pick<PaseoWorkspaces, "watchHost">>; hostId: string | null }): null {
  // The newest snapshot seen per id (`where` runs only when the host's list changes); the refs say which exist now.
  const seen = useRef(new Map<string, HostWorkspace>());
  const query = useMemo(() => ({ ...(hostId ? { hosts: [hostId] } : {}), where: (w: HostWorkspace) => { seen.current.set(w.id, w); return true; } }), [hostId]);
  const refs = (hostWorkspacesHook() as UseWorkspaces)(query);
  const several = ((pluginClient as { useHosts?(): readonly unknown[] }).useHosts?.() ?? []).length > 1;
  useEffect(() => {
    const workspaces = refs.map(r => seen.current.get((r as { id: string }).id)).filter((w): w is HostWorkspace => !!w);
    paseo.watchHost?.(workspaces.filter(w => !w.archivingAt).map(w => w.id));
    return paseo.adopt({ subscribe: () => () => undefined, getSnapshot: () => ({ workspaces }) }, hostId, several);
  }, [paseo, refs, hostId, several]);
  return null;
}
class ProbeBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? null : this.props.children; }
}
function OlderHost({ paseo }: { paseo: Pick<PaseoWorkspaces, "adopt"> }): null { useEffect(() => paseo.adopt(null), [paseo]); return null; }

/**
 * Hands the host's workspaces to the list (paseo-lists-come-from-the-host). Every Follow-up surface, the sidebar item
 * and the header button render it; the first one inside the host's state provider wins, the rest do nothing. A host
 * without `useWorkspaces` predates client state and lists once instead.
 */
export function HostWorkspaces({ paseo, hostId }: { paseo: (Pick<PaseoWorkspaces, "adopt"> & Partial<Pick<PaseoWorkspaces, "watchHost">>) | undefined; hostId?: string | null }): ReactNode {
  if (!paseo) return null;
  if (typeof hostWorkspacesHook() !== "function") return createElement(OlderHost, { paseo });
  return createElement(ProbeBoundary, null, createElement(HostWorkspacesProbe, { paseo, hostId: hostId ?? notedHost() }));
}

export type HomeSources = { inbox: InboxStore; live: LiveStore; paseo: PaseoWorkspaces; extras: HomeExtras };

/** One shared minute clock. Ages subscribe to it themselves, so a tick never re-renders the list rows. */
const clock = { now: Date.now(), listeners: new Set<() => void>(), timer: null as ReturnType<typeof setInterval> | null };
export function subscribeClock(listener: () => void) {
  clock.listeners.add(listener);
  if (!clock.timer) clock.timer = setInterval(() => { clock.now = Date.now(); for (const l of clock.listeners) l(); }, 60_000);
  return () => { clock.listeners.delete(listener); if (!clock.listeners.size && clock.timer) { clearInterval(clock.timer); clock.timer = null; } };
}
export const useMinute = () => useSyncExternalStore(subscribeClock, () => clock.now, () => clock.now);

/** How a reader hears a store: each change as it comes, or paced (client/count-pace.ts). */
type Wake = (subscribe: (listener: () => void) => () => void) => (listener: () => void) => () => void;
const asTheyCome: Wake = subscribe => subscribe;

/** Home's model from the three shared stores. Rebuilt when one of them changes or the minute ticks. */
export function useHomeModel(sources: HomeSources, wake: Wake = asTheyCome): HomeModel {
  const { inbox, live, paseo, extras } = sources;
  const onExtras = wake(extras.subscribe);
  const a = useSyncExternalStore(wake(inbox.subscribe), inbox.version, inbox.version);
  const b = useSyncExternalStore(wake(live.subscribe), live.version, live.version);
  const c = useSyncExternalStore(wake(paseo.subscribe), paseo.version, paseo.version);
  // Only the sort, priorities and the auto-send hold rebuild the model; agent titles and the meters don't touch it.
  const sort = useSyncExternalStore(onExtras, extras.sort, extras.sort);
  const priorities = useSyncExternalStore(onExtras, extras.priorities, extras.priorities);
  const overseer = useSyncExternalStore(onExtras, () => extras.overseer()?.workspaceId ?? null, () => null);
  const now = useMinute();
  // The machine-wide auto-send hold: a string, so a usage poll that changes nothing else doesn't rebuild the model.
  const hold = useSyncExternalStore(onExtras, () => autoSendHold(extras.usage().resources, Date.now()), () => null);
  // "Nobody's on it" rows (raised issues and urgent Compass asks) count in Needs you, the worker's one number (home
  // feed), so Home's header, strip and brief line and the sidebar badge (client/live.tsx) agree (nobody-s-on-it-is-needs-you).
  // Other plugins' Home-level rows (shared/alerts.ts) head Needs you beside them and count the same way; the sources
  // invite sits last and counts nowhere (countedAlerts).
  const raised = useSyncExternalStore(onExtras, () => extras.queue().needs.length + countedAlerts(extras.alerts()).length, () => 0);
  const compass = useSyncExternalStore(onExtras, extras.compass, extras.compass);
  // Your questions: an unread answer is a Needs-you row; a question asking is its row's line (the home feed's context).
  const questions = useSyncExternalStore(onExtras, extras.context, extras.context);
  // Each workspace's newest agent activity, for Display's Active filter (invariant 294; absent in older test fakes).
  const agentActivity = useSyncExternalStore(onExtras, () => extras.agentActivity?.() ?? null, () => null);
  // Follow-up's language (invariant 199): the rows' converted text (the provider-quota line, invariant 494).
  const t = useText();
  // an-archive-hides-the-row-at-once (invariant 1139): a workspace being archived is gone from the model's inputs.
  const archived = archivingIds(useSyncExternalStore(subscribePendingRemovals, pendingRemovals, pendingRemovals));
  // Settled once Paseo confirmed and every copy these sources hold dropped it (read from the stores, never the
  // filtered inputs). Only an archive these sources had a copy of: a host's own model never releases the fleet's hide.
  const owned = useRef(new Set<string>());
  useEffect(() => {
    for (const id of owned.current) if (!archived.has(id)) owned.current.delete(id);
    if (!archived.size) return;
    const copies = { rows: inbox.rows(), tracked: live.all(), paseo };
    for (const id of ownedArchives(archived, copies)) owned.current.add(id);
    const gone = settledArchives(pendingRemovals(), copies, owned.current);
    if (gone.length) settleRemovals(gone);
  }, [archived, inbox, live, paseo, a, b, c]);
  const deps = [inbox, live, paseo, extras, a, b, c, now, sort, priorities, overseer, hold, raised, compass, questions, agentActivity, t, archived];
  return useMemo(() => sharedHome(deps, () => {
    const { rows, tracked, paseo: workspaces } = withoutArchiving({ rows: inbox.rows(), tracked: live.all(), paseo: paseo.all() }, archived);
    return buildHome({ rows, tracked, paseo: workspaces, now: Date.now(), minute: now, sort, priorities, hidden: overseer ? [overseer] : [], hold, compass, raised, questions, agentActivity, t });
  }), deps);
}

/**
 * Home's status counts (one-needs-you-count, invariant 249): Display's filters applied, pinned rows in their group,
 * "Nobody's on it" rows in Needs you (arrangedCounts). Home's strip and group header, its brief line, the sidebar view's
 * badges, the sidebar item's badge and "Done while you were away" all read this, so every Needs-you number is one.
 */
export function useHomeCounts(sources: HomeSources, model?: HomeModel, surface: Surface = "home", peek = false, wake: Wake = asTheyCome): HomeCounts {
  const own = useHomeModel(sources, wake);
  const m = model ?? own;
  const { arranged } = useArranged(sources, m, surface, peek, wake);
  return useMemo(() => arrangedCounts(m, arranged), [m, arranged]);
}

/**
 * Needs you's number for a sidebar row: always mounted, so a burst of changes wakes it once
 * (the-sidebar-count-wakes-once-per-burst, client/count-pace.ts). The same count as everyone's. `reader` goes in what
 * the row draws: a component of its own, because Paseo draws the row again on many changes and reading the count there
 * would build the model each time. The number is in before the row's first paint.
 */
export function useSidebarNeeds(sources: HomeSources): { count: number; reader: ReactNode } {
  const [count, onCount] = useState(0);
  return { count, reader: createElement(NeedsReader, { sources, onCount }) };
}
const NeedsReader = memo(function NeedsReader({ sources, onCount }: { sources: HomeSources; onCount: (needs: number) => void }): null {
  const { needs } = useHomeCounts(sources, undefined, "home", false, pacedSubscribe);
  useLayoutEffect(() => { onCount(needs); }, [needs, onCount]);
  return null;
});

/**
 * The Display arrangement over a model (shared/home-arrange.ts): Home and the sidebar view call this with the model
 * they draw, so both show the same Pinned, grouping and filters. `facts` reads Paseo's descriptor (pins, labels).
 */
export function useArranged(sources: HomeSources, model: HomeModel, surface: Surface = "home", peek = false, wake: Wake = asTheyCome): { arranged: ArrangedHome; view: HomeView; facts: (id: string) => PaseoWorkspaceLite | undefined; within: ActiveWindow } {
  const { paseo, extras } = sources;
  const view = useSyncExternalStore(wake(extras.subscribe), extras.view, extras.view);
  const c = useSyncExternalStore(wake(paseo.subscribe), paseo.version, paseo.version);
  // Each surface reads its own Active window (invariant 294); the minute clock matters only while one is set.
  const within = useSyncExternalStore(wake(extras.subscribe), () => extras.active?.()[surface] ?? "any", () => "any" as ActiveWindow);
  const now = useMinute();
  // Shared like the model (one-home-model-per-change): every consumer of one surface arranges the same model once.
  const deps = [model, view, paseo, c, within, within === "any" ? 0 : now];
  const shared = useMemo(() => arrangementFor(within)(deps, () => { const facts = (id: string) => paseo.get(id); return { facts, arranged: arrangeHome(model, view, facts, { within, now: Date.now() }) }; }), deps);
  // A peek (the filter line's "N need you elsewhere") shows everything on one screen while the filters stay on: that
  // screen arranges its own unfiltered copy (its Active window kept), so the shared arrangement, the badge and the other
  // surfaces keep the filters.
  const peeked = useMemo(() => peek && filterOn(view) ? arrangeHome(model, unfiltered(view), shared.facts, { within, now: Date.now() }) : null, [peek, view, model, shared, within]);
  // `view` stays the saved one, so the line still names the filters while peeking.
  return { arranged: peeked ?? shared.arranged, view, facts: shared.facts, within };
}

/**
 * One Home model per store change, shared by every consumer (one-home-model-per-change, invariant 141). Home, Catch
 * up, the sidebar view and the sidebar item's badge each call useHomeModel and are often mounted together; each used
 * to build the whole model itself (`buildHome`, 210-480 ms on a phone at 140 workspaces), so one feed push rebuilt it
 * up to four times, on screens that weren't Home too. The first consumer to render after a change builds it; the rest
 * get that same object, because the inputs are compared by identity. One entry is kept: every consumer renders the
 * same store versions in the same commit.
 */
function sharedOne<T>() {
  let held: { deps: readonly unknown[]; value: T } | null = null; let builds = 0;
  const get = (deps: readonly unknown[], build: () => T): T => {
    if (held && held.deps.length === deps.length && held.deps.every((d, i) => Object.is(d, deps[i]))) return held.value;
    builds++; held = { deps, value: build() }; return held.value;
  };
  return Object.assign(get, { builds: () => builds });
}
export const sharedHome = sharedOne<HomeModel>();
type Arrangement = { facts: (id: string) => PaseoWorkspaceLite | undefined; arranged: ArrangedHome };
/**
 * One kept arrangement per Active window: surfaces on the same window share it (arranged once), and Home and the
 * sidebar view on different windows (invariant 294) never evict each other.
 */
const sharedArrangement = new Map<ActiveWindow, ReturnType<typeof sharedOne<Arrangement>>>();
const arrangementFor = (w: ActiveWindow) => { let one = sharedArrangement.get(w); if (!one) sharedArrangement.set(w, one = sharedOne<Arrangement>()); return one; };
/** How many times Home's model and its arrangement were built (tests/one-home-model.test.ts). */
export const homeBuilds = () => sharedHome.builds();
export const arrangeBuilds = () => [...sharedArrangement.values()].reduce((n, one) => n + one.builds(), 0);

/** Rebuilds a value at most every `ms` while mounted (used for the brief pane's source ages). */
export function useTick(ms: number): number {
  const [n, setN] = useState(0);
  useEffect(() => { const id = setInterval(() => setN(x => x + 1), ms); return () => clearInterval(id); }, [ms]);
  return n;
}
