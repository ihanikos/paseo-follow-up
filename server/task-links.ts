import type { State } from "../shared/model";
import { briefTask, firstPrompt, type TaskRef } from "../shared/task-links";
import { cacheAge } from "../shared/cache-age";

/**
 * a-hand-off-carries-its-task, the worker's side (shared/task-links.ts has the rules). Paseo's agent.created carries no
 * prompt and the session opens before the first one, so a created agent is remembered here and its first turn's start
 * reads its timeline tail once (a few items, the agent is live then: invariant 1) for the first prompt. A link
 * goes on the task (the store) and on the agent (Paseo metadata, `TASK_LINK_KEY`). Nothing else is read or kept: an
 * agent whose first turn doesn't start within PENDING_MS, or after a worker restart, isn't linked.
 */
export const PENDING_MS = 10 * 60_000;
export const PENDING_MAX = 500;
/** Timeline items read at a first turn's start: the first prompt is the first message among them. */
export const FIRST_TURN_ITEMS = 6;
/** Items read when the prompt wasn't there yet at the start, and how many reads one agent gets. */
export const RETRY_ITEMS = 100;
export const ATTEMPTS_MAX = 4;

/** `background`: whether it is a helper agent, which is never linked; the first turn waits for the answer. */
type Created = { id: string; parentAgentId: string | null; workspaceId: string | null; title: string | null; background?: Promise<boolean> };
export type LinkerDeps = {
  enabled(): Promise<boolean>;
  state(): Promise<Pick<State, "workspaces">>;
  /** The chat's last items, and whether they reach its first one. */
  tail(agentId: string, limit: number): Promise<{ items: unknown[]; start: boolean }>;
  /** The workspace Paseo lists an agent in (the parent's), from the directory the worker holds; null when unknown. */
  workspaceOf(agentId: string): string | null;
  /** Writes the link on the task; false when nothing changed (already linked, the task closed meanwhile). */
  link(ref: TaskRef, agent: { id: string; title: string | null }): Promise<boolean>;
  /** Writes the agent's metadata key; failures are the caller's to ignore (a host without entity metadata). */
  tag(agentId: string, ref: TaskRef): Promise<void>;
  now(): number;
};

export class TaskLinker {
  private pending = new Map<string, Created & { at: number; reads: number }>();
  constructor(private d: LinkerDeps) {}
  /**
   * agent.created: remember it until its first turn starts. Called before anything is awaited: Paseo sends the two events
   * without waiting for either, so a check made first let a quick first turn pass unseen.
   */
  created(agent: Created): void {
    const now = this.d.now();
    for (const [id, p] of this.pending) if (cacheAge(now, p.at) > PENDING_MS || this.pending.size >= PENDING_MAX) this.pending.delete(id); else break;
    this.pending.set(agent.id, { id: agent.id, parentAgentId: agent.parentAgentId ?? null, workspaceId: agent.workspaceId ?? null, title: agent.title ?? null, background: agent.background, at: now, reads: 0 });
  }
  /**
   * agent.turn_started: the first one links the task its prompt names. Returns the link, or null. Paseo can announce the
   * turn before the prompt is in the timeline; the agent then stays pending, and its first tool call or its turn's end
   * asks again (RETRY_ITEMS: the turn has moved on by then), at most ATTEMPTS_MAX reads.
   */
  async firstTurn(agentId: string): Promise<TaskRef | null> {
    const p = this.pending.get(agentId);
    if (!p) return null;
    const done = () => { this.pending.delete(agentId); return null; };
    if (cacheAge(this.d.now(), p.at) > PENDING_MS || p.reads >= ATTEMPTS_MAX || !await this.d.enabled()) return done();
    if (await p.background?.catch(() => false)) return done();
    const limit = p.reads++ ? RETRY_ITEMS : FIRST_TURN_ITEMS;
    const { items, start } = await this.d.tail(agentId, limit).catch(() => ({ items: [], start: true }));
    // A retry that doesn't reach the chat's start may have missed the prompt: a later message is never taken for it.
    if (limit === RETRY_ITEMS && items.length && !start) return done();
    const text = firstPrompt(items);
    if (!text) return null;
    done();
    const parentWorkspace = p.parentAgentId ? this.d.workspaceOf(p.parentAgentId) : null;
    const ref = briefTask(text, (await this.d.state()).workspaces, { parentAgentId: p.parentAgentId, workspaceIds: [p.workspaceId, parentWorkspace] });
    if (!ref) return null;
    if (!await this.d.link(ref, { id: agentId, title: p.title })) return null;
    await this.d.tag(agentId, ref).catch(() => undefined);
    return ref;
  }
  /** For tests and the worker's status: how many agents wait for their first turn. */
  get waiting(): number { return this.pending.size; }
}
