// A hold of background AI work that lasts a day is said: on the Activity page and Home's dot, and once to the Assistant
// (a-day-long-hold-is-said). 2026-12-24: every background job had waited for days and nobody noticed. All invented.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { agentsUsed, DayHolds, DayHoldStore, type UsedAgent } from "../server/day-hold";
import type { Hold } from "../server/ai-jobs";
import { activityTone, followUpActivity, type AiHold } from "../shared/activity-page";
import { usageStats } from "../shared/usage-stats";
import { resetLabel } from "../shared/usage";
import { tempDir, testStore } from "./support/store-temp-dir";

const START = Date.parse("2026-03-03T09:00:00Z"), MINUTE = 60_000, HOUR = 60 * MINUTE;
const iso = (ms: number) => new Date(ms).toISOString();
const usage = (pct: number, until = iso(START + 90 * HOUR)): Hold => ({ reason: "usage", why: `Waiting: the Claude account background work uses is at ${pct}% of its weekly limit.`, until });

async function world(t: TestContext) {
  const dir = await tempDir(t, "day-hold-");
  const w = { now: START, hold: usage(91) as Hold | null, used: [{ provider: "claude", model: "haiku", jobs: ["summaries"] }] as UsedAgent[], told: [] as { text: string; key: string }[], assistant: true, asked: 0, changes: 0, limitOf: null as ((model: string | null) => Hold | null) | null };
  const open = () => new DayHolds({ store: testStore(DayHoldStore, dir), now: () => w.now, used: async () => w.used, hold: async job => { w.asked++; return job.provider !== "claude" ? null : w.limitOf && w.hold?.reason !== "ceiling" ? w.limitOf(job.model) : w.hold; }, timeZone: async () => "Asia/Jerusalem", onChange: () => { w.changes++; },
    tell: async (text, key) => { if (!w.assistant) throw new Error("No Assistant to tell."); w.told.push({ text, key }); } });
  let holds = open();
  /** The worker's pass every ten minutes, for this long. */
  const pass = async (ms: number) => { for (const end = w.now + ms; w.now < end;) { w.now += 10 * MINUTE; await holds.check(); } };
  await holds.check();
  return Object.assign(w, { pass, long: () => holds.long(), restart: () => { holds = open(); } });
}

test("a hold shows once it has lasted a day, with since when, why and until when; the Assistant hears of it once", async t => {
  const w = await world(t);
  await w.pass(23 * HOUR); assert.deepEqual([w.long(), w.told], [[], []], "not before a day");
  w.hold = usage(93); await w.pass(HOUR);
  assert.deepEqual(w.long(), [{ since: START, why: usage(93).why, until: iso(START + 90 * HOUR), retry: false, jobs: ["summaries"] }]);
  assert.equal(w.told.length, 1);
  assert.match(w.told[0]!.text, /^\[Follow-up\] Background AI work \(Summaries\) has waited since Tue 11:00\. The Claude account background work uses is at 93% of its weekly limit\. It continues at about Sat 05:00\./);
  assert.doesNotMatch(w.told[0]!.text, /@/);
  await w.pass(20 * HOUR); assert.equal(w.told.length, 1);
});

test("a restart keeps since when, and doesn't tell it again", async t => {
  const w = await world(t);
  await w.pass(12 * HOUR); w.restart(); await w.pass(12 * HOUR); assert.equal(w.long()[0]?.since, START); assert.equal(w.told.length, 1);
  w.restart(); await w.pass(HOUR); assert.equal(w.told.length, 1);
});

test("room again, another agent, a passed reset or nothing that uses AI ends it", async t => {
  const w = await world(t); await w.pass(25 * HOUR); assert.equal(w.long().length, 1);
  w.hold = null; await w.pass(10 * MINUTE); assert.deepEqual(w.long(), []);
  w.hold = usage(91); await w.pass(23 * HOUR); assert.deepEqual(w.long(), [], "a new hold counts from its own start");
  await w.pass(2 * HOUR); assert.equal(w.long().length, 1); assert.equal(w.told.length, 2);
  w.used = [{ provider: "codex", model: null, jobs: ["summaries"] }]; await w.pass(10 * MINUTE); assert.deepEqual(w.long(), []);
  const five = await world(t); // each 5-hour window fills again: there was room in between
  for (let i = 0; i < 6; i++) { five.hold = usage(97, iso(five.now + 5 * HOUR)); await five.pass(5 * HOUR); }
  assert.deepEqual(five.long(), []);
  const off = await world(t); off.used = []; const before = off.asked; await off.pass(30 * HOUR); assert.equal(off.asked, before, "nothing on: nothing is asked"); assert.deepEqual(off.long(), []);
});

test("Follow-up's own hourly budget in between doesn't hide it, and is never a day's hold itself", async t => {
  const w = await world(t), hour = (): Hold => ({ reason: "ceiling", why: "Waiting: Follow-up's hourly budget for background AI work is used.", until: iso(w.now + HOUR) });
  await w.pass(12 * HOUR); w.hold = hour(); await w.pass(HOUR); w.hold = usage(92); await w.pass(11 * HOUR);
  assert.equal(w.long()[0]?.since, START);
  const only = await world(t); only.hold = null; await only.pass(10 * MINUTE);
  for (let i = 0; i < 30; i++) { only.hold = hour(); await only.pass(HOUR); }
  assert.deepEqual(only.long(), []);
});

test("two roles behind one limit are one hold, and a changed model keeps since when", async t => {
  const w = await world(t); w.used = [{ provider: "claude", model: "haiku", jobs: ["summaries", "compass"] }, { provider: "claude", model: "sonnet", jobs: ["ranker"] }];
  await w.pass(24 * HOUR); assert.deepEqual(w.long().map(h => h.jobs), [["summaries", "compass", "ranker"]]);
  w.used = [{ provider: "claude", model: "opus", jobs: ["ranker"] }]; await w.pass(12 * HOUR);
  assert.deepEqual(w.long().map(h => h.since), [START]); assert.equal(w.told.length, 1);
});

test("the hourly budget in between keeps every job a shared limit holds, not only the first agent's", async t => {
  const w = await world(t); w.used = [{ provider: "claude", model: "haiku", jobs: ["summaries"] }, { provider: "claude", model: "sonnet", jobs: ["ranker"] }];
  await w.pass(23 * HOUR); w.hold = { reason: "ceiling", why: "Waiting: Follow-up's hourly budget for background AI work is used.", until: iso(w.now + 3 * HOUR) };
  await w.pass(2 * HOUR);
  assert.deepEqual(w.long().map(h => [h.since, h.jobs]), [[START, ["summaries", "ranker"]]]);
  assert.match(w.told[0]!.text, /\(Summaries, AI priority\)/);
  w.restart(); await w.pass(10 * MINUTE); assert.deepEqual(w.long().map(h => h.jobs), [["summaries", "ranker"]]);
});

test("with no reset known, a worker stopped past the next ask keeps since when, and two agents behind it are one hold", async t => {
  const w = await world(t); w.hold = null; await w.pass(10 * MINUTE); const from = w.now + 10 * MINUTE;
  w.used = [{ provider: "claude", model: "haiku", jobs: ["summaries"] }, { provider: "claude", model: "sonnet", jobs: ["ranker"] }];
  // What AiJobs.hold answers then: half an hour from the moment it was asked, never the same twice.
  let ms = 0; w.limitOf = () => ({ reason: "usage", why: usage(91).why, until: iso(w.now + 30 * MINUTE + ms++), retry: true });
  await w.pass(23 * HOUR); w.restart(); w.now += HOUR; await w.pass(10 * MINUTE);
  assert.deepEqual(w.long().map(h => [h.since, h.jobs]), [[from, ["summaries", "ranker"]]]); assert.equal(w.told.length, 1);
  assert.match(w.told[0]!.text, /No reset time is known; Follow-up checks again at about /); assert.doesNotMatch(w.told[0]!.text, /It continues|until when/);
});

test("a new hold behind the limit of an old one joins it: the old one's start and message stand", async t => {
  const w = await world(t); w.hold = null; await w.pass(10 * MINUTE); const from = w.now + 10 * MINUTE;
  w.used = [{ provider: "claude", model: "haiku", jobs: ["summaries"] }, { provider: "claude", model: "sonnet", jobs: ["ranker"] }];
  w.limitOf = model => model === "sonnet" ? usage(95, iso(START + 60 * HOUR)) : null; await w.pass(25 * HOUR); assert.equal(w.told.length, 1);
  // The whole week fills now, and resets later than the model's own limit.
  w.limitOf = () => usage(92); await w.pass(HOUR);
  assert.deepEqual(w.long().map(h => [h.since, h.jobs]), [[from, ["summaries", "ranker"]]]); assert.equal(w.told.length, 1);
});

test("with no reset known, the hourly budget answering for longer than the next ask doesn't hide it", async t => {
  const w = await world(t); w.hold = null; await w.pass(10 * MINUTE); w.hold = usage(91);
  w.limitOf = () => ({ ...usage(91), until: iso(w.now + 30 * MINUTE), retry: true }); await w.pass(25 * HOUR); assert.equal(w.long().length, 1);
  const since = w.long()[0]!.since, changes = w.changes, end = iso(w.now + 55 * MINUTE);
  w.hold = { reason: "ceiling", why: "Waiting: Follow-up's hourly budget for background AI work is used.", until: end }; await w.pass(50 * MINUTE);
  assert.deepEqual(w.long().map(h => [h.since, h.why, h.until]), [[since, usage(91).why, end]], "still the account's limit, asked again when the budget is back");
  assert.equal(w.changes, changes, "Home's dot stays"); assert.equal(w.told.length, 1);
});

test("two limits that began together are two messages, each with its own key", async t => {
  const w = await world(t); w.hold = null; await w.pass(10 * MINUTE);
  w.used = [{ provider: "claude", model: "haiku", jobs: ["summaries"] }, { provider: "claude", model: "sonnet", jobs: ["ranker"] }];
  w.limitOf = model => usage(91, iso(START + (model === "haiku" ? 90 : 70) * HOUR)); await w.pass(25 * HOUR);
  assert.deepEqual(w.long().map(h => h.jobs), [["summaries"], ["ranker"]]);
  assert.equal(w.told.length, 2); assert.notEqual(w.told[0]!.key, w.told[1]!.key);
});

test("Home hears when a day-long hold starts to show and when it clears, and not in between", async t => {
  const w = await world(t);
  await w.pass(23 * HOUR); assert.equal(w.changes, 0);
  await w.pass(2 * HOUR); assert.equal(w.long().length, 1); assert.equal(w.changes, 1);
  w.hold = null; await w.pass(HOUR); assert.equal(w.changes, 2);
});

test("the work named is the work that is on: Sources with nothing for AI to read isn't Compass", async () => {
  const role = async (r: "about" | "ranker") => ({ provider: "claude", model: r === "about" ? "haiku" : "sonnet" });
  const on = { summaries: true, compass: true, asks: true, ranker: true, oneHost: true };
  assert.deepEqual(await agentsUsed(on, role), [{ provider: "claude", model: "haiku", jobs: ["summaries", "compass", "morning"] }, { provider: "claude", model: "sonnet", jobs: ["ranker"] }]);
  assert.deepEqual((await agentsUsed({ ...on, compass: false, asks: false }, role))[0]!.jobs, ["summaries"]);
  assert.deepEqual(await agentsUsed({ ...on, summaries: false, compass: false, asks: false, ranker: false }, role), []);
  // Another host has the Assistant: only Summaries runs here (one-assistant-on-one-host).
  assert.deepEqual(await agentsUsed({ ...on, oneHost: false }, role), [{ provider: "claude", model: "haiku", jobs: ["summaries"] }]);
});

test("no Assistant yet: it hears once there is one", async t => {
  const w = await world(t); w.assistant = false; await w.pass(30 * HOUR); assert.equal(w.told.length, 0); assert.equal(w.long().length, 1);
  w.assistant = true; await w.pass(HOUR); assert.equal(w.told.length, 1);
});

test("the Activity page heads with it, in Right now, with the way to pick another agent; Home's dot is amber", () => {
  const now = START + 30 * HOUR;
  const ai = usageStats([], { period: "window", now, window: null, machineWindowCostUsd: null, autoTurnsPerHour: 6, ctx: { overseerModel: "", rankerCadence: 60, summariesCap: 60, saved: {} as never, compassCadence: null, on: {}, enable_auto_sends_default: false, workspaces: {} } } as never);
  const page = (aiHolds: AiHold[]) => followUpActivity({ period: "window", now, from: now - HOUR, jobs: [], on: {}, ai, github: null, log: [], workspaces: 3, aiHolds,
    machine: { rssMb: 64, cpuPct: 0.4, paseoMemoryPct: 40, hostCpuPct: 12, level: "ok", spans: [] } });
  const p = page([{ since: START, why: usage(91).why, until: iso(START + 90 * HOUR), retry: false, jobs: ["summaries"] }]);
  assert.deepEqual(p.jobs.filter(j => j.held).map(j => [j.id, j.held]), [["summaries", "waits: AI limit"]]);
  // The page is in the device's zone: whatever it is here, the day and time are that zone's.
  const local = (ms: number) => resetLabel(iso(ms), now)!;
  assert.equal(p.headline.title, `Background AI work has waited since ${local(START)}`);
  assert.equal(p.headline.line, `The Claude account background work uses is at 91% of its weekly limit. It continues at about ${local(START + 90 * HOUR)}.`);
  assert.deepEqual(p.attention.map(a => [a.tone, a.since, a.action?.kind]), [["hold", START, "settings"]]);
  assert.equal(p.tiles.now.line, "1 held");
  // No reset known: the time is the next check, never the end; and it moves with each check, the row doesn't.
  const unknown = (until: number) => page([{ since: START, why: usage(91).why, until: iso(until), retry: true, jobs: ["summaries"] }]);
  assert.equal(unknown(now + 30 * MINUTE).headline.line, `The Claude account background work uses is at 91% of its weekly limit. No reset time is known; Follow-up checks again at about ${local(now + 30 * MINUTE)}.`);
  assert.equal(unknown(now + 30 * MINUTE).attention[0]!.key, unknown(now + 40 * MINUTE).attention[0]!.key);
  assert.equal(page([]).attention.length, 0);
  assert.equal(activityTone([], {}, true), "hold");
});
