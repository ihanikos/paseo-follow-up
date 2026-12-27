import { useRef } from "react";
import { Image, Platform, View } from "react-native";
import { useRoutedRpc as useRpc } from "./fleet";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { installRecommendedRpc, worksWellRpc } from "../shared/contracts";
import { recommendedById, worksWellCards, worksWellLine, worksWellPolls, type WorksWellPlugin, type WorksWellView } from "../shared/works-well";
import { Button, IconButton, errorText, text, type Theme } from "./kit";
import { useText } from "./i18n";
import { openLink } from "./open-link";
import { SkeletonText, Spinner, skeletonColor } from "./motion";
import { Text } from "./text";
import { raised } from "./theme";
import { OpenRow, Row, RowsCard, SubBody } from "./settings-rows";

/**
 * Works well with (`works-well-with-is-optional`, shared/works-well.ts): the list on setup's last step, and the rows in
 * Settings → Connections. A row per recommended plugin that isn't installed: its icon and name, what it adds with
 * Follow-up, its state, and Install (Paseo's own plugin install) or the command. A plugin already installed when the
 * list opened never shows; one installed from here reads Installed until the page closes.
 *
 * Read when it mounts, never on a timer, except every 2 s while an install it started runs, and a few times while
 * Paseo's plugin list reads unknown (a slow first read fills in on the next).
 */

export const worksWellKey = ["follow-up", "works-well"];
const POLL_MS = 2_000;
const mono = Platform.OS === "ios" ? "Menlo" : "ui-monospace, SFMono-Regular, Menlo, monospace";

/** Reads in a row that came back `unknown` (worksWellPolls bounds the re-reads). */
let unknownReads = 0;

export function useWorksWell() {
  const read = useRpc(worksWellRpc);
  return useQuery({
    queryKey: worksWellKey, staleTime: 0, refetchOnWindowFocus: true, retry: false,
    queryFn: async () => { const v = await read({}); unknownReads = v.checking || v.plugins.some(p => p.state === "unknown") ? unknownReads + 1 : 0; return v; },
    refetchInterval: q => worksWellPolls(q.state.data as WorksWellView | undefined, unknownReads) ? POLL_MS : false,
  });
}

/** The ids installed from this mount: absent or installing when first seen, so their Installed state stays in view. */
function useInstalledHere(view: WorksWellView | undefined): Set<string> {
  const seen = useRef(new Set<string>());
  for (const p of view?.plugins ?? []) if (p.state === "absent" || p.state === "installing") seen.current.add(p.id);
  return seen.current;
}

/** Where this Paseo can't install for Follow-up: the command, with Copy. */
export function InstallCommand({ theme, compact, command }: { theme: Theme; compact: boolean; command: string }) {
  const c = theme.colors; const tr = useText(); const toast = useToast();
  const copy = () => { void copyText(command).then(() => toast.show(tr("onboarding.worksWell.copied"), { variant: "success" }), () => toast.error(tr("onboarding.worksWell.copyFailed"))); };
  return <View style={{ gap: 4 }}>
    <Text style={text(c, compact).meta}>{tr("onboarding.worksWell.runCommand")}</Text>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", maxWidth: "100%", paddingLeft: 10, borderRadius: 6, backgroundColor: c.surface2 }}>
      <Text selectable numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: mono }}>{command}</Text>
      <IconButton theme={theme} compact={compact} icon="Copy" label={tr("onboarding.worksWell.copy", { command })} onPress={copy} />
    </View>
  </View>;
}

/** Setup's list: a row per plugin to show, framed like its other panels. Draws nothing once there is none. */
export function WorksWellList({ theme, compact }: { theme: Theme; compact: boolean }) {
  const c = theme.colors; const t = text(c, compact); const tr = useText();
  const state = useWorksWell();
  const here = useInstalledHere(state.data);
  const cards = worksWellCards(state.data, here);
  if (state.isPending) return <View style={{ ...raised(c), borderRadius: 10, backgroundColor: c.surface1, padding: 16 }}>
    <SkeletonText lines={2} lineHeight={t.meta.lineHeight} color={skeletonColor(c)} widths={["38%", "86%"]} label={tr("onboarding.worksWell.checking")} />
  </View>;
  if (state.error) return <Text accessibilityRole="alert" style={[t.meta, { color: c.statusDanger }]}>{errorText(state.error)}</Text>;
  if (!cards.length) return null;
  return <RowsCard theme={theme}><WorksWellRows theme={theme} compact={compact} only={cards} /></RowsCard>;
}

/** A row each, Install on it; one that is there already says so. `only`: setup's, without those. */
export function WorksWellRows({ theme, compact, only }: { theme: Theme; compact: boolean; only?: readonly WorksWellPlugin[] }) {
  const c = theme.colors; const tr = useText(); const toast = useToast();
  const state = useWorksWell(); const cache = useQueryClient();
  const act = useRpc(installRecommendedRpc);
  const install = useMutation({ mutationFn: (pluginId: string) => act({ pluginId: pluginId as never }), onSuccess: v => cache.setQueryData(worksWellKey, v), onError: e => toast.error(errorText(e)) });
  const look = { theme, compact };
  return <>{(only ?? state.data?.plugins)?.map(p => {
    const info = recommendedById(p.id), said = worksWellLine(p, tr), busy = p.state === "installing" || install.isPending && install.variables === p.id;
    const head = { ...look, title: p.name, mark: <>
      <Icon name={info?.icon ?? "Puzzle"} size={15} color={c.foreground} />
      {info && <Image accessibilityIgnoresInvertColors source={{ uri: info.image }} style={{ position: "absolute", width: 28, height: 28, borderRadius: 7 }} />}
    </>, line: said?.text ?? (info ? [tr(info.lineKey), info.by && tr("onboarding.worksWell.by", { name: info.by })].filter(Boolean).join(" · ") : p.line), tone: said?.tone === "success" ? "ok" as const : said?.tone === "warning" ? "warn" as const : null };
    if (p.state !== "absent" || !info) return <Row key={p.id} {...head} controls={busy && <Spinner color={c.foregroundMuted} size={14} />} />;
    const source = <Button {...look} kind="ghost" icon="ExternalLink" title={tr("onboarding.worksWell.source")} accessibilityLabel={tr("onboarding.worksWell.sourceLabel", { name: p.name })} onPress={() => { void openLink(info.url).catch(() => undefined); }} />;
    return state.data!.canInstall ? <Row key={p.id} {...head} wide controls={<>{source}<Button {...look} icon="Download" title={tr("onboarding.worksWell.install")} loading={busy} accessibilityLabel={`${tr("onboarding.worksWell.install")} ${p.name}`} accessibilityHint={tr("onboarding.worksWell.installHint", { name: p.name })} onPress={() => install.mutate(p.id)} /></>} />
      : <OpenRow key={p.id} id={`brief.plugin:${p.id}`} {...head}><SubBody {...look}><InstallCommand {...look} command={info.command} />{source}</SubBody></OpenRow>;
  })}</>;
}
