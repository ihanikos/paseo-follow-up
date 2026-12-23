// an-ask-shows-its-links: inside this, every RichText links what the ask names ("acme-sandbox #83, #84"), from the
// workspace's PRs and the ask's own links; a number two repositories share links nowhere. And the chips for what an ask
// links without naming it.
import { useMemo, type ReactNode } from "react";
import { View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { linkablePrs, type SettledPr } from "../shared/lite-list";
import type { ListPr } from "../shared/list";
import { askPrs } from "../shared/presentation";
import { useText } from "./i18n";
import { useOpenLink } from "./open-link";
import { PrLinksProvider, RichText } from "./rich-text";
import { PrHover, pressLink } from "./pr-link";
import { Pressable } from "./text";
import type { Colors } from "./theme";

type Holder = { prs: readonly ListPr[]; settledPrs?: readonly SettledPr[] };
export function useAskPrs(w: Holder, links: readonly { url?: string | null }[] | undefined) {
  return useMemo(() => askPrs(linkablePrs(w) as readonly ListPr[], links ?? []), [w.prs, w.settledPrs, links]);
}

export function AskRefs({ workspace, links, children }: { workspace: Holder; links: readonly { url?: string | null }[] | undefined; children: ReactNode }) {
  return <PrLinksProvider prs={useAskPrs(workspace, links)}>{children}</PrLinksProvider>;
}

/** The PRs and issues an ask links without naming them: one chip each, its repository's name included. */
export function ChangeChips({ links, c, compact }: { links: readonly { url?: string; label?: string }[]; c: Colors; compact: boolean }) {
  const open = useOpenLink(), tr = useText();
  if (!links.length) return null;
  return <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
    {links.map(l => <PrHover key={l.url} url={l.url!} browser={() => open(l.url!)}><Pressable accessibilityRole="link" accessibilityLabel={tr("app.kit.openPr", { reference: l.label ?? l.url! })} onPress={e => pressLink(l.url!, () => open(l.url!), e)} hitSlop={compact ? 10 : 4}
      style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 8, minHeight: compact ? 32 : 24, borderRadius: 6, backgroundColor: c.surface2 }}>
      <Icon name="ExternalLink" size={12} color={c.foregroundMuted} />
      <RichText plain numberOfLines={1} style={{ color: c.foreground, fontSize: 12, lineHeight: 16, fontWeight: "500", maxWidth: 260 }}>{l.label}</RichText>
    </Pressable></PrHover>)}
  </View>;
}
