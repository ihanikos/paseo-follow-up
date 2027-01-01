import { TEXT_MAX } from "./ask-text";
import { unnamedLinks, type Change } from "./change-refs";
import { clipText } from "./clip-text";
import { DEFAULT_SECRET_LIFETIME, SECRET_LIFETIMES } from "./secret-requests";
import { DEFAULT_STILL_NEEDED, STILL_NEEDED_CHOICES } from "./still-needed-setting";
import { agentActor, onBehalfLine } from "./actor";
import { REF_SOURCE } from "./forge";
// Questions agents ask the developer. The question modes, their rules and the
// "big question" test are adapted from Progress (@stevecastaneda/paseo-progress,
// MIT, © 2026 Steve Castaneda); see THIRD_PARTY_NOTICES.md.
import { z } from "zod";
import { deliveryReceiptSchema, deliveryStatus } from "./queue";
import { defineSettings } from "@getpaseo/plugin";
import { lazySchema } from "./lazy-schema";
import { optionWords } from "./option-label";
import { imageRefSchema, wordsOrImages } from "./images";
import { wordsIn } from "./words";

export const QUESTION_MODES = ["stop", "work-around", "keep-building"] as const;
export type QuestionMode = (typeof QUESTION_MODES)[number];
/** Also what an unreadable setting means, so an agent never builds ahead by accident. */
export const DEFAULT_QUESTION_MODE: QuestionMode = "work-around";

export const questionPreferences = defineSettings({
  id: "questions",
  scope: "host",
  version: 1,
  schema: lazySchema(() => z.object({ mode: z.enum(QUESTION_MODES).default(DEFAULT_QUESTION_MODE),
    /** How long a secret an agent asked for stays on disk (shared/secret-requests.ts); every one also goes with its workspace. */
    secret_lifetime: z.enum(SECRET_LIFETIMES).default(DEFAULT_SECRET_LIFETIME),
    /** one-row-for-old-tasks (shared/still-needed.ts): how long a task goes untouched before the Still needed? row asks about it. */
    still_needed_after: z.enum(STILL_NEEDED_CHOICES).default(DEFAULT_STILL_NEEDED),
    /** The row's x, "Hide for 2 weeks" (the-still-needed-row-can-be-hidden): no row until this time; null: shown. */
    still_needed_hidden_until: z.string().nullable().default(null),
    /** What the Assistant does with work the developer didn't ask for: a card first, or start it. Only they turn on "do". */
    own_ideas: z.enum(["ask", "do"]).default("ask") })),
});

const HOLD = "Build no option before the answer, not even your recommendation. Keep working on everything the question doesn't affect. If nothing else is left, end your turn and say in chat which question you're waiting on.";

export const QUESTION_MODE_RULES: Record<QuestionMode, { label: string; hint: string; rule(q: { recommend: string | null; big: string | null }): string }> = {
  stop: {
    label: "Stop",
    hint: "Agents stop all work when they ask, until you answer.",
    rule: () => "Ask any other questions you already have, then stop all work until the answer arrives. End your turn now and say in chat which questions you're waiting on.",
  },
  "work-around": {
    label: "Work around",
    hint: "Agents hold what your answer affects and keep working on the rest.",
    rule: () => HOLD,
  },
  "keep-building": {
    label: "Keep building",
    hint: "Agents build their recommendation while you decide and change course if you pick another. Big questions still wait.",
    rule: ({ recommend, big }) => big || !recommend
      ? `This question waits like Work around. ${HOLD}`
      : `Build option ${recommend} now and keep working. If the developer picks another option, undo the work built on ${recommend} and build their choice first. If everything else is done while it's still open, leave it open and say so in chat; don't withdraw it.`,
  },
};

export type QuestionState = "stopped" | "waiting" | "building";
export function questionState(q: Pick<Question, "mode" | "big" | "recommend">): QuestionState {
  if (q.mode === "stop") return "stopped";
  return q.mode === "keep-building" && !q.big && q.recommend ? "building" : "waiting";
}

const text = lazySchema(() => z.string().trim().min(1));
const httpUrl = lazySchema(() => z.string().url().refine(v => /^https?:\/\//i.test(v), "Use an HTTP or HTTPS link"));
export const questionOptionSchema = lazySchema(() => z.object({ letter: z.string().regex(/^[A-Z]$/), label: text.max(200), consequence: z.string().trim().max(600).optional(),
  /** Picking it starts work (a-press-runs-its-plan): which starts, said by the worker when the question leaves it, never stored. A press gives it back. */ starts: z.string().optional(),
  /** Picking it sends this message (a-press-runs-any-plan): whom to and the whole text, said by the worker when the question leaves it. Drawn whole where it is pressed. */ sends: z.object({ to: z.string(), text: z.string() }).optional(),
  /** "Always in this repository" on a step's card: what is said once it was pressed. Drawn quieter. */ always: z.string().optional() }));
// card: a card the asking agent showed in the workspace view (shared/cards.ts); the question card points at it.
export const questionLinkSchema = lazySchema(() => z.object({ url: httpUrl.optional(), path: z.string().trim().min(1).max(1000).optional(), card: z.string().trim().min(1).max(40).optional(), label: z.string().trim().max(200).optional() })
  .refine(link => [link.url, link.path, link.card].filter(Boolean).length === 1, "Give a link, a file path or a card id"));
/**
 * What an answer holds. The two never change alone: an older version checks a saved answer against them, and one that
 * fails refuses its whole file. A longer answer to a question without options is stored as `storedAnswer` says.
 */
export const CHOICE_MAX = 200;
export const ANSWER_MAX = 2000;
export const answerSchema = lazySchema(() => z.object({
  choice: z.string().trim().max(CHOICE_MAX),
  words: z.string().trim().max(ANSWER_MAX).optional(),
  /** The images it was sent with (server/image-store.ts `keep`): the recorded answer shows them. */
  images: z.array(imageRefSchema).optional(),
  at: z.string(),
  by: z.enum(["developer", "agent"]),
  /** An agent answered another agent's question on the developer's behalf (answer_question): which one (shared/actor.ts). */
  agentId: z.string().optional(),
  agentTitle: z.string().nullable().optional(),
  delivery: z.object({
    /**
     * The queue's states (shared/queue.ts deliveryOf: queued, sending, sent, retrying, failed, cancelled), the
     * developer's own (copied, in-chat, signed-off) and the agent's (recorded). `unconfirmed` is 2.0's, read once and
     * moved onto the queue as retrying (Engine.adoptAnswers).
     */
    state: z.enum(["sending", "sent", "queued", "retrying", "failed", "cancelled", "unconfirmed", "copied", "in-chat", "signed-off", "recorded"]),
    to: z.string().nullable(),
    messageId: z.string().nullable(),
    at: z.string(),
    reason: z.string().nullable().default(null),
    /** When the queue tries again (queued after a send that never left, retrying). */
    nextAt: z.string().nullable().optional(),
    /** Paseo 0.17.2+: what Paseo did with the send (shared/queue.ts deliveryReceipt). Absent on older hosts. */
    receipt: deliveryReceiptSchema.nullable().optional(),
  }),
}));
/**
 * a-question-title-reads-as-a-title: a question's title starts with a capital wherever it is shown ("fail with
 * card_declined retry" read as a fragment on every card, 2026-11-29 polish audit P2-5). Applied when a question is
 * made and by the schema, so a title stored before this reads the same.
 */
export const questionTitle = (title: string) => { const t = title.trim(); return t.charAt(0).toUpperCase() + t.slice(1); };

/**
 * a-display-cut-ends-at-a-word: a stored question title holds a task's title whole (task titles run longer than an ask's
 * 120), and the screen clamps it. A title Follow-up makes from a question's own words stops at `QUESTION_ASK_TITLE_MAX`,
 * cut at a word with "…" (`clipText`); the whole question is on the card under it.
 */
export const QUESTION_TITLE_MAX = 300;
export const QUESTION_ASK_TITLE_MAX = 120;

export const quietSchema = lazySchema(() => z.object({ at: z.string(), why: z.string().optional() }));
export type Quiet = z.infer<typeof quietSchema>;
export const questionSchema = lazySchema(() => z.object({
  /** Follow-up's own are "Q<n>"; "Progress Q1" is an outside run's ask drawn as a question (shared/outside-run.ts), never stored here. */
  id: z.string().regex(/^(?:Progress )?Q\d+$/),
  title: text.max(QUESTION_TITLE_MAX).overwrite(questionTitle),
  question: text.max(2000),
  options: z.array(questionOptionSchema).max(26).default([]),
  recommend: z.string().trim().max(200).nullable().default(null),
  big: z.string().trim().max(300).nullable().default(null),
  background: z.string().trim().max(4000).nullable().default(null),
  links: z.array(questionLinkSchema).max(10).default([]),
  prKey: z.string().nullable().default(null),
  taskId: z.string().nullable().default(null),
  // The task revision a blocked-task question was raised for, so a re-blocked task asks again.
  taskRevision: z.number().int().nullable().default(null),
  askedBy: z.string().nullable(),
  askedAt: z.string(),
  mode: z.enum(QUESTION_MODES),
  answer: answerSchema.nullable().default(null),
  /**
   * Closed without an answer: withdrawn by its agent, superseded, a task that moved on, or `dismissed` by the developer
   * (or an agent for them, `by` "agent:<id>"): it no longer matters, and the agent was sent nothing.
   */
  closed: z.object({ at: z.string(), reason: z.string(), by: z.string().nullable(), dismissed: z.boolean().optional(),
    /** Dismissed while its agent was told to wait for it, so the agent hears that it is gone (server/step-cards-together.ts). */ told: z.boolean().optional(),
    /** Follow-up closed it on a fact (shared/outdated-closes.ts), by this rule; Undo opens it again for a week. */ auto: z.string().optional() }).nullable().default(null),
  /** Which path created it (1.4.0-beta.25): ask_question, a needs_you decision, or a blocked task. Older records: null. */
  via: z.enum(["ask", "needs_you", "task"]).nullable().optional(),
  /**
   * parked-names-its-wake: the developer answered "later" (shared/question-later.ts). The question stays open and its
   * task still waits on them, but it is out of Needs you until `until`, then back once by itself. `by` is who said it
   * ("developer", or "agent:<id>" for answer_question).
   */
  later: z.object({ until: z.string(), at: z.string(), by: z.string().nullable() }).nullable().optional(),
  /** Old, so it is asked about in Still needed? instead of Needs you (shared/outdated-closes.ts), with what is known about it. */
  quiet: quietSchema.optional(),
  /**
   * A blocked task's card that asks the developer to do something and report back ("Share the page with alice and tell
   * me when they've picked"), not to decide: one Done option (TASK_DONE), never "write the decision" (one-ask-one-item).
   */
  need: z.enum(["decision", "action"]).optional(),
  /** a-new-card-is-in-the-chat: the worker made this card after what was picked on that one came to nothing. */
  follows: z.string().optional(),
  /** A Done card's command, from its task (`ask-to-run-shows-the-command`): drawn with Copy and Open in terminal. */
  command: z.string().max(2000).optional(),
  /** Its command ran in the tab Open in terminal opened and failed (`a-typed-command-reports-its-end`). */
  ran: z.object({ code: z.number().nullable(), ms: z.number(), at: z.string(), signIn: z.boolean().optional() }).optional(),
  /** Its command runs now, from the card's Run (`run-on-the-card`). */
  running: z.object({ terminal: z.string(), at: z.string(), asks: z.boolean().optional() }).optional(),
  /** What the developer sends or pastes, whole (an-ask-carries-its-text): drawn with Copy. */
  text: z.string().max(TEXT_MAX).optional(),
  /** the-assistant-acts-on-their-word: what a card of the Assistant's waits for the developer to do, so it closes once that happened (server/their-word-gate.ts). */
  awaits: z.object({ verb: z.string(), targets: z.array(z.string()), reason: z.string().optional(), of: z.number().optional() }).optional(),
  /** a-press-runs-its-plan: the starts its options run, the worker's own (server/held-plans.ts); no surface reads them. */
  plans: z.array(z.unknown()).optional(),
  /** a-press-runs-any-plan: what else its options do, the worker's own (server/card-acts.ts); no surface reads them. */
  acts: z.array(z.unknown()).optional(),
  /** The cards one stopped command waits on, this one too, the worker's own (server/step-cards-together.ts). `stuck`: a step in it has no card. `waits`: its agent was told to wait for the others. `said`: what goes with a no. */
  together: z.object({ cards: z.array(z.string()), stuck: z.boolean().optional(), waits: z.boolean().optional(), said: z.string().optional() }).optional(),
  /** What the Assistant started on the developer's answer to it (a-press-is-remembered): the issue, or "" for work without one, and the start's id. `open`: that start can still fail, and the answer then counts again. */
  used: z.array(z.object({ key: z.string(), by: z.string(), open: z.literal(true).optional() })).optional(),
  /**
   * Another plugin's ask (shared/outside-run.ts outsideQuestions), built at read and never stored: who owns it, its own
   * id, whether it was answered in that plugin's UI, and whether a sent answer came back as still open there.
   */
  outside: z.object({ plugin: z.enum(["Progress"]), ownId: z.string(), answeredThere: z.object({ state: z.enum(["queued", "held", "sent"]) }).nullable(), comeback: z.boolean() }).optional(),
}));
export type Question = z.infer<typeof questionSchema>;
export type Answer = z.infer<typeof answerSchema>;

export const isOpen = (q: Pick<Question, "answer" | "closed">) => !q.answer && !q.closed;
/**
 * a-running-command-needs-nobody: the ask's command runs and asks nothing, so the ask is out of Needs you and every count
 * until it asks, fails or stops. The one rule, read off a question, a brief, or a row's copy of its brief. A settled one
 * never runs, though its mark stays until the worker's next look.
 */
export const runsNow = (of: object | null | undefined): boolean => { const x = of as { running?: boolean | { asks?: boolean }; asks?: boolean; state?: string; answer?: unknown; closed?: unknown } | null | undefined; return !!x?.running && (x.state ?? "open") === "open" && !x.answer && !x.closed && !x.asks && !(x.running as { asks?: boolean }).asks; };
/** What such a workspace says while nothing else moves in it. */
export const runningLine = (command: string) => `Running ${clipText(command.replace(/\s+/g, " "), 80)}`;
/** The first of a workspace's own asks whose command runs, as that line. */
export const commandRunning = (questions: readonly Pick<Question, "answer" | "closed" | "running" | "command">[] | undefined): string | null => {
  const q = questions?.find(q => isOpen(q) && runsNow(q)); return q ? runningLine(q.command ?? "a command") : null;
};
/** An open question that is out of Needs you: answered "later" (parked-names-its-wake, shared/question-later.ts) with its time still ahead, or its command runs (runsNow). */
export const deferredNow = (q: { later?: { until: string } | null; answer?: unknown; closed?: unknown }, now: number) =>
  !q.answer && !q.closed && (runsNow(q) || !!q.later && Date.parse(q.later.until) > now);
/**
 * A task blocked on the developer: blocked with a real question for them (`ask`). Only these become questions, flag
 * Needs you or count as the developer's. A task blocked on a PR or another agent has no ask (agents use waiting).
 * Invariant a-question-always-asks-the-developer-something.
 */
export const blockedOnDeveloper = (o: { status: string; ask?: string }): boolean => o.status === "blocked" && !!o.ask?.trim();
/**
 * Still the developer's move: blocked on them, and not on a question they already answered or dismissed
 * (one-decision-one-card: the agent has that answer and moves the task). The task's question is the one that covers it,
 * else the card the server made from it (shared/task-status.ts linkedQuestion, the one Needs you lists): an answered
 * card of either kind leaves Needs you, so it leaves this too (one-needs-you-count, 2026-12-05).
 */
export const waitsOnDeveloper = (o: { id?: string; status: string; ask?: string; coveredBy?: string }, questions: readonly { id: string; answer: unknown; closed: unknown; taskId?: string | null; taskRevision?: number | null }[]): boolean => {
  if (!blockedOnDeveloper(o)) return false;
  const cover = taskQuestion(o, questions);
  return !cover || (!cover.answer && !cover.closed);
};
/**
 * The one rule for a task's question: the one that covers it, else the latest card the server mirrored from it
 * (taskId + taskRevision). waitsOnDeveloper, linkedQuestion and due-by-fact all read it, so none can find a question
 * the others miss (#528: an answered mirror card made taskDue read a missing coveredBy question and crash Home).
 */
export function taskQuestion<Q extends { id: string; taskId?: string | null; taskRevision?: number | null }>(o: { id?: string; coveredBy?: string }, questions: readonly Q[]): Q | undefined {
  return (o.coveredBy ? questions.find(q => q.id === o.coveredBy) : undefined)
    ?? (o.id ? [...questions].reverse().find(q => q.taskId === o.id && q.taskRevision != null) : undefined);
}
/**
 * one-close-path: how every ask closes, with the reason its card shows and who closed it (an agent's id, an actor, or
 * null for Follow-up itself). Only an open ask closes: an answer stands, and a closed one keeps its first reason.
 * Returns whether it closed. No other code sets `closed`.
 */
export function closeAsk(q: Pick<Question, "answer" | "closed">, how: { reason: string; by: string | null; at: string | number; dismissed?: true; told?: boolean; auto?: string }): boolean {
  if (!isOpen(q)) return false;
  q.closed = { at: typeof how.at === "number" ? new Date(how.at).toISOString() : how.at, reason: how.reason, by: how.by, ...(how.dismissed ? { dismissed: true } : {}), ...(how.told ? { told: true } : {}), ...(how.auto ? { auto: how.auto } : {}) };
  return true;
}
/**
 * one-close-path: how every closed ask opens again (Undo, an unarchived workspace), the same ask with the same id. The
 * starts on it get new ids (a-press-runs-its-plan), so an id used meanwhile is never on an open card.
 */
export function reopenAsk(q: Pick<Question, "closed" | "plans" | "acts">): void {
  q.closed = null;
  if (q.acts) q.acts = q.acts.map(a => ({ ...a as object, id: crypto.randomUUID() }));
  if (q.plans) q.plans = q.plans.map(p => ({ ...p as object, id: crypto.randomUUID() }));
}
/** a-press-runs-its-plan: how a card that came back begins, with why its start in chat failed on that line. */
export const CHAT_FAILED = "The start in chat failed: ";
/** Above the question, or above the text on top of the options when the question leaves no room for it. */
export const cameBack = (q: { question: string; background?: string | null }): string | null => [q.question, q.background ?? ""].find(t => t.startsWith(CHAT_FAILED))?.split("\n")[0] ?? null;
/** The text under that line. */
export const withoutReason = (text: string): string => text.startsWith(CHAT_FAILED) ? text.slice(`${text}\n`.indexOf("\n") + 1).trimStart() : text;
/** one-close-path: the reason of a closed ask, once what closed it turned out otherwise. */
export function closedBecause(q: Pick<Question, "closed">, reason: string): void { if (q.closed) q.closed.reason = reason; }
/** The developer dismissed it (dismissing-a-question-sends-the-agent-nothing): closed, no answer, nothing sent. */
export const isDismissed = (q: Pick<Question, "answer" | "closed">) => !q.answer && !!q.closed?.dismissed;
export const DISMISS_REASON = "Dismissed by the developer: it no longer matters.";
/**
 * an-archived-workspace-asks-nothing: how a question closes when its workspace is archived (`settleArchivedAsks`). The
 * reason is the mark: the same question opens again when the workspace does.
 */
export const ARCHIVED_REASON = "The workspace was archived.";
export const isArchivedAsk = (q: Pick<Question, "closed">): boolean => q.closed?.reason === ARCHIVED_REASON;
/** An ask Follow-up closed on a fact (shared/outdated-closes.ts), on its question and its card: "Closed by Follow-up", a middle dot, "#12 merged". */
export const CLOSED_BY_FOLLOW_UP = "Closed by Follow-up · ";
export const closedByFollowUpLine = (reason: string) => `${CLOSED_BY_FOLLOW_UP}${reason.replace(/\.$/, "")}`;
/**
 * A closed question's line on every surface: "Removed by you" (or "for you by an agent"), else why it was withdrawn.
 * Display only: the record stays `closed.dismissed`, and agents still read it as dismissed.
 */
export function closedLine(q: Pick<Question, "answer" | "closed">): string {
  if (!q.closed) return "";
  if (isDismissed(q)) return q.closed.by?.startsWith("agent:") ? "Removed for you by an agent" : "Removed by you";
  if (isArchivedAsk(q)) return "Workspace archived";
  if (q.closed.auto) return closedByFollowUpLine(q.closed.reason);
  return `Withdrawn: ${q.closed.reason}`;
}

/** Q1, Q2...: unique for the life of the workspace, never reused after a question closes. */
export function nextQuestionId(questions: Pick<Question, "id">[]): string {
  const highest = questions.reduce((n, q) => Math.max(n, Number(q.id.slice(1)) || 0), 0);
  return `Q${highest + 1}`;
}

/**
 * "Something else" (1.4.0-beta.32): the built-in last choice on every question with options, after the agent's own.
 * Recorded as `choice: "other"` with the developer's words as the answer; agents never add it themselves.
 */
export const OTHER = "other";
export const OTHER_LABEL = "Something else";
export const isOther = (choice: string | null | undefined) => choice === OTHER;

/**
 * what-you-typed-is-what-gets-sent: how an answer is saved. One to a question without options is its `choice`, up to
 * what `choice` holds; a longer one is saved as `other` with the whole text in `words`, which every version reads.
 */
export function storedAnswer(q: Pick<Question, "options">, choice: string, words?: string): { choice: string; words?: string } {
  const note = words?.trim(), own = choice.trim();
  if (!q.options.length && own.length > CHOICE_MAX) return { choice: OTHER, words: note ? `${own}\n${note}` : own };
  return { choice, ...(note ? { words: note } : {}) };
}
/**
 * And how it reads: `storedAnswer`'s long one is the answer itself again, never Something else. Its length tells it: a
 * list copy keeps no options that weren't picked, and at most LINK_LINE of the words (shared/lite-list.ts).
 */
export function givenAnswer(q: { options?: readonly unknown[] }, choice: string, words?: string | null): { choice: string; words?: string } {
  const said = words?.trim() ?? "";
  return isOther(choice) && !q.options?.length && said.length > CHOICE_MAX ? { choice: said } : { choice, words: words ?? undefined };
}

/** Whether the developer typed exactly this on a question without options, and didn't pick an option that reads the same. */
export function typedAnswer(q: Pick<Question, "options" | "answer">, text: string): boolean {
  if (q.options.length || q.answer?.by !== "developer") return false;
  const given = givenAnswer(q, q.answer.choice, q.answer.words), line = (s: string) => s.replace(/\s+/g, " ").trim();
  return line([given.choice, given.words].filter(Boolean).join(" ")) === line(text);
}

/** Under a disabled Send while Something else has no words yet. The brief card says the same. */
export const OWN_ANSWER_HINT = "Write your answer, then send it.";
/** The answer field's placeholder once an image is there: the image is the answer, words are extra. */
export const ADD_WORDS = "Add words (optional)";
/** Under a disabled Send while nothing is picked: names the way to write your own, too. */
export const PICK_HINT = "Pick an option, or Something else to write your own.";

/**
 * What an open question's answer form holds and what its one text field means
 * (`one-answer-flow-for-every-question`). Every surface that answers a question (the dialog, the panel's and Home's
 * Needs you, the pill, phones) draws QuestionBody, which reads this and nothing else, so the same question is
 * answered the same way wherever it is shown.
 *
 * The field appears only once the developer has said what the words are: their own answer (Something else, or a
 * question with no options) or a note on the option they picked (Add note). A field that is a note until something
 * else is clicked is the bug this replaces: words typed with nothing picked could not be sent. Should words ever be
 * there with nothing picked (an unsent answer restored, say), they are the developer's own answer, never a lost note.
 */
export type AnswerField = "answer" | "note";
export type AnswerDraft = {
  /** The field's role, or null while it is hidden (a lettered pick, or nothing picked, without Add note). */
  field: AnswerField | null;
  /** Something else is the pick, marked on its radio. */
  own: boolean;
  /** What Send records: a letter, OTHER, the free answer, or null while Send can't send yet. */
  answer: string | null;
  /**
   * The words Send sends with `answer`, whatever the field's role: Something else's answer, or a lettered pick's
   * note (undefined with none, and for a free answer, which is `answer` itself). Every send, Retry, Copy and Put in
   * chat reads it, so what the developer typed is what reaches the agent (what-you-typed-is-what-gets-sent).
   */
  words: string | undefined;
  placeholder: string;
  /** The field's visible label, which stays once the placeholder is gone. */
  heading: string | null;
  label: string;
  /** Says why Send is disabled, when it is. */
  hint: string | null;
  /** Add note is on offer: a letter is picked and no field is open. */
  canAddNote: boolean;
  /** Remove note is on offer: the field is a note the developer opened. */
  canRemoveNote: boolean;
};
export function answerDraft(q: { id: string; options: readonly { letter?: string; label?: string }[] }, s: { choice: string | null; words: string; noteOpen: boolean; /** Images on the field: alone they are enough to send (an-image-alone-is-enough). */ images?: number }): AnswerDraft {
  const n = s.images ?? 0;
  const typed = s.words.trim();
  const words = wordsOrImages(typed, n, "answer");
  if (!q.options.length) return { field: "answer", own: false, answer: words || null, words: undefined, placeholder: n ? ADD_WORDS : "Write your answer for the agent…", heading: null, label: `Your answer to ${q.id}`, hint: null, canAddNote: false, canRemoveNote: false };
  const own = isOther(s.choice) || (!s.choice && !!typed);
  if (own) return { field: "answer", own, answer: words ? OTHER : null, words: words || undefined, placeholder: n ? ADD_WORDS : "Your answer (required)", heading: "Your answer", label: `Your answer to ${q.id}, ${n ? "optional" : "required"}`, hint: words ? null : OWN_ANSWER_HINT, canAddNote: false, canRemoveNote: false };
  // A lettered pick: the field is a note, shown once asked for (or once it holds words, e.g. Something else's words
  // kept when the developer picks a letter after all, so they read as the note they now are).
  const field = s.choice && (s.noteOpen || !!typed || !!n) ? "note" as const : null;
  return { field, own, answer: s.choice, words: field ? wordsOrImages(typed, n, "note") || undefined : undefined, placeholder: "Add a note (optional)", heading: s.choice ? noteHeading(q, s.choice) : null,
    label: `Note for the agent, sent with ${s.choice} on ${q.id}, optional`, hint: s.choice ? null : PICK_HINT, canAddNote: !!s.choice && !field, canRemoveNote: field === "note" };
}
/** "Note, sent with A · The English text": the option by name too, since it may have scrolled out of view. */
function noteHeading(q: { options: readonly { letter?: string; label?: string }[] }, choice: string): string {
  const label = optionWords(q.options.find(o => o.letter === choice)?.label);
  return `Note, sent with ${choice}${label ? ` · ${clipText(label, 48)}` : ""}`;
}
const quoted = (words: string | undefined | null) => `"${(words ?? "").trim()}"`;

/**
 * The one way every surface names an answer: "B · Retry for a day", `Something else · "use a cron"`, or the free
 * answer itself. The dialog, Activity, Needs-you and the brief's past card all read it from here.
 */
export function answerLabel(q: { options: readonly { letter: string; label: string }[] }, choice: string, words?: string | null): string {
  const given = givenAnswer(q, choice, words);
  // One line: a row clamps it, and a newline inside the words would cut the label off at the first line break.
  if (given.choice !== choice) return given.choice.replace(/\s+/g, " ");
  if (isOther(choice)) return `${OTHER_LABEL} · ${quoted((words ?? "").replace(/\s+/g, " "))}`;
  const option = q.options.find(o => o.letter === choice);
  return option ? `${choice} · ${option.label}` : choice;
}

/** The head of an answer line: "B - Retry for a day", `Something else - "use a cron"`, or the free answer. */
function answerHead(q: { options: readonly { letter: string; label: string }[] }, choice: string, words?: string): string {
  if (isOther(choice)) return `${OTHER_LABEL} — ${quoted(words)}`;
  const option = q.options.find(o => o.letter === choice);
  return `${choice}${option ? ` — ${option.label}` : ""}`;
}

/** What Copy puts on the clipboard, ready to paste into the agent's chat. */
export function replyText(q: Pick<Question, "id" | "title" | "options">, choice: string, words?: string): string {
  ({ choice, words } = givenAnswer(q, choice, words));
  return `${q.id} (${q.title}): ${answerHead(q, choice, words)}${!isOther(choice) && words?.trim() ? `\n${words.trim()}` : ""}`;
}

export const ANSWER_PREFIX = "Follow-up answer";
/**
 * A title or question inside an answer's "(...): " head: no parentheses or line breaks, so the chat card and the
 * Overseer parse it back exactly. Every answer producer (answerMessage, server/inbox.ts briefAnswer/briefAnswers) uses it.
 */
export const answerTitle = (text: string) => text.replace(/\)/g, "").replace(/[(\n]/g, " ").replace(/\s+/g, " ").trim();
/** Trailer lines an answer message ends with. brief.ts writes its answers with the same strings. */
export const NOT_AN_OPTION = "None of your options: the developer's own answer is in the quotes.";
export const CONTINUE_LINES = [
  "Continue the blocked task with what the developer said and update the task when it moves.",
  "The developer did it: continue the blocked task and update the task when it moves.",
  "Continue the blocked task with this decision and update the task when it moves.",
  "Continue with this choice. The answer is already recorded, so you don't need to record it.",
  "Continue with this choice.",
] as const;
/** What a press on an option that starts work did (a-press-runs-its-plan, server/held-plans.ts): one line, after the answer. */
export const PRESS_LINE = "What this press did: ";
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * The lines Follow-up adds after an answer: the answer and the developer's note run until one of these. Whole lines
 * only, built from the same strings answerMessage writes, so a line of the developer's own words that merely starts
 * like one ("Continue with the old parser") stays part of the answer.
 */
const ANSWER_TRAILER = new RegExp(`^(?:The developer added: |${PRESS_LINE}|${[NOT_AN_OPTION, ...CONTINUE_LINES].map(escapeRe).join("|")}$|You were building .+\\. Undo the work built on it and (?:build .+|do what the developer described) first\\.$|Answered by .+ for the developer\\.$)`);
/**
 * Words inside an answer (the developer's note or own answer, an option's label) are never Follow-up's own framing
 * (a-card-answer-is-the-developers): a line of theirs that reads like one of its lines (a part's `---`, an answer's
 * head, a trailer, another agent's byline, a decision's line) goes out quoted, "> ---". So every reader, the
 * new-workspace gate first, can trust the lines it finds. The parsers take that one mark off again (`spokenWords`);
 * a message sent before this has none and reads as it did.
 */
const NL = "\\n\\r\\u2028\\u2029";
const FRAME = `(?=(?:> )*[^\\S${NL}]*(?:---[^\\S${NL}]*$|${ANSWER_PREFIX}\\b|[QD]\\d+ (?:\\(|note: )|${ANSWER_TRAILER.source.slice(1)}))`;
const FRAMED = new RegExp(`([${NL}])${FRAME}`, "gm");
const QUOTED_FRAME = new RegExp(`([${NL}])> ${FRAME}`, "gm");
export const answerWords = (words: string) => words.trim().replace(FRAMED, "$1> ");
const spokenWords = (sent: string) => sent.replace(QUOTED_FRAME, "$1").trim();
/** The message sent to the asking agent. It starts with ANSWER_PREFIX so chat rows and history scans recognise it. */
export function answerMessage(q: Pick<Question, "id" | "title" | "mode" | "big" | "recommend" | "taskId" | "answer"> & { need?: Question["need"]; /** a-press-runs-its-plan. */ pressed?: string | null; options: readonly { letter: string; label: string }[] }, choice: string, words?: string): string {
  ({ choice, words } = givenAnswer(q, choice, words));
  const lines = [`${ANSWER_PREFIX} ${q.id} (${answerTitle(q.title)}): ${isOther(choice) ? answerHead(q, choice, answerWords(words ?? "")) : answerWords(answerHead(q, choice))}`];
  if (isOther(choice)) lines.push(NOT_AN_OPTION);
  else if (words?.trim()) lines.push(`The developer added: ${answerWords(words)}`);
  if (q.mode === "keep-building" && !q.big && q.recommend && choice !== q.recommend) lines.push(isOther(choice)
    ? `You were building ${q.recommend}. Undo the work built on it and do what the developer described first.`
    : `You were building ${q.recommend}. Undo the work built on it and build ${choice} first.`);
  else if (q.taskId && q.need === "action") lines.push(isOther(choice) ? CONTINUE_LINES[0] : CONTINUE_LINES[1]);
  else if (q.taskId) lines.push(CONTINUE_LINES[2]);
  else lines.push(CONTINUE_LINES[3]);
  if (q.pressed) lines.push(PRESS_LINE + q.pressed.replace(/\s+/g, " ").trim());
  // answer_question by another agent: the receiving agent and every reader know it wasn't the developer's click.
  const byline = q.answer?.by === "agent" && q.answer.agentId ? onBehalfLine(agentActor(q.answer.agentId, q.answer.agentTitle)) : null;
  if (byline) lines.push(byline);
  return lines.join("\n");
}

/** Parses an answer message back into its parts, for the chat card. The answer and the note may run over several lines. */
export function parseAnswerMessage(text: string): { id: string; title: string; choice: string; label: string | null; words: string | null } | null {
  const lines = text.trim().split("\n");
  const head = /^Follow-up answer ([QD]\d+) \((.+?)\): ([\s\S]*)$/.exec(lines[0] ?? "");
  if (!head) return null;
  // Each part runs to the next line Follow-up adds itself.
  let i = 1;
  const upToTrailer = (first: string) => { const part = [first]; while (i < lines.length && !ANSWER_TRAILER.test(lines[i])) part.push(lines[i++]); return part.join("\n").trim(); };
  const answer = upToTrailer(head[3]);
  const other = /^Something else \u2014 "([\s\S]*)"$/.exec(answer);
  if (other) return { id: head[1], title: head[2], choice: OTHER_LABEL, label: null, words: spokenWords(other[1]) || null };
  const added = lines[i]?.startsWith("The developer added: ") ? (i++, upToTrailer(lines[i - 1].slice("The developer added: ".length))) : "";
  const pick = /^([^\u2014]+?)(?: \u2014 ([\s\S]+))?$/.exec(answer);
  return { id: head[1], title: head[2], choice: spokenWords(pick?.[1] ?? answer), label: pick?.[2] ? spokenWords(pick[2]) : null, words: spokenWords(added) || null };
}

/**
 * A multi-decision answer (1.4.0) parsed back for the chat card and the agent: one entry per decision, in order, with
 * the picked letter and label, or `choice: null` for a decision the developer skipped.
 */
export function parseAnswersMessage(text: string): { title: string; answers: { id: string; question: string; choice: string | null; label: string | null; words: string | null }[] } | null {
  const lines = text.trim().split("\n");
  // A summary line ("1. A - ... · 2. skipped") then one line per decision. A card with one decision has one id.
  const head = /^Follow-up answer ((?:[QD]\d+, )*[QD]\d+) \((.*?)\): (?=\d+\. )/.exec(lines[0] ?? "");
  if (!head) return null;
  const ids = head[1].split(", ");
  // One id: only with its decision line, so a free answer that reads "1. ..." stays a single answer.
  if (ids.length === 1 && !lines.some((l, n) => n > 0 && l.startsWith(`${ids[0]} (`))) return null;
  const answers = ids.map(id => {
    const line = lines.find(l => l.startsWith(`${id} (`));
    const m = line ? /^[QD]\d+ \((.*?)\): (?:([A-Z]|Something else) \u2014 (.+)|skipped\b.*)$/.exec(line) : null;
    const note = lines.find(l => l.startsWith(`${id} note: `));
    return { id, question: m?.[1] ?? "", choice: m?.[2] ?? null, label: m?.[3]?.trim() ?? null, words: note ? note.slice(`${id} note: `.length).trim() || null : null };
  });
  return { title: head[2], answers };
}

/**
 * The answer is a known option letter, "other" with the developer's words (only when there are options to be other
 * than), or free words when the question has no options.
 */
export function validChoice(q: Pick<Question, "options">, choice: string, words?: string): boolean {
  if (isOther(choice)) return q.options.length > 0 && !!words?.trim();
  return q.options.length ? q.options.some(o => o.letter === choice) : choice.trim().length > 0;
}
/** Why an answer was refused, in the developer's (or agent's) terms. */
export function choiceError(q: Pick<Question, "options">, choice: string): string {
  if (isOther(choice)) return q.options.length ? `${OTHER_LABEL} needs your answer in words.` : "This question has no options; write the answer as the choice.";
  return q.options.length ? `Pick one of ${q.options.map(o => o.letter).join(", ")}, or ${OTHER_LABEL} (choice "other") with words.` : "Write an answer first.";
}

// ---------- one identity per open question (1.4.0-beta.25) ----------
//
// Questions came in two or more times: an agent asked with ask_question and then restated the decision in its
// end-of-turn needs_you, or restated an open decision at every turn's end. Every path that creates a question asks
// this matcher first. It is deterministic and cheap (token sets, no model call), and it only compares questions in
// one workspace.

const STOP = new Set(["a", "an", "the", "and", "or", "of", "to", "for", "in", "on", "at", "by", "with", "it", "its", "is", "are", "be", "do", "does", "should", "we", "i", "you", "this", "that", "what", "which", "how", "now", "as"]);
const stem = (t: string) => t.length > 4 ? t.replace(/(ations|ation|ings|ing|ed|es|s)$/, "").replace(/e$/, "") : t;
/** Lower-cased word stems. `keepStop` keeps short words, for option labels like "as is". */
export function questionTokens(text: string, keepStop = false): Set<string> {
  return tokensOf(wordsOf(text), keepStop);
}
const wordsOf = (text: string) => wordsIn(text.replace(/^[a-z][:.)]\s+/i, "").replace(/['\u2019]s\b/gi, ""));
const tokensOf = (words: string[], keepStop: boolean) => new Set(words.filter(w => keepStop || !STOP.has(w)).map(stem));
const jaccard = (a: Set<string>, b: Set<string>) => { if (!a.size && !b.size) return 0; let n = 0; for (const t of a) if (b.has(t)) n++; return n / (a.size + b.size - n); };
const contained = (a: Set<string>, b: Set<string>) => { const [small, big] = a.size <= b.size ? [a, b] : [b, a]; if (!small.size) return 0; let n = 0; for (const t of small) if (big.has(t)) n++; return n / small.size; };

/**
 * The names an ask holds: what tells one ask from another that reads the same. An issue key, a number, a version, a
 * path, a repo or branch, `code`, camelCase, or a lone capital ("plan B"). Told by shape, so any tracker's work.
 */
function namesOf(text: string): Set<string> {
  const names = new Set<string>();
  for (const [, code] of text.matchAll(/`([^`\n]+)`/g)) names.add(code!.toLowerCase());
  for (const [raw] of text.replace(/`[^`\n]+`/g, " ").matchAll(/[\p{L}\p{N}][\p{L}\p{M}\p{N}._/@:#+-]*/gu)) {
    const word = raw.replace(/[._/@:#+-]+$/, "");
    if (/\p{N}/u.test(word) || /[._/@:#-]/.test(word) || /\p{Ll}\p{Lu}/u.test(word) || /^[B-HJ-Z]$/.test(word)) names.add(word.toLowerCase());
  }
  return names;
}
const missing = (a: Set<string>, b: Set<string>) => { let n = 0; for (const t of a) if (!b.has(t)) n++; return n; };
/** Each names something the other doesn't. A name on one side only is detail added ("PR 6's gate" for "the gate"). */
const namesConflict = (a: Set<string>, b: Set<string>) => a.size > 0 && b.size > 0 && missing(a, b) > 0 && missing(b, a) > 0;

export type QuestionShape = { title: string; question: string; options: { label: string }[] };
type Features = { title: string; question: string; labels: string[]; t: Set<string>; q: Set<string>; both: Set<string>; options: Set<string>[]; specific: number; names: Set<string>; optionNames: Set<string> };
/**
 * Each question's token sets, built once (invariant a-check-costs-linear-in-its-workspace). 2026-11-13: the status
 * check's duplicate scan tokenized both sides of every pair, O(Q²) tokenizations, 1.6 MB of a 4 MB check on a
 * 52-question workspace. Keyed by the question object and checked against its text on every hit, so an edited
 * question is never compared on stale tokens.
 */
const features = new WeakMap<QuestionShape, Features>();
function featuresOf(x: QuestionShape): Features {
  const hit = features.get(x);
  if (hit && hit.title === x.title && hit.question === x.question && hit.labels.length === x.options.length && hit.labels.every((l, i) => l === x.options[i]!.label)) return hit;
  const t = questionTokens(x.title), q = questionTokens(x.question);
  const f: Features = { title: x.title, question: x.question, labels: x.options.map(o => o.label), t, q, both: new Set([...t, ...q]), options: [], specific: 0,
    names: namesOf(`${x.title}\n${x.question}`), optionNames: namesOf(x.options.map(o => o.label.replace(/^[A-Za-z][:.)]\s+/, "")).join("\n")) };
  const plain = new Set<string>();
  for (const o of x.options) { const words = wordsOf(o.label); f.options.push(tokensOf(words, true)); for (const t of tokensOf(words, false)) plain.add(t); }
  f.specific = plain.size;
  features.set(x, f);
  return f;
}
/** How alike two questions read: 0-1 over the title, the question and both together. */
export function textSimilarity(a: QuestionShape, b: QuestionShape): number {
  const fa = featuresOf(a), fb = featuresOf(b);
  // Without a word on either side ("🚀?") nothing is known: only the very same text is the same question (a stored title has a capital).
  const both = fa.both.size || fb.both.size ? jaccard(fa.both, fb.both) : questionTitle(a.title) === questionTitle(b.title) && a.question.trim() === b.question.trim() ? 1 : 0;
  // A title of a word or two ("Merge it?") says nothing about which ask it is, so it never carries a match by itself.
  const title = Math.min(fa.t.size, fb.t.size) >= 3 ? jaccard(fa.t, fb.t) : 0;
  // Nor does the same body ("OK to go ahead?") under titles that share nothing with the other ask.
  const body = fa.q.size && fb.q.size && (shares(fa.t, fb.both) || shares(fb.t, fa.both)) ? jaccard(fa.q, fb.q) : 0;
  return Math.max(title, body, both);
}
const shares = (a: Set<string>, b: Set<string>) => !a.size || missing(a, b) < a.size;
/**
 * Whether two asks that read alike are about different things: their names differ, or one repeats the other nearly word
 * for word with a word or two swapped ("Deploy to staging?" / "Deploy to production?"). An ask put in other words
 * differs in more than that. Told apart wrongly, the developer sees two cards; merged wrongly, a decision is lost.
 * A swapped word can't say which it is ("Start" / "Create" a workspace, but "Merge" / "Close" #12), so `swaps: "alike"`
 * leaves that rule out: against what the developer dismissed, and to name the open question a new one may repeat.
 */
type Swaps = "apart" | "alike";
function asksApart(a: QuestionShape, b: QuestionShape, swaps: Swaps = "apart"): boolean {
  const fa = featuresOf(a), fb = featuresOf(b);
  if (namesConflict(fa.names, fb.names)) return true;
  if (swaps === "alike") return false;
  const gone = missing(fa.both, fb.both);
  return gone > 0 && gone <= 2 && gone === missing(fb.both, fa.both);
}
/** Share of options that have a counterpart ("Memoize the gate" ~ "A: memoize"). Both free-answer: 1; one only: 0. */
export function optionOverlap(a: QuestionShape, b: QuestionShape): number {
  if (!a.options.length && !b.options.length) return 1;
  if (!a.options.length || !b.options.length) return 0;
  const fa = featuresOf(a), fb = featuresOf(b);
  let hits = 0;
  // A label with no words ("❤️") has only itself to go by: the whole label.
  fa.options.forEach((t, i) => { if (fb.options.some((x, j) => contained(t, x) >= 0.5 || fa.labels[i] === fb.labels[j])) hits++; });
  return hits / Math.max(a.options.length, b.options.length);
}
/**
 * `same`: the same question again (return the open one). `changed`: the same decision with materially different options
 * (the new one supersedes it), options that name other things included. null: a different question.
 */
export function compareQuestions(a: QuestionShape, b: QuestionShape, swaps: Swaps = "apart"): "same" | "changed" | null {
  const text = textSimilarity(a, b);
  if (text < 0.3 || asksApart(a, b, swaps)) return null;
  const options = optionOverlap(a, b), otherNames = namesConflict(featuresOf(a).optionNames, featuresOf(b).optionNames);
  if (text >= 0.6) return options >= 0.67 && !otherNames ? "same" : "changed";
  // A reworded question with the same options ("How should the glaze's added cost be handled?" / "How should PR 6's glaze
  // handle the cost increase?", both memoize / as is / precheck).
  // Generic options (Yes / No, Keep / Defer) say nothing about which question it is, so they never carry a match.
  const specific = featuresOf(a).specific >= 3;
  if (specific && !otherNames && a.options.length >= 2 && options >= 0.99 && a.options.length === b.options.length) return "same";
  return null;
}
/** Near-identical: the only match allowed across two different askers in one workspace. */
const nearIdentical = (a: QuestionShape, b: QuestionShape, swaps: Swaps = "apart") => textSimilarity(a, b) >= 0.85 && optionOverlap(a, b) >= 0.99 && compareQuestions(a, b, swaps) === "same";

/**
 * The open question in this workspace that `input` repeats, if any. Candidates are the asker's own open questions and
 * open needs_you decisions; another agent's question only when near-identical. Blocked-task questions keep their own
 * identity (the task and its revision) and never match.
 */
/** Matching reads only what list views carry (ListQuestion), so Home's invariant checks run on the list form too. */
type Matchable = QuestionShape & Pick<Question, "id" | "answer" | "closed" | "taskRevision" | "askedBy" | "askedAt" | "via">;
export function findOpenMatch<Q extends Matchable>(questions: readonly Q[], input: QuestionShape, askedBy: string | null, /** Questions that already stand for another decision of the same call. */ taken: readonly string[] = [], swaps: Swaps = "apart"): { question: Q; verdict: "same" | "changed" } | null {
  let best: { question: Q; verdict: "same" | "changed"; score: number } | null = null;
  for (const q of questions) {
    if (!isOpen(q) || q.taskRevision !== null || taken.includes(q.id)) continue;
    const own = q.askedBy === askedBy || q.via === "needs_you";
    const verdict = own ? compareQuestions(input, q, swaps) : nearIdentical(input, q, swaps) ? "same" : null;
    if (!verdict) continue;
    const score = textSimilarity(input, q) + optionOverlap(input, q);
    if (!best || score > best.score) best = { question: q, verdict, score };
  }
  return best && { question: best.question, verdict: best.verdict };
}
/** The open question a new one repeats but for a word or two swapped: it gets its own card, and the reply names this one. */
export const findNearMatch = <Q extends Matchable>(questions: readonly Q[], input: QuestionShape, askedBy: string | null, taken: readonly string[] = []): Q | null =>
  findOpenMatch(questions, input, askedBy, taken, "alike")?.question ?? null;

/**
 * The dismissed question `input` repeats, if any: the same candidates and rule as findOpenMatch, over questions the
 * developer dismissed. A re-ask returns it instead of a new card, so an agent can't bring back what the developer set
 * aside (no re-ask loop); `supersedes` is the way to ask again when something really changed. Agents repeat themselves
 * with a word swapped, so that alone never brings one back; the question that reads the same without a swap goes first.
 */
export function findDismissedMatch<Q extends Matchable>(questions: readonly Q[], input: QuestionShape, askedBy: string | null, taken: readonly string[] = []): Q | null {
  for (const swaps of ["apart", "alike"] as const) for (let i = questions.length - 1; i >= 0; i--) {
    const q = questions[i];
    if (!isDismissed(q) || q.taskRevision !== null || taken.includes(q.id)) continue;
    const own = q.askedBy === askedBy || q.via === "needs_you";
    if ((own ? compareQuestions(input, q, swaps) : nearIdentical(input, q, swaps) ? "same" : null) === "same") return q;
  }
  return null;
}

/** One decision given twice in one call: the same words, in the same order, with the same options. */
export function sameDecision(a: { question: string; options?: readonly { label: string }[] }, b: { question: string; options?: readonly { label: string }[] }): boolean {
  const flat = (d: typeof a) => [d.question, ...(d.options ?? []).map(o => o.label)].map(s => s.toLowerCase().replace(/\s+/g, " ").trim()).join("\n");
  return flat(a) === flat(b);
}

/**
 * Open questions that repeat an older open one in the same workspace: [duplicate, original] pairs. The invariant.
 * Decisions of one needs_you call are different ones, however alike they read, so they never repeat each other.
 */
export function duplicateOpenQuestions<Q extends Matchable>(questions: readonly Q[]): { duplicate: Q; of: Q }[] {
  const out: { duplicate: Q; of: Q }[] = [];
  const kept: Q[] = [];
  for (const q of questions) {
    if (!isOpen(q)) continue;
    const match = q.taskRevision === null ? findOpenMatch(kept, q, q.askedBy, q.via === "needs_you" ? kept.filter(k => k.via === "needs_you" && k.askedAt === q.askedAt).map(k => k.id) : []) : null;
    if (match?.verdict === "same") out.push({ duplicate: q, of: match.question }); else kept.push(q);
  }
  return out;
}

// ---------- one decision, one card (one-decision-one-card) ----------
//
// 2026-11-22, the developer: "a lot of the time, 2 questions are created for the same thing". An agent asked Q1 with options
// (ask_question, often with task set), then marked the task blocked with ask "Q1: may I ...?", and Follow-up made a second
// card from the task (syncTaskQuestions), with no options. Live data: 33 of 96 task-made questions repeated an
// ask_question question, 19 while it was still open and 13 after the developer had answered it. A task blocked on the
// developer is covered by the question it points at; it makes a card only when nothing covers it.

/** The question ids a text names ("Q1: may I ...", "see Q12"), in order. */
export const questionRefs = (text: string): string[] => [...new Set([...text.matchAll(/\bQ(\d+)\b/g)].map(m => `Q${m[1]}`))];
const SUPERSEDED = /^(?:Superseded by|Duplicate of|Already asked as|Already answered as) (Q\d+)\./;
/** The question that took this one's place, from how it closed; null when none did. */
export const replacedBy = (closed: unknown): string | null => SUPERSEDED.exec((closed as { reason?: string } | null | undefined)?.reason ?? "")?.[1] ?? null;
/**
 * Where a decision lives now: the question itself, or the one that replaced it ("Superseded by Q7."). Null when it was
 * withdrawn (it no longer asks anything) or isn't in this workspace. A dismissed question still stands for its decision.
 */
export function currentQuestion<Q extends Pick<Question, "id" | "answer" | "closed">>(questions: readonly Q[], id: string): Q | null {
  const seen = new Set<string>();
  let q = questions.find(x => x.id === id) ?? null;
  while (q && q.closed && !q.answer && !q.closed.dismissed) {
    const next = SUPERSEDED.exec(q.closed.reason)?.[1];
    if (!next || seen.has(next)) return null;
    seen.add(q.id);
    q = questions.find(x => x.id === next) ?? null;
  }
  return q;
}
/** The ask leads with this question's id: "Q4: ...", "Q4 - ...", "Q4 (...", "(Q4) ...", never "Q40". */
const leadsWith = (ask: string, id: string) => new RegExp(`^[\\s(\\[]*${id}(?!\\d)`).test(ask);
/** True when an ask restates `q` (its words, apart from the Q reference, are mostly the question's, title's or options'). */
function askRepeats(ask: string, q: QuestionShape, swaps: Swaps): boolean {
  const words = tokensOf(wordsOf(ask.replace(/\bQ\d+\b/g, " ")), false);
  if (!words.size) return true;
  if (asksApart({ title: "", question: ask.replace(/\bQ\d+\b/g, " "), options: [] }, q, swaps)) return false;
  const f = featuresOf(q);
  const theirs = new Set([...f.both, ...f.options.flatMap(o => [...o])]);
  return contained(words, theirs) >= 0.5;
}
type Coverable = Matchable & Pick<Question, "taskId">;
/**
 * The question that already asks a blocked task's decision, if any, so the task makes no card of its own. In order:
 * a question the ask names (`Q1: may I ...`); one asked with `task` set to it; an open question that reads the same
 * (`findOpenMatch`). Open wins over answered. An answered (or dismissed) one covers only when the ask restates it or
 * leads with its id: the developer already decided, and the agent has the answer. Task-made questions never cover.
 */
export function findTaskCover<Q extends Coverable>(o: { id: string; title: string; ask?: string }, questions: readonly Q[], mainAgentId: string | null): Q | null {
  const ask = o.ask?.trim();
  if (!ask) return null;
  const asked = (q: Q | null): q is Q => !!q && q.taskRevision === null;
  // A word swapped never brings a dismissed question back, as a task's card either.
  const swaps = (q: Q): Swaps => isDismissed(q) ? "alike" : "apart";
  let settled: Q | null = null;
  const consider = (q: Q, restated: boolean): Q | null => {
    if (isOpen(q)) return q;
    if (!settled && restated) settled = q;
    return null;
  };
  // A reference links only when the ask leads with the id ("Q1: may I ...?", "Q1 - ...", "(Q1) ..."), restates the question,
  // or the question was asked for this task. A mention in passing ("ship the Q4 report") links nothing: covering the task
  // with an unrelated question would drop its decision, which is worse than a second card.
  for (const id of questionRefs(ask)) {
    const named = questions.find(x => x.id === id);
    const q = currentQuestion(questions, id);
    if (!asked(q)) continue;
    const links = leadsWith(ask, id) || askRepeats(ask, q, swaps(q)) || q.taskId === o.id || named?.taskId === o.id;
    if (!links) continue;
    const hit = consider(q, true);
    if (hit) return hit;
  }
  for (let i = questions.length - 1; i >= 0; i--) {
    const q = questions[i];
    if (q.taskId !== o.id || !asked(q) || (q.closed && !q.answer && !q.closed.dismissed)) continue;
    const hit = consider(q, askRepeats(ask, q, swaps(q)) || !!compareQuestions({ title: o.title, question: ask, options: [] }, q, swaps(q)));
    if (hit) return hit;
  }
  const match = findOpenMatch(questions, { title: o.title, question: ask, options: [] }, mainAgentId);
  return match?.question ?? settled;
}

// ---------- one ask, one item (one-ask-one-item) ----------
//
// 2026-11-22, the developer, on 2.4.0-beta.0: one ask showed twice in Needs you: the agent's turn-end Action brief
// ("Still needed: alice's pick on the decision page ...", Done) and the card its blocked task made ("Share the decision
// page with alice and tell me when they've picked"), which read "No options were given. Write the decision for the
// agent." although nothing was to be decided. Live: 7 of 9 open task cards sat beside an open action or decision brief
// from the same agent, and no brief pointed at them; 4 of those cards were made in the brief's own turn.

/** The one option of an action-shaped task card: the developer did it. Something else stays for "I can't" and more. */
export const TASK_DONE = { letter: "A", label: "Done", consequence: "Tells the agent it's done." } as const;
/**
 * one-done-button: a card whose one answer is Done (a blocked task's action, need=action) is answered by one Done
 * button on every surface, never an option to pick and then Send. Reply stays quiet beside it, for anything more.
 */
export const isDoneOnly = (q: { options: readonly { letter?: string; label?: string }[]; need?: string | null }): boolean =>
  q.need === "action" && q.options.length === 1 && q.options[0].letter === TASK_DONE.letter && q.options[0].label === TASK_DONE.label;
const REPORT_BACK = /\b(tell me|let me know|ping me|say when|once (?:you|they)(?:'ve| have)?|when (?:you|they)(?:'ve| have))\b/i;
const DO_VERB = /^\s*(?:please\s+)?(?:share|run|log ?in|sign ?in|approve|merge|send|invite|grant|add|enable|turn (?:on|off)|create|set up|install|restart|deploy|post|upload|give|rotate|publish|forward|connect|authorize|authorise)\b/i;
/**
 * What a blocked task asks of the developer when the agent didn't say (update_obligation `need`): an action when the
 * ask wants them to do something and report back ("... and tell me when they've picked"), or opens with something to do
 * and asks no question ("Share the page with alice"); a decision otherwise.
 */
export function taskNeed(ask: string, need?: "decision" | "action"): "decision" | "action" {
  if (need) return need;
  const text = ask.trim();
  return REPORT_BACK.test(text) || (DO_VERB.test(text) && !text.endsWith("?")) ? "action" : "decision";
}

/**
 * The open task cards an agent's turn-end needs_you is about, so its brief folds into them (needsYouBlock) and the ask
 * shows once: cards it names ("Q3" in its ask or context), and cards its words restate (half of the card's words or
 * more; for a card made or asked again during this turn, where the agent blocked the task and is now reporting it, two
 * shared words and 0.3 of the card's words). Only the main agent's action and decision briefs. A brief's ask is never
 * hidden by a card it doesn't name or restate: such a card stays its own item and so does the brief.
 */
export function taskCardsFor<Q extends QuestionShape & Pick<Question, "id" | "answer" | "closed" | "via" | "askedAt">>(call: { kind: string; ask: string; context?: string | null }, questions: readonly Q[], turnStartedAt: number | null): Q[] {
  if (call.kind !== "action" && call.kind !== "decision") return [];
  const text = `${call.ask} ${call.context ?? ""}`;
  const named = new Set(questionRefs(text));
  const words = tokensOf(wordsOf(text.replace(/\bQ\d+\b/g, " ")), false);
  const brief = { title: "", question: call.ask.replace(/\bQ\d+\b/g, " "), options: [] };
  return questions.filter(q => {
    if (q.via !== "task" || !isOpen(q)) return false;
    if (named.has(q.id)) return true;
    // "Merge #14" is not the card that says "Merge #12", however many words they share.
    if (asksApart(brief, { title: "", question: q.question, options: [] })) return false;
    const theirs = featuresOf(q).q;
    let n = 0; for (const t of theirs) if (words.has(t)) n++;
    if (!n) return false;
    // A card made or asked again this turn needs less to match (two shared words, and 0.3 of the card's words), never
    // nothing: a first draft folded every same-turn card, so an unrelated "merge #5" brief vanished behind it.
    if (turnStartedAt !== null && Date.parse(q.askedAt) >= turnStartedAt) return n >= Math.min(2, theirs.size) && n / theirs.size >= 0.3;
    return n >= Math.min(3, theirs.size) && n / theirs.size >= 0.5;
  });
}

/**
 * Words that only point at a question: "Waiting on your answer to Q30", "Please decide Q4 and Q7 above". An ask made of
 * nothing else asks nothing of its own.
 */
const POINTER_WORDS = new Set(["a", "above", "all", "an", "and", "answer", "answering", "answers", "are", "awaiting", "below", "blocked", "both", "by", "call", "calls", "card", "cards", "choice", "choose", "decide", "decision", "decisions", "for", "from", "here", "i", "im", "in", "input", "is", "it", "its", "me", "my", "need", "needed", "needs", "on", "open", "or", "pending", "pick", "please", "question", "questions", "reply", "see", "still", "the", "them", "these", "this", "those", "to", "until", "wait", "waiting", "waits", "you", "your"]);
/**
 * The open questions a needs_you ask only points at (invariant 302, a-pointer-ask-is-its-question), so its brief
 * folds into them as `questions: [...]` would: Needs you shows the question itself, in the brief's place and time,
 * and answering it settles the brief (briefQuestionsEvent). Empty when the ask adds anything else for the developer
 * to do: "Answer Q30, then merge #12" keeps its own card, worded as the agent wrote it, and Q30 stays its own item
 * (two asks, two counts). Only the one-line ask is read: links and context explain, they don't ask. A Q id that
 * isn't open here (answered, withdrawn, dismissed, never stored) is plain text: it never folds, and it alone adds
 * nothing. A done brief asks nothing, and a call with decisions or questions already says what it asks.
 * 2026-12-07: a review card titled "Waiting on your answer to Q30" sat in Needs you apart from Q30 itself.
 */
export function pointedQuestions<Q extends Pick<Question, "id" | "answer" | "closed">>(call: { kind?: string; ask?: string; decisions?: readonly unknown[]; questions?: readonly string[] }, questions: readonly Q[]): Q[] {
  if (!call.ask || call.kind === "done" || call.decisions?.length || call.questions?.length) return [];
  const open = questionRefs(call.ask).flatMap(id => questions.filter(q => q.id === id && isOpen(q)));
  if (!open.length) return [];
  const rest = wordsIn(call.ask.replace(/\bQ\d+\b/g, " ").replace(new RegExp(REF_SOURCE, "g"), " ").replace(/[\u2019']/g, ""));
  return rest.every(w => POINTER_WORDS.has(w)) ? open : [];
}

/**
 * invariant 905 (a-turn-s-questions-are-its-ask): the questions one agent asked in its turn (`since` its start, up to
 * `until`, its end) that are still open. A turn that ends without needs_you has them as its ask (server/questions.ts turnQuestionsRecord).
 */
export function turnQuestions<Q extends Pick<Question, "askedBy" | "askedAt" | "answer" | "closed">>(questions: readonly Q[], agentId: string, since: number, until = Infinity): Q[] {
  return questions.filter(q => q.askedBy === agentId && isOpen(q) && Date.parse(q.askedAt) >= since && Date.parse(q.askedAt) <= until);
}

export const QUESTION_DEDUPE_MIGRATION = "dedupe-open-questions-1";
/**
 * One-time cleanup (1.4.0-beta.25): open questions that repeat an older open one close as "Duplicate of Qn.". The
 * oldest stays; answered and closed questions are never touched. Idempotent: a second run finds nothing to close.
 * Returns what it closed, so a dry run can report it.
 */
export function collapseDuplicateQuestions(questions: Question[], now: number): { closed: string; of: string }[] {
  return duplicateOpenQuestions(questions).map(({ duplicate, of }) => {
    closeAsk(duplicate, { at: now, reason: `Duplicate of ${of.id}.`, by: null });
    return { closed: duplicate.id, of: of.id };
  });
}

/**
 * One answer's delivery as every surface names it: the question dialog's answer block (`answerHeading`), the chat's
 * brief card (`briefAnswerStatus`) and Needs you. Copy and Put in chat record nothing (invariant 292), so an answer
 * is the developer's sent one or the agent's recorded one; only a delivered one reads "Answered".
 * 2026-11-13: the chat card said "Answered 12:00 PM" with a check while the answer sat unsent in the message box.
 */
export type AnswerStatus = {
  /** It reached the agent (sent, or the agent recorded it from chat). */
  delivered: boolean;
  /** The short state, for a card's corner: "Answered", "Sending", "Failed"... */
  label: string;
};
/** The question card's resend button for an answer: Retry once it failed, Try now while a timer waits. Null: none. */
export function resendTitle(d: { state: string; nextAt?: string | null }): "Retry" | "Try now" | null {
  if (d.state === "failed") return "Retry";
  if (d.state === "unconfirmed" || (d.state === "queued" || d.state === "retrying") && d.nextAt) return "Try now";
  return null;
}
/**
 * Whether an answered card shows its action row: whenever it has a button to offer (Retry, Try now). Derived from resendTitle, so a state that gains a button can't lose its row
 * (2026-11-16: the row's own state list left out failed and retrying, so "Check the agent's chat, then Retry" had no Retry).
 */
export function answerHasActions(d: { state: string; nextAt?: string | null }): boolean {
  return resendTitle(d) !== null || d.state === "queued" || d.state === "unconfirmed" || d.state === "cancelled";
}

export function answerStatus(q: Pick<Question, "answer">): AnswerStatus | null {
  const a = q.answer;
  if (!a) return null;
  switch (a.delivery.state) {
    // Stored before 2.7 only, and dropped once by the repair (invariant 292): read as not sent.
    case "in-chat": case "copied": return { delivered: false, label: "Not sent" };
    case "sending": case "queued": case "retrying": case "failed": case "cancelled":
      return { delivered: false, label: deliveryStatus({ state: a.delivery.state, reason: a.delivery.reason, nextAt: a.delivery.nextAt }).label };
    case "unconfirmed": return { delivered: false, label: "Retrying" };
    case "signed-off": return { delivered: false, label: "Marked read" };
    case "sent": case "recorded": return { delivered: true, label: "Answered" };
  }
}
/**
 * The answer block's heading. `delivered` is the only thing that turns it green: an answer still queued, retrying or
 * failed is the developer's answer (a check) but never reads as received (2026-11-16 harness renders: a Failed answer
 * sat in a green block under "Check the agent's chat, then Retry").
 */
export function answerHeading(q: Pick<Question, "answer" | "options">): { text: string; lead: string; label: string; /** Under it: Something else's words, or a pick's note. */ words?: string; agentWords: boolean; delivered: boolean } | null {
  const s = answerStatus(q);
  if (!q.answer || !s) return null;
  const a = { by: q.answer.by, ...givenAnswer(q, q.answer.choice, q.answer.words) };
  const other = isOther(a.choice);
  const label = other ? OTHER_LABEL : answerLabel(q, a.choice);
  const lead = a.by === "agent" ? "Answered in chat: " : "You answered ";
  // `lead` is Follow-up's words; `label` is the agent's option (Content size), or Something else, Follow-up's own.
  return { text: `${lead}${label}`, lead, label, words: a.words, agentWords: !other, delivered: s.delivered };
}
/** A brief card over questions (its decisions): the least delivered of their answers, so it never reads Answered early. */
export function briefAnswerStatus(questionIds: readonly string[], questions: readonly Pick<Question, "id" | "answer">[]): AnswerStatus | null {
  const all = questionIds.map(id => questions.find(q => q.id === id)).map(q => q ? answerStatus(q) : null).filter((s): s is AnswerStatus => !!s);
  return all.find(s => !s.delivered) ?? all[0] ?? null;
}
/** What marks a pasted or composer-sent answer in the agent's chat: answerMessage's first words. */
export const answerMarker = (id: string) => `${ANSWER_PREFIX} ${id} (`;

/**
 * Invariant 292 (a-draft-is-not-an-answer): the pick a message the developer sent carries for `q`, or null. Put in chat
 * and Copy only fill the composer or the clipboard (a draft, never recorded); the question settles when the message
 * goes. It counts when a line of the message starts with `q`'s marker (`answerMarker`) and the head still names one
 * answer: an option letter alone or with that option's own label, "Something else" with words, or a question without
 * options' words. The developer's note is read as sent (edits included), and their own words before or after the
 * answer don't matter. Another letter with a different option's label, an unknown letter, or no marker: null, the
 * question stays open and the agent decides (record_answer, invariant 280).
 */
export function chatPick(q: Pick<Question, "id" | "options">, text: string): { choice: string; words?: string } | null {
  const lines = text.split("\n");
  const at = lines.findIndex(l => l.trimStart().startsWith(answerMarker(q.id)));
  if (at < 0) return null;
  const parsed = parseAnswerMessage(lines.slice(at).join("\n"));
  if (!parsed || parsed.id !== q.id) return null;
  const words = parsed.words?.trim() || undefined;
  if (parsed.choice === OTHER_LABEL) return q.options.length && words ? { choice: OTHER, words } : null;
  if (!q.options.length) {
    const own = parsed.label ? `${parsed.choice} — ${parsed.label}` : parsed.choice;
    return own.trim() ? { choice: own.trim(), ...(words ? { words } : {}) } : null;
  }
  const option = q.options.find(o => o.letter === parsed.choice);
  if (!option || (parsed.label !== null && parsed.label !== option.label)) return null;
  return { choice: option.letter, ...(words ? { words } : {}) };
}

/**
 * Records, on each open question, the pick one of `texts` (the developer's messages to `agentId`) carries
 * (`chatPick`), as the developer's answer delivered to that agent. Returns the ids it settled (invariant 292).
 */
export function answeredInChat(questions: Question[], agentId: string, texts: readonly string[], at: string): string[] {
  const done: string[] = [];
  for (const q of questions) {
    if (!isOpen(q)) continue;
    const pick = texts.map(t => chatPick(q, t)).find(p => !!p);
    if (!pick) continue;
    // The chat has the message whole; the record keeps what an answer holds.
    const { choice, words } = storedAnswer(q, pick.choice, pick.words);
    q.answer = { choice, ...(words ? { words: words.slice(0, ANSWER_MAX) } : {}), at, by: "developer", delivery: { state: "sent", to: agentId, messageId: null, at, reason: null } };
    done.push(q.id);
  }
  return done;
}

/** Whether any of `texts` settles an open question here (`chatPick`): read on the frozen snapshot before a write. */
export const anyAnsweredInChat = (questions: readonly Question[], texts: readonly string[]) => texts.length > 0 && questions.some(q => isOpen(q) && texts.some(t => !!chatPick(q, t)));

/**
 * The one-time repair of invariant 292: an answer stored only as copied or put in the agent's message box (before
 * 2.7.0) was a draft, never sent. It is dropped, so its question reads open again. Returns the ids it reopened.
 */
export function dropUnsentAnswers(w: { questions: Question[] }): string[] {
  const done: string[] = [];
  for (const q of w.questions) {
    const s = q.answer?.delivery.state;
    if (q.answer?.by !== "developer" || (s !== "copied" && s !== "in-chat")) continue;
    q.answer = null;
    done.push(q.id);
  }
  return done;
}

/** Words as a reader compares them, before case: spacing and a closing mark don't count (one helper, invariant 1160). */
export const normWords = (x: string): string => x.trim().replace(/[.!?\u2026:;,\s]+$/u, "").replace(/\s+/g, " ");
/**
 * Whether a question only says its title again (a short needs_you decision, whose title is its question), ignoring
 * case too. Case is compared only when the rest already matches in length, so a status check that scans every question
 * still lowercases each text at most once (a-check-costs-linear-in-its-workspace).
 */
export const repeatsTitle = (question: string, title: string): boolean => {
  const q = normWords(question), t = normWords(title);
  return !!q && q.length === t.length && (q === t || q.toLowerCase() === t.toLowerCase());
};

/** What a card says under its title: nothing when the question only repeats it, and on a card that came back the reason alone then (invariant 1160). */
export const underTitle = (question: string, title: string): string => {
  const why = cameBack({ question });
  return repeatsTitle(question, title) ? "" : why && repeatsTitle(question.slice(why.length), title) ? why : question;
};

/**
 * A link the question's text already carries is not repeated under it, and the text shows that link's title instead
 * of the raw URL (`one-question-block`, invariant 206). 2026-12-02, the developer: "The artifact link is also in the
 * question and in the 'attachment'". A link written as Markdown keeps its own words; a bare URL with a labelled link
 * becomes `[label](url)`; links the text doesn't carry stay below it.
 */
export function questionText<L extends { url?: string | null; label?: string | null }>(question: string, links: readonly L[], repeats = false, /** What the text can name (an-ask-shows-its-links, `askPrs`): a PR or an issue it names is a link there, so its own chip goes. */ known: readonly Change[] = []): { text: string; below: L[] } {
  // a-question-never-repeats-its-title (invariant 1160): a question that only says its title again (`repeatsTitle`)
  // has no body under the title that heads it.
  let text = repeats ? "" : question;
  const below: L[] = [];
  for (const link of unnamedLinks(text, links, known)) {
    const url = link.url?.trim();
    if (!url || !text.includes(url)) { below.push(link); continue; }
    const label = link.label?.replace(/[[\]]/g, "").trim();
    if (!label) continue;
    // Only bare occurrences: not already a Markdown link target or text.
    text = text.replace(new RegExp(`(^|[^(\\[<])${url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![^\\s]*\\))`, "g"), (_, lead: string) => `${lead}[${label}](${url})`);
  }
  return { text, below };
}
