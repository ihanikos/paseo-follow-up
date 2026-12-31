import { z } from "zod";
import type { Brief } from "./brief";
import { finishedTask } from "./finished";
import { forgeOf, parsePrKey } from "./forge";
import { lazySchema } from "./lazy-schema";
import type { Workspace } from "./model";
import { judgeAsk, namedPrs, type AnsweredAsk, type AskRule, type OpenAsk, type PrFact } from "./outdated-asks";
import { deferredNow, isOpen, type Question, type Quiet } from "./questions";

/**
 * Asks Follow-up closes because what they asked for happened (docs/needs-you.md "No outdated asks";
 * `an-ask-closes-only-on-a-fact`). `judgeAsk` (shared/outdated-asks.ts) decides; this collects the open asks, plans the
 * closes and keeps their list. Pure: the worker (server/outdated-asks.ts) reads the PRs, writes the closes and the log.
 */
/** How long a close is listed, with its Undo. */
export const CLOSED_LISTED_MS = 7 * 86_400_000;
/** An ask brought back is remembered this long after it was last seen open: one missing from a pass is still never closed again. */
export const UNDONE_KEPT_MS = 90 * 86_400_000;
/** A PR that was open when read is read again after this; a merged or closed one never. */
export const PR_REREAD_MS = 86_400_000;

const readSchema = lazySchema(() => z.object({ state: z.enum(["OPEN", "MERGED", "CLOSED", "MISSING"]), endedAt: z.string().nullable(), openedAt: z.string().nullable(), title: z.string().nullish(), readAt: z.number() }));
export type PrRead = z.infer<typeof readSchema>;
const closeSchema = lazySchema(() => z.object({
  id: z.string(), workspaceId: z.string().nullable(), agentId: z.string().nullable(), questionId: z.string().nullable(), briefId: z.string().nullable(),
  title: z.string(), rule: z.string(), reason: z.string(), at: z.string(),
}));
export type AskClose = z.infer<typeof closeSchema>;
export const outdatedBookSchema = lazySchema(() => z.object({
  version: z.literal(1),
  /** Each PR an open ask names, by lower-case key, as it was read. */
  prs: z.record(z.string(), readSchema),
  /** What Follow-up closed in the last week. */
  closes: z.array(closeSchema),
  /** Asks the developer brought back, by id: never closed again. When it was, or was last seen open (UNDONE_KEPT_MS). */
  undone: z.record(z.string(), z.string()),
  /** Asks the developer said Keep to in Still needed?, by id and when: back in Needs you for another period. */
  kept: z.record(z.string(), z.string()).default({}),
  /** Asks to ask "still needed?" about, by id, with what is known. */
  old: z.record(z.string(), z.string()),
  /** What the log last said of each ask, so it says it once. */
  said: z.record(z.string(), z.string()),
}));
export type OutdatedBook = z.infer<typeof outdatedBookSchema>;
export const emptyOutdatedBook = (): OutdatedBook => ({ version: 1, prs: {}, closes: [], undone: {}, kept: {}, old: {}, said: {} });

/** An agent's open card in Needs you, as the inbox holds it. */
export type AskCard = { agentId: string; loaded: boolean; brief: Brief };
export type FoundAsk = OpenAsk & Pick<AskClose, "workspaceId" | "agentId" | "questionId" | "briefId"> & {
  /** The developer put it off (Later): it never moves by age meanwhile. */
  later: boolean;
  /** The task it is about; `mirror`: it is that blocked task's own question, which closes with the task and never alone. */
  taskId: string | null; mirror: boolean;
  /** Still needed? asks about it now. */
  quiet: boolean;
};
/** Still needed? takes an ask over, or gives it back (`quiet` null): what the worker writes on the question or the card. */
export type AskMark = Pick<AskClose, "id" | "workspaceId" | "agentId" | "questionId" | "briefId"> & { quiet: Quiet | null };
/** An ask's id in its parts: `<workspace>/Q1` or `card:<agent>/<brief>`. */
export function askOfId(id: string): Pick<AskClose, "id" | "workspaceId" | "agentId" | "questionId" | "briefId"> {
  const card = id.startsWith("card:"), at = card ? id.indexOf("/") : id.lastIndexOf("/"), whose = id.slice(card ? 5 : 0, at), which = id.slice(at + 1);
  return card ? { id, workspaceId: null, agentId: whose, questionId: null, briefId: which } : { id, workspaceId: whose, agentId: null, questionId: which, briefId: null };
}

const text = (list: readonly (string | null | undefined)[]) => list.filter((x): x is string => !!x?.trim());
const reposOf = (w: Workspace | undefined) => [...new Set(text([...(w?.prs ?? []).map(p => p.repo), w?.repo]).map(r => r.toLowerCase()))];
const heldOf = (w: Workspace | undefined, running: ReadonlySet<string>): OpenAsk["held"] => w?.important ? "important" : w && (w.runtimeBusy || running.has(w.id)) ? "running" : null;
const linkOf = (l: { pr?: string | null; url?: string | null; path?: string | null; card?: string | null }) => text([l.pr, l.url, l.path, l.card]).slice(0, 1);
/** The pull requests a step's card is about (server/pr-steps-gate.ts); undefined for any other question. */
const stepOf = (q: Question): string[] | undefined => {
  const items = (q.acts ?? []).flatMap(a => { const act = a as { tool?: unknown; items?: { key?: unknown }[] } | null; return act?.tool === "pr_step" ? act.items ?? [] : []; });
  return items.length ? text(items.map(i => typeof i.key === "string" && parsePrKey(i.key) ? i.key : null)) : undefined;
};
const questionWords = (q: Question) => ({ title: q.title, body: text([q.question, q.background, q.big, q.text, ...q.options.map(o => o.consequence)]), options: q.options.map(o => o.label), links: [...q.links.flatMap(linkOf), ...(q.prKey ? [q.prKey] : [])] });

/**
 * Every open ask Follow-up may close or ask about again: the questions of followed workspaces and the agents' cards. Left
 * out, since something else settles them: a card whose decisions are questions (they are here themselves) and an
 * archived workspace's (settleArchivedAsks, flagFate). `later`: the agents in Later, whose asks wait with them.
 */
export function openAsks(workspaces: readonly Workspace[], cards: readonly AskCard[], loaded: (agentId: string) => boolean, running: ReadonlySet<string>, later: ReadonlySet<string> = new Set(), now = Date.now()): FoundAsk[] {
  const out: FoundAsk[] = [];
  const byId = new Map(workspaces.map(w => [w.id, w]));
  for (const w of workspaces) {
    if (!w.enable_tracking || w.archived) continue;
    const off = !!w.snooze && (w.snooze.until === "next-event" || Date.parse(w.snooze.until) > now) || later.has(w.mainAgentId ?? "");
    for (const q of w.questions) {
      if (!isOpen(q)) continue;
      const task = q.taskId ? w.obligations.find(o => o.id === q.taskId) : undefined;
      const asker = q.askedBy ?? w.mainAgentId;
      out.push({ id: `${w.id}/${q.id}`, workspaceId: w.id, agentId: asker ?? null, questionId: q.id, briefId: null, kind: "question", ...questionWords(q), step: stepOf(q), askedAt: q.askedAt,
        agentLoaded: !!asker && loaded(asker), held: heldOf(w, running), repos: reposOf(w), archived: false,
        later: off || later.has(asker ?? "") || deferredNow(q, now), taskId: q.taskId ?? null, mirror: q.taskRevision != null, quiet: !!q.quiet,
        // A task marked done may leave its question standing ("then which name?"); one dropped as not needed takes it along.
        taskDropped: !!task && finishedTask(task) && task.status === "waived" });
    }
  }
  for (const { agentId, loaded: up, brief: b } of cards) {
    if (b.state !== "open" || b.source !== "agent" || !b.flagged || b.questionIds.length || (b.kind !== "action" && b.kind !== "review" && b.kind !== "decision")) continue;
    const w = b.workspaceId ? byId.get(b.workspaceId) : undefined;
    if (w?.archived) continue;
    out.push({ id: `card:${agentId}/${b.id}`, workspaceId: b.workspaceId, agentId, questionId: null, briefId: b.id, kind: b.kind, title: b.ask,
      body: text([b.context, b.command, b.text, ...b.decisions.flatMap(d => [d.question, ...d.options.map(o => o.consequence)])]), options: b.decisions.flatMap(d => d.options.map(o => o.label)),
      links: b.links.flatMap(linkOf), askedAt: b.askedAt ?? b.at, agentLoaded: up, held: heldOf(w, running), repos: reposOf(w), archived: false, taskDropped: false,
      later: later.has(agentId), taskId: null, mirror: false, quiet: !!b.quiet });
  }
  return out;
}

/** The questions the developer answered, in every workspace. */
export const answeredAsks = (workspaces: readonly Workspace[]): AnsweredAsk[] => workspaces.flatMap(w => w.questions.flatMap(q => q.answer
  ? [{ id: `${w.id}/${q.id}`, name: `${q.id} in ${w.title}`, ...questionWords(q), answeredAt: q.answer.at, byDeveloper: q.answer.by === "developer" }] : []));

/** The PRs to read now: named by an open ask, on GitHub, not known to be open from the workspace that tracks them, and not read before or open a day ago. */
export function prsToRead(asks: readonly FoundAsk[], book: OutdatedBook, trackedOpen: ReadonlySet<string>, now: number, max = 50): string[] {
  const keys = new Set(asks.filter(a => !a.mirror && !book.undone[a.id]).flatMap(a => namedPrs(a).keys));
  return [...keys].filter(k => {
    const repo = parsePrKey(k)?.repo; if (!repo || forgeOf(repo) !== "github" || trackedOpen.has(k)) return false;
    const had = book.prs[k]; return !had || had.state !== "MERGED" && now - had.readAt >= PR_REREAD_MS;
  }).slice(0, max);
}

export type AskLine = { at: string; event: "close" | "would-close" | "old" | "would-ask" | "kept" | "undone" | "keep"; id: string; rule: AskRule | "undo" | "keep"; reason: string; doubt?: true };

/**
 * One pass over the open asks: what closes, what moves to Still needed? or back (`marks`, only what changed; none stays
 * moved in a dry run), and a log line for each verdict that is new. `quietTasks` (`<workspace>/<task>`): the old tasks, so
 * a blocked task's own question moves with its task. A card made of questions moves with all of them or not at all.
 */
export function planOutdated(asks: readonly FoundAsk[], answered: readonly AnsweredAsk[], prior: OutdatedBook, trackedOpen: ReadonlySet<string>, o: { now: number; quietDays: number | null; dryRun: boolean; quietTasks?: ReadonlySet<string>; /** The row is hidden for its two weeks: no ask leaves Needs you for it, and those in it stay. */ hidden?: boolean; cards?: readonly AskCard[] }): { book: OutdatedBook; closes: AskClose[]; marks: AskMark[]; lines: AskLine[]; /** Why something it names is over and that doesn't settle the ask, by ask. */ doubts: ReadonlyMap<string, string> } {
  const at = new Date(o.now).toISOString();
  const open = new Set(asks.map(a => a.id));
  const named = new Set(asks.filter(a => !a.mirror).flatMap(a => namedPrs(a).keys));
  const prs = new Map<string, PrFact>();
  for (const k of named) { const r = prior.prs[k]; if (trackedOpen.has(k)) prs.set(k, { state: "OPEN", endedAt: null, openedAt: null }); else if (r && r.state !== "MISSING") prs.set(k, { state: r.state, endedAt: r.endedAt, openedAt: r.openedAt, title: r.title, ...(r.state === "CLOSED" && r.readAt !== o.now ? { stale: true as const } : {}) }); }
  // One that is open again was brought back, wherever its Undo was pressed.
  const back = prior.closes.filter(c => open.has(c.id));
  // Kept whether or not this pass sees the ask: a short list, or a workspace unfollowed for a while, must not close it again.
  const undone = Object.fromEntries(Object.entries({ ...prior.undone, ...Object.fromEntries(back.map(c => [c.id, at])) }).flatMap(([id, was]) => {
    const age = o.now - Date.parse(was);
    return open.has(id) ? [[id, age >= 86_400_000 ? at : was]] : age < UNDONE_KEPT_MS ? [[id, was]] : [];
  }));
  const book: OutdatedBook = { version: 1, prs: Object.fromEntries(Object.entries(prior.prs).filter(([k]) => named.has(k))), undone, old: {}, said: {},
    // As with an Undo, whether or not this pass sees the ask.
    kept: Object.fromEntries(Object.entries(prior.kept).filter(([, was]) => o.now - Date.parse(was) < UNDONE_KEPT_MS)),
    closes: prior.closes.filter(c => !open.has(c.id) && o.now - Date.parse(c.at) < CLOSED_LISTED_MS) };
  const closes: AskClose[] = [], marks: AskMark[] = [], lines: AskLine[] = back.map(c => ({ at, event: "undone", id: c.id, rule: "undo", reason: c.reason }));
  const verdicts = new Map(asks.map(a => [a.id, judgeAsk(a, { now: o.now, prs, answered, quietDays: o.quietDays })]));
  const old = new Set(asks.filter(a => verdicts.get(a.id)!.verdict === "still-needed" && !a.later && (!o.hidden || a.quiet) && o.quietDays !== null && !(o.now - Date.parse(book.kept[a.id] ?? "") < o.quietDays * 86_400_000)
    && (!a.mirror || !!o.quietTasks?.has(`${a.workspaceId}/${a.taskId}`))).map(a => a.id));
  // One card's questions move together, or its card would show the moved one a second time.
  const asked = (o.cards ?? []).filter(c => c.brief.state === "open" && c.brief.questionIds.length).map(c => ({ ...c, ids: c.brief.questionIds.map(q => `${c.brief.workspaceId}/${q}`).filter(id => open.has(id)) }));
  for (let again = true; again;) { again = false; for (const { ids } of asked) if (!ids.every(id => old.has(id))) for (const id of ids) again = old.delete(id) || again; }
  for (const a of asks) {
    const v = verdicts.get(a.id)!, moves = old.has(a.id);
    const settled = v.verdict === "close" && !undone[a.id] && !a.mirror;
    if (settled && !o.dryRun) closes.push({ id: a.id, workspaceId: a.workspaceId, agentId: a.agentId, questionId: a.questionId, briefId: a.briefId, title: a.title, rule: v.rule, reason: v.reason, at });
    if (moves) book.old[a.id] = v.reason;
    if ((moves && !o.dryRun) !== a.quiet) marks.push({ id: a.id, workspaceId: a.workspaceId, agentId: a.agentId, questionId: a.questionId, briefId: a.briefId, quiet: a.quiet ? null : { at, ...(v.doubt ? { why: v.reason } : {}) } });
    if (a.mirror && !moves) continue;
    const event = settled ? o.dryRun ? "would-close" : "close" : moves ? o.dryRun ? "would-ask" : "old" : "kept";
    const said = `${event}:${v.rule}`; book.said[a.id] = said;
    if (prior.said[a.id] !== said) lines.push({ at, event, id: a.id, rule: v.rule, reason: v.reason, ...(v.doubt ? { doubt: true } : {}) });
  }
  for (const { agentId, brief: b, ids } of asked) {
    const quiet = !o.dryRun && ids.length > 0 && ids.every(id => old.has(id));
    if (quiet !== !!b.quiet) marks.push({ id: `card:${agentId}/${b.id}`, workspaceId: b.workspaceId, agentId, questionId: null, briefId: b.id, quiet: quiet ? { at } : null });
  }
  return { book, closes, marks, lines, doubts: new Map([...verdicts].flatMap(([id, v]) => v.doubt ? [[id, v.reason] as const] : [])) };
}
