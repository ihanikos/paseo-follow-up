import { endsOnStoppedPrompt, promptNeverChecked } from "../shared/stopped-prompt";
import type { Project } from "../shared/settings";
import { pages, withDaemon, type Agent, type Daemon } from "./daemon";
import { isBackgroundAgent } from "./background-agents";
import { isLoaded } from "./agent-load";
import { cacheAge } from "../shared/cache-age";
import { TICK_MS } from "../shared/poll";

/** A row of Paseo's workspace list. fetch_workspaces carries more (git and GitHub runtime) for the Overseer. */
export type WorkspaceRow = { id: string; name: string; projectId?: string | null; labels?: string[]; archivingAt?: string | null; workspaceKind?: string; gitRuntime?: { isPaseoOwnedWorktree?: boolean } | null; [key: string]: unknown };
export type DirectoryRows = { agents: { agent: Agent }[]; workspaces: WorkspaceRow[]; projects: Project[] };
type HookAgent = { id: string; workspaceId: string | null; parentAgentId?: string | null; provider: string; cwd: string; title: string | null };

/** How often the directory may go back to Paseo: a dirty directory at most once a minute, a clean one every 10 min. */
export const DIRTY_REFRESH_MS = 60_000;
export const BACKSTOP_REFRESH_MS = 600_000;
/** Archived agents the directory remembers across re-reads (Paseo's list leaves them out), least recently used first out. */
export const ARCHIVED_MEMO_MAX = 500;
/** Agents per page of Paseo's agent list. */
const AGENT_PAGE = 100;
/** At most this many ids looked up by one call (the created-items RPC caps its input at 40 too). */
export const LOOKUP_MAX = 40;

/**
 * Follow-up's one view of Paseo's agents, workspaces and projects, shared by discovery, runtime observation, the
 * Needs-you inbox, the Overseer and every client RPC.
 *
 * Listing workspaces is expensive for the daemon (each fetch_workspaces reads every workspace's paseo.json through a
 * two-wide pool), so nothing polls it. The directory is read once at start, then kept current from lifecycle events:
 * turns, permissions, archives and creations patch it in place and mark it dirty. A dirty directory re-reads at
 * most once a minute; a clean one re-reads every ten minutes as a backstop for changes no event reports (titles,
 * renames, the daemon unloading an idle agent). Callers that are about to act (a send) ask for fresh agents.
 *
 * A cached snapshot can still say "loaded" after the daemon unloaded an idle agent, so anything that would wake an
 * agent (a timeline or subagent read) re-checks that one agent first: see `live`.
 */
/**
 * The rows without helper agents (background, or a `<plugin>.helper` label: shared/helper-workspaces.ts), after `seen` heard
 * every agent. Paseo's list already leaves background agents out; a helper-labelled one that isn't background leaves
 * here, so no surface lists it (background-only-workspaces-never-list).
 */
function withoutHelpers<T extends { agents: { agent: Agent }[] }>(rows: T, seen: (agents: readonly Agent[]) => void): T {
  seen(rows.agents.map(r => r.agent));
  return rows.agents.some(r => isBackgroundAgent(r.agent)) ? { ...rows, agents: rows.agents.filter(r => !isBackgroundAgent(r.agent)) } : rows;
}

/** a-stopped-prompt-is-not-a-failed-turn: an agent Paseo shows in error over that one line is an idle agent. */
const settleStopped = (agent: Agent): void => {
  if (!promptNeverChecked(agent.lastError)) return;
  const a = agent as Agent & { requiresAttention?: boolean; attentionReason?: string | null };
  a.lastError = null;
  if (a.status === "error") a.status = "idle";
  if (a.attentionReason === "error") { a.requiresAttention = false; a.attentionReason = null; }
};
const markClosed = (agent: Agent): void => { agent.status = "closed"; delete agent.activeTurn; };

export class DaemonDirectory {
  /** Discovery metadata changed; passive consumers can retry work for agents now loaded. */
  onAgentsChanged: () => void = () => {};
  /** A full read of Paseo's workspace list landed (started at `startedAt`): what each workspace carries now. */
  onWorkspacesRead: (workspaces: readonly WorkspaceRow[], startedAt: number) => void = () => {};
  /**
   * Every agent a read saw, helpers included, before helpers leave the rows: the helper-workspace memo
   * (server/helper-workspaces.ts, background-only-workspaces-never-list) learns each workspace's kind from it.
   */
  onAgentsSeen: (agents: readonly Agent[]) => void = () => {};
  /** An agent was archived (when), or its turn started (null), which unarchived it. The rows never hold a helper, so
   * whoever keeps one patches its own copy. */
  onArchiveMoved: (agentId: string, archivedAt: string | null) => void = () => {};
  private rows: (DirectoryRows & { at: number; projectsAt: number }) | null = null;
  /**
   * In-flight reads, joined by every concurrent caller (concurrent-readers-share-one-request): one request per list,
   * whatever the number of readers. 2026-11-14 live: each repository's PR-workflow detection read the project list
   * itself, ~19 project.list requests back to back every 10 minutes.
   */
  private loading: Promise<DirectoryRows> | null = null;
  private loadingProjects: Promise<DirectoryRows> | null = null;
  private loadingAgents: Promise<DirectoryRows> | null = null;
  // Every write goes through the setters, so the pending state (`pending()`) is reported the moment it changes.
  private dirtyFlag = false;
  private staleFlag = false;
  private get dirty(): boolean { return this.dirtyFlag; }
  private set dirty(value: boolean) { this.dirtyFlag = value; this.notePending(); }
  private get projectsStale(): boolean { return this.staleFlag; }
  private set projectsStale(value: boolean) { this.staleFlag = value; this.notePending(); }
  private reported: boolean | null = null;
  /**
   * Called when `pending()` flips (the worker writes it to heartbeat.json's `directory`), so test:scale's drain can
   * start its idle window only once no re-read is owed (the-idle-window-starts-with-a-clean-directory).
   */
  onPending: ((pending: boolean) => void) | null = null;
  /**
   * Archived agents, remembered across re-reads: Paseo's fetch_agents leaves archived agents out, so without this an
   * archived agent a chat card or task line names would read unknown after the next re-read instead of "archived".
   * In memory, bounded (ARCHIVED_MEMO_MAX, LRU), fed by the archive event, by rows that carry archivedAt and by lookups.
   */
  private archived = new Map<string, Agent>();
  /** Ids `lookup` has asked Paseo about: each at most once per worker, including ones Paseo reported gone. */
  private looked = new Set<string>();
  /** Agents Paseo answered it doesn't have (a null fetch_agent, never a failed one), until one is seen again. */
  private gone = new Set<string>();
  isGone(id: string): boolean { return this.gone.has(id) && !this.cached(id); }
  /**
   * The engine's tick (a-send-lists-agents-at-most-once-per-tick). A decision that needs current status (`fresh:
   * "agents"`: a send) re-lists agents at most once per tick, then reads that list, which lifecycle events keep patched.
   * Within that tick a "loaded" row is trusted without a fetch_agent (`trusted`), and each agent's subagents are listed
   * at most once.
   * 2026-11-13: each send listed every agent three times and fetched its recipient. Tick 0 (no engine) memoizes nothing.
   */
  private tick = 0;
  /**
   * The list the agent rows came from: its order, and the tick and time it STARTED, since Paseo may answer from any
   * moment after that. `size`: its rows, helpers included, which is what its pages cost.
   */
  private agentList = { order: 0, tick: -1, at: -Infinity, size: 0 };
  private lists = 0;
  /** Reads of agents in flight, each with the agents that closed or were archived (`archivedDuring`: when, or
   * null for one whose turn started since, which unarchived it) since it started: its answer may predate that. */
  private closedDuring = new Set<Set<string>>();
  private archivedDuring = new Set<Map<string, string | null>>();
  private subagents = new Map<string, { tick: number; running: boolean }>();
  /**
   * An older list never takes an agent off (an-older-list-never-drops-a-contributor): the agents a session open made
   * contributors (index.server.ts), each with the last list asked for by then. A detach sends no event, so any list up
   * to that one may still show the agent as another's child. `appliedList`: the newest list a scan was applied from.
   * In memory only: after a restart the first list decides.
   */
  private joins = new Map<string, { workspaceId: string; order: number }>();
  private appliedList = 0;
  contributorJoined(agentId: string, workspaceId: string): void { this.joins.set(agentId, { workspaceId, order: this.lists }); }
  /** Whether a join still waits for a list asked for after it, for tests. */
  joinsPending(): boolean { return this.joins.size > 0; }
  /**
   * How a scan on these agent rows settles a workspace's contributors when it is applied, which can be long after its
   * list was asked for: `listed`, plus each one `current` still has that joined since. Only the list's own request dates
   * it; events and single-agent reads that patch its rows don't.
   */
  contributorsBy(agents: DirectoryRows["agents"]): (workspaceId: string, listed: string[], current: readonly string[]) => string[] {
    const order = agents === this.rows?.agents ? this.agentList.order : 0;
    return (workspaceId, listed, current) => {
      if (order < this.appliedList) return [...current];
      this.appliedList = order;
      for (const [id, join] of this.joins) if (join.order < order) this.joins.delete(id);
      return [...listed, ...current.filter(id => !listed.includes(id) && this.joins.get(id)?.workspaceId === workspaceId)];
    };
  }
  tickStarted(): void { this.tick++; this.subagents.clear(); }
  /** Whether the agent rows were listed during this engine tick. */
  listedThisTick(): boolean { return this.tick > 0 && this.agentList.tick === this.tick; }
  /** Whether the rows may answer `confirmLoaded`: a list that started this tick, under 15 s ago (a paused engine holds its tick). */
  private trusted(): boolean { return this.listedThisTick() && cacheAge(this.now(), this.agentList.at) < TICK_MS; }
  /** An agent's subagent answer from earlier in this tick, or undefined. */
  subagentsThisTick(id: string): boolean | undefined { const m = this.subagents.get(id); return this.tick > 0 && m?.tick === this.tick ? m.running : undefined; }
  rememberSubagents(id: string, running: boolean): void { if (this.tick > 0) this.subagents.set(id, { tick: this.tick, running }); }
  /** Requests this directory has sent, by daemon request type. For tests and the scale check. */
  readonly requests: Record<string, number> = {};
  constructor(private connect: <T>(work: (client: Daemon) => Promise<T>) => Promise<T> = withDaemon, private now = Date.now) {}

  private count(type: string, n = 1) { this.requests[type] = (this.requests[type] ?? 0) + n; }
  private async list<T>(type: string, fetch: (cursor?: string) => Promise<{ entries: T[]; pageInfo: { hasMore: boolean; nextCursor: string | null } }>): Promise<T[]> {
    return pages(cursor => { this.count(type); return fetch(cursor); });
  }

  /**
   * One read of agents, from its request to its rows landing here. An agent that closed, was archived or ran in between stays so,
   * whatever the answer says: `settle` marks it, called on the answer's agents just before they land.
   */
  private async reading<T>(work: (settle: (agents: readonly { agent: Agent }[]) => void) => Promise<T>): Promise<T> {
    const closed = new Set<string>(); this.closedDuring.add(closed);
    const archived = new Map<string, string | null>(); this.archivedDuring.add(archived);
    try { return await work(agents => { for (const { agent } of agents) { if (closed.has(agent.id)) markClosed(agent); else settleStopped(agent); const at = archived.get(agent.id); if (at !== undefined) agent.archivedAt = at && (agent.archivedAt ?? at); } }); }
    finally { this.closedDuring.delete(closed); this.archivedDuring.delete(archived); }
  }
  /** Every page of Paseo's agent list, with where it stands among the others. */
  private async listed(client: Daemon) {
    const list = { order: ++this.lists, tick: this.tick, at: this.now(), size: 0 };
    const agents = await this.list("fetch_agents_request", cursor => client.fetchAgents({ page: { limit: AGENT_PAGE, ...(cursor ? { cursor } : {}) } }));
    list.size = agents.length;
    return { agents, list };
  }
  /** The agent rows to keep once `list` answered: its own, or the ones here when a list that started later landed first. */
  private newest(agents: { agent: Agent }[], list: typeof this.agentList): { agent: Agent }[] {
    if (this.rows && list.order < this.agentList.order) return this.rows.agents;
    this.agentList = list; return agents;
  }

  /** Something changed that events don't fully describe: re-read on the next read at least a minute after the last. */
  markDirty(): void { this.dirty = true; }

  /** A re-read is owed: never read, dirty (due a minute after the last read) or the project list stale. */
  pending(): boolean { return !this.rows || this.dirtyFlag || this.staleFlag; }
  private notePending(): void {
    const pending = this.pending();
    if (pending === this.reported) return;
    this.reported = pending;
    this.onPending?.(pending);
  }

  /**
   * The cached rows, re-read when due. `fresh: "agents"` re-reads only the agent list (cheap; no paseo.json reads),
   * for a decision that must see current status. `fresh: true` re-reads everything. `force` re-lists agents even when
   * this tick already did: only for a caller whose list lacks an agent it must find (Track; tracking-waits-for-a-new-agent).
   */
  async read(options: { fresh?: boolean | "agents"; force?: boolean } = {}): Promise<DirectoryRows> {
    if (this.loading) { await this.loading.catch(() => undefined); if (!options.fresh) return this.read(); }
    const now = this.now();
    const rows = this.rows;
    const due = !rows || options.fresh === true || cacheAge(now, rows.at) >= BACKSTOP_REFRESH_MS || (this.dirty && cacheAge(now, rows.at) >= DIRTY_REFRESH_MS);
    if (!due && rows && options.fresh === "agents") return this.listedThisTick() && !options.force ? rows : this.refreshAgents(options.force === true);
    if (!due && rows && !this.projectsStale) return rows;
    if (!due && rows) return this.refreshProjects();
    return this.reading(settle => this.readAll(settle));
  }
  private async readAll(settle: (agents: readonly { agent: Agent }[]) => void): Promise<DirectoryRows> {
    const now = this.now();
    let failedProjects = false;
    const loading = this.connect(async client => {
      const [{ agents, list }, workspaces, catalog] = await Promise.all([
        this.listed(client),
        this.list("fetch_workspaces_request", cursor => client.fetchWorkspaces({ page: { limit: 100, ...(cursor ? { cursor } : {}) } }) as Promise<{ entries: WorkspaceRow[]; pageInfo: { hasMore: boolean; nextCursor: string | null } }>),
        // Projects only matter to discovery's defaults; a failed read keeps the last list and retries next time.
        Promise.resolve().then(() => { this.count("project.list.request"); return client.listProjects(); }).then(c => c.projects, () => { failedProjects = true; return this.rows?.projects ?? []; }),
      ]);
      return { agents, workspaces, projects: catalog, list };
    });
    this.loading = loading;
    this.dirty = false; this.projectsStale = false;
    try {
      const { list, ...fresh } = withoutHelpers(await loading, this.onAgentsSeen);
      settle(fresh.agents);
      this.rememberArchived(this.rows?.agents); this.rememberArchived(fresh.agents);
      const at = this.now();
      this.rows = { ...fresh, agents: this.newest(fresh.agents, list), at, projectsAt: at }; this.notePending();
      this.onAgentsChanged();
      this.onWorkspacesRead(fresh.workspaces, now);
      if (failedProjects) this.projectsStale = true;
      return this.rows;
    } catch (error) { this.dirty = true; throw error; }
    finally { if (this.loading === loading) this.loading = null; }
  }

  /**
   * The rows in memory, for background work that reads the lists many times in one pass (Summaries). It never takes the
   * re-read a dirty mark owes: that is the engine tick's (every 15 s), once, after the burst of events that owed it.
   * Taken inside the burst, the events still to come owe a second one (idle-daemon-reads-are-shared). With no rows
   * yet, or rows past the backstop (no tick read them), it reads.
   */
  async recent(): Promise<DirectoryRows> {
    const rows = this.rows;
    return rows && cacheAge(this.now(), rows.at) < BACKSTOP_REFRESH_MS ? rows : this.read();
  }

  /**
   * The agent list alone, once per tick, for a pass about to confirm many agents (Summaries): `confirmLoaded` then
   * trusts it until the next tick, for 15 s at most. Unlike `read({ fresh: "agents" })` it never becomes the full
   * re-read a dirty mark owes. `agentPages`: what it costs in requests.
   */
  async listAgentsNow(): Promise<void> {
    if (this.loading) await this.loading.catch(() => undefined);
    if (this.rows && this.tick > 0 && !this.trusted()) await this.refreshAgents(false);
  }
  agentPages(): number { return Math.max(1, Math.ceil(this.agentList.size / AGENT_PAGE)); }

  /** Joins a list already in flight, except for `force`: that caller needs a list started after it asked. */
  private refreshAgents(force: boolean): Promise<DirectoryRows> {
    if (this.loadingAgents && !force) return this.loadingAgents;
    const loading = this.listAgents().finally(() => { if (this.loadingAgents === loading) this.loadingAgents = null; });
    this.loadingAgents = loading; return loading;
  }
  private listAgents(): Promise<DirectoryRows> { return this.reading(async settle => {
    const { agents, list } = withoutHelpers(await this.connect(client => this.listed(client)), this.onAgentsSeen);
    settle(agents);
    this.rememberArchived(this.rows?.agents); this.rememberArchived(agents);
    if (this.rows) this.rows.agents = this.newest(agents, list);
    this.onAgentsChanged();
    return this.rows!;
  }); }
  private refreshProjects(): Promise<DirectoryRows> {
    if (this.loadingProjects) return this.loadingProjects;
    const loading = (async () => {
      const catalog = await this.connect(client => { this.count("project.list.request"); return client.listProjects(); });
      this.projectsStale = false;
      if (this.rows) { this.rows.projects = catalog.projects; this.rows.projectsAt = this.now(); }
      return this.rows!;
    })().finally(() => { if (this.loadingProjects === loading) this.loadingProjects = null; });
    this.loadingProjects = loading; return loading;
  }

  /** The project list, re-read when older than `maxAgeMs` (Settings opening it), else the cached one. */
  async projects(maxAgeMs = BACKSTOP_REFRESH_MS): Promise<Project[]> {
    const rows = await this.read();
    // Judged by when the projects were listed, not the whole directory: a project re-read doesn't refresh `at`, so this
    // used to re-list on every call once the directory was a minute old.
    if (this.rows && this.now() - this.rows.projectsAt >= maxAgeMs) { this.projectsStale = true; return (await this.read()).projects; }
    return rows.projects;
  }

  /** The cached snapshot of one agent, if the directory has it. */
  /** The rows the engine last read, without waiting or asking the daemon (null before the first read). */
  snapshot(): DirectoryRows | null { return this.rows; }

  private remember(agent: Agent): void {
    if (!agent.archivedAt) return;
    this.archived.delete(agent.id); this.archived.set(agent.id, agent);
    for (const id of this.archived.keys()) { if (this.archived.size <= ARCHIVED_MEMO_MAX) break; this.archived.delete(id); }
  }
  private rememberArchived(rows: readonly { agent: Agent }[] | undefined): void { for (const { agent } of rows ?? []) this.remember(agent); }

  /**
   * `agents` plus the remembered archived agents among `ids` that it lacks, for the surfaces that name a specific agent
   * (created cards, task lines). Everything else reads the plain rows, which hold no archived agent after a re-read.
   */
  withArchived<T extends { id: string }>(ids: readonly string[], agents: readonly T[]): (T | Agent)[] {
    const have = new Set(agents.map(a => a.id));
    const extra = ids.flatMap(id => { const a = this.archived.get(id); if (!a || have.has(id)) return []; this.archived.delete(id); this.archived.set(id, a); return [a]; });
    return extra.length ? [...agents, ...extra] : [...agents];
  }
  /** The rows as they stand (never waits or asks the daemon), plus the remembered archived agents among `ids`. */
  snapshotFor(ids: readonly string[]): DirectoryRows | null {
    const rows = this.rows;
    if (!rows) return null;
    const agents = this.withArchived(ids, rows.agents.map(r => r.agent));
    return agents.length === rows.agents.length ? rows : { ...rows, agents: agents.map(agent => ({ agent: agent as Agent })) };
  }

  /**
   * Asks Paseo about agents a card or task line names that the directory lacks: one fetch_agent each (metadata only:
   * Paseo projects an unloaded agent's stored record and never loads it), at most once per id for this worker's life,
   * including ids Paseo reports gone. On demand only (never on a timer); it never waits the caller, and the answer
   * lands in the rows (a live agent) or the archived memo for the next read. Before the first read it does nothing.
   */
  lookup(ids: readonly string[]): void {
    if (!this.rows) return;
    const missing = [...new Set(ids)].filter(id => !this.looked.has(id) && !this.archived.has(id) && !this.cached(id)).slice(0, LOOKUP_MAX);
    if (!missing.length) return;
    for (const id of missing) this.looked.add(id);
    void this.connect(async client => { for (const id of missing) await this.live(client, id).catch(() => null); }).catch(() => undefined);
  }
  /**
   * One map read (invariant 276, status-never-waits-on-a-cache-ttl): every list that serves an agent's status reads
   * it here, where lifecycle events patch it, so a copy kept for a few seconds never decides running or idle. The index
   * is built once per agent list and dropped wherever the list changes (`reindex`); a patch edits the indexed object.
   */
  cached(id: string): Agent | undefined {
    const agents = this.rows?.agents;
    if (!agents) return undefined;
    if (this.indexed !== agents) { this.byId = new Map(agents.map(row => [row.agent.id, row.agent])); this.indexed = agents; }
    return this.byId.get(id);
  }
  private byId = new Map<string, Agent>();
  private indexed: unknown = null;
  private reindex(): void { this.indexed = null; }

  /**
   * One agent as Paseo has it now (a single fetch_agent), patched into the directory. Call before anything that
   * would wake an unloaded agent, since the cached snapshot may predate the daemon unloading it.
   */
  live(client: Daemon, id: string): Promise<Agent | null> { return this.reading(async settle => {
    this.count("fetch_agent_request");
    const agent = (await client.fetchAgent(id))?.agent ?? null;
    if (agent) this.gone.delete(id); else this.gone.add(id);
    if (!agent || agent.archivedAt) this.joins.delete(id);
    if (agent) { settle([{ agent }]); this.onAgentsSeen([agent]); }
    // A helper is never remembered as an archived agent either: nothing names it (background-only-workspaces-never-list).
    if (agent?.archivedAt && !isBackgroundAgent(agent)) this.remember(agent);
    // Paseo's own lists leave background agents out, so a row for one would only flicker until the next re-read.
    // A helper-labelled agent leaves them too (isBackgroundAgent reads the label).
    if (agent && isBackgroundAgent(agent)) { if (this.rows) this.rows.agents = this.rows.agents.filter(row => row.agent.id !== id); return agent; }
    if (agent && this.rows) {
      const i = this.rows.agents.findIndex(row => row.agent.id === id);
      if (i >= 0) this.rows.agents[i] = { agent }; else this.rows.agents.push({ agent });
      this.reindex();
    }
    this.onAgentsChanged();
    return agent;
  }); }

  /**
   * The agent if it is loaded right now, else null. A running agent can't be unloaded mid-turn, so its snapshot is
   * trusted; any other "loaded" snapshot is confirmed with one fetch_agent first, unless a list just said so: one that
   * started this tick and under 15 s ago, for an agent that hasn't closed since. Every reader that could wake an agent
   * asks here. What is left is Paseo unloading it with no event yet, inside those 15 s or between the answer and the read.
   */
  async confirmLoaded(client: Daemon, agent: Agent): Promise<Agent | null> {
    if (["running", "initializing"].includes(agent.status)) return agent;
    // A closed row that still reads loaded (a permission it held) is asked about.
    if (this.trusted() && this.cached(agent.id) === agent && !(agent.status === "closed" && isLoaded(agent))) return isLoaded(agent) ? agent : null;
    const current = await this.live(client, agent.id);
    return current && isLoaded(current) ? current : null;
  }

  /**
   * Whether Paseo has this agent loaded, asked of Paseo now (one fetch_agent, which never loads it). Unlike
   * `confirmLoaded`, it doesn't take a row listed as running at its word: that can be a failed turn, or an agent deleted
   * since, and only Paseo can say.
   */
  async loadedNow(id: string): Promise<boolean> {
    if (!isLoaded(this.cached(id))) return false;
    const now = await this.connect(client => this.live(client, id));
    return !!now && !now.archivedAt && isLoaded(now);
  }

  private patch(id: string, change: (agent: Agent) => void): boolean {
    const agent = this.cached(id);
    if (!agent) { this.dirty = true; return false; }
    change(agent);
    this.onAgentsChanged();
    return true;
  }

  // Lifecycle events. Each patches what it knows; anything it can't know (titles, message times) waits for the
  // next due re-read.
  turnStarted(agent: HookAgent, turnId: string | null): void {
    // A turn runs only on an agent Paseo unarchived (a prompt unarchives it, with no event of its own).
    this.archived.delete(agent.id);
    for (const closed of this.closedDuring) closed.delete(agent.id); // closed, and loaded again since
    for (const archived of this.archivedDuring) archived.set(agent.id, null);
    this.onArchiveMoved(agent.id, null);
    this.patch(agent.id, a => { a.status = "running"; a.activeTurn = { id: turnId }; a.archivedAt = null; if (agent.title) a.title = agent.title; });
    this.dirty = true;
  }
  turnEnded(agent: HookAgent, outcome: { kind: string; error?: { message?: unknown } | null }): void {
    // A failed turn may leave the agent in error; until the re-read says so, keep it busy rather than guess idle.
    this.patch(agent.id, a => { if (outcome.kind !== "failed" || endsOnStoppedPrompt(outcome)) a.status = "idle"; a.activeTurn = null; if (agent.title) a.title = agent.title; });
    this.dirty = true;
  }
  permissionRequested(agentId: string, request: { id?: string }): void {
    this.patch(agentId, a => { if (request.id && !a.pendingPermissions.some(p => (p as { id?: string })?.id === request.id)) a.pendingPermissions = [...a.pendingPermissions, { id: request.id }]; });
  }
  permissionResolved(agentId: string, requestId: string): void {
    this.patch(agentId, a => { a.pendingPermissions = a.pendingPermissions.filter(p => (p as { id?: string })?.id !== requestId); });
  }
  agentArchived(agentId: string, at: string): void {
    this.joins.delete(agentId);
    for (const archived of this.archivedDuring) archived.set(agentId, at);
    this.onArchiveMoved(agentId, at);
    this.patch(agentId, a => { a.archivedAt = at; this.remember(a); });
  }
  agentClosed(agentId: string): void {
    for (const closed of this.closedDuring) closed.add(agentId);
    this.patch(agentId, markClosed);
  }
  /** A new agent: its full snapshot (labels, parent) comes from one fetch_agent, so discovery can place it. */
  async agentCreated(agent: HookAgent): Promise<void> {
    if (!this.rows) return;
    await this.connect(client => this.live(client, agent.id)).catch(() => { this.dirty = true; });
  }
  workspaceCreated(workspace: { id: string; projectId: string | null; name: string | null }): void {
    if (!this.rows) return;
    if (!this.rows.workspaces.some(w => w.id === workspace.id)) this.rows.workspaces.push({ id: workspace.id, name: workspace.name ?? "", projectId: workspace.projectId, labels: [] });
    if (workspace.projectId && !this.rows.projects.some(p => p.projectId === workspace.projectId)) this.projectsStale = true;
    this.dirty = true;
  }
  workspaceArchived(workspaceId: string): void {
    const row = this.rows?.workspaces.find(w => w.id === workspaceId);
    if (row) row.archivingAt = row.archivingAt ?? new Date(this.now()).toISOString();
  }
}
