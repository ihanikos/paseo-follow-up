// Comments the developer writes on lines of code (invariant 1465.6): which lines GitHub takes, where a comment's lines are
// after a push, a suggested change, and how an unsent one stands in the diff beside the threads. Pure.
import type { PatchLine, ReviewThread } from "./pr-inbox";
import { AROUND_KEPT, CODE_KEPT, type CodeLine, type ReviewComment } from "./pr-review";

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
  if (from == null || line == null) return null;
  const code = out.map(kept), all = lines.filter(l => l[side] !== null), around = aroundOf(all, side, from, line);
  // The same place twice already: the lines beside it will never tell the two apart, so none are kept as proof.
  return { path, side, line, ...(from < line ? { from } : {}), code, ...(times(all, side, [...around[0].slice(0, 1), ...code, ...around[1].slice(0, 1)]) > 1 ? {} : { around }) };
}
const says = (t: string) => /[\p{L}\p{N}]/u.test(t);
/** How often these lines stand one under another on a side of the diff. */
const times = (on: readonly PatchLine[], side: Side, text: readonly string[]) => on.filter((x, i) => text.every((t, k) => on[i + k]?.[side] === x[side]! + k && kept(on[i + k]!) === t)).length;
/** Up to three lines above and three below, nearest first, of those the diff shows without a break. */
function aroundOf(on: readonly PatchLine[], side: Side, from: number, line: number): [string[], string[]] {
  const run = (n: number, step: 1 | -1) => { const out: string[] = []; for (let k = 1; k <= AROUND_KEPT; k++) { const l = on.find(x => x[side] === n + step * k); if (!l) break; out.push(kept(l)); } return out; };
  return [run(from, -1), run(line, 1)];
}
/** The same lines with one more or one less at the end; null when GitHub doesn't take that. */
export function growLines(p: Picked, lines: readonly PatchLine[], by: 1 | -1): Picked | null {
  const at = (n: number) => lines.findIndex(l => l[p.side] === n), i = at(p.from ?? p.line), j = at(p.line + by);
  const next = i < 0 || j < i ? null : pickLines(p.path, lines, p.side, i, j);
  return next?.line === p.line + by ? next : null;
}
/**
 * Where a comment's lines are in the diff of a later commit, or null when they are gone or it can't be told which they
 * are: the place whose lines around it are most like they were, with words among them above and below (with nothing on
 * one side, as at a file's start, all that is kept of the other), or all of them on the same number. What says so must stand there once, and once at most on the diff's other side: the same guard in two functions proves nothing
 * (`a-place-that-repeats-is-no-proof`). One more press costs less than a comment in another function.
 */
export function movedLines(l: CodeLine, lines: readonly PatchLine[], head: string): CodeLine | null {
  const near = commentable(lines), on = lines.flatMap((x, i) => x[l.side] !== null && near[i] ? [x] : []), n = l.code.length, was = l.from ?? l.line;
  if (!n) return null;
  const at = on.flatMap((x, i) => { const end = on[i + n - 1]; return end && end[l.side]! - x[l.side]! === n - 1 && l.code.every((t, k) => kept(on[i + k]!) === t) ? [x[l.side]!] : []; });
  const all = lines.filter(x => x[l.side] !== null), around = l.around ?? [[], []];
  /** The lines around that are still there, nearest first. */
  const same = (to: number) => { const now = aroundOf(all, l.side, to, to + n - 1); return around.map((was, k) => { const i = was.findIndex((t, j) => now[k]![j] !== t); return i < 0 ? was : was.slice(0, i); }); };
  const best = Math.max(...at.map(x => same(x).flat().length)), of = at.length > 1 ? best ? at.filter(x => same(x).flat().length === best) : [] : at, to = of[0];
  if (to === undefined || of.length > 1) return null;
  const [up, down] = same(to), proof = [...[...up!].reverse(), ...l.code, ...down!], other: Side = l.side === "new" ? "old" : "new";
  if (!([up!, down!].every((x, k) => x.some(says) || !around[k]!.length && [down!, up!][k]!.length === AROUND_KEPT) || to === was && l.around && up!.length + down!.length === around.flat().length)
    || times(all, l.side, proof) > 1 || times(lines.filter(x => x[other] !== null), other, proof) > 1) return null;
  const { from: _, ...rest } = l;
  return { ...rest, line: to + n - 1, ...(n > 1 ? { from: to } : {}), ...(l.around ? { around: aroundOf(all, l.side, to, to + n - 1) } : {}), head };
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
