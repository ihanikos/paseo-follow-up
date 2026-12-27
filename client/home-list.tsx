import { english, type Tr } from "../shared/i18n";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useText } from "./i18n";
import { WorkspaceLabel } from "./workspace-labels";
import { useLineHover } from "./line-hover";
import { NEW_NAME } from "../shared/new-name";
import { Dimensions, Platform, View, type FlatList as NativeFlatList } from "react-native";
import { fitLatch, foldsMore, settleFit } from "../shared/steady-fit";
import { Pressable, Text } from "./text";
import { scaleSize, useTypeScale } from "./type-scale";
import { OVERSEER_TITLE } from "../shared/overseer";
import { Icon, FlatList } from "@getpaseo/plugin/client/ui";
import { firstDrawRows } from "../shared/first-paint";
import {type Badge, type HomeGroupId, type HomeModel, type Workstream, blocksOn, boxesWithin, hiddenChips, lineBasis, LINE_SHOWS, lineFloor, lineFloorCss, markFloorCss, holdReserve, morePx, type RowParts, titleFloorCss, titleMaxCss, wordMaxCss, titleRoom, lineWidth, rowReserve, titleFloor, prChipSpoken, prLabelText, holdsCss, metaChips, railChips, railHolds, railKeeps, runningMark, type RailChip, IMPORTANT_STAR} from "../shared/home";
import { ASK_KEY, excerpt, FIELD_LABEL, type OmniboxItem, type Range, type RowHit, type SearchHit, sameHit } from "../shared/search";
import { AskRow } from "./home-chrome";
import { ArchiveAllHeader } from "./archive-all";
import { PriorityLine } from "./priority-line";
import { QuotaHintLine } from "./quota-hint";
import { age, wakeLabel, wakeShort } from "../shared/inbox";
import { headlineColor, mergedColor, readable, runningColor, tint, toneColor, withAlpha, type Colors } from "./theme";
import { useMinute } from "./home-data";
import { marked, RichText } from "./rich-text";
import { ActivityLink } from "./activity-link";
import { looksLikeMarkdown } from "../shared/markdown";
import { Spinner } from "./motion";
import { Button, focusRing, rowDomId, type Theme } from "./kit";
import { useListKeys } from "./list-keys";
import { bindRowDoubleClick, useRowOpen } from "./row-open";
import { ChipLine, heldKey, isHeld, useHeldChip, useHeldVersion, type ChipRow } from "./row-chips";
import { keepInPlace } from "../shared/keep-in-place";
import { chipsSig, type RowChip, type RowChips } from "../shared/row-chips";
import { ASSISTANT_KEY } from "../shared/assistant-key";
import { walkOrder } from "../shared/list-keys";
import { BACKLOG_KEY, OVERSEER_KEY, QUIET_PAGE, UPDATES_MORE, backlogLine, backlogTitle, listEntries, ARCHIVABLE_FOLD, type Entry, type HomeFilter } from "../shared/list-entries";
import { RowMenu, useRowMenuTrigger, type OpenRowMenu, type RowMenuOpen } from "./row-menu";
import type { RowMenuItem, RowMenuSection } from "../shared/row-menu";
import { homeGroupOpen, writeHomeGroupOpen } from "../shared/settings-nav";
import { useViewVersion } from "./view-store";
import { usePeekLine } from "./turn-view";
import { linePress, questionPeekId } from "../shared/peek";
import { DEFAULT_HOME_VIEW, itemRow, rowDetail, rowTitle, type ArrangedHome, type RowDetail, type HomeView } from "../shared/home-arrange";
import type { PaseoWorkspaceLite } from "../shared/home";
import { NO_PROJECT } from "../shared/project-label";
import { CurrentMark, CurrentWaypoint, useCurrentRow } from "./current-row";
import { ProjectMark, sectionProject, type ProjectRef } from "./project-icon";
import { notedHost } from "./last-known";
import { currentIndex } from "../shared/current-row";

/**
 * The one list: Home's left side and (on hosts that have it) the sidebar
 * view. Virtualised; rows are memoised on their signature and ages tick on their own, so a minute tick or a poll
 * that changes one row redraws only that row.
 */

export { BRIEF_KEY, OVERSEER_KEY, archivedRow } from "../shared/list-entries";
/** The pinned Overseer row: not started yet (a one-time Start), working, asking, idle, or failed to come back. */
export type OverseerRowState = { state: "start" | "idle" | "running" | "asks" | "error"; line: string; dot?: boolean;
  /** A list filter's match in `line`, highlighted like a row's (the sidebar view's "Filter workspaces"). */
  ranges?: Range[];
  /** Its first open question's chips (shared/overseer.ts). */
  chips?: RowChips };


export type HomeListProps = {
  model: HomeModel;
  theme: Theme;
  /** Navigator and sidebar density: one-line rows without badges. */
  dense?: boolean;
  touch: boolean;
  selectedKey: string | null;
  onSelect: (key: string) => void;
  /** Content shown under the selected row (an expanded row). */
  renderExpanded?: (s: Workstream) => ReactNode;
  header?: ReactNode;
  footer?: ReactNode;
  /** Room after the last item, so it can scroll clear of controls floating over the list's bottom (the sidebar view on a
   * phone, invariant 413). Default 8. */
  endRoom?: number;
  /** Chrome above the list that never scrolls away: search, sort, status, limits. */
  top?: ReactNode;
  /** Phones: a row placed right after the Needs-you group (the setup offer), so it never pushes the first ask down. */
  afterNeeds?: ReactNode;
  /** Decision Q8's raised Linear issues, drawn first in Needs you when `model.raised` counts any. */
  raised?: ReactNode;
  /** `raised` holds a row even when the model counts none (a running archive review). */
  uncounted?: boolean;
  /** A suggestion row drawn last in Needs you, counted nowhere (the sources invite). */
  suggested?: ReactNode;
  /** Phones: the action under the "Nothing followed yet" empty state. */
  emptyAction?: ReactNode;
  /** While searching: one flat ranked list instead of the groups. */
  results?: OmniboxItem[] | null;
  /** Hits highlighted on grouped rows; every group and Quiet fold holding a match is open while it's set. */
  hits?: Map<string, SearchHit> | null;
  /** The sidebar view's filter: its Overseer row (only when the query is about it) stays first above `results`. */
  overseerInResults?: boolean;
  /** That Overseer row is the keyboard-active stop of the results. */
  overseerActive?: boolean;
  /** The keyboard-active result's fill where the list's own selected style doesn't show (the sidebar view's background). */
  activeBg?: string;
  activeResult?: number;
  onResult?: (item: OmniboxItem) => void;
  /** The status strip's filter: only this group or archivable workspaces, expanded. */
  filter?: HomeFilter | null;
  /** The pinned Overseer row (today's message on its line, invariant 323). Absent: the Overseer is off (or this surface has none). */
  overseer?: OverseerRowState | null;
  /** A narrow list (Paseo's sidebar view): the Overseer row stacks like every row there, title then its line. */
  stackOverseer?: boolean;
  /** An omnibox ask is on its way to the Overseer. */
  asking?: boolean;
  /** The Display arrangement (Pinned, grouping, filters: shared/home-arrange.ts). Absent: Home's status groups as they are. */
  arranged?: ArrangedHome | null;
  /** Title and Show (shared/home-arrange.ts), and Paseo's facts for each workspace (branch, labels) the detail line reads. */
  view?: HomeView;
  facts?: (workspaceId: string) => Pick<PaseoWorkspaceLite, "branch" | "labels" | "pinnedAt" | "background" | "projectId" | "hostId"> | undefined;
  /** Sending rows' Send now (only where the server would take it: Workstream.sendNow). Absent: the list offers none. */
  onSendNow?: (s: Workstream) => Promise<void>;
  /**
   * The row menu (right-click, long-press, the menu key): what a row offers, and what a pick does. Required, so no
   * list of workspaces ships without it (every-list-row-has-the-row-menu): without it the browser's or desktop app's
   * own Copy/Paste menu opens instead.
   */
  menu: { build: (s: Workstream) => RowMenuSection[]; pick: (s: Workstream, item: RowMenuItem) => void };
  /**
   * Desktop and web keys (client/list-keys.ts, one-keyboard-walk-for-every-list): ↑/↓ and j/k walk the rows in this
   * list's order, Home/End jump, Enter or O opens, S shows the keys (`onKeys`, Home). "select" moves the selection (Home); "focus" moves only the focus and
   * Enter opens (the sidebar view). `scope`: where the keys count (default: this list); `claimBody`: also with
   * nothing focused.
   */
  keys?: { mode: "select" | "focus"; onOpen: (key: string) => void; onKeys?: () => void; scope?: { current: unknown }; claimBody?: boolean;
    /** The surface's own keys past the walk (Home's P): `useListKeys` `onExtra`. */ onExtra?: Parameters<typeof useListKeys>[0]["onExtra"] };
  /** The selected row's fill. Paseo's sidebar view passes its own selected-item colour (sidebarSelected); Home: surface2. */
  selectedBg?: string;
  /** Needs-you rows' one-click chips (client/row-chips.tsx useRowChipActions). Absent: no chip line. */
  onChip?: (s: ChipRow, chip: RowChip) => void;
  /** Ready to archive's Archive N (client/archive-all.tsx): archives these rows after its one confirm. Absent: no button. */
  onArchiveAll?: (rows: readonly Workstream[]) => Promise<void>;
};

const noMenu: OpenRowMenu = () => undefined;

/** Where a phone row's text starts: its 14 padding, the 18 glyph, the 10 gap. Older's explainer lines up with it. */
export const TOUCH_ROW_TEXT = 14 + 18 + 10;

export function HomeList({ model, theme, dense = false, touch, selectedKey, onSelect, renderExpanded, header, footer, endRoom = 8, top, afterNeeds, raised, uncounted, suggested, emptyAction, results, hits = null, activeResult = 0, onResult, filter = null, arranged = null, view = DEFAULT_HOME_VIEW, facts, overseer = null, stackOverseer = false, asking = false, menu, onSendNow, keys, selectedBg, overseerInResults = false, overseerActive = false, activeBg, onChip, onArchiveAll }: HomeListProps) {
  const tr = useText();
  const c = theme.colors;
  const onOpen = useRowOpen(keys?.onOpen);
  const [openMenu, setOpenMenu] = useState<RowMenuOpen | null>(null);
  const build = menu.build;
  const onMenu = useMemo<OpenRowMenu>(() => (s, anchor, node, keyboard) => {
    const sections = build(s);
    if (sections.length) setOpenMenu({ s, anchor, sections, returnTo: node, keyboard });
  }, [build]);
  const menuKey = openMenu?.s.key ?? null;
  // Group folds persist per device (device document on 0.16), read on every render so the cache paints first. Needs
  // you is the exception: it opens on every mount, and closing it holds only for this mount.
  const viewVersion = useViewVersion();
  const [needsClosed, setNeedsClosed] = useState(false);
  const closed = useMemo(() => { const n = new Set([...model.groups.map(g => g.id as string), ARCHIVABLE_FOLD, ...(arranged?.sections ?? []).filter(x => x.kind === "project").map(x => x.key)].filter(id => id !== "needs" && !homeGroupOpen(id))); if (needsClosed) n.add("needs"); return n; }, [model.groups, arranged, needsClosed, viewVersion]);
  const [openProjects, setOpenProjects] = useState<Set<string>>(new Set());
  const [pages, setPages] = useState<Record<string, number>>({});
  const toggle = useCallback((key: string) => { if (key === "needs") setNeedsClosed(v => !v); else writeHomeGroupOpen(key, !homeGroupOpen(key)); }, []);
  const toggleProject = useCallback((p: string) => setOpenProjects(s => { const n = new Set(s); if (n.has(p)) n.delete(p); else n.add(p); return n; }), []);

  // the-current-row-is-always-drawn: folds, pages and Display's filters never hide the selected (open) row.
  const entries = useMemo(() => listEntries({ model, closed, openProjects, pages, results, hits, filter, overseer: !!overseer, touch, afterNeeds: !!afterNeeds, suggested: !!suggested, uncounted, arranged, overseerInResults, current: selectedKey }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [model, closed, openProjects, pages, results, hits, filter, !!overseer, touch, !!afterNeeds, !!suggested, uncounted, arranged, overseerInResults, selectedKey]);
  // a-clicked-row-holds-its-place (#397): a row whose chip just sent stays where it was, showing "Sent", until its
  // line clears, even when the send takes it out of Needs you; rows nobody touched come and go as usual.
  const heldV = useHeldVersion();
  const drawn = useRef<Entry[]>([]);
  const data = useMemo(() => {
    if (!onChip || results) return entries;
    // Only a Needs-you row draws the held line, so the same workspace in another group doesn't count as still shown.
    const nextHeld = new Set(entries.flatMap(e => e.type === "row" && leads(e.s.group) ? [heldKey(e.s)] : []));
    // A row is itself in its group: the same workspace can come back in Waiting under the same key while its Needs-you
    // row still shows "Sent". The kept copy gets its own key, so the list never draws two items with one key.
    const k = (e: Entry) => e.type === "row" ? `${e.s.group}|${e.key}` : e.key;
    const prevBy = new Map(drawn.current.map(e => [k(e), e]));
    const nextKeys = new Set(entries.map(k));
    return keepInPlace(drawn.current, entries, k, key => { const e = prevBy.get(key); return e?.type === "row" && isHeld(heldKey(e.s)) && !nextHeld.has(heldKey(e.s)); })
      .map(e => nextKeys.has(k(e)) || e.key.startsWith("held:") ? e : { ...e, key: `held:${e.key}` });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, heldV, !!onChip, !!results]);
  drawn.current = data;
  const listRef = useRef<NativeFlatList<Entry>>(null);
  const rootRef = useRef<View>(null);
  // Where am I: the edge marker and the reveal on a switch (client/current-row.tsx). Not while a search lists results.
  const here = useCurrentRow({ data, currentKey: selectedKey, off: !!results, listRef, rootRef });
  // A result picks through onResult; Row only knows its key.
  // Read through a ref, so a key that brings new results (and Home's new onResult) never hands every row a new onSelect
  // (typing-never-redraws-unchanged-rows).
  const picking = useRef({ results, onResult }); picking.current = { results, onResult };
  const pickResult = useCallback((key: string) => {
    const { results, onResult } = picking.current;
    const item = results?.find(i => !i.ask && i.key === key);
    if (item) onResult?.(item);
  }, []);

  const render = useCallback(({ item }: { item: Entry }) => {
    switch (item.type) {
      // "Archived" heads its results like a group: small caps on desktop, sentence case at 13 on phones (GroupHeader).
      case "label": return <Text accessibilityRole={item.key === "l:archived" ? "header" : undefined} style={{ color: c.foregroundMuted, fontSize: item.key === "l:archived" && !touch ? 11 : 13, fontWeight: item.key === "l:archived" ? "600" : "400",
        letterSpacing: item.key === "l:archived" && !touch ? 0.6 : 0, textTransform: item.key === "l:archived" && !touch ? "uppercase" : "none", paddingHorizontal: dense ? 8 : 16, ...(item.key === "l:older" && touch ? { paddingLeft: TOUCH_ROW_TEXT } : null), paddingTop: 12, paddingBottom: 4 }}>{item.text}</Text>;
      case "empty": return <View accessibilityRole="summary" style={{ marginHorizontal: 16, marginTop: 20, gap: 6 }}>
        <Text accessibilityRole="header" style={{ color: c.foreground, fontSize: 17, lineHeight: 23, fontWeight: "600" }}>{tr("home.homeList.nothingFollowedYet")}</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 14, lineHeight: 20 }}>{tr("home.homeList.workspacesShowUpHereOnceTheirAgentsWork", { dispatch: NEW_NAME })}</Text>
        {emptyAction ? <View style={{ flexDirection: "row", marginTop: 6 }}>{emptyAction}</View> : null}
      </View>;
      case "slot": return <View style={{ paddingVertical: 10 }}>{afterNeeds}</View>;
      case "raised": return <>{raised}</>;
      case "suggested": return <>{suggested}</>;
      case "hold": return <HoldLine theme={theme} text={item.text} dense={dense} touch={touch} />;
      // The list's own Row (search-row-is-the-list-row); the keyboard-active result wears the selected style.
      // A live result carries its row's Display details too (title source, PR, branch, project), so a narrow list (the
      // sidebar view) draws the same lines for a hit as for the row.
      // The keyboard-active result wears the list's own selected style; touch has no keyboard cursor, so none there.
      // Where a list marks the open chat (`selectedBg`, the sidebar view), that row keeps its fill instead.
      case "result": { const detail = item.archived ? undefined : rowDetail(item.s, view, facts, dense || touch);
        const open = !!selectedBg && selectedKey === item.s.key;
        return <Row s={item.s} sig={item.s.sig} hit={item.hit} theme={theme} dense={dense} touch={touch} selected={open || (!(touch && selectedBg) && item.index === activeResult)} menuOpen={menuKey === item.s.key}
        onSelect={pickResult} onOpen={onOpen} onMenu={item.archived ? noMenu : onMenu} selectedBg={open ? selectedBg : activeBg} detail={detail} detailSig={detail?.sig} onChip={onChip} />; }
      case "ask": return <AskRow ask={item.ask} theme={theme} active={item.index === activeResult} dense={dense} touch={touch} sending={!!asking} onPress={() => onResult?.({ provider: "overseer", key: ASK_KEY, ask: item.ask })} />;
      case "overseer": return overseer ? <View><OverseerRow theme={theme} o={overseer} pinned={!!item.pinned} onChip={onChip} selected={selectedKey === OVERSEER_KEY || (overseerActive && !touch)} touch={touch} stacked={stackOverseer} onSelect={onSelect} selectedBg={selectedKey === OVERSEER_KEY ? selectedBg : activeBg} />
        {selectedKey === OVERSEER_KEY && <CurrentMark c={c} store={here.store} inset={touch ? 8 : 4} />}</View> : null;
      case "header": {
        const head = <GroupHeader theme={theme} title={item.title} count={item.holds ? null : item.count} open={item.open} tone={item.group === "needs" && item.count ? c.statusWarning : undefined} dense={dense} touch={touch} folds={!!item.fold || item.group === "older" || item.group === "quiet"} onPress={() => toggle(item.fold ?? item.group)} />;
        // Finished workspaces leave: Ready to archive's header carries Archive N with its one confirm.
        if (item.key === "h:archivable" && onArchiveAll && item.rows?.length) return <ArchiveAllHeader head={head} rows={item.rows} theme={theme} touch={touch} dense={dense} onArchiveAll={onArchiveAll} />;
        const news = item.group === "updates" && onChip ? readAllChips(item.rows ?? []) : [];
        if (news.length < 2) return head;
        // invariant 281: one Read all clears the day's news (each row's own Read, held and undoable).
        return <View style={{ flexDirection: "row", alignItems: "center" }}><View style={{ flex: 1 }}>{head}</View>
          <Pressable testID="follow-up-read-all" accessibilityRole="button" accessibilityLabel={tr("home.homeList.readAllUpdates", { count: news.length })} onPress={() => news.forEach(({ s, chip }) => onChip!(s, chip))}
            style={state => ({ flexDirection: "row", alignItems: "center", gap: 4, marginRight: touch ? 16 : dense ? 8 : 16, marginTop: touch ? 8 : dense ? 4 : 8, height: touch ? 32 : 22, paddingHorizontal: 9, borderRadius: 999, borderWidth: 1, borderColor: c.border,
              backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface2 : "transparent" })}>
            <Icon name="CheckCheck" size={12} color={c.foreground} /><Text style={{ fontSize: 12, color: c.foreground, fontWeight: "500" }}>{tr("home.homeList.readAll")}</Text>
          </Pressable></View>;
      }
      // invariant 249: a fresh install's backlog is one Needs-you line; it opens to the workspaces, each with its own Send.
      case "backlog": return <Pressable testID="follow-up-backlog" accessibilityRole="button" aria-expanded={item.open} accessibilityState={{ expanded: item.open }}
        accessibilityLabel={`${backlogTitle(item.repairs)}. ${backlogLine(item.workspaces)}. ${item.open ? tr("home.homeList.collapse") : tr("home.homeList.showThem")}`} onPress={() => toggleProject(BACKLOG_KEY)}
        style={state => ({ flexDirection: "row", alignItems: "flex-start", gap: touch ? 10 : dense ? 8 : 10, minHeight: touch ? 56 : dense ? 36 : 38, paddingHorizontal: touch ? 14 : dense ? 8 : 16, paddingVertical: touch ? 12 : 6,
          ...(touch ? { borderBottomWidth: 1, borderBottomColor: withAlpha(c.border, 0.6) } : {}), backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
        <View style={{ width: touch ? 18 : 16, alignItems: "center", paddingTop: touch ? 2 : 1 }}><Icon name="Send" size={touch ? 17 : 15} color={c.statusWarning} /></View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text numberOfLines={touch ? 2 : 1} style={{ color: c.foreground, fontSize: touch ? 15 : 13, lineHeight: touch ? 20 : 18, fontWeight: "500" }}>{backlogTitle(item.repairs)}</Text>
          <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: touch ? 13 : 12, lineHeight: touch ? 18 : 16 }}>{backlogLine(item.workspaces)}</Text>
        </View>
        <View style={{ paddingTop: touch ? 2 : 1 }}><Icon name={item.open ? "ChevronDown" : "ChevronRight"} size={14} color={c.foregroundMuted} /></View>
      </Pressable>;
      case "fold": return <Pressable accessibilityRole="button" aria-expanded={item.open} accessibilityState={{ expanded: item.open }} accessibilityLabel={`${item.project}, ${item.count}. ${item.open ? tr("home.homeList.collapse") : tr("home.homeList.expand")}`} onPress={() => toggleProject(item.project)}
        style={state => ({ flexDirection: "row", alignItems: "center", gap: 8, minHeight: touch ? 44 : dense ? 28 : 34, paddingHorizontal: dense ? 8 : 16, backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
        <Icon name={item.open ? "ChevronDown" : "ChevronRight"} size={13} color={c.foregroundMuted} />
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: dense ? 12 : 13, fontWeight: "500" }}>{item.project}</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: dense ? 11 : 12, fontVariant: ["tabular-nums"] }}>{item.count}</Text>
        {item.archivable > 0 && <Text numberOfLines={1} style={{ color: c.statusSuccess, fontSize: dense ? 11 : 12 }}>{tr("home.homeList.archivable", { count: item.archivable })}</Text>}
      </Pressable>;
      case "more": return <Pressable accessibilityRole="button" onPress={() => setPages(p => ({ ...p, [item.project]: (p[item.project] ?? 1) + 1 }))}
        style={{ minHeight: touch ? 44 : 30, justifyContent: "center", paddingHorizontal: dense ? 30 : 42 }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{item.project === UPDATES_MORE ? tr("home.homeList.moreUpdates", { count: item.left }) : tr("home.homeList.moreWorkspaces", { shown: Math.min(QUIET_PAGE, item.left), count: item.left })}</Text>
      </Pressable>;
      case "section": return <SectionHeader theme={theme} title={item.title} count={item.count} open={item.open} project={item.project} dense={dense} touch={touch}
        projectRef={item.project ? sectionProject(arranged?.sections.find(x => `h:${x.key}` === item.key)?.items ?? [], facts, notedHost()) : null} onPress={item.project ? () => toggle(item.key.slice(2)) : undefined} />;
      case "row": {
        const selected = selectedKey === item.key;
        const detail = rowDetail(item.s, view, facts, dense || touch);
        return <View>
          {/* A row Display's filters hide shows quietly where it would sit (the-current-row-is-always-drawn). */}
          <View style={item.here === "filtered" ? { opacity: 0.65 } : undefined}>
            <Row s={item.s} theme={theme} dense={dense} touch={touch} selected={selected} onSelect={onSelect} onOpen={onOpen} sig={item.s.sig} onMenu={onMenu} menuOpen={menuKey === item.key} hit={item.hit} onSendNow={onSendNow} selectedBg={selectedBg} detail={detail} detailSig={detail.sig} onChip={onChip} />
          </View>
          {selected && <CurrentMark c={c} store={here.store} inset={touch ? 8 : 4} />}
          {selected && renderExpanded ? renderExpanded(item.s) : null}
        </View>;
      }
    }
  }, [here.store, theme, c, dense, touch, selectedKey, onSelect, renderExpanded, toggle, toggleProject, activeResult, onResult, pickResult, model, overseer?.state, overseer?.line, overseer?.dot, overseer?.ranges, JSON.stringify(overseer?.chips), stackOverseer, asking, afterNeeds, raised, suggested, emptyAction, onMenu, menuKey, onSendNow, selectedBg, onOpen, view, facts, overseerActive, activeBg, onChip, onArchiveAll]);

  // The keyboard walk: the rows as drawn, the Overseer first (they're rows too). A search walks its
  // results through the omnibox instead.
  const order = useMemo(() => results ? [] : walkOrder(data), [data, results]);
  useListKeys({
    // On while a search shows its results too: the walk has no rows then (walkOrder), but Enter with nothing focused
    // still opens the selection the search picked.
    enabled: !!keys && !touch, order, mode: keys?.mode ?? "focus",
    selectedKey,
    scope: () => (keys?.scope?.current ?? rootRef.current) as { contains(n: unknown): boolean; checkVisibility?(): boolean } | null,
    claimBody: keys?.claimBody, onSelect, onOpen: key => keys?.onOpen(key), onKeys: keys?.onKeys ? () => keys.onKeys?.() : undefined, onExtra: keys?.onExtra ? (e, x) => keys.onExtra?.(e, x) ?? false : undefined,
    reveal: key => { const index = data.findIndex(e => e.key === key); if (index >= 0) listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: false }); },
  });
  // Keep the keyboard-active result in view.
  useEffect(() => {
    if (!results?.length) return;
    const at = data.findIndex(e => (e.type === "result" || e.type === "ask") && e.index === activeResult);
    if (at >= 0) listRef.current?.scrollToIndex({ index: at, viewPosition: 0.5, animated: false });
  }, [activeResult, results, data]);
  const list = <FlatList ref={listRef} data={data} keyExtractor={e => e.key} renderItem={render} extraData={`${selectedKey}:${activeResult}:${asking}:${menuKey}`} {...here.listProps}
    initialNumToRender={firstDrawRows(touch)} maxToRenderPerBatch={30} windowSize={9} removeClippedSubviews={false}
    ListHeaderComponent={header ? <>{header}</> : null} ListFooterComponent={footer ? <>{footer}</> : <View style={{ height: 32 }} />}
    style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: endRoom }} keyboardShouldPersistTaps="handled" />;
  const overlay = openMenu ? <RowMenu key={`${openMenu.s.key}:${openMenu.anchor?.x ?? "sheet"}:${openMenu.anchor?.y ?? ""}`} menu={openMenu} theme={theme} onClose={() => setOpenMenu(null)} onPick={item => menu.pick(openMenu.s, item)} /> : null;
  // The wrapper is always there, so opening the menu never remounts the list (and its scroll).
  const at = currentIndex(data, selectedKey);
  const hereEntry = at >= 0 ? data[at] : null;
  const hereTitle = !hereEntry ? null : hereEntry.type === "overseer" ? OVERSEER_TITLE : "s" in hereEntry ? rowTitle(hereEntry.s, view, facts ?? (() => undefined)) + (hereEntry.s.agent ? ` › ${hereEntry.s.agent}` : "") : null;
  const waypoint = <CurrentWaypoint theme={theme} store={here.store} title={hereTitle} touch={touch} dense={dense} onPress={() => here.reveal(true)} />;
  return <View ref={rootRef} onTouchStart={here.onTouchStart} onLayout={here.onLayout} style={{ flex: 1, minHeight: 0 }}>{top}<View style={{ flex: 1, minHeight: 0 }}>{list}{waypoint}</View>{overlay}</View>;
}

function GroupHeader({ theme, title, count, open, tone, dense, touch, folds = false, onPress }: { theme: Theme; title: string; count: number | null; open: boolean; tone?: string; dense: boolean; touch: boolean; folds?: boolean; onPress: () => void }) {
  const tr = useText();
  const c = theme.colors;
  return <Pressable accessibilityRole="button" aria-expanded={open} accessibilityState={{ expanded: open }} accessibilityLabel={`${title}${count === null ? "" : `, ${count}`}. ${open ? tr("home.groupHeader.collapse") : tr("home.groupHeader.expand")}`} onPress={onPress}
    style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: touch ? 44 : dense ? 28 : 34, paddingHorizontal: touch ? 16 : dense ? 8 : 16, paddingTop: touch ? 8 : dense ? 4 : 8 }}>
    {/* one-group-head-case (P3-20): the sidebar view's heads speak Home's small caps (no chevron while open there);
        phones keep sentence case at 13, the phone's own type scale. */}
    {dense && !touch && !open && <Icon name="ChevronRight" size={12} color={c.foregroundMuted} />}
    {touch && dense && <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={c.foregroundMuted} />}
    <Text accessibilityRole="header" style={touch ? { color: tone ?? c.foregroundMuted, fontSize: 13, lineHeight: 18, fontWeight: "600" } : { color: tone ?? c.foregroundMuted, fontSize: 11, lineHeight: 14, fontWeight: "600", letterSpacing: 0.6, textTransform: "uppercase" }}>{touch ? title.charAt(0) + title.slice(1).toLowerCase() : title}</Text>
    {count !== null && <Text style={{ color: tone ?? c.foregroundMuted, fontSize: touch ? 13 : 11, lineHeight: touch ? 18 : 14, fontVariant: ["tabular-nums"] }}>{count}</Text>}
    {/* A group that starts folded keeps its fold control when open, so it can be folded again. */}
    {!dense && (!open || folds) && <Icon name={open ? "ChevronDown" : "ChevronRight"} size={12} color={c.foregroundMuted} />}
  </Pressable>;
}

/**
 * the-blocking-bar-is-per-row (P2-11): a blocking row's amber edge, inset from the row's top and bottom so two blocking
 * rows side by side read as two marks, never one bracket. It sits on the row's 2 px left border (kept transparent, so
 * no row's text moves) and is drawn for exactly the rows `blocksOn` picks, on Home, the sidebar view and phones alike.
 */
function BlockingBar({ color, inset }: { color: string; inset: number }) {
  return <View testID="follow-up-row-blocking" pointerEvents="none" style={{ position: "absolute", left: -2, top: inset, bottom: inset, width: 2, borderRadius: 1, backgroundColor: color }} />;
}

/** Today's message is unread (invariant 323): ink, never the accent (green means running or finished) or amber (needs you). */
function DayDot({ color }: { color: string }) {
  return <View testID="follow-up-day-dot" accessibilityElementsHidden importantForAccessibility="no" style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color, flexShrink: 0 }} />;
}

function OverseerRow({ theme, o, selected, touch, stacked = false, pinned = false, onChip, onSelect, selectedBg }: { theme: Theme; o: OverseerRowState; onChip?: (s: ChipRow, chip: RowChip) => void; selected: boolean; touch: boolean; stacked?: boolean; pinned?: boolean; onSelect: (key: string) => void; selectedBg?: string }) {
  const tr = useText();
  const c = theme.colors;
  const tone = o.state === "asks" ? c.statusWarning : o.state === "error" ? c.statusDanger : o.state === "running" ? runningColor(c) : c.foregroundMuted;
  const icon = o.state === "running" ? <Spinner color={tone} size={13} label={tr("home.overseerRow.assistantWorking")} /> : <Icon name="MessagesSquare" size={touch ? 16 : 15} color={o.state === "idle" || o.state === "start" ? c.foregroundMuted : tone} />;
  const lineColor = o.state === "asks" || o.state === "error" ? tone : c.foregroundMuted;
  // One line on wide Home and phones; stacked (the sidebar view), the whole line, wrapping to two. The words are the
  // state's own (overseerRowState), never a per-surface variant.
  const line = marks(o.line, o.ranges, c);
  // Its first ask answers from the row like any Needs-you row's: the same chips, the same Undo, the same card on Open.
  const ref = useRef<unknown>(null), anchor = useCallback(() => ref.current, []), sig = chipsSig(o.chips);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const row = useMemo<ChipRow>(() => ({ key: OVERSEER_KEY, workspaceId: ASSISTANT_KEY, chips: o.chips ?? null }), [sig]);
  const held = useHeldChip(heldKey(row));
  const chips = onChip && (o.chips || held) ? <ChipLine s={row} theme={theme} layout={touch ? "touch" : stacked ? "dense" : "wide"} onChip={onChip} anchor={anchor} top={touch ? 8 : 4} above={touch ? 20 : stacked ? 35 : 16} hover={!touch} /> : null;
  return <Pressable ref={ref as never} nativeID={rowDomId(OVERSEER_KEY)} accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={tr("home.overseerRow.assistant", { unread: o.dot ? tr("home.overseerRow.unreadToday") : "", line: o.line })} onPress={() => onSelect(OVERSEER_KEY)}
    style={state => ({ ...focusRing((state as { focused?: boolean }).focused, c, true), flexDirection: "row", alignItems: stacked || chips ? "flex-start" : "center", gap: stacked && !touch ? 8 : 10, minHeight: touch ? 52 : 40, paddingLeft: stacked && !touch ? 8 : 14, paddingRight: stacked && !touch ? 8 : 16, paddingVertical: stacked ? (touch ? 12 : 6) : chips ? (touch ? 12 : 7) : 0,
      // In Pinned it is the section's first row, so no rule splits it from the pinned workspaces under it.
      borderBottomWidth: pinned ? 0 : 1, borderBottomColor: c.border,
      // Its ask isn't a Needs-you row (it's yours to route), so the edge marks it the way blocking rows are marked.
      borderLeftWidth: 2, borderLeftColor: "transparent",
      backgroundColor: selected ? selectedBg ?? c.surface2 : (state as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
    {(o.state === "asks" || o.state === "error") && <BlockingBar color={withAlpha(tone, 0.9)} inset={touch ? 8 : 6} />}
    {stacked ? <View style={{ width: touch ? 18 : 16, alignItems: "center", paddingTop: 2 }}>{icon}</View> : chips ? <View style={{ paddingTop: 1 }}>{icon}</View> : icon}
    {stacked
      ? <View style={{ flex: 1, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Text style={{ color: c.foreground, fontSize: touch ? 14 : 13, fontWeight: "600" }}>{tr("home.overseerRow.assistant2")}</Text>{o.dot && <DayDot color={c.foreground} />}</View>
          <Text numberOfLines={2} style={{ color: lineColor, fontSize: touch ? 13 : 12, lineHeight: touch ? 18 : 16 }}>{line}</Text>
          {chips}
        </View>
      : <View style={{ flex: 1, minWidth: 0 }}><View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <Text style={{ color: c.foreground, fontSize: touch ? 14 : 13, fontWeight: "600" }}>{tr("home.overseerRow.assistant2")}</Text>
          {o.dot && <DayDot color={c.foreground} />}
          <Text numberOfLines={1} style={{ flex: 1, color: lineColor, fontSize: touch ? 13 : 12 }}>{line}</Text>
          {touch && <Icon name="ChevronRight" size={16} color={c.foregroundMuted} />}
        </View>{chips}</View>}
  </Pressable>;
}

/**
 * `text`: the colour carries the state word on its own (phones), so it's lifted to 4.5:1 on dark grounds. Finished
 * uses the host accent and success green, both fill colours at about 3:1 as 12px text.
 */
/** The row's hint, the same on Home rows and search results. */
export const quickActionsHint = (touch: boolean, tr: Tr = english) => touch ? tr("home.quickActionsHint.longPressForQuickActions") : tr("home.quickActionsHint.quickActionsShiftF10");

export function glyphColor(s: Pick<Workstream, "tone">, c: Colors, text = false): string {
  const base = s.tone === "running" ? runningColor(c) : s.tone === "success" ? c.statusSuccess : headlineColor(s.tone, c);
  return text ? readable(base, c) : base;
}
const badgeColor = (b: Badge, c: Colors) => b.tone === "danger" ? c.statusDanger : b.tone === "warning" ? c.statusWarning : b.tone === "success" ? c.statusSuccess : b.tone === "merged" ? mergedColor(c) : c.foregroundMuted;

export function BadgeView({ b, c }: { b: Badge; c: Colors }) {
  const col = badgeColor(b, c);
  return <View testID="follow-up-row-chip" style={{ flexShrink: 0, paddingHorizontal: 6, height: 20, justifyContent: "center", borderRadius: 4, backgroundColor: b.tone === "muted" ? c.surface2 : tint(col, c) }}>
    <Text numberOfLines={1} style={{ color: col, fontSize: 11, lineHeight: 14, fontWeight: "500" }}>{b.text}</Text>
  </View>;
}

/** The PR chip's draft mark: beside the draft glyph, a muted "Draft" (invariant 485). */
function DraftWord({ c, size, lineHeight }: { c: Colors; size: number; lineHeight?: number }) {
  const t = useText();
  return <Text numberOfLines={1} style={{ flexShrink: 0, color: c.foregroundMuted, fontSize: size, ...(lineHeight ? { lineHeight } : {}) }}>{t("prs.draftMark")}</Text>;
}

export function PrChipView({ s, c }: { s: Workstream; c: Colors }) {
  if (!s.pr) return null;
  const checks = s.pr.checks;
  return <View testID="follow-up-row-chip" role="img" aria-label={prChipSpoken(s.pr)} style={{ flexShrink: 0, flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6, height: 20, borderRadius: 4, borderWidth: 1, borderColor: c.border }}>
    <Icon name={s.pr.draft ? "GitPullRequestDraft" : "GitPullRequest"} size={11} color={toneColor(c, s.pr.tone)} />
    <Text numberOfLines={1} style={{ flexShrink: 0, color: c.foreground, fontSize: 11, lineHeight: 14, fontVariant: ["tabular-nums"] }}>{prLabelText(s.pr.label)}</Text>
    {s.pr.draft && <DraftWord c={c} size={11} lineHeight={14} />}
    {checks && <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: checks.tone === "muted" ? c.foregroundMuted : badgeColor({ text: "", tone: checks.tone }, c), fontSize: 11, lineHeight: 14 }}>{checks.text}</Text>}
  </View>;
}

/** Phones: the PR summary as plain text ("#7002 +1 · 1 thread") inside a meta line, no bordered chip. */
export function PrSummaryText({ s, c, lead = "" }: { s: Workstream; c: Colors; lead?: string }) {
  const t = useText();
  if (!s.pr) return null;
  const checks = s.pr.checks;
  return <Text>{lead}<Text style={{ color: c.foreground }}>{prLabelText(s.pr.label)}</Text>
    {s.pr.draft && <Text style={{ color: c.foregroundMuted }}>{` ${t("prs.draftMark")}`}</Text>}
    {checks && <Text style={{ color: checks.tone === "muted" ? c.foregroundMuted : badgeColor({ text: "", tone: checks.tone }, c) }}>{` ${checks.text}`}</Text>}</Text>;
}

/** Clock-time snoozes ("18:00", "tomorrow 09:00") lead with "Until " while relative/event snoozes ("in 25m", "#12 merges") keep theirs. */
export function formatWakeTime(text: string, tr: Tr = english): string {
  return !text ? "" : /^(?:in |#|now$|next )/.test(text) ? text : tr("home.formatWakeTime.until", { text: text });
}

/** A Later row's time column: when it comes back ("in 25m", "Until tomorrow 09:00"), on the same minute clock as Age. */
export function WakeTime({ until, c, size = 12 }: { until: string; c: Colors; size?: number }) {
  const tr = useText();
  const now = useMinute();
  const text = formatWakeTime(wakeShort(until, Math.max(now, Date.now())), tr);
  return text ? <Text style={{ color: c.foregroundMuted, fontSize: size, fontVariant: ["tabular-nums"], minWidth: 26, textAlign: "right" }}>{text}</Text> : null;
}
/**
 * typing-never-redraws-unchanged-rows (invariant 148): how many times a row and its chip rail drew, read by
 * tests/search-rows.test.ts. A row draws again only when what it shows moved; its rail and time only when the row did.
 */
let rowDraws = 0, chipRails = 0;
export const rowRenders = () => ({ rows: rowDraws, rails: chipRails });
/** The right-hand time: when a Later row comes back, otherwise how long ago. */
/**
 * An update's Read on a one-line desktop row (invariant 281): a small pill of its own, since the chip line collapses to
 * zero width inline. 16 tall in the row's 16 px line (20 drawn, -2 above and below), so the time beside it stays level.
 */
function ReadPill({ c, label, onPress }: { c: Colors; label: string; onPress: () => void }) {
  const tr = useText();
  return <Pressable testID="follow-up-read" accessibilityRole="button" accessibilityLabel={label} onPress={onPress} {...{ dataSet: { followChip: "" } }}
    style={state => ({ flexShrink: 0, marginLeft: 8, height: 20, marginVertical: -2, paddingHorizontal: 8, borderRadius: 10, flexDirection: "row", alignItems: "center", gap: 4,
      borderWidth: 1, borderColor: c.border, backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface2 : "transparent" })}>
    <Icon name="CheckCheck" size={11} color={c.foreground} /><Text style={{ fontSize: 11, lineHeight: 14, color: c.foreground, fontWeight: "500" }}>{tr("home.readPill.read")}</Text>
  </Pressable>;
}

/** Read all on the Updates header: every row's own Read (each held and undoable), counted from the group's own rows. */
export const readAllChips = (rows: readonly Workstream[]): { s: Workstream; chip: RowChip }[] =>
  rows.flatMap(s => { const chip = s.chips?.chips.find(x => x.kind === "signoff"); return chip ? [{ s, chip }] : []; });

const RowTime = memo(function RowTime({ s, c, size, top = 0 }: { s: Workstream; c: Colors; size: number; top?: number }) {
  return <View testID="follow-up-row-time" style={{ flexShrink: 0, paddingTop: top }}>{s.group === "later" && s.wakeAt ? <WakeTime until={s.wakeAt} c={c} size={size} /> : <Age iso={s.at} c={c} size={size} />}</View>;
}, (a, b) => a.s.sig === b.s.sig && a.c === b.c && a.size === b.size && a.top === b.top);

/**
 * row-chips-never-cover-the-time, a-row-never-clips-a-chip (invariants 34, 176): a desktop row's badges and PR chip, in
 * priority order (most telling first). The time column never moves. The line keeps its reserve first; the first chip
 * takes its width from the line down to LINE_FLOOR (the line shrinks a thousand times faster than the rail); a chip
 * that doesn't fit whole wraps onto a hidden line, or sticks out of a rail narrower than it, and is then not drawn:
 * the rail says "+N" for it (measured from the chips' laid-out boxes, `hiddenChips`). Never a sliver. Guarded by
 * `scripts/screenshots.mjs --only rowchips` and tests/row-chips.test.ts.
 */
const ChipRail = memo(function ChipRail({ s, c, dim = false, reserve = 0, words = "" }: { s: Workstream; c: Colors; /** An Older row: chips at 60 %, like its glyph. */ dim?: boolean; /** The row's reserve beside the rail (`rowReserve`, no hold): the hold never takes it. */ reserve?: number; /** What the row draws beside the rail (title, line, word, mark): a change re-measures and resets the fit latch (a-fit-never-flips). */ words?: string }) {
  chipRails++;
  // "+N" keeps its width at the surface's Interface size (the-time-outranks-every-floor).
  const ratio = useTypeScale();
  const chips = railChips(s);
  // Laid-out sizes live in refs: a rail re-renders only when the set of chips it hides changes (invariant 200's cost).
  const width = useRef<number | null>(null);
  const boxes = useRef<({ x: number; y: number; width: number } | null)[]>([]);
  const [hiddenKey, setHiddenKey] = useState("");
  // On the web, refit reads where the chips are now (boxesWithin): a chip's onLayout fires only on a size change, so its
  // x goes stale when the rail widens and it would stay in "+N" beside free room.
  const wrapEl = useRef<unknown>(null);
  const railEl = useRef<unknown>(null);
  const chipEls = useRef<unknown[]>([]);
  // a-fit-never-flips: folding a chip widens the rail by the count's room ("+N", `least`), so the next measure can ask
  // for the chip back, which narrows the rail again. The latch keeps the folded side of such a pair until the row's
  // own width (the rail's parent, which no fit changes), what it draws beside the rail (`words`, which a search hit or a
  // shown title changes without the sig) or the chips' own widths (they keep their layout when folded, so only the
  // Interface size or the font moves them) change.
  const latch = useRef(fitLatch());
  const refit = useCallback(() => {
    const rect = (el: unknown) => (el as { getBoundingClientRect?: () => { left: number; top: number; width: number } } | null)?.getBoundingClientRect?.() ?? null;
    const wrap = Platform.OS === "web" ? rect(wrapEl.current) : null;
    const live = wrap ? boxesWithin(wrap, chips.map((_, i) => rect(chipEls.current[i]))) : null;
    const asked = [...hiddenChips(chips.map((_, i) => live?.[i] ?? boxes.current[i] ?? null), wrap ? wrap.width : width.current)].join(",");
    const row = Platform.OS === "web" ? rect((railEl.current as { parentElement?: unknown } | null)?.parentElement) : null;
    // Only numbers reach the key: a stand-in layout or Dimensions (a test renderer's, an older host's) never throws here.
    const px = (v: unknown): number => typeof v === "number" && Number.isFinite(v) ? Math.round(v) : 0;
    const own = chips.map((_, i) => px(live?.[i]?.width ?? boxes.current[i]?.width)).join(",");
    const at = `${s.sig}|${!!s.pr}|${words}|${own}|${px(row ? row.width : (Dimensions as { get?: (k: string) => { width?: unknown } } | undefined)?.get?.("window")?.width)}`;
    setHiddenKey(drawn => settleFit(latch.current, at, drawn, asked, foldsMore));
  }, [chips.length, s.sig, !!s.pr, words]);
  const box = useCallback((i: number, b: { x: number; y: number; width: number }) => { boxes.current[i] = { x: b.x, y: b.y, width: b.width }; refit(); }, [refit]);
  if (chips.length === 0) return null;
  const hidden = new Set(hiddenKey ? hiddenKey.split(",").map(Number) : []);
  // a-red-chip-never-folds (invariant 344): the rail never yields below its red chips, whole; the line gives way first.
  // On the web the hold caps at the room the row leaves (holdsCss): the time outranks it, and a row too narrow folds.
  const holds = railHolds(s, ratio);
  const more = hidden.size > 0 ? morePx(hidden.size, ratio) : 0;
  const held = holds && Platform.OS === "web" ? holdsCss(holds, reserve) : holds;
  const least = (holds && Platform.OS === "web" ? (more ? `max(${more}px, ${held} + ${6 + more}px)` : held) : holds + (more ? (holds ? 6 : 0) + more : 0)) as unknown as number;
  // the-rail-starts-at-its-first-chip: its basis is its first chip, whole; spare room goes to the line first.
  return <View ref={railEl as never} testID="follow-up-row-chips" style={{ ...(dim ? { opacity: 0.6 } : {}), flexGrow: 1, flexShrink: 10000, flexBasis: railKeeps(s, ratio), minWidth: least, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", columnGap: 6 }}>
    <View ref={wrapEl as never} onLayout={e => { width.current = e.nativeEvent.layout.width; refit(); }} style={{ flexShrink: 1, minWidth: (held && Platform.OS === "web" ? `min(${holds}px, 100% - ${more ? 6 + more : 0}px)` : held) as unknown as number, height: 20, overflow: "hidden", flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", columnGap: 10, rowGap: 4 }}>
      {chips.map((ch, i) => <View key={ch.kind === "badge" ? ch.badge.text : "pr"} ref={(el: unknown) => { chipEls.current[i] = el; }} testID={hidden.has(i) ? "follow-up-row-chip-hidden" : undefined} onLayout={e => box(i, e.nativeEvent.layout)}
        style={{ opacity: hidden.has(i) ? 0 : 1 }} aria-hidden={hidden.has(i) || undefined}>
        {ch.kind === "badge" ? <BadgeView b={ch.badge} c={c} /> : <PrChipView s={s} c={c} />}
      </View>)}
    </View>
    {hidden.size > 0 && <Text testID="follow-up-row-chips-more" style={{ flexShrink: 0, color: c.foregroundMuted, fontSize: 11 }}>+{hidden.size}</Text>}
  </View>;
  // Show › Pull request off hands the rail a copy without the PR and the same sig, so the PR's presence counts too. A new
  // reserve (Interface size) re-renders it: the hold's cap (holdsCss) reads it.
}, (a, b) => a.s.sig === b.s.sig && !!a.s.pr === !!b.s.pr && a.c === b.c && a.dim === b.dim && a.words === b.words && a.reserve === b.reserve);

/** The age on the right. It re-renders on the shared minute clock without touching its row. */
export function Age({ iso, c, size = 12 }: { iso: string | null; c: Colors; size?: number }) {
  const now = useMinute();
  const text = age(iso, Math.max(now, Date.now()));
  return text ? <Text style={{ color: c.foregroundMuted, fontSize: size, fontVariant: ["tabular-nums"], minWidth: 26, textAlign: "right" }}>{text}</Text> : null;
}

/** Matched words, highlighted inside a line of text: the hit colour, semibold, on a light warning tint. */
/**
 * A row's words (a title, the ask line, an excerpt) with a search hit's `ranges` highlighted. Agent-written, so they
 * read as Markdown through RichText (invariant 187): code and bold styled, never a raw backtick or `**`.
 */
export function marks(text: string, ranges: Range[] | null | undefined, c: Colors): ReactNode {
  if (!looksLikeMarkdown(text)) return ranges?.length ? marked(text, 0, ranges, c) : text;
  return <RichText plain marks={ranges?.length ? { ranges, colors: c } : undefined}>{text}</RichText>;
}


/**
 * One row component for every list, Home's groups and search results alike (search-row-is-the-list-row). A search
 * passes `hit`: the matched words are highlighted where they already are (title, "› agent", the ask line), and a match
 * in a field the row doesn't show replaces line 2 with "<Field> · excerpt", so a result is exactly as tall as the row.
 */
/** The words a desktop row's line draws, as plain text: " · " and the lead, the line, or a search's "<Field> · excerpt". */
const lineText = (s: Workstream, hit: RowHit | null): string => hit?.via ? `${FIELD_LABEL[hit.via.field]} · ${hit.via.text}`.slice(0, 60)
  : [s.lead && [s.lead.text, s.lead.position].filter(Boolean).join(" "), s.word && !leads(s.group) ? s.word : null, s.line].filter(Boolean).join(" · ") + (s.word && leads(s.group) && s.line ? " · " : "");

/** Needs-you and Updates rows lead with their word (Permission, Merged, Done) and carry a chip line. */
const leads = (g: Workstream["group"]): boolean => itemRow({ group: g });

type RowProps = { s: Workstream; sig: string; detail?: RowDetail; detailSig?: string; theme: Theme; dense: boolean; touch: boolean; selected: boolean; onSelect: (key: string) => void; onOpen?: (key: string) => void; onMenu: OpenRowMenu; menuOpen?: boolean; hit?: RowHit | null; onSendNow?: (s: Workstream) => Promise<void>; selectedBg?: string; onChip?: (s: ChipRow, chip: RowChip) => void };
const Row = memo(function Row({ s: raw, theme, dense, touch, selected, onSelect, onOpen, onMenu, menuOpen = false, hit = null, onSendNow, selectedBg, detail, onChip }: RowProps) {
  const tr = useText();
  rowDraws++;
  // Title › Branch name swaps the row's title; everything else reads the workstream as built.
  const s = detail && detail.title !== raw.title ? { ...raw, title: detail.title } : raw;
  const showTime = detail?.time ?? true;
  // Show › Pull request off takes the PR chip off the wide row's rail too.
  const railed = detail && !detail.pr ? { ...s, pr: null } : s;
  const c = theme.colors;
  const trigger = useRowMenuTrigger(s, onMenu, touch);
  // Desktop rows with an agent peek at its turn under a PeekHost (Home); touch rows keep opening the detail pane.
  // A question row peeks its question card instead (invariant 200): the whole ask before a chip is picked. Not the
  // selected row's: Home's pane already shows that card.
  const asks = !touch && s.group === "needs" && s.chips?.target.kind === "question" ? questionPeekId(s.chips.target.workspaceId, s.chips.target.questionId) : null;
  const peek = usePeekLine(touch ? null : asks ? (selected ? null : asks) : s.agentId, () => trigger.ref.current);
  const anchor = useCallback(() => trigger.ref.current, [trigger.ref]);
  // A cut ask line (and a cut option) shows itself whole on hover or focus where the row peeks nothing of its own: the
  // sidebar view, Home's selected row (client/line-hover.tsx). Its chips have their own card, so they don't count as the line.
  const lineRef = useRef<unknown>(null);
  // Boxes sized to the line follow the type scale with it (invariant 479), or a larger Paseo size clips the line.
  const scale = useTypeScale();
  const lineBox = scaleSize(16, scale);
  const hovers = !touch && !peek && s.group === "needs" && !hit?.via;
  useLineHover({ on: hovers && !!s.line, row: trigger.ref, text: lineRef, skip: "[data-follow-chip]", word: s.word, line: [s.lead && [s.lead.text, s.lead.position].filter(Boolean).join(" "), s.line].filter(Boolean).join(" · "), color: glyphColor(s, theme.colors, touch), theme });
  useEffect(() => {
    if (touch || menuOpen || !onOpen) return;
    return bindRowDoubleClick(trigger.ref.current as unknown as Parameters<typeof bindRowDoubleClick>[0], () => onOpen(s.key));
  }, [touch, menuOpen, onOpen, s.key, trigger.ref]);
  // #397: a Needs-you row's one line of chips (never Older or Later, never an archived search hit).
  const chips = !!onChip && leads(s.group) && !!s.chips?.chips.length && !(s.icon === "Archive" && s.sig.startsWith("archived:"));
  // On a chip row the chips are the ask, so "Asks you" gives its room to the question line.
  const rail = railed;
  const archived = s.icon === "Archive" && s.sig.startsWith("archived:");
  // An Older row is demoted at one level: its title muted, and its glyph and chips keep their hue at 60 % (still
  // readable as an error or a review), never full red beside a grey title.
  const older = s.group === "older";
  const color = archived ? c.foregroundMuted : older ? withAlpha(glyphColor(s, c, touch), 0.6) : glyphColor(s, c, touch);
  const blocking = blocksOn(s);
  const muted = s.group === "quiet" || s.group === "later" || s.group === "older" || s.group === "updates";
  // An update on a wide desktop row is one line: its Read sits at the row's right end, before the time. While that Read
  // is held (Marking read · Undo) the row shows the usual chip line, so Undo stays one click.
  const readChip = chips && !touch && !dense && s.group === "updates" && !isHeld(heldKey(s)) ? s.chips!.chips.find(x => x.kind === "signoff") ?? null : null;
  // Desktop rows are one line beside badges and the PR chip: the ask and the "<Field> · excerpt" line are cut around the
  // match (about 44 characters, the match near the start), so the highlight is never past the "…". Phones and the
  // sidebar view wrap to two lines and keep more.
  const shownLine = hit?.lineRanges ? (() => { const e = excerpt(s.line, hit.lineRanges, touch ? 140 : dense ? 90 : 44); return marks(e.text, e.ranges, c); })() : marks(s.line, null, c);
  // What the agent is working on (shared/now.ts) leads, in the title's colour; its place ("2 of 4") and the state stay muted.
  const lead = s.lead ? <><Text style={{ color: muted ? c.foregroundMuted : c.foreground }}>{s.lead.text}</Text>{s.lead.position ? `\u00a0${s.lead.position}` : ""}{s.line ? " · " : ""}</> : null;
  const line: ReactNode = s.word && !leads(s.group) ? (s.line ? <>{s.word} · {lead}{shownLine}</> : s.word) : <>{lead}{shownLine}</>;
  const via = hit?.via ? (() => { const e = excerpt(hit.via.text, hit.via.ranges, touch ? 90 : dense ? 90 : 44); return <>{FIELD_LABEL[hit.via.field]} · {marks(e.text, e.ranges, c)}</>; })() : null;
  // Important (invariant 319): a quiet star after the title, so a row that leads Needs you says why. Part of the title's
  // text, so every layout (phone, dense, wide) draws it and the title's width math counts it.
  const star = s.important ? IMPORTANT_STAR : "";
  const titleText = s.title + star + (s.agent ? ` › ${s.agent}` : "");
  // After the title, muted at the meta size, so every row's title starts in the same column (invariant 319).
  const title = <>{marks(s.title, hit?.titleRanges, c)}{star ? <Text testID="follow-up-important" style={{ color: c.foregroundMuted, fontWeight: "400", fontSize: 11 }}>{star}</Text> : null}{s.agent ? <Text style={{ color: c.foregroundMuted, fontWeight: "400" }}>{" › "}{marks(s.agent, hit?.agentRanges, c)}</Text> : null}</>;
  // Phones: "Working" under every row of a "Working 9" group says nothing the header didn't; one line per row instead.
  const generic = touch && !s.word && !s.lead && s.line === "Working";
  // The reason line: AI priority's, else the workspace's first live Compass note (a live note is a reason).
  const why = s.priority?.reason ? { reason: s.priority.reason, source: s.priority.source } : s.compass ? { reason: s.compass, source: { kind: "compass" as const, label: tr("home.row.sources") } } : null;
  // Send now: outlined (filled is only for what waits on the developer), and only where the server would take it.
  const sendNow = s.sendNow && onSendNow && !dense ? <SendNowButton s={s} theme={theme} touch={touch} onSendNow={onSendNow} /> : null;
  // What sits beside a wide row's title, for the floors that give way in turn (the-time-outranks-every-floor).
  const parts: RowParts = { word: !via && leads(s.group) ? s.word : null, mark: via ? null : runningMark(s), rail: railChips(rail).length > 0, sendNow: !!sendNow, read: !!readChip, holds: railHolds(rail, scale) };
  // A Later row says when it comes back on screen; the label also keeps how long it has waited.
  const wake = s.group === "later" && s.wakeAt ? wakeLabel({ until: s.wakeAt, at: s.at ?? new Date().toISOString() }, Date.now()) : "";
  const waited = s.group === "later" && s.at ? age(s.at, Date.now()) : "";
  const label = [s.title + (s.agent ? ` › ${s.agent}` : ""), s.important && tr("home.row.important"), s.word, s.lead && [s.lead.text, s.lead.position].filter(Boolean).join(" "), s.line, runningMark(s), hit?.via && `${FIELD_LABEL[hit.via.field]}: ${hit.via.text}`,
    // Every chip, even one a narrow row hides (row-chips-never-cover-the-time).
    ...s.badges.map(b => b.text), s.pr && prChipSpoken(s.pr), wake && tr("home.row.laterUntil", { wake: wake }), waited && (waited === "now" ? tr("home.row.justNow") : tr("home.row.waiting", { waited: waited }))].filter(Boolean).join(". ");
  return <Pressable ref={trigger.ref} nativeID={rowDomId(s.key)} accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={label} accessibilityHint={quickActionsHint(touch, tr)}
    {...peek} onPress={linePress(peek?.onPress, () => onSelect(s.key))} onLongPress={trigger.onLongPress} delayLongPress={450}
    style={state => ({ ...focusRing((state as { focused?: boolean }).focused, c, true), flexDirection: "row", alignItems: dense || chips ? "flex-start" : "center", gap: touch ? 10 : dense ? 8 : 10, minHeight: touch ? 56 : dense ? 36 : 38, paddingLeft: touch ? 14 : dense ? 8 : 16, paddingRight: touch ? 16 : dense ? 8 : 16, paddingVertical: touch ? 12 : dense ? 6 : 0,
      ...(touch ? { borderBottomWidth: 1, borderBottomColor: withAlpha(c.border, 0.6) } : {}),
      borderLeftWidth: 2, borderLeftColor: "transparent",
      // A row from a host the app can't reach: as last seen, muted (one-list-covers-every-host).
      ...(detail?.offline ? { opacity: 0.55 } : {}),
      backgroundColor: selected ? selectedBg ?? c.surface2 : menuOpen || state.pressed && touch ? c.surface2 : (state as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
    {blocking && <BlockingBar color={withAlpha(color, 0.9)} inset={touch ? 8 : 6} />}
    <View style={{ width: touch ? 18 : 16, alignItems: "center", paddingTop: touch ? 2 : dense ? 1 : chips ? 7 : 0 }}>
      {s.tone === "running" && s.icon === "LoaderCircle" ? <Spinner color={color} size={13} label={tr("home.row.working")} /> : <Icon name={s.icon} size={touch ? 17 : 15} color={color} />}
    </View>
    {/* Phones: title 15/20 over two lines, then state · reason, then the PRs as plain text (no bordered chips). */}
    {touch ? <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: muted ? c.foregroundMuted : c.foreground, fontSize: 15, lineHeight: 20, fontWeight: muted ? "400" : "500" }}>{title}</Text>
        {showTime && <View style={{ paddingTop: 2 }}><RowTime s={s} c={c} size={12} /></View>}
      </View>
      {via ? <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 18 }}>{via}</Text>
        : (!!s.word || !!s.line || !!s.lead) && !generic && <Marked s={s} c={c} size={13} lineHeight={18} align="flex-end"><Text numberOfLines={2} style={{ flexShrink: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 13, lineHeight: 18 }}>
        {s.word && leads(s.group) ? <Text style={{ color, fontWeight: "600" }}>{s.word}</Text> : null}{s.word && leads(s.group) && s.line ? " · " : ""}{line}
      </Text></Marked>}
      {!!why && <PriorityLine reason={why.reason} source={why.source} c={c} size={12} lines={2} />}
      {!why && s.quotaHint && <QuotaHintLine hint={s.quotaHint} c={c} size={12} lines={3} />}
      {/* a-phone-row-says-what-the-desktop-row-says (invariant 342): the rail's own chips, badges and the PR, as text. A
          compact sidebar row (dense and touch) keeps the PR alone, like the sidebar's rows everywhere. */}
      {(() => { const meta = metaChips(rail, dense ? "dense" : "touch"); return (detail?.meta || meta.length > 0) && <MetaLine d={detail} chips={meta} c={c} touch dim={older} />; })()}
      {sendNow && <View style={{ flexDirection: "row", marginTop: 6 }}>{sendNow}</View>}
      {chips && <ChipLine s={s} theme={theme} layout="touch" onChip={onChip!} anchor={anchor} top={8} above={20 + (via || ((!!s.word || !!s.line || !!s.lead) && !generic) ? 20 : 0)} />}
    </View> : dense ? <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
      {/* Paseo's row: the title with the time on its line, Follow-up's line (one line, cut with "…"), then the detail line. */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: muted ? c.foregroundMuted : c.foreground, fontSize: 13, lineHeight: 18, fontWeight: muted ? "400" : "500" }}>{title}</Text>
        {showTime && <RowTime s={s} c={c} size={11} />}
      </View>
      {via ? <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{via}</Text>
        : (!!s.word || !!s.line || !!s.lead) && <Marked s={s} c={c} size={12} lineHeight={16} align="center"><Text ref={lineRef as never} numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>
        {s.word && leads(s.group) ? <Text style={{ color, fontWeight: "600" }}>{s.word}</Text> : null}{s.word && leads(s.group) && s.line ? " · " : ""}{line}
      </Text></Marked>}
      {/* Three lines at most, like Paseo's rows plus Follow-up's line: the reason line stays on Home and in the workspace view. */}
      {!detail && !!why && <PriorityLine reason={why.reason} source={why.source} c={c} size={11} lines={2} />}
      {!detail && !why && s.quotaHint && <QuotaHintLine hint={s.quotaHint} c={c} size={11} lines={2} />}
      {detail?.meta && <MetaLine d={detail} chips={metaChips(rail, "dense")} c={c} touch={false} dim={older} />}
      {chips && <ChipLine s={s} theme={theme} layout="dense" onChip={onChip!} anchor={anchor} top={4} above={18 + (via || s.word || s.line || s.lead ? 17 : 0)} hover={!touch} />}
    </View> : <View style={{ flex: 1, minWidth: 0, gap: 1, paddingVertical: why || detail?.meta || s.quotaHint ? 4 : 0, ...(chips ? { paddingTop: 6, paddingBottom: 5 } : {}) }}><View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      {/* The title keeps its width (up to 55 %) and the chips yield; beside Send now, which can't, it shrinks. It also
          gives way last, once the line is at its floor and the rail is down to "+N", so nothing runs onto the time. Its
          title never flex-shrinks (beside Send now it does): its max-width is the room the rest of the row leaves
          (titleMaxCss), since any shrink factor loses it a pixel and an ellipsis. The line (100000) gives way before the
          rail (10000), and the running mark keeps its whole width until the row lacks room (markFloorCss). */}
      <Text numberOfLines={1} style={{ flexShrink: sendNow ? 1 : 0, minWidth: Platform.OS === "web" ? titleFloorCss(titleText, parts, scale) as unknown as number : titleFloor(titleText, scale), maxWidth: Platform.OS === "web" ? titleMaxCss(titleText, titleRoom({ word: !via && leads(s.group) ? s.word : null, line: lineText(s, hit), mark: runningMark(s), rail: railChips(rail).length > 0, holds: railHolds(rail, scale), sendNow: !!sendNow, read: !!readChip }, scale), scale, parts) as unknown as number : "55%", color: muted ? c.foregroundMuted : c.foreground, fontSize: 13, fontWeight: muted ? "400" : "500" }}>{title}</Text>
      {/* A Needs-you row's word (Permission, Question…) is why it's there: it keeps its place, the chips yield first. */}
      {!via && s.word && leads(s.group) ? <Text numberOfLines={1} style={{ flexShrink: 0, maxWidth: Platform.OS === "web" ? wordMaxCss(s.word, titleText, parts, scale) as unknown as number : undefined, color, fontSize: 12 }}>{s.word}</Text> : null}
      {/* -10 takes back the row gap and the separator opens with a no-break space (a leading plain space is trimmed), so
          "Permission · Accept…" reads as one line, and the dot goes with the line when there's no room for it. */}
      {/* the-line-wins-the-width: the line starts at its own width up to LINE_KEEPS (never flex: 1's 0); chips past the
          first drop whole into "+N" before it is cut. The rail's first chip (the-rail-keeps-its-first-chip) takes width
          from the line, which shrinks first, down to LINE_FLOOR; below that the first chip drops into "+N" too. With
          room the line grows, never past its own text: the rest goes to the rail (flexGrow 1), so a chip never drops
          beside blank line; spare room goes to the line first (flexGrow 1000). */}
      {/* Squeezed below LINE_SHOWS, the line shows nothing rather than a lone "·" or "· …": its words sit after a
          zero-width spacer in a one-line-high wrapping box, so they wrap onto the hidden second line instead. */}
      <View testID="follow-up-row-line" style={{ flexGrow: 1000, flexShrink: 100000, flexBasis: lineBasis(lineText(s, hit), scale), maxWidth: lineWidth(lineText(s, hit), scale), minWidth: Platform.OS === "web" ? lineFloorCss(lineText(s, hit), rowReserve({ title: titleText, word: !via && leads(s.group) ? s.word : null, mark: via ? null : runningMark(s), rail: railChips(rail).length > 0, holds: railHolds(rail, scale), sendNow: !!sendNow, read: !!readChip }, scale), scale) as unknown as number : lineFloor(lineText(s, hit), scale), marginLeft: !via && s.word && leads(s.group) ? -10 : 0,
        flexDirection: "row", flexWrap: "wrap", alignContent: "flex-start", height: lineBox, overflow: "hidden" }}>
        <View style={{ width: 0, height: lineBox }} />
        <Text ref={lineRef as never} numberOfLines={1} style={{ flexGrow: 1, flexShrink: 1, flexBasis: LINE_SHOWS, minWidth: LINE_SHOWS, lineHeight: 16, color: c.foregroundMuted, fontSize: 12 }}>
          {via ?? <>{s.word && leads(s.group) && s.line ? "\u00a0· " : ""}{line}</>}
        </Text>
      </View>
      {!via && <RunningMark s={s} c={c} size={12} lineHeight={16} tight reserve={rowReserve({ title: titleText, word: leads(s.group) ? s.word : null, mark: null, rail: railChips(rail).length > 0, holds: railHolds(rail, scale), sendNow: !!sendNow, read: !!readChip }, scale)} />}
      <ChipRail s={rail} c={c} dim={older} words={[titleText, lineText(s, hit), !via && leads(s.group) ? s.word : "", via ? "" : runningMark(s) ?? ""].join("\u0000")} reserve={holdReserve(titleText, parts, scale)} />
      {sendNow}
      {readChip && <ReadPill c={c} label={tr("home.row.markRead", { titleText: titleText })} onPress={() => onChip!(s, readChip)} />}
    </View>{detail?.meta && <View style={{ paddingRight: 40 }}><MetaLine d={detail} chips={[]} c={c} touch={false} dim={older} /></View>}
      {!!why && <View style={{ paddingRight: 40 }}><PriorityLine reason={why.reason} source={why.source} c={c} /></View>}
      {!why && s.quotaHint && <View style={{ paddingRight: 40 }}><QuotaHintLine hint={s.quotaHint} c={c} lines={2} /></View>}
      {chips && !readChip && <ChipLine s={s} theme={theme} layout="wide" onChip={onChip!} anchor={anchor} top={4} above={16 + (detail?.meta ? 17 : 0)} hover={!touch} />}</View>}
    {!touch && !dense && showTime && <RowTime s={s} c={c} size={12} top={chips ? 7 : 0} />}
  </Pressable>;
}, (a, b) => a.sig === b.sig && a.selected === b.selected && a.theme === b.theme && a.dense === b.dense && a.touch === b.touch && a.onSelect === b.onSelect && a.onOpen === b.onOpen && a.onMenu === b.onMenu && a.menuOpen === b.menuOpen && sameHit(a.hit, b.hit) && a.onSendNow === b.onSendNow && a.selectedBg === b.selectedBg && a.detailSig === b.detailSig && a.onChip === b.onChip);

/**
 * running-and-needs-you-are-separate (invariant 240): a Needs-you row whose agents still run says so after its line,
 * "· ◌ 2 running", with the spinner Working rows draw. It never shrinks (the line gives way first), and it holds no
 * clock: the spinner turns natively, so the row draws again only when the count moves (its `sig`).
 */
/** A narrow row's line with its running mark after it; the line alone (no extra view) when nothing runs. */
function Marked({ s, c, size, lineHeight, align, children }: { s: Workstream; c: Colors; size: number; lineHeight: number; align: "center" | "flex-end"; children: ReactNode }) {
  if (!runningMark(s)) return <>{children}</>;
  return <View style={{ flexDirection: "row", alignItems: align, minWidth: 0 }}>{children}<RunningMark s={s} c={c} size={size} lineHeight={lineHeight} /></View>;
}
function RunningMark({ s, c, size, lineHeight, tight = false, reserve = 0 }: { s: Workstream; c: Colors; size: number; lineHeight: number; /** Wide rows: take back the row gap. */ tight?: boolean; /** Wide rows: what the rest of the row needs beside the mark (markFloorCss). */ reserve?: number }) {
  const tr = useText();
  const ratio = useTypeScale();
  const box = scaleSize(lineHeight, ratio);
  const text = runningMark(s);
  if (!text) return null;
  // Wide rows: the mark stays whole while the row has its `reserve`; in a list too narrow for the word, the mark and
  // "+N" (320 px) its words give way, down to its spinner ("· ◌"; the row's label still says "N running"), so nothing
  // runs onto the time (invariant 34). Off the web the mark never shrinks.
  // Its words show whole or not at all ("· ◌ 1." read as a typo): they wrap onto a hidden second line, never cut.
  const web = tight && Platform.OS === "web";
  return <View style={{ flexShrink: web ? 1 : 0, minWidth: web ? markFloorCss(text, scaleSize(size, ratio), reserve) as unknown as number : undefined, flexDirection: "row", alignItems: "center", gap: 4, height: box, marginLeft: tight ? -6 : 0,
    ...(web ? { flexWrap: "wrap" as const, alignContent: "flex-start" as const, overflow: "hidden" as const } : {}) }}>
    <Text style={{ flexShrink: 0, color: c.foregroundMuted, fontSize: size, lineHeight }}>{"\u00a0·"}</Text>
    <Spinner color={runningColor(c)} size={size - 1} label={tr("home.runningMark.working")} />
    <Text testID="follow-up-row-running-text" numberOfLines={1} style={{ flexShrink: web ? 0 : 1, minWidth: 0, color: c.foregroundMuted, fontSize: size, lineHeight, fontVariant: ["tabular-nums"] }}>{text}</Text>
  </View>;
}

/**
 * Paseo's detail line under a row: branch, project, the row's chips (`metaChips`: on phones the rail's badges and the
 * PR with its checks, in the rail's order; in the sidebar view the PR alone), labels (as Display › Show leaves them),
 * the same order and marks as a Paseo sidebar row's, so the two read alike.
 */
function MetaLine({ d: given, chips, c, touch, dim }: { d: RowDetail | undefined; chips: readonly RailChip[]; c: Colors; touch: boolean; dim: boolean }) {
  const size = touch ? 12 : 11, glyph = touch ? 12 : 11;
  const d = given ?? { branch: null, project: null, labels: [], host: null };
  const parts: ReactNode[] = [];
  if (d.host) parts.push(<View key="h" style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 1, minWidth: 0 }}><Icon name="Server" size={glyph} color={c.foregroundMuted} /><Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: size }}>{d.host}</Text></View>);
  if (d.branch) parts.push(<View key="b" style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 1, minWidth: 0 }}><Icon name="GitBranch" size={glyph} color={c.foregroundMuted} /><Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: size }}>{d.branch}</Text></View>);
  if (d.project) parts.push(<View key="p" style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 1, minWidth: 0 }}><Icon name="Folder" size={glyph} color={c.foregroundMuted} /><Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: size }}>{d.project}</Text></View>);
  for (const ch of chips) {
    if (ch.kind === "badge") { parts.push(<Text key={`c:${ch.badge.text}`} numberOfLines={1} style={{ flexShrink: 0, color: readable(badgeColor(ch.badge, c), c), fontSize: size, fontWeight: "500" }}>{ch.badge.text}</Text>); continue; }
    const checks = ch.pr.checks;
    parts.push(<View key="r" style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 0 }}>
      <Icon name={ch.pr.draft ? "GitPullRequestDraft" : "GitPullRequest"} size={glyph} color={toneColor(c, ch.pr.tone)} />
      <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: size, fontVariant: ["tabular-nums"] }}>{prLabelText(ch.pr.label)}</Text>
      {ch.pr.draft && <DraftWord c={c} size={size} />}
      {checks && <Text numberOfLines={1} style={{ color: checks.tone === "muted" ? c.foregroundMuted : badgeColor({ text: "", tone: checks.tone }, c), fontSize: size }}>{checks.text}</Text>}
    </View>);
  }
  // The workspace's labels: on its own row only (rowDetail leaves them off an item row), each saying what it is on hover.
  for (const l of d.labels) parts.push(<WorkspaceLabel key={`l:${l}`} name={l} c={c} size={size} />);
  return <View testID="follow-up-row-detail" style={{ flexDirection: "row", alignItems: "center", gap: 8, overflow: "hidden", marginTop: touch ? 2 : 1, ...(dim ? { opacity: 0.6 } : {}) }}>{parts}</View>;
}

/** Pinned, or a project under Grouping › Project: Paseo's quiet section header. A project folds; Pinned doesn't. */
function SectionHeader({ theme, title, count, open, project, projectRef, dense, touch, onPress }: { theme: Theme; title: string; count: number | null; open: boolean; project: string | null; projectRef?: ProjectRef | null; dense: boolean; touch: boolean; onPress?: () => void }) {
  const tr = useText();
  const c = theme.colors;
  const initials = project ? project.split(/[/\s_-]+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join("") : "";
  return <Pressable accessibilityRole={onPress ? "button" : "header"} disabled={!onPress} aria-expanded={onPress ? open : undefined} accessibilityState={onPress ? { expanded: open } : undefined}
    accessibilityLabel={`${title}${count !== null ? `, ${count}` : ""}${onPress ? `. ${open ? tr("home.sectionHeader.collapse") : tr("home.sectionHeader.expand")}` : ""}`} onPress={onPress}
    style={state => ({ flexDirection: "row", alignItems: "center", gap: 8, minHeight: touch ? 44 : 28, paddingHorizontal: touch ? 16 : dense ? 8 : 16, paddingTop: touch ? 8 : 6,
      backgroundColor: onPress && (state as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
    {/* project-rows-wear-paseo-s-icon (invariant 480): Paseo's own icon for the project on 0.21+, else the initials box. Workspaces with no project get a folder, as in Paseo's sidebar. */}
    {project ? <ProjectMark project={projectRef ?? null} name={project} size={touch ? 20 : 18} fallback={project === NO_PROJECT ? <Icon name="Folder" size={touch ? 18 : 16} color={c.foregroundMuted} /> : <View style={{ minWidth: touch ? 20 : 18, height: touch ? 20 : 18, paddingHorizontal: 3, borderRadius: 4, alignItems: "center", justifyContent: "center", backgroundColor: c.surface2, borderWidth: 1, borderColor: c.border }}>
      <Text style={{ color: c.foreground, fontSize: touch ? 10 : 9, fontWeight: "700" }}>{initials}</Text></View>} /> : null}
    {/* Home and the sidebar view speak in the group heads' small caps (a project keeps its name's case); phones in sentence case (one-group-head-case). */}
    <Text numberOfLines={1} style={!touch ? { flexShrink: 1, color: project ? c.foreground : c.foregroundMuted, fontSize: project ? 12 : 11, lineHeight: 14, fontWeight: "600", ...(project ? {} : { letterSpacing: 0.6, textTransform: "uppercase" as const }) }
      : { flexShrink: 1, color: project ? c.foreground : c.foregroundMuted, fontSize: touch ? 13 : 12, fontWeight: "500" }}>{title}</Text>
    {count !== null && <Text style={{ color: c.foregroundMuted, fontSize: touch ? 13 : 11, fontVariant: ["tabular-nums"] }}>{count}</Text>}
    {onPress && !open && <Icon name="ChevronRight" size={12} color={c.foregroundMuted} />}
  </Pressable>;
}

/** The machine-wide auto-send hold, once above Sending's rows: the same words on every width (shared/sending.ts). */
function HoldLine({ theme, text: line, dense, touch }: { theme: Theme; text: string; dense: boolean; touch: boolean }) {
  const tr = useText();
  const c = theme.colors;
  return <View accessibilityRole="text" style={{ flexDirection: "row", alignItems: "flex-start", gap: touch ? 10 : 8, marginHorizontal: touch ? 14 : dense ? 8 : 16, marginVertical: 4, paddingHorizontal: 10, paddingVertical: 8,
    borderRadius: 6, backgroundColor: withAlpha(c.statusWarning, 0.1) }}>
    <View style={{ paddingTop: 2 }}><Icon name="CirclePause" size={touch ? 15 : 13} color={c.statusWarning} /></View>
    <Text style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: touch ? 13 : 12, lineHeight: touch ? 18 : 17 }}>{line}</Text>
    {/* Why → : the hold's story (since when, what waits) on Follow-up activity's Right now. */}
    <ActivityLink theme={theme} touch={touch} title={tr("home.holdLine.why")} section="now" testID="follow-up-hold-why" />
  </View>;
}

/** Send now on a Sending row: the developer's Send, through the same path as the Tasks strip's. */
function SendNowButton({ s, theme, touch, onSendNow }: { s: Workstream; theme: Theme; touch: boolean; onSendNow: (s: Workstream) => Promise<void> }) {
  const tr = useText();
  const [busy, setBusy] = useState(false);
  const n = s.sendNow!.count;
  return <Button theme={theme} compact={touch} kind="secondary" title={tr("home.sendNowButton.sendNow")} accessibilityLabel={tr("home.sendNowButton.sendToNow", { repairs: s.sendNow!.what, workspaceTitle: s.title })} loading={busy} disabled={busy}
    onPress={() => { setBusy(true); void onSendNow(s).finally(() => setBusy(false)); }} />;
}
