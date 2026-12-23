import { pressBeside } from "./pr-link";
import { AfterDelay, SkeletonRows, Spinner, skeletonColor } from "./motion";
import { useRoutedRpc } from "./fleet";
import { ActivityLink } from "./activity-link";
import { SourceMark } from "./source-strip";
import { sourceFace } from "../shared/source-display";
import { openFold } from "./fold";
import { Lined, MoreRow, OpenRow, Row, SubBody, SubRow, ChipGroup } from "./settings-rows";
import type { Tr } from "../shared/i18n";
import { useEffect, useRef, useState } from "react";
import { openLinkQuietly } from "./open-link";
import { PagedRows } from "./paged-list";
import { View } from "react-native";
import { Icon, SettingsSelect, SettingsSwitch, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pressable, Text } from "./text";
import { Button, IconButton, Switch, errorText, text, type Theme } from "./kit";
import { withAlpha } from "./theme";
import { CompassReadNow, Warning, compassKey, type CompassView } from "./compass-settings";
import { briefSettingsRpc, briefSourcesRpc, setBriefPlanRpc, setBriefSettingsRpc, setBriefSourcesRpc } from "../shared/contracts";
import { ASK_COST, GITHUB_SOURCE, PASEO_SOURCE, inputRole, type BriefSource, type SourcesChange, type SourcesView } from "../shared/brief-sources";
import { ASK } from "../shared/ask";
import { QUEUE_STATE_TYPES, WEEKDAYS, defaultWorkdays, isZone, type Weekday } from "../shared/linear-queue";
import {
  PLAN_MODES, planCard, queueStateLabel, type BriefSettingsView, type PlanChange, type PlanMode, type PlanView, type QueueChange,
} from "../shared/morning-brief";
import { useOptimisticSetting } from "./optimistic-setting";
import { settingUnsettled } from "./setting-mutation";
import { inputsShown, planShown, queueShown } from "./settings-shown";
import { Field } from "./field";
import { EndpointFold } from "./mcp-endpoint";
import { useText } from "./i18n";
import { dateText } from "../shared/kept-intl";
import { heldLine } from "../shared/held";

export const briefSettingsKey = ["follow-up", "brief-settings"];
export const briefSourcesKey = ["follow-up", "brief-sources"];
const MODE_LABEL: Record<PlanMode, string> = { compass: "From a source", link: "A link", off: "Off" };

type Look = { theme: Theme; compact: boolean };

export function useBriefSettings(enabled: boolean) {
  const read = useRoutedRpc(briefSettingsRpc);
  return useQuery({ queryKey: briefSettingsKey, enabled, queryFn: async () => await read({}) as BriefSettingsView, refetchInterval: 15_000 });
}

/**
 * The built-in inputs' read: every server the host has (mcpproxy, or the developer's Claude Code and Codex), matched by
 * its tools (never its name), plus GitHub and Paseo. Opening Settings asks the host again (once per visit); after that
 * the screen only re-reads Follow-up's own state.
 */
export function useSourcesView(enabled: boolean) {
  const read = useRoutedRpc(briefSourcesRpc); const write = useRoutedRpc(setBriefSourcesRpc);
  const cache = useQueryClient();
  const checked = useRef(false);
  // While the host is being asked or a source read again, look again soon; otherwise every 15 s.
  const query = useQuery({ queryKey: briefSourcesKey, enabled, refetchInterval: q => q.state.data?.checking || q.state.data?.retrying.length || q.state.data?.previewing?.length ? 1_500 : 15_000,
    queryFn: async () => { const check = !checked.current; checked.current = true; return await read({ check }) as SourcesView; } });
  const change = useOptimisticSetting({ queryKey: briefSourcesKey, write: async (input: SourcesChange) => await write(input) as SourcesView, apply: inputsShown,
    onSuccess: () => void cache.invalidateQueries({ queryKey: compassKey }) });
  return { query, change };
}
export type SourcesState = ReturnType<typeof useSourcesView>;

/** Every input the list shows: what Follow-up reads, then the servers Ask could read that are off. Paseo's own state is always read, and GitHub is GitHub's row. */
export const listedInputs = (rows: readonly BriefSource[]) => {
  const own = rows.filter(r => r.kind !== "skipped" && r.id !== PASEO_SOURCE && r.id !== GITHUB_SOURCE);
  return [...own.filter(r => r.kind !== "ask" || r.on), ...own.filter(r => r.kind === "ask" && !r.on)];
};
/** The input Slack's own row holds: the first chat server that is Slack. */
export const slackInput = (rows: readonly BriefSource[]) => rows.find(r => r.recipe === "chat" && r.kind !== "skipped" && sourceFace(r).brand === "slack") ?? null;

/** What a row says: what it is for and when it was read, or what is wrong. */
function inputLine(row: BriefSource, tr: Tr): string {
  if (row.on && bad(row)) return row.detail ?? tr(row.health === "sign-in" ? "settings.connections.signIn" : "settings.connections.failed");
  if (row.on && row.heldUntil && row.detail) return heldLine({ why: row.detail, until: row.heldUntil, retry: row.heldRetry }, Date.now());
  if (!row.on) return row.detail ?? (row.kind === "ask" ? tr(row.asked ? "settings.connections.askOff" : "settings.connections.askNew") : tr("settings.connections.off"));
  const role = inputRole(row), asked = row.kind === "ask" ? row.asked : null;
  return [asked && !asked.preview && !asked.error ? tr("settings.connections.asked", { count: asked.items.length }) : tr(role === "Sets your priorities" ? "settings.connections.order" : role === "Doc places" ? "settings.connections.docs" : "settings.connections.background"),
    row.adds, row.health === "ok" && row.readAt ? tr("settings.connections.readAt", { time: clock(row.readAt) }) : null].filter(Boolean).join(" · ");
}
const bad = (row: BriefSource) => row.on && (row.health === "failed" || row.health === "sign-in");

type InputProps = Look & { row: BriefSource; view: BriefSettingsView; sources: SourcesState };
/** Its switch, and the way out when a read failed: Retry, or Check again once it is signed in. */
function InputControls({ row, sources, theme, compact }: Omit<InputProps, "view">) {
  const tr = useText(); const { query, change } = sources; const look = { theme, compact };
  const pending = change.isPending ? change.variables : null, name = sourceFace(row).name;
  return <>
    {bad(row) && (row.health === "failed"
      ? <Button {...look} title={tr("settings.connections.retry")} accessibilityLabel={`${tr("settings.connections.retry")}: ${name}`} loading={!!query.data?.retrying.includes(row.id) || pending?.retry === row.id} onPress={() => change.mutate({ retry: row.id })} />
      : <Button {...look} title={tr("settings.connections.checkAgain")} accessibilityLabel={`${tr("settings.connections.checkAgain")}: ${name}`} loading={!!query.data?.checking || !!pending?.check} onPress={() => change.mutate({ check: true })} />)}
    {/* An Ask server turns on only from a fresh preview, inside its row (the server refuses otherwise). */}
    {row.canToggle && !(row.kind === "ask" && !row.on) && <Switch {...look} label="" accessibilityLabel={`Read ${name}`} value={row.on} onChange={on => change.mutate({ on: { [row.id]: on } })} />}
  </>;
}

function ChatWindow({ view, theme, compact }: Look & { view: BriefSettingsView; /** Settings search has it once, in Slack's row. */ unlisted?: boolean }) {
  const tr = useText(); const windows = useQueueChange();
  return <Lined theme={theme} compact={compact} sub fold="brief.slack"><SettingsSelect label={tr("settings.connections.messages")} hint={tr("settings.hints.chatWindow")} value={String(view.queue.chatHours)}
    options={[24, 48, 72].map(h => ({ value: String(h), label: tr("settings.connections.lastHours", { count: h }) }))} onValueChange={v => windows.mutate({ chatHours: Number(v) as 24 | 48 | 72 })} /></Lined>;
}
/** One input's own setting: the queue's states, how far back chat is read, the calendar's days. */
function InputSetting({ row, view, theme, compact }: Omit<InputProps, "sources">) {
  const tr = useText(); const windows = useQueueChange(); const q = view.queue; const look = { theme, compact };
  if (row.recipe === "linear") return <SubRow {...look} fold="brief.linear" label={tr("settings.connections.states")} hint={tr("settings.connections.statesHint")}
    below={<ChipGroup label={tr("settings.connections.states")} options={QUEUE_STATE_TYPES.map(st => ({ value: st, label: queueStateLabel(st) }))} value={q.states} onChange={states => windows.mutate({ states: states as typeof q.states })} {...look} />} />;
  if (row.recipe === "chat") return <ChatWindow {...look} view={view} unlisted />;
  if (row.recipe === "calendar") return <Lined {...look} sub fold="brief.calendar"><SettingsSelect label={tr("settings.connections.meetings")} hint={tr("settings.hints.meetingsWindow")} value={String(q.calendarDays)}
    options={[{ value: "1", label: tr("settings.connections.today") }, { value: "2", label: tr("settings.connections.tomorrow") }]} onValueChange={v => windows.mutate({ calendarDays: Number(v) as 1 | 2 })} /></Lined>;
  return null;
}

/** What is under every input: the command that signs it in, and the reads before this one. */
function InputEnd({ row, theme, compact }: Look & { row: BriefSource }) {
  const c = theme.colors; const tr = useText(); const toast = useToast();
  if (!bad(row)) return null;
  return <SubBody theme={theme} compact={compact}>
    {row.command && <View style={{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", maxWidth: "100%", paddingLeft: 10, borderRadius: 6, backgroundColor: c.surface2 }}>
      <Text selectable numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: MONO.fontFamily }}>{row.command}</Text>
      <IconButton theme={theme} compact={compact} icon="Copy" label={`Copy ${row.command}`} onPress={() => { void copyText(row.command!).then(() => toast.show("Copied", { variant: "success" }), () => toast.error("Couldn't copy here")); }} />
    </View>}
    <ActivityLink theme={theme} touch={compact} title={tr("settings.connections.pastReads")} section="jobs" testID="follow-up-source-history" />
  </SubBody>;
}

/**
 * The built-in inputs as rows of Connected (docs/compass.md#settings, one-place-for-priority-inputs): each with its
 * switch, what it is for, its health, and inside it its own setting. A server Follow-up has no built-in reads for is
 * asked: off until a preview here shows what it would add.
 */
export function InputRows({ rows, view, sources, theme, compact }: Look & { rows: readonly BriefSource[]; view: BriefSettingsView; sources: SourcesState }) {
  const c = theme.colors; const tr = useText(); const look = { theme, compact };
  const { query, change } = sources;
  return <PagedRows items={rows as BriefSource[]} theme={theme} compact={compact} noun="sources" row={row => {
    const face = sourceFace(row), ask = row.kind === "ask" && !row.on;
    // The first of a kind in the whole list has the plain id, the one Settings search opens, whichever page is drawn.
    const kind = row.recipe && rows.find(r => r.recipe === row.recipe) === row ? row.recipe : row.id;
    const head = { ...look, title: face.name, mark: <SourceMark theme={theme} face={face} state={row.on ? "ok" : "off"} size={15} color={c.foreground} />, line: [row.recipe && rows.some(r => r !== row && r.recipe === row.recipe) ? row.server : null, inputLine(row, tr)].filter(Boolean).join(" · "), tone: !row.on || row.heldUntil ? null : bad(row) ? "warn" as const : "ok" as const, controls: <InputControls row={row} sources={sources} {...look} /> };
    const inside = ask || bad(row) || row.recipe === "linear" || row.recipe === "chat" || row.recipe === "calendar";
    if (!inside) return <Row key={row.id} {...head} slot />;
    const previewing = !!query.data?.previewing.includes(row.id) || change.isPending && change.variables?.preview === row.id;
    return <OpenRow key={row.id} id={`brief.${kind}`} {...head} opener={ask && !row.asked && <Button {...look} title={tr("settings.connections.preview")} accessibilityLabel={`Preview what Ask would read from ${face.name}`} onPress={() => { openFold(`brief.${kind}`); change.mutate({ preview: row.id }); }} />}>
      <InputSetting row={row} view={view} {...look} />
      {ask && <SubBody {...look}><AskPreview row={row} previewing={previewing} fresh={!!row.asked?.canTurnOn} sweepAt={view.queue.sweepAt} onPreview={() => change.mutate({ preview: row.id })} onToggle={on => change.mutate({ on: { [row.id]: on } })} busy={change.isPending} {...look} /></SubBody>}
      <InputEnd row={row} {...look} />
    </OpenRow>;
  }} />;
}

/** Slack's messages, inside Slack's row: how far back, and a switch of its own beside the one that messages the Assistant. */
export function SlackReadRows({ row, view, sources, theme, compact }: InputProps) {
  const tr = useText(); const look = { theme, compact };
  return <>
    <SubRow {...look} fold="brief.slack" label={tr("settings.connections.reads")} hint={inputLine(row, tr)}><InputControls row={row} sources={sources} {...look} /></SubRow>
    {row.on && <ChatWindow view={view} {...look} />}
    <InputEnd row={row} {...look} />
  </>;
}
export const slackReadLine = (row: BriefSource, tr: Tr): string | null => !row.on ? null : bad(row) ? inputLine(row, tr) : row.readAt ? tr("settings.connections.messagesRead", { time: clock(row.readAt) }) : null;
export const inputBad = bad;

/** Under the list: when it was all looked at, both ways to do it now, why the look itself failed, and the servers it can't read. */
export function InputsFoot({ sources, compass, theme, compact }: Look & { sources: SourcesState; compass: CompassView | undefined }) {
  const tr = useText(); const c = theme.colors; const t = text(c, compact); const look = { theme, compact };
  const { query, change } = sources; const data = query.data;
  if (query.error) return <SubBody {...look}><Warning text={`Couldn't read the built-in sources: ${errorText(query.error)}`} action={<Button title={tr("settings.connections.retry")} kind="ghost" {...look} onPress={() => void query.refetch()} />} {...look} /></SubBody>;
  if (!data) return <View style={{ borderTopWidth: 1, borderTopColor: c.border }}><AfterDelay><SkeletonRows rows={3} rowHeight={compact ? 56 : 44} inset={16} color={skeletonColor(c)} label="Checking sources" /></AfterDelay></View>;
  const notRead = data.sources.filter(r => r.kind === "skipped");
  const checking = !!data.checking || !!(change.isPending && change.variables?.check);
  return <>
    {notRead.length > 0 && <MoreRow {...look} id="brief.not-read" title={notRead.some(r => r.canToggle) ? `${notRead.length} more not read` : `${notRead.length} more Follow-up can't read`}>
      <SubBody {...look}><PagedRows items={notRead} {...look} noun="servers" row={row => <View key={row.id} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 6 }}>
        <Text style={[t.meta, MONO, { color: c.foreground }]}>{row.label}</Text>
        <Text style={[t.meta, { flexShrink: 1, flexGrow: 1 }]}>{row.detail ?? row.adds}</Text>
        {/* Found, not listed yet: turning it on looks at its tools (one fast-model turn); viewing never does. */}
        {row.canToggle && <Switch {...look} label="" accessibilityLabel={`Read ${row.label}`} value={row.on} onChange={on => change.mutate({ on: { [row.id]: on } })} />}
      </View>} /></SubBody>
    </MoreRow>}
    <View style={{ gap: 8, borderTopWidth: 1, borderTopColor: c.border, paddingHorizontal: 16, paddingVertical: 8 }}>
      {data.error && <Warning text={data.error} {...look} />}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Button title={tr("settings.connections.lookAgain")} icon="RotateCcw" kind="ghost" {...look} loading={checking} onPress={() => change.mutate({ check: true })} />
        {/* While it checks, the button spins (invariant 819); the time comes back once it's done. */}
        {!data.checking && data.checkedAt && <Text style={t.meta}>{`Checked ${clock(data.checkedAt)}`}</Text>}
        {compass && <CompassReadNow {...look} view={compass} />}
      </View>
    </View>
  </>;
}

/** The MCP endpoint's fold (client/mcp-endpoint.tsx), where a source is added by hand. */
export function EndpointRow({ sources, theme, compact }: Look & { sources: SourcesState }) {
  const cache = useQueryClient(); const { query, change } = sources;
  if (!query.data) return null;
  return <SubBody theme={theme} compact={compact}><EndpointFold data={query.data} busy={change.isPending && change.variables?.endpoint !== undefined} onChange={input => change.mutate(input)}
    onView={view => { cache.setQueryData(briefSourcesKey, view); void cache.invalidateQueries({ queryKey: compassKey }); }} warn={line => <Warning text={line} theme={theme} compact={compact} />} theme={theme} compact={compact} /></SubBody>;
}

const MONO = { fontFamily: "ui-monospace, Menlo, monospace", fontSize: 11 } as const;
/** 24-hour time, like the sweep's "07:00". */
const clock = (iso: string) => dateText(new Date(iso), [], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** A due date in the screen's voice: today, tomorrow, else "Tue 3 Mar". */
function dueText(due: string): string {
  const d = new Date(due.length <= 10 ? `${due}T12:00:00` : due);
  if (Number.isNaN(d.getTime())) return due.slice(0, 10);
  const day = (x: Date) => x.toDateString();
  const now = new Date(); const tomorrow = new Date(now.getTime() + 86_400_000);
  return day(d) === day(now) ? "today" : day(d) === day(tomorrow) ? "tomorrow" : dateText(d, [], { weekday: "short", day: "numeric", month: "short" });
}

/**
 * An Ask source's preview: what one ask found (or why it failed), the tools it read, and Turn on. Nothing is on until
 * the developer turns it on here. A preview over a day old says so and asks for a new one.
 */
function AskPreview({ row, previewing, fresh, sweepAt, onPreview, onToggle, busy, theme, compact }: { row: BriefSource; previewing: boolean; fresh: boolean; sweepAt: string; onPreview: () => void; onToggle: (on: boolean) => void; busy: boolean; theme: Theme; compact: boolean }) {
  const c = theme.colors; const t = text(c, compact);
  const a = row.asked;
  const stale = !!a && !a.error && !fresh;
  const n = a?.items.length ?? 0;
  return <View style={{ marginTop: 8, gap: 8, padding: compact ? 12 : 10, borderRadius: 6, backgroundColor: c.surface2 }}>
    {previewing
      ? <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><Spinner size={14} color={c.foregroundMuted} /><Text style={[t.meta, { flexShrink: 1 }]}>{`Asking ${row.label}… a fast model picks up to ${ASK.calls} read-only lookups.`}</Text></View>
      : a?.error
        ? <Warning text={`The preview failed: ${a.error}`} theme={theme} compact={compact} />
        : a && <>
          <Text style={t.label}>{n ? `${row.label} would add ${n === 1 ? "this" : `these ${n}`} to today's brief` : `Nothing from ${row.label} for you today`}</Text>
          {a.items.map((it, i) => {
            const due = it.due && !/\bdue\b/i.test(it.why) ? `Due ${dueText(it.due)}` : null;
            const second = [due, it.why].filter(Boolean).join(" · ");
            const body = <>
              <Text style={t.body} numberOfLines={2}>{it.title}{it.url ? "  " : ""}{it.url ? <Icon name="ExternalLink" size={12} color={c.foregroundMuted} /> : null}</Text>
              {!!second && <Text style={t.meta} numberOfLines={2}>{second}</Text>}
            </>;
            return it.url
              ? <Pressable key={i} accessibilityRole="link" accessibilityLabel={`Open ${it.title} in ${row.label}`} onPress={e => pressBeside(it.url!, () => openLinkQuietly(it.url!), e)} style={{ gap: 1, minHeight: compact ? 44 : undefined, justifyContent: "center" }}>{body}</Pressable>
              : <View key={i} style={{ gap: 1 }}>{body}</View>;
          })}
          <Text style={t.meta}>{a.tools.length ? <>Read with <Text style={[t.meta, MONO]}>{a.tools.slice(0, 3).join(", ")}</Text>{` · read-only · previewed ${clock(a.at)}`}</> : `No lookups fit · previewed ${clock(a.at)}`}</Text>
          {stale && <Text style={t.meta}>{`This preview is over a day old. Preview again to turn ${row.label} on.`}</Text>}
        </>}
    {!previewing && <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        {a && !a.error && fresh && <Button title="Turn on" kind="primary" theme={theme} compact={compact} loading={busy} onPress={() => onToggle(true)} accessibilityLabel={`Turn on Ask for ${row.label}`} />}
        <Button title={a ? "Preview again" : "Preview"} kind={stale ? "primary" : "ghost"} icon={a?.error ? "RotateCcw" : "Eye"} theme={theme} compact={compact} onPress={onPreview} />
      </View>
      {a && !a.error && fresh && <Text style={t.meta}>{`Then asked once each workday morning, after the ${sweepAt} sweep, with ${ASK_COST}.`}</Text>}
    </View>}
  </View>;
}

function useQueueChange() {
  const write = useRoutedRpc(setBriefSettingsRpc);
  return useOptimisticSetting({ queryKey: briefSettingsKey, write: async (input: QueueChange) => await write(input) as BriefSettingsView, apply: queueShown });
}
function usePlanChange() {
  const write = useRoutedRpc(setBriefPlanRpc); const cache = useQueryClient();
  // The reply is the plan alone: it goes into the copy as it is by then, so a queue change made meanwhile stays.
  return useOptimisticSetting({ queryKey: briefSettingsKey, apply: planShown, onSuccess: () => void cache.invalidateQueries({ queryKey: compassKey }),
    write: async (input: PlanChange) => { const plan = await write(input) as PlanView; return { ...cache.getQueryData<BriefSettingsView>(briefSettingsKey)!, plan }; } });
}

/**
 * This week's plan: Compass (the newest claude.ai artifact a source with Posts the plan shares, as Compass reads
 * it), A link, or Off. Who posts it is a source above, never a picker here (one-place-for-priority-inputs).
 */
export function PlanRow({ view, theme, compact }: { view: BriefSettingsView; theme: Theme; compact: boolean }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const plan = view.plan;
  const change = usePlanChange();
  // "Use a link" with nothing pasted yet shows the field without saving a mode that has no link.
  const [picked, setPicked] = useState<PlanMode | null>(null);
  const mode = picked ?? plan.mode;
  useEffect(() => { if (picked && picked === plan.mode) setPicked(null); }, [picked, plan.mode]);
  const env = plan.source === "env";
  const choose = (m: PlanMode) => {
    if (m === "link" && !plan.link) { setPicked("link"); return; }
    setPicked(null);
    if (m !== plan.mode) change.mutate({ mode: m });
  };
  const reading = !!plan.url && !plan.read && change.isSuccess;
  const card = planCard({ ...plan, mode }, Date.now(), view.clock.timeZone, reading);
  const look = { theme, compact };
  if (env) return <SubRow {...look} unlisted label={tr("settings.connections.plan")} hint="Set by the environment (FOLLOW_UP_PLAN_URL), which wins over these settings. Unset it to choose here." />;
  // In place while there is something to do or a link of your own; else the card's words are the row's.
  const whole = !!card && (card.tone === "warn" || mode === "link");
  return <>
    <Lined {...look}><SettingsSelect<PlanMode> label={tr("settings.connections.plan")} hint={card && !whole ? `${card.title}. ${card.line}` : tr("settings.connections.planHint")} value={mode} options={PLAN_MODES.map(m => ({ value: m, label: MODE_LABEL[m] }))} onValueChange={choose} /></Lined>
    {(mode === "link" || whole || plan.unmoved.length > 0) && <SubBody {...look}>
      {mode === "link" && <LinkField initial={plan.link ?? ""} busy={change.isPending} onUse={link => change.mutate({ link, mode: "link" })} theme={theme} compact={compact} />}
      {whole && <PlanCardView card={card} busy={change.isPending} theme={theme} compact={compact} onAnother={() => setPicked("link")} onPaste={link => change.mutate({ link, mode: "link" })} />}
      {plan.unmoved.length > 0 && <Warning text={`Who posts the plan moved into your sources, but chat search couldn't find ${plan.unmoved.join(", ")}. Add them to a source with Posts the plan.`} theme={theme} compact={compact} />}
    </SubBody>}
    {mode === "link" && plan.sources.length > 0 && <Lined {...look} sub><SettingsSwitch label="Replace when a newer one arrives" hint={`A plan that ${plan.sources.map(x => `“${x.label}”`).join(" or ")} shares after you pasted this one takes over.`} value={plan.replaceWhenNewer}
      onValueChange={value => change.mutate({ replaceWhenNewer: value })} /></Lined>}
  </>;
}

/** A text field; `mono` sets the typed value in monospace (a link), never the placeholder. */
function field(theme: Theme, compact: boolean, mono = false) {
  const c = theme.colors;
  return { flex: 1, minWidth: 0, minHeight: compact ? 44 : 32, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: c.border, color: c.foreground, fontSize: 13, backgroundColor: c.surface0, ...(mono ? { fontFamily: "ui-monospace, Menlo, monospace" } : {}) } as const;
}

function LinkField({ initial, busy, onUse, theme, compact, placeholder = "https://claude.ai/artifact/…" }: { initial: string; busy: boolean; onUse: (link: string) => void; theme: Theme; compact: boolean; placeholder?: string }) {
  const c = theme.colors;
  const [value, setValue] = useState(initial);
  useEffect(() => setValue(initial), [initial]);
  const dirty = value.trim() !== initial && value.trim().length > 0;
  return <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
    <Field accessibilityLabel="The plan's link" value={value} onChangeText={setValue} placeholder={placeholder} placeholderTextColor={c.foregroundMuted} autoCapitalize="none" autoCorrect={false}
      onSubmitEditing={() => dirty && onUse(value.trim())} style={field(theme, compact, value.length > 0)} />
    {/* Shown once there's something new to use: then it's the screen's one primary action. */}
    {dirty && <Button title="Use it" kind="primary" theme={theme} compact={compact} loading={busy} onPress={() => onUse(value.trim())} />}
  </View>;
}

function PlanCardView({ card, busy, onAnother, onPaste, theme, compact }: { card: NonNullable<ReturnType<typeof planCard>>; busy: boolean; onAnother: () => void; onPaste: (link: string) => void; theme: Theme; compact: boolean }) {
  const c = theme.colors; const t = text(c, compact);
  const warn = card.tone === "warn";
  const icon = card.tone === "ok" ? "Check" : warn ? "TriangleAlert" : "Info";
  const iconColor = card.tone === "ok" ? c.statusSuccess : warn ? c.statusWarning : c.foregroundMuted;
  return <View accessibilityRole={warn ? "alert" : undefined} style={{ flexDirection: "row", gap: 10, padding: compact ? 14 : 12, borderRadius: 8, borderWidth: 1, borderColor: warn ? withAlpha(c.statusWarning, 0.4) : c.border, backgroundColor: warn ? withAlpha(c.statusWarning, 0.14) : c.surface1 }}>
    <View style={{ paddingTop: 2 }}><Icon name={icon} size={14} color={iconColor} /></View>
    <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
      <Text style={t.label}>{card.title}</Text>
      <Text style={t.meta}>{card.line}</Text>
      {warn && card.inUse && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 4 }}>
        <Text style={t.meta}>{card.inUse.line}</Text>
        <Button title="Open" kind="ghost" icon="ExternalLink" theme={theme} compact={compact} onPress={() => openLinkQuietly(card.inUse!.url)} />
      </View>}
      {card.tone === "ok" && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {card.actions.includes("open") && <Button title="Open" icon="ExternalLink" grow={compact} theme={theme} compact={compact} onPress={() => openLinkQuietly(card.url)} />}
        {card.actions.includes("another") && <Button title="Use another link" grow={compact} theme={theme} compact={compact} onPress={onAnother} />}
      </View>}
      {warn && card.paste && <LinkField initial="" busy={busy} onUse={onPaste} theme={theme} compact={compact} placeholder="Paste this week's link" />}
    </View>
  </View>;
}

const SWEEP_TIMES = ["05:00", "05:30", "06:00", "06:30", "07:00", "07:30", "08:00", "08:30", "09:00", "09:30", "10:00"];

/**
 * When it is all read: Compass's morning read, the queue's sweep and the sources check run once a workday at this time
 * (the-brief-has-one-timer). The daytime reads and the clock are in the fold under it.
 */
export function ReadTimeRow({ view, cadence, theme, compact }: Look & { view: BriefSettingsView; /** The picked sources' daytime read, when there are any. */ cadence: keyof typeof AGAIN | null }) {
  const tr = useText(); const change = useQueueChange(); const q = view.queue;
  const times = [...new Set([...SWEEP_TIMES, q.sweepAt])].sort();
  return <Lined theme={theme} compact={compact}><SettingsSelect label={tr("settings.connections.readTime")} hint={cadence && AGAIN[cadence] ? tr("settings.connections.readAgain", { count: AGAIN[cadence]! }) : tr("settings.connections.readOnce")} value={q.sweepAt}
    options={times.map(v => ({ value: v, label: tr("settings.connections.workdaysAt", { time: v }) }))} onValueChange={sweepAt => change.mutate({ sweepAt })} /></Lined>;
}
const AGAIN = { off: null, "1h": 1, "2h": 2, "4h": 4 } as const;

export const briefChanged = (view: BriefSettingsView): number => [view.queue.since !== "read", !!view.queue.timeZone, !!view.queue.workdays].filter(Boolean).length;
export function WhenRows({ view, theme, compact }: Look & { view: BriefSettingsView }) {
  const tr = useText(); const look = { theme, compact };
  const change = useQueueChange(); const cache = useQueryClient();
  const q = view.queue;
  const zoneFrom = view.clock.zoneFrom === "setting" ? "set here" : view.clock.zoneFrom === "device" ? "this device's" : "the host's";
  const usual = defaultWorkdays(view.clock.timeZone);
  return <>
    <Lined {...look} sub><SettingsSelect label={tr("settings.connections.since")} hint={q.since === "read" ? tr("settings.hints.sinceRead") : tr("settings.hints.sinceWorkday")}
      value={q.since} options={[{ value: "read", label: "Your last read" }, { value: "workday", label: "Your last workday" }]} onValueChange={since => change.mutate({ since })} /></Lined>
    <SubRow {...look} label={tr("settings.connections.zone")} hint={`${view.clock.timeZone} (${zoneFrom})`} below={<ZoneField view={view} busy={change.isPending} onChange={timeZone => change.mutate({ timeZone })} theme={theme} compact={compact} />} />
    <SubRow {...look} label={tr("settings.connections.workdays")} hint={tr(q.workdays ? "settings.connections.workdaysSet" : "settings.connections.workdaysUsual")} below={<ChipGroup label={tr("settings.connections.workdays")} options={WEEKDAYS.map(d => ({ value: d, label: d }))} value={q.workdays ?? usual}
      // null follows the zone, so it is these days only once the zone is known: while one is being saved, the days go as picked.
      onChange={days => change.mutate({ workdays: sameDays(days, usual) && !settingUnsettled<QueueChange>(cache, briefSettingsKey, c => c.timeZone !== undefined) ? null : days as Weekday[] })} theme={theme} compact={compact} />} />
  </>;
}
const sameDays = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every(d => b.includes(d));

function ZoneField({ view, busy, onChange, theme, compact }: { view: BriefSettingsView; busy: boolean; onChange: (z: string | null) => void; theme: Theme; compact: boolean }) {
  const c = theme.colors; const t = text(c, compact);
  const [value, setValue] = useState(view.queue.timeZone ?? "");
  useEffect(() => setValue(view.queue.timeZone ?? ""), [view.queue.timeZone]);
  const v = value.trim();
  const valid = !v || isZone(v);
  const dirty = v !== (view.queue.timeZone ?? "");
  return <View style={{ gap: 6 }}>
    <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
      <Field accessibilityLabel="Time zone" value={value} onChangeText={setValue} placeholder="Automatic: this device's zone" placeholderTextColor={c.foregroundMuted} autoCapitalize="none" autoCorrect={false}
        onSubmitEditing={() => valid && dirty && onChange(v || null)} style={field(theme, compact)} />
      {dirty && <Button title={v ? "Save" : "Use automatic"} theme={theme} compact={compact} disabled={!valid} loading={busy} onPress={() => onChange(v || null)} />}
    </View>
    {!valid && <Text accessibilityRole="alert" style={[t.meta, { color: c.statusDanger }]}>Use an IANA time zone, like Europe/Paris.</Text>}
  </View>;
}
