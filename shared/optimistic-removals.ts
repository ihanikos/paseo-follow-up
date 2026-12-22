/**
 * Removing is instant (invariant 202, `every-remove-is-instant`). 2026-12-02, the developer: "when removing custom
 * panels, it takes a couple seconds instead of being instant". The moment the developer removes something (a shown
 * card's ⋯ → Remove, the Needs-you x on any item), the client holds it as removed (client/pending-removals.ts) and every
 * surface reads its workspaces through `withPendingRemovals`, beside the answers in flight (shared/optimistic-answers.ts):
 * the card leaves `shownCards`, the item reads dismissed exactly as the server will record it (server/dismiss.ts), so
 * the view, Home, the pill and every count agree at once and nothing moves when the server's copy lands. A refusal
 * drops the entry, so the item is back, with a one-line note saying why. Undo is the same in reverse: the item is back
 * on the click, and a refused Undo hides it again. Home's "Nobody's on it" rows, which have no workspace, use the same
 * entries under `ISSUES` (withPendingIssues).
 */
import { clipText } from "./clip-text";
import { allNeeds, dismissPrint, type NeedItem } from "./attention";
import { groupMembers, isGroupKey } from "./needs-group";
import { DISMISS_REASON } from "./questions";
import type { Workspace } from "./model";

/**
 * A removal on its way; `confirmed`: the server replied, kept only until its copy shows it. With `restore` it is the
 * removal's Undo instead: the item shows again on the click, and a shown card goes back where it stood (`card`, `index`)
 * even when the client's copy no longer lists it. A restore settles only after the server confirms it, so a copy sent
 * before the Undo never takes it away again.
 */
export type PendingRemoval = { at: number; confirmed?: boolean; restore?: Restore };
export type ShownCard = NonNullable<Workspace["shownCards"]>[number];
/** What an Undo needs to draw the item again: a card's summary and place, or a "Nobody's on it" row and its place. */
export type Restore = { card?: ShownCard; need?: { key: string }; index?: number };
/** What is removed: a shown card (`card:<id>`) or a Needs-you item, by its key (`question:Q1`, `merge:example/app#12`…). */
export const cardRemoval = (cardId: string) => `card:${cardId}`;
const cardOf = (what: string) => what.startsWith("card:") ? what.slice(5) : null;

type Q = { id: string; answer: unknown; closed: unknown };
type W = { id: string; questions: readonly Q[]; shownCards?: readonly ShownCard[]; dismissed?: Workspace["dismissed"] };
type Pending = Readonly<Record<string, PendingRemoval>>;

/** The entries under this id, by what they remove. Keys are `<workspaceId>/<what>` (client/pending-removals.ts). */
function entriesFor(id: string, pending: Pending): [string, PendingRemoval][] {
  const prefix = `${id}/`;
  const out: [string, PendingRemoval][] = [];
  // A workspace's archive hides the whole workspace (withoutArchiving), never an item in it.
  for (const k in pending) if (k.startsWith(prefix) && k.slice(prefix.length) !== ARCHIVED) out.push([k.slice(prefix.length), pending[k]!]);
  return out;
}
const isDismissedQ = (q: Q) => !!q.closed && !!(q.closed as { dismissed?: boolean }).dismissed;
/** Puts `item` back at `index` (clamped), unless the list already has it. */
function putBack<T extends { id?: string; key?: string }>(list: readonly T[], item: T, index: number | undefined, same: (x: T) => boolean): T[] {
  if (list.some(same)) return list as T[];
  const at = Math.max(0, Math.min(index ?? 0, list.length));
  return [...list.slice(0, at), item, ...list.slice(at)];
}

/**
 * The workspace as the developer's removals make it. Returns the same object when nothing applies, so caches keyed by
 * identity (memoised selectors, perSnapshot) keep working. Pure; never throws.
 */
export function withPendingRemovals<T extends W>(w: T, pending: Pending, now = Date.now()): T {
  const all = entriesFor(w.id, pending);
  if (!all.length) return w;
  let out: T = w;
  const whats = all.filter(([, p]) => !p.restore).map(([what]) => what);
  const restores = all.filter(([, p]) => p.restore);
  // Undo: the card is back where it stood, the question reopens, the item is no longer dismissed (server/dismiss.ts undoDismissItem).
  for (const [what, p] of restores) {
    const card = cardOf(what);
    if (card) { const c = p.restore!.card; if (c) { const next = putBack(out.shownCards ?? [], c, p.restore!.index, x => x.id === card); if (next !== out.shownCards) out = { ...out, shownCards: next }; } continue; }
    const q = /^question:(Q\d+)$/.exec(what)?.[1];
    if (q) { if (out.questions.some(x => x.id === q && isDismissedQ(x))) out = { ...out, questions: out.questions.map(x => x.id === q && isDismissedQ(x) ? { ...x, closed: null } : x) }; continue; }
    if (out.dismissed?.some(d => d.key === what)) out = { ...out, dismissed: out.dismissed.filter(d => d.key !== what) };
  }
  if (!whats.length) return out;
  const cards = new Set(whats.map(cardOf).filter((id): id is string => !!id));
  if (cards.size && out.shownCards?.some(c => cards.has(c.id))) out = { ...out, shownCards: out.shownCards.filter(c => !cards.has(c.id)) };
  const needs = whats.filter(x => !cardOf(x));
  if (!needs.length) return out;
  const at = new Date(now).toISOString();
  // A question's dismissal lives on the question (server/questions.ts dismissQuestion).
  const questions = new Set(needs.map(k => /^question:(Q\d+)$/.exec(k)?.[1]).filter((id): id is string => !!id));
  if (questions.size && out.questions?.some(q => questions.has(q.id) && !q.answer && !q.closed)) {
    out = { ...out, questions: out.questions.map(q => questions.has(q.id) && !q.answer && !q.closed ? { ...q, closed: { at, reason: DISMISS_REASON, by: "developer", dismissed: true } } : q) };
  }
  // Every other item: the dismissal the server records, with the item's print as it stands now.
  const rest = needs.filter(k => !/^question:Q\d+$/.test(k));
  if (rest.length) {
    let items: NeedItem[] = [];
    try { items = allNeeds(out as unknown as Workspace, now); } catch { items = []; }
    // A group's Remove hides each of its members (alike-asks-are-one-row).
    const keys = new Set(rest.flatMap(k => isGroupKey(k) ? groupMembers(items, k).map(m => m.key) : [k]));
    const add = items.filter(i => keys.has(i.key)).map(i => ({ key: i.key, print: safePrint(i, out), title: clipText(i.title, 400), at, by: "developer" }));
    if (add.length) out = { ...out, dismissed: [...(out.dismissed ?? []).filter(d => !add.some(a => a.key === d.key)), ...add] };
  }
  return out;
}
function safePrint(i: NeedItem, w: W): string { try { return dismissPrint(i, w as unknown as Workspace); } catch { return ""; } }

/**
 * Entries the server's copy has settled: the card isn't shown there, the question isn't open, the item isn't in Needs
 * you (dismissed, or gone by itself). Read from the server's copy, never the overlaid one.
 */
export function settledRemovals(w: W, pending: Pending, now = Date.now()): string[] {
  const whats = entriesFor(w.id, pending);
  if (!whats.length) return [];
  let live: Set<string> | null = null;
  // A group key settles on its members (alike-asks-are-one-row): the server dismisses them, never the group itself.
  let members: ((key: string) => string[]) | null = null;
  const keysOf = (what: string): string[] => {
    if (!isGroupKey(what)) return [what];
    if (!members) { let all: NeedItem[] = []; try { all = allNeeds(w as unknown as Workspace, now); } catch { all = []; } members = k => groupMembers(all, k).map(m => m.key); }
    return members(what);
  };
  const open = () => {
    if (live) return live;
    try {
      const all = allNeeds(w as unknown as Workspace, now);
      const dismissed = new Map((w.dismissed ?? []).map(d => [d.key, d.print]));
      live = new Set(all.filter(i => dismissed.get(i.key) !== safePrint(i, w)).map(i => i.key));
    } catch { live = new Set(); }
    return live;
  };
  return whats.filter(([what, p]) => {
    const card = cardOf(what);
    const q = /^question:(Q\d+)$/.exec(what)?.[1];
    // An Undo settles once the server confirmed it and its copy shows the item again.
    if (p.restore) {
      if (!p.confirmed) return false;
      if (card) return !!w.shownCards?.some(c => c.id === card);
      if (q) { const found = w.questions?.find(x => x.id === q); return !found || !isDismissedQ(found); }
      return !keysOf(what).some(k => w.dismissed?.some(d => d.key === k));
    }
    if (card) return !w.shownCards?.some(c => c.id === card);
    if (q) { const found = w.questions?.find(x => x.id === q); return !found || !!found.answer || !!found.closed; }
    return !keysOf(what).some(k => open().has(k));
  }).map(([what]) => `${w.id}/${what}`);
}

// ---------- "Nobody's on it": rows with no workspace ----------

/** The store's id for "Nobody's on it" rows (follow.dismiss `issue`): no workspace id looks like it. */
export const ISSUES = "~issues";

/**
 * Home's "Nobody's on it" rows as the developer's removals make them (client/home-view.ts reads the queue through this,
 * so the rows, Needs you's count and the brief line agree): a removed row is gone, an Undo puts it back where it stood.
 * The same object when nothing applies.
 */
type IssueRow = { key: string; ref?: string };
/** What a row's Remove names: its key, or its `ref` where two organizations' issues share the key. */
const issueRef = (n: IssueRow) => n.ref ?? n.key;
export function withPendingIssues<Q extends { needs: readonly IssueRow[] }>(queue: Q, pending: Pending): Q {
  const all = entriesFor(ISSUES, pending);
  if (!all.length) return queue;
  let needs = queue.needs as Q["needs"][number][];
  for (const [key, p] of all) if (p.restore?.need) needs = putBack(needs, p.restore.need as Q["needs"][number], p.restore.index, x => issueRef(x) === key);
  const gone = new Set(all.filter(([, p]) => !p.restore).map(([key]) => key));
  if (gone.size && needs.some(n => gone.has(issueRef(n)))) needs = needs.filter(n => !gone.has(issueRef(n)));
  return needs === queue.needs ? queue : { ...queue, needs };
}
/** The worker's queue settled these: a removed row is gone from it, a confirmed Undo's row is back. */
export function settledIssues(queue: { needs: readonly IssueRow[] }, pending: Pending): string[] {
  return entriesFor(ISSUES, pending).filter(([key, p]) => p.restore ? !!p.confirmed && queue.needs.some(n => issueRef(n) === key) : !queue.needs.some(n => issueRef(n) === key)).map(([key]) => `${ISSUES}/${key}`);
}

// ---------- Other plugins' Home-level rows (shared/alerts.ts) ----------

/** The store's id for other plugins' Home-level rows (follow.dismiss `alert`, by `<source>/<key>`). */
export const ALERTS = "~alerts";
type Keyed = { source: string; key: string };
const alertRef = (a: Keyed) => `${a.source}/${a.key}`;
/** The Home-level rows as the developer's removals make them; the same array when nothing applies. */
export function withPendingAlerts<A extends Keyed>(alerts: readonly A[], pending: Pending): readonly A[] {
  const all = entriesFor(ALERTS, pending);
  if (!all.length) return alerts;
  let out = alerts as A[];
  for (const [id, p] of all) if (p.restore?.need) out = putBack(out, p.restore.need as unknown as A, p.restore.index, x => alertRef(x) === id);
  const gone = new Set(all.filter(([, p]) => !p.restore).map(([id]) => id));
  if (gone.size && out.some(a => gone.has(alertRef(a)))) out = out.filter(a => !gone.has(alertRef(a)));
  return out;
}
/**
 * The worker's list settled these: a removed row it had (`before`) is gone from it, a confirmed Undo's row is back. The
 * removals are shared by every host's lists on the page, so a list that never had the row says nothing about it.
 */
export function settledAlerts(alerts: readonly Keyed[], pending: Pending, before: readonly Keyed[]): string[] {
  const has = (id: string, list = alerts) => list.some(a => alertRef(a) === id);
  return entriesFor(ALERTS, pending).filter(([id, p]) => p.restore ? !!p.confirmed && has(id) : has(id, before) && !has(id)).map(([id]) => `${ALERTS}/${id}`);
}

// ---------- Archived workspaces (an-archive-hides-the-row-at-once, invariant 1139) ----------

/**
 * What an archive removes: the whole workspace (`<workspaceId>/archive` in client/pending-removals.ts). 2026-12-21,
 * the developer: "When archiving a workspace, it takes a while to disappear from the workspace list, make it instant
 * and optimistic". Follow-up's own Archive (the row menu) puts the entry on the click, before Paseo's request; Paseo's
 * own Archive puts it when Paseo's client state drops the row (it hides the row on the click) or Paseo's descriptor
 * says `archivingAt`, whichever comes first (client/home-data.ts). Home's model reads its inputs through
 * `withoutArchiving`, so Home, the sidebar view, Catch up and every count lose the workspace in the same frame.
 */
export const ARCHIVED = "archive";
const ARCHIVE_SUFFIX = `/${ARCHIVED}`;
let idsMemo: { from: Pending; ids: ReadonlySet<string> } | null = null;
/** The workspaces an archive in flight hides. The same set for the same entries, so memoised selectors keep it. */
export function archivingIds(pending: Pending): ReadonlySet<string> {
  if (idsMemo?.from === pending) return idsMemo.ids;
  const ids = new Set<string>();
  for (const k in pending) if (k.endsWith(ARCHIVE_SUFFIX) && !pending[k]!.restore) ids.add(k.slice(0, -ARCHIVE_SUFFIX.length));
  idsMemo = { from: pending, ids };
  return ids;
}

type HomeLists = { rows: readonly { workspaceId: string | null }[]; tracked: readonly { id: string }[]; paseo: readonly { id: string }[] };
/**
 * Home's three inputs without the workspaces being archived: their agents' rows, Follow-up's record and Paseo's row.
 * The same object when nothing applies. Pure.
 */
export function withoutArchiving<I extends HomeLists>(input: I, ids: ReadonlySet<string>): I {
  if (!ids.size) return input;
  const rows = input.rows.some(r => !!r.workspaceId && ids.has(r.workspaceId)) ? input.rows.filter(r => !r.workspaceId || !ids.has(r.workspaceId)) : input.rows;
  const tracked = input.tracked.some(w => ids.has(w.id)) ? input.tracked.filter(w => !ids.has(w.id)) : input.tracked;
  const paseo = input.paseo.some(w => ids.has(w.id)) ? input.paseo.filter(w => !ids.has(w.id)) : input.paseo;
  return rows === input.rows && tracked === input.tracked && paseo === input.paseo ? input : { ...input, rows, tracked, paseo };
}

type ArchiveCopies = { rows: readonly { workspaceId: string | null }[]; tracked: readonly { id: string; archived?: boolean }[]; paseo: { get(id: string): unknown } };
const holds = (id: string, c: ArchiveCopies) => !!c.paseo.get(id) || c.tracked.some(w => w.id === id && !w.archived) || c.rows.some(r => r.workspaceId === id);

/**
 * The archives in flight these sources hold a copy of now (a raw list still has the workspace). A model remembers them
 * (useHomeModel), so only sources that had the workspace settle its archive: one host's model, whose lists never had
 * another host's workspace, never releases the merged fleet's hide. Pure.
 */
export function ownedArchives(ids: ReadonlySet<string>, copies: ArchiveCopies): Set<string> {
  const out = new Set<string>();
  for (const id of ids) if (holds(id, copies)) out.add(id);
  return out;
}

/**
 * Archives these sources' copies have settled: Paseo confirmed the archive, the sources had the workspace (`owned`),
 * and none of their copies still has it: Paseo's list, Follow-up's list (an active record) or the inbox feed (its
 * agents' rows, which apply on their own). Until then the entry keeps hiding it, so nothing flickers back.
 */
export function settledArchives(pending: Pending, copies: ArchiveCopies, owned: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const id of archivingIds(pending)) {
    const k = `${id}${ARCHIVE_SUFFIX}`;
    if (!pending[k]?.confirmed || !owned.has(id) || holds(id, copies)) continue;
    out.push(k);
  }
  return out;
}
