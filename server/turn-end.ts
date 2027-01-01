import { createHash } from "node:crypto";
import { type DueEntry, type NudgeReceipt } from "../shared/task-due";
import { stopReason, turnEndPrefix } from "../shared/agent-text.mjs";
import { answerPrompt, bookkeepingTurn, reportCall, turnCalls, turnEndDecision, turnEndMessage, type TurnPrint } from "../shared/turn-checks.mjs";
import type { RunEntry } from "./scopes";
import { baseProvider, providerCaps } from "../shared/provider-support";
import { messageSender } from "../shared/message-sender";
import { ENVELOPE_SEPARATOR } from "../shared/queue";
import { startsTurn } from "./turn-timeline";
import { askedElsewhere, isFollowUpCall, readOnlyCall } from "../shared/ask-shape";
import { compactionFailed } from "../shared/full-conversation";
import { compactionOnly } from "./inbox-classifier";

/**
 * Turn-end checks for a provider without Follow-up's hook (an-agent-on-any-provider-gets-follow-up). Claude Code and
 * Codex get them from the Stop hook (server/agent-hook.mjs); every other provider gets the same checks from Paseo's
 * turn-end event, with the hook's own words, and so does a Codex that won't run the Stop hook (not reviewed in its
 * /hooks, or changed since: a-hook-codex-doesnt-run-falls-back): the sync reminder after a turn that changed something and didn't sync,
 * the needs_you nudge, and the due tasks.
 *
 * The Stop hook blocks the stop; an event can't, so the checks go as one queued message (invariant 36) after the turn,
 * and only when something is due: a quiet turn sends nothing. It never loops: the turn that message starts is never
 * checked (one reply, like the hook's stop_hook_active), told from the turn's own prompt, so a worker restart between
 * the message and its reply can't start a loop. The needs_you nudge, which a hook gives in-turn for free but costs a
 * whole turn here, follows only a turn the developer started (their message, or their answer from a card); never a
 * repair, a recovery, another agent's message, or a turn whose prompt the read didn't reach. It never wakes a dormant agent: it runs only on a turn that
 * just ended, and the queue sends only to that loaded agent. Due tasks share the hook's receipt (at most 3 a turn end,
 * each at most twice and once a day).
 */

export const STOP_REASON = stopReason;
/** The first line of every turn-end message: how the agent, the inbox and the tests tell it apart. */
export const TURN_END_PREFIX = turnEndPrefix;

export type TurnEndEntry = { role: "main" | "contributor" | "recovery"; workspaceId: string; due?: DueEntry[]; run?: RunEntry };
export type TurnEndInput = {
  provider: string;
  /** scopes.json's entry for this agent, null when it isn't tracked. */
  entry: TurnEndEntry | null;
  /** The ended turn's timeline items (the read the worker already made), null when there was none. */
  items: readonly unknown[] | null;
  /** When this turn started, as the worker saw it; null when it didn't (a worker that started mid-turn). */
  startedAt: number | null;
  /** The workspace's last confirmed sync for this agent (sync_workspace), if any. */
  syncedAt: number | null;
  /** The agent's last needs_you, if any. */
  needsYouAt: number | null;
  /** The inbox and its nudge are on, and this agent has no permission prompt showing. */
  nudge: boolean;
  receipt: NudgeReceipt;
  now: number;
  /** Whether the queue may have joined a check into this turn's prompt (`turnPrompt`); absent: it may. */
  joined?: boolean;
  /** Only the outside run's file moved this turn (shared/turn-checks.mjs bookkeepingTurn). */
  bookkeeping?: boolean;
  /** The outside run's line, when it changed since the agent last got it: it rides a message that goes anyway. */
  runLine?: string | null;
  /**
   * Whether the provider runs Follow-up's Stop hook: false when Codex won't (not reviewed in its /hooks, or changed
   * since; server/codex-hooks.ts), so this event covers the agent instead. Null or absent: the hook covers it.
   */
  hooksRun?: boolean | null;
  /**
   * The session's instructions no hook or system prompt gave it (a Codex that skips Follow-up's hooks on Paseo 0.15 and
   * 0.16: server/session-prompt.ts), carried once by this message, even on a turn with nothing else due.
   */
  instructions?: string | null;
  /**
   * Invariant 280: questions the agent's card links that are still open after the developer wrote free text this turn
   * (the worker's facts: the reply note and the workspace's questions); the turn-end message names them.
   */
  stillOpen?: readonly string[];
  /**
   * Invariant 921: the Follow-up tools this session can call now (its record at open, for its role now:
   * shared/turn-checks.mjs sessionToolsFor); a check never asks for one it lacks. Null or absent: not recorded.
   */
  tools?: readonly string[] | null;
  /** Invariant 1378: no Follow-up tool was called in this session yet, so the message says where the tool is, and names the bridge. */
  unproven?: boolean;
};

/** What leads a turn-end message that carries the session's instructions (TurnEndInput.instructions). */
export const INSTRUCTIONS_LEAD = "Follow-up's instructions for this session, which its hooks couldn't give you: keep to them from now on.";

/**
 * An item Paseo wrote as a tool call although the agent called nothing: a background job's end, a reconnect or an
 * extension's note (`synthetic`), another agent's message or finish, a schedule, a PR update (`paseo-…` call ids).
 * The Stop hook never sees one, since no tool ran.
 */
const paseoWrote = (i: unknown): boolean => {
  const item = i as { callId?: unknown; metadata?: { synthetic?: unknown } | null };
  return item.metadata?.synthetic === true || typeof item.callId === "string" && item.callId.startsWith("paseo-");
};

/**
 * A tool call that isn't Follow-up's own (a shell, an edit, a write…): the turn changed something worth syncing. One
 * copy per call (`turnCalls`), so an unfinished copy of a finished ask never counts (a-turn-end-check-reads-only-its-turn).
 */
function changedSomething(items: readonly unknown[] | null): boolean {
  return turnCalls(items).some((i: unknown) => {
    const item = i as { type?: string; name?: unknown; detail?: { type?: string; command?: unknown; input?: unknown } };
    if (typeof item.name !== "string") return false;
    // An ask to the developer through another tool changes nothing in the work (other-ask-tool-counts-as-asked).
    // A read, a schema load or a shell call that only reads changes nothing (sync-only-after-a-changing-turn, invariant
    // 420; the Stop hook's rule too): Paseo's shell item carries the command it ran.
    const input = item.detail?.type === "shell" ? { command: item.detail.command } : item.detail?.input;
    return !paseoWrote(i) && !isFollowUpCall(item) && !readOnlyCall(item.name, input) && !askedElsewhere([i]);
  });
}

/**
 * A Follow-up call that changed the developer's report (shared/turn-checks.mjs reportCall: an ask_question, a
 * record_answer, a task or batch update) or a card's answer that started the turn, the Stop hook's `reportAt`
 * (needs-you-only-after-a-changing-turn). A failed call changed nothing.
 */
function reportChanged(items: readonly unknown[] | null): boolean {
  // A card's answer arriving as the turn's prompt is a recorded answer too.
  const first = (items ?? []).find(startsTurn) as { type?: string; text?: unknown } | undefined;
  if (first?.type === "user_message" && answerPrompt(first.text)) return true;
  return turnCalls(items).some((i: unknown) => {
    const item = i as { name?: unknown; status?: unknown; detail?: { input?: unknown } };
    if (typeof item.name !== "string" || item.status === "failed" || !isFollowUpCall(item)) return false;
    return reportCall(`${item.name} ${JSON.stringify(item.detail?.input ?? {})}`);
  });
}

/**
 * needs-you-only-after-a-changing-turn: whether the turn changed something its report should say, read from its items
 * (the work, or a question, answer, task or batch). The inbox keeps a still-asking card after a turn that didn't, as
 * the Stop hook and this event leave such a turn without the needs_you nudge.
 */
export function changingTurn(items: readonly unknown[] | null): boolean {
  return changedSomething(items) || reportChanged(items);
}

/** The ids the turn's prompt went out under; none when it isn't in the read, or its provider gives none. */
function promptIds(items: readonly unknown[] | null): string[] {
  const first = (items ?? []).find(startsTurn) as { messageId?: unknown; clientMessageId?: unknown } | undefined;
  return [first?.messageId, first?.clientMessageId].filter((id): id is string => typeof id === "string" && !!id);
}

/**
 * Who started the turn, from its prompt (the first item that starts a turn in the read); null when it isn't there.
 * `joined`: whether the queue may have joined a check into it. When it didn't, a check inside is one the developer pasted.
 */
export function turnPrompt(items: readonly unknown[] | null, joined = true): "developer" | "turn-end" | "other" | null {
  const first = (items ?? []).find(startsTurn) as { type?: string; text?: unknown } | undefined;
  if (!first) return null;
  if (first.type !== "user_message" || typeof first.text !== "string") return "other";
  // The queue joins what waits for one agent into one message, the developer's answer first: a check in any part of it
  // makes the turn its reply.
  if (first.text.startsWith(TURN_END_PREFIX) || joined && first.text.includes(ENVELOPE_SEPARATOR + TURN_END_PREFIX)) return "turn-end";
  const sender = messageSender(first.text);
  return sender.kind === "developer" || sender.kind === "follow-up" && sender.what === "answer" ? "developer" : "other";
}

/** What the turn end says, or null for nothing (the common case), and the due-task receipt to keep. Pure. */
export function turnEndCheck(i: TurnEndInput): { text: string | null; receipt: NudgeReceipt | null } {
  if (providerCaps(i.provider, { hooksRun: i.hooksRun }).turnEnd !== "event" || !i.entry || i.entry.role === "recovery") return { text: null, receipt: null };
  const prompt = turnPrompt(i.items, i.joined);
  // The reply to our own message is never checked (the loop guard that survives a restart).
  if (prompt === "turn-end") return { text: null, receipt: null };
  const since = i.startedAt ?? i.now;
  // The one turn-end decision (shared/turn-checks.mjs), the Stop hook's too. The event costs the agent a whole turn, so
  // the needs_you nudge follows only a turn the developer started; every tracked main agent is a root agent.
  const d = turnEndDecision({
    trigger: "event", role: i.entry.role, root: i.entry.role === "main", nudgeOn: i.nudge, developerTurn: prompt === "developer",
    changed: changedSomething(i.items), reportChanged: reportChanged(i.items), synced: i.syncedAt !== null && i.syncedAt >= since,
    // An open outside ask from this agent counts as asked on every turn (one-decision-one-card).
    needsYouCalled: i.needsYouAt !== null && i.needsYouAt >= since, askedElsewhere: askedElsewhere(i.items) || !!(i.entry.run?.open && i.entry.run.asks.length), bookkeeping: i.bookkeeping === true,
    due: i.entry.due ?? [], receipt: i.receipt, now: i.now, stillOpen: i.stillOpen ?? [], tools: i.tools ?? null,
  });
  const told = i.instructions ? `${INSTRUCTIONS_LEAD}\n\n${i.instructions}` : null;
  if (!d.any) return told ? { text: `${TURN_END_PREFIX} nothing is due now; stop without repeating your reply.\n\n${told}`, receipt: null } : { text: null, receipt: null };
  return { text: [turnEndMessage(d, true, i.unproven, baseProvider(i.provider)), i.runLine, told].filter(Boolean).join("\n\n"), receipt: d.receipt };
}

/** The queue id of a turn-end check, so the queue can tell one apart (`turnEndDelivery`). */
export const turnEndItemId = (agentId: string, turnId: string | null, messageId: string) => `turn-end:${agentId}:${turnId ?? messageId}`;
export const isTurnEndItem = (id: string) => id.startsWith("turn-end:");
export const TURN_END_SUPERSEDED = "The agent started a newer turn, whose own end is checked instead.";
export const TURN_END_WAITS = "Waiting for the agent's running turn to end.";
/**
 * Invariant 247, a-turn-end-check-never-interrupts: a queued turn-end check is about one turn. Once the agent started a
 * newer turn it is dropped (that turn's own end is checked), and it never goes into a running turn (Paseo delivers by
 * steering, which force-cancels a turn that doesn't settle: the developer's quick next prompt, killed by a reminder).
 * Null: send it.
 */
export function turnEndDelivery(f: { turnId: string | null; latestTurn: string | null; running: boolean; startedSince?: boolean }): { cancel: string } | { defer: string } | null {
  // A turn end Paseo reports without a turn id (some providers) still knows a newer turn by when it started.
  if (f.startedSince || f.turnId && f.latestTurn && f.latestTurn !== f.turnId) return { cancel: TURN_END_SUPERSEDED };
  if (f.running) return { defer: TURN_END_WAITS };
  return null;
}
export type TurnEndDeps = {
  input(agentId: string, provider: string, items: readonly unknown[] | null, startedAt: number | null): Promise<Omit<TurnEndInput, "provider" | "items" | "startedAt" | "now"> | null>;
  saveReceipt(workspaceId: string, receipt: NudgeReceipt): Promise<void>;
  /** Queues the message for this agent (message-queue.ts); returns once it is saved. */
  send(agentId: string, workspaceId: string, text: string, turnId: string | null): Promise<void>;
  /** Whether one of these message ids is a message the queue put a turn-end check in; absent: not known. */
  joined?(ids: readonly string[]): boolean;
  /** The turn's print (server/outside-runs/turn-print.ts), only for an agent whose workspace has (or could start) an outside run. */
  print?(agentId: string): Promise<TurnPrint | null>;
  /** The outside run's line if it changed since the agent last got it, recorded as said when `say`. */
  runLine?(agentId: string, say: boolean): Promise<string | null>;
  /** Whether this provider runs Follow-up's Stop hook (server/codex-hooks.ts); null or absent: it does, or not known yet. */
  hooksRun?(provider: string): boolean | null;
  /** The hash of the instructions a turn-end message last brought this agent, kept across reloads (turn-end-instructions-come-once). */
  given?(agentId: string): Promise<string | null>;
  give?(agentId: string, hash: string): Promise<void>;
  now?: () => number;
};
const instructionsHash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/**
 * Providers a harness daemon treats as running Follow-up's Stop hook (`FOLLOW_UP_HOOKED_PROVIDERS`, comma-separated;
 * unset in a real install): their turn-end checks are the hook's, never a chat message. The screenshot harness's
 * scripted agents stand in for Claude Code, whose hook feedback a person never sees as a bubble; 2026-12-06 the
 * renders drew "Follow-up turn-end check: ..." as the developer's own message.
 */
export function hookStandIn(provider: string, env: Record<string, string | undefined> = process.env): boolean {
  // Compared by provider id: an agent reports "followup-fixture" though it was created as "followup-fixture/fixture"
  // (2026-12-06: listing the "provider/model" form matched no agent, and the bubble stayed).
  const id = (p: string) => p.trim().split("/")[0];
  return !!id(provider) && (env.FOLLOW_UP_HOOKED_PROVIDERS ?? "").split(",").map(id).filter(Boolean).includes(id(provider));
}

/** The worker's side: when turns start, which turn a check's own message started, and the send. */
export class TurnEnd {
  private started = new Map<string, number>();
  /** Agents sent a turn-end message: their next turn is its reply and never checked, unless its prompt says otherwise. */
  private answering = new Set<string>();
  /** Instructions each session still has to get from a turn-end message (TurnEndInput.instructions), by agent. */
  private instructions = new Map<string, string>();
  /** Agents whose message with instructions is queued: not sent again unless it is dropped. */
  private sending = new Set<string>();
  constructor(private d: TurnEndDeps) {}
  /** Who runs this provider's turn-end checks now: the Stop hook, or this event when the provider won't run the hook. */
  private byEvent(provider: string): boolean { return !hookStandIn(provider) && providerCaps(provider, { hooksRun: this.d.hooksRun?.(provider) ?? null }).turnEnd === "event"; }

  /** A session that opened without its instructions: its next turn-end message carries them (replacing any older ones). */
  pending(agentId: string, text: string): void { this.instructions.set(agentId, text); }
  /**
   * The instructions this agent still has to get. A plugin reload opens every session again, so the ones a message
   * already brought are left out (turn-end-instructions-come-once).
   */
  private async owed(agentId: string): Promise<string | null> {
    const text = this.instructions.get(agentId);
    if (text === undefined || this.sending.has(agentId)) return null;
    if (await this.d.given?.(agentId).catch(() => null) !== instructionsHash(text)) return text;
    if (this.instructions.get(agentId) === text) this.instructions.delete(agentId);
    return null;
  }
  /** The queue delivered a turn-end message, or dropped it: only delivered instructions count as given. */
  async settled(agentId: string, message: string, delivered: boolean): Promise<void> {
    const at = message.indexOf(`${INSTRUCTIONS_LEAD}\n\n`);
    if (at < 0) return;
    const text = message.slice(at + INSTRUCTIONS_LEAD.length + 2);
    if (delivered) {
      if (this.instructions.get(agentId) === text) this.instructions.delete(agentId);
      await this.d.give?.(agentId, instructionsHash(text)).catch(() => undefined);
    }
    this.sending.delete(agentId);
  }

  private prints = new Map<string, Promise<TurnPrint | null>>();
  turnStarted(agentId: string, provider?: string): void {
    this.started.set(agentId, (this.d.now ?? Date.now)());
    // Only a provider without the hook: the Stop hook takes its own print.
    if (this.d.print && provider && this.byEvent(provider)) this.prints.set(agentId, this.d.print(agentId).catch(() => null));
  }

  async turnEnded(agent: { id: string; provider: string; parentAgentId: string | null }, outcome: { kind: string }, turnId: string | null, items: readonly unknown[] | null): Promise<string | null> {
    const startedAt = this.started.get(agent.id) ?? null;
    this.started.delete(agent.id);
    const before = this.prints.get(agent.id); this.prints.delete(agent.id);
    const hooksRun = this.d.hooksRun?.(agent.provider) ?? null;
    if (!this.byEvent(agent.provider) || agent.parentAgentId) return null;
    // The reply to our own message: never checked, so a check can't start a loop. The mark alone doesn't make it one: a
    // message dropped because the agent started a newer turn leaves it set, and that turn's end is the one to check.
    // Its prompt says which it is, whether the drop was seen yet or not; without one, the mark decides.
    // Several messages joined into one: the queue knows which it put a check in. Not known (no ids), or a check still
    // owed a reply: read as one, so a check never starts a loop.
    const owed = this.answering.delete(agent.id), ids = promptIds(items);
    const joined = owed || !ids.length || (this.d.joined?.(ids) ?? true);
    const prompt = turnPrompt(items, joined);
    if (owed && (prompt === null || prompt === "turn-end")) return null;
    if (outcome.kind !== "completed") return null;
    // A turn that only compacted isn't the agent finishing: nothing to check (a-compaction-is-not-a-finish).
    // One that failed to is still full: a check would only be refused.
    if (items && (compactionOnly(items) || compactionFailed(items))) return null;
    const base = await this.d.input(agent.id, agent.provider, items, startedAt);
    if (!base?.entry) return null;
    const now = (this.d.now ?? Date.now)();
    // a-bookkeeping-turn-asks-nothing: the run file moved, the tree didn't, and no Follow-up tool ran.
    const start = before ? await before : null;
    const bookkeeping = !!start && !!this.d.print && bookkeepingTurn(start, await this.d.print(agent.id).catch(() => null), turnCalls(items).some((c: unknown) => isFollowUpCall(c as { name?: unknown })));
    const runLine = base.entry.run ? await this.d.runLine?.(agent.id, false).catch(() => null) ?? null : null;
    const instructions = await this.owed(agent.id);
    const { text, receipt } = turnEndCheck({ ...base, provider: agent.provider, items, joined, startedAt, now, bookkeeping, runLine, hooksRun, instructions });
    if (text && runLine) await this.d.runLine?.(agent.id, true).catch(() => null);
    if (!text) return null;
    if (receipt) await this.d.saveReceipt(base.entry.workspaceId, receipt).catch(() => undefined);
    this.answering.add(agent.id);
    if (instructions) this.sending.add(agent.id);
    try { await this.d.send(agent.id, base.entry.workspaceId, text, turnId); }
    catch { this.answering.delete(agent.id); this.sending.delete(agent.id); return null; }
    return text;
  }
}
