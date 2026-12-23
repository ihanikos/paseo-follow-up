import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { ReadTool, Upstream } from "../shared/brief-sources";
import {
  isWriteShaped, LISTING_SYSTEM, listedTools, listingPrompt, listingReplySchema, mergeFound, parseClaudeMcpList, parseCodexMcpList, parsePiMcpConfig, parsePiMcpList, parseReaderStream, piHasMcpList, plannedResults,
  READ_SYSTEM, readPrompt, toolPrefix, type FoundServer,
} from "../shared/source-hosts";
import { childEnv, parseJsonReply, spawnJob, type AiJobs, type Runner } from "./ai-jobs";
import { refusedCalls, withGuard, type ToolGrant } from "./job-guard";
import { claudeEndpoint } from "./job-models";
import { JsonFileStore } from "./json-file-store";
import { cacheAge } from "../shared/cache-age";
import type { UsageTrigger } from "../shared/usage-record";
import { englishText } from "../shared/i18n";

/**
 * The agent reader (sources-need-no-proxy, docs/morning-brief.md#sources): Follow-up's outside reads on a host
 * without mcpproxy. The servers are the ones the developer's own agent CLIs list, asking only the harnesses that are on
 * in Paseo's provider settings (every one Follow-up knows while Paseo's providers aren't read yet): `claude mcp list`,
 * which includes the claude.ai connectors; `codex mcp list --json`; `pi mcp list --json` on Pi 0.99+, else
 * pi-mcp-adapter's own config file. Each comes with its CLI's own health. Only Claude Code's servers are read: Codex
 * and Pi have no per-call guard Follow-up can put on a read yet, so theirs are listed with a line saying so. What tools a server has comes from one
 * guarded fast-model turn per new server (`source-list`), kept in `source-tools.json`; a read is one guarded turn
 * (`source-read`) whose result is taken from Claude Code's event stream (`tool_use_result`), never from the model's
 * words. Both turns run through the AI-jobs runner (the hourly ceiling, the usage record, the job guard): `outside`,
 * always Claude (the servers are Claude Code's), on the Summaries role's model when that role is Claude, else Haiku.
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
type GatheredRead = { key: string; server: string; name: string; args: Record<string, unknown>; timeoutMs: number; trigger: UsageTrigger; result: Promise<string>;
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
/** A Codex-only server: Codex has no per-call guard Follow-up can put on a read yet. */
export const CODEX_ONLY = "Reads need Claude Code or mcpproxy.";
/** A Pi-only server: Pi has no per-call guard Follow-up can put on a read yet. */
export const piOnly = (): string => englishText().settings.sourceHosts.piOnly;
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

export class AgentReader {
  private found: { at: number; servers: FoundServer[] } | null = null;
  private pendingServers: Promise<FoundServer[]> | null = null;
  private listing: Promise<void> | null = null;
  private listErrors = new Map<string, string>();
  private reads = new Map<string, { at: number; text: string }>();
  /** Turns started, for tests and the scale check. */
  turns = 0;
  constructor(private d: AgentReaderDeps) {}
  private now() { return this.d.now?.() ?? Date.now(); }

  /** The servers the developer turned on: the only ones a recipe's read may use (SourceDirectory.tool). */
  wantedNow(): Promise<ReadonlySet<string>> { return this.d.wanted(); }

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
        asked("claude") ? ask(this.d.claude ?? "claude", ["mcp", "list"], parseClaudeMcpList) : null,
        asked("codex") ? ask("codex", ["mcp", "list", "--json"], parseCodexMcpList).catch(() => null) : null,
        asked("pi") ? this.piServers().catch(() => null) : null,
      ]);
      const servers = mergeFound(claude ?? [], codex ?? [], pi ?? []);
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
    return servers.map(s => {
      const listed = file.servers[s.name];
      const note = s.host === "codex" ? CODEX_ONLY : s.host === "pi" ? piOnly() : this.listErrors.get(s.name) ?? (listed ? (listed.tools.length ? null : "Only has tools that change things, so the brief stays away.") : FOUND_NOT_LISTED);
      return { name: s.name, host: s.host, connector: s.connector, enabled: true, connected: s.state === "connected", authenticated: s.state !== "sign-in", oauth: s.state === "sign-in", quarantined: false,
        action: s.state === "sign-in" ? "login" : s.state === "pending" ? "pending" : null, summary: note, tools: listed?.tools.length ?? 0, listed: s.host !== "claude" || !!listed };
    });
  }

  /**
   * The read tools of every connected Claude Code server. A server not listed yet is listed (one turn per
   * LIST_BATCH servers) when `list` is "all" (Check sources again), or when it's one they turned on ("wanted").
   * "none" (viewing: Settings opening) lists nothing, so viewing never spends.
   */
  async tools(opts: { fresh?: boolean; list: ListScope; trigger?: UsageTrigger }): Promise<ReadTool[]> {
    const servers = (await this.servers(opts.fresh)).filter(s => s.host === "claude" && s.state === "connected");
    const file = await this.d.store.read();
    const wanted = opts.list === "wanted" ? await this.d.wanted() : null;
    // The developer's Check sources again also lists again a server kept with no tools: an empty listing may be a turn
    // that never loaded the server, not a server with only write tools, and only an explicit action spends on it.
    const stale = (name: string) => { const l = file.servers[name]; return !l || (opts.list === "all" && opts.fresh && (!l.tools.length || cacheAge(this.now(), Date.parse(l.at)) > LIST_MAX_AGE_MS)); };
    const due = opts.list === "none" ? [] : servers.filter(s => stale(s.name) && (!wanted || wanted.has(s.name)));
    if (due.length) await (this.listing ??= this.list(due.map(s => s.name), opts.trigger ?? (opts.list === "all" ? "developer" : "background")).finally(() => { this.listing = null; }));
    const now = await this.d.store.read();
    return servers.flatMap(s => now.servers[s.name]?.tools ?? []);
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

  private async list(names: string[], trigger: UsageTrigger): Promise<void> {
    for (let i = 0; i < names.length; i += LIST_BATCH) {
      const batch = names.slice(i, i + LIST_BATCH);
      try {
        const r = await this.turn({ name: "source-list", prompt: listingPrompt(batch), system: LISTING_SYSTEM, grant: { ToolSearch: {} }, servers: batch, maxTurns: batch.length + 3, timeoutMs: 240_000, trigger, maxOutputChars: 600_000 });
        const reply = listingReplySchema.safeParse(parseJsonReply(r.reply));
        if (!reply.success) throw new Error("The listing reply wasn't the tool list.");
        const tools = listedTools(reply.data, new Set(r.loaded), batch);
        const at = new Date(this.now()).toISOString();
        await this.d.store.mutate(f => { for (const s of batch) f.servers[s] = { at, tools: tools.filter(t => t.server === s) }; });
        for (const s of batch) this.listErrors.delete(s);
      } catch (e) { for (const s of batch) this.listErrors.set(s, `Couldn't list its tools: ${oneLine(e)}`); }
    }
  }

  /**
   * One read: `tool` of `server` with exactly `args`, its result from the event stream. A background caller reuses
   * the same call's result for READ_REUSE_MS; `fresh` (a Retry, the developer's own read) never does.
   *
   * A morning is one read (invariant 324, a-morning-is-one-read): reads asked within ROUND_GATHER_MS of each other
   * gather into ONE `source-read` turn (the morning round's Linear pages, chat, calendar and Compass reads together);
   * each caller still gets its own call's result. The same call asked twice in a round is made once.
   */
  async read(server: string, tool: string, args: Record<string, unknown>, opts: { reason: string; timeoutMs: number; fresh?: boolean; trigger: UsageTrigger }): Promise<string> {
    if (isWriteShaped(tool)) throw new Error(`${tool} changes things, so Follow-up never calls it.`);
    const s = (await this.servers()).find(x => x.name === server);
    if (!s) throw new Error(`${server} isn't listed by your agent CLI any more.`);
    if (s.host === "codex") throw new Error(CODEX_ONLY);
    if (s.host === "pi") throw new Error(piOnly());
    const name = toolPrefix(server) + tool;
    const key = JSON.stringify([name, args]);
    const kept = this.reads.get(key);
    if (kept && !opts.fresh && cacheAge(this.now(), kept.at) < READ_REUSE_MS) return kept.text;
    const joined = this.round?.calls.find(c => c.key === key);
    // A call already in this round (not run yet) is the same read, fresh or not.
    if (joined) return joined.result;
    const round = this.round ??= this.openRound();
    let settle!: { resolve: (t: string) => void; reject: (e: Error) => void };
    const result = new Promise<string>((resolve, reject) => { settle = { resolve, reject }; });
    round.calls.push({ key, server, name, args, timeoutMs: opts.timeoutMs, trigger: opts.trigger, result, ...settle });
    return result;
  }

  private round: { calls: GatheredRead[] } | null = null;
  private openRound(): { calls: GatheredRead[] } {
    const round = { calls: [] as GatheredRead[] };
    setTimeout(() => { if (this.round === round) this.round = null; void this.runRound(round.calls); }, this.d.gatherMs ?? ROUND_GATHER_MS);
    return round;
  }
  private async runRound(calls: GatheredRead[]): Promise<void> {
    const planned = calls.map(c => ({ name: c.name, args: c.args }));
    // The developer's own read in the round makes the turn theirs in the usage record.
    const trigger = calls.find(c => c.trigger !== "background")?.trigger ?? "background";
    try {
      const r = await this.turn({ name: "source-read", prompt: readPrompt(planned), system: READ_SYSTEM, grant: Object.fromEntries([["ToolSearch", {}], ...calls.map(c => [c.name, {}])]),
        servers: [...new Set(calls.map(c => c.server))], maxTurns: calls.length + 3,
        // The longest read's own bound plus the CLI's start and the tool search; each further call adds a little.
        timeoutMs: Math.max(...calls.map(c => c.timeoutMs)) + 60_000 + (calls.length - 1) * 10_000, trigger, maxOutputChars: Math.min(32, 8 * calls.length) * 1024 * 1024 });
      const results = plannedResults(r, planned);
      const at = this.now();
      calls.forEach((c, i) => {
        const res = results[i];
        if (!res.ok) return c.reject(new Error(res.error));
        this.reads.set(c.key, { at, text: res.text });
        c.resolve(res.text);
      });
      for (const [k, v] of this.reads) if (cacheAge(this.now(), v.at) >= READ_REUSE_MS) this.reads.delete(k);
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
    const role = await this.d.role();
    const model = role.provider === "claude" && role.model ? role.model : "haiku";
    const mcp = await this.mcpConfig(t.servers);
    const command = this.d.claude ?? "claude";
    const configDir = this.configDir();
    const runner: Runner = async input => {
      const cwd = await realpath(await mkdtemp(join(tmpdir(), "follow-up-read-")));
      try {
        const read = (guard: { args: string[]; env: Record<string, string> }) => spawnJob(command, [...readerArgs({ model: input.model, system: input.system, maxTurns: t.maxTurns, allowed: Object.keys(t.grant), mcp }), ...guard.args], input.prompt, stdout => {
          const s = parseReaderStream(stdout);
          if (s.error && !s.calls.length) throw new Error(`Claude returned no reply (${s.error}).`);
          const reply: StreamReply = { loaded: s.loaded, calls: s.calls.map(c => ({ id: c.id, name: c.name, input: c.input, ok: c.ok, text: c.text })), reply: s.reply ?? "" };
          return { text: JSON.stringify(reply), costUsd: s.costUsd, inputTokens: s.inputTokens, cachedInputTokens: s.cachedInputTokens, outputTokens: s.outputTokens, ...(refusedCalls(s.denials).length ? { refused: refusedCalls(s.denials) } : {}) };
        }, input, childEnv(guard.env), { cwd, maxStdout: t.maxOutputChars + 2 * 1024 * 1024 });
        return await withGuard(t.grant, await claudeEndpoint(process.env), read);
      } finally {
        // Claude Code keeps a large tool result on disk under its project folder for this cwd: none of it stays.
        await Promise.all([rm(cwd, { recursive: true, force: true }), rm(join(configDir, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-")), { recursive: true, force: true })]).catch(() => undefined);
      }
    };
    const r = await this.d.jobs.run({ name: t.name, outside: true, provider: "claude", model, thinking: null, prompt: t.prompt, system: t.system, schema: streamReplySchema, runner, timeoutMs: t.timeoutMs, maxPromptChars: 20_000, maxOutputChars: t.maxOutputChars, trigger: t.trigger });
    if (!r.ok) throw new Error(r.error);
    return r.value;
  }
}

/**
 * One reader turn's flags: the event stream (whole tool results), no saved session, no settings, hooks, skills or
 * CLAUDE.md (`--setting-sources ""`, which still loads the claude.ai connectors), user-scoped servers by
 * `--mcp-config`, and only the granted tools allowed. The job guard's hook refuses anything else before it runs.
 */
export function readerArgs(o: { model: string; system: string; maxTurns: number; allowed: string[]; mcp: string | null }): string[] {
  return ["-p", "--model", o.model, "--output-format", "stream-json", "--verbose", "--max-turns", String(o.maxTurns), "--no-session-persistence",
    "--setting-sources", "", "--disable-slash-commands", "--system-prompt", o.system, "--allowedTools", o.allowed.join(","), ...(o.mcp ? ["--mcp-config", o.mcp] : [])];
}
