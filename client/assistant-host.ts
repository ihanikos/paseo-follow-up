import { cacheAge } from "../shared/cache-age";
import { textNow } from "./i18n";
import { useEffect, useSyncExternalStore } from "react";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { chooseAssistantHost, COURIER_MIN_MS, FLEET_HOSTS_MAX, needsTelling, replacedLine, RETIRED_LINE_MS, retiredLine, type AssistantChoice, type FleetFacts, type HostCandidate } from "../shared/assistant-host";
import { dispatchRpc, fleetDeliverRpc, fleetFactsRpc, fleetOutboxAckRpc, fleetRowsOutRpc, fleetRowsRpc, setFleetRpc } from "../shared/contracts";

/**
 * one-assistant-on-one-host (invariant 478), the app's side. Only the app sees every host, so it chooses the
 * Assistant's host (`chooseAssistantHost`), tells every copy (`follow.set-fleet`), and while it is open carries the
 * other hosts' rows to that host at most once a minute (`follow.fleet-rows`), delivering the Assistant's sends queued
 * for another host through that host's own copy (`follow.fleet-deliver`, its own message queue). The choice is kept on
 * `globalThis`, which every host's copy shares, so a surface of any copy (Settings, the Assistant row, a routed RPC)
 * reads the same one.
 */
export type AssistantCopy = { hostId: string; label: string; online: boolean; key: string; rpc: PluginClientContext["rpc"];
  /** Calls back when this copy's rows change (its list and Needs-you stores): the courier runs on change, not on a timer. */
  subscribe?(listener: () => void): () => void };
type Call = <I, O>(contract: unknown, input: I) => Promise<O>;
const call = (c: AssistantCopy) => c.rpc as unknown as Call;

type Shared = {
  choice: AssistantChoice | null;
  copies: readonly AssistantCopy[];
  /** The copies on the page now: a host that went offline has none, while `copies` keeps the last fleet of two or more. Absent until this version's surfaces wrote it. */
  live?: readonly AssistantCopy[];
  facts: Map<string, { facts: FleetFacts | null; at: number }>;
  notice: string | null;
  version: number;
  listeners: Set<() => void>;
  reading: Promise<void> | null;
  courierAt: number;
  owners: number;
};
const shared = (): Shared => ((globalThis as { __followUpAssistant?: Shared }).__followUpAssistant ??= {
  choice: null, copies: [], facts: new Map(), notice: null, version: 0, listeners: new Set(), reading: null, courierAt: 0, owners: 0,
});
const bump = (s: Shared) => { s.version++; for (const l of [...s.listeners]) l(); };

/** Facts are read again at most this often (and whenever the set of copies changes). */
const FACTS_MS = 10 * 60_000;

/** The Assistant's host, or null with one host (or before the copies answered). */
export function assistantChoice(): Shared["choice"] { return shared().choice; }
/** The client of the Assistant's host's copy on this page, or null until chosen (one host: always null). */
export function assistantRpc(): PluginClientContext["rpc"] | null {
  const s = shared();
  const host = s.choice?.hostId;
  return host ? s.copies.find(c => c.hostId === host)?.rpc ?? null : null;
}
/** The Assistant's host's copy on this page now, or undefined: that host is off, or has no Follow-up here any more. */
export const assistantCopy = (): AssistantCopy | undefined => { const s = shared(); return (s.live ?? s.copies).find(c => c.hostId === s.choice?.hostId); };
/** What this page knows of the fleet, drawn again as it changes. */
const useShared = (): Shared => { const s = shared(), at = () => s.version; useSyncExternalStore(sub, at, at); return s; };
/** The label of the Assistant's host while two hosts or more share Follow-up, else null (one host: no label). */
export const useAssistantHostLabel = (): string | null => useShared().choice?.label ?? null;
/** The Assistant's host's id while two hosts or more share Follow-up, else null. */
export const useAssistantHostId = (): string | null => useShared().choice?.hostId ?? null;
/** Where a line (Telegram, Slack) can be connected; `rpc` is null while that host is offline. */
export type LineHost = { hostId: string; label: string; rpc: PluginClientContext["rpc"] | null };
/**
 * a-line-is-set-up-on-the-assistants-host: the Assistant's host first, then the other online ones (a line connected
 * there before keeps working and shows). Null with one host: the cards are as they were.
 */
export function useLineHosts(): readonly LineHost[] | null {
  const s = useShared();
  if (!s.choice) return null;
  const { hostId, label } = s.choice, up = (s.live ?? s.copies).filter(c => c.online);
  return [{ hostId, label, rpc: up.find(c => c.hostId === hostId)?.rpc ?? null }, ...up.filter(c => c.hostId !== hostId)];
}
const onPage = (copies: readonly AssistantCopy[]) => copies.filter(c => c.online).map(c => c.hostId).sort().join("|");
function noteLive(copies: readonly AssistantCopy[]): void {
  const s = shared(), was = s.live;
  s.live = copies;
  if (s.choice && (!was || onPage(was) !== onPage(copies))) bump(s);
}
/** The one notice after the Assistant moved because its host left (edge 21), else null. */
export const useAssistantNotice = (): string | null => useShared().notice;
function sub(listener: () => void) { const s = shared(); s.listeners.add(listener); return () => { s.listeners.delete(listener); }; }

/** The one line: the Assistant moved because its host left (edge 21), or a host's own stepped aside (fresh). */
function noticeOf(choice: AssistantChoice | null, candidates: readonly HostCandidate[], now: number): string | null {
  if (!choice) return null;
  const t = textNow();
  if (choice.replaced) return replacedLine(choice.replaced.label, choice.label, t);
  const stepped = candidates.find(c => c.facts?.retired && cacheAge(now, c.facts.retired.at) < RETIRED_LINE_MS);
  return stepped ? retiredLine(stepped.label, stepped.facts!.retired!.forLabel, t) : null;
}

/** Tests only: forget the page's choice. */
export function resetAssistantHost(): void { const s = shared(); s.choice = null; s.copies = []; s.live = undefined; s.facts.clear(); s.notice = null; s.reading = null; s.courierAt = 0; bump(s); }

/**
 * Reads every copy's facts (cached `FACTS_MS`), chooses, publishes, and tells the copies that need it. Returns the
 * choice. `all` are every host Paseo lists (online or not), `copies` the Follow-up copies placed on them.
 */
export async function settleAssistantHost(all: readonly { serverId: string; label: string; status: string }[], copies: readonly AssistantCopy[], now = Date.now()): Promise<Shared["choice"]> {
  const s = shared();
  s.copies = copies; noteLive(copies);
  const stale = copies.filter(c => c.online && (cacheAge(now, s.facts.get(c.hostId)?.at ?? 0) > FACTS_MS || !s.facts.has(c.hostId)));
  await Promise.all(stale.map(async c => {
    const facts = await call(c)<object, FleetFacts>(fleetFactsRpc, {}).catch(() => null);
    s.facts.set(c.hostId, { facts, at: facts ? now : 0 });
  }));
  const byHost = new Map(copies.map(c => [c.hostId, c]));
  const candidates: HostCandidate[] = all.map(h => ({ hostId: h.serverId, label: h.label.trim() || h.serverId, online: h.status === "online", hasCopy: byHost.has(h.serverId), facts: s.facts.get(h.serverId)?.facts ?? null }));
  const next = chooseAssistantHost(candidates);
  if (JSON.stringify(s.choice) !== JSON.stringify(next)) {
    s.choice = next;
    bump(s);
  }
  if (!next) { if (s.notice) { s.notice = null; bump(s); } return null; }
  const hosts = candidates.filter(c => c.hasCopy).map(c => ({ id: c.hostId, label: c.label })).slice(0, FLEET_HOSTS_MAX);
  await Promise.all(copies.filter(c => c.online && needsTelling(s.facts.get(c.hostId)?.facts ?? null, { hostId: next.hostId, hosts }, now)).map(async c => {
    const record = { assistantHost: next.hostId, assistantLabel: next.label, here: c.hostId, hosts, at: now };
    const out = await call(c)<typeof record, { runsHere: boolean; retired: boolean }>(setFleetRpc, record).catch(() => null);
    if (out) { const f = s.facts.get(c.hostId)?.facts; if (f) s.facts.set(c.hostId, { facts: { ...f, fleet: record, ...(out.runsHere ? {} : { assistant: null }), ...(out.retired ? { retired: { at: now, for: next.hostId, forLabel: next.label } } : {}) }, at: now }); }
  }));
  const notice = noticeOf(next, candidates.map(c => ({ ...c, facts: s.facts.get(c.hostId)?.facts ?? null })), now);
  if (notice !== s.notice) { s.notice = notice; bump(s); }
  return next;
}

/**
 * The courier, at most once a minute: each other online copy's own rows to the Assistant's host, and the sends it
 * queued for them back out through their own copies.
 */
export async function runCourier(now = Date.now()): Promise<void> {
  const s = shared();
  const choice = s.choice;
  const lead = choice ? s.copies.find(c => c.hostId === choice.hostId) : null;
  if (!choice || !lead || !lead.online || cacheAge(now, s.courierAt) < COURIER_MIN_MS) return;
  s.courierAt = now;
  const others = s.copies.filter(c => c !== lead && c.online).slice(0, FLEET_HOSTS_MAX - 1);
  const outs = await Promise.all(others.map(async c => ({ c, out: await call(c)<object, { rows: unknown[]; outbox?: Queued[] }>(fleetRowsOutRpc, {}).catch(() => null) })));
  const hosts = outs.flatMap(({ c, out }) => out ? [{ hostId: c.hostId, label: c.label, at: now, rows: out.rows }] : []);
  const out = await call(lead)<object, { outbox: Queued[] }>(fleetRowsRpc, { hosts }).catch(() => null);
  // The Assistant's queued sends and dispatches, then each other host's own queued dispatches (invariant 505).
  await deliver(lead, out?.outbox ?? [], s.copies);
  for (const { c, out: o } of outs) if (o?.outbox?.length) await deliver(c, o.outbox, s.copies);
}

type Queued = { id: string; hostId: string; agentId: string; text: string; by?: "developer"; dispatch?: Record<string, unknown> };
/**
 * Delivers `from`'s queued items through each target host's own copy and acks them back to `from`. A send goes on that
 * host's message queue (`follow.fleet-deliver`); a dispatch starts there through its own `follow.dispatch`
 * (dispatch-starts-on-the-chosen-host, invariant 505) under the item's own id, so a lost ack or a second device can't
 * start it twice, and is acked at once. An older host takes no id.
 * An offline or gone target keeps its items queued (they expire after a day).
 */
async function deliver(from: AssistantCopy, items: readonly Queued[], copies: readonly AssistantCopy[]): Promise<void> {
  if (!items.length) return;
  const delivered: string[] = [], failed: { id: string; error: string }[] = [];
  const reason = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 500);
  for (const item of items) {
    const owner = copies.find(c => c.hostId === item.hostId && c.online && c !== from);
    if (!owner) continue;
    if (item.dispatch) {
      // Not known whether that host takes the item's id: an older one doesn't, and only its own facts say so. It waits for them.
      const facts = shared().facts.get(item.hostId)?.facts;
      if (!facts) continue;
      // Said before it goes: when no answer comes back, the wait for one never counts as "it didn't start".
      if (!await call(from)(fleetOutboxAckRpc, { delivered: [], trying: [item.id] }).then(() => true, () => false)) continue;
      const ok = await call(owner)(dispatchRpc, facts.startsOnce ? { ...item.dispatch, handed: item.id } : item.dispatch).then(() => true, (e: unknown) => { failed.push({ id: item.id, error: reason(e) }); return false; });
      if (ok) await call(from)(fleetOutboxAckRpc, { delivered: [item.id] }).catch(() => undefined);
      continue;
    }
    await call(owner)(fleetDeliverRpc, { id: item.id, agentId: item.agentId, text: item.text, ...(item.by ? { by: item.by } : {}) })
      .then(() => delivered.push(item.id), (e: unknown) => failed.push({ id: item.id, error: reason(e) }));
  }
  if (delivered.length || failed.length) await call(from)(fleetOutboxAckRpc, { delivered, failed }).catch(() => undefined);
}

/** The slow beat: facts again (cached `FACTS_MS`) and the Assistant's queued sends, with nothing else changing. */
const BEAT_MS = 10 * 60_000;
const hidden = () => { try { return (globalThis as { document?: { hidden?: boolean } }).document?.hidden === true; } catch { return false; } };

/**
 * Keeps the choice current while a surface that knows the fleet is on screen (the merged list, Settings' host line):
 * on mount, whenever the copies or the hosts' states change, and on a slow beat (`BEAT_MS`). The courier runs when a
 * copy's rows change, at most once a minute, and never while the app is hidden, so an idle app makes no courier calls
 * (idle-client-makes-at-most-one-rpc-a-minute; invariant 2: no polling while hidden).
 */
export function useAssistantFleet(all: readonly { serverId: string; label: string; status: string }[], copies: readonly AssistantCopy[]): void {
  const key = copies.map(c => `${c.key}@${c.hostId}:${c.online}`).join("|") + "#" + all.map(h => `${h.serverId}:${h.status}:${h.label}`).join("|");
  useEffect(() => {
    const s = shared();
    noteLive(copies);
    if (copies.length < 2) return;
    s.owners++;
    let stopped = false, wake: ReturnType<typeof setTimeout> | null = null;
    const courier = () => {
      if (stopped || hidden() || wake) return;
      const wait = Math.max(0, COURIER_MIN_MS - (Date.now() - s.courierAt));
      wake = setTimeout(() => { wake = null; if (!stopped && !hidden()) void runCourier().catch(() => undefined); }, wait);
    };
    const settle = async () => { if (stopped || hidden()) return; const c = await settleAssistantHost(all, copies).catch(() => null); if (c && !stopped) courier(); };
    void settle();
    const beat = setInterval(() => void settle(), BEAT_MS);
    const offs = copies.map(c => c.subscribe?.(() => courier()) ?? (() => undefined));
    return () => { stopped = true; clearInterval(beat); if (wake) clearTimeout(wake); offs.forEach(off => off()); s.owners--; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}
