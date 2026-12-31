import { join } from "node:path";
import { withDaemon, type Agent } from "./daemon";
import { BACKSTOP_REFRESH_MS, DaemonDirectory, allAgents } from "./directory";
import { cacheAge } from "../shared/cache-age";
import type { AgentInfo, Directory } from "./inbox";
import { isLoaded, liveStatus, waitingCount } from "./agent-load";
import { isBackgroundAgent, isRowless } from "./background-agents";
import { lookBack, readTurn, TurnTimeline } from "./turn-timeline";
import { chatTail } from "./chat-tail";
import { withDeadline } from "./delivery";
import { localServerId } from "./workspace-agent";

type Snapshot = Agent & { updatedAt?: string; parentAgentId?: string | null; requiresAttention?: boolean; attentionReason?: string | null; attentionTimestamp?: string | null };
/** `listed`: read from the shared rows, which hold a background agent only as a followed workspace's main agent. One that
 * is a helper by its label alone is no helper there: the developer works with it, so its own turns count. */
const info = (a: Snapshot, listed: boolean): AgentInfo => ({
  id: a.id, workspaceId: a.workspaceId ?? null, parentAgentId: a.parentAgentId ?? a.labels?.["paseo.parent-agent-id"] ?? null,
  // A re-import can leave labels for a different parent. Never attach its host to the current parent.
  parentServerId: a.parentAgentId && a.labels?.["paseo.parent-agent-id"] && a.parentAgentId !== a.labels["paseo.parent-agent-id"]
    ? null : a.labels?.["paseo.parent-server-id"] ?? null,
  title: a.title ?? null, status: liveStatus(a), archivedAt: a.archivedAt ?? null, updatedAt: a.updatedAt ?? null,
  lastUserMessageAt: a.lastUserMessageAt ?? null, requiresAttention: !!a.requiresAttention, attentionReason: a.attentionReason ?? null,
  attentionTimestamp: a.attentionTimestamp ?? null, createdAt: a.createdAt ?? null, ...(a.background === true || !listed && isBackgroundAgent(a) ? { background: true, ...(listed ? { listed } : {}) } : {}),
  ...(waitingCount(a) ? { backgroundWork: waitingCount(a) } : {}),
  pendingPermissionIds: Array.isArray(a.pendingPermissions) ? a.pendingPermissions.flatMap(p => typeof (p as { id?: unknown })?.id === "string" ? [(p as { id: string }).id] : []) : null,
});

/**
 * The daemon as the inbox sees it: the shared directory (see DaemonDirectory), so Home, the panel and the inbox
 * loop never list agents or workspaces on their own.
 */
export { TURN_PAGE, TURN_READ_CAP } from "./turn-timeline";
/** How long the engine's and the inbox's handlers of one turn end share the read (they run on the same event). */
const TURN_READ_SHARE_MS = 10_000;
/** How long an alert or the list waits for a parent the agent list lacks. Unanswered, the child stands on its own. */
export const PARENT_LOOKUP_MS = 2_000;

export function daemonDirectory(shared: DaemonDirectory = new DaemonDirectory(), connect: typeof withDaemon = withDaemon, timeline = new TurnTimeline(), now = Date.now, parentMs = PARENT_LOOKUP_MS): Directory & { tailToStart(id: string, limit: number): Promise<{ items: unknown[]; start: boolean }> } {
  const turnReads = new Map<string, Promise<unknown[]>>();
  // A parent missing from the list might be archived or a helper here, or run on another host. Its one local lookup is
  // kept as long as the list itself can be old, so refreshing the inbox doesn't ask about every remote parent again. An
  // agent the rows can carry (live, no helper) is kept there alone, which is read first and where an archive reaches it.
  // Every list drops the ones past their time.
  const parents = new Map<string, { at: number; read: Promise<AgentInfo | null>; archivedAt?: string | null }>();
  // The rows and the archived memo hold no helper but a followed workspace's main agent, which is read there first. Any
  // other's archive or next turn reaches the kept answer here.
  shared.onArchiveMoved = (id, archivedAt) => { const kept = parents.get(id); if (kept) kept.archivedAt = archivedAt; };
  const forgetParents = () => { for (const [id, p] of parents) if (cacheAge(now(), p.at) >= BACKSTOP_REFRESH_MS) parents.delete(id); };
  const all = async () => {
    const rows = await shared.read();
    forgetParents();
    return { agents: allAgents(rows).map(row => info(row.agent as Snapshot, true)), workspaces: [...rows.workspaces, ...rows.background ?? []].filter(w => !w.archivingAt).map(w => ({ id: w.id, name: w.name })) };
  };
  const inTime = <T>(work: Promise<T>) => withDeadline(work, parentMs, "Paseo didn't answer about a parent agent in time");
  const find = async (id: string, purpose?: "parent"): Promise<AgentInfo | null> => {
    const rows = await shared.read().catch(() => null);
    const known = shared.cached(id);
    if (known) return info(known as Snapshot, true);
    const fetch = () => connect(async client => { const agent = await shared.live(client, id); return agent ? info(agent as Snapshot, !!shared.cached(id)) : null; });
    if (purpose !== "parent" || !rows) return fetch();
    forgetParents();
    const kept = parents.get(id);
    if (kept) {
      const agent = await kept.read;
      // A followed workspace's main agent is kept as any other archived parent (below): once it runs it may be in the rows
      // again, or not followed any more. One looked up before it was that is asked again.
      if (agent?.background && !agent.listed) { if (!shared.followsMain(id)) return kept.archivedAt === undefined ? agent : { ...agent, archivedAt: kept.archivedAt }; }
      // An archived parent that ran since is live again: the directory forgets its archive at the turn's start.
      else if (!agent?.archivedAt || shared.withArchived([id], []).length) return agent;
      if (parents.get(id) === kept) parents.delete(id);
      return find(id, purpose);
    }
    // Counted from the request, not from each caller: a hung parent holds its children up once, together. The late
    // answer replaces the timeout, and a failed request is asked again: it says nothing about where the parent is.
    const read = fetch();
    const entry = { at: now(), read: inTime(read) };
    parents.set(id, entry);
    const forget = () => { if (parents.get(id) === entry) parents.delete(id); };
    read.then(a => { if (a && !isRowless(a) && !a.archivedAt) forget(); else entry.read = read; }, forget);
    return entry.read;
  };
  return {
    serverId: localServerId,
    agents: async () => (await all()).agents,
    workspaces: async () => (await all()).workspaces,
    followsMain: id => shared.followsMain(id),
    status(id) { const known = shared.cached(id); return known ? liveStatus(known as Snapshot) : null; },
    // The whole parent lookup is bounded, the agent list it reads first included. A parent the last list had answers
    // from there once time is up: lifecycle events patch that row (an archive too).
    agent: (id, purpose) => purpose !== "parent" ? find(id) : inTime(find(id, purpose)).catch(error => {
      const known = shared.cached(id);
      if (!known) throw error;
      return info(known as Snapshot, true);
    }),
    turnItems(id, turnId) {
      const key = `${id}:${turnId ?? ""}`;
      const known = turnReads.get(key);
      if (known) return known;
      const read = connect(async client => {
        const agent = shared.cached(id) ?? (await client.fetchAgent(id))?.agent;
        if (!isLoaded(agent)) return [];
        // The turn since its start's read, from the agent's cursor (a-turn-s-timeline-is-read-once, turn-timeline.ts).
        return timeline.ended(client, id, turnId);
      });
      turnReads.set(key, read);
      const forget = () => setTimeout(() => turnReads.delete(key), TURN_READ_SHARE_MS).unref?.();
      read.then(forget, forget);
      return read;
    },
    async turnStart(id) {
      return connect(async client => {
        // Called from the turn start hook: the directory row answers whether the agent is loaded (never wake one).
        const agent = shared.cached(id) ?? (await client.fetchAgent(id))?.agent;
        if (!isLoaded(agent)) return [];
        return timeline.started(client, id);
      });
    },
    joined: id => timeline.takeJoined(id),
    async lookBack(id, o) {
      return connect(async client => {
        // Never wake one that isn't loaded. Off a turn (after a restart) the cached row may predate an unload: ask Paseo.
        const agent = o.turnId ? shared.cached(id) ?? (await client.fetchAgent(id))?.agent : await shared.live(client, id);
        return isLoaded(agent) ? lookBack(client, id, o) : null;
      });
    },
    async turnAgain(id, turnId) {
      return connect(async client => isLoaded(await shared.live(client, id)) ? readTurn(client, id, turnId) : []);
    },
    async tail(id, limit) {
      return connect(async client => {
        // Called from turn hooks, so the agent is normally live. Never wake one that isn't. The directory row, patched
        // by the turn event that called this, answers without a fetch_agent per turn (a-send-lists-agents-at-most-once-per-tick).
        const agent = shared.cached(id) ?? (await client.fetchAgent(id))?.agent;
        if (!isLoaded(agent)) return [];
        const page = await client.fetchAgentTimeline(id, { direction: "tail", limit, projection: "canonical", timeout: 10_000 });
        return [...page.entries].sort((a, b) => a.seqStart - b.seqStart).map(e => e.item);
      });
    },
    async tailToStart(id, limit) {
      return connect(async client => {
        const agent = shared.cached(id) ?? (await client.fetchAgent(id))?.agent;
        if (!isLoaded(agent)) return { items: [], start: false };
        const { entries, start } = await chatTail(options => client.fetchAgentTimeline(id, { ...options, timeout: 10_000 }), limit);
        return { items: entries.map(e => e.item), start };
      });
    },
    async liveTail(id, limit) {
      return connect(async client => {
        // Called off a turn (a pass's background read), so the cached row may predate an unload: ask Paseo now and
        // never read the timeline of an agent that isn't loaded (invariant 1; DaemonDirectory.live).
        const agent = await shared.live(client, id);
        if (!isLoaded(agent)) return [];
        const page = await client.fetchAgentTimeline(id, { direction: "tail", limit, projection: "canonical", timeout: 10_000 });
        return [...page.entries].sort((a, b) => a.seqStart - b.seqStart).map(e => e.item);
      });
    },
    async clearAttention(ids) { await connect(async client => { await client.clearAgentAttention?.(ids); }); },
  };
}

export const guardPath = (paseoHome: string) => join(paseoHome, "plugin-data", "session-guard", "state.json");
