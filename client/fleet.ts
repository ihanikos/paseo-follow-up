import { ASSISTANT_CARDS } from "../shared/cards";
import { useCallback, useMemo } from "react";
import type { ZodType } from "zod";
import type { PluginRpcContract } from "@getpaseo/plugin";
import { textNow } from "./i18n";
import { useRpc } from "@getpaseo/plugin/client";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { followUpLog, type PaseoWorkspaceLite } from "../shared/home";
import { labeledHosts, type SidebarHost } from "../shared/sidebar-hosts";
import type { HomeSources } from "./home-data";
import { contractName, ONE_HOST_RPCS } from "../shared/assistant-host";
import { assistantRpc, type LineHost } from "./assistant-host";
import { setFleetContextSource } from "./context-source";

/** How long the Activity page waits for one host's log before showing the others without it. */
export const LOG_HOST_TIMEOUT_MS = 10_000;
const withTimeout = <T>(p: Promise<T>, ms: number, what: string): Promise<T> => new Promise<T>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
  p.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
});

/**
 * one-list-covers-every-host (invariant 356), fleet-sources-route-to-the-owner (invariant 363). Each host runs its own
 * copy of Follow-up; every copy registers a fleet entry (`FleetCopy`, through the sidebar registry on `globalThis`), and
 * the mounted view merges them into one `HomeSources`: lists concatenate, anything about one workspace or agent goes to
 * the copy that owns it, and the developer-level extras (display, sort, the Overseer, the brief) are the mounted copy's.
 * The list code reads it as it reads one copy's sources. With one host the copy's own sources are used unchanged.
 */
export type FleetCopy = {
  key: string;
  /** The registry contract: copies without it (an older Follow-up) draw their host as plain rows. */
  contract: number;
  hostId: string;
  label: string;
  online: boolean;
  sources: HomeSources;
  /** This copy's own client, bound to its host: RPCs and Paseo's API for its workspaces. */
  rpc: PluginClientContext["rpc"];
  paseo: PluginClientContext["paseo"];
  /** This copy's whole client, for its feeds (your-settings-are-the-same-on-every-host, invariant 481). Absent on older copies. */
  client?: PluginClientContext;
  openView(workspaceId: string): void;
  dockSide(workspaceId: string): void;
};
/** A workspace on a host with no compatible Follow-up: a plain row, opened on its own host. */
export type PlainWorkspace = { hostId: string; workspace: PaseoWorkspaceLite };
type HostedLite = PaseoWorkspaceLite;

type Store = { subscribe(listener: () => void): () => void; version(): number };

/** The sources the view draws: its own copy's with one host, else every copy merged (the 1a gate). */
export function fleetSourcesFor(lead: FleetCopy, hosts: readonly SidebarHost[], copies: readonly FleetCopy[], plain: readonly PlainWorkspace[], assistant: FleetCopy | null = null): HomeSources {
  return hosts.length > 1 ? createFleetSources(lead, copies, hosts, plain, assistant) : lead.sources;
}

export type FleetSources = HomeSources & {
  /** The copy that owns a workspace; null for a plain host's workspace or one nobody lists. */
  ownerOf(workspaceId: string): FleetCopy | null;
  ownerOfAgent(agentId: string): FleetCopy | null;
  openView(workspaceId: string): void;
  dockSide(workspaceId: string): void;
  lead: FleetCopy;
  /** The copy on the Assistant's host (one-assistant-on-one-host, invariant 478); the lead until the app has chosen. */
  assistant: FleetCopy;
  /** The Assistant's host's label (the panel's "Assistant · on dev-box"), null until chosen. */
  assistantLabel: string | null;
  /** The host a workspace is on (a copy's or a plain host's), else null. */
  hostOf(workspaceId: string): string | null;
  /** That host's label, every host's included (the-detail-header-names-the-host, invariant 403). */
  hostLabelOf(workspaceId: string): string | null;
  /** Every copy on the page, the mounted one first (Dispatch's Host row, invariant 505). */
  copies: readonly FleetCopy[];
  /** Every host Paseo lists, in its order (Dispatch's Host row draws the ones without a copy muted). */
  hosts: readonly SidebarHost[];
};

export function createFleetSources(lead: FleetCopy, given: readonly FleetCopy[], hosts: readonly SidebarHost[], plain: readonly PlainWorkspace[], chosen: FleetCopy | null = null, away = false, onHost: (workspaceId: string) => string | undefined = () => undefined): FleetSources {
  // The mounted copy first: on a duplicate id (never expected, ids are random per host) its own row wins.
  const copies = [lead, ...given.filter(c => c !== lead)];
  const statusOf = new Map(hosts.map(h => [h.serverId, h.status]));
  const labelOf = new Map(hosts.map(h => [h.serverId, h.label]));
  const online = (hostId: string) => (statusOf.get(hostId) ?? "online") === "online";

  /** One store over the same store of every copy: its version moves when any copy's does. */
  function merged<K extends keyof HomeSources>(k: K) {
    const stores = copies.map(c => c.sources[k] as unknown as Store);
    let sig = "", version = 0;
    const cache = new Map<string, { at: number; value: unknown }>();
    const current = () => {
      const next = stores.map(s => s.version()).join("|");
      if (next !== sig) { sig = next; version++; cache.clear(); }
      return version;
    };
    return {
      subscribe(listener: () => void) { const offs = stores.map(s => s.subscribe(listener)); return () => offs.forEach(off => off()); },
      version: current,
      /** Memoised per version: readers compare what a store returns by identity. */
      memo<T>(name: string, build: () => T): T {
        const v = current();
        const hit = cache.get(name);
        if (hit && hit.at === v) return hit.value as T;
        const value = build();
        cache.set(name, { at: v, value });
        return value;
      },
    };
  }

  // Which hosts' rows carry their label: read when the rows are, from how many workspaces each copy tracks now.
  const labeled = () => labeledHosts(hosts, new Map(copies.map(c => [c.hostId, c.sources.live.all().length])));
  const dress = (hostId: string, w: PaseoWorkspaceLite, labels = labeled()): HostedLite => {
    const label = labels.has(hostId) ? labelOf.get(hostId) : undefined;
    // Every row names its host for Display's Host filter (invariant 414); only the others show it (invariant 364).
    const name = labelOf.get(hostId);
    const out: HostedLite = { ...w, hostId, ...(label ? { host: label } : {}), ...(name ? { hostName: name } : {}) };
    return online(hostId) ? out : { ...out, offline: true };
  };

  // The Assistant's workspace and agent are hidden from every list, so they are found through its copy's own status.
  // `away`: its host has no copy on this page, so nothing is said of it; the mounted copy would name the one it had before.
  const assistant = chosen ?? lead;
  const assistantState = () => away ? null : (assistant.sources.extras as Partial<HomeSources["extras"]>).overseer?.() ?? null;
  // a-press-goes-to-its-own-host: Paseo says which host a workspace is on (`onHost`); what a copy's own host told it
  // answers for one Paseo doesn't name (archived, or a background one), or for a copy not placed on its host yet.
  const names = (c: FleetCopy, id: string) => !!(c.sources.live.get(id) || c.sources.paseo.get(id) || c.sources.live.archived?.().some(w => w.id === id)
    || c.sources.inbox.rows().some(r => r.workspaceId === id) || (c.sources.extras as Partial<HomeSources["extras"]>).context?.()?.some(r => r.workspaceId === id));
  const ownerOf = (workspaceId: string): FleetCopy | null => {
    const at = onHost(workspaceId);
    return (at ? copies.find(c => c.hostId === at) : null) ?? copies.find(c => (!at || !c.hostId) && names(c, workspaceId)) ?? (assistantState()?.workspaceId === workspaceId ? assistant : null);
  };
  /** A row an older copy kept of another host, while no copy is placed there: not drawn, and nothing is sent by it. */
  const stray = (c: FleetCopy, workspaceId: string | null | undefined): boolean => {
    const at = workspaceId ? onHost(workspaceId) : undefined;
    return !!at && !!c.hostId && at !== c.hostId && !copies.some(x => x.hostId === at);
  };
  // An agent goes to the host its workspace is on too: a copy of an older Follow-up may still draw another host's rows.
  const ownerOfAgent = (agentId: string): FleetCopy | null => {
    for (const c of copies) {
      const row = c.sources.inbox.rows().find(r => r.agentId === agentId), w = row ? null : c.sources.live.all().find(x => x.mainAgentId === agentId);
      if (!row && !w) continue;
      const id = row ? row.workspaceId : w!.id, at = id ? onHost(id) : undefined;
      if (stray(c, id)) continue;
      return (at ? copies.find(x => x.hostId === at) : null) ?? c;
    }
    return assistantState()?.agentId === agentId ? assistant : null;
  };
  /** Splits agent ids by owner and runs `run` once per copy; unknown ids go to the mounted copy, as before. */
  const byAgent = async (ids: readonly string[], run: (c: FleetCopy, ids: string[]) => Promise<unknown> | unknown) => {
    const groups = new Map<FleetCopy, string[]>();
    for (const id of ids) { const c = ownerOfAgent(id) ?? lead; (groups.get(c) ?? groups.set(c, []).get(c)!).push(id); }
    await Promise.all([...groups].map(([c, group]) => run(c, group)));
  };

  const p = merged("paseo");
  const plainLites = () => p.memo("plain", () => plain.map(x => dress(x.hostId, x.workspace)));
  const paseo = Object.assign(Object.create(null), lead.sources.paseo, {
    subscribe: p.subscribe, version: p.version,
    all: () => p.memo("all", () => { const labels = labeled(); return [...copies.flatMap(c => c.sources.paseo.all().filter(w => !stray(c, w.id)).map(w => dress(c.hostId, w, labels))), ...plainLites()]; }),
    get: (id: string) => p.memo(`get:${id}`, () => { const c = ownerOf(id); const w = c?.sources.paseo.get(id); return w ? dress(c!.hostId, w) : plainLites().find(x => x.id === id); }),
    // paseo-lists-come-from-the-host: a row's archive facts from its own host; search's PRs from every host.
    details: (id: string) => ownerOf(id)?.sources.paseo.details?.(id),
    whole: () => { for (const c of copies) c.sources.paseo.whole?.(); },
    stop: async () => undefined,
    // a-phone-open-draws-the-last-sidebar (invariant 873): filled once every online host's copy has its answer.
    listed: () => copies.every(c => !c.online || (c.sources.paseo.listed?.() ?? true)),
  }) as HomeSources["paseo"];

  const l = merged("live");
  const live = Object.assign(Object.create(null), lead.sources.live, {
    subscribe: l.subscribe, version: l.version,
    all: () => l.memo("all", () => copies.flatMap(c => c.sources.live.all().filter(w => !stray(c, w.id)))),
    archived: () => l.memo("archived", () => copies.flatMap(c => c.sources.live.archived().filter(w => !stray(c, w.id)))),
    get: (id: string) => ownerOf(id)?.sources.live.get(id),
    revisionOf: (id: string) => (ownerOf(id) ?? lead).sources.live.revisionOf(id),
    refresh: () => copies.forEach(c => c.sources.live.refresh()),
    nudge: () => copies.forEach(c => c.sources.live.nudge()),
    resync: () => copies.forEach(c => c.sources.live.resync()),
    // a-list-carries-live-work: each host's own log (follow.log); a copy without log() (an older Follow-up) sends
    // every batch in its list, so its own copy answers. Each host on its own clock: one offline or hung host drops out
    // after LOG_HOST_TIMEOUT_MS and the others still show; only when every host fails does the read fail. A host known
    // to be offline isn't asked (as heard skips it), so the page never waits LOG_HOST_TIMEOUT_MS on it.
    log: (since: number, workspaceIds?: readonly string[]) => Promise.allSettled(copies.filter(c => c.online).map(c => withTimeout(c.sources.live.log?.(since, workspaceIds)
      ?? Promise.resolve(followUpLog(c.sources.live.all(), since).filter(l => !workspaceIds || workspaceIds.includes(l.workspaceId))), LOG_HOST_TIMEOUT_MS, `${c.key}: follow.log`)))
      .then(parts => {
        const got = parts.flatMap(p => p.status === "fulfilled" ? [p.value] : []);
        if (!got.length && parts.length) throw (parts[0] as PromiseRejectedResult).reason;
        return got.flat().sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.key.localeCompare(b.key));
      }),
    heard: () => copies.every(c => !c.online || (c.sources.live.heard?.() ?? true)),
    stop: () => undefined,
  }) as HomeSources["live"];

  const i = merged("inbox");
  const own = (agentId: string) => (ownerOfAgent(agentId) ?? lead).sources.inbox;
  const ib = lead.sources.inbox;
  const inbox = Object.assign(Object.create(null), ib, {
    subscribe: i.subscribe, version: i.version,
    rows: () => i.memo("rows", () => copies.flatMap(c => c.sources.inbox.rows().filter(r => !stray(c, r.workspaceId)))),
    heard: () => copies.every(c => !c.online || (c.sources.inbox.heard?.() ?? true)),
    subagents: () => i.memo("subagents", () => Object.assign({}, ...copies.map(c => c.sources.inbox.subagents()))),
    refresh: () => copies.forEach(c => c.sources.inbox.refresh()),
    nudge: () => copies.forEach(c => c.sources.inbox.nudge()),
    stop: () => undefined,
    dismiss: (agentId: string, undo?: boolean) => own(agentId).dismiss(agentId, undo),
    // With the seq of the row on screen: the agent's own copy may not hold it yet, and what came after it must stay.
    signOff: (ids: string[], options?: { muteTurn?: boolean }) => {
      const seqs = Object.fromEntries(ids.flatMap(id => { for (const c of copies) { const r = c.sources.inbox.rows().find(x => x.agentId === id); if (r) return [[id, r.seq]]; } return []; }));
      return byAgent(ids, (c, g) => c.sources.inbox.signOff(g, { ...options, seqs }));
    },
    snooze: (ids: string[], until: string) => byAgent(ids, (c, g) => c.sources.inbox.snooze(g, until)),
    unsnooze: (ids: string[]) => byAgent(ids, (c, g) => c.sources.inbox.unsnooze(g)),
    unsortedFlag: (ids: string[]) => byAgent(ids, (c, g) => c.sources.inbox.unsortedFlag(g)),
    undo: (ids?: string[]) => (ids ? byAgent(ids, (c, g) => c.sources.inbox.undo(g)) : ib.undo()),
    unsortedSignOff: (ids?: string[]) => (ids ? byAgent(ids, (c, g) => c.sources.inbox.unsortedSignOff(g)) : ib.unsortedSignOff()),
    setFinishFlags: (agentId: string, value: boolean) => own(agentId).setFinishFlags(agentId, value),
    holdAnswered: (agentId: string) => own(agentId).holdAnswered(agentId),
    noteDone: (agentId: string, cancel: () => void) => own(agentId).noteDone(agentId, cancel),
    endDone: (agentId: string) => own(agentId).endDone(agentId),
    doneWindow: (agentId: string) => own(agentId).doneWindow(agentId),
    // The Assistant's own row (its chat's turn, its brief) is its host's.
    ...(typeof (assistant.sources.inbox as { overseer?: unknown }).overseer === "function" ? { overseer: () => (assistant.sources.inbox as unknown as { overseer(): unknown }).overseer() } : {}),
  }) as HomeSources["inbox"];

  // The developer-level extras (display, sort, Overseer, brief, usage): the mounted copy's (the lead, stage 3). What is
  // about one workspace merges like the lists (one-needs-you-number-fleet-wide, invariant 402): Your questions (an
  // unread answer is a Needs-you row) and each workspace's activity, and a question's Read or More context ask goes to
  // the copy that owns it.
  const ex = lead.sources.extras;
  const extrasOf = (c: FleetCopy) => c.sources.extras as Partial<HomeSources["extras"]>;
  const byIdentity = <T>(read: () => unknown[], build: () => T) => { let held: { parts: unknown[]; value: T } | null = null;
    return () => { const parts = read(); if (held && held.parts.length === parts.length && held.parts.every((p, n) => p === parts[n])) return held.value; held = { parts, value: build() }; return held.value; }; };
  const every = (k: "context" | "notes") => { const lists = () => copies.map(c => extrasOf(c)[k]?.() ?? null); return byIdentity(lists, () => lists().flatMap((x, n) => ((x ?? []) as { workspaceId?: string | null }[]).filter(r => !stray(copies[n]!, r.workspaceId)) as unknown[])); };
  const context = every("context"), notes = every("notes");
  const activities = () => copies.map(c => extrasOf(c).agentActivity?.() ?? null);
  const agentActivity = byIdentity(activities, () => { const all = activities(); return all.every(a => !a) ? null : Object.assign({}, ...all.map(a => a ?? {})) as Readonly<Record<string, string>>; });
  const ownerOfQuestion = (id: string) => copies.find(c => (extrasOf(c).context?.() ?? []).some(r => r.id === id)) ?? lead;
  // The Assistant and its one-host jobs (one-assistant-on-one-host, invariant 478): the Assistant's host's copy, whatever
  // route is on screen. Until the app has chosen, the lead's, as before.
  const ax = assistant.sources.extras;
  const fromAssistant = Object.fromEntries((["day", "seenDay", "startOverseer", "askOverseer", "restartOverseer", "priorities", "rank", "rankNow", "queue", "refreshQueue", "compass", "prStatsOn"] as const)
    .filter(k => typeof (ax as Record<string, unknown>)[k] === "function").map(k => [k, ((ax as Record<string, unknown>)[k] as (...a: unknown[]) => unknown).bind(ax)]));
  const extras = Object.assign(Object.create(null), ex, fromAssistant, {
    overseer: assistantState,
    subscribe(listener: () => void) { const offs = copies.map(c => c.sources.extras.subscribe(listener)); return () => offs.forEach(off => off()); },
    context, notes, agentActivity,
    // A note goes to the copy whose host runs the card's agent (row-actions-go-to-the-rows-host).
    sendNote: (input: Parameters<HomeSources["extras"]["sendNote"]>[0]) => (ownerOfAgent(input.agentId) ?? (input.workspaceId ? ownerOf(input.workspaceId) : null) ?? lead).sources.extras.sendNote(input),
    questionAction: (input: Parameters<HomeSources["extras"]["questionAction"]>[0]) => ownerOfQuestion(input.id).sources.extras.questionAction(input),
    askContext: (input: Parameters<HomeSources["extras"]["askContext"]>[0]) => ((input.workspaceId ? ownerOf(input.workspaceId) : null) ?? lead).sources.extras.askContext(input),
    refreshContext: () => Promise.all(copies.map(c => extrasOf(c).refreshContext?.())).then(() => undefined),
    // The question store's first read (client/more-context.tsx) once per copy: a fleet rebuilt as hosts or rows change
    // reads nothing again (a-mount-reads-each-thing-once, invariant 142).
    firstRead: () => Promise.all(copies.map(c => { const x = extrasOf(c); if (contextRead.has(x)) return undefined; contextRead.add(x); return x.refreshContext?.(); })).then(() => undefined),
  }) as HomeSources["extras"];
  const hostOf = (id: string): string | null => onHost(id) || ownerOf(id)?.hostId || plain.find(x => x.workspace.id === id)?.hostId || null;
  return {
    paseo, live, inbox, extras,
    ownerOf, ownerOfAgent, lead, hostOf, assistant, copies, hosts,
    assistantLabel: chosen ? labelOf.get(chosen.hostId) ?? chosen.label : null,
    hostLabelOf: id => { const h = hostOf(id); return h ? labelOf.get(h) ?? null : null; },
    openView: id => (ownerOf(id) ?? lead).openView(id),
    dockSide: id => (ownerOf(id) ?? lead).dockSide(id),
  };
}

/**
 * Surfaces of the mounted copy call RPCs through Paseo's surface context, which is the mounted host. While a fleet is
 * drawn, an RPC about a workspace or agent another copy owns goes through that copy's own client instead
 * (`useRoutedRpc`). Workspace and agent ids are random per host, so the owner is never ambiguous; with no fleet nothing
 * is rerouted.
 */
let router: FleetSources | null = null;
/** Copies whose questions the store has read once (FleetSources' extras.firstRead). */
const contextRead = new WeakSet<object>();
/** Every fleet on screen (the sidebar view, Home, a badge): the newest routes, and one closing leaves the others'. */
const routers: FleetSources[] = [];
export function setFleetRouter(fleet: FleetSources): () => void {
  // The question store follows the same fleet (row-actions-go-to-the-rows-host): an answer's Read, Reply, Make a task
  // and Ask again reach the host that owns the question (ownerOfQuestion), never the mounted one.
  routers.push(fleet); router = fleet; setFleetContextSource(fleet.extras);
  return () => { queueMicrotask(fleetMoved); const n = routers.lastIndexOf(fleet); if (n >= 0) routers.splice(n, 1); router = routers.at(-1) ?? null; setFleetContextSource(router?.extras ?? null); };
}

/**
 * Paseo's screen navigation opens on the mounted host unless told another (`serverId`). With a fleet, an agent or a
 * workspace another host owns opens there (fleet-sources-route-to-the-owner); no fleet, Paseo's own navigation.
 */
type Nav = { openAgent(input: { agentId: string; serverId?: string }): void; openWorkspace(input: { workspaceId: string; serverId?: string }): void };
export function fleetNavigation<N extends Nav>(nav: N, fleet: FleetSources | null): N {
  if (!fleet) return nav;
  const on = <I extends { serverId?: string }>(input: I, hostId: string | null | undefined): I => (input.serverId || !hostId || hostId === fleet.lead.hostId ? input : { ...input, serverId: hostId });
  return { ...nav,
    openAgent: (input: { agentId: string; serverId?: string }) => nav.openAgent(on(input, fleet.ownerOfAgent(input.agentId)?.hostId)),
    openWorkspace: (input: { workspaceId: string; serverId?: string }) => nav.openWorkspace(on(input, fleet.hostOf(input.workspaceId))),
  };
}
export function ownerRpcFor(input: unknown, contract?: unknown): PluginClientContext["rpc"] | null {
  // The Assistant and its one-host jobs go to the Assistant's host from any route (invariant 478), fleet drawn or not.
  const name = contractName(contract);
  if (name && ONE_HOST_RPCS.has(name)) { const rpc = assistantRpc(); if (rpc) return rpc; }
  if (!input || typeof input !== "object") return null;
  // A Reply names its item in `target` (follow.reply-item): the same ids, one level down.
  const named = "target" in input && input.target && typeof input.target === "object" ? input.target : input;
  // Its image check names the same item in `target.about` (follow.image-support).
  const about = "about" in named && named.about && typeof named.about === "object" ? named.about : named;
  // The Assistant's own cards are on its host (invariant 478).
  if ((about as { workspaceId?: unknown }).workspaceId === ASSISTANT_CARDS) return assistantRpc();
  const { workspaceId, agentId } = about as { workspaceId?: unknown; agentId?: unknown };
  if (typeof workspaceId === "string" && hostUnknown(workspaceId)) return ((c: never, i: never) => placed(workspaceId).then(owner => owner.rpc(c, i))) as never;
  return (typeof workspaceId === "string" ? otherHost(workspaceId) : typeof agentId === "string" ? otherHostOfAgent(agentId) : null)?.rpc ?? null;
}
/** The copy on another host that owns a workspace or an agent; null: the mounted host's own, or no fleet drawn. */
const other = (owner: FleetCopy | null | undefined) => (owner && owner !== router!.lead ? owner : null);
const otherHost = (workspaceId: string) => other(router?.ownerOf(workspaceId)), otherHostOfAgent = (agentId: string) => other(router?.ownerOfAgent(agentId));
/** With several hosts on screen, a workspace no copy of Follow-up here is known to own (yet): nothing about it is sent to a guess. */
export const hostUnknown = (workspaceId: string): boolean => !!router && workspaceId !== ASSISTANT_CARDS && !router.ownerOf(workspaceId);
/** The merged list was drawn again: a copy may have been placed, or a workspace named. */
const watching = new Set<() => void>();
export const fleetMoved = (): void => { for (const l of [...watching]) l(); };
export const subscribeFleet = (l: () => void) => { watching.add(l); return () => { watching.delete(l); }; };
export const PLACE_WAIT_MS = 5_000;
/**
 * The copy on a workspace's host, once it is known. Right after a load, rows are drawn before every copy has its place,
 * so a read or a press waits for it, and is refused only when it doesn't come or the list goes.
 */
export const placed = (workspaceId: string): Promise<FleetCopy> => new Promise((resolve, reject) => {
  const look = (last?: boolean) => {
    const owner = router?.ownerOf(workspaceId);
    if (!owner && router && !last) return;
    off(); clearTimeout(timer);
    if (owner) resolve(owner); else reject(new Error(textNow()("needsYou.yourQuestions.followUpIsnTConnectedYet")));
  };
  const off = subscribeFleet(() => look()), timer = setTimeout(() => look(true), PLACE_WAIT_MS);
});
/** Paseo's API on the host that owns a workspace (archive, pin), or null for the mounted host's own. */
export const ownerPaseoFor = (workspaceId: string): PluginClientContext["paseo"] | null => otherHost(workspaceId)?.paseo ?? null;

/** The id of the host that owns a workspace: another host's from the fleet, else the mounted host's (null: not known yet). */
export const hostIdFor = (workspaceId: string, mounted: string | null): string | null => hostUnknown(workspaceId) ? null : otherHost(workspaceId)?.hostId || mounted;

/** Paseo's API on the host that owns an agent (its live handle: permissions, a reply), or null for the mounted host's. */
export const ownerPaseoForAgent = (agentId: string): PluginClientContext["paseo"] | null => otherHostOfAgent(agentId)?.paseo ?? null;

/**
 * The id of the host that owns an agent, or null for the mounted host's own (#1008: Paseo's embedded chat takes it as
 * `hostId`, which defaults to this installation's host).
 */
export function ownerHostForAgent(agentId: string): string | null {
  return testOwnerHost ? testOwnerHost(agentId) : otherHostOfAgent(agentId)?.hostId ?? null;
}
let testOwnerHost: ((agentId: string) => string | null) | null = null;
/** Tests only: answer `ownerHostForAgent` without a fleet drawn. */
export const setTestOwnerHost = (f: ((agentId: string) => string | null) | null) => { testOwnerHost = f; };

/** `useRpc`'s call, rerouted to the owning copy's client for a row another host owns (see `ownerRpcFor`). */
export function routed<I, O>(contract: unknown, local: (input: I) => Promise<O>): (input: I) => Promise<O> {
  return input => {
    const rpc = ownerRpcFor(input, contract);
    return rpc ? (rpc as unknown as (c: unknown, i: I) => Promise<O>)(contract, input) : local(input);
  };
}

/**
 * `useRpc` for surfaces the merged list draws (the row menu, chips, question cards, peeks): Paseo's own call, rerouted
 * to the owning copy's client for a row another host owns. With no fleet drawn it is exactly `useRpc`.
 */
export const useRoutedRpc: typeof useRpc = contract => {
  const local = useRpc(contract);
  return useMemo(() => routed(contract, local), [local]);
};

/**
 * A line's call (Telegram, Slack) on `host`, with no fleet the mounted one. An offline host is refused here, never
 * tried on another: the call may carry a token (a-line-is-set-up-on-the-assistants-host).
 */
export function useLineRpc<I extends ZodType, O extends ZodType>(contract: PluginRpcContract<I, O>, host: LineHost | null) {
  const here = useRoutedRpc(contract), rpc = host?.rpc ?? null, away = host && !rpc ? host.label : null;
  return useCallback<typeof here>(async input => {
    if (away) throw new Error(textNow()("telegram.host.away", { host: away }));
    return rpc ? rpc(contract, input) : here(input);
  }, [here, rpc, away]);
}
