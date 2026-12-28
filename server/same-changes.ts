/**
 * Whether a PR's own changes are the same on two commits (`the-same-changes-need-no-second-look`, invariant 1465), told from
 * GitHub's own list of its files on each: a PR in a stack moves to a new commit whenever one below it does, and mostly
 * nothing of its own changed. As `git patch-id` compares, by the lines and not by their numbers; and where the numbers
 * moved, only when the base's own changes moved them there. Anything that can't be told is a change. Pure.
 */
import { linesNow } from "./line-moves";
/** A changed file as GitHub's files page has it. `head`: the commit that page was made for. */
export type PageFile = { patch: string | null; head: string | undefined; status: string; from: string; plus: number; minus: number; blob: string | null };
/** A PR's whole diff on one commit, as it was read. `torn`: read twice, and not the same. */
export type Diff = { total: number; files: Map<string, PageFile>; torn?: boolean };
/** Files whose hunks moved that are read whole, and hunks looked for in them; more are taken as changed. */
export const MOVED_FILES = 12; const MOVED_HUNKS = 60;
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;
type Hunk = { from: number; n: number; to: number; heading: string; lines: string[] };

/** The hunks of a patch that is there from its first to its last line; null when GitHub cut it short or it doesn't add up. */
function hunksOf(f: PageFile): Hunk[] | null {
  if (f.patch === null) return null;
  const out: Hunk[] = []; let plus = 0, minus = 0, old = 0, now = 0;
  const whole = () => old === 0 && now === 0;
  for (const l of f.patch.split("\n")) {
    if (whole()) { const h = HUNK.exec(l); if (h) { old = +(h[2] ?? 1); now = +(h[4] ?? 1); out.push({ from: +h[1]!, n: old, to: +h[3]!, heading: h[5]!, lines: [] }); continue; } if (l[0] !== "\\") return null; }
    const h = out.at(-1); if (!h) return null;
    h.lines.push(l);
    if (l[0] === "+") { plus++; now--; } else if (l[0] === "-") { minus++; old--; } else if (l[0] === " ") { old--; now--; } else if (l[0] !== "\\") return null;
    if (old < 0 || now < 0) return null;
  }
  return whole() && plus === f.plus && minus === f.minus ? out : null;
}
/** What a file's change says, without where it stands; null when that isn't known. A file with no lines to show (an image, a rename) is its content. */
const says = (f: PageFile): string | null => {
  const h = hunksOf(f), of = [f.status, f.from];
  if (h) return JSON.stringify([...of, h.map(x => [x.heading, x.lines])]);
  return f.patch === null && !f.plus && !f.minus && f.blob ? JSON.stringify([...of, f.blob]) : null;
};
const places = (f: PageFile) => (hunksOf(f) ?? []).map(h => h.from).join();
export const sameFile = (a: PageFile, b: PageFile) => says(a) !== null && says(a) === says(b) && places(a) === places(b);

/** How many files are another change now, and those with the same lines elsewhere in the file, still to be looked for (`sameSpot`). Null: it can't be told. */
export function changedFiles(was: Diff | undefined, now: Diff | undefined): { changed: number; moved: string[] } | null {
  if (!was || !now || [was, now].some(d => d.torn || !d.total || d.files.size !== d.total)) return null;
  let changed = 0; const moved: string[] = [];
  for (const path of new Set([...was.files.keys(), ...now.files.keys()])) {
    const a = was.files.get(path), b = now.files.get(path); if (!a || !b) { changed++; continue; }
    const x = says(a), y = says(b); if (x === null || y === null) return null;
    if (x !== y) changed++; else if (places(a) !== places(b)) moved.push(path);
  }
  return { changed, moved };
}
/** The file before the PR's change: its hunks taken back out of it. Null: they aren't in it. */
function before(text: readonly string[], hunks: readonly Hunk[]): string[] | null {
  const out: string[] = []; let at = 0;
  for (const h of hunks) {
    // A hunk with no line left on this side names the line before it.
    const start = h.lines.some(l => l[0] === "+" || l[0] === " ") ? h.to - 1 : h.to; if (start < at || start > text.length) return null;
    out.push(...text.slice(at, start)); at = start;
    for (const l of h.lines) { if (l[0] === "\\") continue; if (l[0] !== "+") out.push(l.slice(1)); if (l[0] !== "-" && text[at++] !== l.slice(1)) return null; }
  }
  out.push(...text.slice(at)); return out;
}
/**
 * The same lines at other numbers: at the same spot all the same? Only when the file as it was before the PR moved there,
 * hunk by hunk. Of two functions that read alike, a change that went from one to the other has the same lines and isn't the same.
 */
export function sameSpot(a: PageFile, b: PageFile, textA: readonly string[], textB: readonly string[]): boolean {
  const was = hunksOf(a), now = hunksOf(b); if (!was || !now || was.length !== now.length || was.length > MOVED_HUNKS) return false;
  const x = before(textA, was), y = before(textB, now); if (!x || !y) return false;
  const to = linesNow(x, y);
  return was.every((h, i) => h.n > 0 && to(h.from, h.n) === now[i]!.from);
}
