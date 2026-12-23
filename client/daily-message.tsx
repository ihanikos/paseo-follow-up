import { useFirstWidth } from "./first-width";
import { english, type Tr } from "../shared/i18n";
// The daily message (docs/morning-brief.md#the-daily-message): today's page of the Overseer. One component every host
// draws (Home's Overseer pane now, the Overseer panel in PR 3), and the chat card the worker appends to the Overseer's
// chat once a day. The model is shared/daily-message.ts (invariant 323, the-day-is-one-message): this draws the file
// the worker wrote, the same one `daily_message` returns.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useRoutedRpc } from "./fleet";
import { pressBeside } from "./pr-link";
import { View } from "react-native";
import { type PluginClientContext, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { dailyMessageRpc, dailyMessageSeenRpc, dispatchActionsRpc, dispatchRecordsRpc, dispatchRpc, dispatchUndoRpc, regenerateDayRpc } from "../shared/contracts";
import { clock, type DayLine } from "../shared/daily-brief";
import { DAY_CARD_KIND, DAY_CARD_VERSION, dayCardSchema, dispatchFor, META_LINES, quoteSaysMore, withNeeds, type ActionItem, type DailyMessage, type DayCard, type MessageLine, type MessageOpen } from "../shared/daily-message";
import { againSource, type DispatchRecord } from "../shared/dispatch";
import { startOf } from "../shared/linear-queue";
import { errorText } from "../shared/errors";
import { Button, IconButton, text, type Theme } from "./kit";
import { Pressable, Text } from "./text";
import { withAlpha } from "./theme";
import { appLookedAt, onLookedAtChange } from "./visibility";
import { RichText } from "./rich-text";
import { CatchUpButton } from "./catch-up";
import { openNew } from "./new";
import { followDispatch } from "./dispatch-toast";
import { openLinkQuietly } from "./open-link";
import { useFeatureOn } from "./features";
import { useChatCardsOn } from "./display-store";
import { pushToast } from "./toast-store";
import { BuiltFrom, EvidenceLinks, SourceTile } from "./source-strip";
import { connectInFooter, sourceFace, type Evidence } from "../shared/source-display";
import type { LayoutChangeEvent } from "react-native";
import { useText } from "./i18n";
import { FleetNeeds } from "./fleet-view";
import type { HomeSources } from "./home-data";
import { dateText } from "../shared/kept-intl";

type Hover = { hovered?: boolean; pressed?: boolean; focused?: boolean };
type Nav = { openWorkspace(r: { workspaceId: string }): void } | null | undefined;
export type DayView = { message: DailyMessage | null; running: boolean; timeZone: string; lastRegenAt: string | null };

/** While a build runs the view reads again this often (Regenerate answers at once; the build takes a few seconds). */
export const RUNNING_POLL_MS = 3000;

/**
 * Today's message: read when the host mounts and whenever `revision` (the home feed's day signal) moves; polled only
 * while a build runs. Never a timer otherwise.
 */
export function useDailyMessage(revision: string): { view: DayView | null; error: string | null; regenerate: () => Promise<void>; seen: () => void } {
  const tr = useText();
  const read = useRoutedRpc(dailyMessageRpc), regen = useRoutedRpc(regenerateDayRpc), markSeen = useRoutedRpc(dailyMessageSeenRpc);
  const [view, setView] = useState<DayView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { const r = await read({}); setView({ message: r.message as DailyMessage | null, running: r.running, timeZone: r.timeZone, lastRegenAt: r.lastRegenAt }); setError(null); }
    catch (e) { setError(errorText(e)); }
  }, [read]);
  useEffect(() => { void load(); }, [load, revision]);
  const running = !!view?.running;
  useEffect(() => { if (!running) return; const t = setInterval(() => void load(), RUNNING_POLL_MS); return () => clearInterval(t); }, [running, load]);
  const regenerate = useCallback(async () => {
    try {
      const r = await regen({});
      if (r.state === "recent") pushToast("info", tr("home.useDailyMessage.updatedRegenerateAgainInAFewMinutes", { time: r.at ? clockOf(r.at, view?.timeZone) : tr("home.useDailyMessage.aMomentAgo") }));
      setView(v => v ? { ...v, running: r.state !== "recent" } : v);
    } catch (e) { pushToast("error", errorText(e)); }
  }, [regen, view?.timeZone, tr]);
  const seen = useCallback(() => { void markSeen({}).catch(() => undefined); }, [markSeen]);
  return { view, error, regenerate, seen };
}

const clockOf = (iso: string, timeZone?: string) => dateText(new Date(iso), "en-GB", { hour: "2-digit", minute: "2-digit", ...(timeZone ? { timeZone } : {}) });

/**
 * A section header in Home's small caps (the kit's desktop `section`, Follow-up's one group-head style), on desktop and
 * phones alike: the message is Follow-up's, so it reads like Home rather than like Paseo's sentence-case settings.
 */
export const sectionHead = (c: Theme["colors"]) => text(c, false).section;

export function Section({ theme, compact, title, count, open: initial = true, children }: { theme: Theme; compact: boolean; title: string; count?: number; open?: boolean; children: ReactNode }) {
  const c = theme.colors;
  const [open, setOpen] = useState(initial);
  return <View style={{ gap: 4 }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`${title}${count !== undefined ? `, ${count}` : ""}`} onPress={() => setOpen(v => !v)}
      style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: compact ? 44 : 28 }}>
      <Text accessibilityRole="header" style={sectionHead(c)}>{title}</Text>
      {count !== undefined && <Text style={[sectionHead(c), { fontVariant: ["tabular-nums"] }]}>{String(count)}</Text>}
      <Icon name={open ? "ChevronDown" : "ChevronRight"} size={12} color={c.foregroundMuted} />
    </Pressable>
    {open && children}
  </View>;
}

export function LineRow({ theme, compact, icon, iconColor, title, meta, onPress, lead, evidence }: { theme: Theme; compact: boolean; icon?: string; iconColor?: string; title: string; meta: string | null; onPress?: () => void; lead?: ReactNode; evidence?: ReactNode }) {
  const c = theme.colors; const t = text(c, compact);
  return <Pressable accessibilityRole={onPress ? "button" : undefined} accessibilityLabel={meta ? `${title}. ${meta}` : title} onPress={onPress} disabled={!onPress}
    style={(s: Hover) => ({ flexDirection: "row", gap: 10, alignItems: "flex-start", paddingVertical: compact ? 8 : 5, paddingHorizontal: 8, marginHorizontal: -8, borderRadius: 6, minHeight: compact ? 44 : undefined,
      backgroundColor: onPress && s.hovered ? c.surface1 : "transparent" })}>
    {lead ?? <View style={{ width: 16, alignItems: "center", paddingTop: 2 }}><Icon name={icon ?? "Dot"} size={compact ? 15 : 14} color={iconColor ?? c.foregroundMuted} /></View>}
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text style={lead ? t.label : t.body}>{title}</Text>
      {/* Clamped as Home's row clamps its line (invariant 388); the whole line is in the label above. */}
      {!!meta && <Text style={t.meta} numberOfLines={META_LINES(compact)}>{meta}</Text>}
      {evidence}
    </View>
    {lead && onPress ? <Icon name="ChevronRight" size={14} color={c.foregroundMuted} /> : null}
  </Pressable>;
}

/**
 * Open a workspace (Dispatch's first action, the same toast and Undo as the rest of Follow-up) and ⋯ (the Dispatch
 * dialog): quiet text buttons, always shown (a phone has no hover), beside the meta line where they fit and wrapping
 * under it where they don't. Catch up stays the message's one filled button.
 */
function ActionRow({ theme, compact, a, first, navigation, onRow, evidence }: { theme: Theme; compact: boolean; a: ActionItem; first: boolean; navigation: Nav; onRow: (key: string) => void; evidence?: ReactNode }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const send = useRoutedRpc(dispatchRpc), readActions = useRoutedRpc(dispatchActionsRpc), readRecords = useRoutedRpc(dispatchRecordsRpc), undo = useRoutedRpc(dispatchUndoRpc);
  const dispatchOn = useFeatureOn("dispatch");
  const [busy, setBusy] = useState(false);
  const start = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const first = (await readActions({})).actions[0];
      if (!first) { openNew({ source: a.source }); return; }
      const out = await send({ ...dispatchFor(a), actionId: first.id }) as { record: DispatchRecord };
      followDispatch(out.record, {
        read: () => readRecords({}) as Promise<{ records: DispatchRecord[] }>,
        undo: dispatchId => undo({ dispatchId }) as Promise<DispatchRecord>,
        openWorkspace: navigation ? workspaceId => navigation.openWorkspace({ workspaceId }) : undefined,
        retry: (r, field) => openNew({ source: againSource(r.source), reopen: field }),
      });
    // Dispatch can't start it as it is (which project?): its dialog opens on the item and asks there, so no error toast
    // says the same thing first (the renders: "Which project? Projects: app (prj_…)" above the dialog asking it).
    } catch { openNew({ source: a.source }); }
    finally { setBusy(false); }
  };
  const buttons = a.workspace
    ? <Button theme={theme} compact={compact} kind="ghost" icon="SquareArrowOutUpRight" title={a.workspace.title} accessibilityLabel={tr("home.actionRow.open", { title: a.workspace.title })} onPress={() => onRow(a.workspace!.key)} />
    : dispatchOn ? <>
        <Button theme={theme} compact={compact} kind="ghost" icon="Plus" title={tr("home.actionRow.openAWorkspace")} shortTitle={tr("home.actionRow.openShort")} loading={busy} accessibilityLabel={tr("home.actionRow.openAWorkspaceFor", { title: a.title })} onPress={() => void start()} />
        <IconButton theme={theme} compact={compact} icon="Ellipsis" label={tr("home.actionRow.moreWaysToStart", { title: a.title })} onPress={() => openNew({ source: a.source })} />
      </> : null;
  const quote = quoteSaysMore(a.title, a.quote) ? a.quote : null;
  const pad = compact ? 14 : 11; // Button's paddingHorizontal (client/kit.tsx)
  return <View style={{ flexDirection: "row", gap: 10, alignItems: "flex-start", paddingVertical: compact ? 10 : 8, borderTopWidth: first ? 0 : 1, borderTopColor: c.border }}>
    <SourceTile theme={theme} compact={compact} face={a.evidence?.[0] ? faceOf(a.evidence[0]) : null} icon={a.kind === "chat" ? "MessageSquare" : "CircleDot"} />
    <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
      <Text style={t.label}>{a.title}</Text>
      {/* The meta line and the buttons share a row; the buttons wrap under it when the words leave no room. */}
      {/* The button's own padding is pulled back, so wrapped under the line its icon starts where the words do. */}
      {/* At most the column's width (a-split-pane-fits-its-column): in a narrow pane the kit Button gets less room and
          draws a shorter whole form ("Open", then its icon) instead of pushing ⋯ past the pane. */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8 + pad }}>
        <Text style={[t.meta, { flexShrink: 1 }]}>{a.who}</Text>
        {buttons && <View style={{ flexDirection: "row", alignItems: "center", marginLeft: -pad, maxWidth: "100%", flexShrink: 1, minWidth: 0 }}>{buttons}</View>}
      </View>
      {!!quote && <Pressable accessibilityRole={a.url ? "link" : undefined} disabled={!a.url} onPress={e => a.url && openTold(a.url, e)}
        style={{ borderLeftWidth: 2, borderLeftColor: withAlpha(c.foregroundMuted, 0.35), paddingLeft: 8, marginTop: 4 }}>
        <Text style={[t.meta, { color: c.foreground }]}>{`“${quote}”`}</Text>
      </Pressable>}
      {evidence}
    </View>
  </View>;
}

/** A link the message carries: a PR opens beside the message, anything else in the browser. */
const openTold = (url: string, e?: unknown) => pressBeside(url, () => openLinkQuietly(url), e);
const faceOf = (e: Evidence) => sourceFace(e.source);

/** Where a line goes: its Home row, Dispatch on its issue, or its link. */
const opener = (open: MessageOpen | null, onRow: (key: string) => void, dispatchOn: boolean): ((e?: unknown) => void) | undefined =>
  !open ? undefined : open.kind === "row" ? () => onRow(open.key) : open.kind === "issue" ? (dispatchOn ? () => openNew({ source: startOf(open) }) : open.url ? e => openTold(open.url!, e) : undefined) : e => openTold(open.url, e);

/** The "Updated 09:02 · Linear, Slack" words for the date line; no reads: where it came from instead. */
export function readWords(m: Pick<DailyMessage, "readAt" | "sources">, timeZone: string, tr: Tr = english): string {
  return m.readAt ? tr("home.readWords.updated", { time: clockOf(m.readAt, timeZone), sources: m.sources.length ? tr("home.readWords.sources", { sources: m.sources.join(", ") }) : "" }) : tr("home.readWords.fromGitHubAndYourWorkspaces");
}

/**
 * Today's message: date and what's in it, Catch up on what Needs you lists, then what to do first and what happened:
 * Action items, Your main tasks, Since yesterday, the day; and its footer (buttons only: when it was updated and from what sits in the date line). Zero sources: the card that says what connecting adds.
 */
export function DailyMessageView({ theme, compact, view, regenerate, navigation, onRow, onSetup, catchUp, openQueue, onSource, rowShown = false, needs = 0 }: {
  theme: Theme; compact: boolean;
  view: DayView; regenerate: () => void; navigation: Nav; onRow: (key: string) => void; onSetup?: () => void;
  /** "Catch up on N that need you": the workspaces Needs you lists, which Your main tasks leaves out. */
  catchUp?: { count: number; onPress: () => void } | null;
  /** The queue screen (`?view=queue`): a link in the footer beside Regenerate, when the round read Linear. */
  openQueue?: () => void;
  /** A source mark in the date line was tapped: the panel opens that source's detail under its strip. */
  onSource?: (id: string) => void;
  /** The panel's header row (with its own Connect) is on screen: the footer offers no second Connect. */
  rowShown?: boolean;
  /** What waits on the developer now (the pill's number): the headline's clause, "· 3 need you" (#884). 0 adds nothing. */
  needs?: number;
}) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const dispatchOn = useFeatureOn("dispatch");
  const [width, setWidth] = useState(0);
  const box = useFirstWidth(compact ? 1 : width, setWidth);
  const m = view.message;
  if (!m) return <View style={{ gap: 8 }}>
    <Text style={t.meta}>{view.running ? tr("home.dailyMessageView.buildingTodaySMessage") : tr("home.dailyMessageView.todaySMessageComesWithTheMorningRead")}</Text>
    {!view.running && <View style={{ flexDirection: "row" }}><Button theme={theme} compact={compact} icon="RefreshCw" title={tr("home.dailyMessageView.buildItNow")} onPress={regenerate} /></View>}
  </View>;
  const zero = m.actions === null;
  const now = Date.parse(m.createdAt);
  const ev = (items?: Evidence[]) => items?.length ? <EvidenceLinks theme={theme} compact={compact} items={items} now={now} timeZone={view.timeZone} /> : undefined;
  const wide = !compact && width >= 980;
  const clockWords = m.readAt ? tr("home.dailyMessageView.updated", { time: clockOf(m.readAt, view.timeZone) }) : null;
  const head = <View style={{ gap: 6 }}>
    {/* The date, then what it was built from on its own line: the marks, or words for a message saved before 2.8.1. */}
    {m.reads?.some(r => r.state !== "skipped") ? <>
      <Text style={t.meta}>{[m.date, clockWords].filter(Boolean).join(" · ")}</Text>
      <BuiltFrom theme={theme} compact={compact} reads={m.reads} onSelect={id => onSource?.(id)} />
    </> : <Text style={t.meta}>{[m.date, clockWords, zero ? tr("home.dailyMessageView.fromGitHubAndYourWorkspaces") : m.sources.length ? m.sources.join(", ") : null].filter(Boolean).join(" · ")}</Text>}
    <Text accessibilityRole="header" style={[t.headline, !compact && { fontSize: 24, lineHeight: 31 }]}>{withNeeds(m.headline, needs, tr)}</Text>
  </View>;
  const actions = !!m.actions?.length && <Section theme={theme} compact={compact} title={tr("home.dailyMessageView.actionItems")} count={m.actions.length}>
    <View>{m.actions.map((a, i) => <ActionRow key={a.id} theme={theme} compact={compact} a={a} first={i === 0} navigation={navigation} onRow={onRow} evidence={ev(a.evidence)} />)}</View>
  </Section>;
  const tasks = m.tasks.length > 0 && <Section theme={theme} compact={compact} title={tr("home.dailyMessageView.yourMainTasks")} count={m.tasks.length}>
    {m.tasks.map((k, i) => <LineRow key={k.id} theme={theme} compact={compact} title={k.title} meta={k.why || null} onPress={opener(k.open, onRow, dispatchOn)} evidence={ev(k.evidence)}
      lead={<SourceTile theme={theme} compact={compact} face={null}><Text style={[t.label, { fontVariant: ["tabular-nums"] }]}>{String(i + 1)}</Text></SourceTile>} />)}
  </Section>;
  const since = m.since.length > 0 && <Section theme={theme} compact={compact} title={tr("home.dailyMessageView.sinceYesterday")} count={m.since.length}>
    {m.since.map((l: MessageLine) => <LineRow key={l.id} theme={theme} compact={compact} title={l.title} meta={l.meta} onPress={opener(l.open, onRow, dispatchOn)} evidence={ev(l.evidence)}
      lead={<SourceTile theme={theme} compact={compact} face={l.evidence?.[0] ? faceOf(l.evidence[0]) : null} icon={l.icon} warn={l.warn} />} />)}
  </Section>;
  const dayPart = m.day_line && <Section theme={theme} compact={compact} title={tr("home.dailyMessageView.theDay")} open={!compact}>
    <DayLineView day={m.day_line} theme={theme} compact={compact} />
    {m.day_line.meetings.length > 0 && <Text style={t.meta}>{m.day_line.meetings.map(x => `${x.title} ${x.time}`).join(" · ")}</Text>}
  </Section>;
  return <View ref={box} style={{ gap: compact ? 16 : 20 }} onLayout={(e: LayoutChangeEvent) => setWidth(Math.round(e.nativeEvent.layout.width))}>
    {head}
    {catchUp && catchUp.count > 0 && <CatchUpButton theme={theme} compact={compact} count={catchUp.count} onPress={catchUp.onPress} rows />}
    {wide ? <View style={{ flexDirection: "row", gap: 32, alignItems: "flex-start" }}>
      <View style={{ flex: 1, minWidth: 0, gap: 20 }}>{actions}{tasks}</View>
      <View style={{ flex: 1, minWidth: 0, gap: 20 }}>{since}{dayPart}</View>
    </View> : <>{actions}{tasks}{since}{dayPart}</>}
    {!m.reads?.length && m.errors.length > 0 && <Text style={[t.meta, { color: c.statusWarning }]}>{m.errors.join(" · ")}</Text>}
    {/* Connect lives in the panel's header row; the footer offers it only where that row isn't drawn (connectInFooter). */}
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", paddingTop: 8, borderTopWidth: 1, borderTopColor: c.border }}>
      <Button theme={theme} compact={compact} icon="RefreshCw" title={tr("home.dailyMessageView.regenerate")} loading={view.running} onPress={regenerate} />
      {!zero && openQueue && m.sources.includes("Linear") && <Button theme={theme} compact={compact} kind="ghost" icon="ListOrdered" title={tr("home.dailyMessageView.yourLinearQueue")} accessibilityHint={tr("home.dailyMessageView.everyIssueByPriority")} onPress={openQueue} />}
      {zero && onSetup && connectInFooter({ rowShown, connected: 0 }) && <Button theme={theme} compact={compact} kind="ghost" icon="Plug" title={tr("home.dailyMessageView.connectASource")} accessibilityHint={tr("home.dailyMessageView.slackLinearYourCalendarAndMore")} onPress={onSetup} />}
    </View>
  </View>;
}

/** The chat card: the day's title and what's inside; a tap opens the message on Home and marks it read. */
export function DayCardView({ card, theme, compact, onOpen, needs = 0 }: { card: DayCard; theme: Theme; compact: boolean; onOpen: () => void; needs?: number }) {
  const c = theme.colors;
  const tr = useText();
  // Today's card says what waits now, as the row and the message do (#884); an older day's card keeps its own words.
  const title = withNeeds(card.title, needs, tr);
  return <Pressable accessibilityRole="link" accessibilityLabel={tr("home.dayCardView.openTodaySMessage", { title, line: card.line })} onPress={onOpen}
    style={(s: Hover) => ({ flexDirection: "row", gap: 10, alignItems: "flex-start", borderRadius: 10, borderWidth: 1, borderColor: c.border, paddingHorizontal: compact ? 14 : 12, paddingVertical: compact ? 12 : 10,
      maxWidth: compact ? undefined : 560, width: "100%", backgroundColor: s.hovered || s.pressed ? c.surface2 : c.surface1 })}>
    <View style={{ width: compact ? 32 : 28, height: compact ? 32 : 28, borderRadius: 7, backgroundColor: c.surface2, alignItems: "center", justifyContent: "center" }}>
      <Icon name="CalendarDays" size={15} color={c.foregroundMuted} />
    </View>
    <View style={{ flex: 1, minWidth: 0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <RichText plain numberOfLines={compact ? 2 : 1} style={{ flex: 1, color: c.foreground, fontSize: compact ? 14 : 13, lineHeight: compact ? 20 : 18, fontWeight: "600" }}>{title}</RichText>
        <Icon name="ChevronRight" size={14} color={c.foregroundMuted} />
      </View>
      <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, marginTop: 1 }}>{card.line}</Text>
    </View>
  </Pressable>;
}


// The day on one line (moved here from the brief pane, which the Overseer panel replaced).
const pct = (m: number, d: DayLine) => `${((m - d.from) / (d.to - d.from)) * 100}%` as `${number}%`;

/**
 * Today on one line (DESIGN.md: colour carries meaning, so no status colour here): the track, meetings as solid marks,
 * the longest open stretch still ahead as a quiet fill, now as a thin rule in ink.
 */
export function DayLineView({ day, theme, compact }: { day: DayLine; theme: Theme; compact: boolean }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const ticks = [day.from, ...[12 * 60, 16 * 60].filter(m => m > day.from && m < day.to), day.to];
  const label = day.meetings.length
    ? tr("home.dayLineView.todaySMeetings", { meetings: day.meetings.map(m => tr("home.dayLineView.at", { title: m.title, time: m.time })).join(", "), currentTime: day.now !== null ? tr("home.dayLineView.now", { time: clock(day.now) }) : "", openTime: day.longest ? tr("home.dayLineView.longestOpenStretchAheadTo", { start: clock(day.longest.from), end: clock(day.longest.to) }) : "" })
    : tr("home.dayLineView.noMeetingsToday");
  const span = (from: number, to: number) => ({ left: pct(from, day), width: pct(to - from + day.from, day) });
  return <View accessible accessibilityLabel={label} style={{ height: 36 }}>
    <View style={{ position: "absolute", left: 0, right: 0, top: 11, height: 2, borderRadius: 1, backgroundColor: c.border }} />
    {day.longest && <View style={{ position: "absolute", ...span(day.longest.from, day.longest.to), top: 7, height: 10, borderRadius: 5, backgroundColor: c.surface2, borderWidth: 1, borderColor: c.border }} />}
    {day.meetings.map((m, i) => <View key={`m${i}`} style={{ position: "absolute", ...span(m.from, m.from + Math.max(m.to - m.from, 12)), top: 5, height: 14, borderRadius: 3, backgroundColor: c.foregroundMuted }} />)}
    {day.now !== null && <View style={{ position: "absolute", left: pct(day.now, day), top: 1, width: 2, height: 22, marginLeft: -1, borderRadius: 1, backgroundColor: c.foreground }} />}
    {ticks.map((m, i) => <Text key={`t${m}`} importantForAccessibility="no" style={[t.small, { position: "absolute", top: 22, ...(i === 0 ? { left: 0 } : i === ticks.length - 1 ? { right: 0 } : { left: pct(m, day), marginLeft: -12, width: 24, textAlign: "center" as const }) }]}>{clock(m).slice(0, 2)}</Text>)}
  </View>;
}

/** How long the message must be on screen, in a window the developer is looking at, before it counts as read. */
export const SEEN_DWELL_MS = 1500;

/**
 * Marks today's message read once, when the developer has seen it with its dot on (the-dot-means-unseen). Opened on
 * purpose (`opened`: the Overseer row, the day's chat card, the phone's screen) it is read at once. Shown on its own
 * (Home's detail pane with nothing selected) it counts only once it has been on screen (`onScreen`) in a window being
 * looked at (`appLookedAt`: visible and focused; on a phone the app active) for `SEEN_DWELL_MS`. 2026-12-09, PR 4's
 * renders: Home's default pane marked the message read as soon as Home drew, even in a background window at 09:00,
 * so a desktop never showed the dot.
 */
export function useSeenOnShow(dot: boolean, seen: () => void, opened = true, onScreen = true) {
  const looked = useSyncExternalStore(onLookedAtChange, appLookedAt, appLookedAt);
  const done = useRef(false);
  useEffect(() => {
    if (!dot) { done.current = false; return; }
    if (done.current) return;
    if (opened) { done.current = true; seen(); return; }
    if (!looked || !onScreen) return;
    const t = setTimeout(() => { if (appLookedAt()) { done.current = true; seen(); } }, SEEN_DWELL_MS);
    return () => clearTimeout(t);
  }, [dot, opened, looked, onScreen, seen]);
}

export function contributeDayCard(client: PluginClientContext, onOpen: () => void, sources: HomeSources) {
  // Cards in the chat off (off-means-fully-off): a card appended before stays in the timeline, drawn as nothing.
  const Component = ({ item, theme, layout }: PluginTimelineItemProps<DayCard>) => useChatCardsOn()
    ? <TodayCard sources={sources} card={item.data} theme={theme as Theme} compact={!!layout?.compact} onOpen={onOpen} /> : null;
  return client.addTimelineRenderer({ kind: DAY_CARD_KIND, version: DAY_CARD_VERSION, schema: dayCardSchema, Component });
}

/** A day card that is today's (the row's signal names its day) carries the pill's number, every host's (#884). */
function TodayCard({ sources, card, ...rest }: { sources: HomeSources; card: DayCard; theme: Theme; compact: boolean; onOpen: () => void }) {
  const signal = useSyncExternalStore(sources.extras.subscribe, sources.extras.day, sources.extras.day);
  if (signal?.day !== card.day) return <DayCardView card={card} {...rest} />;
  return <FleetNeeds own={sources}>{needs => <DayCardView card={card} needs={needs} {...rest} />}</FleetNeeds>;
}
