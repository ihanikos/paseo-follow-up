import { Image, Platform, View } from "react-native";
import { useRoutedRpc as useRpc } from "./fleet";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { sendToPaseoRpc, setUpSendToPaseoRpc } from "../shared/contracts";
import { PAIRING_STEPS, SEND_TO_PASEO_COMMAND, SEND_TO_PASEO_EXTENSION_URL, SEND_TO_PASEO_IMAGE, SEND_TO_PASEO_PITCH, SEND_TO_PASEO_REPO_URL, sendToPaseoLine, sendToPaseoNext, sendToPaseoSteps, type SendToPaseoView, type StepMark } from "../shared/send-to-paseo";
import { Button, errorText, text, type Theme } from "./kit";
import { openLink } from "./open-link";
import { SkeletonText, Spinner, skeletonColor } from "./motion";
import { Text } from "./text";
import { useText } from "./i18n";
import { openFold } from "./fold";
import { InstallCommand } from "./works-well";
import { OpenRow, SubBody } from "./settings-rows";
import { isLight, raised, type Colors } from "./theme";

/**
 * Send to Paseo on the pull request (invariant 260, shared/send-to-paseo.ts): one card, the same in setup's last group
 * and in Settings → Connections → Works well with. What it gives in one line, one picture, then two steps, each
 * with its own detected state: the plugin (one-click Install, or Turn on), then the Chrome extension and pairing.
 * Once it works, Settings shows only the quiet Working line.
 *
 * The check is cheap and runs only while the card is on screen: every 5 s until it works (a pairing done in Chrome
 * shows up on its own), then never again until the card is opened again.
 */

export const sendToPaseoKey = ["follow-up", "send-to-paseo"];
const POLL_MS = 5_000;

/** `cachedOnly`: what the card last read, never a read of its own (setup's done page). */
export function useSendToPaseo({ cachedOnly = false }: { cachedOnly?: boolean } = {}) {
  const read = useRpc(sendToPaseoRpc);
  return useQuery({
    queryKey: sendToPaseoKey, queryFn: () => read({}), enabled: !cachedOnly, staleTime: 0, refetchOnWindowFocus: !cachedOnly, retry: false,
    refetchInterval: q => (q.state.data as SendToPaseoView | undefined)?.state === "working" ? false : POLL_MS,
  });
}

const mono = Platform.OS === "ios" ? "Menlo" : "ui-monospace, SFMono-Regular, Menlo, monospace";

/** The status line: a dot, or a spinner while something is under way, and the words. */
export function SendToPaseoStatus({ theme, view, busy }: { theme: Theme; view: SendToPaseoView | undefined; busy?: boolean }) {
  const c = theme.colors; const t = text(c);
  const line = view ? sendToPaseoLine(view) : null;
  const spinning = busy || !view || view.state === "installing" || view.state === "checking";
  const color = line?.tone === "success" ? c.statusSuccess : line?.tone === "warning" ? c.statusWarning : c.foregroundMuted;
  return <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
    {spinning ? <Spinner color={c.foregroundMuted} size={14} /> : <Icon name={line?.tone === "success" ? "CircleCheck" : line?.tone === "warning" ? "CircleAlert" : "CircleDashed"} size={14} color={color} />}
    {/* Not read yet: the line's shape beside the spinner, never "Checking…" (invariant 819). */}
    {line ? <Text style={[t.meta, { flex: 1, color: line.tone === "success" ? c.foreground : t.meta.color }]}>{line.text}</Text> : <View style={{ flex: 1 }}><SkeletonText lines={1} lineHeight={t.meta.lineHeight} color={skeletonColor(c)} widths={["40%"]} label="Checking what is installed" /></View>}
  </View>;
}

function Mark({ c, mark, n }: { c: Colors; mark: StepMark; n: number }) {
  if (mark === "done") return <View style={{ width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: c.statusSuccess }}><Icon name="Check" size={12} color={c.surface0} /></View>;
  return <View style={{ width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: mark === "now" ? c.foreground : c.border }}>
    <Text style={{ color: mark === "now" ? c.foreground : c.foregroundMuted, fontSize: 11, lineHeight: 14, fontWeight: "600" }}>{n}</Text>
  </View>;
}

function Step({ theme, compact, n, mark, title, line, first, children }: { theme: Theme; compact: boolean; n: number; mark: StepMark; title: string; line: string; first?: boolean; children?: React.ReactNode }) {
  const c = theme.colors; const t = text(c, compact);
  return <View style={{ flexDirection: "row", gap: 12, paddingHorizontal: compact ? 14 : 16, paddingVertical: 12, borderTopWidth: first ? 0 : 1, borderTopColor: c.border }}>
    <View style={{ paddingTop: 1 }}><Mark c={c} mark={mark} n={n} /></View>
    <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
      <View style={{ gap: 2 }}>
        <Text style={[t.label, mark === "later" ? { color: c.foregroundMuted } : null]}>{title}</Text>
        <Text style={t.meta}>{line}</Text>
      </View>
      {children}
    </View>
  </View>;
}

/** The picture: Follow-up's state on a GitHub PR (synthetic data), in the theme's own variant. */
function Picture({ c, compact }: { c: Colors; compact: boolean }) {
  const img = SEND_TO_PASEO_IMAGE;
  return <View style={{ borderRadius: 8, overflow: "hidden", borderWidth: 1, borderColor: c.border, backgroundColor: c.surface2, maxWidth: compact ? undefined : 420, width: "100%", alignSelf: "center" }}>
    <Image accessibilityLabel={img.alt} source={{ uri: isLight(c) ? img.light : img.dark }} resizeMode="contain" style={{ width: "100%", aspectRatio: img.width / img.height }} />
  </View>;
}

/**
 * The card. `quiet` (Settings): once it works, only the Working line. `picture` off where space is tight. `pitch` off
 * where the page already says what it is (setup's own page). `framed`
 * draws the panel's own background (setup); Settings passes false and sits in its own card.
 */
export function SendToPaseoCard({ theme, compact, quiet = false, picture = true, pitch = true }: { theme: Theme; compact: boolean; quiet?: boolean; picture?: boolean; pitch?: boolean }) {
  const c = theme.colors; const t = text(c, compact); const toast = useToast();
  const state = useSendToPaseo(); const cache = useQueryClient();
  const act = useRpc(setUpSendToPaseoRpc); const read = useRpc(sendToPaseoRpc);
  const run = useMutation({ mutationFn: (action: "install" | "turn-on") => act({ action }), onSuccess: v => cache.setQueryData(sendToPaseoKey, v), onError: e => toast.error(errorText(e)) });
  const again = useMutation({ mutationFn: () => read({ fresh: true }), onSuccess: v => cache.setQueryData(sendToPaseoKey, v), onError: e => toast.error(errorText(e)) });
  const view = state.data;
  const open = (url: string) => { void openLink(url).catch(() => toast.error("Couldn't open the link here")); };
  if (quiet && view?.state === "working") return <View style={{ gap: 8 }}>
    <SendToPaseoStatus theme={theme} view={view} />
    <Text style={t.meta}>{SEND_TO_PASEO_PITCH}</Text>
  </View>;
  const steps = view ? sendToPaseoSteps(view) : { plugin: "later" as StepMark, extension: "later" as StepMark };
  const pluginLine = view?.state === "off" ? (view.disabled ? "Installed, turned off in Paseo." : view.detail ?? "Installed, not running.")
    : steps.plugin === "done" ? "Installed and running." : "A small Paseo plugin the Chrome extension talks to.";
  return <View style={{ gap: 12 }}>
    {picture && <Picture c={c} compact={compact} />}
    {pitch && <Text style={[t.body, { color: c.foreground }]}>{SEND_TO_PASEO_PITCH}</Text>}
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <View style={{ flex: 1 }}><SendToPaseoStatus theme={theme} view={view} busy={again.isPending} /></View>
      {view?.state !== "working" && <Button theme={theme} compact={compact} kind="ghost" icon="RefreshCw" title="Check again" disabled={again.isPending || run.isPending} onPress={() => again.mutate()} />}
    </View>
    {view && <Text style={[t.meta, { color: c.foreground }]}>{sendToPaseoNext(view)}</Text>}
    {state.error && <Text accessibilityRole="alert" style={[t.meta, { color: c.statusDanger }]}>{errorText(state.error)}</Text>}
    <View style={{ ...raised(c), borderRadius: 10, backgroundColor: c.surface1, overflow: "hidden" }}>
      <Step first theme={theme} compact={compact} n={1} mark={steps.plugin} title="Paseo plugin" line={pluginLine}>
        {view?.state === "absent" && (view.canInstall
          ? <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <Button theme={theme} compact={compact} kind="primary" icon="Download" title="Install" loading={run.isPending} accessibilityHint="Paseo installs send-to-paseo from npm and starts it. No restart." onPress={() => run.mutate("install")} />
            <Button theme={theme} compact={compact} kind="ghost" icon="ExternalLink" title="Source" accessibilityLabel="Send to Paseo's source on GitHub" onPress={() => open(SEND_TO_PASEO_REPO_URL)} />
          </View>
          : <InstallCommand theme={theme} compact={compact} command={SEND_TO_PASEO_COMMAND} />)}
        {view?.state === "absent" && view.canInstall && <Text style={t.meta}>Or run <Text style={{ fontFamily: mono, color: c.foreground }}>{SEND_TO_PASEO_COMMAND}</Text> on the computer running Paseo.</Text>}
        {view?.state === "off" && view.disabled && <View style={{ flexDirection: "row" }}><Button theme={theme} compact={compact} kind="primary" icon="Power" title="Turn on" loading={run.isPending} onPress={() => run.mutate("turn-on")} /></View>}
      </Step>
      <Step theme={theme} compact={compact} n={2} mark={steps.extension} title="Chrome extension, paired" line={steps.extension === "done" ? "Paired. Open a pull request on GitHub or Graphite and press Send to Paseo." : "Then pair it with this Paseo:"}>
        {steps.extension !== "done" && <View style={{ gap: 2 }}>
          {PAIRING_STEPS.map((s, i) => <View key={s} style={{ flexDirection: "row", gap: 6 }}>
            <Text style={[t.meta, { fontVariant: ["tabular-nums"] }]}>{`${i + 1}.`}</Text>
            <Text style={[t.meta, { flex: 1 }]}>{s}</Text>
          </View>)}
        </View>}
        {steps.extension !== "done" && <View style={{ flexDirection: "row" }}>
          <Button theme={theme} compact={compact} kind={steps.extension === "now" ? "primary" : "secondary"} icon="ExternalLink" title="Get the Chrome extension" accessibilityLabel="Get the Send to Paseo extension in the Chrome Web Store" onPress={() => open(SEND_TO_PASEO_EXTENSION_URL)} />
        </View>}
      </Step>
    </View>
  </View>;
}

/** Settings → Connections → Works well with: one row; Install is on it, and what is left to do in Chrome opens under it. */
export function SendToPaseoRow({ theme, compact }: { theme: Theme; compact: boolean }) {
  const tr = useText(); const toast = useToast(); const cache = useQueryClient();
  const view = useSendToPaseo().data; const act = useRpc(setUpSendToPaseoRpc);
  const run = useMutation({ mutationFn: () => act({ action: "install" }), onSuccess: v => cache.setQueryData(sendToPaseoKey, v), onError: e => toast.error(errorText(e)) });
  const line = view ? sendToPaseoLine(view) : null, plain = !line || view!.state === "absent" && !view!.detail;
  const busy = run.isPending || view?.state === "installing";
  return <OpenRow theme={theme} compact={compact} id="brief.send" testID="send-to-paseo-row" title={tr("settings.connections.send")} line={plain ? tr("settings.connections.sendGives") : line!.text} tone={plain ? null : line!.tone === "success" ? "ok" : line!.tone === "warning" ? "warn" : null}
    mark={<Icon name="Globe" size={15} color={theme.colors.foreground} />}
    opener={(busy || view?.state === "absent" && view.canInstall) && <Button theme={theme} compact={compact} icon="Download" title={tr("onboarding.worksWell.install")} accessibilityLabel={`${tr("onboarding.worksWell.install")}: ${tr("settings.connections.send")}`} loading={busy} onPress={() => { openFold("brief.send"); run.mutate(); }} />}>
    <SubBody theme={theme} compact={compact}><SendToPaseoCard theme={theme} compact={compact} quiet picture={false} /></SubBody>
  </OpenRow>;
}
