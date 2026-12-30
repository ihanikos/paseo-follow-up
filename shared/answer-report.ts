// What the Assistant gets when an agent it asked for the developer answers, can't, or takes long
// (answers-come-back-to-the-assistant, docs/channels.md#answers-come-back). The Assistant does the talking: it reads the
// answer and tells the developer what matters, where they asked. Pure: the worker and the tests agree.
import { THREAD_MARK } from "./agent-text.mjs";
import { LINES } from "./channel";
import { clipText } from "./clip-text";
import { answerThere, noticeHead, type RelayOrigin } from "./relay";

export type AnswerEvent =
  /** `late`: it came after the request had settled, so it corrects what the Assistant was told before, if anything. */
  | { kind: "answered"; answer: string; late?: true }
  /** It answered in its own chat, and that couldn't be read. */
  | { kind: "unread" }
  | { kind: "failed"; why: string | null }
  /** `ended`: its turn was cut short and nothing runs there now, so no answer is coming by itself. */
  | { kind: "slow"; minutes: number; ended?: "stopped" | "failed" };

/** Leads a corrected answer, also where it goes to the developer without the Assistant (shared/straight.ts reads it as part of the answer). */
export const CORRECTION = "Correction: this is the answer to this question. It replaces the one before.";
const oneLine = (text: string, max: number) => clipText(text.replace(/\s+/g, " ").trim(), max);

/**
 * One notice, sent once per event. The agent's words go on `[thread] ` lines like any agent's text on a line (invariant
 * 1282), so nothing in them reads as the developer's request, approval or answer.
 */
export function answerReport(r: { ask: string; name: string; agentId: string | null; origin: RelayOrigin | null; event: AnswerEvent }): string {
  const agent = `${oneLine(r.name, 120)}${r.agentId ? ` (agent ${r.agentId})` : ""}`;
  const there = answerThere(r.origin);
  const asked = `${THREAD_MARK}They asked: ${oneLine(r.ask, 500)}`;
  const parts = (what: string, next: string) => [noticeHead("answer", r.origin), asked, what, "", next].join("\n");
  switch (r.event.kind) {
    case "answered": return parts(
      [`${agent} answered:`, ...(r.event.late ? [CORRECTION] : []), ...r.event.answer.trim().split(LINES)].map(l => THREAD_MARK + l).join("\n"),
      `${r.event.late ? "It takes the place of what you were told before. If that makes what you told them before wrong, say so. " : ""}Read it, then tell the developer what matters for what they asked, in your own words, ${there}. Don't paste it. If it's unclear or doesn't answer them, ask that agent again with send_to_agent (question: true) and tell them once you know.`);
    case "unread": return parts(
      `${THREAD_MARK}${agent} answered only in its own chat, and Follow-up couldn't read it there.`,
      `Look with agent_digest, or ask it again with send_to_agent (question: true). Then tell the developer what matters ${there}.`);
    case "failed": return parts(
      `${THREAD_MARK}${agent} couldn't be asked${r.event.why ? `: ${oneLine(r.event.why, 300)}` : "."}`,
      `Answer from what you can see or ask another agent. If nobody can tell, say so to the developer ${there}, in one line.`);
    case "slow": return r.event.ended ? parts(
      `${THREAD_MARK}${agent} hasn't answered, ${r.event.minutes} minutes after it got the question, and isn't working on it now: ${r.event.ended === "failed" ? "its turn failed" : "its turn was stopped"}.`,
      `Look with agent_digest at where it ended, then tell the developer ${there}, in one line, that no answer comes until it runs again. Ask it again with send_to_agent (question: true) only if they want that.`) : parts(
      `${THREAD_MARK}${agent} hasn't answered yet, ${r.event.minutes} minutes after it got the question.`,
      `Look with agent_digest at what it's doing, then tell the developer ${there}, in one line, where it stands. Don't ask it again: its answer comes to you when it's there.`);
  }
}
