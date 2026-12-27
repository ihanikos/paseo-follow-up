import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useSettings, type PluginClientContext, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { agentSettingsRpc, turnOnToolsRpc } from "../shared/contracts";
import { displayPreferences } from "../shared/display";
import { READ_WORD } from "../shared/read";
import type { SettingsCategory } from "../shared/settings-nav";
import { TOOLS_OFF_KIND, TOOLS_OFF_VERSION, toolsOffCardSchema, toolsOffCardView, toolsOffNotice, turnOnWords, type ToolsOffCard, type ToolsOffRow, type TurnOnTarget } from "../shared/tools-off";
import { Button, errorText, type Theme } from "./kit";
import { TimelineCard } from "./timeline-card";
import { useRoutedRpc } from "./fleet";
import { Text } from "./text";
import { RunNoticeView } from "./updates";
import { agentSettingsKey } from "./job-rows";
import { useChatCardsOn } from "./display-store";
import { useText } from "./i18n";

/**
 * Where the developer looks when an agent opened without Follow-up's tools (tools-off-shows-where-you-look): Home's
 * notice and the card in that agent's chat (shared/tools-off.ts). Got it on either writes Display `notices_seen[key]`,
 * so both close; an agent closes them with `set_display` (agent parity).
 */
export const toolsOffQueryKey = ["follow-up", "tools-off"];

function useToolsOff() {
  const read = useRoutedRpc(agentSettingsRpc);
  return useQuery({ queryKey: toolsOffQueryKey, queryFn: async () => (await read({ catalog: false })).toolsOff ?? [], staleTime: 60_000, refetchInterval: 60_000 });
}
/**
 * Got it: `notices_seen[key]` merged into Display, shown closed at once and back with a toast if the save fails. Paseo's
 * save resolves false (a revision conflict, a failed write) rather than throwing: that is a failure too, and it reloads
 * Display so the next Read saves on the current revision.
 */
function useGotIt() {
  const display = useSettings(displayPreferences);
  const toast = useToast();
  const [closed, setClosed] = useState<string | null>(null);
  const seen = display.status === "ready" ? display.values.notices_seen : undefined;
  const gotIt = (key: string) => {
    if (display.status !== "ready") return;
    setClosed(key);
    const failed = (why: string) => { setClosed(null); toast.error(`Couldn't save that: ${why}`); void display.reload(); };
    void Promise.resolve(display.save({ ...display.values, notices_seen: { ...display.values.notices_seen, [key]: new Date().toISOString().slice(0, 10) } }, display.revision))
      .then(ok => { if (!ok) failed(display.saveError ?? "Display changed elsewhere; try again"); }, error => failed(errorText(error)));
  };
  return { ready: display.status === "ready", seen: closed ? { ...seen, [closed]: "now" } : seen, gotIt };
}

/**
 * Turn on (tools-turn-on-waits-for-a-person): the person's button beside the reason, shown only for a switch still off in
 * Paseo's settings (`row.turnOn`). The provider's own switch flips on one press; the host-wide Enable tools first shows a
 * line saying it reaches every provider on this host, with its own confirm. The result says to start a new agent; with
 * `onDone` the parent shows it in place of the reason (the reason is no longer true), and the button goes away.
 * `onAsking` tells the parent the confirm is open, so it hides its other buttons and the row holds only the answer.
 */
/**
 * A Turn on result held while it is still true. Cleared once fresh data shows the switch off again after having shown it
 * on (someone turned it off elsewhere), so the button comes back; kept while the refetch after the press is pending.
 */
export function useTurnOnResult<T>(turnOn: readonly string[] | undefined): [T | null, (value: T | null) => void] {
  const [value, set] = useState<T | null>(null);
  const sawOn = useRef(false);
  const off = (turnOn?.length ?? 0) > 0;
  useEffect(() => {
    if (value === null) { sawOn.current = false; return; }
    if (!off) sawOn.current = true;
    else if (sawOn.current) { sawOn.current = false; set(null); }
  }, [off, value]);
  return [value, set];
}

export function TurnOn({ row, theme, compact, onDone, onAsking }: { row: Pick<ToolsOffRow, "provider" | "label" | "turnOn"> | undefined; theme: Theme; compact: boolean; onDone?: (text: string) => void; onAsking?: (asking: boolean) => void }) {
  const tr = useText(); const run = useRoutedRpc(turnOnToolsRpc); const cache = useQueryClient();
  const [phase, setPhaseNow] = useState<"idle" | "confirm" | "busy">("idle");
  const setPhase = (next: "idle" | "confirm" | "busy") => { setPhaseNow(next); onAsking?.(next === "confirm"); };
  const [result, setResult] = useTurnOnResult<{ ok: boolean; text: string }>(row?.turnOn);
  const targets = (row?.turnOn ?? []) as TurnOnTarget[];
  // The switch went back on elsewhere while the confirm was open: close it and give the parent its buttons back.
  useEffect(() => { if (phase === "confirm" && !targets.length) setPhase("idle"); }, [phase, targets.length]);
  if (!row || (!targets.length && !result)) return null;
  const c = theme.colors;
  const w = turnOnWords(targets, row.label, tr);
  const go = () => {
    setPhase("busy");
    // The worker answers `pending` while Paseo's patch runs past its reply-fast wait; asking again joins that run.
    const ask = (delay: number): Promise<{ changed: TurnOnTarget[]; text: string; pending?: true }> => run({ provider: row.provider, turn_on: targets })
      .then(out => out.pending ? new Promise(r => setTimeout(r, delay)).then(() => ask(Math.min(delay * 2, 3_000))) : out);
    void ask(500).then(
      out => { if (onDone) onDone(out.text); else setResult({ ok: true, text: out.text }); void cache.invalidateQueries({ queryKey: toolsOffQueryKey }); void cache.invalidateQueries({ queryKey: agentSettingsKey }); },
      error => setResult({ ok: false, text: tr("settings.toolPolicy.turnOn.failed", { error: errorText(error) }) }),
    ).finally(() => setPhase("idle"));
  };
  const line = (words: string, color: string) => <Text style={{ flexBasis: "100%", color, fontSize: 12, lineHeight: 17 }}>{words}</Text>;
  if (result?.ok) return line(result.text, c.foreground);
  // The confirm line spans the row; its two buttons lead the same row as the notice's own, so nothing stacks twice.
  if (phase === "confirm") return <>
    <View testID="follow-up-turn-on-confirm" style={{ flexBasis: "100%" }}>
      <Text style={{ color: c.foreground, fontSize: 12, lineHeight: 17 }}>{w.confirm}</Text>
    </View>
    <Button testID="follow-up-turn-on-yes" title={tr("settings.toolPolicy.turnOn.confirm")} kind="primary" theme={theme} compact={compact} accessibilityLabel={w.what} onPress={go} />
    <Button title={tr("settings.toolPolicy.turnOn.cancel")} kind="ghost" theme={theme} compact={compact} onPress={() => setPhase("idle")} />
  </>;
  return <>
    <Button testID="follow-up-turn-on" title={tr("settings.toolPolicy.turnOn.button")} kind="primary" theme={theme} compact={compact} loading={phase === "busy"} disabled={phase === "busy"}
      accessibilityLabel={tr("settings.toolPolicy.turnOn.buttonLabel", { what: w.what })} onPress={() => w.needsConfirm ? setPhase("confirm") : go()} />
    {result && !result.ok && line(result.text, c.statusDanger)}
  </>;
}

/** Home's notice, in the slot the other one-time notices use (after Progress's). */
export function ToolsOffNotice({ theme, compact, openSettings }: { theme: Theme; compact: boolean; openSettings: (category?: SettingsCategory) => void }) {
  const rows = useToolsOff(); const tr = useText();
  const { ready, seen, gotIt } = useGotIt();
  const doneKey = useRef<string | null>(null);
  // After Turn on, the reason is stale: the result line takes its place (tools-turn-on-waits-for-a-person).
  // Cleared when that provider's switch reads off again after the press (useTurnOnResult): the button comes back.
  const [done, setDone] = useTurnOnResult<{ key: string; text: string }>(rows.data?.find(r => r.key === doneKey.current)?.turnOn);
  const [asking, setAsking] = useState(false);
  if (!ready) return null;
  const n = toolsOffNotice(rows.data, seen, tr);
  if (!n) return null;
  const row = rows.data?.find(r => r.key === n.key);
  const turned = done?.key === n.key ? done.text : null;
  return <RunNoticeView notice={turned ? { ...n, detail: turned } : n} theme={theme} compact={compact} onSettings={() => openSettings("agents")} onGotIt={() => gotIt(n.key)}
    testID="follow-up-tools-off-notice" leadOnly={asking && !turned}
    lead={turned ? undefined : <TurnOn row={row} theme={theme} compact={compact} onAsking={setAsking} onDone={text => { doneKey.current = n.key; setDone({ key: n.key, text }); }} />} />;
}

/** The card in that agent's chat: the same words, Settings and Got it. */
function ToolsOffCardView({ card, theme, compact, openSettings }: { card: ToolsOffCard; theme: Theme; compact: boolean; openSettings: (category?: SettingsCategory) => void }) {
  const tr = useText();
  // Turn on reads what is off in Paseo now (the provider's row), not what the card saw when the session opened.
  const rows = useToolsOff();
  const { ready, seen, gotIt } = useGotIt();
  const [done, setDone] = useTurnOnResult<string>(rows.data?.find(r => r.provider === card.provider)?.turnOn);
  const [asking, setAsking] = useState(false);
  if (!ready) return null;
  const view = toolsOffCardView(card, seen, tr);
  if (!view) return null;
  const row = rows.data?.find(r => r.provider === card.provider);
  const c = theme.colors;
  return <View testID="follow-up-tools-off-card" style={{ paddingVertical: 4 }}>
    <TimelineCard theme={theme} compact={compact} glyph={<Icon name="CircleAlert" size={15} color={c.statusWarning} />} edge={c.statusWarning}
      title={view.title} strong onPress={null} label={view.title}>
      <View style={{ gap: 8, marginTop: 2 }}>
        <Text style={{ color: done ? c.foreground : c.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{done ?? view.detail}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {!done && <TurnOn row={row} theme={theme} compact={compact} onAsking={setAsking} onDone={setDone} />}
          {!(asking && !done) && <>
          <Button title={tr("settings.toolPolicy.notice.settings")} theme={theme} compact={compact} accessibilityLabel={tr("settings.toolPolicy.notice.settingsLabel", { title: view.title })} onPress={() => openSettings("agents")} />
          <Button title={READ_WORD} kind="ghost" theme={theme} compact={compact} accessibilityLabel={`${READ_WORD}: ${view.title}`} onPress={() => gotIt(card.key)} />
          </>}
        </View>
      </View>
    </TimelineCard>
  </View>;
}

export function contributeToolsOffCard(client: PluginClientContext, deps: { openSettings: (category?: SettingsCategory) => void }) {
  // Cards in the chat off (off-means-fully-off): a card appended before stays in the timeline, drawn as nothing.
  const Component = ({ item, theme, layout }: PluginTimelineItemProps<ToolsOffCard>) => useChatCardsOn()
    ? <ToolsOffCardView card={item.data} theme={theme as Theme} compact={!!layout?.compact} openSettings={deps.openSettings} /> : null;
  return client.addTimelineRenderer({ kind: TOOLS_OFF_KIND, version: TOOLS_OFF_VERSION, schema: toolsOffCardSchema, Component });
}
