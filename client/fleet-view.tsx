import { useSettingsSync, type SettingsSyncCopy } from "./settings-sync";
import * as sdk from "@getpaseo/plugin/client";
import { useCallback, useEffect, useMemo, useRef, useReducer, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { View } from "react-native";
import { assignHostSections, FLEET_CONTRACT, hostOfflineLine, type SidebarHost } from "../shared/sidebar-hosts";
import { useCopyClaims } from "./copy-claims";
import { createFleetSources, fleetMoved, setFleetRouter, type FleetCopy, type FleetSources, type PlainWorkspace } from "./fleet";
import { assistantChoice, useAssistantFleet, useAssistantHostLabel, type AssistantCopy } from "./assistant-host";
import { Text } from "./text";
import type { PaseoWorkspaceLite } from "../shared/home";
import { useHomeCounts, type HomeSources } from "./home-data";
import type { SidebarViewProps } from "./sidebar-view";
import type { Theme } from "./theme";
import { tabStorage } from "../shared/page-storage";

/**
 * The fleet's one gate (one-list-covers-every-host, home-covers-every-host: invariants 356, 401). Every surface that
 * draws Home's list or counts its rows (the sidebar view, Home and the Catch up it draws, the sidebar rows' badges)
 * takes its sources through `WithFleet`: with one host its own copy's sources, the same object as before; with two
 * hosts or more every copy merged (client/fleet.ts), so each one shows one list and one set of numbers.
 */
type Ref = { readonly kind: string; readonly hostId: string; readonly id: string; readonly key: string };
type RefSdk = {
  useWorkspaces(query?: { hosts?: string[] }): readonly Ref[];
  useWorkspace(ref: Ref): { title: string | null; name: string; pinnedAt?: string | null } | null;
  useHosts?(): readonly SidebarHost[];
};
/**
 * one-list-covers-every-host (invariant 356). Paseo mounts the sidebar view from one installation, but each host runs
 * its own copy of Follow-up (its own bundle, sources and RPCs). Every copy registers here, on `globalThis` (the one
 * thing the copies share), with its fleet entry (`contract: FLEET_CONTRACT`): its stores and its host-bound actions.
 * The mounted view merges every compatible copy into one list (client/fleet.ts); a host without one (no Follow-up, or an
 * older copy that registered without the contract) adds its workspaces as plain rows that open on that host.
 */
export type SidebarSection = {
  /** The workspace ids this copy's host lists (its own model's source). */
  workspaceIds(): readonly string[];
  subscribe(listener: () => void): () => void;
  /** The host a mounted surface of this copy was given, if any. */
  knownHost(): string | null;
  /** `workspaceIds` holds only what this copy's own host told it (client/copy-claims.ts); absent on older copies. */
  proven?: boolean;
  /** Tells the copy which host the merged list placed it on (its kept records are that host's, invariant 213). */
  noteHost?(serverId: string): void;
  Body: ComponentType<{ hostId: string | null; view: SidebarViewProps }>;
  /** The fleet contract; absent on copies before it (2.8.0-beta.0), which then draw as plain rows. */
  contract?: number;
  fleet?: Pick<FleetCopy, "sources" | "rpc" | "paseo" | "openView" | "dockSide" | "client">;
  /** This copy's package version and its whole sidebar view: the newest copy on the page draws the view. */
  version?: string;
  View?: ComponentType<SidebarViewProps>;
};
type SectionRegistry = { sections: Map<string, SidebarSection>;
  /** Which copy the merged list last placed on each host. Absent until this version's list was drawn. */
  on?: ReadonlyMap<string, string>; listeners: Set<() => void>; version: number; next: number };
const sectionRegistry = (): SectionRegistry =>
  ((globalThis as { __followUpSidebarSections?: SectionRegistry }).__followUpSidebarSections ??= { sections: new Map(), listeners: new Set(), version: 0, next: 0 });
const bumpSections = (reg: SectionRegistry) => { reg.version++; for (const l of [...reg.listeners]) l(); };

export function registerSidebarSection(section: SidebarSection): () => void {
  const reg = sectionRegistry();
  const key = `section-${String(reg.next++).padStart(4, "0")}`;
  reg.sections.set(key, section);
  bumpSections(reg);
  return () => { if (reg.sections.delete(key)) bumpSections(reg); };
}

/** What `hostId`'s copy gave the merged list, or undefined once it left. By host: Settings knows the same copies by other
    keys, and a copy that registered again (an update, a reload) has a new key the list may not have placed yet. */
export const copyOf = (hostId: string) => { const { sections, on } = sectionRegistry(); return (sections.get(on?.get(hostId) ?? "") ?? [...sections.values()].find(s => s.knownHost() === hostId))?.fleet; };

export function useSections(): ReadonlyMap<string, SidebarSection> {
  const reg = sectionRegistry();
  useSyncExternalStore(useCallback((f: () => void) => { reg.listeners.add(f); return () => { reg.listeners.delete(f); }; }, [reg]), () => reg.version, () => reg.version);
  // A copy's workspace list moving can move its placement (its first list arriving), so each one re-renders this.
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const all = [...reg.sections.values()];
  useEffect(() => { const offs = all.map(s => s.subscribe(bump)); return () => offs.forEach(off => off()); }, [reg.version]);
  return reg.sections;
}

/** When each host was last seen online, for the offline foot line (module-wide: the view may remount). */
const lastOnline = new Map<string, number>();
/** Each host's rows as last seen online, and which host each copy was last placed on: a stopped host's copy loses its
 * refs (so it can't be placed) and may lose its rows, yet its rows stay, muted, under the offline foot line. */
const lastRows = new Map<string, PaseoWorkspaceLite[]>();
const lastPlaced = new Map<string, string>();
/** Every host seen this app session. Paseo drops a stopped host from its list altogether, so one that leaves while it
 * still had rows stays here, offline, with its last-seen rows; one that had none leaves no trace (one host: today's). */
const seenHosts = new Map<string, SidebarHost>();
/** The last-seen record outlives a page reload (the harness's, or the developer's): one sessionStorage key per host
 * (invariant 314), its label, rows (the fields a plain row draws, at most `SEEN_MAX_ROWS`) and when it was last seen
 * online, read back once and never past `SEEN_MAX_AGE_MS`. No storage (a phone): memory only, as before. */
const SEEN_PREFIX = "follow-up:fleet-seen:";
const SEEN_MAX_ROWS = 200;
const SEEN_MAX_AGE_MS = 6 * 3600_000;
const SEEN_WRITE_MS = 30_000;
type SeenRecord = { v: 1; label: string; at: number; rows: PaseoWorkspaceLite[] };
const seenWritten = new Map<string, { sig: string; at: number }>();
let seenRestored = false;
function restoreSeen(now: number): void {
  if (seenRestored) return;
  seenRestored = true;
  const store = tabStorage();
  if (!store) return;
  try {
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (!key?.startsWith(SEEN_PREFIX)) continue;
      const id = key.slice(SEEN_PREFIX.length);
      let rec: SeenRecord | null = null;
      try { rec = JSON.parse(store.getItem(key) ?? "null") as SeenRecord | null; } catch { rec = null; }
      if (!rec || rec.v !== 1 || typeof rec.label !== "string" || typeof rec.at !== "number" || !Array.isArray(rec.rows)) continue;
      if (now - rec.at > SEEN_MAX_AGE_MS || rec.at > now) continue;
      const rows = rec.rows.filter(r => r && typeof r.id === "string" && typeof r.name === "string").slice(0, SEEN_MAX_ROWS);
      if (!seenHosts.has(id)) seenHosts.set(id, { serverId: id, label: rec.label, status: "offline" });
      if (!lastRows.has(id)) lastRows.set(id, rows);
      if (!lastOnline.has(id)) lastOnline.set(id, rec.at);
    }
  } catch { /* storage unreadable: memory only */ }
}
function keepSeen(host: SidebarHost, rows: readonly PaseoWorkspaceLite[], now: number): void {
  const store = tabStorage();
  if (!store) return;
  const kept = rows.slice(0, SEEN_MAX_ROWS).map(r => ({ id: r.id, name: r.name, project: r.project ?? null, activityAt: r.activityAt ?? null, ...(r.pinnedAt !== undefined ? { pinnedAt: r.pinnedAt } : {}) }));
  const sig = JSON.stringify([host.label, kept]);
  const was = seenWritten.get(host.serverId);
  if (was && was.sig === sig && now - was.at < SEEN_WRITE_MS) return;
  seenWritten.set(host.serverId, { sig, at: now });
  try { store.setItem(SEEN_PREFIX + host.serverId, JSON.stringify({ v: 1, label: host.label, at: now, rows: kept } satisfies SeenRecord)); } catch { /* full or blocked */ }
}
/** What a page reload does to this module's memory (tests only): the next read comes from sessionStorage. */
export function forgetFleetMemory(): void { lastOnline.clear(); lastRows.clear(); lastPlaced.clear(); seenHosts.clear(); seenWritten.clear(); seenRestored = false; }
export function withVanished(hosts: readonly SidebarHost[]): readonly SidebarHost[] {
  restoreSeen(Date.now());
  for (const h of hosts) seenHosts.set(h.serverId, h);
  const here = new Set(hosts.map(h => h.serverId));
  const gone = [...seenHosts.values()].filter(h => !here.has(h.serverId) && (lastRows.get(h.serverId)?.length ?? 0) > 0);
  return gone.length ? [...hosts, ...gone.map(h => ({ ...h, status: "offline" }))] : hosts;
}

/** What a surface draws from: its sources, its host-bound opens, the fleet (null with one host) and the foot lines. */
export type FleetView = { sources: HomeSources; openView(id: string): void; dockSide(id: string): void; fleet: FleetSources | null; lines: readonly string[] };

/** Every host the app knows, plus one that left while it still showed rows (withVanished). Absent `useHosts`: none. */
export function useFleetHosts(): readonly SidebarHost[] {
  return withVanished((sdk as unknown as RefSdk).useHosts?.() ?? []);
}

/** One host: `children` gets the copy's own sources (exactly today's); two hosts or more, every copy merged. */
export function WithFleet({ own, openView, dockSide, children }: { own: HomeSources; openView(id: string): void; dockSide(id: string): void; children: (f: FleetView) => ReactNode }) {
  const hosts = useFleetHosts();
  const single = useMemo<FleetView>(() => ({ sources: own, openView, dockSide, fleet: null, lines: [] }), [own, openView, dockSide]);
  return hosts.length > 1 ? <FleetCore hosts={hosts} own={own} openView={openView} dockSide={dockSide}>{children}</FleetCore> : <>{children(single)}</>;
}

/**
 * The pill's Needs-you number over every host (invariants 249, 402: `useHomeCounts(...).needs` of the merged sources),
 * for a surface that draws it outside a merged list: today's headline clause on the Assistant's side panel and its
 * day card (#884).
 */
export function FleetNeeds({ own, children }: { own: HomeSources; children: (needs: number) => ReactNode }) {
  return <WithFleet own={own} openView={noFleetOpen} dockSide={noFleetOpen}>{f => <NeedsOf sources={f.sources}>{children}</NeedsOf>}</WithFleet>;
}
const noFleetOpen = () => undefined;
function NeedsOf({ sources, children }: { sources: HomeSources; children: (needs: number) => ReactNode }) {
  return <>{children(useHomeCounts(sources).needs)}</>;
}

/** The foot lines under a merged list: a host down, a host on an older Follow-up (only when they show rows). */
export function FleetFoot({ lines, theme, touch, inset }: { lines: readonly string[]; theme: Theme; touch: boolean; inset?: number }) {
  if (!lines.length) return null;
  const c = theme.colors;
  return <View testID="follow-up-host-foot" style={{ paddingHorizontal: inset ?? (touch ? 12 : 8), paddingVertical: 6, borderTopWidth: 1, borderTopColor: c.border, gap: 2 }}>
    {lines.map(l => <Text key={l} style={{ color: c.foregroundMuted, fontSize: touch ? 13 : 11 }}>{l}</Text>)}
  </View>;
}

/** Two hosts or more: every host's rows merged into one set of sources, drawn by `children`. */
export function FleetCore({ hosts, own, openView: ownView, dockSide: ownDock, children }: { hosts: readonly SidebarHost[]; own: HomeSources; openView(id: string): void; dockSide(id: string): void; children: (f: FleetView) => ReactNode }) {
  const refs = sdk as unknown as RefSdk;
  const all = refs.useWorkspaces({});
  const byId = useRef<ReadonlyMap<string, string>>(new Map());
  byId.current = useMemo(() => new Map(all.map(r => [r.id, r.hostId])), [all]);
  const sections = useSections();
  const placed = assignHostSections(hosts, all, useCopyClaims(sections, all, hosts.length > 1, s => s.fleet?.paseo))
    .map(p => {
      if (p.section) { lastPlaced.set(p.section, p.host.serverId); return p; }
      if (p.host.status === "online") return p;
      // Offline and unplaced: the copy that was on this host, if it is still registered and not placed elsewhere.
      const was = [...lastPlaced].find(([key, host]) => host === p.host.serverId && sections.has(key));
      return was ? { ...p, section: was[0] } : p;
    });
  for (const h of hosts) if (h.status === "online") lastOnline.set(h.serverId, Date.now());
  // a-restart-with-two-hosts-draws-every-host: each placed copy learns its host, so it keeps its records under it.
  const placedKey = placed.map(p => `${p.section}=${p.host.serverId}:${p.host.status}`).join("|");
  useEffect(() => {
    sectionRegistry().on = new Map(placed.flatMap(p => p.section ? [[p.host.serverId, p.section]] : []));
    for (const p of placed) if (p.section && p.host.status === "online") sections.get(p.section)?.noteHost?.(p.host.serverId);
  }, [placedKey]);
  const copies: FleetCopy[] = [];
  const older: SidebarHost[] = [];
  const plainHosts: string[] = [];
  for (const { host, section } of placed) {
    const s = section ? sections.get(section) : undefined;
    if (s?.contract === FLEET_CONTRACT && s.fleet) copies.push({ key: section!, contract: FLEET_CONTRACT, hostId: host.serverId, label: host.label, online: host.status === "online", ...s.fleet });
    else { plainHosts.push(host.serverId); if (s) older.push(host); }
  }
  // The mounted copy leads (its display, sort and Overseer); not placed on a host yet, it still draws, on no host.
  let lead = copies.find(c => c.sources === own) ?? null;
  if (!lead) { const mine = [...sections].find(([, s]) => s.fleet?.sources === own);
    if (mine?.[1].fleet) { lead = { key: mine[0], contract: FLEET_CONTRACT, hostId: "", label: "", online: true, ...mine[1].fleet }; copies.unshift(lead); } }
  // Plain hosts' workspaces: their refs, titled by Paseo's own descriptor (one probe per row, nothing drawn).
  const plainRefs = useMemo(() => all.filter(r => plainHosts.includes(r.hostId)), [all, plainHosts.join("|")]);
  const [titles, setTitles] = useState<ReadonlyMap<string, { title: string; pinnedAt?: string | null }>>(new Map());
  const note = useCallback((id: string, info: { title: string; pinnedAt?: string | null } | null) => setTitles(m => {
    const was = m.get(id);
    if (info && was?.title === info.title && was?.pinnedAt === info.pinnedAt) return m;
    if (!info && !was) return m;
    const next = new Map(m); if (info) next.set(id, info); else next.delete(id); return next;
  }), []);
  const live = useMemo<PlainWorkspace[]>(() => plainRefs.map(r => { const t = titles.get(r.id);
    return { hostId: r.hostId, workspace: { id: r.id, name: t?.title ?? r.id, project: null, activityAt: null, ...(t && "pinnedAt" in t ? { pinnedAt: t.pinnedAt ?? null } : {}) } };
  }), [plainRefs, titles]);
  // What each host shows now; online, that is remembered; offline with nothing left, its last-seen rows stand in.
  const shown = (hostId: string): PaseoWorkspaceLite[] => [
    ...(copies.find(x => x.hostId === hostId)?.sources.paseo.all() ?? []),
    ...live.filter(x => x.hostId === hostId).map(x => x.workspace),
  ];
  for (const h of hosts) if (h.status === "online") { const rows = shown(h.serverId); lastRows.set(h.serverId, rows); keepSeen(h, rows, Date.now()); }
  const stale = hosts.filter(h => h.status !== "online" && shown(h.serverId).length === 0 && (lastRows.get(h.serverId)?.length ?? 0) > 0);
  const staleKey = stale.map(h => h.serverId).join("|");
  const plain = useMemo<PlainWorkspace[]>(() => [...live, ...stale.flatMap(h => lastRows.get(h.serverId)!.map(workspace => ({ hostId: h.serverId, workspace })))], [live, staleKey]);
  const copyKey = copies.map(c => `${c.key}@${c.hostId}`).join("|");
  const hostKey = hosts.map(h => `${h.serverId}:${h.status}:${h.label}`).join("|");
  // one-assistant-on-one-host (invariant 478): the app chooses the Assistant's host and tells every copy; the merged
  // sources take the Assistant and its jobs from that host's copy.
  const assistantCopies = useMemo<AssistantCopy[]>(() => copies.filter(c => c.hostId).map(c => ({ hostId: c.hostId, label: c.label, online: c.online, key: c.key, rpc: c.rpc,
    subscribe: (l: () => void) => { const a = c.sources.live.subscribe(l), b = c.sources.inbox.subscribe(l); return () => { a(); b(); }; } })), [copyKey, hostKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useAssistantFleet(hosts, assistantCopies);
  // your-settings-are-the-same-on-every-host (invariant 481): the merged Home keeps every host's settings the same too.
  const syncCopies = useMemo<SettingsSyncCopy[]>(() => copies.filter(c => c.hostId).map(c => ({ hostId: c.hostId, label: c.label, online: c.online, rpc: c.rpc, ...(c.client ? { client: c.client } : {}) })), [copyKey, hostKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useSettingsSync(syncCopies);
  const assistantLabel = useAssistantHostLabel();
  const chosenHost = assistantLabel ? assistantChoice()?.hostId ?? null : null;
  const chosen = chosenHost ? copies.find(c => c.hostId === chosenHost) ?? null : null;
  const fleet = useMemo(() => lead ? createFleetSources(lead, copies, hosts, plain, chosen, !!chosenHost && !chosen, id => byId.current.get(id)) : null, [lead, copyKey, hostKey, plain, chosenHost, chosen?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => (fleet ? setFleetRouter(fleet) : undefined), [fleet]);
  useEffect(fleetMoved);
  const rowsOn = (hostId: string) => (copies.find(x => x.hostId === hostId)?.sources.paseo.all().length ?? 0) + plain.filter(r => r.hostId === hostId).length;
  const lines = [
    // A host down says so only when it shows rows: a host with nothing adds nothing, not even a line.
    ...hosts.filter(h => h.status !== "online" && rowsOn(h.serverId) > 0).map(h => hostOfflineLine(h.label, lastOnline.get(h.serverId) ?? Date.now())),
    ...older.filter(h => rowsOn(h.serverId) > 0).map(h => `${h.label} runs an older Follow-up; update it to see its asks here.`),
  ];
  const linesKey = lines.join("\n");
  const f = useMemo<FleetView>(() => fleet ? { sources: fleet, openView: fleet.openView, dockSide: fleet.dockSide, fleet, lines } : { sources: own, openView: ownView, dockSide: ownDock, fleet: null, lines },
    [fleet, own, ownView, ownDock, linesKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return <>
    {plainRefs.map(r => <PlainProbe key={r.key} r={r} note={note} />)}
    {children(f)}
  </>;
}

/** Reads one plain row's title (and pin) from Paseo's descriptor; draws nothing. */
function PlainProbe({ r, note }: { r: Ref; note(id: string, info: { title: string; pinnedAt?: string | null } | null): void }) {
  const w = (sdk as unknown as RefSdk).useWorkspace(r);
  const title = w ? w.title || w.name || null : null;
  const pinnedAt = w && "pinnedAt" in w ? w.pinnedAt ?? null : undefined;
  useEffect(() => { note(r.id, title ? { title, ...(pinnedAt !== undefined ? { pinnedAt } : {}) } : null); }, [r.id, title, pinnedAt]);
  return null;
}
