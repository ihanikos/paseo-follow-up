import type { DispatchRecord } from "../shared/dispatch";
import { reportInstalledVersion } from "./install-scope";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { ImageUpload } from "../shared/images";
import { withPendingReads } from "../shared/your-questions";
import { dailyMessageRpc, dailyMessageSeenRpc, type daySignalSchema, agentTitlesRpc, catchUpNoteRpc, contextAskRpc, contextListRpc, questionActionRpc, dispatchRecordsRpc, homeFeed, homeValueSchema, queueNeedsSchema, overseerAskRpc, overseerRestartRpc, overseerStartRpc, overseerStatusRpc, prioritiesRpc, prStatsSettingsRpc, rankNowRpc, rankStatusRpc, usageRpc } from "../shared/contracts";
import { openFeed, type Feed } from "./feeds";
import { applyHomePart } from "../shared/home-parts";
import { followDisplayDoc } from "./display-store";
import { joinedRead } from "./joined-reads";
import { sharedRead, USAGE_SHARED_MS } from "./shared-read";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { Priority } from "../shared/priorities";
import { DEFAULT_SORT, isSortMode, type SortMode } from "../shared/sort";
import { displayRpc, homeSortSync, writeDisplay } from "../shared/display";
import { activeFilterPatch, activeWindows, DEFAULT_HOME_VIEW, parseHomeView, type ActiveWindow, type HomeView, type Surface, newestActivity } from "../shared/home-arrange";
import type { AgentLite } from "../shared/search";
import { NO_USAGE, USAGE_POLL_MS, type Usage } from "../shared/usage";
import type { z } from "zod";

type DaySignal = import("zod").infer<typeof daySignalSchema>;
export type QueueNeeds = z.infer<typeof queueNeedsSchema>;
const NO_QUEUE: QueueNeeds = { needs: [], timeZone: "UTC", revision: "" };
import { onVisible, whileVisible } from "./visibility";
import { createWebSearchFocus } from "./search-focus";
import { createFilterStep } from "../shared/search-focus";
import type { ContextRequest, SentNote } from "../shared/catch-up";
import { pendingRemovals, settleRemovals, subscribePendingRemovals } from "./pending-removals";
import { settledAlerts, settledIssues, withPendingAlerts, withPendingIssues } from "../shared/optimistic-removals";
import type { Alert } from "../shared/alerts";
import { recallLastKnown, registerLastKnown } from "./last-known";
import { pageStorage } from "../shared/page-storage";

/**
 * What Home adds on top of the inbox, live and Paseo stores (1.3.0-beta.2): the sort choice, external
 * priorities, agent titles for search, provider limits, and a "focus the search" signal for ⌘K and `/`.
 * One instance per client, shared by Home, the sidebar item and the sidebar view.
 */
/**
 * Before 2.1 the sort was kept per device under this key. It's now the Display setting `home_sort` (one order for Home
 * and the sidebar view, on every device, and agents set it with set_display). The key stays as this device's cache, so
 * the list opens in the right order before the setting arrives, and as the value the first device migrates.
 */
const SORT_KEY = "follow-up.home.sort";
/** This device's copy of the sidebar view's order (`sidebar_sort`); absent, it starts as Home's. */
const SIDEBAR_SORT_KEY = "follow-up.sidebar.sort";
/** This device's copy of the Display setting `home_view`, so the list opens arranged before the setting arrives. */
const VIEW_KEY = "follow-up.home.view";
/** This device's copy of each surface's Active filter (`home_active`, `sidebar_active`). */
const ACTIVE_KEY = "follow-up.active";
const PRIORITY_POLL_MS = 60_000;
/** Home opens Paseo's agent subscription with this one-agent page (invariant 253); updates arrive for every agent. */
export const AGENT_FIRST_PAGE = 1;
/** follow.agent-titles before the worker's first directory read: asked again this often, at most this many times. */
const TITLES_RETRY_MS = 3_000, TITLES_RETRIES = 10;

/** Per-device storage where the host has it (web, desktop). Native or blocked storage: memory only. */
const storage = {
  get(key: string): string | null { try { return pageStorage()?.getItem(key) ?? null; } catch { return null; } },
  set(key: string, value: string) { try { pageStorage()?.setItem(key, value); } catch { /* memory only */ } },
};

type AgentEntry = { agent?: { id?: string; title?: string | null; workspaceId?: string | null; archivedAt?: string | null; lastActivityAt?: string | null; lastUserMessageAt?: string | null; attentionTimestamp?: string | null } };
/** Display's Active filter counts days, so a workspace's activity re-renders Home only when it moves this much. */
export const ACTIVITY_STEP_MS = 3_600_000;

export function createHomeExtras(client: PluginClientContext) {
  const saved = storage.get(SORT_KEY);
  let sort: SortMode = isSortMode(saved) ? saved : DEFAULT_SORT;
  let view: HomeView = (() => { try { const v = storage.get(VIEW_KEY); return v ? parseHomeView(JSON.parse(v)) : DEFAULT_HOME_VIEW; } catch { return DEFAULT_HOME_VIEW; } })();
  const keepView = (next: HomeView) => { view = next; storage.set(VIEW_KEY, JSON.stringify(next)); };
  const savedSidebar = storage.get(SIDEBAR_SORT_KEY);
  let sidebarSort: SortMode = isSortMode(savedSidebar) ? savedSidebar : sort;
  // Each surface's Active filter (`home_active`, `sidebar_active`, invariant 294), cached on this device like the sorts.
  let active: Record<Surface, ActiveWindow> = (() => { try { return activeWindows(JSON.parse(storage.get(ACTIVE_KEY) ?? "{}")); } catch { return activeWindows({}); } })();
  const keepActive = (next: Record<Surface, ActiveWindow>) => { active = next; storage.set(ACTIVE_KEY, JSON.stringify({ home_active: next.home, sidebar_active: next.sidebar })); };
  const sync = homeSortSync(client, () => sort, next => { sort = next; storage.set(SORT_KEY, next); }, { current: () => view, adopt: keepView },
    { current: () => sidebarSort, adopt: next => { sidebarSort = next; storage.set(SIDEBAR_SORT_KEY, next); } }, { current: () => active, adopt: keepActive });
  // The order's read joins the other modules' Display read at mount (sharedRead); a write never goes through it.
  const writeSort = sync.write, readSort = () => sharedRead("settings.display.read", () => client.rpc(displayRpc.read, {})).then(doc => sync.apply(doc as { status: string; values?: unknown }));
  // Ranker runs this client started ("Re-rank now"), resolved when the feed says the run is over.
  const rankWaiters = new Set<() => void>();
  let priorities: Priority[] = [];
  let usage: Usage = NO_USAGE;
  let overseer: RpcOutput<typeof overseerStatusRpc> | null = null;
  /** Today's message on the Overseer row (title, dot, build state): the home feed's `day`, or the poll's read on 0.15. */
  let day: DaySignal | null = null;
  let rank: RpcOutput<typeof rankStatusRpc> | null = null;
  /** Catch up's More context asks: pushed on the home feed; read when Catch up opens or moves, never on a timer of their own. */
  let context: ContextRequest[] = [];
  /** Catch up's sent notes (catch-up-says-what-it-sent), pushed on the home feed beside the asks. */
  let notes: SentNote[] = [];
  /** New's recent dispatches, pushed on the home feed (Home's row); nothing reads them on a timer. */
  let dispatches: DispatchRecord[] = [];
  /** Whether any repository has PR statistics: Home's PR stats icon. Pushed on the home feed; on 0.15, read once at start. */
  let prStatsOn = false;
  /**
   * The raised Linear issues in Needs you (Q8) and the queue's revision: the worker's one answer, pushed on the home
   * feed (on 0.15, carried by the priorities poll). Home's model, the sidebar badge and the brief pane all read it.
   */
  let queue: QueueNeeds = NO_QUEUE;
  /** Each workspace's first live Compass note as one line (Home rows, Catch up), from the worker with the priorities. */
  let compass: Record<string, string> = {};
  /** Workspaces that only ever held helper agents (background-only-workspaces-never-list): background rows. From the home feed. */
  let helperOnly: readonly string[] = [];
  const setCompass = (next: Record<string, string> | undefined) => { if (!next || next === compass || JSON.stringify(next) === JSON.stringify(compass)) return false; compass = next; return true; };
  const setQueue = (next: QueueNeeds | undefined) => {
    if (!next || next === queue || JSON.stringify(next) === JSON.stringify(queue)) return false;
    queue = next;
    const settled = settledIssues(queue, pendingRemovals()); if (settled.length) settleRemovals(settled);
    return true;
  };
  /** Other plugins' Home-level rows (shared/alerts.ts), from the worker: pushed on the home feed, on 0.15 with the priorities. */
  let alerts: readonly Alert[] = [];
  const setAlerts = (next: readonly Alert[] | undefined) => {
    if (!next || next === alerts || JSON.stringify(next) === JSON.stringify(alerts)) return false;
    const before = alerts; alerts = next;
    const settled = settledAlerts(alerts, pendingRemovals(), before); if (settled.length) settleRemovals(settled);
    return true;
  };
  let shownAlerts = { from: alerts, pending: pendingRemovals(), out: alerts };
  const readAlerts = () => {
    const pending = pendingRemovals();
    if (shownAlerts.from !== alerts || shownAlerts.pending !== pending) shownAlerts = { from: alerts, pending, out: withPendingAlerts(alerts, pending) };
    return shownAlerts.out;
  };
  // every-remove-is-instant: a "Nobody's on it" row removed or brought back on the click (client/pending-removals.ts)
  // reads so here, the one place Home's rows, Needs you's count and the brief line take the queue from.
  let shownQueue = { from: queue, pending: pendingRemovals(), out: queue };
  const readQueue = () => {
    const pending = pendingRemovals();
    if (shownQueue.from !== queue || shownQueue.pending !== pending) shownQueue = { from: queue, pending, out: withPendingIssues(queue, pending) };
    return shownQueue.out;
  };
  const setContext = (next: ContextRequest[]) => {
    if (next === context) return false;
    // A read the server's copy now carries is settled: nothing left to overlay.
    for (const r of next) if (r.readAt) pendingReads.delete(r.id);
    if (JSON.stringify(next) === JSON.stringify(context)) return false; context = next; return true;
  };
  // Read is instant (a-read-only-item-has-one-read): ids read on this client whose reply hasn't landed yet.
  const pendingReads = new Map<string, string>();
  let readView: { from: ContextRequest[]; size: number; out: readonly ContextRequest[] } | null = null;
  const contextView = (): ContextRequest[] => {
    if (!readView || readView.from !== context || readView.size !== pendingReads.size) readView = { from: context, size: pendingReads.size, out: withPendingReads(context, pendingReads) };
    return readView.out as ContextRequest[];
  };
  const readContext = async () => setContext((await client.rpc(contextListRpc, {})).requests);
  // The home feed's value carries the asks and pushes each change (one-read-per-key-at-mount): while it's up nothing reads
  // them. Asked for before its first value: read only if that value has none (an older worker) or the feed goes down.
  let contextFed: boolean | null = null, contextWanted = false;
  const readWanted = () => { if (!contextWanted) return; contextWanted = false; void readContext().then(moved => { if (moved && !stopped) emit(); }, () => undefined); };
  const agents = new Map<string, AgentLite>();
  let version = 0;
  let stopped = false;
  const listeners = new Set<() => void>();
  let pending: ReturnType<typeof setTimeout> | null = null;
  const emit = () => { version++; for (const l of listeners) l(); };
  // Agent updates arrive in bursts (every status change); only title or workspace changes matter, coalesced.
  const emitSoon = () => { if (pending) return; pending = setTimeout(() => { pending = null; emit(); }, 250); };
  const offRemovals = subscribePendingRemovals(() => { const before = shownQueue.out, was = shownAlerts.out; if (readQueue() !== before || readAlerts() !== was) emit(); });
  // a-client-restart-never-blanks-follow-up (invariant 213): the last client's home-feed values draw the first frame
  // (Home, the badge's queue, Compass lines); the feed's first event replaces them. Values only: no side effects.
  const keptHome = homeValueSchema.extend({ rank: homeValueSchema.shape.rank.nullable(), overseer: homeValueSchema.shape.overseer.nullable() });
  const seedKept = (kept: z.output<typeof keptHome>) => {
    priorities = kept.priorities; rank = kept.rank; overseer = kept.overseer;
    context = kept.context ?? []; notes = kept.notes ?? []; dispatches = kept.dispatches ?? []; prStatsOn = kept.prStats ?? false;
    queue = kept.queue ?? NO_QUEUE; alerts = kept.alerts ?? []; compass = kept.compass ?? {}; if (kept.usage) usage = kept.usage; helperOnly = kept.helperOnly ?? [];
  };
  // On the phone the records arrive a moment later (invariant 873): drawn then, unless the feed answered first.
  const recalled = recallLastKnown("home", keptHome, kept => { if (stopped || heard) return; heard = true; seedKept(kept); emit(); }, () => {
    if (stopped || fed) return;
    heard = false; priorities = []; rank = null; overseer = null; context = []; notes = []; dispatches = []; prStatsOn = false;
    queue = NO_QUEUE; alerts = []; compass = {}; usage = NO_USAGE; helperOnly = []; emit();
  });
  /** The feed answered (kept values don't count). */
  let fed = false;
  let heard = !!recalled.value;
  if (recalled.value) seedKept(recalled.value);
  const offKeep = registerLastKnown("home", () => heard
    ? { priorities, rank, overseer, usage, usageLive: true, context, notes, dispatches, prStats: prStatsOn, queue, alerts: [...alerts], compass, helperOnly: [...helperOnly] } : null);

  // One pending timer per poll (it used to append one per run and never drop it: about 8 a minute for an open Home).
  const timers = new Set<ReturnType<typeof setTimeout>>();
  // Nothing polls while the app is hidden; each poll runs once when it comes back (1.4.0).
  const runs = new Set<() => Promise<void>>();
  /** Polls `work` every `ms` until the returned stop is called. */
  const poll = (ms: number, work: () => Promise<boolean>) => {
    let waiting = false; let off = false; let next: ReturnType<typeof setTimeout> | null = null;
    const run = async () => {
      waiting = false;
      try { if (await work()) emit(); } catch { /* keep the last answer */ }
      if (stopped || off) return;
      next = whileVisible(ms, () => { if (next) timers.delete(next); next = null; void run(); });
      if (next) timers.add(next); else waiting = true;
    };
    const wake = async () => { if (waiting && !off) await run(); };
    runs.add(wake);
    void run();
    return () => { off = true; runs.delete(wake); if (next) { clearTimeout(next); timers.delete(next); next = null; } };
  };
  const searchFocus = createWebSearchFocus();
  const offSearchFocus = searchFocus.install();
  const filterStep = createFilterStep();
  const offVisible = onVisible(() => { for (const r of runs) void r(); });
  const together = (stops: (() => void)[]) => () => { for (const s of stops) s(); };
  const readRank = async () => {
    const next = await client.rpc(rankStatusRpc, {});
    if (!next.running) { for (const done of rankWaiters) done(); rankWaiters.clear(); }
    if (JSON.stringify(next) === JSON.stringify(rank)) return false;
    rank = next; return true;
  };
  // Paseo 0.15, or while a feed is down. Another device or an agent (set_display) changed the order: picked up within a
  // minute, or on return.
  const pollSort = () => poll(PRIORITY_POLL_MS, readSort);
  const pollHome = () => together([
    poll(PRIORITY_POLL_MS, async () => {
      const answer = await client.rpc(prioritiesRpc, {});
      // Set every store the answer carries: `a() || b()` skips b once a changed (a Compass line hid Nobody's on it).
      // The answer is whole: no queue or Compass lines is none (Compass turned off, invariant 242), never "keep the last".
      const compassMoved = setCompass(answer.compass ?? {}), queueMoved = setQueue(answer.queue ?? NO_QUEUE), alertsMoved = setAlerts(answer.alerts);
      const queued = compassMoved || queueMoved || alertsMoved;
      if (JSON.stringify(answer.items) === JSON.stringify(priorities)) return queued;
      priorities = answer.items; return true;
    }),
    // The ranker's last run and source health, with the priorities (the ranker runs at most hourly).
    poll(PRIORITY_POLL_MS, readRank),
    poll(15_000, async () => {
      const next = await client.rpc(overseerStatusRpc, {});
      // Without the feed, an ask still open is read on the Overseer's existing poll: no poll of its own; so is the day's row signal.
      const asked = context.some(r => r.state === "asking") ? await readContext().catch(() => false) : false;
      const d = await client.rpc(dailyMessageRpc, {}).then(r => r.signal ? { ...r.signal, running: r.running, key: `${(r.message as { createdAt?: string } | null)?.createdAt ?? ""}|${r.seenAt ?? ""}|${r.running}` } : null, () => day);
      const dayMoved = d?.key !== day?.key; day = d;
      if (JSON.stringify(next) === JSON.stringify(overseer)) return asked || dayMoved;
      overseer = next; return true;
    }),
    pollUsage(),
  ]);
  const pollUsage = () => poll(USAGE_POLL_MS, async () => {
    const next = await sharedRead("follow.usage", () => client.rpc(usageRpc, {}), USAGE_SHARED_MS);
    if (JSON.stringify(next) === JSON.stringify(usage)) return false;
    usage = next; return true;
  });
  let homePolls: (() => void) | null = null, sortPolls: (() => void) | null = null, usagePolls: (() => void) | null = null;
  // Paseo 0.16: the worker pushes priorities, the ranker, the Overseer, the meters and the Display setting
  // (follow.home-feed, follow.display-feed); nothing polls. Opening reads the order once (it migrates this device's old
  // choice) and the meters once, for the worker's live resources, which the feed leaves out. A feed that goes down (the
  // worker restarted) polls its part until it is back (client/feeds.ts).
  // home-feed-sends-what-moved: the worker's last value, which each part goes on top of. A part that isn't the next one
  // (an event was lost) subscribes again for a whole value; parts until then are the old copy's and are skipped.
  let homeHeld: z.output<typeof homeValueSchema> | null = null;
  const home: Feed | null = openFeed(client, homeFeed, { patch: true }, {
    event: sent => {
      if (stopped) return;
      if ("part" in sent && (!homeHeld || sent.seq !== (homeHeld.seq ?? 0) + 1)) { if (homeHeld) { homeHeld = null; home?.resubscribe(); } return; }
      const event = homeHeld = "part" in sent ? { ...applyHomePart(homeHeld!, sent), seq: sent.seq } : sent;
      reportInstalledVersion(event.version);
      heard = fed = true;
      priorities = event.priorities; rank = event.rank; overseer = event.overseer; day = event.day ?? null;
      contextFed = !!event.context;
      if (event.context) { setContext(event.context); contextWanted = false; } else readWanted();
      if (event.notes) notes = event.notes;
      if (event.dispatches) dispatches = event.dispatches;
      if (event.prStats !== undefined) prStatsOn = event.prStats;
      // A feed value is whole: no queue or Compass lines is none (Compass turned off, invariant 242), never "keep the last".
      setQueue(event.queue ?? NO_QUEUE); setAlerts(event.alerts); setCompass(event.compass ?? {});
      // An older worker sends none: nothing is hidden (fail toward listing).
      helperOnly = event.helperOnly ?? [];
      if (event.usage) usage = { ...event.usage, resources: usage.resources };
      if (!event.rank.running) { for (const done of rankWaiters) done(); rankWaiters.clear(); }
      // Smart Session's files can't be watched: read the meters once a minute instead.
      if (!event.usageLive && !usagePolls) usagePolls = pollUsage();
      if (event.usageLive && usagePolls) { usagePolls(); usagePolls = null; }
      emit();
    },
    down: () => { if (usagePolls) { usagePolls(); usagePolls = null; } homePolls ??= pollHome(); readWanted(); },
    up: () => { homePolls?.(); homePolls = null; },
  });
  // The Display document comes from the Display store's feed (client/display.tsx), which reads it while that feed is
  // down: one follow.display-feed per client (invariant 142).
  const display = home ? followDisplayDoc(doc => { if (!stopped) void sync.apply(doc).then(changed => { if (changed) emit(); }); }) : null;
  const stopFeeds = () => { home?.stop(); display?.(); for (const off of [homePolls, sortPolls, usagePolls]) off?.(); homePolls = sortPolls = usagePolls = null; };
  if (home) {
    // The Display feed's first event is the document (ValueFeed sends the current value first), so the order and the
    // old-choice migration apply from it (sync.apply): no read of its own at open (one-read-per-key-at-mount).
    void sharedRead("follow.usage", () => joinedRead("now", client, usageRpc), USAGE_SHARED_MS).then(next => { usage = { ...next, accounts: usage.accounts.length ? usage.accounts : next.accounts }; emit(); }).catch(() => undefined);
  } else {
    homePolls = pollHome(); sortPolls = pollSort();
    // 0.15 (no home feed): whether Home shows the PR stats icon, read once when the app starts (Settings' read; no poll).
    void client.rpc(prStatsSettingsRpc, {}).then(v => { const on = v.repos.some(r => r.state !== "off"); if (on !== prStatsOn) { prStatsOn = on; emit(); } }).catch(() => undefined);
  }
  // Without the feed (Paseo 0.15, or while it's down) New's dispatches are read once now and when New closes
  // (refreshDispatches), never on a timer: they only change when someone starts one.
  const readDispatches = () => client.rpc(dispatchRecordsRpc, {}).then(r => {
    if (stopped || JSON.stringify(r.records) === JSON.stringify(dispatches)) return;
    dispatches = r.records; emit();
  }).catch(() => undefined);
  if (!home) void readDispatches();

  /** Agents Paseo said are archived or removed: a titles read that answers after it doesn't bring them back. */
  const gone = new Set<string>();
  // Each workspace's newest agent activity (Display's Active filter, invariant 294): the worker's read, then Paseo's
  // stream. Replaced (never mutated) only when a workspace's time moves ACTIVITY_STEP_MS, so agent turns don't rebuild Home.
  let wsActivity: Readonly<Record<string, string>> = {};
  // Known once the worker answers with its map; until then (or from an older worker) Active hides nothing.
  let activityKnown = false;
  const noteActivityAt = (next: Readonly<Record<string, string>>) => {
    let out: Record<string, string> | null = null;
    for (const [id, at] of Object.entries(next)) {
      const was = (out ?? wsActivity)[id];
      if (!was || Date.parse(at) - Date.parse(was) >= ACTIVITY_STEP_MS) (out ??= { ...wsActivity })[id] = at;
    }
    if (out) { wsActivity = out; emitSoon(); }
  };
  const putAgent = (a: AgentEntry["agent"]) => {
    if (!a?.id) return;
    if (!a.archivedAt) noteActivityAt(newestActivity([a]));
    if (a.archivedAt) { gone.add(a.id); if (agents.delete(a.id)) emitSoon(); return; }
    gone.delete(a.id);
    const prior = agents.get(a.id);
    const next = { id: a.id, title: a.title ?? null, workspaceId: a.workspaceId ?? null };
    if (prior && prior.title === next.title && prior.workspaceId === next.workspaceId) return;
    agents.set(a.id, next); emitSoon();
  };
  // Push for the inbox and live stores (1.4.0): an agent's status, attention or permissions changing is when Needs you
  // and the pills can change, so those stores re-read then instead of polling every few seconds.
  // a-change-sends-only-what-changed (invariant 253): this client no longer lists every agent at connect, so the first
  // update it sees for an agent (one outside the first page, or new) counts as activity too: a permission request on
  // an agent it never listed must reach Needs you. Only the first page's own entries are taken as the starting state.
  const activity = new Set<() => void>();
  const signatures = new Map<string, string>();
  const noteActivity = (a: unknown, listed = false) => {
    const x = a as { id?: string; status?: string; requiresAttention?: boolean; attentionReason?: string | null; pendingPermissions?: unknown[]; archivedAt?: string | null } | undefined;
    if (!x?.id) return;
    const signature = [x.status, x.requiresAttention, x.attentionReason, x.pendingPermissions?.length ?? 0, x.archivedAt].join("|");
    const prior = signatures.get(x.id); signatures.set(x.id, signature);
    if (prior === undefined ? !listed : prior !== signature) for (const l of activity) l();
  };
  // Per-agent listeners (the chat's created-agent cards): Paseo's own agent stream, so a card's state costs no RPC.
  const agentWatchers = new Map<string, Set<(agent: unknown) => void>>();
  const unsubscribe = client.paseo.agents.subscribe(update => {
    const u = update as { kind: string; agent?: AgentEntry["agent"]; agentId?: string };
    const watchers = agentWatchers.get(u.agent?.id ?? u.agentId ?? "");
    if (watchers) for (const w of watchers) w(u.kind === "remove" ? null : u.agent);
    if (u.kind === "remove") { if (u.agentId) { gone.add(u.agentId); if (agents.delete(u.agentId)) emitSoon(); signatures.delete(u.agentId); } for (const l of activity) l(); }
    else { putAgent(u.agent); noteActivity(u.agent); }
  });
  let release: (() => Promise<void>) | null = null;
  // The subscription only needs a page to open it: Paseo sends updates for every agent its filter matches, on that
  // page or not. Every page of full agent snapshots at connect was megabytes on a big install, for titles only.
  void (async () => {
    const page = await client.paseo.agents.list({ subscribe: {}, page: { limit: AGENT_FIRST_PAGE } });
    if (stopped) { await page.subscription.release(); return; }
    release = () => page.subscription.release();
    (page.entries as AgentEntry[]).forEach(e => { putAgent(e.agent); noteActivity(e.agent, true); });
  })().catch(() => undefined);
  // Search's agent titles: one compact read from the worker. What Paseo's stream sent first wins.
  // A worker that hasn't read its directory yet (just started) says so: ask again a few times, then Paseo's updates
  // alone fill titles in.
  const readTitles = (attempt: number): void => void joinedRead("now", client, agentTitlesRpc).then(r => {
    if (stopped) return;
    let added = false;
    for (const [id, title, workspaceId] of r.agents) if (!agents.has(id) && !gone.has(id)) { agents.set(id, { id, title, workspaceId }); added = true; }
    if (added) emitSoon();
    if (r.active) { if (!activityKnown) { activityKnown = true; emitSoon(); } noteActivityAt(r.active); }
    if (!r.ready && attempt < TITLES_RETRIES) { const t = setTimeout(() => { timers.delete(t); readTitles(attempt + 1); }, TITLES_RETRY_MS); timers.add(t); }
  }).catch(() => undefined);
  readTitles(0);

  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    version: () => version,
    sort: () => sort,
    /** Home's order: shown at once, saved as the Display setting `home_sort`. The sidebar view keeps its own. */
    setSort(next: SortMode) { if (next === sort) return; sort = next; storage.set(SORT_KEY, next); emit(); void writeSort(next).catch(() => undefined); },
    sidebarSort: () => sidebarSort,
    /** The sidebar view's order: shown at once, saved as the Display setting `sidebar_sort`. Home's stays as it is. */
    setSidebarSort(next: SortMode) { if (next === sidebarSort) return; sidebarSort = next; storage.set(SIDEBAR_SORT_KEY, next); emit(); void sync.writeSidebar(next).catch(() => undefined); },
    /** Each surface's Active filter (invariant 294): Home's and the sidebar view's, never synced. */
    active: () => active,
    /** One surface's Active: shown at once, saved as its own Display field; the other surface's stays as it is. */
    setActive(surface: Surface, next: ActiveWindow) { if (active[surface] === next) return; keepActive({ ...active, [surface]: next }); emit(); void writeDisplay(client, activeFilterPatch(surface, next)).catch(() => undefined); },
    /** Grouping, Title, Show, the filters and Show background (shared/home-arrange.ts), for Home and the sidebar view. */
    view: () => view,
    /** Shown at once, saved as the Display setting `home_view`. */
    setView(patch: Partial<HomeView>) {
      const next = parseHomeView({ ...view, ...patch });
      if (JSON.stringify(next) === JSON.stringify(view)) return;
      keepView(next); emit(); void writeDisplay(client, { home_view: next }).catch(() => undefined);
    },
    priorities: () => priorities,
    usage: () => usage,
    /** The ranker: on or off, its last run and which sources it could read. */
    rank: () => rank,
    /**
     * "Re-rank now": starts the ranker (the RPC returns at once), then polls its status every 3 s until it's done,
     * refreshes priorities and answers with the run's outcome. Gives up waiting after 6 minutes; the run goes on.
     */
    async rankNow(): Promise<{ ok: boolean; skipped: string | null; error: string | null; top: { title: string }[] }> {
      await client.rpc(rankNowRpc, { force: true });
      rank = rank ? { ...rank, running: true } : rank; emit();
      let st = rank;
      if (home?.live) {
        // The feed pushes the run's end with its priorities; no status loop. A run that was over before the push
        // (skipped at once) is caught by one status read.
        const ended = new Promise<void>(resolve => { const t = setTimeout(() => { rankWaiters.delete(done); resolve(); }, 6 * 60_000); const done = () => { clearTimeout(t); resolve(); }; rankWaiters.add(done); });
        const now = await client.rpc(rankStatusRpc, {}).catch(() => null);
        if (now && !now.running) { rank = now; for (const done of rankWaiters) done(); rankWaiters.clear(); emit(); }
        await ended;
        st = rank;
      } else {
        for (let i = 0; i < 120 && !stopped; i++) {
          await new Promise(r => setTimeout(r, 3000));
          st = await client.rpc(rankStatusRpc, {}).catch(() => st);
          if (st && !st.running) break;
        }
        const p = await client.rpc(prioritiesRpc, {}).catch(() => null);
        if (p) priorities = p.items; if (st) rank = st; emit();
      }
      if (st?.running) return { ok: true, skipped: "busy", error: null, top: [] };
      const last = st?.last;
      // A run that was already going when the click came has finished too: report its outcome, not "busy".
      return { ok: !!last?.ok, skipped: last?.skipped ?? null, error: last?.ok ? null : st?.error ?? null, top: last?.top ? [{ title: last.top }] : [] };
    },
    /** The Overseer: off, not started yet, or its agent and workspace. */
    overseer: () => overseer,
    /** Today's message on the Overseer row: its title and dot (host-scoped seen), or null before today's message. */
    day: () => day,
    /** Opened on this device: the dot goes here at once; the worker marks it for every device. */
    async seenDay() { if (day?.dot) { day = { ...day, dot: false, key: `${day.key}|seen` }; emit(); } await client.rpc(dailyMessageSeenRpc, {}).catch(() => undefined); },
    async startOverseer() { overseer = await client.rpc(overseerStartRpc, {}); emit(); return overseer; },
    /** Sends the omnibox's ask to the Overseer, starting it on first use. */
    async askOverseer(text: string, images?: ImageUpload[]) { overseer = await client.rpc(overseerAskRpc, { text, ...(images?.length ? { images } : {}) }); emit(); return overseer; },
    /** Settings → Agents changed: a new Overseer on the configured agent, handed the old one's last steps. */
    async restartOverseer() { overseer = await client.rpc(overseerRestartRpc, {}); emit(); return overseer; },
    /** Catch up's More context asks and their answers. */
    context: contextView,
    /** Catch up's sent notes: the card's footer and the More context panel say what was sent. */
    notes: () => notes,
    /** Sends a note from Catch up straight to the card's agent; the note shows as Queued at once, Sent on the feed. */
    async sendNote(input: RpcInput<typeof catchUpNoteRpc>) {
      const out = await client.rpc(catchUpNoteRpc, input);
      notes = [...notes.filter(n => n.id !== out.note.id), out.note]; emit();
      return out;
    },
    /** New's recent dispatches (client/new.tsx's Home row). */
    dispatches: () => dispatches,
    /** New closed: without the feed, read the dispatches it may have started (the feed pushes them itself). */
    refreshDispatches: () => { if (!home || homePolls) void readDispatches(); },
    /** Whether Home shows the PR stats icon (some repository has PR statistics). */
    prStatsOn: () => prStatsOn,
    /** The raised Linear issues in Needs you and the queue's revision (Q8), from the worker. */
    queue: readQueue,
    /** Other plugins' Home-level rows (no workspace Follow-up tracks), as the developer's removals make them. */
    alerts: readAlerts,
    /** Each workspace's first live Compass note as one line. */
    compass: () => compass,
    /** Helper-only workspaces (background-only-workspaces-never-list); the Paseo list draws them as background rows (client/home-data.ts). */
    helperOnly: () => helperOnly,
    /** A dismissal on a 0.15 host (or with the feed down): read the answer once now; the feed pushes it itself. */
    refreshQueue: (force = false) => { if (home && !homePolls && !force) return; void client.rpc(prioritiesRpc, {}).then(a => { if (stopped) return; const q = setQueue(a.queue ?? NO_QUEUE), al = setAlerts(a.alerts); if (q || al) emit(); }).catch(() => undefined); },
    /** Catch up opening or moving on, and the first question card: reads the asks once on a 0.15 host or while the feed is down. */
    async refreshContext() { if (home?.live && contextFed !== false) { contextWanted ||= contextFed === null; return; } if (await readContext().catch(() => false)) emit(); },
    /** Asks the Overseer or the card's agent; the ask shows at once, its answer arrives on the feed. */
    async askContext(input: RpcInput<typeof contextAskRpc>) {
      const out = await client.rpc(contextAskRpc, input);
      setContext([...context.filter(r => r.id !== out.request.id), out.request]); emit();
      return out;
    },
    /** Your questions: Done, Reply, Make a task, Withdraw. The question (and a reply's new one) show at once. */
    async questionAction(input: RpcInput<typeof questionActionRpc>) {
      // Read leaves every list on the click; a refusal brings it back (the caller's toast says why).
      const reading = (input.action === "read" || input.action === "done") && context.some(r => r.id === input.id && !r.readAt);
      if (reading) { pendingReads.set(input.id, new Date().toISOString()); readView = null; emit(); }
      const out = await client.rpc(questionActionRpc, input).catch((error: unknown) => { if (reading && pendingReads.delete(input.id)) { readView = null; emit(); } throw error; });
      if (reading) pendingReads.delete(input.id);
      const next = context.map(r => r.id === out.request.id ? out.request : r);
      setContext(out.reply ? [...next.filter(r => r.id !== out.reply!.id), out.reply] : next); emit();
      return out;
    },
    agents: () => [...agents.values()],
    agentActivity: (): Readonly<Record<string, string>> | null => activityKnown ? wsActivity : null,
    /**
     * The one owner of "put the caret in Home's search" (every-search-request-lands-in-the-visible-search): the search
     * key, ⌘K "Follow-up: Search" and `/` ask it; the search field on screen takes it (client/search-focus.ts).
     */
    searchFocus,
    /** The search key's first stop, the sidebar view's filter (the-search-key-tries-the-sidebar-filter-first). */
    filterStep,
    /** Calls `listener` when an agent's status, attention or permissions change (see above). */
    onActivity(listener: () => void) { activity.add(listener); return () => { activity.delete(listener); }; },
    /** Each update Paseo sends about one agent (null when it's removed). */
    watchAgent(agentId: string, listener: (agent: unknown) => void) {
      const set = agentWatchers.get(agentId) ?? new Set(); set.add(listener); agentWatchers.set(agentId, set);
      return () => { set.delete(listener); if (!set.size) agentWatchers.delete(agentId); };
    },
    async stop() { stopped = true; offKeep(); recalled.cancel(); stopFeeds(); offRemovals(); offVisible(); offSearchFocus(); activity.clear(); for (const t of timers) clearTimeout(t); timers.clear(); if (pending) clearTimeout(pending); listeners.clear(); unsubscribe(); await release?.(); },
  };
}
export type HomeExtras = ReturnType<typeof createHomeExtras>;
