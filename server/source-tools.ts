import type { Hold } from "./ai-jobs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fitArgs, matchServers, parseReadTools, parseUpstreams, recipe, selfIdFrom, toolFor, unrecognized, unrecognizedLine, type Matched, type ReadTool, type RecipeId, type Upstream } from "../shared/brief-sources";
import { cacheAge } from "../shared/cache-age";
import { isWriteShaped } from "../shared/source-hosts";
import { shapeArgs, ToolArgsError } from "../shared/tool-args";
import type { UsageTrigger } from "../shared/usage-record";
import type { AgentReader, ListScope } from "./source-hosts";
import { linearArgs, linearData, linearReply } from "./linear-agent";
import { EndpointUnreachable, type HttpMcpHost } from "./http-mcp";

/**
 * Which server holds which source, found by the tools it exposes (shared/brief-sources.ts's recipes), never by its
 * name: nothing-built-in-about-a-workplace. Every outside read in Follow-up (New's Linear reader, the Morning brief's
 * sweep, the ranker's chat and calendar, the Summary's issue and thread reads, Linked's team list, Compass, Ask) asks
 * this for its tool and reads through it, only with a read tool, never one whose name has a write shape
 * (sources-are-read-only).
 *
 * Three hosts behind one seam (sources-need-no-proxy): the **MCP endpoint** when the developer set one (server/http-mcp.ts:
 * a Streamable HTTP MCP endpoint read in the worker; it is tried first, and when it fails the order below runs, its
 * error kept for the health line), then **mcpproxy** when it is installed (`mcpproxy call tool-read` with a tool it
 * lists as read-only), else the **agent reader** (server/source-hosts.ts: the servers the developer's own Claude Code
 * and Codex list, read through one guarded turn per call). Which one serves is decided by each discovery: mcpproxy
 * missing from PATH (ENOENT) hands it to the agent reader; mcpproxy installed but down is mcpproxy's error, as before,
 * so nothing is read twice. Reads go to the host that served the discovery, and each host's reads are counted
 * (`hostStats`), so source health can show which one served them. The worker has one directory (`sourceDirectory()`), so
 * every reader shares this chain, its discovery and its counts (one-source-host-chain).
 *
 * **MCP Proxy beside the usual host** (`useLinked`, connect-through-mcp-proxy): once the developer connected a tool through
 * the MCP Proxy plugin, its endpoint's servers join what mcpproxy or the agent reader found, named "MCP Proxy <server>", and
 * a read goes to the one its server came from. The endpoint a developer set themselves still serves alone.
 *
 * Discovery is one `mcpproxy tools list --risk read` call (or the agent reader's lists), made the first time a reader needs a tool and again when
 * asked (Settings → Connections opening, Check sources again, the morning run): never on its own timer. It heals
 * itself: a reader that finds no server for its recipe asks again first (at most once per `MISS_REDISCOVER_MS`), so an
 * upstream that was down or still connecting at the first discovery is found once it's back; a failed discovery is
 * remembered for `FAILED_DISCOVERY_MS`, so a down mcpproxy isn't asked on every read.
 */
/** The text of an `mcpproxy call … -o json` reply; a tool error throws its first line. */
export function mcpproxyText(stdout: string): string {
  const at = stdout.search(/\{\s*"content"\s*:/);
  if (at < 0) throw new Error("mcpproxy returned no result");
  const data = JSON.parse(stdout.slice(at)) as { content?: { text?: string }[]; isError?: boolean; structuredContent?: unknown };
  const text = (data.content ?? []).map(b => b.text ?? "").join("\n");
  if (data.isError) throw new Error(text.slice(0, 200) || "mcpproxy tool error");
  const linear = linearData(data.structuredContent);
  if (linear) return linear;
  const wrapped = /^\[map\[text:([\s\S]*) type:text\]\]$/.exec(text.trim());
  return wrapped ? wrapped[1] : text;
}

export type Run = (command: string, args: string[], timeoutMs: number) => Promise<string>;
const exec = promisify(execFile);
/** The live run the worker's one directory spawns the mcpproxy CLI with. */
export const liveRun: Run = async (command, args, timeout) => (await exec(command, args, { timeout, maxBuffer: 8 * 1024 * 1024 })).stdout;

/** The error a reader gets when no server has a recipe's tools. Its wording reads as "not set up" to the readers' checks. */
export class NoSourceError extends Error {
  constructor(id: RecipeId, role: string) { super(`${recipe(id).label} tools not found (no connected read-only server has ${role}).`); this.name = "NoSourceError"; }
}

/** A server is connected, but none of its tools are ones Follow-up knows (it renamed them, say): never "isn't connected". */
export class ToolsUnknownError extends Error {
  constructor(id: RecipeId) { super(unrecognizedLine(id)); this.name = "ToolsUnknownError"; }
}
/** A source the developer turned off in Settings -> Connections: the ranker reads it as "off", not failed. */
export class SourceOffError extends Error { constructor(label: string) { super(`${label} is off in the brief.`); this.name = "SourceOffError"; } }

/** The host that served a discovery. */
export type HostKind = "http" | "mcpproxy" | "agent";
/** Which host served the last discovery, the reads each host served since the worker started (counts, no data), and the endpoint's last error. */
export type HostStats = { served: HostKind | null; reads: Record<HostKind, number>; endpointError: string | null };
const missingCommand = (e: unknown) => (e as { code?: unknown })?.code === "ENOENT";

export type Discovery = { at: number; tools: ReadTool[]; matched: Matched[]; host: HostKind };

/** A server MCP Proxy serves beside the usual host carries this before its name, so it never meets the same name there. */
export const LINKED_PREFIX = "MCP Proxy ";
const linkedName = (server: string) => server.startsWith(LINKED_PREFIX) ? server.slice(LINKED_PREFIX.length) : null;

/** A recipe no server has: discovery older than this is asked again before the reader gets NoSourceError. */
export const MISS_REDISCOVER_MS = 10 * 60_000;
/** How wide a discovery's listing is: a wider ask never takes a narrower one's answer. */
export const LIST_RANK: Record<ListScope, number> = { none: 0, wanted: 1, all: 2 };

/** A discovery that failed (mcpproxy down): its error is the answer for this long. */
export const FAILED_DISCOVERY_MS = 60_000;

/** Names a read's tool and shapes its arguments against the current listing (null: no allowed server has it now). */
type Resolve = () => Promise<{ tool: string; json: Record<string, unknown> } | null>;

export class SourceDirectory {
  private found: Discovery | null = null;
  private pending: Promise<Discovery> | null = null;
  private pendingList: ListScope = "wanted";
  private failed: { at: number; error: unknown } | null = null;
  /** Discovery calls made, for tests and the scale check. */
  discoveries = 0;
  private agent: AgentReader | null = null;
  private http: HttpMcpHost | null = null;
  private linked: HttpMcpHost | null = null;
  private reads: Record<HostKind, number> = { http: 0, mcpproxy: 0, agent: 0 };
  private endpointError: string | null = null;
  constructor(private run: Run = liveRun, private now: () => number = Date.now) {}

  /** The agent reader that serves a host without mcpproxy (the worker sets it once; tests may leave it unset). */
  useAgent(reader: AgentReader | null): void { this.agent = reader; }
  /** Claude Code's server list failed while another CLI's answered: why (the agent reader). */
  listError(): string | null { return this.found?.host === "agent" ? this.agent?.listError?.() ?? null : null; }
  /** Why a listing turn waits for room, and until when; null: it may run (the agent reader). */
  async listingHold(): Promise<Hold | null> { return await this.agent?.listingHold?.() ?? null; }
  /** The MCP endpoint host (the worker sets it once; it serves only while an endpoint is set). */
  useHttp(host: HttpMcpHost | null): void { this.http = host; }
  /** MCP Proxy's endpoint, read beside the usual host while it is linked (the worker sets it once). */
  useLinked(host: HttpMcpHost | null): void { this.linked = host; }
  /** Which host served, and each host's read count: source health's "read through" line. */
  hostStats(): HostStats { return { served: this.host(), reads: { ...this.reads }, endpointError: this.endpointError }; }
  /** What served the last discovery (null before the first). */
  host(): HostKind | null { return this.found?.host ?? null; }

  /**
   * The read tools and their recipes: cached; `fresh` asks mcpproxy again (`always`: even inside a failure's
   * `FAILED_DISCOVERY_MS`, for a developer's Check sources again). A failed discovery keeps the last good one for
   * readers that have it; without one, its error answers every read for `FAILED_DISCOVERY_MS`. On the agent reader,
   * `list` says which servers not listed yet get a listing turn: "all" on Check sources again, "none" when only
   * viewing (Settings opening: viewing never spends), "wanted" (only servers turned on) for everything else
   * (nothing-runs-unset).
   */
  discover(fresh: boolean | "always" = false, opts: { list?: ListScope; renew?: boolean } = {}): Promise<Discovery> {
    if (this.found && !fresh) return Promise.resolve(this.found);
    // `renew` (the endpoint setting changed): a discovery already running may use the old one, so a new one runs after it.
    if (opts.renew && this.pending) return this.pending.catch(() => undefined).then(() => this.discover(fresh, { ...opts, renew: false }));
    if (fresh !== "always" && this.failed && cacheAge(this.now(), this.failed.at) < FAILED_DISCOVERY_MS) {
      return this.found ? Promise.resolve(this.found) : Promise.reject(this.failed.error);
    }
    // A discovery running for a narrower list (a view's "none") doesn't answer a wider one: wait, then run it.
    const list = opts.list ?? "wanted";
    if (this.pending && LIST_RANK[this.pendingList] < LIST_RANK[list]) return this.pending.catch(() => undefined).then(() => this.discover(fresh, opts));
    if (!this.pending) this.pendingList = list;
    return this.pending ??= (async () => {
      this.discoveries++;
      try {
        let tools: ReadTool[] | null = null; let host: HostKind = "mcpproxy";
        // The MCP endpoint, when one is set, is asked first; when it fails, today's order runs and its error is kept.
        if (this.http && await this.http.endpoint()) {
          try { tools = await this.http.tools(); host = "http"; this.endpointError = null; }
          catch (e) { this.endpointError = endpointError(e); }
        } else this.endpointError = null;
        if (!tools) try { tools = parseReadTools(await this.run("mcpproxy", ["tools", "list", "--risk", "read", "-o", "json", "--log-level=error"], 30_000)); }
        catch (e) {
          if (!this.agent || !missingCommand(e)) throw e;
          host = "agent";
          tools = await this.agent.tools({ fresh: !!fresh, list });
        }
        if (!tools) throw new Error("No host listed any tools.");
        // MCP Proxy down: the usual host's servers still serve, and its own read "not connected" (upstreams).
        if (host !== "http" && this.linked && await this.linked.endpoint()) {
          try { tools = [...tools, ...(await this.linked.tools()).map(t => ({ ...t, server: LINKED_PREFIX + t.server }))]; this.linkedDown = null; }
          catch (e) {
            this.linkedDown = httpFailure(e, 0).message;
            tools = [...tools, ...(this.found?.tools ?? []).filter(t => linkedName(t.server) !== null)];
          }
        }
        this.found = { at: this.now(), tools, matched: matchServers(tools), host };
        this.failed = null;
        return this.found;
      } catch (error) { this.failed = { at: this.now(), error }; throw error; }
    })().finally(() => { this.pending = null; });
  }

  /** What the last discovery found, without asking mcpproxy (null before the first). */
  cached(): Discovery | null { return this.found; }

  /** Each server's own state, for the Sources card's health: `mcpproxy upstream list`, else the agent CLIs' lists. */
  async upstreams(fresh = false): Promise<Upstream[]> {
    // The MCP endpoint's servers are the ones its listing named, each connected (the endpoint answered for them).
    if (this.http && await this.http.endpoint()) {
      const d = this.found?.host === "http" && !fresh ? this.found : await this.discover().catch(() => null);
      if (d?.host === "http") return endpointUpstreams(d.tools);
    }
    const linked = this.linkedUpstreams();
    try { return [...parseUpstreams(await this.run("mcpproxy", ["upstream", "list", "-o", "json", "--log-level=error"], 30_000)).map(u => ({ ...u, host: "mcpproxy" as const })), ...linked]; }
    catch (e) { if (!this.agent || !missingCommand(e)) throw e; return [...await this.agent.upstreams(fresh), ...linked]; }
  }
  private linkedDown: string | null = null;
  /** The linked MCP Proxy's servers as the last discovery found them; when it doesn't answer, each says so. */
  private linkedUpstreams(): Upstream[] {
    const rows = endpointUpstreams((this.found?.tools ?? []).filter(t => linkedName(t.server) !== null));
    return this.linkedDown ? rows.map(u => ({ ...u, connected: false, summary: `MCP Proxy didn't answer: ${this.linkedDown}` })) : rows;
  }

  /** `allowed`, narrowed to what the host may read: the agent reader reads only servers the developer turned on, whoever asks (nothing-runs-unset). */
  private async readable(d: Discovery, allowed?: (server: string) => boolean): Promise<((server: string) => boolean) | undefined> {
    if (d.host !== "agent" || !this.agent) return allowed;
    const on = await this.agent.wantedNow();
    return s => on.has(s) && (!allowed || allowed(s));
  }

  /**
   * Every server a recipe matches, by name, so the host's listing order never matters (every-linear-server-feeds-the-queue).
   * A discovery older than MISS_REDISCOVER_MS is asked again first: one server found says nothing about another that was
   * down then. Not on the agent reader, unless it found none: its morning check lists again beside the sweep, and waiting
   * on it would split the morning's one turn (a-morning-is-one-read).
   */
  async servers(id: RecipeId): Promise<string[]> {
    const d = await this.discover();
    if (cacheAge(this.now(), d.at) >= MISS_REDISCOVER_MS && (d.host !== "agent" || !d.matched.some(m => m.recipe === id))) await this.discover(true).catch(() => d);
    return this.lastServers(id);
  }
  /** What `servers` last found, asking no host; none before the first discovery. */
  async lastServers(id: RecipeId): Promise<string[]> {
    const d = this.found, allowed = d && await this.readable(d);
    return (d?.matched ?? []).filter(m => m.recipe === id && (!allowed || allowed(m.server))).map(m => m.server).sort();
  }
  /** The connected servers that are (`known`) or look like this recipe's, but whose tools don't match it. */
  async unrecognized(id: RecipeId, known: readonly string[] = []): Promise<string[]> { return unrecognized((await this.discover()).matched, id, known); }
  /**
   * Which of these servers nothing says were removed. Only two things say so: mcpproxy's own list, of a server it served
   * (`from`), and an MCP endpoint being taken out of Settings, of one it served (that mcpproxy doesn't have): the
   * developer's own, or MCP Proxy's for the ones it serves beside the usual host. No other
   * list can tell: the endpoint names only what answers, `claude mcp list` drops every claude.ai connector when it is
   * offline or signed out (and exits 0), and a missing command or a host serving in another's place knows nothing of it.
   */
  async configured(names: readonly string[], from: (server: string) => HostKind | undefined): Promise<string[]> {
    const [endpoint, proxy] = await Promise.all([this.http?.endpoint(), this.linked?.endpoint()]);
    const byProxy = (n: string) => linkedName(n) !== null && from(n) !== "http";
    const told = names.filter(n => !byProxy(n) && (from(n) === "mcpproxy" || from(n) === "http" && !endpoint));
    const kept = names.filter(n => !byProxy(n) || proxy);
    if (!told.length) return kept;
    const up = await this.run("mcpproxy", ["upstream", "list", "-o", "json", "--log-level=error"], 30_000)
      .then(text => {
        const j = JSON.parse(text.slice(Math.max(0, text.search(/[[{]/)))) as object;
        if (!Array.isArray(j) && !Object.values(j).some(Array.isArray)) throw new Error("mcpproxy's reply has no list.");
        return parseUpstreams(text);
      })
      .catch(e => missingCommand(e) ? "missing" as const : null);
    return kept.filter(n => !told.includes(n) || !up || (up === "missing" ? from(n) === "mcpproxy" : up.some(u => u.name === n && u.enabled)));
  }

  /** `server:tool` for a recipe's role, or null when no server has it. `allowed` narrows the servers (the brief's switches). */
  async tool(id: RecipeId, role: string, allowed?: (server: string) => boolean): Promise<string | null> {
    let d = await this.discover();
    allowed = await this.readable(d, allowed);
    // No server has it at all (not merely switched off): the first discovery may have run while its upstream was
    // down, so ask again, at most once per MISS_REDISCOVER_MS.
    if (!toolFor(d.matched, id, role) && cacheAge(this.now(), d.at) >= MISS_REDISCOVER_MS) d = await this.discover(true).catch(() => d);
    return toolFor(d.matched, id, role, allowed);
  }
  /** The tool's schema as discovery listed it (null when it isn't listed). */
  async schema(qualified: string): Promise<ReadTool | null> {
    return (await this.discover()).tools.find(x => `${x.server}:${x.name}` === qualified) ?? null;
  }
  /** The tool's inputs, so a call carries only what it takes. */
  async props(qualified: string): Promise<string[]> { return (await this.schema(qualified))?.props ?? []; }
  /** The developer's own chat id, from the chat server's tool descriptions. */
  async selfId(allowed?: (server: string) => boolean): Promise<string | null> {
    const d = await this.discover();
    allowed = await this.readable(d, allowed);
    const servers = new Set(d.matched.filter(m => m.recipe === "chat" && (!allowed || allowed(m.server))).map(m => m.server));
    return selfIdFrom(d.tools.filter(t => servers.has(t.server)));
  }

  /** The read tools one server has (Ask's planner sees these). */
  async serverTools(server: string): Promise<ReadTool[]> { return (await this.discover()).tools.filter(t => t.server === server); }

  /** One read of `server`'s tool by name, through `tool-read`, only if it's in the read list, its arguments shaped to its schema (invariant 441). */
  async callTool(server: string, tool: string, args: Record<string, unknown>, opts: { reason: string; timeoutMs: number; trigger: UsageTrigger }): Promise<string> {
    const resolve: Resolve = async () => {
      const t = (await this.serverTools(server)).find(x => x.name === tool);
      return t ? { tool: `${server}:${tool}`, json: shapeArgs(t, args) } : null;
    };
    const first = await resolve();
    if (!first) throw new Error(`${tool} isn't one of ${server}'s read tools.`);
    return this.read(first.tool, first.json, opts, resolve);
  }

  /**
   * One read on the host discovery chose. `resolve` names the tool and shapes the caller's own arguments against the
   * current listing: when the endpoint fails mid-read, discovery runs again and the read is resolved, shaped and made
   * once more on whichever host it chose (the endpoint again, or the usual host), so every read fits its tool's schema
   * on either host (invariant 441).
   */
  private async read(tool: string, json: Record<string, unknown>, opts: { reason: string; timeoutMs: number; fresh?: boolean; trigger: UsageTrigger }, resolve?: Resolve, retried = false): Promise<string> {
    // A server's own name may hold a colon (a Claude Code plugin's), so the listing says where it ends.
    const at = this.found?.tools.find(x => `${x.server}:${x.name}` === tool)?.server.length ?? tool.indexOf(":");
    // A name with a write shape is refused on every host, even when a recipe names it (sources-are-read-only).
    if (isWriteShaped(tool.slice(at + 1))) throw new Error(`${tool.slice(at + 1)} changes things, so Follow-up never calls it.`);
    const linked = this.found?.host !== "http" && this.linked ? linkedName(tool.slice(0, at)) : null;
    if (linked !== null) {
      try { const text = await this.linked!.call(linked, tool.slice(at + 1), json, opts.timeoutMs); this.reads.http++; return text; }
      catch (e) { throw httpFailure(e instanceof EndpointUnreachable ? e.reason : e, opts.timeoutMs); }
    }
    if (this.found?.host === "http" && this.http) {
      let text: string;
      try { text = await this.http.call(tool.slice(0, at), tool.slice(at + 1), json, opts.timeoutMs); }
      catch (e) {
        if (!(e instanceof EndpointUnreachable)) throw httpFailure(e, opts.timeoutMs);
        // The endpoint failed since discovery: say so, ask again (the usual hosts serve if it's still down), and read
        // once more on the host chosen now, resolved against its listing. A retry that fails keeps its reason in health.
        this.endpointError = endpointError(e.reason);
        if (retried) throw httpFailure(e.reason, opts.timeoutMs);
        const d = await this.discover("always").catch(() => null);
        const next = d ? (resolve ? await resolve() : { tool, json }) : null;
        if (!next) throw httpFailure(e.reason, opts.timeoutMs);
        return this.read(next.tool, next.json, opts, resolve, true);
      }
      this.reads.http++;
      return text;
    }
    if (this.found?.host === "agent" && this.agent) { const text = await this.agent.read(tool.slice(0, at), tool.slice(at + 1), json, opts); this.reads.agent++; return text; }
    let stdout: string;
    try { stdout = await this.run("mcpproxy", ["call", "tool-read", `--tool-name=${tool}`, `--json_args=${JSON.stringify(json)}`, `--reason=Follow-up: ${opts.reason}`, "--log-level=error", "-o", "json"], opts.timeoutMs); }
    catch (e) { throw readFailure(e, opts.timeoutMs); }
    const text = mcpproxyText(stdout);
    this.reads.mcpproxy++;
    return text;
  }

  /**
   * One read: the recipe's tool for `role`, with only the arguments its schema takes, through `tool-read`. Throws
   * NoSourceError when no (allowed) server has it.
   */
  async call(id: RecipeId, role: string, args: Record<string, unknown> | ((props: readonly string[]) => Record<string, unknown>), opts: { reason: string; timeoutMs: number; allowed?: (server: string) => boolean; fit?: boolean; fresh?: boolean; trigger: UsageTrigger }): Promise<string> {
    // Every recipe read is shaped to the tool's own schema and checked before it runs (invariant 441). A tool discovery
    // didn't list (none in practice) keeps the old rule: nothing unless the caller names its inputs.
    const resolve: Resolve = async () => {
      const tool = await this.tool(id, role, opts.allowed);
      if (!tool) return null;
      const schema = await this.schema(tool);
      // Arguments built from the tool's own inputs (a chat search's two shapes, chatSearchArgs), then shaped to its schema.
      const given = typeof args === "function" ? args(schema?.props ?? []) : args, built = id === "linear" ? linearArgs(role, schema, given) : given;
      return { tool, json: schema ? shapeArgs(schema, built, { fit: opts.fit }) : opts.fit === false ? built : fitArgs([], built) };
    };
    const first = await resolve();
    if (!first) {
      const matched = this.found?.matched ?? [];
      throw !matched.some(m => m.recipe === id) && unrecognized(matched, id).length ? new ToolsUnknownError(id) : new NoSourceError(id, role);
    }
    const text = await this.read(first.tool, first.json, opts, resolve);
    return id === "linear" ? linearReply(text) : text;
  }
}

/** A read that failed: a plain reason for the developer and agents, and the whole message behind it (`detail`, for Details). */
export class SourceReadError extends Error {
  constructor(message: string, readonly detail: string | null) { super(message); this.name = "SourceReadError"; }
}

const firstLine = (s: string) => s.split("\n").map(l => l.trim()).find(l => l && !/^Command failed:/.test(l)) ?? "";
/**
 * Why a `tool-read` run failed, in plain words: the tool's own error when mcpproxy printed one, else its stderr's first
 * line, never the command line (`Command failed: mcpproxy call tool-read …`, which execFile puts first). The whole
 * message stays in `detail`.
 */
export function readFailure(e: unknown, timeoutMs: number): Error {
  if (e instanceof ToolArgsError || e instanceof SourceReadError) return e;
  const err = (e ?? {}) as { message?: unknown; stdout?: unknown; stderr?: unknown; killed?: unknown; signal?: unknown; code?: unknown };
  const message = typeof err.message === "string" ? err.message : String(e);
  if (err.code === "ENOENT") return e as Error;
  const detail = message.slice(0, 4000);
  if (err.killed === true || err.signal === "SIGTERM") return new SourceReadError(`It didn't answer within ${Math.round(timeoutMs / 1000)} s.`, detail);
  const stdout = typeof err.stdout === "string" ? err.stdout : "";
  try { mcpproxyText(stdout); } catch (t) { const m = (t as Error).message; if (m && m !== "mcpproxy returned no result") return new SourceReadError(firstLine(m).slice(0, 200), detail); }
  const stderr = typeof err.stderr === "string" ? firstLine(err.stderr) : "";
  const reason = (stderr || firstLine(message) || "The read failed.").replace(/^(error|Error):\s*/, "");
  return new SourceReadError(reason.slice(0, 200), detail);
}

/** One line for an error; a refused or unreachable endpoint says so instead of fetch's "fetch failed". */
const NET_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH", "ECONNRESET", "EAI_AGAIN", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"]);
/** The first network error code in an error's cause chain (fetch nests it, sometimes in an AggregateError's errors). */
export function netCode(e: unknown, depth = 0): string | null {
  if (!e || typeof e !== "object" || depth > 4) return null;
  const o = e as { code?: unknown; cause?: unknown; errors?: unknown };
  if (typeof o.code === "string" && NET_CODES.has(o.code)) return o.code;
  for (const next of [o.cause, ...(Array.isArray(o.errors) ? o.errors : [])]) { const c = netCode(next, depth + 1); if (c) return c; }
  return null;
}
const oneLine = (e: unknown) => {
  const code = netCode(e);
  if (code) return `Nothing answered at the endpoint (${code}).`;
  const message = String((e as Error)?.message ?? e).split("\n")[0].replace(/\s+/g, " ").slice(0, 200);
  // fetch's own words say nothing about why: name the endpoint instead.
  return message === "fetch failed" ? "Nothing answered at the endpoint." : message;
};

/** Source health's line for an endpoint that couldn't serve: plain words and the reason (never the key or any data). */
export function endpointError(e: unknown): string {
  return `Couldn't read through the MCP endpoint, so sources are read the usual way: ${timedOut(e) ? "it didn't answer in time" : endpointReason(e)}.`;
}
const timedOut = (e: unknown) => ["TimeoutError", "AbortError"].includes((e as { name?: string })?.name ?? "");
/** Why alone, as a sentence without its full stop. */
export const endpointReason = (e: unknown): string => timedOut(e) ? "The endpoint didn't answer in time" : oneLine(e).replace(/\.$/, "");

/** The MCP endpoint's servers as the Sources card's health reads them: named by its listing, connected. */
export function endpointUpstreams(tools: readonly ReadTool[]): Upstream[] {
  const counts = new Map<string, number>();
  for (const t of tools) counts.set(t.server, (counts.get(t.server) ?? 0) + 1);
  return [...counts].map(([name, n]) => ({ name, host: "http" as const, enabled: true, connected: true, authenticated: true, oauth: false, quarantined: false, action: null, summary: null, tools: n, listed: true }));
}

/** Why an endpoint read failed, in plain words (a timeout as the CLI host words it). */
export function httpFailure(e: unknown, timeoutMs: number): Error {
  if (e instanceof ToolArgsError || e instanceof SourceReadError) return e;
  const err = e as { name?: string; message?: string };
  if (err?.name === "TimeoutError" || err?.name === "AbortError") return new SourceReadError(`It didn't answer within ${Math.round(timeoutMs / 1000)} s.`, null);
  const message = oneLine(e) || "The read failed.";
  return new SourceReadError(message, message);
}

/**
 * The worker's one source directory, its one host chain (one-source-host-chain): the MCP endpoint, then mcpproxy, then
 * the agent reader, set once by the worker, with one discovery and one read count. Every outside read in the worker goes
 * through it; nothing builds a directory of its own (a second one had no endpoint and no agent reader, so it always
 * shelled out to mcpproxy, and its reads never reached `hosts.reads`). Readers take a `SourceDirectory` (tests hand
 * them one over a fake `run`), never a run of their own.
 */
let shared: SourceDirectory | null = null;
export function sourceDirectory(): SourceDirectory { return shared ??= new SourceDirectory(liveRun); }
