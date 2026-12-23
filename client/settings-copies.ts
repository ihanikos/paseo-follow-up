import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { SettingsCategory } from "../shared/settings-nav";
import type { AssistantCopy } from "./assistant-host";

/**
 * settings-name-their-host (AGENTS.md invariant 453). Each host runs its own copy of Follow-up, and each copy's
 * settings are its host's. Every copy registers here, on `globalThis` (the one thing the copies share), with what
 * places it on its host and its own way into its settings (bound to its host by Paseo). A settings screen reads the
 * registry to name its host and link to every other host's settings; with one host it draws nothing. It is its own
 * module, without React Native, so what only looks a copy up (client/prs-fleet.tsx) doesn't load the settings screen.
 */
export type SettingsCopy = {
  /** The workspace ids this copy's host lists: which host it is (`assignHostSections`). */
  workspaceIds(): readonly string[];
  subscribe(listener: () => void): () => void;
  /** The host a mounted surface of this copy was given, if any. */
  knownHost(): string | null;
  /** Whether a workspace on this copy's host tracks the PR (one-pull-requests-page-over-every-host: its reads go there). Absent on older copies. */
  tracksPr?(key: string): boolean;
  /** Opens this copy's settings (its own host's) on `category`. */
  open(category?: SettingsCategory): void;
  /** This copy's own client, bound to its host (one-assistant-on-one-host: the app tells each copy where the Assistant is). */
  rpc?: AssistantCopy["rpc"];
  /** This copy's whole client, for its settings feed (your-settings-are-the-same-on-every-host, invariant 481). */
  client?: PluginClientContext;
};
type Registry = { copies: Map<string, SettingsCopy>; listeners: Set<() => void>; version: number; next: number };
export const registry = (): Registry =>
  ((globalThis as { __followUpSettingsCopies?: Registry }).__followUpSettingsCopies ??= { copies: new Map(), listeners: new Set(), version: 0, next: 0 });
const bump = (reg: Registry) => { reg.version++; for (const l of [...reg.listeners]) l(); };

/** Every host's copy on this page, in the order they registered. */
export const settingsCopies = (): SettingsCopy[] => [...registry().copies.values()];

/** Registers this copy; returns its key (what its screens pass as `own`) and the remover. */
export function registerSettingsCopy(copy: SettingsCopy): { key: string; remove(): void } {
  const reg = registry();
  const key = `settings-${String(reg.next++).padStart(4, "0")}`;
  reg.copies.set(key, copy);
  bump(reg);
  return { key, remove: () => { if (reg.copies.delete(key)) bump(reg); } };
}
