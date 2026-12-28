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
/** A line of a drawn diff: its file, its side ("both" in one column) and its place in the patch. */
export type Spot = { path: string; side: Side | "both"; i: number };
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
  if (from == null || line == null) return null;
  return { path, side, line, ...(from < line ? { from } : {}), code: out.map(kept) };
}
/**
 * The whole lines of selected code. `over`: the lines with some of their code selected, in the page's order; `on`: the side it begins on, when it begins on a line; `ends`: it ends in the last of them. Null: over
 * two files or both sides. Else `last`, the place in `over` where it ends on its side, and its `lines`, null when GitHub doesn't take a comment on all of them.
 */
export function selectedLines(over: readonly Spot[], on: Spot["side"] | undefined, ends: boolean, patch: (path: string) => readonly PatchLine[] | undefined): { lines: Picked | null; last: number } | null {
  const a = on ? over.find(x => x.side === on) : over[0], z = over[over.length - 1], all = a && patch(a.path);
  if (!all || z!.path !== a.path || ends && z!.side !== a.side) return null;
  // Side by side the other side's lines lie between its own.
  const last = over.findLastIndex(x => x.side === a.side), b = over[last]!.i, side = a.side === "both" ? sideOf(all, a.i, b) : a.side, to = all[b]![side];
  // One column, from deleted code into the code as it is now: one of the ends isn't on the side.
  if (all[a.i]![side] === null || to === null) return null;
  const p = pickLines(a.path, all, side, a.i, b);
  return { last, lines: p && (p.line === to || p.code.length === CODE_KEPT) ? p : null };
}
/** The same lines with one more or one less at the end; null when GitHub doesn't take that. */
export function growLines(p: Picked, lines: readonly PatchLine[], by: 1 | -1): Picked | null {
  const at = (n: number) => lines.findIndex(l => l[p.side] === n), i = at(p.from ?? p.line), j = at(p.line + by);
  const next = i < 0 || j < i ? null : pickLines(p.path, lines, p.side, i, j);
  return next?.line === p.line + by ? next : null;
}
/** A comment on the lines that begin at `first` now, as the worker told from the whole file (server/line-moves.ts), in the diff of that commit; null when GitHub takes none there, or the diff says something else. */
export function movedLines(l: CodeLine, lines: readonly PatchLine[], head: string, first: number | null): CodeLine | null {
  const at = (n: number) => lines.findIndex(x => x[l.side] === n), n = l.code.length, p = first && n ? pickLines(l.path, lines, l.side, at(first), at(first + n - 1)) : null;
  return p && (p.from ?? p.line) === first && p.code.length === n && p.code.every((t, i) => t === l.code[i]) ? { ...p, head } : null;
}

/** A suggested change when its comment goes to other lines: untouched it is those lines, else a line more or less at the end comes or goes with them. */
export function codeFor(code: string, was: readonly string[], to: readonly string[]): string {
  if (code === was.join("\n")) return to.join("\n");
  const n = Math.min(was.length, to.length); if (was.length === to.length || was.slice(0, n).some((l, i) => l !== to[i])) return code;
  if (to.length > n) return [...code ? [code] : [], ...to.slice(n)].join("\n");
  const end = `\n${was.slice(n).join("\n")}`; return code.endsWith(end) ? code.slice(0, -end.length) : code;
}

/** A comment's words with the lines as they should be, the way GitHub reads a suggested change. None: the lines go away. */
export function withSuggestion(words: string, code: string): string {
  const fence = "`".repeat(Math.max(3, ...(code.match(/`+/g) ?? []).map(f => f.length + 1)));
  return `${words.trim()}${words.trim() ? "\n\n" : ""}${fence}suggestion\n${code}${code ? "\n" : ""}${fence}`;
}
/** The two apart again; `code` null: no change is suggested. */
export function splitSuggestion(body: string): { words: string; code: string | null } {
  const m = /(?:^|\n)(`{3,})suggestion[^\S\n]*\n((?:(?!\1)[^\n]*\n)*)\1\s*$/.exec(body);
  return m ? { words: body.slice(0, m.index).trim(), code: m[2]!.slice(0, -1) } : { words: body, code: null };
}

/** An unsent comment and the open box stand in the diff as threads do, by these ids. */
export const NOTE = "note:", BOX = "box";
export const isMine = (t: Pick<ReviewThread, "id">) => t.id === BOX || t.id.startsWith(NOTE);
/** What the diff goes to for a comment of the unsent review: itself, or the thread it answers. */
export const placeOfNote = (c: Pick<ReviewComment, "id" | "line" | "reply">): string | null => c.reply ?? (c.line ? NOTE + c.id : null);
/** An unsent comment, or the open box, as the diff hangs it (shared/line-threads.ts). `gone`: its lines are. */
export const asThread = (id: string, l: CodeLine, body: string, at: number, gone = false, sending = false): ReviewThread & { /** On its way by itself: nothing that waits. */ sending?: boolean } => ({
  id, path: l.path, side: l.side, line: gone ? null : l.line, ...(l.from ? { from: l.from } : {}), resolved: false, ...(sending ? { sending } : {}), outdated: gone, canReply: false, canResolve: false, canUnresolve: false, more: 0,
  ...(gone ? { was: { from: l.from ?? l.line, lines: l.code } } : {}), comments: [{ id, author: "", body, at, url: "" }],
});
