import { finishedTask } from "../shared/finished";
import { asksOpenSecret, foldedAsk } from "../shared/needs-block";
import { askedPointLine, taskCardLine } from "../shared/agent-text.mjs";
import type { NeedsYouRecord } from "../shared/brief";
import { prKeyUrl } from "../shared/forge";

type NeedsYouLink = { label?: string; url?: string; path?: string; pr?: string; card?: string };
import { DEVELOPER, actorBy, type Actor } from "../shared/actor";
import { randomUUID } from "node:crypto";
import { onePlanOneCard, keepOwnWords, onlyWhatItShowed, otherPlans, ownWords, pressPlans, recordedPlans, type Arrived, type FrozenPlan, type HeldPlan, type Shown } from "./held-plans";
import { actsOf, isStepCard, ONLY_THEIR_PRESS, type CardAct, type FrozenAct } from "./card-acts";
import { isWaitedFor, refusedLine } from "./step-cards-together";
import { ASSISTANT_KEY, blockedOnDeveloper, type Workspace } from "../shared/model";
import { followUpObligations } from "../shared/follow-up";
import { resolveTask } from "../shared/task-dup";
import { clipText } from "../shared/clip-text";
import { linksFor, pointsAtLinks, pointsOutside } from "../shared/points-at";
import { ASK_LINKS_MAX, askLinksFor, linksStillAsked, type AskLink } from "../shared/ask-links";
import { checkedText, EXPLAINS_NOTE, explains } from "../shared/ask-text";
import { reopenForQuestion } from "./obligations";
import { deferralUntil } from "../shared/question-later";
import { envelopeParts } from "../shared/queue";
import { parseAnswerMessage, parseAnswersMessage, ARCHIVED_REASON, closeAsk, deferredNow, DISMISS_REASON, isArchivedAsk, reopenAsk, sameDecision, OTHER, QUESTION_ASK_TITLE_MAX, QUESTION_TITLE_MAX, questionTitle, TASK_DONE, currentQuestion, findTaskCover, pointedQuestions, taskCardsFor, turnQuestions, taskNeed, OTHER_LABEL, QUESTION_MODE_RULES, choiceError, findDismissedMatch, findNearMatch, findOpenMatch, isDismissed, isOpen, isOther, nextQuestionId, validChoice, storedAnswer, ANSWER_MAX, CHOICE_MAX, type Question, type QuestionMode } from "../shared/questions";

/** "other" and its label both mean Something else, so an agent recording "Something else" lands on the same answer. */
const normalChoice = (choice: string) => [OTHER, OTHER_LABEL.toLowerCase()].includes(choice.trim().toLowerCase()) ? OTHER : choice.trim();

/** How the answer is saved (`storedAnswer`), or why it can't be. */
function saved(q: Question, choice: string, words: string | undefined): { choice: string; words?: string } {
  if (q.options.length && choice.length > CHOICE_MAX) throw new Error(choiceError(q, choice));
  const a = storedAnswer(q, choice, words);
  if ((a.words?.length ?? 0) > ANSWER_MAX) throw new Error("The answer is longer than 2,000 characters, so nothing was sent. Make it shorter.");
  return a;
}

export type AskInput = {
  title: string; question: string; options?: { letter: string; label: string; consequence?: string }[]; recommend?: string;
  big?: string; background?: string; links?: { url?: string; path?: string; card?: string; label?: string }[]; pr?: string; task?: string;
  /** What the developer sends or pastes, whole (an-ask-carries-its-text). */ text?: string;
  /** a-press-runs-its-plan: the starts its options run, each with its option's letter (the Assistant's cards only). */ plans?: HeldPlan[];
  /** a-press-runs-any-plan: what else its options do, the same way. */ acts?: CardAct[];
};

function resolvePr(w: Workspace, ref: string): string {
  const trimmed = ref.trim().replace(/^#/, "");
  const exact = w.prs.find(p => p.key.toLowerCase() === trimmed.toLowerCase());
  if (exact) return exact.key;
  const byNumber = w.prs.filter(p => String(p.number) === trimmed);
  if (byNumber.length === 1) return byNumber[0].key;
  throw new Error(`No registered PR matches ${ref}. Use owner/repo#number or a number registered in this workspace.`);
}

export type AskOutcome = {
  question: Question; instruction: string;
  /** asked: a new question. duplicate: the same question was already open, so it wasn't asked again. superseded: a
   * changed version of an open question; the old one closed as "Superseded by Qn". dismissed: the developer dismissed
   * this question, so it wasn't asked again. */
  outcome: "asked" | "duplicate" | "superseded" | "dismissed";
  /** The question that was already open (duplicate) or that this one replaced (superseded). */
  of: string | null;
  /** The open question this new one repeats but for a word or two swapped. */
  near?: Question;
  /** duplicate: what this ask said otherwise and the open card doesn't show. */
  left?: string[];
};

/**
 * Validates and records a question. Returns it with the rule the agent must follow until it is answered.
 *
 * One identity per open question: asking something already open in this workspace returns the open question instead
 * of a second card, and a changed version (other options) supersedes it, so two versions are never open at once.
 * `supersedes` (the tools' `replaces`) names the questions to replace explicitly. See findOpenMatch for which questions can match.
 */
/**
 * What's wrong with an ask's input before it touches a workspace, or null: letters A, B, C… in order and unique, one
 * recommended option, each link one target. askQuestion refuses with it, and tests/screenshot-seeds-valid.test.ts runs
 * every scene's literal ask through it, so a rule change fails a test, not a render (invariant 1023).
 */
export function askInputProblem(input: Pick<AskInput, "options" | "recommend" | "links">): string | null {
  const options = input.options ?? [];
  const letters = options.map(o => o.letter);
  if (new Set(letters).size !== letters.length) return "Option letters must be unique.";
  if (letters.some((letter, i) => letter !== String.fromCharCode(65 + i))) return "Letter options A, B, C… in order.";
  const recommend = input.recommend?.trim() || null;
  if (options.length && !recommend) return "Recommend one option with recommend=<letter>.";
  if (options.length && recommend && !letters.includes(recommend)) return `recommend must be one of ${letters.join(", ")}.`;
  for (const link of input.links ?? []) if ([link.url, link.path, link.card].filter(Boolean).length !== 1) return "Each link needs a url or a path or a card (a show_card id), just one.";
  return null;
}

/**
 * asks-say-what-they-replace: the questions an ask names in `replaces`. Checked before anything is recorded, so a refused
 * ask leaves every card as it was: an answered one is the developer's answer to read first, never closed over. A dismissed
 * one may be asked again on purpose, when something really changed: it stays dismissed.
 */
export function replacedBy(w: Pick<Workspace, "questions">, ids: readonly string[] | undefined): Question[] {
  return [...new Set(ids ?? [])].map(id => {
    const q = w.questions.find(q => q.id === id);
    if (!q) throw new Error(`No question ${id} in this workspace, so nothing was asked. Leave it out of replaces.`);
    if (isStepCard(q)) throw new Error(ONLY_THEIR_PRESS(id));
    if (!isOpen(q) && !isDismissed(q)) throw new Error(`${id} is already ${q.answer ? "answered" : "closed"}, so nothing was asked. ${q.answer ? "Read its answer first, then ask" : "Ask"} without it in replaces.`);
    return q;
  });
}
/**
 * asks-say-what-they-replace: what an ask's reply says is open beside the cards it just made (`mine`), as the developer
 * sees it: every one, a put-off one left out until it is due. Null when nothing else is.
 */
export function stillOpenNote(w: Pick<Workspace, "questions">, mine: readonly string[], now: number): string | null {
  const open = w.questions.filter(q => isOpen(q) && !deferredNow(q, now) && !mine.includes(q.id));
  return open.length ? `Also still open: ${open.map(q => `${q.id} "${clipText(q.title, 80)}"`).join(", ")}. If one is answered, call record_answer; if one no longer matters, withdraw_question.` : null;
}

export function askQuestion(w: Workspace, agentId: string, input: AskInput, mode: QuestionMode, now: number, opts: { via?: "ask" | "needs_you"; /** The open questions this one replaces, the first the one whose links and text it keeps. */ supersedes?: string | readonly string[]; /** The Assistant: its cards live in its chat, so none can be linked. */ canShow?: boolean; /** Questions other decisions of this call already are. */ taken?: readonly string[]; /** needs_you: the questions it replaces (`named`), and the ones its earlier call this turn made. One of them that reads the same makes way when this ask says something else. */ renews?: { named: readonly string[]; made: readonly string[] } } = {}): AskOutcome {
  // Decisions belong to the main agent, like goal, tasks and completion. Contributors keep PR tools only.
  if (w.mainAgentId !== agentId) throw new Error("Only this workspace's main agent can ask the developer questions. Ask the main agent to raise it.");
  const problem = askInputProblem(input);
  if (problem) throw new Error(problem);
  const options = (input.options ?? []).map(o => ({ ...o }));
  const recommend = input.recommend?.trim() || null;
  let taskId = input.task ? resolveTask(w, input.task).id : null;
  const shape = { title: input.title.trim(), question: input.question.trim(), options };
  const given = checkedText(input.text);
  // Another ask never stands for a step's card, takes its place or is taken for it.
  const others = w.questions.filter(q => !isStepCard(q));
  let replace: Question | null = null;
  /** The open question this one repeats with another text: the new card takes everything else the ask left out from it. */
  let corrected: Question | null = null;
  /** The question whose place this one takes with other facts, or which it asks again after a dismissal: what the call has no field for comes along. */
  let renewed: Question | null = null;
  const replaced = replacedBy(w, typeof opts.supersedes === "string" ? [opts.supersedes] : opts.supersedes);
  if (replaced.length) replace = replaced[0]!;
  else {
    // dismissing-a-question-sends-the-agent-nothing: what the developer dismissed doesn't come back as a new card.
    const dismissed = findDismissedMatch(others, shape, agentId, opts.taken), match = findOpenMatch(others, shape, agentId, opts.taken);
    if (dismissed && !match) {
      if (!opts.renews?.named.includes(dismissed.id)) return { question: dismissed, outcome: "dismissed", of: dismissed.id, instruction: dismissedInstruction(dismissed) };
      replace = renewed = dismissed;
    }
    const left = match?.verdict === "same" ? saysOtherwise(match.question, input) : [];
    // a-card-shows-what-was-asked-last: it takes the card's place whole, as one ask_question replaces does.
    if (left.length && [...opts.renews?.named ?? [], ...opts.renews?.made ?? []].includes(match!.question.id)) replace = renewed = match!.question;
    // an-ask-carries-its-text: another text is a changed question, so every surface (Telegram and Slack too) gets it.
    else if (match?.verdict === "same" && textChanged(match.question, given)) replace = corrected = match.question;
    // a-press-runs-its-plan: a card's plans are never edited, so other plans make another card and this one closes.
    else if (match?.verdict === "same" && (input.plans?.length || input.acts?.length) && otherPlans(match.question, input.plans ?? [], input.acts)) replace = match.question;
    else if (match?.verdict === "same") {
      const open = match.question;
      const rule = QUESTION_MODE_RULES[open.mode].rule({ recommend: open.recommend, big: open.big });
      return { question: open, outcome: "duplicate", of: open.id, ...(left.length ? { left } : {}),
        instruction: `Already open as ${open.id} (${open.title}), not asked again. ${left.length ? `${leftLine(open.id, left)} ` : ""}Its answer arrives in this chat as "Follow-up answer ${open.id} …". To point at it at the end of a turn, call needs_you with questions=["${open.id}"] instead of restating it. To change its options, ask again with replaces=["${open.id}"]. If yours is a different decision, ask again and name in the title what it is about. Until then: ${rule}` };
    }
    if (match?.verdict === "changed") replace = match.question;
  }
  const near = findNearMatch(others, shape, agentId, [...(opts.taken ?? []), ...(replace ? [replace.id] : [])]);
  // an-ask-carries-what-it-points-at: words that point at something outside the question need it linked. Read before
  // anything is recorded, so a refused ask leaves the workspace (and the question it would replace) as it was.
  // A replaced question's text stays on the new one unless this ask gives its own ("" clears it): it never goes missing unsaid.
  const text = given ?? replace?.text;
  taskId ??= (corrected ?? renewed)?.taskId ?? null;
  const words = [input.title, input.question, input.background, input.big, ...options.flatMap(o => [o.label, o.consequence])];
  const toLinks = pointsAtLinks(pointsOutside(input));
  const find = (given: readonly AskLink[] | undefined) => askLinksFor(w, { words, task: taskId ? w.obligations.find(o => o.id === taskId) : null, given, allPages: toLinks });
  // What the replaced question linked and these words name or point at comes along; the rest of it was about the old words.
  const was = input.links ? [] : linksStillAsked(w, words.filter(Boolean).join("\n"), replace?.links ?? [], toLinks);
  const read = () => linksFor(input, input.links, { cards: w.shownCards ?? [], agentId, kept: replace?.links, canShow: opts.canShow, found: find(input.links ?? was), text });
  // A correction that clears the text is read again: the text may have been all its words pointed at.
  if (corrected && !text) read();
  const said = corrected ? withLinks(corrected.links, input.links) : read();
  const own = [...said, ...was.filter(l => !said.some(x => "url" in x && x.url === l.url))];
  const links = [...own, ...find(own).links].slice(0, 10);
  // Never what a start says of its plan (a-press-runs-its-plan): that is the worker's, of that one plan.
  const starting = (plans: readonly unknown[] | undefined, letter: string) => !!plans?.some(p => (p as HeldPlan).letter === letter);
  const before = corrected ?? renewed;
  if (before) for (const o of options) if (!o.consequence && !starting([...input.plans ?? [], ...input.acts ?? []], o.letter)) { const was = before.options.find(x => x.label === o.label); if (was?.consequence && !starting([...before.plans ?? [], ...before.acts ?? []], was.letter)) o.consequence = was.consequence; }
  // What the worker wrote there was about the replaced card's plans (a-press-runs-its-plan).
  const background = input.background?.trim() || (before && !input.plans?.length && ownWords(before)) || null;
  const question: Question = {
    id: nextQuestionId(w.questions), title: questionTitle(input.title), question: input.question.trim(), options, recommend,
    big: input.big?.trim() || (corrected ?? renewed)?.big || null, background, links,
    prKey: input.pr ? resolvePr(w, input.pr) : (corrected ?? renewed)?.prKey ?? null, taskId, taskRevision: null,
    askedBy: agentId, askedAt: new Date(now).toISOString(), mode, answer: null, closed: null, via: corrected?.via ?? opts.via ?? "ask", ...(text ? { text } : {}), ...(input.plans?.length ? { plans: input.plans } : {}), ...(input.acts?.length ? { acts: input.acts } : {}),
    // The developer put it off: a corrected text or fact doesn't bring it back early.
    ...((corrected ?? renewed)?.later ? { later: (corrected ?? renewed)!.later } : {}),
  };
  if (replace && !isDismissed(replace)) keepOwnWords(question, replace);
  w.questions.push(question);
  // 985.4: a question about a task Follow-up closed reopens it; the open question then moves it.
  reopenForQuestion(w, taskId, now);
  if (replace) closeAsk(replace, { at: now, reason: `Superseded by ${question.id}.`, by: agentId });
  for (const q of replaced) closeAsk(q, { at: now, reason: `Superseded by ${question.id}.`, by: agentId });
  const rule = QUESTION_MODE_RULES[mode].rule({ recommend, big: question.big });
  const instruction = [
    `Asked ${question.id}${replace ? ` (it replaces ${replaced.length > 1 ? `${replaced.map(q => q.id).join(", ")}, now closed` : `${replace.id}, now closed`} as superseded)` : ""}.${corrected ? text ? " Its card shows the new text." : " Its text to send is gone." : given === undefined && text ? " Its text to send stays as it was; pass text to change it." : ""} Question mode: ${QUESTION_MODE_RULES[mode].label}. ${rule}`,
    `The developer answers in Follow-up and the answer arrives in this chat as "Follow-up answer ${question.id} …"; it is already recorded. When one card asks several decisions, they are answered together in one message: a summary line, then one line per decision ("Q<n> (<question>): <letter> — <label>"), and any decision the developer skipped says "skipped" and stays open. If they answer in chat instead, call record_answer. Call withdraw_question if it stops mattering. ${askedPointLine(question.id)}`,
    ...(near ? [nearLine(question.id, near)] : []),
  ].join("\n");
  return { question, instruction, outcome: replace ? "superseded" : "asked", of: replace?.id ?? null, ...(near ? { near } : {}) };
}

/** What an agent hears when its new question repeats an open one but for a word or two: only it knows if they are one. */
const nearLine = (id: string, near: { id: string; title: string }) =>
  `${id} reads almost like ${near.id} ("${clipText(near.title, 80)}"), still open. If they are the same decision, withdraw one with withdraw_question.`;

/** Whether an ask gives an open question another text. None given: it has no say. */
/**
 * a-card-shows-what-was-asked-last: what `input` says otherwise than the open question it repeats, by the name a reply
 * gives it. What a repeat leaves out is no change. A start's option and the words for it are the worker's (a-press-runs-its-plan).
 */
function saysOtherwise(open: Question, input: Pick<AskInput, "question" | "options" | "recommend" | "background" | "big" | "plans" | "acts">): string[] {
  const flat = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim(), other = (given: string | null | undefined, has: string | null | undefined) => !!flat(given) && flat(given) !== flat(has);
  const mine = input.options ?? [], starts = [...input.plans ?? [], ...input.acts ?? []] as { letter?: string }[], out: string[] = [];
  let labels = !!mine.length && mine.length !== open.options.length, means = false;
  for (const [i, o] of mine.entries()) {
    if (starts.some(p => p.letter === o.letter)) continue;
    const was = open.options.find(x => flat(x.label) === flat(o.label));
    if (!was) labels = true;
    if (other(o.consequence, (was ?? open.options[i])?.consequence)) means = true;
  }
  const picked = (options: readonly { letter: string; label: string }[], letter: string | null | undefined) => options.find(o => o.letter === letter)?.label;
  if (other(input.question, open.question)) out.push("text");
  if (labels) out.push("options");
  if (means) out.push("option consequences");
  if (!labels && !starts.length && other(picked(mine, input.recommend), picked(open.options, open.recommend))) out.push("recommendation");
  if (other(input.plans?.length ? ownWords({ plans: input.plans, background: input.background ?? null }) : input.background, open.plans?.length ? ownWords(open) : open.background) || other(input.big, open.big)) out.push("background");
  return out;
}
/** What the agent hears then: its new facts aren't on the card, and the one call that puts them there. */
const leftLine = (id: string, left: readonly string[]) => `Its card still shows its earlier ${left.length > 1 ? `${left.slice(0, -1).join(", ")} and ${left.at(-1)}` : left[0]}, not yours. If something changed since, ask again with replaces=["${id}"], so the developer doesn't decide on what was true before.`;

const textChanged = (q: Pick<Question, "text">, given: string | undefined) => given !== undefined && given !== (q.text ?? "");

/** An open question's links with the ones it lacks from a repeat of it, up to a question's ten. */
function withLinks(have: Question["links"] | undefined, more: AskInput["links"]): Question["links"] {
  const out = [...(have ?? [])];
  for (const l of more ?? []) if (out.length < 10 && !out.some(h => (h.url ?? h.path ?? h.card) === (l.url ?? l.path ?? l.card))) out.push(l);
  return out;
}

function owned(w: Workspace, agentId: string, id: string): Question {
  const q = w.questions.find(q => q.id === id);
  if (!q) throw new Error(`No question ${id} in this workspace.`);
  if (isStepCard(q)) throw new Error(ONLY_THEIR_PRESS(id));
  if (w.mainAgentId !== agentId) throw new Error(`Only the main agent can change ${id}.`);
  return q;
}

/** The developer answered in chat; the agent records what they said. */
export function recordAnswer(w: Workspace, agentId: string, id: string, choice: string, words: string | undefined, now: number): Question {
  const q = owned(w, agentId, id);
  if (!isOpen(q)) throw new Error(`${id} is already ${q.answer ? "answered" : "withdrawn"}.`);
  choice = normalChoice(choice);
  if (isOther(choice) && !validChoice(q, choice, words)) throw new Error(`${choiceError(q, choice)} Pass what the developer said as words.`);
  const at = new Date(now).toISOString();
  q.answer = { ...saved(q, choice, words), at, by: "agent", delivery: { state: "recorded", to: agentId, messageId: null, at, reason: null } };
  // a-press-runs-its-plan: an agent saying what the developer picked is no press. What wasn't picked can't start at all.
  recordedPlans(q);
  return q;
}

export function withdrawQuestion(w: Workspace, agentId: string, id: string, reason: string, now: number): Question {
  const q = owned(w, agentId, id);
  if (!isOpen(q)) throw new Error(`${id} is already ${q.answer ? "answered" : "withdrawn"}.`);
  closeAsk(q, { at: now, reason: reason.trim(), by: agentId });
  return q;
}

/** What an agent hears when it asks, or points at, a question the developer dismissed. */
export const dismissedInstruction = (q: Pick<Question, "id" | "title">) =>
  `The developer dismissed ${q.id} (${q.title}): it no longer matters, so it isn't asked again and nothing was sent to you. Carry on without it and don't raise it again, at a turn's end either. If something really changed, or yours is a different decision, ask with ask_question and replaces=["${q.id}"], and name in the title what it is about; ${q.id} stays dismissed.`;

/**
 * The developer dismisses a question that no longer matters (dismissing-a-question-sends-the-agent-nothing). It closes
 * as dismissed and leaves Needs you; nothing is queued or sent, so the agent spends no turn and no tokens on it. It
 * learns only when it looks: workspace_status, or asking or pointing at it again. An agent may dismiss another agent's
 * question for the developer (dismiss_question), never one it asked or owns: that is withdraw_question.
 */
export function dismissQuestion(w: Workspace, id: string, actor: Actor, now: number): Question {
  const q = w.questions.find(q => q.id === id);
  if (!q) throw new Error(`No question ${id} in this workspace.`);
  if (!isOpen(q)) throw new Error(`${id} is already ${q.answer ? "answered" : isDismissed(q) ? "dismissed" : "closed"}.`);
  if (actor.kind === "agent" && isStepCard(q)) throw new Error(ONLY_THEIR_PRESS(id));
  if (actor.kind === "agent" && (actor.agentId === q.askedBy || actor.agentId === w.mainAgentId))
    throw new Error(`${id} is your own question: use withdraw_question with a reason. dismiss_question dismisses another agent's question for the developer.`);
  closeAsk(q, { at: now, reason: DISMISS_REASON, by: actorBy(actor), dismissed: true, told: isWaitedFor(w, id) });
  return q;
}

/** Undo: a question the developer dismissed, or Follow-up closed on a fact, opens again as it was. Nothing else can be undone this way. */
export function undoDismiss(w: Workspace, id: string): Question {
  const q = w.questions.find(q => q.id === id);
  if (!q) throw new Error(`No question ${id} in this workspace.`);
  if (!isDismissed(q) && !(q.closed?.auto && !q.answer)) throw new Error(`${id} isn't dismissed, so there is nothing to undo.`);
  // answers-wait-on-one-card: a minute after Dismiss its texts go (server/pr-answers.ts).
  if (actsOf(q).some(a => a.tool === "pr_answers" && a.args.over)) throw new Error(`${id} can't come back: the answers on it are deleted. Ask the agent to answer the comments if you want them after all.`);
  reopenAsk(q);
  return q;
}

/** An answer to a question of an archived workspace (shared/errors.ts reads it as moot: there is nothing to retry). */
export const archivedAnswerError = (id: string) => `${id} was closed because its workspace was archived, so nothing was sent. Unarchive the workspace in Paseo to answer it.`;

/** Delivery states a Resend (Retry, Try now) applies to. */
export const RESENDABLE: readonly string[] = ["queued", "retrying", "failed", "unconfirmed"];
/**
 * How the developer's answer leaves the card: sent by Follow-up, or sent again. Copy and Put in chat record nothing
 * (invariant 292): the message the developer then sends carries the pick (`chatPick`).
 */
export type AnswerAction = "send" | "resend";

/** The developer's answer from the UI. Sending happens outside the state lock; this only records it. */
export function developerAnswer(w: Workspace, id: string, choice: string, words: string | undefined, action: AnswerAction, now: number, actor: Actor = DEVELOPER, opts: { later?: boolean; timeZone?: string | null;
  /** The ask the developer answered, as their surface showed it. A task card can be reworded in place (one-request-one-item), so an answer given to its old words is refused, never recorded on the new ask. */
  asked?: string;
  /** The text to send on the card they answered ("": none). It is replaced in place too, so Done never counts for a text they didn't see (an-ask-carries-its-text). */
  askedText?: string;
  /** What the surface showed of the picked option's starts: one that starts anything else now is refused (a-press-runs-its-plan). */
  shown?: Shown;
  /** Pictures sent with it: they add to the pick as a note does (a-press-runs-its-plan). */
  images?: number } = {}): Question {
  const q = w.questions.find(q => q.id === id);
  if (!q) throw new Error(`No question ${id} in this workspace.`);
  if (isDismissed(q)) throw new Error(`${id} was dismissed, so nothing was sent.`);
  if (actor.kind === "agent" && isStepCard(q)) throw new Error(ONLY_THEIR_PRESS(id));
  if (isArchivedAsk(q)) throw new Error(archivedAnswerError(id));
  if (q.closed) throw new Error(`${id} was withdrawn: ${q.closed.reason}`);
  const at = new Date(now).toISOString();
  if (action === "resend") {
    if (!q.answer?.delivery.messageId || !RESENDABLE.includes(q.answer.delivery.state)) throw new Error(`${id} has nothing waiting to be resent.`);
    // The queue item keeps its own state; Retry on a failed one resends, Try now on a waiting one moves its time.
    return q;
  }
  // Copy and Put in chat are drafts on the client; nothing is recorded until a message goes (invariant 292).
  if (action !== "send") throw new Error(`Only a sent answer is recorded; ${String(action)} isn't one.`);
  if (q.answer) throw new Error(`${id} is already answered.`);
  if (opts.asked !== undefined && opts.asked.trim() !== q.question.trim()) throw new Error(`${id} changed since you saw it, so nothing was sent. It now asks: ${q.question}`);
  if (opts.askedText !== undefined && opts.askedText !== (q.text ?? "")) throw new Error(`${id}'s text to send changed since you saw it, so nothing was sent. ${q.text ? "Its card shows the new one." : "Its card has none now."}`);
  // parked-names-its-wake: an answer that only says "later" is no answer. The question keeps its place, leaves Needs
  // you until the time it names (tomorrow 09:00 by default) and comes back by itself; nothing goes to the agent.
  // A picked option is an answer, whatever words ride with it; only free words (or a typed choice) can defer.
  const picked = q.options.some(o => o.letter === normalChoice(choice));
  const until = opts.later && !picked ? deferralUntil(words?.trim() || choice, now, opts.timeZone) : null;
  if (until) {
    q.later = { until, at, by: actor.kind === "agent" ? `agent:${actor.agentId}` : "developer" };
    return q;
  }
  choice = normalChoice(choice);
  if (!validChoice(q, choice, words)) throw new Error(choiceError(q, choice));
  const bare = !words?.trim() && !opts.images;
  if (actor.kind === "developer" && action === "send") onlyWhatItShowed(q, choice, opts.shown, bare);
  // An agent answering for the developer (answer_question) is recorded as that agent, never as the developer.
  q.answer = { ...saved(q, choice, words), at, ...(actor.kind === "agent" ? { by: "agent" as const, agentId: actor.agentId, agentTitle: actor.title } : { by: "developer" as const }),
    delivery: { state: "sending", to: null, messageId: randomUUID(), at, reason: null } };
  // a-press-runs-its-plan: in the same write as the answer, so a press is never recorded without its start.
  // a-press-is-remembered: from here on, what is started on this answer is kept; one without it can't be remembered.
  if (w.id === ASSISTANT_KEY && actor.kind === "developer") q.used = [];
  if (q.plans || q.acts) pressPlans(w, q, actor, bare, !!opts.shown?.whole);
  const refused = refusedLine(w, q);
  if (refused) q.together = { cards: [], ...q.together, said: refused };
  return q;
}

/** Who should hear the answer: the asking agent first, then the main agent. */
export const answerRecipients = (w: Workspace, q: Question): string[] => [...new Set([q.askedBy, w.mainAgentId].filter((id): id is string => !!id))];

/**
 * A task blocked on the developer (blocked with an `ask`) gets a question without options that links back to it and
 * asks exactly that, unless a question already asks it (one-decision-one-card): one it names ("Q1: may I …?", or
 * update_obligation question="Q1"), one asked with `task` set to it, or an open one that reads the same
 * (`findTaskCover`). The task then records that question (`coveredBy`) and shows as waiting on it, and an open card it
 * made before closes as "Already asked as Q1." An answered question keeps covering it while the ask is unchanged: the
 * agent has the answer and moves the task. A task blocked on anything else (a PR, another agent) asks nothing: it shows
 * as Blocked in Tasks. When the task leaves blocked or stops asking, its open question closes; when it asks something
 * else while its card is still open, that card is reworded in place (one-request-one-item); a new ask after an answer
 * gets a new question. Invariant a-question-always-asks-the-developer-something.
 */
export function syncTaskQuestions(w: Workspace, now: number): boolean {
  let changed = false;
  const at = new Date(now).toISOString();
  for (const o of followUpObligations(w)) {
    const ask = blockedOnDeveloper(o) ? o.ask!.trim() : null;
    const cover = ask ? taskCover(w, o) : null;
    if ((cover?.id ?? undefined) !== o.coveredBy) {
      if (cover) o.coveredBy = cover.id; else delete o.coveredBy;
      changed = true;
    }
    const linked = w.questions.filter(q => q.taskId === o.id && q.taskRevision !== null);
    let open = linked.find(isOpen);
    // one-ask-one-item: an action ("… and tell me when it's done") is a Done card, never "write the decision".
    const need = ask ? taskNeed(ask, o.need) : null;
    // one-request-one-item: the same blocked task asked again while its card is still open (unanswered) is the same
    // request: the card is reworded in place (same id, same age), never closed and asked again as a second card. Keyed
    // by the task alone; words never decide it. An answered card stays as it is: a new ask after it is a new step.
    if (open && !cover && ask && open.question !== ask) {
      open.question = ask; open.taskRevision = o.revision;
      if (need === "action") { open.options = [{ ...TASK_DONE }]; open.need = need; } else { open.options = []; delete open.need; }
      changed = true;
    }
    // a-task-s-card-keeps-its-title: the task renamed alone reaches its open card too (same id, same age).
    // Its revision too: a card left on an older one was asked again the moment it was answered.
    const title = questionTitle(clipText(o.title, QUESTION_TITLE_MAX));
    if (open && !cover && open.question === ask && (open.title !== title || open.taskRevision !== o.revision)) { open.title = title; open.taskRevision = o.revision; changed = true; }
    // A card that asks the same thing in the wrong shape is reshaped in place (it keeps its id), never closed and made
    // again: a card from before 2.4 that framed an action as "write the decision" gets its Done.
    if (open && !cover && open.question === ask && (open.need ?? "decision") !== need) {
      if (need === "action") { open.options = [{ ...TASK_DONE }]; open.need = need; } else { open.options = []; delete open.need; }
      changed = true;
    }
    // ask-to-run-shows-the-command: the card carries its task's command, kept in step in place (same card, same id).
    const command = need === "action" ? o.command : undefined;
    if (open && !cover && open.question === ask && open.command !== command) {
      if (command) open.command = command; else delete open.command;
      delete open.ran; delete open.running;
      changed = true;
    }
    if (open && (cover || open.question !== ask)) {
      closeAsk(open, { at: now, by: null, reason: cover ? `Already ${cover.answer ? "answered" : "asked"} as ${cover.id}.`
        : finishedTask(o) ? `The task was ${o.status === "done" ? "completed" : "waived"}.`
        : o.status !== "blocked" ? "The task is no longer blocked." : ask ? "The task asks something else now." : "The task waits on something other than you." });
      open = undefined; changed = true;
    }
    // an-ask-carries-what-it-points-at: the card carries its task's links, kept in step like its command.
    // an-ask-shows-its-links: with the ones its evidence and the workspace hold, so a task stored before gets them too.
    const links = ask && !cover ? taskCardLinks(w, o) : [];
    if (open && !cover && open.question === ask && JSON.stringify(open.links ?? []) !== JSON.stringify(links)) { open.links = links; changed = true; }
    if (open && !cover && open.question === ask && open.text !== o.text) { if (o.text) open.text = o.text; else delete open.text; changed = true; }
    if (ask && !cover && !open && !linked.some(q => q.taskRevision === o.revision && q.question === ask)) {
      w.questions.push({ id: nextQuestionId(w.questions), title: questionTitle(clipText(o.title, QUESTION_TITLE_MAX)), question: ask, options: need === "action" ? [{ ...TASK_DONE }] : [], recommend: null, big: null,
        background: null, links, prKey: null, taskId: o.id, taskRevision: o.revision, askedBy: w.mainAgentId, askedAt: askedTime(o.blockedAt, now) ?? at, mode: "work-around", answer: null, closed: null, via: "task",
        ...(need === "action" ? { need } : {}), ...(command ? { command } : {}), ...(o.text ? { text: o.text } : {}) });
      changed = true;
    }
  }
  return changed;
}

/** What a blocked task's card links: the agent's own links, what Follow-up found, then what earlier evidence linked and the ask still calls for (an-ask-shows-its-links). */
function taskCardLinks(w: Workspace, o: Workspace["obligations"][number]): AskLink[] {
  const given = o.links ?? [], allPages = pointsAtLinks(pointsOutside({ question: o.ask }));
  const links: AskLink[] = [...given, ...askLinksFor(w, { words: [o.ask], task: o, given, allPages }).links];
  const kept = linksStillAsked(w, o.ask ?? "", o.pastLinks ?? [], allPages).filter(l => !links.some(x => x.url === l.url));
  return [...links, ...kept].slice(0, ASK_LINKS_MAX);
}

/**
 * a-task-ask-is-always-answerable: the rule the worker's store runs on every workspace it commits or loads
 * (`Store.normalize`), so a task blocked on the developer has its card whatever wrote it: an agent tool, Refine tasks, a
 * trigger edit, a restored stack, or an older version's saved state in a workspace no tick observes (a dormant one).
 */
export const settleTaskAsks = (w: Workspace): boolean => syncTaskQuestions(w, Date.now());

/**
 * an-archived-workspace-asks-nothing: an archived workspace's open questions close, and the same ones open again when it
 * is live again. Nothing is sent and no agent is woken. Part of the store's rule, so it holds whichever path archived or
 * reopened the workspace, and for questions an earlier version left open.
 */
export function settleArchivedAsks(w: Workspace, now: number): boolean {
  let changed = false;
  for (const q of w.questions) {
    if (w.archived) changed = closeAsk(q, { at: now, reason: ARCHIVED_REASON, by: null }) || changed;
    else if (isArchivedAsk(q)) { reopenAsk(q); changed = true; }
  }
  return changed;
}
/** The store's rule for a workspace's asks (`Store.normalize`): an archived one asks nothing, so its tasks get no card. */
export const settleAsks = (w: Workspace): boolean => { const changed = settleArchivedAsks(w, Date.now()); return w.archived ? changed : settleTaskAsks(w) || changed; };

/** A new task card is asked when its task blocked (`blockedAt`), never later than now; null without a usable time. */
const askedTime = (blockedAt: string | undefined, now: number): string | null => {
  const t = blockedAt ? Date.parse(blockedAt) : NaN;
  return Number.isFinite(t) ? new Date(Math.min(t, now)).toISOString() : null;
};

/** The question covering a task blocked on the developer: the one it recorded while that still stands, else a fresh look. */
function taskCover(w: Workspace, o: Workspace["obligations"][number]): Question | null {
  const kept = o.coveredBy ? currentQuestion(w.questions, o.coveredBy) : null;
  if (kept && kept.taskRevision === null) return kept;
  return findTaskCover(o, w.questions, w.mainAgentId);
}

/** a-text-beside-a-command-explains-it: said only of the card the developer sees for this task, and only when it carries this text. */
export function explainsNote(w: Workspace, taskId: string): string | null {
  const o = w.obligations.find(o => o.id === taskId);
  const q = o?.text && blockedOnDeveloper(o) ? w.questions.find(q => isOpen(q) && (o.coveredBy ? q.id === o.coveredBy : q.taskId === o.id && q.via === "task")) : null;
  return q && q.text === o!.text && explains(q, q.title, q.question, q.background) ? EXPLAINS_NOTE : null;
}

/** What update_obligation tells the agent about a task blocked on the developer: the card it waits on, so nothing restates it. */
export function coverNote(w: Workspace, taskId: string): string | null {
  const o = w.obligations.find(o => o.id === taskId);
  if (!o || !blockedOnDeveloper(o)) return null;
  const q = o.coveredBy ? w.questions.find(q => q.id === o.coveredBy) : null;
  if (!q) {
    // one-request-one-item: the task's own card is the ask. Naming it is the one path: without its id, agents restated
    // the ask in needs_you each turn (a joined ask, questions refused for an action, then the same words again).
    const own = w.questions.find(c => c.taskId === o.id && c.via === "task" && isOpen(c));
    return own ? taskCardLine(own.id, own.need === "action") : null;
  }
  if (isDismissed(q)) return dismissedInstruction(q);
  if (q.answer) return `Already answered as ${q.id}: the developer decided, and the answer is in this chat as "Follow-up answer ${q.id} …". No new card was made. Act on that answer and move this task (working, waiting or done) instead of keeping it blocked on it.`;
  return `Already asked as ${q.id}: the task shows as waiting on it and no second card was made. Its answer arrives as "Follow-up answer ${q.id} …". At the turn's end point at it with needs_you questions=["${q.id}"], don't restate it.${o.text && o.text !== q.text ? ` Your text isn't on it, so the developer doesn't see it: ask it again with ask_question, text="…" and replaces=["${q.id}"].` : ""}`;
}

type NeedsYouDecision = { question: string; options?: { label: string; consequence?: string; /** a-press-runs-its-plan (withPlans). */ plans?: FrozenPlan[]; acts?: FrozenAct[] }[]; recommend?: number; background?: string };
/** A stored question as a needs_you decision, so the brief shows it with its own id, options and recommendation. */
export function decisionOf(q: Question): NeedsYouDecision {
  const recommend = q.recommend ? q.options.findIndex(o => o.letter === q.recommend) : -1;
  // Whole text: needs_you's 200/60/160 limits are for decisions an agent writes, not for a stored question it points at.
  // The card clamps long text itself, at a word, with an ellipsis and a way to read it all.
  return { question: q.question, ...(q.options.length ? { options: q.options.map(o => ({ label: o.label, ...(o.consequence ? { consequence: o.consequence } : {}) })) } : {}), ...(recommend >= 0 ? { recommend } : {}) };
}

/**
 * a-new-card-is-in-the-chat: the cards the worker made that `heard`, the messages of this turn, tell the agent about,
 * while they are open. Only the answer message of the card each one follows counts, and only when it names the new card.
 */
export function newCards(w: Workspace, agentId: string, heard: readonly string[]): Question[] {
  const told = heard.flatMap(envelopeParts).map(text => ({ text, of: parseAnswersMessage(text)?.answers.map(a => a.id) ?? [parseAnswerMessage(text)?.id] }));
  return w.questions.filter(q => q.follows && q.askedBy === agentId && isOpen(q) && told.some(t => t.of.includes(q.follows) && new RegExp(`\\b${q.id}\\b`).test(t.text)));
}

/**
 * invariant 905 (a-turn-s-questions-are-its-ask): the brief a turn makes when it ended without needs_you but asked
 * questions that are still open. Those questions are the turn's ask, recorded as needs_you questions=[...] would be:
 * kind decision, one decision per question, named by the question (foldedAsk). Only this agent's questions asked at or
 * after `since` (the turn's start) and at or before `until` (its end) count; an older open question already has its own
 * brief, and a later turn's is that turn's ask. A card the worker made (`follows`) is the ask of the turn that tells the
 * agent about it instead (`newCards`). Null when there are none.
 */
export function turnQuestionsRecord(w: Workspace, agentId: string, since: number, until: number, now: number, turnId: string | null, heard: readonly string[] = []): NeedsYouRecord | null {
  const asked = [...newCards(w, agentId, heard), ...turnQuestions(w.questions, agentId, since, until).filter(q => !q.follows)];
  if (!asked.length) return null;
  const questionIds = asked.map(q => q.id);
  const ask = foldedAsk(`Waiting on your answer to ${questionIds.join(", ")}`, questionIds, w.questions);
  return { at: now, turnId, call: { kind: "decision", ask, decisions: asked.map(decisionOf) }, questionIds, createdIds: [] };
}

/**
 * The questions behind one needs_you call (1.4.0-beta.25). `questions` point at open questions; each decision goes
 * through askQuestion, so one already open (asked with ask_question, or restated from an earlier turn) is linked, not
 * asked again. `decisions` comes back aligned with `questionIds`, which is how the brief maps its decisions to
 * questions. A second call in the same turn replaces only the questions the first call created, never one it linked.
 */
/**
 * Invariant ask-links-reach-the-card: a needs_you call's links in the shape a question keeps. A url or a path stays as
 * it is; the first tracked PR becomes the question's own PR (its "About #142" line), any other PR its page's link. Nothing the
 * call linked is left behind: a question card shows only its own fields, so a link left on the brief is never seen.
 */
export function questionLinksOf(links: readonly NeedsYouLink[] | undefined, tracked: (pr: string) => boolean): { links: { url?: string; path?: string; card?: string; label?: string }[]; pr?: string } {
  let pr: string | undefined;
  const out: { url?: string; path?: string; card?: string; label?: string }[] = [];
  for (const l of links ?? []) {
    const label = l.label?.trim() || undefined;
    if (l.url) out.push({ url: l.url, ...(label ? { label } : {}) });
    else if (l.path) out.push({ path: l.path, ...(label ? { label } : {}) });
    else if (l.card) out.push({ card: l.card, ...(label ? { label } : {}) });
    else if (l.pr) {
      if (!pr && tracked(l.pr)) { pr = l.pr; continue; }
      const url = prKeyUrl(l.pr);
      if (url) out.push({ url, label: label ?? l.pr });
    }
  }
  return { links: out, ...(pr ? { pr } : {}) };
}

/**
 * The links a needs_you ask that makes no question of its own goes out with, or a refusal (an-ask-carries-what-it-points-at;
 * a decision's question is held to it in askQuestion). An ask that folds into an open question or a task's card is that
 * card, which carries its own links, so its words are never refused (invariants 302, one-ask-one-item).
 */
export function needsYouLinks(call: { kind: string; ask: string; context?: string; text?: string; decisions?: NeedsYouDecision[]; questions?: string[]; links?: NeedsYouLink[] }, w: (Pick<Workspace, "questions" | "shownCards"> & Partial<Pick<Workspace, "prs" | "obligations">>) | null, agentId: string,
  at: { /** False for the Assistant: its cards live in its chat. */ cards?: boolean; canShow?: boolean; turnStartedAt?: number | null } = {}): { links?: (NeedsYouLink & { label: string })[] } {
  if (call.kind === "done" || call.questions?.length || (w && call.decisions?.length)) return {};
  if (w && (pointedQuestions(call, w.questions).length || taskCardsFor(call, w.questions, at.turnStartedAt ?? null).length)) return {};
  const shown = at.cards === false ? [] : w?.shownCards ?? [];
  const ask = { question: call.ask, background: call.context, options: call.decisions?.flatMap(d => [{ label: d.question }, ...(d.options ?? [])]) };
  const found = askLinksFor({ prs: w?.prs ?? [], obligations: w?.obligations ?? [] }, { words: [call.ask, call.context, ...(ask.options ?? []).flatMap(o => [o.label, "consequence" in o ? o.consequence : null])], given: call.links?.map(l => l.pr ? { url: prKeyUrl(l.pr) ?? undefined } : l), allPages: pointsAtLinks(pointsOutside(ask)) });
  const links: NeedsYouLink[] = [...linksFor<NeedsYouLink>(ask, call.links, { cards: shown, agentId, canShow: at.cards !== false && at.canShow !== false && !!w, found, text: call.text }), ...found.links];
  return links.length ? { links: links.map(l => ({ ...l, label: l.label ?? shown.find(c => c.id === l.card)?.title ?? (l.card ? "Card" : l.url ?? "Link") })) } : {};
}

/** What became of a needs_you decision that is no new card of its own, that closed an open one, or that reads almost like one. */
export type MergedDecision = { how: "twice" | "open" | "replaced" | "dismissed" | "near"; question: string; id: string; /** The question it was read as, replaced, or reads almost like. */ title?: string; of?: string; /** open: what the card shows otherwise (saysOtherwise). */ left?: string[] };
/** What needs_you tells the agent about them: nothing it asked goes missing unsaid. Null when every decision is its own new card. */
export function mergedDecisionsNote(merged: readonly MergedDecision[]): string | null {
  const said = (text: string) => `"${clipText(text.replace(/\s+/g, " ").trim(), 80)}"`;
  const lines = merged.map(m => m.how === "twice" ? `${said(m.question)} was in this call twice, so it is on the card once, as ${m.id}.`
    : m.how === "open" ? `${said(m.question)} was read as ${m.id}, already open${m.title && m.title !== m.question ? ` (${said(m.title)})` : ""}, so it made no new card.${m.left?.length ? ` ${leftLine(m.id, m.left)}` : ""}`
    : m.how === "dismissed" ? `${said(m.question)} was read as ${m.id} (${said(m.title ?? "")}), which the developer dismissed. If it is a different decision, ask it with ask_question and replaces=["${m.id}"]; ${m.id} stays dismissed.`
    : m.how === "near" ? nearLine(m.id, { id: m.of!, title: m.title ?? "" })
    : `${said(m.question)} is ${m.id} and replaced ${m.of} (${said(m.title ?? "")}), which is closed.`);
  if (!lines.length) return null;
  return `${lines.join(" ")}${merged.some(m => m.how === "open" || m.how === "replaced") ? " If that is a different decision, ask it again and name what it is about." : ""}`;
}

export function needsYouQuestions(w: Workspace, agentId: string, call: { kind?: string; ask?: string; context?: string; text?: string; decisions?: NeedsYouDecision[]; questions?: string[]; replaces?: string[]; links?: NeedsYouLink[] }, mode: QuestionMode, now: number,
  previous: { createdIds?: string[]; questionIds?: string[] } | null, turnStartedAt: number | null = null, opts: { actionCard?: boolean; /** False with agent cards off. */ canShow?: boolean; /** What became of the answers Paseo held (HeldPlans.arrivals). */ arrived?: Arrived } = {}): { questionIds: string[]; createdIds: string[]; decisions: NeedsYouDecision[]; dismissed: string[]; /** Open questions the ask only pointed at (invariant 302): the brief is them. */ pointed: string[]; /** Decisions that made no card of their own, or closed another: the call's reply names each (mergedDecisionsNote). */ merged: MergedDecision[] } {
  const questionIds: string[] = [], createdIds: string[] = [], decisions: NeedsYouDecision[] = [], dismissed: string[] = [], pointed: string[] = [], merged: MergedDecision[] = [];
  const asked: { d: NeedsYouDecision; id: string }[] = [];
  const replaced = replacedBy(w, call.replaces);
  // The last call of a turn wins: what the first one made shows what this one says.
  const renews = { named: replaced.map(q => q.id), made: previous?.createdIds ?? [] };
  for (const id of call.questions ?? []) {
    const q = w.questions.find(q => q.id === id);
    if (!q) throw new Error(`No question ${id} in this workspace.`);
    if (isDismissed(q)) throw new Error(dismissedInstruction(q));
    if (!isOpen(q)) throw new Error(`${id} is already ${q.answer ? "answered" : "closed"}, so it isn't open any more. Leave it out.`);
    if (call.kind === "action" && q.need !== "action") throw new Error(`${id} asks for a decision, so point at it with kind "decision". Example: needs_you ${JSON.stringify({ kind: "decision", ask: q.title, questions: [id] })}`);
    if (questionIds.includes(id)) continue;
    questionIds.push(id); decisions.push(decisionOf(q));
  }
  const linked = questionLinksOf(call.links, key => w.prs.some(p => p.key === key));
  // A question one of these decisions repeats word for word is that decision's, whichever comes first on the card: else
  // "production?" would take the dismissed "staging?", and "staging?" would come back as a new card.
  const verbatim = (d: NeedsYouDecision) => w.questions.filter(q => q.taskRevision === null && (isOpen(q) || isDismissed(q)) && sameDecision(d, q)).map(q => q.id);
  const own = new Map((call.decisions ?? []).map(d => [d, verbatim(d)]));
  for (const d of call.decisions ?? []) {
    // The agent listed two decisions, so they are two (one-call-s-decisions-stay-apart): only one given twice, word for
    // word, is one, and the reply says so.
    const twice = asked.find(x => sameDecision(x.d, d));
    if (twice) { merged.push({ how: "twice", question: d.question, id: twice.id }); continue; }
    const options = (d.options ?? []).map((o, i) => ({ letter: String.fromCharCode(65 + i), label: o.label, ...(o.consequence ? { consequence: o.consequence } : {}) }));
    const plans = (d.options ?? []).flatMap((o, i) => (o.plans ?? []).map((p): HeldPlan => ({ ...p, letter: options[i]!.letter, state: "held" })));
    const acts = (d.options ?? []).flatMap((o, i) => (o.acts ?? []).map((a): CardAct => ({ ...a, letter: options[i]!.letter, state: "held" })));
    // The call's context is this decision's background, on its own card (one-needs-you-item-per-ask): a question card
    // shows only its own fields, so what the developer needs to decide lives on the question itself.
    const r = askQuestion(w, agentId, { title: clipText(d.question.replace(/\s+/g, " ").trim(), QUESTION_ASK_TITLE_MAX), question: d.question, options, ...(d.options?.length ? { recommend: String.fromCharCode(65 + d.recommend!) } : {}), ...((d.background ?? call.context)?.trim() ? { background: (d.background ?? call.context)!.trim() } : {}), ...(plans.length ? { plans } : {}), ...(acts.length ? { acts } : {}),
      // Its links too (ask-links-reach-the-card): the brief that holds them is drawn as this question's card.
      // `links: []` goes along as it is: the agent's word that there is nothing to link (an-ask-carries-what-it-points-at).
      ...(call.links ? { links: linked.links } : {}), ...(linked.pr ? { pr: linked.pr } : {}), ...(call.text ? { text: call.text } : {}) }, mode, now, { via: "needs_you", canShow: !opts.actionCard && opts.canShow !== false, renews, taken: [...asked.map(x => x.id), ...[...own].flatMap(([x, ids]) => x === d ? [] : ids.filter(id => !own.get(d)!.includes(id)))] });
    asked.push({ d, id: r.question.id });
    // A decision the developer dismissed doesn't come back on the card.
    if (r.outcome === "dismissed") {
      dismissed.push(r.question.id);
      if (!sameDecision(d, r.question)) merged.push({ how: "dismissed", question: d.question, id: r.question.id, title: r.question.title });
      continue;
    }
    // One this call points at (questions=["Q1"]) is on the card beside it on purpose.
    if (r.near && !questionIds.includes(r.near.id)) merged.push({ how: "near", question: d.question, id: r.question.id, of: r.near.id, title: r.near.title });
    if (r.outcome === "duplicate") merged.push({ how: "open", question: d.question, id: r.question.id, title: r.question.title, ...(r.left ? { left: r.left } : {}) });
    // One it named, or made itself this turn, is no news to it.
    if (r.outcome === "superseded" && r.of && ![...renews.named, ...renews.made].includes(r.of)) merged.push({ how: "replaced", question: d.question, id: r.question.id, of: r.of, title: w.questions.find(q => q.id === r.of)?.title ?? "" });
    if (questionIds.includes(r.question.id)) continue;
    // Restated as an open question: that question's card is the one shown, so a link it lacks goes onto it.
    if (r.outcome === "duplicate" && linked.links.length) r.question.links = withLinks(r.question.links, linked.links);
    questionIds.push(r.question.id);
    decisions.push(r.outcome === "asked" && !plans.length && !acts.length ? d : decisionOf(r.question));
    if (r.outcome !== "duplicate") createdIds.push(r.question.id);
  }
  // Invariant 1153: the Assistant has no tasks, so its action ask is a Done card of its own (the card a blocked task's
  // action gets), answerable on every surface like its decisions.
  // An ask that names a secret it has open is that secret's row (invariant 1136), never a Done card beside the field.
  if (opts.actionCard && call.kind === "action" && call.ask?.trim() && !questionIds.length && !asksOpenSecret(w, agentId, call.ask, now)) {
    const ask = call.ask.replace(/\s+/g, " ").trim();
    const title = questionTitle(clipText(ask, QUESTION_ASK_TITLE_MAX));
    const alike = w.questions.filter(q => q.need === "action" && q.title === title), same = alike.find(isOpen) ?? alike.find(isDismissed);
    // Asked again without its context: the open card's stays, as everything a repeat leaves out does.
    const question = call.context?.trim() || (same && isOpen(same) ? same.question : ask);
    // Its text to send too, as a decision's (an-ask-carries-its-text): only "" takes it off.
    const text = checkedText(call.text) ?? same?.text;
    const left = !!same && isOpen(same) && question !== same.question, again = !!same && (renews.named.includes(same.id) && (isDismissed(same) || left) || renews.made.includes(same.id) && left);
    if (same && isDismissed(same) && !again) dismissed.push(same.id);
    else if (same && !again && !textChanged(same, call.text)) { questionIds.push(same.id); decisions.push(decisionOf(same)); if (left) merged.push({ how: "open", question: title, id: same.id, title: same.title, left: ["text"] }); }
    else {
      const q: Question = { id: nextQuestionId(w.questions), title, question, options: [{ ...TASK_DONE }], recommend: null, big: null, background: null, links: same ? withLinks(same.links, linked.links) : linked.links, prKey: null,
        taskId: null, taskRevision: null, askedBy: agentId, askedAt: new Date(now).toISOString(), mode, answer: null, closed: null, via: "needs_you", need: "action", ...(text ? { text } : {}) };
      w.questions.push(q);
      // Asked again with another text: the new card takes the open one's place, as a decision's does.
      if (same) { closeAsk(same, { at: now, reason: `Superseded by ${q.id}.`, by: agentId }); if (same.later) q.later = same.later; }
      questionIds.push(q.id); decisions.push(decisionOf(q)); createdIds.push(q.id);
    }
  }
  // one-ask-one-item: an action or decision brief about a blocked task's card points at that card, as questions=["Q3"]
  // would, so the brief folds into it and the ask shows once (needsYouBlock). See taskCardsFor for which cards.
  if (call.kind && call.ask) for (const q of taskCardsFor({ kind: call.kind, ask: call.ask, context: call.context }, w.questions, turnStartedAt)) {
    if (questionIds.includes(q.id)) continue;
    questionIds.push(q.id); decisions.push(decisionOf(q));
  }
  // Invariant 302 (a-pointer-ask-is-its-question): an ask that only points at open questions ("Waiting on your answer
  // to Q30") is those questions, as questions=["Q30"] would be.
  for (const q of pointedQuestions(call, w.questions)) {
    if (questionIds.includes(q.id)) continue;
    questionIds.push(q.id); decisions.push(decisionOf(q)); pointed.push(q.id);
  }
  // asks-say-what-they-replace: they close once the new ask is there. One this ask is itself (said again, pointed at) stays,
  // and so do all of them when its only decisions were ones the developer had dismissed: then nothing took their place.
  if (questionIds.length || !call.decisions?.length) for (const q of replaced) if (!questionIds.includes(q.id))
    closeAsk(q, { at: now, reason: createdIds.length ? `Superseded by ${createdIds[0]}.` : "Replaced by a newer needs_you call.", by: agentId });
  // Called twice in one turn: the last call wins, so what the first call created and this one doesn't keep closes.
  // Records from before 1.4.0-beta.25 have no createdIds; their questionIds were all created by the call.
  if (previous) for (const id of previous.createdIds ?? previous.questionIds ?? []) {
    const q = w.questions.find(q => q.id === id);
    if (q && !questionIds.includes(id) && q.via !== "ask") closeAsk(q, { at: now, reason: "Replaced by a newer needs_you call.", by: agentId });
  }
  if ((call.decisions ?? []).some(d => d.options?.some(o => o.plans?.length || o.acts?.length))) onePlanOneCard(w, opts.arrived);
  // A near one this call just closed (the last call of a turn wins) is no second card.
  return { questionIds, createdIds, decisions, dismissed, pointed, merged: merged.filter(m => m.how !== "near" || w.questions.some(q => q.id === m.of && isOpen(q))) };
}
