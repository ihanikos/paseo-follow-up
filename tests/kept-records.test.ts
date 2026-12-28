// One bad record never takes the others along (one-bad-record-takes-no-other-along, invariant 1465.8): in the two files that
// hold words of a review nobody else has. Invented data only (acme/app, by alice).
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { BODY, HEAD, hub } from "./support/review-hub";
import { PrReviews } from "../server/pr-review";
import { DEVELOPER } from "../shared/actor";

const A = "acme/app#4417", B = "acme/app#4418", C = "acme/app#4419", line = { path: "src/limiter.ts", side: "new" as const, line: 12, code: ["const cap = 40;"] };
/** A worker over one folder; `again` is the next one. What it logs is in `said`. */
async function start(t: TestContext) {
  const { g, api } = hub(), dir = await tempDir(t, "kept-records-"), said: string[] = []; t.mock.method(console, "warn", (x: string) => { said.push(x); });
  const make = () => trackPersistence(dir, new PrReviews({ dir, graphql: api.graphql, kept: () => ({ body: BODY, pending: null }) })), w = { r: make(), again: async () => { await w.r.close(); w.r = make(); } };
  const file = (name: string) => join(dir, name), read = async (name: string) => JSON.parse(await readFile(file(name), "utf8")), aside = async (name: string) => (await readFile(file(name), "utf8").catch(() => "")).split("\n").filter(Boolean).map(x => JSON.parse(x));
  const add = (key: string, body: string) => w.r.act({ key, op: "add", line, head: HEAD, body }, DEVELOPER), words = async (key: string) => (await w.r.view(key)).comments.map(c => c.body);
  return { g, w, said, file, read, aside, add, words };
}

test("unsent reviews: a record that can't be read is put aside whole, the others stay, over every start after it too", async t => {
  const s = await start(t); for (const [k, x] of [[A, "One."], [B, "Two."], [C, "Three."]] as const) await s.add(k, x); await s.w.r.close();
  // As one Discard left it on 2026-12-28.
  const all = await s.read("pr-review-drafts.json"), bad = { ...all[B], adding: { id: "" } }; await writeFile(s.file("pr-review-drafts.json"), JSON.stringify({ ...all, [B]: bad })); await s.w.again();
  assert.deepEqual([await s.words(A), await s.words(B), await s.words(C)], [["One."], [], ["Three."]]); assert.deepEqual(await s.aside("pr-review-drafts.unread.jsonl"), [{ key: B, record: bad }], "nothing of it is lost");
  assert.equal(s.said.length, 1); assert.match(s.said[0]!, /pr-review-drafts\.json: 1 of its records can't be read; kept in pr-review-drafts\.unread\.jsonl/); assert.doesNotMatch(s.said[0]!, /Two|acme/, "neither its words nor whose it is");
  await s.w.again(); assert.deepEqual([await s.words(A), await s.words(C)], [["One."], ["Three."]]); assert.equal(s.said.length, 1, "said once"); assert.equal((await s.aside("pr-review-drafts.unread.jsonl")).length, 1);
  // The PR itself goes on.
  await s.add(B, "Two again."); await s.w.again(); assert.deepEqual(await s.words(B), ["Two again."]);
});
test("a file that isn't JSON any more is put aside whole", async t => {
  const s = await start(t); await writeFile(s.file("pr-review-drafts.json"), '{"acme/app#4417":{"summary":"Half a wor'); assert.deepEqual(await s.words(A), []); await s.add(A, "One."); await s.w.again();
  assert.deepEqual(await s.words(A), ["One."]); assert.deepEqual(await s.aside("pr-review-drafts.unread.jsonl"), [{ file: '{"acme/app#4417":{"summary":"Half a wor' }]);
});
test("a record that wouldn't be read back is refused before anything is kept or written", async t => {
  const s = await start(t); await s.add(A, "One."); await s.w.r.flush(); const before = await readFile(s.file("pr-review-drafts.json"), "utf8");
  await assert.rejects(s.w.r.act({ key: B, op: "add", line, head: "f".repeat(201), body: "Two." } as never, DEVELOPER), /couldn't be saved.*Nothing changed/); assert.deepEqual(await s.words(B), []);
  await s.w.r.flush(); assert.equal(await readFile(s.file("pr-review-drafts.json"), "utf8"), before); await s.w.again(); assert.deepEqual(await s.words(A), ["One."]);
});
test("held reviews: the same, and the ids that keep a late hold away stay", async t => {
  const s = await start(t); for (const k of [A, B]) await s.w.r.act({ key: k, op: "hold", hold: `h${k.slice(-1)}`, event: "comment", head: HEAD, summary: `Words for ${k}.` }, DEVELOPER);
  await s.w.r.act({ key: C, op: "undo", hold: "h9" }, DEVELOPER); await s.w.r.close();
  const all = await s.read("pr-review-held.json"), bad = { ...all[B], event: "maybe" }; await writeFile(s.file("pr-review-held.json"), JSON.stringify({ ...all, [B]: bad })); await s.w.again();
  assert.equal((await s.w.r.held.get(A))?.state, "held"); assert.equal(await s.w.r.held.get(B), null); assert.equal(s.w.r.held.isTaken("h9"), true); assert.deepEqual(await s.aside("pr-review-held.unread.jsonl"), [{ key: B, record: bad }]);
  assert.equal((await s.w.r.view(B)).summary, `Words for ${B}.`, "its words are the PR's unsent review"); await s.w.again(); assert.equal((await s.w.r.held.get(A))?.state, "held"); assert.equal(s.w.r.held.isTaken("h9") || (await s.w.r.held.get(A), s.w.r.held.isTaken("h9")), true); assert.equal(s.said.length, 1); assert.equal(s.g.sent.length, 0);
});
