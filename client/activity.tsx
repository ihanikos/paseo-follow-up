import { useFirstWidth } from "./first-width";
import { StatsSkeleton } from "./page-skeleton";
import { monoFamily } from "./rich-text";
import { useViewChoice } from "./view-choice";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, View, type LayoutChangeEvent } from "react-native";
import { useRoutedRpc as useRpc } from "./fleet";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { pluginActivityRpc, retryJobRpc, setFeatureRpc, usageSeenRpc, usageStatsRpc } from "../shared/contracts";
import type { UsageHostInput } from "../shared/usage-fleet";
import type { UsageStats } from "../shared/usage-stats";
import type { FleetSources } from "./fleet";
import { useText } from "./i18n";
import { heldWords, sinceWords, type ActivityPage as Page, type Attention, type JobRow, type Section, type Tone } from "../shared/activity-page";
import { BUCKET_LABEL, countWords, leftWords, pathDetail, type GithubUsageView } from "../shared/github-usage";
import { PERIOD_LABEL, PERIODS, tokenWords, type UsagePeriod } from "../shared/usage-stats";
import { Button, IconButton, Switch, errorText, space, text, type Theme } from "./kit";
import { Hover, Segmented } from "./pr-stats";
import { PagedRows } from "./paged-list";
import { Spinner } from "./motion";
import { Pressable, Text } from "./text";
import { withAlpha } from "./theme";
import { AiUsage, amber } from "./usage-stats";
import { STABLE_GUTTER } from "./scroll-gutter";
import { dateText } from "../shared/kept-intl";

/**
 * Follow-up activity (docs/usage.md#activity), Home's view `activity`: what Follow-up is doing behind the scenes. One
 * scroll that answers, in order: is it healthy (the headline and Right now), what runs and what's next, what it did,
 * and what that cost (AI, GitHub, the machine). Four tiles under the headline are the index. The page uses the whole
 * width: one column on a phone or the panel, then 2, 3 and 4 columns (DESIGN.md's table).
 */
export type ActivityDeps = {
  onHome: () => void;
  openSettings: (category?: string) => void;
  /** What it did's log rows for the period (Home's LogView rows, client/home.tsx), and the "left for you" line. */
  log: (since: number, compact: boolean) => { rows: ReactNode; count: number };
  /** Every host's copy (client/fleet.ts): with two hosts or more the AI part sums every host (invariant 508). */
  fleet?: FleetSources | null;
};
const keyOf = (p: UsagePeriod) => ["follow-up", "plugin-activity", p];
type Call = <I, O>(contract: unknown, input: I) => Promise<O>;
const callOf = (rpc: PluginClientContext["rpc"]) => rpc as unknown as Call;
/** What each copy was last handed (on `globalThis`, shared by every copy), so an open page sends a host nothing new. */
const sentUsage = (): Map<string, string> => ((globalThis as { __followUpUsageSeen?: Map<string, string> }).__followUpUsageSeen ??= new Map());
/** A host's hand-over is sent again at least this often while the page is open, so an agent's read there stays fresh. */
const RESEND_MS = 10 * 60_000;

/**
 * the-usage-page-sums-every-host (invariant 508). With two hosts or more: each host's own use, read through its own
 * copy (`scope: "host"`), in Paseo's host order; the mounted copy's own is read by the Activity read itself. Null with
 * one host. `ready` once every online host has answered or failed.
 */
function useEveryHost(fleet: FleetSources | null | undefined, period: UsagePeriod): { hosts: UsageHostInput[] | null; ready: boolean } {
  const copies = fleet && fleet.copies.length > 1 ? fleet.hosts.flatMap(h => fleet.copies.filter(c => c.hostId === h.serverId)) : [];
  const lead = fleet?.lead;
  const reads = useQueries({ queries: copies.map(c => ({
    queryKey: ["follow-up", "usage-host", c.hostId, period],
    queryFn: () => callOf(c.rpc)<object, UsageStats>(usageStatsRpc, { period, scope: "host" }),
    enabled: c.online && c !== lead, staleTime: 20_000, refetchInterval: 30_000, retry: false,
  })) });
  if (!fleet || copies.length < 2 || !lead || !copies.includes(lead)) return { hosts: null, ready: true };
  const hosts = copies.map((c, i): UsageHostInput => {
    const r = reads[i]!;
    if (c === lead) return { hostId: c.hostId, label: c.label, here: true, reason: null, stats: null };
    return { hostId: c.hostId, label: c.label, here: false, reason: !c.online ? "offline" : r.data ? null : "unread", stats: c.online ? (r.data as UsageStats | undefined) ?? null : null };
  });
  return { hosts, ready: copies.every((c, i) => c === lead || !c.online || !reads[i]!.isPending) };
}

/** Hands every other host what this page read (`follow.usage-seen`), when it changed, so `usage_stats` there sums too. */
function useHandOver(fleet: FleetSources | null | undefined, period: UsagePeriod, hosts: UsageHostInput[] | null, own: UsageStats | null) {
  const bucket = Math.floor(Date.now() / RESEND_MS);
  const key = hosts && own ? `${period}|${bucket}|${own.tokens}:${own.calls}|${hosts.map(h => `${h.hostId}:${h.reason}:${h.stats?.tokens}:${h.stats?.calls}`).join("|")}` : "";
  useEffect(() => {
    if (!fleet || !hosts || !own) return;
    const at = new Date().toISOString();
    for (const c of fleet.copies) {
      if (c === fleet.lead || !c.online) continue;
      const k = `${c.hostId}|${key}`;
      if (sentUsage().get(`${c.hostId}|${period}`) === k) continue;
      sentUsage().set(`${c.hostId}|${period}`, k);
      const given = hosts.map(h => h.here ? { ...h, here: false, stats: own } : h.hostId === c.hostId ? { ...h, here: true, stats: null, reason: null } : h);
      // An older copy has no such call: its agents read their own host only, as before.
      void callOf(c.rpc)(usageSeenRpc, { period, at, hosts: given }).catch(() => undefined);
    }
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}

export function ActivityPage({ theme, compact, period: initial, section, deps }: { theme: Theme; compact: boolean; period?: string; section?: string; deps: ActivityDeps }) {
  const c = theme.colors; const t = text(c, compact); const sp = space(compact);
  const read = useRpc(pluginActivityRpc);
  // Saved per developer (invariant 500); a link's own period applies to its visit only.
  const [period, setPeriod] = useViewChoice<UsagePeriod>("usage_period", "window", initial);
  const every = useEveryHost(deps.fleet, period);
  const hostsKey = every.hosts?.map(h => `${h.hostId}:${h.reason}:${h.stats?.tokens}:${h.stats?.calls}`).join("|") ?? "";
  // The page's own read from the mounted host: with several hosts it carries the others' own use, summed there.
  const query = useQuery({ queryKey: [...keyOf(period), hostsKey], queryFn: () => read(every.hosts ? { period, hosts: every.hosts } : { period }), enabled: every.ready,
    placeholderData: prev => prev, staleTime: 20_000, refetchInterval: 30_000 });
  const ownRead = useQuery({ queryKey: ["follow-up", "usage-host", deps.fleet?.lead.hostId ?? "", period], enabled: !!every.hosts, staleTime: 20_000, refetchInterval: 30_000, retry: false,
    queryFn: () => callOf(deps.fleet!.lead.rpc)<object, UsageStats>(usageStatsRpc, { period, scope: "host" }) });
  useHandOver(deps.fleet, period, every.hosts, ownRead.data ?? null);
  const [width, setWidth] = useState(0);
  const box = useFirstWidth(compact ? 1 : width, setWidth);
  const anchors = useRef<Partial<Record<Section, unknown>>>({});
  const scroll = useRef<{ scrollTo?: (o: { y: number; animated: boolean }) => void } | null>(null);
  const jumped = useRef(false);
  const jump = (to: Section) => {
    const node = anchors.current[to] as { scrollIntoView?: (o: object) => void } | undefined;
    if (Platform.OS === "web" && node?.scrollIntoView) node.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const anchor = (id: Section) => (r: unknown) => {
    anchors.current[id] = r;
    // A link into a section (`?section=`) lands there once the page has drawn.
    if (r && section === id && !jumped.current) { jumped.current = true; setTimeout(() => jump(id), 300); }
  };
  const p = query.data;
  const cols = compact || width < 760 ? 1 : width < 1500 ? 2 : width < 2100 ? 3 : 4;
  const header = <View style={{ gap: 10 }}>
    {!compact && <View style={{ alignSelf: "flex-start", marginLeft: -12 }}><Button theme={theme} kind="ghost" icon="House" title="Home" onPress={deps.onHome} /></View>}
    <View style={{ flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center", gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flex: compact ? undefined : 1, minWidth: 0 }}>
        <Text accessibilityRole="header" numberOfLines={1} style={[t.headline, { flex: 1, minWidth: 0 }]}>Follow-up activity</Text>
        {compact && <IconButton theme={theme} compact icon="Settings" label="Follow-up settings" onPress={() => deps.openSettings()} />}
      </View>
      <Segmented theme={theme} compact={compact} label="Period" value={period} options={PERIODS.map(v => ({ value: v, text: PERIOD_LABEL[v] }))} onChange={setPeriod} />
      {!compact && <IconButton theme={theme} icon="Settings" label="Follow-up settings" onPress={() => deps.openSettings()} />}
    </View>
  </View>;
  const body = query.isPending ? <StatsSkeleton c={c} compact={compact} label="Loading Follow-up activity" />
    : query.error && !p ? <View style={{ gap: 10 }}>
      <Text accessibilityRole="alert" style={[t.body, { color: c.statusDanger }]}>{`Couldn't read Follow-up's activity: ${errorText(query.error)}`}</Text>
      <Button theme={theme} compact={compact} title="Try again" onPress={() => void query.refetch()} />
    </View>
    : p ? <Body theme={theme} compact={compact} p={p} cols={cols} width={width} deps={deps} jump={jump} anchor={anchor} /> : null;
  return <View ref={box} style={{ flex: 1, backgroundColor: c.surface0 }} onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}>
    <ScrollView ref={scroll as never} style={[STABLE_GUTTER, { flex: 1 }]} contentContainerStyle={{ padding: compact ? sp.gutter : 28, paddingBottom: 56, gap: compact ? 18 : 22, width: "100%" }}>
      <View testID="follow-up-activity" style={{ gap: compact ? 18 : 22 }}>
        {header}
        {body}
      </View>
    </ScrollView>
  </View>;
}

const toneColor = (theme: Theme, tone: Tone) => tone === "failing" ? theme.colors.statusDanger : tone === "hold" ? amber(theme) : tone === "ok" ? theme.colors.statusSuccess : theme.colors.foregroundMuted;

/** On a phone and a narrow window (the panel), long cost lists show this many rows, then "Show all N" (invariant 440). */
const NARROW_FOLD = 4;
/** Below this content width the page is narrow: a phone, or a window the size of the side panel. */
const NARROW_WIDTH = 900;
function Body({ theme, compact, p, cols, width, deps, jump, anchor }: { theme: Theme; compact: boolean; p: Page; cols: number; width: number; deps: ActivityDeps; jump: (s: Section) => void; anchor: (s: Section) => (r: unknown) => void }) {
  const narrow = compact || width < NARROW_WIDTH;
  const c = theme.colors; const t = text(c, compact); const tr = useText();
  const since = Date.parse(p.cost.ai.from);
  const log = deps.log(since, compact);
  const now = p.attention.length ? <Block id="now" key="now" anchor={anchor("now")} title="Right now" theme={theme} compact={compact}><RightNow theme={theme} compact={compact} p={p} jump={jump} openSettings={deps.openSettings} /></Block> : null;
  const jobs = <Block id="jobs" key="jobs" title="Running and coming up" theme={theme} compact={compact} anchor={r => { anchor("jobs")(r); if (!p.attention.length) anchor("now")(r); }}><Jobs theme={theme} compact={compact} p={p} deps={deps} /></Block>;
  // Shown even when empty: a fresh install's page says nothing happened yet rather than dropping the section.
  const did = <Block id="did" key="did" anchor={anchor("did")} title="What it did" theme={theme} compact={compact}>
    <Text style={[t.body, { color: c.foreground }]}>{p.did.line}</Text>
    {log.rows}
  </Block>;
  const when = p.when.buckets.some(b => b.tokens || b.requests) ? <Block id="when" key="when" anchor={anchor("cost")} title="What it cost · When" theme={theme} compact={compact}><When theme={theme} compact={compact} p={p} /></Block> : null;
  const ai = <Block id="ai" key="ai" anchor={anchor("ai")} title="AI" theme={theme} compact={compact}><AiUsage theme={theme} compact={compact} fold={narrow ? NARROW_FOLD : undefined} s={p.cost.ai} deps={{ onHome: deps.onHome, openAgents: () => deps.openSettings("agents") }} /></Block>;
  // With several hosts only AI sums them (invariant 508); GitHub and the machine are the mounted host's, and say so.
  const here = p.cost.ai.hosts?.find(h => h.here)?.label || null;
  const hereTitle = (title: string) => here ? tr("app.usageHosts.thisHost", { title, host: here }) : title;
  const gh = p.cost.github && (p.cost.github.accounts.length || p.cost.github.day.calls) ? <Block id="github" key="github" anchor={anchor("github")} title={hereTitle("GitHub")} theme={theme} compact={compact}><GithubCost theme={theme} compact={compact} g={p.cost.github} now={p.now} preview={narrow ? NARROW_FOLD : 6} /></Block> : null;
  const machine = <Block id="machine" key="machine" anchor={anchor("machine")} title={hereTitle("Machine")} theme={theme} compact={compact}><MachineCost theme={theme} compact={compact} p={p} /></Block>;
  const present = (xs: (ReactNode | null)[]) => xs.filter(Boolean) as ReactNode[];
  // The columns, by width (DESIGN.md "Layout"): an empty column is dropped, never drawn empty.
  const layout: ReactNode = cols === 1 ? <Column items={present([now, jobs, did, when, ai, gh, machine])} />
    : cols === 2 ? <Row cols={[{ flex: 5, items: present([now, jobs, did]) }, { flex: 7, items: present([when, ai, gh, machine]) }]} />
    // Wide: Machine sits under What it did, so the middle column isn't a short strip beside the long cost column.
    : cols === 3 ? <Row cols={[{ flex: 1, items: present([now, jobs]) }, { flex: 1, items: present([did, machine]) }, { flex: 1.25, items: present([when, ai, gh]) }]} />
    : <Row cols={[{ flex: 1, items: present([now, jobs]) }, { flex: 1, items: present([did, machine]) }, { flex: 2.2, items: [<View key="cost" style={{ gap: 22 }}>
      {when}
      <Row cols={[{ flex: 1, items: [ai] }, { flex: 1, items: present([gh]) }]} />
    </View>] }]} />;
  return <>
    <Headline theme={theme} compact={compact} p={p} />
    <Tiles theme={theme} compact={compact} p={p} jump={jump} />
    {layout}
    <Text style={[t.small, { maxWidth: 760 }]}>Counts what Follow-up does on its own: its background jobs, the model calls it makes or starts in your agents, its GitHub requests and its own process. Work you ask your agents for yourself isn't here. Your agents can read everything on this page (agent tool <Text style={{ fontFamily: monoFamily }}>activity</Text>).</Text>
  </>;
}

function Column({ items }: { items: ReactNode[] }) { return <View style={{ gap: 22 }}>{items}</View>; }
function Row({ cols }: { cols: { flex: number; items: ReactNode[] }[] }) {
  const shown = cols.filter(x => x.items.length);
  return <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 28 }}>
    {shown.map((x, i) => <View key={i} style={{ flex: x.flex, minWidth: 0, gap: 22 }}>{x.items}</View>)}
  </View>;
}
function Block({ id, title, theme, compact, children, anchor }: { id: string; title: string; theme: Theme; compact: boolean; children: ReactNode; anchor?: (r: unknown) => void }) {
  const t = text(theme.colors, compact);
  return <View ref={anchor as never} testID={`activity-${id}`} style={{ gap: 8 }}>
    <Text accessibilityRole="header" style={t.section}>{title}</Text>
    {children}
  </View>;
}

function Headline({ theme, compact, p }: { theme: Theme; compact: boolean; p: Page }) {
  const c = theme.colors; const t = text(c, compact);
  const color = toneColor(theme, p.headline.tone);
  return <View accessibilityRole="summary" testID="activity-headline" style={{ gap: 4 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: color }} />
      <Text accessibilityRole="header" style={{ color: p.headline.tone === "ok" || p.headline.tone === "starting" ? c.foreground : color, fontSize: compact ? 20 : 22, lineHeight: compact ? 26 : 28, fontWeight: "600", flex: 1 }}>{p.headline.title}</Text>
    </View>
    <Text style={[t.body, { color: c.foregroundMuted, paddingLeft: 20 }]}>{p.headline.line}</Text>
  </View>;
}

function Tiles({ theme, compact, p, jump }: { theme: Theme; compact: boolean; p: Page; jump: (s: Section) => void }) {
  const c = theme.colors; const t = text(c, compact);
  const list: [Section, Page["tiles"]["now"]][] = [["now", p.tiles.now], ["ai", p.tiles.ai], ["github", p.tiles.github], ["machine", p.tiles.machine]];
  return <View testID="activity-tiles" style={{ flexDirection: "row", flexWrap: "wrap", gap: compact ? 8 : 12 }}>
    {list.map(([id, tile]) => <Pressable key={id} accessibilityRole="link" accessibilityLabel={`${tile.title}: ${tile.line}. ${tile.sub}`} onPress={() => jump(id)}
      style={(st: { pressed: boolean; hovered?: boolean }) => ({ flexBasis: compact ? "47%" : 0, flexGrow: 1, minWidth: compact ? 0 : 180, gap: 2, padding: compact ? 12 : 14, borderRadius: 10, borderWidth: 1,
        borderColor: tile.tone === "ok" || tile.tone === "starting" ? c.border : withAlpha(toneColor(theme, tile.tone), 0.5), backgroundColor: st.hovered ? c.surface2 : c.surface1 })}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        {tile.tone !== "ok" && tile.tone !== "starting" && <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: toneColor(theme, tile.tone) }} />}
        <Text style={[t.meta, { fontWeight: "600" }]}>{tile.title}</Text>
      </View>
      <Text numberOfLines={2} style={[t.label, { fontVariant: ["tabular-nums"] }]}>{tile.line}</Text>
      <Text numberOfLines={2} style={t.meta}>{tile.sub}</Text>
    </Pressable>)}
  </View>;
}

function RightNow({ theme, compact, p, jump, openSettings }: { theme: Theme; compact: boolean; p: Page; jump: (s: Section) => void; openSettings: (category?: string) => void }) {
  return <View style={{ gap: 8 }}>{p.attention.map(a => <AttentionRow key={a.key} theme={theme} compact={compact} a={a} now={p.now} jump={jump} openSettings={openSettings} />)}</View>;
}
function AttentionRow({ theme, compact, a, now, jump, openSettings }: { theme: Theme; compact: boolean; a: Attention; now: number; jump: (s: Section) => void; openSettings: (category?: string) => void }) {
  const c = theme.colors; const t = text(c, compact);
  const retry = useRpc(retryJobRpc); const cache = useQueryClient(); const toast = useToast();
  const [busy, setBusy] = useState(false);
  const color = toneColor(theme, a.tone);
  const act = async () => {
    if (!a.action) return;
    if (a.action.kind === "github") return jump("github");
    if (a.action.kind === "sources") return openSettings("brief");
    if (a.action.kind === "settings") return openSettings("agents");
    if (a.action.kind === "retry" && a.action.job) {
      setBusy(true);
      try { const out = await retry({ job: a.action.job }); if (out.ok) toast.show(out.message, { variant: "success" }); else toast.error(out.message); await cache.invalidateQueries({ queryKey: ["follow-up", "plugin-activity"] }); }
      catch (e) { toast.error(errorText(e)); } finally { setBusy(false); }
    }
  };
  // A phone has no room for the words beside the button.
  return <View style={{ flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center", gap: compact ? 10 : 14, padding: 12, borderRadius: 8, backgroundColor: withAlpha(color, 0.08), borderLeftWidth: 3, borderLeftColor: color }}>
    <View style={{ ...(compact ? {} : { flex: 1 }), minWidth: 0, gap: 2 }}>
      <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
        <View style={{ paddingTop: 2 }}><Icon name={a.tone === "failing" ? "OctagonAlert" : "CirclePause"} size={14} color={color} /></View>
        <Text style={[t.label, { flex: 1 }]}>{a.what}</Text>
      </View>
      <Text style={[t.meta, { paddingLeft: 22 }]}>{`${sinceWords(a.since, now).replace(/^s/, "S")} · ${a.doing}`}</Text>
    </View>
    {a.action && <Button theme={theme} compact={compact} title={a.action.label} loading={busy} disabled={busy} onPress={() => void act()} />}
  </View>;
}

function Jobs({ theme, compact, p, deps }: { theme: Theme; compact: boolean; p: Page; deps: ActivityDeps }) {
  const c = theme.colors; const t = text(c, compact);
  const [all, setAll] = useState(false);
  return <View>
    {/* Every list pages (invariant 63): six first, then Show all N. */}
    <PagedRows items={p.jobs} open={all} onToggle={() => setAll(v => !v)} preview={6} theme={theme} compact={compact} icon="ListChecks" noun="jobs" row={(j, i) => <JobLine key={j.id} theme={theme} compact={compact} j={j} first={i === 0} />} />
    {p.off.length > 0 && <Pressable accessibilityRole="link" onPress={() => deps.openSettings("agents")} style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: compact ? 44 : 34, borderTopWidth: 1, borderTopColor: c.border }}>
      <Icon name="CircleOff" size={13} color={c.foregroundMuted} />
      <Text style={[t.meta, { flex: 1 }]}>{`Off: ${p.off.join(", ")}`}</Text>
      <Text style={[t.meta, { textDecorationLine: "underline" } as never]}>Settings</Text>
    </Pressable>}
  </View>;
}
function JobLine({ theme, compact, j, first }: { theme: Theme; compact: boolean; j: JobRow; first: boolean }) {
  const c = theme.colors; const t = text(c, compact);
  const setFeature = useRpc(setFeatureRpc); const cache = useQueryClient(); const toast = useToast();
  const lastColor = j.lastTone === "failing" ? c.statusDanger : c.foregroundMuted;
  const when = [j.running ? "Running now" : j.last, j.next].filter(Boolean).join(" · ");
  return <View accessibilityLabel={`${j.label}: ${when}${j.held ? `, ${j.held}` : ""}`} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: compact ? 12 : 9, borderTopWidth: first ? 0 : 1, borderTopColor: c.border }}>
    <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        {j.running && <Spinner color={c.foregroundMuted} size={11} />}
        <Hover text={j.does}><Text numberOfLines={1} style={t.label}>{j.label}</Text></Hover>
        {j.held && <Text numberOfLines={1} style={[t.small, { color: amber(theme), fontWeight: "500" }]}>{j.held}</Text>}
      </View>
      <Text numberOfLines={1} style={[t.meta, { color: lastColor }]}>{when}</Text>
    </View>
    {j.feature && <Switch theme={theme} compact={compact} label="" accessibilityLabel={`${j.label} on`} value
      onChange={v => { void setFeature({ id: j.feature! as never, on: v }).then(() => cache.invalidateQueries({ queryKey: ["follow-up", "plugin-activity"] }), e => toast.error(errorText(e))); }} />}
  </View>;
}

/** AI tokens and GitHub requests on the period's buckets, one shared time axis. */
function When({ theme, compact, p }: { theme: Theme; compact: boolean; p: Page }) {
  const c = theme.colors; const t = text(c, compact);
  const b = p.when.buckets; const n = b.length;
  const label = (ms: number) => { const d = new Date(ms); return p.period === "week" ? dateText(d, [], { weekday: "short" }) : dateText(d, [], { hour: "2-digit", minute: "2-digit", hour12: false }); };
  const ticks = p.period === "week" ? b.map((_, i) => i) : compact ? [0, Math.floor(n / 2), n - 1] : [0, Math.floor(n / 4), Math.floor(n / 2), Math.floor(3 * n / 4), n - 1];
  const lane = (name: string, values: number[], words: (v: number) => string) => {
    const max = Math.max(1, ...values); const h = compact ? 40 : 46;
    return <View style={{ gap: 4 }}>
      <Text style={t.small}>{name}</Text>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ height: h, flexDirection: "row", alignItems: "flex-end", gap: p.period === "week" ? 8 : 2, borderBottomWidth: 1, borderBottomColor: c.border }}>
        {values.map((v, i) => <Hover key={i} style={{ flex: 1 }} text={v ? `${label(b[i]!.from)} · ${words(v)}` : undefined}>
          <View style={{ height: h, justifyContent: "flex-end" }}>{b[i]!.from > p.now ? <View style={{ height: 1, backgroundColor: withAlpha(c.foreground, 0.08) }} />
            : <View style={{ height: v ? Math.max(2, Math.round(v / max * (h - 4))) : 0, borderTopLeftRadius: 2, borderTopRightRadius: 2, backgroundColor: withAlpha(c.foreground, 0.4) }} />}</View>
        </Hover>)}
      </View>
    </View>;
  };
  return <View style={{ gap: 8 }}>
    {lane("AI tokens", b.map(x => x.tokens), v => `${tokenWords(v)} tokens`)}
    {lane("GitHub requests", b.map(x => x.requests), v => `${countWords(v)} requests`)}
    <View style={{ flexDirection: "row", justifyContent: "space-between" }}>{ticks.map(i => b[i] ? <Text key={i} numberOfLines={1} style={t.small}>{label(b[i]!.from)}</Text> : null)}</View>
    {p.when.busiest && <Text style={t.meta}>{p.when.busiest}</Text>}
  </View>;
}

function Bar({ theme, used, color }: { theme: Theme; used: number; color?: string }) {
  const c = theme.colors;
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ height: 6, borderRadius: 3, backgroundColor: withAlpha(c.foreground, 0.08), overflow: "hidden" }}>
    <View style={{ width: `${Math.max(0, Math.min(100, used * 100))}%`, height: 6, backgroundColor: color ?? withAlpha(c.foreground, 0.45) }} />
  </View>;
}

function GithubCost({ theme, compact, g, now, preview }: { theme: Theme; compact: boolean; g: GithubUsageView; now: number; preview: number }) {
  const c = theme.colors; const t = text(c, compact);
  const [all, setAll] = useState(false);
  const many = g.accounts.length > 1;
  const top = g.commands.slice(0, 4).map(x => `${x.command} ${countWords(x.count)}`).join(", ");
  const agentCalls = g.commands.reduce((a, x) => a + x.count, 0);
  return <View style={{ gap: 12 }}>
    {g.accounts.map(a => <View key={a.account} style={{ gap: 8 }}>
      {many && <Text style={[t.meta, { fontWeight: "600" }]}>{a.account}</Text>}
      {a.buckets.map(b => <View key={b.bucket} style={{ gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
          <Text style={[t.label, { width: 70 }]}>{BUCKET_LABEL[b.bucket]}</Text>
          <Text style={[t.body, { flex: 1, fontVariant: ["tabular-nums"], color: b.hold ? amber(theme) : c.foreground }]}>{leftWords(b)}</Text>
          <Text style={t.meta}>{b.resetAt > now ? `resets ${dateText(new Date(b.resetAt), [], { hour: "2-digit", minute: "2-digit", hour12: false })}` : ""}</Text>
        </View>
        <Bar theme={theme} used={1 - b.remaining / Math.max(1, b.limit)} color={b.hold ? amber(theme) : undefined} />
        {b.hold && <View style={{ flexDirection: "row", gap: 6, alignItems: "flex-start" }}>
          <Icon name="CirclePause" size={13} color={amber(theme)} />
          <Text style={[t.meta, { flex: 1 }]}>{`${b.hold.words} · ${sinceWords(b.hold.since, now)}, until ${dateText(new Date(b.hold.until), [], { hour: "2-digit", minute: "2-digit", hour12: false })}`}</Text>
        </View>}
      </View>)}
    </View>)}
    {g.warnings.map(w => <View key={w} style={{ flexDirection: "row", gap: 6, alignItems: "flex-start" }}>
      <Icon name="TriangleAlert" size={13} color={amber(theme)} />
      <Text style={[t.meta, { flex: 1, color: c.foreground }]}>{w}</Text>
    </View>)}
    {g.paths.length > 0 && <View>
      <Text style={[t.small, { marginBottom: 2 }]}>Last hour, by what it read</Text>
      <PagedRows items={g.paths} open={all} onToggle={() => setAll(v => !v)} preview={preview} theme={theme} compact={compact} icon="Activity" noun="paths" row={(x, i) => {
        const failingSince = x.lastFailedAt !== null && (x.lastOkAt === null || x.lastFailedAt > x.lastOkAt) ? `failing ${sinceWords(x.lastFailedAt, now)}` : null;
        const detail = [pathDetail(x), failingSince].filter(Boolean).join(" · ");
        return <View key={`${x.path}|${x.bucket}`} style={{ paddingVertical: compact ? 10 : 7, gap: 2, borderTopWidth: i ? 1 : 0, borderTopColor: withAlpha(c.foreground, 0.06) }}>
          <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
            <Text numberOfLines={1} style={[t.body, { flex: 1 }]}>{x.label}</Text>
            <Text style={[t.meta, { fontVariant: ["tabular-nums"] }]}>{`${countWords(x.calls)} · ${BUCKET_LABEL[x.bucket]} ${Math.round(x.share * 1000) / 10}%`}</Text>
          </View>
          {!!detail && <Text style={[t.meta, failingSince ? { color: c.statusDanger } : null]}>{detail}</Text>}
        </View>;
      }} />
    </View>}
    {agentCalls > 0 && <Text style={t.meta}>{`Agents ran ${countWords(agentCalls)} gh commands in the last hour: ${top}${g.commands.length > 4 ? "…" : ""}`}</Text>}
    <Text style={t.meta}>{`Last 24 hours: ${countWords(g.day.calls)} requests${g.day.notModified ? ` · ${countWords(g.day.notModified)} unchanged (free)` : ""}${g.day.failed ? ` · ${countWords(g.day.failed)} failed` : ""}${g.day.held ? ` · ${countWords(g.day.held)} waited` : ""}`}</Text>
  </View>;
}

function MachineCost({ theme, compact, p }: { theme: Theme; compact: boolean; p: Page }) {
  const c = theme.colors; const t = text(c, compact); const m = p.cost.machine;
  const open = m.spans.find(s => s.to === null);
  const line = (label: string, value: string, note?: string, used?: number, tone?: string) => <View key={label} style={{ gap: 4, paddingVertical: 6 }}>
    <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
      <Text style={[t.body, { flex: 1 }]}>{label}</Text>
      <Text style={[t.label, { fontVariant: ["tabular-nums"], color: tone ?? c.foreground }]}>{value}</Text>
    </View>
    {used !== undefined && <Bar theme={theme} used={used} color={tone} />}
    {note && <Text style={t.meta}>{note}</Text>}
  </View>;
  return <View>
    {line("Follow-up's memory", m.rssMb !== null ? `${Math.round(m.rssMb)} MB` : "unknown", "Its own process, resident")}
    {line("Follow-up's CPU", m.cpuPct !== null ? `${m.cpuPct}%` : "measuring", "Over the last minute, as a share of one core")}
    {m.paseoMemoryPct !== null && line("Paseo's memory", `${m.paseoMemoryPct}%`, "All of Paseo, of its limit. Background work pauses at 75%", m.paseoMemoryPct / 100, m.level !== "ok" ? amber(theme) : undefined)}
    {m.hostCpuPct !== null && line("Machine CPU", `${m.hostCpuPct}%`, "Every process on this machine")}
    {line("Paused for memory today", open && m.heldTodayMs < 60_000 ? "just started" : heldWords(m.heldTodayMs), open ? `Held now, since ${dateText(new Date(open.from), [], { hour: "2-digit", minute: "2-digit", hour12: false })}` : undefined, undefined, open ? amber(theme) : undefined)}
  </View>;
}
