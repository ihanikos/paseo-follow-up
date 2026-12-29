// Comments the developer writes on lines of code (invariant 1465.6): which lines, where they are after a push, and a
// suggested change. Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { lineNow, times } from "../server/line-moves";
import { asThread, codeFor, commentable, growLines, movedLines, pickLines, selectedLines, sideOf, splitSuggestion, withSuggestion } from "../shared/line-notes";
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
test("selected code is its whole lines on its side; over two files, both sides or lines GitHub doesn't take there is nothing to write on", () => {
  type Side = "old" | "new" | "both"; const spot = (text: string, side: Side, path = "a.ts") => ({ path, side, i: at(text) });
  const take = (over: ReturnType<typeof spot>[], ends = true, on?: Side) => { const got = selectedLines(over, on, ends, () => lines); return got && (say(got.lines) ?? "far"); };
  assert.deepEqual(take([spot("ten", "both"), spot("new eleven", "both"), spot("new twelve", "both")]), ["new", 10, 12, ["ten", "new eleven", "new twelve"]]);
  assert.deepEqual(take([spot("old eleven", "both"), spot("old twelve", "both")]), ["old", 11, 12, ["old eleven", "old twelve"]]);
  assert.equal(take([spot("old twelve", "both"), spot("new eleven", "both")]), null, "one column, from the old code into the new");
  const row = [spot("old eleven", "old"), spot("new eleven", "new"), spot("old twelve", "old"), spot("new twelve", "new")];
  assert.deepEqual(take(row.slice(0, 3)), ["old", 11, 12, ["old eleven", "old twelve"]], "side by side: what lies between on the other side doesn't count");
  assert.equal(take(row), null, "it ends on the other side"); assert.deepEqual(take(row, false), ["old", 11, 12, ["old eleven", "old twelve"]], "it only reached the start of the line after"); assert.equal(selectedLines(row, "old", false, () => lines)!.last, 2);
  assert.deepEqual(take(row.slice(1, 3), true, "old"), ["old", null, 12, ["old twelve"]], "begun right of a line's text: that line isn't selected, but the side is its own"); assert.equal(take(row.slice(1, 2), false, "old"), null);
  assert.equal(take([spot("ten", "new"), spot("ten", "new", "b.ts")]), null); assert.equal(take([]), null);
  assert.equal(take([spot("fifteen", "new"), spot("forty-one", "new")]), "far", "lines are left out between them");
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
test("after a push a comment stands where the worker says its lines are, if the diff shows its code there", () => {
  const spot = (l: CodeLine, first: number | null) => { const m = movedLines(l, lines, "sha2", first); return m && [m.from ?? null, m.line, m.head]; };
  assert.deepEqual(spot(on(), 11), [11, 12, "sha2"], "still there"); assert.deepEqual(spot(on({ from: 30, line: 31 }), 11), [11, 12, "sha2"], "moved");
  assert.equal(spot(on(), null), null, "nobody can tell"); assert.equal(spot(on(), 12), null, "the diff has other code there"); assert.equal(spot(on(), 300), null, "the diff doesn't show it");
  assert.equal(spot(on({ side: "old" }), 11), null, "the other side's code is another"); assert.equal(spot(on({ code: [] }), 11), null, "nothing known of its code");
  const far = patchLines("@@ -1,6 +1,5 @@\n a();\n b();\n c();\n d();\n e();\n-gone();"); assert.equal(movedLines(on({ from: undefined, line: 9, code: ["a();"] }), far, "sha2", 1), null, "GitHub takes no comment there now");
});
test("a suggested change goes in GitHub's own block and comes apart again", () => {
  for (const [words, code] of [["Why not this?", "  let a = 1;\n  let b = 2;"], ["", "one"], ["Not needed", ""], ["Say it in docs", "```sh\nnpm test\n```"], ["", "\n"]] as const)
    assert.deepEqual(splitSuggestion(withSuggestion(words, code)), { words, code });
  assert.equal(withSuggestion("Not needed", ""), "Not needed\n\n```suggestion\n```");
  assert.deepEqual(splitSuggestion("See ```suggestion``` in the docs"), { words: "See ```suggestion``` in the docs", code: null });
  const two = "Use this pattern:\n```suggestion\nx\n```"; assert.deepEqual(splitSuggestion(withSuggestion(two, "y")), { words: two, code: "y" }, "the last one is the change"); assert.deepEqual(splitSuggestion(`${two}\n\nOr not.`), { words: `${two}\n\nOr not.`, code: null });
});
test("an unsent comment stands under its last line; one whose code is gone at the file's top, with the old code", () => {
  const rows = diffRows(lines, "split"), hung = hangThreads(rows, lines, [asThread("note:1", on(), "Words", 1), asThread("note:2", on(), "Words", 2, true)]);
  assert.deepEqual([...hung.at.values()].flatMap(h => h.new.map(t => t.id)), ["note:1"]);
  assert.deepEqual(hung.top.map(t => [t.id, t.was]), [["note:2", { from: 11, lines: ["new eleven", "new twelve"] }]]);
});

const file = (...l: string[]) => l, guard = ["  if (!card) {", "    return null;", "  }"], fn = (name: string, ...l: string[]) => [`function ${name}(card) {`, ...l, "}", ""];
test("the same words in several places: the lines around tell which is meant, else it waits", () => {
  const same = ["start", "return null;", "one", "return null;", "two", "return null;"];
  assert.equal(lineNow(same, ["const a = 1;", ...same], 4, 1), 5, "one line was added above: never the copy that stands on its old number"); assert.equal(lineNow(same, same, 4, 1), 4);
  assert.equal(lineNow(same, [...same, "more"], 4, 1), 4, "nothing above it changed"); const x = Array.from({ length: 9 }, () => "x();"); assert.equal(lineNow(x, ["new();", ...x], 5, 1), null, "several fit as well");
  assert.equal(lineNow(same, ["const a = 1;", ...same], 7, 1), null, "no such line"); assert.equal(lineNow(same, ["const a = 1;", ...same], 6, 2), null, "nor one that goes past the end");
});
test("a line is told by worded lines above and below it that are still there: one of them, or a brace, says nothing", () => {
  const was = ["const top = 1;", "if (!a) {", "  return null;", "done();", "last();"], to = (...now: string[]) => lineNow(was, ["import x;", ...now], 3, 1);
  assert.equal(to(...was), 4); assert.equal(to("const top = 1;", "if (!a) {", "  return null;", "other();", "last();"), null, "only the line above"); assert.equal(to("const top = 1;", "if (!b) {", "  return null;", "done();", "last();"), null, "only the line below");
  assert.equal(to("const top = 1;", "if (!a) {", "done();", "last();"), null, "gone"); assert.equal(to("const top = 1;", "if (!a) {", "  return 0;", "done();", "last();"), null, "changed");
  const braces = ["old();", "}", "mine();", "}", "gone();"]; assert.equal(lineNow(braces, ["x();", "}", "mine();", "}", "y();"], 3, 1), null, "only braces around it are left");
});
test("lines deleted at the very top of a file: a comment further down is still on its line", () => {
  const cap = ["function cap() {", "return 40;", "done();"];
  for (const top of [["import x;"], ["import x;", "const y = 1;"], ["import x;", "", "const y = 1;"]]) { assert.equal(lineNow([...top, ...cap], cap, top.length + 2, 1), 2, `${top.length} deleted`); assert.equal(lineNow(cap, [...top, ...cap], 2, 1), top.length + 2, "and put back"); }
});
test("a-place-that-repeats-is-no-proof: one function's guard is taken out, and another has had the same one all along", () => {
  const pay = (...l: string[]) => fn("pay", ...l), refund = fn("refund", ...guard, "  charge(card);", "  giveBack(card);"), rest = fn("other", "  a();", "  b();", "  c();");
  const was = file(...pay(...guard, "  charge(card);", "  log(card);"), ...rest, ...refund);
  assert.equal(lineNow(was, file("// Cards", ...pay("  charge(card);", "  log(card);"), ...rest, ...refund), 3, 1), null, "never refund()'s, whatever the diff shows of it");
  assert.equal(lineNow(was, file(...pay("  assertCard(card);", "  charge(card);", "  log(card);"), ...rest, ...refund), 3, 1), null); assert.equal(lineNow(was, refund, 3, 1), null, "pay() is gone");
  assert.equal(lineNow(was, file("// Cards", ...was), 3, 1), 4, "both still there: the one in its own function"); assert.equal(lineNow(was, file(...was, "// End"), 3, 1), 3);
  // Two functions that read the same for as far as is looked: nobody knows which one is left.
  const twin = ["log(card);", ...guard, "  charge(card);", "log(card);", ""], two = [...twin, ...twin]; assert.equal(lineNow(two, ["// Cards", ...twin], 3, 1), null); assert.equal(lineNow(two, ["// Cards", ...two], 3, 1), null, "nor when both are");
});
test("a-place-that-repeats-is-no-proof: of two functions that end alike one is deleted, and something earlier in the file changes too", () => {
  const end = ["  log(card);", "  charge(card);", "  return ok(card);"], pay = fn("pay", "  check(card);", ...end), refund = fn("refund", "  find(card);", ...end), last = fn("last", "  bye();"), was = ["import a;", "", ...pay, ...refund, ...last], theirs = 2 + pay.length + 5;
  assert.equal(was[theirs - 1], "  return ok(card);"); const to = (...now: string[]) => lineNow(was, now, theirs, 1);
  assert.equal(to("import a;", "import b;", "", ...pay, ...last), null, "an import"); assert.equal(to("import a;", "", ...fn("pay", "  check(card, 2);", ...end), ...last), null, "a line of the one that stays"); assert.equal(to("import a;", "", ...pay, ...last), null, "nothing else");
  assert.equal(to("import a;", "import b;", "", ...refund, ...last), theirs + 1 - pay.length, "the other one is deleted: it goes along"); assert.equal(lineNow(was, ["import a;", "import b;", "", ...refund, ...last], 7, 1), null, "and the deleted one's waits"); assert.equal(to("import b;", ...was), theirs + 1, "both still there");
  const one = (name: string, n: number) => [`test("${name}", async () => {`, `  const w = await start(${n});`, "  await w.send();", "  assert.equal(w.sent, 1);", "});"];
  assert.equal(lineNow(["import x;", ...one("once", 1), ...one("after a restart", 2), ...one("late", 3)], ["import x;", "import y;", ...one("once", 1), ...one("late", 3)], 10, 1), null, "the middle one of three tests");
});
test("two files too long to compare: the comment waits, and an equal beginning still says where it is", () => {
  const long = (s: string) => Array.from({ length: 2600 }, (_, i) => `${s}${i}();`), was = ["top();", ...long("a"), "mine();", ...long("b")], now = ["top();", ...long("c"), "mine();", ...long("d")], mine = was.indexOf("mine();") + 1;
  assert.equal(lineNow(was, now, mine, 1), null); assert.equal(lineNow(was, now, 1, 1), 1); assert.equal(lineNow(was, ["new();", ...was], mine, 1), mine + 1, "long, and hardly changed");
});
/** By its text, line `b` of `now` is line `a` of `was` (from 1): among the unbroken like lines around both, inside their function, is one that each file has once. */
const sameSpot = (was: string[], a: number, now: string[], b: number) => { const once = (t: string) => [was, now].every(f => f.filter(x => x === t).length === 1); for (const step of [-1, 1]) for (let i = 0; was[a - 1 + i] !== undefined && was[a - 1 + i] === now[b - 1 + i] && was[a - 1 + i] !== "}"; i += step) { if (once(was[a - 1 + i]!)) return true; if (was[a - 1 + i]!.startsWith("function")) break; } return false; };
test("random pushes that cut, copy and move lines that read alike: no comment goes to another function", () => {
  type L = { t: string; id: number; f: string }; let moved = 0, waits = 0;
  for (const mode of ["cut", "insert", "both", "move"]) for (let seed = Number(process.env.FROM ?? 0), end = seed + Number(process.env.SEEDS ?? 4000) / 4; seed < end; seed++) {
    let z = seed * 104729 + 7, id = 0; const rnd = (n: number) => { z = (Math.imul(z, 1103515245) + 12345) & 0x7fffffff; return (z >> 8) % n; }, mk = (t: string, f: string): L => ({ t, id: id++, f }), P = ["  charge(card);", "  log(card);"];
    const was = [1, 2, 3, 4].flatMap(n => [`function f${n}(card) {`, ...rnd(2) ? guard : [], ...Array.from({ length: 1 + rnd(3) }, () => rnd(3) ? P[rnd(2)]! : `  step${rnd(30)}();`), "}", ""].map(t => mk(t, `f${n}`))), now = [...was];
    for (let k = 0; k <= rnd(4) && now.length; k++) {
      const at = rnd(now.length), what = mode === "both" ? rnd(2) ? "cut" : "insert" : mode, f = now[at]!.f;
      if (what === "cut") now.splice(at, 1 + rnd(4)); else if (what === "insert") now.splice(at + 1, 0, ...(rnd(2) ? guard : [P[rnd(2)]!]).map(t => mk(t, f)));
      else { const b = now.splice(at, 2 + rnd(5)), to = rnd(now.length + 1), g = now[to - 1]?.f ?? "?"; now.splice(to, 0, ...b.map(x => ({ ...x, f: g }))); }
    }
    const at = rnd(was.length), l = was[at]!; if (!/\w/.test(l.t)) continue; const to = lineNow(was.map(x => x.t), now.map(x => x.t), at + 1, 1); if (to === null) { waits++; continue; } moved++;
    // The same file down to it is the same place; its own line moved along with others is it too.
    const got = now[to - 1]!; if (got.id !== l.id && !was.slice(0, at + 1).every((x, i) => x.t === now[i]?.t)) assert.ok(got.f === l.f || sameSpot(was.map(x => x.t), at + 1, now.map(x => x.t), to), `${mode}, seed ${seed}: line ${at + 1} "${l.t}" went to ${to}\n${was.map(x => x.t).join("\n")}\n---\n${now.map(x => x.t).join("\n")}`);
  }
  assert.ok(moved > waits / 2, `${moved} moved, ${waits} wait`);
});
// SEEDS=100000 for more of them.
test("random pushes over functions that read alike: a comment is on its own line, or it waits", () => {
  let moved = 0, waits = 0;
  for (let seed = Number(process.env.FROM ?? 0), end = seed + Number(process.env.SEEDS ?? 4000); seed < end; seed++) {
    let z = seed * 7919 + 13; const rnd = (n: number) => { z = (Math.imul(z, 1103515245) + 12345) & 0x7fffffff; return (z >> 8) % n; }; type L = { t: string }; const POOL = ["  if (!card) {", "    return null;", "  }", "  charge(card);", "  log(card);", ""];
    const fn = (n: number): L[] => [{ t: `function f${n}(card) {` }, ...rnd(2) ? [0, 1, 2].map(i => ({ t: POOL[i]! })) : [], ...Array.from({ length: 1 + rnd(3) }, () => ({ t: rnd(3) ? POOL[3 + rnd(2)]! : `  step${rnd(40)}();` })), { t: "}" }, { t: "" }];
    const cut = (f: L[]) => { const at = rnd(f.length), n = 1 + rnd(3); return [...f.slice(0, at), ...rnd(2) ? [{ t: `  other${rnd(40)}();` }] : [], ...f.slice(at + n)]; }, change = (f: L[]) => { let out = f; for (let k = 0; k <= rnd(3); k++) out = cut(out); return out; };
    const base = [0, 1, 2, 3].flatMap(fn), was = change([...base.slice(0, 8), ...fn(9), ...base.slice(8)]);
    // Now and then the branch it is compared with moved too, and its change came along.
    const off = rnd(base.length), drop = rnd(4) ? 0 : 1 + rnd(9), gone = new Set(base.slice(off, off + drop)), base2 = base.filter(l => !gone.has(l)), now = change(was.filter(l => !gone.has(l)));
    /** A diff, by the longest run of lines they share. */
    const patch = (a: L[], b: L[]) => { const m = a.map(() => b.map(() => 0)), g = (i: number, j: number) => m[i]?.[j] ?? 0; for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) m[i]![j] = a[i]!.t === b[j]!.t ? 1 + g(i + 1, j + 1) : Math.max(g(i + 1, j), g(i, j + 1));
      const out: { t: string; o: number; n: number }[] = []; let i = 0, j = 0; const put = (c: string) => out.push({ t: c, o: i + 1, n: j + 1 });
      while (i < a.length || j < b.length) if (i < a.length && j < b.length && a[i]!.t === b[j]!.t) { put(` ${a[i]!.t}`); i++; j++; } else if (j < b.length && (i >= a.length || g(i, j + 1) >= g(i + 1, j))) { put(`+${b[j]!.t}`); j++; } else { put(`-${a[i]!.t}`); i++; }
      // As GitHub shows it: three lines around each change, nothing of the rest.
      const seen = out.map((_, k) => out.slice(Math.max(0, k - 3), k + 4).some(x => x.t[0] !== " "));
      return patchLines(out.flatMap((x, k) => !seen[k] ? [] : [...seen[k - 1] ? [] : [`@@ -${x.o},1 +${x.n},1 @@`], x.t]).join("\n"), Infinity); };
    const old = patch(base, was); let at = 1 + rnd(was.length); if (!/\w/.test(was[at - 1]!.t)) continue; const last = Math.min(was.length, at + (rnd(3) ? 0 : rnd(3))), on = pickLines("a.ts", old, "new", old.findIndex(l => l.new === at), old.findIndex(l => l.new === last)); if (!on) continue; at = on.from ?? on.line;
    const to = movedLines({ ...on, head: "sha1" }, patch(base2, now), "sha2", lineNow(was.map(l => l.t), now.map(l => l.t), at, on.line - at + 1)); if (!to) { waits++; continue; } moved++;
    // One of the same lines one under another is as good as the next.
    const mine = [was[at - 1]!]; for (const step of [-1, 1]) for (let i = at - 1 + step; was[i]?.t === mine[0]!.t; i += step) mine.push(was[i]!);
    // Two functions cut into one that reads as the comment's own did: the same name over it, and the same lines down to it.
    const upTo = (f: L[], n: number) => { let i = n - 1; while (i > 0 && !f[i]!.t.startsWith("function")) i--; return f.slice(i, n).map(l => l.t).join("\n"); }, first = to.from ?? to.line;
    assert.ok(mine.includes(now[first - 1]!) || sameSpot(was.map(l => l.t), at, now.map(l => l.t), first) || first === at && was.slice(0, at).every((l, i) => l.t === now[i]!.t) || upTo(was, at).startsWith("function") && upTo(was, at) === upTo(now, first), `seed ${seed}: line ${at} "${was[at - 1]!.t}" went to ${to.line}\n${was.map(l => l.t).join("\n")}\n---\n${now.map(l => l.t).join("\n")}`);
  }
  assert.ok(moved > waits / 2, `${moved} moved, ${waits} wait`);
});
test("a suggested change keeps up with the lines its comment is on", () => {
  assert.equal(codeFor("a\nb", ["a", "b"], ["c"]), "c", "nobody edited it: the lines themselves"); assert.equal(codeFor("A\nb", ["a", "b"], ["a", "b", "c"]), "A\nb\nc", "a line more: applying it must not delete that line");
  assert.equal(codeFor("A\nb\nc", ["a", "b", "c"], ["a", "b"]), "A\nb"); assert.equal(codeFor("A\nB", ["a", "b"], ["a"]), "A\nB"); assert.equal(codeFor("", ["a"], ["a", "b"]), "b"); assert.equal(codeFor("A", ["a"], ["x", "y"]), "A");
});
test("a long file of equal lines doesn't hold the worker up: each line is looked at a few times, never as often as there are lines", () => {
  const n = 80_000, x = Array.from({ length: n }, () => "x;"); let looked = 0; const same = (a: string | undefined, b: string | undefined) => { looked++; return a === b; };
  assert.equal(times(x, x.slice(0, n / 2), same), n / 2 + 1); assert.ok(looked < 6 * n, `${looked}`); assert.equal(lineNow(["first;", ...x], ["other;", ...x], n / 2, 1), null);
  // The same count as looking at every place, for short pieces that overlap themselves.
  let z = 7; const rnd = (k: number) => { z = (Math.imul(z, 1103515245) + 12345) & 0x7fffffff; return (z >> 8) % k; };
  for (let i = 0; i < 2000; i++) { const file = Array.from({ length: rnd(14) }, () => "ab"[rnd(2)]!), piece = Array.from({ length: 1 + rnd(4) }, () => "ab"[rnd(2)]!); assert.equal(times(file, piece), file.filter((_, j) => piece.every((p, k) => file[j + k] === p)).length, `${file} / ${piece}`); }
});
