import { MOVE_TEST_IDS } from "./move-testids";
import { allQuestions, ownerPillShows, withoutOwnerItems } from "../shared/outside-run";
import { useKept } from "./kept";
import { createElement, Fragment, useSyncExternalStore, type ComponentType } from "react";
import { browserKey } from "./keys";
import { openRowCopy, useDetailGate, useWorkspace } from "./workspace-data";
import { View } from "react-native";
import { Pressable, Text } from "./text";
import { useQuery } from "@tanstack/react-query";
import { type PluginButtonContentProps, type PluginButtonIconProps, type PluginButtonRegistration, type PluginClientContext } from "@getpaseo/plugin/client";
import { useRoutedRpc as useRpc } from "./fleet";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { hostPopoversAreRawCanvas, popoverCanvas, type PopoverCanvasProps } from "./popover-canvas/index";
import { browserStatusRpc } from "../shared/contracts";
import { activeNeeds, needsYou, type NeedItem } from "../shared/attention";
import { briefQuestionIds, echoedItems, HEADLINE_ICON, todoLine, HEADLINE_TONE, pillState, todoLabel, withoutBriefQuestions, type PillState } from "../shared/headline";
import { finishLine } from "../shared/status";
import { snoozeUntil, type InboxRow } from "../shared/inbox";
import { laterChoices } from "../shared/row-menu";
import { isOpen as questionOpen, deferredNow } from "../shared/questions";
import type { ListWorkspace } from "../shared/list";
import { Button, errorText, text, type Theme } from "./kit";
import { headlineColor, withAlpha } from "./theme";
import { useInbox } from "./inbox";
import type { InboxStore } from "./inbox-store";
import type { LiveStore } from "./live";
import { NeedsYouList } from "./needs-you";
import { PrSheet } from "./pr-sheet";
import { PrPanelHost } from "./pr-panel";
import { usePrsBeside } from "./display-store";
import { QuestionSheet, QuestionStepper } from "./questions";
import { useReviewerSettings } from "./reviewers";
import { textNow, useText } from "./i18n";
import { visibleAgents } from "./visible-agents";
import { AgentTreeSection, contributeAgentsPillItem, Mark, type Replaced, type TreeDeps } from "./agent-tree";
import { leadState, pillLabel, pillShown, pillTitle, withAsk } from "../shared/agent-tree";
import { treeCountsOf } from "../shared/inbox";
import type { TextKey } from "../shared/i18n";

export const PILL_ID = "follow-up";
/** The pill's title in a move's Undo window; the label itself comes from pillState ("Signed off", "Later", "Done"). */
const UNDO_TITLE: Record<string, TextKey> = { sign_off: "moves.signedOff", later: "moves.movedToLater" };


type Deps = { inbox: InboxStore; live: LiveStore; openPanel: (workspaceId: string) => void; openNext: (from: string) => void; tree?: TreeDeps };
type Target = { agentId: string; workspaceId: string; row: InboxRow | null; workspace: ListWorkspace | null; items: NeedItem[] };

/** Every agent that may carry the pill: inbox rows with a workspace, plus each tracked workspace's main agent. */
export function targets(rows: InboxRow[], workspaces: ListWorkspace[], now: number): Map<string, Target> {
  const out = new Map<string, Target>();
  for (const row of rows) if (row.workspaceId) out.set(row.agentId, { agentId: row.agentId, workspaceId: row.workspaceId, row, workspace: null, items: [] });
  for (const w of workspaces) {
    if (!w.mainAgentId) continue;
    // A workspace Later hides its needs from the pill too, until its time or a new need.
    // the-pill-leaves-an-owners-asks-to-its-own-pill: while the owner's pill shows in this chat, not here too.
    const items = withoutOwnerItems(activeNeeds(w, now), w);
    const known = out.get(w.mainAgentId);
    if (known && known.workspaceId === w.id) { known.workspace = w; known.items = items; }
    else if (!known && items.length) out.set(w.mainAgentId, { agentId: w.mainAgentId, workspaceId: w.id, row: null, workspace: w, items });
  }
  return out;
}

const stateFor = (t: Target | undefined, recent: { agentIds: string[]; at: number; kind?: "sign_off" | "later" | "later_ws" } | null, now: number, done = false): PillState =>
  t ? pillState({ row: t.row, items: t.items, recent, done, now, run: t.workspace?.mainAgentId === t.agentId ? t.workspace.outsideRun : null,
    doneLine: t.workspace?.mainAgentId === t.agentId ? finishLine(t.workspace, now) : null }) : null;

function useTarget(deps: Deps, agentId: string, workspaceId: string) {
  useReviewerSettings();
  useSyncExternalStore(deps.live.subscribe, deps.live.version, deps.live.version);
  useInbox(deps.inbox, () => deps.inbox.version());
  const now = Date.now();
  const row = deps.inbox.rows().find(r => r.agentId === agentId) ?? null;
  const w = deps.live.get(workspaceId) ?? null;
  const items = w && w.mainAgentId === agentId ? withoutOwnerItems(needsYou(w, now), w) : [];
  const target: Target = { agentId, workspaceId, row, workspace: w, items };
  return { target, state: stateFor(target, deps.inbox.recent(), now, deps.inbox.doneWindow(agentId)), now, counts: treeCountsOf(deps.inbox.subagents(), agentId) };
}

/** This chat's ask as the pill words it ("Decision 4m"), or null; read outside React for the replacement pill. */
function askNow(deps: Deps, agentId: string, workspaceId: string): { label: string } | null {
  const now = Date.now();
  const row = deps.inbox.rows().find(r => r.agentId === agentId) ?? null;
  const w = deps.live.get(workspaceId) ?? null;
  const items = w && w.mainAgentId === agentId ? withoutOwnerItems(needsYou(w, now), w) : [];
  const state = stateFor({ agentId, workspaceId, row, workspace: w, items }, deps.inbox.recent(), now, deps.inbox.doneWindow(agentId));
  return state && state.mode !== "undo" ? { label: state.headline.label } : null;
}

/**
 * Follow-up's one composer pill. It exists only while something needs you on this agent, leads with the
 * decisive word ("Decision 4m", "Merge #812", "2 questions"), and opens one popover with the sign-off,
 * Later… and, when relevant, the workspace's questions and PR actions.
 */
export function contributeFollowUpPill(client: PluginClientContext, deps: Deps) {
  const { inbox, live } = deps;
  const pills = new Map<string, { workspaceId: string; key: string; pill: PluginButtonRegistration }>();
  let undoTimer: ReturnType<typeof setTimeout> | null = null;

  function PillIcon(props: PluginButtonIconProps) {
    const agentId = props.context === "agent" ? props.agentId : "";
    const { state, counts } = useTarget(deps, agentId, props.workspaceId);
    const c = props.theme.colors;
    // the-agents-pill-counts-the-whole-tree: a chat with subagents shows its most urgent state's mark, the ask counted.
    if (counts.all > 0 && state?.mode !== "undo") return <Mark state={leadState(withAsk(counts, !!state))} c={c} size={props.size} />;
    if (!state || state.mode === "undo") return <Icon name="Undo2" size={props.size} color={c.foregroundMuted} />;
    return <Icon name={HEADLINE_ICON[state.headline.key]} size={props.size} color={headlineColor(HEADLINE_TONE[state.headline.key], c)} />;
  }

  // popover-pads-and-scrolls-on-every-paseo: Paseo 0.20 stopped padding and scrolling popover bodies
  // (getpaseo/paseo#12088). There the canvas pads 12px, scrolls the body and pins the footer; on older Paseo it passes
  // the body through to the host's own padded scroller, so the padding never doubles.
  const raw = hostPopoversAreRawCanvas(client);
  const Canvas = popoverCanvas({ createElement, Fragment, View, ScrollView }, raw);
  // Paseo titles a phone sheet with the pill's title (pillTitle: the ask and every count); the stand-in pill's item is
  // titled "Follow-up", so only this pill's sheet already says the counts (`sheetTitled`).
  const Content = (props: PluginButtonContentProps & { sheetTitled?: boolean }) => <PillPopover sheetTitled {...props} deps={deps} Canvas={Canvas} raw={raw} />;

  // pill-registers-only-agents-on-screen: on Paseo 0.20+ a pill item reports the composers on screen, and only those
  // agents get a pill registered; an older host registers one per wanted agent (client/visible-agents.ts).
  const visible = visibleAgents(client, "Follow-up");
  // On a Paseo that lets a plugin stand in for its subagents pill, Follow-up offers one; where the developer picked it,
  // Paseo mounts it in that slot and this pill steps aside in that chat (client/agent-tree.tsx).
  const item = deps.tree ? contributeAgentsPillItem(client, { ...deps.tree, inbox, ask: (agentId, workspaceId) => askNow(deps, agentId, workspaceId),
    Popover: props => <Content {...props} context="agent" sheetTitled={false} />, }) : null;
  const replaced: Replaced | null = item?.replaced ?? null;
  const publish = () => {
    const now = Date.now();
    const recent = inbox.recent();
    const subagents = inbox.subagents();
    const wanted = new Map<string, { target: Target; state: PillState }>();
    const all = targets(inbox.rows(), live.all(), now);
    // A chat with nothing of its own to ask whose tree has an agent needing input, anywhere below: Paseo's pill counts
    // only direct children, so this is the one place it shows. Composers on screen (or, before pill items, main agents).
    const onScreen = visible ? visible.list() : live.all().filter(w => w.mainAgentId).map(w => ({ agentId: w.mainAgentId!, workspaceId: w.id }));
    for (const { agentId, workspaceId } of onScreen) if (!all.has(agentId) && treeCountsOf(subagents, agentId).all > 0) all.set(agentId, { agentId, workspaceId, row: null, workspace: null, items: [] });
    for (const [agentId, target] of all) {
      if (visible && !visible.has(agentId, target.workspaceId)) continue;
      if (replaced?.has(agentId)) continue;
      const state = stateFor(target, recent, now, inbox.doneWindow(agentId));
      const counts = treeCountsOf(subagents, agentId);
      if (state?.mode === "undo" || pillShown({ replaced: false, counts, ask: !!state })) wanted.set(agentId, { target, state });
    }
    for (const [agentId, entry] of pills) {
      const next = wanted.get(agentId);
      if (!next || next.target.workspaceId !== entry.workspaceId) { entry.pill.remove(); pills.delete(agentId); }
    }
    for (const [agentId, { target, state }] of wanted) try {
      const undo = state?.mode === "undo";
      const tr = textNow();
      const counts = treeCountsOf(subagents, agentId);
      const ask = state && state.mode !== "undo" ? state.headline.label : null;
      // the-agents-pill-counts-the-whole-tree: with subagents, the label is the most urgent state within Paseo's cap (this
      // chat's ask counted as one more "needs input"); the title says the ask and every count, one line at 390.
      const tree = !undo && counts.all > 0;
      // The undo window's label is a status word ("Later" after the move), its own key apart from the move's.
      const label = tree ? pillLabel(withAsk(counts, !!ask), tr) : state?.mode !== "undo" ? state!.headline.label : state.label === "Later" ? tr("moves.laterStatus") : state.label === "Marked read" ? tr("moves.signedOff") : state.label;
      // The tooltip (and accessible name) says whose pill it is and what kind of ask. On phones the host shows it as the
      // sheet's title right above the popover, which carries the ask itself in full, so the title doesn't repeat it.
      const title = tree ? pillTitle(counts, ask, tr) : !state ? "" : tr("app.pill.title", { label: state.mode === "undo" ? state.label === "Done" ? tr("app.pill.done") : tr(UNDO_TITLE[recent?.kind ?? "sign_off"] ?? "moves.signedOff") : state.headline.label });
      const key = `${state?.mode ?? "tree"}|${label}|${title}`;
      // Always a popover, Undo included: Paseo 0.16 draws a chevron on popover pills, so switching kinds for the undo
      // window made the chevron and the pill's width jump (tests/pill-popover.test.ts).
      const button = { title, label, behavior: { kind: "popover" as const, Content } };
      const entry = pills.get(agentId);
      if (!entry) pills.set(agentId, { workspaceId: target.workspaceId, key, pill: client.addComposerPill({ id: PILL_ID, workspaceId: target.workspaceId, agentId, button: { ...button, icon: PillIcon } }) });
      else if (entry.key !== key) { entry.pill.update(button); entry.key = key; }
    } catch { /* One agent's pill must never hide the others. */ }
    if (recent && now - recent.at < 6_000) { if (undoTimer) clearTimeout(undoTimer); undoTimer = setTimeout(publish, 6_000 - (Date.now() - recent.at) + 50); }
  };
  const offInbox = inbox.subscribe(publish);
  const offLive = live.subscribe(publish);
  const offVisible = visible?.subscribe(publish);
  const offReplaced = replaced?.subscribe(publish);
  // Ages count up between polls.
  const ticker = setInterval(publish, 60_000);
  publish();
  return () => { offInbox(); offLive(); offVisible?.(); offReplaced?.(); item?.dispose(); visible?.dispose(); clearInterval(ticker); if (undoTimer) clearTimeout(undoTimer); for (const p of pills.values()) p.pill.remove(); pills.clear(); };
}

function Chip({ title, onPress, theme, compact, testID, laterLabel }: { testID: string; title: string; laterLabel: string; onPress: () => void; theme: Theme; compact: boolean }) {
  const c = theme.colors;
  return <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={`${laterLabel}: ${title}`} onPress={onPress} hitSlop={compact ? 0 : 3}
    style={(s: { pressed: boolean; hovered?: boolean }) => ({ minHeight: compact ? 44 : 26, paddingHorizontal: compact ? 14 : 9, borderRadius: 999, borderWidth: 1, borderColor: c.border, alignItems: "center", justifyContent: "center", backgroundColor: s.pressed || s.hovered ? c.surface2 : "transparent" })}>
    <Text numberOfLines={1} style={{ color: c.foreground, fontSize: compact ? 13 : 12, lineHeight: compact ? 18 : 16 }}>{title}</Text>
  </Pressable>;
}

/** A footer link: a few words, so its hint (required) says what it does, on hover and long-press too (invariant 1009). */
function FooterLink({ title, icon, onPress, theme, compact, hint }: { title: string; icon: string; onPress: () => void; theme: Theme; compact: boolean; hint: string }) {
  const c = theme.colors;
  return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityHint={hint} onPress={onPress} hitSlop={compact ? 0 : 4}
    style={(s: { pressed: boolean; hovered?: boolean }) => ({ flexDirection: "row", alignItems: "center", gap: 5, minHeight: compact ? 44 : 26, paddingHorizontal: 6, borderRadius: 6, backgroundColor: s.pressed || s.hovered ? c.surface2 : "transparent" })}>
    <Icon name={icon} size={13} color={c.foregroundMuted} />
    <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{title}</Text>
  </Pressable>;
}


/**
 * The popover. Paseo mounts popover content twice on web (#9103) and may leave a stray copy (#7235), so it
 * does no work on mount beyond shared, de-duplicated queries; every write is a click, and the inbox store
 * drops a second sign-off or snooze for the same agent while the first is in flight.
 */
export function PillPopover(props: PluginButtonContentProps & { deps: Deps; Canvas: ComponentType<PopoverCanvasProps>; raw: boolean; sheetTitled?: boolean }) {
  const { deps, Canvas } = props;
  const agentId = props.context === "agent" ? props.agentId : "";
  const touch = props.layout.compact;
  const c = props.theme.colors; const t = text(c, touch); const tr = useText();
  const { target, state, now, counts } = useTarget(deps, agentId, props.workspaceId);
  // the-agents-pill-counts-the-whole-tree: a chat with subagents carries its tree under the ask.
  const treeShown = counts.all > 0 && !!deps.tree;
  const browserRead = useRpc(browserStatusRpc);
  const main = !!target.workspace && target.workspace.mainAgentId === agentId;
  // The live store holds this workspace's list form; the popover reads it in full once on open (Paseo can leave a stray
  // mounted copy, so nothing here polls it: 1.4.0).
  const query = useWorkspace(deps.live, props.workspaceId, { enabled: main });
  const browser = useQuery({ queryKey: browserKey, queryFn: () => browserRead({}), enabled: main, staleTime: 0, refetchOnMount: "always" });
  const [sheet, setSheet] = useKept<{ key: string; intent: "merge" | "reviewers" } | null>(`pill:${props.workspaceId}:sheet`, null);
  const [question, setQuestion] = useKept<string | null>(`pill:${props.workspaceId}:question`, null);
  // The popover paints from the list form at once; its PR sheet and question sheet wait for this read's full workspace.
  const full = main ? query.workspace : null;
  // the-pill-leaves-an-owners-asks-to-its-own-pill: while the owner's own pill lists the run's asks and stuck items in
  // this chat, the popover's copy of the workspace has no run, so its stepper, rows and count leave them to that pill.
  const own = main ? openRowCopy<ListWorkspace>(target.workspace, full) ?? null : null;
  const w: ListWorkspace | null = own && ownerPillShows(own) ? { ...own, outsideRun: null } : own;
  useDetailGate(query.failure, !!sheet, () => setSheet(null));
  useDetailGate(query.failure, !!question, () => setQuestion(null));
  const row = target.row;
  const flagged = state?.mode === "flag";
  const running = !!row && ["running", "initializing"].includes(row.status);
  // The flagged brief's own decision is its ask above; don't repeat it as Q1 in the stepper or the count.
  const asked = briefQuestionIds(row);
  const asking = !!w && allQuestions(w).some(q => questionOpen(q) && !q.outside?.answeredThere && !asked.has(q.id) && !deferredNow(q as never, Date.now()));
  const items = w ? withoutBriefQuestions(needsYou(w, now), row) : [];
  const done = (work: () => void) => { props.close(); work(); };
  const headline = state && state.mode !== "undo" ? state.headline : null;
  // an-ask-outranks-a-pr-flag: while the workspace has something to act on, the popover leads with it and Sign off
  // steps back to secondary (one primary per popover, on every device).
  const askFirst = flagged && !!w && (asking || items.length > 0);
  const count = todoLine({ flagged, todo: state?.mode === "flag" ? state.todo : 0, section: !!w && (asking || items.length > 0), askFirst });
  const tone = headline ? headlineColor(HEADLINE_TONE[headline.key], c) : c.foregroundMuted;
  // say-it-once: a to-do that only repeats the headline keeps its controls, not its title.
  const echoed = flagged ? echoedItems(items, headline, row) : new Set<string>();
  // The count is said once (todoLine): the header's meta when the ask leads, else the section header when items show.
  const countText = todoLabel(items.length ? items : withoutBriefQuestions(target.items, row));

  // With PRs beside the view on, the open PR keeps its place whatever the popover shows: a section that
  // moves or goes never closes it (a-pr-opens-beside-its-context). Off, the dialog lives and goes with the section.
  const beside = usePrsBeside();
  const prSheet = full && <PrSheet key="pr" workspace={full} prKey={sheet?.key ?? null} intent={sheet?.intent ?? null} press={sheet} theme={props.theme} compact={touch} browserReady={browser.data?.ready ?? false} onClose={() => { setSheet(null); deps.live.refresh(); }} />;

  // 3. The workspace's own items, only when there are some: above Sign off while they are the ask (askFirst), else below it.
  const workspaceSection = w && (asking || items.length > 0) && <View style={{ gap: 8, paddingTop: flagged && !askFirst ? 12 : 0, borderTopWidth: flagged && !askFirst ? 1 : 0, borderTopColor: c.border }}>
    {count.section && <Text style={touch ? t.section : [t.small, { fontWeight: "600" }]}>{tr("app.pill.inWorkspace", { todos: todoLabel(items) })}</Text>}
    {asking
      ? <QuestionStepper workspace={w} theme={props.theme} compact={touch} bodyMaxHeight={touch ? undefined : 200} onDetails={setQuestion} onAnswered={() => deps.live.refresh()} />
      : <NeedsYouList workspace={w} theme={props.theme} compact={touch} flush untitled={echoed}
        actions={{ after: () => deps.live.refresh(), openPr: (key, intent) => setSheet({ key, intent }), openQuestion: setQuestion }} />}
    {/* one-needs-you-item-per-ask: the workspace's other asks under the questions are rows, each with its own move,
        never their titles joined into one "Also: A · B" line. */}
    {asking && items.some(i => i.kind !== "question" && !echoed.has(i.key)) && <NeedsYouList workspace={w} theme={props.theme} compact={touch} flush
      rows={items.filter(i => i.kind !== "question" && !echoed.has(i.key))} actions={{ after: () => deps.live.refresh(), openPr: (key, intent) => setSheet({ key, intent }), openQuestion: setQuestion }} />}
    {!beside && prSheet}
    {full && <QuestionSheet workspace={full} questionId={question} theme={props.theme} compact={touch} onClose={() => { setQuestion(null); deps.live.refresh(); }} />}
  </View>;

  // The 6 s after a sign-off (or Done's toast window): the pill stays a popover, and Undo is its one action.
  const doneWindow = state?.mode === "undo" && state.label === "Done";
  if (state?.mode === "undo") return <Canvas testID="follow-up-pill-popover"><View style={{ width: 380, maxWidth: "100%", gap: 10, marginTop: touch ? -12 : 0 }}>
    <PrPanelHost theme={props.theme} />
    <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
      <Icon name="Check" size={14} color={c.foregroundMuted} />
      <Text style={t.meta}>{doneWindow ? tr("app.pill.doneUndo") : tr("app.pill.readUndo")}</Text>
    </View>
    <View style={{ flexDirection: "row" }}>
      <Button theme={props.theme} compact={touch} grow={touch} kind="secondary" icon="Undo2" title={tr("app.pill.undo")} accessibilityHint={doneWindow ? tr("app.pill.undoDoneHint") : tr("app.pill.undoReadHint")}
        onPress={() => done(() => void deps.inbox.undo([agentId]))} />
    </View>
    {beside && prSheet}
  </View></Canvas>;

  // 4. Quiet footer, pinned below the scrolling body on Paseo 0.20+; on older Paseo it scrolls along, 12px below the body
  // as before (the host's gap is 8).
  const footer = <View style={{ width: 380, maxWidth: "100%", marginTop: props.raw ? 0 : 4 }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 2, rowGap: 0, marginHorizontal: -6, paddingTop: 8, borderTopWidth: 1, borderTopColor: withAlpha(c.border, 0.8) }}>
      {flagged && running && <FooterLink theme={props.theme} compact={touch} icon="BellOff" title={tr("app.pill.readMute")} hint={tr("app.pill.readMuteHint")} onPress={() => done(() => void deps.inbox.signOff([agentId], { muteTurn: true }))} />}
      {row && <FooterLink theme={props.theme} compact={touch} icon={row.enable_finish_flags ? "BellMinus" : "Bell"} title={row.enable_finish_flags ? tr("app.pill.muteFinishes") : tr("app.pill.unmuteFinishes")}
        hint={row.enable_finish_flags ? tr("app.pill.muteFinishesHint") : tr("app.pill.unmuteFinishesHint")} onPress={() => void deps.inbox.setFinishFlags(agentId, !row.enable_finish_flags)} />}
      <View style={{ flex: 1 }} />
      <FooterLink theme={props.theme} compact={touch} icon="PanelRight" title={tr("app.pill.open")} hint={tr("app.pill.openHint")} onPress={() => done(() => deps.openPanel(props.workspaceId))} />
    </View>
  </View>;

  return <Canvas testID="follow-up-pill-popover" footer={footer}><View style={{ width: 380, maxWidth: "100%", gap: 12, marginTop: touch ? -12 : 0 }}>
    <PrPanelHost theme={props.theme} />
    {/* 1. The ask, in one line. */}
    {headline ? <View style={{ gap: 3 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
        <Icon name={HEADLINE_ICON[headline.key]} size={14} color={tone} />
        {/* Phones: the host's sheet title already says "Follow-up · <label>", so the meta line doesn't repeat it. */}
        {touch
          ? <Text style={t.small}>{main ? tr("app.pill.mainAgent") : tr("app.pill.thisAgent")}{count.meta && countText ? tr("app.pill.countInWorkspace", { todos: countText }) : ""}</Text>
          : <>
            <Text style={{ color: tone, fontSize: 12, lineHeight: 16, fontWeight: "600" }}>{headline.label}</Text>
            {count.meta && !!countText && <Text style={t.small}>{tr("app.pill.countInWorkspaceDesktop", { todos: countText })}</Text>}
          </>}
      </View>
      {/* say-it-once: a question headline that isn't the brief's own decision (those leave the stepper) is the stepper's
          first card below, so its line isn't said twice. */}
      {!(asking && headline.key === "question" && !asked.size) && <Text numberOfLines={touch ? 3 : 2} style={touch ? t.ask : { color: c.foreground, fontSize: 14, lineHeight: 20, fontWeight: "600" }}>{headline.line}</Text>}
    </View> : treeShown ? null : <Text style={t.meta}>{tr("app.pill.nothing")}</Text>}

    {/* the-agents-pill-counts-the-whole-tree: the tree right under the ask, above its moves, so a blocked agent shows first; capped at ROWS_ABOVE_MOVES rows while moves follow, so they stay on screen; its heading leaves
        the counts to a phone sheet's title that already says them (invariant 176). */}
    {treeShown && <AgentTreeSection agentId={agentId} workspaceId={props.workspaceId} theme={props.theme} compact={touch} close={props.close} deps={deps.tree!} divided={!!headline} capped={flagged || askFirst} sheetTitled={!!props.sheetTitled} />}

    {askFirst && workspaceSection}

    {/* 2. Sign off, with "& next" beside it, then Later. Only for a flagged agent. */}
    {flagged && <View style={{ gap: 10, ...(askFirst ? { paddingTop: 12, borderTopWidth: 1, borderTopColor: c.border } : {}) }}>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button testID={MOVE_TEST_IDS.signOff} theme={props.theme} compact={touch} grow={touch} kind={askFirst ? "secondary" : "primary"} icon="Check" title={tr("moves.signOff")} accessibilityHint={tr("moves.signOffHint")}
          onPress={() => done(() => void deps.inbox.signOff([agentId]))} />
        <Button theme={props.theme} compact={touch} grow={touch} icon="ArrowRight" testID={MOVE_TEST_IDS.signOffNext} title={tr("moves.signOffNext")}
          onPress={() => done(() => { void deps.inbox.signOff([agentId]); deps.openNext(agentId); })} />
      </View>
      {/* Later's choices wrap onto a second line where they don't fit (nothing-hides-past-the-edge), phones included. */}
      <View testID={MOVE_TEST_IDS.later} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: touch ? 8 : 6 }}>
        <Text style={[t.meta, { marginRight: 2 }]}>{tr("moves.later")}</Text>
        {laterChoices(new Date(), tr).map(([id, title]) => <Chip key={id} testID={`${MOVE_TEST_IDS.later}-${id}`} title={touch && id === "hour" ? tr("laterChoices.hourShort") : title} laterLabel={tr("moves.later")} theme={props.theme} compact={touch} onPress={() => done(() => void deps.inbox.snooze([agentId], snoozeUntil(id, new Date())))} />)}
      </View>
    </View>}

    {!askFirst && workspaceSection}
    {main && !w && query.error && <Text style={t.meta}>{tr("app.pill.readFailed", { error: errorText(query.error) })}</Text>}
    {beside && prSheet}
  </View></Canvas>;
}
