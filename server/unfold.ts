// The All view's opened lines (invariant `unfolding-reads-one-file-once`): the patch GitHub gave, with unchanged lines
// of the file put back where the developer asked for them. Done here, so the client draws one more patch and ships none of it.

/** New-side line numbers, both ends in. */
export type LineRange = readonly [number, number];

/**
 * What `ranges` open in a file of `length` lines: at most `max` lines from each, and those that touch or overlap as one
 * (up to `max` again, so the next ask's bound never closes any). The client sends the last answer's ranges with each
 * press, so its asks stay short however many presses came before (`OPEN_RANGES_MAX`).
 */
export function openedRanges(ranges: readonly LineRange[], length: number, max: number): [number, number][] {
  const out: [number, number][] = [];
  for (const [a, b] of ranges.map(([a, b]): LineRange => [a, Math.min(b, a + max - 1, length)]).filter(([a, b]) => a <= b).sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1), end = Math.max(last?.[1] ?? 0, b);
    if (last && a <= last[1] + 1 && end - last[0] < max) last[1] = end; else out.push([a, b]);
  }
  return out;
}

/**
 * Whether `patch` is of this very file: every line it keeps or adds stands in `text` at its number. GitHub's reads don't
 * move together after a push, so a patch of one head can come beside the file of another. Only printable ASCII is
 * compared: GitHub may decode a Latin-1 file, a byte order mark or a broken byte otherwise than this file was.
 */
export function patchFits(patch: string, text: readonly string[]): boolean {
  const plain = (s: string | undefined) => s?.replace(/[^\x20-\x7e]/g, "");
  let now = 1;
  for (const raw of patch.split("\n")) {
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(raw);
    if (m) now = Number(m[1]) + (m[2] === "0" ? 1 : 0);
    else if ((raw[0] === " " || raw[0] === "+") && plain(text[now++ - 1]) !== plain(raw.slice(1))) return false;
  }
  return true;
}

/**
 * `patch` with the lines of `ranges` in place, each beside the hunk it touches. A hunk whose lines above were opened
 * starts that much earlier, so what is still hidden follows from the hunk headers alone. Lines that touch no hunk wait
 * for the ones between. `text`: the whole new file.
 */
export function unfoldPatch(patch: string, text: readonly string[], ranges: readonly LineRange[]): string {
  const open = (n: number) => n >= 1 && n <= text.length && ranges.some(([a, b]) => n >= a && n <= b);
  const out: string[] = [];
  let old = 1, now = 1; // the next line on each side
  const put = () => { if (!out.length) out.push("@@ -1 +1 @@"); out.push(` ${text[now - 1]}`); old++; now++; };
  for (const raw of patch.split("\n")) {
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(raw);
    if (m) {
      // "-12,0" is an insertion after line 12, so line 12 itself is left out too.
      const start = Number(m[1]) + (m[2] === "0" ? 1 : 0), top = Number(m[3]) + (m[4] === "0" ? 1 : 0);
      while (now < top && open(now)) put();
      let up = 0; while (top - up > now && open(top - up - 1)) up++;
      old = start - up; now = top - up;
      out.push(`@@ -${old} +${now} @@${m[5]}`);
      while (now < top) put();
      continue;
    }
    if (raw[0] === "+") now++; else if (raw[0] === "-") old++; else if (raw[0] !== "\\") { old++; now++; }
    out.push(raw);
  }
  while (open(now)) put();
  return out.join("\n");
}
