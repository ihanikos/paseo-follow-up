// Comments the developer writes on lines of code (invariant 1465.6): which lines, where they are after a push, and a
// suggested change. Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { asThread, codeFor, commentable, growLines, movedLines, pickLines, sideOf, splitSuggestion, withSuggestion } from "../shared/line-notes";
import { diffRows } from "../shared/diff-rows";
import { hangThreads } from "../shared/line-threads";
import { patchLines } from "../shared/pr-inbox";
import type { CodeLine } from "../shared/pr-review";

const lines = patchLines(["@@ -10,5 +10,6 @@ start", " ten", "-old eleven", "-old twelve", "+new eleven", "+new twelve", "+new thirteen", " fourteen", " fifteen", "@@ -40,3 +41,3 @@", " forty-one", "-old", "+new", " }"].join("\n"));
const at = (text: string) => lines.findIndex(l => l.text === text);
const say = (p: ReturnType<typeof pickLines>) => p && [p.side, p.from ?? null, p.line, p.code];

test("one line, or several from either end, on the side pressed", () => {
  assert.deepEqual(say(pickLines("a.ts", lines, "new", at("new twelve"))), ["new", null, 12, ["new twelve"]]);
  assert.deepEqual(say(pickLines("a.ts", lines, "new", at("new thirteen"), at("ten"))), ["new", 10, 13, ["ten", "new eleven", "new twelve", "new thirteen"]], "dragged upwards, the deleted lines between left out");
  assert.deepEqual(say(pickLines("a.ts", lines, "old", at("ten"), at("fourteen"))), ["old", 10, 13, ["ten", "old eleven", "old twelve", "fourteen"]]);
  assert.deepEqual(say(pickLines("a.ts", lines, "new", at("fifteen"), at("new"))), ["new", null, 15, ["fifteen"]], "never across lines the diff leaves out");
});
test("one column: a deleted line at either end means the old code, unless an added one is at the other", () => {
  assert.deepEqual([sideOf(lines, at("ten")), sideOf(lines, at("old eleven")), sideOf(lines, at("ten"), at("old twelve")), sideOf(lines, at("old eleven"), at("new eleven"))], ["new", "old", "old", "new"]);
});
test("GitHub takes a comment up to 3 lines from a change: a drag stops there, a press further says so", () => {
  const far = patchLines(["@@ -1,12 +1,12 @@", ...[1, 2, 3, 4, 5].map(n => ` before ${n}`), "-was", "+is", ...[1, 2, 3, 4, 5].map(n => ` after ${n}`)].join("\n"));
  const i = (t: string) => far.findIndex(l => l.text === t);
  assert.deepEqual(far.filter((_, k) => commentable(far)[k]).map(l => l.text), ["before 3", "before 4", "before 5", "was", "is", "after 1", "after 2", "after 3"]);
  assert.equal(pickLines("a.ts", far, "new", i("before 2")), null);
  assert.deepEqual(say(pickLines("a.ts", far, "new", i("is"), i("after 5"))), ["new", 6, 9, ["is", "after 1", "after 2", "after 3"]]);
  const one = pickLines("a.ts", far, "new", i("after 2"))!;
  assert.deepEqual(say(growLines(one, far, 1)), ["new", 8, 9, ["after 2", "after 3"]]);
  assert.equal(growLines(growLines(one, far, 1)!, far, 1), null, "no further than GitHub takes");
  assert.equal(growLines(one, far, -1), null, "never fewer than one");
});
const on = (o: Partial<CodeLine> = {}): CodeLine => ({ path: "a.ts", side: "new", line: 12, from: 11, code: ["new eleven", "new twelve"], head: "sha1", ...o });
test("after a push a comment goes with its lines, or waits when it can't be told where they are", () => {
  const spot = (l: CodeLine) => { const m = movedLines(l, lines, "sha2"); return m && [m.from ?? null, m.line, m.head]; };
  assert.deepEqual(spot(on()), [11, 12, "sha2"], "still there");
  assert.deepEqual(spot(on({ from: 30, line: 31 })), [11, 12, "sha2"], "moved");
  assert.equal(spot(on({ code: ["new eleven", "changed"] })), null, "its code is another now");
  assert.equal(spot(on({ side: "old" })), null, "the same words on the other side are not it");
  assert.deepEqual(spot(on({ from: undefined, line: 43, code: ["}"] })), [null, 43, "sha2"], "a brace on its own line");
  assert.equal(spot(on({ from: undefined, line: 40, code: ["}"] })), null, "a brace elsewhere says nothing");
  const twice = patchLines("@@ -1,0 +1,2 @@\n+same words\n+same words");
  assert.equal(movedLines(on({ from: undefined, line: 9, code: ["same words"] }), twice, "sha2"), null, "two places");
  assert.equal(movedLines(on({ code: [] }), lines, "sha2"), null, "nothing known of its code");
});
test("a suggested change goes in GitHub's own block and comes apart again", () => {
  for (const [words, code] of [["Why not this?", "  let a = 1;\n  let b = 2;"], ["", "one"], ["Not needed", ""], ["Say it in docs", "```sh\nnpm test\n```"], ["", "\n"]] as const)
    assert.deepEqual(splitSuggestion(withSuggestion(words, code)), { words, code });
  assert.equal(withSuggestion("Not needed", ""), "Not needed\n\n```suggestion\n```");
  assert.deepEqual(splitSuggestion("See ```suggestion``` in the docs"), { words: "See ```suggestion``` in the docs", code: null });
});
test("an unsent comment stands under its last line; one whose code is gone at the file's top, with the old code", () => {
  const rows = diffRows(lines, "split"), hung = hangThreads(rows, lines, [asThread("note:1", on(), "Words", 1), asThread("note:2", on(), "Words", 2, true)]);
  assert.deepEqual([...hung.at.values()].flatMap(h => h.new.map(t => t.id)), ["note:1"]);
  assert.deepEqual(hung.top.map(t => [t.id, t.was]), [["note:2", { from: 11, lines: ["new eleven", "new twelve"] }]]);
});

test("the same words in several places: the lines around tell which is meant, else it waits", () => {
  const same = ["+start", "+return null;", "+one", "+return null;", "+two", "+return null;"], was = patchLines(["@@ -0,0 +1,6 @@", ...same].join("\n")), now = patchLines(["@@ -0,0 +1,7 @@", "+const a = 1;", ...same].join("\n"));
  const third = pickLines("a.ts", was, "new", was.findIndex(l => l.new === 4))!; assert.deepEqual(third.around, [["one", "return null;", "start"], ["two", "return null;"]]);
  assert.equal(movedLines({ ...third, head: "sha1" }, now, "sha2")!.line, 5, "one line was added above: never the copy that stands on its old number"); assert.equal(movedLines({ ...third, head: "sha1" }, was, "sha2")!.line, 4);
  const { around: _, ...bare } = third; assert.equal(movedLines({ ...bare, head: "sha1" }, now, "sha2"), null, "nothing known of the lines around");
  const all = patchLines("@@ -0,0 +1,9 @@\n" + Array.from({ length: 9 }, () => "+x();").join("\n")); assert.equal(movedLines({ ...pickLines("a.ts", all, "new", all.findIndex(l => l.new === 5))!, head: "sha1" }, all, "sha2"), null, "several fit as well");
  const once = movedLines(movedLines({ ...third, head: "sha1" }, now, "sha2")!, was, "sha3")!; assert.equal(once.line, 4, "and again after the next push");
});
test("the only place with the same words isn't the comment's own unless a line around it says so too", () => {
  const was = patchLines("@@ -0,0 +19,3 @@\n+if (!a) {\n+  return null;\n+}"), on = { ...pickLines("a.ts", was, "new", 2)!, head: "sha1" }; assert.equal(on.line, 20);
  const now = (...l: string[]) => movedLines(on, patchLines(`@@ -0,0 +301,${l.length} @@\n` + l.map(x => `+${x}`).join("\n")), "sha2")?.line ?? null;
  assert.equal(now("const b = read();", "  return null;", "done();"), null, "another function's");
  assert.equal(now("if (!b) {", "  return null;", "}"), null, "a brace beside it says nothing");
  assert.equal(now("if (!a) {", "  return null;", "done();"), 302, "its own, moved");
  const { around: _, ...bare } = on; assert.equal(movedLines(bare, patchLines("@@ -0,0 +301,1 @@\n+  return null;"), "sha2"), null, "saved without the lines around");
  const there = (...l: string[]) => patchLines("@@ -0,0 +19,3 @@\n" + l.map(x => `+${x}`).join("\n")), other = there("const b = read();", "  return null;", "done();");
  assert.equal(movedLines(on, other, "sha2"), null, "the same number, and nothing around it is the same"); assert.equal(movedLines(bare, other, "sha2")!.line, 20, "the same number, nothing known around it");
  const two = { ...bare, from: 20, line: 21, code: ["  return null;", "}"] }; assert.equal(movedLines(two, patchLines("@@ -0,0 +301,2 @@\n+  return null;\n+}"), "sha2"), null, "a line and a brace are one line");
});
test("a suggested change keeps up with the lines its comment is on", () => {
  assert.equal(codeFor("a\nb", ["a", "b"], ["c"]), "c", "nobody edited it: the lines themselves"); assert.equal(codeFor("A\nb", ["a", "b"], ["a", "b", "c"]), "A\nb\nc", "a line more: applying it must not delete that line");
  assert.equal(codeFor("A\nb\nc", ["a", "b", "c"], ["a", "b"]), "A\nb"); assert.equal(codeFor("A\nB", ["a", "b"], ["a"]), "A\nB"); assert.equal(codeFor("", ["a"], ["a", "b"]), "b"); assert.equal(codeFor("A", ["a"], ["x", "y"]), "A");
});
