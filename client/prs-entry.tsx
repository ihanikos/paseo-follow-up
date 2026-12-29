import { useSyncExternalStore } from "react";
import { type PluginClientContext, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { OwnedSidebarRow } from "./sidebar-mark";
import type { Theme } from "./kit";
import { hashKey, replaceEqualDeep, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { SwitchRow } from "./settings-rows";
import { Text } from "./text";
import { useText } from "./i18n";
import { displayValues, subscribeDisplay } from "./display-store";
import { FeatureSwitch, featureOnNow, useFeatureOn } from "./features";
import { sidebarVisibility } from "./sidebar-visibility";
import { ROW_ICONS, ownedTitle, rowRegistered, sidebarBadges } from "../shared/sidebar-rows";
import { prInboxBadgeRpc } from "../shared/contracts";
import { buildInbox, olderView, pageNoun, pageOffered, reviewCount, type PageNoun, type PrInboxView } from "../shared/pr-inbox";
import { useCallback, useEffect } from "react";
import { subscribeClock } from "./home-data";
import { useViewChoice } from "./view-choice";
import { joinedRead, useJoinedRpc } from "./joined-reads";
import { sharedRead } from "./shared-read";

/** The Pull requests page's Paseo screen (`addScreen`), beside Home's. */
export const PRS_SCREEN = "prs";
/** The page's read (follow.pr-inbox); the sidebar's count prefers it while it is fresher than the badge's. */
export const PRS_KEY = ["follow-up", "prs"];
/**
 * Every query of the page's list takes a reply through this (merged-stays-merged): one older than what the cache holds,
 * a slow read or refresh landing after a click's own, changes nothing. Fetches and setQueryData both pass here.
 */
export function newestPrs(had: unknown, next: unknown): unknown {
  if (!had || !next) return next;
  const held = had as PrInboxView, reply = next as PrInboxView;
  const newest = turns.get(held) ?? held.turn;
  // The page's own edit of what it holds (a click marked running) carries the held turn: it applies, order unchanged.
  const edit = reply.turn === held.turn;
  if (!edit && olderView(reply, { turn: newest })) return had;
  // Only its place in the order is new: the same object stays, so a poll that found nothing redraws nothing.
  if (!edit && replaceEqualDeep(held, { ...reply, turn: held.turn }) === held) { turns.set(held, reply.turn); return had; }
  const out = replaceEqualDeep(held, reply);
  if (edit) turns.set(out, newest);
  return out;
}
/** The newest reply each held view stands for, when that reply said nothing new. */
const turns = new WeakMap<PrInboxView, PrInboxView["turn"]>();
export const BADGE_KEY = ["follow-up", "prs-badge"];
/** The badge reads the worker's copy at most this often (the worker reads GitHub for it only after the page was opened). */
const BADGE_MS = 10 * 60_000;
/** At start the row's gate and the count read the same view: one read serves both (one-read-per-key-at-mount). */
const BADGE_SHARED_MS = 60_000;
const firstBadge = (read: () => Promise<PrInboxView>) => sharedRead("follow.pr-inbox-badge", read, BADGE_SHARED_MS);
export { PRS_NAME } from "../shared/pr-inbox";
import { PRS_NAME } from "../shared/pr-inbox";

// The page's noun from its newest read (pageNoun): the screen's title and ⌘K's item follow it, so a GitLab-only
// setup reads "Merge requests" there too. Before any read it is GitHub's.
let noun: PageNoun = pageNoun([]);
const nounListeners = new Set<() => void>();
export const prsNoun = () => noun;
export function subscribePrsNoun(f: () => void): () => void { nounListeners.add(f); return () => nounListeners.delete(f); }
export function notePrsNoun(next: PageNoun) { if (next.Many === noun.Many) return; noun = next; nounListeners.forEach(f => f()); }

// Whether the page is offered at all (pageOffered): a host with nothing the page lists (no GitHub sign-in; GitLab isn't
// listed yet) gets no sidebar row and no ⌘K item. Unknown until the worker first answers, and the row and the item
// wait for that answer, so a GitLab-only host never sees an empty page offered; a failed answer offers it (invariant 7).
let offered: boolean | undefined;
const offeredListeners = new Set<() => void>();
export const prsOffered = () => offered;
export function subscribePrsOffered(f: () => void): () => void { offeredListeners.add(f); return () => offeredListeners.delete(f); }
export function notePrsOffered(next: boolean) { if (next === offered) return; offered = next; offeredListeners.forEach(f => f()); }
/** ⌘K's item and the sidebar row show only while the feature is on and the host was found to have something to list. */
export const prsEntryShown = (featureOn: boolean) => featureOn && offered === true;
/** prsEntryShown for a component: the one sidebar row's Pull requests button follows the same gate as the row. */
export const usePrsEntryShown = (featureOn: boolean) => useSyncExternalStore(subscribePrsOffered, () => prsEntryShown(featureOn), () => prsEntryShown(featureOn));

// Whether the page is on screen: its sidebar row wears the active state while it is (one rule with Follow-up's and
// Dispatch's rows).
let shown = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(f => f());
export function markPrsShown(): () => void { shown++; emit(); return () => { shown--; emit(); }; }
export const usePrsShown = () => useSyncExternalStore(f => { listeners.add(f); return () => listeners.delete(f); }, () => shown > 0, () => shown > 0);

/**
 * What the page's read holds now, followed without reading or keeping it: a query observer here would replace the
 * page's own options on the shared query and hold a closed page's list in memory.
 */
function useHeldPrs(cache: QueryClient): PrInboxView | undefined {
  const subscribe = useCallback((f: () => void) => { const hash = hashKey(PRS_KEY); return cache.getQueryCache().subscribe(e => { if (e.query.queryHash === hash) f(); }); }, [cache]);
  const held = () => cache.getQueryData<PrInboxView>(PRS_KEY);
  return useSyncExternalStore(subscribe, held, held);
}

/**
 * Needs your review's count and the page's name, from the newest of the page's read and the badge's. It follows both
 * reads and the minute clock itself, so a row that draws it needs no other redraw to stay current: `overDay` turns on
 * the minute a review has waited a day, and a tick that changes nothing draws nothing.
 */
export function usePrsSummary(): { name: string; review: number; overDay: boolean } {
  const on = useFeatureOn("prs");
  const read = useJoinedRpc(prInboxBadgeRpc, "painted");
  const cache = useQueryClient();
  const badge = useQuery({ queryKey: BADGE_KEY, queryFn: () => cache.getQueryData(BADGE_KEY) ? read({}) : firstBadge(() => read({})), enabled: on, structuralSharing: newestPrs, refetchInterval: BADGE_MS, refetchIntervalInBackground: false, staleTime: BADGE_MS });
  const page = useHeldPrs(cache);
  const v = [page, badge.data].filter((x): x is PrInboxView => !!x?.at).sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0];
  const inbox = on && v ? buildInbox({ prs: v.prs, logins: v.logins, now: Date.now(), seen: v.seen, sections: v.sections, customKeys: v.customKeys }) : null;
  useEffect(() => { if (inbox) notePrsNoun(inbox.noun); }, [inbox?.noun.Many]);
  const isOffered = v ? pageOffered(v) : badge.data ? pageOffered(badge.data) : undefined;
  useEffect(() => { if (isOffered !== undefined) notePrsOffered(isOffered); }, [isOffered]);
  const late = () => !!inbox && reviewCount(inbox, Date.now()).overDay;
  const overDay = useSyncExternalStore(subscribeClock, late, late);
  if (!inbox) return { name: prsNoun().Many, review: 0, overDay: false };
  return { name: inbox.noun.Many, review: reviewCount(inbox, Date.now()).count, overDay };
}

/**
 * The sidebar's Pull requests row (`addSidebarHeaderItem`, id "prs"), under Follow-up and Dispatch: the
 * GitPullRequest glyph, the page's name, and Needs your review's count in muted ink (amber once one waits over a day).
 */
export function PrsSidebarRow(enter: (openScreen: PluginSidebarItemProps["openScreen"]) => void) {
  return function FollowPrsRow({ openScreen, theme }: PluginSidebarItemProps) {
    const active = usePrsShown();
    const s = usePrsSummary();
    const tr = useText();
    // The same count the one row's button wears (one-sidebar-row).
    const badge = sidebarBadges({ needs: 0, review: s.review, reviewOverDay: s.overDay, inSidebarView: false, catchUp: false }).prs;
    return <OwnedSidebarRow theme={theme} icon={ROW_ICONS.prs} label={s.name} active={active} onPress={() => enter(openScreen)}
      trailing={badge ? <Text accessibilityLabel={tr("app.sidebarRows.needYourReview", { count: badge.count })} style={{ color: badge.tone === "warning" ? theme.colors.statusWarning : theme.colors.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>{String(badge.count)}</Text> : undefined} />;
  };
}

/**
 * Optional like Dispatch's row: it shows while the Display switch `enable_prs_sidebar_row` (default on) and the page's
 * feature switch (`prs`, invariant 242) are both on, live on every device.
 */
export function contributePrsRow(client: Pick<PluginClientContext, "addSidebarHeaderItem" | "rpc">, enter: (openScreen: PluginSidebarItemProps["openScreen"]) => void) {
  const row = sidebarVisibility(() => client.addSidebarHeaderItem({ id: "prs", title: ownedTitle(PRS_NAME), Component: PrsSidebarRow(enter) }));
  // With one row (one-sidebar-row) Pull requests is a button on Follow-up's row instead.
  let values = displayValues() as Record<string, unknown> | null;
  const sync = () => row.set(rowRegistered("prs", { values, dispatch: false, prs: prsEntryShown(featureOnNow("prs")) }));
  // Whether the host has anything to list comes from the badge's read (no GitHub read: the worker answers from its
  // sign-in check). While the page isn't offered nothing else asks, so it asks again every BADGE_MS while visible.
  const ask = () => firstBadge(() => joinedRead("painted", client, prInboxBadgeRpc)).then(v => notePrsOffered(pageOffered(v)), () => { if (offered === undefined) notePrsOffered(true); });
  if (offered === undefined) void ask();
  const hidden = () => (globalThis as { document?: { hidden?: boolean } }).document?.hidden === true;
  const timer = setInterval(() => { if (offered === false && !hidden()) void ask(); }, BADGE_MS);
  const offOffered = subscribePrsOffered(sync);
  sync();
  const off = subscribeDisplay(next => { values = next as Record<string, unknown>; sync(); });
  return () => { off(); offOffered(); clearInterval(timer); row.dispose(); };
}

/**
 * Settings → Pull requests: the page's one switch (invariant 242). Its sidebar row's switch lives with
 * every other Follow-up row in Settings → Display → Sidebar (invariant 332); this tab points there.
 */
export function PrsSettings({ theme, compact }: { theme: Theme; compact: boolean }) {
  const tr = useText();
  // The page's own Display menu has the same choice (client/prs-display.tsx).
  const [sidebar, setSidebar] = useViewChoice<string>("prs_sidebar", "hidden");
  const look = { theme, compact, lead: true };
  return <>
    <FeatureSwitch id="prs" look={look} />
    <SwitchRow {...look} label={tr("settings.prsPage.hideSidebar")} hint={tr("settings.prsPage.hideSidebarHint")} value={sidebar !== "shown"} onChange={hide => setSidebar(hide ? "hidden" : "shown")} />
  </>;
}
