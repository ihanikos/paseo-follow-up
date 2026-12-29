import type { ReactNode } from "react";
import { View, type ViewProps } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { focusRing, type Theme } from "./kit";
import { RevealScope } from "./dismiss";
import { ItemReplyForm, ItemReplyLink, type ItemReplyOf } from "./item-reply";
import { Pressable, Text } from "./text";
import { withAlpha } from "./theme";

/**
 * A row in Needs you that stands for a list (nothing-opens-itself-in-needs-you): the archive review, the old asks, a fresh
 * install's backlog. It is
 * a workspace row's height, an icon, a title and one short line; a press opens the list under it and closes it again.
 * `children`: what sits at its end, on the same line (a button, the x).
 */
export function NeedsRow({ theme, compact, stacked, icon, color, title, line, open, onPress, testID, lines = 1, children }: {
  theme: Theme; compact: boolean; /** Title over line (phones, the sidebar). */ stacked: boolean;
  icon: string; color: string; title: string; line?: string | null; open: boolean; onPress: () => void; testID?: string; /** Lines the second line may take. */ lines?: number; children?: ReactNode;
}) {
  const c = theme.colors, over = compact || stacked;
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingRight: compact || !stacked ? 16 : 8 }}>
    <Pressable testID={testID} accessibilityRole="button" aria-expanded={open} accessibilityState={{ expanded: open }} accessibilityLabel={line ? `${title} · ${line}` : title} onPress={onPress}
      style={(s: { hovered?: boolean; pressed?: boolean; focused?: boolean }) => ({ ...focusRing(s.focused, c, true), flex: 1, minWidth: 0, flexDirection: "row", alignItems: over ? "flex-start" : "center", gap: compact || !stacked ? 10 : 8,
        minHeight: compact ? 56 : over ? 36 : 38, paddingLeft: compact ? 14 : stacked ? 8 : 16, paddingVertical: compact ? 12 : over ? 6 : 0, backgroundColor: s.pressed ? c.surface2 : s.hovered ? c.surface1 : "transparent" })}>
      <View style={{ width: compact ? 18 : 16, alignItems: "center", paddingTop: compact ? 2 : over ? 1 : 0 }}><Icon name={icon} size={compact ? 17 : 15} color={color} /></View>
      <View style={{ flex: 1, minWidth: 0, ...(over ? { gap: 2 } : { flexDirection: "row", alignItems: "center", gap: 8 }) }}>
        <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: compact ? 15 : 13, lineHeight: compact ? 20 : 18, fontWeight: "500" }}>{title}</Text>
        {!!line && <Text numberOfLines={over ? lines : 1} style={{ ...(over ? {} : { flex: 1, minWidth: 0 }), color: c.foregroundMuted, fontSize: compact ? 13 : 12, lineHeight: compact ? 18 : 16 }}>{line}</Text>}
      </View>
      <View style={{ paddingTop: over ? 2 : 0 }}><Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={c.foregroundMuted} /></View>
    </Pressable>
    {children}
  </View>;
}

/**
 * One ask with no workspace row (another plugin's item, a secret, a raised issue): its glyph and edge in its tone, its
 * title, what it says, its button, Reply, its age and the x. Stacked, each on its own line; else on one.
 */
export function NeedsAsk({ theme, compact, stacked, narrow = compact, tone, icon, label, title, titleLines = 2, when, x, button, reply, wide, children, onLayout }: {
  theme: Theme; compact: boolean; /** Title, words and button on their own lines. */ stacked: boolean; /** The sidebar's insets. */ narrow?: boolean;
  tone: string; icon: string; label: string; title: string; /** Lines the title may take, stacked. */ titleLines?: number; when: string; x: ReactNode; button: ReactNode; reply: ItemReplyOf | null;
  /** The title and words on one line, not stacked. */ wide: ReactNode; /** The words under the title, stacked. */ children: ReactNode; onLayout?: ViewProps["onLayout"];
}) {
  const c = theme.colors;
  const say = reply && <ItemReplyLink reply={reply} theme={theme} compact={compact} />;
  const time = <Text style={{ color: c.foregroundMuted, fontSize: 12, paddingTop: stacked ? 2 : 0, fontVariant: ["tabular-nums"] }}>{when}</Text>;
  return <RevealScope accessibilityLabel={label} onLayout={onLayout}
    style={{ paddingLeft: compact ? 14 : narrow ? 12 : 16, paddingRight: narrow && !compact ? 12 : 16, paddingVertical: compact ? 12 : stacked ? 8 : 5,
      borderLeftWidth: 2, borderLeftColor: withAlpha(tone, 0.9), ...(compact ? { borderBottomWidth: 1, borderBottomColor: withAlpha(c.border, 0.6) } : {}) }}>
    <View style={{ flexDirection: "row", alignItems: stacked ? "flex-start" : "center", gap: 10, minHeight: compact ? 32 : 36 }}>
      <View style={{ width: compact ? 18 : 16, alignItems: "center", paddingTop: compact ? 2 : 0 }}><Icon name={icon} size={compact ? 17 : 15} color={tone} /></View>
      {stacked ? <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
          <Text numberOfLines={titleLines} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: compact ? 15 : 13, lineHeight: compact ? 20 : 18, fontWeight: "500" }}>{title}</Text>
          {time}
        </View>
        {children}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: compact ? 6 : 2 }}>
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 6 }}>{button}{say}</View>
          {x}
        </View>
      </View> : <>
        {wide}
        {say}
        {button}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>{time}{x}</View>
      </>}
    </View>
    {reply && <View style={{ paddingLeft: compact ? 28 : 26 }}><ItemReplyForm reply={reply} theme={theme} compact={compact} style={{ marginTop: 10, marginBottom: 4 }} /></View>}
  </RevealScope>;
}
