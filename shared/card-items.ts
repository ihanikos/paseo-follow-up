/**
 * a-card-stays-until-its-last-item-is-settled: which items a chat's Needs you card holds, and the one line each settled
 * one leaves in its place. The card is the agent's ask (its brief) with the other items beside it. 2026-12-22, the
 * developer dismissed the first of two items and the card collapsed to that item's line; the second, still open, was gone.
 *
 * What a card holds never depends on when a page loaded: while the brief is open, everything in the agent's Needs you;
 * once it closes, the keys the server recorded at that moment (`Brief.beside`), so an item that arrives later belongs
 * to the agent's next card and an old card never opens again for it.
 */
import { allNeeds, runningItems, ungroupedNeeds, type NeedItem } from "./attention";
import { answeredOutcome, type Brief, type BriefDecision } from "./brief";
import type { ListWorkspace as Workspace } from "./list";
import { groupNeeds, memberItems } from "./needs-group";
import { isArchivedAsk, isDoneOnly } from "./questions";
import { prState } from "./finished";
import { keepInPlace } from "./keep-in-place";

/** What a card's items are read against. `keys` null: its brief is open, so it holds every item, those settled since `at` as lines. */
export type CardScope = Pick<Brief, "at" | "questionIds"> & { keys: readonly string[] | null };

/** A contributor's chat holds only that agent's own items; the main agent's (or no agent) holds the workspace's. */
export const ownNeed = (w: Pick<Workspace, "mainAgentId">, agentId: string | null | undefined) => (i: NeedItem): boolean =>
  !agentId || agentId === w.mainAgentId || ("agentId" in i && i.agentId === agentId);

/** Whether a card that recorded `keys` holds this item. A failed answer's row goes with its question. */
export const cardHolds = (keys: readonly string[] | null, key: string): boolean =>
  !keys || keys.includes(key) || keys.includes(key.replace(/^answer:/, "question:"));

/** An item settled at `at` is one of this card's. */
const settledHere = (card: CardScope, key: string, at: string | null | undefined): boolean =>
  card.keys ? cardHolds(card.keys, key) : !!at && Date.parse(at) >= Date.parse(card.at);

/** One settled item of a card: its line, and when it was settled (unknown: no time). */
export type SettledItem = { id: string; line: string; at?: string | null; done?: boolean };

/** The card's settled questions, a lite copy's (`settledQuestions`) too. */
export function settledQuestions(w: Workspace, agentId: string | null, card: CardScope): SettledItem[] {
  if (agentId && agentId !== w.mainAgentId) return [];
  return [...w.questions, ...w.settledQuestions ?? []].flatMap(q => {
    const { answer, closed } = q, at = answer?.at ?? closed?.at;
    if (!answer && !closed || !card.questionIds.includes(q.id) && !settledHere(card, `question:${q.id}`, at)) return [];
    const outcome = answer ? "need" in q && isDoneOnly(q) ? "Done" : answeredOutcome([{ id: q.id, options: q.options, chosen: answer.choice, words: answer.words ?? null } as BriefDecision]) : closed!.dismissed ? "Removed" : isArchivedAsk({ closed: closed as never }) ? "Workspace archived" : "Withdrawn";
    return [{ id: q.id, line: `${outcome} · ${q.title}`, at, done: !!answer }];
  });
}

/** When each of the card's dismissed rows was dismissed. */
const dismissedAt = (w: Workspace, card: CardScope) => new Map((w.dismissed ?? []).filter(d => settledHere(card, d.key, d.at)).map(d => [d.key, d.at]));

/**
 * The card's rows one by one, in Needs you's order: the `open` ones and the settled ones, each where it stood. A row that
 * ends without a dismissal is settled only when the workspace proves it: a Merge whose PR is merged, which stays from
 * what this page drew last (`prev`). Any other way out (a new commit, a red check, a closed PR, an alert its source took
 * back, a secret's row, whose outcome the workspace doesn't carry) proves nothing, so the row leaves without a line.
 */
export function cardRows(prev: readonly NeedItem[], w: Workspace, card: CardScope, open: readonly NeedItem[], own: (i: NeedItem) => boolean, now: number): NeedItem[] {
  const all = allNeeds(w, now), at = dismissedAt(w, card);
  const has = (list: readonly NeedItem[], key: string) => list.some(i => i.key === key);
  const next = all.filter(i => i.kind !== "question" && (has(open, i.key) || at.has(i.key) && own(i)));
  const merged = (key: string) => w.prs.some(p => `merge:${p.key}` === key && prState(p) === "MERGED");
  return keepInPlace(prev, next, i => i.key, key => has(open, key) || merged(key));
}

/** The lines of a card's settled rows, alike ones as one (alike-asks-are-one-row), by the row each stands for. */
export function settledRows(w: Workspace, card: CardScope, rows: readonly NeedItem[]): Map<NeedItem, SettledItem> {
  const dismissed = dismissedAt(w, card);
  return new Map(groupNeeds(rows).map(i => { const at = dismissed.get(memberItems([i])[0]!.key); return [i, { id: `settled:${i.key}`, line: `${at ? "Removed" : "Done"} · ${i.title}`, at, done: !at }]; }));
}

/** Every item of the card as its brief closes, open, with a command that runs, or already settled (an Undo brings one back): `Brief.beside`. */
export function cardItemKeys(w: Workspace, agentId: string, brief: Pick<Brief, "at" | "questionIds">, now: number): string[] {
  const card = { at: brief.at, questionIds: brief.questionIds, keys: null }, own = ownNeed(w, agentId);
  const open = ungroupedNeeds(w, now).filter(own);
  return [...new Set([...open, ...runningItems(w).filter(own), ...cardRows([], w, card, open, own, now)].map(i => i.key).concat(settledQuestions(w, agentId, card).map(q => `question:${q.id}`)))].slice(0, 50);
}

/** Where a question stands on its card: the ones the brief asks first, in its order, then the rest as they were asked. */
export const questionRank = (card: Pick<Brief, "questionIds">, id: string): number => {
  const at = card.questionIds.indexOf(id);
  return at < 0 ? Number(id.slice(1)) : at - 99;
};

/** `open`, in its order, with each settled one back in its place by rank. */
export function placeSettled<T>(open: readonly T[], settled: readonly T[], rank: (x: T) => number): T[] {
  const out = [...open];
  for (const s of settled) { const i = out.findIndex(x => rank(x) > rank(s)); out.splice(i < 0 ? out.length : i, 0, s); }
  return out;
}
