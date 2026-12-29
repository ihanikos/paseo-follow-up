import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as b from "../scripts/scale-budget.mjs";

/**
 * incomplete-reads-more (2026-12-18, #1009): a base read out of phase left the same-runner round 1 pair of 2. The round
 * called it incomplete and let the PR's own over-budget reading stand, so the PR failed although every pair it could
 * read put the head under its base. An incomplete round reads another base/head batch, as a split one does, and is
 * incomplete (failing) only once it is out of reads. Numbers are invented in the shape of that run.
 */
type Tree = "base" | "head";
const read = (tree: Tree, idleMb: number, inPhase = true) => ({ tree, idleMb, peakMb: 240, inPhase });
const MAX_READS = 2 * b.SPLIT_PAIRS;

test("incomplete-reads-more: one base out of phase reads another batch, and a head under its base passes", () => {
  const first = [read("base", 196, false), read("head", 225), read("base", 236), read("head", 224)];
  const v = b.pairedVerdict(first, { leg: "idle" });
  assert.deepEqual([v.state, v.pairs, v.more, v.over], ["incomplete", 1, true, true], "it reads more before it fails");
  assert.match(b.pairedLine(v), /so far .* so the round reads more pairs/);
  const round = [...first, read("base", 233), read("head", 226), read("base", 235), read("head", 223)];
  const done = b.pairedVerdict(round, { leg: "idle" });
  assert.deepEqual([done.state, done.over, done.diffsMb], ["noise", false, [-11, -9]], JSON.stringify(done));
});

test("incomplete-reads-more: a real step still fails after the extra batch", () => {
  const round = [read("base", 196, false), read("head", 248), read("base", 236), read("head", 247),
    read("base", 235), read("head", 246), read("base", 234), read("head", 245)];
  const v = b.pairedVerdict(round, { leg: "idle" });
  assert.deepEqual([v.state, v.over], ["step", true], JSON.stringify(v));
  assert.match(b.pairedLine(v), /a real step/);
});

test("incomplete-reads-more: readings out of phase past the cap stay incomplete and fail", () => {
  const round = Array.from({ length: MAX_READS }, (_, i) => i % 2 === 0 ? read("base", 197, false) : read("head", 224));
  for (const n of [4, 6]) assert.equal(b.pairedVerdict(round.slice(0, n), { leg: "idle" }).more, true, `${n} reads: more to read`);
  const v = b.pairedVerdict(round, { leg: "idle" });
  assert.deepEqual([v.state, v.more, v.over, v.pairs], ["incomplete", false, true, 0], "out of reads: incomplete, failing");
  assert.match(b.pairedLine(v), /reading stands/);
  assert.equal(b.pairedVerdict([], { leg: "idle" }).over, true, "no readings never pass");
});

test("incomplete-reads-more: the round reads one more batch on `more`, which brings it to the cap", () => {
  const src = readFileSync("scripts/scale-paired.mjs", "utf8");
  assert.match(src, /if \(verdicts\.some\(v => v\.more\)\) \{[\s\S]*?await read\(pairOrder\(\)/, "any leg's `more` reads another batch");
  assert.equal(b.pairOrder().length * 2, MAX_READS, "the first batch and the extra one are the cap pairedVerdict counts to");
});

// two-clear-pairs-end-the-round (2026-12-28, run 52278025746): the head's first read was out of phase, so the round read
// more; reads 5 and 6 gave its second pair, -8 and -2, clear of the limit. Two clear pairs decide alone, whatever is read
// after them, but the round read on and reached its deadline in read 8.
test("incomplete-reads-more: the round stops at its second pair when the two are clear, with the verdict all its reads give", () => {
  const round = [read("base", 248), read("head", 228, false), read("base", 237), read("head", 229), read("base", 240), read("head", 238), read("base", 240, false), read("head", 239)];
  assert.deepEqual([4, 5, 6].map(n => b.moreSettled(round.slice(0, n), ["idle"])), [false, false, true]);
  assert.deepEqual(b.pairedVerdict(round.slice(0, 6), { leg: "idle" }), b.pairedVerdict(round, { leg: "idle" }));
  // The peak drops no read, so its own two pairs were clear all along; a leg that isn't settled keeps the round reading.
  assert.equal(b.moreSettled(round.slice(0, 6), ["idle", "peak"]), true);
  const split = round.map((r, i) => ({ ...r, peakMb: [230, 250, 240, 240, 235, 243][i] ?? 240 }));
  assert.equal(b.moreSettled(split.slice(0, 6), ["idle"]), true);
  assert.equal(b.moreSettled(split.slice(0, 6), ["idle", "peak"]), false);
  // Two pairs that read close under the limit don't decide.
  assert.equal(b.moreSettled([read("base", 230, false), read("head", 236), read("base", 230), read("head", 236), read("base", 230), read("head", 236)], ["idle"]), false);
});

test("incomplete-reads-more: a round that stops early gives the verdict of all eight reads, whatever they are", () => {
  let seed = 7; const rand = () => ((seed = (seed * 16807) % (2 ** 31 - 1)) / 2 ** 31);
  const stopped = { pass: 0, fail: 0 }; let saved = 0;
  for (let k = 0; k < 6000; k++) {
    const step = [0, 5, 10][k % 3]!;
    const round = Array.from({ length: MAX_READS }, (_, i) => ({ ...read(i % 2 ? "head" : "base", Math.round(230 + rand() * 12 + (i % 2 ? step : 0)), rand() > 0.25), peakMb: Math.round(230 + rand() * 10 + (i % 2 ? step : 0)) }));
    for (const legs of [["idle"], ["idle", "peak"]] as const) {
      const all = legs.map(leg => b.pairedVerdict(round, { leg }).over);
      const at = [5, 6, 7].find(n => b.moreSettled(round.slice(0, n), legs)); if (!at) continue;
      assert.deepEqual(legs.map(leg => b.pairedVerdict(round.slice(0, at), { leg }).over), all, JSON.stringify({ at, legs, round }));
      stopped[all.some(Boolean) ? "fail" : "pass"]++; saved += MAX_READS - at;
    }
  }
  assert.ok(stopped.pass > 500 && stopped.fail > 500, JSON.stringify({ stopped, saved }));
});

test("incomplete-reads-more: two clear pairs decide alone, whatever a third or fourth pair reads", () => {
  // One pair as its two reads, the head `step` MB over a base of 230, on both legs (the peak by its cold-start mean).
  const pair = (step: number, inPhase = true) => [["base", 230], ["head", 230 + step]].map(([tree, mb]) =>
    ({ tree: tree as Tree, idleMb: mb as number, peakMb: mb as number, roundPeakMb: mb as number, inPhase }));
  const later = [pair(500), pair(-200), [...pair(500), ...pair(500)], [...pair(-200), ...pair(-200)], [...pair(500), ...pair(-200)], pair(500, false), pair(500).slice(0, 1)];
  for (const leg of ["idle", "peak"] as const) for (const [name, step, over] of [["within", -5, false], ["a step", 20, true]] as const) {
    const two = [...pair(step), ...pair(step)];
    const alone = b.pairedVerdict(two, { leg });
    assert.deepEqual([alone.over, alone.reason, alone.pairs], [over, null, 2], `${leg}, ${name}: two clear pairs`);
    assert.equal(b.moreSettled(two, [leg]), true, `${leg}, ${name}: the round may stop here`);
    for (const reads of later) assert.deepEqual(b.pairedVerdict([...two, ...reads], { leg }), alone, `${leg}, ${name}: ${JSON.stringify(reads)}`);
  }
  // Pairs that split aren't clear: there the later pairs do decide, so the comparison above can fail.
  const split = [...pair(-15), ...pair(15)];
  for (const leg of ["idle", "peak"] as const) {
    assert.equal(b.moreSettled(split, [leg]), false);
    assert.deepEqual([pair(20), pair(-20)].map(p => b.pairedVerdict([...split, ...p, ...p], { leg }).over), [true, false], leg);
  }
});
