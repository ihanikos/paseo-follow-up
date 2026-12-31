import { useState, type ReactNode } from "react";
import { View } from "react-native";
import { useText } from "./i18n";
import { Icon, SettingsCard } from "@getpaseo/plugin/client/ui";
import { FoldButton, useFold } from "./fold";
import { HintBubble, HintIcon, useHint } from "./hint";
import { IconButton, Switch, text, type Theme } from "./kit";
import { Pressable, Text } from "./text";
import { readable, withAlpha } from "./theme";

/**
 * The rows a settings page is made of (docs/settings.md#rows): a card of rows, a row that opens in place for its own
 * options, one option under it, and the one fold for what few people change, which says what is inside and how much
 * of it was changed. Settings search reads `OpenRow` and `MoreRow` as folds and `SubRow` as a setting
 * (scripts/settings-index.mjs), and opens them by `id`.
 */
type Look = { theme: Theme; compact: boolean };
/** Marks a row that stands at its parent's options' indent, so the pictures' check knows which rail is its own (scripts/settings-rail.mjs). */
export const UNDER = { dataSet: { under: "1" } } as object;

/**
 * One group of a settings page: its name, a tip, and what it holds (one-rail-for-every-row). Paseo's own SettingsSection
 * has other distances once it draws the page inside a host's card (8 above the name, none below), and a plugin can't tell
 * where it stands, so this one brings no outer distance at all: the page parts its groups (client/settings-search.tsx).
 */
export function SettingsSection({ theme, compact, title, info, children }: Look & { title: string; info?: string; children: ReactNode }) {
  const hint = useHint(); const tr = useText();
  // The tip can reach past a short card, over the next group's: the group rises too, not only its name.
  const up = { zIndex: hint.open ? 30 : undefined };
  return <View style={[{ gap: 8 }, up]}>
    <View style={up}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 20 }}>
        <Text accessibilityRole="header" style={{ color: theme.colors.foregroundMuted, fontSize: compact ? 13 : 12, lineHeight: compact ? 18 : 17 }}>{title}</Text>
        {/* On a phone the tip's 44 px box reaches past the line and takes no room of its own. */}
        {!!info && <View style={{ marginVertical: compact ? -12 : 0 }}><HintIcon hint={hint} text={info} theme={theme} compact={compact} icon="Info" label={tr("settings.rows.about", { title })} /></View>}
      </View>
      {!!info && <HintBubble hint={hint} text={info} theme={theme} />}
    </View>
    <View style={{ gap: 12 }}>{children}</View>
  </View>;
}

/**
 * Every row draws its own line on top; the card hides the first one's, so a row that draws nothing leaves no gap. The
 * card is Paseo's (one-rail-for-every-row): it draws no frame of its own inside a host's card, and Paseo's own rows keep
 * their distance to the edge only in it.
 */
export function RowsCard({ theme, children, testID, none }: { theme: Theme; children: ReactNode; testID?: string; /** Said when no row draws anything; null while that isn't known. */ none?: string | null }) {
  const c = theme.colors;
  // Each row decides for itself whether it is here, so only the drawn height says that none is.
  const [empty, setEmpty] = useState(false);
  return <SettingsCard testID={testID}><View style={{ overflow: "hidden" }}><View testID="follow-up-rows" style={{ marginTop: -1 }} onLayout={none === undefined ? undefined : e => setEmpty(e.nativeEvent.layout.height < 1)}>{children}</View>
    {empty && !!none && <Text style={[text(c, false).meta, { padding: 16 }]}>{none}</Text>}
  </View></SettingsCard>;
}

/** As Paseo's own setting rows, which stand between these. */
const rowTitle = (t: ReturnType<typeof text>) => [t.label, { fontSize: 14, fontWeight: "400" as const }];
const pad = (compact: boolean) => ({ paddingHorizontal: 16, paddingVertical: compact ? 12 : 10 }) as const;

export type RowTone = "ok" | "warn" | "bad" | null;
type RowProps = Look & { title: string; /** Its mark, 28 wide. */ mark?: ReactNode; /** What is so now, or what it gives. */ line?: ReactNode; /** A dot before the line: it works, or it needs you. */ tone?: RowTone;
  controls?: ReactNode; /** Two buttons: on a phone they get their own line. */ wide?: boolean; /** Keeps the chevron's room, so a list's switches line up. */ slot?: boolean; testID?: string;
  /** A screen reader hears the title and the line when they change. */ live?: boolean; /** Under the line, never read out on its own. */ after?: string | null };

function RowHead({ theme, compact, title, mark, line, tone, controls, wide, slot, testID, live, after, open, onToggle, opener }: RowProps & { open?: boolean; onToggle?: () => void; opener?: ReactNode }) {
  const c = theme.colors; const t = text(c, compact); const tr = useText();
  const under = compact && wide && !!controls;
  const color = tone === "warn" ? c.statusWarning : tone === "bad" ? c.statusDanger : c.statusSuccess;
  const words = <>
    {mark && <View style={{ width: 28, height: 28, borderRadius: 7, backgroundColor: c.surface2, alignItems: "center", justifyContent: "center" }}>{mark}</View>}
    <View style={{ flex: 1, minWidth: 0, gap: 1 }}><View accessibilityLiveRegion={live ? "polite" : undefined} style={{ gap: 1 }}>
      <Text style={rowTitle(t)}>{title}</Text>
      {!!line && <View style={{ flexDirection: "row", gap: 6 }}>
        {tone && <View style={{ width: 7, height: 7, borderRadius: 4, marginTop: ((t.meta.lineHeight ?? 16) - 7) / 2, backgroundColor: color }} />}
        <Text style={[t.meta, { flex: 1, minWidth: 0 }, tone === "warn" || tone === "bad" ? { color: readable(color, c) } : null]}>{line}</Text>
      </View>}
    </View>{!!after && <Text style={t.meta}>{after}</Text>}</View>
  </>;
  const row = { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 12 } as const;
  return <View testID={testID} style={[pad(compact), { borderTopWidth: 1, borderTopColor: c.border, gap: 10 }]}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: compact ? 6 : 10 }}>
      {/* The words open it too; the chevron is the one button a keyboard or a screen reader meets. */}
      {onToggle ? <Pressable accessible={false} {...({ tabIndex: -1 } as object)} onPress={onToggle} style={row}>{words}</Pressable> : <View style={row}>{words}</View>}
      {!under && !!controls && <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>{controls}</View>}
      {slot && <View style={{ width: compact ? 44 : 28 }} />}
      {!open && !!opener && <View>{opener}</View>}
      {onToggle && !(opener && !open) && <IconButton theme={theme} compact={compact} icon={open ? "ChevronUp" : "ChevronDown"} expanded={open} label={tr(open ? "settings.rows.hide" : "settings.rows.show", { name: title })} onPress={onToggle} />}
    </View>
    {under && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>{controls}</View>}
  </View>;
}

export const Row = (p: RowProps) => <RowHead {...p} />;

/** A row whose own options open under it; open or closed is kept per device, like every fold. `opener`: a button that says what is inside (Set up), in the chevron's place while it's closed. */
export function OpenRow({ id, children, startOpen = false, closed = false, ...p }: RowProps & { id: string; startOpen?: boolean; /** Nothing to set inside while it is off: one row, no chevron. */ closed?: boolean; opener?: ReactNode; children: ReactNode }) {
  const { open, toggle } = useFold(id, startOpen);
  if (closed) return <RowHead {...p} slot />;
  return <><RowHead {...p} open={open} onToggle={toggle} />{open && children}</>;
}

/** One option of the row above it. `below`: a control that needs the whole width. */
export function SubRow({ theme, compact, label, hint, children, below, testID, lead = false, slot = false }: Look & { label: string; hint?: ReactNode; children?: ReactNode; below?: ReactNode; testID?: string;
  /** For Settings search alone: the fold it sits in, where that row's id is data. */ fold?: string; /** Kept out of search: one thing's own row (a person's messages), not a setting. */ unlisted?: boolean; /** A row of its own, not one under another. */ lead?: boolean; /** As a row's. */ slot?: boolean }) {
  const c = theme.colors; const t = text(c, compact);
  return <View {...(lead ? null : UNDER)} testID={testID} style={[pad(compact), { borderTopWidth: 1, borderTopColor: c.border, gap: 8 }, lead ? null : { paddingLeft: compact ? 24 : 56 }]}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: compact ? 6 : 10 }}>
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}><Text style={rowTitle(t)}>{label}</Text>{!!hint && <Text style={t.meta}>{hint}</Text>}</View>
      {children}
      {slot && <View style={{ width: compact ? 44 : 28 }} />}
    </View>
    {below}
  </View>;
}

/** An option that is on or off. */
export const SwitchRow = ({ value, onChange, disabled, ...p }: Omit<Parameters<typeof SubRow>[0], "children"> & { value: boolean; onChange: (on: boolean) => void; disabled?: boolean }) =>
  <SubRow {...p}><Switch theme={p.theme} compact={p.compact} label="" accessibilityLabel={p.label} value={value} disabled={disabled} onChange={onChange} /></SubRow>;

/** One of Paseo's own setting rows in the card, with the line every row draws. */
export function Lined({ theme, sub = false, compact, children }: Look & { sub?: boolean; children: ReactNode; /** As SubRow's. */ fold?: string }) {
  return <View {...(sub ? UNDER : null)} style={{ borderTopWidth: 1, borderTopColor: theme.colors.border, paddingLeft: sub ? compact ? 8 : 40 : 0 }}>{children}</View>;
}

/** Anything else under a row, at its options' indent. */
export function SubBody({ theme, compact, children, testID, plain = false }: Look & { children: ReactNode; testID?: string; /** Rows of their own, not under another. */ plain?: boolean }) {
  return <View {...(plain ? null : UNDER)} testID={testID} style={[pad(compact), { borderTopWidth: 1, borderTopColor: theme.colors.border, gap: 10 }, plain ? { paddingVertical: 0 } : { paddingLeft: compact ? 24 : 56 }]}>{children}</View>;
}

/** What few people change: `title` names what is inside, `changed` how many of them aren't as they came. */
export function MoreRow({ theme, compact, id, title, changed = 0, warn = false, sub = false, flat = false, children }: Look & { id: string; title: string; changed?: number; /** The title says something is wrong. */ warn?: boolean; /** Under another row, at its options' indent. */ sub?: boolean; /** Its rows stand there without the fold. */ flat?: boolean; children: ReactNode }) {
  const c = theme.colors; const t = text(c, compact); const tr = useText();
  const { open, toggle } = useFold(id, false);
  if (flat) return <>{children}</>;
  const news = changed ? tr("settings.rows.changed", { count: changed }) : null;
  return <View {...(sub ? UNDER : null)} style={{ borderTopWidth: 1, borderTopColor: c.border }}>
    <FoldButton open={open} onToggle={toggle} label={news ? `${title}, ${news}` : title} theme={theme} chevron="end"
      style={(hovered, pressed) => [pad(compact), { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44, backgroundColor: pressed || hovered ? c.surface2 : "transparent" }, sub && { paddingLeft: compact ? 24 : 56 }]}>
      <Text style={[t.meta, { flex: 1, minWidth: 0 }, warn && { color: readable(c.statusWarning, c) }]}>{title}</Text>
      {news && <Text style={[t.meta, { color: c.foreground, fontWeight: "600" }]}>{news}</Text>}
    </FoldButton>
    {open && children}
  </View>;
}

/** A labelled row of on/off chips (checkboxes): at least one stays on, unless `none` allows it. 44 px on a phone. */
export function ChipGroup({ label, options, value, onChange, theme, compact, none = false }: { label: string; options: { value: string; label: string }[]; value: readonly string[]; onChange: (v: string[]) => void; theme: Theme; compact: boolean; none?: boolean }) {
  const c = theme.colors;
  return <View role="group" aria-label={label} style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {options.map(choice => {
        const on = value.includes(choice.value);
        const last = !none && on && value.length === 1;
        return <Pressable key={choice.value} accessibilityRole="checkbox" accessibilityState={{ checked: on, disabled: last }} aria-checked={on} accessibilityLabel={choice.label} disabled={last}
          onPress={() => onChange(on ? value.filter(x => x !== choice.value) : options.map(x => x.value).filter(x => x === choice.value || value.includes(x)))}
          style={state => ({ minWidth: compact ? 44 : 40, minHeight: compact ? 44 : 30, paddingHorizontal: 10, borderRadius: 6, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, borderWidth: 1,
            borderColor: on ? withAlpha(c.accent, 0.55) : c.border, backgroundColor: on ? withAlpha(c.accent, 0.1) : (state as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
          {on && <Icon name="Check" size={12} color={c.foreground} />}
          <Text style={{ color: on ? c.foreground : c.foregroundMuted, fontSize: 13, fontWeight: "500" }}>{choice.label}</Text>
        </Pressable>;
      })}
    </View>;
}

/** The last row of a list: a plus that opens what adds to it. `children` gets a way to close it once something was added. */
export function AddRow({ theme, compact, id, label, children }: Look & { id: string; label: string; children: (done: () => void) => ReactNode }) {
  const c = theme.colors; const t = text(c, compact);
  const { open, toggle } = useFold(id, false);
  return <View style={{ borderTopWidth: 1, borderTopColor: c.border }}>
    <FoldButton open={open} onToggle={toggle} label={label} theme={theme} chevron="end"
      style={(hovered, pressed) => [pad(compact), { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44, backgroundColor: pressed || hovered ? c.surface2 : "transparent" }]}>
      <Icon name="Plus" size={14} color={c.foregroundMuted} />
      <Text style={[t.meta, { flex: 1, minWidth: 0 }]}>{label}</Text>
    </FoldButton>
    {open && children(toggle)}
  </View>;
}
