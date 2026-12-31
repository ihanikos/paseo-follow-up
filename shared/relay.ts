// The Assistant's relay contract (docs/channels.md#answers-come-back): what an agent sees when the Assistant hands it
// the developer's words, and how its answer finds the way back. One module both sides import: the Assistant's
// send_to_agent writes the message with `relayPrompt`, and the channel side (Telegram) reads a request's `origin` and
// `parseRelay` to send the answer to where it was asked. Pure, so the worker, the channel and the tests agree.
import { FORWARD_PREFIX, PRESSED_PREFIX } from "./overseer";
import { UNCHECKED_PREFIX, UNPROVEN_PREFIX } from "./message-sender";
import { CHANNELS, CHANNEL_NAMES, type ChannelId } from "./channel-id";

/** The tool an asked agent answers with (native: follow_context_reply). The same tool as Your questions'. */
export const RELAY_REPLY_TOOL = "context_reply";

/** Where a relayed request was asked: a channel, with Slack's thread when one is known, or null for Paseo itself. */
export type RelayOrigin = { channel: ChannelId; thread?: string | null; /** Telegram: the chat of the person who asked, when known; null: several people were there, and which of them asked isn't known. Kept in the worker, never printed. */ chat?: string | null };

/**
 * What Follow-up tells the Assistant about something the developer asked for: an agent's answer
 * (shared/answer-report.ts), handed-over work (shared/handoff.ts) or open decisions (shared/decision-report.ts). It opens as every notice does
 * (shared/message-sender.ts), so it is never read as the developer's own message, and its first line names where they
 * asked, so what the Assistant asks an agent next goes back there too (`noticeOrigin`).
 */
export const NOTICE = { answer: "an answer for the developer", handoff: "about work you handed over", decision: "open decisions for the developer" } as const;
export function noticeHead(about: keyof typeof NOTICE, origin: RelayOrigin | null): string {
  const where = origin ? `on ${CHANNEL_NAMES[origin.channel]}${origin.thread ? ` in thread ${origin.thread}` : ""}` : "in this chat";
  return `Follow-up notice: ${NOTICE[about]}, asked ${where}:`;
}
const NOTICE_HEAD = new RegExp(`^Follow-up notice: (?:${Object.values(NOTICE).join("|")}), asked (?:in this chat|on ([A-Za-z]+)(?: in thread (\\d+\\.\\d+))?):`);
/** Where the developer asked for what a notice is about; null for this chat, or for any other text. */
export function noticeOrigin(text: string): RelayOrigin | null {
  const m = NOTICE_HEAD.exec(text.trimStart()), channel = m?.[1] ? NAME_TO_CHANNEL.get(m[1]) : undefined;
  return channel ? { channel, ...(m![2] ? { thread: m![2] } : {}) } : null;
}
/** A notice's own line that names one question and Slack's thread it belongs to: what an agent wrote never starts a line. */
export const threadLine = (question: string, thread: string | null) => `${question}${thread ? `, asked in thread ${thread}` : ""}:`;
/** Every Slack thread a notice names: its first line's, and each question's. None for any other text. */
export function noticeThreads(text: string): string[] {
  const origin = noticeOrigin(text);
  if (origin?.channel !== "slack") return [];
  return [...new Set([...(origin.thread ? [origin.thread] : []), ...[...text.matchAll(/^Q\d+, asked in thread (\d+\.\d+):$/gm)].map(m => m[1]!)])];
}
/** How the Assistant answers there: the channel's send tool, in the thread they asked in, or its own reply in Paseo. */
export const answerThere = (origin: RelayOrigin | null) => origin
  ? `on ${CHANNEL_NAMES[origin.channel]} with ${origin.channel}_send${origin.thread ? ` and thread "${origin.thread}"` : ""}`
  : "in this chat";

const NAME_TO_CHANNEL = new Map(CHANNELS.map(c => [CHANNEL_NAMES[c], c] as const));

/** The relay line's opening words. `parseRelay` finds a relay by them, wherever the line sits in the message. */
export const RELAY_LINE_PREFIX = "Request";

/** What the Assistant is told of a question to an agent whose answer Follow-up can't bring back. */
export const NO_WAY_BACK = "That agent can't answer with context_reply, so its answer stays in its chat: say so.";
/**
 * The message an agent gets for a relayed request: the developer's words under the forward prefix (so every reader that
 * knows a forward still does), a blank line, then one line with the request id, where it was asked and exactly how to
 * answer. The id sits in the line twice: once to read, once in the call to copy.
 */
export function relayPrompt(r: { id: string; ask: string; origin: RelayOrigin | null; /** The Assistant's own words, sent by the developer's press on its card. */ pressed?: boolean; /** Nobody can say that the developer asked it. */ unproven?: boolean; /** Nobody could look who wrote it. */ unchecked?: boolean }): string {
  const where = r.origin ? CHANNEL_NAMES[r.origin.channel] : null;
  return [
    `${r.pressed ? PRESSED_PREFIX : r.unproven ? UNPROVEN_PREFIX : r.unchecked ? UNCHECKED_PREFIX : FORWARD_PREFIX} ${r.ask.trim()}`,
    "",
    `${RELAY_LINE_PREFIX} ${r.id}${where ? `, asked on ${where}` : ""} · before you end your turn, answer with ${RELAY_REPLY_TOOL} {requestId: "${r.id}", text}: just the answer, in plain words (the Assistant reads it and tells the developer; a reply only in this chat doesn't reach them). ${where ? `A decision you need from the developer: open it with ask_question, and they answer it on ${where}.` : `A decision you need from the developer: open it with ask_question and say so in ${RELAY_REPLY_TOOL}.`}`,
  ].join("\n");
}

const LINE = new RegExp(`^${RELAY_LINE_PREFIX} (ctx-[\\w-]+)(?:, asked on ([A-Za-z]+))? · .*${RELAY_REPLY_TOOL} \\{requestId: "\\1", text\\}`, "m");

/**
 * The request a message relays, from its text alone: its id and origin, or null when it is no relay (a plain forward,
 * an answer to the agent's own ask, anything else). Round-trips `relayPrompt`.
 */
export function parseRelay(text: string): { requestId: string; origin: RelayOrigin | null } | null {
  const m = LINE.exec(text);
  if (!m) return null;
  const channel = m[2] ? NAME_TO_CHANNEL.get(m[2]) : undefined;
  if (m[2] && !channel) return null;
  return { requestId: m[1], origin: channel ? { channel } : null };
}

/**
 * The relay rule (invariant 1061, `a-relay-carries-its-id-and-how-to-answer`): a message the Assistant sends an agent for
 * a request names that request's id and the call that answers it. True when it does.
 */
export const relayCarriesId = (text: string, requestId: string) => parseRelay(text)?.requestId === requestId;
