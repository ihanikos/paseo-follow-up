import { sendToAgent } from "../shared/send-behavior";
import { drawnAlerts, lastAlerts } from "../shared/source-setup";
import { useFeatureOn } from "./features";
import { useText } from "./i18n";
import { ActivityPage } from "./activity";
import { MOVE_TEST_IDS } from "./move-testids";
import { allQuestions } from "../shared/outside-run";
import { useKept } from "./kept";
import { type ReactElement, type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePagedList } from "./paged-list";
import { browserKey } from "./keys";
import { Platform, useWindowDimensions, View } from "react-native";
import { ImageAttachmentsRow } from "./image-attach";
import { dropUnsent, keepUnsent, OVERSEER_ASK_KEY, unsent } from "./unsent-images";
import { Pressable, Text } from "./text";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { fleetNavigation, ownerRpcFor, setFleetRouter, useRoutedRpc as useRpc, type FleetSources } from "./fleet";
import { FleetFoot, WithFleet, type FleetView } from "./fleet-view";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { Modal } from "./modal";
import { ScrollView } from "./keyboard";
import { useQuery } from "@tanstack/react-query";
import { archiveFinishedRpc, browserStatusRpc, controlRpc, inboxBriefRpc, sendRpc } from "../shared/contracts";
import { archiveResultLine, type ArchiveOutcome } from "../shared/finish";
import { needsYou, workspaceSnoozed } from "../shared/attention";
import { briefAsks, briefCardShown, liveBrief, keepAgentBrief } from "../shared/brief";
import { flagHeadline, FYI_KEYS } from "../shared/headline";
import { HOME_GROUPS, followUpLog, lastWorkdayEnd, nextNeeds, paneButtons, prChipSpoken, sameText, sinceLabel, type HomeGroupId, type HomeModel, type LogLine, type Workstream } from "../shared/home";
import type { HomeFilter } from "../shared/list-entries";
import { age, backLabel, snoozeUntil, type InboxRow } from "../shared/inbox";
import { errorText } from "../shared/errors";
import { prLinksByNumber } from "../shared/presentation";
import { BriefCard, type BriefDeps } from "./brief";
import { SummaryLine } from "./about";
import { ReferencesLine } from "./linked";
import { WhyItMatters } from "./why-it-matters";
import { bottomGap, bottomInset, Button, focusSoon, IconButton, space, text, WholeOrNone, type Theme } from "./kit";
import { CardBoundary } from "./card-boundary";
import { DispatchRows, NewHost, openNew, useNewOpen } from "./new";
import { OverseerPanel } from "./overseer-panel";
import { NobodyRows, QueueScreen } from "./brief-since";
import { AlertRows } from "./alert-rows";
import type { NewKey } from "./search-key";
import { DockedPane } from "./docked-pane";
import { InItsFrame } from "./in-its-frame";
import type { DockState } from "./dock";
import { NeedsYouBlock } from "./needs-you";
import { YourQuestionsCard, useWorkspaceRunning } from "./your-questions";
import { HeldMerges } from "./merge-button";
import { PrSheet } from "./pr-sheet";
import { StatsPage, type StatsParams } from "./pr-stats";
import { QuestionBody, QuestionSheet } from "./questions";
import type { StillNeededAsk } from "../shared/alerts";
import { isDoneOnly } from "../shared/questions";
import { DismissReveal } from "./dismiss";
import { panelRowOpener, resolveRow } from "./panel-row";
import { Age, BadgeView, glyphColor, HomeList, OVERSEER_KEY, PrChipView, PrSummaryText, type OverseerRowState } from "./home-list";
import { overseerRowState } from "../shared/overseer";
import { withNeeds } from "../shared/daily-message";
import type { OmniboxItem } from "../shared/search";
import { DisplayMenu, FilterLine, ListTop, askHeld, imageAsk, SearchField, StatusStrip, UsageMeters, useOmnibox, useSlashToFocus } from "./home-chrome";
import { SettingsMeetingCard } from "./settings-meeting";
import { LayoutNotice } from "./layout-notice";
import { homeViewFiltered, type ActiveWindow } from "../shared/home-arrange";
import { filteredModel, filterKeeps, filterName, filteredWorkspaces, unfiltered } from "../shared/filters";
import { useArranged, useHomeCounts, useHomeModel, useTick, type HomeSources } from "./home-data";
import { takeOneShot, useOneShot } from "./one-shot";
import { laterLabel, useInbox, UndoBar, useNextRelay, useSidebarViewActive } from "./inbox";
import { livePeekQuestion, useRowChipActions, type ChipRow } from "./row-chips";
import { Setup, SetupOffer, useOnboarding } from "./onboarding";
import { FinishSetupLine, SetupGate } from "./setup-gate";
import { reopenSetup, setupClosed } from "./setup-ui";
import { finishSetupLine } from "../shared/setup-popup";
import type { OnboardingView } from "../shared/onboarding";
import { mergedColor, type Colors } from "./theme";
import { OutsideRunsNotice, UpdateNotice, VersionMark } from "./updates";
import { ToolsOffNotice } from "./tools-off";
import { WhatsNewGate } from "./release-notes";
import { ViewSync, useViewVersion } from "./view-store";
import { BriefAsk, CatchUp, CatchUpButton, KeysSheet } from "./catch-up";
import { searchEnter } from "../shared/list-keys";
import { HOME_KEYS, homeKey } from "../shared/home-keys";
import { deckCards, needsSource } from "../shared/catch-up";
import { questionsByWorkspace } from "../shared/your-questions";
import { PeekHost } from "./turn-view";
import { useMarkTimelineOnScreen } from "./on-screen";
import { WorkspaceView, useSessionFolds } from "./panel";
import { RecentSteps } from "./agent-card";
import { rowOpenSteps } from "../shared/display";
import { dockBesideChat, runOpenSteps } from "./open-steps";
import { displayValues } from "./display-store";
import type { Workspace } from "../shared/model";
import type { SearchKey } from "./search-key";
import { useActionKeys, useKeyBadge } from "./key-badge";
import { NEW_ACTION, SEARCH_ACTION } from "./anywhere-actions";

import { HOME_DETAIL_DEFAULT } from "../shared/display";
import { useRowMenu } from "./row-actions";
import { laterChoices } from "../shared/row-menu";
import { PrLinksProvider, RichText } from "./rich-text";
import { TOAST_ANCHOR, ToastHost, useQuestionOpener } from "./toasts";
import { openRowCopy, useDetailGate, useWorkspace } from "./workspace-data";
import type { ListWorkspace } from "../shared/list";
import { NEW_ICON, NEW_NAME } from "../shared/new-name";
import { onDispatchSettled } from "./dispatch-toast";
import { type Permission, useAgentLive, PermissionBlock } from "./agent-live";
import { ReplyBox } from "./reply-box";
import { DisplaySplit } from "./display-split";
import { hoverTitle } from "./hover-title";

/** Home without a search key (tests, older wiring): no subscription, no label. */
const noSubscribe = () => () => undefined;
const noLabel = () => null;

export const HOME_SCREEN = "follow-up";

export type HomeDeps = {
  sources: HomeSources;
  /** Every host merged (two hosts or more), for Dispatch's Host row (invariant 505); absent with one host. */
  fleet?: FleetSources | null;
  /** Follow-up's settings, on a category when given (the setup flow's deep links). */
  openSettings(category?: string): void;
  /** Opens the workspace view as a tab in the main area (`follow-up-view`). */
  openPanel(workspaceId: string): void;
  /** Docks the workspace view in the side panel (the explorer column), beside a chat (invariant 135). */
  dockSide?(workspaceId: string): void;
  openLog(): void;
  /** The Morning brief's Linear queue screen (`?view=queue`, client/brief-since.tsx). */
  openQueue?(): void;
  /** Catch up: Needs you one card at a time (`?view=catchup`). */
  openCatchUp?(): void;
  /** The PR stats page (`?view=stats`, docs/pr-stats.md#the-page); a phone's person opens as its own screen. */
  openStats?(params?: StatsParams): void;
  /** Settings at the repositories and their deploy checks. */
  openShipping?(): void;
  /** Follow-up's usage page (`?view=usage`, docs/usage.md): now the Activity page at AI. */
  openUsage?(period?: string): void;
  /** Follow-up activity (`?view=activity`, client/activity.tsx), at a section when given. */
  openActivity?(section?: string): void;
  /** The Pull requests page (screen `prs`, docs/prs.md#the-pull-requests-page). */
  openPrs?(params?: Record<string, string>): void;
  openHome(): void;
  /** Home's list filtered to one group (`?group=`): a phone's brief is its own screen, so its Waiting line goes back here. */
  openGroup?(group: HomeGroupId): void;
  /**
   * One Home item: on a phone its own screen, so the host's ← (and Android back) returns to the list; on a desktop Home
   * with it selected. `at` makes the same item twice a second request on an already-open Home.
   */
  openItem?(key: string, extra?: { question?: string; at?: string }): void;
  briefDeps: BriefDeps;
  /** The search-from-anywhere key (client/search-key.ts), for the search field's chip. */
  searchKey?: SearchKey;
  /** New from anywhere's key, for Home's + New tooltip. */
  newKey?: NewKey;
  /** With two hosts or more (the-detail-header-names-the-host, invariant 403): the host a row lives on, for the detail
   * pane's header, every host's included. Absent with one host. */
  hostLabel?(s: { workspaceId: string | null; agentId: string | null }): string | null;
  /** The merged list's foot lines (a host down, a host on an older Follow-up). */
  hostLines?: readonly string[];
};

/** Home's openers for a row's open steps (invariant 135). */
function homeOpeners(navigation: NonNullable<PluginScreenProps["navigation"]>, deps: HomeDeps) {
  return { agent: (agentId: string) => navigation.openAgent({ agentId }), workspace: (workspaceId: string) => navigation.openWorkspace({ workspaceId }), view: deps.openPanel, side: (workspaceId: string) => deps.dockSide?.(workspaceId) };
}

/**
 * Home (design §2–§6): every workstream on the left, the selected one on the right, answered in place.
 * With nothing selected the right side is the Overseer panel (client/overseer-panel.tsx). `?view=log` shows what
 * Follow-up did on its own; `?view=overseer` is the panel alone, full width.
 */
/** The pane's Sign off, where focus goes after Bring back now. */
const PANE_PRIMARY = "follow-up-pane-primary";

export function FollowHome(props: PluginScreenProps & { deps: HomeDeps }) {
  // Setup is a popup over Home (setup-is-one-popup): Home keeps only its Finish setup line once Close puts it away.
  const onboarding = useOnboarding();
  // Opened from "Set up again": read the flow's state afresh.
  const { refetch } = onboarding;
  // One-shot (invariant 452): a remount with the same route (another host, a reconnect, a reload) never reopens it.
  useOneShot("setup", props.params?.setup, () => { reopenSetup(); void refetch(); });
  // home-covers-every-host (invariant 401): with two hosts or more, Home, its counts and the Catch up it draws read every
  // host's copy merged (client/fleet-view.tsx); with one host, this copy's own sources, exactly as before.
  return <>
    <WithFleet own={props.deps.sources} openView={props.deps.openPanel} dockSide={props.deps.dockSide ?? noDock}>{f => <FleetHome {...props} f={f} onboarding={onboarding.data} />}</WithFleet>
    <SetupGate surface="home" theme={props.theme} compact={props.layout.compact} deps={{ openSettings: props.deps.openSettings, openHome: props.deps.openHome }} />
  </>;
}

const noDock = () => undefined;

/** Home over the fleet: every store, opener and navigation through the copy that owns the row; one host, `deps` as given. */
function FleetHome({ f, ...props }: PluginScreenProps & { deps: HomeDeps; onboarding: OnboardingView | undefined; f: FleetView }) {
  const { deps, navigation: nav } = props;
  const fleet = f.fleet;
  const fleetDeps = useMemo<HomeDeps>(() => {
    if (!fleet) return deps;
    const inbox = f.sources.inbox;
    return { ...deps, fleet, sources: f.sources, openPanel: f.openView, dockSide: f.dockSide, hostLines: f.lines,
      hostLabel: s => (s.workspaceId ? fleet.hostLabelOf(s.workspaceId) : null) || (s.agentId ? fleet.ownerOfAgent(s.agentId)?.label || null : null),
      briefDeps: { ...deps.briefDeps, signOff: agentId => void inbox.signOff([agentId]), workspace: id => f.sources.live.get(id), live: f.sources.live, openPanel: f.openView,
        row: agentId => inbox.rows().find(r => r.agentId === agentId) ?? null, rows: inbox, noteDone: (agentId, cancel) => inbox.noteDone(agentId, cancel),
        endDone: agentId => inbox.endDone(agentId), holdAnswered: agentId => inbox.holdAnswered(agentId) } };
  }, [f, fleet, deps]);
  const navigation = useMemo(() => (nav ? fleetNavigation(nav, fleet) : nav), [nav, fleet]);
  // RPCs a surface makes with a workspace or agent id another host owns go through that host's copy (useRoutedRpc).
  useEffect(() => (fleet ? setFleetRouter(fleet) : undefined), [fleet]);
  return <HomeBody {...props} deps={fleetDeps} navigation={navigation} />;
}

function HomeBody(props: PluginScreenProps & { deps: HomeDeps; onboarding: OnboardingView | undefined }) {
  const tr = useText();
  const { theme, layout, navigation, params = {}, deps } = props;
  const { inbox } = deps.sources;
  const c = theme.colors;
  const compact = layout.compact;
  // "Nobody's on it" (raised issues, urgent Compass asks) are Needs-you items with no workspace row. The worker sends
  // them on the home feed; the model counts them (model.raised) and they head the group. Catch up's deck and
  // model.needs stay workspaces.
  const model = useHomeModel(deps.sources);
  // A peek at everything while the filters stay on (the line's "N need you elsewhere"): Home's own, until Filter again.
  const [peek, setPeek] = useState(false);
  // A phone's ask in use takes the search row (SearchField onWide).
  const [searchWide, setSearchWide] = useState(false);
  // Display's Pinned, grouping and filters: the same arrangement the sidebar view draws (shared/home-arrange.ts).
  const { arranged, view, facts, within } = useArranged(deps.sources, model, "home", peek);
  const setActive = useCallback((w: ActiveWindow) => deps.sources.extras.setActive("home", w), [deps.sources.extras]);
  // The strip counts what its tap lists: Display's filters applied, pinned rows in their group (arrangedCounts).
  const stripCounts = useHomeCounts(deps.sources, model, "home", peek);
  // A changed or cleared filter ends a peek.
  const filterKey = filterName(view);
  useEffect(() => { setPeek(false); }, [filterKey]);
  // What this screen shows: the filters, or everything while peeking (shared/filters.ts).
  const shownView = useMemo(() => peek ? unfiltered(view) : view, [peek, view]);
  // Home's model as the filters see it (filter-hides-nothing-silently, invariant 353): Catch up's
  // count and Sign off & next read only what the list keeps.
  const kept = useMemo(() => filteredModel(model, arranged.byGroup, shownView), [model, arranged, shownView]);
  // The filters keep a workspace by its Paseo facts; Done while you were away and "& next" ask the same test.
  const inFilter = useCallback((workspaceId: string | null | undefined) => !workspaceId || filterKeeps(shownView, facts(workspaceId)), [shownView, facts]);
  // The setup row: an existing install's offer, or Finish setup once Close has put setup's popup away.
  useViewVersion();
  const setupRow = !!props.onboarding?.offer || !!finishSetupLine(props.onboarding, setupClosed());
  const queue = useSyncExternalStore(deps.sources.extras.subscribe, deps.sources.extras.queue, deps.sources.extras.queue);
  const alerts = useSyncExternalStore(deps.sources.extras.subscribe, deps.sources.extras.alerts, deps.sources.extras.alerts);
  const titleOf = useCallback((id: string) => deps.sources.paseo.all().find(w => w.id === id)?.name ?? null, [deps.sources.paseo]);
  const omnibox = useOmnibox(model, deps.sources);
  const searchKey = deps.searchKey;
  const anywhereKey = useSyncExternalStore(searchKey?.subscribe ?? noSubscribe, searchKey?.label ?? noLabel, searchKey?.label ?? noLabel);
  const sidebarView = useSidebarViewActive();
  useSlashToFocus(omnibox, params.view !== "log" && params.view !== "catchup" && params.view !== "stats" && params.view !== "usage" && params.view !== "queue");
  const [filter, setFilter] = useState<HomeFilter | null>(null);
  const [selected, setSelected] = useState<string | null>(() => params.item ?? (params.select ? `agent:${params.select}` : null));
  const openAgentRow = useMemo(() => navigation ? (row: InboxRow) => navigation.openAgent({ agentId: row.agentId }) : undefined, [navigation]);
  // A created-workspace card in chat: open that workspace, then its Follow-up tab.
  const openWorkspaceRelay = useMemo(() => navigation ? (workspaceId: string) => {
    navigation.openWorkspace({ workspaceId });
    if (compact) deps.openPanel(workspaceId); else setTimeout(() => deps.openPanel(workspaceId), 900);
  } : undefined, [navigation, compact, deps]);
  const archivedIds = useCallback(() => new Set(deps.sources.live.archived().map(w => w.id)), [deps.sources.live]);
  useNextRelay(inbox, params, openAgentRow, openWorkspaceRelay, archivedIds, useCallback((r: InboxRow) => inFilter(r.workspaceId), [inFilter]));
  useEffect(() => { if (params.select) setSelected(`agent:${params.select}`); }, [params.select]);
  // An already-open Home asked to show an item (the sidebar view's Overseer row: Start and Restart live here). `at` makes
  // the same item twice a second request.
  useEffect(() => { if (params.item && params.at) setSelected(params.item); }, [params.item, params.at]);
  // The brief's "N waiting on others" on a phone: Home's list, filtered to that group (deps.openGroup).
  useEffect(() => { if (params.group && (HOME_GROUPS as readonly string[]).includes(params.group)) { setFilter(params.group as HomeGroupId); setSelected(null); } }, [params.group, params.at]);
  // Phones show one thing at a time. A row opens its own screen (pushed by the host) instead of swapping in place, so the
  // host's ← is the only back control and it lands on the list. Desktop selects in place beside the list.
  const route = compact && deps.openItem ? deps.openItem : null;
  const onSelect = useCallback((key: string) => { if (route) route(key); else setSelected(key); }, [route]);
  // #397: a row's chips act in place; +N and Write answer show the ask in full (the pane, or the item's screen on a phone).
  const peekQuestion = useMemo(() => livePeekQuestion(deps.sources.live, deps.sources.extras.overseer), [deps.sources]);
  const onChip = useRowChipActions(inbox, useCallback((s: ChipRow) => onSelect(s.key), [onSelect]));
  // A key names a row (`ws:…`, an agent row) or, from a ⌘K or chat link, an agent (`agent:<id>`): one lookup for both.
  const resolve = (key: string | null) => resolveRow(model.byKey, key);
  const current = resolve(selected);
  // The list marks the row the pane shows: a key that changed form (resolveRow) marks its row now, the Assistant stays.
  const shownKey = current?.key ?? selected;
  const tracked = useSyncExternalStore(deps.sources.live.subscribe, deps.sources.live.version, deps.sources.live.version);
  const rows = useInbox(inbox, () => inbox.rows());
  // Catch up's count is its cards, one per Needs-you row the strip counts (arranged, invariant 249), the deck it opens on.
  // Your questions: each unread answer is a card too (shared deckCards), so the button counts what Catch up deals.
  const questions = useSyncExternalStore(deps.sources.extras.subscribe, deps.sources.extras.context, deps.sources.extras.context);
  const deckSize = useMemo(() => { const unread = questionsByWorkspace(questions); return deckCards({ model: { groups: arranged.byGroup }, ...needsSource(rows, id => deps.sources.live.get(id) as never, Date.now(), id => unread.get(id)?.unread ?? []) }).length; }, [arranged, rows, tracked, deps.sources.live, questions]);
  const rank = useSyncExternalStore(deps.sources.extras.subscribe, deps.sources.extras.rank, deps.sources.extras.rank);
  const overseerStatus = useSyncExternalStore(deps.sources.extras.subscribe, deps.sources.extras.overseer, deps.sources.extras.overseer);
  const prStatsOn = useSyncExternalStore(deps.sources.extras.subscribe, deps.sources.extras.prStatsOn, deps.sources.extras.prStatsOn);
  // The Pull requests page holds PR stats under its header switch: while it is on, Home's header opens it instead.
  const prsOn = useFeatureOn("prs");
  const openPrs = prsOn && deps.openPrs ? () => deps.openPrs!() : undefined;
  const openStats = !openPrs && prStatsOn && deps.openStats ? () => deps.openStats!() : undefined;
  // Home's `?view=stats` (an older link) moves to the page's Stats view while the page is on.
  useEffect(() => {
    if (params.view === "stats" && openPrs) deps.openPrs!({ view: "stats", ...Object.fromEntries(Object.entries({ repo: params.repo, period: params.period, person: params.person, sort: params.sort }).filter(([, v]) => !!v)) as Record<string, string> });
  }, [params.view, params.n, !!openPrs]);
  const overseerInbox = useInbox(inbox, () => inbox.overseer());
  // Today's message on the Overseer row (invariant 323): its title while idle, its dot until opened on any device.
  const daySig = useSyncExternalStore(deps.sources.extras.subscribe, deps.sources.extras.day, deps.sources.extras.day);
  // What waits on the developer, the pill's number (#884): the row's line and the message's headline carry it.
  const pillNeeds = useHomeCounts(deps.sources, model).needs;
  const homeTr = useText();
  const overseer = overseerRowState(overseerStatus, overseerInbox, daySig?.line ? { ...daySig, line: withNeeds(daySig.line, pillNeeds, homeTr) } : null);
  const toast = useToast();
  // A Sending row's Send now: the developer's Send (follow.send), the same path as the Tasks strip's.
  const send = useRpc(sendRpc);
  const sendNow = useCallback(async (s: Workstream) => {
    if (!s.workspaceId || !s.sendNow) return;
    try {
      const after = await send({ workspaceId: s.workspaceId, batchId: s.sendNow.batchId });
      const b = after.batches.find(x => x.id === s.sendNow!.batchId);
      toast.show(!b || ["sent", "sending", "completed"].includes(b.state) ? tr("home.homeBody.sentTo", { workspaceTitle: s.title }) : b.result || tr("home.homeBody.queuedItGoesOutWhenTheMainAgent"), { variant: !b || ["sent", "sending", "completed"].includes(b.state) ? "success" : "info" });
    } catch (e) { toast.error(errorText(e)); } finally { deps.sources.live.refresh(); }
  }, [send, toast, deps.sources.live, tr]);
  // Archive N (finished workspaces leave): one call per host that owns some of the rows, the toast says what happened.
  const archiveRpc = useRpc(archiveFinishedRpc);
  const archiveAll = useCallback(async (rows: readonly Workstream[]) => {
    const groups = new Map<unknown, string[]>();
    for (const s of rows) if (s.workspaceId) { const k = ownerRpcFor({ workspaceId: s.workspaceId }) ?? "here"; groups.set(k, [...groups.get(k) ?? [], s.workspaceId]); }
    const outcomes: ArchiveOutcome[] = [];
    try {
      for (const ids of groups.values()) try { outcomes.push(...(await archiveRpc({ workspaceId: ids[0], workspaceIds: ids } as { workspaceIds: string[] })).outcomes); }
      // One host that can't answer never keeps the others' from being archived.
      catch (e) { if (groups.size < 2) throw e; for (const id of ids) outcomes.push({ workspaceId: id, title: rows.find(s => s.workspaceId === id)!.title, outcome: "failed", line: errorText(e) }); }
      toast.show(archiveResultLine(outcomes), { variant: outcomes.some(o => o.outcome === "archived") ? "success" : "info" });
    } catch (e) { toast.error(errorText(e)); } finally { deps.sources.live.refresh(); }
  }, [archiveRpc, toast, deps.sources.live]);
  // The omnibox's "Ask the Overseer" row: send, then show the conversation it lands in.
  const [asking, setAsking] = useState(false);
  const [pendingAsk, setPendingAsk] = useState<string | null>(null);
  // Enter in the search (the-selected-workspace-opens-with-enter): the first press shows the result in the pane, a
  // press on the result already showing opens its chat, and with no query Enter opens what is selected.
  const openRef = useRef<(key: string) => void>(() => undefined);
  const selectedRef = useRef<string | null>(null); selectedRef.current = current?.key ?? selected;
  const omniRef = useRef(omnibox); omniRef.current = omnibox;
  const pick = useCallback(async (picked: OmniboxItem | null) => {
    if (!route && (!picked || picked.ask === undefined)) {
      const move = searchEnter({ item: picked ? resolve(picked.key)?.key ?? picked.key : null, selected: selectedRef.current, query: omnibox.query });
      if (move === "open") { openRef.current(picked?.key ?? selectedRef.current!); return; }
    }
    if (!picked) return;
    const item = picked;
    if (item.ask === undefined) { if (route) route(item.key); else setSelected(item.key); return; }
    if (asking) return;
    setAsking(true);
    // No toast: the conversation opens on the sent words, which says it more plainly.
    // Kept until Paseo takes the ask (client/unsent-images.ts): a failure leaves them on the search, and Home opened
    // again after it shows them there.
    const uploads = omnibox.images.uploads(), landed = askHeld(omnibox); keepUnsent(OVERSEER_ASK_KEY, uploads);
    try { await deps.sources.extras.askOverseer(item.ask, uploads); dropUnsent(OVERSEER_ASK_KEY); if (!landed(omniRef.current)) omnibox.inputRef.current?.blur(); setPendingAsk(item.ask); if (route) route(OVERSEER_KEY); else setSelected(OVERSEER_KEY); inbox.refresh(); }
    catch (e) { toast.error(errorText(e)); } finally { setAsking(false); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asking, deps.sources.extras, omnibox, inbox, toast, route, model]);
  // ⌘K "Follow-up: Ask the Overseer" opens Home with `?ask=<nonce>`: select it and focus its reply box. A param, not
  // shared state, so it works whether Home was already open or mounts fresh.
  // New (client/new.tsx): every entry point opens Home with `?new=<nonce>` (and `source` when it carries one).
  // It never navigates again: the request already brought Home here (new-opens-where-you-are).
  // Dispatch off (invariant 242): no + Dispatch, no empty-state button, no host for the dialog.
  const dispatchOn = useFeatureOn("dispatch");
  // One-shot (one-shot-route-requests-act-once, invariant 452): `new` opens Dispatch on the mount that first sees it,
  // never when Paseo mounts Home again with the same route (its host picker, a host reconnecting, a reload).
  useOneShot("new", params.new, () => { if (dispatchOn) openNew({ ...(params.source ? { source: params.source } : {}), ...(params.note ? { note: params.note } : {}) }, { navigate: null }); });
  const keyLabel = useSyncExternalStore(deps.newKey?.subscribe ?? noSubscribe, deps.newKey?.label ?? noLabel, deps.newKey?.label ?? noLabel);
  // Paseo 0.20: Paseo's badge names New's key (keys-are-paseo-actions-on-0-20), which follows Settings → Shortcuts.
  const newBadge = useKeyBadge(NEW_ACTION);
  const newLabel = newBadge ? null : keyLabel;
  const searchKeys = useActionKeys(SEARCH_ACTION);
  const dispatches = useSyncExternalStore(deps.sources.extras.subscribe, deps.sources.extras.dispatches, deps.sources.extras.dispatches);
  // New closing may have started one: without the feed, Home reads them then (home-view refreshDispatches).
  const newOpen = useNewOpen();
  const wasOpen = useRef(newOpen);
  useEffect(() => { if (wasOpen.current && !newOpen) deps.sources.extras.refreshDispatches(); wasOpen.current = newOpen; }, [newOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  // dispatch-is-quick: Dispatch closes before its dispatch finishes, so the row also re-reads once the toast's follow
  // settles it (a no-op where the home feed pushes dispatches).
  useEffect(() => onDispatchSettled(() => deps.sources.extras.refreshDispatches()), []); // eslint-disable-line react-hooks/exhaustive-deps
  const dispatchRows = <DispatchRows records={dispatches} theme={theme} compact={compact} navigation={navigation} />;
  const newHost = dispatchOn ? <NewHost theme={theme} layout={layout} navigation={navigation} fleet={deps.fleet ?? null} openSettings={() => deps.openSettings()} /> : null;
  const [replyFocus, setReplyFocus] = useState(0);
  useEffect(() => {
    if (!takeOneShot("ask", params.ask)) return;
    if (overseerStatus && !overseerStatus.enabled) { toast.show(tr("home.homeBody.theAssistantIsOffTurnItOnIn")); return; }
    setSelected(OVERSEER_KEY); setReplyFocus(n => n + 1);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.ask]);

  // The chat (Enter, Open on chat): its agent's chat with Follow-up docked in the side panel, never the tab beside it.
  const openFull = useCallback((s: Workstream) => {
    if (!navigation) return;
    runOpenSteps(rowOpenSteps(s, "chat", false, compact, dockBesideChat()), homeOpeners(navigation, deps));
  }, [navigation, compact, deps]);
  // The row menu's Answer: select the row (phones: open its screen) with that question's card open.
  const [ask, setAsk] = useState<{ key: string; id: string; n: number } | null>(() => params.question && params.item ? { key: params.item, id: params.question, n: 1 } : null);
  const openQuestion = useCallback((s: Workstream, id: string) => {
    if (route) { deps.openItem?.(s.key, { question: id }); return; }
    setSelected(s.key); setAsk(a => ({ key: s.key, id, n: (a?.n ?? 0) + 1 }));
  }, [route, deps]);
  // Home's keys count anywhere on Home (the list and its detail), not just in the list.
  const homeRef = useRef<View>(null);
  const prefillAsk = useCallback((text: string) => { omniRef.current.setQuery(text); setTimeout(() => omniRef.current.inputRef.current?.focus(), 0); }, []);
  const rowMenu = useRowMenu({ sources: deps.sources, openFull, openQuestion, prefillAsk, overseerOn: !!overseerStatus?.enabled });
  const signOffNext = useCallback((s: Workstream) => {
    if (s.agentId) void inbox.signOff([s.agentId]);
    const next = nextNeeds(kept, s.key);
    setSelected(next?.key ?? null);
  }, [inbox, kept]);

  const updateNotice = <><UpdateNotice theme={theme} compact={compact} openSettings={deps.openSettings} /><OutsideRunsNotice theme={theme} compact={compact} openSettings={deps.openSettings} /><ToolsOffNotice theme={theme} compact={compact} openSettings={deps.openSettings} /></>;
  const updateSheets = <>
    <ViewSync />
    <WhatsNewGate surface="home" theme={theme} compact={compact} />
    <ToastHost theme={theme} compact={compact} />
  </>;
  // Before the views' early returns (hooks-run-before-any-return): switching Home to a view must call the same hooks.
  const [keysOpen, setKeysOpen] = useState(false);
  if (params.view === "catchup") return <View style={{ flex: 1 }}>
    {/* The screen itself (its deck, the progress line) inside one boundary too: a throw outside a card is one line with Back to Home, never Paseo's "Plugin failed" (invariant 189). */}
    <CardBoundary theme={theme} compact={compact} name="catch-up" resetKey={params.n ?? null} report={{ part: "section", section: "catch-up" }}
      after={<View style={{ flexDirection: "row", marginHorizontal: compact ? 16 : 12, marginTop: 10 }}><Button theme={theme} compact={compact} kind="primary" icon="House" title={tr("home.homeBody.backToHome")} onPress={deps.openHome} /></View>}>
      <CatchUp theme={theme} compact={compact} deps={{ sources: deps.sources, briefDeps: deps.briefDeps, openHome: deps.openHome, openPanel: deps.openPanel }} navigation={navigation as never} onExit={deps.openHome} />
    </CardBoundary>
    {updateSheets}
  </View>;
  if (params.view === "stats") return <View style={{ flex: 1 }}>
    <StatsPage key={params.n ?? "stats"} theme={theme} compact={compact} params={{ repo: params.repo, period: params.period, person: params.person, sort: params.sort }}
      deps={{ onHome: deps.openHome, openSettings: () => deps.openSettings("reviewers"), openStats: p => deps.openStats?.(p) }} />
    {updateSheets}
  </View>;
  // Follow-up activity (client/activity.tsx). The old usage page (`view=usage`) and Done while you were away
  // (`view=log`) open it at What it cost and What it did.
  if (params.view === "activity" || params.view === "usage" || params.view === "log") return <View style={{ flex: 1 }}>
    <ActivityPage key={params.n ?? "activity"} theme={theme} compact={compact} period={params.period ?? (params.view === "log" ? "today" : undefined)}
      section={params.section ?? (params.view === "usage" ? "ai" : params.view === "log" ? "did" : undefined)}
      deps={{ onHome: deps.openHome, openSettings: deps.openSettings, fleet: deps.fleet ?? null, log: (since, small) => useActivityLog(deps.sources, since, theme, small, key => { setSelected(key); deps.openHome(); }, deps.openHome) }} />
    {updateSheets}
  </View>;
  if (params.view === "queue") return <View style={{ flex: 1 }}>
    <QueueScreen theme={theme} compact={compact} onHome={deps.openHome} navigation={navigation} />
    {newHost}
    {updateSheets}
  </View>;

  // The Overseer panel (invariant 338, one-overseer-panel): the Overseer row selected, and nothing selected (today's
  // message with What's moving and the conversation replace the old brief pane).
  // A row in the panel shows that row (client/panel-row.ts, invariant 387): in Home's detail pane beside the list, or,
  // drawn alone (`view=overseer`), on Home with it selected.
  const panelRow = panelRowOpener({ alone: params.view === "overseer", route, select: setSelected, openItem: deps.openItem ? key => deps.openItem!(key, { at: String(Date.now()) }) : null });
  const panel = <OverseerPanel catchUp={deps.openCatchUp && deckSize > 0 ? { count: deckSize, onPress: deps.openCatchUp } : null} needs={pillNeeds} theme={theme} compact={compact} o={overseer} model={model} onRow={panelRow} focus={replyFocus} pending={pendingAsk}
    agentId={overseerStatus?.agentId ?? null} agentModel={overseerStatus?.model ?? null} restartWith={overseerStatus?.restartWith ?? null} configured={overseerStatus?.configured ?? null} deps={deps} navigation={navigation} onBack={compact && !route ? () => setSelected(null) : undefined}
    opened={params.view === "overseer" || selected === OVERSEER_KEY} />;
  const detail = current
    ? <PaneInItsFrame key={current.key} s={current} model={model} theme={theme} compact={compact} deps={deps} openFull={openFull} signOffNext={signOffNext} ask={ask?.key === current.key ? ask : null} onBack={compact && !route ? () => setSelected(null) : undefined} openAgent={navigation ? agentId => navigation.openAgent({ agentId }) : undefined} navigation={navigation} />
    : panel;
  // The sidebar's Overseer row and the chat's day card (`view=overseer`): the panel alone, full width.
  if (params.view === "overseer") return <View style={{ flex: 1, backgroundColor: c.surface0 }}>
    {panel}
    {updateSheets}
    {newHost}
  </View>;
  // Nothing followed at all: no sort, no meters, just the empty state and its action.
  const nothing = model.groups.every(g => !g.items.length);
  // Enter on a row: its chat, as Open full does. The brief has nothing to open; the Overseer opens once it runs.
  const openKey = (key: string) => {
    if (key === OVERSEER_KEY) { const id = overseerStatus?.agentId; if (id && navigation) navigation.openAgent({ agentId: id }); return; }
    const s = resolve(key); if (s) openFull(s);
  };
  openRef.current = openKey;
  // S: Home's keys (desktop web), from the one list (shared/home-keys.ts).
  // The merged list's foot lines (a host down, a host on an older Follow-up), as under the sidebar view's list.
  const hostFoot = deps.hostLines?.length ? <FleetFoot lines={deps.hostLines} theme={theme} touch={compact} inset={compact ? undefined : 16} /> : null;
  // Follow-up activity's permanent way in (client/activity.tsx): the dot is amber while something is held, red while
  // something fails, from the usage read Home already makes (no read of its own).
  const activityButton = deps.openActivity ? <ActivityButton theme={theme} compact={compact} sources={deps.sources} onPress={() => deps.openActivity!()} /> : null;
  const last = lastAlerts(alerts);
  const list = <HomeList model={model} theme={theme} dense={compact} touch={compact} selectedKey={shownKey} onSelect={onSelect}
    keys={{ mode: "select", onOpen: openKey, onKeys: () => setKeysOpen(v => !v), scope: homeRef, claimBody: true,
      onExtra: e => { if (homeKey(e, false, !!openPrs) !== "prs" || e.repeat) return false; openPrs!(); return true; } }}
    results={omnibox.results} activeResult={omnibox.active} onResult={item => void pick(item)} filter={filter} arranged={arranged} view={view} facts={facts} overseer={overseer} asking={asking} menu={rowMenu} onSendNow={sendNow} onChip={onChip} onArchiveAll={archiveAll}
    // Phones: the host header already says Follow-up, so no "Home" title row; search, sort and settings share one row and
    // the meters move to the end of the list.
    footer={omnibox.results ? undefined : compact
      ? <View style={{ paddingTop: 16, paddingBottom: 96, gap: 12 }}>{hostFoot}{!nothing && <UsageMeters theme={theme} sources={deps.sources} dense hold={!!model.hold} onUsage={deps.openUsage} onMachine={deps.openActivity ? () => deps.openActivity!("machine") : undefined} />}
        {/* Phones: the version is a muted caption at the end of the list, never in the strip (Q51: it hid chips). */}
        <View style={{ flexDirection: "row", paddingHorizontal: 6 }}><VersionMark theme={theme} touch openSettings={deps.openSettings} /></View></View>
      : hostFoot ?? undefined}
    // Phones: the setup offer goes after the Needs-you group when there is one, so the first ask stays high.
    // Other plugins' Home-level rows first (a machine or a guard needs a person), then Nobody's on it.
    uncounted={drawnAlerts(alerts).length > 0}
    raised={<><AlertRows theme={theme} compact={compact} alerts={drawnAlerts(alerts)} titleOf={titleOf} onDismissed={deps.sources.extras.refreshQueue} openShipping={deps.openShipping} openAgent={navigation ? agentId => navigation.openAgent({ agentId }) : undefined}
      askDeps={{ ...deps.briefDeps, draw: a => <OldAsk ask={a} theme={theme} compact={compact} deps={deps.briefDeps} onDone={deps.sources.extras.refreshQueue} /> }} />
      <NobodyRows theme={theme} compact={compact} data={queue} onDismissed={deps.sources.extras.refreshQueue} /></>}
    // Last in Needs you: the archive review, then the sources invite (shared/source-setup.ts lastAlerts).
    asksLast={last.some(a => a.review)}
    suggested={last.length ? <AlertRows theme={theme} compact={compact} alerts={last} titleOf={titleOf} onDismissed={deps.sources.extras.refreshQueue} openAgent={navigation ? agentId => navigation.openAgent({ agentId }) : undefined} /> : undefined}
    afterNeeds={compact && model.needs > 0 && setupRow ? <><SetupOffer theme={theme} compact view={props.onboarding} /><FinishSetupLine theme={theme} compact /></> : undefined}
    emptyAction={dispatchOn ? <Button theme={theme} compact={compact} kind="primary" icon={NEW_ICON} title={NEW_NAME} onPress={() => openNew()} /> : undefined}
    top={<ListTop theme={theme} dense={compact} title={compact ? undefined : <ListHeader theme={theme} compact={compact} onSettings={deps.openSettings} onKeys={() => setKeysOpen(v => !v)} onStats={openStats} onPrs={openPrs} onNew={dispatchOn ? () => openNew() : undefined} newLabel={newLabel} newBadge={newBadge} activity={activityButton} />}>
      {/* zIndex: on web every View is its own stacking context, so the sort menu only paints and hit-tests above the
          strip and meters below if this row sits above them. */}
      <View style={{ zIndex: 2, flexDirection: "row", alignItems: "center", gap: compact ? 2 : 6, paddingLeft: compact ? 16 : 16, paddingRight: compact && !searchWide ? 6 : 16 }}>
        {/* 6 on the right beside the icon buttons (their 44 px hit areas carry the gutter); the ask alone keeps the 16. */}
        <SearchField theme={theme} omnibox={omnibox} dense={compact} onEnter={item => void pick(item)} anywhereKey={anywhereKey} sidebarView={sidebarView} onWide={setSearchWide} />
        {/* A phone's ask in use takes the row: its words, mic and Add image need it (ask-keeps-room-for-its-words). */}
        {!(compact && searchWide) && <>
        {compact && dispatchOn && <IconButton theme={theme} compact icon={NEW_ICON} label={NEW_NAME} onPress={() => openNew()} />}
        {!(compact && nothing) && <DisplayMenu theme={theme} mode={model.sort} onSort={deps.sources.extras.setSort} view={view} onView={deps.sources.extras.setView} projects={arranged.projects} labels={arranged.labels} hosts={arranged.hosts} rankedAt={model.rankedAt} touch={compact} rank={rank} onRerank={deps.sources.extras.rankNow} active={within} onActive={setActive} />}
        {compact && openPrs && <IconButton theme={theme} compact icon="GitPullRequest" label={tr("home.homeBody.pullRequests")} onPress={openPrs} />}
        {compact && openStats && <IconButton theme={theme} compact icon="ChartNoAxesColumn" label={tr("home.homeBody.pRStats")} onPress={openStats} />}
        {compact && activityButton}
        {compact && <IconButton theme={theme} compact icon="Settings" label={tr("home.homeBody.followUpSettings")} onPress={deps.openSettings} />}
        </>}
      </View>
      {(homeViewFiltered(view) || within !== "any") && !omnibox.results && <View style={{ paddingHorizontal: 16 }}><FilterLine theme={theme} view={view} onView={deps.sources.extras.setView} touch={compact} active={within} inactive={arranged.inactive} onActive={setActive} outside={arranged.outsideFilter} peek={peek} onPeek={setPeek} /></View>}
      {/* Images pasted on the search ride the Overseer ask; their own line, so the search row stays one line. */}
      {(!!omnibox.images.images.length || !!omnibox.images.refusal) && <View style={{ paddingHorizontal: 16, gap: 4 }}>
        <ImageAttachmentsRow model={omnibox.images} theme={theme} compact={compact} />
        {!!omnibox.images.images.length && !omnibox.images.blocked && <Text style={text(theme.colors, compact).small}>{omnibox.query.trim() ? tr("home.homeBody.sentWithYourAskToTheAssistant") : tr("home.homeBody.typeYourAskTheseGoWithItTo")}</Text>}
        {!!imageAsk(omnibox) && <View style={{ flexDirection: "row" }}><Button theme={theme} compact={compact} kind="primary" icon="Send" title={tr("home.homeBody.sendToTheAssistant")} loading={asking} disabled={asking} onPress={() => { const item = imageAsk(omnibox); if (item) void pick(item); }} /></View>}
      </View>}
      <View style={{ paddingHorizontal: 16 }}><LayoutNotice theme={theme} query={omnibox.layoutHint} dense={compact} /></View>
      {!omnibox.results && dispatchRows}
      {!compact && !omnibox.results && <StatusStrip theme={theme} model={model} counts={stripCounts} filter={filter} onFilter={setFilter} touch={compact} dense={compact} />}
      {!compact && !omnibox.results && <UsageMeters theme={theme} sources={deps.sources} dense={compact} hold={!!model.hold} onUsage={deps.openUsage} onMachine={deps.openActivity ? () => deps.openActivity!("machine") : undefined} />}
      {!compact && !omnibox.results && <><SetupOffer theme={theme} compact={compact} view={props.onboarding} /><FinishSetupLine theme={theme} compact={compact} /></>}
      {!compact && !omnibox.results && <SettingsMeetingCard theme={theme} compact={false} />}
    </ListTop>}
    // Phones: only the search row stays pinned; the status chips and the setup offer scroll away with the list, so a
    // scrolled list keeps the screen instead of sitting under a 250px block.
    header={omnibox.results ? undefined : compact ? <View style={{ gap: 8, paddingTop: 6, paddingBottom: 6 }}>
      {/* No title row on phones. The strip has the row to itself, so every chip is reachable (Q51: "Sending" pushed
          Waiting, Quiet and Later behind the version); the version is at the end of the list. */}
      <StatusStrip theme={theme} model={model} counts={stripCounts} filter={filter} onFilter={setFilter} touch dense />
      {model.needs > 0 && deps.openCatchUp && <View style={{ paddingHorizontal: 16 }}><CatchUpButton theme={theme} compact count={deckSize} onPress={deps.openCatchUp} /></View>}
      {updateNotice}
      <SettingsMeetingCard theme={theme} compact />
      {model.needs === 0 && <><SetupOffer theme={theme} compact view={props.onboarding} /><FinishSetupLine theme={theme} compact /></>}
    </View> : updateNotice} />;

  // Read on a question row opens its card from the list's own copy (invariant 200): beside the row on desktop, a sheet on a phone.
  if (compact) return <View style={{ flex: 1, backgroundColor: c.surface0 }}>
    <PeekHost where="main" theme={theme} compact lines={false} questions={peekQuestion}>
    {current || selected === OVERSEER_KEY ? detail : list}
    </PeekHost>
    {updateSheets}
    <View style={{ position: "absolute", left: 12, right: 12, bottom: bottomGap(true) + (current || selected === OVERSEER_KEY ? 132 : 0) }}><UndoBar store={inbox} theme={theme} touch /></View>
    {newHost}
  </View>;
  return <View ref={homeRef} style={{ flex: 1, flexDirection: "row", backgroundColor: c.surface0 }}>
    {/* A row with an agent peeks at its turn beside it (client/turn-view.tsx), except the selected one: its pane shows it. */}
    <PeekHost where="main" theme={theme} compact={false} questions={peekQuestion} openAgent={navigation ? agentId => navigation.openAgent({ agentId }) : undefined} names={id => inbox.rows().find(r => r.agentId === id)?.title ?? tr("home.homeBody.agent")}>
    <HomeSplit theme={theme} detail={detail} main={<View style={{ flex: 1, minWidth: 0 }}>
      {list}
      {updateSheets}
      <View style={{ position: "absolute", left: 12, right: 12, bottom: 12 }}><UndoBar store={inbox} theme={theme} touch={false} /></View>
    </View>} />
    </PeekHost>
    {keysOpen && <KeysSheet theme={theme} label={tr("home.homeBody.homeKeys")} keyWidth={104} onClose={() => setKeysOpen(false)} sections={[
      { title: tr("home.homeBody.inTheList"), keys: HOME_KEYS.filter(k => !k.when && (k.needs !== "prs" || !!openPrs)) },
      { title: tr("home.homeBody.inTheSearch"), keys: HOME_KEYS.filter(k => k.when === "search").map(k => k.key === "/" && anywhereKey && !searchKeys ? { ...k, key: `/ or ${anywhereKey}` } : k) },
      { title: tr("home.homeBody.answering"), keys: HOME_KEYS.filter(k => k.when === "pane") },
    ]} />}
    {newHost}
  </View>;
}

/**
 * Home's list beside its right pane (the brief, or the selected item), with the divider between them
 * (side-panes-are-resizable). The pane's share is the Display setting `home_detail_fraction`, so set_display reaches it.
 */
function HomeSplit({ theme, main, detail }: { theme: Theme; main: ReactNode; detail: ReactNode }) {
  const tr = useText();
  return <DisplaySplit theme={theme} main={main} side={detail} field="home_detail_fraction" testID="follow-up-home-split" label={tr("home.homeSplit.resizeTheDetailPane")}
    defaultFraction={HOME_DETAIL_DEFAULT} minSide={HOME_DETAIL_MIN_PX} minMain={HOME_LIST_MIN_PX} />;
}

/** The right pane is never narrower than this, and the list keeps at least HOME_LIST_MIN_PX (its rows keep their reason line). */
const HOME_DETAIL_MIN_PX = 360;
const HOME_LIST_MIN_PX = 480;

function ListHeader({ theme, compact, onSettings, onKeys, onStats, onPrs, onNew, newLabel, newBadge, activity }: { theme: Theme; compact: boolean; onSettings: () => void; onKeys?: () => void; onStats?: () => void; onPrs?: () => void; onNew?: () => void; activity?: ReactNode; newLabel?: string | null; newBadge?: ReactElement | null }) {
  const tr = useText();
  const c = theme.colors;
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16 }}>
    {/* Home first, the version second: a muted caption on the title's line, never a control beside the cog. */}
    {/* a-split-pane-fits-its-column, a-button-never-cuts-a-word: "Home" never gives way; in a narrow list the version
        goes first, whole (never "v…"), and its slot takes the row's free room so the controls stay at the end. */}
    <Text accessibilityRole="header" numberOfLines={1} style={{ color: c.foreground, fontSize: compact ? 17 : 15, fontWeight: "600", flexShrink: 0 }}>{tr("home.listHeader.home")}</Text>
    <WholeOrNone grow={1} style={{ marginLeft: -4 }}><VersionMark theme={theme} touch={compact} openSettings={onSettings} /></WholeOrNone>
    {/* New first, then the other header controls. */}
    {onNew && <Button theme={theme} compact={compact} kind="secondary" icon={NEW_ICON} title={NEW_NAME} iconAlign="end" keyHint={newLabel ?? undefined} keyBadge={newBadge} accessibilityLabel={newLabel ? `${NEW_NAME} (${newLabel})` : `${NEW_NAME}`} onPress={onNew} />}
    {/* The keys sheet's way in for the mouse (S from the keyboard); desktop web, where the keys are. */}
    {onKeys && Platform.OS === "web" && <IconButton theme={theme} compact={compact} icon="Keyboard" label={tr("home.listHeader.keysS")} onPress={onKeys} />}
    {/* Shown once a repository has PR statistics (docs/pr-stats.md#where-it-opens-from). */}
    {/* The Pull requests page while it is on (its header switch holds PR stats), else PR stats itself. */}
    {onPrs && <IconButton theme={theme} compact={compact} icon="GitPullRequest" label={tr("home.listHeader.pullRequests")} onPress={onPrs} />}
    {onStats && <IconButton theme={theme} compact={compact} icon="ChartNoAxesColumn" label={tr("home.listHeader.pRStats")} onPress={onStats} />}
    {activity}
    <IconButton theme={theme} compact={compact} icon="Settings" label={tr("home.listHeader.followUpSettings")} onPress={onSettings} />
  </View>;
}

/** Home header's Activity button, with its dot. */
function ActivityButton({ theme, compact, sources, onPress }: { theme: Theme; compact: boolean; sources: HomeSources; onPress: () => void }) {
  const tr = useText();
  const tone = useSyncExternalStore(sources.extras.subscribe, () => sources.extras.usage().activity ?? "ok", () => "ok");
  const c = theme.colors; const t = text(c, compact);
  const dot = tone === "failing" ? c.statusDanger : tone === "hold" ? c.statusWarning : null;
  // Q275=A: the word beside the icon. A phone's search row is full at 390 (search, New, Display, PRs, stats, settings),
  // so there the word goes below ACTIVITY_LABEL_MIN and the icon stays, with its dot and the same accessible name.
  const width = useWindowDimensions().width;
  const labeled = !compact || width >= ACTIVITY_LABEL_MIN;
  const label = dot ? tone === "failing" ? tr("home.activityButton.failing") : tr("home.activityButton.held") : tr("home.activityButton.followUpActivity2");
  return <Pressable {...hoverTitle(label)} testID="follow-up-activity-button" accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
    style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexDirection: "row", alignItems: "center", gap: 6, height: compact ? 44 : 28, paddingHorizontal: labeled ? 8 : 0, width: labeled ? undefined : 44, justifyContent: "center", borderRadius: 6, backgroundColor: pressed ? c.surface2 : hovered ? c.surface1 : "transparent" })}>
    <View>
      <Icon name="Activity" size={compact ? 18 : 15} color={c.foregroundMuted} />
      {dot && <View testID={`follow-up-activity-dot-${tone}`} pointerEvents="none" style={{ position: "absolute", top: -3, right: -4, width: 8, height: 8, borderRadius: 4, backgroundColor: dot, borderWidth: 1.5, borderColor: c.surface0 }} />}
    </View>
    {labeled && <Text style={[t.small, { color: c.foregroundMuted, fontWeight: "500" }]}>{tr("home.activityButton.activity")}</Text>}
  </Pressable>;
}
/** A phone this wide fits the word beside the icon in Home's search row. */
const ACTIVITY_LABEL_MIN = 480;

// ---------- detail pane ----------

/** Home is a screen: the workspace view's host props it doesn't use. */
const NO_HOST = { id: "", label: "" };

/**
 * Send now under a queued message's line in the detail pane: phones list Sending rows without it (dense rows), so this
 * is where a phone sends a waiting repair (a-repair-goes-to-a-free-main-agent). The same Send as the row's and the
 * Tasks strip's: taken while the main agent is busy, it goes the moment the main agent is free.
 */
function DetailSendNow({ s, theme, compact, deps }: { s: Workstream; theme: Theme; compact: boolean; deps: HomeDeps }) {
  const tr = useText();
  const send = useRpc(sendRpc); const toast = useToast();
  const [busy, setBusy] = useState(false);
  const n = s.sendNow!.count;
  const press = async () => {
    if (!s.workspaceId || !s.sendNow) return;
    setBusy(true);
    try {
      const after = await send({ workspaceId: s.workspaceId, batchId: s.sendNow.batchId });
      const b = after.batches.find(x => x.id === s.sendNow!.batchId);
      const out = !b || ["sent", "sending", "completed"].includes(b.state);
      toast.show(out ? tr("home.detailSendNow.sentTo", { workspaceTitle: s.title }) : b.result || tr("home.detailSendNow.queuedItGoesOutWhenTheMainAgent"), { variant: out ? "success" : "info" });
    } catch (e) { toast.error(errorText(e)); } finally { setBusy(false); deps.sources.live.refresh(); }
  };
  return <View style={{ flexDirection: "row" }}>
    <Button theme={theme} compact={compact} kind="secondary" title={tr("home.detailSendNow.sendNow")} accessibilityLabel={tr("home.detailSendNow.sendToNow", { repairs: s.sendNow!.what, workspaceTitle: s.title })} loading={busy} disabled={busy} onPress={() => void press()} />
  </View>;
}

// a-click-draws-in-its-frame (invariant 1143): a select's own frame draws the row's highlight and the pane's bare surface;
// the pane mounts right after. The first frame draws no header of its own, so nothing in the pane shifts when the real
// one lands (Home's agent header and the workspace view's head differ in layout).
function PaneInItsFrame(props: Parameters<typeof DetailPane>[0]) {
  return <InItsFrame first={<View style={{ flex: 1, backgroundColor: props.theme.colors.surface0 }} />}>{() => <DetailPane {...props} />}</InItsFrame>;
}

function DetailPane({ s, model, theme, compact, deps, openFull, signOffNext, ask, onBack, openAgent, navigation }: {
  s: Workstream; model: HomeModel; theme: Theme; compact: boolean; deps: HomeDeps;
  /** Home's navigation: the workspace view's links, and Open on the view's tab. */
  navigation?: PluginScreenProps["navigation"];
  openFull: (s: Workstream) => void; signOffNext: (s: Workstream) => void; onBack?: () => void;
  /** Why it matters' Ask the Overseer opens the Overseer's chat with the draft in it. */
  openAgent?: (agentId: string) => void;
  /** The row menu's Answer: open this question's card (n changes on every pick, so the same question reopens). */
  ask?: { id: string; n: number } | null;
}) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const toast = useToast();
  const { inbox, live } = deps.sources;
  // the-detail-header-names-the-host (invariant 403): with two hosts or more the header says which host, every row's.
  const hostName = deps.hostLabel?.({ workspaceId: s.workspaceId ?? null, agentId: s.agentId ?? null }) ?? null;
  const row = useInbox(inbox, () => s.agentId ? inbox.rows().find(r => r.agentId === s.agentId) ?? null : null);
  // The open row paints from the list form at once; its PR sheet and question sheet draw detail the list leaves out,
  // so they wait for the full workspace, read once (useWorkspace). Until it answers, the list form draws the rest.
  const { workspace: full, failure, shown, partial } = useWorkspace(live, s.workspaceId ?? "");
  const listed = useSyncExternalStore(live.subscribe, () => s.workspaceId ? live.get(s.workspaceId) : undefined, () => undefined);
  const w: ListWorkspace | undefined = openRowCopy<ListWorkspace>(listed, full);
  const agent = useAgentLive(s.agentId);
  // This pane draws the agent's Chat section, so its row doesn't peek (shared/peek.ts timelineOnScreen).
  useMarkTimelineOnScreen(s.agentId);
  const readBrief = useRpc(inboxBriefRpc);
  const control = useRpc(controlRpc);
  const brief = useQuery({ queryKey: ["follow-up", "home-brief", s.agentId, row?.seq ?? 0, row?.brief?.commandAt], queryFn: () => readBrief({ agentId: s.agentId! }), enabled: !!s.agentId && !!row?.brief, placeholderData: keepAgentBrief(s.agentId) });
  const browserRead = useRpc(browserStatusRpc);
  const [sheet, setSheet] = useKept<{ key: string; intent: "merge" | "reviewers" } | null>(`home:${s.key}:sheet`, null);
  const browser = useQuery({ queryKey: browserKey, queryFn: () => browserRead({}), enabled: !!sheet, staleTime: 0, refetchOnMount: "always" });
  const [question, setQuestion] = useKept<string | null>(`home:${s.key}:question`, () => ask?.id ?? null);
  useEffect(() => { if (ask) setQuestion(ask.id); }, [ask?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  useDetailGate(failure, !!sheet, () => setSheet(null));
  useDetailGate(failure, !!question, () => setQuestion(null));
  useQuestionOpener(w?.id, setQuestion);
  const [laterOpen, setLaterOpen] = useKept(`home:${s.key}:later`, false);
  const [busy, setBusy] = useState<string | null>(null);
  const b = liveBrief(brief.data?.brief);
  const asks = w ? needsYou(w) : [];
  const items = asks.map(i => i.kind);
  // Say it once: when a Needs-you row already carries the row's line (a question's title or detail), skip the headline.
  const echoed = !!s.line && asks.some(i => sameText(i.title, s.line) || ("detail" in i && sameText(i.detail, s.line)));
  // Phones: one primary per screen. An actionable Needs-you item (Answer, Merge…) outranks Sign off.
  const itemFirst = compact && asks.length > 0;
  const [laterSheet, setLaterSheet] = useKept(`home:${s.key}:later-sheet`, false);
  // A snoozed row keeps its moves: Sign off is a normal end for something put off, and Later changes the time.
  const flagged = !!row?.needs;
  // one-done-button: while an action card waits here, Done tells the agent and Sign off doesn't, so Sign off yields:
  // never the primary, and the row's ✕ instead of a ✓ that would read as Done.
  // A bare Action brief (no task card) has the card's own Done now too (invariant 249), so it counts.
  const actionOpen = !!w && asks.some(i => i.kind === "question" && allQuestions(w).some(q => q.id === i.questionId && isDoneOnly(q))) || (!!b && b.kind === "action" && briefAsks(b, row));
  const signOffIcon = actionOpen ? "X" : "Check";
  // The flag only reports news (a finished turn, a merge): beside a live item its Read would leave the row in place.
  const flagKey = row?.needs ? flagHeadline(row, Date.now())?.key : undefined;
  const planned = paneButtons({ permissions: agent.permissions.length, decisions: !!b?.decisions.some(d => d.options.length), items, flagged, news: !!flagKey && FYI_KEYS.has(flagKey), liveItems: w && workspaceSnoozed(w as never, asks, Date.now()) ? 0 : asks.length, hasAgent: !!s.agentId });
  const plan = actionOpen && planned.primary === "sign_off" ? { ...planned, primary: "item" as const } : planned;
  const run = async (key: string, work: () => Promise<unknown>, done?: string) => {
    if (busy) return; setBusy(key);
    try { await work(); if (done) toast.show(done, { variant: "success" }); inbox.refresh(); } catch (e) { toast.error(errorText(e)); } finally { setBusy(null); }
  };
  const respond = (p: Permission, response: { behavior: "allow" | "deny"; selectedActionId?: string; message?: string }) =>
    run(`perm:${p.id}`, () => agent.handle!.respondToPermission({ requestId: p.id, response: response as never }), response.behavior === "allow" ? tr("home.detailPane.allowed") : tr("home.detailPane.denied"));
  const color = glyphColor(s, c, compact);

  // A snoozed row says when it comes back and offers Bring back now, on every width.
  // The workspace's own Later (a workspace-only Needs-you row) reads the same and comes back the same way.
  const wsSnooze = !row?.needs && w && s.key === `ws:${w.id}` && w.snooze && workspaceSnoozed(w, asks, Date.now()) ? w.snooze : null;
  const later = row?.needs && row.snooze ? { until: row.snooze.until, back: () => inbox.unsnooze([s.agentId!]) }
    : wsSnooze && w ? { until: wsSnooze.until, back: async () => { await control({ workspaceId: w.id, snooze: null }); live.refresh(); } } : null;
  // Workspace Later under an agent flag: the agent's row shows, and the workspace's own items stay put off until their
  // time (the developer chose that; a new item still breaks it). Said in the pane so it isn't hidden (docs/needs-you.md).
  const wsUnder = row?.needs && w && w.snooze && s.key !== `ws:${w.id}` && workspaceSnoozed(w, asks, Date.now()) ? w.snooze : null;
  const laterText = later ? tr("home.detailPane.later", { returnTime: laterLabel(later.until, Date.now()) }) : "";
  const ago = s.at ? age(s.at, Date.now()) : "";
  const metaRest = [laterText, ago === "now" ? tr("home.detailPane.justNow") : ago, s.project].filter(Boolean).join(" · ");
  // Phones: the host header already says Follow-up and carries ←. The pane head is the full-width title, then one meta
  // line (state, age, project, PRs as text) that ellipsizes instead of wrapping, with Open full as an icon at its end.
  // While typing (DockedPane yields) the phone head keeps only the title, so the form gets the height.
  const header = ({ yields: writing }: DockState) => compact ? <View style={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: 6, gap: 2, borderBottomWidth: 1, borderBottomColor: c.border }}>
    <RichText plain accessibilityRole="header" numberOfLines={writing ? 1 : 3} style={t.title}>{s.title}</RichText>
    {!!hostName && <Text testID="follow-up-detail-host" numberOfLines={1} style={t.meta}>{tr("home.detailPane.on", { hostName: hostName })}</Text>}
    {/* The Summary: what this workspace is for, right under its name. */}
    {!writing && s.workspaceId && w && <View style={{ marginTop: 4 }}><SummaryLine key={s.workspaceId} workspace={w} theme={theme} compact /></View>}
    {!writing && s.workspaceId && w && <View style={{ marginTop: 6 }}><ReferencesLine key={`refs:${s.workspaceId}`} workspace={w} theme={theme} compact /></View>}
    {!writing && s.workspaceId && w && <View style={{ marginTop: 6 }}><WhyItMatters key={`why:${s.workspaceId}`} workspace={w} theme={theme} compact openAgent={openAgent} /></View>}
    {!writing && <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44 }}>
      <Icon name={s.icon} size={14} color={color} />
      {/* Read as one line, with the PR summary in words: a nested Text can't carry its own label. */}
      <Text numberOfLines={1} accessibilityLabel={[s.word, metaRest, s.pr && prChipSpoken(s.pr)].filter(Boolean).join(" · ")} style={[t.meta, { flex: 1, minWidth: 0 }]}>
        {!!s.word && <Text style={{ color, fontWeight: "600" }}>{s.word}</Text>}
        {metaRest ? (s.word ? ` · ${metaRest}` : metaRest) : ""}
        <PrSummaryText s={s} c={c} lead=" · " />
      </Text>
      <IconButton theme={theme} compact icon="PanelRightOpen" label={tr("home.detailPane.openFull")} onPress={() => openFull(s)} />
    </View>}
  </View> : <View style={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 12, gap: 6, borderBottomWidth: 1, borderBottomColor: c.border }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      {onBack && <IconButton theme={theme} compact icon="ChevronLeft" label={tr("home.detailPane.backToHome")} onPress={onBack} />}
      <Icon name={s.icon} size={16} color={color} />
      <Text accessibilityRole="header" numberOfLines={2} style={[t.title, { flex: 1, fontSize: 16 }]}><RichText plain>{s.title}</RichText>{s.agent ? <Text style={{ color: c.foregroundMuted, fontWeight: "400" }}>{` › ${s.agent}`}</Text> : null}{hostName ? <Text testID="follow-up-detail-host" style={{ color: c.foregroundMuted, fontWeight: "400" }}>{tr("home.detailPane.on2", { hostName: hostName })}</Text> : null}</Text>
      <Button theme={theme} compact={compact} icon="PanelRightOpen" title={tr("home.detailPane.openFull")} iconAlign="end" keyHint="↵" accessibilityHint={tr("home.detailPane.opensTheAgentSChatAndDocksThis")} onPress={() => openFull(s)} />
    </View>
    {s.workspaceId && w && <SummaryLine key={s.workspaceId} workspace={w} theme={theme} compact={false} />}
    {s.workspaceId && w && <ReferencesLine key={`refs:${s.workspaceId}`} workspace={w} theme={theme} compact={false} />}
    {s.workspaceId && w && <WhyItMatters key={`why:${s.workspaceId}`} workspace={w} theme={theme} compact={false} openAgent={openAgent} />}
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
      {!!s.word && <Text style={{ color, fontSize: 12, fontWeight: "600" }}>{s.word}</Text>}
      <Text style={t.meta}>{[laterText, s.at ? age(s.at, Date.now()) === "now" ? tr("home.detailPane.justNow") : tr("home.detailPane.ago", { age: age(s.at, Date.now()) }) : "", s.project].filter(Boolean).join(" · ")}</Text>
      {s.badges.map(x => <BadgeView key={x.text} b={x} c={c} />)}
      <PrChipView s={s} c={c} />
    </View>
  </View>;

  const canMove = plan.buttons.includes("sign_off") || plan.buttons.includes("later");
  // Read and Read & next only where they clear something (paneButtons, isNewsOnly); Later takes the pane's focus then.
  const canRead = plan.buttons.includes("sign_off");
  const actionBar = !compact && (plan.buttons.includes("sign_off") || plan.buttons.includes("later")) && <View style={{ gap: 8 }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {canRead && <>
      <Button nativeID={PANE_PRIMARY} theme={theme} compact={compact} kind={plan.primary === "sign_off" ? "primary" : "secondary"} icon={signOffIcon} testID={MOVE_TEST_IDS.signOff} title={tr("moves.signOff")} loading={busy === "sign_off"}
        onPress={() => void run("sign_off", () => inbox.signOff([s.agentId!]))} />
      <Button theme={theme} compact={compact} icon="ArrowRight" testID={MOVE_TEST_IDS.signOffNext} title={tr("moves.signOffNext")} onPress={() => signOffNext(s)} />
      </>}
      <Button nativeID={canRead ? undefined : PANE_PRIMARY} theme={theme} compact={compact} icon="AlarmClock" testID={MOVE_TEST_IDS.later} title={tr("moves.laterOpen")} onPress={() => setLaterOpen(v => !v)} />
    </View>
    {laterOpen && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {laterChoices(new Date(), tr).map(([k, label]) =>
        <Button key={k} testID={`${MOVE_TEST_IDS.later}-${k}`} theme={theme} compact={compact} kind="ghost" title={label} onPress={() => { setLaterOpen(false); void inbox.snooze([s.agentId!], snoozeUntil(k, new Date())); }} />)}
    </View>}
  </View>;

  // Bring back now removes itself, so focus moves to the pane's first move (Sign off) once the row is back.
  // What's in Later here, one row each: this row's own Later, and (under an agent's flag) the workspace's own items.
  // The header already says "Later until …", so each row says when it's back and offers Bring back now with a name
  // that tells the two apart. Bring back removes its row, so focus moves to the pane's Sign off.
  const laterRows = [
    later && { key: "bring_back", who: wsUnder ? tr("home.detailPane.thisAgent") : null, until: later.until, label: tr("home.detailPane.bringBackNow", { workspaceTitle: s.title }), back: later.back },
    wsUnder && w && { key: "bring_back_ws", who: tr("home.detailPane.workspaceItems"), until: wsUnder.until, label: tr("home.detailPane.bringBackSWorkspaceItemsNow", { workspaceTitle: s.title }),
      back: async () => { await control({ workspaceId: w.id, snooze: null }); live.refresh(); } },
  ].filter(Boolean) as { key: string; who: string | null; until: string; label: string; back: () => Promise<unknown> }[];
  const laterBlock = laterRows.length > 0 && <View style={{ gap: compact ? 10 : 6 }}>
    {laterRows.map(r => <View key={r.key} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 6 }}>
      <Icon name="AlarmClock" size={14} color={c.foregroundMuted} />
      <Text style={[t.meta, { flexShrink: 1 }]}>{[r.who, backLabel(r.until, Date.now())].filter(Boolean).join(" · ")}</Text>
      <Button theme={theme} compact={compact} kind="secondary" icon="BellRing" title={tr("home.detailPane.bringBackNow2")} accessibilityLabel={r.label} loading={busy === r.key}
        onPress={() => void run(r.key, async () => { await r.back(); focusSoon(PANE_PRIMARY); })} />
    </View>)}
  </View>;

  const laterTimes = laterChoices(new Date(), tr);
  // Phones: the moves sit in the dock above the composer, in thumb reach, on one row: Sign off, Sign off & next, Later.
  const narrow = useWindowDimensions().width < 380;
  // The dock's extras step aside while a field in the pane has focus (DockedPane, a-focused-field-and-its-send-stay-in-view).
  const moves = compact && canMove && <View style={{ flexDirection: "row", gap: 8, paddingHorizontal: 12, paddingTop: 10 }}>
    {canRead && <View style={{ flex: 1 }}><Button nativeID={PANE_PRIMARY} theme={theme} compact grow kind={plan.primary === "sign_off" && !itemFirst ? "primary" : "secondary"} icon={narrow ? undefined : signOffIcon} testID={MOVE_TEST_IDS.signOff} title={tr("moves.signOff")} loading={busy === "sign_off"}
      onPress={() => void run("sign_off", () => inbox.signOff([s.agentId!]))} /></View>}
    {canRead && <View style={{ flex: 1.3 }}><Button theme={theme} compact grow icon={narrow ? undefined : "ArrowRight"} testID={MOVE_TEST_IDS.signOffNext} title={tr("moves.signOffNext")} onPress={() => signOffNext(s)} /></View>}
    <Button nativeID={canRead ? undefined : PANE_PRIMARY} theme={theme} compact icon={narrow ? undefined : "AlarmClock"} testID={MOVE_TEST_IDS.later} title={tr("moves.later")} accessibilityLabel={tr("moves.laterOpen")} onPress={() => setLaterSheet(true)} />
  </View>;
  const laterModal = compact && <Modal title={tr("moves.laterSheet")} open={laterSheet} onOpenChange={setLaterSheet}>
    <Modal.Content contentContainerStyle={{ paddingVertical: 8 }}>
      {laterTimes.map(([k, label]) => <Pressable key={k} testID={`${MOVE_TEST_IDS.later}-${k}`} accessibilityRole="button" onPress={() => { setLaterSheet(false); void inbox.snooze([s.agentId!], snoozeUntil(k, new Date())); }}
        style={({ pressed }) => ({ minHeight: 48, justifyContent: "center", paddingHorizontal: 16, backgroundColor: pressed ? c.surface2 : "transparent" })}>
        <Text style={t.body}>{label}</Text>
      </Pressable>)}
    </Modal.Content>
  </Modal>;

  // The Chat section for a row without a workspace (an untracked agent): read live or from the saved transcript, never
  // woken (invariant 1). The dock below holds its reply box. A workspace row draws the workspace view instead.
  const steps = s.agentId && <View style={{ marginHorizontal: compact ? -16 : -20 }}>
    <RecentSteps agentId={s.agentId} name={s.title} theme={theme} compact={compact} steps={compact ? 5 : 6} place="home" reply={false} prs={w?.prs as Workspace["prs"] | undefined} openAgent={openAgent} />
  </View>;
  // "No ask stated" only repeats the chat; the panel already hides it, and on a phone it's dead weight above the ask.
  // Nor beside a drawn Needs-you item (shared briefCardShown, a-brief-without-an-ask-never-sits-beside-needs-you).
  const showBrief = b && s.agentId && briefCardShown(b, row, asks.length) && !(b.kind === "permission" && agent.permissions.length) && !(compact && b.source === "none");
  // A flagged ask in a tracked workspace is part of its one Needs you block (shared/needs-block.ts): folded into the
  // question it points at, or the block's first section. In Later, or with no workspace, the card stays on its own.
  // Only a real ask joins it (shared briefAsks): a done brief on a row flagged for something else stays out of the count.
  const inBlock = !!w && !!showBrief && !later && briefAsks(b, row);

  const running = useWorkspaceRunning(deps.sources.paseo, w?.id ?? "");
  const folds = useSessionFolds(s.workspaceId ?? "");
  // Open: the workspace view's tab or the agent's chat, as Display open_workspace_on says (Enter still opens the chat,
  // invariant 57).
  const openPlan = rowOpenSteps(s, displayValues()?.open_workspace_on, false, compact, dockBesideChat());
  const opensView = openPlan.some(step => step.kind === "view");
  const open = () => { if (navigation) runOpenSteps(openPlan, homeOpeners(navigation, deps)); };
  // A workspace row is the workspace view (invariant 135), with Home's own moves in its head and, on a phone, its dock.
  // It draws at once from the list copy and fills detail in place when the read lands (the-view-draws-before-its-read).
  const viewed = full ?? shown;
  if (s.workspaceId && viewed) {
    const view = <WorkspaceView theme={theme} layout={{ compact, platform: Platform.OS === "web" ? "web" : Platform.OS === "ios" ? "ios" : "android" }} host={NO_HOST} navigation={navigation}
      workspace={viewed} partial={!full && partial} place="home" folds={folds} resize={null} openSettings={deps.openSettings} openOverview={deps.openHome} openView={deps.openPanel} dockSide={deps.dockSide} sources={deps.sources} inbox={inbox}
      ask={inBlock && b ? { brief: b, card: <BriefCard {...({ embedded: true, bare: true, item: { data: b }, theme, layout: { compact }, agentId: s.agentId, deps: deps.briefDeps } as unknown as Parameters<typeof BriefCard>[0])} /> } : null}
      onSent={() => inbox.refresh()}
      head={{
        lead: !compact && <>{onBack && <IconButton theme={theme} compact icon="ChevronLeft" label={tr("home.detailPane.backToHome")} onPress={onBack} />}<View style={{ paddingTop: 3 }}><Icon name={s.icon} size={16} color={color} /></View></>,
        tail: (s.agent && s.agent !== "Main agent") || hostName ? <Text style={{ color: c.foregroundMuted, fontWeight: "400" }}>{s.agent && s.agent !== "Main agent" ? ` › ${s.agent}` : ""}{hostName ? <Text testID="follow-up-detail-host">{tr("home.detailPane.on2", { hostName: hostName })}</Text> : null}</Text> : null,
        actions: compact ? <IconButton theme={theme} compact icon="PanelRightOpen" label={tr("home.detailPane.open")} onPress={open} />
          : <Button theme={theme} compact={compact} icon="PanelRightOpen" title={tr("home.detailPane.open")} keyHint={opensView ? undefined : "↵"} accessibilityHint={opensView ? tr("home.detailPane.opensTheWorkspaceViewAsATab") : tr("home.detailPane.opensTheAgentSChatEnter")} onPress={open} />,
      }}
      moves={() => compact ? null : <View style={{ gap: 8, marginTop: 4 }}>
        {(!row?.needs && s.sendNow) ? <DetailSendNow s={s} theme={theme} compact={compact} deps={deps} /> : null}
        {canMove && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {canRead && <>
          <Button nativeID={PANE_PRIMARY} theme={theme} compact={compact} kind={plan.primary === "sign_off" && !asks.length && !agent.permissions.length ? "primary" : "secondary"} icon={signOffIcon} testID={MOVE_TEST_IDS.signOff} title={tr("moves.signOff")} loading={busy === "sign_off"}
            onPress={() => void run("sign_off", () => inbox.signOff([s.agentId!]))} />
          {/* P2-8: named at every width (the row wraps when the pane is narrow), never a bare → and alarm. */}
          <Button theme={theme} compact={compact} icon="ArrowRight" testID={MOVE_TEST_IDS.signOffNext} title={tr("moves.signOffNext")} onPress={() => signOffNext(s)} />
          </>}
          <Button nativeID={canRead ? undefined : PANE_PRIMARY} theme={theme} compact={compact} icon="AlarmClock" testID={MOVE_TEST_IDS.later} title={tr("moves.laterOpen")} onPress={() => setLaterOpen(v => !v)} />
        </View>}
        {laterOpen && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {laterChoices(new Date(), tr).map(([k, label]) =>
            <Button key={k} testID={`${MOVE_TEST_IDS.later}-${k}`} theme={theme} compact={compact} kind="ghost" title={label} onPress={() => { setLaterOpen(false); void inbox.snooze([s.agentId!], snoozeUntil(k, new Date())); }} />)}
        </View>}
        {laterBlock}
      </View>}
      dock={compact && s.agentId ? ({ yields, typingInContent }) => !typingInContent && <View nativeID={TOAST_ANCHOR} style={[{ borderTopWidth: 1, borderTopColor: c.border, backgroundColor: c.surface0 }, bottomInset(compact)]}>
        {!yields && moves}
        {!yields && laterBlock && <View style={{ paddingHorizontal: 12, paddingTop: 8 }}>{laterBlock}</View>}
        <ReplyBox theme={theme} compact={compact} agentName={s.title} placeholder={tr("home.detailPane.replyToTheAgent")} target={{ kind: "agent", agentId: s.agentId! }} onSend={async (text, images) => {
          await sendToAgent(agent.handle!, text, images?.length ? { images } : undefined);
          inbox.refresh();
        }} />
      </View> : undefined} />;
    return <DismissReveal.Provider value="always">{view}{laterModal}</DismissReveal.Provider>;
  }
  // Home's detail pane is the selected workspace: every x in it shows without hover (client/dismiss.tsx).
  return <DismissReveal.Provider value="always"><DockedPane compact={compact} header={header} style={{ backgroundColor: c.surface0 }} contentContainerStyle={{ padding: compact ? 16 : 20, gap: 16, paddingBottom: 24 }}
    dock={({ yields, typingInContent }) => s.agentId && !typingInContent && <View nativeID={compact ? TOAST_ANCHOR : undefined} style={[{ borderTopWidth: 1, borderTopColor: c.border, backgroundColor: c.surface0 }, bottomInset(compact)]}>
      {!yields && moves}
      <ReplyBox theme={theme} compact={compact} agentName={s.title} placeholder={compact ? tr("home.detailPane.replyToTheAgent") : undefined} target={{ kind: "agent", agentId: s.agentId }} onSend={async (text, images) => {
        await sendToAgent(agent.handle!, text, images?.length ? { images } : undefined);
        inbox.refresh();
      }} />
    </View>}>
      {agent.permissions.map(p => <PermissionBlock key={p.id} agentId={s.agentId} p={p} theme={theme} compact={compact} busy={busy === `perm:${p.id}`} primary={plan.primary === "allow"} onRespond={r => void respond(p, r)} />)}
      {showBrief ? inBlock ? null : <BriefCard {...({ embedded: true, snoozed: !!later, item: { data: b }, theme, layout: { compact }, agentId: s.agentId, deps: deps.briefDeps } as unknown as Parameters<typeof BriefCard>[0])} />
        : echoed || (b && compact && b.source === "none" && asks.length) ? null
        : row?.needs && !agent.permissions.length && !b ? <Text style={compact ? t.ask : [t.body, { fontSize: 15, lineHeight: 21, fontWeight: "600" }]}>{s.line || s.word || tr("home.detailPane.needsYou")}</Text>
        : !row?.needs && s.line ? <Text style={t.body}>{s.line}</Text> : null}
      {!row?.needs && s.sendNow && <DetailSendNow s={s} theme={theme} compact={compact} deps={deps} />}
      {w && <NeedsYouBlock workspace={w} theme={theme} compact={compact} now={Date.now()} style={{ marginHorizontal: 0, marginTop: 0 }}
        brief={inBlock ? b : null} briefCard={inBlock && <BriefCard {...({ embedded: true, bare: true, item: { data: b }, theme, layout: { compact }, agentId: s.agentId, deps: deps.briefDeps } as unknown as Parameters<typeof BriefCard>[0])} />}
        actions={{ openPr: (key, intent) => setSheet({ key, intent }), openQuestion: setQuestion, openAgent: () => openFull(s) }} />}
      {w && <YourQuestionsCard workspaceId={w.id} mainAgentId={w.mainAgentId} theme={theme} compact={compact} style={{ marginHorizontal: 0, marginTop: 0 }}
        openAgent={openAgent} running={running} foldAsk={compact && !!s.agentId} />}
      {w && <HeldMerges workspace={w} theme={theme} compact={compact} />}
      {actionBar}
      {laterBlock}
      {steps}
    </DockedPane>
    {laterModal}
    {full && sheet && <PrSheet workspace={full} prKey={sheet.key} intent={sheet.intent} press={sheet} theme={theme} compact={compact} browserReady={browser.data?.ready ?? false} onClose={() => setSheet(null)} />}
    {full && <QuestionSheet workspace={full} questionId={question} theme={theme} compact={compact} onClose={() => setQuestion(null)} />}
  </DismissReveal.Provider>;
}

function LogRow({ l, c, onOpen }: { l: LogLine; c: Colors; onOpen?: () => void }) {
  const tr = useText();
  const t = text(c);
  const tone = l.tone === "success" ? c.statusSuccess : l.tone === "danger" ? c.statusDanger : l.tone === "warning" ? c.statusWarning : l.tone === "merged" ? mergedColor(c) : c.foregroundMuted;
  return <Pressable accessibilityRole={onOpen ? "button" : "text"} disabled={!onOpen} onPress={onOpen} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 3 }}>
    <View style={{ paddingTop: 2 }}><Icon name={l.icon} size={13} color={tone} /></View>
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text numberOfLines={1} style={t.body}>{l.text} <Text style={{ color: c.foregroundMuted }}>· {l.workspaceTitle}</Text></Text>
      {!!l.detail && <RichText plain numberOfLines={2} style={t.meta}>{`${l.detail}${l.took ? tr("home.logRow.took", { duration: l.took }) : ""}`}</RichText>}
    </View>
    <Age iso={l.at} c={c} />
  </Pressable>;
}

/** How old the Activity page's log rows may get before a list change reads them again. */
const LOG_FRESH_MS = 15_000;
/**
 * What it did's rows on the Activity page (was "Done while you were away"): only what Follow-up did on its own, since
 * the period's start, scoped to Home's filters, paged; the line about what it left for the developer goes first.
 * A hook the page calls once per render (client/activity.tsx `deps.log`).
 */
function useActivityLog(sources: HomeSources, since: number, theme: Theme, compact: boolean, onOpen: (key: string) => void, onHome: () => void): { rows: ReactNode; count: number } {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const version = useSyncExternalStore(sources.live.subscribe, sources.live.version, sources.live.version);
  // Scoped to the filters like the rest of Home (Project: app doesn't list web's repairs).
  const model = useHomeModel(sources);
  const { view, facts } = useArranged(sources, model);
  // a-list-carries-live-work: the rows come from each host's worker (follow.log), not the list, which carries no settled
  // batches. The workers apply Home's filters before their line cap. Read again when the list moves, at most every
  // LOG_FRESH_MS: a change inside the window reads once it ends (trailing), so the last change is never lost.
  const shownIds = useMemo(() => filteredWorkspaces(sources.live.all(), view, facts).map(w => w.id).sort(), [version, sources.live, view, facts]); // eslint-disable-line react-hooks/exhaustive-deps
  const idsKey = shownIds.join("\n");
  const read = useQuery({ queryKey: ["follow-log", since, idsKey], queryFn: () => sources.live.log?.(since, shownIds) ?? Promise.resolve(followUpLog(sources.live.all(), since)),
    staleTime: LOG_FRESH_MS, refetchOnWindowFocus: false, placeholderData: prev => prev });
  const { refetch, dataUpdatedAt } = read;
  useEffect(() => {
    if (!dataUpdatedAt) return;
    const wait = dataUpdatedAt + LOG_FRESH_MS - Date.now();
    if (wait <= 0) { void refetch(); return; }
    const timer = setTimeout(() => void refetch(), wait);
    return () => clearTimeout(timer);
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  const lines = useMemo(() => { const shown = new Set(shownIds); return (read.data ?? []).filter(l => shown.has(l.workspaceId)); }, [read.data, shownIds]);
  const needs = useHomeCounts(sources, model).needs;
  // A week of a busy host is hundreds of lines: pages (client/paged-list.tsx), a new period starts at page 1.
  const page = usePagedList({ items: lines, resetKey: String(since), theme, compact, noun: "lines" });
  return { count: lines.length, rows: <View style={{ gap: 6 }}>
    {needs > 0 && <Pressable accessibilityRole="link" onPress={onHome} style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 10, borderRadius: 8, backgroundColor: c.surface1 }}>
      <Icon name="Inbox" size={14} color={c.statusWarning} />
      <Text style={[t.body, { flex: 1 }]}>{tr("home.useActivityLog.remaining", { count: needs })}</Text>
    </Pressable>}
    {page.shown.map(l => <LogRow key={l.key} l={l} c={c} onOpen={() => onOpen(`agent:${l.agentId}`)} />)}
    {page.footer}
  </View> };
}

/** One old ask of the Still needed? row, whole: the question's own body, or the agent's card. */
function OldAsk({ ask, theme, compact, deps, onDone }: { ask: StillNeededAsk; theme: Theme; compact: boolean; deps: BriefDeps; onDone: () => void }) {
  if (!ask.questionId) return <BriefAsk row s={{ agentId: ask.agentId, line: ask.title }} theme={theme} compact={compact} deps={{ briefDeps: deps }} onDismissed={onDone} />;
  const w = ask.workspaceId ? deps.workspace(ask.workspaceId) : undefined, q = w?.questions.find(x => x.id === ask.questionId);
  return w && q ? <QuestionBody workspace={w} question={q} theme={theme} compact={compact} dismissAt="host" openAgent={deps.openAgent} onAnswered={onDone} moreContext={false} /> : null;
}
