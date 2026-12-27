import { test } from "node:test";
import assert from "node:assert/strict";
import { ALL_PATCH_LINES, diffRows, openMore } from "../shared/diff-rows";
import { OPEN_RANGES_MAX, patchLines } from "../shared/pr-inbox";
import { openedRanges, patchFits, unfoldPatch, type LineRange } from "../server/unfold";

// Opening the unchanged lines between hunks (invariant `unfolding-reads-one-file-once`); invented code only.
const PATCH = "@@ -4,4 +4,5 @@ function a() {\n l4\n-was\n+l5\n+l6\n l7\n l8\n@@ -30,4 +31,4 @@ function b() {\n l31\n-x\n+l32\n l33\n l34";
const TEXT = Array.from({ length: 40 }, (_, i) => `l${i + 1}`);
const open = (...ranges: LineRange[]) => patchLines(unfoldPatch(PATCH, TEXT, ranges));
const gaps = (lines = patchLines(PATCH), total: number | null = TEXT.length) => diffRows(lines, "split", total).flatMap(r => r.kind === "gap" ? [[r.from, r.hidden]] : []);

test("each bar says which lines it hides, the last one only once the file's length is known", () => {
  assert.deepEqual(gaps(), [[1, 3], [9, 22]], "the last hunk ends in two lines, so the file ends there");
  const more = patchLines(`${PATCH}\n l35`);
  assert.deepEqual(diffRows(more, "one", null).at(-1), { kind: "gap", line: -1, from: 36, hidden: null, where: "" });
  assert.deepEqual(diffRows(more, "one", 40).at(-1), { kind: "gap", line: -1, from: 36, hidden: 5, where: "" });
  assert.equal(diffRows(more, "one", 35).at(-1)!.kind, "code", "the file ends here");
  assert.equal(diffRows(more, "one").at(-1)!.kind, "code", "not asked for");
});

test("lines open from the bar's top, from its bottom, and whole; the bar keeps what is left", () => {
  assert.deepEqual(gaps(open([9, 12])), [[1, 3], [13, 18]]);
  assert.deepEqual(gaps(open([27, 30])), [[1, 3], [9, 18]]);
  assert.deepEqual(gaps(open([9, 12], [27, 30])), [[1, 3], [13, 14]]);
  assert.deepEqual(gaps(open([1, 3], [9, 30])), []);
  assert.deepEqual(gaps(open([15, 18])), gaps(), "lines that touch no hunk wait for the ones between");
  assert.equal(unfoldPatch(PATCH, TEXT, [[15, 18]]).split("\n").length, PATCH.split("\n").length);
});

test("every line keeps its own numbers and text on both sides, past the end of the file too", () => {
  const lines = open([1, 3], [9, 30], [35, 90]);
  assert.deepEqual(lines.flatMap(l => l.new ? [l.new] : []), TEXT.map((_, i) => i + 1));
  assert.deepEqual(lines.flatMap(l => l.old ? [l.old] : []), Array.from({ length: 39 }, (_, i) => i + 1));
  assert.ok(lines.every(l => !l.new || l.text === `l${l.new}`));
  assert.equal(lines.find(l => l.new === 9)!.old, 8);
});

test("an insertion and a removal with nothing beside them open too", () => {
  const patch = "@@ -12,0 +13 @@\n+a\n@@ -20 +20,0 @@\n-b";
  assert.deepEqual(gaps(patchLines(patch), null), [[1, 12], [14, 7]]);
  const lines = patchLines(unfoldPatch(patch, TEXT, [[1, 12], [14, 25]]));
  assert.deepEqual(gaps(lines, 25), []);
  assert.deepEqual(lines.flatMap(l => l.old ? [l.old] : []), Array.from({ length: 25 }, (_, i) => i + 1));
});

/** Presses on one file's bars over a reader each test answers by hand; `drawn` is what the page shows. */
function presses() {
  const waiting = new Set<readonly [number, number]>(), sent: { open: string; ok: () => void; no: () => void }[] = [];
  let drawn: readonly (readonly [number, number])[] | undefined;
  const say = (open?: readonly (readonly [number, number])[]) => (open ?? []).map(r => r[0]).join();
  const press = async (from: number) => {
    const p = await openMore(waiting, [from, from + 9], () => drawn, open => new Promise<{ open: (readonly [number, number])[] }>((res, rej) => sent.push({ open: say(open), ok: () => res({ open }), no: () => rej(new Error("HTTP 502")) })));
    if (p) drawn = p.open;
  };
  return { press, sent, drawn: () => say(drawn), settle: () => new Promise(r => setImmediate(r)) };
}

test("unfolding-reads-one-file-once: a press that failed leaves nothing for the next one to open", async () => {
  const f = presses();
  const a = f.press(10); f.sent[0]!.no(); await assert.rejects(a, /502/);
  const b = f.press(50); assert.equal(f.sent[1]!.open, "50", "only what was pressed"); f.sent[1]!.ok(); await b;
  const again = f.press(10); assert.equal(f.sent[2]!.open, "50,10", "the same bar again, once"); f.sent[2]!.ok(); await again;
  assert.equal(f.drawn(), "50,10");
});

test("unfolding-reads-one-file-once: presses that overlap all open, in whatever order they answer or fail", async () => {
  const late = presses();
  const a = late.press(10), b = late.press(50); assert.equal(late.sent[1]!.open, "10,50");
  late.sent[1]!.ok(); await b; late.sent[0]!.ok(); await a;
  assert.equal(late.drawn(), "10,50", "the older answer never closes the newer one's lines");
  // The first fails while the second, which asked for it too, is out; a third asked without it.
  const f = presses();
  const one = f.press(10), two = f.press(50); f.sent[0]!.no(); await assert.rejects(one);
  const three = f.press(90); assert.equal(f.sent[2]!.open, "50,90");
  f.sent[1]!.ok(); await two; f.sent[2]!.ok(); await f.settle();
  assert.equal(f.sent[3]!.open, "10,50,90", "asked again with what is drawn by now"); f.sent[3]!.ok(); await three;
  assert.equal(f.drawn(), "10,50,90");
});

test("opened lines that touch or overlap come back as one, so presses never add up to the ask's limit", async () => {
  type R = readonly [number, number];
  let drawn: readonly R[] = [], most = 0;
  const press = async (r: R) => { const p = await openMore(new Set<R>(), r, () => drawn, async open => { most = Math.max(most, open.length); return { open: openedRanges(open, 20_000, ALL_PATCH_LINES) as R[] }; }); if (p) drawn = p.open; };
  for (let n = 0; n < OPEN_RANGES_MAX * 2; n++) await press([1 + n * 2, 2 + n * 2]);
  assert.deepEqual([drawn, most], [[[1, 2 * (OPEN_RANGES_MAX * 2)]], 2], "an ask is what is open and what was pressed");
  drawn = [[1, 20]]; await press([15, 30]); assert.deepEqual(drawn, [[1, 30]], "overlapping");
  await press([40, 50]); await press([31, 39]); assert.deepEqual(drawn, [[1, 50]], "the lines between join both");
  // One stretch opens at most ALL_PATCH_LINES: a longer gap's rest is a range of its own and still opens.
  drawn = []; await press([9, 9_000]); assert.deepEqual(drawn, [[9, 8 + ALL_PATCH_LINES]]);
  await press([9 + ALL_PATCH_LINES, 9_000]); assert.deepEqual(drawn, [[9, 8 + ALL_PATCH_LINES], [9 + ALL_PATCH_LINES, 9_000]]);
  assert.deepEqual(openedRanges([[50, 60], [3, 9]], 40, 5_000), [[3, 9]], "nothing past the file's end");
});

test("a press an earlier answer already covers asks for nothing more", async () => {
  type R = readonly [number, number];
  let drawn: readonly R[] = [[1, 40]]; let reads = 0;
  // Meanwhile a newer answer drew one stretch that holds these lines and more this ask didn't have.
  const p = await openMore(new Set<R>(), [50, 59], () => drawn, async open => { reads++; drawn = [[1, 90]]; return { open: open as R[] }; });
  assert.equal(p, null); assert.equal(reads, 1);
});

test("a patch fits only the file it is of", () => {
  assert.ok(patchFits(PATCH, TEXT));
  assert.ok(patchFits("@@ -12,0 +13 @@\n+l13\n@@ -20 +20,0 @@\n-b\n\\ No newline at end of file", TEXT));
  assert.ok(!patchFits(PATCH, ["pushed", ...TEXT]), "a line more above");
  assert.ok(!patchFits(PATCH, TEXT.slice(0, 33)), "the file ends before the patch does");
  assert.ok(!patchFits(PATCH, TEXT.map((l, i) => i === 31 ? "x" : l)), "an added line that isn't there");
});

test("how GitHub decoded a file never tells two heads apart, its lines do", () => {
  const patch = "@@ -1,3 +1,4 @@\n const caf\u00e9 = 1;\n+const next = 2;\n const last = 3;";
  const text = ["const caf\u00e9 = 1;", "const next = 2;", "const last = 3;"].join("\n");
  const read = (b: Buffer) => b.toString("utf8").split("\n");
  assert.ok(patchFits(patch, read(Buffer.from(text, "latin1"))), "Latin-1");
  assert.ok(patchFits(patch, read(Buffer.from(`\ufeff${text}`))), "a byte order mark the patch doesn't have");
  assert.ok(patchFits(patch, read(Buffer.from(text, "utf16le"))), "UTF-16");
  assert.ok(!patchFits(patch, read(Buffer.from(text.replace("next", "other"), "latin1"))), "another head's line");
});
