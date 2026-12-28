/**
 * Where a comment's lines are after a push (`a-place-that-repeats-is-no-proof`, invariant 1465.6), told from the whole file
 * as it was and as it is now. The diff can't tell: it shows a part of the file, and where two pieces read alike it picks by
 * itself which one is the new one. Pure.
 */
/** Middle parts longer than this together aren't compared: the comment waits. */
const MOST = 6_000_000, AROUND = 3;
const says = (t: string) => /[\p{L}\p{N}]/u.test(t);
/** Each line of `was` in `now`, -1 for one that is gone: a longest run of lines both have; null when they are too long. */
function keptLines(was: readonly string[], now: readonly string[]): number[] | null {
  let same = 0, end = 0; while (same < was.length && same < now.length && was[same] === now[same]) same++;
  while (end < was.length - same && end < now.length - same && was[was.length - 1 - end] === now[now.length - 1 - end]) end++;
  const a = was.length - same - end, b = now.length - same - end, w = b + 1; if (a * b > MOST) return null;
  const run = new Uint32Array((a + 1) * w);
  for (let i = a - 1; i >= 0; i--) for (let j = b - 1; j >= 0; j--) run[i * w + j] = was[same + i] === now[same + j] ? run[(i + 1) * w + j + 1]! + 1 : Math.max(run[(i + 1) * w + j]!, run[i * w + j + 1]!);
  const to = was.map((_, i) => i < same ? i : i >= was.length - end ? i - was.length + now.length : -1);
  for (let i = 0, j = 0; i < a && j < b;) if (was[same + i] === now[same + j]) to[same + i++] = same + j++; else if (run[(i + 1) * w + j]! >= run[i * w + j + 1]!) i++; else j++;
  return to;
}
/** How often `piece` stands in `file`. Each line is looked at about twice however alike they are (Knuth, Morris and Pratt): a long file of equal lines doesn't hold the worker up. */
export function times(file: readonly string[], piece: readonly string[], same = (a: string | undefined, b: string | undefined) => a === b): number {
  const back = [0]; let n = 0;
  for (let i = 1, k = 0; i < piece.length; i++) { while (k && !same(piece[i], piece[k])) k = back[k - 1]!; if (same(piece[i], piece[k])) k++; back.push(k); }
  for (let i = 0, k = 0; i < file.length; i++) { while (k && (k === piece.length || !same(file[i], piece[k]))) k = back[k - 1]!; if (same(file[i], piece[k])) k++; if (k === piece.length) n++; }
  return n;
}
/**
 * The first line now of the `n` lines that began at line `from`; null when one of them is gone or changed, or it can't be
 * told which they are. Told is: the file is the same down to them; or they are still there with worded lines right above and
 * below, and both they with all that is unchanged above, and they with all that is unchanged below, stand once in each file.
 * Both, since of two functions that end alike one may be deleted: the end left over then fits either, from below. (With
 * nothing above, as at a file's start, three lines below will do.)
 */
export const lineNow = (was: readonly string[], now: readonly string[], from: number, n: number): number | null => linesNow(was, now)(from, n);
/** The same for several places of one file, which is compared once. */
export function linesNow(was: readonly string[], now: readonly string[]): (from: number, n: number) => number | null {
  let all: number[] | null | undefined;
  return (from, n) => {
    const at = from - 1; if (at < 0 || at + n > was.length) return null;
    if (was.slice(0, at + n).every((t, i) => t === now[i])) return from;
    const kept = all === undefined ? all = keptLines(was, now) : all; if (!kept) return null;
    const to = kept[at]!, on = (i: number) => i >= 0 && i < was.length && kept[i]! >= 0 && kept[i] === to + i - at;
    for (let i = at; i < at + n; i++) if (!on(i)) return null;
    let up = 0, down = 0; while (on(at - up - 1)) up++; while (on(at + n + down)) down++;
    const above = was.slice(at - up, at), below = was.slice(at + n, at + n + down), end = at + n === was.length;
    if (!(above.some(says) || !at && down >= AROUND) || !(below.some(says) || end && up >= AROUND)) return null;
    const once = (from: number, to: number) => times(was, was.slice(from, to)) === 1 && times(now, was.slice(from, to)) === 1;
    return (!at || once(at - up, at + n)) && (end || once(at, at + n + down)) ? to + 1 : null;
  };
}
