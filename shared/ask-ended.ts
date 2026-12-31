/**
 * Whether a question an ask points at has ended (answered, withdrawn, dismissed), read against the copy a surface
 * holds, which may be the lite list form (a-list-carries-live-work, shared/lite-list.ts). No imports: the Needs-you
 * block, the optimistic brief resolve and the brief card all read it.
 */
export type AskCopy = {
  questions?: readonly { id: string; answer?: unknown; closed?: unknown; running?: { asks?: boolean } }[];
  settledQuestions?: readonly { id: string }[];
  /** Present on a lite entry only: it carries every settled question in `settledQuestions`. */
  settled?: unknown;
};

/**
 * `copy` null: the caller has no question data (a status check over items alone), so nothing has ended.
 * A question in neither list has not arrived yet on a lite entry (a new brief's inbox row can land before the list
 * patch that carries its question), so it is open. Only a copy without link forms (an older worker's whole list,
 * or follow.get's bounded history) can have dropped a settled one, and there missing means settled.
 */
/**
 * The lite marks a copy carries (`settled`, `settledQuestions`), for a caller that hands askEnded a question list: the
 * view's first frame is the lite list copy (shared/list.ts provisionalWorkspace), so it keeps them; a read has none.
 */
export function liteMarks(copy: object): Pick<AskCopy, "settled" | "settledQuestions"> {
  const c = copy as AskCopy;
  return { ...(c.settled !== undefined ? { settled: c.settled } : {}), ...(c.settledQuestions ? { settledQuestions: c.settledQuestions } : {}) };
}

export function askEnded(copy: AskCopy | null, id: string): boolean {
  if (!copy) return false;
  const q = copy.questions?.find(x => x.id === id);
  if (q) return !!q.answer || !!q.closed;
  if (copy.settledQuestions?.some(x => x.id === id)) return true;
  return copy.settled === undefined;
}
