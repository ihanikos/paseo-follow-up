/** The ways to a PR's own page, each its site's mark and one press (`prSites`): in the PR page's head and a review session's. */
import { Platform, View } from "react-native";
import { IconButton, type Theme } from "./kit";
import { BRAND_ICONS } from "./brand-icons";
import { useText } from "./i18n";
import type { prSites } from "../shared/forge";

/** Drawings of ours: the host's lucide has no brand (its "Github" draws nothing, and says nothing). GitLab keeps the plain way out. */
const MARK: Record<string, typeof BRAND_ICONS.graphite> = { Graphite: BRAND_ICONS.graphite, GitHub: BRAND_ICONS.github };

export function PrSites({ theme, compact, sites, openLink, inline = false }: { theme: Theme; compact: boolean; sites: ReturnType<typeof prSites>; openLink: (url: string) => void; /** In a line of small text, whose height stays its own. */ inline?: boolean }) {
  const tr = useText();
  return <View style={{ flexDirection: "row", marginVertical: inline ? compact ? -14 : -6 : 0 }}>
    {sites.map(({ site, url }, i) => <IconButton key={site} theme={theme} compact={compact} role="link" icon={MARK[site] ?? "ExternalLink"} label={`${tr("prs.files.openOn", { site })}${compact || Platform.OS !== "web" ? "" : i ? " (⇧O)" : " (O)"}`} onPress={() => openLink(url)} />)}
  </View>;
}
