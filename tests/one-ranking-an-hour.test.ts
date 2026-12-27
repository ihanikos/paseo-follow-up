import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { AiJobs } from "../server/ai-jobs";
import { DUE_EVERY_MS, Ranker, RANKER_ROLE_DEFAULT, type RankerRole } from "../server/ranker";
import { PriorityStore } from "../server/priorities";
import type { RankCompassNote } from "../shared/compass";
import { tempDir } from "./support/store-temp-dir";

// changes-share-one-ranking: what changes within an hour of a ranking waits and shares the next one, and no change is
// lost. Every place, name and note here is invented.

const NOW = Date.parse("2026-11-10T09:00:00.000Z"), MINUTE = 60_000, HOUR = 60 * MINUTE;
const EVERY_DAY = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const note = (place: string): RankCompassNote => ({ source: "Dana", role: "priorities", strength: "high", until: null, what: `${place} first`, workspace: null, by: "dana", quote: `${place} first please` } as RankCompassNote);

/** A ranker beside a stand-in Compass: each place that finishes brings a note and marks the ranking due, as Compass's onChange does. */
async function world(t: TestContext, o: { role?: Partial<RankerRole>; tokens?: number } = {}) {
  const dir = await tempDir(t, "rank-hour-"), notes: RankCompassNote[] = [], prompts: string[] = [], w = { now: NOW, reply: JSON.stringify({ priorities: [] }), full: false, reads: 0, during: () => {} };
  const jobs = new AiJobs({ logPath: join(dir, "usage.jsonl"), now: () => w.now, accountHold: async () => w.full ? { why: "Waiting: the account is full.", until: new Date(w.now + 30 * MINUTE).toISOString() } : null,
    runner: async input => { prompts.push(input.prompt); w.during(); w.during = () => {}; return { text: w.reply, costUsd: 0, inputTokens: o.tokens ?? 10, cachedInputTokens: 0, outputTokens: 0 }; } });
  const make = () => new Ranker({ directory: dir, jobs, priorities: new PriorityStore(dir), workstreams: async () => [], enabled: async () => true, now: () => w.now, log: () => {},
    role: async () => ({ ...RANKER_ROLE_DEFAULT, ...o.role }), clock: async () => ({ timeZone: "UTC", workdays: [...EVERY_DAY] }),
    sources: { linear: async () => [], slack: async () => [], planning: async () => null, compass: async () => [...notes],
      github: async () => { w.reads++; return [{ repo: "example/app", number: 7, title: "Export", url: "https://github.com/example/app/pull/7", author: "bob" }]; } } });
  const f = { w, prompts, ranker: make(), restart: () => { f.ranker = make(); },
    finish: (place: string) => { notes.push(note(place)); f.ranker.markDue(); },
    /** The worker's loop, a tick a minute for `ms`. */
    pass: async (ms: number) => { for (let i = 0; i < ms / MINUTE; i++) { w.now += MINUTE; await f.ranker.tick(); } } };
  return f;
}

test("places that finish in pieces after a ranking share one later run, and all of them are in it", async t => {
  const f = await world(t);
  await f.ranker.tick(); assert.equal(f.prompts.length, 1);
  for (const place of ["Moss", "Fern", "Reed"]) { await f.pass(MINUTE); f.finish(place); }
  await f.pass(56 * MINUTE); assert.equal(f.prompts.length, 1, "within the hour nothing ranks again");
  await f.pass(2 * MINUTE); assert.equal(f.prompts.length, 2);
  for (const place of ["Moss", "Fern", "Reed"]) assert.match(f.prompts[1], new RegExp(`${place} first`));
});

test("with a cadence of hours, the changes still wait an hour, not the whole cadence", async t => {
  const f = await world(t, { role: { cadenceMinutes: 480 } });
  await f.ranker.tick(); await f.pass(5 * MINUTE); f.finish("Moss"); await f.pass(20 * MINUTE); f.finish("Fern");
  await f.pass(34 * MINUTE); assert.equal(f.prompts.length, 1);
  await f.pass(MINUTE); assert.equal(f.prompts.length, 2); assert.equal(f.w.now, NOW + DUE_EVERY_MS);
  await f.pass(3 * HOUR); assert.equal(f.prompts.length, 2, "and once"); assert.equal(f.w.reads, 2, "nothing is read for a change already ranked");
});

test("the first change after a quiet hour ranks at once, also just after a check that found nothing new", async t => {
  const f = await world(t);
  await f.ranker.tick(); await f.pass(HOUR); assert.equal((await f.ranker.state()).last!.skipped, "same", "the hourly check: no ranking");
  await f.pass(10 * MINUTE); f.finish("Moss"); await f.pass(MINUTE);
  assert.equal(f.prompts.length, 2); assert.match(f.prompts[1], /Moss first/);
});

test("Re-rank now is immediate, takes the changes so far with it, and starts the hour again", async t => {
  const f = await world(t, { role: { cadenceMinutes: 480 } });
  await f.ranker.tick(); await f.pass(MINUTE); f.finish("Moss");
  assert.equal((await f.ranker.run({ trigger: "manual" })).ok, true); assert.equal(f.prompts.length, 2);
  await f.pass(2 * HOUR); assert.equal(f.prompts.length, 2, "nothing left to rank");
  // A dry run ranks for a look: the change still reaches the real ranking.
  f.finish("Fern"); await f.ranker.run({ trigger: "manual", dryRun: true }); assert.equal(f.prompts.length, 3);
  await f.pass(MINUTE); assert.equal(f.prompts.length, 4);
});

test("a change isn't lost by a restart, nor when it comes while a ranking runs", async t => {
  const f = await world(t, { role: { cadenceMinutes: 480 } });
  await f.ranker.tick(); await f.pass(MINUTE); f.finish("Moss"); await f.ranker.state(); await f.pass(MINUTE); f.restart();
  await f.pass(57 * MINUTE); assert.equal(f.prompts.length, 1);
  // The model is answering with Moss in hand when Fern comes.
  f.w.during = () => f.finish("Fern"); await f.pass(MINUTE);
  assert.equal(f.prompts.length, 2); assert.doesNotMatch(f.prompts[1], /Fern first/);
  await f.pass(59 * MINUTE); assert.equal(f.prompts.length, 2); await f.pass(MINUTE);
  assert.equal(f.prompts.length, 3); assert.match(f.prompts[2], /Fern first/);
});

test("a held run keeps its changes, over a restart too, and reads nothing while it waits", async t => {
  const f = await world(t, { role: { cadenceMinutes: 480 } });
  await f.ranker.tick(); f.finish("Moss"); f.w.full = true; await f.pass(HOUR);
  assert.equal(f.prompts.length, 1); assert.equal((await f.ranker.state()).last!.skipped, "ceiling"); const reads = f.w.reads;
  f.finish("Fern"); f.restart(); await f.pass(20 * MINUTE); assert.equal(f.w.reads, reads, "a new change doesn't read the sources to be held again");
  f.w.full = false; await f.pass(15 * MINUTE);
  assert.equal(f.prompts.length, 2); assert.match(f.prompts[1], /Moss first/); assert.match(f.prompts[1], /Fern first/);
  await f.pass(3 * HOUR); assert.equal(f.prompts.length, 2);
});

test("a ranking that fails keeps its changes and isn't paid for again within the hour", async t => {
  const f = await world(t, { role: { cadenceMinutes: 480 } });
  f.finish("Moss"); f.w.reply = "no JSON here"; await f.ranker.tick(); const tried = f.prompts.length; assert.ok(tried >= 1);
  await f.pass(59 * MINUTE); assert.equal(f.prompts.length, tried);
  f.w.reply = JSON.stringify({ priorities: [] }); await f.pass(MINUTE); assert.equal(f.prompts.length, tried + 1); assert.match(f.prompts.at(-1)!, /Moss first/);
});
