import { readFile } from "node:fs/promises";
import { join, win32 } from "node:path";
import type { PluginBeforeRequests } from "@getpaseo/plugin/server";
import type { Agent } from "./daemon";
import type { LaunchConfig } from "../shared/launch-mode";

type Config = Partial<PluginBeforeRequests["agent.create"]["config"]>;

export async function recoveryConfig(home: string, main: Agent): Promise<Config> {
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

export type RecoveryRole = { same: boolean; provider: string; model: string | null; thinking: string | null; mode: string | null };

/**
 * Applies Settings → Agents' "recovery" role to the main agent's copied configuration. "Same as main agent" (the
 * default) changes nothing. Another provider drops everything provider-specific (model, mode, effort, features,
 * provider options) and keeps the system prompt, MCP servers and tool policy.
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
