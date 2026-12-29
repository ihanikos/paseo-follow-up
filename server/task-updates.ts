import { randomUUID } from "node:crypto";
import { appendFile, readFile, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { taskUpdatesText } from "../shared/agent-text.mjs";
import { freshUpdates, namedUpdates } from "../shared/turn-checks.mjs";
import type { State, Workspace } from "../shared/model";
import type { QueueItem } from "../shared/queue";
import { idleDueAt, unheardUpdates, type TaskUpdate, type UpdateMode } from "../shared/task-updates";
import { writeFileAtomic } from "./atomic-write";
import type { MessageQueue, Resolution } from "./message-queue";
import { REPLACED_MS } from "./stopped-prompts";

/** What the channel needs to know about the agent when the message goes: nothing here loads it. */
export type UpdateAgent = { status: string; archived: boolean } | null;
/** One pass a minute at most: the wait is ten minutes, and the engine ticks far more often. */
export const UPDATE_PASS_GAP_MS = 60_000;
export const UPDATE_LOG = "task-updates.jsonl";
/** The log rolls to `.1` past this size. */
export const UPDATE_LOG_MAX_BYTES = 4 << 20;

/**
 * The worker's own receipt per workspace (hook-state/updates-sent-<workspace>.json), read by the hook too: the updates
 * a message or a tool reply said (`item` null), and those a queued message is about to say (`item`, its queue id). A
 * claim is written before the message goes, so the turn that message starts doesn't say the same lines again.
 */
type Claim = { at: string; item: string | null };
type Claims = { keys: Record<string, Claim>; at: string | null };
type HookReceipt = { said?: Record<string, string>; at?: string } | null;

/**
 * The task is the report (shared/task-updates.ts has the rule). The hook says most updates at the main agent's next
 * turn; this is the rest: one message to a main agent that stayed idle, the next Follow-up tool reply where no hook
 * runs, and dropping the marks both have said. While dry run is on (it ships on) the same path runs, the hook's too,
 * and every text goes to `task-updates.jsonl` instead of the agent.
 */
export class TaskUpdates {
  private queue: MessageQueue | null = null;
  private lastPass = -Infinity;
  private running: Promise<void> | null = null;
  /** Messages sent to a main agent whose turn hasn't ended yet: until it does, one may turn out never to have run. */
  private sends = new Map<string, { item: string; workspaceId: string; keys: string[]; at: number; stopped?: number }[]>();
  /** The updates each workspace had at the last pass. The hook's list is written after the store, so it can still name one that was just replaced: its claim stays for one more pass, and through the first pass after a restart. */
  private listed = new Map<string, Set<string>>();
  /** Receipt changes, one at a time. */
  private tail: Promise<unknown> = Promise.resolve();
  readonly logPath: string;
  constructor(private directory: string, private deps: {
    snapshot: () => Promise<State>;
    mode: () => Promise<UpdateMode>;
    agent: (agentId: string) => Promise<UpdateAgent>;
    /** Drops the marks of these heard updates from state.json; `null` drops every mark (the switch went off). */
    clear: (workspaceId: string, heard: ReadonlySet<string> | null) => Promise<void>;
    now?: () => number;
  }) { this.logPath = join(directory, UPDATE_LOG); }
  private now(): number { return (this.deps.now ?? Date.now)(); }
  private iso(): string { return new Date(this.now()).toISOString(); }

  /** After an engine pass. Never throws; a pass already running is not started twice. */
  evaluate(): Promise<void> {
    const now = this.now();
    if (this.running || now - this.lastPass < UPDATE_PASS_GAP_MS) return this.running ?? Promise.resolve();
    this.lastPass = now;
    this.running = this.pass().catch(error => console.warn(`[follow-up] couldn't pass on the task updates: ${error instanceof Error ? error.message : String(error)}`)).finally(() => { this.running = null; });
    return this.running;
  }

  private async pass(): Promise<void> {
    const mode = await this.deps.mode();
    for (const w of (await this.deps.snapshot()).workspaces) {
      if (!safe(w.id) || !w.obligations.some(o => o.unheard)) { this.listed.delete(w.id); continue; }
      if (mode === "off") { await this.deps.clear(w.id, null); continue; }
      if (!w.enable_tracking || w.archived) continue;
      const all = unheardUpdates(w);
      const hook = await this.hookReceipt(w.id);
      const before = this.listed.get(w.id);
      this.listed.set(w.id, new Set(all.map(u => u.key)));
      const claims = await this.change(w.id, c => {
        for (const [key, claim] of Object.entries(c.keys)) {
          // Heard and cleared, or a message that is gone without having been sent: not claimed any more.
          if (before && !all.some(u => u.key === key) && !before.has(key) || claim.item && !this.queue?.get(claim.item)) delete c.keys[key];
        }
      });
      // Another main agent now: the last one's turns say nothing about these any more.
      for (const [agentId, sends] of this.sends) if (agentId !== w.mainAgentId && sends.some(s => s.workspaceId === w.id)) this.sends.delete(agentId);
      this.settleStopped(w.mainAgentId);
      const open = new Set((this.sends.get(w.mainAgentId) ?? []).flatMap(s => s.keys));
      const heard = new Set(all.map(u => u.key).filter(k => hook?.said && Object.hasOwn(hook.said, k) || claims.keys[k]?.item === null && !open.has(k)));
      if (heard.size) await this.deps.clear(w.id, heard);
      const fresh = freshUpdates(all, hook, claims);
      const heardAt = Math.max(...[hook?.at, claims.at].map(t => t ? Date.parse(t) : 0));
      const dueAt = idleDueAt(fresh, heardAt);
      if (dueAt === null || this.now() < dueAt) continue;
      await this.wake(w, fresh, mode, heardAt);
    }
  }

  /** The one message to a main agent that stayed idle. A running, archived or held one gets none: the next pass looks again. */
  private async wake(w: Workspace, fresh: TaskUpdate[], mode: UpdateMode, heardAt: number): Promise<void> {
    if (w.taskAgents?.[w.mainAgentId]?.paused || await this.holds(w, heardAt)) return;
    const agent = await this.deps.agent(w.mainAgentId).catch(() => null);
    if (!agent || agent.archived || busy(agent)) return;
    const text = taskUpdatesText(fresh.map(u => u.line));
    if (mode === "dry-run") { await this.said(w.id, w.mainAgentId, fresh, "idle", mode, text); return; }
    const messageId = randomUUID();
    this.queue?.enqueue({ id: `updates:${w.id}:${messageId}`, kind: "updates", key: w.id, ref: { workspaceId: w.id, agentId: w.mainAgentId, keys: namedUpdates(fresh).map(u => u.key).join(",") }, messageId, text, priority: "now", state: "queued" });
  }

  /**
   * Whether an earlier message keeps a new one back: one still on its way, or one that failed because this main agent's
   * conversation is gone (trying again fails the same way). A failed one is dropped once it says nothing any more: the
   * workspace has another main agent, or this one heard updates since.
   */
  private async holds(w: Workspace, heardAt: number): Promise<boolean> {
    let held = false;
    for (const i of this.queue?.list({ key: w.id }).items ?? []) {
      if (i.kind !== "updates") continue;
      const over = i.state === "failed" && (i.ref.agentId !== w.mainAgentId || heardAt > Date.parse(i.envelope?.at ?? i.createdAt));
      if (over) await this.queue!.cancel(i.id, "The agent's conversation was gone; its updates go to the main agent the workspace has now."); else held = true;
    }
    return held;
  }

  /**
   * A main agent no hook reaches: the updates go before its next Follow-up tool result. Those that came after its
   * running turn started (`turnStartedAt`) wait for the next turn, as they do with the hook.
   */
  async forReply(agentId: string, turnStartedAt: number | null): Promise<string | null> {
    const mode = await this.deps.mode();
    if (mode === "off") return null;
    const w = (await this.deps.snapshot()).workspaces.find(x => x.mainAgentId === agentId && x.enable_tracking && !x.archived);
    if (!w || !safe(w.id) || !w.obligations.some(o => o.unheard)) return null;
    const fresh = freshUpdates(unheardUpdates(w), await this.hookReceipt(w.id), await this.claims(w.id))
      .filter(u => turnStartedAt === null || Date.parse(u.key.slice(u.key.indexOf("@") + 1)) <= turnStartedAt);
    if (!fresh.length) return null;
    const text = taskUpdatesText(fresh.map(u => u.line));
    await this.said(w.id, agentId, fresh, "reply", mode, text);
    return mode === "live" ? text : null;
  }

  /** The queue's `updates` channel: claims the updates when the message goes, and lets them go when it doesn't. */
  attachQueue(queue: MessageQueue): void {
    this.queue = queue;
    queue.register("updates", {
      resolve: async (item): Promise<Resolution> => {
        const workspaceId = item.ref.workspaceId!, agentId = item.ref.agentId!;
        const w = (await this.deps.snapshot()).workspaces.find(x => x.id === workspaceId);
        let agent: UpdateAgent;
        try { agent = await this.deps.agent(agentId); }
        catch { return { defer: "Paseo unreachable" }; }
        if (!agent || agent.archived) return { cancel: "The agent was archived, so the task updates weren't sent." };
        // Sent already, maybe: only the arrival check decides (a-message-is-saved-before-sent-and-arrives-once).
        if (item.state !== "queued") return { target: { workspaceId, recipients: [agentId] } };
        const why = await this.claim(item, w, agent);
        return why ? { cancel: why } : { target: { workspaceId, recipients: [agentId] } };
      },
      // The chat shows it never arrived, so it is about to go again: only if it would still go the first time.
      beforeResend: async item => {
        const w = (await this.deps.snapshot()).workspaces.find(x => x.id === item.ref.workspaceId);
        return this.claim(item, w, await this.deps.agent(item.ref.agentId!));
      },
      project: item => this.project(item),
    });
  }
  /** Claims a message's updates just before it goes, or says why it doesn't go any more. */
  private async claim(item: QueueItem, w: Workspace | undefined, agent: UpdateAgent): Promise<string | null> {
    if (!agent || agent.archived) return "The agent was archived, so the task updates weren't sent.";
    if (!w || w.archived || w.mainAgentId !== item.ref.agentId) return "The workspace was archived or has another main agent, which hears them.";
    if (await this.deps.mode() !== "live") return "Task updates were turned off.";
    // It works again: that turn's own start or end says what is new, or the next pass once it is idle.
    if (busy(agent)) return "The agent started a turn before it went.";
    const keys = item.ref.keys!.split(",");
    const hook = await this.hookReceipt(w.id);
    let ours = true;
    await this.change(w.id, c => {
      const open = freshUpdates(unheardUpdates(w), hook, { keys: Object.fromEntries(Object.entries(c.keys).filter(([, v]) => v.item !== item.id)) });
      ours = keys.every(k => open.some(u => u.key === k));
      for (const k of keys) if (ours) c.keys[k] = { at: this.iso(), item: item.id };
    });
    return ours ? null : "Its updates were heard or changed before it went.";
  }
  private async project(item: QueueItem): Promise<void> {
    const sent = item.state === "sent";
    // Failed: that agent's conversation is gone, so the workspace's next main agent hears them.
    if (!sent && item.state !== "cancelled" && item.state !== "failed") return;
    const mine: string[] = [];
    await this.change(item.ref.workspaceId!, c => {
      for (const [k, v] of Object.entries(c.keys)) if (v.item === item.id) { mine.push(k); if (sent) c.keys[k] = { at: this.iso(), item: null }; else delete c.keys[k]; }
      if (sent && mine.length) c.at = this.iso();
    });
    if (sent && mine.length) {
      const agentId = item.ref.agentId!;
      this.sends.set(agentId, [...(this.sends.get(agentId) ?? []), { item: item.id, workspaceId: item.ref.workspaceId!, keys: mine, at: this.now() }]);
    }
    if (sent && mine.length) await this.log({ dryRun: false, how: "idle", workspaceId: item.ref.workspaceId!, agentId: item.ref.agentId!, keys: mine, text: item.text });
  }

  /**
   * Messages that reached `agentId` and were stopped before they ran (server/stopped-prompts.ts): their updates are
   * unheard again, so they go with whatever it hears next. Their marks are still there: `pass` keeps them until then.
   */
  async neverRan(agentId: string, items: readonly { id: string }[]): Promise<void> {
    for (const s of this.sends.get(agentId) ?? []) if (items.some(i => i.id === s.item)) await this.change(s.workspaceId, c => {
      for (const k of s.keys) if (c.keys[k]?.item === null) delete c.keys[k];
    });
  }
  /**
   * A turn was canceled at `at`. When a newer turn takes its place, only that one's end tells whether the message ran.
   * When none does, somebody stopped it: what it was sent before that was heard.
   */
  turnCanceled(agentId: string, at: number, replaced: boolean): void {
    if (!replaced) for (const s of this.sends.get(agentId) ?? []) if (s.at <= at) s.stopped ??= at;
  }
  turnStarted(agentId: string, at: number): void {
    this.settleStopped(agentId, at);
    for (const s of this.sends.get(agentId) ?? []) delete s.stopped;
  }
  private settleStopped(agentId: string, now = this.now()): void {
    this.keep(agentId, s => s.stopped === undefined || now - s.stopped <= REPLACED_MS);
  }
  private keep(agentId: string, open: (s: { at: number; stopped?: number }) => boolean): void {
    const left = (this.sends.get(agentId) ?? []).filter(open);
    if (left.length) this.sends.set(agentId, left); else this.sends.delete(agentId);
  }
  /** A turn of `agentId` ended other than by a cancel, at `at`: what was sent before that was heard, but for `neverRan`. */
  turnEnded(agentId: string, at: number): void {
    this.keep(agentId, s => s.at > at);
  }

  /** Receipts the updates this text named as heard, and logs them. */
  private async said(workspaceId: string, agentId: string, fresh: readonly TaskUpdate[], how: string, mode: UpdateMode, text: string): Promise<void> {
    const updates = namedUpdates(fresh);
    await this.change(workspaceId, c => { const at = this.iso(); c.at = at; for (const u of updates) c.keys[u.key] = { at, item: null }; });
    await this.log({ dryRun: mode === "dry-run", how, workspaceId, agentId, keys: updates.map(u => u.key), text });
  }
  private async log(row: { dryRun: boolean; how: string; workspaceId: string; agentId: string; keys: string[]; text: string }): Promise<void> {
    const size = await stat(this.logPath).then(s => s.size, () => 0);
    if (size > UPDATE_LOG_MAX_BYTES) await rename(this.logPath, `${this.logPath}.1`).catch(() => undefined);
    await appendFile(this.logPath, `${JSON.stringify({ at: this.iso(), ...row })}\n`, { mode: 0o600 }).catch(() => undefined);
  }

  private hookReceipt(workspaceId: string): Promise<HookReceipt> {
    return readFile(join(this.directory, "hook-state", `updates-${workspaceId}.json`), "utf8").then(t => JSON.parse(t) as HookReceipt).catch(() => null);
  }
  private sentPath(workspaceId: string): string { return join(this.directory, "hook-state", `updates-sent-${workspaceId}.json`); }
  private async claims(workspaceId: string): Promise<Claims> {
    const c = await readFile(this.sentPath(workspaceId), "utf8").then(t => JSON.parse(t) as Partial<Claims>).catch(() => null);
    return { keys: c?.keys && typeof c.keys === "object" ? c.keys : {}, at: typeof c?.at === "string" ? c.at : null };
  }
  /** Reads, changes and saves the worker's receipt (only when it changed), after any change still running. */
  private change(workspaceId: string, work: (c: Claims) => void): Promise<Claims> {
    const next = this.tail.then(async () => {
      const c = await this.claims(workspaceId), before = JSON.stringify(c);
      work(c);
      if (JSON.stringify(c) !== before) await writeFileAtomic(this.sentPath(workspaceId), JSON.stringify(c), { mode: 0o600 });
      return c;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
}
const safe = (id: string) => /^[\w-]+$/.test(id);
const busy = (a: { status: string }) => a.status === "running" || a.status === "initializing";
