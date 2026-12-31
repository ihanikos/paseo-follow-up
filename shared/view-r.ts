import { SPLIT_FIELDS } from "./split";
import { sendAsk, stackOrder, type NeedItem } from "./attention";
import { prTone, type PrTone } from "./pr-tone";
import type { Pr, Workspace } from "./model";
import { subagentsOf, type InboxRow, type SubagentCounts } from "./inbox";
import { workspaceNow, type NowRow } from "./now";
import { rowChips, type RowChips } from "./row-chips";
import { needsYouBlock, type BlockBrief } from "./needs-block";
import type { AskCopy } from "./ask-ended";
import { briefKey, flagAt, flagHeadline, isNewsOnly, HEADLINE_ICON, HEADLINE_TONE, HEADLINE_WORD, rowWord, workspaceHeadline, type HeadlineKey, type HeadlineTone } from "./headline";
import type { BriefKind } from "./brief";
import type { Question } from "./questions";
import { ANSWERED_TASK } from "./task-status";
import { finishedAgent, finishedPr, finishedTask, prState } from "./finished";
import type { LinkedViewItem } from "./linked";
import type { SpecSource } from "./spec";
import type { ContextRequest } from "./catch-up";
import { unreadAnswers } from "./your-questions";
import { shownTone } from "./overview-waits";
import { foldedPr, notDeployedWords } from "./presentation";
import { mainClosed } from "./main-closed";
import { changeNoun, forgeOf, prRef, refOf } from "./forge";

/**
 * The new workspace view's pure parts (client/view-r.tsx, invariants 220-223): the index's section order, what a
 * folded section header says, how PRs group into rows, and which key does what. The client draws; this decides.
 */

export type IndexSection = "goal" | "needs" | "resources" | "cards" | "agents" | "prs" | "tasks";

/**
 * The index's sections in one order on every surface (invariant 272, what-you-reach-for-first): what the developer
 * reaches for first, the machinery last. Needs you on top, the goal under it, then the resources (specs, docs, sites,
 * artifacts), then the cards; Agents, Pull requests and Tasks are the deep dive and start folded (`MACHINERY`). The
 * order isn't sortable: one good default, the same in the tab, the side panel's dock and on a phone.
 */
export const INDEX_ORDER: readonly IndexSection[] = ["needs", "goal", "resources", "cards", "agents", "prs", "tasks"];
export const indexSections = (): IndexSection[] => [...INDEX_ORDER];
/** The deep-dive sections: folded until the developer opens one (per device), their header keeping count and state. */
export const MACHINERY: readonly IndexSection[] = ["agents", "prs", "tasks"];
export const startsOpen = (s: IndexSection) => !MACHINERY.includes(s);

/**
 * One resources section (invariant 273, one-resources-section): what was pinned (an agent's link_item, the
 * developer's Add or Pin, a spec an agent or the developer set) as rows, as many as there are; what Follow-up only
 * found (links seen in the work, artifacts published, a spec it detected) behind one "N more found" row. A detected
 * spec is a row only while nothing is pinned. Pinned rows: the spec first, then in the order they were pinned.
 */
export type ResourceItem = Pick<LinkedViewItem, "key" | "origin" | "spec" | "firstSeen" | "lastSeen"> & Partial<Pick<LinkedViewItem, "statusTone">>;
export const pinnedItem = (i: ResourceItem, specSource: SpecSource | null | undefined) => i.origin === "registered" || i.origin === "manual" || (i.spec && !!specSource && specSource !== "detected");
export function resourceRows<T extends ResourceItem>(items: readonly T[], specSource: SpecSource | null | undefined): { pinned: T[]; found: T[]; detectedSpec: T | null } {
  const pinned = items.filter(i => pinnedItem(i, specSource)).map((i, n) => [i, n] as const)
    .sort((a, b) => Number(b[0].spec) - Number(a[0].spec) || a[0].firstSeen.localeCompare(b[0].firstSeen) || a[1] - b[1]).map(x => x[0]);
  const rest = items.filter(i => !pinned.includes(i));
  const detected = pinned.length ? null : rest.find(i => i.spec) ?? null;
  const found = rest.filter(i => i !== detected).sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
  return { pinned: detected ? [detected] : pinned, found, detectedSpec: detected };
}
/** "3 more found" (or "3 found" when nothing is pinned): the found links' one row. */
export const foundWords = (n: number, pinned: number) => `${n} ${pinned ? "more " : ""}found`;

/** A section header's count and the most urgent thing in it, in words, for when it is folded. */
/** `count` is what isn't settled (invariant 271); `all` everything, settled included, when that is more. */
export type SectionSummary = { count: number; state: string | null; tone: "danger" | "warning" | "plain"; all?: number };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const STATE_RANK: PrTone[] = ["danger", "warning", "pending", "draft", "approved", "unknown", "merged", "closed"];

/**
 * Needs you, one entry per index row (invariant 224, one-needs-you-count): the tool asks as one row, then the asks and
 * rows of the workspace's one Needs you block (shared/needs-block.ts needsYouBlock). A brief that points at an open
 * question folds into that question's row (invariant 79, one ask, one item), so a decision brief and its own question
 * are one row, as in the panel's block. Every Needs-you number in the view (the section header open and folded, the
 * header's "N need you", the overview's "N things need you") is needsCount of this list, so they always agree, and
 * they equal the block's own count.
 * `brief`: the main agent's open brief this surface shows (true: one with no question and no kind), or null.
 */
export type NeedEntry = { kind: "permissions"; count: number } | { kind: "brief"; briefKind: BriefKind | null }
  | { kind: "item"; item: NeedItem; /** This row carries Follow-up's own PR brief's words: the Send or reviewers row it folded into. Never a question (one-needs-you-item-per-ask). */ withBrief?: boolean }
  /** An answer to the developer's own question they haven't opened (Your questions; Home's ANSWER_TIER row): last, never a blocker. */
  | { kind: "answer"; id: string; ask: string };
export type EntriesExtra = { permissions: number; brief: BlockBrief | boolean | null; questions?: readonly (Pick<Question, "id" | "answer" | "closed" | "running"> & { taskId?: string | null })[];
  /** The copy's lite marks (liteMarks): on the view's first frame a brief's question in neither list is on its way. */
  lite?: Pick<AskCopy, "settled" | "settledQuestions">;
  /** This workspace's questions (Your questions, oldest first, as the store keeps them): the unread answers become rows. */
  answers?: readonly Pick<ContextRequest, "id" | "ask" | "state" | "readAt">[] };
/**
 * The second line of each Needs-you row in the index (alike-rows-say-which, invariant 293): another plugin's row always
 * shows its detail (the plugin wrote it to be read beside its title), and any row whose title another row shares shows
 * its own, so two rows never read the same. 2026-12-06: two "Deferred message not sent" rows, nothing else on them.
 */
export function needSubs(items: readonly NeedItem[]): Map<string, string> {
  const seen = new Map<string, number>();
  for (const n of items) seen.set(n.title, (seen.get(n.title) ?? 0) + 1);
  const out = new Map<string, string>();
  for (const n of items) {
    const detail = "detail" in n ? n.detail : "";
    if (detail && (n.kind === "alert" || (seen.get(n.title) ?? 0) > 1)) out.set(n.key, detail);
  }
  return out;
}
/** `runs`: instead, the cards whose command runs (over `runningItems`): the view lists them quietly and counts none. */
export function needsEntries(items: readonly NeedItem[], extra: EntriesExtra, runs = false): NeedEntry[] {
  const brief: BlockBrief | null = extra.brief === true ? { questionIds: [] } : extra.brief || null;
  const block = needsYouBlock(items, brief, { questions: extra.questions ?? [], ...extra.lite });
  const asks: NeedEntry[] = block.cards.filter(c => !!c.runs === runs).flatMap((c): NeedEntry[] => {
    if (c.kind === "brief") return [{ kind: "brief", briefKind: (brief?.kind as BriefKind | undefined) ?? null }];
    const item = items.find(i => i.kind === "question" && i.questionId === c.questionId);
    return item ? [{ kind: "item", item }] : [];
  });
  if (runs) return asks;
  // An unread answer is an update (updateEntry, invariant 281), never a Needs-you entry or count.
  return [...(extra.permissions ? [{ kind: "permissions" as const, count: extra.permissions }] : []), ...asks, ...block.rows.map(item => ({ kind: "item" as const, item, ...(item.key === block.foldedInto ? { withBrief: true } : {}) }))];
}

/**
 * The workspace's one update (invariants 281, 282), Home's Updates row for it: an unread answer to the developer's
 * question, or a root agent's flag that only reports news (a turn that ended, a PR that merged or closed), the newest
 * one. None while the workspace needs the developer (`asking`): its ask says more. The view draws it as a quiet row
 * under Needs you with Read, never counted.
 */
/**
 * The view's Needs-you block heading (invariant 281): asks lead it as "Needs you N"; with no ask and an update the
 * block is titled "Updates", muted and uncounted like Home's group (never "Needs you 0" over news); with both, the
 * update rows get their own "Updates" label under the asks. Neither: "Needs you" with its empty line.
 */
export function needsHeading(asks: number, updates: number): { title: "Needs you" | "Updates"; count: number | null; updatesLabel: boolean } {
  if (!asks && updates) return { title: "Updates", count: null, updatesLabel: false };
  return { title: "Needs you", count: asks || null, updatesLabel: asks > 0 && updates > 0 };
}
/** An index row that is the workspace's update (updateEntry), not an ask. */
export const isUpdateRow = (r: { key: string }): boolean => r.key.startsWith("update:");
type WalkRow = { key: string; section: string; open: { kind: string } };
/** What the reader walks through Needs you (Previous/Next, the ask that takes a gone one's place): the asks, never the update. */
export const readerAsks = <R extends WalkRow>(rows: readonly R[]): R[] => rows.filter(r => r.section === "needs" && r.open.kind !== "overview" && !quietNeedsRow(r) && !isUpdateRow(r));
/** What the Overview's Needs-you card browses: the asks, then the cards whose command runs, with their terminal and Stop (a-running-command-needs-nobody). */
export const boardAsks = <R extends WalkRow & { quiet?: boolean }>(rows: readonly R[]): R[] => [...readerAsks(rows), ...rows.filter(r => r.section === "needs" && r.quiet)];
/** Needs you's quiet rows, never an ask or a count: Your questions, and what waits on others (alike-asks-are-one-row). */
export const quietNeedsRow = (r: { open: { kind: string }; quiet?: boolean }): boolean => !!r.quiet || r.open.kind === "questions" || r.open.kind === "waiting";
/**
 * The reader's "Needs you · 2 of 3": the rows of the open row's section, an update counted apart from the asks and
 * named "Updates" (invariant 281), so the header never counts news as a Needs-you item. A quiet row (a running command)
 * has no place among them: `at` 0.
 */
export function readerPlace<R extends WalkRow>(sel: R, rows: readonly R[]): { updates: boolean; at: number; of: number } {
  const same = rows.filter(r => r.section === sel.section && r.open.kind !== "found" && isUpdateRow(r) === isUpdateRow(sel) && !quietNeedsRow(r));
  return { updates: isUpdateRow(sel), at: same.indexOf(sel) + 1, of: same.length };
}

export type UpdateEntry = { kind: "answer"; id: string; ask: string; at: string } | { kind: "agent"; agentId: string; key: HeadlineKey; line: string; done: boolean; at: string };
export function updateEntry(rows: readonly InboxRow[], answers: readonly Pick<ContextRequest, "id" | "ask" | "state" | "readAt" | "settledAt" | "askedAt">[], now: number, needs: readonly unknown[]): UpdateEntry | null {
  // `needs`: the view's Needs-you entries. Any of them, another plugin's row included, means no update (isNewsOnly).
  if (needs.length) return null;
  const out: UpdateEntry[] = unreadAnswers(answers).map(r => ({ kind: "answer" as const, id: r.id, ask: r.ask, at: r.settledAt ?? r.askedAt }));
  for (const r of rows) {
    const h = r.needs && !r.snooze ? flagHeadline(r, now) : null;
    if (!isNewsOnly(h, needs)) continue;
    const done = h.key === "finished" && r.brief?.state === "open" && r.brief.kind === "done" && r.brief.source === "agent";
    out.push({ kind: "agent", agentId: r.agentId, key: h.key, line: done ? r.brief!.ask.replace(/^nothing needed[.:,;\s-]*/i, "") : h.line, done, at: flagAt(r) ?? r.needs!.since });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
}
export const needsCount = (items: readonly NeedItem[], extra: EntriesExtra): number => needsEntries(items, extra).length;

/**
 * What an index Needs-you row is, as Home's rows say it (one icon and word per kind, shared/headline.ts): a question
 * reads Question with its glyph, a Review its PR glyph, a repair Send, a merge Merge. Never a question's glyph or "a
 * question waits" for something that isn't one. `state`: the folded section's words when this entry is first.
 */
export type NeedLook = { key: HeadlineKey | "answer"; icon: string; tone: HeadlineTone; word: string; state: string };
const STATE: Record<HeadlineKey, string> = {
  permission: "a tool waits for your OK", error: "an agent stopped on an error", paused: "an agent is paused", blocked: "something is blocked on you",
  decision: "a decision waits", question: "a question waits", action: "an action waits for you", repairs: "repairs to send", finish: "ready to finish",
  merge: "a merge waits", reviewers: "reviewers to add", review: "a review waits", finished: "an agent finished", flagged: "a check failed",
  pr_closed: "a PR closed", pr_merged: "a PR merged",
};
export function needLook(e: NeedEntry): NeedLook {
  // Home's answer row (shared/home.ts, ANSWER_TIER): the reply glyph, amber, "Answer".
  if (e.kind === "answer") return { key: "answer", icon: "MessageSquareReply", tone: "warning", word: "Answer", state: "an answer to read" };
  const key: HeadlineKey = e.kind === "permissions" ? "permission" : e.kind === "brief" ? (e.briefKind ? briefKey(e.briefKind) : "decision") : workspaceHeadline([e.item])!.key;
  const h = e.kind === "item" ? workspaceHeadline([e.item])! : null;
  const stopped = e.kind === "item" && e.item.kind === "question" && e.item.state === "stopped";
  return { key, icon: HEADLINE_ICON[key], tone: HEADLINE_TONE[key], word: h ? rowWord(h) : HEADLINE_WORD[key], state: stopped ? "an agent stopped for your answer" : STATE[key] };
}

/**
 * A Needs-you item's index row and reader words (invariant 291, a-done-check-is-never-a-send). A send names what it holds
 * and the PRs it is about; its reader line is why it waits on you (the item's own reason, its blocker first) and what
 * Send does to a closed main agent. The Done check reads as its own title, never "Send N tasks". No row says "auto": a
 * row in Needs you waits on you, so nothing sends it on its own.
 */
export function needWords(n: NeedItem, w: Pick<Workspace, "batches">): { title: string; meta: string | null; line: string | null } {
  if (n.kind === "send") {
    const batch = w.batches.find(b => b.id === n.batchId);
    const about = batch ? [...new Set(batch.tasks.map(t => t.target.includes("#") ? prRef(t.target) : null).filter(Boolean))].join(", ") : "";
    const why = n.blocker ?? `${n.title[0]!.toUpperCase()}${n.title.slice(1)}.`;
    return { title: `Send ${n.what}${about ? ` · ${about}` : ""}`, meta: null, line: n.detail ? `${why} ${n.detail}` : why };
  }
  if (n.kind === "finish") return { title: n.title, meta: null, line: n.blocker ?? n.detail };
  const meta = n.kind === "question" ? (n.state === "stopped" ? "stopped" : null) : n.kind === "merge" ? (n.title.includes(`${prRef(n.prKey)}`) ? null : `${prRef(n.prKey)}`) : null;
  return { title: n.title, meta, line: "detail" in n ? n.detail || null : null };
}

/**
 * An index row's one-click chips (invariant 200): a question entry offers the chips Home's row offers for that
 * question, Read last (it opens the row in the reader); a send that waits on you offers its Send (invariant 317). They sit on needsEntries' rows, so they add no row and no count.
 */
export function needChips(e: NeedEntry, w: Pick<Workspace, "id" | "questions">): RowChips | null {
  if (e.kind === "item" && e.item.kind === "send") return rowChips({ key: "repairs", agentId: null, workspaceId: w.id, questions: [], send: sendAsk([e.item]) });
  if (e.kind !== "item" || e.item.kind !== "question") return null;
  const id = e.item.questionId;
  const q = w.questions.find(x => x.id === id);
  return q ? rowChips({ key: "question", agentId: null, workspaceId: w.id, questions: [q] }) : null;
}

/**
 * Whether a task waits on you (one-needs-you-count): Needs you lists its ask, as its question (the one that covers
 * it, or the card made from it; a task's ask always has one) or that question's unsent answer. Every "waiting on you" about a task (the
 * Tasks header and tile, a task row and its reader) reads this, so none names a task Needs you doesn't list. A blocked
 * task whose question is answered is the agent's turn: it reads "Answered · waits on the agent" until the agent moves it.
 */
export type TaskRef = { id: string; coveredBy?: string };
export type TaskQuestion = { id: string; taskId?: string | null };
export function taskWaitsOnYou(o: TaskRef, entries: readonly NeedEntry[], questions: readonly TaskQuestion[]): boolean {
  return entries.some(e => {
    if (e.kind !== "item") return false;
    const i = e.item;
    if (!("questionId" in i)) return false;
    return i.questionId === o.coveredBy || questions.some(q => q.id === i.questionId && q.taskId === o.id);
  });
}
/** A task's status word in the new view: "Waiting on you" only through taskWaitsOnYou. */
export function taskWord(status: string, waiting: boolean, answered: boolean): string {
  if (waiting) return "Waiting on you";
  if (status === "blocked") return answered ? ANSWERED_TASK : "Blocked";
  return status === "waiting" ? "Waiting" : status === "pending" ? "Not started" : status === "working" ? "In progress" : status === "done" ? "Done" : status === "waived" ? "Waived" : status;
}

/**
 * One count of a workspace's PRs for the whole new view (invariant 343, counts-agree): open is every PR not merged or
 * closed (finishedPr, invariant 271), and the header, the index's Pull requests, the dock and the Overview's tile all
 * say it, with merged and closed beside it. 2026-12-08 review: the header read "3 of 17 PRs merged" (the stack bar's
 * tally), the tile "17" and the index "14".
 */
export function prTally(w: Pick<Workspace, "prs">): { open: number; merged: number; closed: number; total: number } {
  const open = w.prs.filter(p => !finishedPr(p)).length;
  const closed = w.prs.filter(p => prState(p) === "CLOSED").length;
  return { open, merged: w.prs.length - open - closed, closed, total: w.prs.length };
}
/** The tally in words: "14 open, 3 merged", "14 open, 3 merged, 1 closed", "All 17 merged", "No PRs registered yet". */
export function prTallyText(t: ReturnType<typeof prTally>): string {
  if (!t.total) return "No PRs registered yet";
  const done = [t.merged ? `${t.merged} merged` : null, t.closed ? `${t.closed} closed` : null].filter(Boolean).join(", ");
  if (!t.open) return t.closed && !t.merged ? `All ${t.total} closed` : `All ${t.total} ${t.closed ? "done: " + done : "merged"}`;
  return done ? `${t.open} open, ${done}` : `${t.open} open`;
}

export function sectionSummary(s: IndexSection, w: Workspace, now: number, ctx: {
  rows: readonly (Pick<InboxRow, "agentId" | "status"> & Partial<NowRow>)[];
  /** Every agent's subagent counts (follow.inbox-list `subagents`, invariant 316): never read off the rows. */
  subagents?: SubagentCounts; needs: readonly NeedItem[]; cards: readonly { freshness: { kind: string } }[]; resources?: number; resourcesAll?: number; permissions: number; brief: EntriesExtra["brief"]; questions?: EntriesExtra["questions"]; answers?: EntriesExtra["answers"]; lite?: EntriesExtra["lite"];
  tasks?: readonly (TaskRef & { status: string })[];
}): SectionSummary {
  void now;
  switch (s) {
    case "needs": {
      const entries = needsEntries(ctx.needs, { permissions: ctx.permissions, brief: ctx.brief, questions: ctx.questions, answers: ctx.answers, lite: ctx.lite });
      if (!entries.length) return { count: 0, state: null, tone: "plain" };
      const stopped = ctx.needs.some(n => n.kind === "question" && n.state === "stopped");
      return { count: entries.length, state: stopped ? "an agent stopped for your answer" : needLook(entries[0]!).state, tone: "warning" };
    }
    case "prs": {
      const open = w.prs.filter(p => p.snapshot?.state === "OPEN");
      const fix = open.filter(p => prTone(p) === "danger").length;
      // Red only when a fix is in nobody's hands (shared/overview-waits.ts fixHandled, invariant 295).
      const unhandled = open.some(p => shownTone(p, w, now) === "danger");
      const look = open.filter(p => prTone(p) === "warning").length;
      const approved = open.filter(p => prTone(p) === "approved").length;
      // Open PRs only (invariant 271): a merged or closed PR is settled (finishedPr), behind "Show all N". A live PR no
      // read can see (a host Follow-up can't read) is open with its status unknown, never "all merged" (invariant 442).
      const live = prTally(w).open;
      const state = fix ? `${fix} to fix` : look ? `${plural(look, "needs", "need")} a look` : approved ? `${approved} approved` : open.length ? "in review" : live ? "status unknown" : w.prs.length ? "all merged" : null;
      return { count: live, state, tone: unhandled ? "danger" : fix ? "plain" : look ? "warning" : "plain", ...(w.prs.length > live ? { all: w.prs.length } : {}) };
    }
    case "agents": {
      const ids = [w.mainAgentId, ...(w.contributorAgentIds ?? []).filter(id => id !== w.mainAgentId)];
      const rows = ctx.rows.filter(r => ids.includes(r.agentId));
      // One source with the Overview's agent rows (invariant 295): the same lines (workspaceNow), counted by what they say.
      const lines = workspaceNow(w, rows as readonly NowRow[], now); // agentFacts reads every other field as optional
      const compacting = lines.filter(n => n.state.kind === "compacting").length;
      const working = lines.filter(n => n.state.kind === "working" || n.state.kind === "permission").length;
      // Unsettled subagents only (invariant 271, descendants), from the list's counts, which hold every agent whatever its
      // state: an idle main agent has no inbox row, and its subagents still count (invariant 316).
      const subs = ids.reduce((n, id) => n + subagentsOf(ctx.subagents, id).live, 0);
      // Closed, not idle, when discovery saw the main agent closed (mainClosed, the reader line's source; invariant 291).
      const rest = mainClosed(w) ? ids.length > 1 ? "main agent closed" : "closed" : "idle";
      const state = [working || compacting ? [working ? `${working} working` : null, compacting ? `${compacting} compacting` : null].filter(Boolean).join(" · ") : rest, subs ? plural(subs, "subagent") : null].filter(Boolean).join(" · ");
      // The main agent always counts; a contributor Paseo closed is settled.
      const live = ids.filter(id => id === w.mainAgentId || !rows.some(r => r.agentId === id && finishedAgent(r))).length;
      return { count: live, state, tone: "plain", ...(ids.length > live ? { all: ids.length } : {}) };
    }
    case "tasks": {
      const tasks = ctx.tasks ?? w.obligations ?? [];
      const open = tasks.filter(t => !finishedTask(t));
      const entries = needsEntries(ctx.needs, { permissions: ctx.permissions, brief: ctx.brief, questions: ctx.questions, lite: ctx.lite });
      const waiting = open.filter(t => taskWaitsOnYou(t, entries, ctx.questions ?? [])).length;
      return { count: open.length, state: waiting ? `${waiting} waiting on you` : open.length ? null : tasks.length ? "all done" : null, tone: waiting ? "warning" : "plain", ...(tasks.length > open.length ? { all: tasks.length } : {}) };
    }
    case "cards": {
      const live = ctx.cards.filter(c => c.freshness.kind === "live").length;
      return { count: ctx.cards.length, state: live ? `${live} live` : null, tone: "plain" };
    }
    case "resources": return { count: ctx.resources ?? 0, state: null, tone: "plain", ...((ctx.resourcesAll ?? 0) > (ctx.resources ?? 0) ? { all: ctx.resourcesAll } : {}) };
    default: return { count: 0, state: null, tone: "plain" };
  }
}

/**
 * The index's PR rows: one per stack of two or more PRs ("4 PRs · 1 to fix"), one per PR outside a stack. Order: the
 * stacks and lone PRs that need something first (worst state), then the rest as they were tracked.
 */
export type StackRow = { kind: "stack"; stack: string; prs: Pr[]; worst: PrTone; words: string } | { kind: "lone"; pr: Pr };
export function stackRows(prs: readonly Pr[], toneOf: (p: Pr) => PrTone = prTone): StackRow[] {
  const names = [...new Set(prs.map(p => p.stack))];
  const out = names.map((stack, i): [StackRow, number] => {
    const mine = stackOrder(prs.filter(p => p.stack === stack));
    if (mine.length === 1) return [{ kind: "lone", pr: mine[0]! }, i];
    const tones = mine.map(toneOf);
    const worst = STATE_RANK.find(t => tones.includes(t)) ?? "unknown";
    const fix = mine.filter(p => prTone(p) === "danger").length;
    const look = tones.filter(t => t === "warning").length;
    const merged = tones.filter(t => t === "merged").length;
    // A GitLab stack spells its noun out ("2 merge requests"); GitHub keeps the "PRs" abbreviation.
    const noun = changeNoun(mine.map(p => p.repo));
    const count = mine.every(p => forgeOf(p.repo) === "gitlab") ? plural(mine.length, noun.one, noun.many) : plural(mine.length, noun.short, noun.shorts);
    const words = [count, fix ? `${fix} to fix` : look ? `${look} to look at` : merged === mine.length ? "all merged" : merged ? `${merged} merged` : null].filter(Boolean).join(" · ");
    return [{ kind: "stack", stack, prs: mine, worst, words }, i];
  });
  // Finished stacks and PRs come last (`finished-prs-fold`).
  const rank = (r: StackRow) => { if (r.kind === "lone" ? foldedPr(r.pr) : r.prs.every(foldedPr)) return 3; const t = r.kind === "lone" ? toneOf(r.pr) : r.worst; return t === "danger" ? 0 : t === "warning" ? 1 : 2; };
  return out.sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(x => x[0]);
}

/** All pull requests' rows (`finished-prs-fold`): finished PRs outside a stack go behind one toggle, `words`; every stack stays and folds its own. */
export function loneFold(all: readonly StackRow[]): { rows: StackRow[]; folded: Pr[]; words: string } {
  const folded = all.flatMap(r => r.kind === "lone" && foldedPr(r.pr) ? [r.pr] : []);
  const closed = folded.filter(p => prState(p) === "CLOSED").length;
  return { rows: all.filter(r => r.kind === "stack" || !folded.includes(r.pr)), folded,
    words: `${folded.length} ${!closed ? "merged" : closed === folded.length ? "closed" : "merged or closed"} outside a stack${notDeployedWords(folded)}` };
}

/**
 * One key, what it does in the view (web; invariant 223, keys-reach-the-reader). Outside text fields only, with no
 * ⌘/Ctrl/Alt except ⌘↵ (Send). j/k and ↑/↓ walk the index; Enter or → move into the reader (its first option, else its
 * first control); a-e pick an option of the question in the reader; Esc or ← go back to the index.
 */
export type KeyIntent = { kind: "step"; by: 1 | -1 } | { kind: "enter" } | { kind: "option"; letter: string } | { kind: "send" } | { kind: "back" } | null;
export function keyIntent(k: { key: string; meta: boolean; ctrl: boolean; alt: boolean; shift: boolean; typing: boolean; inReader: boolean; narrowOpen: boolean; question: boolean }): KeyIntent {
  if ((k.meta || k.ctrl) && k.key === "Enter" && k.question && k.inReader && !k.typing) return { kind: "send" };
  if (k.meta || k.ctrl || k.alt || k.typing) return null;
  if (k.key === "Escape" || (k.key === "ArrowLeft" && k.inReader)) return k.inReader || k.narrowOpen ? { kind: "back" } : null;
  if (!k.inReader && !k.shift && (k.key === "j" || k.key === "ArrowDown")) return { kind: "step", by: 1 };
  if (!k.inReader && !k.shift && (k.key === "k" || k.key === "ArrowUp")) return { kind: "step", by: -1 };
  if (!k.inReader && (k.key === "Enter" || k.key === "ArrowRight")) return { kind: "enter" };
  if (k.question && !k.shift && /^[a-e]$/.test(k.key)) return { kind: "option", letter: k.key.toUpperCase() };
  return null;
}

/**
 * What is queued or sent for one PR, in a few plain words ("Restack queued", "Conflict fix and checks fix queued",
 * "Restack waiting since 16:09" once its settle minute is over and it still waits, `waiting`):
 * the stack reader's and All's line under a PR. The instruction the agent gets reads in full only in the PR's reader.
 */
const TASK_WORD: Record<string, string> = { conflict: "conflict fix", review: "review fix", checks: "checks fix", restack: "restack", obligation: "task", inventory: "cleanup", completion: "finish check" };
export function queuedWords(tasks: readonly { kind: string; sent: boolean }[], waiting?: string | null): string | null {
  const group = (sent: boolean) => [...new Set(tasks.filter(x => x.sent === sent).map(x => TASK_WORD[x.kind] ?? "repair"))];
  // Invariant 463: a queued fix past its settle minute that still waits says since when ("Restack waiting since 16:09").
  const parts = [[group(true), "with the agent"], [group(false), waiting || "queued"]] as const;
  const s = parts.filter(([w]) => w.length).map(([w, tail]) => `${w.length > 1 ? `${w.slice(0, -1).join(", ")} and ${w.at(-1)}` : w[0]} ${tail}`).join(" · ");
  return s ? s[0]!.toUpperCase() + s.slice(1) : null;
}

/**
 * What the reader shows for the selected row (invariant 221, agents-as-a-tree): the row's own page (kept as opened when
 * it is the same page), or, for a row that only folds (a "N subagents" row), what was already open, else the fallback.
 * The agent row above the subagents opens the agent's chat; the subagents row never does.
 */
export function readerFor<O extends { kind: string }>(row: O | null, opened: O | null, same: (a: O, b: O) => boolean, fallback: O): O {
  if (row && row.kind !== "subagents") return opened && same(opened, row) ? opened : row;
  return opened ?? fallback;
}

/**
 * What reaching an index row does (invariant 221): a press (click, or Enter on it) or a j/k step. A "N subagents" row
 * only folds when pressed and leaves the highlight where it was, so the highlighted row matches the reader; a step
 * may land on it (to fold it with Enter) without changing the reader. Every other row is selected and read.
 */
export function rowSelect(kind: string, how: "press" | "step"): { fold: boolean; select: boolean; read: boolean } {
  if (kind !== "subagents") return { fold: false, select: true, read: true };
  return how === "press" ? { fold: true, select: false, read: false } : { fold: false, select: true, read: false };
}

/**
 * Where a chat card opens the new view (invariant 195): a question's Needs-you row (its ask, else its answer still to
 * send), a card's row. Null when the index has no row for it (a settled question, an Earlier card): the caller opens
 * the reader at the card alone, or leaves the view as it is.
 */
export type ViewAt = { kind: "question"; id: string } | { kind: "card"; id: string };
export function viewAtRow(at: ViewAt, rowKeys: readonly string[]): string | null {
  const keys = at.kind === "question" ? [`need:question:${at.id}`, `need:answer:${at.id}`] : [`card:${at.id}`];
  return keys.find(k => rowKeys.includes(k)) ?? null;
}

/**
 * The side panel and phone (invariant 225, the-panel-is-needs-you-and-a-dock): the dock's tiles under the header,
 * Needs you filling what is left, and a 5-row cap on every section of the tab view's index.
 */
export const CAP = 5;
/** At most CAP rows; past it the CAP-1 first and how many more ("N more" opens the whole list in the reader). */
export function capRows<T>(rows: readonly T[]): { shown: T[]; more: number } {
  if (rows.length <= CAP) return { shown: [...rows], more: 0 };
  return { shown: rows.slice(0, CAP - 1), more: rows.length - (CAP - 1) };
}

/**
 * Only what isn't settled, by default (invariant 271, only-unsettled-by-default): a list (a tab section, a side panel
 * tile's list, an agent's subagents) shows its unsettled rows, at most CAP in a tab section, then one "Show all N" row
 * (N: every row, settled included) whenever anything is left out. One settled rule per kind, shared/finished.ts: a
 * merged or closed PR, a done or waived task, a closed agent, a done or cancelled linked item.
 */
export function unsettledRows<T extends { settled?: boolean }>(rows: readonly T[], cap = Infinity): { shown: T[]; all: number } {
  const live = rows.filter(r => !r.settled);
  const shown = live.length > cap ? live.slice(0, cap - 1) : live;
  return { shown, all: shown.length < rows.length ? rows.length : 0 };
}
export const showAllWords = (n: number) => `Show all ${n}`;

export type DockTile = { key: "resources" | "cards" | "agents" | "prs" | "tasks"; label: string; icon: string; count: number | null; words: string | null; tone: SectionSummary["tone"]; muted: boolean };
/**
 * The dock: five tiles in two rows, the same at any count, in the index's order (invariant 272): what you reach for
 * (Resources, Cards), then the machinery (Agents, PRs, Tasks). A tile's words are its most urgent state; plain says
 * none. Resources counts the pinned ones; none pinned, "2 found" and muted; nothing pinned or found, no tile.
 */
export function dockTiles(s: { prs: SectionSummary; tasks: SectionSummary; resources: number; found: number; agents: number; cards: number }): DockTile[] {
  const urgent = (x: SectionSummary) => x.tone === "plain" ? null : x.state;
  // Resources: its pinned count; nothing pinned, "Resources · 2 found" (muted); nothing pinned or found, no tile.
  const resources: DockTile[] = s.resources ? [{ key: "resources", label: "Resources", icon: "Pin", count: s.resources, words: null, tone: "plain", muted: false }]
    : s.found ? [{ key: "resources", label: "Resources", icon: "Pin", count: null, words: `${s.found} found`, tone: "plain", muted: true }] : [];
  return [
    ...resources,
    // Progress cards: a tile only once there is one (no "Cards 0" beside Needs you).
    ...(s.cards ? [{ key: "cards", label: "Cards", icon: "LayoutList", count: s.cards, words: null, tone: "plain", muted: false } satisfies DockTile] : []),
    { key: "agents", label: "Agents", icon: "Bot", count: s.agents, words: null, tone: "plain", muted: false },
    { key: "prs", label: "PRs", icon: "GitPullRequest", count: s.prs.count, words: urgent(s.prs), tone: s.prs.tone, muted: false },
    { key: "tasks", label: "Tasks", icon: "ListChecks", count: s.tasks.count, words: urgent(s.tasks), tone: s.tasks.tone, muted: false },
  ];
}
/**
 * Whether a dock row draws its tiles on one line (invariant 225, a tile never cuts its name, count or status): yes when
 * every tile's one-line words (`words`, measured px), its chrome and the gaps fit the row's width; else each tile puts
 * its status on a second line. Until both are measured (0), a phone starts at two lines and a panel at one.
 */
export const DOCK_SLACK = 2;
export function dockOneLine(words: readonly number[], row: number, o: { chrome: number; gap: number; compact: boolean }): boolean {
  if (!row || !words.length || words.some(w => !w)) return !o.compact;
  return words.reduce((n, w) => n + w + o.chrome, 0) + o.gap * (words.length - 1) + DOCK_SLACK <= row;
}
/** The dock's two rows: what you reach for, then the machinery (`MACHINERY`), whichever tiles there are. */
export const dockRows = (tiles: readonly DockTile[]): [DockTile[], DockTile[]] =>
  [tiles.filter(t => !MACHINERY.includes(t.key as IndexSection)), tiles.filter(t => MACHINERY.includes(t.key as IndexSection))];

/** How many measured rows fit `box` px, keeping room for an "N more" line when not all do; unmeasured (0) draws all. */
export function fitCount(heights: readonly number[], box: number, moreH: number): number {
  if (!box || heights.reduce((n, h) => n + h, 0) <= box) return heights.length;
  let y = 0; let fit = 0;
  for (const h of heights) { if (y + h + moreH > box) break; y += h; fit++; }
  return fit;
}

/** Nothing needs you: what is moving instead, running agents first, then PRs in checks or review, at most QUIET_CAP. */
export const QUIET_CAP = 5;
export const quietRows = <T>(running: readonly T[], waiting: readonly T[]): T[] => [...running, ...waiting].slice(0, QUIET_CAP);
/** The line when nothing moves either: the last activity's age in one unit ("1h ago", never "1h 29m ago"). */
export function lastActivityWords(at: string | null, now: number): string {
  const ms = at ? now - Date.parse(at) : NaN;
  if (!Number.isFinite(ms)) return "Nothing needs you";
  const m = Math.max(0, Math.floor(ms / 60_000));
  const age = m < 1 ? "just now" : m < 60 ? `${m}m ago` : m < 60 * 24 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`;
  return `Nothing needs you · last activity ${age}`;
}

/**
 * The tab's index column (invariant 269, the-index-is-on-the-right-and-resizable): on the right, so the view isn't
 * Paseo's sidebar and then a second sidebar; its share of the width is dragged (ResizableSplit), per device. The
 * default is the old fixed column (272, 300 or 320 px by the view's width, 380 from a 1600 px view on a wide screen,
 * invariant 301, `indexDefaultFraction`); it never goes under
 * 240 px (a row keeps its title and state) and the reader keeps at least 420 px.
 */
export const INDEX_SPLIT = { range: [...SPLIT_FIELDS.view_index_fraction] as [number, number], minSide: 240, minMain: 420 };
/** The index's default share of a view `width` px wide: the old fixed column's width, as a share in INDEX_SPLIT's range. */
export function indexDefaultFraction(width: number): number {
  const px = width >= 1600 ? 380 : width >= 1400 ? 320 : width >= 1100 ? 300 : 272;
  const [lo, hi] = INDEX_SPLIT.range;
  return width > 0 ? Math.min(hi, Math.max(lo, px / width)) : lo;
}

/**
 * One Back (invariant 270, one-back-follows-history): every way into a page in the view (a row's press, a card link in
 * a question, a tile, a chat card's tap) is a step in one history; Back, Esc and ← go one step back, like any back
 * button. Walking the index with ↑/↓ or j/k (or the reader's Previous and Next) moves the selection without adding a
 * step. Opening the page already shown adds nothing. With no step left, Back goes to the start: the overview (the tab),
 * or the index or Needs you (the side panel and a phone).
 */
export type NavHow = "press" | "step";
export function navGo<P>(hist: readonly P[], from: P, to: P, how: NavHow, same: (a: P, b: P) => boolean): P[] {
  if (how === "step" || same(from, to)) return [...hist];
  return [...hist, from];
}
export function navBack<P>(hist: readonly P[], start: P): { to: P; hist: P[] } {
  if (!hist.length) return { to: start, hist: [] };
  return { to: hist[hist.length - 1]!, hist: hist.slice(0, -1) };
}
