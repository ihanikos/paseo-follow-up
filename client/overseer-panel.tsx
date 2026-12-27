// The Overseer panel (docs/morning-brief.md#the-overseer-panel, invariant 338 one-overseer-panel): one component for
// Home's detail pane (the Overseer row selected, or nothing selected), Follow-up's screen from the sidebar's Overseer
// row (full width, `view=overseer`) and a phone's full screen. Header (Overseer · model · Open full), today's message,
// What's moving, the conversation. A wide pane puts the message and the conversation side by side; a narrow one and a
// phone stack them, message first, with the reply box pinned under the scroll (DockedPane).
//
// Invariant 339 the-panel-says-each-thing-once: no Needs-you row here (Needs you is beside it; the message's Catch up
// covers it), and no workspace twice (shared/overseer-panel.ts whatsMoving).
import { useFirstWidth } from "./first-width";
import { sendToAgent } from "../shared/send-behavior";
import { useText } from "./i18n";
import { isInvite } from "../shared/source-setup";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { View, type LayoutChangeEvent } from "react-native";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRoutedRpc } from "./fleet";
import { useAssistantHostLabel } from "./assistant-host";
import { assistantMeta } from "../shared/assistant-host";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { inboxBriefRpc, linearQueueRpc } from "../shared/contracts";
import { liveBrief, keepAgentBrief } from "../shared/brief";
import { errorText } from "../shared/errors";
import type { HomeModel } from "../shared/home";
import { echoed, NO_SAVED_TURN, turnPhase, turnSource } from "../shared/turn";
import { panelLayout, whatsMoving } from "../shared/overseer-panel";
import { overseerCard } from "../shared/overseer";
import { BriefCard } from "./brief";
import { bottomInset, Button, IconButton, text, type Theme } from "./kit";
import { ScrollView } from "./keyboard";
import { DockedPane } from "./docked-pane";
import { Spinner } from "./motion";
import { Text } from "./text";
import { TurnView, useTurn } from "./turn-view";
import { useMarkTimelineOnScreen } from "./on-screen";
import { useInbox } from "./inbox";
import { useFeatureOn } from "./features";
import { DailyMessageView, LineRow, Section, sectionHead, useDailyMessage, useSeenOnShow, type DayView } from "./daily-message";
import type { OverseerRowState } from "./home-list";
import type { HomeDeps } from "./home";
import { ReplyBox } from "./reply-box";
import { useAgentLive } from "./agent-live";
import { openAssistantChat, SETUP_CARD_ID, KeptConnectCard, SetupProvider, useSetupState, useStartSetup } from "./source-setup";
import { SourceStrip, useLiveSources } from "./source-strip";

type Nav = PluginScreenProps["navigation"];

export type OverseerPanelProps = {
  theme: Theme; compact: boolean;
  /** Drawn first in the panel's column: the Assistant's open asks (client/assistant-side.tsx, invariant 1153). */
  lead?: ReactNode;
  /** Null: the Overseer is off; the panel shows the message and What's moving only. */
  o: OverseerRowState | null;
  /** Home's model: What's moving reads it. */
  model: HomeModel;
  /** "Catch up on N that need you": what Needs you lists, which the panel never repeats. */
  catchUp?: { count: number; onPress: () => void } | null;
  /** What waits on the developer now, the pill's number (useHomeCounts over every host): the headline's clause (#884). */
  needs?: number;
  onRow: (key: string) => void;
  focus?: number; pending?: string | null;
  agentId: string | null; agentModel: string | null; restartWith: string | null; configured: string | null;
  deps: HomeDeps; navigation: Nav; onBack?: () => void;
  /**
   * Opened on purpose (the Overseer row, `view=overseer`, the phone's screen): showing it reads today's message at
   * once. False for Home's detail pane with nothing selected, where it reads only once looked at (`useSeenOnShow`).
   */
  opened?: boolean;
  /**
   * False beside the Assistant's real chat (docs/assistant-cards.md, Part 2): Paseo's own timeline and composer are
   * the conversation, so the panel draws today's message and What's moving only.
   */
  chat?: boolean;
};

/** "Codex · GPT-6-Luna · low" → "GPT-6-Luna · low": the button already says it's the Overseer's provider change. */
const short = (summary: string) => summary.split(" · ").slice(1).join(" · ") || summary;

export function OverseerPanel(props: OverseerPanelProps) {
  const { theme, compact, o, model, catchUp = null, needs = 0, onRow, focus = 0, pending = null, agentId, agentModel, restartWith, configured, deps, navigation, onBack, opened = true, chat = true, lead = null } = props;
  const c = theme.colors; const t = text(c, compact);
  const toast = useToast();
  const hostLabel = useAssistantHostLabel();
  const tr = useText();
  const { inbox, extras } = deps.sources;
  const [width, setWidth] = useState(0);
  const box = useFirstWidth(compact ? 1 : width, setWidth);
  const onLayout = useCallback((e: LayoutChangeEvent) => setWidth(Math.round(e.nativeEvent.layout.width)), []);
  const side = panelLayout(width, compact) === "side";

  // Today's message: read when its row signal moves, marked read once seen with its dot on (host-scoped).
  const day = useSyncExternalStore(extras.subscribe, extras.day, extras.day);
  // While the sources invite shows in Needs you, it is the one call to action: the message's footer drops its Connect button.
  const inviteShows = useSyncExternalStore(extras.subscribe, () => !!extras.alerts?.().some(isInvite), () => false);
  const { view, regenerate } = useDailyMessage(day?.key ?? "");
  useSeenOnShow(!!day?.dot && !!view, useCallback(() => void extras.seenDay(), [extras]), opened, width > 0);
  // Showing a message that read Linear is the developer's read of the queue (a-change-is-against-what-you-last-saw):
  // one `open` per mount, as the brief pane's Since block did, so the next message's Since counts from here.
  const compassOn = useFeatureOn("compass");
  const readQueue = useRoutedRpc(linearQueueRpc);
  const queueOpened = useRef(false);
  const readLinear = !!view?.message?.sources.includes("Linear");
  useEffect(() => { if (!compassOn || !readLinear || queueOpened.current) return; queueOpened.current = true; void readQueue({ open: true }).catch(() => undefined); }, [compassOn, readLinear, readQueue]);

  // The conversation (invariant 1): live while the Overseer is loaded, its saved transcript otherwise, never loading it.
  const row = useInbox(inbox, () => inbox.overseer());
  const agent = useAgentLive(agentId);
  useMarkTimelineOnScreen(agentId);
  const [retry, setRetry] = useState(0);
  const turn = useTurn(agentId, true, 1, `${row?.seq ?? 0}:${agent.status ?? ""}:${retry}`);
  const echo = pending && !(turn.turn && echoed(turn.turn, pending)) ? pending : null;
  const shown = turn.turn && echo ? { rows: [...turn.turn.rows, { kind: "you" as const, text: echo }], empty: false } : turn.turn ?? (echo ? { rows: [{ kind: "you" as const, text: echo }], empty: false } : null);
  const saved = turnSource(turn);
  const readBrief = useRoutedRpc(inboxBriefRpc);
  const brief = useQuery({ queryKey: ["follow-up", "overseer-brief", agentId, row?.seq ?? 0], queryFn: () => readBrief({ agentId: agentId! }), enabled: !!agentId && !!row?.brief, placeholderData: keepAgentBrief(agentId) });
  const b = liveBrief(brief.data?.brief);
  const [starting, setStarting] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const restart = async () => {
    if (restarting) return; setRestarting(true);
    try { const next = await extras.restartOverseer(); toast.show(`The Assistant now runs on ${next?.model ?? restartWith}; its recent conversation was handed over`, { variant: "success" }); } catch (e) { toast.error(errorText(e)); } finally { setRestarting(false); }
  };
  const start = async () => {
    if (starting) return; setStarting(true);
    try { await extras.startOverseer(); toast.show("The Assistant is ready", { variant: "success" }); } catch (e) { toast.error(errorText(e)); } finally { setStarting(false); }
  };

  // Setup by conversation: while it runs the conversation leads (wider beside the message, first when stacked).
  const setupState = useSetupState(!!o);
  const setup = !!o && !!setupState?.active;
  const { start: startSetup } = useStartSetup(() => undefined);
  const sendToOverseer = useCallback(async (words: string) => { if (!agent.handle) throw new Error("The Assistant isn't running."); await sendToAgent(agent.handle, words); inbox.refresh(); }, [agent.handle, inbox]);

  // Setup's newest card is its next step: each new one scrolls the conversation to it (its last button stays in view).
  const convoScroll = useRef<unknown>(null);
  const setupRows = shown?.rows.filter(r => r.kind === "setup").length ?? 0;
  useEffect(() => {
    if (!setup || !setupRows) return;
    // Twice: once the rows are drawn, and again after the cards' own reads (tested lines, Added) settle their height.
    const end = () => {
      // Web: the newest card's bottom edge to the bottom of whatever scrolls it (the pane, or the page around it).
      const doc = (globalThis as { document?: { querySelectorAll(q: string): ArrayLike<{ scrollIntoView(o: object): void }> } }).document;
      const cards = doc?.querySelectorAll(`[data-testid="${SETUP_CARD_ID}"]`);
      if (cards?.length) { cards[cards.length - 1].scrollIntoView({ block: "end", behavior: "auto" }); return; }
      const v = convoScroll.current as { scrollToEnd?(o: { animated: boolean }): void; getScrollableNode?(): { scrollTop: number; scrollHeight: number } | null } | null;
      const node = v?.getScrollableNode?.();
      if (node) node.scrollTop = node.scrollHeight; else v?.scrollToEnd?.({ animated: false });
    };
    const timers = [setTimeout(end, 150), setTimeout(end, 900)];
    return () => timers.forEach(clearTimeout);
  }, [setup, setupRows]);

  const live = useLiveSources(compassOn);
  const [selectedSource, setSelectedSource] = useState<string | null>(null);
  // The header row (invariant 472): what the Assistant can read now, on one line; it carries the one Connect.
  const rowShown = compassOn && live.loaded;
  // Its chat, with this panel beside it where Paseo can (openAssistantChat); never offered beside the chat itself.
  const openFull = chat && agentId && navigation ? () => { if (!openAssistantChat()) navigation.openAgent({ agentId }); } : null;
  const restartRow = agentId && restartWith ? <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: compact ? "nowrap" : "wrap" }}>
    <Text numberOfLines={2} style={[t.meta, { flex: 1, minWidth: compact ? 0 : 180 }]}>{compact ? `Settings say ${short(restartWith)}` : `Running ${agentModel ?? "its first model"} · Settings say ${restartWith}`}</Text>
    <Button theme={theme} compact={compact} icon="RefreshCw" title={compact ? "Restart" : `Restart with ${short(restartWith)}`} accessibilityLabel={`Restart with ${short(restartWith)}`}
      accessibilityHint={`Starts a new Assistant on ${restartWith} and hands it the recent conversation`} loading={restarting} onPress={() => void restart()} />
  </View> : null;
  // Beside the real chat (chat false) Paseo's tab says "Today" and the chat's own header names the Assistant and its
  // model, so the identity line goes; what only this panel says (Restart, the sources row) stays, and with neither
  // there is no header at all.
  const header = !chat && !restartRow && !rowShown ? null : <View style={{ paddingHorizontal: compact ? 16 : 20, paddingVertical: compact ? 8 : 12, gap: 6, borderBottomWidth: 1, borderBottomColor: c.border }}>
    {chat && <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: compact ? 44 : undefined }}>
      {onBack && <IconButton theme={theme} compact={compact} icon="ChevronLeft" label="Back to Home" onPress={onBack} />}
      <Icon name="MessagesSquare" size={16} color={c.foreground} />
      <Text accessibilityRole="header" style={[t.title, { fontSize: compact ? 17 : 16 }]}>Assistant</Text>
      {/* one-assistant-on-one-host (invariant 478): with two hosts or more, the host it lives on ("on dev-box"). */}
      <Text testID="follow-up-assistant-host" numberOfLines={1} style={[t.meta, { flex: 1, minWidth: 0 }]}>{assistantMeta(hostLabel, agentModel ?? configured ?? null, tr)}</Text>
      {openFull && (compact
        ? <IconButton theme={theme} compact icon="PanelRightOpen" label="Open full" onPress={openFull} />
        : <Button theme={theme} icon="PanelRightOpen" iconAlign="end" title="Open full" accessibilityHint="Opens the Assistant's whole chat" onPress={openFull} />)}
    </View>}
    {/* Settings → Agents changed: offered, never done mid-conversation on its own. */}
    {restartRow}
    {rowShown && <SourceStrip theme={theme} compact={compact} assistantOn={!!o} live={live.rows} reads={view?.message?.reads ?? null} selected={selectedSource} onSelect={setSelectedSource}
      timeZone={view?.timeZone ?? "UTC"} onConnect={o ? () => void startSetup() : () => deps.openSettings("brief")} onFix={o ? () => void startSetup() : undefined} onSettings={() => deps.openSettings("brief")} />}
  </View>;

  const message = view ? <DailyMessageView theme={theme} compact={compact} view={view} regenerate={() => void regenerate()} navigation={navigation} onRow={onRow} onSource={setSelectedSource} rowShown={rowShown} onSetup={inviteShows ? undefined : o ? () => void startSetup() : () => deps.openSettings("brief")} catchUp={catchUp} needs={needs} openQueue={compassOn ? deps.openQueue : undefined} /> : null;
  const moving = <MovingSection theme={theme} compact={compact} model={model} view={view} onRow={onRow} />;

  const started = !!o && o.state !== "start";
  const conversation = !o ? null : !started ? <View style={{ gap: 12 }}>
    <Text style={compact ? t.body : [t.body, { fontSize: 15, lineHeight: 22 }]}>One agent that knows every workspace's state. Tell it "the PRs look good, assign reviewers on all" or "tell the export agent to use option B", and it finds the right agent and passes it on.</Text>
    <Text style={t.meta}>It never merges, posts to people or archives. It starts a new workspace only when you say so.{compact ? " It works in its own workspace, which stays off Follow-up's lists; Paseo's sidebar still shows it." : ` It runs on ${configured ?? "Claude · Newest Opus"} in its own workspace, which stays off Follow-up's lists; Paseo's sidebar still shows it.`} Change the model in Follow-up settings → Agents.</Text>
    <View style={{ flexDirection: "row" }}><Button theme={theme} compact={compact} grow={compact} kind="primary" icon="Play" title="Start the Assistant" loading={starting} onPress={() => void start()} /></View>
  </View> : <View style={{ gap: 12 }}>
    {o?.state === "error" && <Text accessibilityRole="alert" style={[t.body, { color: c.statusDanger }]}>{o.line}</Text>}
    {!!saved && <Text style={t.meta}>{saved}</Text>}
    {turn.error && !shown ? <View style={{ gap: 8, alignItems: "flex-start" }}>
      <Text style={t.meta} accessibilityLabel={`Couldn't read the conversation: ${turn.error}`}>Couldn't read the conversation.</Text>
      <Button theme={theme} compact={compact} icon="RefreshCw" title="Try again" onPress={() => setRetry(n => n + 1)} />
    </View>
      // a-read-with-nothing-saved-says-so: a finished read with no saved transcript says so, never a spinner.
      : !shown && turnPhase(turn) === "none" ? <Text style={t.meta}>{NO_SAVED_TURN}</Text>
      : !shown ? <Spinner color={c.foregroundMuted} size={12} label="Reading the conversation" />
      : shown.empty ? <Text style={t.meta}>Nothing yet. Ask it what needs you, or give it a task for one of your agents.</Text>
      // An ask just sent from the omnibox shows as the last "You" row until the conversation has it.
      : <SetupProvider theme={theme} send={sendToOverseer}>
        {setup && <KeptConnectCard rows={shown.rows} c={c} compact={compact} />}
        <TurnView turn={shown} theme={theme} compact={compact} full />
      </SetupProvider>}
    {(o?.state === "running" || echo) && !turn.running && <Spinner color={c.foregroundMuted} size={12} label="The Assistant is working" />}
    {/* Its open ask, after the conversation that led to it. Only something the developer can act on; never "No ask stated". */}
    {b && agentId && overseerCard(b) ? <BriefCard {...({ embedded: true, item: { data: b }, theme, layout: { compact }, agentId, deps: deps.briefDeps } as unknown as Parameters<typeof BriefCard>[0])} /> : null}
  </View>;
  const convoTitle = !o ? null : <Text accessibilityRole="header" style={sectionHead(c)}>{setup ? "Setting up your sources" : "Conversation"}</Text>;
  // The reply box, drawn as DockedPane's dock (a-focused-field-and-its-send-stay-in-view).
  const reply = chat && started && agentId ? <ReplyBox theme={theme} compact={compact} agentName="the Assistant" placeholder="Ask, or give a task" hint={null} focus={focus} target={{ kind: "overseer" }}
    onSend={async (words, images) => { await sendToAgent(agent.handle!, words, images?.length ? { images } : undefined); inbox.refresh(); }} /> : null;
  const pad = compact ? 16 : 20;

  if (side) return <View ref={box} testID="follow-up-overseer-panel" onLayout={onLayout} style={{ flex: 1, backgroundColor: c.surface0 }}>
    {header}
    <View style={{ flex: 1, flexDirection: "row", minHeight: 0 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: pad, gap: 24, maxWidth: width >= 1700 ? Math.max(760, width - Math.min(560, Math.round(width * 0.42)) - 8) : 760, paddingBottom: 32 }}>{lead}{message}{moving}</ScrollView>
      {o && chat && <View style={{ width: setup ? Math.round(width * 0.56) : Math.min(560, Math.round(width * 0.42)), borderLeftWidth: 1, borderLeftColor: c.border }}>
        <DockedPane compact={false} scrollRef={convoScroll} style={{ flex: 1, backgroundColor: c.surface0 }} contentContainerStyle={{ padding: pad, gap: 12, paddingBottom: 24 }}
          dock={({ typingInContent }) => reply && !typingInContent && <View style={[{ borderTopWidth: 1, borderTopColor: c.border }, bottomInset(compact)]}>{reply}</View>}>
          {convoTitle}{conversation}
        </DockedPane>
      </View>}
    </View>
  </View>;
  return <View ref={box} testID="follow-up-overseer-panel" onLayout={onLayout} style={{ flex: 1, backgroundColor: c.surface0 }}>
    <DockedPane compact={compact} header={header} scrollRef={setup ? convoScroll : undefined} style={{ flex: 1, backgroundColor: c.surface0 }} contentContainerStyle={{ padding: pad, gap: 24, paddingBottom: 32 }}
      dock={({ typingInContent }) => reply && !typingInContent && <View style={[{ borderTopWidth: 1, borderTopColor: c.border }, bottomInset(compact)]}>{reply}</View>}>
      {setup && chat ? <>
        {/* Setup stacked: the conversation first, today's message folded under it. */}
        <View style={{ gap: 12 }}>{convoTitle}{conversation}</View>
        {message && <Section theme={theme} compact={compact} title="Today so far" open={false}>{message}</Section>}
      </> : <>
        {lead}
        {message}
        {moving}
        {o && chat && <View style={{ gap: 12, borderTopWidth: message ? 1 : 0, borderTopColor: c.border, paddingTop: message ? 16 : 0 }}>{convoTitle}{conversation}</View>}
      </>}
    </DockedPane>
  </View>;
}

/**
 * What's moving: workspaces running now with what they're on, then those finished since this morning; a tap opens
 * the workspace. Nothing here that Needs you or the message already shows (invariant 339). Folded on phones.
 */
function MovingSection({ theme, compact, model, view, onRow }: { theme: Theme; compact: boolean; model: HomeModel; view: DayView | null; onRow: (key: string) => void }) {
  const c = theme.colors;
  const timeZone = view?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const m = view?.message ?? null;
  const moving = useMemo(() => whatsMoving({ model, tasks: m?.tasks ?? [], actions: m?.actions ?? null, now: Date.now(), timeZone }), [model, m, timeZone]);
  const count = moving.running.length + moving.more + moving.finished.length;
  if (!count) return null;
  return <Section theme={theme} compact={compact} title="What's moving" count={count} open={!compact}>
    {moving.running.map(x => <LineRow key={x.key} theme={theme} compact={compact} icon={x.icon} iconColor={c.accent} title={x.title} meta={x.line} onPress={() => onRow(x.key)} />)}
    {moving.more > 0 && <Text style={[text(c, compact).meta, { paddingLeft: 26 }]}>{`+${moving.more} more working`}</Text>}
    {moving.finished.map(x => <LineRow key={x.key} theme={theme} compact={compact} icon={x.icon} iconColor={c.statusSuccess} title={x.title} meta={x.line} onPress={() => onRow(x.key)} />)}
  </Section>;
}
