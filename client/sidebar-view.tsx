import { useText } from "./i18n";
import { drawnAlerts, lastAlerts } from "../shared/source-setup";
import * as sdk from "@getpaseo/plugin/client";
import type { PluginClientContext, PluginHostProps } from "@getpaseo/plugin/client";
import { Component, useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { assignHostSections, frameFloor, newestCopy, phoneEnd, type SidebarHost } from "../shared/sidebar-hosts";
import { FleetCore, FleetFoot, useSections, withVanished, type SidebarSection } from "./fleet-view";
import { PrPanelHost } from "./pr-panel";
export { forgetFleetMemory, registerSidebarSection, withVanished, type SidebarSection } from "./fleet-view";
import { useToast } from "@getpaseo/plugin/client/ui";
import { ROW_GONE, rowTarget } from "../shared/row-target";
import { AlertRows } from "./alert-rows";
import { Platform, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import { displayValues } from "./display-store";
import { rowOpenSteps } from "../shared/display";
import { dockBesideChat, runOpenSteps } from "./open-steps";
import { Text } from "./text";
import { useKeptDevice } from "./last-known-device";
import { useSidebarModel } from "./kept-sidebar";
import { UndoBar, useInbox, useSidebarViewMounted } from "./inbox";
import { HoldWhileHidden } from "./off-screen-hold";
import { livePeekQuestion, useRowChipActions, type ChipRow } from "./row-chips";
import { PeekHost } from "./turn-view";
import { HomeList, OVERSEER_KEY, type OverseerRowState } from "./home-list";
import { sidebarSelected, withAlpha } from "./theme";
import { BADGE_TUCK, DisplayMenu, FilterAgainLine, FilterField, filterKey, FilterLine, OVERSEER_FIRST, StatusBadges, useListFilter } from "./home-chrome";
import { LayoutNotice } from "./layout-notice";
import { searchFooter } from "../shared/search";
import { homeViewFiltered, type ActiveWindow } from "../shared/home-arrange";
import { filterName } from "../shared/filters";
import type { HomeGroupId, PaseoWorkspaceLite } from "../shared/home";
import { HostWorkspaces, useArranged, useHomeCounts, useHomeModel, type HomeSources } from "./home-data";
import { useRowMenu } from "./row-actions";
import { RenameHost } from "./rename";
import { resortHome, type Workstream } from "../shared/home";
import { listOverseerRow } from "../shared/overseer";
import { withNeeds } from "../shared/daily-message";
import type { SearchKey } from "./search-key";
import { gestureNow } from "./gesture-clock";

/**
 * Phase 2: Home's list as Paseo's sidebar (the same HomeList component Home uses). `addSidebarView` and the ref queries exist on Paseo main
 * (merged 2026-11-07) but not in 0.15.2 or the published SDK, so they are typed here and used only
 * when the host provides them. On older hosts nothing is registered and nothing else changes.
 */
type Ref = { readonly kind: string; readonly hostId: string; readonly id: string; readonly key: string };
export type SidebarViewProps = Pick<PluginHostProps, "theme" | "layout"> & {
  active: { workspace: Ref | null; agent: Ref | null };
  navigation: { openWorkspace(ref: Ref): void; openAgent(ref: Ref): void; openTerminal(ref: Ref): void; openProject(ref: Ref): void };
  dismiss(): void;
};
type Query<T> = { hosts?: string[]; where?: (item: T) => boolean; orderBy?: unknown };
type RefSdk = {
  useAgents(query?: Query<{ id: string }>): readonly Ref[];
  useWorkspaces(query?: Query<{ pinnedAt: string | null; project: Ref | null }>): readonly Ref[];
  useProjects(query?: { orderBy?: unknown }): readonly Ref[];
  useWorkspace(ref: Ref): { title: string | null; name: string; indicatorLabel?: string; pinnedAt?: string | null } | null;
  useProject(ref: Ref): { displayName: string } | null;
  /** Every host the app knows (Paseo 0.19+); absent on older hosts, which then draw one host as before. */
  useHosts?(): readonly SidebarHost[];
};
type SidebarViewHost = { addSidebarView(contribution: { id: string; title: string; description?: string; Component: ComponentType<SidebarViewProps> }): () => void };

export function sidebarViewHost(client: PluginClientContext): SidebarViewHost | null {
  const candidate = client as unknown as Partial<SidebarViewHost>;
  const hooks = sdk as unknown as Partial<RefSdk>;
  return typeof candidate.addSidebarView === "function" && typeof hooks.useAgents === "function" && typeof hooks.useWorkspaces === "function" ? candidate as SidebarViewHost : null;
}

/**
 * Cmd/Ctrl on the click that picked a row (web): the list hands its pick over as a key only, so the modifiers of the
 * last pointer press are read here, within a moment of it.
 */
let lastPress = { at: 0, modified: false };
if (Platform.OS === "web") (globalThis as { document?: { addEventListener(t: string, f: (e: { metaKey?: boolean; ctrlKey?: boolean }) => void, capture?: boolean): void } }).document
  ?.addEventListener("pointerdown", e => { lastPress = { at: gestureNow(), modified: !!(e.metaKey || e.ctrlKey) }; }, true);
const modifiedPick = () => lastPress.modified && gestureNow() - lastPress.at < 1_000;

/**
 * `openOverseer`: the Overseer panel on Follow-up's screen, full width. `openView`: a workspace's
 * view tab. `dockSide`: the workspace view in the side panel, beside a chat (invariant 135).
 */
const noSubscribe = () => () => undefined;
/** Kept rows (invariant 873) offer no menu until live data is in: every item acts on the stores. */
const KEPT_MENU = { build: () => [], pick: () => undefined };
const noLabel = () => null;
export function inboxSidebarView(own: HomeSources, openOverseer: () => void, ownView: (workspaceId: string) => void, ownDock: (workspaceId: string) => void, searchKey?: SearchKey, openShipping?: () => void) {
  /**
   * The list, bound to `src`: this copy's own sources with one host (today's view, unchanged), or every copy merged
   * (one-list-covers-every-host). `hostId` keeps the refs to one host (a #627 section an older copy still mounts).
   */
  function NeedsYouBody({ view, hostId, src, foot }: { view: SidebarViewProps; hostId: string | null; src?: { sources: HomeSources; openView(id: string): void; dockSide(id: string): void }; foot?: ReactNode }) {
  const tr = useText();
    const sources = src?.sources ?? own, openView = src?.openView ?? ownView, dockSide = src?.dockSide ?? ownDock;
    const refs = sdk as unknown as RefSdk;
    useSidebarViewMounted();
    // a-phone-open-draws-the-last-sidebar (invariant 873): on the phone the kept rows load from the device document here.
    useKeptDevice();
    // The search key's label: its first press lands in the filter (the-search-key-tries-the-sidebar-filter-first).
    const keyLabel = useSyncExternalStore(searchKey?.subscribe ?? noSubscribe, searchKey?.label ?? noLabel, searchKey?.label ?? noLabel);
    // The sidebar keeps its own order (`sidebar_sort`): the shared model re-sorted, never rebuilt (resortHome).
    const sidebarSort = useSyncExternalStore(sources.extras.subscribe, sources.extras.sidebarSort, sources.extras.sidebarSort);
    // Other plugins' Home-level rows (no workspace Follow-up tracks) head Needs you here as on Home, and count the same.
    const alerts = useSyncExternalStore(sources.extras.subscribe, sources.extras.alerts, sources.extras.alerts);
    const home = useHomeModel(sources);
    const liveModel = useMemo(() => resortHome(home, sidebarSort), [home, sidebarSort]);
    // a-phone-open-draws-the-last-sidebar (invariant 873): the rows this view drew last time, until every store behind
    // the live model has its first answer; then the live model, in one swap. Kept rows open on a tap (they carry their
    // ids); the row menu, chips and question peeks wait for live data.
    const shown = useSidebarModel(sources, liveModel);
    const full = shown.model;
    // Home's pinned Overseer row, the same state (one-row-everywhere); a filter keeps it only when it's about it.
    const overseerStatus = useSyncExternalStore(sources.extras.subscribe, sources.extras.overseer, sources.extras.overseer);
    const overseerInbox = useInbox(sources.inbox, () => sources.inbox.overseer());
    // Today's message on the row (invariant 323): its title while idle, the ink dot until it's opened anywhere.
    const daySig = useSyncExternalStore(sources.extras.subscribe, sources.extras.day, sources.extras.day);
    // Its line carries what waits on the developer, the badge's number and words (#884, `withNeeds`).
    const pillNeeds = useHomeCounts(sources).needs;
    const day = daySig?.line ? { ...daySig, line: withNeeds(daySig.line, pillNeeds, tr) } : null;
    // "Filter workspaces": while it holds a query, Home's search results for it (sidebar-filter-uses-home-search). The
    // Overseer row, when the query is about it, is drawn first and is the first stop of the arrows and Enter.
    const filter = useListFilter(full, sources, q => !!listOverseerRow(overseerStatus, overseerInbox, q, day));
    const model = full;
    const [filterFocused, setFilterFocused] = useState(false);
    // Display's Pinned (Paseo's own pins), grouping and filters, the same arrangement as Home (shared/home-arrange.ts).
    // A peek at everything while the filters stay on: this list's own, until Filter again (Home keeps its filters).
    const [peek, setPeek] = useState(false);
    const { arranged, view: display, facts, within } = useArranged(sources, model, "sidebar", peek);
    const setActive = useCallback((w: ActiveWindow) => sources.extras.setActive("sidebar", w), [sources.extras]);
    const narrowKey = filterName(display);
    useEffect(() => { setPeek(false); }, [narrowKey]);
    // The status badges: counts as the list shows them, and the one-group filter Home's strip sets.
    const [status, setStatus] = useState<HomeGroupId | null>(null);
    const counts = useHomeCounts(sources, model, "sidebar", peek);
    const rank = useSyncExternalStore(sources.extras.subscribe, sources.extras.rank, sources.extras.rank);
    // Refs of this copy's own host only: another host may list a workspace or agent under the same id.
    const agents = refs.useAgents(hostId ? { hosts: [hostId] } : {});
    const workspaces = refs.useWorkspaces(hostId ? { hosts: [hostId] } : {});
    const agentRef = useMemo(() => new Map(agents.map(r => [r.id, r])), [agents]);
    const workspaceRef = useMemo(() => new Map(workspaces.map(r => [r.id, r])), [workspaces]);
    const overseer: OverseerRowState | null = listOverseerRow(overseerStatus, overseerInbox, filter.query, day);
    const overseerAgent = overseerStatus?.agentId ?? null;
    const touch = view.layout.compact;
    // The window under the view's frame (FrameGuard): whether Paseo already bounds the view above its controls (invariant 413).
    const [below, setBelow] = useState<number | null>(null);
    const end = phoneEnd(below);
    const c = view.theme.colors;
    const mine = (r: Ref | null) => (r && (!hostId || r.hostId === hostId) ? r.id : null);
    const activeAgent = mine(view.active.agent);
    const activeWorkspace = mine(view.active.workspace);
    const selectedKey = useMemo(() => {
      if (overseer && activeAgent && activeAgent === overseerAgent) return OVERSEER_KEY;
      const all = [...full.byKey.values()];
      return all.find(s => activeAgent && s.agentId === activeAgent)?.key ?? all.find(s => activeWorkspace && s.workspaceId === activeWorkspace)?.key ?? null;
    }, [full, activeAgent, activeWorkspace, overseer, overseerAgent]);
    const toast = useToast();
    const onSelect = useCallback((key: string) => {
      if (key === OVERSEER_KEY) {
        // The Overseer panel, full width on Follow-up's screen (invariant 338): today's message, What's moving and the
        // conversation. Open full in its header opens the native chat.
        openOverseer();
        return;
      }
      // A row the model no longer has still opens what its key names, else says it's gone (invariant 390): a click
      // never does nothing.
      const target = rowTarget(key, k => full.byKey.has(k));
      // An archived hit (as on Home's search), or a workspace row that left: its workspace's Follow-up view.
      if (target.kind === "workspace") { const workspace = workspaceRef.get(target.id); if (workspace) view.navigation.openWorkspace(workspace); openView(target.id); return; }
      if (target.kind === "agent") { const agent = agentRef.get(target.id); if (agent) view.navigation.openAgent(agent); else toast.show(ROW_GONE); return; }
      if (target.kind === "gone") { toast.show(ROW_GONE); return; }
      const s = full.byKey.get(target.key)!;
      const agent = s.agentId ? agentRef.get(s.agentId) : undefined;
      const workspace = s.workspaceId ? workspaceRef.get(s.workspaceId) : undefined;
      const steps = rowOpenSteps({ agentId: agent ? s.agentId : null, workspaceId: s.workspaceId }, displayValues()?.open_workspace_on, modifiedPick(), touch, dockBesideChat());
      if (steps.length) runOpenSteps(steps, { agent: () => agent && view.navigation.openAgent(agent), workspace: () => workspace && view.navigation.openWorkspace(workspace), view: openView, side: dockSide });
      else if (workspace) view.navigation.openWorkspace(workspace);
    }, [full, agentRef, workspaceRef, view.navigation, overseer, overseerAgent, touch, toast]);
    // The row menu, as on Home (rename among it). No omnibox here, so no Ask; Open and Answer go to the chat.
    const openKey = (s: Workstream) => onSelect(s.key);
    const menu = useRowMenu({ sources, openFull: openKey, openQuestion: openKey, overseerOn: false });
    // #397: chips act in place; +N opens the row (its workspace view shows the question).
    const onChip = useRowChipActions(sources.inbox, useCallback((s: ChipRow) => onSelect(s.key), [onSelect]));
    // Read opens the question card as a sheet here: the sidebar is too narrow for a peek beside the row, and a row's own click opens its chat.
    const peekQuestion = useMemo(() => livePeekQuestion(sources.live, sources.extras.overseer), [sources]);
    if (!sources.inbox.enabled()) return <View style={{ padding: 12 }}><Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{tr("app.sidebarView.theNeedsYouInboxIsOffTurn")}</Text></View>;
    const last = lastAlerts(alerts);
    // The archive review's agents are background ones, so Paseo's agent list leaves them out: their ref is made here.
    const openAgent = (id: string) => { const ref = agentRef.get(id) ?? (hostId ? { kind: "agent", key: JSON.stringify([hostId, id]), hostId, id } : null); if (ref) view.navigation.openAgent(ref); };
    return <FrameGuard onBelow={touch ? setBelow : undefined}>
      <PeekHost where="panel" theme={view.theme} compact lines={false} questions={shown.kept ? null : peekQuestion}>
      <HomeList model={model} onChip={shown.kept ? undefined : onChip} results={filter.results} activeResult={filter.active} onResult={item => onSelect(item.key)} overseerInResults overseerActive={filter.overseerActive}
        // The keyboard cursor in the results: a light tint, lighter than the open chat's fill, on the sidebar's background.
        activeBg={withAlpha(c.foreground, 0.06)} theme={view.theme} dense touch={touch}
        // Phones: room after the last item for Paseo's floating controls, unless Paseo bounds the view above them (invariant 413).
        endRoom={touch ? end.endRoom : undefined} selectedKey={selectedKey} onSelect={onSelect} menu={shown.kept ? KEPT_MENU : menu} overseer={overseer} stackOverseer
        arranged={arranged} view={display} facts={facts} filter={status}
        // Each open loads a chat and moves the main pane, so the keys move the focus and Enter opens.
        keys={{ mode: "focus", onOpen: onSelect }}
        // The open chat's row wears Paseo's own selected-item fill, so it reads like a selected native item.
        selectedBg={sidebarSelected(c)}
        uncounted={drawnAlerts(alerts).length > 0}
        raised={<AlertRows theme={view.theme} compact={touch} stacked alerts={drawnAlerts(alerts)} titleOf={id => sources.paseo.all().find(w => w.id === id)?.name ?? null} onDismissed={sources.extras.refreshQueue} openShipping={openShipping}
          openAgent={openAgent}
          // Too narrow for a whole ask: its line opens the workspace's view, which shows it.
          askDeps={{ workspace: id => sources.live.get(id), live: sources.live, row: id => sources.inbox.rows().find(r => r.agentId === id) ?? null,
            open: a => { const ref = a.agentId ? agentRef.get(a.agentId) : null; if (a.workspaceId) openView(a.workspaceId); else if (ref) view.navigation.openAgent(ref); } }} />}
        // Last in Needs you: the archive review, then the sources invite.
        asksLast={last.some(a => a.review)}
        suggested={last.length ? <AlertRows theme={view.theme} compact={touch} stacked alerts={last} titleOf={() => null} onDismissed={sources.extras.refreshQueue} openAgent={openAgent} /> : undefined}
        // Phones (2.7.0): a thin bar; the filter's and badges' 44 targets give it its rhythm, and the badges' box tucks into
        // the bottom padding, so the first workspace sits right under them.
        // One control row: the filter takes the width, the sort is an icon. A layout hint may sit below. zIndex keeps the
        // sort menu above the list on web, where every View is its own stacking context.
        top={<View style={{ zIndex: 10, paddingHorizontal: touch ? 12 : 8, paddingVertical: touch ? BADGE_TUCK : 6, borderBottomWidth: 1, borderBottomColor: c.border }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: touch ? 8 : 4 }}><FilterField theme={view.theme} filter={filter} dense={touch} step={sources.extras.filterStep} searchKey={keyLabel} onFocusChange={setFilterFocused} onEnter={key => onSelect(key === OVERSEER_FIRST ? OVERSEER_KEY : key)} />
          <DisplayMenu theme={view.theme} mode={full.sort} onSort={sources.extras.setSidebarSort} view={display} onView={sources.extras.setView} projects={arranged.projects} labels={arranged.labels} hosts={arranged.hosts} rankedAt={full.rankedAt} touch={touch} rank={rank} onRerank={sources.extras.rankNow} active={within} onActive={setActive} /></View>
          <FilterAgainLine theme={view.theme} keyLabel={filterKey(touch, sources.extras.filterStep, keyLabel)} shown={filterFocused} />
          {/* As on Home, a search lists past Display's filters, so their line steps aside while it shows. */}
          {!filter.results && <FilterLine theme={view.theme} view={display} onView={sources.extras.setView} touch={touch} active={within} inactive={arranged.inactive} onActive={setActive} outside={arranged.outsideFilter} peek={peek} onPeek={setPeek} />}
          <LayoutNotice theme={view.theme} query={filter.layoutHint} dense={touch} />
          {/* Home hides its status strip while search results show; so does the sidebar. */}
          {!filter.results && <StatusBadges theme={view.theme} counts={counts} filter={status} onFilter={setStatus} touch={touch} />}
        </View>}
        // A search lists every workspace, archived ones and those Display's filters hide too, so the footer says so.
        footer={filter.results ? <Text style={{ color: c.foregroundMuted, fontSize: touch ? 13 : 11, paddingHorizontal: 8, paddingTop: 10, paddingBottom: 32 }}>{searchFooter(homeViewFiltered(display) || within !== "any", touch)}</Text> : undefined} />
      {foot}
      <View style={{ position: "absolute", left: 8, right: 8, bottom: touch ? end.undo : 8 }}><UndoBar store={sources.inbox} theme={view.theme} touch={touch} /></View>
      <RenameHost theme={view.theme} compact={touch} />
      <PrPanelHost theme={view.theme} />
      </PeekHost>
    </FrameGuard>;
  }
  const Body = NeedsYouBody as SidebarSection["Body"];
  function OwnSidebar(view: SidebarViewProps) {
    // one-list-covers-every-host (invariant 356): with two hosts or more, one list over every copy; one host, today's.
    const hosts = withVanished((sdk as unknown as RefSdk).useHosts?.() ?? []);
    // paseo-lists-come-from-the-host: this copy's workspaces from Paseo's client state, filtered to its own host.
    const host = (view as { host?: { id?: string } }).host?.id ?? null;
    return <><HostWorkspaces paseo={own.paseo} hostId={host} />{hosts.length > 1 ? <FleetList view={view} hosts={hosts} own={own} Body={NeedsYouBody} /> : <NeedsYouBody view={view} hostId={null} />}</>;
  }
  // The newest copy on the page draws the whole view; this copy draws itself when it is the newest.
  // a-hidden-sidebar-does-no-work: while Paseo keeps the view mounted off screen (a closed drawer), its list is held.
  const NeedsYouSidebar = (view: SidebarViewProps) => <HeldSidebar visible={(view as { visible?: unknown }).visible}>
    <SidebarHandoff view={view} self={NeedsYouSidebar} Self={OwnSidebar} />
  </HeldSidebar>;
  return Object.assign(NeedsYouSidebar, { Body });
}

/** The view held while off screen (client/off-screen-hold.tsx). It still counts as mounted for the sidebar item's badge. */
function HeldSidebar({ visible, children }: { visible: unknown; children: ReactNode }) {
  useSidebarViewMounted();
  // The phone's device document stays loaded and writable here, outside the hold: a held list's effects are cleaned up,
  // and the records saved when the app goes to the background must not depend on the sidebar being on screen.
  useKeptDevice();
  return <HoldWhileHidden visible={visible}>{children}</HoldWhileHidden>;
}

/** The list's frame, measured: a frame with room gives the list its flex share, as before; a collapsed one (a desktop
 * sidebar can hand the view a frame with no height, where a flex share is 0 and only the chips above the list show) gets
 * a height of the list's own from the window (`frameFloor`), starting under Paseo's footer when that footer was laid out
 * over the frame. The probe always measures the frame, never what it holds. `onBelow` gets the window's height under the
 * frame's bottom after each layout (phones: whether Paseo bounds the view above its controls, `phoneEnd`). */
export function FrameGuard({ children, onBelow }: { children: ReactNode; onBelow?: (below: number) => void }) {
  const win = useWindowDimensions();
  const probe = useRef<View>(null);
  const [floor, setFloor] = useState<{ height: number; marginTop: number } | null>(null);
  const floored = floor ? floor.height + floor.marginTop : null;
  const onLayout = (e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    if (onBelow) {
      const node = probe.current as unknown as { measureInWindow?: (cb: (x: number, y: number, w: number, height: number) => void) => void } | null;
      node?.measureInWindow?.((_x, y, _w, height) => { if (Number.isFinite(y)) onBelow(Math.round(win.height - (y + (Number.isFinite(height) ? height : h)))); });
    }
    const put = (next: { height: number; marginTop: number } | null) => setFloor(f => (f === next || (f && next && f.height === next.height && f.marginTop === next.marginTop) ? f : next));
    if (!frameFloor({ frame: h, top: 0, windowHeight: win.height, floored })) { put(null); return; }
    const node = probe.current as unknown as { measureInWindow?: (cb: (x: number, y: number) => void) => void } | null;
    const read = (top: number) => put(frameFloor({ frame: h, top, windowHeight: win.height, footerBottom: footerOver(node, top), floored }));
    if (node?.measureInWindow) node.measureInWindow((_x, y) => read(y)); else read(0);
  };
  return <View ref={probe} testID="follow-up-frame" onLayout={onLayout} style={{ flex: 1, minHeight: 0 }}>
    <View testID="follow-up-frame-list" style={floor ? { height: floor.height, marginTop: floor.marginTop } : { flex: 1, minHeight: 0 }}>{children}</View>
  </View>;
}
/** Web: the bottom of Paseo's sidebar footer when it was laid out over the collapsed frame's top, else null. */
function footerOver(node: unknown, top: number): number | null {
  if (Platform.OS !== "web") return null;
  try {
    type El = { closest?(q: string): El | null; parentElement?: El | null; querySelector?(q: string): El | null; getBoundingClientRect(): { top: number; bottom: number } };
    const el = node as El | null;
    const frame = el?.closest?.('[data-testid="plugin-sidebar-view"]');
    const foot = frame?.parentElement?.querySelector?.('[data-testid="sidebar-footer"]');
    if (!foot) return null;
    const r = foot.getBoundingClientRect();
    return r.top < top + 200 && r.bottom > top ? r.bottom : null;
  } catch { return null; }
}

/** Draws `Fallback` when what it holds throws; tries again when `resetKey` changes. */
class HandoffBoundary extends Component<{ resetKey: string; fallback: ReactNode; children: ReactNode }, { failed: string | null }> {
  state = { failed: null as string | null };
  static getDerivedStateFromError() { return { failed: "error" }; }
  componentDidCatch(error: unknown) { console.warn("[follow-up] the newest copy's sidebar view failed; this copy draws itself", error); }
  componentDidUpdate(prev: { resetKey: string }) { if (prev.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: null }); }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

/**
 * Version handoff (one-list-covers-every-host): Paseo mounts the sidebar view from one copy, maybe an older one. Every
 * copy registers its whole view with its version, and the mounted view draws the newest registered copy's view with the
 * same props (`newestCopy`: semver precedence, a missing or unparsable version never wins, ties stay with the mounted
 * copy, so no loop). A copy whose host left the page isn't eligible, so the next newest draws; a newest view that throws
 * leaves this copy drawing itself, inside the boundary.
 */
export function SidebarHandoff({ view, self, Self }: { view: SidebarViewProps; self: ComponentType<SidebarViewProps>; Self: ComponentType<SidebarViewProps> }) {
  const refs = sdk as unknown as RefSdk;
  const hosts = refs.useHosts?.() ?? [];
  const all = refs.useWorkspaces({});
  const sections = useSections();
  const online = hosts.filter(h => h.status === "online");
  const placed = assignHostSections(online, all, [...sections].map(([key, s]) => ({ key, workspaceIds: s.workspaceIds(), knownHost: s.knownHost() })));
  const onPage = new Set(placed.flatMap(p => (p.section ? [p.section] : [])));
  const selfKey = [...sections].find(([, s]) => s.View === self)?.[0] ?? null;
  const pick = newestCopy([...sections].map(([key, s]) => ({ key, version: s.version, eligible: key === selfKey || onPage.has(key) })), selfKey);
  const Newest = pick && pick !== selfKey ? sections.get(pick)?.View : undefined;
  if (!Newest || Newest === self) return <Self {...view} />;
  return <HandoffBoundary resetKey={pick!} fallback={<Self {...view} />}><Newest {...view} /></HandoffBoundary>;
}

type BodyType = ComponentType<{ view: SidebarViewProps; hostId: string | null; src?: { sources: HomeSources; openView(id: string): void; dockSide(id: string): void }; foot?: ReactNode }>;

/** Two hosts or more: every host's rows in one list, drawn by the mounted copy over the merged sources. */
export function FleetList({ view, hosts, own, Body }: { view: SidebarViewProps; hosts: readonly SidebarHost[]; own: HomeSources; Body: BodyType }) {
  return <FleetCore hosts={hosts} own={own} openView={noOpen} dockSide={noOpen}>{f => f.fleet
    ? <Body view={view} hostId={null} src={{ sources: f.sources, openView: f.openView, dockSide: f.dockSide }} foot={foot(f.lines)} />
    : <Body view={view} hostId={null} foot={foot(f.lines)} />}</FleetCore>;
  function foot(lines: readonly string[]) { return lines.length ? <FleetFoot lines={lines} theme={view.theme} touch={view.layout.compact} /> : null; }
}
const noOpen = () => undefined;

