import { readFileSync, realpathSync, statSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { z } from "zod";
import type { ReadTool, Upstream } from "../shared/brief-sources";
import {
  claudeAiLogin, claudeAuthStatusIsSafe, isWriteShaped, LISTING_SYSTEM, listedTools, listingPrompt, listingReplySchema, mergeFound, parseClaudeMcpList, parseCodexMcpList, parsePiMcpConfig, parsePiMcpList, parseReaderStream, piHasMcpList, piReadsItself, plannedResults,
  READ_SYSTEM, readPrompt, savedResultFile, savedResultText, streamResults, toolPrefix, type FoundServer,
} from "../shared/source-hosts";
import { childEnv, heldBy, HeldError, MAX_STDOUT, parseJsonReply, spawnJob, type AiJobs, type Hold, type Runner } from "./ai-jobs";
import { claudeReads, codexReads, codexTools, NoDirectReads, piFlat, piReads, piTools, type CliCall, type CliResult } from "./cli-reads";
import { refusedCalls, withGuard, type ToolGrant } from "./job-guard";
import { claudeEndpoint } from "./job-models";
import { JsonFileStore } from "./json-file-store";
import { cacheAge } from "../shared/cache-age";
import { STEP_AFTER_READ, type UsageTrigger } from "../shared/usage-record";
import { englishText } from "../shared/i18n";

/**
 * The agent reader (sources-need-no-proxy, docs/morning-brief.md#sources): Follow-up's outside reads on a host
 * without mcpproxy. The servers are the ones the developer's own agent CLIs list, asking only the harnesses that are on
 * in Paseo's provider settings (every one Follow-up knows while Paseo's providers aren't read yet): `claude mcp list`,
 * which includes the claude.ai connectors; `codex mcp list --json`; `pi mcp list --json` on Pi 0.99+, else
 * pi-mcp-adapter's own config file. Each comes with its CLI's own health. Each CLI makes
 * the reads of its own servers itself, with no turn and no model (a-read-needs-no-model, server/cli-reads.ts), and
 * Codex and Pi list their servers' tools the same way. Two things still take one guarded fast-model turn, both on
 * Claude Code: listing a new server's tools (`source-list`, kept in `source-tools.json`), and a read when its version
 * can't make one itself (`source-read`), whose result is taken from the event stream (`tool_use_result`), never from
 * the model's words. Both turns run through the AI-jobs runner (the hourly ceiling, the usage record, the job guard):
 * `outside`, always Claude, on the Summaries role's model when that role is Claude, else Haiku.
 * Nothing here creates a Paseo agent or wakes one, and with mcpproxy installed none of it runs (its host wins).
 *
 * Nothing runs unset (nothing-runs-unset): a background caller lists only servers the developer turned on, and reads
 * only through sources that are on (server/brief-sources.ts gates them); the developer's own Check sources again (or
 * Settings opening) lists the rest.
 */

export type CliRun = (command: string, args: string[], timeoutMs: number) => Promise<string>;

/** A background read of the same call within this reuses its result (the ranker's hourly run reads the morning's). */
export const READ_REUSE_MS = 3 * 60 * 60_000;
/** Reads asked within this of the first one gather into one reader turn (a-morning-is-one-read). */
export const ROUND_GATHER_MS = 300;
type GatheredRead = { key: string; round: number; host: FoundServer["host"]; server: string; tool: string; name: string; args: Record<string, unknown>; timeoutMs: number; trigger: UsageTrigger; result: Promise<string>;
  resolve: (text: string) => void; reject: (e: Error) => void };
/** Which servers not listed yet get a listing turn: none (viewing), the ones turned on, or all (Check sources again). */
export type ListScope = "none" | "wanted" | "all";
/** A server the CLI lists whose tools no turn has looked at yet: its health is the CLI's, and turning it on lists it. */
export const FOUND_NOT_LISTED = "Found, not looked at yet. Turn it on, or Check sources again, to see what Follow-up can read from it.";
/** The CLI server list is asked again after this (each ask health-checks every server, ~8 s for 23). */
export const SERVERS_TTL_MS = 60_000;
/** A server's tool list is asked again on Check sources again after this. */
export const LIST_MAX_AGE_MS = 24 * 60 * 60_000;
/** Servers per listing turn: each tool's shape is in the reply, so a turn's reply stays small. */
export const LIST_BATCH = 4;
/**
 * The most of one result the guarded turn puts in front of its model, in Claude Code's own setting (tokens). A longer
 * one goes to a file, which Follow-up reads itself: the model only makes the call, so it never needs the words.
 */
export const RESULT_TOKENS = 1_000;
/** How long opening Settings may wait for one new server's tools; Check sources again waits longer. */
export const VIEW_LIST_MS = 10_000;
/** A Claude Code that says it can't make a read itself is asked again after this: it may have been updated. */
export const CLAUDE_AGAIN_MS = 24 * 60 * 60_000;
/** A server only an older Pi lists: that Pi can't make a read without a model. */
export const piTooOld = (): string => englishText().settings.sourceHosts.piTooOld;
/** Two servers of one CLI whose names read alike there: neither can be read. */
const sameName = (s: FoundServer, other: string): string => englishText().settings.sourceHosts.sameName.replaceAll("{{name}}", s.name).replaceAll("{{other}}", other).replaceAll("{{app}}", s.host === "pi" ? "Pi" : "Claude Code");
/** The harnesses (Paseo provider ids) whose MCP servers the reader can list. */
export const HARNESSES = ["claude", "codex", "pi"] as const;

const readToolSchema = z.object({ server: z.string(), name: z.string(), description: z.string(), props: z.array(z.string()), required: z.array(z.string()),
  params: z.record(z.string(), z.object({ type: z.string().nullable(), description: z.string(), items: z.string().nullable().optional(), enum: z.array(z.union([z.string(), z.number(), z.boolean()])).optional() })).optional() });
const sourceToolsFileSchema = z.object({
  version: z.literal(1),
  /** Each listed server: when, and its read tools (write-shaped ones never stored). */
  servers: z.record(z.string(), z.object({ at: z.string(), tools: z.array(readToolSchema) })),
});
type SourceToolsFile = z.infer<typeof sourceToolsFileSchema>;

export class SourceToolsStore extends JsonFileStore<SourceToolsFile> {
  constructor(directory: string) { super({ path: join(directory, "source-tools.json"), schema: sourceToolsFileSchema as never, empty: () => ({ version: 1, servers: {} }) }); }
}

/** What a reader turn's runner hands the job runner: the stream's calls and loads, never the model's prose for a read. */
const streamReplySchema = z.object({
  loaded: z.array(z.string()),
  calls: z.array(z.object({ id: z.string(), name: z.string(), input: z.unknown(), ok: z.boolean().nullable(), text: z.string().nullable() })),
  reply: z.string(),
});
type StreamReply = z.infer<typeof streamReplySchema>;

const CLI_READS = { claudeReads, codexReads, codexTools, piReads, piTools };
export type CliReads = typeof CLI_READS;

export type AgentReaderDeps = {
  jobs: AiJobs;
  store: SourceToolsStore;
  /** The Summaries role (agentSettings.role("about")): its model when it is Claude. */
  role: () => Promise<{ provider: string; model: string | null }>;
  /** Servers the developer turned on (by server name): a background discovery lists only these. */
  wanted: () => Promise<ReadonlySet<string>>;
  run: CliRun;
  /** The `claude` command (tests: a fake that writes a stream). */
  claude?: string;
  /**
   * The providers that are on in Paseo's provider settings (its provider snapshot, read through the SDK), or null
   * while Paseo's providers aren't read yet: then every harness Follow-up knows is asked. Absent: every harness.
   */
  harnesses?: () => Promise<ReadonlySet<string> | null>;
  /** The reads each CLI makes itself, with no model (server/cli-reads.ts); tests pass fakes. */
  cli?: Partial<CliReads>;
  /** Pi's agent folder, where pi-mcp-adapter keeps its config (PI_CODING_AGENT_DIR, else ~/.pi/agent). */
  piAgentDir?: string;
  /** Where Claude Code keeps user-scoped servers (`~/.claude.json`), so a read can load them under `--setting-sources ""`. */
  claudeJson?: string;
  /** Claude Code's config folder (tool results it keeps on disk are removed after each turn). */
  claudeConfigDir?: string;
  now?: () => number;
  /** The gather window (tests: 0 or a few ms). Default ROUND_GATHER_MS. */
  gatherMs?: number;
};

/** Pi's agent folder, as Pi and pi-mcp-adapter resolve it: PI_CODING_AGENT_DIR (a leading ~ is home), else ~/.pi/agent. */
export function piAgentDir(env: NodeJS.ProcessEnv = process.env): string {
  const set = env.PI_CODING_AGENT_DIR?.trim();
  if (!set) return join(homedir(), ".pi", "agent");
  return set === "~" ? homedir() : set.startsWith("~/") ? join(homedir(), set.slice(2)) : set;
}

/**
 * Where Claude Code keeps user-scoped servers: `$CLAUDE_CONFIG_DIR/.claude.json` when that is set, else
 * `~/.claude.json` (beside the ~/.claude folder, never inside it). The one place the agent reader resolves it, so the
 * first turn reads the same file as every later one (#980).
 */
export function claudeJsonPath(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const dir = env.CLAUDE_CONFIG_DIR?.trim();
  return dir ? join(dir, ".claude.json") : join(home, ".claude.json");
}

const missing = (e: unknown) => (e as { code?: unknown })?.code === "ENOENT";
const oneLine = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0].replace(/\s+/g, " ").slice(0, 200);

/** Why `claude mcp list` failed, by kind: never its arguments or what it printed, which can hold a server's address. */
export function claudeListFailure(e: unknown): string {
  const x = e as { killed?: unknown; signal?: unknown; code?: unknown } | null;
  if (x?.killed || x?.signal === "SIGTERM" || x?.code === "ETIMEDOUT") return "Claude Code didn't list its servers in time.";
  if (typeof x?.code === "number") return `Claude Code couldn't list its servers (exit code ${x.code}).`;
  return "Claude Code's list of servers couldn't be read.";
}

export class AgentReader {
  private found: { at: number; servers: FoundServer[] } | null = null;
  private pendingServers: Promise<FoundServer[]> | null = null;
  private listing: Promise<void> | null = null;
  private listErrors = new Map<string, string>();
  /** Servers whose listing turn waits for room in the hour, and until when. */
  private listHeld = new Map<string, HeldError>();
  /** Why Claude Code's last server list failed, in one line with no argument or output; null when it answered. */
  private claudeDown: string | null = null;
  /** What Claude Code listed when it last answered: its rows stay, saying why, and nothing takes them as reachable now. */
  private lastClaude: FoundServer[] = [];
  /** The servers Claude Code listed before and couldn't be asked about now. */
  private unchecked(servers: readonly FoundServer[]): FoundServer[] { return this.claudeDown ? this.lastClaude.filter(s => !servers.some(x => x.name === s.name)) : []; }
  /** The one agent CLI whose server list failed while the others answered, for the Sources card. */
  listError(): string | null { return this.claudeDown; }
  /** `round`: which round read it; a later one's reply is the newer one, whichever ends first. */
  private reads = new Map<string, { at: number; text: string; round: number }>();
  /** Turns started, for tests and the scale check. */
  turns = 0;
  constructor(private d: AgentReaderDeps) {}
  private now() { return this.d.now?.() ?? Date.now(); }

  /** The servers the developer turned on: the only ones a recipe's read may use (SourceDirectory.tool). */
  wantedNow(): Promise<ReadonlySet<string>> { return this.d.wanted(); }

  private account: { at: number; claudeAi: boolean } | null = null;
  /**
   * Whether Claude Code is here, on in Paseo, and signed in with a claude.ai account: only that one gets the account's
   * claude.ai connectors (an API key, Bedrock or Vertex gets none). `claude auth status` reads its own login, no model.
   * One too old to be asked counts when it lists a connector or its own file names an account.
   */
  async claudeAi(): Promise<boolean> {
    if (this.account && cacheAge(this.now(), this.account.at) < SERVERS_TTL_MS) return this.account.claudeAi;
    const on = await this.d.harnesses?.().catch(() => null) ?? null;
    const claudeAi = on && !on.has("claude") ? false : await (async () => {
      const claude = this.d.claude ?? "claude";
      try {
        if (!claudeAuthStatusIsSafe(await this.d.run(claude, ["--version"], 15_000))) return (await this.servers()).some(s => s.connector)
          || !!(JSON.parse(await readFile(this.d.claudeJson ?? claudeJsonPath(), "utf8").catch(() => "{}")) as { oauthAccount?: unknown }).oauthAccount;
        return claudeAiLogin(await this.d.run(claude, ["auth", "status", "--json"], 15_000));
      } catch (e) {
        // Signed out, it exits 1 with the same JSON on stdout.
        const stdout = (e as { stdout?: unknown })?.stdout;
        return typeof stdout === "string" && claudeAiLogin(stdout);
      }
    })();
    this.account = { at: this.now(), claudeAi };
    return claudeAi;
  }

  /** The servers every harness that's on lists (Claude Code's first). None installed: none, not an error. */
  servers(fresh = false): Promise<FoundServer[]> {
    if (this.found && !fresh && cacheAge(this.now(), this.found.at) < SERVERS_TTL_MS) return Promise.resolve(this.found.servers);
    return this.pendingServers ??= (async () => {
      const on = await this.d.harnesses?.().catch(() => null) ?? null;
      const asked = (id: typeof HARNESSES[number]) => !on || on.has(id);
      const ask = async (command: string, args: string[], parse: (t: string) => FoundServer[]) => {
        try { return parse(await this.d.run(command, args, 30_000)); } catch (e) { if (missing(e)) return null; throw e; }
      };
      const [claude, codex, pi] = await Promise.all([
        asked("claude") ? ask(this.d.claude ?? "claude", ["mcp", "list"], parseClaudeMcpList).then(s => { this.claudeDown = null; this.lastClaude = s ?? []; return s; }, e => { this.claudeDown = claudeListFailure(e); return null; }) : (this.claudeDown = null, this.lastClaude = [], null),
        asked("codex") ? ask("codex", ["mcp", "list", "--json"], parseCodexMcpList).catch(() => null) : null,
        asked("pi") ? this.piServers().catch(() => null) : null,
      ]);
      this.names = { claude: claude ?? [], codex: codex ?? [], pi: pi ?? [] };
      const servers = mergeFound(claude ?? [], codex ?? [], pi ?? []);
      // One CLI's failure is its own: the others' servers read on. With nothing else to show, it is the whole answer.
      if (this.claudeDown && !servers.length && !this.lastClaude.length) throw new Error(this.claudeDown);
      this.found = { at: this.now(), servers };
      return servers;
    })().finally(() => { this.pendingServers = null; });
  }

  /**
   * Pi's servers: `pi mcp list --json` on Pi 0.99+ (it exits 1 when a server isn't connected, with the list still
   * on stdout); an older Pi is never asked it (it would take "mcp list" as a prompt), so pi-mcp-adapter's own
   * config file names them. Both are reads: nothing is added, changed or signed in.
   */
  private async piServers(): Promise<FoundServer[] | null> {
    let version: string;
    try { version = await this.d.run("pi", ["--version"], 15_000); } catch (e) { if (missing(e)) return null; throw e; }
    this.piOld = !piReadsItself(version);
    if (piHasMcpList(version)) {
      try { return parsePiMcpList(await this.d.run("pi", ["mcp", "list", "--json"], 30_000)); } catch (e) {
        const stdout = (e as { stdout?: unknown })?.stdout;
        if (typeof stdout === "string" && stdout.trim()) return parsePiMcpList(stdout);
        throw e;
      }
    }
    const dir = this.d.piAgentDir ?? piAgentDir();
    const files = await Promise.all(["mcp-adapter.json", "mcp.json"].map(f => readFile(join(dir, f), "utf8").catch(() => "")));
    return mergeFound(...files.map(parsePiMcpConfig));
  }

  /** Each server as the Sources card's health reads it, with what the reader knows about its tools. */
  async upstreams(fresh = false): Promise<Upstream[]> {
    const [servers, file] = await Promise.all([this.servers(fresh), this.d.store.read()]);
    const down = new Set(this.unchecked(servers).map(s => s.name));
    return [...servers, ...this.unchecked(servers)].map(s => {
      const listed = file.servers[s.name]; const held = down.has(s.name) ? undefined : this.listHeld.get(s.name);
      const twin = this.twin(s); const old = !!twin || s.host === "pi" && this.piOld;
      const note = twin ? sameName(s, twin) : old ? piTooOld() : held?.message ?? this.listErrors.get(s.name) ?? (listed ? (listed.tools.length ? null : "Only has tools that change things, so the brief stays away.") : FOUND_NOT_LISTED);
      return { name: s.name, host: s.host, connector: s.connector, enabled: true, connected: s.state === "connected" && !down.has(s.name), ...(down.has(s.name) ? { unchecked: this.claudeDown! } : {}), ...(twin ? { sameName: note! } : {}), ...(held ? { heldUntil: held.until, heldRetry: held.retry } : {}), authenticated: s.state !== "sign-in", oauth: s.state === "sign-in", quarantined: false,
        action: old ? "pending" : s.state === "sign-in" ? "login" : s.state === "pending" ? "pending" : null, summary: note, listError: this.listErrors.get(s.name) ?? null, tools: listed?.tools.length ?? 0, listed: old || !!listed };
    });
  }

  /**
   * The read tools of every connected server. A server not listed yet is listed (one turn per
   * LIST_BATCH servers) when `list` is "all" (Check sources again), or when it's one they turned on ("wanted").
   * "none" (viewing: Settings opening) takes no turn, so viewing never spends. Codex and Pi list their own servers with no turn:
   * a check asks those again each time, so a changed tool is seen the same day, and viewing asks a new one once, for
   * VIEW_LIST_MS at most: one that failed waits for the developer's check.
   */
  async tools(opts: { fresh?: boolean; list: ListScope; trigger?: UsageTrigger }): Promise<ReadTool[]> {
    const all = await this.servers(opts.fresh);
    const servers = all.filter(s => s.state === "connected" && !(s.host === "pi" && this.piOld) && !this.twin(s));
    const file = await this.d.store.read();
    const wanted = opts.list === "wanted" ? await this.d.wanted() : null;
    // The developer's Check sources again also lists again a server kept with no tools: an empty listing may be a turn
    // that never loaded the server, not a server with only write tools, and only an explicit action spends on it.
    const stale = (name: string) => { const l = file.servers[name]; return !l || (opts.list === "all" && opts.fresh && (!l.tools.length || cacheAge(this.now(), Date.parse(l.at)) > LIST_MAX_AGE_MS)); };
    const free = (s: FoundServer) => s.host !== "claude" && !!opts.fresh;
    const due = opts.list === "none" ? servers.filter(s => free(s) && !file.servers[s.name] && !this.listErrors.has(s.name)) : servers.filter(s => (stale(s.name) || free(s)) && (!wanted || wanted.has(s.name)));
    if (due.length) await (this.listing ??= this.list(due.map(s => s.name), opts.trigger ?? (opts.list === "all" ? "developer" : "background"), opts.list === "none" ? VIEW_LIST_MS : undefined).finally(() => { this.listing = null; }));
    const now = await this.d.store.read();
    // A server Claude Code couldn't be asked about keeps its source; read() asks again and says why when it still can't.
    return [...servers, ...this.unchecked(all)].flatMap(s => now.servers[s.name]?.tools ?? []);
  }

  /**
   * One listing turn for these servers now (setup's test of a server no turn has looked at, or one kept with no tools):
   * an explicit action, so an empty listing gets another turn.
   */
  async listServers(names: string[], trigger: UsageTrigger): Promise<void> {
    const file = await this.d.store.read();
    const due = names.filter(n => !file.servers[n]?.tools.length);
    if (due.length) await this.list(due, trigger);
  }

  /** Codex and Pi say their servers' tools themselves: no turn. A server that didn't answer keeps what was listed before. */
  private async listItself(host: "codex" | "pi", names: string[], timeoutMs?: number): Promise<void> {
    try {
      const { tools, errors } = await this.cli[host === "pi" ? "piTools" : "codexTools"](names, { others: this.names[host], timeoutMs });
      const at = new Date(this.now()).toISOString();
      const listed = names.filter(s => !errors[s]);
      if (listed.length) await this.d.store.mutate(f => { for (const s of listed) f.servers[s] = { at, tools: tools.filter(t => t.server === s) }; });
      for (const s of names) if (errors[s]) this.listErrors.set(s, `Couldn't list its tools: ${oneLine(errors[s])}`); else this.listErrors.delete(s);
    } catch (e) { for (const s of names) this.listErrors.set(s, `Couldn't list its tools: ${oneLine(e)}`); }
  }

  private async model(): Promise<string> { const role = await this.d.role(); return role.provider === "claude" && role.model ? role.model : "haiku"; }
  /** Whether listings that waited still do, asked without listing: what holds them now, on their rows too. */
  async listingHold(): Promise<Hold | null> {
    const hold = await this.d.jobs.hold({ provider: "claude", model: await this.model() }, STEP_AFTER_READ);
    if (hold) for (const s of this.listHeld.keys()) this.listHeld.set(s, new HeldError(hold));
    return hold;
  }

  private async list(all: string[], trigger: UsageTrigger, timeoutMs?: number): Promise<void> {
    const hosts = new Map((await this.servers()).map(s => [s.name, s.host]));
    await Promise.all((["codex", "pi"] as const).map(async host => { const mine = all.filter(n => hosts.get(n) === host); if (mine.length) await this.listItself(host, mine, timeoutMs); }));
    const names = all.filter(n => !["codex", "pi"].includes(hosts.get(n) ?? ""));
    for (let i = 0; i < names.length; i += LIST_BATCH) {
      const batch = names.slice(i, i + LIST_BATCH);
      try {
        const r = await this.turn({ name: "source-list", prompt: listingPrompt(batch), system: LISTING_SYSTEM, grant: { ToolSearch: {} }, servers: batch, maxTurns: batch.length + 3, timeoutMs: 240_000, trigger, maxOutputChars: 600_000 });
        const reply = listingReplySchema.safeParse(parseJsonReply(r.reply));
        if (!reply.success) throw new Error("The listing reply wasn't the tool list.");
        const tools = listedTools(reply.data, new Set(r.loaded), batch);
        const at = new Date(this.now()).toISOString();
        await this.d.store.mutate(f => { for (const s of batch) f.servers[s] = { at, tools: tools.filter(t => t.server === s) }; });
        for (const s of batch) { this.listErrors.delete(s); this.listHeld.delete(s); }
      } catch (e) {
        // Held: this batch and the ones after it wait for the same room, and none of them failed.
        if (e instanceof HeldError) { for (const s of names.slice(i)) { this.listErrors.delete(s); this.listHeld.set(s, e); } return; }
        for (const s of batch) this.listHeld.delete(s);
        for (const s of batch) this.listErrors.set(s, `Couldn't list its tools: ${oneLine(e)}`); }
    }
  }

  /**
   * One read: `tool` of `server` with exactly `args`, its result from the event stream. A background caller reuses
   * the same call's result for READ_REUSE_MS; `fresh` (a Retry, the developer's own read) never does.
   *
   * A morning is one read (invariant 324, a-morning-is-one-read): reads asked within ROUND_GATHER_MS of each other
   * gather into ONE run of each CLI (the morning round's Linear pages, chat, calendar and Compass reads together);
   * each caller still gets its own call's result. The same call asked twice in a round is made once.
   */
  async read(server: string, tool: string, args: Record<string, unknown>, opts: { reason: string; timeoutMs: number; fresh?: boolean; trigger: UsageTrigger }): Promise<string> {
    if (isWriteShaped(tool)) throw new Error(`${tool} changes things, so Follow-up never calls it.`);
    const s = (await this.servers()).find(x => x.name === server);
    if (!s && this.claudeDown) throw new Error(`${server} couldn't be checked: ${this.claudeDown}`);
    if (!s) throw new Error(`${server} isn't listed by your agent CLI any more.`);
    if (s.host === "pi" && this.piOld) throw new Error(piTooOld());
    const name = toolPrefix(server) + tool;
    if (this.reachesAnother(s.host, server, tool)) throw new Error(`${tool} could be read as another server's tool, so Follow-up doesn't call it.`);
    // The server's own name: `a.b` and `a_b` are one in `name`, and one server's reply is never another's.
    const key = JSON.stringify([s.host, server, tool, args]);
    const kept = this.reads.get(key);
    if (kept && !opts.fresh && cacheAge(this.now(), kept.at) < READ_REUSE_MS) return kept.text;
    const joined = this.round?.calls.find(c => c.key === key);
    // A call already in this round (not run yet) is the same read, fresh or not.
    if (joined) return joined.result;
    const round = this.round ??= this.openRound();
    let settle!: { resolve: (t: string) => void; reject: (e: Error) => void };
    const result = new Promise<string>((resolve, reject) => { settle = { resolve, reject }; });
    round.calls.push({ key, round: round.n, host: s.host, server, tool, name, args, timeoutMs: opts.timeoutMs, trigger: opts.trigger, result, ...settle });
    return result;
  }

  private rounds = 0;
  private round: { n: number; calls: GatheredRead[] } | null = null;
  private openRound(): { n: number; calls: GatheredRead[] } {
    const round = { n: ++this.rounds, calls: [] as GatheredRead[] };
    setTimeout(() => { if (this.round === round) this.round = null; for (const host of HARNESSES) void this.runHost(host, round.calls.filter(c => c.host === host)); }, this.d.gatherMs ?? ROUND_GATHER_MS);
    return round;
  }
  /** What each CLI itself listed last, a server two of them list included: a read switches off the ones it doesn't read. */
  private names: Record<FoundServer["host"], readonly FoundServer[]> = { claude: [], codex: [], pi: [] };
  /** Pi here is older than its own reads (piReadsItself): its servers are listed with a line saying to update it. */
  private piOld = false;
  /** Until then Claude Code's reads are the guarded turn: the one here couldn't make a read itself. */
  private claudeTurnsUntil = 0;
  private get cli(): CliReads { return { ...CLI_READS, ...this.d.cli }; }
  /**
   * Claude Code and Pi call a tool by one flat name, so server `a.b`'s tool is also server `a_b`'s, and server
   * `a`'s tool `b__x` is also server `a__b`'s `x`. Such a call is never made: nothing meant for one server may reach another (a-reply-leads-only-to-its-own-server).
   */
  private reachesAnother(host: FoundServer["host"], server: string, tool: string): boolean {
    if (host === "codex") return false;
    const flat = this.flat(host);
    return this.names[host].some(({ name: o }) => o !== server && flat(o, "").length >= flat(server, "").length && flat(server, tool).startsWith(flat(o, "")));
  }
  private flat(host: FoundServer["host"]) { return (s: string, t: string) => host === "pi" ? piFlat(s, t) : toolPrefix(s) + t; }
  /** The other server of its CLI that no tool name tells from this one (`a.b` and `a_b`): its row says so before anyone turns it on, and no listing is spent on it. */
  private twin(s: Pick<FoundServer, "host" | "name">): string | null {
    if (s.host === "codex") return null;
    const flat = this.flat(s.host);
    return this.names[s.host].find(o => o.name !== s.name && flat(o.name, "") === flat(s.name, ""))?.name ?? null;
  }
  /**
   * One CLI's reads of a round, made by the CLI in one run with no model (a-read-needs-no-model). Only a Claude Code too
   * old for that falls back to the guarded reader turn; Codex and Pi have none, so an old one says to update it.
   */
  private async runHost(host: FoundServer["host"], calls: GatheredRead[]): Promise<void> {
    if (!calls.length) return;
    if (host === "claude" && this.now() < this.claudeTurnsUntil) return this.runRound(calls);
    const planned = calls.map((c): CliCall => ({ server: c.server, tool: c.tool, args: c.args, timeoutMs: c.timeoutMs }));
    try {
      const onResult = (i: number, r: CliResult) => this.settle([calls[i]], [r]);
      this.settle(calls, host === "claude" ? await this.cli.claudeReads(planned, { command: this.d.claude, env: childEnv({}), mcp: await this.mcpConfig([...new Set(calls.map(c => c.server))]), onResult })
        : await this.cli[host === "pi" ? "piReads" : "codexReads"](planned, { others: this.names[host], onResult }));
    } catch (e) {
      if (host === "claude" && e instanceof NoDirectReads) { if (e.old) this.claudeTurnsUntil = this.now() + CLAUDE_AGAIN_MS; return this.runRound(calls); }
      const error = e instanceof Error ? e : new Error(String(e));
      for (const c of calls) c.reject(error);
    }
  }
  /** Each caller gets its own call's result, kept for READ_REUSE_MS. */
  private settle(calls: GatheredRead[], results: readonly CliResult[]): void {
    const at = this.now();
    calls.forEach((c, i) => {
      const res = results[i];
      if (!res?.ok) return c.reject(new Error(res?.error ?? "The read returned nothing."));
      // Kept once, and never over a later round's: this one may have waited on a slow call since.
      if ((this.reads.get(c.key)?.round ?? 0) < c.round) this.reads.set(c.key, { at, text: res.text, round: c.round });
      c.resolve(res.text);
    });
    for (const [k, v] of this.reads) if (cacheAge(this.now(), v.at) >= READ_REUSE_MS) this.reads.delete(k);
  }
  /** The guarded reader turn, for a Claude Code that can't make a read itself. */
  private async runRound(calls: GatheredRead[]): Promise<void> {
    const planned = calls.map(c => ({ name: c.name, args: c.args }));
    // The developer's own read in the round makes the turn theirs in the usage record.
    const trigger = calls.find(c => c.trigger !== "background")?.trigger ?? "background";
    try {
      const r = await this.turn({ name: "source-read", prompt: readPrompt(planned), system: READ_SYSTEM, grant: Object.fromEntries([["ToolSearch", {}], ...calls.map(c => [c.name, {}])]),
        servers: [...new Set(calls.map(c => c.server))], maxTurns: calls.length + 3,
        // The longest read's own bound plus the CLI's start and the tool search; each further call adds a little.
        timeoutMs: Math.max(...calls.map(c => c.timeoutMs)) + 60_000 + (calls.length - 1) * 10_000, trigger, maxOutputChars: Math.min(32, 8 * calls.length) * 1024 * 1024 });
      this.settle(calls, plannedResults(r, planned));
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e));
      for (const c of calls) c.reject(error);
    }
  }

  /** User-scoped servers' entries from Claude Code's own file, passed with --mcp-config (claude.ai connectors need none). */
  private async mcpConfig(servers: readonly string[]): Promise<string | null> {
    const wanted = servers.filter(s => !/^claude\.ai /.test(s));
    if (!wanted.length) return null;
    try {
      const all = (JSON.parse(await readFile(this.d.claudeJson ?? claudeJsonPath(), "utf8")) as { mcpServers?: Record<string, unknown> }).mcpServers ?? {};
      const picked = Object.fromEntries(wanted.filter(s => all[s] && typeof all[s] === "object").map(s => [s, all[s]]));
      return Object.keys(picked).length ? JSON.stringify({ mcpServers: picked }) : null;
    } catch { return null; }
  }
  private configDir() { return this.d.claudeConfigDir ?? process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"); }

  private async turn(t: { name: string; prompt: string; system: string; grant: ToolGrant; servers: string[]; maxTurns: number; timeoutMs: number; trigger: UsageTrigger; maxOutputChars: number }): Promise<StreamReply> {
    this.turns++;
    const model = await this.model();
    const mcp = await this.mcpConfig(t.servers);
    const command = this.d.claude ?? "claude";
    const configDir = this.configDir();
    // The other servers' tools never reach the turn: some Claude Code versions put every one in each request.
    const flat = t.servers.map(s => toolPrefix(s));
    const others = this.names.claude.map(s => toolPrefix(s.name)).filter(o => !flat.some(f => f.startsWith(o) || o.startsWith(f))).map(o => o.slice(0, -2));
    const runner: Runner = async input => {
      const cwd = await realpath(await mkdtemp(join(tmpdir(), "follow-up-read-")));
      try {
        const saved = new SavedResults(join(configDir, "projects", projectFolder(cwd)), t.maxOutputChars);
        const read = (guard: { args: string[]; env: Record<string, string> }) => spawnJob(command, [...readerArgs({ model: input.model, system: input.system, maxTurns: t.maxTurns, allowed: Object.keys(t.grant), mcp, others }), ...guard.args], input.prompt, stdout => {
          const s = parseReaderStream(stdout);
          if (s.error && !s.calls.length) throw new Error(`Claude returned no reply (${s.error}).`);
          const reply: StreamReply = { loaded: s.loaded, calls: s.calls.map(c => ({ id: c.id, name: c.name, input: c.input, ...saved.result(c) })), reply: s.reply ?? "" };
          return { text: JSON.stringify(reply), costUsd: s.costUsd, inputTokens: s.inputTokens, cachedInputTokens: s.cachedInputTokens, outputTokens: s.outputTokens, ...(refusedCalls(s.denials).length ? { refused: refusedCalls(s.denials) } : {}) };
        }, input, childEnv({ MAX_MCP_OUTPUT_TOKENS: String(RESULT_TOKENS), ...guard.env }), { cwd, maxStdout: t.maxOutputChars + 4 * MAX_STDOUT, onStdout: chunk => saved.heard(chunk) });
        return await withGuard(t.grant, await claudeEndpoint(process.env), read);
      } finally {
        // Claude Code keeps a large tool result on disk under its project folder for this cwd: none of it stays.
        await Promise.all([rm(cwd, { recursive: true, force: true }), rm(join(configDir, "projects", projectFolder(cwd)), { recursive: true, force: true })]).catch(() => undefined);
      }
    };
    const r = await this.d.jobs.run({ name: t.name, outside: true, provider: "claude", model, thinking: null, prompt: t.prompt, system: t.system, schema: streamReplySchema, runner, timeoutMs: t.timeoutMs, maxPromptChars: 20_000, maxOutputChars: t.maxOutputChars, trigger: t.trigger, keep: STEP_AFTER_READ });
    if (!r.ok) throw heldBy(r) ?? new Error(r.error);
    return r.value;
  }
}

/** The folder Claude Code keeps a working directory's files under, in its `projects`. */
const projectFolder = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, "-");
/**
 * The results a reader turn's Claude Code put in a file because they were over RESULT_TOKENS. Read as soon as the stream
 * names one: a newer Claude Code deletes it when it exits. The name comes from a tool's text, so only a file in this
 * turn's own folder, named after the call's own tool, is that call's result.
 */
class SavedResults {
  private files = new Map<string, string>(); private line = "";
  constructor(private folder: string, private maxBytes: number) {}
  heard(chunk: string): void {
    const lines = (this.line + chunk).split("\n"); this.line = lines.pop()!;
    for (const line of lines) if (line.includes("Output has been saved to ")) for (const c of streamResults(line)) { const file = savedResultFile(c); if (file) this.keep(file); }
  }
  private keep(file: string): void {
    if (this.files.has(file)) return;
    try {
      const real = realpathSync(file);
      if (!real.startsWith(realpathSync(this.folder) + sep) || basename(dirname(real)) !== "tool-results" || statSync(real).size > this.maxBytes) return;
      this.files.set(file, readFileSync(real, "utf8"));
    } catch { /* gone: result() says so */ }
  }
  result(c: { name: string; ok: boolean | null; text: string | null }): { ok: boolean | null; text: string | null } {
    const file = c.ok ? savedResultFile(c.text) : null;
    if (!file) return { ok: c.ok, text: c.text };
    this.keep(file);
    // "mcp-<server>-<tool>-<its own mark>.txt"
    const plain = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "-");
    const text = plain(basename(file).replace(/-[^-]*$/, "")) === plain(c.name) ? this.files.get(file) : undefined;
    this.files.delete(file); // One call's, once.
    return text === undefined ? { ok: false, text: "The reply was too long for this Claude Code to hand over whole. Update it, or ask for less." } : { ok: true, text: savedResultText(text) };
  }
}

/**
 * One reader turn's flags: the event stream (whole tool results), no saved session, no settings, hooks, skills or
 * CLAUDE.md (`--setting-sources ""`, which still loads the claude.ai connectors), user-scoped servers by
 * `--mcp-config`, and only the granted tools allowed. The job guard's hook refuses anything else before it runs.
 * `--tools ToolSearch`: of Claude Code's own tools only the search is offered (the servers' tools stay): the rest were
 * 50,000 to 84,000 characters sent again with every step (2026-12-24, 2.1.220 to 2.1.354). `others`: servers switched off.
 */
export function readerArgs(o: { model: string; system: string; maxTurns: number; allowed: string[]; mcp: string | null; others?: string[] }): string[] {
  return ["-p", "--model", o.model, "--output-format", "stream-json", "--verbose", "--max-turns", String(o.maxTurns), "--no-session-persistence",
    "--setting-sources", "", "--disable-slash-commands", "--system-prompt", o.system, "--tools", "ToolSearch", "--allowedTools", o.allowed.join(","), ...(o.others?.length ? ["--disallowedTools", o.others.join(",")] : []), ...(o.mcp ? ["--mcp-config", o.mcp] : [])];
}
