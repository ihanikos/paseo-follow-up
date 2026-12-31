import { liveAlerts, type NeedItem } from "./attention";
import { alertId } from "./alerts";
import { secretRequestIdOf } from "./secret-requests";
import type { Workspace } from "./model";
import { pointedQuestions, runsNow, type Question } from "./questions";
import { repairBriefPrs, reviewersBriefPr, type Brief } from "./brief";
import { askEnded, type AskCopy } from "./ask-ended";
type AskQuestion = { id: string; answer?: unknown; closed?: unknown; running?: { asks?: boolean } };

/**
 * What one surface's Needs you block shows (the workspace panel, Home's detail pane): one "Needs you · N" frame whose
 * first items are the asks, then one row per other decision. An open question is canonical and renders exactly once:
 *
 *  - the agent's open brief that points at questions (`questionIds`, set by needs_you) becomes those questions' cards,
 *    first. Each card shows only its question: the brief's ask and context never ride on it, and its own card is
 *    never drawn beside it (one-needs-you-item-per-ask, shared/one-ask.ts);
 *  - a brief that points at no open question keeps its own card, unless every question it points at is settled (it
 *    is resolving);
 *  - every other open question gets the same card. The first question card is open, the rest are collapsed headers
 *    that expand in place;
 *  - the rows below drop every question, so nothing asks twice. Status invariant an-open-question-renders-once-per-surface.
 *  - Follow-up's own add-reviewers brief folds into its PR's reviewers row, which already names the suggested reviewer
 *    (needsYou), so one PR asks once and counts 1. Invariant one-reviewers-ask-per-pr.
 *  - Follow-up's own PR-event brief ("Merge conflict to fix on #N") folds into the Send repairs row that holds that
 *    PR's repair: Send is the move that fixes it, the brief only opens the PR. With nothing waiting to send (Auto-send
 *    has it), the brief keeps its row. Invariant one-ask-reads-the-same-everywhere.
 *
 * The answer path is the question's own (follow.answer-question), whichever surface it is answered from, so the
 * panel, Home, the pill, the chat card and the brief all clear together.
 */
export type AskCard =
  | { kind: "brief"; /** Its command runs: drawn, last and not counted (a-running-command-needs-nobody). */ runs?: boolean }
  /** A question card shows only that question's own fields: never the brief's ask or context (one-needs-you-item-per-ask). */
  | { kind: "question"; questionId: string; expanded: boolean; runs?: boolean };

export type NeedsBlock = { cards: AskCard[]; rows: NeedItem[]; count: number; /** The row a folded brief rides on (its Send or reviewers row): it carries the brief's context. */ foldedInto?: string };

/** `items`: needsYou(w) (or the snooze-aware activeNeeds). `brief`: the agent's open brief this surface would show, or null. */
export type BlockBrief = { questionIds: readonly string[]; kind?: string; prKey?: string; moves?: readonly { kind: string; prKey?: string | null }[]; source?: string; factsPr?: string | null; ask?: string; running?: { asks?: boolean };
  /** The agent whose ask it is: a secret ask folds only into that agent's own secret row. */ agentId?: string | null };
/**
 * `copy`: the questions this surface holds, as the workspace copy (lite or whole) or its question list; required, so a
 * caller can't drop briefs by omitting it. null: no question data (a check over items alone), nothing has ended.
 */
export function needsYouBlock(items: readonly NeedItem[], brief: BlockBrief | null, copy: AskCopy | readonly AskQuestion[] | null): NeedsBlock {
  const asks: AskCopy | null = Array.isArray(copy) ? { questions: copy as readonly AskQuestion[] } : copy as AskCopy | null;
  const open = items.filter((i): i is Extract<NeedItem, { kind: "question" }> => i.kind === "question").map(i => i.questionId);
  const runs = new Set(asks?.questions?.filter(q => !q.answer && !q.closed && runsNow(q)).map(q => q.id));
  for (const id of runs) if (!open.includes(id)) open.push(id);
  const linked = brief ? brief.questionIds.filter((id, i, all) => open.includes(id) && all.indexOf(id) === i) : [];
  // Every question the brief points at is answered or withdrawn: the brief is resolving (briefQuestionsEvent), so the
  // answered question never comes back as the brief's own card while the server catches up.
  // Read against a lite copy too: a question in settledQuestions has ended; one in neither list hasn't arrived yet (askEnded).
  const resolving = !!brief?.questionIds.length && brief.questionIds.every(id => askEnded(asks, id));
  const reviewersPr = brief?.kind ? reviewersBriefPr(brief as { kind: string }) : null;
  const repairPrs = brief ? repairBriefPrs(brief) : null;
  // A reviewers row folded into a group (alike-asks-are-one-row) takes the brief with it: the group asks that PR too.
  const asksReviewers = (i: NeedItem): boolean => (i.kind === "reviewers" && i.prKey === reviewersPr) || (i.kind === "group" && i.members.some(asksReviewers));
  const into = (reviewersPr ? items.find(asksReviewers) : undefined)
    ?? (repairPrs ? items.find(i => i.kind === "send" && (i.prKeys ?? []).some(repairPrs)) : undefined)
    ?? (brief?.kind === "action" ? items.find(i => namesSecret(brief, i)) : undefined);
  const folded = !!into;
  const cards: AskCard[] = brief && !linked.length && !resolving && !folded ? [{ kind: "brief", ...(runsNow(brief) ? { runs: true } : {}) }] : [];
  const order = [...linked, ...open.filter(id => !linked.includes(id))].sort((a, b) => Number(runs.has(a)) - Number(runs.has(b)));
  order.forEach((questionId, i) => cards.push({ kind: "question", questionId, expanded: i === 0, ...(runs.has(questionId) ? { runs: true } : {}) }));
  const rows = items.filter(i => i.kind !== "question");
  return { cards, rows, count: cards.filter(c => !c.runs).length + rows.length, ...(into && !linked.length && !resolving ? { foldedInto: into.key } : {}) };
}

/**
 * an-open-secret-shows-its-field-wherever-its-agent-asks: an action ask that names an open secret request
 * ("Paste STRIPE_SECRET_KEY …") is that secret's row, whose masked field and Write are the move; the row carries it.
 */
const namesSecret = (brief: BlockBrief, i: NeedItem) => i.kind === "alert" && i.key.startsWith("alert:follow-up/secret:")
  && !!brief.agentId && i.agentId === brief.agentId && saysSecret(brief.ask, i.title);
const saysSecret = (ask: string | undefined, title: string) => new RegExp(`(^|[^\\w])${title.split(" \u00b7 ")[0]}($|[^\\w])`).test(ask ?? "");
/** The same rule over a record's stored rows: whether this agent's ask names a secret it has open there. */
export const asksOpenSecret = (w: Pick<Workspace, "alerts">, agentId: string, ask: string | undefined, now: number): boolean =>
  liveAlerts(w, now).some(a => !!secretRequestIdOf(alertId(a)) && a.agentId === agentId && saysSecret(ask, a.title));

/**
 * The invariant's check: every open question appears once among the cards and never as a row, for any brief this
 * surface could show. Null when it holds.
 */
export function onceViolation(items: readonly NeedItem[], briefs: readonly (BlockBrief | null)[]): string | null {
  const open = items.filter(i => i.kind === "question").map(i => (i as Extract<NeedItem, { kind: "question" }>).questionId);
  for (const brief of briefs) {
    const block = needsYouBlock(items, brief, null);
    const shown = block.cards.flatMap(c => c.kind === "question" ? [c.questionId] : []);
    const label = brief ? `brief → [${brief.questionIds.join(", ")}]` : "no brief";
    for (const id of open) {
      const n = shown.filter(x => x === id).length + block.rows.filter(r => "questionId" in r && r.kind === "question" && r.questionId === id).length;
      if (n !== 1) return `${id} renders ${n} times (${label})`;
    }
    if (brief && block.cards.some(c => c.kind === "brief") && brief.questionIds.some(id => open.includes(id))) return `the brief's own card shows beside its open question (${label})`;
    if (block.cards.filter(c => c.kind === "question" && c.expanded).length > 1) return `more than one question card is open (${label})`;
  }
  return null;
}

/**
 * one-ask-one-title: a brief that points at one open question folds into its card (needsYouBlock), so it takes that
 * question's title as its ask. The Home row, the sidebar row, the pill, the chat card and the panel then name the one
 * thing the developer acts on the same way. The agent's context stays the card's body.
 * say-it-once: a brief over several open questions keeps the agent's own ask ("Two calls on the invoice export"). The
 * first question's title would name the card and then repeat as its item 1. No open question: unchanged.
 */
export function foldedAsk(ask: string, questionIds: readonly string[], questions: readonly Pick<Question, "id" | "title" | "answer" | "closed">[]): string {
  const open = questionIds.map(id => questions.find(q => q.id === id && !q.answer && !q.closed)).filter(q => !!q);
  return open.length === 1 ? open[0].title : ask;
}

/**
 * Invariant 302's repair for a brief stored before the fold (a-pointer-ask-is-its-question): an agent's open brief
 * whose ask only points at open questions ("Waiting on your answer to Q30") becomes the brief `questions: [...]` would
 * have made: kind decision, linked to them, one decision per question, named by the question (foldedAsk). Null when it
 * isn't a pointer, isn't open, already links questions or asks its own decisions. Run once on install
 * (POINTER_FOLD_MIGRATION) by Inbox.foldPointers; the server folds new calls itself (needsYouQuestions).
 */
export function foldPointerBrief(b: Brief, questions: readonly Question[]): Brief | null {
  if (b.state !== "open" || b.source !== "agent" || b.questionIds.length || b.decisions.length) return null;
  const pointed = pointedQuestions({ kind: b.kind, ask: b.ask }, questions);
  if (!pointed.length) return null;
  const decisions = pointed.map(q => ({ id: q.id, question: q.question, options: q.options.map(o => ({ letter: o.letter, label: o.label, consequence: o.consequence ?? null })), recommend: q.recommend ?? null, chosen: null, words: null }));
  const questionIds = pointed.map(q => q.id);
  return { ...b, kind: "decision", questionIds, decisions, ask: foldedAsk(b.ask, questionIds, questions) };
}
export const POINTER_FOLD_MIGRATION = "fold-pointer-briefs-1";
