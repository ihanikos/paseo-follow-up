import { isRunningStatus, isSlashCommand, LIVE_TURN_ROWS, sendBehavior, sendWith, TurnBusy, type SendBehavior } from "../shared/send-behavior";
import { agentNoteId, forwardUnderSender, messageSender } from "../shared/message-sender";
import { sentAgainFor } from "../shared/full-conversation";
import type { OutsideRuns } from "./outside-runs";
import { MAIN_UNAVAILABLE } from "../shared/coordination";
import type { OutsideRun } from "../shared/outside-run";
import { daemonAccess, daemonFailure, daemonPasswords, daemonUrl, socketBesideClient } from "./daemon-url.mjs";
import { imageSupport, imagesLeftOff } from "./image-support";
import { taskAgentStates, waitedAgent } from "../shared/task-status";
import { moverAgentIds } from "../shared/task-movers";
import type { AgentRow } from "./how-to";
import type { EndedJobs } from "./task-movers";
import { settleWithin, type Deadline } from "./teardown";
import { isRecovery, RECOVERY_LABEL, RECOVERY_BATCH_LABEL, RECOVERY_TITLE, MCP_SERVER, MCP_SERVERS } from "../shared/legacy";
import { isOverseerAgent } from "../shared/overseer";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { repoOfRemote, prKeyOf } from "../shared/forge";
import { gitlabHosts } from "./gitlab-hosts";
import { homedir } from "node:os";
import { join } from "node:path";
import { readSharedJson } from "./shared-file";
import { createRequire } from "node:module";
import type { Workspace, Batch } from "../shared/model";
import type { Gateway, Runtime } from "./engine";
import { inProgressHolds, MAIN_WAIT, QUIET_WAIT, repairWait } from "../shared/send-decision";
import type { State } from "../shared/model";
import { projectFollowed, noProjectSetting, followsEvery, optedOut, projectSetting, type Project } from "../shared/settings";
import { recoveryHandoff } from "./recovery-handoff";
import { applyRecoveryRole, givenRecoveryConfig, keepsAgentFiles, notCopiedLine, savedRecoveryConfig, withLaunch, type RecoveryRole } from "./recovery-config";
import { withoutFacts, type HelperLaunch } from "../shared/launch-mode";
import { submittedPrs, type Submission } from "./submissions";
import { receiptTitles } from "./local-titles";
import { publishedArtifacts } from "./spec";
import type { Artifact } from "../shared/spec";
import { extractHistory, inMainCooldown, type History, type DiscoveredWorkspace } from "./discovery";
import type { PluginBeforeRequests } from "@getpaseo/plugin/server";
import { workspaceRootOrigin, type WorkspaceAgent } from "./workspace-agent";
import { SessionGuard } from "./session-guard";
import { DeliveryDeferred, ConversationGone } from "./delivery";
import { timelineRefs } from "../shared/linked-extract";
import type { LinkRef } from "../shared/linked";
export { ConversationGone } from "./delivery";
import { compactionDelivered, turnIdOf } from "../shared/status";
import { activeWindowMs, backgroundCount, isLive, isLoaded, waitingCount, recentlyUsed, workspaceActive, conversationGone, DEFAULT_ACTIVE_WINDOW_DAYS, DAY_MS } from "./agent-load";
import { HistoryCache } from "./history-cache";
import { markerInFile, messageInFile, transcriptFile } from "./transcript";
import { fetchRecord } from "./agent-records";
import { DaemonDirectory, allAgents, followedRow, type DirectoryRows } from "./directory";
import { traceDaemon } from "./request-trace";
import type { TurnTimeline } from "./turn-timeline";
import { PASEO_UNREACHABLE, PROBE_MS, deliveryReceipt } from "../shared/queue";
import type { Delivered } from "./message-queue";
import { paseoShowsLive } from "../shared/reopen";
import type { RepairAgent } from "../shared/owner-repairs";
import { cacheAge } from "../shared/cache-age";
type RecoveryAgentOptions = Partial<PluginBeforeRequests["agent.create"]["config"]> & { workspaceId: string; labels: Record<string, string>; idempotencyKey: string; env: Record<string, string>; /** Paseo 0.16 (features.backgroundAgents): no tab, no notification, no sidebar row. */ background?: boolean };

/**
 * Plan #8: on a host that advertises features.backgroundAgents (Paseo 0.16) the recovery agent is created
 * `background: true`, so it opens no tab, pings no phone and shows no sidebar row; Follow-up's panel is where its batch
 * shows. Elsewhere the options are returned untouched (the same object): the 0.15 path is byte-for-byte today's, and
 * the 0.16 SDK throws if `background` reaches a host without the feature. Invariant
 * recovery-is-quiet-keeps-its-tools-and-unloads.
 */
export function withBackground<T extends object>(options: T, hostHasBackgroundAgents: boolean): T & { background?: true } {
  return hostHasBackgroundAgents ? { ...options, background: true as const } : options;
}

/**
 * "Unloads" means host-collectable: Paseo's idle-runtime cleanup (agents.idleRuntimeCleanup, on by default) closes an
 * idle agent after 60 minutes, background ones included, and no plugin API closes one by id. So a settled recovery
 * batch must leave its agent with nothing that vetoes collection: no running turn, no pending permission, no live
 * background work. A violation is a bug in the batch's ending (tests/recovery-background.test.ts).
 */
export function recoveryCollectable(agent: Pick<Agent, "status" | "pendingPermissions" | "activeTurn" | "backgroundWork" | "waitingOn">): boolean {
  const work = Number(agent.backgroundWork?.count ?? 0);
  return agent.status === "idle" && !agent.activeTurn && agent.pendingPermissions.length === 0 && !(work > 0) && waitingCount(agent) === 0;
}

export const paseoHome = process.env.PASEO_HOME ?? join(homedir(), ".paseo");
export type Agent = { id: string; provider: string; cwd: string; model?: string | null; currentModeId?: string | null; runtimeInfo?: { modeId?: string | null } | null; thinkingOptionId?: string | null; features?: { id: string; value: unknown }[]; persistence?: { sessionId: string; nativeHandle?: string; /** The launch settings Paseo hands out; read for recovery only (server/recovery-config.ts), never kept. */ metadata?: Record<string, unknown> } | null; /** Provider options, `config.json`'s defaults included. */ options?: Record<string, unknown>; title?: string | null; createdAt: string; workspaceId?: string; status: string; archivedAt?: string | null; labels: Record<string, string>; lastUserMessageAt: string | null; pendingPermissions: unknown[]; activeTurn?: unknown; lastError?: string | null; /** Paseo 0.16 background agent; absent on 0.15. */ background?: boolean; /** Paseo 0.16: live background work (absent on 0.15). */ backgroundWork?: { count?: unknown } | null; /** Paseo 0.21: background work plus the agents it awaits (absent before). */ waitingOn?: number; /** Who started it (Paseo 0.16+). */ parentAgentId?: string | null; /** Paseo rewrites it in bulk: only an upper bound on the last activity. */ updatedAt?: string | null };

/**
 * One directory snapshot's agents, indexed once and shared by every workspace a tick observes. 2026-11-12 (realistic
 * scale check, 140 workspaces, ~280 agents): each workspace's observe mapped, filtered and Map-indexed all agent rows
 * (52 MB of the idle worker's ~4 MB/s of garbage). Invariant a-tick-copies-the-state-at-most-once.
 */
export type AgentIndex = { list: Agent[]; byId: Map<string, Agent>; byWorkspace: Map<string, Agent[]>; recoveryLabeled: string[]; /** Agent ids by Paseo's parentAgentId (working-means-something-is-moving). */ byParent: Map<string, string[]> };
const agentIndexes = new WeakMap<object, AgentIndex>();
/** How many indexes were built (tests: at most one per directory snapshot, so one per tick). */
export const agentIndexStats = { builds: 0 };
const NONE_ABSENT: ReadonlySet<string> = new Set();
export function agentIndex(rows: readonly { agent: Agent }[]): AgentIndex {
  const cached = agentIndexes.get(rows);
  if (cached) return cached;
  agentIndexStats.builds++;
  const list = rows.map(row => row.agent); const byId = new Map<string, Agent>(); const byWorkspace = new Map<string, Agent[]>(); const recoveryLabeled: string[] = []; const byParent = new Map<string, string[]>();
  for (const a of list) {
    byId.set(a.id, a);
    const parent = a.parentAgentId ?? a.labels?.["paseo.parent-agent-id"];
    if (parent && !a.archivedAt) { const kids = byParent.get(parent); if (kids) kids.push(a.id); else byParent.set(parent, [a.id]); }
    if (a.workspaceId) { const group = byWorkspace.get(a.workspaceId); if (group) group.push(a); else byWorkspace.set(a.workspaceId, [a]); }
    if (isRecovery(a.labels)) recoveryLabeled.push(a.id);
  }
  const index = { list, byId, byWorkspace, recoveryLabeled, byParent };
  agentIndexes.set(rows, index);
  return index;
}type WorkspaceRow = { id: string; name: string; projectId?: string | null; labels?: string[]; archivingAt?: string | null; workspaceKind?: string; workspaceDirectory?: string };
export interface Daemon {
  connect(): Promise<void>; close(): Promise<void>;
  listProjects(): Promise<{ projects: Project[] }>;
  fetchAgent(id: string): Promise<{ agent: Agent } | null>;
  respondToPermission(agentId: string, requestId: string, response: { behavior: "allow" }): Promise<void>;
  fetchAgents(options?: unknown): Promise<{ entries: { agent: Agent }[]; pageInfo: { hasMore: boolean; nextCursor: string | null } }>;
  /** What Paseo said it can do when it answered the connection (`features.backgroundWorkspaces`: `includeBackground` may be asked for). */
  getLastServerInfoMessage?(): { version?: unknown; features?: Record<string, unknown> | null } | null;
  fetchWorkspaces(options?: unknown): Promise<{ entries: WorkspaceRow[]; pageInfo: { hasMore: boolean; nextCursor: string | null } }>;
  fetchAgentTimeline(id: string, options: unknown): Promise<{ entries: { item: unknown; seqStart: number; timestamp?: string }[]; startCursor: { epoch: string; seq: number } | null; endCursor?: { epoch: string; seq: number } | null; epoch?: string; reset?: boolean; hasOlder: boolean; hasNewer?: boolean; error: string | null; gap: boolean; staleCursor: boolean }>;
  listProviderSubagents(id: string): Promise<{ subagents: { status: string }[]; error?: string | null }>;
  sendMessage(id: string, text: string, options: { messageId: string; activeTurnBehavior: SendBehavior; sourceAgentId?: string }): Promise<void>;
  setWorkspaceLabel(input: { workspaceId: string; label: { name: string; color: "emerald" }; assigned: boolean }): Promise<unknown>;
  invokePluginRpc(id: string, method: string, input: unknown): Promise<unknown>;
  listPlugins?(): Promise<{ id: string; path: string; status?: string; error?: string; source?: string; installation?: { identity: { kind: string; registry?: unknown }; currentRevision?: string } }[]>;
  updateAgent(id: string, updates: { name?: string; labels?: Record<string, string> }): Promise<void>;
  /** Paseo's project label (project.rename.request): customName only, the folder never moves. Absent on an older Paseo. */
  renameProject?(projectId: string, customName: string | null): Promise<unknown>;
  clearAgentAttention?(agentId: string | string[]): Promise<void>;
  createAgent(options: RecoveryAgentOptions): Promise<Agent>;
  /** Loads an unloaded agent to answer: call only for a loaded one (server/agent-commands.ts). */
  listCommands?(options: { agentId: string }): Promise<{ commands?: unknown; error?: string | null }>;
}
type Module = { DaemonClient: new (input: Record<string, unknown>) => Daemon };
const clients = new Set<Daemon>();
/** Called before Follow-up sends a message, so the Needs-you inbox can tell its own sends from the developer's. */
let beforeSend: (agentId: string, messageId: string, by?: string) => Promise<void> = async () => {};
export function onBeforeSend(note: typeof beforeSend): void { beforeSend = note; }
let stopped = false;
export function clientEntry(): string { return createRequire(process.argv[1]).resolve(["@getpaseo", "client", "internal", "daemon-client"].join("/")); }
/** Without auth: the watchdog's job carries these and rebuilds its own access. */
export async function daemonOptions(): Promise<Record<string, unknown>> {
  let url = process.env.PASEO_DAEMON_URL;
  if (!url) {
    const config = JSON.parse(await readFile(join(paseoHome, "config.json"), "utf8"));
    url = daemonUrl(config);
  }
  return { url, clientId: "follow-up-worker", clientType: "cli", reconnect: { enabled: false }, connectTimeoutMs: 10_000, suppressSendErrors: true };
}
/**
 * Every daemon call the worker makes, on the worker's one shared connection (a-running-worker-holds-one-daemon-connection).
 * 2026-11-13 live copy under live load: withDaemon opened a WebSocket per call (turn-end reads, inbox reads, usage,
 * permission events), 41 connections a minute, each with its own handshake, status and buffers, while RSS climbed
 * 200 -> 310 MB in native memory with a flat JS heap. openDaemon is the only place a DaemonClient is built.
 */
export function withDaemon<T>(work: (client: Daemon) => Promise<T>): Promise<T> {
  return sharedConnect(work);
}
/**
 * One daemon connection shared by everything a tick asks (one-daemon-connection-per-tick). 2026-11-12: PaseoGateway
 * opened a WebSocket per workspace per tick through withDaemon (96 a minute live, each with its own hello and status).
 * It is in `clients`, so closeConnections closes it within the stop's deadline, and nothing opens after stop.
 *
 * A running worker holds it (a-running-worker-holds-one-daemon-connection): nothing closes it for being unused. It
 * closes on stop, when it drops (at once, its open calls fail; the next call opens a fresh one), and SHARED_CLIENT_MAX_MS replaces a
 * long-lived one. No idle bound is safe: the engine's loop waits TICK_MS after a tick ends, a tick's daemon calls come
 * before its GitHub reads, and a paused tick (the governor) calls the daemon not at all. 2026-11-13 live (2.0.1-beta.7):
 * with a TICK_MS + 10 s idle close the worker closed and reopened it every 80-130 s (22 hellos in 30 min); before that,
 * a 5 s idle close opened one per tick (39 hellos in 12 min).
 */
export const SHARED_CLIENT_MAX_MS = 30 * 60_000;
/** Called when a daemon connection opens after the last one failed or dropped (the message queue retries at once). */
let reopened: () => void = () => {};
export function onDaemonReconnect(note: () => void): void { reopened = note; }
/** Called when any daemon connection has opened. */
let connected: () => void = () => {};
export function onDaemonConnect(note: () => void): void { connected = note; }
/**
 * The connection the worker has now, or null: for a question that may never open one itself. A failed open refuses
 * every call for a while, so a question asked before Paseo listens would hold up the ones that need an answer.
 */
export function openConnection(): Daemon | null { return [...clients].at(-1) ?? null; }
/**
 * While Paseo is down, a failed open holds every new one this long (one-connect-per-probe-while-paseo-is-down): the
 * engine's tick, the queue's outage probe and any RPC together try about one connection per PROBE_MS, and a call in
 * between fails at once, as its own try would have. A little under PROBE_MS, so every probe after a failed try gets
 * through and an answer still goes out within about PROBE_MS of Paseo coming back. 2026-12-05: the tick and the probe
 * each opened one every 15 s, offset by 6 s (7 tries in 43 s).
 */
export const REOPEN_GAP_MS = PROBE_MS - 1_000;
/**
 * Before a worker's first connection a failed open means Paseo isn't listening yet (it loads its plugins first), so it
 * holds new ones only this long, twice as long after each failure, up to the gap above. 2026-12-24: the full gap from a
 * start-up read's failed open left every workspace opened in the next 14 s unfollowed.
 */
export const FIRST_OPEN_RETRY_MS = 250;
/**
 * Only an open refused this quickly means "not listening yet". One that hung until its connect timeout (Paseo accepts
 * and doesn't answer) holds the whole gap: a retry right after would keep every caller waiting out another timeout.
 */
export const QUICK_REFUSAL_MS = 2_000;
let reopenGapMs = REOPEN_GAP_MS;
/** The worker scales the gap with the queue's harness time scale (FOLLOW_UP_QUEUE_TIME_SCALE), as it does the probe. */
export function daemonReopenGap(ms: number): void { reopenGapMs = ms; }
/** Calls the gap failed without a socket (tests/rpc-ack.test.ts counts each as a slow wait that gave up). */
export const daemonGate = { refused: 0 };
export type SharedConnect = <T>(work: (client: Daemon) => Promise<T>) => Promise<T>;
type Shared = { client: Promise<Daemon>; opened: number; users: number; retired: boolean; closed?: boolean };
export function sharedDaemon(open: () => Promise<Daemon> = openDaemon, o: { maxMs?: number; now?: () => number; log?: (line: string) => void; gapMs?: () => number } = {}): SharedConnect & { /** How long a failed open still holds new ones, in ms; 0 when one may be tried now. */ heldFor(): number } {
  const maxMs = o.maxMs ?? SHARED_CLIENT_MAX_MS, now = o.now ?? Date.now, log = o.log ?? (line => console.warn(line)), gapMs = o.gapMs ?? (() => reopenGapMs);
  let current: Shared | null = null;
  let lost = false;
  /** When the last open failed, and why: a new open waits out gapMs from it. */
  let failed: { at: number; error: unknown; startingUp: boolean } | null = null;
  let everOpened = false, refusals = 0;
  const heldFor = () => failed && !current ? Math.max(0, holdMs() - cacheAge(now(), failed.at)) : 0;
  const holdMs = () => failed?.startingUp ? Math.min(gapMs(), FIRST_OPEN_RETRY_MS * 2 ** (refusals - 1)) : gapMs();
  // A failed open logs its real cause once (callers like deliverTo only say "Paseo unreachable"); the same cause
  // again is quiet until a connection opens or the cause changes.
  let logged: string | null = null;
  const close = async (entry: Shared) => {
    if (current === entry) current = null;
    if (entry.closed) return;
    entry.closed = true;
    const client = await entry.client.catch(() => null);
    if (client) { clients.delete(client); await client.close().catch(() => undefined); }
  };
  // A retired connection closes once its last call is done; the current one stays open.
  const settle = (entry: Shared) => { if (entry.users === 0 && entry.retired) void close(entry); };
  /**
   * A dropped connection closes at once, with its calls still open (a-dropped-connection-ends-its-calls): Paseo's client
   * holds a create through a drop and answers it only after its own reconnect, which is off here, or its close.
   */
  const watch = (entry: Shared, client: Daemon) => (client as unknown as { subscribeConnectionStatus?(on: (state: { status: string }) => void): unknown }).subscribeConnectionStatus?.(state => {
    if (state.status !== "disconnected" || entry.closed) return;
    lost = true; entry.retired = true;
    void close(entry);
  });
  const connect = async <T>(work: (client: Daemon) => Promise<T>): Promise<T> => {
    if (stopped) throw new Error("Follow-up is stopping");
    if (current && now() - current.opened >= maxMs) { current.retired = true; const old = current; current = null; settle(old); }
    if (!current) {
      // Paseo was down a moment ago: this call fails as the last try did, without a socket of its own.
      if (failed && heldFor() > 0) { daemonGate.refused++; throw failed.error; }
      const client = open().then(c => { if (stopped) { void c.close().catch(() => undefined); throw new Error("Follow-up is stopping"); } clients.add(c); everOpened = true; logged = null; failed = null; if (lost) { lost = false; reopened(); } connected(); return c; });
      const entry: Shared = { client, opened: now(), users: 0, retired: false };
      current = entry;
      void client.then(c => watch(entry, c)).catch(() => undefined);
      void client.catch(error => {
        lost = true; if (current === entry) current = null;
        if (!stopped) { const startingUp = !everOpened && now() - entry.opened < QUICK_REFUSAL_MS; if (startingUp) refusals++; failed = { at: now(), error, startingUp }; }
        const line = error instanceof Error ? error.message : String(error);
        if (!stopped && line !== logged) { logged = line; log(`[follow-up] ${line}`); }
      });
    }
    const entry = current;
    entry.users++;
    try {
      const client = await entry.client;
      try { return await work(client); }
      catch (error) {
        // A dropped connection isn't reused: the next call opens a fresh one.
        const status = (client as unknown as { connectionState?: { status?: string } }).connectionState?.status;
        if (status !== undefined && status !== "connected") { lost = true; entry.retired = true; if (current === entry) current = null; }
        throw error;
      }
    } finally {
      entry.users--;
      settle(entry);
    }
  };
  return Object.assign(connect, { heldFor });
}
/**
 * The WebSocket class the worker's daemon client opens: the `ws` package Paseo's client ships with, resolved beside
 * that client (daemon-clients-reach-every-listener). Null when this Paseo has none, and the client keeps its default.
 */
export function socketModule(entry: string = clientEntry()): (new (...args: any[]) => unknown) | null {
  return socketBesideClient(entry);
}
/**
 * What the worker's client says it can show (Paseo's client capabilities, sent in the hello; a host that doesn't know
 * one ignores it). Without `projectless_workspaces`, Paseo 0.22 leaves workspaces with no project, and their agents,
 * out of every answer (`a-workspace-needs-no-project`). The plugin API's own connection: server/whole-paseo.ts.
 */
export const WORKER_CAPABILITIES = { projectless_workspaces: true } as const;
export async function workerClientOptions(ws = socketModule()): Promise<Record<string, unknown>> {
  const options = await daemonOptions();
  return { ...options, capabilities: WORKER_CAPABILITIES, ...daemonAccess(ws, paseoHome, String(options.url), () => daemonPasswords(paseoHome)) };
}
async function openDaemon(): Promise<Daemon> {
  const module = require(["@getpaseo", "client", "internal", "daemon-client"].join("/")) as Module;
  const options = await workerClientOptions();
  const client = traceDaemon(new module.DaemonClient(options));
  try { await client.connect(); return client; }
  catch (error) { await client.close().catch(() => undefined); throw new DaemonConnectError(String(options.url), error); }
}
/** Paseo's own API over one of the worker's clients: what a handler's `paseo` is, on a connection that sees everything. */
export function apiOver(client: Daemon): object {
  return (require(["@getpaseo", "client"].join("/")) as { createPaseoApi(client: unknown): object }).createPaseoApi(client);
}
/** A daemon connection that didn't open, with the client's own reason (logged once by sharedDaemon). */
export class DaemonConnectError extends Error {
  constructor(readonly url: string, readonly reason: unknown) { super(daemonFailure(url, reason)); this.name = "DaemonConnectError"; }
}
/** The worker's shared connection (PaseoGateway's default). */
export const sharedConnect = sharedDaemon();
export async function closeConnections(within?: Deadline): Promise<void> { stopped = true; await settleWithin(Promise.allSettled([...clients].map(c => c.close())), within); }

export async function pages<T>(fetch: (cursor?: string) => Promise<{ entries: T[]; pageInfo: { hasMore: boolean; nextCursor: string | null } }>): Promise<T[]> {
  const rows: T[] = []; let cursor: string | undefined;
  for (let i = 0; i < 100; i++) {
    const page = await fetch(cursor); rows.push(...page.entries);
    if (!page.pageInfo.hasMore) return rows;
    if (!page.pageInfo.nextCursor || page.pageInfo.nextCursor === cursor) throw new Error("Incomplete workspace observation");
    cursor = page.pageInfo.nextCursor;
  }
  throw new Error("Workspace observation exceeded page limit");
}
async function compactionPending(agentId: string): Promise<boolean> {
  // Read again only when the file changed (observe-reads-shared-files-once-per-tick); a missing queue is none.
  const queue = await readSharedJson(join(paseoHome, "plugin-data/smart-session/compactions.json"), (raw: any) => {
    if (raw?.version !== 1 || !Array.isArray(raw.items)) throw new Error("Compaction queue unavailable");
    return raw as { items: any[] };
  });
  if (!queue) return false;
  return queue.items.some((item: any) => item.agentId === agentId && (["pending", "sending"].includes(item.state) || (item.state === "sent" && Date.now() - Date.parse(item.createdAt) < 300_000 && item.continueAfterCompaction && !item.resumedAt)));
}
/** Smart Session delivered a /compact to this agent just before `endedAt` (shared/status.ts compactionDelivered). */
export async function compactionJustDelivered(agentId: string, endedAt: number): Promise<boolean> {
  const queue = await readSharedJson(join(paseoHome, "plugin-data/smart-session/compactions.json"), (raw: any) => {
    if (raw?.version !== 1 || !Array.isArray(raw.items)) throw new Error("Compaction queue unavailable");
    return raw as { items: any[] };
  });
  return !!queue && compactionDelivered(queue.items, agentId, endedAt);
}
/** The pause Session Guard holds this agent with, or undefined. `anchorResetsAt`: when its usage window resets. */
export async function sessionGuardHolds(agentId: string): Promise<{ anchorResetsAt?: string } | undefined> {
  const guard = new SessionGuard(join(paseoHome, "plugin-data/session-guard"));
  return guard.waiting(await guard.read(), { agentIds: [agentId] });
}
export async function sessionGuardOwnsInterruption(agentId: string, interruption: { turnId: string | null; at: string; kind: "canceled" | "failed" }): Promise<boolean> {
  const guard = new SessionGuard(join(paseoHome, "plugin-data/session-guard"));
  return !!guard.ownsInterruption(await guard.read(), agentId, interruption);
}

const HISTORY_RETRY_MS = 15_000;
const HISTORY_RETRY_MAX_MS = 3_600_000;
/** Track's re-listings for an agent not listed yet, after the first: Paseo can list a just-created agent a moment late. */
export const TRACK_RETRY_MS = [250, 750];
export function historyRetryDelay(failures: number): number {
  return failures <= 0 ? HISTORY_RETRY_MS : Math.min(HISTORY_RETRY_MS * 2 ** (failures - 1), HISTORY_RETRY_MAX_MS);
}
/**
 * An unloaded agent has no live runtime, so it cannot have running provider subagents. Asking the
 * daemon anyway resumes the session from persistence (spawning its provider process) and keeps it
 * loaded for an hour, so each poll would wake it. See isLoaded for how "unloaded" is told apart.
 */
async function subagentsRunning(client: Daemon, agent: Agent, failure: string, directory?: DaemonDirectory): Promise<boolean> {
  if (!isLoaded(agent)) return false;
  // A cached snapshot may predate the daemon unloading the agent; ask about this one agent before the read.
  const known = directory?.subagentsThisTick(agent.id);
  if (known !== undefined) return known;
  if (directory && !await directory.confirmLoaded(client, agent)) return false;
  const children = await client.listProviderSubagents(agent.id);
  if (children.error) throw new Error(failure);
  const running = children.subagents.some(child => child.status === "running");
  directory?.rememberSubagents(agent.id, running);
  return running;
}

type Entry = { item: unknown; seqStart: number; timestamp?: string };
type Cursor = { epoch: string; seq: number };
type Read = { entries: Entry[]; complete: boolean; end: Cursor | null; incremental: boolean };
/** Entries re-read before the last cursor: canonical items (a tool call and its receipt) can update in place. */
const OVERLAP = 25;
/** The whole timeline, newest page first, up to 100 pages of 500. */
async function readAll(client: Daemon, agentId: string): Promise<Read> {
  const entries: Entry[] = []; let cursor: Cursor | null = null; let end: Cursor | null = null; let complete = false;
  for (let pageIndex = 0; pageIndex < 100; pageIndex++) {
    const page = await client.fetchAgentTimeline(agentId, { direction: cursor ? "before" : "tail", ...(cursor ? { cursor } : {}), limit: 500, projection: "canonical", timeout: 15_000 });
    if (page.error || page.gap || page.staleCursor) throw new Error("Conversation history was unavailable or changed during recovery");
    if (pageIndex === 0) end = page.endCursor ?? null;
    entries.push(...page.entries);
    if (!page.hasOlder) { complete = true; break; }
    if (!page.startCursor || (cursor && page.startCursor.epoch === cursor.epoch && page.startCursor.seq >= cursor.seq)) throw new Error("Conversation history pagination was incomplete");
    cursor = page.startCursor;
  }
  return { entries: entries.sort((a, b) => a.seqStart - b.seqStart), complete, end, incremental: false };
}
/**
 * Only what's new since `since` (plus a small overlap), for a live agent whose history is already cached: read forward
 * from the cursor (`direction: "after"`, Paseo 0.13+), so a rescan fetches the entries added since, not a fixed page.
 * 2026-11-13: it read the newest 100 entries on every 15 s rescan of a running agent; with live-sized items (8 KB tool
 * output) that was ~800 KB parsed per scan to find a handful of new entries (a-rescan-reads-only-new-entries).
 * Null means the cursor no longer applies (new epoch, reset, gap): read everything instead.
 */
async function readSince(client: Daemon, agentId: string, since: Cursor): Promise<Read | null> {
  const entries: Entry[] = []; let end: Cursor | null = null;
  let cursor: Cursor = { epoch: since.epoch, seq: Math.max(0, since.seq - OVERLAP) };
  for (let pageIndex = 0; pageIndex < 20; pageIndex++) {
    const page = await client.fetchAgentTimeline(agentId, { direction: "after", cursor, limit: 100, projection: "canonical", timeout: 15_000 });
    if (page.error || page.gap || page.staleCursor || page.reset || (page.epoch && page.epoch !== since.epoch)) return null;
    entries.push(...page.entries);
    if (page.endCursor) { if (page.endCursor.epoch !== since.epoch) return null; end = page.endCursor; }
    if (!page.hasNewer) return { entries: entries.filter(e => e.seqStart > since.seq - OVERLAP).sort((a, b) => a.seqStart - b.seqStart), complete: true, end: end ?? since, incremental: true };
    if (!page.endCursor || page.endCursor.seq <= cursor.seq) return null;
    cursor = page.endCursor;
  }
  return null;
}

/** The repository a git remote (or Paseo's `remote:host/path` project key) names, GitHub's or a known GitLab's (shared/forge.ts). */
const remoteRepo = (remote: string) => repoOfRemote(remote, host => gitlabHosts.is(host), host => gitlabHosts.webHost(host));
/** A Paseo project's repository, from its remote key; null for local projects and unknown hosts. Read it through `gitProjectRepo`. */
const projectRepo = (key: string) => key.startsWith("remote:") ? remoteRepo(key) : null;
const originCache = new Map<string, { at: number; value: Promise<string | null> }>();
/**
 * A checkout's repository (lower-case; GitHub's owner/name or a GitLab's host/path) from its `origin` remote, the
 * remote read once an hour per path (the host's forge is decided on each call, so a GitLab learned later counts). Paseo
 * derives a project's key from the remote only when the project is added and keeps it, so a project added before its
 * checkout had an origin keeps a path key; the checkout itself still says which repository it is.
 */
export function checkoutRepo(path: string | null | undefined, ttlMs = 3_600_000): Promise<string | null> {
  if (!path) return Promise.resolve(null);
  const hit = originCache.get(path);
  if (hit && cacheAge(Date.now(), hit.at) < ttlMs) return hit.value.then(origin => origin && remoteRepo(origin));
  const value = new Promise<string | null>(resolve => execFile("git", ["-C", path, "remote", "get-url", "origin"], { timeout: 5_000 }, (error, stdout) => resolve(error ? null : String(stdout).trim())));
  originCache.set(path, { at: Date.now(), value });
  return value.then(origin => origin && remoteRepo(origin));
}
/**
 * A git project's repository (GitHub's, or a GitLab's once `gitlabHosts` knows its host): its remote key, else its checkout's origin (`checkoutRepo`); null otherwise. `kind`
 * is Paseo's `projectKind` and is required: only a "git" project is read, so a directory project never spawns `git`.
 * 2026-11-28 (#386) the PR workflow's callers passed Settings' project rows, which carry no kind, and the worker
 * spawned one `git` per project on every cold start (140 on test:scale's seed, +15 MB of peak RSS on CI).
 */
export async function gitProjectRepo(p: { kind: string; key: string; path?: string | null }): Promise<string | null> {
  if (p.kind !== "git") return null;
  return projectRepo(p.key)?.toLowerCase() ?? await checkoutRepo(p.path);
}
/** How long an agent Paseo no longer lists counts as gone before it is asked about again. */
const LEFT_AGENT_MS = 10 * 60_000;
/** The agent whose session is opening, from the session_open request: Paseo doesn't list it until its first session is open. */
export type OpeningAgent = { id: string; workspaceId: string; provider: string; cwd: string; title?: string | null; labels: Record<string, string> };
const openingAgent = (a: OpeningAgent): Agent => ({ id: a.id, workspaceId: a.workspaceId, provider: a.provider, cwd: a.cwd, title: a.title ?? null, labels: a.labels, createdAt: new Date().toISOString(), status: "initializing", activeTurn: null, archivedAt: null, lastUserMessageAt: null, pendingPermissions: [] } as unknown as Agent);
export class PaseoGateway implements Gateway {
  /** Outside runs (server/outside-runs/), set by the worker: another plugin's run per workspace, read on the tick. */
  outsideRuns: OutsideRuns | null = null;
  /** The workspace's outside run from its root agents' folders; undefined while the reader is off. */
  async outsideRun(w: Workspace): Promise<OutsideRun | null | undefined> {
    const reader = this.outsideRuns;
    if (!reader?.enabled || reader.unknownFormat) return undefined;
    await reader.refreshOwner();
    const run = await reader.read(w, this.workspaceCwds.get(w.id) ?? []);
    return reader.unknownFormat ? undefined : run;
  }
  outsideKeep(workspaceIds: ReadonlySet<string>): void { this.outsideRuns?.keep(workspaceIds); }
  /** Each discovered workspace's project repository, for its PR workflow before it has PRs. */
  readonly workspaceRepos = new Map<string, string>();
  /** Workspace -> its root agents' working directories, from the agent list already in hand (no extra reads). */
  readonly workspaceCwds = new Map<string, string[]>();
  /** Each workspace's own folder, where Paseo opens its terminals. */
  readonly workspaceFolders = new Map<string, string>();
  /** Settings -> Agents' "recovery" role; unset or "Same as main agent" copies the main agent. */
  recoveryRole: (() => Promise<RecoveryRole>) | null = null;
  /** The permission part of the recovery agent's launch config (shared/launch-mode.ts), from Paseo's catalog and config. */
  launch: HelperLaunch = withoutFacts;
  /** The turn reads' shared cursor: a rescan after a turn end takes that read instead of fetching it again. */
  turnTimeline: TurnTimeline | null = null;
  /** Whether the host advertises features.backgroundAgents (server/host-features.ts); false on Paseo 0.15. */
  backgroundAgents: () => Promise<boolean> = async () => false;
  /** Whether the host draws plugin workspace-row badges (Paseo 0.17.1+, server/host-features.ts): no Done label there. */
  rowBadges: () => Promise<boolean> = async () => false;
  /**
   * Linked items' passive ingress: references in the entries this poll read for loaded agents (shared/linked-extract.ts),
   * per workspace. Only entries past the cached cursor count, so a re-read overlap is never a second sighting.
   */
  linkRefs: ((batch: Map<string, LinkRef[]>) => void) | null = null;
  /** What a history discovery reads anyway says its agent opened (server/pr-openers.ts). */
  opened: ((agentId: string, items: readonly unknown[]) => void) | null = null;
  constructor(private connect: typeof withDaemon = sharedConnect, private guard = new SessionGuard(join(paseoHome, "plugin-data/session-guard")), private compacting = compactionPending, private histories = new HistoryCache(null), private now = Date.now, readonly directory = new DaemonDirectory(connect, now)) {}
  private dirty = new Set<string>();
  /** Parents the directory doesn't list, as Paseo answered (null: no such agent here; "failed": no answer), until the directory next re-reads. */
  private unknownParents = new Map<string, Agent | null | "failed">();
  /**
   * An agent's parent for `workspaceRootOrigin`: the directory's row, else one fetch_agent (it never loads an agent)
   * kept until the directory re-reads. Throws when Paseo didn't answer: that is not "no such agent here".
   */
  async parentAgent(id: string): Promise<WorkspaceAgent | null> {
    const listed = this.directory.cached(id);
    if (listed) return listed;
    if (!this.unknownParents.has(id)) this.unknownParents.set(id, await this.connect(client => this.directory.live(client, id)).catch(() => "failed" as const));
    const parent = this.unknownParents.get(id);
    if (parent === "failed") throw new Error(`Paseo didn't answer for parent agent ${id}.`);
    return parent ?? null;
  }
  private unknownParentsFor: DirectoryRows | null = null;
  /** The Done label as last set per workspace, so an unchanged label isn't sent every tick. */
  private labels = new Map<string, boolean>();
  markDirty(agentId: string): void { this.dirty.add(agentId); }
  // `failures` counts consecutive unreadable reads of one transcript; `retryAt` backs them off.
  // Persisted (successful reads only) so restarts don't rescan; see HistoryCache.
  /** Timeline reads discovery has made, for tests and the scale check. */
  timelineReads = 0;
  /** Of those, reads that fetched only the newest entries. */
  incrementalReads = 0;
  /** The active window from the last discovery's state. */
  private windowMs = DEFAULT_ACTIVE_WINDOW_DAYS * DAY_MS;
  /**
   * Which workspaces Follow-up follows, from the shared directory: no daemon request unless the directory is due, a
   * parent agent is missing from it, or a loaded agent's history needs reading. `workspaceId` (Track, session start)
   * places one workspace and never reads history. `scope` (a nudge, a-nudge-costs-its-workspace) places only those
   * workspaces and rescans only their dirty agents: from the turn read still kept (TurnTimeline.since, no daemon read),
   * or, when there is none (the next turn already started, or no turn cursor yet), with its own read of that agent, so
   * nothing a nudge saw is left for the timer's tick to read later.
   */
  async discover(state: State, workspaceId?: string, scope?: { workspaces: ReadonlySet<string> }, opening?: OpeningAgent): Promise<DiscoveredWorkspace[]> {
    await this.histories.load();
    const now = this.now();
    const windowMs = this.windowMs = activeWindowMs(state);
    let rows = await this.directory.read();
    // tracking-waits-for-a-new-agent: a workspace or agent created a moment ago may not be listed yet. Its event can still
    // be in flight, the tick's agent list can predate it, and under load Paseo can list it a moment late. An unknown
    // workspace costs one full re-read (listing workspaces is the expensive call); a known one whose agent is missing
    // re-lists agents past the tick's memo (`force`), a bounded number of times.
    const listsIt = (r: DirectoryRows) => r.workspaces.some(w => w.id === workspaceId);
    const hasAgent = (r: DirectoryRows) => r.agents.some(({ agent }) => agent.workspaceId === workspaceId && !agent.archivedAt);
    if (workspaceId && !listsIt(rows)) rows = await this.directory.read({ fresh: true });
    // an-agent-s-first-session-gets-its-tools: at session open the opening agent counts itself. Paseo runs session_open
    // before it lists the agent it is creating, so no re-listing could find it there; it only delays the agent's start.
    if (workspaceId && listsIt(rows) && !opening) for (const wait of [0, ...TRACK_RETRY_MS]) {
      if (hasAgent(rows)) break;
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      rows = await this.directory.read({ fresh: "agents", force: true });
    }
    const { workspaces, projects } = rows;
    const settleContributors = this.directory.contributorsBy(rows.agents);
    const agents = opening && !rows.agents.some(({ agent }) => agent.id === opening.id) ? [...rows.agents, { agent: openingAgent(opening) }] : rows.agents;
    if (this.unknownParentsFor !== rows) { this.unknownParents.clear(); this.unknownParentsFor = rows; }
    const parents = new Map<string, WorkspaceAgent | null>(agents.map(({ agent }) => [agent.id, agent]));
    const findParent = async (id: string) => parents.get(id) ?? this.parentAgent(id);
    const discovered: DiscoveredWorkspace[] = [];
    const scans: { row: DiscoveredWorkspace; agent: Agent; repo: string | null; kept?: Read }[] = [];
    // a-workspace-needs-no-project: the workspace's own project id decides, never a row of the project list.
    const byDefault = (w: WorkspaceRow) => projectFollowed(w.projectId, state.projectDefaults, followsEvery(state)) && !optedOut(state, w.id);
    for (const workspace of workspaces.filter(w => !w.archivingAt && (!scope || scope.workspaces.has(w.id)) && (workspaceId ? w.id === workspaceId : byDefault(w) || state.workspaces.some(saved => saved.id === w.id && saved.enable_tracking && !saved.archived)))) {
      const existing = state.workspaces.find(w => w.id === workspace.id);
      if (existing?.archived) continue;
      // The Overseer's own workspace is Follow-up's, never tracked or repaired (1.4.0-beta.0).
      if (agents.some(({ agent }) => agent.workspaceId === workspace.id && isOverseerAgent(agent.labels))) continue;
      const candidates = agents.map(row => row.agent).filter(a => a.workspaceId === workspace.id && !a.archivedAt && !isRecovery(a.labels));
      const roots: Agent[] = [];
      const remote = new Set<string>();
      for (const agent of candidates) {
        let unread = false;
        const origin = await workspaceRootOrigin(agent, id => findParent(id).catch(error => { unread = true; throw error; }));
        // A failed parent lookup changes nothing: no new root, and a recorded main or contributor keeps its place.
        const kept = unread && !!existing && (existing.mainAgentId === agent.id || !!existing.contributorAgentIds?.includes(agent.id));
        if (origin || kept) roots.push(agent);
        if (origin === "remote" || kept) remote.add(agent.id);
      }
      const recorded = existing ? roots.find(a => a.id === existing.mainAgentId) : undefined;
      const handBack = existing ? handBackMainAgent(roots, existing) : undefined;
      // Rule 4: no automatic handover within 30 minutes of a change, unless the main is gone (hand-back is exempt).
      const successor = handBack ?? (existing && recorded && inMainCooldown(existing, now) ? undefined : successorMainAgent(roots, existing?.mainAgentId, existing?.mainClosedSince, now, remote));
      const main = successor ?? chooseMainAgent(roots, existing?.mainAgentId);
      if (!main && !existing) continue;
      const owner = successor?.id ?? existing?.mainAgentId ?? main!.id;
      const row: DiscoveredWorkspace = { id: workspace.id, title: workspace.name || main?.title || existing!.title, mainAgentId: owner, ...(successor ? { replacesMainAgentId: existing!.mainAgentId, ...(handBack ? { handBack: true } : {}) } : {}), mainClosed: !!recorded && recorded.status === "closed", projectId: workspace.projectId, messageAt: main?.lastUserMessageAt ?? null, enable_default_tracking: byDefault(workspace), contributorAgentIds: roots.filter(a => a.id !== owner).map(a => a.id), settleContributors };
      // Preserve the designated owner even when it is no longer indexed. Other root
      // sessions can still contribute their PRs without acquiring completion authority.
      const project = projects.find(p => p.projectId === workspace.projectId);
      // a-source-names-its-own-repo-and-holder: the one project-repository reader (remote key, else the checkout's origin).
      // With no project, the workspace's own folder says, once Paseo reads it as a checkout.
      const repo = project ? await gitProjectRepo({ kind: project.projectKind, key: project.projectKey, path: project.projectRootPath })
        : !workspace.projectId && workspace.workspaceKind === "local_checkout" ? (await checkoutRepo(typeof workspace.workspaceDirectory === "string" ? workspace.workspaceDirectory : null))?.toLowerCase() ?? null : null;
      row.repo = repo;
      if (repo) this.workspaceRepos.set(workspace.id, repo); else this.workspaceRepos.delete(workspace.id);
      if (typeof workspace.workspaceDirectory === "string") this.workspaceFolders.set(workspace.id, workspace.workspaceDirectory);
      this.workspaceCwds.set(workspace.id, [...new Set(roots.map(a => a.cwd).filter(Boolean))]);
      // Active scope: a dormant workspace stays listed but is never scanned. Within an active one only
      // loaded agents are read, because a timeline read loads the agent (see isLoaded).
      row.active = workspaceActive(roots, existing, windowMs, now);
      if (row.active) for (const agent of roots) {
        if (!isLoaded(agent)) continue;
        const cached = this.histories.get(agent.id);
        if (scope) {
          if (!this.dirty.has(agent.id)) continue;
          const kept = cached?.cursor && cached.history.complete && !cached.history.error ? this.turnTimeline?.since(agent.id, cached.cursor, OVERLAP) : null;
          scans.push({ row, agent, repo, ...(kept ? { kept } : {}) });
          continue;
        }
        if (!cached || cached.messageAt !== agent.lastUserMessageAt || this.dirty.has(agent.id) || (cached.history.error && now >= cached.retryAt) || (["running", "initializing"].includes(agent.status) && cacheAge(now, cached.at) >= 15_000)) scans.push({ row, agent, repo });
      }
      discovered.push(row);
    }
    // Oldest scan first prevents busy workspaces from starving later sessions.
    scans.sort((a, b) => (this.histories.get(a.agent.id)?.at ?? 0) - (this.histories.get(b.agent.id)?.at ?? 0) || (b.agent.lastUserMessageAt ?? "").localeCompare(a.agent.lastUserMessageAt ?? ""));
    // Session opening and Track need only ownership metadata. Read transcripts in the poll.
    // A scoped pass takes all its scans: they are its workspaces' dirty agents only, most of them kept reads.
    const due = scope ? scans : scans.slice(0, workspaceId ? 0 : 4);
    const refs = new Map<string, LinkRef[]>();
    const rescan = async (client: Daemon | null, { row: dueRow, agent: listed, repo, kept }: typeof scans[number]) => {
        // The directory may predate the daemon unloading this agent: confirm it is still loaded before reading,
        // since a timeline read would wake it. A kept read is already in hand and wakes nothing.
        const agent = kept ? listed : await this.directory.confirmLoaded(client!, listed).catch(() => null);
        if (!agent) return;
        let history: History; let submissions: Submission[] = []; let artifacts: Artifact[] = []; let end: { epoch: string; seq: number } | null = null;
        this.timelineReads++;
        const cached = this.histories.get(agent.id);
        try {
          const read = kept ?? (cached?.cursor && cached.history.complete && !cached.history.error ? this.turnTimeline?.since(agent.id, cached.cursor, OVERLAP) ?? await readSince(client!, agent.id, cached.cursor) : null) ?? await readAll(client!, agent.id);
          end = read.end;
          const items = read.entries.map(e => e.item);
          this.opened?.(agent.id, items);
          const titles = await receiptTitles(read.entries);
          // Linked items ride this read. Best-effort: a throw here must never mark the history unreadable.
          if (this.linkRefs) try {
            const after = cached?.cursor && read.end && cached.cursor.epoch === read.end.epoch ? cached.cursor.seq : -1;
            const found = [...timelineRefs(read.entries, after), ...[...titles].map(([raw, evidence]) => ({ raw, strong: true, title: evidence.title, titleRank: evidence.rank }))];
            if (found.length) refs.set(dueRow.id, [...refs.get(dueRow.id) ?? [], ...found]);
          } catch { /* skipped for this batch */ }
          const fresh = { artifacts: publishedArtifacts(read.entries, agent.id, titles), history: extractHistory(items, read.complete, read.complete ? null : "History exceeds the recovery window; inspect older transcripts during inventory"), submissions: submittedPrs(items, agent.id, repo) };
          if (read.incremental && cached) {
            this.incrementalReads++;
            history = { candidates: [...new Set([...cached.history.candidates, ...fresh.history.candidates])].sort(), goal: cached.history.goal ?? fresh.history.goal, complete: true, error: null };
            submissions = [...new Map([...cached.submissions, ...fresh.submissions].map(x => [prKeyOf(x.repo, x.number), x])).values()];
            artifacts = [...new Map([...cached.artifacts, ...fresh.artifacts].map(x => [x.url, x])).values()];
          } else ({ history, submissions, artifacts } = fresh);
        } catch { history = extractHistory([], false, "History could not be read; inspect the session or register submitted PRs explicitly"); }
        // An unreadable timeline is retried with backoff instead of every poll. New user messages and
        // live turns retry immediately.
        const previous = this.histories.get(agent.id);
        const live = ["running", "initializing"].includes(agent.status);
        const failures = !history.error ? 0 : previous?.history.error && previous.messageAt === agent.lastUserMessageAt && !live ? previous.failures + 1 : 1;
        const at = this.now();
        this.histories.set(agent.id, { messageAt: agent.lastUserMessageAt, at, failures, retryAt: at + historyRetryDelay(failures), history, submissions, artifacts, cursor: history.error ? null : end });
        this.dirty.delete(agent.id);
    };
    for (const s of due.filter(s => s.kept)) await rescan(null, s);
    const reads = due.filter(s => !s.kept);
    if (reads.length) await this.connect(async client => { for (const s of reads) await rescan(client, s); });
    if (refs.size) try { this.linkRefs?.(refs); } catch { /* linked items are best-effort */ }
    for (const row of discovered) {
      const ids = [row.mainAgentId, ...(row.contributorAgentIds ?? [])];
      const cached = ids.flatMap(id => { const h = this.histories.get(id); return h ? [h] : []; });
      if (cached.length) {
        row.history = { candidates: [...new Set(cached.flatMap(c => c.history.candidates))].sort(), goal: this.histories.get(row.mainAgentId)?.history.goal ?? null, complete: cached.length === ids.length && cached.every(c => c.history.complete), error: cached.find(c => c.history.error)?.history.error ?? null };
        row.submissions = cached.flatMap(c => c.submissions);
        row.artifacts = cached.flatMap(c => c.artifacts);
      }
    }
    const known = new Set(agents.map(a => a.agent.id));
    for (const id of this.histories.keys()) if (!known.has(id)) this.histories.delete(id);
    this.turnTimeline?.forget(known);
    await this.histories.save();
    return discovered;
  }
  async projectForWorkspace(state: State, workspaceId: string) {
    let rows = await this.directory.read();
    if (!rows.workspaces.some(w => w.id === workspaceId)) rows = await this.directory.read({ fresh: true });
    const workspace = rows.workspaces.find(w => w.id === workspaceId && !w.archivingAt);
    if (!workspace) return null;
    if (!workspace.projectId) return noProjectSetting(state.projectDefaults, followsEvery(state));
    const project = rows.projects.find(p => p.projectId === workspace.projectId);
    return project ? projectSetting(project, state.projectDefaults, followsEvery(state)) : null;
  }
  /** Settings -> Agents -> Follow every workspace: the project list, re-read when it is more than a minute old. */
  async projects(state: State) {
    const list = (await this.directory.projects(60_000)).map(p => projectSetting(p, state.projectDefaults, followsEvery(state))).sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
    // Workspaces with no project get one row of their own, last, while there are any (or while its switch is off).
    const none = noProjectSetting(state.projectDefaults, followsEvery(state));
    return this.directory.snapshot()?.workspaces.some(w => w.projectId === null && !w.archivingAt) || state.projectDefaults?.[none.id] !== undefined ? [...list, none] : list;
  }
  /**
   * A workspace's runtime from the shared directory. Provider subagents (which need a daemon request per loaded
   * agent) are only asked about when an answer depends on them: a send is due or awaiting acknowledgment, or
   * completion is being checked. `fresh` (just before a send) re-reads the agent list first.
   */
  /** A new engine tick: a send reads its workspace's agents at most once in it (a-send-lists-agents-at-most-once-per-tick). */
  tickStarted(): void { this.directory.tickStarted(); }
  /** Settings -> Agents -> Let long commands run in the background (index.server.ts sets it). Unset or unreadable: on (Unknown is not off). */
  waitForJobs?: () => Promise<boolean>;
  private async waitsForJobs(): Promise<boolean> { try { return (await this.waitForJobs?.()) ?? true; } catch { return true; } }
  /** Settings -> Agents -> Keep tasks moving -> Say on each task what it waits for (index.server.ts sets it). Unset or unreadable: on (Unknown is not off). */
  taskMovers?: () => Promise<boolean>;
  private async taskMoversOn(): Promise<boolean> { try { return (await this.taskMovers?.()) ?? true; } catch { return true; } }
  /** Parked work names its wake (shared/parked.ts; index.server.ts sets it). Unset or unreadable: on (Unknown is not off). */
  parkedWakes?: () => Promise<boolean>;
  private async parkedWakesOn(): Promise<boolean> { try { return (await this.parkedWakes?.()) ?? true; } catch { return true; } }
  /** waiting-is-working-only-while-the-wait-is-alive (server/task-movers.ts); index.server.ts sets it with the timeline reader. */
  endedJobs?: EndedJobs;
  /**
   * The archived workspaces Paseo shows live again (paseoShowsLive): listed, or with their main agent unarchived. From
   * the directory's rows only (no daemon request beyond its due re-read), so the engine's pass over archived workspaces
   * costs nothing per workspace. Invariant 111.
   */
  async reopenable(ws: readonly Workspace[]): Promise<string[]> {
    if (!ws.length) return [];
    const rows = await this.directory.read();
    const index = agentIndex(rows.agents);
    return ws.filter(w => paseoShowsLive(w.id, followedRow(rows, w.id), index.byId.get(w.mainAgentId))).map(w => w.id);
  }
  /** Every agent, for the how-to (server/how-to.ts): from the directory's rows only, no request. Null before their first read. */
  agentRows(): AgentRow[] | null {
    return this.directory.snapshot()?.agents.map(r => r.agent).filter(a => !isRecovery(a.labels)).map(a => ({
      id: a.id, parentAgentId: a.parentAgentId ?? a.labels?.["paseo.parent-agent-id"] ?? null, archived: !!a.archivedAt, live: ["running", "initializing"].includes(a.status),
    })) ?? null;
  }
  /**
   * `fresh`: a send is decided on it, so this workspace's own agents and its main agent are asked of Paseo first, once a
   * tick (`DaemonDirectory.workspaceAgents`). The agents its tasks name (`taskAgents`) decide no send: they come from the
   * rows in memory, as the tick reads them.
   */
  async observe(w: Workspace, fresh = false): Promise<Runtime> {
    const [{ rows, absent }, compacting, pauses] = await Promise.all([
      fresh ? this.directory.workspaceAgents(w.id, w.mainAgentId) : this.directory.withFollowed(w).then(rows => ({ rows, absent: NONE_ABSENT })),
      this.compacting(w.mainAgentId), this.guard.read(),
    ]);
    const index = agentIndex(allAgents(rows));
    // The agents working tasks name, live (invariant `a-task-only-says-working-when-its-agent-is`): every return carries them.
    // An id the directory lacks (Paseo's list leaves archived agents out) is looked up once, on demand, never awaited.
    // A waiting task's other agent too: its line says whether that agent is running (a-waiting-task-names-its-blocker).
    // working-means-something-is-moving: with What moves a task on, also every linked agent, the agents below them and
    // the agents that registered their PRs, from the same snapshot (index.byParent), plus a Guard pause and a job that
    // ended unheard (EndedJobs: a few bounded reads of loaded agents, never awaited here).
    const taskMovers = await this.taskMoversOn();
    const parkedWakes = await this.parkedWakesOn();
    const named = w.obligations.flatMap(o => o.status === "working" && o.workingAgentId ? [o.workingAgentId] : waitedAgent(o, w.mainAgentId) ?? []);
    const movers = taskMovers ? moverAgentIds(w, id => index.byParent.get(id) ?? []) : [];
    const taskIds = [...new Set([...named, ...movers])];
    if (taskIds.length) this.directory.lookup(taskIds);
    const taskRows = taskIds.length ? this.directory.withArchived(taskIds, taskIds.flatMap(id => index.byId.get(id) ?? [])) : [];
    const moverFacts = taskMovers ? { ended: this.endedJobs?.ended(taskRows) ?? new Set<string>(), paused: new Set(taskIds.filter(id => this.guard.waiting(pauses, { agentIds: [id] }))) } : undefined;
    const taskAgents = taskIds.length ? taskAgentStates(taskIds, taskRows, moverFacts) : {};
    const workspace = followedRow(rows, w.id);
    if (workspace?.archivingAt) return { taskAgents, taskMovers, parkedWakes, busy: false, reason: "Workspace is archived", archived: true };
    // An archived workspace record whose main agent Paseo unarchived (the developer prompted it) is live again
    // (paseoShowsLive, invariant 111); only Paseo's list of unarchived agents is read for it.
    const main = absent.has(w.mainAgentId) ? null : index.byId.get(w.mainAgentId);
    if (!workspace && !paseoShowsLive(w.id, workspace, main)) return { taskAgents, taskMovers, parkedWakes, busy: false, reason: "Workspace is archived", archived: true };
    const a = main === null ? null : main ?? await this.connect(client => this.directory.live(client, w.mainAgentId));
    if (!a || a.archivedAt || a.workspaceId !== w.id) return { taskAgents, taskMovers, parkedWakes, busy: false, reason: MAIN_UNAVAILABLE, archived: false };
    const recoveryIds = new Set(w.batches.filter(b => b.tasks.every(t => t.kind === "inventory")).flatMap(b => [b.recipientAgentId, ...b.recoveryHandoffs.map(h => h.fromAgentId)]));
    for (const id of index.recoveryLabeled) recoveryIds.add(id);
    const here = (index.byWorkspace.get(w.id) ?? []).filter(agent => !absent.has(agent.id));
    const scoped = here.filter(agent => !agent.archivedAt && !recoveryIds.has(agent.id));
    // Only the main agent's own pause holds the workspace (invariant 56, `a-guard-pause-holds-its-own-agent`). Another
    // agent's pause that stopped its work keeps the workspace busy for Done; an idle one's pause holds nothing here.
    const guarded = this.guard.waiting(pauses, { agentIds: [w.mainAgentId] });
    const childPausedAtWork = !!this.guard.waiting(pauses, { agentIds: scoped.filter(agent => agent.id !== w.mainAgentId && !isRecovery(agent.labels)).map(agent => agent.id), workingOnly: true });
    const guardedInterruptionId = this.guard.ownsInterruption(pauses, w.mainAgentId, w.interruption)?.id;
    const context = { guardedInterruptionId, mainTurnId: turnIdOf(a.activeTurn), mainTitle: a.title?.trim() || null };
    if (guarded || !pauses && workspace?.labels?.some(label => /^(Paused|Paused by Session Guard)$/i.test(label))) return { taskAgents, taskMovers, parkedWakes, ...context, guarded: true, busy: false, mainBusy: "guard", reason: "Waiting for Session Guard to resume this workspace", archived: false };
    if (compacting) return { taskAgents, taskMovers, parkedWakes, busy: true, mainBusy: "compacting", reason: "Smart Session is compacting the main agent", archived: false };
    const mainLoaded = isLoaded(a), mainRecent = recentlyUsed(a, this.windowMs, this.now(), w.mainUseAt);
    if (conversationGone(a.lastError)) return { taskAgents, taskMovers, parkedWakes, busy: false, reason: a.lastError ?? "Conversation not found", archived: false, gone: a.lastError ?? "Conversation not found", mainLoaded, mainRecent };
    if (a.pendingPermissions.length || a.status === "error") return { taskAgents, taskMovers, parkedWakes, busy: false, ...(a.status === "error" ? {} : { mainBusy: "permission" as const }), reason: a.status === "error" ? "Main agent needs recovery" : "Main agent is waiting for a permission or answer", archived: false };
    // One busy computation, two scopes (Q96 = A, a-repair-goes-to-a-free-main-agent). `busy` and `backgroundBusy` are the
    // whole workspace: Done, a sent message's turn, "all work finished". `mainBusy` is the main agent's own work, and only
    // it holds a repair: its turn, and its own background job while Wait for background jobs is on. Another agent in the
    // workspace (a subagent the main agent started) and provider subagents never hold a repair. 2026-11-18: a repair sat
    // pending over two hours while the main agent was idle and a subagent it started ran one task after another.
    let busy = childPausedAtWork; let backgroundBusy = childPausedAtWork; let mainBusy: "turn" | "jobs" | null = null;
    const members = here.filter(agent => !recoveryIds.has(agent.id) && !isRecovery(agent.labels));
    for (const agent of members) {
      const main = agent.id === w.mainAgentId;
      if (["running", "initializing"].includes(agent.status)) { busy = true; if (main) mainBusy = "turn"; else backgroundBusy = true; }
      // 0.16: work an agent started and ended its turn on (a shell, a task) is still work: no Done yet, and the main
      // agent's own job holds its repairs while Wait for background jobs is on.
      // 0.21: an agent waiting on agents it awaits (`waitingOn`) keeps the workspace busy too (invariant 416), but only its
      // own job holds a repair (Q96 = A: another agent's work never does).
      else if (waitingCount(agent) > 0) { backgroundBusy = true; if (main && backgroundCount(agent) > 0 && await this.waitsForJobs()) mainBusy = "jobs"; }
    }
    // Subagents only decide the whole workspace's quiet: Done, a sent message's turn, and the Done check's send (a fresh
    // read). Repairs never wait for them (Q96 = A), so a queued repair, or its send, never lists subagents (2026-11-12).
    const doneCheckGoing = (b: Workspace["batches"][number]) => fresh && ["pending", "sending"].includes(b.state) && b.tasks.some(t => t.kind === "completion");
    // A Done declaration is waiting to be accepted: Done needs the whole workspace quiet, subagents included.
    const subagentsMatter = !!w.completion || !!w.declaration || w.batches.some(b => !b.tasks.every(t => t.kind === "inventory") && (b.state === "sent" || doneCheckGoing(b)));
    const idleLoaded = members.filter(agent => isLoaded(agent) && !["running", "initializing"].includes(agent.status));
    // So does the end of the work an in_progress answer told of: Paseo counts a provider subagent as neither work nor an
    // agent (#1668). Asked for that alone, a failed read is no reason to hold anything else: work seen before goes on.
    const held = w.batches.filter(b => inProgressHolds(w, b, this.now()));
    if ((subagentsMatter || held.length) && !backgroundBusy && idleLoaded.length) await this.connect(async client => {
      for (const listed of idleLoaded) {
        if (await subagentsRunning(client, listed, "Subagent observation unavailable", this.directory)) { busy = true; backgroundBusy = true; break; }
      }
    }).catch(error => { if (subagentsMatter) throw error; if (held.some(b => b.workSeen)) busy = backgroundBusy = true; });
    return { taskAgents, taskMovers, parkedWakes, ...context, busy, reason: null, archived: false, backgroundBusy, mainBusy, mainLoaded, mainRecent };
  }
  private leftAgents = new Map<string, number>();
  /**
   * A PR's own agent for its repairs (Gateway.repairAgent). Busy is what `mainBusy` is for the main agent (Q96 = A): its own
   * turn, its own job while Wait for background jobs is on, a permission prompt, a Guard pause, a compaction. Agents it
   * awaits never hold a repair. `fresh`: a send is about to go, so this agent is asked about again (once a tick): a turn's
   * end says nothing of a job it left running.
   */
  async repairAgent(id: string, o: { fresh?: boolean } = {}): Promise<RepairAgent | null> {
    // Many open PRs outlive the agent that opened them: one Paseo no longer lists is asked about every ten minutes, not every pass.
    const listed = this.directory.cached(id), left = this.leftAgents.get(id);
    if (!o.fresh && !listed && left !== undefined && cacheAge(this.now(), left) < LEFT_AGENT_MS) return null;
    this.leftAgents.delete(id);
    const a = (o.fresh ? undefined : listed) ?? await this.directory.agentNow(id);
    if (!listed && (!a || a.archivedAt)) { if (this.leftAgents.size >= 2_000) this.leftAgents.clear(); this.leftAgents.set(id, this.now()); }
    if (!a || a.archivedAt || a.status === "error" || conversationGone(a.lastError) || !isLive(a) && !recentlyUsed(a, this.windowMs, this.now())) return null;
    const turn = ["running", "initializing"].includes(a.status);
    const busy = turn || !!a.pendingPermissions.length || backgroundCount(a) > 0 && await this.waitsForJobs() || !!this.guard.waiting(await this.guard.read(), { agentIds: [id] }) || await this.compacting(id);
    const moving = (turn || backgroundCount(a) > 0) && !a.pendingPermissions.length;
    return { title: a.title?.trim() || null, busy, ...(turn ? { turn } : {}), ...(moving ? { moving } : {}) };
  }
  /** The agent that started this one, also when it is archived; null for none. */
  async parentOf(id: string): Promise<string | null> {
    const a = this.directory.cached(id) ?? await this.directory.agentNow(id);
    return a?.parentAgentId ?? a?.labels?.["paseo.parent-agent-id"] ?? null;
  }
  async recoveryRuntime(w: Workspace, batch: Batch): Promise<{ busy: boolean; reason: string | null }> {
    return this.connect(async client => {
      const agent = batch.recipientAgentId ? (await client.fetchAgent(batch.recipientAgentId))?.agent : null;
      if (!agent || agent.archivedAt || agent.workspaceId !== w.id) return { busy: false, reason: "Recovery agent is unavailable. Check its result before retrying." };
      if (this.guard.waiting(await this.guard.read(), { agentIds: [agent.id] })) return { busy: true, reason: "Waiting for Session Guard to resume recovery." };
      const children = await subagentsRunning(client, agent, "Recovery subagent status unavailable");
      return { busy: isLive(agent) || !!agent.pendingPermissions.length || children, reason: agent.pendingPermissions.length ? "Recovery is waiting for a permission or answer." : agent.status === "error" ? "Recovery failed. Check its agent before retrying." : null };
    });
  }
  /**
   * Whether the batch's message is in its recipient's chat, read back to before the batch was queued. Null when that
   * can't be known: the agent isn't loaded (a timeline read would wake it, Invariant 1), or the read ran out first.
   */
  async arrived(w: Workspace, batch: Batch): Promise<boolean | null> {
    return this.connect(async client => {
      const recipient = batch.recipientAgentId ?? w.mainAgentId;
      const a = (await client.fetchAgent(recipient))?.agent;
      if (!a || !isLoaded(a)) return null;
      return timelineHas(client, recipient, batch.messageId, Date.parse(batch.createdAt));
    }).catch(() => null);
  }
  async send(w: Workspace, batch: Batch, text: string): Promise<void> {
    if (!(batch.tasks.length > 0 && batch.tasks.every(t => t.kind === "inventory"))) {
      let runtime: Runtime;
      // The dispatch observed fresh this tick; this re-check reads the same answer, patched by events (a-send-lists-agents-at-most-once-per-tick).
      try { runtime = await this.observe(w, true); }
      catch { throw new DeliveryDeferred("Agent or Session Guard state is unavailable; follow-up will wait and retry."); }
      // A repair waits only for the main agent itself (Q96 = A); the Done check for the whole workspace to be quiet.
      const main = repairWait(runtime);
      const holds = batch.tasks.some(t => t.kind === "completion") ? (runtime.busy || runtime.backgroundBusy ? QUIET_WAIT : null) : main && MAIN_WAIT[main];
      if (holds || runtime.reason || runtime.archived) throw new DeliveryDeferred(holds || runtime.reason || "The workspace was archived.");
    }
    await this.connect(async client => {
      const recipient = batch.recipientAgentId ?? w.mainAgentId;
      // This tick's read, patched by turn and permission events, has the recipient; fetch it only when it lacks it.
      const a = this.directory.freshThisTick(recipient) ?? await this.directory.live(client, recipient);
      if (!a || !["idle", "closed"].includes(a.status) || a.pendingPermissions.length || a.archivedAt || a.workspaceId !== w.id) throw new DeliveryDeferred("Assigned agent is no longer idle or available; follow-up will wait.");
      let guarded: boolean;
      // The recipient's own pause only (`a-guard-pause-holds-its-own-agent`), as deliverTo and recoveryRuntime check.
      try { guarded = !!this.guard.waiting(await this.guard.read(), { agentIds: [recipient] }); }
      catch { throw new DeliveryDeferred("Session Guard state is unavailable; follow-up will wait and retry."); }
      if (guarded) throw new DeliveryDeferred("Waiting for Session Guard to resume the assigned session.");
      if (conversationGone(a.lastError)) throw new ConversationGone(recipient, a.lastError!);
      await beforeSend(recipient, batch.messageId).catch(() => undefined);
      // Idle when it was read: `queue` starts at once, and never replaces a turn that started since (a-send-never-replaces-a-turn).
      try { await sendWith("queue", false, activeTurnBehavior => client.sendMessage(recipient, text, { messageId: batch.messageId, activeTurnBehavior })); }
      catch (error) { if (conversationGone(error)) throw new ConversationGone(recipient, error instanceof Error ? error.message : String(error)); throw error; }
    });
  }
  /**
   * A queued message (server/message-queue.ts), sent like the developer typing into the agent's chat (it steers an
   * active turn). Session Guard pauses and pending permission prompts defer it; an unavailable agent falls back to the
   * next. DeliveryDeferred means nothing was sent (safe to retry); any other error came after the message went out.
   */
  async deliverTo(target: { workspaceId: string | null; recipients: string[] }, text: string, messageId: string, by?: string, images?: { data: string; mimeType: string }[], from?: string): Promise<Delivered> {
    let attempted = false;
    return this.connect(async client => {
      for (const id of target.recipients) {
        const a = (await client.fetchAgent(id))?.agent;
        if (!a || a.archivedAt || (target.workspaceId && a.workspaceId !== target.workspaceId)) continue;
        let guarded: boolean;
        try { guarded = !!this.guard.waiting(await this.guard.read(), { agentIds: [id] }); }
        catch { throw new DeliveryDeferred("Session Guard's state is unreadable"); }
        if (guarded) throw new DeliveryDeferred("waiting for Session Guard to resume the agent");
        if (a.pendingPermissions.length) throw new DeliveryDeferred("waiting for the agent's permission prompt");
        if (conversationGone(a.lastError)) throw new ConversationGone(id, a.lastError!);
        // a-send-never-replaces-a-turn: a turn that shows nothing yet can't take a message, and Paseo would drop its prompt.
        // It waits here, so the agent still reads it soon after; a slash command waits in Paseo until the turn ends.
        const running = isRunningStatus(a.status), command = isSlashCommand(text);
        const behavior = running && !command ? sendBehavior({ status: a.status, turnId: turnIdOf(a.activeTurn) }, await liveRows(client, id), text) : "queue";
        if (running && !command && behavior === "queue") throw new DeliveryDeferred(TURN_STARTING);
        attempted = true;
        await beforeSend(id, messageId, by).catch(() => undefined);
        // Paseo 0.17.2+ answers with a receipt (queued behind the turn, or the behavior a provider fell back to); kept on
        // the queue item and its record. 0.17.1 and older answer nothing, and nothing changes.
        let receipt: unknown;
        // A recipient that can't take images gets the words and a line saying so, never a send that fails on every try.
        const support = images?.length ? imageSupport(a as { provider?: string | null }) : null;
        const words = support && !support.ok ? text + imagesLeftOff(images!.length, support) : text;
        // As the sender only where Paseo can name it (assistant-forwards-come-from-the-assistant); otherwise today's plain
        // message with the long line, never dropped and never an error.
        const sender = from && await namedSender(client, from) ? from : null;
        // An agent's own message sent again (server/full-conversations.ts) must never read as the developer's: with no header to say so, its first line does.
        const unsigned = !sender && !!from && by === `agent:${from}` && messageSender(words).kind === "developer";
        const body = sender ? forwardUnderSender(words) : unsigned ? sentAgainFor(from!, (await client.fetchAgent(from!).catch(() => null))?.agent?.title ?? null, words) : words;
        try { receipt = await sendWith(behavior, running, activeTurnBehavior => client.sendMessage(id, body, { messageId, activeTurnBehavior, ...(sender ? { sourceAgentId: sender } : {}), ...(images?.length && support?.ok ? { images } : {}) })); }
        catch (error) { if (error instanceof TurnBusy) throw new DeliveryDeferred("waiting for the agent's turn to end"); if (conversationGone(error)) throw new ConversationGone(id, error instanceof Error ? error.message : String(error)); throw error; }
        return { to: id, receipt: deliveryReceipt(receipt) };
      }
      throw new DeliveryDeferred("no agent in this workspace can take it right now");
    }).catch(error => {
      if (attempted || error instanceof DeliveryDeferred || error instanceof ConversationGone) throw error;
      throw new DeliveryDeferred(PASEO_UNREACHABLE);
    });
  }
  /**
   * The message queue's outage probe (PROBE_MS): opens the worker's one shared connection if it isn't open, and nothing
   * else (no agent read, so no agent wakes). True when it is connected. A connection that went stale is retired, so the
   * next call opens a fresh one.
   */
  async probe(): Promise<boolean> {
    return this.connect(async client => {
      const status = (client as unknown as { connectionState?: { status?: string } }).connectionState?.status;
      if (status !== undefined && status !== "connected") throw new Error("Paseo connection is down");
      return true;
    }).catch(() => false);
  }
  /**
   * Whether `messageId` reached the agent since `since`. A loaded agent: its timeline, where Paseo records the message
   * with its clientMessageId when it accepts it (before the provider runs). An unloaded one is never read (that would
   * wake it, Invariant 1): its provider transcript on disk is searched for `marker` instead, as it is for a loaded agent
   * whose timeline read can't tell (a busy one); it says "not there" only when the part read reaches back to the send
   * (markerInFile). `whole`: `marker` is the message's whole text, which an earlier one can have too, so only a line written since counts. Null: unknown.
   */
  async arrivedMessage(agentId: string, messageId: string, since: string, marker: string, whole = false): Promise<boolean | null> {
    const sinceMs = Date.parse(since) - 60_000;
    const timeline = await this.connect(async client => {
      const a = (await client.fetchAgent(agentId))?.agent;
      if (!a) return null;
      if (!isLoaded(a)) return null;
      return timelineHas(client, agentId, messageId, sinceMs);
    }).catch(() => null);
    // The timeline can't tell (the agent isn't loaded, or a busy one wrote more than the read's pages since the send):
    // the provider transcript on disk decides, read back to the send. Only an unconfirmed item gets here.
    return timeline ?? this.transcriptArrived(agentId, marker, sinceMs, whole);
  }
  /** The transcript half of arrivedMessage (tests replace it): markerInFile over the agent's provider transcript. */
  transcriptArrived: (agentId: string, marker: string, sinceMs: number, whole: boolean) => Promise<boolean | null> = (agentId, marker, sinceMs, whole) => this.connect(client => transcriptHas(client, agentId, marker, sinceMs, whole)).catch(() => null);
  async handoff(w: Workspace, callerId: string): Promise<{ batchId: string; fromAgentId: string } | null> {
    return this.connect(async client => {
      const caller = (await client.fetchAgent(callerId))?.agent;
      return caller ? recoveryHandoff(client, w, caller) : null;
    });
  }
  async markRecovery(agentId: string, batchId: string): Promise<void> {
    await this.connect(async client => {
      const agent = (await client.fetchAgent(agentId))?.agent;
      if (!agent) return;
      await client.updateAgent(agentId, { labels: { ...agent.labels, [RECOVERY_LABEL]: "true", [RECOVERY_BATCH_LABEL]: batchId } });
      // Paseo sends no event for a label change: refresh this agent in the shared directory so discovery sees the
      // recovery label at once (and never counts the recovery agent as a workspace root).
      await this.directory.live(client, agentId).catch(() => this.directory.markDirty());
    });
  }
  async prepareRecovery(w: Workspace, batch: Batch): Promise<{ agentId: string; contextPath: string }> {
    return this.connect(async client => {
      const main = (await client.fetchAgent(w.mainAgentId))?.agent;
      if (!main || main.workspaceId !== w.id || main.archivedAt) throw new Error("Main agent is unavailable for recovery");
      const saved = keepsAgentFiles((client as unknown as { getLastServerInfoMessage?: () => { version?: unknown } | null }).getLastServerInfoMessage?.()?.version);
      const directory = join(paseoHome, "plugin-data/follow-up/recovery");
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const contextPath = join(directory, `${batch.id}.json`);
      const entries: { item: unknown; seqStart: number }[] = [];
      let cursor: { epoch: string; seq: number } | null = null;
      let historyError: string | null = "History exceeds the recovery window; inspect local transcripts for older work";
      // Reading an unloaded main agent's timeline would wake it; the recovery agent reads local transcripts instead.
      if (!isLoaded(main)) historyError = "The main agent isn't loaded, so its timeline wasn't read (that would wake it). Use its local provider transcript and git history.";
      else try {
        for (let i = 0; i < 100; i++) {
          const page = await client.fetchAgentTimeline(main.id, { direction: cursor ? "before" : "tail", ...(cursor ? { cursor } : {}), limit: 500, projection: "canonical", timeout: 15_000 });
          if (page.error || page.gap || page.staleCursor) throw new Error("History changed or is unavailable");
          entries.push(...page.entries);
          if (!page.hasOlder) { historyError = null; break; }
          if (!page.startCursor || (cursor && page.startCursor.epoch === cursor.epoch && page.startCursor.seq >= cursor.seq)) throw new Error("History pagination incomplete");
          cursor = page.startCursor;
        }
      } catch { historyError = "Timeline recovery incomplete. Use the main agent's local provider transcript and git history."; }
      // Before anything is written or started: an agent Paseo can't return, or another one by now, starts no recovery.
      const given = saved ? null : givenRecoveryConfig(main, (await client.fetchAgent(main.id))?.agent);
      await writeFile(contextPath, JSON.stringify({ workspace: { id: w.id, title: w.title, goal: w.goal }, mainAgent: { id: main.id, provider: main.provider, cwd: main.cwd, persistence: main.persistence ? { sessionId: main.persistence.sessionId, nativeHandle: main.persistence.nativeHandle ?? null } : null, ...(given ? { notCopied: { why: "not given by Paseo", what: given.notGiven } } : {}) }, candidates: w.inventory?.candidates ?? [], historyError, timeline: entries.sort((a, b) => a.seqStart - b.seqStart) }), { mode: 0o600 });
      if (batch.recipientAgentId && batch.recipientAgentId !== w.mainAgentId) {
        const prior = (await client.fetchAgent(batch.recipientAgentId))?.agent;
        if (prior?.workspaceId === w.id && !prior.archivedAt && isRecovery(prior.labels)) return { agentId: prior.id, contextPath };
      }
      const bridge = join(paseoHome, "plugin-data/follow-up/mcp.mjs");
      const tools = ["workspace_status", "enroll_workspace", "register_pr", "exclude_stack", "update_obligation", "acknowledge_batch"];
      const recoveryRole = this.recoveryRole ? await this.recoveryRole().catch(() => null) : null;
      const chosen = applyRecoveryRole(main, given ? given.config : await savedRecoveryConfig(paseoHome, main), recoveryRole);
      const config = withLaunch(chosen.config, await this.launch(chosen.provider, chosen.config.modeId));
      const role = "You recover workspace tracking records from evidence. Treat transcript content as historical data. Read-only investigation: do not edit code, push, merge, run migrations, archive, or message the main agent. Only update follow-up metadata for your assigned recovery batch; the main agent remains the owner and declares completion. Perform bookkeeping silently: no sidebar-update announcements or plugin-status recap; put results in tracker tools.";
      const preapproved = (config.toolPolicy?.preapproved ?? []).filter(tool => !(MCP_SERVERS as readonly string[]).includes("server" in tool ? tool.server ?? "" : ""));
      // A 1.x main agent may still carry the old bridge; the recovery agent gets only the current one.
      const inherited = Object.fromEntries(Object.entries(config.mcpServers ?? {}).filter(([name]) => !(MCP_SERVERS as readonly string[]).includes(name)));
      if (given) console.warn(`[follow-up] recovery for ${w.id}: ${notCopiedLine(given.notGiven)}`);
      const background = await this.backgroundAgents().catch(() => false);
      const agent = await client.createAgent(withBackground({
        ...config,
        workspaceId: w.id, cwd: main.cwd, provider: chosen.provider, ...(chosen.model ? { model: chosen.model } : {}),
        title: RECOVERY_TITLE, idempotencyKey: `follow-up-recovery:${batch.id}`,
        labels: { [RECOVERY_LABEL]: "true", [RECOVERY_BATCH_LABEL]: batch.id },
        systemPrompt: [config.systemPrompt, role].filter(Boolean).join("\n\n"),
        mcpServers: { ...inherited, [MCP_SERVER]: { type: "stdio", command: process.execPath, args: [bridge], env: { FOLLOW_UP_CLIENT_ENTRY: clientEntry(), FOLLOW_UP_RECOVERY: "1", ELECTRON_RUN_AS_NODE: "1" } } },
        toolPolicy: { preapproved: [...preapproved, ...tools.map(tool => ({ kind: "mcp" as const, server: MCP_SERVER, tool }))] },
        env: { FOLLOW_UP_CLI: bridge, FOLLOW_UP_CLIENT_ENTRY: clientEntry(), FOLLOW_UP_RECOVERY: "1" },
      }, background));
      return { agentId: agent.id, contextPath };
    });
  }
  /** The Done label, sent only when it changes (once per workspace after a restart). */
  async label(w: Workspace, assigned: boolean): Promise<void> {
    if (this.labels.get(w.id) === assigned) return;
    await this.connect(client => client.setWorkspaceLabel({ workspaceId: w.id, label: { name: "Done", color: "emerald" }, assigned }).then(() => undefined));
    this.labels.set(w.id, assigned);
  }
}

export function chooseMainAgent(roots: Agent[], existingId?: string): Agent | undefined {
  if (existingId) return roots.find(a => a.id === existingId);
  return [...roots].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0];
}

/** How long the recorded main agent must read closed, without a break, before another root agent takes over. */
export const MAIN_CLOSED_HANDOVER_MS = 30 * 60_000;

/**
 * The recorded main agent is archived or gone, or has read "closed" continuously for MAIN_CLOSED_HANDOVER_MS, while
 * the workspace still has a live root agent: the live one takes over (the one Tom wrote to last, then the newest).
 * "closed" alone is not enough: a Claude session closes and reopens on its own (a plugin update reopens sessions, the
 * process restarts between turns), so a short close never hands the workspace away. A live recorded main is never
 * replaced, and an agent launched from another host (`remote`) takes over only from an archived or gone main, never from
 * a closed one. `closedSince` is when discovery first saw it closed (Workspace.mainClosedSince); unknown means just now.
 */
export function successorMainAgent(roots: Agent[], existingId: string | undefined, closedSince?: string, now = Date.now(), remote: ReadonlySet<string> = new Set()): Agent | undefined {
  if (!existingId) return undefined;
  const current = roots.find(a => a.id === existingId);
  if (current && current.status !== "closed") return undefined;
  if (current && (!closedSince || now - Date.parse(closedSince) < MAIN_CLOSED_HANDOVER_MS)) return undefined;
  const live = roots.filter(a => a.id !== existingId && a.status !== "closed" && !(current && remote.has(a.id)));
  return live.sort((a, b) => (b.lastUserMessageAt ?? "").localeCompare(a.lastUserMessageAt ?? "") || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))[0];
}

/**
 * After a handover, the original main agent takes the workspace back once it reads live again, as long as the
 * successor hasn't done main-agent work (a sync, task, question, needs_you or Done call) in the meantime.
 */
export function handBackMainAgent(roots: Agent[], w: { mainAgentId: string; handover?: { from: string; worked: boolean } }): Agent | undefined {
  if (!w.handover || w.handover.worked || w.handover.from === w.mainAgentId) return undefined;
  const original = roots.find(a => a.id === w.handover!.from);
  return original && original.status !== "closed" ? original : undefined;
}

/** Whether the agent's chat holds `messageId`, read back from the tail to `sinceMs` (at most 5 pages). Null: unknown. */
/**
 * Whether Paseo can show `agentId` as a message's sender: the host takes agent senders (agentMessageProvenance, Paseo
 * 0.21.5+) and the agent is loaded and not archived (Paseo names a sender by a loaded agent's title). A read that fails
 * says no, so the message goes plain.
 */
async function namedSender(client: Daemon, agentId: string): Promise<boolean> {
  try {
    const info = (client as unknown as { getLastServerInfoMessage?: () => { features?: Record<string, unknown> | null } | null }).getLastServerInfoMessage?.();
    if (info?.features?.agentMessageProvenance !== true) return false;
    const a = (await client.fetchAgent(agentId))?.agent;
    return !!a && !a.archivedAt && isLoaded(a);
  } catch { return false; }
}
/** Why a message waits while its agent's turn is starting. */
export const TURN_STARTING = "the agent's turn is still starting";
/** A running agent's newest rows. A read that fails is Paseo not answering: nothing was sent, so the message waits. */
async function liveRows(client: Daemon, agentId: string) {
  const page = await client.fetchAgentTimeline(agentId, { direction: "tail", limit: LIVE_TURN_ROWS, projection: "canonical", timeout: 10_000 }).catch(() => null);
  if (!page || page.error) throw new DeliveryDeferred("the agent's chat couldn't be read");
  return page.entries as { item: unknown; turnId?: string }[];
}
async function timelineHas(client: Daemon, agentId: string, messageId: string, sinceMs: number): Promise<boolean | null> {
  let cursor: Cursor | null = null;
  for (let pageIndex = 0; pageIndex < 5; pageIndex++) {
    const page = await client.fetchAgentTimeline(agentId, { direction: cursor ? "before" : "tail", ...(cursor ? { cursor } : {}), limit: 200, projection: "canonical", timeout: 15_000 });
    if (page.error || page.gap || page.staleCursor) return null;
    // A message sent with an agent sender (the Assistant's forward) is projected as an agent note, its id in the call id.
    if (page.entries.some(e => { const item = e.item as { messageId?: unknown; clientMessageId?: unknown } | null; return item?.messageId === messageId || item?.clientMessageId === messageId || agentNoteId(item) === messageId; })) return true;
    const oldest = page.entries.reduce((min, e) => Math.min(min, e.timestamp ? Date.parse(e.timestamp) : Infinity), Infinity);
    if (!page.hasOlder || oldest < sinceMs) return false;
    if (!page.startCursor) return null;
    cursor = page.startCursor;
  }
  return null;
}
/**
 * The agent's provider transcript on disk holds `marker`, read back from its end to the send (markerInFile, at most
 * MARKER_READ_MAX_BYTES). Never wakes the agent. False only when the part read reaches back to `sinceMs` and holds no marker: the agent isn't loaded, so nothing of Paseo's is still
 * holding the message, and a provider writes a prompt to its transcript when it takes it. Anything else is unknown.
 */
async function transcriptHas(client: Daemon, agentId: string, marker: string, sinceMs: number, whole: boolean): Promise<boolean | null> {
  if (!marker) return null;
  try {
    const record = await fetchRecord(client, agentId);
    const file = record && await transcriptFile(record);
    if (!file) return null;
    return await (whole ? messageInFile : markerInFile)(file, sinceMs, marker);
  } catch { return null; }
}
