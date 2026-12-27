// Comments the developer writes on lines of code (invariant 1465.6): which lines GitHub takes, where a comment's lines are
// after a push, a suggested change, and how an unsent one stands in the diff beside the threads. Pure.
import type { PatchLine, ReviewThread } from "./pr-inbox";
import { CODE_KEPT, type CodeLine, type ReviewComment } from "./pr-review";

export type Side = CodeLine["side"];
/** Lines picked in a file's diff, as a comment keeps them. */
export type Picked = Omit<CodeLine, "head">;
/** Letters of a line a comment keeps. */
const LINE_KEPT = 2000, kept = (l: PatchLine) => l.text.slice(0, LINE_KEPT);
/** GitHub takes a comment on a line up to this far from a change; further it says nothing and drops it. */
const NEAR = 3;
/** Whether each line of a patch is near enough to a change. Lines opened around a change often aren't. */
export function commentable(lines: readonly PatchLine[]): boolean[] {
  const out = lines.map(() => false);
  for (const step of [1, -1]) {
    let far = Infinity;
    for (let i = step > 0 ? 0 : lines.length - 1; i >= 0 && i < lines.length; i += step) {
      const { kind } = lines[i]!; if (kind === "note") continue;
      far = kind === "hunk" ? Infinity : kind === "context" ? far + 1 : 0;
      if (far <= NEAR) out[i] = true;
    }
  }
  return out;
}
/** The side a press means in one column, where a line has both: the code as it is now, unless a deleted line is at either end. */
export const sideOf = (lines: readonly PatchLine[], i: number, j = i): Side => [i, j].some(k => lines[k]?.kind === "del") && ![i, j].some(k => lines[k]?.kind === "add") ? "old" : "new";
/** The lines from `i` to `j` on one side, stopping where GitHub takes no more; null when it doesn't take `i`. */
export function pickLines(path: string, lines: readonly PatchLine[], side: Side, i: number, j = i): Picked | null {
  const near = commentable(lines), step = j < i ? -1 : 1, out: PatchLine[] = [];
  for (let k = i; k !== j + step && out.length < CODE_KEPT; k += step) {
    const l = lines[k]; if (l?.kind === "note") continue;
    if (!l || !near[k]) break;
    if (l[side] !== null) out.push(l);
  }
  if (step < 0) out.reverse();
  const from = out[0]?.[side], line = out[out.length - 1]?.[side];
  return from == null || line == null ? null : { path, side, line, ...(from < line ? { from } : {}), code: out.map(kept) };
}
/** The same lines with one more or one less at the end; null when GitHub doesn't take that. */
export function growLines(p: Picked, lines: readonly PatchLine[], by: 1 | -1): Picked | null {
  const at = (n: number) => lines.findIndex(l => l[p.side] === n), i = at(p.from ?? p.line), j = at(p.line + by);
  const next = i < 0 || j < i ? null : pickLines(p.path, lines, p.side, i, j);
  return next?.line === p.line + by ? next : null;
}
/**
 * Where a comment's lines are in the diff of a later commit, or null when they are gone or it can't be told which they
 * are: the same words at the same line, else the only place with those words. A brace alone says nothing about its place.
 */
export function movedLines(l: CodeLine, lines: readonly PatchLine[], head: string): CodeLine | null {
  const near = commentable(lines), on = lines.flatMap((x, i) => x[l.side] !== null && near[i] ? [x] : []), n = l.code.length, was = l.from ?? l.line;
  if (!n) return null;
  const at = on.flatMap((x, i) => { const end = on[i + n - 1]; return end && end[l.side]! - x[l.side]! === n - 1 && l.code.every((t, k) => kept(on[i + k]!) === t) ? [x[l.side]!] : []; });
  const to = at.includes(was) ? was : at.length === 1 && /[\p{L}\p{N}]/u.test(l.code.join("")) ? at[0]! : null;
  if (to === null) return null;
  const { from: _, ...rest } = l;
  return { ...rest, line: to + n - 1, ...(n > 1 ? { from: to } : {}), head };
}

/** A comment's words with the lines as they should be, the way GitHub reads a suggested change. None: the lines go away. */
export function withSuggestion(words: string, code: string): string {
  const fence = "`".repeat(Math.max(3, ...(code.match(/`+/g) ?? []).map(f => f.length + 1)));
  return `${words.trim()}${words.trim() ? "\n\n" : ""}${fence}suggestion\n${code}${code ? "\n" : ""}${fence}`;
}
/** The two apart again; `code` null: no change is suggested. */
export function splitSuggestion(body: string): { words: string; code: string | null } {
  const m = /(?:^|\n)(`{3,})suggestion[^\S\n]*\n(?:([\s\S]*)\n)?\1\s*$/.exec(body);
  return m ? { words: body.slice(0, m.index).trim(), code: m[2] ?? "" } : { words: body, code: null };
}

/** An unsent comment and the open box stand in the diff as threads do, by these ids. */
export const NOTE = "note:", BOX = "box";
export const isMine = (t: Pick<ReviewThread, "id">) => t.id === BOX || t.id.startsWith(NOTE);
/** What the diff goes to for a comment of the unsent review: itself, or the thread it answers. */
export const placeOfNote = (c: Pick<ReviewComment, "id" | "line" | "reply">): string | null => c.reply ?? (c.line ? NOTE + c.id : null);
/** An unsent comment, or the open box, as the diff hangs it (shared/line-threads.ts). `gone`: its lines are. */
export const asThread = (id: string, l: CodeLine, body: string, at: number, gone = false): ReviewThread => ({
  id, path: l.path, side: l.side, line: gone ? null : l.line, ...(l.from ? { from: l.from } : {}), resolved: false, outdated: gone, canReply: false, canResolve: false, canUnresolve: false, more: 0,
  ...(gone ? { was: { from: l.from ?? l.line, lines: l.code } } : {}), comments: [{ id, author: "", body, at, url: "" }],
});
