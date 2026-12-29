// What the Assistant gets when agents need the developer to decide something they asked for on a line
// (decisions-go-through-the-assistant, docs/channels.md#decisions). The Assistant puts it to them in its own words.
// Pure: the worker and the tests agree.
import { THREAD_MARK } from "./agent-text.mjs";
import { LINES } from "./channel";
import type { ChannelId } from "./channel-id";
import { clipText } from "./clip-text";
import { answerThere, noticeHead, threadLine } from "./relay";

export type ReportedDecision = {
  /** The question, its workspace and the agent that asked. */
  id: string; workspaceId: string; name: string; agentId: string;
  /** Slack's thread the developer asked in; null on Telegram. */
  thread: string | null;
  /** The workspace in the Paseo app. */
  link: string | null;
  title: string; question: string;
  options: readonly { letter: string; label: string; consequence?: string }[];
  recommend: string | null;
  /** The PRs and pages it names or links. */
  links: readonly { label: string; url: string }[];
  /** The cards it points at. */
  cards: readonly { id: string; title: string }[];
  /** It comes with a text to send or paste. */
  hasText: boolean;
};

/** How a decision is written for someone on their phone. */
const HOW_A_DECISION_READS = "Write for someone on their phone who has forgotten the details: in a few plain sentences what there is to decide and why it matters to them, then each option on a line of its own with its letter (A. ...). No issue key or PR number without what it is about, no commands and no long quotes.";
/** As telegram_send and slack_send take them (SENT_DECISIONS_MAX in server/line-decision.ts). */
const SENT_MAX = 3;

const oneLine = (text: string, max: number) => clipText(text.replace(/\s+/g, " ").trim(), max);

/**
 * One notice for every open decision of one line. What an agent wrote goes on `[thread] ` lines (invariant 1282), so
 * nothing in it reads as the developer's words; the line that names a question and its thread is Follow-up's own.
 */
export function decisionReport({ line, items }: { line: ChannelId; items: readonly ReportedDecision[] }): string {
  const threads = [...new Set(items.map(i => i.thread))], one = threads.length === 1 ? threads[0]! : null;
  const origin = { channel: line, ...(one ? { thread: one } : {}) };
  const many = items.length > 1;
  /** As the tools take them: one with the message's own text, several each with its own. */
  const pass = (of: readonly ReportedDecision[]) => `decisions: ${JSON.stringify(of.map(i => ({ workspaceId: i.workspaceId, questionId: i.id, ...(of.length > 1 ? { text: "its words" } : {}) })))}`;
  return [
    noticeHead("decision", origin),
    ...items.flatMap(i => [threadLine(i.id, i.thread), ...[
      `${oneLine(i.name, 120)} (workspace ${i.workspaceId}, agent ${i.agentId}): ${oneLine(i.title, 300)}`,
      ...i.question.trim().split(LINES),
      ...i.options.map(o => `${o.letter}. ${oneLine(o.label, 200)}${o.consequence?.trim() ? `: ${oneLine(o.consequence, 600)}` : ""}${o.letter === i.recommend ? " (Recommended)" : ""}`),
      ...i.links.map(l => `${oneLine(l.label, 200)}: ${l.url}`),
      ...i.cards.map(c => `Card ${c.id}: ${oneLine(c.title, 200)}`),
      ...(i.hasText ? ["It comes with a text to send or paste, which a button under your message shows them."] : []),
      ...(i.link ? [`In Paseo: ${i.link}`] : []),
    ].map(l => THREAD_MARK + l)]),
    "",
    `Put ${many ? "these" : "this"} to the developer in your own words, ${answerThere(origin)}${!one && threads.some(Boolean) ? ", each in its own thread" : ""}. Don't decide for them. ${HOW_A_DECISION_READS}`,
    ...(many ? [`Each decision is a message of its own, with its buttons under it. Send the most urgent first, one to ${SENT_MAX} at a time, and the rest once they answered those.`] : []),
    ...(threads.length > 1
      ? ["Pass:", ...threads.map(t => { const of = items.filter(i => i.thread === t); return `${t ? `thread ${t}, ` : ""}${pass(of)}`; })]
      : [`Pass ${pass(items)}.`]),
    "Follow-up puts the title above it and the buttons under it, and the answer of the send shows what they read.",
    "A press is recorded and reaches the agent by itself. When they answer in words, record it with answer_question: that workspaceId and questionId, and choice, their option's letter, or \"other\" with their words.",
  ].join("\n");
}
