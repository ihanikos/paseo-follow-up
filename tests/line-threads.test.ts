// Threads where they stand in a file's diff (threads-stand-on-their-line, invariant 1465.5). Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { diffRows, type DiffLayout } from "../shared/diff-rows";
import { hangThreads, stepThread, threadHeight, threadLines } from "../shared/line-threads";
import { patchLines, type ReviewThread } from "../shared/pr-inbox";
import "./support/render";

const { listed } = await import("../client/pr-detail");

const PATCH = ["@@ -10,5 +10,6 @@ start", " ten", "-old eleven", "-old twelve", "+new eleven", "+new twelve", "+new thirteen", " fourteen", " fifteen", "@@ -40,5 +41,5 @@", " forty-one", "-old", "+new", " forty-three", " forty-four", " forty-five"].join("\n");
const thread = (id: string, o: Partial<ReviewThread> = {}): ReviewThread => ({ id, path: "src/a.ts", line: 11, side: "new", resolved: false, outdated: false, canReply: true, canResolve: true, canUnresolve: true, more: 0, comments: [{ id: `${id}c`, author: "rin-q", body: "Why?", at: Number(id), url: "" }], ...o });
const hang = (layout: DiffLayout, threads: ReviewThread[], total?: number) => {
  const lines = patchLines(PATCH), rows = diffRows(lines, layout, total), { at, top } = hangThreads(rows, lines, threads);
  return { top: top.map(t => t.id), at: Object.fromEntries([...at].flatMap(([i, h]) => (["old", "new"] as const).flatMap(side => h[side].map(t => { const r = rows[i]!; return [t.id, r.kind === "gap" ? `bar ${r.from}` : r.kind === "code" ? lines[r[side]!]!.text : "?"]; })))) };
};

for (const layout of ["split", "one"] as const) test(`a thread stands under its own line, on its own side (${layout})`, () => {
  assert.deepEqual(hang(layout, [thread("1"), thread("2", { side: "old" }), thread("3", { line: 14 }), thread("4", { side: "old", line: 13 }), thread("5", { line: 13, from: 11 })]).at,
    { 1: "new eleven", 2: "old eleven", 3: "fourteen", 4: "fourteen", 5: "new thirteen" });
});
test("a thread on a line the diff leaves out stands under the bar that hides it, on either side", () => {
  // The first part ends at 15 new, 14 old: line 30 new is 29 old.
  assert.deepEqual(hang("one", [thread("1", { line: 2 }), thread("2", { line: 30 }), thread("3", { line: 39, side: "old" }), thread("4", { line: 60 })], 80).at, { 1: "bar 1", 2: "bar 16", 3: "bar 16", 4: "bar 46" });
  assert.deepEqual(hang("one", [thread("1", { line: 60 })]).top, ["1"], "a diff that is cut has no bar at its end");
});
test("what has no line to stand on is at the file's top, oldest first", () => {
  const h = hang("split", [thread("3", { outdated: true }), thread("2", { line: null }), thread("1", { side: undefined }), thread("4")]);
  assert.deepEqual(h, { top: ["1", "2", "3"], at: { 4: "new eleven" } });
  assert.deepEqual(hangThreads([], [], [thread("1")]).top.map(t => t.id), ["1"], "a file with no diff to show");
});
test("a thread's lines, and about how tall it is", () => {
  assert.deepEqual(threadLines(thread("1", { from: 9 })), { from: 9, to: 11 });
  assert.deepEqual(threadLines(thread("1", { line: null, was: { from: 4, lines: ["a", "b"] } })), { from: 4, to: 5 });
  assert.equal(threadLines(thread("1", { line: null })), null);
  const long = thread("1", { comments: [{ id: "c", author: "rin-q", body: "word ".repeat(80), at: 1, url: "" }] });
  assert.ok(threadHeight(long, 400) > threadHeight(long, 760) && threadHeight(long, 760) > threadHeight(thread("1"), 760));
});
test("in a session Conversation lists only what doesn't stand in the files, so nothing shows twice", () => {
  const d = { files: [{ path: "src/a.ts" }], threads: [thread("1"), thread("2", { path: "src/not-read-yet.ts" })] } as unknown as Parameters<typeof listed>[0];
  assert.deepEqual(listed(d, true).map(t => t.id), ["2"]);
  assert.deepEqual(listed(d, false).map(t => t.id), ["1", "2"]);
});
test("N and Shift N go through the open threads, from the one they are on or from the line being read", () => {
  const spots = [["1", true, 1], ["2", false, 3], ["3", true, 5], ["4", true, 9]].map(([id, open, y]) => ({ id, path: "src/a.ts", open, y })) as Parameters<typeof stepThread>[0];
  const go = (on: string | null, line: number, step: 1 | -1) => stepThread(spots, on, line, step)?.id ?? null;
  assert.deepEqual([go(null, 0, 1), go(null, 2, 1), go(null, 6, -1), go(null, 9.5, 1), go(null, 0.5, -1)], ["1", "3", "3", null, null]);
  assert.deepEqual([go("1", 50, 1), go("3", 0, -1), go("4", 0, 1), go("1", 0, -1)], ["3", "1", null, null], "wherever the page is scrolled to");
  assert.deepEqual([go("2", 0, 1), go("2", 0, -1)], ["3", "1"], "the one just resolved is still the place");
  assert.equal(go("gone", 6, 1), "4", "a thread that left the list");
});
