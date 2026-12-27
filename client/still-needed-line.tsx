import type { ReactNode } from "react";
import { View } from "react-native";
import type { Theme } from "./kit";
import { Text } from "./text";
import { withAlpha } from "./theme";

/** One line of the opened row: a task, an old ask or a close, with what it can be answered with. `below`: a phone reads the body before its buttons. */
export function Line({ c, compact, stacked, first, label, title, meta, acts, below, children }: { c: Theme["colors"]; compact: boolean; stacked: boolean; first: boolean; label: string; title: ReactNode; meta: string; acts: ReactNode; below?: boolean; children?: ReactNode }) {
  const small = { color: c.foregroundMuted, fontSize: 12, lineHeight: 16 };
  const act = <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 6, rowGap: 4 }}>{acts}</View>;
  return <View accessibilityLabel={label} style={{ paddingVertical: compact ? 10 : 6, gap: below ? 8 : 0, ...(first ? {} : { borderTopWidth: 1, borderTopColor: withAlpha(c.border, 0.5) }) }}>
    <View style={{ flexDirection: stacked ? "column" : "row", alignItems: stacked ? "stretch" : "center", gap: stacked ? 6 : 10 }}>
      <View style={{ flex: stacked ? undefined : 1, minWidth: 0, gap: 1 }}>
        {typeof title === "string" ? <Text numberOfLines={2} style={{ color: c.foreground, fontSize: compact ? 14 : 13, lineHeight: compact ? 19 : 17 }}>{title}</Text> : title}
        <Text style={small}>{meta}</Text>
      </View>
      {!(stacked && below) && act}
    </View>
    {children}
    {stacked && below && act}
  </View>;
}
