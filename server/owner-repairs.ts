import type { OwnerRepair, State, Workspace } from "../shared/model";
import type { QueueItem, QueueItemInput } from "../shared/queue";
import { ownerMoved, ownerRepairMessage, type RepairAgent } from "../shared/owner-repairs";
import { conditionId, personHeld } from "../shared/send-decision";
import type { MessageQueue, Resolution } from "./message-queue";
import { messageText, openTasks, type TaskWording } from "./tasks";

const itemId = (workspaceId: string, id: string) => `pr-repair:${workspaceId}:${id}`;

/**
 * Sends a repair to the PR's own agent (shared/owner-repairs.ts has the rule and the record, Workspace.ownerRepairs).
 * The message is checked again when it goes: anything that changed takes it off the queue, and the next pass plans anew.
 */
export class OwnerRepairs {
  private queue: MessageQueue | null = null;
  constructor(private deps: {
    snapshot: () => Promise<State>;
    mutate: (workspaceId: string, work: (w: Workspace) => void) => Promise<unknown>;
    agent: (agentId: string) => Promise<RepairAgent | null>;
    /** Auto-send is held everywhere, or the engine stopped. */
    held: () => boolean;
    wording: () => TaskWording;
    now: () => number;
  }) {}

  onQueue(workspaceId: string, id: string): boolean {
    const item = this.queue?.get(itemId(workspaceId, id));
    // "sent" too: the queue says it a moment before the record does.
    return !!item && ["queued", "sending", "uncertain", "sent"].includes(item.state);
  }

  /** Its message waits on the queue: nothing went out yet. */
  unsent(workspaceId: string, id: string): boolean { return this.queue?.get(itemId(workspaceId, id))?.state === "queued"; }

  /** When the queue delivered it: the record can miss that when the worker stops in between. */
  delivered(workspaceId: string, id: string): string | null { const item = this.queue?.get(itemId(workspaceId, id)); return item?.state === "sent" ? item.settledAt ?? null : null; }

  /** Puts a queued repair on the queue. It is `sending` from here: the plan no longer edits it. */
  async send(workspaceId: string, id: string): Promise<void> {
    if (!this.queue) return;
    const w = await this.workspace(workspaceId), r = w?.ownerRepairs?.find(r => r.id === id);
    if (!w || r?.state !== "queued") return;
    const item = this.item(w, r);
    this.queue.enqueue({ ...item, state: "queued" });
    await this.deps.mutate(workspaceId, w => { const r = w.ownerRepairs?.find(r => r.id === id); if (r?.state === "queued") { r.state = "sending"; r.text = item.text; } });
  }

  /**
   * At a start: repairs on their way whose message isn't on the queue (the worker stopped before it was saved, or
   * queue.json was lost). Whether one went out only the chat knows, so it is read before anything goes again, as for the
   * main agent's (Engine.adoptBatches). Until then nobody else gets it.
   */
  missing(w: Workspace, at: string): QueueItemInput[] {
    return (w.ownerRepairs ?? []).filter(r => r.state === "sending" && !this.queue?.get(itemId(w.id, r.id)))
      .map(r => ({ ...this.item(w, r), ...(r.text ? { text: r.text } : {}), state: "uncertain", nextAt: at, envelope: { messageId: `pr-repair-${r.id}`, to: r.agentId, at: r.createdAt }, createdAt: r.createdAt }));
  }

  attachQueue(queue: MessageQueue): void {
    this.queue = queue;
    queue.register("pr-repair", { wholeText: true, resolve: item => this.resolve(item), project: item => this.project(item), beforeResend: item => this.again(item) });
  }

  private async workspace(id: string): Promise<Workspace | undefined> { return (await this.deps.snapshot()).workspaces.find(w => w.id === id); }
  private item(w: Workspace, r: OwnerRepair) {
    return { id: itemId(w.id, r.id), kind: "pr-repair" as const, key: w.id, ref: { workspaceId: w.id, repairId: r.id, agentId: r.agentId }, messageId: `pr-repair-${r.id}`, text: this.text(w, r), priority: "idle" as const };
  }
  private text(w: Workspace, r: Pick<OwnerRepair, "agentId" | "tasks" | "from">): string { return ownerRepairMessage(w, r, messageText(w, { tasks: r.tasks })); }

  /** The message as the PRs are now. Its record has the same words before they go. */
  private async reword(item: QueueItem): Promise<void> {
    const w = await this.workspace(item.ref.workspaceId!), find = (w: Workspace) => w.ownerRepairs?.find(r => r.id === item.ref.repairId), r = w && find(w);
    if (!w || !r) return;
    const text = this.text(w, r);
    if (r.text !== text) await this.deps.mutate(w.id, w => { const r = find(w); if (r) r.text = text; });
    item.text = text;
  }
  /** The chat shows it never arrived: it goes again as it would the first time, never into the agent's running turn. */
  private async again(item: QueueItem): Promise<string | null> {
    const why = await this.moved(item);
    if (why) return why;
    const agent = await this.deps.agent(item.ref.agentId!);
    if (!agent) return UNAVAILABLE;
    // The queue keeps it and looks again. Only the turn: anything else that holds it might never clear.
    if (agent.turn) throw new Error(WAITS);
    await this.reword(item);
    return null;
  }
  /** Why the message no longer goes, or null. */
  private async moved(item: QueueItem): Promise<string | null> {
    const w = await this.workspace(item.ref.workspaceId!), r = w?.ownerRepairs?.find(r => r.id === item.ref.repairId);
    if (!w || !r) return "The repair is gone.";
    if (r.state === "returned" || r.state === "done") return "Another agent has it now.";
    if (!w.enable_tracking || w.archived || w.hold || !w.enable_auto_sends || this.deps.held()) return "Auto-send is off or paused here.";
    if (r.tasks.some(t => w.manualTasks?.includes(t.key) || personHeld(w, t))) return "The developer keeps it now.";
    if (ownerMoved(w, r)) return "The PR has another agent now.";
    const open = new Set(openTasks(w, this.deps.now(), this.deps.wording()).map(conditionId));
    return r.tasks.every(t => open.has(conditionId(t))) ? null : "GitHub shows something else now.";
  }

  private async resolve(item: QueueItem): Promise<Resolution> {
    // The agent runs in whatever workspace it was started in, so none is asked for.
    const target = { target: { workspaceId: null, recipients: [item.ref.agentId!] } };
    let agent: RepairAgent | null;
    try { agent = await this.deps.agent(item.ref.agentId!); }
    // Sent already, maybe: only the arrival check decides (a-message-is-saved-before-sent-and-arrives-once).
    catch { return item.state === "queued" ? { defer: "Paseo unreachable" } : target; }
    // Its agent is gone, so nobody works on it, arrived or not, and its chat may never say: the next one gets the repair.
    if (item.state !== "queued") return agent ? target : { cancel: UNAVAILABLE };
    const why = await this.moved(item);
    if (why) return { cancel: why };
    if (!agent) return { cancel: UNAVAILABLE };
    if (agent.busy) return { defer: WAITS };
    await this.reword(item);
    return target;
  }

  private async project(item: QueueItem): Promise<void> {
    if (!["sent", "failed", "cancelled"].includes(item.state)) return;
    const at = new Date(this.deps.now()).toISOString();
    await this.deps.mutate(item.ref.workspaceId!, w => {
      const r = w.ownerRepairs?.find(r => r.id === item.ref.repairId);
      if (!r || !["queued", "sending"].includes(r.state)) return;
      delete r.text;
      if (item.state === "sent") { r.state = "sent"; r.sentAt = r.activityAt = at; return; }
      // It couldn't be sent: the main agent's from now on. Anything else that changed is planned anew, an agent that is gone too.
      if (item.state === "failed") { r.state = "returned"; r.settledAt = at; }
      else w.ownerRepairs = w.ownerRepairs!.filter(x => x !== r);
    });
  }
}
const WAITS = "waits for the agent's turn to end";
const UNAVAILABLE = "The PR's agent isn't available, so another one gets it.";
