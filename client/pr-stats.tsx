import { useFirstWidth } from "./first-width";
import { useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { useRoutedRpc } from "./fleet";
import { useKept } from "./kept";
import { hoverTitle } from "./hover-title";
import { useViewChoice } from "./view-choice";
import { PagedRows } from "./paged-list";
import { View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from "react-native";
import { AfterDelay, Skeleton, SkeletonText, Spinner, skeletonColor } from "./motion";
import * as PluginClient from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { Modal } from "./modal";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { prStatsFeed, prStatsRpc } from "../shared/contracts";
import { PERIODS, type Period } from "../shared/pr-stats";
import { COLUMNS, columnMax, STATS_TABLE, statsColumns, DEFAULT_SORT, durationWords, medianCell, PERIOD_LABELS, personLine, personWords, rangeWords, sortPeople, syncLine, teamFacts, type Person, type SortKey } from "../shared/pr-stats-page";
import type { PrStatsOutput } from "../shared/pr-stats-settings";
import { refOf } from "../shared/forge";
import { Button, errorText, IconButton, PrLinkButton, space, text, useNow, type Theme } from "./kit";
import { PrStatsSettings } from "./pr-stats-settings";
import { RepoMenu, type RepoChoice } from "./repo-menu";
import { Pressable, Text } from "./text";
import { withAlpha } from "./theme";
import { Disc } from "./pr-detail";
import { STABLE_GUTTER } from "./scroll-gutter";
import { dateText } from "../shared/kept-intl";

/**
 * The PR stats page (Home's view `stats`, docs/pr-stats.md#the-page): the leaderboard. One row per person with
 * PRs opened, merged, their PRs' median wait for a first review (p75 on hover), reviews given and review turnaround,
 * sortable by every column, opened first. A row opens the person: a sheet on desktop, its own screen on a phone (the
 * host's ← goes back). Bars are neutral ink: the table is history, not a queue, so nothing here is amber.
 *
 * Reads: one `follow.pr-stats` for the repository and period on screen. The page's feed (`follow.pr-stats-feed`, only
 * while it is mounted) makes the repository sync every 5 minutes and pushes its status, and the page re-reads when the
 * status moves; on a host without subscriptions it re-reads every 5 minutes instead. Nothing polls once it closes.
 */
export type StatsParams = { repo?: string; period?: string; person?: string; sort?: string };
export type StatsDeps = { onHome: () => void; openSettings: () => void; openStats: (params: StatsParams) => void };
const FALLBACK_POLL_MS = 5 * 60_000;
/**
 * Paseo 0.16's `useSubscription`; a 0.15 host's plugin client has none (calling it threw "is not a function"). The host
 * is fixed for the app's life, so the hook chosen here never changes between renders; without it the page re-reads on
 * FALLBACK_POLL_MS while it is on screen.
 */
const useFeed: typeof PluginClient.useSubscription = typeof (PluginClient as { useSubscription?: unknown }).useSubscription === "function"
  ? PluginClient.useSubscription : (() => ({ status: "closed" as const })) as never;
export const prStatsKey = (repo: string | null, period: string, person: string | null) => ["follow-up", "pr-stats", repo, period, person];

/**
 * `embedded`: drawn under the Pull requests page's header (its Stats switch), which already names the page and holds
 * Settings, so the page's own Home link, title and gear are left out; Read GitHub now and a person's name stay.
 */
/** The Pull requests page's one repository (invariant 428): the page holds it and draws the picker in its header. */
export type StatsRepoLink = { repo: string | null; onRepo: (repo: string) => void; onChoices: (x: { choices: RepoChoice[]; shown: string | null }) => void };

export function StatsPage({ theme, compact, params, deps, embedded = false, link }: { theme: Theme; compact: boolean; params: StatsParams; deps: StatsDeps; embedded?: boolean; link?: StatsRepoLink }) {
  const c = theme.colors; const t = text(c, compact); const sp = space(compact);
  const read = useRoutedRpc(prStatsRpc); const cache = useQueryClient();
  // Repository, period and sort are saved per developer (invariant 500); a link's own apply to its visit only.
  const [ownRepo, setOwnRepo] = useViewChoice<string | null>("prs_repo", null, link ? null : params.repo);
  // The page's repository, when it's one Stats reads (a list filter on a repository without stats reads the default).
  const known = useRef<readonly string[] | null>(null);
  const linked = link?.repo ?? null;
  const repo = link ? (linked && (!known.current || known.current.includes(linked)) ? linked : null) : ownRepo;
  const setRepo = link ? link.onRepo : setOwnRepo;
  const [period, setPeriod] = useViewChoice<Period>("stats_period", "week", params.period);
  const [sort, setSort] = useViewChoice<SortKey>("stats_sort", DEFAULT_SORT, params.sort);
  const [sheet, setSheet] = useKept<string | null>("pr-stats:sheet", null);
  const [refreshing, setRefreshing] = useState(false);
  // A phone opened on a person (its own screen): the drill-down is the page.
  const person = compact ? params.person ?? null : null;
  const query = useQuery({ queryKey: prStatsKey(repo, period, person), queryFn: () => read({ ...(repo ? { repo } : {}), period, ...(person ? { person } : {}) }), placeholderData: prev => prev, staleTime: 60_000 });
  const out = query.data;
  const shown = out?.repo ?? null;
  if (out) known.current = out.repos.map(r => r.repo);
  const choices = useMemo(() => out?.repos.map(r => ({ value: r.repo, note: r.state === "paused" ? "paused" : undefined })) ?? null, [out?.repos]);
  useEffect(() => { if (choices) link?.onChoices({ choices, shown }); }, [choices, shown]); // eslint-disable-line react-hooks/exhaustive-deps
  // The feed: only while this page is on screen, for the repository it shows.
  const feed = useFeed(prStatsFeed, { repo: shown ?? "example/none" }, () => { void cache.invalidateQueries({ queryKey: ["follow-up", "pr-stats", shown] }); void cache.invalidateQueries({ queryKey: ["follow-up", "pr-stats", null] }); });
  const live = !!shown && feed.status === "live";
  useEffect(() => {
    if (live || !shown) return;
    const timer = setInterval(() => void query.refetch(), FALLBACK_POLL_MS);
    return () => clearInterval(timer);
  }, [live, shown, query]);
  const now = Math.floor(useNow(30_000) / 1000);
  const refresh = async () => {
    setRefreshing(true);
    try { const fresh = await read({ ...(shown ? { repo: shown } : {}), period, fresh: true, ...(person ? { person } : {}) }); cache.setQueryData(prStatsKey(repo, period, person), fresh); }
    catch { void query.refetch(); } finally { setRefreshing(false); }
  };
  const openPerson = (login: string) => compact ? deps.openStats({ repo: shown ?? undefined, period, person: login, sort }) : setSheet(login);

  const titled = !embedded || !!person;
  const refreshButton = out?.model ? <IconButton theme={theme} compact={compact} icon="RefreshCw" label="Read GitHub now" spinning={refreshing} disabled={refreshing} onPress={() => void refresh()} /> : null;
  // Embedded with no person open, the page's header row is gone: Read GitHub now rides at the end of the picker row.
  const header = embedded && !person ? null : <View style={{ gap: 6 }}>
    {!compact && !embedded && <Button theme={theme} kind="ghost" icon="House" title="Home" onPress={deps.onHome} />}
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        {titled && <Text accessibilityRole="header" numberOfLines={1} style={t.headline}>{person ? person : "PR stats"}</Text>}
        {person && out?.repo && <Text style={t.meta}>{`${out.repo} · ${PERIOD_LABELS[period]}`}</Text>}
      </View>
      {refreshButton}
      {!embedded && <IconButton theme={theme} compact={compact} icon="Settings" label="PR statistics settings" onPress={deps.openSettings} />}
    </View>
  </View>;

  const body = (() => {
    if (query.isPending) return <StatsSkeleton theme={theme} compact={compact} />;
    if (query.error && !out) return <View style={{ gap: 10 }}>
      <Text accessibilityRole="alert" style={[t.body, { color: c.statusDanger }]}>{`Couldn't read PR stats: ${errorText(query.error)}`}</Text>
      <Button theme={theme} compact={compact} title="Try again" onPress={() => void query.refetch()} />
    </View>;
    if (!out) return null;
    if (out.empty || !out.model) return <NotOnYet theme={theme} compact={compact} />;
    if (person) return <PersonView theme={theme} compact={compact} out={out} login={person} />;
    return <Leaderboard theme={theme} compact={compact} out={out} now={now} period={period} sort={sort} onSort={setSort}
      onPeriod={setPeriod} onRepo={setRepo} onPerson={openPerson} onSettings={deps.openSettings} trailing={embedded ? refreshButton : undefined} picker={!link} />;
  })();

  return <View style={{ flex: 1, backgroundColor: c.surface0 }}>
    <ScrollView style={[STABLE_GUTTER, { flex: 1 }]} contentContainerStyle={{ padding: compact ? sp.gutter : 28, ...(embedded ? { paddingTop: compact ? 0 : 4 } : {}), ...(link && !compact ? { paddingHorizontal: 20, alignSelf: "flex-start" } : { alignSelf: "center" }), paddingBottom: 48, gap: 14, maxWidth: 1120, width: "100%" }}>
      {header}
      {body}
    </ScrollView>
    {sheet && shown && <PersonSheet theme={theme} compact={compact} repo={shown} period={period} login={sheet} onClose={() => setSheet(null)} />}
  </View>;
}

/** No repository on: what the page is for, and the switches to turn one on (the opt-in sheet), nothing fake. */
/**
 * PR stats loading (invariant 819): the leaderboard's own shape, the period switch, the range line, the team's facts
 * and the table's head and rows (avatar, name, bars), shown after the shared delay.
 */
function StatsSkeleton({ theme, compact }: { theme: Theme; compact: boolean }) {
  const c = theme.colors; const b = skeletonColor(c);
  const rows = (["34%", "28%", "40%", "24%", "31%"] as const);
  return <AfterDelay><View accessible accessibilityLabel="Reading PR stats" style={{ gap: 14 }}>
    <Skeleton width={compact ? "100%" : 260} height={compact ? 40 : 32} radius={8} color={b} />
    <View style={{ gap: 8 }}><Skeleton width="48%" height={9} color={b} /><Skeleton width="62%" height={11} color={b} /></View>
    <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 10, backgroundColor: c.surface1, overflow: "hidden" }}>
      <View style={{ minHeight: 36, justifyContent: "center", paddingHorizontal: 14, borderBottomWidth: 1, borderBottomColor: c.border }}><Skeleton width="70%" height={9} color={b} /></View>
      {rows.map((w, i) => <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44, paddingHorizontal: 14, borderTopWidth: i ? 1 : 0, borderTopColor: c.border }}>
        <Skeleton width={22} height={22} radius={11} color={b} />
        <View style={{ width: compact ? "40%" : 160 }}><Skeleton width={w} height={10} color={b} /></View>
        {!compact && [0, 1, 2, 3].map(k => <View key={k} style={{ flex: 1 }}><Skeleton width="60%" height={6} radius={3} color={b} /></View>)}
      </View>)}
    </View>
  </View></AfterDelay>;
}

function NotOnYet({ theme, compact }: { theme: Theme; compact: boolean }) {
  const t = text(theme.colors, compact);
  return <View style={{ gap: 12, maxWidth: 720 }}>
    <Text style={t.body}>See who opens, merges and reviews PRs, and how long PRs wait for a first review, from each repository's own GitHub data. Turn it on per repository; it reads GitHub slowly in the background and stays on this machine.</Text>
    <PrStatsSettings theme={theme} compact={compact} onPage />
  </View>;
}

export function Leaderboard({ theme, compact, out, now, period, sort, onSort, onPeriod, onRepo, onPerson, onSettings, trailing, picker = true }: {
  theme: Theme; compact: boolean; out: PrStatsOutput; now: number; period: Period; sort: SortKey;
  /** False under the Pull requests page's header, which draws the one repository picker (invariant 428). */ picker?: boolean;
  /** Drawn at the end of the picker row (the embedded page's Read GitHub now). */ trailing?: ReactNode;
  onSort: (k: SortKey) => void; onPeriod: (p: Period) => void; onRepo: (r: string) => void; onPerson: (login: string) => void; onSettings?: () => void;
}) {
  const c = theme.colors; const t = text(c, compact);
  const model = out.model!;
  const sync = syncLine(out, now);
  const rows = useMemo(() => sortPeople(model.people, sort), [model.people, sort]);
  const max = useMemo(() => columnMax(model.people), [model.people]);
  const facts = teamFacts(model);
  const soFar = sync?.soFar ? " so far" : "";
  const toneColor = sync?.tone === "danger" ? c.statusDanger : sync?.tone === "warning" ? c.statusWarning : c.foregroundMuted;
  return <View style={{ gap: 14 }}>
    <View style={{ flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center", gap: 10, flexWrap: "wrap" }}>
      {picker && (compact && trailing
        ? <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><View style={{ flex: 1, minWidth: 0, alignItems: "flex-start" }}><RepoPicker theme={theme} compact={compact} out={out} onRepo={onRepo} /></View>{trailing}</View>
        : <RepoPicker theme={theme} compact={compact} out={out} onRepo={onRepo} />)}
      {!picker && compact && trailing
        ? <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><View style={{ flex: 1, minWidth: 0, alignItems: "flex-start" }}><Segmented theme={theme} compact={compact} label="Period" value={period} options={PERIODS.map(p => ({ value: p, text: PERIOD_LABELS[p] }))} onChange={onPeriod} /></View>{trailing}</View>
        : <Segmented theme={theme} compact={compact} label="Period" value={period} options={PERIODS.map(p => ({ value: p, text: PERIOD_LABELS[p] }))} onChange={onPeriod} />}
      {!compact && trailing && <><View style={{ flex: 1 }} />{trailing}</>}
    </View>
    <View style={{ gap: 4 }}>
      <Text style={t.meta}>{`${rangeWords(out)} · ${out.clock === "working" ? "working hours" : "calendar time"} · ${out.timeZone}`}</Text>
      {sync && <View style={{ flexDirection: "row", gap: 6, alignItems: "flex-start" }}>
        <Icon name={sync.tone === "danger" ? "CircleAlert" : sync.tone === "warning" ? "TriangleAlert" : "Clock"} size={13} color={toneColor} />
        <Text style={[t.meta, { flex: 1, color: toneColor }]}>{sync.text}</Text>
      </View>}
      {out.teamNotice && <Text style={t.meta}>{out.teamNotice}</Text>}
    </View>
    {model.people.length > 1 && <View accessibilityLabel="Team" style={{ flexDirection: "row", flexWrap: "wrap", columnGap: compact ? 16 : 22, rowGap: 6 }}>
      {facts.map(f => <Hover key={f.label} text={f.hover}><Text style={t.meta}><Text style={[t.body, { fontWeight: "600", fontVariant: ["tabular-nums"] }]}>{f.value}</Text>{` ${f.label}${soFar}`}</Text></Hover>)}
    </View>}
    {!model.people.length
      ? <View style={{ gap: 10, paddingVertical: 20, alignItems: "flex-start" }}>
        <Text style={[t.body, { color: c.foregroundMuted }]}>{`No PRs opened or reviewed ${period === "week" ? "this week" : period === "last-week" ? "last week" : `in the last ${period === "30d" ? 30 : 90} days`}.`}</Text>
        {out.sync?.error
          ? onSettings && <Button theme={theme} compact={compact} title="Open settings" onPress={onSettings} />
          : period !== "90d" && <Button theme={theme} compact={compact} title={period === "30d" ? "Show 90 days" : "Show 30 days"} onPress={() => onPeriod(period === "30d" ? "90d" : "30d")} />}
      </View>
      : model.people.length === 1
      ? <View style={{ gap: 10 }}><Text style={[t.body, { fontWeight: "600" }]}>{model.people[0]!.login}</Text><PersonLoader theme={theme} compact={compact} repo={out.repo!} period={period} login={model.people[0]!.login} /></View>
      : compact
      ? <PhoneTable theme={theme} rows={rows} max={max} sort={sort} onSort={onSort} onPerson={onPerson} />
      : <DesktopTable theme={theme} rows={rows} max={max} sort={sort} onSort={onSort} onPerson={onPerson} />}
    {model.people.length > 1 && <Text style={t.small}>{`Medians need 3 PRs or more (a dash below that). Wait counts from the ask${out.clock === "working" ? ", in working hours" : ""}; stacked PRs from when their parent was reached. Bots and hidden people aren't counted.`}</Text>}
  </View>;
}

/** The repository on screen; with more than one, the page's repository menu (invariant 421, `RepoMenu`). */
function RepoPicker({ theme, compact, out, onRepo }: { theme: Theme; compact: boolean; out: PrStatsOutput; onRepo: (r: string) => void }) {
  const paused = (r: string) => out.repos.find(x => x.repo === r)?.state === "paused" ? "paused" : undefined;
  return <RepoMenu theme={theme} compact={compact} icon="BookMarked" value={out.repo ?? null} choices={out.repos.map(r => ({ value: r.repo, note: paused(r.repo) }))} onPick={r => { if (r) onRepo(r); }} />;
}

/** A row of choices, one selected (radio semantics). */
export function Segmented<V extends string>({ theme, compact, label, value, options, onChange }: { theme: Theme; compact: boolean; label: string; value: V; options: { value: V; text: string }[]; onChange: (v: V) => void }) {
  const c = theme.colors;
  return <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: "row", padding: 2, gap: 2, borderRadius: 8, backgroundColor: c.surface2, alignSelf: compact ? "stretch" : "flex-start", ...(compact ? { width: "100%" as const } : {}) }}>
    {options.map(o => {
      const on = o.value === value;
      return <Pressable key={o.value} accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={() => onChange(o.value)}
        style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexGrow: compact ? 1 : 0, minHeight: compact ? 40 : 28, paddingHorizontal: compact ? 6 : 12, borderRadius: 6, alignItems: "center", justifyContent: "center",
          backgroundColor: on ? c.surface0 : hovered ? withAlpha(c.foreground, 0.05) : "transparent", ...(on ? { shadowColor: "#000", shadowOpacity: 0.08, shadowRadius: 2, shadowOffset: { width: 0, height: 1 } } : {}) })}>
        <Text numberOfLines={1} style={{ color: on ? c.foreground : c.foregroundMuted, fontSize: compact ? 13 : 12, lineHeight: 17, fontWeight: on ? "600" : "500" }}>{o.text}</Text>
      </Pressable>;
    })}
  </View>;
}

/** A neutral inline bar: square at the baseline, a rounded data end, on a faint track. Decorative: the number beside it is the value. */
function Bar({ theme, value, max, width }: { theme: Theme; value: number | null; max: number; width: number }) {
  const c = theme.colors;
  const share = value === null || max <= 0 ? 0 : Math.max(value > 0 ? 0.03 : 0, value / max);
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width, height: 6, borderRadius: 3, backgroundColor: withAlpha(c.foreground, 0.07), overflow: "hidden" }}>
    {value !== null && share > 0 && <View style={{ width: `${Math.round(share * 1000) / 10}%`, height: 6, borderTopRightRadius: 3, borderBottomRightRadius: 3, backgroundColor: withAlpha(c.foreground, 0.55) }} />}
  </View>;
}

/** The desktop hover label on a wrapper (hoverTitle, invariant 1009: drawn by Follow-up, never a native title). */
export function Hover({ text: tip, children, style }: { text?: string; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const ref = useMemo(() => hoverTitle(tip).ref as never as Ref<View>, [tip]);
  return <View ref={ref} style={style}>{children}</View>;
}

function cellText(p: Person, key: SortKey): { text: string; hover?: string; value: number | null } {
  if (key === "wait" || key === "turnaround") return medianCell(key === "wait" ? p.wait : p.turnaround);
  const n = key === "opened" ? p.opened : key === "merged" ? p.merged : p.reviews;
  const stacks = key === "opened" ? p.openedStacks : key === "reviews" ? p.reviewStacks : 0;
  return { text: String(n), value: n, hover: stacks && stacks < n ? `${n} PRs in ${stacks} stacks` : undefined };
}

/** A person's face (invariant 393): the one `Disc`, on GitHub (statistics read GitHub repositories only). */
function Avatar({ theme, login }: { theme: Theme; login: string }) {
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><Disc theme={theme} name={login} login={login} repo={null} size={22} /></View>;
}

/** The desktop table (invariant 412): header and rows take their column widths from statsColumns, measured once on the table. */
function DesktopTable({ theme, rows, max, sort, onSort, onPerson }: { theme: Theme; rows: Person[]; max: Record<SortKey, number>; sort: SortKey; onSort: (k: SortKey) => void; onPerson: (login: string) => void }) {
  const c = theme.colors; const t = text(c);
  const [width, setWidth] = useState(0);
  const box = useFirstWidth(width, setWidth);
  // The table's border is 1 px on each side; the columns lay out inside it.
  const g = statsColumns(Math.max(0, width - 2));
  const pad = STATS_TABLE.pad;
  // Too narrow for every column (a narrow window or pane): the phone's list, measured the same way so it can come back.
  if (width > 0 && !g.fits) return <View ref={box} onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}><PhoneTable theme={theme} rows={rows} max={max} sort={sort} onSort={onSort} onPerson={onPerson} /></View>;
  return <View ref={box} role="table" onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)} style={{ borderWidth: 1, borderColor: c.border, borderRadius: 10, backgroundColor: c.surface1, overflow: "hidden" }}>
    <View role="row" style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: pad, minHeight: 36, borderBottomWidth: 1, borderBottomColor: c.border }}>
      <Text role="columnheader" style={[t.meta, { width: g.person, flexShrink: 0 }]}>Person</Text>
      {COLUMNS.map(col => {
        const on = col.key === sort;
        return <View key={col.key} role="columnheader" style={{ width: g.col, flexShrink: 0, paddingLeft: g.lead }}>
          <Pressable testID={`pst-head-${col.key}`} accessibilityRole="button" accessibilityLabel={`Sort by ${col.long}${on ? ", sorted, highest first" : ""}`} onPress={() => onSort(col.key)}
            style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({ width: g.span, minHeight: 36, paddingVertical: 6, flexDirection: "row", alignItems: "center", gap: 4, opacity: hovered && !on ? 0.8 : 1 })}>
            <Text numberOfLines={2} style={[t.meta, { flexShrink: 1 }, on ? { color: c.foreground, fontWeight: "600" } : null]}>{col.label}</Text>
            {on && <Icon name="ArrowDown" size={12} color={c.foreground} />}
          </Pressable>
        </View>;
      })}
    </View>
    <PagedRows items={rows} theme={theme} compact={false} noun="people" row={(p, i) => <Pressable key={p.login} accessibilityRole="button" accessibilityLabel={`${p.login}: ${personWords(p)}. Opens their PRs and reviews.`} onPress={() => onPerson(p.login)}
      style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => ({ flexDirection: "row", alignItems: "center", paddingHorizontal: pad, minHeight: 44, borderTopWidth: i ? 1 : 0, borderTopColor: c.border, backgroundColor: pressed ? c.surface2 : hovered ? withAlpha(c.foreground, 0.03) : "transparent" })}>
      <View style={{ width: g.person, flexShrink: 0, paddingRight: 8, flexDirection: "row", alignItems: "center", gap: 10 }}>
        <Avatar theme={theme} login={p.login} />
        <Text numberOfLines={1} style={[t.body, { flexShrink: 1 }]}>{p.login}</Text>
      </View>
      {COLUMNS.map(col => {
        const cell = cellText(p, col.key);
        return <View key={col.key} style={{ width: g.col, flexShrink: 0, paddingLeft: g.lead }}>
          <View testID={`pst-cell-${col.key}`} style={{ width: g.span, flexDirection: "row", alignItems: "center", gap: STATS_TABLE.gap }}>
            {cell.value !== null ? <Bar theme={theme} value={cell.value} max={max[col.key]} width={g.bar} /> : <View style={{ width: g.bar }} />}
            <Hover text={cell.hover}><Text numberOfLines={1} style={[t.body, { width: STATS_TABLE.num, textAlign: "left", fontVariant: ["tabular-nums"], color: cell.value === null ? c.foregroundMuted : c.foreground }]}>{cell.text}</Text></Hover>
          </View>
        </View>;
      })}
    </Pressable>} resetKey={sort} />
  </View>;
}

/** Phones: each row shows the sorted column's value with its bar and every column in one muted line; it opens the person. */
function PhoneTable({ theme, rows, max, sort, onSort, onPerson }: { theme: Theme; rows: Person[]; max: Record<SortKey, number>; sort: SortKey; onSort: (k: SortKey) => void; onPerson: (login: string) => void }) {
  const c = theme.colors; const t = text(c, true);
  const [open, setOpen] = useState(false);
  const col = COLUMNS.find(x => x.key === sort)!;
  return <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 12, backgroundColor: c.surface1, overflow: "hidden" }}>
    <View style={{ flexDirection: "row", alignItems: "center", paddingLeft: 16, paddingRight: 8, minHeight: 52, borderBottomWidth: 1, borderBottomColor: c.border }}>
      <Text style={[t.meta, { flex: 1 }]}>Sorted by</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`Sorted by ${col.long}, change`} aria-expanded={open} accessibilityState={{ expanded: open }} onPress={() => setOpen(true)}
        style={({ pressed }: { pressed: boolean }) => ({ minHeight: 44, paddingHorizontal: 10, borderRadius: 8, flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: pressed ? c.surface2 : "transparent" })}>
        <Text style={t.label}>{col.long}</Text><Icon name="ChevronDown" size={14} color={c.foregroundMuted} />
      </Pressable>
    </View>
    <PagedRows items={rows} theme={theme} compact noun="people" resetKey={sort} row={(p, i) => {
      const cell = cellText(p, sort);
      return <Pressable key={p.login} accessibilityRole="button" accessibilityLabel={`${p.login}: ${personWords(p)}. Opens their PRs and reviews.`} onPress={() => onPerson(p.login)}
        style={({ pressed }: { pressed: boolean }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 16, paddingRight: 10, paddingVertical: 12, borderTopWidth: i ? 1 : 0, borderTopColor: c.border, backgroundColor: pressed ? c.surface2 : "transparent" })}>
        <Avatar theme={theme} login={p.login} />
        <View style={{ flex: 1, gap: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Text numberOfLines={1} style={[t.body, { flex: 1 }]}>{p.login}</Text>
            {cell.value !== null && <Bar theme={theme} value={cell.value} max={max[sort]} width={64} />}
            <Text style={[t.body, { minWidth: 72, textAlign: "right", fontVariant: ["tabular-nums"], fontWeight: "600", color: cell.value === null ? c.foregroundMuted : c.foreground }]}>{cell.text}</Text>
          </View>
          <Text style={t.meta}>{personLine(p, sort)}</Text>
        </View>
        <Icon name="ChevronRight" size={16} color={c.foregroundMuted} />
      </Pressable>;
    }} />
    {open && <Modal title="Sort by" open onOpenChange={next => { if (!next) setOpen(false); }}>
      <Modal.Content contentContainerStyle={{ padding: 8 }}>
        {COLUMNS.map(x => <Pressable key={x.key} accessibilityRole="radio" accessibilityState={{ checked: x.key === sort }} onPress={() => { setOpen(false); onSort(x.key); }}
          style={({ pressed }: { pressed: boolean }) => ({ minHeight: 48, paddingHorizontal: 12, borderRadius: 8, flexDirection: "row", alignItems: "center", backgroundColor: pressed ? c.surface2 : "transparent" })}>
          <Text style={[t.body, { flex: 1 }]}>{x.long}</Text>
          {x.key === sort && <Icon name="Check" size={16} color={c.foreground} />}
        </Pressable>)}
      </Modal.Content>
    </Modal>}
  </View>;
}

/** Desktop: the person over the table. Reads the same model with `person`. */
function PersonSheet({ theme, compact, repo, period, login, onClose }: { theme: Theme; compact: boolean; repo: string; period: Period; login: string; onClose: () => void }) {
  return <Modal title={`${login} · ${PERIOD_LABELS[period]}`} open onOpenChange={next => { if (!next) onClose(); }}>
    <Modal.Content contentContainerStyle={{ padding: 20, gap: 14 }}>
      <PersonLoader theme={theme} compact={compact} repo={repo} period={period} login={login} />
    </Modal.Content>
  </Modal>;
}

/** Reads one person's drill-down (`person`) for the sheet and for a repository with one person. */
/** A median under 3 samples, in words: none yet, or how many of the 3 it needs. */
const tooFew = (n: number) => n ? `- (${n} so far; it needs 3)` : "- (none yet)";

function PersonLoader({ theme, compact, repo, period, login }: { theme: Theme; compact: boolean; repo: string; period: Period; login: string }) {
  const c = theme.colors; const t = text(c, compact);
  const read = useRoutedRpc(prStatsRpc);
  const query = useQuery({ queryKey: prStatsKey(repo, period, login), queryFn: () => read({ repo, period, person: login }), staleTime: 60_000 });
  if (query.error) return <Text accessibilityRole="alert" style={[t.body, { color: c.statusDanger }]}>{errorText(query.error)}</Text>;
  if (!query.data) return <AfterDelay><SkeletonText lines={3} lineHeight={compact ? 20 : 18} color={skeletonColor(c)} widths={["54%", "80%", "66%"]} label={`Reading ${login}'s PRs`} /></AfterDelay>;
  return <PersonView theme={theme} compact={compact} out={query.data} login={login} />;
}

/** One person: their numbers, their PRs in the period (each one click away) and the reviews they gave. */
export function PersonView({ theme, compact, out, login }: { theme: Theme; compact: boolean; out: PrStatsOutput; login: string }) {
  const c = theme.colors; const t = text(c, compact);
  const d = out.person?.login === login ? out.person : null;
  const row = d?.row ?? out.model?.people.find(p => p.login === login) ?? null;
  const [all, setAll] = useState(false);
  // Each list folds to its first 8; Show all opens pages, never every PR of a 25,000-record repository (client/paged-list.tsx).
  const fold = { open: all, onToggle: () => setAll(v => !v), preview: 8, theme, compact } as const;
  const wait = row ? medianCell(row.wait) : null, turn = row ? medianCell(row.turnaround) : null;
  return <View style={{ gap: 14 }}>
    {row && <View style={{ gap: 4 }}>
      <Text style={t.body}>{`${row.opened} PR${row.opened === 1 ? "" : "s"} opened${row.openedStacks && row.openedStacks < row.opened ? ` in ${row.openedStacks} stacks` : ""} · ${row.merged} merged`}</Text>
      <Text style={t.meta}>{`Median wait for a first review ${wait!.text === "-" ? tooFew(row.wait.n) : `${wait!.text}, over the ${row.wait.n} first reviews in this period${row.wait.p75 === null ? "" : `; 3 in 4 within ${durationWords(row.wait.p75)}`}`}`}</Text>
      <Text style={t.meta}>{`${row.reviews} review${row.reviews === 1 ? "" : "s"} given · median turnaround ${turn!.text === "-" ? tooFew(row.turnaround.n) : `${turn!.text} from the request, over ${row.turnaround.n}`}`}</Text>
    </View>}
    {!d && <Spinner color={c.foregroundMuted} size={14} />}
    {d && <>
      <Text style={t.section}>{`Opened by ${login}`}</Text>
      {d.prs.length ? <PagedRows items={d.prs} {...fold} noun="PRs" row={p => <PrLine key={p.number} theme={theme} compact={compact} repo={out.repo ?? ""} number={p.number} url={p.url} title={p.title}
        line={p.waiting ? `waiting ${p.wait === null ? "" : durationWords(p.wait)} for a first review` : [p.wait === null ? "no review yet" : `first review ${durationWords(p.wait)}${p.firstResponder ? ` by ${p.firstResponder}` : ""}`, p.merged ? "merged" : p.state === "C" ? "closed" : "open", p.size].join(" · ")} />} />
        : <Text style={t.meta}>None in this period.</Text>}
      <Text style={t.section}>{`Reviews by ${login}`}</Text>
      {d.reviewed.length ? <PagedRows items={d.reviewed} {...fold} noun="reviews" row={r => <PrLine key={`r${r.number}`} theme={theme} compact={compact} repo={out.repo ?? ""} number={r.number} url={r.url} title={r.title} line={`${r.author ? `by ${r.author} · ` : ""}${dateText(new Date(r.at * 1e3), "en-US", { month: "short", day: "numeric", timeZone: out.timeZone })}`} />} />
        : <Text style={t.meta}>None in this period.</Text>}
    </>}
  </View>;
}

function PrLine({ theme, compact, repo, number, url, title, line }: { theme: Theme; compact: boolean; repo: string; number: number; url: string; title: string; line: string }) {
  const ref = refOf(repo, number);
  const c = theme.colors; const t = text(c, compact);
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: c.border }}>
    <View style={{ flex: 1, gap: 2 }}>
      <Text numberOfLines={compact ? 2 : 1} style={t.body}><Text style={{ color: c.foregroundMuted, fontVariant: ["tabular-nums"] }}>{`${ref} `}</Text>{title}</Text>
      <Text style={t.meta}>{line}</Text>
    </View>
    <PrLinkButton theme={theme} compact={compact} link={{ url, number, ref, label: `Open ${ref} ${title}` }} />
  </View>;
}
