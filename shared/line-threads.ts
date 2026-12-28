// Where a review's threads stand in a file's diff (invariant `threads-stand-on-their-line`), and about how tall each is
// before it is drawn. Pure; the client draws them (client/pr-files-all.tsx).
import type { DiffRow } from "./diff-rows";
import type { PatchLine, ReviewThread } from "./pr-inbox";

/** What stands under one row: a side's threads each, oldest first. Under a bar over unchanged lines, both in one. */
export type Hung = { old: ReviewThread[]; new: ReviewThread[] };
/**
 * Each thread under its row. One on a line the diff leaves out stands under the bar that hides it, so nobody has to
 * open the bar to know it is there. `top`: on the whole file, on code that is gone, or past where the diff is cut.
 */
export function hangThreads(rows: readonly DiffRow[], lines: readonly PatchLine[], threads: readonly ReviewThread[]): { at: Map<number, Hung>; top: ReviewThread[] } {
  const at = new Map<number, Hung>(), top: ReviewThread[] = [];
  const spots = new Map<string, number>(), bars: { row: number; old: [number, number]; new: [number, number] }[] = [];
  let shift = 0; // the old side's number less the new side's, where the rows have come to
  if (threads.length) rows.forEach((r, i) => {
    if (r.kind === "gap") { const to = r.hidden === null ? Infinity : r.from + r.hidden - 1; bars.push({ row: i, new: [r.from, to], old: [r.from + shift, to + shift] }); }
    if (r.kind !== "code") return;
    const o = r.old === null ? null : lines[r.old]!, n = r.new === null ? null : lines[r.new]!;
    if (o?.old != null) spots.set(`old${o.old}`, i);
    if (n?.new != null) spots.set(`new${n.new}`, i);
    if (n && n === o) shift = n.old! - n.new!; else shift += (o ? 1 : 0) - (n ? 1 : 0);
  });
  for (const t of [...threads].sort((a, b) => (a.comments[0]?.at ?? 0) - (b.comments[0]?.at ?? 0))) {
    const side = t.side ?? "new", line = t.outdated || !t.side ? null : t.line; // no side: an older worker's read, which can't say which line it means
    const row = line === null ? undefined : spots.get(side + line) ?? bars.find(b => line >= b[side][0] && line <= b[side][1])?.row;
    if (row === undefined) { top.push(t); continue; }
    let h = at.get(row); if (!h) at.set(row, h = { old: [], new: [] });
    h[side].push(t);
  }
  return { at, top };
}
/** About how tall a thread is, `width` px wide: its words wrapped, a line for each writer, its buttons. */
export function threadHeight(t: ReviewThread, width: number): number {
  if (t.resolved) return 40;
  const cols = Math.max(20, (Math.min(width, 760) - 80) / 6.6);
  return 76 + (t.was && t.outdated ? 30 + 18 * t.was.lines.length : 0) + t.comments.reduce((n, m) => n + 34 + 20 * m.body.split("\n").reduce((k, l) => k + Math.max(1, Math.ceil(l.length / cols)), 0), 0);
}
/** "Line 24", "Lines 22–24": a thread's lines; null when it has none. */
export const threadLines = (t: Pick<ReviewThread, "line" | "from" | "was">): { from: number; to: number } | null =>
  t.line !== null ? { from: t.from ?? t.line, to: t.line } : t.was ? { from: t.was.from, to: t.was.from + t.was.lines.length - 1 } : null;

/** A thread and how far down the diffs it stands (px), in reading order. */
export type Spot = { id: string; path: string; /** Not resolved. */ open: boolean; y: number };
/** The open thread N (1) or Shift N (-1) goes to: from the one the keys are on, resolved by now or not, else from the line being read. */
export function stepThread(spots: readonly Spot[], on: string | null, line: number, step: 1 | -1): Spot | null {
  const i = on === null ? -1 : spots.findIndex(s => s.id === on);
  const ahead = i >= 0 ? step > 0 ? spots.slice(i + 1) : spots.slice(0, i) : spots.filter(s => step > 0 ? s.y >= line : s.y < line);
  return (step > 0 ? ahead : [...ahead].reverse()).find(s => s.open) ?? null;
}
