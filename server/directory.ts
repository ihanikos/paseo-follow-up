import { endsOnStoppedPrompt, promptNeverChecked } from "../shared/stopped-prompt";
import type { Project } from "../shared/settings";
import { pages, withDaemon, type Agent, type Daemon } from "./daemon";
import { isBackgroundAgent } from "./background-agents";
import { isLoaded } from "./agent-load";
import { isRecovery } from "../shared/legacy";
import { cacheAge } from "../shared/cache-age";
import { TICK_MS } from "../shared/poll";

/** A row of Paseo's workspace list. fetch_workspaces carries more (git and GitHub runtime) for the Overseer. */
export type WorkspaceRow = { id: string; name: string; projectId?: string | null; labels?: string[]; archivingAt?: string | null; workspaceKind?: string; gitRuntime?: { isPaseoOwnedWorktree?: boolean } | null; background?: boolean; [key: string]: unknown };
/**
 * `background`: the workspaces Follow-up follows that Paseo's plain list leaves out, and `backgroundAgents` the agents in
 * them. Apart, so no list and no discovery shows them (background-only-workspaces-never-list): only `followedRow` and
 * `allAgents` read them.
 */
export type DirectoryRows = { agents: { agent: Agent }[]; workspaces: WorkspaceRow[]; projects: Project[]; background?: WorkspaceRow[]; backgroundAgents?: { agent: Agent }[] };
/** A workspace Follow-up follows, by its record. */
export type Followed = { id: string; mainAgentId: string };
/**
 * Paseo's row for a workspace Follow-up already follows, a background one too: "not in Paseo's plain list" is not
 * "archived" (invariant 111). Never for listing or discovery (background-only-workspaces-never-list).
 */
export const followedRow = (rows: DirectoryRows | null | undefined, id: string): WorkspaceRow | undefined => rows?.workspaces.find(w => w.id === id) ?? rows?.background?.find(w => w.id === id);
const joined = new WeakMap<object, { agents: DirectoryRows["agents"]; all: DirectoryRows["agents"] }>();
/**
 * Every agent with the ones in followed background workspaces: for what Follow-up says of one agent or one followed
 * workspace, never for a list of what there is. One array until either part changes, so its index is built once.
 */
export function allAgents(rows: DirectoryRows): DirectoryRows["agents"] {
  const { agents, backgroundAgents: aside } = rows;
  if (!aside?.length) return agents;
  const kept = joined.get(aside);
  if (kept?.agents === agents) return kept.all;
  const plain = new Set(agents.map(row => row.agent.id)), all = [...agents, ...aside.filter(row => !plain.has(row.agent.id))];
  joined.set(aside, { agents, all });
  return all;
}
type HookAgent = { id: string; workspaceId: string | null; parentAgentId?: string | null; provider: string; cwd: string; title: string | null };

/** How often the directory may go back to Paseo: a dirty directory at most once a minute, a clean one every 10 min. */
export const DIRTY_REFRESH_MS = 60_000;
export const BACKSTOP_REFRESH_MS = 600_000;
/** Archived agents the directory remembers across re-reads (Paseo's list leaves them out), least recently used first out. */
export const ARCHIVED_MEMO_MAX = 500;
/** Agents per page of Paseo's agent list: the most it gives. */
const AGENT_PAGE = 200;
/** By creation, so an agent that moves up during a list is never skipped between two of its pages. */
const BY_CREATION = [{ key: "created_at", direction: "desc" }];
/** The order Paseo gives a list nobody sorted, for whoever takes the first agent of some kind. Stable where it isn't said. */
const updatedOf = (agent: Agent) => (agent as Agent & { updatedAt?: string | null }).updatedAt ?? "";
const latestFirst = (a: { agent: Agent }, b: { agent: Agent }) => { const x = updatedOf(a.agent), y = updatedOf(b.agent); return x === y ? 0 : x < y ? 1 : -1; };
/** Up to this many followed workspaces are asked for by id, and up to this many of those there for their agents. More: one list of all. */
const ASIDE_BY_ID = 3;
/** One followed background workspace as Paseo answered (asked as number `ask`). `row` null: Paseo has none, so it is archived. */
type Aside = { ask: number; row: WorkspaceRow | null; agents: { agent: Agent }[] };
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
/** What an index files an agent under. */
const placeOf = (a: Agent) => JSON.stringify([a.workspaceId, a.parentAgentId ?? a.labels?.["paseo.parent-agent-id"], isRecovery(a.labels), !!a.archivedAt]);
/** One workspace's agents as Paseo answered: the ones it has there, and the ones our rows have there and Paseo doesn't (archived, or gone). */
type Part = { tick: number; there: Set<string>; absent: Set<string> };
const markClosed = (agent: Agent): void => { agent.status = "closed"; delete agent.activeTurn; };
/** What events said about an agent while a read ran, newest word each. `archivedAt`: null once a turn unarchived it. */
type Since = { closed?: boolean; turn?: { id: string | null }; archivedAt?: string | null };
/** Puts that onto an answer, which may predate it. */
const settleSince = (agent: Agent, since: Since | undefined): void => {
  if (since?.turn) { agent.status = "running"; agent.activeTurn = since.turn; }
  else if (since?.closed) markClosed(agent);
  else settleStopped(agent);
  if (since?.archivedAt !== undefined) agent.archivedAt = since.archivedAt;
};

export class DaemonDirectory {
  /** Discovery metadata changed; passive consumers can retry work for agents now loaded. */
  onAgentsChanged: () => void = () => {};
  /**
   * A full read of Paseo's workspaces landed (started at `startedAt`): what each one carries now, the followed background
   * ones included. `unknown`: background ones it can't speak for, not answered or no longer followed since the last one.
   */
  onWorkspacesRead: (workspaces: readonly WorkspaceRow[], startedAt: number, unknown: readonly string[]) => void = () => {};
  /**
   * Every agent a read saw, helpers included, before helpers leave the rows: the helper-workspace memo
   * (server/helper-workspaces.ts, background-only-workspaces-never-list) learns each workspace's kind from it.
   */
  onAgentsSeen: (agents: readonly Agent[]) => void = () => {};
  /** An agent was archived (when), or its turn started (null), which unarchived it. The rows hold no helper but a
   * followed workspace's main agent, so whoever keeps another patches its own copy. */
  onArchiveMoved: (agentId: string, archivedAt: string | null) => void = () => {};
  /** What Follow-up follows (index.server.ts sets it): a full read asks about the ones Paseo's plain list leaves out. */
  follows: () => Promise<readonly Followed[]> = async () => [];
  /** The followed workspaces the plain list left out, by id: their main agent, and the read that asked since the last full one. */
  private asides = new Map<string, { mainAgentId: string; read: Promise<void> | null }>();
  /**
   * The followed ones Paseo has no workspace for, by when it said so: often a record whose main agent was never archived.
   * No full read asks about them again; a look at one does past the backstop, or once it is heard of (`heardOf`).
   */
  private none = new Map<string, number>();
  private knownGone(id: string): boolean { return cacheAge(this.now(), this.none.get(id) ?? -Infinity) < BACKSTOP_REFRESH_MS; }
  /** Something says this workspace is there (its agent's turn or tool call, its event): the next look and full read ask again. */
  heardOf(workspaceId: string | null | undefined): void { if (workspaceId && this.none.delete(workspaceId)) this.asides.delete(workspaceId); }
  /** Paseo hasn't answered for a followed workspace its plain list leaves out, and nothing is known of it: what these rows lack may still be there. */
  unanswered(): boolean { return [...this.asides].some(([id, a]) => !a.read && !this.isAside(id)); }
  private isAside(workspaceId: string | null | undefined): boolean { return !!this.rows?.background?.some(w => w.id === workspaceId); }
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
  private agentList = { order: 0, ask: 0, tick: -1, at: -Infinity, size: 0 };
  private lists = 0;
  /**
   * Every read of agents by when it was ASKED for: whole lists, one workspace's agents, one agent. `asked`: the newest
   * read that brought an agent's row by itself or with its workspace, so a whole list asked for before that and landing
   * after it keeps the row (a-part-read-never-replaces-the-whole-list).
   */
  private asks = 0;
  private asked = new Map<string, number>();
  /** The agents a workspace or single read answered for in this tick: `trusted` and `freshThisTick` count them as listed. */
  private seen = new Map<string, { tick: number; at: number }>();
  /** This tick's reads of one workspace's agents (`workspaceAgents`), and the ones in flight, which later callers join. */
  private parts = new Map<string, Part>();
  private loadingParts = new Map<string, Promise<Part>>();
  /**
   * Reads of agents in flight, each with what happened to an agent since it started (it closed, was archived, or a turn
   * started): the answer may predate that, so it is put onto the answer again (an-archive-outlives-a-read).
   */
  private during = new Set<Map<string, Since>>();
  private sinceReads(id: string, change: (since: Since) => Since): void { for (const during of this.during) during.set(id, change(during.get(id) ?? {})); }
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
  tickStarted(): void { this.tick++; this.subagents.clear(); this.seen.clear(); this.parts.clear(); }
  /** Whether the agent rows were listed during this engine tick. */
  listedThisTick(): boolean { return this.tick > 0 && this.agentList.tick === this.tick; }
  /** Whether the rows may answer `confirmLoaded`: a list that started this tick, under 15 s ago (a paused engine holds its tick). */
  private trusted(): boolean { return this.listedThisTick() && cacheAge(this.now(), this.agentList.at) < TICK_MS; }
  /** Whether a plain list speaks for this agent: never for one in a followed background workspace, which it leaves out. */
  private inLists(id: string): boolean { return !this.isAside(this.cached(id)?.workspaceId); }
  /** The same for one agent, which a read of its workspace or of itself may have answered for. */
  private trustedAgent(id: string): boolean { const s = this.seen.get(id); return this.trusted() && this.inLists(id) || this.tick > 0 && s?.tick === this.tick && cacheAge(this.now(), s.at) < TICK_MS; }
  /** The row of an agent Paseo was asked about in this tick, in a list or by itself, patched by events since. Undefined: not asked. */
  freshThisTick(id: string): Agent | undefined { return this.listedThisTick() && this.inLists(id) || this.tick > 0 && this.seen.get(id)?.tick === this.tick ? this.cached(id) : undefined; }
  /** An agent's subagent answer from earlier in this tick, or undefined. */
  subagentsThisTick(id: string): boolean | undefined { const m = this.subagents.get(id); return this.tick > 0 && m?.tick === this.tick ? m.running : undefined; }
  rememberSubagents(id: string, running: boolean): void { if (this.tick > 0) this.subagents.set(id, { tick: this.tick, running }); }
  /** Requests this directory has sent, by daemon request type. For tests and the scale check. */
  readonly requests: Record<string, number> = {};
  constructor(private connect: <T>(work: (client: Daemon) => Promise<T>) => Promise<T> = withDaemon, private now = Date.now) {}

  private count(type: string, n = 1) { this.requests[type] = (this.requests[type] ?? 0) + n; }
  private workspacesOf(client: Daemon, filter?: { query?: string; includeBackground: true }) {
    return this.list("fetch_workspaces_request", cursor => client.fetchWorkspaces({ ...(filter ? { filter } : {}), page: { limit: 100, ...(cursor ? { cursor } : {}) } }) as Promise<{ entries: WorkspaceRow[]; pageInfo: { hasMore: boolean; nextCursor: string | null } }>);
  }
  /** Pages of agents by date, so a list never skips one that moved: every plain one, or what `ask` names. */
  private agentsOf(client: Daemon, ask: { filter?: { workspaceId: string }; includeBackground?: true } = {}) {
    return this.list("fetch_agents_request", cursor => client.fetchAgents({ ...ask, sort: BY_CREATION, page: { limit: AGENT_PAGE, ...(cursor ? { cursor } : {}) } }));
  }
  private async list<T>(type: string, fetch: (cursor?: string) => Promise<{ entries: T[]; pageInfo: { hasMore: boolean; nextCursor: string | null } }>): Promise<T[]> {
    return pages(cursor => { this.count(type); return fetch(cursor); });
  }

  /**
   * One read of agents, from its request to its rows landing here. An agent that closed or was archived in between stays
   * so, and one whose turn started stays running, whatever the answer says: `settle` marks it, called on the answer's
   * agents just before they land.
   */
  private async reading<T>(work: (settle: (agents: readonly { agent: Agent }[]) => void) => Promise<T>): Promise<T> {
    const during = new Map<string, Since>(); this.during.add(during);
    try { return await work(agents => { for (const { agent } of agents) settleSince(agent, during.get(agent.id)); }); }
    finally { this.during.delete(during); }
  }
  /**
   * Every page of Paseo's agent list, with where it stands among the others. A date sort and no `filter` key at all, not
   * even an empty one: only so does Paseo 0.23 build a page's agents alone, not every agent for every page
   * (a-whole-list-is-asked-for-by-date).
   */
  private async listed(client: Daemon) {
    const list = { order: ++this.lists, ask: ++this.asks, tick: this.tick, at: this.now(), size: 0 };
    const agents = await this.agentsOf(client);
    agents.sort(latestFirst);
    list.size = agents.length;
    return { agents, list };
  }
  /**
   * The agent rows to keep once `list` answered: its own, or the ones here when a list that started later landed first.
   * An agent asked about after `list` was (with its workspace or by itself) keeps the row that brought.
   */
  private newest(agents: { agent: Agent }[], list: typeof this.agentList): { agent: Agent }[] {
    if (this.rows && list.order < this.agentList.order) return this.rows.agents;
    this.agentList = list;
    const newer = new Map<string, Agent>();
    for (const [id, ask] of this.asked) { const row = ask > list.ask ? this.cached(id) : undefined; if (row) { if (!this.isAside(row.workspaceId)) newer.set(id, row); } else if (ask <= list.ask && this.inLists(id)) this.asked.delete(id); }
    if (!newer.size) return agents;
    const kept = agents.map(row => { const agent = newer.get(row.agent.id); return agent && newer.delete(agent.id) ? { agent } : row; });
    return [...kept, ...[...newer.values()].map(agent => ({ agent }))];
  }
  /**
   * One agent's row from a workspace or single read asked for as number `ask`. The other rows stay as they are. The row's
   * object is kept and filled anew, as events do, so an index of these rows (`agentIndex`) stays right; an agent that is
   * new here or changed its workspace, parent or label makes a new array, and so a new index. An answer older than the
   * whole list changes nothing, and adds no agent that list no longer had (archived since: an-archive-outlives-a-read).
   */
  private put(agent: Agent, ask: number): Agent {
    const rows = this.rows, now = this.cached(agent.id);
    // An agent of a followed background workspace is kept apart, and no whole list answers for it.
    const [here, other] = this.isAside(agent.workspaceId) ? ["backgroundAgents", "agents"] as const : ["agents", "backgroundAgents"] as const;
    if (!rows || ask < Math.max(here === "agents" ? this.agentList.ask : 0, this.asked.get(agent.id) ?? 0)) return now ?? agent;
    this.asked.set(agent.id, ask);
    const had = !!now && !!rows[here]?.some(row => row.agent === now);
    if (now && had && placeOf(now) === placeOf(agent)) {
      for (const key of Object.keys(now)) if (!(key in agent)) delete (now as Record<string, unknown>)[key];
      return Object.assign(now, agent);
    }
    rows[here] = had ? rows[here]!.map(row => row.agent === now ? { agent } : row) : [...rows[here] ?? [], { agent }];
    if (now && !had) rows[other] = rows[other]?.filter(row => row.agent !== now) as DirectoryRows["agents"];
    return agent;
  }

  /**
   * Followed workspaces that Paseo's plain list leaves out, each with its agents: by id, which Paseo answers without
   * building any other. More than ASIDE_BY_ID are found in one list of the background workspaces, and only when more
   * than that are there do their agents come from one list of every agent. A Paseo that doesn't know
   * `includeBackground` refuses it, and has no such workspace.
   */
  private askAsides(client: Daemon, followed: readonly Followed[]): Promise<Aside>[] {
    const ask = ++this.asks;
    if (client.getLastServerInfoMessage?.()?.features?.backgroundWorkspaces !== true) return followed.map(async () => ({ ask, row: null, agents: [] }));
    const all = followed.length > ASIDE_BY_ID ? this.workspacesOf(client, { includeBackground: true }) : null;
    const found = followed.map(async ({ id }) => (await (all ?? this.workspacesOf(client, { query: id, includeBackground: true }))).find(row => row.id === id) ?? null);
    const there = Promise.allSettled(found).then(rows => rows.filter(row => row.status === "fulfilled" && row.value).length);
    let everyAgent: Promise<{ agent: Agent }[]> | null = null;
    return followed.map(async ({ id }, i) => {
      const row = await found[i]!;
      if (!row) return { ask, row, agents: [] };
      if (await there <= ASIDE_BY_ID) return { ask, row, agents: await this.agentsOf(client, { filter: { workspaceId: id }, includeBackground: true }) };
      return { ask, row, agents: (await (everyAgent ??= this.agentsOf(client, { includeBackground: true }))).filter(({ agent }) => agent.workspaceId === id) };
    });
  }
  /** Puts one's answer into the rows. `was`: the rows before a full read, whose agents asked about later than this stay. */
  private place(id: string, { ask, row, agents }: Aside, was: DirectoryRows = this.rows!): void {
    const rows = this.rows!;
    if (row) this.none.delete(id); else this.none.set(id, this.now());
    rows.background = [...(rows.background ?? []).filter(w => w.id !== id), ...(row ? [row] : [])];
    const later = row ? (was.backgroundAgents ?? []).filter(({ agent }) => agent.workspaceId === id && (this.asked.get(agent.id) ?? 0) > ask) : [];
    rows.backgroundAgents = [...(rows.backgroundAgents ?? []).filter(({ agent }) => agent.workspaceId !== id), ...later];
    for (const { agent } of this.ownAgents(agents)) this.put(agent, ask);
  }
  /** Without helpers, as every list; a followed workspace's main agent counts, also one made in the background itself. */
  private ownAgents(agents: { agent: Agent }[]) { this.onAgentsSeen(agents.map(row => row.agent)); return agents.filter(({ agent }) => !isBackgroundAgent(agent) || this.isFollowedMain(agent)); }
  /** Whether it is the main agent of a followed background workspace now, also before a read brings its row. */
  followsMain(id: string): boolean { return [...this.asides].some(([workspaceId, { mainAgentId }]) => mainAgentId === id && this.isAside(workspaceId)); }
  private isFollowedMain(agent: Agent): boolean { return this.isAside(agent.workspaceId) && this.asides.get(agent.workspaceId!)?.mainAgentId === agent.id; }
  /**
   * The rows with this followed workspace in them, also when Paseo's plain list leaves it out: the full read asked, or it
   * is asked about now, once until the next full read. A question Paseo doesn't answer throws: that is never "archived".
   */
  async withFollowed(w: Followed, rows?: DirectoryRows): Promise<DirectoryRows> {
    const { id, mainAgentId } = w;
    rows ??= await this.read();
    if (rows.workspaces.some(w => w.id === id) || this.knownGone(id)) return rows;
    let aside = this.asides.get(id);
    if (aside) aside.mainAgentId = mainAgentId; else this.asides.set(id, aside = { mainAgentId, read: null });
    const entry = aside;
    entry.read ??= this.reading(async settle => {
      const answer = await this.connect(client => this.askAsides(client, [{ id, mainAgentId }])[0]!);
      settle(answer.agents);
      if (this.asides.get(id) === entry) this.place(id, answer);
      this.onAgentsChanged();
    }).catch(error => { entry.read = null; throw error; });
    await entry.read;
    // A full read that landed meanwhile started before this one was followed: asked about again.
    return this.asides.get(id) === entry ? this.rows! : this.withFollowed(w, this.rows!);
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
    const rows = this.rows;
    const due = options.fresh === true || this.due();
    if (!due && rows && options.fresh === "agents") return this.listedThisTick() && !options.force ? rows : this.refreshAgents(options.force === true);
    if (!due && rows && !this.projectsStale) return rows;
    if (!due && rows) return this.refreshProjects();
    return this.reading(settle => this.readAll(settle));
  }
  /** The full re-read is due: never read, dirty for a minute, or past the backstop. */
  private due(): boolean {
    const age = this.rows ? cacheAge(this.now(), this.rows.at) : Infinity;
    return age >= BACKSTOP_REFRESH_MS || this.dirty && age >= DIRTY_REFRESH_MS;
  }
  private async readAll(settle: (agents: readonly { agent: Agent }[]) => void): Promise<DirectoryRows> {
    const now = this.now();
    let failedProjects = false;
    const loading = this.connect(async client => {
      const [{ agents, list }, workspaces, catalog] = await Promise.all([
        this.listed(client),
        this.workspacesOf(client),
        // Projects only matter to discovery's defaults; a failed read keeps the last list and retries next time.
        Promise.resolve().then(() => { this.count("project.list.request"); return client.listProjects(); }).then(c => c.projects, () => { failedProjects = true; return this.rows?.projects ?? []; }),
      ]);
      const plain = new Set(workspaces.map(w => w.id));
      const follows = await this.follows().catch(() => null), ids = follows && new Set(follows.map(w => w.id));
      for (const id of [...this.none.keys()]) if (plain.has(id) || ids && !ids.has(id)) this.none.delete(id);
      const followed = (follows ?? [...this.asides].map(([id, { mainAgentId }]) => ({ id, mainAgentId }))).filter(w => !plain.has(w.id) && !this.none.has(w.id));
      return { agents, workspaces, projects: catalog, list, followed, answers: await Promise.allSettled(this.askAsides(client, followed)) };
    });
    this.loading = loading;
    this.dirty = false; this.projectsStale = false;
    try {
      const { list, followed, answers, ...fresh } = withoutHelpers(await loading, this.onAgentsSeen);
      settle(fresh.agents); for (const a of answers) if (a.status === "fulfilled") settle(a.value.agents);
      this.rememberArchived(this.rows?.agents); this.rememberArchived(this.rows?.backgroundAgents); this.rememberArchived(fresh.agents);
      const at = this.now(), was = this.rows, before = [...this.asides.keys()];
      this.rows = { ...fresh, agents: this.newest(fresh.agents, list), at, projectsAt: at }; this.notePending();
      this.asides = new Map(followed.map(({ id, mainAgentId }, i) => [id, { mainAgentId, read: answers[i]!.status === "fulfilled" ? Promise.resolve() : null }]));
      followed.forEach(({ id }, i) => {
        const answer = answers[i]!, row = was?.background?.find(w => w.id === id);
        // Not answered: what was known stays, and the next look at it asks again (withFollowed).
        if (answer.status === "fulfilled") this.place(id, answer.value, was ?? undefined);
        else if (row) this.place(id, { ask: -1, row, agents: [] }, was!);
      });
      this.onAgentsChanged();
      const answered = new Set(followed.flatMap(({ id }, i) => answers[i]!.status === "fulfilled" ? [id] : [])), plain = new Set(fresh.workspaces.map(w => w.id));
      this.onWorkspacesRead([...fresh.workspaces, ...this.rows.background?.filter(w => answered.has(w.id)) ?? []], now,
        [...new Set([...before, ...followed.map(w => w.id)])].filter(id => !answered.has(id) && !plain.has(id) && !this.none.has(id)));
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
  /**
   * The rows with ONE workspace's agents asked of Paseo now, at most once per tick: what a send is decided on
   * (a-send-lists-agents-at-most-once-per-tick). A list of this tick has the answer already. Otherwise one request with
   * Paseo's workspace filter, which narrows before Paseo builds an agent, and an agent it doesn't have is asked about by
   * itself: ours that Paseo no longer lists there, and `mainAgentId`, wherever it is now. So an empty answer never says
   * that nobody works. Any part that fails, or a list that stays incomplete, throws: that is never "not there".
   * `absent`: agents of these rows that are archived or that Paseo doesn't have.
   */
  async workspaceAgents(workspaceId: string, mainAgentId?: string): Promise<{ rows: DirectoryRows; absent: ReadonlySet<string> }> {
    // A full re-read that is due goes first, as before any read. A stale project list is no reason: no send waits for it.
    if (this.loading) await this.loading.catch(() => undefined);
    if (this.due()) await this.read();
    if (mainAgentId) await this.withFollowed({ id: workspaceId, mainAgentId }, this.rows!);
    let part = this.tick > 0 ? this.parts.get(workspaceId) : undefined;
    if (!part) {
      if (this.listedThisTick() && !this.isAside(workspaceId)) return { rows: this.rows!, absent: new Set() };
      let loading = this.loadingParts.get(workspaceId);
      if (!loading) {
        loading = this.readWorkspace(workspaceId).finally(() => { if (this.loadingParts.get(workspaceId) === loading) this.loadingParts.delete(workspaceId); });
        this.loadingParts.set(workspaceId, loading);
      }
      part = await loading;
    }
    if (mainAgentId && !part.there.has(mainAgentId) && !part.absent.has(mainAgentId)) await this.connect(client => this.askInto(client, mainAgentId, part));
    return { rows: this.rows!, absent: part.absent };
  }
  private async readWorkspace(workspaceId: string): Promise<Part> {
    const part: Part = { tick: this.tick, there: new Set(), absent: new Set() }, at = this.now(), ask = ++this.asks;
    await this.connect(async client => {
      await this.reading(async settle => {
        const agents = this.ownAgents(await this.agentsOf(client, { filter: { workspaceId }, ...(this.isAside(workspaceId) ? { includeBackground: true } : {}) }));
        settle(agents);
        for (const { agent } of agents) { this.put(agent, ask); this.seen.set(agent.id, { tick: part.tick, at }); (agent.archivedAt ? part.absent : part.there).add(agent.id); }
        this.onAgentsChanged();
      });
      for (const { agent } of [...allAgents(this.rows!)]) if (agent.workspaceId === workspaceId && !agent.archivedAt && !part.there.has(agent.id)) await this.askInto(client, agent.id, part);
    });
    if (part.tick === this.tick) this.parts.set(workspaceId, part);
    return part;
  }
  /** One agent a workspace's answer didn't have, asked by its id. */
  private async askInto(client: Daemon, id: string, part: Part): Promise<void> {
    const agent = await this.live(client, id);
    if (agent && !agent.archivedAt) part.there.add(id); else part.absent.add(id);
  }
  /** One agent for a decision that needs it as it is now: from this tick's reads, else one fetch_agent. Null: Paseo has no such agent. */
  async agentNow(id: string): Promise<Agent | null> { return this.freshThisTick(id) ?? await this.connect(client => this.live(client, id)); }
  /**
   * One agent by its exact id: the row, else one fetch_agent. Null when Paseo has none, and for an archived or helper agent,
   * which Paseo's list leaves out too. A read that fails throws.
   */
  async find(id: string): Promise<Agent | null> {
    const row = this.cached(id);
    if (row || !/^[\w-]+$/.test(id)) return row ?? null;
    const agent = await this.connect(client => this.live(client, id));
    return agent?.id === id && !agent.archivedAt && !isBackgroundAgent(agent) ? agent : null;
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
  /** Whether this agent's archive is still remembered: its next turn ends that. Only looks. */
  remembersArchive(id: string): boolean { return this.archived.has(id); }
  /** The rows as they stand (never waits or asks the daemon), plus the remembered archived agents among `ids`. */
  snapshotFor(ids: readonly string[]): DirectoryRows | null {
    const rows = this.rows;
    if (!rows) return null;
    // An agent named by its id is found in a followed background workspace too.
    const aside = rows.backgroundAgents?.filter(r => ids.includes(r.agent.id)) ?? [];
    const agents = this.withArchived(ids, [...rows.agents, ...aside].map(r => r.agent));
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
   * is built once per array of rows, and a list or row that lands makes a new array or edits the indexed object.
   */
  cached(id: string): Agent | undefined {
    if (!this.rows) return undefined;
    const agents = allAgents(this.rows);
    if (this.indexed !== agents) { this.byId = new Map(agents.map(row => [row.agent.id, row.agent])); this.indexed = agents; }
    return this.byId.get(id);
  }
  private byId = new Map<string, Agent>();
  private indexed: unknown = null;

  /**
   * One agent as Paseo has it now (a single fetch_agent), patched into the directory. Call before anything that
   * would wake an unloaded agent, since the cached snapshot may predate the daemon unloading it.
   */
  live(client: Daemon, id: string): Promise<Agent | null> { return this.reading(async settle => {
    this.count("fetch_agent_request");
    const tick = this.tick, at = this.now(), ask = ++this.asks;
    let agent = (await client.fetchAgent(id))?.agent ?? null;
    if (agent) this.gone.delete(id); else this.gone.add(id);
    if (!agent || agent.archivedAt) this.joins.delete(id);
    if (agent) { settle([{ agent }]); this.onAgentsSeen([agent]); }
    // A helper is never remembered as an archived agent either: nothing names it (background-only-workspaces-never-list).
    if (agent?.archivedAt && !isBackgroundAgent(agent)) this.remember(agent);
    // Paseo's own lists leave background agents out, so a row for one would only flicker until the next re-read.
    // A helper-labelled agent leaves them too (isBackgroundAgent reads the label).
    if (agent && isBackgroundAgent(agent) && !this.isFollowedMain(agent)) { if (this.rows) this.rows.agents = this.rows.agents.filter(row => row.agent.id !== id); return agent; }
    if (agent) { agent = this.put(agent, ask); this.seen.set(agent.id, { tick, at }); }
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
    if (this.trustedAgent(agent.id) && this.cached(agent.id) === agent && !(agent.status === "closed" && isLoaded(agent))) return isLoaded(agent) ? agent : null;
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
    this.heardOf(agent.workspaceId);
    // A turn runs only on an agent Paseo unarchived (a prompt unarchives it, with no event of its own).
    this.archived.delete(agent.id);
    // Newer than whatever a read in flight answers, and than a close before it (loaded again since).
    this.sinceReads(agent.id, () => ({ turn: { id: turnId }, archivedAt: null }));
    this.onArchiveMoved(agent.id, null);
    this.patch(agent.id, a => { a.status = "running"; a.activeTurn = { id: turnId }; a.archivedAt = null; if (agent.title) a.title = agent.title; });
    this.dirty = true;
  }
  turnEnded(agent: HookAgent, outcome: { kind: string; error?: { message?: unknown } | null }): void {
    this.sinceReads(agent.id, since => ({ ...since, turn: undefined })); // the answer says how it ended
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
    this.sinceReads(agentId, since => ({ ...since, archivedAt: at }));
    this.onArchiveMoved(agentId, at);
    this.patch(agentId, a => { a.archivedAt = at; this.remember(a); });
  }
  agentClosed(agentId: string): void {
    this.sinceReads(agentId, since => ({ ...since, turn: undefined, closed: true }));
    this.patch(agentId, markClosed);
  }
  /** A new agent: its full snapshot (labels, parent) comes from one fetch_agent, so discovery can place it. */
  async agentCreated(agent: HookAgent): Promise<void> {
    this.heardOf(agent.workspaceId);
    if (!this.rows) return;
    await this.connect(client => this.live(client, agent.id)).catch(() => { this.dirty = true; });
  }
  workspaceCreated(workspace: { id: string; projectId: string | null; name: string | null }): void {
    this.heardOf(workspace.id);
    if (!this.rows) return;
    if (!this.rows.workspaces.some(w => w.id === workspace.id)) this.rows.workspaces.push({ id: workspace.id, name: workspace.name ?? "", projectId: workspace.projectId, labels: [] });
    if (workspace.projectId && !this.rows.projects.some(p => p.projectId === workspace.projectId)) this.projectsStale = true;
    this.dirty = true;
  }
  workspaceArchived(workspaceId: string): void {
    const row = followedRow(this.rows, workspaceId);
    if (row) row.archivingAt = row.archivingAt ?? new Date(this.now()).toISOString();
  }
}
