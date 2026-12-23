/**
 * How every agent Follow-up starts asks for its permissions (a-helper-asks-for-its-mode-on-purpose). Nobody may be
 * watching a helper, so what a provider does when a launch says nothing is never relied on: some start with full
 * access, and Paseo turns Auto Accept on for an unattended ACP or OpenCode agent unless it's told not to.
 *
 * - A mode the developer picked (in Settings, an action, their words to the Assistant) is always the one asked for.
 * - Claude Code and Codex: each path keeps the mode it already chose; nothing is added here.
 * - Any other provider: a mode from the ones it lists, never one that skips its permission prompts, and Auto Accept off
 *   unless the developer turned it on for that provider in Paseo's config.
 * - A provider that lists no modes Follow-up can judge gets no invented id (Paseo refuses one): Auto Accept off is what
 *   keeps it asking.
 *
 * Pure: the worker supplies what Paseo's catalog and config say (index.server.ts helperLaunch).
 */
import { ACP_PROVIDERS, baseProvider } from "./provider-support";

export type LaunchMode = { id: string; label?: string; tier?: string; unattended?: boolean };
/** `work`: an agent that edits and runs commands. `job`: a one-shot answer, which never needs a tool. */
export type LaunchKind = "work" | "job";
export type LaunchFacts = {
  /** The provider's modes and default from Paseo's catalog; null when it couldn't be read. */
  modes: readonly LaunchMode[] | null;
  defaultMode?: string | null;
  /** `auto_accept` as the developer set it for this provider in Paseo's config; undefined when they didn't. */
  autoAccept?: boolean;
  /** Paseo's config couldn't be read, so an id Follow-up doesn't know may be a custom ACP agent. */
  configUnread?: boolean;
};
export type LaunchConfig = { modeId?: string; providerOptions?: Record<string, unknown> };

/** Each path chooses these providers' modes itself. */
const OWN_RULES: readonly string[] = ["claude", "codex"];
/** Claude Code or Codex, under any id. Worker only: the app has a provider's kind from its catalog row (below). */
export const picksOwnMode = (provider: string) => OWN_RULES.includes(baseProvider(provider));
/** Providers with no `auto_accept` option: Paseo refuses a launch that names one there. */
const NO_AUTO_ACCEPT: readonly string[] = [...OWN_RULES, "pi", "omp"];
/** The modes of a provider that starts with full access when none is asked for, for when the catalog couldn't be read. */
const KNOWN_MODES: Record<string, readonly LaunchMode[]> = {
  omp: [{ id: "full", tier: "dangerous", unattended: true }, { id: "write", tier: "moderate" }, { id: "ask", tier: "safe" }],
};

type Rank = "open" | "reviewed" | "normal" | "edits" | "ask" | "plan" | "unknown";
const WORDS: readonly [Rank, RegExp][] = [
  ["open", /\b(bypass|yolo|full|danger\w*|unattended|autopilot|never ask|dont ask|no prompts?|skip|allow all|accept all|approve all|auto (accept|approve|run)(?! edits?))\b/],
  ["reviewed", /\b(smart|auto review|reviewed)\b/],
  ["edits", /\b(accept|auto|allow)( file)? edits?\b/],
  ["plan", /\b(plan|planning|architect|read only)\b/],
  ["ask", /\b(ask|manual|approval)\b/],
  ["normal", /\b(default|normal|agent|code|build|write)\b/],
];
/** "accept-edits", "acceptEdits" and "Accept Edits" are the same words. An id that is a URL is its last part. */
const words = (text: string) => text.replace(/^https?:.*[/#]/, "").replace(/['\u2019]/g, "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[^a-zA-Z]+/g, " ").toLowerCase().trim();

/** How much a mode lets an agent do unasked: what Paseo says of it first, else what its id and label say. */
export function modeRank(mode: LaunchMode): Rank {
  if (mode.unattended || mode.tier === "dangerous") return "open";
  const both = [words(mode.id), words(mode.label ?? "")];
  const rank = WORDS.find(([, re]) => both.some(w => re.test(w)))?.[0] ?? "unknown";
  if (mode.tier === "planning") return "plan";
  if (mode.tier === "safe") return "ask";
  if (mode.tier === "moderate") return rank === "reviewed" || rank === "edits" ? rank : "normal";
  return rank;
}

const ORDER: Record<LaunchKind, readonly Rank[]> = {
  // Work: a mode whose reviewer still asks about what looks risky, then the ordinary one that asks.
  work: ["reviewed", "normal", "ask", "edits", "plan"],
  // A job needs no tool: the mode that asks about each one first (a job that asks fails and is archived).
  job: ["ask", "reviewed", "normal", "plan", "edits"],
};

/** The mode to ask for on a provider without a rule of its own; null when it lists none Follow-up can judge. */
export function safeMode(facts: Pick<LaunchFacts, "modes" | "defaultMode">, kind: LaunchKind = "work"): string | null {
  const ranked = (facts.modes ?? []).map(m => ({ id: m.id, rank: modeRank(m) }));
  const preset = ranked.find(m => m.id === facts.defaultMode);
  for (const rank of ORDER[kind]) {
    // The provider's own default wins among equals.
    const hit = preset?.rank === rank ? preset : ranked.find(m => m.rank === rank);
    if (hit) return hit.id;
  }
  return preset?.rank === "unknown" ? preset.id : null;
}

/** The mode a launch asks for when the developer picked none; null leaves it to the path (Claude Code, Codex) or says there is none to ask for. */
export function unpickedMode(provider: string, facts: Pick<LaunchFacts, "modes" | "defaultMode">, kind: LaunchKind = "work", base = baseProvider(provider)): string | null {
  // OpenCode's modes are its agents (build, plan and the developer's own), not permissions: its own default stands,
  // and Auto Accept off is what keeps it asking.
  if (OWN_RULES.includes(base) || base === "opencode") return null;
  return safeMode(facts.modes?.length ? facts : { modes: KNOWN_MODES[base] ?? null }, kind);
}

/**
 * What Settings says and saves, from the worker's catalog row. Only the worker reads Paseo's config, so a custom
 * provider's kind comes with the row (`base`), never from its id: the app would take "acme-claude" for an unknown one.
 */
type CatalogRow = { id: string; base?: string; modes: readonly LaunchMode[]; defaultMode: string | null };
/** The mode "Default (...)" names: the one a launch asks for when none is picked, else the provider's own default. */
export const defaultModeShown = (row: CatalogRow): string | null => unpickedMode(row.id, row, "work", row.base ?? baseProvider(row.id)) ?? row.defaultMode;
/** The mode saved by name when a provider is picked: Claude Code's and Codex's default, nobody else's. */
export const modeSavedOnPick = (row: CatalogRow | undefined): string | null => row && OWN_RULES.includes(row.base ?? baseProvider(row.id)) ? row.defaultMode : null;

const takesAutoAccept = (provider: string, configUnread = false) => {
  const base = baseProvider(provider);
  return base === "opencode" || (ACP_PROVIDERS as readonly string[]).includes(base) || (configUnread && !NO_AUTO_ACCEPT.includes(base));
};

/**
 * The permission part of an agent's launch config. `mode`: what the developer picked, or what the path itself chose for
 * Claude Code or Codex.
 */
export function launchConfig(provider: string, mode: string | null | undefined, facts: LaunchFacts, kind: LaunchKind = "work"): LaunchConfig {
  const id = provider.split("/")[0]!;
  const modeId = mode || unpickedMode(id, facts, kind);
  const auto = takesAutoAccept(id, facts.configUnread) ? { providerOptions: { auto_accept: kind === "work" && facts.autoAccept === true } } : {};
  return { ...(modeId ? { modeId } : {}), ...auto };
}

type ConfigProviders = { agents?: { providers?: Record<string, { extends?: unknown; options?: unknown; params?: unknown } | null | undefined> } } | null | undefined;
/** `auto_accept` as Paseo's config sets it for a provider, its own entry first, then what it extends. */
export function configuredAutoAccept(config: unknown, provider: string): boolean | undefined {
  const all = (config as ConfigProviders)?.agents?.providers ?? {};
  const seen = new Set<string>();
  for (let id: unknown = provider; typeof id === "string" && !seen.has(id); id = all[id]?.extends) {
    seen.add(id);
    // Paseo takes the nearest entry's options as a whole ("params" is their older name).
    const options = all[id]?.options ?? all[id]?.params;
    if (options && typeof options === "object") return typeof (options as { auto_accept?: unknown }).auto_accept === "boolean" ? (options as { auto_accept: boolean }).auto_accept : undefined;
  }
  return undefined;
}

/** How a path asks: the worker's (Paseo's catalog and config read), or `withoutFacts` where there is no worker (tests). */
export type HelperLaunch = (provider: string, mode?: string | null, kind?: LaunchKind) => Promise<LaunchConfig>;
export const withoutFacts: HelperLaunch = async (provider, mode, kind) => launchConfig(provider, mode, { modes: null, configUnread: true }, kind);
