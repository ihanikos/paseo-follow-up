// Whose PR it is, and whether its review is the developer's to answer. The one place every "this PR needs work from our
// agent" decision reads (invariants 381-383): the repair tasks (server/tasks.ts), when one is gone
// (shared/send-decision.ts taskGone), what reads as needing a fix on Home, the Overview, the PR row and Needs you, and
// the Pull requests page's sections. A leaf: it imports only types.
import type { Snapshot } from "./model";

export type Thread = Snapshot["threads"][number];
/** What a review decision reads. Every field is optional: older snapshots and list projections lack some. */
export type ReviewFacts = {
  mine?: boolean;
  threads?: readonly Thread[];
  reviewDecision?: string;
  head?: string;
  changesRequested?: { at: string; commit: string | null; by?: string | null } | null;
  reviewers?: { requested: readonly string[] } | null;
};

/**
 * The developer opened this PR (invariant 381, `only-the-developers-pr-is-repaired`). Push rights are not ownership: a
 * branch in the repository itself counts like a fork. GitHub says `viewerDidAuthor`; GitLab compares the author with
 * the signed-in user. Unknown (a snapshot from before 2.8 or a host that didn't say who is signed in) reads as the
 * developer's, as every PR did before: the next read says.
 */
export const developersPr = (s: Pick<ReviewFacts, "mine"> | null | undefined): boolean => s?.mine !== false;
/** The PR is known to be someone else's (the opposite of `developersPr`, unknown excluded). */
export const someoneElses = (s: Pick<ReviewFacts, "mine"> | null | undefined): boolean => s?.mine === false;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** The developer asked this reviewer to review again (GitHub lists them as requested once more). */
export const reRequested = (s: Pick<ReviewFacts, "reviewers">, login: string | null | undefined): boolean =>
  !!login && !!s.reviewers?.requested.some(r => same(r, login));

/**
 * A thread asks the developer's agent for something (invariant 382, `own-comments-are-never-fix-work`): someone else
 * started it, its newest comment isn't the developer's (a reply hands it back to the reviewer), and its reviewer hasn't
 * been asked to review again. A thread from an older snapshot (no author known) still asks: unknown is not off.
 */
export const threadAsks = (s: Pick<ReviewFacts, "reviewers">, t: Thread): boolean =>
  !t.own && !t.answered && !t.held && !reRequested(s, t.by);
/**
 * a-prepared-answer-is-no-repair: an agent's answers on this PR wait for the developer's press (server/pr-answers.ts), so
 * its review is theirs now: no agent is sent there again, and it isn't done either.
 */
export const answersWait = (s: ReviewFacts): boolean => developersPr(s) && !!s.threads?.some(t => t.held);
/** The open threads that are fix work for the developer's agent: none on someone else's PR. */
export const threadsToFix = (s: ReviewFacts): Thread[] =>
  developersPr(s) ? (s.threads ?? []).filter(t => threadAsks(s, t)) : [];

/** The head is a commit after the one the newest change request reviewed (invariant 305). */
export const pushedSinceReview = (s: Pick<ReviewFacts, "head" | "changesRequested">): boolean =>
  !!s.changesRequested?.commit && !!s.head && s.head !== s.changesRequested.commit;

/**
 * How the developer answered the standing change request, or null while it is still theirs to fix (invariant 383,
 * `an-answered-change-request-waits-on-the-reviewer`). From what the forge exposes, in this order:
 * - "pushed": the head is past the commit the change request reviewed (GitHub only: GitLab's merge request doesn't say
 *   which commit a review was on);
 * - "re-requested": the developer asked that reviewer to review again (GitLab clears its own requested-changes state on
 *   a re-request, so there it shows as no change request at all);
 * - "replied": every open thread of that reviewer has the developer's reply last. When the forge doesn't say who asked
 *   for changes (GitLab, older snapshots), every open thread someone else started, with at least one. At least one of
 *   those replies was written after the change request: replies to an earlier one don't answer it. A time the forge
 *   didn't give counts as after, as before 2026-12-28.
 * The other two need no time: a push is measured from the newest request's commit, and GitHub takes a re-request back
 * when that reviewer reviews again.
 */
export type Answer = "pushed" | "re-requested" | "replied";
export function changeRequestAnswer(s: ReviewFacts): Answer | null {
  if (pushedSinceReview(s)) return "pushed";
  const by = s.changesRequested?.by ?? null;
  if (by && reRequested(s, by)) return "re-requested";
  return repliedLast(s) && !onlyOlderReplies(s) ? "replied" : null;
}
/** The open threads of whoever asked for the changes, or of everyone else when the forge doesn't say who. */
const askersThreads = (s: ReviewFacts): Thread[] => { const by = s.changesRequested?.by; return (s.threads ?? []).filter(t => by ? !!t.by && same(t.by, by) : !t.own); };
/** Answers to whoever asked for the changes wait for the developer's press. Nobody knows who asked: to everyone else's open threads. */
const requestHeld = (s: ReviewFacts): boolean => { const theirs = askersThreads(s); return s.changesRequested?.by ? theirs.some(t => t.held) : theirs.length > 0 && theirs.every(t => t.held); };
const repliedLast = (s: ReviewFacts): boolean => { const theirs = askersThreads(s); return theirs.length > 0 && theirs.every(t => t.answered); };
/** Every thread has the developer's reply last, and each of those was written before the change request that stands now. */
export function onlyOlderReplies(s: ReviewFacts): boolean {
  const asked = Date.parse(s.changesRequested?.at ?? "");
  return repliedLast(s) && askersThreads(s).every(t => Date.parse(t.answeredAt ?? "") < asked);
}

/**
 * The review asks the developer's agent for something: an open thread to fix, or a change request the developer hasn't
 * answered. Never on someone else's PR.
 */
export const reviewAsks = (s: ReviewFacts): boolean =>
  developersPr(s) && (threadsToFix(s).length > 0 || s.reviewDecision === "CHANGES_REQUESTED" && !requestHeld(s) && !changeRequestAnswer(s));

/**
 * The developer's PR has review left open that waits on the reviewer, not on them: threads all answered and a change
 * request answered. The reviewer's login when it is known, "" when not; null when nothing waits on a reviewer (or the
 * review still asks for a fix).
 */
export function waitsOnReviewer(s: ReviewFacts): string | null {
  if (!developersPr(s) || reviewAsks(s) || answersWait(s)) return null;
  const changes = s.reviewDecision === "CHANGES_REQUESTED";
  const open = (s.threads ?? []).filter(t => !t.own);
  if (!changes && !open.length) return null;
  return (changes ? s.changesRequested?.by : null) ?? open.find(t => t.by)?.by ?? "";
}
/** "Waiting on dana" (or "Waiting on the reviewer"), the words a PR row says for `waitsOnReviewer`. */
export const waitingOnWords = (login: string) => `Waiting on ${login || "the reviewer"}`;
/**
 * The open threads a PR summary counts as something to do: the ones its agent fixes on the developer's PR; on someone
 * else's PR every open one (they are its author's, shown as facts, never sent to an agent).
 */
export const threadsToCount = (s: ReviewFacts): readonly Thread[] => someoneElses(s) ? s.threads ?? [] : (s.threads ?? []).filter(t => t.held || threadAsks(s, t));
