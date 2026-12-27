// The All view's opened lines (invariant `unfolding-reads-one-file-once`): the patch GitHub gave, with unchanged lines
// of the file put back where the developer asked for them. Done here, so the client draws one more patch and ships none of it.

/** New-side line numbers, both ends in. */
export type LineRange = readonly [number, number];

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
