import { useText } from "./i18n";
import { english, type Tr } from "../shared/i18n";
import { ownWindowWords } from "../shared/usage-stats";
import { FloatingSurface } from "./floating-surface";
import { useSubmenu } from "./submenu";
import { useKept } from "./kept";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import { useHoverWithin } from "./hover-within";
import { useComposerDictation } from "./dictation";
import { insertDictated } from "../shared/dictation";
import { Platform, View, type TextInput } from "react-native";
import { AttachImageButton, ImageField, useImageAttachments, type ImageAttachments } from "./image-attach";
import { OVERSEER_ASK_KEY } from "./unsent-images";
import { Pressable, Text } from "./text";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { HOME_GROUPS, type HomeCounts, type HomeGroupId, type HomeModel } from "../shared/home";
import type { HomeFilter } from "../shared/list-entries";
import { filterStop, layoutHint, homeSearchDocs, homeSearchResults, indexDocs, defaultActive, type OmniboxItem, type OmniboxProvider } from "../shared/search";
import { fullPlaceholder, type Placeholder } from "../shared/placeholder-fit";
import { DEFAULT_SORT, isMenuSort, MENU_SORTS, SORT_HINT, SORT_LABEL, type SortMode } from "../shared/sort";
import { elsewhereText, filterOn, filterParts, narrowParts, unfiltered } from "../shared/filters";
import { ACTIVE_LABEL, ACTIVE_WINDOWS, activeLine, detailsValue, DISPLAY_SECTIONS, GROUPING_LABEL, GROUPINGS, homeViewFiltered, SHOW_ITEMS, SHOW_LABEL, TITLE_LABEL, TITLE_SOURCES, type ActiveWindow, type HomeView } from "../shared/home-arrange";
import { rankFooter } from "../shared/ranker";
import { meters, meterText, type Meter } from "../shared/usage";
import { resourceMeter, type Resources } from "../shared/resources";
import type { HomeSources } from "./home-data";
import { useMinute } from "./home-data";
import { Spinner } from "./motion";
import { withAlpha, type Colors } from "./theme";
import { EdgeFade, focusRing, text, type Theme } from "./kit";
import { MenuItemContent, menuGlyph, menuItemRow } from "./menu-item";
import { useFilterStepField, useSearchFocusField } from "./search-focus";
import { filterAgainLine, filterChipTitle, homeSearchChipTitle } from "../shared/search-key";
import { useKeyBadge } from "./key-badge";
import { SEARCH_ACTION } from "./anywhere-actions";
import type { FilterStepOwner } from "../shared/search-focus";
import { useLinkedIndex } from "./linked";
import { Field } from "./field";
import { STABLE_GUTTER } from "./scroll-gutter";
import { hoverTitle } from "./hover-title";

/**
 * Home's chrome above the list (1.3.0-beta.2): the omnibox, the sort menu, the status strip and the provider
 * meters. It sits outside the scrolling list, so the status is visible without scrolling.
 */

// ---------- the omnibox ----------

export type Omnibox = {
  query: string;
  setQuery(q: string): void;
  setPhysical?: (q: string | null) => void;
  layoutHint?: string | null;
  /** null while the query is empty: the list shows its groups. They may trail `query` by a key (useDeferredValue). */
  results: OmniboxItem[] | null;
  active: number;
  /** What Enter takes: the active result for the query as typed, even when the list hasn't caught up with it yet. */
  enterItem(): OmniboxItem | null;
  move(delta: number): void;
  inputRef: React.RefObject<TextInput | null>;
  /** The search field's onLayout: a waiting search request tries again when the field comes on screen. */
  onSearchLayout: () => void;
  /**
   * Asks for the caret in the search (every-search-request-lands-in-the-visible-search), only when a Home search is on
   * screen: true when it asked. A Home kept mounted behind another screen asks nothing.
   */
  focusSearch(): boolean;
  /** The Overseer is on, so a query can also be an ask. */
  askOn: boolean;
  /** Images pasted or dropped on the search while the Overseer is on: they go with the ask (every-agent-field-takes-images). */
  images: ImageAttachments;
};

/**
 * The search state for one list. The index is rebuilt only when Home's sources change, never per keystroke.
 * The Overseer's "Ask the Overseer: <query>" row comes last while the Overseer is on; `extraProviders` go between.
 */
export function useOmnibox(model: HomeModel, sources: HomeSources, extraProviders: readonly OmniboxProvider[] = []): Omnibox {
  const [query, setQueryState] = useKept("home:search", "");
  const [physical, setPhysical] = useState<string | null>(null);
  // null: the default row. -1: none, so Enter does nothing.
  const [active, setActive] = useState<number | null>(null);
  const inputRef = useRef<TextInput | null>(null);
  const live = useSyncExternalStore(sources.live.subscribe, sources.live.version, sources.live.version);
  const paseo = useSyncExternalStore(sources.paseo.subscribe, sources.paseo.version, sources.paseo.version);
  const extras = useSyncExternalStore(sources.extras.subscribe, sources.extras.version, sources.extras.version);
  // typing-never-redraws-unchanged-rows (invariant 148): the field takes each key at once; the results follow the
  // typed query at low priority, so a key never waits on the list, and a newer key drops a list render still running.
  const shown = useDeferredValue(query);
  const searching = shown.trim().length > 0;
  const overseer = useSyncExternalStore(sources.extras.subscribe, sources.extras.overseer, sources.extras.overseer);
  const askOn = !!overseer?.enabled;
  // An ask Paseo hasn't taken yet keeps its images under OVERSEER_ASK_KEY (client/unsent-images.ts).
  const images = useImageAttachments({ target: askOn ? { kind: "overseer" } : null, keep: OVERSEER_ASK_KEY });
  // Linked keys and titles: fetched only while there's a query (client/linked.tsx explains why).
  const linked = useLinkedIndex(searching);
  // PRs of rows Paseo's state drew alone: read once, only when the developer searches (paseo-lists-come-from-the-host).
  useEffect(() => { if (searching) (sources.paseo as { whole?: () => void }).whole?.(); }, [searching, sources.paseo]);
  // Built lazily: nothing is indexed until the developer types.
  const buildIndex = () => indexDocs(homeSearchDocs({ model, paseo: sources.paseo.all(), tracked: sources.live.all(), archived: sources.live.archived(), agents: sources.extras.agents(), linked }));
  const index = useMemo(() => searching ? buildIndex() : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [searching, model, live, paseo, extras, linked]);
  // The one result list (homeSearchResults): the sidebar view's filter lists the same rows in the same order.
  const resultsOf = (i: ReturnType<typeof indexDocs>, q: string) => homeSearchResults(i, q, { now: Date.now(), physical, askOn, extra: extraProviders });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const results = useMemo(() => searching && index ? resultsOf(index, shown) : null, [index, shown, searching, extraProviders, askOn, physical]);
  const setQuery = useCallback((q: string) => { setQueryState(q); setActive(null); }, []);
  const fallback = defaultActive(results);
  const current = active ?? fallback;
  const move = useCallback((delta: number) => setActive(a => Math.max(0, Math.min((results?.length ?? 1) - 1, (a ?? fallback) + delta))), [results, fallback]);
  // every-search-request-lands-in-the-visible-search: this field takes a search request (the key, ⌘K, `/`) while it is
  // the one on screen, on mount, on layout, or when focus moves without the developer (client/search-focus.ts); what
  // the developer typed before it landed becomes the query.
  const onSearchLayout = useSearchFocusField(sources.extras.searchFocus, inputRef, setQuery);
  const focusSearch = useCallback(() => { const f = sources.extras.searchFocus; if (!f.shown()) return false; f.request(); return true; }, [sources.extras.searchFocus]);
  const hint = layoutHint((results ?? []).flatMap(r => r.hit ? [r.hit] : []));
  const shownActive = Math.min(current, Math.max(0, (results?.length ?? 1) - 1));
  // Enter right after a key: the list may still show the query before it, so Enter reads the typed query's own results
  // (Ask the Overseer sends what was typed, never the query a key earlier).
  const enterItem = (): OmniboxItem | null => {
    if (shown === query) return results?.[shownActive] ?? null;
    if (!query.trim()) return null;
    const fresh = resultsOf(index ?? buildIndex(), query);
    return fresh[defaultActive(fresh)] ?? null;
  };
  return { query, setQuery, setPhysical, layoutHint: hint, results, active: shownActive, enterItem, move, inputRef, onSearchLayout, focusSearch, askOn, images };
}

type DomKey = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; target: unknown; preventDefault(): void };
/** `/` focuses the search while this surface is on screen (web and desktop; native has no global keys). */
export function useSlashToFocus(omnibox: Omnibox, enabled = true) {
  useEffect(() => {
    const doc = (globalThis as { document?: { addEventListener: (t: string, f: (e: DomKey) => void) => void; removeEventListener: (t: string, f: (e: DomKey) => void) => void } }).document;
    if (!enabled || !doc || Platform.OS !== "web") return;
    const onKey = (e: DomKey) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as { tagName?: string; isContentEditable?: boolean } | null;
      if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName ?? ""))) return;
      // The one owner of search focus: only the Home search on screen takes it, so a Home kept mounted behind
      // another screen neither swallows the key nor focuses a hidden field.
      if (omnibox.focusSearch()) e.preventDefault();
    };
    doc.addEventListener("keydown", onKey);
    return () => doc.removeEventListener("keydown", onKey);
  }, [omnibox.focusSearch, enabled]);
}

/**
 * The one query field: Home's omnibox (SearchField) and the sidebar view's filter (FilterField) are this with
 * different words. `dense` is the phone layout: a 44px field with a rounder shape and body-size text.
 */
export function QueryField({ theme, value, onChange, placeholder, icon, dense, inputRef, slashHint, slashTitle, onSubmit, onArrow, listKeys = false, count, autoFocus = false, onEscape, onLayoutQuery, trailing, onLayout, onFocusChange, box }: {
  /** A phone field drawn shorter than 44 (the sidebar's filter): the 44 target stays, its band above and below focuses the field. */
  box?: number;
  /** Hears the field taking and losing the caret (the sidebar filter's "again" line). */
  onFocusChange?: (focused: boolean) => void;
  /** The field's own layout (Home's search: a waiting search request tries again). */
  onLayout?: () => void;
  /** A control at the field's end, before its ✕ (Home's search asking the Overseer: Add image). */
  trailing?: ReactNode;
  /** Its arrows step into the list below (client/list-keys.ts): the sidebar filter, and Home's search while empty. */
  listKeys?: boolean;
  onLayoutQuery?: (q: string | null, value: string) => void;
  /** "2 of 12" at the field's end (a panel section's search), in place of the field's own ✕: the section has its own. */
  count?: string;
  autoFocus?: boolean;
  /** Esc's own action (a section search closes); without it Esc clears, then leaves the field. */
  onEscape?: () => void;
  theme: Theme; value: string; onChange: (q: string) => void; icon: string; dense: boolean;
  /** Its wordings, preferred first: the field shows the longest that fits its one line (invariant 153). */
  placeholder: Placeholder;
  /** The key chip at the field's end (web, desktop width): "/" or the search-from-anywhere key; false for none. */
  /** The chip's hover title (web): what each key does. */
  slashTitle?: string;
  inputRef: { current: TextInput | null }; /** The key chip: a label, or Paseo 0.20's own badge (keys-are-paseo-actions-on-0-20). */ slashHint: string | false | ReactElement; onSubmit?: () => void; onArrow?: (delta: number) => void;
}) {
  const tr = useText();
  const c = theme.colors;
  const [focused, setFocused] = useState(false);
  const short = dense && box !== undefined && box < 44;
  const field = <View style={{ ...(short ? {} : { flex: 1 }), minWidth: 0, flexDirection: "row", alignItems: "center", gap: dense ? 8 : 6, height: short ? box : dense ? 44 : 32,
    // Its height holds in a column too (Home's ask sits in ImageField's column, where `flex: 1` is a 0 basis): it drew
    // as tall as its controls, and with none (a phone's idle ask) it fell to its text, 19 px.
    minHeight: short ? box : dense ? 44 : 32, paddingHorizontal: dense ? 12 : 8, borderRadius: dense ? 12 : 6,
    borderWidth: 1, borderColor: focused ? withAlpha(c.foreground, 0.35) : c.border, backgroundColor: c.surface1 }}>
    <Icon name={icon as never} size={dense ? 16 : 13} color={c.foregroundMuted} />
    <Field ref={inputRef} onLayout={onLayout} value={value} onLayoutQuery={onLayoutQuery} onChangeText={onChange} placeholder={placeholder} placeholderTextColor={c.foregroundMuted}
      accessibilityLabel={fullPlaceholder(placeholder)} autoFocus={autoFocus} autoCorrect={false} autoCapitalize="none" spellCheck={false} returnKeyType="go"
      {...(listKeys || onLayout ? { dataSet: { ...(listKeys ? { listKeys: "1" } : {}), ...(onLayout ? { followUpSearch: "1" } : {}) } } as object : {})}
      onFocus={() => { setFocused(true); onFocusChange?.(true); }} onBlur={() => { setFocused(false); onFocusChange?.(false); }}
      onSubmitEditing={onSubmit}
      // A single-line field blurs on submit by default, which dropped focus on the page after a search pick while the
      // results stayed up, so the second Enter reached nothing (the-selected-workspace-opens-with-enter).
      blurOnSubmit={false}
      onKeyPress={e => {
        const key = (e.nativeEvent as { key?: string }).key;
        if (key === "ArrowDown" && onArrow) { e.preventDefault?.(); onArrow(1); }
        else if (key === "ArrowUp" && onArrow) { e.preventDefault?.(); onArrow(-1); }
        else if (key === "Escape") { if (onEscape) onEscape(); else if (value) onChange(""); else inputRef.current?.blur(); }
      }}
      style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: dense ? 15 : 13, paddingVertical: 0, ...(Platform.OS === "web" ? { outlineStyle: "none" } as object : {}) }} />
    {trailing}
    {count !== undefined ? !!count && <Text accessibilityLiveRegion="polite" style={{ color: c.foregroundMuted, fontSize: dense ? 13 : 12, fontVariant: ["tabular-nums"] }}>{count}</Text>
      : !!value && <Pressable {...hoverTitle(tr("home.iconLabel.clearField", { what: fullPlaceholder(placeholder).toLowerCase() }))} accessibilityRole="button" accessibilityLabel={tr("home.iconLabel.clearField", { what: fullPlaceholder(placeholder).toLowerCase() })} hitSlop={dense ? 14 : 8} onPress={() => { onChange(""); inputRef.current?.focus(); }}>
      <Icon name="X" size={dense ? 16 : 13} color={c.foregroundMuted} />
    </Pressable>}
    {/* field-controls-hold-still (invariant 902): focus hides the chip but keeps its room, so the mic and Add image
        before it never move; a blur at the start of a press on them (pointerdown) used to slide them out from under it. */}
    {slashHint && typeof slashHint !== "string" && !value && !dense && Platform.OS === "web" && <View accessibilityElementsHidden importantForAccessibility="no" style={focused ? { opacity: 0 } : undefined}
      ref={hoverTitle(slashTitle).ref as never}>{slashHint}</View>}
    {typeof slashHint === "string" && !value && !dense && Platform.OS === "web" && <Text accessibilityElementsHidden importantForAccessibility="no"
      // Its hover label (hoverTitle, invariant 1009: drawn by Follow-up, never a native title).
      ref={hoverTitle(slashTitle).ref as never} style={{ color: c.foregroundMuted, fontSize: 11, paddingHorizontal: 4, borderRadius: 3, borderWidth: 1, borderColor: c.border, fontVariant: ["tabular-nums"], opacity: focused ? 0 : 1 }}>{slashHint}</Text>}
  </View>;
  if (!short) return field;
  return <Pressable testID="follow-up-field-target" accessible={false} onPress={() => inputRef.current?.focus()} style={{ flex: 1, minWidth: 0, paddingVertical: (44 - box!) / 2 }}>{field}</Pressable>;
}

/** Home's search wordings, longest first: a phone's half-width field shows the longest that fits (invariant 153). */
export const searchPlaceholder = (askOn: boolean, dense: boolean, tr: Tr = english): readonly string[] => askOn
  ? [dense ? tr("home.searchPlaceholder.searchOrAskTheAssistant") : tr("home.searchPlaceholder.searchOrAskTheAssistant2"), tr("home.searchPlaceholder.searchOrAsk"), tr("home.searchPlaceholder.search")]
  : [tr("home.searchPlaceholder.searchWorkspacesBranchesPRs"), tr("home.searchPlaceholder.searchWorkspaces"), tr("home.searchPlaceholder.search")];

/**
 * Home's search. Its chip names the search-from-anywhere key when one is set (it works here too), else "/"; plain "/"
 * focuses it on Home either way (useSlashToFocus).
 */
/** `onEnter`: the active result, or null when the query is empty (Home then opens its selection). */
export function SearchField({ theme, omnibox, dense, onEnter, anywhereKey, sidebarView = false, onWide }: { theme: Theme; omnibox: Omnibox; dense: boolean; onEnter: (item: OmniboxItem | null) => void; anywhereKey?: string | null;
  /** Follow-up's sidebar view is showing, so the key's first press goes to its filter (the chip's title says both). */
  sidebarView?: boolean;
  /** Phones: the ask is in use and takes the whole row (Home hides the row's icon buttons meanwhile). */
  onWide?: (wide: boolean) => void }) {
  const tr = useText();
  const { query, setQuery, move, inputRef, askOn } = omnibox;
  const placeholder = searchPlaceholder(askOn, dense, tr);
  // Paseo 0.20: Paseo's badge for the key, which follows a change in Settings → Shortcuts.
  const badge = useKeyBadge(SEARCH_ACTION);
  const chip = badge ?? (anywhereKey || "/");
  const chipTitle = badge ? homeSearchChipTitle(anyKey(tr), sidebarView) : anywhereKey ? homeSearchChipTitle(anywhereKey, sidebarView) : tr("home.searchField.focusesTheSearch");
  // The bar stays one line: a paste or drop lands here, and Home draws the thumbnails on their own line under it.
  // Asking the Assistant takes the mic (invariant 482): the words go at the end of the ask; the bar floats under the bar.
  const queryNow = useRef(query); queryNow.current = query;
  const mic = useComposerDictation({ theme, compact: dense, onText: said => setQuery(insertDictated(queryNow.current, said, null, 2000).words) });
  // A phone's row is the field beside five icon buttons, which leave it room for its words and the search icon only:
  // the mic and Add image there took the words' last 44 px and the field drew no input at all (2026-12-15, Home at
  // 390). So on a phone the ask is the field alone until it's in use (focus anywhere in it, words, images, or its
  // recording), and then it takes the whole row with its mic and Add image (`ask-keeps-room-for-its-words`).
  const [inputFocused, setInputFocused] = useState(false);
  const within = useHoverWithin(dense);
  const wide = dense && askOn && (inputFocused || within.focused || !!query || !!omnibox.images.images.length || !!mic.bar);
  const latestWide = useRef(onWide); latestWide.current = onWide;
  useEffect(() => { latestWide.current?.(wide); }, [wide]);
  useEffect(() => () => latestWide.current?.(false), []);
  const tools = !dense || wide;
  if (askOn) return <View style={{ flex: 1, minWidth: 0 }} {...within.props}><ImageField model={omnibox.images} theme={theme} compact={dense} row={false} attach="inline" style={{ flex: 1, minWidth: 0 }}><QueryField theme={theme} onLayoutQuery={omnibox.setPhysical} value={query} onChange={setQuery} placeholder={placeholder} icon="Search" dense={dense} inputRef={inputRef} onLayout={omnibox.onSearchLayout} slashHint={chip}
    trailing={tools ? <>{mic.button}<AttachImageButton model={omnibox.images} theme={theme} compact={dense} label={tr("home.searchField.addImageForTheAssistant")} /></> : null} onFocusChange={setInputFocused}
    slashTitle={chipTitle}
    onSubmit={() => { const item = omnibox.enterItem(); if (item || !query.trim()) onEnter(item ?? null); }} onArrow={move} listKeys={!query.trim()} /></ImageField>
    {/* The bar: on a phone in the page's flow, so it pushes what's below down instead of drawing over it; on a desktop
        it floats under the row on an opaque card (its tint is see-through), over the strip and meters. */}
    {mic.bar && (dense ? <View style={{ marginTop: 6 }}>{mic.bar}</View>
      : <View style={{ position: "absolute", top: "100%", left: 0, right: 0, marginTop: 6, zIndex: 50, borderRadius: 8, backgroundColor: theme.colors.surface0 }}>{mic.bar}</View>)}</View>;
  return <QueryField theme={theme} onLayoutQuery={omnibox.setPhysical} value={query} onChange={setQuery} placeholder={placeholder} icon="Search" dense={dense} inputRef={inputRef} onLayout={omnibox.onSearchLayout} slashHint={chip}
    slashTitle={chipTitle}
    onSubmit={() => { const item = omnibox.enterItem(); if (item || !query.trim()) onEnter(item ?? null); }} onArrow={move} listKeys={!query.trim()} />;
}

/**
 * The sidebar view's filter (sidebar-filter-uses-home-search): while it holds a query, the list shows Home's search
 * results for it (`homeSearchResults` over the same documents, archived included): one flat list, best match first,
 * no group headers, Display's Project and Labels filters not applied, as on Home. There is no Ask row (the sidebar
 * has no omnibox ask). The arrows step through the results and Enter opens the active one (no pane to show it in
 * first); with the query empty the arrows walk the grouped list.
 */
export type ListFilter = {
  setPhysical?: (q: string | null) => void; layoutHint?: string | null; query: string; setQuery: (q: string) => void;
  results: OmniboxItem[] | null; active: number; overseerActive: boolean; move: (delta: number) => void; enterKey: () => string | null; inputRef: { current: TextInput | null };
};
/** `enterKey`'s answer when the Overseer row, drawn first, is the active one. */
export const OVERSEER_FIRST = "overseer:first";
/**
 * `aboutOverseer(query)`: the sidebar's Overseer row is kept for this query (overseerMatches). It is drawn first, so it is
 * the first stop of the arrows and, while active, what Enter opens (one-keyboard-walk-for-every-list).
 */
export function useListFilter(model: HomeModel, sources: HomeSources, aboutOverseer: (query: string) => boolean = () => false): ListFilter {
  const [physical, setPhysical] = useState<string | null>(null);
  // Kept across remounts (main's useKept); the active stop starts over with each query.
  const [query, setQueryState] = useKept("sidebar:filter", "");
  // The active stop: 0 the first stop (the Overseer row when it's drawn, else the first result).
  const [stop, setStop] = useState(0);
  const inputRef = useRef<TextInput | null>(null);
  const live = useSyncExternalStore(sources.live.subscribe, sources.live.version, sources.live.version);
  const paseo = useSyncExternalStore(sources.paseo.subscribe, sources.paseo.version, sources.paseo.version);
  const extras = useSyncExternalStore(sources.extras.subscribe, sources.extras.version, sources.extras.version);
  const searching = query.trim().length > 0;
  const linked = useLinkedIndex(searching);
  useEffect(() => { if (searching) (sources.paseo as { whole?: () => void }).whole?.(); }, [searching, sources.paseo]);
  // The same documents Home's search indexes; built only while there's a query.
  const index = useMemo(() => searching ? indexDocs(homeSearchDocs({ model, paseo: sources.paseo.all(), tracked: sources.live.all(), archived: sources.live.archived(), agents: sources.extras.agents(), linked })) : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [searching, model, live, paseo, extras, linked]);
  const results = useMemo(() => index ? homeSearchResults(index, query, { now: Date.now(), physical }) : null, [index, query, physical]);
  const { stops, active, overseerActive } = filterStop(searching && aboutOverseer(query), results?.length ?? 0, stop);
  const setQuery = useCallback((q: string) => { setQueryState(q); setStop(0); }, []);
  const move = useCallback((delta: number) => setStop(a => Math.max(0, Math.min(stops - 1, a + delta))), [stops]);
  const enterKey = () => overseerActive ? OVERSEER_FIRST : results?.[active]?.key ?? null;
  return { query, setQuery, setPhysical, layoutHint: layoutHint((results ?? []).flatMap(r => r.hit ? [r.hit] : [])), results, active, overseerActive, move, enterKey, inputRef };
}
/**
 * "Filter workspaces": a filter icon, so it never reads as Paseo's own Search (the Command Center, ⌘K). It is the
 * search key's first stop (the-search-key-tries-the-sidebar-filter-first), so its chip names that key (never ⌘K), and
 * while it holds the caret `FilterAgainLine`, under the control row, says what the key does next. A phone has no key:
 * no chip, no line.
 */
export function FilterField({ theme, filter, dense, onEnter, step, searchKey, onFocusChange }: { theme: Theme; filter: ListFilter; dense: boolean; onEnter: (key: string) => void;
  /** The search key's first stop, and the key's label (null: None). */
  step?: FilterStepOwner; searchKey?: string | null; onFocusChange?: (focused: boolean) => void }) {
  const tr = useText();
  const query = filter.query;
  useFilterStepField(step, filter.inputRef, () => query);
  const badge = useKeyBadge(SEARCH_ACTION);
  const key = filterKey(dense, step, badge ? anyKey(tr) : searchKey);
  return <QueryField theme={theme} onLayoutQuery={filter.setPhysical} value={filter.query} onChange={filter.setQuery} placeholder={[tr("home.filterField.filterWorkspaces"), tr("home.filterField.filter")]} icon="ListFilter" dense={dense} box={dense ? FILTER_BOX : undefined} inputRef={filter.inputRef}
    slashHint={key ? badge ?? key : false} slashTitle={key ? filterChipTitle(key) : undefined} onFocusChange={onFocusChange}
    onSubmit={() => { const key = filter.enterKey(); if (key) onEnter(key); }} onArrow={filter.move} listKeys={!filter.query.trim()} />;
}
/** The sidebar filter's drawn height on a phone, in its 44 target (2.7.0: "a tall field"). */
export const FILTER_BOX = 40;
/** The key the filter names: web at desktop width only, with a key set. */
export const filterKey = (dense: boolean, step: FilterStepOwner | undefined, searchKey: string | null | undefined): string | null => !dense && Platform.OS === "web" && step ? searchKey ?? null : null;
/** Under the sidebar's control row while the filter holds the caret: what the search key does next. */
export function FilterAgainLine({ theme, keyLabel, shown }: { theme: Theme; keyLabel: string | null; shown: boolean }) {
  const badge = useKeyBadge(SEARCH_ACTION);
  // Paseo 0.20: Paseo's badge, then the words; with no key there (its badge draws nothing) there's no line.
  const [badgeWidth, setBadgeWidth] = useState(0);
  if (badge && shown) return <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingTop: 4, paddingHorizontal: 2, opacity: badgeWidth ? 1 : 0 }}>
    <View onLayout={e => setBadgeWidth(e.nativeEvent.layout.width)}>{badge}</View>
    {!!badgeWidth && <Text numberOfLines={1} style={{ ...text(theme.colors, false).meta, flexShrink: 1 }}>{filterAgainLine("").trim()}</Text>}
  </View>;
  if (!keyLabel || !shown) return null;
  return <Text numberOfLines={1} style={{ ...text(theme.colors, false).meta, paddingTop: 4, paddingHorizontal: 2 }}>{filterAgainLine(keyLabel)}</Text>;
}

/** Names the key where Paseo 0.20 draws the key itself as a badge (hover titles). */
const anyKey = (tr: Tr = english) => tr("home.anyKey.theSearchKey");

// ---------- display (sort, grouping, filters) ----------

export type RankState = { enabled: boolean; running: boolean; healthLine: string; error: string | null; costUsd?: number | null; last?: { ok: boolean; skipped: string | null; provider: string | null } | null } | null;


type Rerank = () => Promise<{ ok: boolean; skipped: string | null; error: string | null; top?: { title: string }[] }>;
type DisplayPage = "grouping" | "sort" | "title" | "show" | "project" | "host" | "labels" | "active";

/**
 * Home's and the sidebar view's Display menu: Paseo's sidebar options button and menu shape (one row per decision with
 * its current value, its options in a submenu beside it, a page down on touch), over the one setting both lists share
 * (`home_sort` + `home_view`, shared/home-arrange.ts). Its rows sit in three plain sections (`DISPLAY_SECTIONS`, invariant 414): which workspaces
 * the list holds (Project, Host with two hosts or more, Labels once there are any, Active, Background), how they are
 * arranged (Group by, Sort by), and what each row says (Title, Details). Sort keeps Follow-up's orders with Re-rank now
 * and the ranking's age. A filter on shows as a dot.
 */
export function DisplayMenu({ theme, mode, onSort, view, onView, projects, labels, hosts = [], rankedAt, touch, rank = null, onRerank, active = "any", onActive }: {
  /** This surface's own Active filter (invariant 294), beside its own Sort. */ active?: ActiveWindow; onActive?: (w: ActiveWindow) => void;
  theme: Theme; mode: SortMode; onSort: (m: SortMode) => void;
  view: HomeView; onView: (patch: Partial<HomeView>) => void; projects: readonly string[]; labels: readonly string[];
  /** Host labels the list holds (`ArrangedHome.hosts`): empty with one host, so there is no Host row. */ hosts?: readonly string[]; rankedAt: string | null; touch: boolean; rank?: RankState; onRerank?: Rerank }) {
  const tr = useText();
  const c = theme.colors;
  const [open, setOpen] = useState(false);
  const width = touch ? 280 : 232;
  const sub = useSubmenu({ on: open && !touch, width });
  const now = useMinute();
  const toast = useToast();
  const running = !!rank?.running;
  const close = () => { setOpen(false); sub.close(); };
  const rerank = async () => {
    if (!onRerank || running) return;
    close();
    try {
      const r = await onRerank();
      if (!r.ok) toast.error(r.error ?? tr("home.displayMenu.couldnTReRank"));
      else if (r.skipped === "busy") toast.show(tr("home.displayMenu.stillRankingHomeUpdatesWhenItSDone"));
      else toast.show(r.skipped === "same" ? tr("home.displayMenu.nothingNewInLinearSlackGitHubOrThe") : r.top?.[0] ? tr("home.displayMenu.reRankedFirst", { title: r.top[0].title }) : tr("home.displayMenu.reRanked"), { variant: "success" });
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
  };
  // "Ranked 12m ago": only when the ranking last ran (and a failed run's reason); never its cost.
  const note = rankFooter({ rankedAt, now, rank });
  const filtered = homeViewFiltered(view) || active !== "any";
  const sort = isMenuSort(mode) ? mode : DEFAULT_SORT;
  const displayLabel = tr("home.iconLabel.display", { grouping: GROUPING_LABEL[view.grouping], sort: SORT_LABEL[sort] }) + (filtered ? tr("home.iconLabel.displayFiltered") : "") + (running ? tr("home.iconLabel.displayRanking") : "");
  const item = (key: string, label: string, onPress: () => void, opts: { glyph?: string | ReactNode | null; hint?: string | null; value?: string | null; next?: DisplayPage; selected?: boolean; disabled?: boolean; muted?: boolean } = {}) =>
    <Pressable key={key} accessibilityRole="menuitem" accessibilityState={{ selected: opts.selected, disabled: opts.disabled }} disabled={opts.disabled} onPress={onPress} {...opts.next && sub.item(opts.next)}
      style={state => ({ ...menuItemRow(touch), minHeight: touch ? 48 : 34, paddingHorizontal: touch ? 12 : 10, ...(Platform.OS === "web" ? { outlineStyle: "none" } as object : {}), ...focusRing(sub.keys && (state as { focused?: boolean }).focused, c, true), backgroundColor: opts.next && sub.beside === opts.next || (state as { hovered?: boolean }).hovered ? c.surface2 : "transparent" })}>
      <MenuItemContent theme={theme} touch={touch} glyph={opts.glyph ?? null} label={label} hint={opts.hint} muted={opts.muted} quietGlyph={!!opts.next || key === "background"}
        trailing={opts.value !== undefined || opts.next ? <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0, maxWidth: "55%" }}>
          {!!opts.value && <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: touch ? 14 : 12 }}>{opts.value}</Text>}
          {opts.next && <Icon name="ChevronRight" size={touch ? 16 : 13} color={c.foregroundMuted} />}
        </View> : undefined} />
    </Pressable>;
  const sep = (key: string) => <View key={key} style={{ height: 1, backgroundColor: c.border, marginVertical: 4 }} />;
  const back = (title: string) => !sub.beside && <Pressable key="back" accessibilityRole="menuitem" accessibilityLabel={tr("home.displayMenu.backFrom", { title: title })} onPress={() => sub.close()}
    style={state => ({ ...menuItemRow(touch), minHeight: touch ? 44 : 30, paddingHorizontal: touch ? 12 : 10, backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface2 : "transparent" })}>
    <MenuItemContent theme={theme} touch={touch} glyph="ChevronLeft" quietGlyph label={title} muted />
  </Pressable>;
  const choose = <T extends string>(key: string, current: readonly T[] | T, value: T, label: string, set: () => void, hint?: string) =>
    item(key, label, set, { glyph: (Array.isArray(current) ? current.includes(value) : current === value) ? "Check" : null, hint, selected: Array.isArray(current) ? current.includes(value) : current === value });
  const toggleIn = (list: readonly string[], v: string) => list.includes(v) ? list.filter(x => x !== v) : [...list, v];
  const showLabels = labels.length > 0 || view.labels.length > 0;
  const hostChoices = [...new Set([...hosts, ...view.hosts])];
  const showHosts = hosts.length > 1 || view.hosts.length > 0;
  const shown = SHOW_ITEMS.filter(k => view.show[k]);
  const filterPage = (title: string, all: string, field: "projects" | "hosts" | "labels", choices: readonly string[]) => <>{back(title)}
    {item("all", all, () => { onView({ [field]: [] } as Partial<HomeView>); close(); }, { glyph: view[field].length ? null : "Check", selected: !view[field].length })}{sep("f1")}
    <ScrollView style={[STABLE_GUTTER, { maxHeight: touch ? 420 : 320 }]}>
      {choices.map(v => choose(`${field}:${v}`, view[field], v, v, () => onView({ [field]: toggleIn(view[field], v) } as Partial<HomeView>)))}
    </ScrollView></>;
  const head = (key: string, title: string, first = false) => <Text key={key} accessibilityRole="header" style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "500", paddingHorizontal: touch ? 12 : 10, paddingTop: first ? 4 : 10, paddingBottom: 2 }}>{title}</Text>;
  const title: Record<DisplayPage, string> = { grouping: tr("home.displayMenu.groupBy"), sort: tr("home.displayMenu.sortBy"), title: tr("home.displayMenu.title"), show: tr("home.displayMenu.details"),
    project: tr("home.displayMenu.project"), host: tr("home.displayMenu.host"), labels: tr("home.displayMenu.labels"), active: tr("home.displayMenu.active") };
  const pageOf = (page: DisplayPage | null): ReactNode => { switch (page) {
    case "grouping": return <>{back(title.grouping)}{GROUPINGS.map(g => choose(g, view.grouping, g, GROUPING_LABEL[g], () => { onView({ grouping: g }); close(); }))}</>;
    case "sort": return <>{back(title.sort)}{MENU_SORTS.map(m => choose(m, sort, m, SORT_LABEL[m], () => { onSort(m); close(); }, SORT_HINT[m]))}
      {(rank?.enabled && onRerank || note) && sep("s1")}
      {rank?.enabled && onRerank && item("rerank", running ? tr("home.displayMenu.ranking") : tr("home.displayMenu.reRankNow"), () => void rerank(), { glyph: running ? <Spinner color={c.foregroundMuted} size={menuGlyph(touch).size - 2} label={tr("home.displayMenu.ranking2")} /> : "RefreshCw", disabled: running, muted: running })}
      {note && <Text style={{ color: c.foregroundMuted, fontSize: 11, paddingHorizontal: touch ? 12 : 10, paddingTop: 4, paddingBottom: 6 }}>{note}</Text>}</>;
    case "title": return <>{back(title.title)}{TITLE_SOURCES.map(t => choose(t, view.title, t, TITLE_LABEL[t], () => { onView({ title: t }); close(); }))}</>;
    // Show's items toggle in place: the menu stays open so several can change at once.
    case "show": return <>{back(title.show)}{SHOW_ITEMS.map(k => item(k, SHOW_LABEL[k], () => onView({ show: { ...view.show, [k]: !view.show[k] } }), { glyph: view.show[k] ? "Check" : null, selected: view.show[k] }))}</>;
    // Project, Host and Labels (shared/filters.ts): All first, then each choice; picks toggle in place and combine, so
    // the menu stays open for a second pick.
    case "project": return filterPage(title.project, tr("home.displayMenu.allProjects"), "projects", [...new Set([...projects, ...view.projects])]);
    case "host": return filterPage(title.host, tr("home.displayMenu.allHosts"), "hosts", hostChoices);
    case "labels": return filterPage(title.labels, tr("home.displayMenu.allLabels"), "labels", [...new Set([...labels, ...view.labels])]);
    // Active (invariant 294): this surface's own, like Sort. Any time first: the default, what the line's Show all sets.
    case "active": return <>{back(title.active)}{ACTIVE_WINDOWS.map(w => choose(`a:${w}`, active, w, ACTIVE_LABEL[w], () => { onActive?.(w); close(); }))}
      <Text style={{ color: c.foregroundMuted, fontSize: 11, paddingHorizontal: touch ? 12 : 10, paddingTop: 6, paddingBottom: 6 }}>{tr("home.displayMenu.workspacesThatNeedYouAreWorkingOrSending")}</Text></>;
    // Three sections (DISPLAY_SECTIONS, invariant 414): which workspaces, how they're arranged, what each row says.
    default: return <>
      {head("s1", DISPLAY_SECTIONS[0], true)}
      {item("project", title.project, () => sub.show("project"), { glyph: "Folder", value: view.projects.length ? view.projects.join(", ") : tr("home.displayMenu.all"), next: "project" })}
      {showHosts && item("host", title.host, () => sub.show("host"), { glyph: "Server", value: view.hosts.length ? view.hosts.join(", ") : tr("home.displayMenu.all"), next: "host" })}
      {showLabels && item("labels", title.labels, () => sub.show("labels"), { glyph: "Tag", value: view.labels.length ? view.labels.join(", ") : tr("home.displayMenu.all"), next: "labels" })}
      {onActive && item("active", title.active, () => sub.show("active"), { glyph: "Clock", value: ACTIVE_LABEL[active], next: "active" })}
      {/* A setting, not a command: its value says what the list does with them, like the rows above. */}
      {item("background", tr("home.displayMenu.background"), () => onView({ show_background: !view.show_background }), { glyph: view.show_background ? "Eye" : "EyeOff", value: view.show_background ? tr("home.displayMenu.shown") : tr("home.displayMenu.hidden"), selected: view.show_background })}
      {head("s2", DISPLAY_SECTIONS[1])}
      {item("grouping", title.grouping, () => sub.show("grouping"), { glyph: "LayoutList", value: GROUPING_LABEL[view.grouping], next: "grouping" })}
      {item("sort", title.sort, () => sub.show("sort"), { glyph: "ArrowUpDown", value: SORT_LABEL[sort], next: "sort" })}
      {head("s3", DISPLAY_SECTIONS[2])}
      {item("title", title.title, () => sub.show("title"), { glyph: "Type", value: TITLE_LABEL[view.title], next: "title" })}
      {item("show", title.show, () => sub.show("show"), { glyph: "Eye", value: detailsValue(shown), next: "show" })}
    </>;
  } };
  const looks = { padding: 4, borderRadius: 8, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1, shadowColor: "#000", shadowOpacity: 0.25, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 8 };
  return <View style={{ position: "relative", zIndex: 20 }}>
    <Pressable {...hoverTitle(displayLabel)} accessibilityRole="button" accessibilityLabel={displayLabel}
      aria-expanded={open} accessibilityState={{ expanded: open }} onPress={() => open ? close() : setOpen(true)}
      style={state => ({ alignItems: "center", justifyContent: "center", height: touch ? 44 : 32, width: touch ? 44 : 32, borderRadius: touch ? 8 : 6, backgroundColor: open || (state as { hovered?: boolean }).hovered ? c.surface2 : "transparent" })}>
      {running ? <Spinner color={c.foreground} size={12} label={tr("home.displayMenu.ranking2")} /> : <Icon name="Settings2" size={touch ? 18 : 14} color={open ? c.foreground : c.foregroundMuted} />}
      {/* A filter narrows the list: a neutral dot, as Paseo marks its own filtered sidebar. */}
      {filtered && <View style={{ position: "absolute", top: touch ? 9 : 5, right: touch ? 9 : 5, width: 6, height: 6, borderRadius: 3, backgroundColor: c.foreground }} />}
    </Pressable>
    {open && <FloatingSurface role="menu" label={tr("home.displayMenu.display")} width={width} onClose={close} contentRef={sub.root} style={looks}
      flyout={sub.beside && sub.flyout(title[sub.beside as DisplayPage], looks, pageOf(sub.beside as DisplayPage))}>{pageOf(sub.inline as DisplayPage | null)}</FloatingSurface>}
  </View>;
}

/**
 * The one line above Home's and the sidebar view's lists while the list is narrowed: each Display filter by name
 * (`narrowParts`: "Project: app", "Host: laptop"), then this surface's Active window with how many quiet workspaces it
 * hides (invariant 294), how many need you outside the filters (a tap peeks at everything on this screen), and one
 * action. With a filter on it is Clear (the filters clear; this surface's Active stays, it is a preference like Sort);
 * with only Active on it is Show all. While peeking: "Showing everything · Filter again". A peek is the screen's own
 * state: the saved filters, the badge and the phone don't change. A later filter adds a part to this line, never a
 * second line or a second count.
 */
/** A filter's words stay on one line when the list wraps ("Host: laptop", never "Host:" then "laptop"). */
const keepTogether = (part: string) => part.replace(/ /g, "\u00a0");
export function FilterLine({ theme, view, onView, touch, outside = 0, peek = false, onPeek, active = "any", inactive = 0, onActive }: { theme: Theme; view: HomeView; onView: (patch: Partial<HomeView>) => void; touch: boolean;
  /** Needs-you lines the filters hide (`ArrangedHome.outsideFilter`). */ outside?: number;
  /** This screen is showing everything while the filters stay on. */ peek?: boolean; onPeek?: (on: boolean) => void;
  /** This surface's Active window and the rows only it hid (`ArrangedHome.inactive`). */ active?: ActiveWindow; inactive?: number; onActive?: (w: ActiveWindow) => void }) {
  const tr = useText();
  const c = theme.colors;
  const filtered = filterOn(view);
  const activePart = activeLine(active, inactive);
  const parts = narrowParts(view, activePart);
  if (!parts.length) return null;
  const size = touch ? 13 : 12;
  const link = (label: string, a11y: string, onPress: () => void, strong = false) => <Pressable key={a11y} accessibilityRole="button" accessibilityLabel={a11y} onPress={onPress} hitSlop={8}
    style={{ minHeight: touch ? 32 : undefined, justifyContent: "center" }}>
    <Text numberOfLines={1} style={{ color: strong ? c.foreground : c.foregroundMuted, fontSize: size, fontWeight: strong ? "500" : "400", textDecorationLine: strong ? "none" : "underline" }}>{label}</Text>
  </Pressable>;
  // Only Active on: the quiet line (muted words, Show all); a filter leads with its mark.
  const strong = filtered && !peek;
  return <View testID="follow-up-filter-line" style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingTop: touch ? 8 : 6 }}>
    {filtered && <Icon name="ListFilter" size={touch ? 14 : 12} color={peek ? c.foregroundMuted : c.foreground} />}
    {/* The filters lead in full ink; this surface's Active part follows muted. Narrow lists (the sidebar, a phone)
        wrap the words to a second line rather than cut the Active part off. */}
    <Text numberOfLines={2} style={{ flexShrink: 1, minWidth: 0, color: strong ? c.foreground : c.foregroundMuted, fontSize: size, fontWeight: strong ? "500" : "400" }}>
      {peek && filtered ? activePart ? tr("home.filterLine.filtersPaused") : tr("home.filterLine.showingEverything") : filtered ? filterParts(view).map(keepTogether).join(" · ") : parts.join(" · ")}
      {filtered && activePart && <Text style={{ color: c.foregroundMuted, fontWeight: "400" }}>{` · ${activePart}`}</Text>}
    </Text>
    <View style={{ flex: 1 }} />
    {!filtered ? link(tr("home.filterLine.showAll"), tr("home.filterLine.showAllWorkspaces"), () => onActive?.("any"), true)
      : peek ? link(tr("home.filterLine.filterAgain"), tr("home.filterLine.filterAgain"), () => onPeek?.(false), true)
      : <>{outside > 0 && !!onPeek && link(elsewhereText(outside), tr("home.filterLine.showEverythingHere", { outside: elsewhereText(outside) }), () => onPeek(true))}
        {link(tr("home.filterLine.clear"), tr("home.filterLine.clearFilters"), () => { onPeek?.(false); onView(unfiltered(view)); }, true)}</>}
  </View>;
}

// ---------- status strip ----------

const statusStrip = (tr: Tr = english): { id: HomeGroupId; label: string }[] => [
  { id: "needs", label: tr("home.statusStrip.needsYou") }, { id: "updates", label: tr("home.statusStrip.updates") }, { id: "sending", label: tr("home.statusStrip.sending") }, { id: "running", label: tr("home.statusStrip.working") }, { id: "waiting", label: tr("home.statusStrip.waiting") }, { id: "quiet", label: tr("home.statusStrip.quiet") },
];

/**
 * Counts for each group, always visible. A count filters the list to its group; the active one shows an × and
 * tapping it (or "All") goes back. Zero counts are muted, never hidden, so the line doesn't jump.
 */
export function StatusStrip({ theme, model, counts: given, filter, onFilter, touch, dense }: { theme: Theme; model: HomeModel;
  /** The counts as the list shows them (useHomeCounts, invariant 249). */ counts: HomeCounts;
  filter: HomeFilter | null; onFilter: (g: HomeFilter | null) => void; touch: boolean; dense: boolean }) {
  const tr = useText();
  const c = theme.colors;
  const counts = given;
  const chip = (key: string, label: string, n: number | null, selected: boolean, onPress: () => void, tone?: string, testID?: string) => {
    const muted = n === 0;
    const color = selected ? c.foreground : muted ? withAlpha(c.foregroundMuted, 0.6) : tone ?? c.foreground;
    const pill = (hovered?: boolean) => ({ flexDirection: "row" as const, alignItems: "center" as const, gap: 5, height: touch ? 32 : 30, paddingHorizontal: touch ? 10 : 8, borderRadius: 16,
      borderWidth: 1, borderColor: selected ? withAlpha(c.foreground, 0.4) : "transparent",
      backgroundColor: selected ? c.surface2 : hovered ? c.surface1 : "transparent" });
    return <Pressable key={key} testID={testID} accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={n === null ? label : `${label}, ${n}${selected ? tr("home.statusStrip.showingOnlyThesePressToShowAll") : tr("home.statusStrip.showOnlyThese")}`} onPress={onPress}
      // Phones: a 32-tall chip inside a real 44 touch box (react-native-web ignores hitSlop).
      style={touch ? { paddingVertical: 6, ...(testID === "strip-archivable" ? { minHeight: 44, justifyContent: "center" } : null) } : state => pill((state as { hovered?: boolean }).hovered)}>
      {state => {
        const inner = <>
          {n !== null && <Text style={{ color, fontSize: 13, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{n}</Text>}
          <Text style={{ color: selected ? c.foreground : muted ? withAlpha(c.foregroundMuted, 0.6) : c.foregroundMuted, fontSize: 12 }}>{label}</Text>
          {selected && <Icon name="X" size={11} color={c.foregroundMuted} />}
        </>;
        return touch ? <View style={pill((state as { hovered?: boolean }).hovered)}>{inner}</View> : inner;
      }}
    </Pressable>;
  };
  const chips = <>
    {statusStrip(tr).filter(s => !touch || counts[s.id] > 0 || filter === s.id).map(s => chip(s.id, s.label, counts[s.id], filter === s.id, () => onFilter(filter === s.id ? null : s.id), s.id === "needs" && counts.needs ? c.statusWarning : s.id === "updates" ? c.foregroundMuted : undefined))}
    {(counts.later > 0 || filter === "later") && chip("later", tr("home.statusStrip.later"), counts.later, filter === "later", () => onFilter(filter === "later" ? null : "later"))}
    {/* Clickable filter for workspaces ready to archive; keeps the phone 44 touch box height. */}
    {(counts.archivable > 0 || filter === "archivable") && chip("archivable", tr("home.statusStrip.toArchive"), counts.archivable, filter === "archivable", () => onFilter(filter === "archivable" ? null : "archivable"), counts.archivable ? c.statusSuccess : undefined, "strip-archivable")}
  </>;
  // Phones: only groups that have something, wrapping onto a second line when a narrow screen or a large font needs it
  // (nothing-hides-past-the-edge: a sideways scroller cut its last chip at the edge with nothing saying more was there).
  if (touch) return <View accessibilityRole="toolbar" accessibilityLabel={tr("home.statusStrip.status")}
    style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, paddingHorizontal: 12, paddingVertical: 2 }}>{chips}</View>;
  return <View accessibilityRole="toolbar" accessibilityLabel={tr("home.statusStrip.status")} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: dense ? 0 : 2, rowGap: 2, paddingHorizontal: dense ? 4 : 10 }}>
    {chips}
  </View>;
}

/** The badges' words: the strip's, plus Older (the sidebar lists every group it draws). */
const badgeLabels = (tr: Tr = english): Record<HomeGroupId, string> => ({ needs: tr("home.badgeLabels.needsYou"), updates: tr("home.badgeLabels.updates"), older: tr("home.badgeLabels.older"), sending: tr("home.badgeLabels.sending"), running: tr("home.badgeLabels.working"), waiting: tr("home.badgeLabels.waiting"), later: tr("home.badgeLabels.later"), quiet: tr("home.badgeLabels.quiet") });

/**
 * The sidebar view's status badges: one small badge per status group the list holds ("12 Needs you", "4 Working"), in
 * the list's group order, under the filter bar. A tap is the same one-group filter Home's strip sets (HomeList's
 * `filter`); the badge on shows an × and a second tap shows everything again. Counts are `arrangedCounts`, so each
 * equals the rows its tap lists. Zero counts don't show (the filtered one stays, so it can be cleared). Desktop wraps;
 * phones scroll one compact row with edge fades showing more badges.
 */
export function StatusBadges({ theme, counts, filter, onFilter, touch }: { theme: Theme; counts: HomeCounts; filter: HomeGroupId | null; onFilter: (g: HomeGroupId | null) => void; touch: boolean }) {
  const tr = useText();
  const c = theme.colors;
  // Phones: what the sideways row shows of itself (its width, its content's, how far it's scrolled), for the edge fades.
  const [edge, setEdge] = useState({ w: 0, content: 0, x: 0 });
  const shown = HOME_GROUPS.filter(g => counts[g] > 0 || filter === g);
  if (!shown.length) return null;
  const size = touch ? 12 : 11;
  type St = { hovered?: boolean; pressed?: boolean; focused?: boolean };
  const items = shown.map(g => {
    const n = counts[g], on = filter === g, needs = g === "needs" && n > 0;
    const pill = (st: St) => ({ flexDirection: "row" as const, alignItems: "center" as const, gap: 4, height: touch ? BADGE_PILL : 20, paddingHorizontal: touch ? 8 : 7, borderRadius: 999, borderWidth: 1,
      // The badge on is the one filled chip (inverted), so which filter is on reads at a glance; Needs you at rest keeps
      // only its amber number and a faint amber edge, quieter than the badge on.
      borderColor: on ? c.foreground : needs ? withAlpha(c.statusWarning, 0.3) : c.border,
      backgroundColor: on ? (st.hovered || st.pressed ? withAlpha(c.foreground, 0.85) : c.foreground) : st.pressed ? c.surface2 : st.hovered ? c.surface1 : "transparent",
      ...focusRing(st.focused, c) });
    const inner = <>
      <Text style={{ color: on ? c.surface0 : needs ? c.statusWarning : g === "updates" ? c.foregroundMuted : c.foreground, fontSize: size, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{n}</Text>
      <Text numberOfLines={1} style={{ color: on ? c.surface0 : c.foregroundMuted, fontSize: size, fontWeight: on ? "500" : undefined }}>{badgeLabels(tr)[g]}</Text>
      {on && <Icon name="X" size={touch ? 11 : 10} color={c.surface0} />}
    </>;
    return <Pressable key={g} testID={`follow-up-status-badge-${g}`} accessibilityRole="button" accessibilityState={{ selected: on }}
      accessibilityLabel={`${n} ${badgeLabels(tr)[g]}${on ? tr("home.statusBadges.showingOnlyThesePressToShowAll") : tr("home.statusBadges.showOnlyThese")}`}
      onPress={() => onFilter(on ? null : g)} hitSlop={touch ? undefined : 2}
      // Phones: a 24 pill in a 44 touch box (react-native-web ignores hitSlop): the target grows, not the pill.
      style={touch ? { paddingVertical: (44 - BADGE_PILL) / 2 } : (st: St) => pill(st)}>
      {(st: St) => touch ? <View testID={`follow-up-status-badge-${g}-pill`} style={pill(st)}>{inner}</View> : inner}
    </Pressable>;
  });
  if (!touch) return <View testID="follow-up-status-badges" accessibilityRole="toolbar" accessibilityLabel={tr("home.statusBadges.filterByStatus")}
    style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 4, rowGap: 4, paddingTop: 6 }}>{items}</View>;
  // Phones: one row (2.7.0: two wrapped rows took a fifth of the screen). It runs edge to edge under the bar's 12 gutter
  // and scrolls sideways; a fade marks each edge with more past it (nothing-hides-past-the-edge's visible sign).
  const left = edge.w > 0 && edge.x > 1, right = edge.w > 0 && edge.content - edge.x - edge.w > 1;
  return <View testID="follow-up-status-badges" accessibilityRole="toolbar" accessibilityLabel={tr("home.statusBadges.filterByStatus")} style={{ marginHorizontal: -12, marginBottom: -BADGE_TUCK }}>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} scrollEventThrottle={32} style={Platform.OS === "web" ? edgeMask(left, right) : undefined} contentContainerStyle={{ flexDirection: "row", columnGap: 4, paddingHorizontal: 12 }}
      onLayout={e => { const w = e.nativeEvent.layout.width; setEdge(p => p.w === w ? p : { ...p, w }); }}
      onContentSizeChange={(content: number) => setEdge(p => p.content === content ? p : { ...p, content })}
      onScroll={e => { const x = e.nativeEvent.contentOffset.x; setEdge(p => p.x === x ? p : { ...p, x }); }}>{items}</ScrollView>
    {/* Web masks the row's own pixels (the drawer's ground isn't a theme colour); native fades with the page ground. */}
    {left && <EdgeFade color={c.surface0} side="left" testID="follow-up-status-badges-fade-left" masked={Platform.OS === "web"} />}
    {right && <EdgeFade color={c.surface0} testID="follow-up-status-badges-fade-right" masked={Platform.OS === "web"} />}
  </View>;
}
/** Web: the badges' row fades out at each edge with more past it, whatever the ground behind it. */
const edgeMask = (left: boolean, right: boolean): object | undefined => {
  if (!left && !right) return undefined;
  const g = `linear-gradient(to right, ${left ? "transparent 0, #000 28px" : "#000 0"}, ${right ? "#000 calc(100% - 28px), transparent 100%" : "#000 100%"})`;
  return { maskImage: g, WebkitMaskImage: g };
};
/** A phone badge's drawn height (beta.24: 28), and how far its touch box tucks into the bar's bottom padding. */
const BADGE_PILL = 24;
export const BADGE_TUCK = 4;

// ---------- provider meters ----------

const toneColor = (m: Pick<Meter, "tone">, c: Colors) => m.tone === "danger" ? c.statusDanger : m.tone === "warning" ? c.statusWarning : c.foregroundMuted;

/** "Claude 5h 62% · 7d 41% · resets 14:10". Tap for each account. Nothing when Smart Session isn't there. */
export function UsageMeters({ theme, sources, dense, hold = false, onUsage, onMachine }: { theme: Theme; sources: HomeSources; dense: boolean; /** Opens Follow-up's usage page (docs/usage.md). */ onUsage?: () => void;
  /** Opens Follow-up activity at Machine: the memory meter is a link there. */ onMachine?: () => void;
  /** Home's hold line is on screen (HomeModel.hold): the memory meter doesn't repeat "· paused". */ hold?: boolean }) {
  const tr = useText();
  const c = theme.colors;
  const usage = useSyncExternalStore(sources.extras.subscribe, sources.extras.usage, sources.extras.usage);
  const now = useMinute();
  const list = useMemo(() => meters(usage, Math.max(now, Date.now())), [usage, now]);
  const [open, setOpen] = useState<string | null>(null);
  const vm = usage.resources && resourceMeter(usage.resources, now) ? usage.resources : null;
  const own = onUsage ? ownWindowWords(usage.own) : null;
  if (!list.length && !vm && !own) return null;
  const detail = list.find(m => m.family === open);
  return <View style={{ paddingHorizontal: dense ? 8 : 16, gap: 4 }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 2 }}>
      {vm && <VmMeter r={vm} c={c} now={Math.max(now, Date.now())} holdShown={hold} onPress={onMachine} />}
      {list.map(m => <Pressable key={m.family} accessibilityRole="button" accessibilityLabel={tr("home.usageMeters.showDetail", { meter: meterText(m, now), accounts: m.accounts.length > 1 ? tr("home.usageMeters.accounts", { accountCount: m.accounts.length }) : "" })}
        aria-expanded={open === m.family} onPress={() => setOpen(o => o === m.family ? null : m.family)}
        style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 22 }}>
        <Bar pct={Math.max(...m.windows.map(w => w.pct))} color={toneColor(m, c)} c={c} />
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"] }}>
          {meterText(m, now)}{m.accounts.length > 1 ? tr("home.usageMeters.accounts2", { accountCount: m.accounts.length }) : ""}
        </Text>
      </Pressable>)}
      {own && onUsage && <OwnUsage theme={theme} words={own} onUsage={onUsage} />}
    </View>
    {detail && <View style={{ gap: 2, paddingLeft: 4, paddingBottom: 2 }}>
      {detail.accounts.map(a => <Text key={a.id} numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"] }}>
        {`${a.name}${a.isDefault ? tr("home.usageMeters.default") : ""}: ${a.windows.map(w => `${w.label} ${w.pct}%`).join(" · ")}`}
      </Text>)}
    </View>}
  </View>;
}
/**
 * Follow-up's own part of the 5-hour meter, beside it ("Follow-up: about 17 of the 62%"), or its tokens in the window
 * without Smart Session's window cost; amber from 10%. The usage page's entry. It rides the meters' own value
 * (`usage.own` on the home feed and follow.usage): no read of its own (invariant 18). Nothing until Follow-up used a model.
 */
function OwnUsage({ theme, words, onUsage }: { theme: Theme; words: { text: string; warning: boolean }; onUsage: () => void }) {
  const tr = useText();
  const c = theme.colors;
  const tone = words.warning ? c.statusWarning : c.foregroundMuted;
  return <Pressable accessibilityRole="link" accessibilityLabel={tr("home.ownUsage.openFollowUpSUsage", { text: words.text })} onPress={() => onUsage()}
    style={(st: { pressed: boolean; hovered?: boolean }) => ({ flexDirection: "row", alignItems: "center", gap: 5, minHeight: 22, opacity: st.hovered ? 0.8 : 1 })}>
    <Icon name="Gauge" size={12} color={tone} />
    <Text numberOfLines={1} style={{ color: tone, fontSize: 11, fontVariant: ["tabular-nums"], textDecorationLine: "underline", textDecorationColor: withAlpha(c.foreground, 0.25) } as never}>{words.text}</Text>
  </Pressable>;
}
/**
 * "Paseo memory 72% · CPU 40%", the resource governor's view. Text stays muted like the provider meters; the bar
 * and the "· paused" suffix take amber or red when Follow-up has held back its own work. Old readings dim.
 */
function VmMeter({ r, c, now, holdShown, onPress }: { r: Resources; c: Colors; now: number; holdShown: boolean; onPress?: () => void }) {
  const tr = useText();
  const m = resourceMeter(r, now, undefined, { holdShown });
  if (!m) return null;
  const color = toneColor(m, c);
  return <Pressable accessibilityRole={onPress ? "link" : "text"} accessibilityLabel={onPress ? tr("home.vmMeter.openFollowUpActivity", { label: m.label }) : m.label} disabled={!onPress} onPress={onPress}
    style={(st: { pressed: boolean; hovered?: boolean }) => ({ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 22, opacity: m.stale ? 0.6 : st.hovered ? 0.8 : 1 })}>
    <Bar pct={m.pct} color={color} c={c} />
    <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"], ...(onPress ? { textDecorationLine: "underline", textDecorationColor: withAlpha(c.foreground, 0.25) } : {}) } as never}>
      {m.text}{m.suffix ? <Text style={{ color: m.tone === "ok" ? c.foregroundMuted : color, fontWeight: "500" }}>{` ${m.suffix}`}</Text> : null}
    </Text>
  </Pressable>;
}
function Bar({ pct, color, c }: { pct: number; color: string; c: Colors }) {
  return <View style={{ width: 28, height: 4, borderRadius: 2, backgroundColor: c.border, overflow: "hidden" }}>
    <View style={{ width: `${Math.min(100, pct)}%`, height: 4, backgroundColor: color === c.foregroundMuted ? withAlpha(c.foreground, 0.45) : color }} />
  </View>;
}

// ---------- results ----------

/**
 * The omnibox's last row: the query as an ask for the Overseer. Enter (or a tap) sends it as typed; the Overseer
 * finds the agent that owns it. Quiet until it's the active row, so it never competes with real matches.
 */
export function AskRow({ ask, theme, active, dense, touch, sending, onPress }: { ask: string; theme: Theme; active: boolean; dense: boolean; touch: boolean; sending: boolean; onPress: () => void }) {
  const tr = useText();
  const c = theme.colors;
  return <Pressable accessibilityRole="button" accessibilityState={{ selected: active, busy: sending }} accessibilityLabel={tr("home.askRow.askTheAssistant", { ask: ask })} accessibilityHint={tr("home.askRow.sendsThisToTheAssistantWhichPassesIt")} disabled={sending} onPress={onPress}
    style={state => ({ flexDirection: "row", alignItems: "center", gap: 10, minHeight: touch ? 56 : dense ? 40 : 44, paddingHorizontal: dense ? 8 : 16, paddingVertical: 4,
      borderLeftWidth: 2, borderLeftColor: active ? withAlpha(c.foreground, 0.5) : "transparent",
      backgroundColor: active ? c.surface2 : (state as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
    <Text numberOfLines={dense ? 2 : 1} style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18 }}>
      <Text style={{ color: c.foregroundMuted }}>{tr("home.askRow.askTheAssistant2")}{" "}</Text>
      <Text style={{ color: c.foreground, fontWeight: "500" }}>{ask}</Text>
    </Text>
    {sending ? <Spinner color={c.foregroundMuted} size={12} label={tr("home.askRow.sendingToTheAssistant")} />
      : active && Platform.OS === "web" && !touch ? <Text style={{ color: c.foregroundMuted, fontSize: 11, paddingHorizontal: 4, borderRadius: 3, borderWidth: 1, borderColor: withAlpha(c.foreground, 0.2) }}>↵</Text> : null}
    <Icon name="MessagesSquare" size={14} color={active ? c.foreground : c.foregroundMuted} />
  </Pressable>;
}

/** The non-scrolling top of a list: search + sort, then status, then meters. */
export function ListTop({ theme, dense, title, children }: { theme: Theme; dense: boolean; title?: ReactNode; children: ReactNode }) {
  const c = theme.colors;
  return <View style={{ zIndex: 10, gap: 6, paddingTop: dense ? 6 : 8, paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: c.border, backgroundColor: c.surface0 }}>
    {title}
    {children}
  </View>;
}
