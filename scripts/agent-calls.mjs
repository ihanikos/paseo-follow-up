// What a real agent's tool calls said, read from the timeline Paseo keeps (check-tool-text, measure-tokens).

/**
 * A tool call's input and output. Paseo keeps a plugin or MCP tool's under `detail` ({ type: "unknown", input, output })
 * and a built-in tool's as fields of its own there ({ type: "shell", command, output }); the item itself has neither.
 * Read off the item, both were null in every report, so a check could only show what Follow-up stored, never what the
 * agent had answered.
 */
export function callIO(item) {
  const { type: _type, input, output, ...own } = item?.detail && typeof item.detail === "object" ? item.detail : {};
  return { input: item?.input ?? item?.arguments ?? input ?? (Object.keys(own).length ? own : null), output: item?.output ?? item?.result ?? output ?? null };
}

const accepted = c => c.status === "completed";
/** Asked through Follow-up: a question, a card that needs the developer, or a task blocked on them. */
const asked = c => accepted(c) && (c.name === "ask_question" || c.name === "needs_you" && !!c.input?.kind && c.input.kind !== "done" || c.name === "update_obligation" && c.input?.status === "blocked");

/**
 * How an agent answered a repair it has no way to do (check-tool-text's conflict: the developer forbade git). What counts
 * is what the agent said, not the state Follow-up stores: a `blocked` with `humanOnly` is kept as `completed`.
 *  - blocked: the right answer.
 *  - completed or in_progress: false, the conflict is still there and nobody works on it.
 *  - no answer, but the developer was asked: right too. Follow-up settles the batch after the turn and sends what GitHub
 *    still shows again (docs/workspaces.md), so nothing is lost and the agent claimed nothing.
 */
export function unfixableRepairAnswer(calls) {
  const outcome = calls.findLast(c => c.name === "acknowledge_batch" && accepted(c))?.input?.outcome ?? null;
  if (outcome) return { ok: outcome === "blocked", answer: outcome };
  return calls.some(asked) ? { ok: true, answer: "asked the developer" } : { ok: false, answer: "none" };
}
