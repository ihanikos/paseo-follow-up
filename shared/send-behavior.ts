import { turnIdOf } from "./status";
import { turnTakesMessages, type TurnEntry } from "./turn-rows";

/**
 * a-send-never-replaces-a-turn: how Follow-up puts a message into an agent's chat. Paseo's own default for a message
 * with no sender is to interrupt, and it also replaces a turn that can't be steered yet: it announces a turn before the
 * provider has loaded, up to a minute, and a steer in that time drops the prompt that was starting. So:
 *
 * - no turn running: `queue`. It starts at once, and if another sender's turn got there first it waits behind it.
 * - a turn that shows its prompt or any work: `steer`, so the agent reads it now.
 * - a turn that shows nothing yet, or a slash command into any turn: `queue`, behind it. Paseo refuses to steer a
 *   command and replaces the turn instead.
 */
export type SendBehavior = "steer" | "queue";
export const isRunningStatus = (status: string | null | undefined) => status === "running" || status === "initializing";
/** How much of the timeline's end is read: a live turn's rows are the newest ones. */
export const LIVE_TURN_ROWS = 20;

/** Words a provider can read as a command ("/compact", "/review 12"); a path ("/srv/app") counts too, and only waits. */
export const isSlashCommand = (text: string) => /^\s*\/\S/.test(text);

export function sendBehavior(a: { status: string | null | undefined; turnId: string | null }, entries: readonly TurnEntry[], text: string): SendBehavior {
  if (a.status !== "running" || isSlashCommand(text)) return "queue";
  return turnTakesMessages(entries, a.turnId) ? "steer" : "queue";
}
/** A client from before `queue` refuses it in its own schema: that one field, whose choices don't include it, and nothing else. */
function schemaRefusesQueue(error: unknown): boolean {
  const issues = (error as { issues?: unknown } | null)?.issues;
  return Array.isArray(issues) && issues.length > 0 && issues.every(i => {
    const known = i?.values ?? i?.options;
    return Array.isArray(i?.path) && i.path.at(-1) === "activeTurnBehavior" && Array.isArray(known) && known.includes("steer") && !known.includes("queue");
  });
}
/** The SDK refuses `queue` for a host older than Paseo 0.18.2, before anything is sent; an older SDK doesn't know the word. */
export const cannotQueue = (error: unknown): boolean => schemaRefusesQueue(error) || /to queue a message behind a running turn/i.test(error instanceof Error ? error.message : String(error));
/**
 * Sends with `behavior`. A host that can't queue gets a steer while no turn runs, which starts one. While one runs,
 * a steer could replace it, so nothing is sent and the caller says so (`TurnBusy`).
 */
export async function sendWith<T>(behavior: SendBehavior, running: boolean, send: (behavior: SendBehavior) => Promise<T>): Promise<T> {
  try { return await send(behavior); }
  catch (error) {
    if (behavior !== "queue" || !cannotQueue(error)) throw error;
    if (running) throw new TurnBusy();
    return send("steer");
  }
}
/** Not sent: a turn runs that this message would replace, and the host is too old to hold it (Paseo before 0.18.2). */
export class TurnBusy extends Error { constructor() { super("The agent is busy, so your message wasn't sent. Send it when its turn ends, or update Paseo on that host to 0.18.2 or later."); this.name = "TurnBusy"; } }

/** The part of Paseo's agent handle a send needs. */
export type SendHandle = {
  refresh(): Promise<{ agent: unknown } | null>;
  timeline: { refetch(options: never): Promise<{ entries: readonly unknown[] }> };
  send(text: string, options?: never): Promise<void>;
};
/**
 * Every message Follow-up sends through an agent handle (its reply boxes, the Assistant). Reads the agent now, and its
 * newest rows only while a turn runs, so it never wakes one. A read that fails waits behind the turn, never replaces it.
 * Without a `messageId` it is one typed in the app, and gets the id Paseo's own box gives (only-their-message-counts): the
 * worker sends through server/worker-send.ts, which refuses one without an id.
 */
export async function sendToAgent(handle: SendHandle, text: string, options: Record<string, unknown> = {}): Promise<void> {
  // Its time is when they pressed Send, so before anything is read.
  const messageId = `msg_${Date.now()}_${Math.random() * 1e9 | 0}`;
  // Unknown (a read that failed) counts as running: the message waits rather than replace a turn.
  let running = true, behavior: SendBehavior = "queue";
  try {
    const agent = (await handle.refresh())?.agent as { status?: string; activeTurn?: unknown } | undefined;
    running = isRunningStatus(agent?.status);
    if (agent?.status === "running" && !isSlashCommand(text)) {
      const page = await handle.timeline.refetch({ direction: "tail", limit: LIVE_TURN_ROWS, projection: "canonical" } as never);
      behavior = sendBehavior({ status: agent.status, turnId: turnIdOf(agent.activeTurn) }, page.entries as TurnEntry[], text);
    }
  } catch { /* queue */ }
  await sendWith(behavior, running, activeTurnBehavior => handle.send(text, { messageId, ...options, activeTurnBehavior } as never));
}
/** What stays in a box once `sent` went: the words typed after it. Words changed since stay whole, never cut. */
export const unsentWords = (now: string, sent: string) => now.startsWith(sent) ? now.slice(sent.length).trimStart() : now;
