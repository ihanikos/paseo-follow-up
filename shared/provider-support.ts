/**
 * What Follow-up gives an agent on each provider (an-agent-on-any-provider-gets-follow-up): one capability model,
 * read by every feature instead of its own provider check. Paseo runs agents on many providers (Claude Code, Codex,
 * OpenCode, Pi, Oh My Pi, Copilot, Cursor, Kimi, Kiro, any ACP agent); every feature works on each one, and where a
 * provider can't give what a feature needs, it says so in one line.
 *
 * - Tools: every provider. Paseo serves plugin tools through its agent MCP to any provider that takes MCP servers.
 * - Instructions: Claude Code and Codex through the hook (or the system prompt on Paseo 0.17); OpenCode, Pi and other
 *   non-ACP providers through the system prompt (appendSystemPrompt); ACP agents through a tool (Paseo doesn't pass a
 *   plugin's system prompt to them yet): `follow_session_instructions`, which every tool description points at.
 * - Turn-end checks (the sync, needs_you and due-task reminders): Claude Code and Codex through the Stop hook; every
 *   other provider through Paseo's turn-end event (server/turn-end.ts): one message, only when something is due. So
 *   does a Codex whose Follow-up Stop hook Codex won't run (not reviewed in its /hooks, or changed since:
 *   server/codex-hooks.ts).
 * - Wait: every provider with a shell tool. Claude Code backgrounds the command itself; any other provider runs a
 *   command that detaches itself (server/wait-jobs.ts).
 * - Read-only jobs (a job that reads words other people wrote, sources-are-read-only): only where the provider itself
 *   guarantees the job has no tools. Claude Code (the job guard), Codex (no tools, read from its own request first) and Pi
 *   (`--no-tools`) through their CLIs; OpenCode through a session whose every permission is denied. Nothing else
 *   guarantees it, so such a job never runs there.
 */

import { english, type Tr } from "./i18n";

/** How a read-only job is guaranteed on a provider: its own CLI with no tools, or a Paseo session with every tool denied. */
export type JobGuard = "cli" | "session";
export type ProviderCaps = {
  /** Follow-up's hook is installed in this provider (server/agent-hooks.ts). */
  hooks: boolean;
  /** How Follow-up's instructions reach a session. */
  instructions: "hook" | "system-prompt" | "tool";
  /** Who runs the turn-end checks. */
  turnEnd: "hook" | "event";
  /** How Wait's command goes to the background: the provider's own background Bash, or a command that detaches itself. */
  wait: "background-bash" | "detached";
  /** How a read-only job is guaranteed here; null: it can't be, so a job that reads other people's words never runs here. */
  guard: JobGuard | null;
};

/** Providers Follow-up installs its hook into (server/agent-hooks.ts: Claude Code's settings.json, Codex's hooks.json). */
export const HOOK_PROVIDERS = ["claude", "codex"] as const;
/** Providers whose own CLI runs a one-shot job with no tools at all (server/ai-jobs.ts defaultRunner). */
export const CLI_GUARD_PROVIDERS = ["claude", "codex", "pi"] as const;
/** Providers whose Paseo session takes a permission rule denying every tool (server/job-agent.ts lockedConfig). */
export const SESSION_GUARD_PROVIDERS = ["opencode"] as const;
/**
 * Paseo 0.17.4's ACP providers: their sessions don't take a plugin's system prompt. Only the fallback: on Paseo 0.21+
 * each session's own capabilities say whether it takes one (openCapabilities), and Settings uses what the last session
 * on a provider said (NoteProvider.appendSystemPrompt).
 */
export const ACP_PROVIDERS = ["copilot", "cursor", "kimi", "kiro", "trae", "acp"] as const;

const has = (list: readonly string[], id: string) => list.includes(id);

/**
 * What Paseo 0.21+ says about one session as it opens (`agent.open.before` request.capabilities, #12587): whether the
 * session gets plugin tools, which tool names the developer's Paseo tool policy blocks for it, whether its provider
 * applies `appendSystemPrompt`, and whether it takes MCP servers (`mcpServers`, null on a host that doesn't say). This
 * is the answer for that session; ACP_PROVIDERS and the host checks are the fallback for a host that sends none
 * (paseo-says-what-a-session-takes). Read-only: never returned changed.
 */
export type OpenCapabilities = { tools: boolean; disabledTools: readonly string[]; appendSystemPrompt: boolean; mcpServers: boolean | null };
/** The request's capabilities, or null on a host that sends none (Paseo before 0.21) or sends something else. */
export function openCapabilities(request: { capabilities?: unknown }): OpenCapabilities | null {
  const c = request.capabilities as Partial<Record<keyof OpenCapabilities, unknown>> | null | undefined;
  if (!c || typeof c !== "object" || typeof c.tools !== "boolean" || typeof c.appendSystemPrompt !== "boolean") return null;
  const disabled = Array.isArray(c.disabledTools) ? c.disabledTools.filter((t): t is string => typeof t === "string") : [];
  return { tools: c.tools, disabledTools: disabled, appendSystemPrompt: c.appendSystemPrompt, mcpServers: typeof c.mcpServers === "boolean" ? c.mcpServers : null };
}
/**
 * Which of Follow-up's tools (`ours`, the names it attached to this session) Paseo won't give the session: "all" when
 * the session gets no plugin tools at all, the names the tool policy disables otherwise; empty when nothing is blocked.
 * `stdio`: Follow-up attached its stdio MCP bridge instead (Paseo's tools off in the config), which reaches the session
 * only when it takes MCP servers, so a session that says it takes none gets none of Follow-up's tools.
 */
export function blockedTools(caps: OpenCapabilities | null, ours: readonly string[], stdio = false): string[] | "all" {
  if (!caps) return [];
  if (!ours.length) return stdio && caps.mcpServers === false ? "all" : [];
  if (!caps.tools) return "all";
  return ours.filter(name => caps.disabledTools.includes(name));
}
const named = (names: readonly string[]) => names.length > 6 ? `${names.slice(0, 6).join(", ")} and ${names.length - 6} more` : names.join(", ");

/**
 * Why Paseo gives an interactive session no plugin tools (tools-blocked-says-why). Paseo's resolveSessionToolSupport
 * (agent-manager.ts, 0.21.x) turns `tools` off when any of these holds, and Follow-up tells apart what it can:
 * - `host`: the host's Enable tools is off (Paseo's config `daemon.tools.enabled`, or before it the legacy
 *   `daemon.mcp.enabled` / `daemon.mcp.injectIntoAgents`, as Paseo's config.ts resolves them).
 * - `provider`: Paseo tools are off for this provider id (`agents.providers.<id>.paseoTools.enabled: false`).
 * - `no-mcp`: the provider takes no MCP servers (`capabilities.mcpServers` false), the only way a plugin's tools reach
 *   a provider without native Paseo tools: Pi before 0.99 without pi-mcp-adapter, an ACP provider set to take none.
 * - `daemon`: the session opened before Paseo's agent tools endpoint was up (Paseo's `mcpBaseUrl` is set once its HTTP
 *   listener starts: agents reopened while Paseo starts). Only a provider without native Paseo tools needs that
 *   endpoint (NATIVE_TOOL_PROVIDERS have their own way), and starting a new agent once Paseo is up fixes it.
 * - `unknown`: Paseo's config and the session rule out every reason above. Follow-up never guesses a setting then
 *   (real-cause-or-none): it says the settings are on and asks for Paseo's version.
 * Paseo's own helper agents (0.21.5's commit-message and branch-name agents, `internal`) also get no tools by design;
 * they aren't the developer's agents, so they never reach the developer (server/tools-off-open.ts drops them).
 * `sure`: Paseo's config or the session said so. Otherwise `reasons` are the candidates in the order to check them.
 */
export const TOOLS_OFF_REASONS = ["host", "provider", "no-mcp", "daemon", "unknown"] as const;
export type ToolsOffReason = typeof TOOLS_OFF_REASONS[number];
export type ToolsOffWhy = { reasons: ToolsOffReason[]; sure: boolean };
type ToolsConfig = {
  daemon?: { tools?: { enabled?: unknown } | null; mcp?: { enabled?: unknown; injectIntoAgents?: unknown } | null } | null;
  agents?: { providers?: Record<string, { paseoTools?: { enabled?: unknown } | null } | null | undefined> } | null;
} | null | undefined;
/** The host's Enable tools from Paseo's config file, the way Paseo reads it (config.ts resolveToolsEnabledFromPersisted). */
export function hostToolsOff(config: unknown): boolean {
  const daemon = (config as ToolsConfig)?.daemon;
  const explicit = daemon?.tools?.enabled;
  if (typeof explicit === "boolean") return !explicit;
  return daemon?.mcp?.enabled === false || daemon?.mcp?.injectIntoAgents === false;
}
/** Paseo tools turned off for this exact provider id (Paseo resolves `agents.providers.<id>.paseoTools` by id, never by `extends`). */
export const providerToolsOff = (config: unknown, provider: string) => (config as ToolsConfig)?.agents?.providers?.[provider]?.paseoTools?.enabled === false;
/**
 * Providers whose Paseo sessions get Paseo's tools natively (Paseo 0.21 `supportsNativePaseoTools`: Claude Code, Oh My
 * Pi), never through Paseo's agent tools endpoint, so that endpoint not being up yet is never why they got none.
 */
export const NATIVE_TOOL_PROVIDERS = ["claude", "omp"] as const;
/** Why this session gets no plugin tools: from its capabilities and Paseo's config (null when it couldn't be read). */
export function toolsOffWhy(provider: string, caps: Pick<OpenCapabilities, "mcpServers"> | null, config: unknown): ToolsOffWhy {
  const mcp = caps?.mcpServers ?? null;
  const read = !!config && typeof config === "object";
  const reasons: ToolsOffReason[] = [];
  if (read && hostToolsOff(config)) reasons.push("host");
  if (read && providerToolsOff(config, provider)) reasons.push("provider");
  if (mcp === false) reasons.push("no-mcp");
  if (reasons.length) return { reasons, sure: true };
  // Nothing Follow-up can read says which: every one it couldn't rule out, in the order to check them. The endpoint
  // only for a provider that needs it; nothing left is said as such, never as a setting (real-cause-or-none).
  const left: ToolsOffReason[] = [...(read ? [] : ["host", "provider"] as const), ...(mcp === null ? ["no-mcp"] as const : []), ...(has(NATIVE_TOOL_PROVIDERS, baseProvider(provider)) ? [] : ["daemon"] as const)];
  return { reasons: left.length ? left : ["unknown"], sure: false };
}
/** The reason as words, with its fix and where to click: the one source for the agent's line, Settings and the notices. */
function reasonText(reason: ToolsOffReason, provider: string, label: string, t: Tr): string {
  if (reason === "no-mcp") return baseProvider(provider) === "pi" ? t("settings.toolPolicy.why.noMcpPi", { provider: label }) : t("settings.toolPolicy.why.noMcp", { provider: label });
  if (reason === "provider") return t("settings.toolPolicy.why.provider", { provider: label, id: provider });
  if (reason === "unknown") return t("settings.toolPolicy.why.unknown", { provider: label });
  return t(reason === "host" ? "settings.toolPolicy.why.host" : "settings.toolPolicy.why.daemon", { provider: label });
}
/** Why, in words: the reason and its fix when Paseo said so, else the candidates numbered in the order to check them. */
export function toolsOffText(why: ToolsOffWhy, provider: string, label: string, t: Tr = english): string {
  const lines = why.reasons.map(r => reasonText(r, provider, label, t));
  if (why.sure || lines.length === 1) return lines.join(" ");
  return `${t("settings.toolPolicy.why.unsure")} ${lines.map((l, i) => `${i + 1}. ${l}`).join(" ")}`;
}
/**
 * The agent's line (its system prompt) when Paseo blocks Follow-up's tools for this session; null when nothing is.
 * `why` says why a session gets none (toolsOffWhy), in the same words Settings shows.
 */
export function blockedToolsInstruction(blocked: string[] | "all", why?: { why: ToolsOffWhy; provider: string; label: string }): string | null {
  if (blocked === "all") {
    const reason = why ? ` ${toolsOffText(why.why, why.provider, why.label)}` : "";
    return `Paseo gives this session none of Follow-up's tools.${reason} Where these instructions name a Follow-up tool, don't try to call it; tell the user it isn't available in this session and why, in those words with the fix, and do the step another way or leave it.`;
  }
  if (!blocked.length) return null;
  return `Paseo's tool policy blocks these Follow-up tools in this session: ${blocked.join(", ")}. Don't try to call them; where these instructions name one, tell the user it's blocked by their Paseo tool policy and do the step another way or leave it.`;
}
/**
 * The developer's line (Settings → Agents, and the agent_settings tool) for a provider whose sessions Paseo blocks
 * Follow-up's tools in. Its words are keys (`settings.toolPolicy`, invariant 473): Settings passes its own `t`, the
 * worker English. `why` and `id` (the provider id) say why its sessions get none, in the agent's words.
 */
export function blockedToolsNote(label: string, blocked: string[] | "all", t: Tr = english, why?: ToolsOffWhy, id?: string): string | null {
  if (blocked === "all") return t("settings.toolPolicy.all", { provider: label, why: toolsOffText(why ?? toolsOffWhy(id ?? label, null, null), id ?? label, label, t) });
  if (!blocked.length) return null;
  return t(blocked.length === 1 ? "settings.toolPolicy.one" : "settings.toolPolicy.many", { provider: label, tools: named(blocked), count: blocked.length });
}

type CustomProvider = { extends?: unknown; command?: unknown; env?: unknown };
type ProviderConfig = { agents?: { providers?: Record<string, CustomProvider | null | undefined> } } | null | undefined;

/**
 * A provider the developer added in Paseo's config (`agents.providers.<id>`) that `extends` another: what it is under
 * its own id (provider-kind-from-extends). `base` is the built-in provider the `extends` chain reaches ("claude" for
 * `{ "extends": "claude" }`); `command` and `env` are what Paseo launches it with (the nearest `command`, every `env`
 * merged, the provider's own last). `ownHome`: its env points Claude Code or Codex at a config home other than the one
 * Follow-up installs its hook into (server/agent-hooks.ts), so the hook isn't there.
 */
export type ProviderKind = { base: string; command: string[] | null; env: Record<string, string>; ownHome: boolean };
/** The variable each hook provider reads its config home from (server/agent-hooks.ts installs into the worker's). */
const HOME_VAR: Record<string, string> = { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME" };
const samePath = (a: string | undefined, b: string | undefined) => (a ?? "").trim().replace(/\/+$/, "") === (b ?? "").trim().replace(/\/+$/, "");

/** Every custom provider in Paseo's config that extends another, by id. A cycle, or a provider extending nothing, isn't listed. */
export function providerKinds(config: ProviderConfig, env: Record<string, string | undefined> = {}): Record<string, ProviderKind> {
  const custom = config?.agents?.providers ?? {};
  const out: Record<string, ProviderKind> = {};
  for (const id of Object.keys(custom)) {
    const chain: string[] = [];
    let at: unknown = id;
    while (typeof at === "string" && at && !chain.includes(at)) { chain.push(at); at = custom[at]?.extends; }
    if (chain.length < 2 || typeof at === "string") continue;
    const base = chain.at(-1)!;
    let command: string[] | null = null;
    const merged: Record<string, string> = {};
    for (const step of [...chain].reverse()) {
      const entry = custom[step];
      if (entry?.env && typeof entry.env === "object") for (const [k, v] of Object.entries(entry.env as Record<string, unknown>)) if (typeof v === "string") merged[k] = v;
      if (Array.isArray(entry?.command) && entry.command.length && entry.command.every(c => typeof c === "string" && c)) command = entry.command as string[];
    }
    const home = HOME_VAR[base];
    out[id] = { base, command, env: merged, ownHome: !!home && home in merged && !samePath(merged[home], env[home]) };
  }
  return out;
}

let kinds: Record<string, ProviderKind> = {};
/** The worker sets this from Paseo's config whenever it reads it (index.server.ts paseoConfig); Settings from its catalog. */
export function setProviderKinds(next: Record<string, ProviderKind>): void { kinds = next; }
/** Learns custom providers' bases from Settings' catalog (`base` on each provider), for the client's rows. */
export function learnProviderBases(providers: readonly { id: string; base?: string }[]): void {
  for (const p of providers) if (p.base && p.base !== p.id && !kinds[p.id]) kinds = { ...kinds, [p.id]: { base: p.base, command: null, env: {}, ownHome: false } };
}
/** What a custom provider was added as, or null for a built-in one (or one Follow-up hasn't read yet). */
export const providerKind = (provider: string): ProviderKind | null => kinds[provider] ?? null;
/** The built-in provider a provider id is: itself, or the one its `extends` chain reaches. Every capability check reads this. */
export const baseProvider = (provider: string) => kinds[provider]?.base ?? provider;
export const hasHooks = (provider: string) => has(HOOK_PROVIDERS, baseProvider(provider)) && !kinds[provider]?.ownHome;
/**
 * Whether Paseo runs this provider over ACP: one of its built-in ACP providers, or a provider in Paseo's config whose
 * `extends` chain reaches one (a generic ACP agent the developer added, under any id they chose). Decided from the
 * config, never from a list of ids alone.
 */
export function isAcp(provider: string, config?: ProviderConfig): boolean {
  const custom = config?.agents?.providers ?? {};
  const seen = new Set<string>();
  for (let id: unknown = provider; typeof id === "string" && !seen.has(id); id = custom[id]?.extends) {
    if (has(ACP_PROVIDERS, id)) return true;
    seen.add(id);
  }
  return false;
}

/**
 * The one capability model. `acp` overrides the config lookup when the caller already knows (Settings' catalog). A
 * custom provider the developer added is the provider its `extends` chain reaches (baseProvider): a Claude Code with
 * another label, command or env is still Claude Code, so it gets the hook, the Stop hook's turn-end checks and the
 * job guard. Its jobs run its own command and env (server/ai-jobs.ts defaultRunner), so the guard is that CLI's.
 */
export function providerCaps(provider: string, opts: { config?: ProviderConfig; acp?: boolean; hooksRun?: boolean | null } = {}): ProviderCaps {
  // A hook provider whose hooks it won't run (Codex skips one the developer hasn't reviewed in its /hooks) is a provider
  // without the hook: the turn-end event covers it (a-hook-codex-doesnt-run-falls-back). Unknown (null) keeps the hook.
  // The config given (Settings, tests) or the one the worker last read (setProviderKinds).
  const kind = opts.config ? providerKinds(opts.config)[provider] ?? null : providerKind(provider);
  const base = kind?.base ?? provider;
  const hooks = has(HOOK_PROVIDERS, base) && !kind?.ownHome && opts.hooksRun !== false;
  const acp = opts.acp ?? isAcp(provider, opts.config);
  return {
    hooks,
    instructions: hooks ? "hook" : acp ? "tool" : "system-prompt",
    turnEnd: hooks ? "hook" : "event",
    wait: base === "claude" ? "background-bash" : "detached",
    guard: has(CLI_GUARD_PROVIDERS, base) ? "cli" : has(SESSION_GUARD_PROVIDERS, base) ? "session" : null,
  };
}
/** Whether a job that reads other people's words can run on this provider (sources-are-read-only). */
export const guardedProvider = (provider: string) => providerCaps(provider).guard !== null;

const list = (names: string[], and = "and") => names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} ${and} ${names.at(-1)}`;
/** The guarded providers' names, for "Install …" when none is there. */
const GUARDED_NAMES = ["Claude Code", "Codex", "OpenCode", "Pi"];
/** The guarded providers in one phrase, for every line that says where a read-only job runs. */
export const GUARDED_PHRASE = list(GUARDED_NAMES, "or");

type NoteProvider = { id: string; label: string; available: boolean; reason?: string | null; acp?: boolean; base?: string; blockedTools?: string[] | "all"; toolsWhy?: ToolsOffWhy };

/**
 * What to do to run a job that reads other people's words, from what Paseo has: use a guarded provider that is there,
 * turn one on when Paseo has it turned off, install one otherwise. Never "pick" a provider the developer can't pick.
 */
export function guardAction(providers: readonly NoteProvider[]): string {
  const guarded = providers.filter(p => guardedProvider(p.base ?? p.id));
  const ready = guarded.filter(p => p.available).map(p => p.label);
  if (ready.length) return `Use ${list(ready, "or")}`;
  const off = guarded.filter(p => /turned off/i.test(p.reason ?? "")).map(p => p.label);
  if (off.length) return `Turn on ${list(off, "or")} in Paseo's Providers settings`;
  return `Install ${list(GUARDED_NAMES, "or")}`;
}

/**
 * Settings → Agents' one block under the helper rows: only what a provider the developer has can't do, at most two
 * short lines (plus one per provider whose Paseo tool policy blocks Follow-up's tools), one wording per rule (the rows say "reads other people's messages … read-only" too). ACP agents read
 * Follow-up's instructions through a tool (Paseo doesn't pass a plugin's system prompt to them): said once, with
 * nothing to do. `summariesOn` is the provider Summaries runs on: off a guarded provider it leaves out linked items, and
 * Compass and Ask read nothing (sources-are-read-only). Why AI priority can't run is on its row. Empty when every
 * feature works.
 */
export function providerNotes(providers: readonly NoteProvider[], summariesOn: string | null, t: Tr = english): string[] {
  const acp = providers.filter(p => p.available && !hasHooks(p.base ?? p.id) && (p.acp ?? isAcp(p.id))).map(p => p.label);
  const needs = summariesOn && !guardedProvider(summariesOn) ? ["Summaries' linked issues", "Sources", "Ask"] : [];
  return [
    acp.length ? `${list(acp)} ${acp.length > 1 ? "read" : "reads"} Follow-up's instructions from a tool at the start of each session. Nothing to set up.` : null,
    needs.length ? `Sources, Ask and Summaries' linked issues read other people's messages, so they need Summaries on an agent Follow-up can keep read-only. ${guardAction(providers)} for Summaries; until then Sources and Ask stay off and Summaries leave out linked issues.` : null,
    // Paseo 0.21+: what the last session on each provider said its tool policy blocks (paseo-says-what-a-session-takes).
    ...providers.filter(p => p.available && p.blockedTools).map(p => blockedToolsNote(p.label, p.blockedTools!, t, p.toolsWhy, p.id)),
  ].filter((x): x is string => !!x);
}
