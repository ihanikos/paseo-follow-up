import { andList } from "../shared/dispatch";
import { ASSISTANT_KEY, type State, type Workspace } from "../shared/model";
import { isOpen, isOther, type Question } from "../shared/questions";
import { actsOf, isStepCard, RUN_AGAIN, SHELL_STEP } from "./card-acts";

/**
 * One command can wait on several cards (docs/prs.md#the-shell): each press says what the whole command still needs, so
 * an agent never runs half of it because one card said "now". `Question.together` holds which cards those are.
 */
type Cards = Pick<Workspace, "questions">;
/** open: not decided yet. allowed: the agent may run it once. done: the press did it. words: the developer wrote an answer of their own. Else why it won't be. */
type Way = { id: string; is: "open" | "allowed" | "done" | "words" } | { id: string; is: "no"; why: string };

/** The command's last stop: these cards are all it waits on now. `stuck`: another step in it has no card. */
export function markTogether(w: Cards, ids: readonly string[], stuck: boolean): void {
  for (const q of w.questions) if (ids.includes(q.id)) { if (ids.length > 1 || stuck) q.together = { cards: [...ids], ...(stuck ? { stuck } : {}) }; else delete q.together; }
}

function wayOf(w: Cards, id: string): Way {
  const q = w.questions.find(q => q.id === id);
  if (!q) return { id, is: "no", why: `${id} is gone` };
  if (isOpen(q)) return { id, is: "open" };
  if (!q.answer) return { id, is: "no", why: q.closed?.dismissed ? `the developer dismissed ${id}` : `${id} is closed` };
  const act = actsOf(q).find(a => a.letter === q.answer!.choice);
  if (isOther(q.answer.choice) || (act && q.answer.words)) return { id, is: "words" };
  if (!act) return { id, is: "no", why: `the developer said no to ${id}` };
  if (act.state !== "spent") return { id, is: "open" };
  if (act.went) return { id, is: act.args.tool === SHELL_STEP ? "allowed" : "done" };
  // A press that came to nothing has a new card, and that one counts.
  const next = w.questions.find(x => x.follows === id && isStepCard(x));
  return next ? wayOf(w, next.id) : { id, is: "no", why: `${id} came to nothing` };
}
const others = (w: Cards, q: Question): Way[] => (q.together?.cards ?? []).filter(id => id !== q.id).map(id => wayOf(w, id));
const cant = (whys: readonly string[]) => `Your command can't run whole: ${andList(whys)}. Run a part of it only if that is right without the rest.`;
const refusals = (ways: readonly Way[], stuck?: boolean) => [...ways.flatMap(x => x.is === "no" ? [x.why] : []), ...(stuck ? ["another step in it isn't allowed"] : [])];

/**
 * What a press that went says about the command the step came from. `did`: the press did the step itself, so the command
 * goes without it; null: there is nothing to add. Remembers that the agent waits, for `lostCards`.
 */
export function commandLine(w: Cards, q: Question, did: boolean): string | null {
  const ways = others(w, q), bad = refusals(ways, q.together?.stuck), open = ways.filter(x => x.is === "open").map(x => x.id);
  if (bad.length) return cant(bad);
  if (open.length) {
    q.together!.waits = true;
    return `Still waiting for ${andList(open)}. Run your command again when ${open.length > 1 ? "those are" : "that is"} allowed too${did ? ", without this step" : ""}.`;
  }
  const done = [...ways.filter(x => x.is === "done").map(x => x.id), ...(did ? [q.id] : [])];
  if (did && ways.every(x => x.is === "done")) return null;
  return done.length ? `Run your command again now, without what ${andList(done)} did. This allows it once.` : RUN_AGAIN;
}

/** Not now on a card whose command waits on others too, or null. It goes with that answer, so nobody hears it twice. */
export function refusedLine(w: Cards, q: Question): string | null {
  if (!isStepCard(q) || !q.answer || wayOf(w, q.id).is !== "no") return null;
  const waiting = w.questions.filter(x => x.id !== q.id && x.together?.waits && x.together.cards.includes(q.id));
  for (const x of waiting) delete x.together!.waits;
  return waiting.length || (q.together && q.together.cards.length > 1) ? cant(refusals([wayOf(w, q.id)])) : null;
}

/** The agents that were told to wait for a card that was dismissed or closed since: nothing else would tell them. */
export function lostCards(w: Workspace): { id: string; agent: string; text: string }[] {
  if (w.archived || (!w.enable_tracking && w.id !== ASSISTANT_KEY)) return [];
  return w.questions.flatMap(q => {
    const agent = q.askedBy ?? w.mainAgentId, bad = q.together?.waits ? refusals(others(w, q)) : [];
    return agent && bad.length ? [{ id: q.id, agent, text: cant(bad) }] : [];
  });
}

export type LostCardsDeps = {
  store: { mutateWorkspace<T>(id: string, work: (w: Workspace) => T): Promise<T> };
  /** One message under one id, so a restart in between sends it once. */ send(m: { id: string; agent: string; workspaceId: string; text: string }): void;
  /** The workspaces and the Assistant. */ holders(state: State): readonly Workspace[];
};
/** Runs after every change of the store, whichever way a card closed; never awaited there, since it writes. */
export async function tellLostCards(state: State, d: LostCardsDeps): Promise<void> {
  for (const w of d.holders(state)) for (const lost of lostCards(w)) {
    d.send({ ...lost, id: `cards:${w.id}:${lost.id}`, workspaceId: w.id });
    await d.store.mutateWorkspace(w.id, x => { const q = x.questions.find(q => q.id === lost.id); if (q?.together) delete q.together.waits; });
  }
}
