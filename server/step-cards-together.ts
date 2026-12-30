import { andList } from "../shared/dispatch";
import { ASSISTANT_KEY, type State, type Workspace } from "../shared/model";
import { closeAsk, isOpen, isOther, type Question } from "../shared/questions";
import { actsOf, isStepCard, RUN_AGAIN, SHELL_STEP } from "./card-acts";
import { realTimers, type Timers } from "./delivery";

/**
 * One command can wait on several cards (docs/prs.md#the-shell): each press says what the whole command still needs, so
 * an agent never runs half of it because one card said "now". `Question.together` holds which cards those are.
 */
type Cards = Pick<Workspace, "questions">;
/** open: not decided yet. allowed: the agent may run it once. done: the press did it. words: the developer wrote an answer of their own. Else why it won't be, and since when for a card that Undo can still bring back. */
type Way = { id: string; is: "open" | "allowed" | "done" | "words" } | { id: string; is: "no"; why: string; since?: string; /** The developer themselves decided it. */ theirs?: true };

/** The command's last stop: these cards are all it waits on now. `stuck`: another step in it has no card. */
export function markTogether(w: Cards, ids: readonly string[], stuck: boolean): void {
  for (const q of w.questions) if (ids.includes(q.id)) { if (ids.length > 1 || stuck) q.together = { cards: [...ids], ...(stuck ? { stuck } : {}) }; else delete q.together; }
}

function wayOf(w: Cards, id: string): Way {
  const q = w.questions.find(q => q.id === id);
  if (!q) return { id, is: "no", why: `${id} is gone` };
  if (isOpen(q)) return { id, is: "open" };
  if (!q.answer) return { id, is: "no", ...(q.closed?.dismissed ? { why: `the developer dismissed ${id}`, theirs: true as const } : { why: `${id} is closed` }), ...(q.closed ? { since: q.closed.at } : {}) };
  const act = actsOf(q).find(a => a.letter === q.answer!.choice);
  if (isOther(q.answer.choice) || (act && q.answer.words)) return { id, is: "words" };
  if (!act) return { id, is: "no", why: `the developer said no to ${id}`, theirs: true };
  if (act.state !== "spent") return { id, is: "open" };
  return act.went ? { id, is: act.args.tool === SHELL_STEP ? "allowed" : "done" } : { id, is: "no", why: nothing(id) };
}
const nothing = (id: string) => `${id} came to nothing`;
const others = (w: Cards, q: Question): Way[] => (q.together?.cards ?? []).filter(id => id !== q.id).map(id => wayOf(w, id));
/** Why the command can't run whole, or null. What the developer decided takes their own words to come up again. */
function cant(ways: readonly Way[], stuck?: boolean): string | null {
  const no = ways.filter(x => x.is === "no"), whys = [...no.map(x => x.why), ...(stuck ? ["another step in it isn't allowed"] : [])];
  return whys.length ? `Your command can't run whole: ${andList(whys)}. Run a part of it only if that is right without the rest.${no.some(x => x.theirs) ? " Don't ask for it again." : ""}` : null;
}

/**
 * What a press that went says about the command the step came from. `did`: the press did the step itself, so the command
 * goes without it; null: there is nothing to add. Remembers that the agent waits, for `LostCards`.
 */
export function commandLine(w: Cards, q: Question, did: boolean): string | null {
  const ways = others(w, q), bad = cant(ways, q.together?.stuck), of = (is: Way["is"]) => ways.filter(x => x.is === is).map(x => x.id), open = of("open"), own = of("words");
  if (bad) return bad;
  const done = [...of("done"), ...(did ? [q.id] : [])];
  // What they wrote may be a no, so only the agent that reads it knows whether the command may run.
  const read = own.length ? `The developer answered ${andList(own)} in their own words: read that first, and run your command again only if it says so${done.length ? `, without what ${andList(done)} did` : ""}.` : null;
  if (open.length) {
    q.together!.waits = true;
    if (read) return `Still waiting for ${andList(open)}. ${read}`;
    return `Still waiting for ${andList(open)}. Run your command again when ${open.length > 1 ? "those are" : "that is"} allowed too${did ? ", without this step" : ""}.`;
  }
  if (read) return read;
  if (did && ways.every(x => x.is === "done")) return null;
  return done.length ? `Run your command again now, without what ${andList(done)} did. This allows it once.` : RUN_AGAIN;
}

/** Whether an agent was told to wait for this card. */
const waitingFor = (w: Cards, id: string) => w.questions.filter(x => x.id !== id && x.together?.waits && x.together.cards.includes(id));
export const isWaitedFor = (w: Cards, id: string): boolean => waitingFor(w, id).length > 0;
/** The answer to `q` itself says that its command can't run whole, so nobody hears it twice. Null: nothing waits on it. */
function saidWith(w: Cards, q: Question, way: Way): string | null {
  const waiting = waitingFor(w, q.id);
  for (const x of waiting) delete x.together!.waits;
  return waiting.length || (q.together && q.together.cards.length > 1) ? cant([way]) : null;
}

/** Not now on a card whose command waits on others too, or null. */
export function refusedLine(w: Cards, q: Question): string | null {
  const way = isStepCard(q) && q.answer ? wayOf(w, q.id) : null;
  return way?.is === "no" ? saidWith(w, q, way) : null;
}

/** The command ran again while the press on `q` was at it: the open cards it made for that same step close, and `q` stands where they stood. The last command counts. */
export function askedAgain(w: Cards, q: Question, same: (x: Question) => boolean, how: { at: string; reason: string }): void {
  for (const x of w.questions.filter(x => x.id !== q.id && isOpen(x) && isStepCard(x) && same(x))) {
    closeAsk(x, { ...how, by: null });
    for (const y of w.questions) if (y.together?.cards.includes(x.id)) y.together.cards = [...new Set(y.together.cards.map(id => id === x.id ? q.id : id))];
    if (x.together) q.together = x.together; else delete q.together;
    delete x.together;
  }
}

/** A press that came to nothing: `next`, the card that offers it again, takes its place in the command. Without one, what the answer says. */
export function nothingCame(w: Cards, q: Question, next: Question | null): string | null {
  if (!next || !isStepCard(next)) return saidWith(w, q, { id: q.id, is: "no", why: nothing(q.id) });
  for (const x of w.questions) if (x.together?.cards.includes(q.id)) x.together.cards = x.together.cards.map(id => id === q.id ? next.id : id);
  if (q.together) { const { cards, stuck } = q.together; next.together = { cards, ...(stuck ? { stuck } : {}) }; delete q.together; }
  return null;
}

/** Longer than Remove's Undo is offered (DISMISS_UNDO_MS, client/dismiss.tsx): until then the card may come back. */
export const GONE_MS = 10_000;
type Lost = { ids: string[]; agent: string; text: string };
/** The agents that were told to wait for a card that was dismissed or closed since: nothing else would tell them. `next`: when to look again. */
export function lostCards(w: Workspace, now: number): { lost: Lost[]; next: number | null } {
  const lost: Lost[] = []; let next: number | null = null;
  if (w.archived || (!w.enable_tracking && w.id !== ASSISTANT_KEY)) return { lost, next };
  for (const q of w.questions) {
    const agent = q.askedBy ?? w.mainAgentId;
    if (!agent || !q.together?.waits) continue;
    const gone: Way[] = [];
    for (const way of others(w, q)) {
      const at = way.is === "no" && way.since ? Date.parse(way.since) + GONE_MS : 0;
      if (at > now) next = Math.min(next ?? at, at); else gone.push(way);
    }
    const text = cant(gone);
    if (!text) continue;
    // Two cards that wait for the same one: the agent hears it once.
    const same = lost.find(l => l.agent === agent && l.text === text);
    if (same) same.ids.push(q.id); else lost.push({ ids: [q.id], agent, text });
  }
  return { lost, next };
}

export type LostCardsDeps = {
  store: { snapshot(): Promise<State>; mutateWorkspace<T>(id: string, work: (w: Workspace) => T): Promise<T> };
  /** Returns once the message is kept, and takes one `key` only once (the message queue's `enqueueOnce`). */ send(m: { key: string; agent: string; workspaceId: string; text: string }): Promise<unknown>;
  /** The workspaces and the Assistant. */ holders(state: State): readonly Workspace[];
  log(line: string): void; now?: () => number; timers?: Timers;
};
/** Looks after every change of the store, whichever way a card closed, once at the worker's start, and when Undo's time is over. */
export class LostCards {
  private on = false;
  private timer: { at: number; handle: unknown } | null = null;
  constructor(private d: LostCardsDeps) {}
  private now() { return (this.d.now ?? Date.now)(); }
  private get timers() { return this.d.timers ?? realTimers; }
  async start(): Promise<void> { this.on = true; await this.look(); }
  stop(): void { this.on = false; if (this.timer) this.timers.clear(this.timer.handle); this.timer = null; }
  /** Never awaited where the store changes, since it writes. */
  async look(state?: State): Promise<void> {
    if (!this.on) return;
    try {
      const at = state ?? await this.d.store.snapshot();
      for (const w of this.d.holders(at)) {
        const { lost, next } = lostCards(w, this.now());
        if (next !== null) this.again(next);
        for (const { ids: [first] } of lost) {
          // Read again: while the one before went out, Undo may have brought this card back.
          const now = this.d.holders(await this.d.store.snapshot()).find(x => x.id === w.id), l = now && lostCards(now, this.now()).lost.find(l => l.ids[0] === first);
          if (!l) continue;
          await this.d.send({ key: `cards:${w.id}:${l.ids[0]}`, agent: l.agent, workspaceId: w.id, text: l.text });
          // Only now: a stop before this sends the same key again, which the queue takes once.
          await this.d.store.mutateWorkspace(w.id, x => { const gone = new Set(lostCards(x, this.now()).lost.filter(y => y.text === l.text).flatMap(y => y.ids)); for (const q of x.questions) if (gone.has(q.id) && l.ids.includes(q.id)) delete q.together!.waits; });
        }
      }
    } catch (error) {
      this.d.log(`an agent wasn't told yet that a card is gone: ${error instanceof Error ? error.message : String(error)}`);
      this.again(this.now() + GONE_MS);
    }
  }
  /** One timer, the soonest. One look too many finds nothing. */
  private again(at: number): void {
    if (!this.on || (this.timer && this.timer.at <= at)) return;
    if (this.timer) this.timers.clear(this.timer.handle);
    this.timer = { at, handle: this.timers.set(() => { this.timer = null; void this.look(); }, Math.max(0, at - this.now())) };
  }
}
