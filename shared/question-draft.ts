import { ourLine } from "./images";
import { givenAnswer } from "./questions";
/**
 * An answer in progress (`an-answer-in-progress-is-never-lost`, AGENTS.md invariant 205): what the developer picked
 * and typed on a question before Send. One draft per question, keyed by workspace and question id, read by every
 * surface that draws the question (the chat's card, the workspace view's Needs you, Home's pane, the pill, Catch up,
 * phones), so the same question shows the same pick and words everywhere and nothing goes when a surface remounts.
 *
 * `words` is the one text field (`what-you-typed-is-what-gets-sent`): Something else's answer or a lettered pick's
 * note, read through `answerDraft` (shared/questions.ts). Pure: the store lives in client/question-draft.ts.
 */
export type QuestionDraft = {
  /** The picked letter, Something else, or null. */
  choice: string | null;
  words: string;
  /** The note field is open on a lettered pick (Add note). */
  noteOpen: boolean;
  /** When the developer last changed it (ms): the newer of two copies wins. */
  at: number;
  /**
   * The brief it was last written on, as that brief's own time (the daemon's clock, ms): only for a card's brief-only
   * decisions and its Reply, so a settled card takes only drafts written on it or an older brief, never on a newer one,
   * whatever the device's clock says (a-re-sent-ask-keeps-its-draft).
   */
  on?: number;
};

/** Words are capped like the field (maxLength). */
export const DRAFT_WORDS_MAX = 2000;
/** Drafts kept on a device; the oldest go first. */
export const DRAFTS_KEPT = 100;
/**
 * A draft nobody touched for this long is dropped: its question was answered, withdrawn or removed somewhere no surface
 * of this device saw (surfaces that see a closed question drop its draft at once), so storage never grows.
 */
export const DRAFT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
export const draftExpired = (d: Pick<QuestionDraft, "at">, now: number) => now - d.at > DRAFT_MAX_AGE_MS;

/** Q numbers repeat across workspaces, so the workspace is part of the key: Q12 here never fills Q12 there. */
export const questionDraftKey = (workspaceId: string, questionId: string) => `q:${workspaceId}:${questionId}`;
/** A short, stable fingerprint of some words (djb2), so a key names what was asked without carrying it whole. */
export function wordsPrint(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = (h * 33 + text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/**
 * A brief's decision with no tracked question behind it (the chat card's brief-only decisions), scoped by the brief's
 * workspace, else its agent, like a question's. Keyed by what the decision asks, its words and its options in order, never
 * by the brief or the decision's position (a-re-sent-ask-keeps-its-draft): an agent that re-states the same decision at
 * its next turn end makes a new brief, and the draft typed on the old card is the new card's draft. A decision that asks
 * something else, or whose letters now mean other options, starts empty, so a kept pick never changes meaning.
 */
export const decisionDraftKey = (scope: string, decision: { id?: string; question: string; options: readonly { letter: string; label: string }[] }) =>
  `b:${scope}:${wordsPrint([decision.question.trim(), ...decision.options.map(o => `${o.letter}=${o.label.trim()}`)].join("\n"))}`;

/**
 * The card's own Reply (invariant 280): its words and whether its field is open, kept like a question's draft (`words`,
 * `noteOpen`; `choice` unused). Keyed by what the card asks (its questions, else its ask), never by the brief, so the
 * same ask re-sent at the next turn end keeps the reply being written.
 */
export const cardReplyKey = (scope: string, card: { kind: string; ask: string; questionIds: readonly string[] }) =>
  `r:${scope}:${card.kind}:${card.questionIds.length ? card.questionIds.join(",") : wordsPrint(card.ask.trim())}`;

/**
 * a-re-sent-ask-keeps-its-draft: which of a brief card's drafts go. A draft goes only when what it answers is over: a
 * tracked question's draft when that question was answered, withdrawn or removed (whatever the brief says), a
 * brief-only decision's or the card's Reply when the developer settled this card (answered or signed off). A brief that
 * is merely no longer the open one (superseded: the agent kept going, re-stated the ask, a newer card replaced it) drops
 * nothing: the same ask on the newer card, the view and Home share those drafts, and the ones nothing shows again go
 * after `DRAFT_MAX_AGE_MS`. Send and Cancel clear their own drafts where they happen.
 */
export function draftsToDrop<D extends { id: string }>(b: { state: string; questionIds: readonly string[]; decisions: readonly D[] }, questionEnded: (id: string) => boolean): { decisions: D[]; reply: boolean } {
  const settledHere = b.state === "answered" || b.state === "signed";
  return {
    decisions: b.decisions.filter(d => b.questionIds.includes(d.id) ? questionEnded(d.id) : settledHere),
    reply: settledHere,
  };
}

/** A draft that holds nothing is no draft: it is forgotten rather than kept. */
export const emptyDraft = (d: Pick<QuestionDraft, "choice" | "words" | "noteOpen"> | null | undefined) => !d || (!d.choice && !d.words && !d.noteOpen);

/** A change to a draft; the time is the caller's clock. `max`: its field's limit, when it isn't a question's. */
export function patchDraft(prev: QuestionDraft | undefined, patch: Partial<Omit<QuestionDraft, "at">>, at: number, max = DRAFT_WORDS_MAX): QuestionDraft {
  const next: QuestionDraft = { choice: prev?.choice ?? null, words: prev?.words ?? "", noteOpen: prev?.noteOpen ?? false, ...(prev?.on !== undefined ? { on: prev.on } : {}), ...patch, at };
  return { ...next, words: next.words.slice(0, max) };
}

/** What a question's form starts from when nothing is drafted: a failed send's payload, else the recorded answer. */
export function seedDraft(seed: { choice?: string | null; words?: string | null; /** How many images went with them, or which. */ images?: number | readonly unknown[] } | null | undefined, /** The question has no options: its answer is what was typed. */ free = !!seed?.choice && !/^(?:[A-Z]|other)$/.test(seed.choice)): Pick<QuestionDraft, "choice" | "words"> {
  if (free && seed?.choice) {
    // A long one is saved as `other` with the text in its words (storedAnswer).
    const own = givenAnswer({}, seed.choice, seed.words).choice;
    return { choice: null, words: ourLine(own, seed.images) ? "" : own };
  }
  return { choice: seed?.choice ?? null, words: ourLine(seed?.words, seed?.images) ? "" : seed?.words ?? "" };
}

/** Parses a kept draft (localStorage); anything malformed is no draft. */
export function readDraft(raw: unknown, max = DRAFT_WORDS_MAX): QuestionDraft | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (r.choice !== null && typeof r.choice !== "string") return undefined;
  if (typeof r.words !== "string" || typeof r.at !== "number") return undefined;
  return { choice: r.choice as string | null, words: r.words.slice(0, max), noteOpen: r.noteOpen === true, at: r.at, ...(typeof r.on === "number" ? { on: r.on } : {}) };
}
