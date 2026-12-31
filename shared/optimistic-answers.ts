/**
 * Answering is optimistic (invariant 138, `answering-is-optimistic`). The moment the developer answers a question
 * (Send, Done, a lettered tap), the client holds the answer as in flight (client/pending-answers.ts)
 * and every surface reads its workspaces through `withPendingAnswers`: the question already carries the answer the
 * server will record (`developerAnswer`, server/questions.ts, the same delivery state), so Needs you, every count,
 * the pill, Catch up and the chat card agree at once, from one rule, and nothing moves when the server's copy lands.
 * A failed send drops the overlay (the entry keeps its error), so the question is open again with what was typed.
 */
import { storedAnswer, type Question } from "./questions";
import { askEnded } from "./ask-ended";

/** What the developer did with the answer: Send (and Done). Copy and Put in chat are drafts, never held (invariant 292). */
export type AnswerHow = "send";
/**
 * An answer on its way: no error yet. `action` is absent on new entries; "copy" or "chat" only on ones kept before 2.7,
 * which are drafts and never draw as answered (invariant 292).
 */
export type InFlightAnswer = { choice: string; words?: string; at: number; error?: string; action?: string };

type Q = Pick<Question, "id" | "answer" | "closed">;

/** The answer the server records for this action (`developerAnswer`'s delivery states), drawn until it does. */
export function optimisticAnswer(p: InFlightAnswer): NonNullable<Question["answer"]> {
  const at = new Date(p.at).toISOString();
  return { choice: p.choice, ...(p.words?.trim() ? { words: p.words.trim() } : {}), at, by: "developer",
    delivery: { state: "sending", to: null, messageId: null, at, reason: null } };
}

/** Whether an entry is still on its way (a failed one has its error and shows the question open again). */
export const inFlight = (p: InFlightAnswer | undefined): p is InFlightAnswer => !!p && !p.error && (!p.action || p.action === "send");

/**
 * The workspace as the developer's answers make it: every open question with an answer in flight reads as answered.
 * Returns the same object when nothing applies, so caches keyed by identity (ListCache's client twin, memoised
 * selectors) keep working.
 */
export function withPendingAnswers<W extends { id: string; mainAgentId?: string | null; questions: readonly Q[] }>(w: W, pending: Readonly<Record<string, InFlightAnswer>>, key: (workspaceId: string, questionId: string) => string): W {
  if (!w.questions?.length) return w;
  let changed = false;
  const questions = w.questions.map(q => {
    const p = pending[key(w.id, q.id)];
    if (!inFlight(p) || q.closed || q.answer) return q;
    changed = true;
    return { ...q, answer: optimisticAnswer(p) };
  });
  return changed ? { ...w, questions } : w;
}

/**
 * Entries the server's copy of a workspace has settled: the question is answered or closed there (this answer landed,
 * or it was answered or withdrawn elsewhere meanwhile). Read from the server's copy, never the overlaid one.
 */
export function settledAnswers(w: { id: string; questions: readonly Q[]; settledQuestions?: readonly { id: string }[] }, pending: Readonly<Record<string, InFlightAnswer>>, key: (workspaceId: string, questionId: string) => string): string[] {
  const live = (w.questions ?? []).filter(q => { const p = pending[key(w.id, q.id)]; return !!p && (!!q.closed || !!q.answer || !!p.action && p.action !== "send" && !p.error); }).map(q => key(w.id, q.id));
  // a-list-carries-live-work: a delivered answer leaves the lite list for its link form, so a question there has ended
  // (this answer landed, or it was answered or withdrawn elsewhere). Read only `questions` and an answer whose reply was
  // lost stayed "Not sent" with its toast for good (a-failed-send-reconciles-with-the-server, 2026-12-18).
  const gone = (w.settledQuestions ?? []).map(q => key(w.id, q.id)).filter(k => k in pending && !live.includes(k));
  return [...live, ...gone];
}

/** What an answer the developer sent is to the server's copy of its question (answerLanded). */
export type Landed = "landed" | "moot" | "missing";
/**
 * Whether the server recorded the answer a failed send carried (a-failed-send-reconciles-with-the-server). A reply can
 * be lost after the worker recorded the answer (a flaky phone connection): "landed" is a success, never "not sent".
 * "moot": the question was answered otherwise or closed meanwhile, so nothing is left to send. "missing": the server
 * has no answer, and the failure stands. `q` is the server's copy (follow.get), null when it isn't there.
 */
export function answerLanded(q: { options?: readonly unknown[]; answer?: { choice: string; words?: string | null; by?: string } | null; closed?: unknown } | null | undefined, sent: { choice: string; words?: string }): Landed {
  if (!q) return "missing";
  const a = q.answer;
  sent = storedAnswer({ options: (q.options ?? []) as never }, sent.choice, sent.words);
  // The worker's normalChoice: "Something else" is recorded as `other`.
  const norm = (c: string) => { const t = c.trim().toLowerCase(); return t === "something else" ? "other" : t; };
  if (a) return norm(a.choice) === norm(sent.choice) && (a.words ?? "").trim() === (sent.words ?? "").trim() ? "landed" : "moot";
  return q.closed ? "moot" : "missing";
}

/**
 * An inbox row as the server makes it once every question its open brief points at is answered or closed
 * (`questionsChanged`, server/inbox.ts): the brief resolves. An answer that was sent
 * reaches the agent as the developer's message, which clears the row's flag (shared/inbox.ts, rule #11), so the row
 * stops asking too. Read against the overlaid workspace, so a row whose ask was a question leaves Needs you, the pill
 * and every count with the question, before the worker's next inbox push.
 */
/** A sent answer not yet failed: the optimistic "sending" and the queue states before a failure. */
const ON_ITS_WAY = new Set<string>(["sending", "queued", "retrying", "sent"]);
export function withSettledBrief<R extends { agentId?: string; brief?: { state: string; questionIds?: string[] } | null; needs?: { since: string } | null; snooze?: unknown }>(row: R, w: { mainAgentId?: string | null; questions: readonly (Q & { askedBy?: string | null })[]; settledQuestions?: readonly { id: string; askedBy?: string | null; answer: { sentAt?: string } | null; closed: unknown }[]; settled?: unknown } | undefined): R {
  if (!w?.questions) return row;
  // An answer on its way to this agent (Send) is the developer's message once delivered: the flag it answers clears.
  const toThisAgent = (q: Q & { askedBy?: string | null }) => (q.askedBy ?? w.mainAgentId) === row.agentId;
  const answering = row.needs && (w.questions.some(q => !!q.answer && ON_ITS_WAY.has(q.answer.delivery.state) && toThisAgent(q) && Date.parse(q.answer.delivery.at ?? q.answer.at) >= Date.parse(row.needs!.since))
    // a-list-carries-live-work: a delivered answer has left the list; its link form keeps when it went and to whom.
    || !!w.settledQuestions?.some(q => !!q.answer?.sentAt && (q.askedBy ?? w.mainAgentId) === row.agentId && Date.parse(q.answer.sentAt) >= Date.parse(row.needs!.since)));
  const cleared = answering ? { ...row, needs: null, snooze: null } : row;
  const b = row.brief;
  if (b?.state !== "open" || !b.questionIds?.length) return cleared;
  // a-list-carries-live-work: a question that left the list ended (its link form says how). One in neither list hasn't
  // arrived yet on a lite entry (the inbox row can land before the list patch) and stays open; only an entry without
  // link forms (an older worker's history cap) can have dropped a settled one (askEnded).
  if (!b.questionIds.every(id => askEnded(w, id))) return cleared;
  const asked = b.questionIds.map(id => w.questions.find(x => x.id === id) ?? w.settledQuestions?.find(x => x.id === id) ?? null);
  const sent = asked.some(q => !!q?.answer);
  return { ...cleared, brief: { ...b, state: "answered" }, ...(sent ? { needs: null, snooze: null } : {}) };
}
