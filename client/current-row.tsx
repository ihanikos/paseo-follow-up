import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { Animated, Platform, View, type FlatList as NativeFlatList, type ViewToken } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text } from "./text";
import { floating, type Colors } from "./theme";
import { useReducedMotion } from "./motion";
import { focusRing, type Theme } from "./kit";
import { currentIndex, currentSide, mayReveal, sideOfBox, type CurrentSide } from "../shared/current-row";
import { rowDomId } from "./kit";
import { FILL } from "./full-window";
import type { Entry } from "../shared/list-entries";

/**
 * Where am I (the-current-row-is-always-findable): the current row of a list (the sidebar view's open chat, Home's
 * selected row) wears a bar in the foreground colour on its left edge; when it is scrolled off, a marker with its name sits on the
 * list's top or bottom edge, pointing at it, and a press scrolls there and pulses the row once. Switching to another
 * workspace scrolls its row into view, unless the developer scrolled the list in the last moments or picked the row in
 * the list itself. Scroll state lives in a small store here, so scrolling never redraws the list or its rows.
 */

type State = { side: CurrentSide; pulse: number };
type Store = { get(): State; set(patch: Partial<State>): void; subscribe(f: () => void): () => void };
function makeStore(): Store {
  let state: State = { side: null, pulse: 0 };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set: patch => { const next = { ...state, ...patch }; if (next.side === state.side && next.pulse === state.pulse) return; state = next; listeners.forEach(f => f()); },
    subscribe: f => { listeners.add(f); return () => listeners.delete(f); },
  };
}

/** How long a scroll of the developer's own holds off the reveal on a switch (never-yank-a-list-being-scrolled). */
const OWN_SCROLL_MS = 2_000;
/** A press or key inside the list this recently made the switch: its row is where they are looking. */
const OWN_PICK_MS = 1_000;

type DomNode = { contains(n: unknown): boolean };
type Doc = { body: unknown; addEventListener(t: string, f: (e: { target: unknown }) => void, capture?: boolean): void; removeEventListener(t: string, f: (e: { target: unknown }) => void, capture?: boolean): void };

export type CurrentRow = {
  /** The FlatList props this needs: viewability, scrolls, and a scrollToIndex fallback for rows not drawn yet. */
  listProps: {
    onViewableItemsChanged: (info: { viewableItems: ViewToken[] }) => void;
    viewabilityConfig: { itemVisiblePercentThreshold: number; minimumViewTime: number };
    onScroll: () => void;
    onScrollBeginDrag: () => void;
    scrollEventThrottle: number;
    onScrollToIndexFailed: (info: { index: number; averageItemLength: number }) => void;
  };
  /** Native touches on the list's root (web reads pointer and key events from the document). */
  onTouchStart: () => void;
  /** The list's root laid out: shown again at another width (a phone's drawer opening) counts as a first draw. */
  onLayout: (e: { nativeEvent: { layout: { width: number; height: number } } }) => void;
  store: Store;
  /** Scrolls the current row into view; `pulse` marks it once (none with reduced motion). */
  reveal: (pulse: boolean) => void;
};

export function useCurrentRow({ data, currentKey, off, listRef, rootRef }: { data: readonly Entry[]; currentKey: string | null; off: boolean;
  listRef: RefObject<NativeFlatList<Entry> | null>; rootRef: RefObject<unknown> }): CurrentRow {
  const reduced = useReducedMotion();
  const store = useMemo(makeStore, []);
  const live = useRef({ data, currentKey, off, reduced, visible: [] as string[], ownScrollAt: 0, ownPickAt: 0, scriptedUntil: 0 });
  live.current.data = data; live.current.currentKey = currentKey; live.current.off = off; live.current.reduced = reduced;
  // Web: the drawn row's box against the scroller's decides (sideOfBox); elsewhere, or for a row not drawn yet, the
  // list's viewability report. `undefined`: nothing known yet.
  const measure = useCallback((): { side: CurrentSide; known: boolean } => {
    const l = live.current;
    const at = currentIndex(l.data, l.currentKey);
    if (l.off || at < 0 || !l.currentKey) return { side: null, known: false };
    if (Platform.OS === "web") {
      const root = rootRef.current as { querySelector?(s: string): { getBoundingClientRect(): { top: number; bottom: number } } | null } | null;
      const scroller = (listRef.current as unknown as { getScrollableNode?(): { getBoundingClientRect(): { top: number; bottom: number } } | null } | null)?.getScrollableNode?.();
      const key = l.data[at].type === "overseer" ? l.data[at].key : l.currentKey;
      const row = root?.querySelector?.(`#${rowDomId(key)}`);
      if (row && scroller) { const v = scroller.getBoundingClientRect(); if (v.bottom > v.top) return { side: sideOfBox(row.getBoundingClientRect(), v), known: true }; }
    }
    return { side: currentSide(l.data, l.currentKey, l.visible), known: l.visible.length > 0 };
  }, [rootRef, listRef]);
  const recompute = useCallback(() => { store.set({ side: measure().side }); }, [store, measure]);
  const scrollTo = useCallback((index: number, animated: boolean) => {
    live.current.scriptedUntil = Date.now() + 800;
    listRef.current?.scrollToIndex({ index, viewPosition: 0.35, animated });
  }, [listRef]);
  const reveal = useCallback((pulse: boolean) => {
    const l = live.current;
    const index = currentIndex(l.data, l.currentKey);
    if (index < 0) return;
    scrollTo(index, !l.reduced);
    if (pulse && !l.reduced) store.set({ pulse: store.get().pulse + 1 });
  }, [scrollTo, store]);

  // Presses and keys inside the list (web): a row picked there is already where the developer is looking.
  useEffect(() => {
    const doc = (globalThis as { document?: Doc }).document;
    if (Platform.OS !== "web" || !doc) return;
    const mark = (e: { target: unknown }) => {
      const root = rootRef.current as DomNode | null;
      if (root?.contains(e.target) || e.target === doc.body) live.current.ownPickAt = Date.now();
    };
    doc.addEventListener("pointerdown", mark, true); doc.addEventListener("keydown", mark, true);
    return () => { doc.removeEventListener("pointerdown", mark, true); doc.removeEventListener("keydown", mark, true); };
  }, [rootRef]);

  // A switch (and the list's first draw, as when a phone's drawer opens): scroll the row in when it is off screen.
  const shown = useRef<string | null | undefined>(undefined);
  const [layoutTurn, setLayoutTurn] = useStateTurn();
  useEffect(() => {
    // What the list draws changed (a fold, a filter): measure again once it has drawn.
    if (shown.current === currentKey && !layoutTurn.pending) { recompute(); const t = setTimeout(recompute, 120); return () => clearTimeout(t); }
    if (layoutTurn.pending) { layoutTurn.pending = false; shown.current = undefined; }
    const first = shown.current === undefined;
    shown.current = currentKey;
    recompute();
    if (off || !currentKey) return;
    // Wait for the list to report what it shows (it does after its first layout, and after a pick's scroll).
    const timer = setTimeout(() => {
      const l = live.current;
      const index = currentIndex(l.data, l.currentKey);
      const now = Date.now();
      const m = measure();
      const key = index >= 0 ? l.data[index].key : null;
      if (!mayReveal({ index, visible: m.known && m.side === null && key ? [key] : [], key, now, ownScrollAt: l.ownScrollAt, ownPickAt: first ? 0 : l.ownPickAt, ownScrollMs: OWN_SCROLL_MS, ownPickMs: OWN_PICK_MS, measured: m.known })) return;
      scrollTo(index, !first && !l.reduced);
    }, first ? 350 : 150);
    return () => clearTimeout(timer);
  }, [currentKey, data, off, recompute, scrollTo, measure, layoutTurn]);

  const listProps = useMemo<CurrentRow["listProps"]>(() => ({
    onViewableItemsChanged: ({ viewableItems }) => { live.current.visible = viewableItems.map(v => String(v.key)); recompute(); },
    viewabilityConfig: { itemVisiblePercentThreshold: 60, minimumViewTime: 0 },
    onScroll: () => { if (Date.now() > live.current.scriptedUntil) live.current.ownScrollAt = Date.now(); recompute(); },
    onScrollBeginDrag: () => { live.current.ownScrollAt = Date.now(); },
    scrollEventThrottle: 64,
    // A row the virtualised list hasn't measured: jump near it by the average height, then aim again once it's drawn.
    onScrollToIndexFailed: info => {
      live.current.scriptedUntil = Date.now() + 800;
      listRef.current?.scrollToOffset({ offset: Math.max(0, info.averageItemLength * info.index - 120), animated: false });
      setTimeout(() => { if (info.index < live.current.data.length) listRef.current?.scrollToIndex({ index: info.index, viewPosition: 0.35, animated: false }); }, 120);
    },
  }), [recompute, listRef]);
  const laid = useRef<{ width: number; height: number } | null>(null);
  const onLayout = useCallback((e: { nativeEvent: { layout: { width: number; height: number } } }) => {
    const { width, height } = e.nativeEvent.layout;
    const prev = laid.current; laid.current = { width, height };
    if (prev && height > 0 && (prev.height === 0 || Math.abs(prev.width - width) > 40)) setLayoutTurn();
  }, [setLayoutTurn]);
  return { listProps, onTouchStart: () => { live.current.ownPickAt = Date.now(); }, onLayout, store, reveal };
}

/** A fresh object per call, so an effect that lists it runs again; `pending` says the call hasn't been handled yet. */
function useStateTurn(): [{ pending: boolean }, () => void] {
  const [turn, set] = useState<{ pending: boolean }>({ pending: false });
  return [turn, useCallback(() => set({ pending: true }), [])];
}

/**
 * The current row's mark: a 3 px bar in the foreground colour (DESIGN.md keeps the accent for actions, never a state) on its left edge (over the blocking bar's place: the row you are on needs
 * no nudge), and the once-only pulse a press of the edge marker asks for. Drawn by the list around the row, so a row's
 * own memoised drawing never changes for it.
 */
export function CurrentMark({ c, store, inset }: { c: Colors; store: Store; inset: number }) {
  const pulse = useSyncExternalStore(store.subscribe, () => store.get().pulse, () => 0);
  const reduced = useReducedMotion();
  const glow = useRef(new Animated.Value(0)).current;
  const seen = useRef(pulse);
  useEffect(() => {
    if (pulse === seen.current) return;
    seen.current = pulse;
    if (reduced) return;
    glow.setValue(0);
    const run = Animated.sequence([
      Animated.timing(glow, { toValue: 1, duration: 160, useNativeDriver: Platform.OS !== "web" }),
      Animated.timing(glow, { toValue: 0, duration: 700, useNativeDriver: Platform.OS !== "web" }),
    ]);
    run.start();
    return () => run.stop();
  }, [pulse, reduced, glow]);
  return <>
    <Animated.View testID="follow-up-current-pulse" pointerEvents="none" style={{ ...FILL, backgroundColor: c.foreground, opacity: glow.interpolate({ inputRange: [0, 1], outputRange: [0, 0.14] }) }} />
    <View testID="follow-up-current-mark" pointerEvents="none" style={{ position: "absolute", left: 0, top: inset, bottom: inset, width: 3, borderTopRightRadius: 2, borderBottomRightRadius: 2, backgroundColor: c.foreground }} />
  </>;
}

/**
 * The edge marker: the current row's name and an arrow toward it, on the list's top or bottom edge while the row is
 * scrolled off. Only the workspace's own name, no label of its own.
 */
export function CurrentWaypoint({ theme, store, title, touch, dense, onPress }: { theme: Theme; store: Store; title: string | null; touch: boolean; dense: boolean; onPress: () => void }) {
  const side = useSyncExternalStore(store.subscribe, () => store.get().side, () => null);
  if (!side || !title) return null;
  const c = theme.colors;
  const up = side === "above";
  const inset = touch ? 12 : dense ? 6 : 12;
  return <View pointerEvents="box-none" style={{ position: "absolute", left: inset, right: inset, ...(up ? { top: 6 } : { bottom: 10 }), alignItems: "center", zIndex: 5 }}>
    <Pressable testID={`follow-up-current-waypoint-${side}`} accessibilityRole="button" accessibilityLabel={title} onPress={onPress}
      style={state => ({ ...focusRing((state as { focused?: boolean }).focused, c, true), ...floating(c), flexDirection: "row", alignItems: "center", gap: 8, minHeight: touch ? 44 : 30, width: "100%", maxWidth: 420, paddingLeft: 12, paddingRight: 10, borderRadius: 8, overflow: "hidden",
        backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface2 : c.surface1 })}>
      <View pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 3, backgroundColor: c.foreground }} />
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: touch ? 14 : 12, fontWeight: "600" }}>{title}</Text>
      <Icon name={up ? "ArrowUp" : "ArrowDown"} size={touch ? 16 : 14} color={c.foregroundMuted} />
    </Pressable>
  </View>;
}
