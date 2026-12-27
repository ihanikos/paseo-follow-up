import { test } from "node:test";
import assert from "node:assert/strict";
import { chunkHeights, CHUNK_ROWS, diffRows, GAP_H, guessedHeight, inBand, LINE_H, wrappedLines } from "../shared/diff-rows";
import { patchLines, PATCH_LINES } from "../shared/pr-inbox";
import { filesView, filesViewPatch } from "../shared/file-tree";
import { filesAllFixture } from "../scripts/files-all-fixture.mjs";

// The All view's rows and their heights (invariant `all-files-read-in-one-scroll`); invented code only.
const PATCH = "@@ -4,4 +4,5 @@ function a() {\n one\n-two\n-three\n+TWO\n+THREE\n+FOUR\n five\n@@ -20,2 +21,2 @@\n x\n-y\n+z\n\\ No newline at end of file";

test("side by side: a removed run stands beside the added run after it, line by line", () => {
  const lines = patchLines(PATCH);
  const say = (i: number | null) => i === null ? "" : lines[i]!.text;
  const rows = diffRows(lines, "split").map(r => r.kind === "code" ? [say(r.old), say(r.new)] : r.kind === "gap" ? `${r.hidden} ${r.where}` : "note");
  assert.deepEqual(rows, ["3 function a() {", ["one", "one"], ["two", "TWO"], ["three", "THREE"], ["", "FOUR"], ["five", "five"], "12 ", ["x", "x"], ["y", "z"], "note"]);
});

test("one column keeps the patch's order, with the same gaps", () => {
  const lines = patchLines(PATCH);
  const rows = diffRows(lines, "one");
  assert.deepEqual(rows.flatMap(r => r.kind === "gap" ? [r.hidden] : []), [3, 12]);
  assert.deepEqual(rows.flatMap(r => r.kind === "code" ? [r.new ?? r.old] : []), [1, 2, 3, 4, 5, 6, 7, 9, 10, 11]);
});

test("every line of every patch is drawn once on its side, in both layouts", () => {
  for (const patch of Object.values(filesAllFixture().patches)) {
    const lines = patchLines(patch, 5000);
    for (const layout of ["split", "one"] as const) {
      const rows = diffRows(lines, layout);
      const side = (s: "old" | "new") => rows.flatMap(r => r.kind === "code" && r[s] !== null ? [r[s]!] : []);
      assert.deepEqual(side("old"), lines.flatMap((l, i) => l.kind === "del" || l.kind === "context" ? [i] : []));
      assert.deepEqual(side("new"), lines.flatMap((l, i) => l.kind === "add" || l.kind === "context" ? [i] : []));
    }
  }
});

test("a new file and an insertion hide what they hide: nothing, and the line inserted after", () => {
  assert.equal(diffRows(patchLines("@@ -0,0 +1,2 @@\n+a\n+b"), "split").some(r => r.kind === "gap"), false);
  assert.deepEqual(diffRows(patchLines("@@ -12,0 +13 @@\n+a"), "split")[0], { kind: "gap", line: 0, from: 1, hidden: 12, where: "" });
});

test("a line's wraps: at a space, under its indent, and inside a word longer than the column", () => {
  assert.equal(wrappedLines("short", 10, 40), 1);
  assert.equal(wrappedLines("aaaa bbbb cccc", 10, 40), 2);
  assert.equal(wrappedLines("    aaaa bbbb cccc", 9, 40), 3, "the wrapped rest hangs under the indent, so it has 5 columns");
  assert.equal(wrappedLines("x".repeat(25), 10, 40), 3);
  assert.equal(wrappedLines("", 10, 40), 1);
});

test("chunks add up to their rows, and the band picks the ones it touches", () => {
  const lines = patchLines(`@@ -0,0 +1,45 @@\n${Array.from({ length: 45 }, () => "+x").join("\n")}`);
  assert.deepEqual(chunkHeights(diffRows(lines, "split"), lines, 80, 40), [...Array.from({ length: Math.floor(45 / CHUNK_ROWS) }, () => CHUNK_ROWS * LINE_H), 45 % CHUNK_ROWS * LINE_H]);
  assert.deepEqual(inBand([100, 100, 100], 50, 0, 60), [0, 1]);
  assert.deepEqual(inBand([100, 100, 100], 50, 150, 250), [1, 2]);
  assert.deepEqual(inBand([100, 100, 100], 50, 400, 500), [3, 3]);
  assert.ok(guessedHeight(100, 0, "split") >= 100 * LINE_H + GAP_H);
});

test("All is its own saved choice; anything unknown still reads the list or tree (invariant 7)", () => {
  assert.equal(filesView({ prs_files_view: "tree", view_choices: { prs_files: "all" } }), "all");
  assert.equal(filesView({ prs_files_view: "tree", view_choices: { prs_files: "everything" } }), "tree");
  const tree = { prs_files_view: "tree", view_choices: { prs_diff: "one" } };
  assert.deepEqual(filesViewPatch("all")(tree), { view_choices: { prs_files: "all", prs_diff: "one" } }, "the tree under it stays");
  assert.deepEqual(filesViewPatch("list")({ ...tree, ...filesViewPatch("all")(tree) }), { prs_files_view: "list", view_choices: { prs_diff: "one" } });
  assert.equal(patchLines(Array.from({ length: 900 }, () => "+x").join("\n")).length, PATCH_LINES, "the list's patch keeps its cut");
});
