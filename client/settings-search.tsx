import { useText } from "./i18n";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text } from "./text";
import { Field, type FieldRef } from "./field";
import { Marked } from "./section-search";
import { LayoutNotice } from "./layout-notice";
import { usePhysicalQuery } from "./layout-capture";
import { openFold } from "./fold";
import { useKept } from "./kept";
import { text, type Theme } from "./kit";
import { SETTINGS_CATEGORIES, type SettingsCategory } from "../shared/settings-nav";
import { ROOT_ID, clearPending, pendingFor, pickSetting, revealPending, type Doc } from "./settings-reveal";
import { layoutHint } from "../shared/layout-swap/index.mjs";
import { closestCategory, groupSettingHits, searchSettings, type SettingHit } from "../shared/settings-search.mjs";
import { excerpt } from "../shared/search";
import { hoverTitle } from "./hover-title";
import { settingsIndex } from "./settings-hints";

/**
 * Settings search (invariant 268, docs/settings.md#search): one field on top of every settings category that searches
 * every category, from the index the build reads from the screens themselves (shared/settings-index.mjs).
 *
 * While the field has words, the open category stays mounted but hidden (so clearing returns to it exactly as it was,
 * folds and scroll included) and the results show in its place, grouped by category. Picking one opens its folds,
 * switches to its category (Paseo's own tab on 0.16, Follow-up's on 0.15) and, on web, scrolls the setting into view
 * and marks it for a moment (`revealPending`, client/settings-reveal.ts).
 */

type KeyDown = { key: string; isComposing?: boolean; repeat?: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; target: unknown; preventDefault(): void; stopPropagation(): void };

/** The category screen that shows a picked setting reveals it once its rows are drawn (web; client/settings-reveal.ts). */
function useReveal(category: SettingsCategory | null, colors: Theme["colors"], tick: number) {
  useEffect(() => {
    if (Platform.OS !== "web") { const p = pendingFor(category); if (p) clearPending(p); return; }
    return revealPending(category, (globalThis as { document?: Doc }).document, colors);
  }, [category, tick]);
}

const iconOf = new Map<string, string>(SETTINGS_CATEGORIES.map(c => [c.id, c.icon]));

/**
 * The field and, while it has words, the results in place of the category. `open` switches to a category: Paseo's
 * own tab on 0.16, Follow-up's own on 0.15 and phones.
 */
export function SettingsSearch({ theme, compact, category, open, children }: {
  theme: Theme; compact: boolean; /** The category on screen; null on the phone's category list. */ category: SettingsCategory | null; open: (category: SettingsCategory) => void; children: ReactNode;
}) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  // Kept outside the component (client/kept.ts), so a re-render of the settings page never drops the words.
  const [query, setQuery] = useKept("settings:search", "");
  const [active, setActive] = useState(0);
  const [tick, setTick] = useState(0);
  const field = useRef<FieldRef>(null);
  // Typed on the wrong keyboard layout still finds it (invariant 283): typed matches first, then the converted ones.
  const [physical, onLayoutQuery] = usePhysicalQuery(query);
  const index = settingsIndex(tr);
  const hits = useMemo(() => searchSettings(query, index, 50, physical), [query, index, physical]);
  const hint = useMemo(() => layoutHint(hits), [hits]);
  const groups = useMemo(() => groupSettingHits(hits), [hits]);
  // Rows in the order drawn, so the arrows walk what's on screen.
  const flat = useMemo(() => groups.flatMap(g => g.hits), [groups]);
  const searching = query.trim().length > 0;
  useReveal(category, c, tick);
  useEffect(() => { setActive(0); }, [query]);

  const pick = (hit: SettingHit | undefined) => {
    if (!hit) return;
    setQuery(""); field.current?.blur?.();
    pickSetting(hit.entry, id => { if (id === category) setTick(n => n + 1); else open(id); }, openFold);
  };

  // Keys (web): / or ⌘F/Ctrl+F focus the field while this screen is up; the field walks its results.
  useEffect(() => {
    const doc = (globalThis as { document?: { addEventListener?: (t: string, l: (e: KeyDown) => void, c?: boolean) => void; removeEventListener?: (t: string, l: (e: KeyDown) => void, c?: boolean) => void; activeElement?: unknown } }).document;
    if (Platform.OS !== "web" || !doc?.addEventListener) return;
    const onKey = (e: KeyDown) => {
      if (e.isComposing || e.repeat) return;
      const target = e.target as { tagName?: string; isContentEditable?: boolean; closest?(s: string): unknown } | null;
      const typing = !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      const inDialog = !!target?.closest?.('[role="dialog"],[aria-modal="true"],[role="menu"]');
      const find = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f";
      const slash = e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey && !typing;
      if ((find || slash) && !inDialog) { e.preventDefault(); e.stopPropagation(); field.current?.focus?.(); }
    };
    doc.addEventListener("keydown", onKey, true);
    return () => doc.removeEventListener?.("keydown", onKey, true);
  }, []);

  const onFieldKey = (e: { nativeEvent: { key: string }; preventDefault?(): void }) => {
    const key = e.nativeEvent.key;
    if (key === "ArrowDown" || key === "ArrowUp") {
      e.preventDefault?.();
      if (flat.length) setActive(i => (i + (key === "ArrowDown" ? 1 : flat.length - 1)) % flat.length);
    } else if (key === "Escape") {
      e.preventDefault?.();
      if (query) setQuery(""); else field.current?.blur?.();
    }
  };

  const near = searching && !hits.length ? closestCategory(query, index) : null;
  const height = compact ? 44 : 34;
  return <View style={{ gap: 12 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: height, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1 }}>
      <Icon name="Search" size={compact ? 16 : 14} color={c.foregroundMuted} />
      <Field ref={field} accessibilityLabel={tr("settings.search.searchAllSettings")} value={query} onChangeText={setQuery} onLayoutQuery={onLayoutQuery}
        placeholder={compact ? [tr("settings.search.searchAllSettings"), tr("settings.search.searchSettings")] : [tr("settings.search.searchWithShortcut"), tr("settings.search.searchAllSettings"), tr("settings.search.searchSettings")]}
        placeholderTextColor={c.foregroundMuted} autoCapitalize="none" autoCorrect={false} returnKeyType="go" blurOnSubmit={false}
        onSubmitEditing={() => pick(flat[active])} onKeyPress={onFieldKey as never}
        style={{ flex: 1, minWidth: 0, minHeight: height - 2, color: c.foreground, fontSize: compact ? 16 : 13, paddingVertical: 0, outlineStyle: "none" } as never} />
      {searching && <Pressable {...hoverTitle(tr("settings.search.clearSearch"))} accessibilityRole="button" accessibilityLabel={tr("settings.search.clearSearch")} hitSlop={8} onPress={() => { setQuery(""); field.current?.focus?.(); }}
        style={{ width: compact ? 36 : 24, height: compact ? 36 : 24, alignItems: "center", justifyContent: "center", marginRight: -4 }}>
        <Icon name="X" size={14} color={c.foregroundMuted} />
      </Pressable>}
    </View>
    {searching && <LayoutNotice theme={theme} query={hint} dense={compact} />}
    {searching && <View accessibilityRole="list" accessibilityLabel={hits.length ? tr("settings.search.matchingSettings", { matchTotal: hits.length }) : tr("settings.search.noSettingsMatch")} style={{ gap: 14 }}>
      {hits.length ? groups.map(g => <View key={g.category} style={{ gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4 }}>
          <Icon name={iconOf.get(g.category) ?? "Settings2"} size={13} color={c.foregroundMuted} />
          <Text accessibilityRole="header" style={t.section}>{g.title}</Text>
        </View>
        <View style={{ borderRadius: 10, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1, overflow: "hidden" }}>
          {g.hits.map((hit, i) => <SettingHitRow key={hit.entry.id} hit={hit} first={i === 0} active={!compact && flat[active] === hit} theme={theme} compact={compact}
            onPress={() => pick(hit)} onHover={() => setActive(flat.indexOf(hit))} />)}
        </View>
      </View>)
        : <View style={{ gap: 6, paddingHorizontal: 4, paddingVertical: 8 }}>
          <Text accessibilityRole="alert" style={t.body}>{tr("settings.search.noResultsForQuery", { query: query.trim() })}</Text>
          {near ? <Pressable accessibilityRole="button" accessibilityLabel={tr("settings.search.openTheClosestCategory", { category: near.title })} onPress={() => { setQuery(""); if (near.category !== category) open(near.category as SettingsCategory); }}
            style={{ alignSelf: "flex-start", minHeight: compact ? 44 : 28, justifyContent: "center" }}>
            <Text style={[t.meta, { color: c.accent }]}>{tr("settings.search.closest", { category: near.title })}</Text>
          </Pressable> : <Text style={t.meta}>{tr("settings.search.tryAnotherWordLikeKeyboardModelOr")}</Text>}
        </View>}
      {!compact && hits.length > 0 && <Text style={[t.small, { paddingHorizontal: 4 }]}>{tr("settings.search.toMoveEnterToOpenEscTo")}</Text>}
    </View>}
    {/* Hidden, not unmounted, while searching: clearing returns to the category exactly as it was. */}
    <View testID={ROOT_ID} style={searching ? { display: "none" } : { gap: 24 }}>{children}</View>
  </View>;
}

function SettingHitRow({ hit, first, active, theme, compact, onPress, onHover }: { hit: SettingHit; first: boolean; active: boolean; theme: Theme; compact: boolean; onPress: () => void; onHover: () => void }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const e = hit.entry;
  // Line 2: where it matched when the label doesn't say it all, else where it lives and its hint.
  const where = e.kind === "section" ? (e.section ? tr("settings.search.in", { section: e.section }) : tr("settings.search.section")) : e.section ? tr("settings.search.in", { section: e.section }) : null;
  const via = hit.via && hit.via.field !== "section" && hit.via.field !== "category" ? excerpt(hit.via.text, hit.via.ranges, compact ? 60 : 110) : null;
  const line = via ? null : e.hint ? excerpt(e.hint, [], compact ? 70 : 120).text : null;
  return <Pressable accessibilityRole="button" accessibilityLabel={`${e.label}${where ? `, ${where}` : ""}`} accessibilityHint={tr("settings.search.opensThisSetting")} onPress={onPress}
    onHoverIn={onHover}
    style={state => ({ flexDirection: "row", alignItems: "center", gap: 10, minHeight: compact ? 56 : 44, paddingHorizontal: compact ? 16 : 14, paddingVertical: compact ? 10 : 7,
      borderTopWidth: first ? 0 : 1, borderTopColor: c.border, backgroundColor: state.pressed ? c.surface2 : active ? c.surface2 : "transparent" })}>
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8, minWidth: 0 }}>
        <Marked text={e.label} ranges={hit.labelRanges} theme={theme} numberOfLines={1} style={[e.kind === "section" ? t.label : t.body, { flexShrink: 1 }]} />
        {where && <Text numberOfLines={1} style={[t.small, { flexShrink: 2 }]}>{where}</Text>}
      </View>
      {via ? <Text numberOfLines={1} style={t.meta}><Text style={t.meta}>{`${hit.via!.label} · `}</Text><Marked text={via.text} ranges={via.ranges} theme={theme} style={t.meta} /></Text>
        : line ? <Text numberOfLines={1} style={t.meta}>{line}</Text> : null}
    </View>
    <Icon name="ChevronRight" size={14} color={active ? c.foreground : c.foregroundMuted} />
  </Pressable>;
}
