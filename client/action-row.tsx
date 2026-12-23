import { useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, View } from "react-native";
import { Pressable, Text } from "./text";
import { Icon } from "@getpaseo/plugin/client/ui";
import { isMac } from "../shared/search-key";
import { PLAN_READING, actionKeyLabel, type ActionKey, type Bar, type BarButton } from "../shared/new-view";
import { AfterDelay, Skeleton, skeletonColor } from "./motion";
import { useText } from "./i18n";
import { disabledPrimary, withAlpha, type Colors } from "./theme";
import { PickSearch, usePickList } from "./pick-list";

/**
 * New's action row, on its own so any surface can mount it (New's dialog, the Morning brief's queue): the bar from
 * `actionBar` (shared/new-view.ts) with the first action filled (⌘↵, the green one), the second outlined (⌥↵), the
 * rest under More (the third with ⌥⇧↵), or Open it (⌘↵) when the source already has a workspace. It starts nothing itself: `onAction(id)` and `onOpen(workspaceId)`
 * are the caller's (New calls follow.dispatch with that action). `more`/`setMore` let a caller control the More
 * list; without them the row keeps its own.
 */

type Hover = { hovered?: boolean; pressed?: boolean };

/**
 * A tappable list of choices under a control (More's actions; New's pickers). Past SEARCH_ABOVE choices a search field
 * sits on top (invariant 866, `PickSearch`): typing filters by the choice's words, the arrows and Enter pick, Escape
 * clears, then closes (`onClose`).
 */
export function Choices<T extends string>({ items, onPick, onClose, c, compact }: { items: { id: T; label: string; hint?: string; on?: boolean; /** Drawn before the label (a project's icon). */ lead?: ReactNode }[]; onPick: (id: T) => void; onClose?: () => void; c: Colors; compact: boolean }) {
  const list = usePickList(items.map(it => ({ ...it, key: it.id })), { onPick, onClose: () => onClose?.() });
  // The highlighted choice stays in view as the arrows walk a long list (focus stays in the field), as RepoMenu's does.
  const nodes = useRef<({ scrollIntoView?(o: object): void } | null)[]>([]);
  useEffect(() => { if (list.searchable) nodes.current[list.active]?.scrollIntoView?.({ block: "nearest" }); }, [list.active, list.searchable]);
  return <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 8, backgroundColor: c.surface0, overflow: "hidden", marginTop: 6 }}>
    {list.searchable && <PickSearch c={c} compact={compact} value={list.query} onChange={list.setQuery} onKey={list.onKey} count={list.shown.length} />}
    {list.shown.map((it, i) => <Pressable key={it.id} ref={(n: unknown) => { nodes.current[i] = n as { scrollIntoView?(o: object): void } | null; }} accessibilityRole="button" accessibilityState={{ selected: !!it.on }} onPress={() => onPick(it.id)}
      onHoverIn={list.searchable ? () => list.setActive(i) : undefined}
      style={(s: Hover) => ({ flexDirection: "row", alignItems: "center", gap: 8, minHeight: compact ? 44 : 32, paddingHorizontal: 10, borderTopWidth: i || list.searchable ? 1 : 0, borderTopColor: c.border, backgroundColor: (list.searchable ? i === list.active : s.hovered) || s.pressed ? c.surface2 : "transparent" })}>
      {it.lead}
      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: compact ? 14 : 13, flexShrink: 1 }}>{it.label}</Text>
      {it.hint && <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, flexShrink: 1 }}>{it.hint}</Text>}
      <View style={{ flex: 1 }} />
      {it.on && <Icon name="Check" size={14} color={c.foreground} />}
    </Pressable>)}
  </View>;
}

/** A keyboard focus ring (web): the accent, offset from the control. */
export const focusRing = (c: Colors, focused: boolean | undefined) => focused && Platform.OS === "web" ? { outlineWidth: 2, outlineStyle: "solid", outlineColor: c.accent, outlineOffset: 2 } as object : {};

/**
 * One bar button. Filled when primary. Disabled (D-P2-2), nothing about it reads as live: a primary takes the one
 * disabled-primary token (`disabledPrimary`, theme.ts: a faint accent tint and a muted label) inside the same light
 * hairline the outlined ones get, so a dark theme's tint never reads as a live green button; an outlined one goes flat
 * (no fill, the light hairline); every disabled label drops to regular weight, and neither shows its key hint, since the key
 * does nothing then. `trailing` draws its icon after the label (More ▾).
 */
/** `small`: a desktop row's own action (32px, DESIGN's desktop control), not a dialog's bar. Phones stay 44. */
export function BarBtn({ b, primary, c, compact, disabled, onPress, grow, trailing, small }: { b: BarButton | { name: string; icon: string; key: string | null }; primary: boolean; c: Colors; compact: boolean; disabled: boolean; onPress: () => void; grow?: boolean; trailing?: boolean; small?: boolean }) {
  const filled = primary && !disabled;
  const off = primary && disabled ? disabledPrimary(c) : null;
  const fg = filled ? c.accentForeground : off ? off.text : disabled ? c.foregroundMuted : c.foreground;
  const icon = <Icon name={b.icon} size={small && !compact ? 14 : 15} color={fg} />;
  return <Pressable accessibilityRole="button" accessibilityLabel={b.key && Platform.OS === "web" ? `${b.name} (${b.key})` : b.name} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={(s: Hover & { focused?: boolean }) => ({ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: small && !compact ? 6 : 8, minHeight: compact ? (primary ? 48 : 44) : small ? 32 : 36, paddingHorizontal: small && !compact ? 10 : 14, borderRadius: 8,
      // A grown button takes the free width but never less than its name: the row wraps instead (an action's name is never cut).
      ...(grow ? { flexGrow: 1 } : {}),
      ...(filled ? { backgroundColor: s.pressed ? withAlpha(c.accent, 0.85) : s.hovered ? withAlpha(c.accent, 0.92) : c.accent }
        : off ? { backgroundColor: off.fill, borderWidth: 1, borderColor: withAlpha(c.border, 0.6) }
        : disabled ? { borderWidth: 1, borderColor: withAlpha(c.border, 0.6), backgroundColor: "transparent" }
        : { borderWidth: 1, borderColor: c.border, backgroundColor: s.pressed ? c.surface2 : s.hovered ? c.surface1 : c.surface0 }),
      ...focusRing(c, s.focused) })}>
    {!trailing && !!b.icon && icon}
    <Text numberOfLines={1} style={{ color: fg, fontSize: compact ? 15 : small ? 12 : 13, fontWeight: disabled ? "500" : "600", flexShrink: 0 }}>{b.name}</Text>
    {trailing && icon}
    {b.key && !disabled && !compact && Platform.OS === "web" && <Text style={{ color: fg, opacity: 0.75, fontSize: 12 }}>{keyText(b.key)}</Text>}
  </Pressable>;
}

/** A hint as this platform writes it (an action's chord via actionKeyLabel; any other key as given). */
const keyText = (key: string) => (["⌘↵", "⌥↵", "⌥⇧↵"] as string[]).includes(key) ? actionKeyLabel(key as ActionKey, isMac()) : key;
/** More's list names each action's chord on desktop web (the third's ⌥⇧↵), as the bar's buttons do. */
const moreItems = (more: BarButton[], compact: boolean) => more.map(b => ({ id: b.id, label: b.name, ...(b.key && !compact && Platform.OS === "web" ? { hint: keyText(b.key) } : {}) }));

/** `reason: false` drops the "why disabled" line when the caller already asks the question above the row (New's phone dock). */
export function ActionRow({ bar, c, compact, onAction, onOpen, more: moreProp, setMore: setMoreProp, reason = true }: { bar: Bar; c: Colors; compact: boolean; onAction: (id: string) => void; onOpen: (workspaceId: string) => void; more?: boolean; setMore?: (v: boolean) => void; reason?: boolean }) {
  const tr = useText();
  const [ownMore, setOwnMore] = useState(false);
  const more = moreProp ?? ownMore; const setMore = setMoreProp ?? setOwnMore;
  if (bar.kind === "existing") {
    const off = !!bar.disabled;
    const moreOthers = bar.more.length > 0 && <BarBtn c={c} compact={compact} primary={false} disabled={off} trailing b={{ name: "More", icon: more ? "ChevronUp" : "ChevronDown", key: null }} onPress={() => setMore(!more)} />;
    const open = <BarBtn c={c} compact={compact} primary disabled={false} onPress={() => onOpen(bar.workspaceId)} b={{ name: "Open it", icon: "ExternalLink", key: "⌘↵" }} />;
    const others = bar.others.map(b => <BarBtn key={b.id} c={c} compact={compact} primary={false} disabled={off} b={b} grow={compact} onPress={() => onAction(b.id)} />);
    return <View style={{ gap: 8 }}>
      {more && !off && <Choices c={c} compact={compact} items={moreItems(bar.more, compact)} onPick={id => { setMore(false); onAction(id); }} />}
      {compact ? <>
        {open}
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{off ? `Or start another workspace: ${bar.disabled}` : "Or start another workspace:"}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>{others}{moreOthers}</View>
      </> : <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        {open}
        <Text style={{ color: c.foregroundMuted, fontSize: 12, marginLeft: 8 }}>{off ? bar.disabled : "or start another:"}</Text>
        {others}{moreOthers}
      </View>}
    </View>;
  }
  // The plan is still being read: the buttons' shapes where they'll stand, never "Reading…" (invariant 819).
  if (bar.disabled === PLAN_READING) return <AfterDelay><View accessible accessibilityLabel={tr("dispatch.actions.readingThePlan")} style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
    <Skeleton width={compact ? "100%" : 148} height={compact ? 44 : 32} radius={6} color={skeletonColor(c)} />
    <Skeleton width={compact ? 132 : 116} height={compact ? 44 : 32} radius={6} color={skeletonColor(c)} />
  </View></AfterDelay>;
  const disabled = !!bar.disabled;
  const moreBtn = bar.more.length > 0 && <BarBtn c={c} compact={compact} primary={false} disabled={disabled} trailing b={{ name: "More", icon: more ? "ChevronUp" : "ChevronDown", key: null }} onPress={() => setMore(!more)} />;
  return <View style={{ gap: 8 }}>
    {more && !disabled && <Choices c={c} compact={compact} items={moreItems(bar.more, compact)} onPick={id => { setMore(false); onAction(id); }} />}
    {bar.disabled && reason && <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{bar.disabled}</Text>}
    {compact ? <>
      {bar.primary && <BarBtn c={c} compact primary disabled={disabled} b={bar.primary} onPress={() => onAction(bar.primary!.id)} />}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {bar.second && <BarBtn c={c} compact primary={false} disabled={disabled} b={bar.second} grow onPress={() => onAction(bar.second!.id)} />}
        {moreBtn}
      </View>
    </> : <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      {bar.primary && <BarBtn c={c} compact={false} primary disabled={disabled} b={bar.primary} onPress={() => onAction(bar.primary!.id)} />}
      {bar.second && <BarBtn c={c} compact={false} primary={false} disabled={disabled} b={bar.second} onPress={() => onAction(bar.second!.id)} />}
      {moreBtn}
    </View>}
  </View>;
}

