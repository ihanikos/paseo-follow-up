/** The ways to a PR's own page, by name and one press each (`prSites`): in the PR page's head and a review session's. */
import { View } from "react-native";
import { Pressable, Text } from "./text";
import { focusRing, type Theme } from "./kit";
import type { prSites } from "../shared/forge";

export function PrSites({ theme, compact, sites, openLink }: { theme: Theme; compact: boolean; sites: ReturnType<typeof prSites>; openLink: (url: string) => void }) {
  const c = theme.colors;
  return <View style={{ flexDirection: "row", gap: 12 }}>
    {sites.map(({ site, url }) => <Pressable key={site} accessibilityRole="link" accessibilityLabel={`Open on ${site}`} hitSlop={compact ? { top: 14, bottom: 14, left: 6, right: 6 } : 4} onPress={() => openLink(url)}
      style={s => focusRing(!!(s as { focused?: boolean }).focused, c, true)}>
      <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16, textDecorationLine: "underline" }}>{site}</Text>
    </Pressable>)}
  </View>;
}
