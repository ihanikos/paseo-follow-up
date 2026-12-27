import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { hotFileLine, howToText } from "../shared/agent-text.mjs";
import { HOW_TO_AGENTS, hotWhere, lanesOf } from "../shared/coordination";
import type { State, Workspace } from "../shared/model";
import { writeFileAtomic } from "./atomic-write";

/** An agent as the directory holds it now: enough to say whom a main agent started and who is at work. */
export type AgentRow = { id: string; parentAgentId: string | null; archived: boolean; live: boolean };

/**
 * The how-to for an agent that runs more than one agent (docs/coordination.md "How to run agents";
 * the-how-to-comes-once): a followed workspace's main agent, or one started below it. When a second agent it started is
 * at work, it gets one short text, once. The agent hook says it after the next tool call or with the next prompt; where
 * no hook runs, the next Follow-up tool result carries it. Both write one receipt, `hook-state/how-to-<agent>.json`. A
 * compaction took the text from its context, so the hook drops the receipt then, and the next start of one of its agents
 * makes it due again. It never starts a turn. Work happens only when an agent another agent started begins a turn: the
 * rows are the ones the worker already holds.
 */
export class HowTo {
  /** Agents that should get it and haven't yet (`lead`: not a main agent), and those a tool result gave it to: no hook tells of their compactions. */
  private due = new Map<string, { lead: boolean }>();
  private said = new Set<string>();
  constructor(private directory: string, private deps: {
    snapshot: () => Promise<State>;
    rows: () => AgentRow[] | null;
    on: () => Promise<boolean>;
    /** Whether the main agent hears task updates by itself, and an agent whose brief names a task can write it. */
    facts: () => { updates: boolean; links: boolean };
    changed: () => void;
  }) {}

  /** An agent started a turn. */
  async turnStarted(agentId: string): Promise<void> {
    const rows = this.deps.rows();
    const runner = rows?.find(r => r.id === agentId)?.parentAgentId;
    if (runner) this.forget(rows!);
    if (!runner || this.due.has(runner) || this.said.has(runner) || !safe(runner)) return;
    if (rows!.filter(r => r.parentAgentId === runner && !r.archived && (r.live || r.id === agentId)).length < HOW_TO_AGENTS) return;
    const mains = new Set((await this.deps.snapshot()).workspaces.filter(followed).map(w => w.mainAgentId));
    if (!mains.has(runner) && !below(rows!, runner, mains) || !await this.deps.on()) return;
    if (await this.receipt(runner)) return;
    this.due.set(runner, { lead: !mains.has(runner) });
    this.deps.changed();
  }
  /** A turn ended: the hook may have said it meanwhile, so it leaves scopes.json. */
  async turnEnded(agentId: string): Promise<void> {
    if (this.due.has(agentId) && await this.receipt(agentId)) { this.due.delete(agentId); this.deps.changed(); }
  }
  /** scopes.json `howTo` on a main agent's entry, for the hook. Null when nothing is due. */
  text(w: Workspace): string | null {
    if (!this.due.has(w.mainAgentId)) return null;
    const hot = lanesOf(w).hot[0];
    return howToText({ ...this.deps.facts(), file: hot ? hotFileLine(hot.path, hotWhere(hot)) : null });
  }
  /** scopes.json `howTo`: by agent, for those below a main agent. */
  leads(): Record<string, string> {
    return Object.fromEntries([...this.due].filter(([, d]) => d.lead).map(([id]) => [id, howToText({ ...this.deps.facts(), lead: true })]));
  }
  /** Where no hook runs: before its next Follow-up tool result, once. */
  async forReply(agentId: string): Promise<string | null> {
    if (!this.due.has(agentId) || !await this.deps.on() || await this.receipt(agentId)) return null;
    const w = (await this.deps.snapshot()).workspaces.find(x => followed(x) && x.mainAgentId === agentId);
    const text = w ? this.text(w) : this.leads()[agentId] ?? null;
    if (!text || !this.due.delete(agentId)) return null;
    this.said.add(agentId);
    await writeFileAtomic(this.path(agentId), JSON.stringify({ at: new Date().toISOString(), by: "reply" }), { mode: 0o600 }).catch(() => undefined);
    this.deps.changed();
    return text;
  }
  /** The switch went off: nothing stays waiting. */
  clear(): void { this.due.clear(); }

  /** Agents that are gone leave the lists: the receipt on disk still says who got it. */
  private forget(rows: readonly AgentRow[]): void {
    const here = new Set(rows.filter(r => !r.archived).map(r => r.id));
    this.due = new Map([...this.due].filter(([id]) => here.has(id)));
    this.said = new Set([...this.said].filter(id => here.has(id)));
  }

  private path(agentId: string): string { return join(this.directory, "hook-state", `how-to-${agentId}.json`); }
  private async receipt(agentId: string): Promise<boolean> {
    return this.said.has(agentId) || await readFile(this.path(agentId), "utf8").then(() => true, () => false);
  }
}
const safe = (id: string) => /^[\w-]+$/.test(id);
const followed = (w: Workspace) => w.enable_tracking && !w.archived;
/** Whether one of these agents started `id`, itself or through others. */
function below(rows: readonly AgentRow[], id: string, mains: ReadonlySet<string>): boolean {
  const parent = new Map(rows.map(r => [r.id, r.parentAgentId])), seen = new Set<string>();
  for (let at = parent.get(id); at && !seen.has(at); at = parent.get(at)) { if (mains.has(at)) return true; seen.add(at); }
  return false;
}
