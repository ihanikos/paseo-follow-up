// Invariant a-kept-buffer-owns-its-memory: Node cuts small buffers out of a shared 64 KB block, and one that is kept
// keeps its whole block. The inbox's saved bytes, the statistics' records and a run file's rest are kept, so what they
// hold is about what they need. 2026-12-31: a kept key of 40 bytes per agent held a block each.
import test from "node:test";
import assert from "node:assert/strict";
import v8 from "node:v8";
import vm from "node:vm";
import { inboxJsonParts } from "../server/inbox";
import { encodeStats, freshMeta, type RepoStats } from "../server/pr-stats-store";
import { ownBytes, ownCopy } from "../server/own-bytes";
import type { StatsRecord } from "../shared/pr-stats-records";

v8.setFlagsFromString("--expose-gc"); const gc = vm.runInNewContext("gc") as () => void; v8.setFlagsFromString("--no-expose-gc");
/** Bytes held in buffers once everything that can go is gone. */
const held = async () => { for (let i = 0; i < 3; i++) { gc(); await new Promise<void>(done => setImmediate(done)); } return process.memoryUsage().arrayBuffers; };
/** Small buffers used once, as any read or write makes them: a kept one shares its block with these. */
const passing = () => { for (let i = 0; i < 30; i++) Buffer.from("used once ".repeat(300)); };
const size = (parts: Buffer[]) => parts.reduce((n, b) => n + b.length, 0);
type State = Parameters<typeof inboxJsonParts>[0];
const MB = 2 ** 20;

test("the inbox's kept bytes hold what they need, however many agents came and went", async () => {
  const entry = (n: number) => Object.freeze({ n, brief: `Look at the ledger export ${n}. `.repeat(20) });
  let entries: Record<string, object> = {}; let parts: Buffer[] = [];
  const write = () => { parts = inboxJsonParts(Object.freeze({ version: 1, entries: Object.freeze({ ...entries }) }) as unknown as State); };
  for (let n = 0; n < 80; n++) entries[`agent-${n}`] = entry(n);
  write(); const before = await held();
  // Each write one agent is new and the oldest is gone, so the inbox stays as large as it was.
  for (let n = 80; n < 480; n++) { delete entries[`agent-${n - 80}`]; entries[`agent-${n}`] = entry(n); passing(); write(); }
  const grew = await held() - before;
  assert.ok(grew < 2 * size(parts) + MB, `${(grew / MB).toFixed(1)} MB more are held for a file of ${(size(parts) / MB).toFixed(2)} MB`);
  assert.equal(Object.keys(entries).length, 80);
});

test("inbox.json stays byte for byte what JSON.stringify writes", () => {
  const same = Object.freeze({ kind: "review", words: "naïve “quotes” 🚀 \u2028 \ud800 end" });
  const state = Object.freeze({ version: 1, gone: undefined, 'a "key"': same, other: same, none: null, list: Object.freeze([1, "ä", null]), entries: Object.freeze({ "agent-ä": same, "agent-2": same, gone: undefined, plain: { open: true } }), last: "x" });
  for (let i = 0; i < 2; i++) assert.equal(Buffer.concat(inboxJsonParts(state as unknown as State)).toString("utf8"), Buffer.from(JSON.stringify(state)).toString("utf8"));
  assert.equal(Buffer.concat(inboxJsonParts(Object.freeze({ gone: undefined, entries: Object.freeze({}) }) as unknown as State)).toString(), '{"entries":{}}');
});

test("the statistics' records hold what they need when they change one by one", async () => {
  const record = (n: number, v: number) => ({ n, title: `Synthetic change ${n}.${v} ${"ledger ".repeat(20)}` }) as unknown as StatsRecord;
  const stats: RepoStats = { meta: freshMeta("example/app"), records: new Map() }; for (let n = 0; n < 200; n++) stats.records.set(n, record(n, 0));
  let parts = encodeStats(stats); const before = await held();
  for (let n = 0; n < 200; n++) { stats.records.set(n, record(n, 1)); passing(); parts = encodeStats(stats); }
  const grew = await held() - before;
  assert.ok(grew < 2 * size(parts) + MB, `${(grew / MB).toFixed(1)} MB more are held for a file of ${(size(parts) / MB).toFixed(2)} MB`);
  assert.equal(Buffer.concat(parts).toString(), JSON.stringify({ v: 1, meta: stats.meta, records: [...stats.records.values()] }));
});

test("own bytes are exactly their text's, in memory no other buffer shares", () => {
  const texts = ['"kéy"', ":", '{"rocket":"🚀"}', ""], made = ownBytes(...texts);
  assert.equal(made.toString("utf8"), texts.join("")); assert.equal(made.buffer.byteLength, made.length);
  const from = Buffer.from("a short piece of a longer text").subarray(2, 7), copy = ownCopy(from);
  assert.equal(copy.toString(), "short"); assert.equal(copy.buffer.byteLength, 5);
});
