import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { AiJobs, HeldError } from "../server/ai-jobs";
import { liveRankSources, PLAN_AGAIN_MS, PLAN_KEEPS, planArgs, PlanNotReadError, Ranker, RANKER_ROLE_DEFAULT, type RankSources } from "../server/ranker";
import { SourceDirectory } from "../server/source-tools";
import { PriorityStore } from "../server/priorities";
import { ceilingVerdict, MODEL_CEILING, type UsageRow, type UsageTrigger } from "../shared/usage-record";
import type { RankPlanning } from "../shared/ranker";
import { tempDir } from "./support/store-temp-dir";

// one-plan-read-at-a-time: a plan read is a large part of the hour's AI budget, so it is made once, kept, leaves room
// for the ranking after it, and isn't repeated at once when it fails. Every plan, link and name here is invented.

const NOW = Date.parse("2026-11-10T09:00:00.000Z"), MINUTE = 60_000, HOUR = 60 * MINUTE;
const EVERY_DAY = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const PLAN = "https://claude.ai/artifact/fern-46", OTHER = "https://claude.ai/artifact/fern-45";
const plan = (url: string, title: string): RankPlanning => ({ title, url, items: [{ level: "milestone", title: `${title} launch`, keys: ["ACME-2468"] }] });

type Read = { url: string; by: UsageTrigger | undefined; done: (value: RankPlanning | null) => void; fail: (e: Error) => void };
/** A ranker whose plan reads wait until the test answers them; `auto` answers at once. */
async function world(t: TestContext, o: { auto?: (url: string) => RankPlanning | null } = {}) {
  const dir = await tempDir(t, "one-plan-"), reads: Read[] = [], prompts: string[] = [], w = { now: NOW, url: PLAN, auto: o.auto as typeof o.auto | undefined };
  let wake = () => {};
  const planning: RankSources["planning"] = (url, by) => new Promise((done, fail) => {
    reads.push({ url, by, done, fail }); wake();
    if (w.auto) try { done(w.auto(url)); } catch (e) { fail(e as Error); }
  });
  const jobs = new AiJobs({ runner: async input => { prompts.push(input.prompt); return { text: JSON.stringify({ priorities: [] }), costUsd: 0, inputTokens: 1, outputTokens: 1 }; } });
  const make = () => new Ranker({ directory: dir, jobs, priorities: new PriorityStore(dir), workstreams: async () => [], enabled: async () => true, now: () => w.now, log: () => {},
    role: async () => ({ ...RANKER_ROLE_DEFAULT, dailyCap: 50 }), planningUrl: async () => w.url, clock: async () => ({ timeZone: "UTC", workdays: [...EVERY_DAY] }),
    sources: { linear: async () => [], slack: async () => [], github: async () => [{ repo: "example/app", number: 7, title: "Export", url: "https://github.com/example/app/pull/7", author: "bob" }], planning } });
  /** The nth plan read, once it has started. */
  const read = async (n: number) => { while (reads.length < n) await new Promise<void>(r => { wake = r; }); return reads[n - 1]; };
  return { w, reads, prompts, ranker: make(), again: make, read };
}
const rank = (r: Ranker, trigger: "schedule" | "manual" | "overseer" = "schedule") => r.run({ trigger, force: true });

test("a plan Compass found and a ranking that needs it at the same time make one read, and both get it", async t => {
  const f = await world(t);
  const found = f.ranker.readPlan(PLAN), first = await f.read(1), ranking = rank(f.ranker), press = f.ranker.readPlan(PLAN, "developer");
  first.done(plan(PLAN, "Fern"));
  assert.equal((await found).title, "Fern"); assert.equal((await press).title, "Fern"); assert.equal((await ranking).health.planning, "ok");
  assert.equal(f.reads.length, 1); assert.match(f.prompts[0], /Fern launch/);
  await f.ranker.readPlan(PLAN); assert.equal(f.reads.length, 1, "found again within the day: the kept plan");
  const pressed = f.ranker.readPlan(PLAN, "developer"); (await f.read(2)).done(plan(PLAN, "Fern, edited"));
  assert.equal((await pressed).title, "Fern, edited", "a person's press reads it as it is now");
});

test("a press that joined a background read isn't held with it", async t => {
  const f = await world(t), held = new HeldError({ why: "Waiting: the hour is used.", until: new Date(NOW + HOUR).toISOString() });
  const found = f.ranker.readPlan(PLAN), first = await f.read(1), press = f.ranker.readPlan(PLAN, "developer");
  // The press is in line behind the first read's start; the hold comes once it has joined.
  await new Promise(r => setImmediate(r));
  first.fail(held);
  await assert.rejects(found, /the hour is used/);
  const second = await f.read(2); assert.equal(second.by, "developer"); second.done(plan(PLAN, "Fern"));
  assert.equal((await press).title, "Fern");
});

test("a ranking's save keeps the plan that was read while it ran", async t => {
  const f = await world(t, { auto: url => plan(url, "Fern") });
  await rank(f.ranker); assert.equal(f.reads.length, 1);
  // A ranking is under way with the old plan in hand when a person's press reads the plan again.
  const state = f.ranker.state.bind(f.ranker); let go = () => {}, loaded = () => {}, first = true;
  const gate = new Promise<void>(r => { go = r; }), has = new Promise<void>(r => { loaded = r; });
  const slow = Object.assign(f.ranker, { state: async () => { const s = await state(); if (first) { first = false; loaded(); await gate; } return s; } });
  f.w.now += HOUR; const ranking = rank(slow); await has;
  f.w.auto = url => plan(url, "Fern, edited"); f.w.now += MINUTE;
  await f.ranker.readPlan(PLAN, "developer"); go(); await ranking;
  const s = await state();
  assert.equal(s.planning!.value.title, "Fern, edited"); assert.equal(s.lastRunAt, new Date(NOW + HOUR).toISOString(), "and the ranking is saved too");
  assert.equal(f.reads.length, 2, "the ranking used it as well"); assert.match(f.prompts.at(-1)!, /Fern, edited launch/);
});

test("a slow read of last week's link never replaces the plan read after it", async t => {
  const f = await world(t);
  const old = f.ranker.readPlan(OTHER, "developer"), first = await f.read(1); f.w.now += MINUTE;
  const next = f.ranker.readPlan(PLAN, "developer"); (await f.read(2)).done(plan(PLAN, "Week 46")); await next;
  first.done(plan(OTHER, "Week 45")); assert.equal((await old).title, "Week 45", "whoever asked still gets it");
  assert.equal((await f.ranker.state()).planning!.value.title, "Week 46");
  // The clock was set back: a plan from a time still to come doesn't stand in the way.
  f.w.now = NOW - HOUR; const back = f.ranker.readPlan(OTHER, "developer"); (await f.read(3)).done(plan(OTHER, "Week 45")); await back;
  assert.equal((await f.ranker.state()).planning!.value.title, "Week 45");
});

test("a background plan read starts only with room for itself and the ranking after it; a person's press always does", async t => {
  const row = (tokens: number): UsageRow => ({ v: 1, at: new Date(NOW - MINUTE).toISOString(), kind: "job", name: "about", trigger: "background", provider: "claude", model: "haiku", workspaceId: null, ok: true, reason: null, durationMs: 1, costUsd: null, inputTokens: tokens, cachedInputTokens: null, outputTokens: 0 });
  const read = 54_000, ranking = 30_000, most = MODEL_CEILING.tokensPerHour - PLAN_KEEPS.tokens;
  assert.ok(most - 1 + read + ranking <= MODEL_CEILING.tokensPerHour, "the fullest hour it starts in still holds both");
  assert.ok(most > 30_000, "and an hour with one ranking in it still has room for a plan");
  assert.equal(ceilingVerdict([row(most)], NOW, MODEL_CEILING, PLAN_KEEPS).allowed, false);

  const dir = await tempDir(t, "plan-room-"); let asked = 0;
  const jobs = new AiJobs({ logPath: join(dir, "usage.jsonl"), now: () => NOW, runner: async () => { asked++; return { text: JSON.stringify({ title: "Fern", items: ["Fern launch"] }), costUsd: null, inputTokens: read, outputTokens: 0 }; } });
  await jobs.record!.append(row(most));
  const sources = liveRankSources(jobs, { tools: new SourceDirectory(async () => ""), slackUser: null });
  for (const by of ["background", "schedule"] as const) await assert.rejects(sources.planning(PLAN, by), (e: unknown) => e instanceof HeldError && e.until === new Date(NOW + 59 * MINUTE).toISOString());
  assert.equal(asked, 0); assert.equal(await jobs.room(), "ok", "the ranking itself has room");
  assert.equal((await sources.planning(PLAN, "developer"))!.title, "Fern"); assert.equal(asked, 1);
  assert.ok(planArgs({ prompt: "", system: "", model: "sonnet" } as never).includes("Artifact"));
});

test("while the plan read waits, the ranking runs with the last plan or without one, and nothing looks failed", async t => {
  const f = await world(t), held = () => new HeldError({ why: "Waiting: the hour is used.", until: new Date(f.w.now + HOUR).toISOString() });
  let ranking = rank(f.ranker); (await f.read(1)).fail(held()); let r = await ranking;
  assert.equal(r.ok, true); assert.equal(r.healthLine, ""); assert.equal(r.health.planning, undefined);
  let s = await f.ranker.state(); assert.deepEqual([s.errors, s.planTried, s.planning], [{}, null, null], "a hold isn't a try");
  f.w.now += HOUR; ranking = rank(f.ranker); (await f.read(2)).done(plan(PLAN, "Fern")); r = await ranking;
  assert.equal(r.health.planning, "ok", "the next ranking asks again");
  f.w.now += 25 * HOUR; ranking = rank(f.ranker); (await f.read(3)).fail(held()); await ranking;
  assert.match(f.prompts.at(-1)!, /Fern launch/, "yesterday's plan over none");
  s = await f.ranker.state(); assert.equal(s.planning!.value.title, "Fern"); assert.deepEqual(s.errors, {});
});

test("a plan read that fails or comes back empty is tried again hours later, not by the next ranking; a person's press tries at once", async t => {
  for (const answer of [() => { throw new Error("The plan came back empty."); }, () => null]) {
    const f = await world(t, { auto: answer });
    const r = await rank(f.ranker); assert.equal(r.ok, true); assert.equal(r.health.planning, "failed"); assert.equal(f.reads.length, 1);
    const said = (await f.ranker.state()).errors.planning;
    f.w.now += HOUR;
    // A new worker knows it too: the try is in ranker.json.
    const next = f.again(); await rank(next); await rank(next, "overseer"); await assert.rejects(next.readPlan(PLAN));
    assert.equal(f.reads.length, 1); assert.equal((await next.state()).errors.planning, said, "it still says why there is no plan");
    f.w.url = OTHER; await rank(next); assert.equal(f.reads.length, 2, "another link has its own try");
    f.w.url = PLAN; f.w.auto = url => plan(url, "Fern");
    assert.equal((await next.readPlan(PLAN, "developer")).title, "Fern"); assert.equal(f.reads.length, 3);
  }
  const f = await world(t, { auto: () => null });
  await rank(f.ranker); await rank(f.ranker, "manual"); assert.equal(f.reads.length, 2, "Rank now is a press");
  f.w.now += PLAN_AGAIN_MS - MINUTE; await rank(f.ranker); assert.equal(f.reads.length, 2);
  f.w.auto = url => plan(url, "Fern"); f.w.now += MINUTE; assert.equal((await rank(f.ranker)).health.planning, "ok"); assert.equal(f.reads.length, 3);
  assert.equal((await f.ranker.state()).planTried, null, "a read that works clears it");
});

test("a plan read that never reached the model isn't a try", async t => {
  const f = await world(t, { auto: () => { throw new PlanNotReadError("Follow-up is stopping."); } });
  await rank(f.ranker); assert.equal((await f.ranker.state()).planTried, null);
  f.w.auto = url => plan(url, "Fern"); assert.equal((await rank(f.again())).health.planning, "ok");
  const jobs = new AiJobs({ runner: async () => ({ text: "{}", costUsd: 0, inputTokens: 0, outputTokens: 0 }) }); jobs.stop();
  await assert.rejects(liveRankSources(jobs, { tools: new SourceDirectory(async () => ""), slackUser: null }).planning(PLAN), PlanNotReadError);
});
