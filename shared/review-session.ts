/**
 * A review session: every PR that needs the developer's review, one after another. Pure: the queue, where the developer
 * is in it, and what became of each PR. The screen (client/review-session.tsx) draws it; the worker holds each review for
 * Undo and sends it (server/held-reviews.ts), and `heard` turns what it says into the queue's marks.
 */
import { prKey, reviewMet, sortRows, type InboxPr, type Row, type SortKey, type Stack } from "./pr-inbox";
import type { HeldView } from "./pr-review";

export type Verdict = "approve" | "request_changes" | "comment";
export type Mark =
  /** `id`: its hold, the proof of which review the worker speaks of. */
  | { kind: "sending" | "sent"; verdict: Verdict; words?: string; id?: string }
  | { kind: "failed"; verdict: Verdict; words?: string; why: string }
  /** `id`: the hold it is about. undoing: its Undo is on its way. unknown: nobody answered; `why`: what holding it said (absent: its Undo). */
  | { kind: "undoing"; verdict: Verdict; words?: string; id: string }
  | { kind: "unknown"; verdict: Verdict; words?: string; id: string; why?: string }
  /** Nobody can tell any more whether it was sent: to do again, by the developer's own press. */
  | { kind: "maybe"; verdict: Verdict; words?: string }
  | { kind: "skipped" } | { kind: "gone"; why: string; /** Why, of one that is open still; absent: it isn't, or only that it left is known. */ left?: LeftWhy | null };
/** `at`: the PR on screen; null once the end is on screen. */
export type ReviewSession = { order: string[]; at: string | null; marks: Record<string, Mark> };

/** The queue's order: the section's own sort, each stack together and read from its base up. */
export function queueOrder(rows: readonly Row[], sort: SortKey, stacks: Map<string, Stack>): Row[] {
  const blocks: Row[][] = [];
  for (const r of sortRows([...rows], sort, stacks, "review", true)) {
    const id = stacks.get(r.key)?.id, last = blocks[blocks.length - 1];
    if (last && id && stacks.get(last[0]!.key)?.id === id) last.unshift(r); else blocks.push([r]);
  }
  return blocks.flat();
}

/** Still to do: nothing decided, or a review that didn't go. */
export const todo = (m: Mark | undefined) => !m || m.kind === "failed" || m.kind === "maybe";
/** No verdict now: one is on its way or being taken back, or nobody knows yet whether it is, or the PR isn't open any more, as far as is known. */
export const locked = (m: Mark | undefined) => m?.kind === "sending" || m?.kind === "undoing" || m?.kind === "unknown" || m?.kind === "gone" && !m.left;
/** A verdict opens the box first when something would go out with it unseen: words, comments, or it isn't read yet what waits. */
export const showsFirst = (verdict: Verdict, words: string, comments: number | null) => verdict !== "approve" || !!words.trim() || comments !== 0;
export const startReview = (keys: readonly string[], at?: string | null): ReviewSession => ({ order: [...keys], at: at && keys.includes(at) ? at : keys[0] ?? null, marks: {} });

/** The next PR to do after `from`, going round once to any passed over by a jump; null: nothing left. */
export function nextTodo(s: ReviewSession, from: string | null): string | null {
  const i = from ? s.order.indexOf(from) : -1;
  return [...s.order.slice(i + 1), ...s.order.slice(0, Math.max(0, i))].find(k => todo(s.marks[k])) ?? null;
}
const put = (s: ReviewSession, k: string, m: Mark | null): ReviewSession => { const marks = { ...s.marks }; if (m) marks[k] = m; else delete marks[k]; return { ...s, marks }; };

/** Skip: one not decided is marked and the next to do comes; on one already decided it only walks forward. */
export function forward(s: ReviewSession): ReviewSession {
  if (!s.at) return s;
  if (!todo(s.marks[s.at])) { const next = s.order[s.order.indexOf(s.at) + 1]; return { ...s, at: next ?? nextTodo(s, s.at) }; }
  const marked = put(s, s.at, { kind: "skipped" });
  return { ...marked, at: nextTodo(marked, s.at) };
}
export function back(s: ReviewSession): ReviewSession {
  const i = s.at ? s.order.indexOf(s.at) : s.order.length;
  return i > 0 ? { ...s, at: s.order[i - 1]! } : s;
}
export const go = (s: ReviewSession, key: string): ReviewSession => s.order.includes(key) ? { ...s, at: key } : s;

/** A verdict on the PR on screen: it leaves at once, its review follows after the Undo window. */
export function decide(s: ReviewSession, verdict: Verdict, words = "", id?: string): ReviewSession {
  if (!s.at) return s;
  const marked = put(s, s.at, { kind: "sending", verdict, ...(words ? { words } : {}), ...(id ? { id } : {}) });
  return { ...marked, at: nextTodo(marked, s.at) };
}
export const settled = (s: ReviewSession, key: string, m: Mark): ReviewSession => put(s, key, m);
/**
 * What the worker says about a PR's review (`ReviewView.held`; absent: none waits, went or came back). One that was
 * taken back elsewhere is to do again; one that came back is too, with why. `words`: the PR's unsent text there. A verdict
 * given here and not answered yet is not settled by this: the screen calls it only once the worker knows that one or it is over.
 */
export function heard(s: ReviewSession, key: string, held: Pick<HeldView, "state" | "event" | "why"> & { id?: string } | undefined, words = ""): ReviewSession {
  const was: { id?: string; kind?: string; words?: string } = s.marks[key] ?? {};
  if (!held) return locked(s.marks[key]) && was.kind !== "gone" ? put(s, key, null) : s;
  // Another review's words are not this one's: an Undo of it would take them for sent.
  const mine = (was.id === held.id || was.kind === held.state) && was.words || words;
  const said = { verdict: held.event, ...(mine ? { words: mine } : {}) };
  return put(s, key, held.state === "returned" ? { kind: "failed", ...said, why: held.why ?? "" } : { kind: held.state === "sent" ? "sent" : "sending", ...said, ...(held.id ? { id: held.id } : {}) });
}
/** When to ask the worker again about a review whose 8 seconds are over: soon at first, then once a minute. */
export const ASK_MS = [1_500, 2_000, 4_000, 8_000, 15_000, 30_000, 60_000] as const;
export const askIn = (tries: number) => ASK_MS[Math.min(tries, ASK_MS.length - 1)]!;

/** Undo brings its PR back on screen at once; it is to do again once the worker said the review never goes. */
export const undoing = (s: ReviewSession, key: string, m: { verdict: Verdict; words?: string; id: string }): ReviewSession => ({ ...put(s, key, { kind: "undoing", ...m }), at: key });
export const undone = (s: ReviewSession, key: string): ReviewSession => put(s, key, null);

/** Skipped ones again, in the queue's order. */
export function again(s: ReviewSession): ReviewSession {
  const marks = Object.fromEntries(Object.entries(s.marks).filter(([, m]) => m.kind !== "skipped"));
  const next = { ...s, marks };
  return { ...next, at: next.order.find(k => todo(next.marks[k])) ?? null };
}

/** `order` with `more` in it, nothing there moved: one whose stack is there goes to its place in it, from the base up; any other goes last. */
export function joined(order: readonly string[], more: readonly string[], stacks: Map<string, Stack>): string[] {
  const out = [...order];
  for (const k of more) {
    const chain = stacks.get(k)?.prs.map(prKey) ?? [], i = chain.indexOf(k), there = (x: string) => out.includes(x);
    const below = chain.slice(0, Math.max(i, 0)).reverse().find(there), above = chain.slice(i + 1).find(there);
    out.splice(below ? out.indexOf(below) + 1 : above ? out.indexOf(above) : out.length, 0, k);
  }
  return out;
}
/** What GitHub says now: a PR that came goes to its place (`joined`), one that left is marked, one that is back is to do; nothing on screen moves. */
export function synced(s: ReviewSession, live: readonly string[], why: (key: string) => { why: string; left?: LeftWhy | null }, stacks: Map<string, Stack> = new Map()): ReviewSession {
  const now = new Set(live); const marks = { ...s.marks }; let changed = false;
  for (const k of s.order) {
    const m = marks[k], was = m?.kind === "gone" ? m.why : null;
    if (now.has(k)) { if (was !== null) { delete marks[k]; changed = true; } }
    else if (!m || was !== null || m.kind === "skipped") { const w = why(k); if (w.why !== was) { marks[k] = { kind: "gone", ...w }; changed = true; } }
  }
  const more = live.filter(k => !s.order.includes(k));
  return changed || more.length ? { ...s, marks, order: joined(s.order, more, stacks) } : s;
}
/** Reviewed, or gone from the list. Skipped isn't done. */
export const doneCount = (s: ReviewSession) => s.order.filter(k => s.marks[k] && !["skipped", "failed", "maybe", "undoing", "unknown"].includes(s.marks[k]!.kind)).length;

/** Why a PR that left the list needs no review any more, in what is known of it; null: only that it left. */
export type LeftWhy = "merged" | "closed" | "draft" | "byYou" | "approved" | "notAsked";
export function leftWhy(p: InboxPr | undefined, logins: readonly string[]): LeftWhy | null {
  if (!p) return null;
  if (p.state !== "OPEN") return p.state === "MERGED" ? "merged" : "closed";
  if (p.draft) return "draft";
  if (p.yourReview && p.yourReview.at >= p.pushedAt) return "byYou";
  return !p.requested ? "notAsked" : reviewMet(p, logins) ? "approved" : null;
}

export type SessionKey = "skip" | "back" | "approve" | "approve-words" | "request_changes" | "comment" | "undo" | "file" | "file-back" | "leave" | "enter" | "keys" | /** O, and with ⇧ the other one (`prSites`). */ "site";
/** The session's keys: Catch up's own J, K and arrows, and the page's A. Never while typing, never with ⌘ (but ⌘Z). */
export function sessionKey(e: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean }): SessionKey | null {
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (e.altKey) return null;
  if (e.metaKey || e.ctrlKey) return k === "z" && !e.shiftKey ? "undo" : null;
  if (k === "a") return e.shiftKey ? "approve-words" : "approve";
  if (k === "f") return e.shiftKey ? "file-back" : "file";
  if (k === "o") return "site";
  if (e.shiftKey) return null;
  return ({ j: "skip", ArrowRight: "skip", k: "back", ArrowLeft: "back", r: "request_changes", c: "comment", z: "undo", Escape: "leave", Enter: "enter", s: "keys" } as Record<string, SessionKey>)[k] ?? null;
}

/**
 * What a key press means on the session's screen. With the box open a letter is always text for it, wherever focus went
 * ("box": put the cursor back there), never a verdict (`a-typed-letter-is-never-a-verdict`): a review is one key there.
 */
export function sessionPress(e: Parameters<typeof sessionKey>[0], at: { typing: boolean; box: boolean }): SessionKey | "close-box" | "box" | null {
  if (at.box && e.key === "Escape") return "close-box";
  if (at.typing) return null;
  if (at.box) return e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey ? "box" : null;
  return sessionKey(e);
}
/** The session's keys as its keys window lists them, each with its words' key. */
export const SESSION_KEYS = [
  ["A", "prs.session.verdict.approve"], ["⇧A", "prs.session.keys.approveWords"], ["C", "prs.session.verdict.comment"], ["R", "prs.session.verdict.request_changes"], ["Z", "prs.session.keys.undo"],
  ["J / →", "prs.session.keys.skip"], ["K / ←", "prs.session.keys.back"], ["F / ⇧F", "prs.session.keys.file"], ["N / ⇧N", "prs.session.keys.thread"], ["↵ / E", "prs.session.keys.answer"], ["↑ ↓", "prs.session.keys.lines"], ["Space", "prs.session.keys.scroll"], ["O / ⇧O", "prs.session.keys.site"], ["S", "prs.session.keys.keys"], ["Esc", "prs.session.backToList"],
] as const;
