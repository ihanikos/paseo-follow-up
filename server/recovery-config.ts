import { readFile } from "node:fs/promises";
import { join, win32 } from "node:path";
import type { PluginBeforeRequests } from "@getpaseo/plugin/server";
import type { Agent } from "./daemon";
import type { LaunchConfig } from "../shared/launch-mode";
import { parseVersion } from "../shared/version";

type Config = Partial<PluginBeforeRequests["agent.create"]["config"]>;
/** The first Paseo that keeps agents in its own database. */
const RECORDS_IN_DATABASE = [0, 23] as const;

/**
 * Whether this Paseo still keeps each agent in a file of its own. Asked of the daemon's version, never of whether a file
 * is there: after an update the old files can still lie around. An unknown version starts no recovery.
 */
export function keepsAgentFiles(version: unknown): boolean {
  const v = typeof version === "string" ? parseVersion(version) : null;
  if (!v) throw new Error("Paseo didn't say its version, so recovery can't tell how to copy the main agent's settings; it was not launched");
  return v.major < RECORDS_IN_DATABASE[0] || v.major === RECORDS_IN_DATABASE[0] && v.minor < RECORDS_IN_DATABASE[1];
}

/**
 * Before Paseo 0.23: the main agent's saved configuration, its MCP servers and tool policy included, with its live
 * settings on top. The one place Follow-up reads a file of Paseo's (`recovery-says-what-it-left-out`): Paseo hands these
 * out nowhere else. Only for a Paseo that `keepsAgentFiles`.
 */
export async function savedRecoveryConfig(home: string, main: Agent): Promise<Config> {
  if (!/^[\w-]+$/.test(main.id)) throw new Error("Main agent has an unsupported storage identity");
  const { root } = win32.parse(main.cwd);
  const withoutRoot = main.cwd.slice(root.length).replace(/[\\/]+$/, "");
  const sanitizedRoot = root.replace(/[:\\/]+/g, "-").replace(/^-+|-+$/g, "");
  const directory = withoutRoot ? (sanitizedRoot ? `${sanitizedRoot}-` : "") + withoutRoot.replace(/[\\/]+/g, "-") : sanitizedRoot || "root";
  let record;
  try { record = JSON.parse(await readFile(join(home, "agents", directory, `${main.id}.json`), "utf8")); }
  catch { throw new Error("Could not read the main agent's saved configuration; recovery was not launched with defaults"); }
  if (record.id !== main.id || record.workspaceId !== main.workspaceId || record.cwd !== main.cwd || record.provider !== main.provider)
    throw new Error("Main agent configuration no longer matches its workspace identity");
  const saved = record.config ?? {};
  const config: Config = {};
  for (const key of ["modeId", "model", "thinkingOptionId", "featureValues", "providerOptions", "toolPolicy", "systemPrompt", "mcpServers"] as const)
    if (saved[key] !== null && saved[key] !== undefined) Object.assign(config, { [key]: saved[key] });
  if (main.model) config.model = main.model;
  if (main.currentModeId) config.modeId = main.currentModeId;
  if (main.thinkingOptionId !== undefined) {
    if (main.thinkingOptionId === null) delete config.thinkingOptionId;
    else config.thinkingOptionId = main.thinkingOptionId;
  }
  if (main.features) config.featureValues = { ...config.featureValues, ...Object.fromEntries(main.features.map(feature => [feature.id, feature.value])) };
  return config;
}

/** `notGiven`: names only, never a value. Paseo doesn't say whether there was one, so "none" and "missing" read alike. */
export type GivenConfig = { config: Config; notGiven: string[] };

/**
 * From Paseo 0.23: what Paseo gives of the main agent, and never a file: its live model, mode, thinking and features, its
 * provider options, its system prompt and the tools it runs without asking. `now` is read again right before the launch
 * and must still be the agent the evidence came from. Paseo never hands out an agent's MCP servers, so recovery gets none
 * of them, nor a tool of theirs. Of the tool policy only `preapproved` is copied: without it recovery asks more, never
 * less.
 */
export function givenRecoveryConfig(evidence: Pick<Agent, "id" | "workspaceId" | "cwd" | "provider">, now: Agent | null | undefined): GivenConfig {
  if (!now || now.archivedAt) throw new Error("Paseo couldn't return the main agent; recovery was not launched with defaults");
  if (now.id !== evidence.id || now.workspaceId !== evidence.workspaceId || now.cwd !== evidence.cwd || now.provider !== evidence.provider)
    throw new Error("Main agent configuration no longer matches its workspace identity");
  const launch = now.persistence?.metadata ?? {}, config: Config = {}, notGiven = ["MCP servers"];
  if (now.model) config.model = now.model;
  if (now.currentModeId) config.modeId = now.currentModeId;
  if (now.thinkingOptionId) config.thinkingOptionId = now.thinkingOptionId;
  if (now.features) config.featureValues = Object.fromEntries(now.features.map(feature => [feature.id, feature.value])) as Config["featureValues"];
  if (now.options) config.providerOptions = now.options as Config["providerOptions"]; else notGiven.push("provider options");
  if (typeof launch.systemPrompt === "string" && launch.systemPrompt) config.systemPrompt = launch.systemPrompt; else notGiven.push("system prompt");
  const preapproved = (launch.toolPolicy as Config["toolPolicy"] | null | undefined)?.preapproved;
  // Paseo refuses a grant for a server the same request doesn't carry, and recovery carries none of the main agent's.
  if (Array.isArray(preapproved)) config.toolPolicy = { preapproved: preapproved.filter(grant => grant.kind === "tool") }; else notGiven.push("tool policy");
  return { config, notGiven };
}
/** What the recovery context file and the log say of them. */
export const notCopiedLine = (notGiven: readonly string[]) => `Not copied from the main agent (not given by Paseo): ${notGiven.join(", ")}`;

export type RecoveryRole = { same: boolean; provider: string; model: string | null; thinking: string | null; mode: string | null };

/**
 * Applies Settings → Agents' "recovery" role to the main agent's copied configuration. "Same as main agent" (the
 * default) changes nothing. Another provider drops everything provider-specific (model, mode, effort, features,
 * provider options) and keeps the system prompt, the preapproved tools and, before Paseo 0.23, the main agent's MCP
 * servers.
 */
export function applyRecoveryRole(main: Pick<Agent, "provider" | "model">, config: Config, role: RecoveryRole | null): { provider: string; model: string | null; config: Config } {
  if (!role || role.same) return { provider: main.provider, model: main.model ?? null, config };
  const next: Config = { ...config };
  if (role.provider !== main.provider) { delete next.model; delete next.modeId; delete next.thinkingOptionId; delete next.featureValues; delete next.providerOptions; }
  if (role.model) next.model = role.model; else if (role.provider !== main.provider) delete next.model;
  if (role.thinking) next.thinkingOptionId = role.thinking;
  if (role.mode) next.modeId = role.mode;
  return { provider: role.provider, model: role.model ?? (role.provider === main.provider ? main.model ?? null : null), config: next };
}

/**
 * The recovery agent's permissions, asked for on purpose (shared/launch-mode.ts): `launch` is the rule's answer for its
 * provider and the mode it has so far. What the main agent's copied configuration says stays (same as the main agent);
 * only what nothing says is filled in.
 */
export function withLaunch(config: Config, launch: LaunchConfig): Config {
  const said = config.providerOptions && "auto_accept" in config.providerOptions || config.featureValues && "auto_accept" in config.featureValues;
  return { ...config, ...(launch.modeId ? { modeId: launch.modeId } : {}), ...(launch.providerOptions && !said ? { providerOptions: { ...config.providerOptions, ...launch.providerOptions } } : {}) };
}
