import { cacheAge } from "./cache-age";
import { english, type Tr } from "./i18n";
import { z } from "zod";
import { lazySchema } from "./lazy-schema";
import type { WorkstreamRow } from "./overseer";
import { dispatchInputSchema } from "./dispatch";

/**
 * one-assistant-on-one-host (AGENTS.md invariant 478). With two hosts or more running Follow-up, there is one Assistant,
 * on one host, and that host alone runs the jobs that exist once for the developer: the Assistant itself, the daily
 * message and the morning round (the Linear queue, the brief's sources, Compass), the ranker, the Pull requests page's
 * warm reads and PR statistics. Workers never talk to each other (only the app sees every host), so the app chooses the
 * host (`chooseAssistantHost`), tells every copy (`follow.set-fleet`), routes the one-host RPCs to that copy
 * (`ONE_HOST_RPCS`), and carries the other hosts' rows to it (`follow.fleet-rows`). A worker never told keeps today's
 * behaviour, so one host and older apps change nothing.
 */

/** The fleet contract a worker answers with; a copy without it (older Follow-up) is never asked to step aside. */
export const ASSISTANT_FLEET_CONTRACT = 1;

/** Hosts one fleet names: Paseo's host list is a handful (a laptop, a VM, a desktop); the app sends at most this many. */
export const FLEET_HOSTS_MAX = 32;
/** Sends the Assistant keeps queued for other hosts; one more is refused with a reason, never dropped (edge 34 expires them after a day). */
export const OUTBOX_MAX = 200;

/** What the app reads from each copy before choosing (`follow.fleet-facts`). */
export const fleetRecordSchema = lazySchema(() => z.object({
  assistantHost: z.string().min(1).max(200),
  assistantLabel: z.string().max(200),
  /** The host this copy is on, as the app placed it (Paseo's server id). */
  here: z.string().min(1).max(200),
  hosts: z.array(z.object({ id: z.string().min(1).max(200), label: z.string().max(200) })).max(FLEET_HOSTS_MAX),
  /** When the app made this choice (ms). The newest choice any copy holds is the fleet's. */
  at: z.number(),
}));
export type FleetRecord = z.infer<typeof fleetRecordSchema>;

export const fleetFactsSchema = lazySchema(() => z.object({
  contract: z.number().int(),
  /** This host's Assistant, if it has one that is not stepped aside. */
  assistant: z.object({ agentId: z.string(), workspaceId: z.string().nullable(), startedAt: z.string().nullable() }).nullable(),
  /** Whether any brief source is set up here (Linear, Slack, a calendar): sources are signed in per machine. */
  sourcesSetUp: z.boolean(),
  /** Workspaces Follow-up tracks here. */
  tracked: z.number().int(),
  /** The last choice the app told this copy, or null when never told. */
  fleet: fleetRecordSchema.nullable(),
  /** When this host's own Assistant stepped aside for another host's, and for which (the one-time line). */
  retired: z.object({ at: z.number(), for: z.string(), forLabel: z.string() }).nullable(),
  /** Its Dispatch takes a queued start's own id, and starts it once. */
  startsOnce: z.boolean().optional(),
}));
export type FleetFacts = z.infer<typeof fleetFactsSchema>;

export type HostCandidate = {
  hostId: string;
  label: string;
  /** Paseo's status for the host. */
  online: boolean;
  /** Its copy's facts; null when its copy didn't answer (offline, still loading) or it has no Follow-up copy. */
  facts: FleetFacts | null;
  /** Whether a Follow-up copy is registered for this host on the page (answered or not). */
  hasCopy: boolean;
};

export type AssistantChoice = {
  hostId: string;
  label: string;
  /** Why this host, in words (the `assistant_host` tool says it). */
  why: "kept" | "sources" | "conversation" | "workspaces" | "only";
  /** Hosts whose own Assistant steps aside for this one. */
  retire: string[];
  /** The host that held it before and left the fleet (edge 21), for the one notice. */
  replaced: { hostId: string; label: string } | null;
};

const byId = (a: HostCandidate, b: HostCandidate) => a.hostId.localeCompare(b.hostId);
const startOf = (c: HostCandidate) => Date.parse(c.facts?.assistant?.startedAt ?? "") || Infinity;

/**
 * The Assistant's host, or null with fewer than two hosts that have Follow-up (one host: nothing changes).
 *
 * 1. Kept: the newest choice any copy holds stands while its host still has Follow-up, online or not. Nothing takes
 *    over on its own: the others can't tell a sleeping laptop from a gone one, and two Assistants are worse than a late
 *    brief. Only a host that is online and has no Follow-up copy, or one Paseo no longer lists, gives it up (edge 21).
 * 2. Two Assistants meet: the one whose sources are set up, else the one started first (the longer conversation).
 * 3. A fresh fleet: the host with most tracked workspaces; ties go to sources set up, then online, then the id.
 */
export function chooseAssistantHost(candidates: readonly HostCandidate[]): AssistantChoice | null {
  const withCopy = candidates.filter(c => c.hasCopy);
  if (withCopy.length < 2) return null;
  const answered = withCopy.filter(c => c.facts && c.facts.contract >= ASSISTANT_FLEET_CONTRACT);
  const newest = answered.map(c => c.facts!.fleet).filter((f): f is FleetRecord => !!f).sort((a, b) => b.at - a.at)[0] ?? null;
  const retireOthers = (hostId: string) => answered.filter(c => c.hostId !== hostId && c.facts!.assistant).map(c => c.hostId).sort();
  let replaced: AssistantChoice["replaced"] = null;
  if (newest) {
    const held = candidates.find(c => c.hostId === newest.assistantHost);
    const gone = !held || (held.online && !held.hasCopy);
    if (!gone) return { hostId: held.hostId, label: held.label, why: "kept", retire: retireOthers(held.hostId), replaced: null };
    replaced = { hostId: newest.assistantHost, label: held?.label || newest.assistantLabel };
  }
  // Choosing anew needs every copy's facts: a copy still loading may hold the Assistant (or a newer choice).
  if (answered.length < withCopy.filter(c => c.online).length || !answered.length) return null;
  const having = answered.filter(c => c.facts!.assistant);
  let pick: HostCandidate, why: AssistantChoice["why"];
  if (having.length) {
    const sourced = having.filter(c => c.facts!.sourcesSetUp);
    const pool = sourced.length ? sourced : having;
    pick = [...pool].sort((a, b) => startOf(a) - startOf(b) || byId(a, b))[0];
    why = having.length === 1 ? "only" : sourced.length === 1 ? "sources" : "conversation";
  } else {
    pick = [...answered].sort((a, b) => b.facts!.tracked - a.facts!.tracked || Number(b.facts!.sourcesSetUp) - Number(a.facts!.sourcesSetUp) || Number(b.online) - Number(a.online) || byId(a, b))[0];
    why = "workspaces";
  }
  return { hostId: pick.hostId, label: pick.label, why, retire: retireOthers(pick.hostId), replaced };
}

/** Whether a copy must be told the choice: never told, told another host, or its record is older than a day. */
export function needsTelling(facts: FleetFacts | null, choice: { hostId: string; hosts: readonly { id: string; label: string }[] }, now: number): boolean {
  const f = facts?.fleet;
  if (!facts || facts.contract < ASSISTANT_FLEET_CONTRACT) return false;
  if (!f) return true;
  return f.assistantHost !== choice.hostId || cacheAge(now, f.at) > 24 * 3600_000 || f.hosts.map(h => `${h.id}:${h.label}`).join("|") !== choice.hosts.map(h => `${h.id}:${h.label}`).join("|");
}

/** Whether this worker runs the one-host jobs: never told (one host, an older app), or told it is the Assistant's. */
export const runsOneHostJobs = (record: FleetRecord | null): boolean => !record || record.assistantHost === record.here;

/**
 * The RPCs the app sends to the Assistant's host whatever route is on screen: the Assistant and its jobs (the map's
 * "One host" rows). `useRoutedRpc` (client/fleet.ts) routes every contract named here; `tests/one-assistant-on-one-host.test.ts`
 * fails when a client file calls one of them through Paseo's plain `useRpc`.
 */
export const ONE_HOST_RPCS: ReadonlySet<string> = new Set([
  // The Assistant and today's message.
  "follow.overseer-status", "follow.overseer-start", "follow.overseer-ask", "follow.overseer-restart",
  "follow.daily-message", "follow.daily-message-seen", "follow.regenerate-day",
  // The morning round: the Linear queue, the brief's settings and sources, Compass, setup by conversation.
  "follow.linear-queue", "follow.sweep-queue", "follow.brief-settings", "follow.set-brief-settings", "follow.brief-plan", "follow.set-brief-plan",
  "follow.compass", "follow.set-compass", "follow.read-compass", "follow.compass-find", "follow.compass-note",
  "follow.brief-sources", "follow.set-brief-sources", "follow.endpoint-key", "follow.sources-scan", "follow.source-test",
  "follow.source-setup-state", "follow.source-setup-start", "follow.connect-tools", "follow.connect-tool",
  // The ranker.
  "follow.rank-now", "follow.rank-status",
  // PR statistics.
  "follow.pr-stats", "follow.pr-stats-settings", "follow.set-pr-stats",
  // The lines to the Assistant (a-line-is-set-up-on-the-assistants-host).
  "follow.telegram-status", "follow.telegram-act", "follow.telegram-token", "follow.slack-status", "follow.slack-act", "follow.slack-token",
]);

/** A contract's name (`defineRpc`'s `name`), or null. */
export const contractName = (contract: unknown): string | null => {
  const name = (contract as { name?: unknown } | null)?.name;
  return typeof name === "string" ? name : null;
};

// ---------- the courier: other hosts' rows, carried by the app to the Assistant's host ----------

export const COURIER_MIN_MS = 60_000;
/** A send queued for another host goes out only while it is this fresh; older, the Assistant asks again (edge 34). */
export const OUTBOX_MAX_AGE_MS = 24 * 3600_000;

export type HostRows = { hostId: string; label: string; at: number; rows: WorkstreamRow[] };
export type HostedWorkstream = WorkstreamRow & { host?: string; asOf?: string };

/** This host's rows, then each other host's, each named with its host and when it was last handed over. */
export function withHostRows(own: readonly WorkstreamRow[], others: readonly HostRows[], ownLabel: string | null): HostedWorkstream[] {
  if (!others.length) return [...own];
  const seen = new Set(own.map(r => r.workspaceId));
  const mine = own.map(r => (ownLabel ? { ...r, host: ownLabel } : r));
  const theirs = others.flatMap(h => h.rows.filter(r => !seen.has(r.workspaceId)).map(r => ({ ...r, host: h.label, asOf: new Date(h.at).toISOString() })));
  // Resting rows last, as `workstreams` orders one host's.
  return [...mine, ...theirs].sort((a, b) => Number(a.dormant) - Number(b.dormant));
}

export const outboxItemSchema = lazySchema(() => z.object({
  id: z.string(), hostId: z.string(), hostLabel: z.string(), agentId: z.string(), text: z.string(), at: z.number(),
  by: z.enum(["developer"]).optional(),
  /**
   * dispatch-starts-on-the-chosen-host (invariant 505): a dispatch for another host (`dispatch` / `start_workspace`
   * with `host`), started there through that host's own `follow.dispatch` when the app delivers it. `agentId` is "" and
   * `text` names the work. Pasted images never queue (they stay on the host they were pasted on).
   */
  dispatch: dispatchInputSchema.omit({ images: true }).optional(),
  /** The app began to hand it over, so its long wait no longer says that nothing started. */
  tried: z.boolean().optional(),
  /** What a start_workspace dispatch is about (server/held-plans.ts StartOf): its end gives back or settles what it used up. An older version's item has none. */
  start: z.object({ id: z.string(), keys: z.array(z.string()), url: z.string().nullable().optional(), projectId: z.string().nullable(), title: z.string() }).optional(),
}));
export type OutboxItem = z.infer<typeof outboxItemSchema>;
/** How a queued item ended: handed over, or not, with the other host's error (null: it waited too long). */
export type OutboxEnd = { ok: true } | { ok: false; error: string | null };
/** Due items go out; expired ones are dropped and reported back to the Assistant. */
export function splitOutbox(items: readonly OutboxItem[], now: number): { due: OutboxItem[]; expired: OutboxItem[] } {
  const due: OutboxItem[] = [], expired: OutboxItem[] = [];
  for (const i of items) (now - i.at > OUTBOX_MAX_AGE_MS ? expired : due).push(i);
  return { due, expired };
}

/** The line beside the panel's "Assistant" title: its host first (two hosts or more), then what it runs on. */
export const assistantMeta = (label: string | null, model: string | null, t: Tr = english) => [label ? t("home.assistant.onHost", { host: label }) : null, model || null].filter(Boolean).join(" · ");
/** The once line after two Assistants met (shown for `RETIRED_LINE_MS`). */
export const RETIRED_LINE_MS = 3 * 24 * 3600_000;
export const retiredLine = (stopped: string, kept: string, t: Tr = english) => t("settings.assistantHost.stepped", { stopped, kept });
export const replacedLine = (gone: string, now: string, t: Tr = english) => t("settings.assistantHost.replaced", { gone, now });
export const assistantHereLine = (label: string, t: Tr = english) => t("settings.assistantHost.runsOn", { host: label });
