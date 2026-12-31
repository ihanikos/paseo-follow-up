import { CONTEXT_ANSWER_MAX, plainAnswer } from "../shared/catch-up";
import { isErrorRow } from "../shared/full-conversation";
import { isDelivered, workItems } from "../shared/message-sender";
import { finalMessage, questionAt } from "../shared/your-questions";
import { agentDid } from "./inbox-classifier";
import type { LookedBack } from "./turn-timeline";

/**
 * a-turn-answers-only-what-it-had: whether a turn's closing text answers a question that got no `context_reply`.
 *
 * A message sent to a working agent stands in the chat at once, but the agent reads it only with its next request. So a
 * closing report that was already being written stands behind a question it knows nothing of. It counts only for a turn
 * that began with the question, or that joined it and shows a tool call after it: the agent has then read it. Everything
 * else leaves the question open for its own turn, a `context_reply`, or the word to the asker that it still waits.
 */
export type TurnAnswer = { answer: string | null };

const did = (i: unknown) => agentDid(i) && !isErrorRow(i as Parameters<typeof isErrorRow>[0]);
const closing = (items: readonly unknown[]) => plainAnswer(finalMessage(workItems(items) as Parameters<typeof finalMessage>[0])).slice(0, CONTEXT_ANSWER_MAX) || null;
/** The answer in what a turn did after the question; null: none there. */
function inTurn(after: readonly unknown[], began: boolean): TurnAnswer | null {
  if (began) return after.some(did) ? { answer: closing(after) } : null;
  const call = after.findIndex(i => (i as { type?: unknown } | null)?.type === "tool_call" && did(i));
  const answer = call < 0 ? null : closing(after.slice(call + 1));
  return answer === null ? null : { answer };
}

const standsAt = (items: readonly unknown[], words: string) => items.findLastIndex(i => {
  if (!isDelivered(i)) return false;
  const m = i as { text?: unknown; agentMessage?: { text?: unknown } }, said = m.text ?? m.agentMessage?.text;
  return typeof said === "string" && said.includes(words);
});
/** Whether a turn that began after a message was left unread had it: it began with it, or with nothing of its own, so it took up what was left. */
export function tookUp(items: readonly unknown[], text: string): boolean {
  const at = standsAt(items, text.trim());
  return at < 0 ? !items.some(isDelivered) : items.slice(at + 1).some(did);
}
/** Whether a turn a message joined while it ran did anything after it: a tool call, by which the agent has read it. */
export function readInTurn(items: readonly unknown[], text: string): boolean {
  const at = standsAt(items, text.trim());
  return at >= 0 && items.slice(at + 1).some(i => (i as { type?: unknown } | null)?.type === "tool_call" && did(i));
}

/** The ended turn's own items (its last message first, TurnTimeline): `began` says whether it started once the question had left. */
export function answerInTurn(items: readonly unknown[], requestId: string, began: boolean): TurnAnswer | null {
  const at = questionAt(items, requestId);
  return at < 0 ? null : inTurn(items.slice(at + 1), began && !items.slice(0, at).some(agentDid));
}

/**
 * The same from the chat read back to the question, turn by turn: first the turn its message stands in, then the turn that
 * ended (`turnId`, null: the last one) when that has no message of its own, so it took up what the turn before left.
 * `cut`: a turn that was stopped or failed, whose words are no answer.
 */
export function answerInChat(seen: LookedBack, requestId: string, turnId: string | null, cut: (turnId: string) => boolean): TurnAnswer | null {
  const { items } = seen, turns = seen.turns ?? items.map(() => null), at = questionAt(items, requestId);
  if (at < 0) return null;
  const next = (from: number) => { const i = items.findIndex((x, j) => j > from && isDelivered(x)); return i < 0 ? items.length : i; };
  // A message Paseo gave no turn is the turn's whose rows follow it, before anybody's next message.
  const own = turns[at] ?? turns.slice(at + 1, next(at)).find(t => t) ?? null;
  if (own === null) return inTurn(items.slice(at + 1, next(at)), false);
  const last = turns.lastIndexOf(own), ended = turnId ?? turns.findLast(t => t) ?? null;
  const joined = at === 0 ? !seen.whole : turns.slice(0, at).includes(own) || turns[at - 1] === null && isDelivered(items[at - 1]);
  const mine = cut(own) ? null : inTurn(items.slice(at + 1, last + 1), !joined);
  if (mine?.answer || ended === null || ended === own) return mine;
  // What the turn before did last; a message after that is the ended turn's own.
  const work = items.findLastIndex((x, i) => i <= last && !isDelivered(x));
  const first = items.findIndex((x, i) => i > last && turns[i] === ended && did(x));
  if (first < 0 || cut(ended) || items.slice(Math.max(at, work) + 1, first).some(isDelivered)) return mine;
  return { answer: closing(items.slice(first).filter((_, i) => turns[first + i] === ended || turns[first + i] === null)) };
}
