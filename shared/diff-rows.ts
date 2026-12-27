// The Files section's All view (invariant `all-files-read-in-one-scroll`): a patch as drawn rows, and how tall each is,
// so what is off screen can be a plain box of its own height. Pure; the client draws it (client/pr-files-all.tsx).
import { hangingIndent, type PatchLine } from "./pr-inbox";

export type DiffLayout = "split" | "one";
/** One drawn row, by line index. `gap`: a hunk's start, with the unchanged lines GitHub left out before it, `from` on the
 *  new side; past the last hunk (`line` -1) `hidden` is null until the file's length is known. */
export type DiffRow =
  | { kind: "gap"; line: number; from: number; hidden: number | null; where: string }
  | { kind: "note"; line: number }
  | { kind: "code"; old: number | null; new: number | null };

export const LINE_H = 18, GAP_H = 28;
/** Rows drawn or skipped together: small enough that one mounts inside a frame. */
export const CHUNK_ROWS = 10;
/** Lines of one file the All view draws; GitHub itself sends no patch for far larger ones. */
export const ALL_PATCH_LINES = 5_000;

/**
 * The rows. `split` puts a removed run beside the added run after it, line by line (the pairs whose changed words the
 * worker marks); `one` keeps the patch's order. A hunk that hides nothing (a new file, a change at line 1) has no row.
 * `total` (the new file's length, null while unknown) adds the row after the last hunk; left out, there is none.
 */
export function diffRows(lines: readonly PatchLine[], layout: DiffLayout, total?: number | null): DiffRow[] {
  const rows: DiffRow[] = [];
  let next = 1; // the old side's next line, had nothing been left out
  for (let i = 0; i < lines.length;) {
    const l = lines[i]!;
    if (l.kind === "hunk") {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(l.text);
      // "-12,0" is an insertion after line 12, so line 12 itself is left out too.
      const start = m ? Number(m[1]) + (m[2] === "0" ? 1 : 0) : next;
      const hidden = Math.max(0, start - next);
      if (hidden) rows.push({ kind: "gap", line: i, from: Number(m![3]) + (m![4] === "0" ? 1 : 0) - hidden, hidden, where: m![5]! });
      next = start; i++; continue;
    }
    if (l.kind === "note") { rows.push({ kind: "note", line: i++ }); continue; }
    if (l.kind === "context") { rows.push({ kind: "code", old: i, new: i }); next++; i++; continue; }
    if (layout === "one") { rows.push({ kind: "code", old: l.kind === "del" ? i : null, new: l.kind === "add" ? i : null }); if (l.kind === "del") next++; i++; continue; }
    const dels = i; while (lines[i]?.kind === "del") i++;
    const adds = i; while (lines[i]?.kind === "add") i++;
    next += adds - dels;
    for (let k = 0; k < Math.max(adds - dels, i - adds); k++) rows.push({ kind: "code", old: dels + k < adds ? dels + k : null, new: adds + k < i ? adds + k : null });
  }
  // A hunk ends in three unchanged lines unless the file ends first.
  const last = lines.at(-1);
  if (total !== undefined && last?.new && lines.slice(-3).every(l => l.kind === "context") && last.new !== total) rows.push({ kind: "gap", line: -1, from: last.new + 1, hidden: total && total - last.new, where: "" });
  return rows;
}

/** How many lines `text` wraps to at `cols` monospace columns: breaks after a space or hyphen, else inside a long word. */
export function wrappedLines(text: string, cols: number, cap: number): number {
  if (cols < 1 || (text.length <= cols && !text.includes("\t"))) return 1;
  const { columns, rest } = hangingIndent(text, 4, cap);
  const room = Math.max(1, cols - columns);
  let lines = 1, at = 0;
  for (const word of rest.match(/[^\s-]+-*|-+|\s+/g) ?? []) {
    const w = word.length;
    if (/^\s/.test(word)) { at = Math.min(room, at + w); continue; } // spaces hang past the edge
    if (at + w <= room) { at += w; continue; }
    if (at > 0) { lines++; at = 0; }
    lines += Math.floor((w - 1) / room); at = ((w - 1) % room) + 1;
  }
  return lines;
}

export function rowHeight(r: DiffRow, lines: readonly PatchLine[], cols: number, cap: number): number {
  if (r.kind === "gap") return GAP_H;
  if (r.kind === "note") return LINE_H;
  const tall = (i: number | null) => i === null ? 1 : wrappedLines(lines[i]!.text, cols, cap);
  return LINE_H * (r.old === r.new ? tall(r.new) : Math.max(tall(r.old), tall(r.new)));
}

/** Each chunk's height. */
export function chunkHeights(rows: readonly DiffRow[], lines: readonly PatchLine[], cols: number, cap: number): number[] {
  const out: number[] = [];
  rows.forEach((r, i) => { const k = Math.floor(i / CHUNK_ROWS); out[k] = (out[k] ?? 0) + rowHeight(r, lines, cols, cap); });
  return out;
}

/** A diff's height before its patch is read, from its counts: the changed lines, and about six unchanged ones a hunk. */
export function guessedHeight(additions: number, deletions: number, layout: DiffLayout): number {
  const changed = layout === "split" ? Math.max(additions, deletions) : additions + deletions;
  if (!changed) return LINE_H * 2;
  const hunks = additions && deletions ? Math.ceil(changed / 25) : 1;
  return Math.min(ALL_PATCH_LINES, changed + hunks * 6) * LINE_H + hunks * GAP_H;
}

/** Which of `heights`, stacked from `top`, touch the band [from, to): first and one past last (equal: none). */
export function inBand(heights: readonly number[], top: number, from: number, to: number): [number, number] {
  let a = 0, y = top;
  while (a < heights.length && y + heights[a]! <= from) y += heights[a++]!;
  let b = a;
  while (b < heights.length && y < to) y += heights[b++]!;
  return [a, b];
}

type Range = readonly [number, number];
const holds = (all: readonly Range[] | undefined, r: Range) => !!all?.some(x => x[0] === r[0] && x[1] === r[1]);
/**
 * One press on a bar: asks for the file with every line open now (`now`), those still on their way (`waiting`) and
 * these. A press that fails leaves nothing behind for the next one to open. Null: a later press answered first, with
 * these in it.
 */
export async function openMore<P extends { open?: Range[] }>(waiting: Set<Range>, r: Range, now: () => readonly Range[] | undefined, read: (open: Range[]) => Promise<P>): Promise<P | null> {
  const has = now() ?? [], open = [...has, ...[...waiting].filter(w => !holds(has, w)), r];
  waiting.add(r);
  let p: P;
  try { p = await read(open); } finally { waiting.delete(r); }
  // Drawn meanwhile: lines this answer doesn't have. They stay, and these are asked for with them.
  if ((now() ?? []).every(x => holds(open, x))) return p;
  return holds(now(), r) ? null : openMore(waiting, r, now, read);
}
