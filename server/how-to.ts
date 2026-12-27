import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { hotFileLine, howToText } from "../shared/agent-text.mjs";
import { HOW_TO_AGENTS, hotWhere, lanesOf } from "../shared/coordination";
import type { State, Workspace } from "../shared/model";
import { writeFileAtomic } from "./atomic-write";

/** An agent as the directory holds it now: enough to say whom a main agent started and who is at work. */
export type AgentRow = { id: string; parentAgentId: string | null; archived: boolean; live: boolean };

/**
 * The how-to for a main agent that runs more than one agent (docs/coordination.md "How to run agents";
 * the-how-to-comes-once): when a second agent it started is at work, it gets one short text, once. The agent hook says it
 * after the next tool call or with the next prompt; where no hook runs, the next Follow-up tool result carries it. Both
 * write one receipt, `hook-state/how-to-<agent>.json`. It never starts a turn. Work happens only when an agent
 * another agent started begins a turn: the rows are the ones the worker already holds.
 */
export class HowTo {
  /** Main agents that should get it and haven't yet, and those that did. */
  private due = new Set<string>();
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
    const main = rows?.find(r => r.id === agentId)?.parentAgentId;
    if (main) this.forget(rows!);
    if (!main || this.due.has(main) || this.said.has(main) || !safe(main)) return;
    if (rows!.filter(r => r.parentAgentId === main && !r.archived && (r.live || r.id === agentId)).length < HOW_TO_AGENTS) return;
    if (!(await this.deps.snapshot()).workspaces.some(w => followed(w) && w.mainAgentId === main) || !await this.deps.on()) return;
    if (await this.receipt(main)) return;
    this.due.add(main);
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
  /** Where no hook runs: before its next Follow-up tool result, once. */
  async forReply(agentId: string): Promise<string | null> {
    if (!this.due.has(agentId) || !await this.deps.on() || await this.receipt(agentId)) return null;
    const w = (await this.deps.snapshot()).workspaces.find(x => followed(x) && x.mainAgentId === agentId);
    const text = w ? this.text(w) : null;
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
    this.due = new Set([...this.due].filter(id => here.has(id)));
    this.said = new Set([...this.said].filter(id => here.has(id)));
  }

  private path(agentId: string): string { return join(this.directory, "hook-state", `how-to-${agentId}.json`); }
  private async receipt(agentId: string): Promise<boolean> {
    const said = this.said.has(agentId) || await readFile(this.path(agentId), "utf8").then(() => true, () => false);
    if (said) this.said.add(agentId);
    return said;
  }
}
const safe = (id: string) => /^[\w-]+$/.test(id);
const followed = (w: Workspace) => w.enable_tracking && !w.archived;
