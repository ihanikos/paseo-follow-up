import { isRecovery } from "../shared/legacy";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { untilLock } from "./write-behind";
import { isHelperAgent, type HelperAgentFacts } from "../shared/helper-workspaces";

/**
 * Paseo 0.16 background agents (`background: true` at creation): helpers another plugin runs for itself, with no
 * tab, no notifications and no sidebar row. Follow-up gives them no root-agent treatment: no action tools, no Wait,
 * no needs_you or Stop-hook nudge, no inbox rows and no directory row. Paseo sends the flag only in the agent
 * snapshot (fetch_agent / agents.ref(id).refresh()), not in lifecycle events or session_open, so callers read it from
 * a snapshot they already have or from one refresh. On Paseo 0.15 the field is absent and nothing changes.
 * An agent with a `<plugin>.helper` label (any value, shared/helper-workspaces.ts) counts too, background flag or not.
 */
export const isBackgroundAgent = (agent: HelperAgentFacts): boolean => isHelperAgent(agent);

/**
 * Whether an agent is a background agent. Only "yes" is remembered (the flag is fixed when the agent is created):
 * on Paseo 0.16 a brand-new agent's snapshot doesn't exist yet at session_open, so an early "no" must not stick.
 * `onFound` hears each agent the first time it turns out to be a background agent.
 */
export class BackgroundAgents {
  private known = new Set<string>();
  constructor(private onFound: (agentId: string) => void | Promise<void> = () => {}, private limit = 2000) {}
  async check(agentId: string, refresh: (id: string) => Promise<HelperAgentFacts>): Promise<boolean> {
    if (this.known.has(agentId)) return true;
    let snapshot;
    // Unknown is not background: a failed read keeps today's behaviour and is asked again next time.
    try { snapshot = await refresh(agentId); } catch { return false; }
    if (!isBackgroundAgent(snapshot)) return false;
    if (this.known.size >= this.limit) this.known.delete(this.known.values().next().value!);
    this.known.add(agentId);
    await this.onFound(agentId);
    return true;
  }
  /**
   * The same at session open. Paseo has no snapshot of a brand-new agent yet, but the request carries the flag (0.16+):
   * without it a helper's first session counted as a root agent's, and its workspace was followed.
   * An agent labelled as Follow-up's recovery agent waits for the snapshot: its first session opens before the record
   * that exempts it exists, and it needs its tools (invariant 19). Discovery never counts that label as a root.
   */
  async checkOpen(request: { agentId: string; background?: unknown; labels?: Readonly<Record<string, string>> }, refresh: Parameters<BackgroundAgents["check"]>[1]): Promise<boolean> {
    return !isRecovery(request.labels) && await this.check(request.agentId, async () => request) || await this.check(request.agentId, refresh);
  }
  get ids() { return [...this.known]; }
  forget(ids: Iterable<string>) { for (const id of ids) this.known.delete(id); }
  /** Agents found before a restart (background-agents.json), so the hook keeps skipping them. They count as older than those known already. */
  seed(ids: unknown) { if (Array.isArray(ids)) this.known = new Set([...new Set([...ids.filter((id): id is string => typeof id === "string"), ...this.known])].slice(-this.limit)); }
}

/**
 * background-agents.json, which the agent hook reads so a helper's turns get no context and no Stop-hook nudge. Reads
 * what is saved into `agents` and returns the save. An agent found before the lock was held is said once
 * (nothing-from-before-the-lock-is-kept): nothing is written yet, and it joins what the previous worker saved last.
 */
export function backgroundAgentsFile(directory: string, agents: Pick<BackgroundAgents, "ids" | "seed" | "forget">): () => Promise<void> {
  const path = join(directory, "background-agents.json");
  const read = () => { try { agents.seed((JSON.parse(readFileSync(path, "utf8")) as { agents?: unknown } | null)?.agents); } catch { /* none yet */ } };
  let writing = Promise.resolve();
  const save = () => {
    if (lock.waiting) return Promise.resolve();
    writing = writing.then(async () => {
      const temporary = join(directory, `background-agents.${randomUUID()}.tmp`);
      await writeFile(temporary, JSON.stringify({ version: 1, agents: agents.ids }), { mode: 0o600 });
      await rename(temporary, path);
    }).catch(() => undefined);
    return writing;
  };
  read();
  const before = new Set(agents.ids);
  const lock = untilLock(directory, () => { const found = agents.ids.some(id => !before.has(id)); agents.forget(before); read(); return found ? save() : undefined; });
  return save;
}

/** A helper no list carries, so it never has a Needs-you row. A followed workspace's main agent is `listed` and has one. */
export const isRowless = (a: { background?: boolean; listed?: boolean }): boolean => !!a.background && !a.listed;
