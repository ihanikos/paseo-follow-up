import { hostToolsOff, providerToolsOff, toolsOffText } from "../shared/provider-support";
import { turnOnPatch, turnOnWords, type TurnOnTarget } from "../shared/tools-off";
import { english, type Tr } from "../shared/i18n";

export type TurnOnDeps = {
  /** Paseo's config file as it is now (`~/.paseo/config.json`), null when unread. */
  config(): Promise<unknown>;
  /** The plugin SDK's `paseo.config.patch` (Paseo 0.18.2+); null on a Paseo without it. */
  patch: ((patch: Record<string, unknown>) => Promise<{ config?: unknown }>) | null;
  label?: (provider: string) => string;
};

/**
 * Turn on (tools-turn-on-waits-for-a-person): flips back the switches in Paseo's settings that keep Follow-up's tools
 * from a provider's agents, through Paseo's own config API, never by writing its config file. Writes only what is still
 * off, reads the result back, and says to start a new agent (Paseo picks a session's tools when it opens). Runs only
 * for a person: the developer's button, or the developer's Approve of an agent's request (shared/approvals.ts).
 */
export async function turnOnTools(input: { provider: string; turn_on: TurnOnTarget[] }, d: TurnOnDeps, t: Tr = english): Promise<{ changed: TurnOnTarget[]; text: string }> {
  const label = d.label?.(input.provider) ?? input.provider;
  const words = turnOnWords(input.turn_on, label, t);
  if (!d.patch) {
    const fix = toolsOffText({ reasons: input.turn_on, sure: true }, input.provider, label, t);
    throw new Error(`This Paseo can't change its tool settings from a plugin. ${fix}`);
  }
  const config = await d.config();
  // Unread config: write what was asked (each patch is idempotent); read: only what is still off.
  const off = input.turn_on.filter(target => !config || (target === "host" ? hostToolsOff(config) : providerToolsOff(config, input.provider)));
  if (!off.length) return { changed: [], text: words.already };
  const out = await d.patch(turnOnPatch(off, input.provider));
  // Read back: a switch is on only when Paseo's config file now says so, read the way Paseo resolves it (hostToolsOff
  // covers the legacy daemon.mcp keys an older Paseo uses). No file to read: Paseo's answer must say `true` for each
  // target; a missing value is never "turned on".
  const file = await d.config().catch(() => null);
  const answer = out?.config as { tools?: { enabled?: unknown }; providers?: Record<string, { paseoTools?: { enabled?: unknown } } | undefined> } | undefined;
  const stillOff = off.filter(target => file
    ? (target === "host" ? hostToolsOff(file) : providerToolsOff(file, input.provider))
    : (target === "host" ? answer?.tools?.enabled !== true : answer?.providers?.[input.provider]?.paseoTools?.enabled !== true));
  if (stillOff.length) throw new Error(t("settings.toolPolicy.turnOn.failed", { error: `Paseo still reports it off (${stillOff.join(", ")})` }));
  return { changed: off, text: words.done };
}

/**
 * Turn on replies fast (docs/architecture.md, every client RPC replies fast): Paseo's config patch can be slow, and
 * Paseo gives a plugin RPC 30 s. The first call starts the patch and waits up to `waitMs`; past that it answers
 * `pending`, and the client asks again with the same input, which joins the same run (never a second patch). A finished
 * run's answer (or error) is kept `keepMs` for that next ask.
 */
export class TurnOnRuns {
  private runs = new Map<string, { result: Promise<{ changed: TurnOnTarget[]; text: string }>; done: number | null }>();
  constructor(private waitMs = 300, private keepMs = 60_000, private now = Date.now) {}
  async ask(input: { provider: string; turn_on: TurnOnTarget[] }, start: () => Promise<{ changed: TurnOnTarget[]; text: string }>): Promise<{ changed: TurnOnTarget[]; text: string; pending?: true }> {
    const key = `${input.provider}\u0000${[...input.turn_on].sort().join(",")}`;
    for (const [k, r] of this.runs) if (r.done !== null && this.now() - r.done > this.keepMs) this.runs.delete(k);
    let run = this.runs.get(key);
    if (!run) {
      const entry: { result: Promise<{ changed: TurnOnTarget[]; text: string }>; done: number | null } = { result: start(), done: null };
      entry.result.then(() => { entry.done = this.now(); }, () => { entry.done = this.now(); });
      this.runs.set(key, run = entry);
    }
    const pending = Symbol("pending");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const raced = await Promise.race([run.result, new Promise<typeof pending>(r => { timer = setTimeout(() => r(pending), this.waitMs); })]).finally(() => clearTimeout(timer));
    if (raced === pending) return { changed: [], text: "", pending: true };
    // Answered: the next press starts a fresh run.
    this.runs.delete(key);
    return raced;
  }
}
