import { settled, type State, type Workspace } from "../shared/model";
import type { QueueKind } from "../shared/queue";
import { messageSender } from "../shared/message-sender";
import { startsTurn } from "./turn-timeline";
import { isTurnEndItem } from "./turn-end";

export { backgroundCount, isLive, isLoaded, liveStatus, waitingCount, workspaceBusy, LIVE_STATUSES, type LoadSignals } from "../shared/agent-load";
import { isLoaded, type LoadSignals } from "../shared/agent-load";

export const DAY_MS = 86_400_000;
export const DEFAULT_ACTIVE_WINDOW_DAYS = 3;
export const activeWindowMs = (state: { activeWindowDays?: number }): number => (state.activeWindowDays ?? DEFAULT_ACTIVE_WINDOW_DAYS) * DAY_MS;

/**
 * In use within the active window: the developer's last message, or the main agent's own use (`useAt`, the
 * workspace's `mainUseAt`: its own Follow-up calls, turns another agent or its own schedule started, messages it
 * asked for). Follow-up's repair and recovery turns never count, so a forgotten agent can't keep itself in use.
 */
export function recentlyUsed(agent: { lastUserMessageAt: string | null }, windowMs: number, now: number, useAt?: string | null): boolean {
  return [agent.lastUserMessageAt, useAt].some(t => {
    if (!t) return false;
    const at = Date.parse(t);
    return Number.isFinite(at) && now - at < windowMs;
  });
}

/** `mainUseAt` is written at most once an hour, so a busy agent doesn't write state on every call. */
export const USE_MARK_MS = 3_600_000;
/** Queue messages that count as the agent's own use: the ones it asked for or another agent sent. Never a repair (to the main agent or a PR's own agent), recovery or a task wake (Follow-up's own). */
export const OWN_USE_KINDS: ReadonlySet<QueueKind> = new Set<QueueKind>(["answer", "brief", "message", "checks", "scheduled"]);
/**
 * The main agent's own Follow-up calls that count as use: cards, tasks, sync, PRs, questions, waits. Not
 * `follow.acknowledge`, which is the repair's own answer.
 */
export const OWN_USE_CALLS: ReadonlySet<string> = new Set([
  "follow.sync", "follow.register-pr", "follow.obligation", "follow.done", "follow.exclude-stack", "follow.ask-question",
  "follow.record-answer", "follow.withdraw-question", "follow.needs-you", "follow.show", "follow.wait-for-checks", "follow.tell-me-when",
  "follow.link-item", "follow.unlink-item",
]);

/**
 * What a delivered envelope makes of the turn it starts: the agent's own use, Follow-up's turn (a repair, a recovery or
 * a turn-end check: the calls in it are Follow-up's, never the agent's own), or nothing to mark. A delivery confirmed
 * late (`recovered`, found in the chat after its send timed out) marks Follow-up's turn only while a turn runs: the
 * turn it started may already be over, and the agent's next turn is its own.
 */
export function sentTurn(items: readonly { id: string; kind: QueueKind }[], opts: { recovered?: boolean; running?: boolean } = {}): "own" | "follow-up" | null {
  if (items.some(i => OWN_USE_KINDS.has(i.kind) && !isTurnEndItem(i.id))) return "own";
  return opts.recovered && !opts.running ? null : "follow-up";
}

/** A repair or recovery batch out to the agent now: its calls are the repair's, not the agent's own. */
const repairOut = (w: Workspace) => w.batches.some(b => b.state === "sending" || b.state === "sent" || b.state === "uncertain");

/**
 * Marks the main agent's own use on the workspaces it leads, hourly at most. A Follow-up call (`call`) made during a
 * repair turn (`repairTurn`, or a batch still out) is the repair's and marks nothing.
 */
export function markInUse(state: State, agentId: string, now: number, opts: { call?: boolean; repairTurn?: boolean } = {}): boolean {
  let changed = false;
  for (const w of state.workspaces) {
    if (w.mainAgentId !== agentId) continue;
    if (opts.call && (opts.repairTurn || repairOut(w))) continue;
    const last = w.mainUseAt ? Date.parse(w.mainUseAt) : NaN;
    if (Number.isFinite(last) && now - last < USE_MARK_MS) continue;
    w.mainUseAt = new Date(now).toISOString(); changed = true;
  }
  return changed;
}

/**
 * Whether a finished turn was the agent's own: started by the developer, another agent, its own schedule, or a
 * message it asked for. A turn Follow-up's repair, recovery or bookkeeping started is not; an unread turn marks nothing.
 */
export function ownTurn(items: unknown[] | null | undefined): boolean {
  const first = items?.find(startsTurn) as { type?: string; text?: unknown } | undefined;
  if (!first) return false;
  // Another agent's message or the agent's own schedule (heartbeat).
  if (first.type !== "user_message") return true;
  if (typeof first.text !== "string") return false;
  const sender = messageSender(first.text);
  if (sender.kind === "follow-up") return sender.what === "answer";
  return sender.kind !== "system" || sender.source === "paseo";
}

/** A PR this workspace owns that isn't merged or closed. An unobserved PR counts as open until it's seen. */
export function ownsOpenPr(w: Pick<Workspace, "prs"> | undefined): boolean {
  return !!w?.prs.some(p => !settled(p) && (p.snapshot ? p.snapshot.state === "OPEN" : true));
}

/**
 * The active scope: Follow-up polls a followed workspace only while it has a loaded agent, use in the active window
 * (a user message or the main agent's own, `recentlyUsed`), or an open PR it owns. Everything else stays listed and costs nothing until a turn starts
 * there (the turn hooks mark it dirty and the next discovery sees the loaded agent).
 */
export function workspaceActive(agents: (LoadSignals & { lastUserMessageAt: string | null })[], saved: (Pick<Workspace, "prs"> & { mainUseAt?: string }) | undefined, windowMs: number, now: number): boolean {
  return agents.some(a => isLoaded(a) || recentlyUsed(a, windowMs, now, saved?.mainUseAt)) || ownsOpenPr(saved);
}

/** The provider no longer has this conversation, so every send to it fails. */
export function conversationGone(error: unknown): boolean {
  const text = typeof error === "string" ? error : error instanceof Error ? error.message : error && typeof error === "object" && "message" in error ? String((error as { message: unknown }).message) : "";
  return /no conversation found|conversation (?:not found|no longer exists)|session (?:id )?(?:not found|does not exist|no longer exists)|no (?:such )?session/i.test(text);
}
