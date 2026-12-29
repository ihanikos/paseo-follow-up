import { pages, type Agent, type Daemon, type withDaemon } from "./daemon";
import type { DaemonDirectory } from "./directory";
import type { AgentRecordLite } from "./transcript";
import { cacheAge } from "../shared/cache-age";

/**
 * Where an agent's chat is, asked of Paseo (`paseo-s-records-come-from-paseo`): its provider, folder and session id.
 * Paseo 0.23 keeps these in a database of its own, and before that they were files; Follow-up reads neither. Every call
 * here is metadata only, so none loads or wakes an agent. Null means Paseo has no such agent; a read that fails throws,
 * so "couldn't read" is never taken for "there is none".
 */
export type ListedRecord = AgentRecordLite & { workspaceId: string | null; title?: string };
/** How long one list answers everybody. */
export const RECORDS_FRESH_MS = 60_000;
/**
 * How long the archived agents stand before a pass asks for them again. Paseo 0.23 builds every archived agent for one page
 * of them in fetch_agents, so they come from its history request, which reads only the page's, and a tenth as often.
 */
export const ARCHIVED_FRESH_MS = 10 * 60_000;
/** After a list that failed, a pass nobody waits for asks again only this much later. A person's or a send's read asks at once. */
export const RECORDS_RETRY_MS = 5 * 60_000;
/** Paseo's largest page. */
const PAGE = 200;
/** A later page of archived agents: a few were archived since the last one. */
const NEWS_PAGE = 20;
const PAGES_MAX = 100;

const str = (v: unknown) => typeof v === "string" && v ? v : null;
/** What Follow-up keeps of an agent. The rest of `persistence` (its launch settings) is never kept. */
export function recordOf(agent: Pick<Agent, "id" | "provider" | "cwd" | "persistence" | "workspaceId"> & { title?: string | null }): ListedRecord {
  const p = agent.persistence, title = agent.title?.trim();
  return { id: agent.id, provider: agent.provider, cwd: agent.cwd ?? "", workspaceId: agent.workspaceId ?? null, persistence: p ? { sessionId: str(p.sessionId), nativeHandle: str(p.nativeHandle) } : null, ...(title ? { title } : {}) };
}
/** One agent, asked by its exact id: Paseo also answers to the start of an id and to a title. */
export async function fetchRecord(client: Daemon, agentId: string): Promise<ListedRecord | null> {
  if (!/^[\w-]+$/.test(agentId)) return null;
  const agent = (await client.fetchAgent(agentId))?.agent;
  return agent?.id === agentId ? recordOf(agent) : null;
}

type Client = Daemon & { fetchAgentHistory?: Daemon["fetchAgents"]; getLastServerInfoMessage?(): { features?: Record<string, unknown> | null } | null };
type Archived = { record: ListedRecord; archivedAt: string };

export class AgentRecords {
  private listed: { at: number; rows: ReadonlyMap<string, ListedRecord> } | null = null;
  private loading: Promise<ReadonlyMap<string, ListedRecord>> | null = null;
  private failed: { at: number; error: unknown } | null = null;
  /** Archived agents don't change, so each is listed once per worker: a later list stops at the first one known. */
  private archived = new Map<string, Archived>();
  private archivedWhole = false;
  private archivedAt = -Infinity;
  /** Agents an earlier list had and the last one didn't, until the archived ones are read again: archived since, or gone. */
  private left = new Map<string, ListedRecord>();
  constructor(private d: { connect: typeof withDaemon; directory: Pick<DaemonDirectory, "cached">; now?: () => number }) {}

  /** One agent as Paseo has it now: for a reader the developer or a send is waiting on. */
  one = (agentId: string): Promise<ListedRecord | null> => this.d.connect(client => fetchRecord(client, agentId));

  /**
   * One agent for a pass over many: the shared directory's row (no request), else the shared list. Only an agent in
   * neither, or one that left the list since, is asked about by itself.
   */
  known = async (agentId: string, o: { background?: boolean } = {}): Promise<ListedRecord | null> => {
    const row = this.d.directory.cached(agentId);
    if (row?.persistence) return recordOf(row);
    const listed = (await this.all(o)).get(agentId);
    return listed && !this.left.has(agentId) ? listed : this.one(agentId);
  };

  /**
   * Every agent Paseo lists, archived and background ones too, by id. Concurrent readers share one list. `background`:
   * nobody waits for it, so a list that failed lately fails again without being asked for. `archivedNow`: the archived
   * ones are as fresh as the rest too; otherwise they are up to ARCHIVED_FRESH_MS old, and an agent archived since keeps
   * the record it had.
   */
  async all(o: { background?: boolean; archivedNow?: boolean } = {}): Promise<ReadonlyMap<string, ListedRecord>> {
    const now = (this.d.now ?? Date.now)();
    if (this.listed && cacheAge(now, this.listed.at) < RECORDS_FRESH_MS && (!o.archivedNow || cacheAge(now, this.archivedAt) < RECORDS_FRESH_MS)) return this.listed.rows;
    if (o.background && !this.loading && this.failed && cacheAge(now, this.failed.at) < RECORDS_RETRY_MS) throw this.failed.error;
    if (o.archivedNow && this.loading) { await this.loading; return this.all(o); }
    return this.loading ??= this.d.connect(client => this.list(client as Client, !!o.archivedNow))
      .then(rows => { this.failed = null; return rows; }, error => { this.failed = { at: (this.d.now ?? Date.now)(), error }; throw error; })
      .finally(() => { this.loading = null; });
  }

  /** The titles of a workspace's agents, archived and background ones too: the names a report about it hides. */
  titles = async (workspaceId: string): Promise<string[]> => [...(await this.all({ archivedNow: true })).values()].flatMap(a => a.workspaceId === workspaceId && a.title ? [a.title] : []);

  private async list(client: Client, archivedNow: boolean): Promise<ReadonlyMap<string, ListedRecord>> {
    const features = client.getLastServerInfoMessage?.()?.features ?? {}, apart = features.archivedAgentsFilter === true;
    const query = features.backgroundWorkspaces === true ? { includeBackground: true } : {};
    // By creation, so an agent that moves during the list is never skipped between two pages.
    const sort = [{ key: "created_at", direction: "desc" }];
    const entries = await pages(cursor => client.fetchAgents({ ...query, ...(apart ? {} : { filter: { includeArchived: true } }), sort, page: { limit: PAGE, ...(cursor ? { cursor } : {}) } }));
    const now = (this.d.now ?? Date.now)(), whole = !apart || archivedNow || cacheAge(now, this.archivedAt) >= ARCHIVED_FRESH_MS;
    if (apart && whole) await this.listArchived(client, query);
    const there = new Set(entries.map(e => e.agent.id));
    if (whole) { this.archivedAt = now; this.left.clear(); }
    else for (const [id, record] of this.listed?.rows ?? []) if (!there.has(id) && !this.archived.has(id)) this.left.set(id, record);
    for (const id of there) this.left.delete(id);
    const rows = new Map<string, ListedRecord>([...[...this.archived].map(([id, a]): [string, ListedRecord] => [id, a.record]), ...this.left]);
    for (const { agent } of entries) { rows.set(agent.id, recordOf(agent)); this.archived.delete(agent.id); }
    this.listed = { at: now, rows };
    return rows;
  }
  /** Newest first, up to the first agent already known as archived then (all of them the first time). */
  private async listArchived(client: Client, query: Record<string, unknown>): Promise<void> {
    const found: Archived[] = [];
    // The history request reads the page's agents from Paseo's database in this order. fetch_agents would build them all.
    const read = (o: Record<string, unknown>) => client.fetchAgentHistory
      ? client.fetchAgentHistory({ ...o, filter: { archivedOnly: true, ...query } }) : client.fetchAgents({ ...query, ...o, filter: { archivedOnly: true } });
    let cursor: string | undefined;
    for (let i = 0; ; i++) {
      if (i >= PAGES_MAX) throw new Error("Paseo's list of archived agents has too many pages");
      const page = await read({ sort: [{ key: "archived_at", direction: "desc" }], page: { limit: this.archivedWhole && !i ? NEWS_PAGE : PAGE, ...(cursor ? { cursor } : {}) } });
      let met = false;
      for (const { agent } of page.entries) {
        if (!agent.archivedAt) continue;
        if (this.archived.get(agent.id)?.archivedAt === agent.archivedAt) met = true;
        else found.push({ record: recordOf(agent), archivedAt: agent.archivedAt });
      }
      if (met && this.archivedWhole || !page.pageInfo.hasMore) break;
      if (!page.pageInfo.nextCursor || page.pageInfo.nextCursor === cursor) throw new Error("Paseo's list of archived agents was incomplete");
      cursor = page.pageInfo.nextCursor;
    }
    // Kept only once the list is whole: half of one would hide the rest from the next.
    for (const r of found) this.archived.set(r.record.id, r);
    this.archivedWhole = true;
  }
}
