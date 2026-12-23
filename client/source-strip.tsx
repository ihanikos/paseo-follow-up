// Sources, one look everywhere (invariant 472, the-brief-shows-its-sources-and-evidence). A source is its mark (a known
// product's, else a generic icon by its shape) plus one state: fine shows no colour, a sign-in is amber, a failure red,
// off muted. The Assistant panel's header row says what the Assistant can read now, on one line (Q277); today's brief
// names what it was built from with the same marks; tapping either opens one detail under the row with both answers
// and the way to fix it. Every brief item's evidence is a link that opens in one click.
import { useState, type ReactNode } from "react";
import { useRoutedRpc } from "./fleet";
import { pressBeside } from "./pr-link";
import { View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { briefSourcesRpc } from "../shared/contracts";
import { PASEO_SOURCE, type BriefSource, type SourcesView } from "../shared/brief-sources";
import { agoWords, liveLine, liveState, readState, sourceFace, sourceTip, statusWithLabel, stripFit, stripLabel, type BriefRead, type Evidence, type SourceFace, type SourceState } from "../shared/source-display";
import type { LayoutChangeEvent } from "react-native";
import { BRAND_ICONS } from "./brand-icons";
import { Button, text, type Theme } from "./kit";
import { Pressable, Text } from "./text";
import { withAlpha } from "./theme";
import { openLinkQuietly } from "./open-link";
import { hoverTitle } from "./hover-title";
import { useText } from "./i18n";
import { dateText } from "../shared/kept-intl";

type Hover = { hovered?: boolean; pressed?: boolean; focused?: boolean };
export type LiveSource = { id: string; face: SourceFace; state: SourceState; row: BriefSource };

const stateColor = (c: Theme["colors"], s: SourceState) => s === "failed" ? c.statusDanger : s === "sign-in" ? c.statusWarning : null;
const stateWords = (s: SourceState) => s === "failed" ? "isn't answering" : s === "sign-in" ? "needs a sign-in" : s === "off" ? "off" : "live";

/** A source's mark: its product's logo or its shape's icon, with a dot in its state's colour when it isn't fine. */
export function SourceMark({ theme, face, state = "ok", size = 14, color }: { theme: Theme; face: SourceFace; state?: SourceState; size?: number; color?: string }) {
  const c = theme.colors;
  const ink = state === "off" ? withAlpha(c.foregroundMuted, 0.6) : color ?? c.foreground;
  const dot = stateColor(c, state);
  const d = Math.max(6, Math.round(size * 0.5));
  return <View style={{ width: size, height: size }}>
    {face.brand ? <Icon icon={BRAND_ICONS[face.brand]} size={size} color={ink} />
      // A server nothing names: its first letter, so two of them never look alike (sourceFace).
      : face.letter ? <View style={{ width: size, height: size, borderRadius: 3, borderWidth: 1.25, borderColor: ink, alignItems: "center", justifyContent: "center" }}>
        <Text allowFontScaling={false} style={{ color: ink, fontSize: Math.round(size * 0.62), lineHeight: Math.round(size * 0.8), fontWeight: "700" }}>{face.letter}</Text>
      </View>
      : <Icon name={face.icon} size={size} color={ink} />}
    {dot && <View style={{ position: "absolute", right: -d / 2, bottom: -d / 2, width: d, height: d, borderRadius: d / 2, backgroundColor: dot, borderWidth: 1.5, borderColor: c.surface0 }} />}
  </View>;
}

/** What the Assistant can read now: Settings → Connections' own rows (the same RPC), every source but Paseo itself. */
export function useLiveSources(enabled = true): { rows: LiveSource[]; loaded: boolean } {
  const read = useRoutedRpc(briefSourcesRpc);
  const q = useQuery({ queryKey: ["follow-up", "brief-sources"], enabled, refetchInterval: 15_000, queryFn: async () => await read({}) as SourcesView });
  const rows = (q.data?.sources ?? []).filter(r => r.id !== PASEO_SOURCE).map(r => ({ id: r.id, face: sourceFace(r), state: liveState(r), row: r }));
  return { rows, loaded: !!q.data };
}

/**
 * The header row: its label, a chip per source the Assistant can read, each in its live state, then Connect; under it
 * one status line. The row never wraps (Q277 = A): names while they all fit, marks only when they don't (the side
 * panel, phones), then as many marks as fit and "+N", which opens Settings → Connections. Phones carry the label on the status line.
 * A chip opens its detail right under the row (a disclosure reveals beside itself).
 */
export function SourceStrip({ theme, compact, assistantOn, live, reads, selected, onSelect, onConnect, onFix, onSettings, timeZone }: {
  theme: Theme; compact: boolean; assistantOn: boolean; live: LiveSource[]; reads: BriefRead[] | null; selected: string | null; onSelect: (id: string | null) => void;
  onConnect?: () => void; onFix?: (id: string) => void; onSettings?: () => void; timeZone: string;
}) {
  const c = theme.colors; const t = text(c, compact); const tr = useText();
  const [width, setWidth] = useState(0);
  const [lineRoom, setLineRoom] = useState<number | null>(null);
  const [whole, setWhole] = useState<number | undefined>(undefined);
  const label = stripLabel(assistantOn);
  const fit = width ? stripFit({ names: live.map(l => l.face.name), width, compact, label: compact ? null : label }) : { names: !compact, shown: live.length, label: !compact };
  const shown = live.slice(0, fit.shown);
  const more = live.length - shown.length;
  const line = liveLine(live.map(l => ({ name: l.face.name, state: l.state })));
  const lineColor = line.tone === "danger" ? c.statusDanger : line.tone === "warn" ? c.statusWarning : c.foregroundMuted;
  const open = selected ? live.find(l => l.id === selected) ?? null : null;
  const read = selected ? reads?.find(r => r.id === selected) ?? null : null;
  const size = compact ? 40 : 26;
  const withLabel = `${label} · ${line.text}`;
  const moreLabel = `${more} more: ${live.slice(shown.length).map(l => l.face.name).join(", ")}. Open Sources settings`;
  return <View style={{ gap: 6 }}>
    <View testID="follow-up-source-row" accessibilityRole="toolbar" accessibilityLabel={label} onLayout={(e: LayoutChangeEvent) => setWidth(Math.round(e.nativeEvent.layout.width))}
      style={{ flexDirection: "row", alignItems: "center", flexWrap: "nowrap", gap: 6, overflow: "hidden", opacity: width ? 1 : 0 }}>
      {fit.label && <Text numberOfLines={1} style={[t.small, { fontWeight: "600", letterSpacing: 0.4, textTransform: "uppercase", marginRight: 2, flexShrink: 0 }]}>{label}</Text>}
      {shown.map(l => <SourceChip key={l.id} theme={theme} compact={compact} named={fit.names} live={l} selected={selected === l.id}
        inBrief={!reads || reads.some(r => r.id === l.id && r.state !== "skipped")} onPress={() => onSelect(selected === l.id ? null : l.id)} />)}
      {/* The rest are in Settings → Connections, which lists every source; the row itself never wraps. */}
      {more > 0 && <Pressable {...hoverTitle(moreLabel)} accessibilityRole="button" accessibilityLabel={moreLabel} onPress={onSettings} disabled={!onSettings}
        style={(s: Hover) => ({ height: size, minWidth: size, paddingHorizontal: 8, borderRadius: size / 2, borderWidth: 1, borderColor: c.border, alignItems: "center", justifyContent: "center", flexShrink: 0, backgroundColor: s.hovered ? c.surface1 : "transparent" })}>
        <Text style={[t.small, { fontVariant: ["tabular-nums"] }]}>{`+${more}`}</Text>
      </Pressable>}
      {onConnect && <Pressable {...hoverTitle(fit.names ? null : tr("compass.sourceTip.connect"))} accessibilityRole="button" accessibilityLabel={tr("compass.sourceTip.connect")} onPress={onConnect}
        style={(s: Hover) => ({ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4, height: size, minWidth: size, paddingHorizontal: fit.names ? 8 : 0, borderRadius: size / 2, borderWidth: 1, borderStyle: "dashed", borderColor: c.border, flexShrink: 0, backgroundColor: s.hovered ? c.surface1 : "transparent" })}>
        <Icon name="Plus" size={compact ? 14 : 12} color={c.foregroundMuted} />{fit.names && <Text style={t.small}>Connect</Text>}
      </Pressable>}
    </View>
    {/* The status wins (Home's pane at 860, the narrowest phone): the label goes on its line only when the whole line
        fits; otherwise the status alone, wrapping rather than cut. Never numberOfLines: a cut warning hides the act. */}
    <View testID="follow-up-source-status-line" onLayout={(e: LayoutChangeEvent) => setLineRoom(Math.floor(e.nativeEvent.layout.width))}>
      {!fit.label && <View testID="follow-up-source-status-measure" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0, overflow: "hidden", opacity: 0 }}>
        <View style={{ position: "absolute", left: 0, top: 0, width: 100000, alignItems: "flex-start" }}>
          <Text onLayout={(e: LayoutChangeEvent) => { const w = Math.ceil(e.nativeEvent.layout.width) + 1; setWhole(prev => prev === w ? prev : w); }} style={[t.small, { flexShrink: 0 }]}>{withLabel}</Text>
        </View>
      </View>}
      <Text testID="follow-up-source-status" style={[t.small, { color: lineColor }]}>{!fit.label && statusWithLabel(lineRoom, whole) ? withLabel : line.text}</Text>
    </View>
    {open && <SourceDetail theme={theme} compact={compact} live={open} read={read} timeZone={timeZone} onClose={() => onSelect(null)} onFix={onFix ? () => onFix(open.id) : undefined} onSettings={onSettings} />}
  </View>;
}

/**
 * One source in the row. Its hover title, long-press and accessibility label say what it is and what the Assistant reads
 * there (`sourceTip`, an-icon-says-what-it-is), with or without its name drawn; a press opens its detail.
 */
function SourceChip({ theme, compact, named, live, selected, inBrief, onPress }: { theme: Theme; compact: boolean; named: boolean; live: LiveSource; selected: boolean; inBrief: boolean; onPress: () => void }) {
  const c = theme.colors; const t = text(c, compact);
  const { face, state } = live;
  const tone = stateColor(c, state);
  const size = compact ? 40 : 26;
  const tr = useText();
  const label = `${sourceTip(live.row, state, tr)}${inBrief ? "" : ` ${tr("compass.sourceTip.notInBrief")}`}`;
  return <Pressable {...hoverTitle(label)} accessibilityRole="button" accessibilityState={{ expanded: selected }} accessibilityLabel={label} onPress={onPress}
    style={(s: Hover) => ({ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, height: size, minWidth: size, paddingLeft: named ? 8 : 0, paddingRight: named ? 10 : 0, borderRadius: size / 2, borderWidth: 1, flexShrink: 0,
      borderColor: selected ? c.foregroundMuted : tone ? withAlpha(tone, 0.45) : c.border,
      backgroundColor: selected ? c.surface2 : tone ? withAlpha(tone, s.hovered ? 0.14 : 0.08) : s.hovered ? c.surface1 : "transparent" })}>
    <SourceMark theme={theme} face={face} state={state} size={compact ? 16 : 13} />
    {/* Marks only when the names don't fit on one line; the name is in the label and the detail. */}
    {named && <Text numberOfLines={1} style={[t.small, { color: state === "off" ? c.foregroundMuted : c.foreground, fontWeight: "500" }]}>{face.name}</Text>}
  </Pressable>;
}

/** One source, both answers: what today's brief did with it, and whether the Assistant can read it now, and the fix. */
function SourceDetail({ theme, compact, live, read, timeZone, onClose, onFix, onSettings }: { theme: Theme; compact: boolean; live: LiveSource; read: BriefRead | null; timeZone: string; onClose: () => void; onFix?: () => void; onSettings?: () => void }) {
  const c = theme.colors; const t = text(c, compact);
  const clock = (iso: string | null) => iso ? dateText(new Date(iso), "en-GB", { hour: "2-digit", minute: "2-digit", timeZone }) : null;
  const briefWords = !read ? "Not in today's brief" : read.state === "read" ? `Read at ${clock(read.at)}${read.detail ? ` · ${read.detail}` : ""}`
    : read.state === "skipped" ? `Skipped${read.detail ? `: ${read.detail}` : ""}` : `Couldn't be read at ${clock(read.at)}${read.detail ? `: ${read.detail}` : ""}`;
  const nowWords = live.state === "ok" ? "Live: the Assistant can read it" : live.state === "off" ? (live.row.detail ?? "Off") : (live.row.detail ?? stateWords(live.state));
  const bad = live.state === "failed" || live.state === "sign-in";
  const row = (label: string, value: string, state: SourceState) => <View style={{ flexDirection: compact ? "column" : "row", gap: compact ? 0 : 12 }}>
    <Text style={[t.meta, { width: compact ? undefined : 120 }]}>{label}</Text>
    <View style={{ flex: 1, flexDirection: "row", gap: 6, alignItems: "flex-start" }}>
      {stateColor(c, state) && <View style={{ width: 7, height: 7, borderRadius: 4, marginTop: 6, backgroundColor: stateColor(c, state)! }} />}
      <Text style={[t.body, { flex: 1 }]}>{value}</Text>
    </View>
  </View>;
  return <View testID="follow-up-source-detail" style={{ borderWidth: 1, borderColor: c.border, borderRadius: 10, padding: compact ? 14 : 12, gap: 8, backgroundColor: c.surface1 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <SourceMark theme={theme} face={live.face} size={16} />
      <Text style={[t.label, { flex: 1 }]}>{live.face.name}</Text>
      <Pressable {...hoverTitle("Close")} accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={8}><Icon name="X" size={14} color={c.foregroundMuted} /></Pressable>
    </View>
    {row("Today's brief", briefWords, read ? readState(read) : "off")}
    {row("Now", nowWords, live.state)}
    {live.row.adds && <Text style={t.meta}>{`Adds: ${live.row.adds}`}</Text>}
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 2 }}>
      {bad && onFix && <Button theme={theme} compact={compact} icon={live.state === "sign-in" ? "LogIn" : "RotateCcw"} title={live.state === "sign-in" ? "Sign in with the Assistant" : "Retry"} onPress={onFix} />}
      {onSettings && <Button theme={theme} compact={compact} kind="ghost" icon="Settings2" title="Sources settings" onPress={onSettings} />}
    </View>
  </View>;
}

/** Today's brief's own line: the marks of what it was built from, each in the state its read ended in. */
export function BuiltFrom({ theme, compact, reads, onSelect }: { theme: Theme; compact: boolean; reads: BriefRead[]; onSelect: (id: string) => void }) {
  const c = theme.colors; const t = text(c, compact);
  const shown = reads.filter(r => r.state !== "skipped");
  return <View style={{ flexDirection: "row", alignItems: "center", gap: compact ? 4 : 2, flexWrap: "wrap" }}>
    <Text style={t.meta}>from</Text>
    {shown.map(r => {
      const face = sourceFace(r);
      const s = readState(r);
      return <Pressable key={r.id} accessibilityRole="button" accessibilityLabel={`${face.name}: ${r.state === "read" ? "read" : r.state === "sign-in" ? "needed a sign-in" : "failed"}`} onPress={() => onSelect(r.id)} hitSlop={4}
        style={(h: Hover) => ({ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 5, height: compact ? 32 : 22, borderRadius: 6, backgroundColor: h.hovered ? c.surface1 : "transparent" })}>
        <SourceMark theme={theme} face={face} state={s} size={12} color={c.foregroundMuted} />
        <Text style={[t.meta, s !== "ok" ? { color: stateColor(c, s)! } : null]}>{face.name}</Text>
      </Pressable>;
    })}
  </View>;
}

/** What an item is based on: each piece of evidence as a link with its source's mark and when; one click opens it. */
export function EvidenceLinks({ theme, compact, items, now, timeZone }: { theme: Theme; compact: boolean; items: Evidence[]; now: number; timeZone: string }) {
  const c = theme.colors; const t = text(c, compact);
  if (!items.length) return null;
  return <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
    {items.map((e, i) => {
      const face = sourceFace(e.source);
      const when = agoWords(e.at, now, timeZone);
      // Evidence always has a link (the model drops one without): one click opens it in its source.
      return <Pressable key={`${e.label}:${i}`} accessibilityRole="link" accessibilityLabel={`Open ${e.label} in ${face.name}${when ? `, ${when}` : ""}`} disabled={!e.url} onPress={at => e.url && pressBeside(e.url, () => openLinkQuietly(e.url!), at)}
        // Never wider than its column: the name stays whole, the time gives way first (the label says both).
        style={(s: Hover) => ({ flexDirection: "row", alignItems: "center", gap: 5, height: compact ? 32 : 22, maxWidth: "100%", paddingHorizontal: 7, borderRadius: 6, borderWidth: 1, borderColor: s.hovered ? c.foregroundMuted : c.border, backgroundColor: s.hovered ? c.surface1 : c.surface0 })}>
        <SourceMark theme={theme} face={face} size={11} color={c.foregroundMuted} />
        <Text numberOfLines={1} style={[t.small, { color: c.foreground, flexShrink: 1 }]}>{e.label}</Text>
        {when && <Text numberOfLines={1} style={[t.small, { flexShrink: 100 }]}>{when}</Text>}
        {e.url && <Icon name="ArrowUpRight" size={11} color={c.foregroundMuted} />}
      </Pressable>;
    })}
  </View>;
}

/** A row's lead: its source's mark in a quiet tile (warn tints it amber). */
export function SourceTile({ theme, compact, face, icon, warn, children }: { theme: Theme; compact: boolean; face: SourceFace | null; icon?: string; warn?: boolean; children?: ReactNode }) {
  const c = theme.colors; const s = compact ? 30 : 26;
  return <View style={{ width: s, height: s, borderRadius: 7, alignItems: "center", justifyContent: "center", backgroundColor: warn ? withAlpha(c.statusWarning, 0.14) : c.surface1, borderWidth: 1, borderColor: warn ? withAlpha(c.statusWarning, 0.35) : c.border }}>
    {children ?? (face ? <SourceMark theme={theme} face={face} size={13} color={warn ? c.statusWarning : c.foreground} /> : <Icon name={icon ?? "Dot"} size={13} color={warn ? c.statusWarning : c.foregroundMuted} />)}
  </View>;
}
