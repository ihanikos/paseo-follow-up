import test, { mock, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { DaemonConnectError, REOPEN_GAP_MS, sharedDaemon } from "../server/daemon";
import { ANSWERED_TRIES, MissedOpens } from "../server/missed-opens";

test("a missed open is asked about again until Paseo answers, less and less often, and at once when it is back", async t => {
  mock.timers.enable({ apis: ["setTimeout"] }); t.after(() => mock.timers.reset());
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  let up = false; const asked: string[] = []; const missed = new MissedOpens();
  const add = (id: string, answer = true) => missed.add(id, async () => { asked.push(id); if (!up) throw new DaemonConnectError("ws://127.0.0.1:1/ws", new Error("refused")); return answer; });
  add("a"); add("b"); add("a");
  for (let i = 0; i < 480; i++) { mock.timers.tick(250); await settle(); }
  assert.ok(asked.length >= 8 && asked.length <= 16, `two minutes away: ${asked.length} tries`);
  assert.ok(asked.every(id => id === "a"), "one failure answers for the others");
  asked.length = 0; up = true; missed.now(); await settle();
  assert.deepEqual(asked, ["a", "b"]);
  mock.timers.tick(60_000); missed.now(); await settle(); assert.equal(asked.length, 2, "each once, then nothing is left to ask");
  asked.length = 0; up = false; add("c"); missed.stop(); mock.timers.tick(60_000); await settle(); assert.equal(asked.length, 0, "nothing after stop");
});

test("a workspace that can't be followed yet never holds up the others, and its tries end", async t => {
  mock.timers.enable({ apis: ["setTimeout"] }); t.after(() => mock.timers.reset());
  const minutes = async (n: number) => { for (let i = 0; i < n * 240; i++) { mock.timers.tick(250); for (let j = 0; j < 20; j++) await Promise.resolve(); } };
  const missed = new MissedOpens(); t.after(() => missed.stop()); const asked = { bad: 0, unlisted: 0, good: 0 };
  missed.add("bad", async () => { asked.bad++; throw new Error("this workspace can't be read"); });
  missed.add("unlisted", async () => { asked.unlisted++; return false; });
  missed.add("good", async () => { asked.good++; return true; });
  await minutes(0.1); assert.equal(asked.good, 1, "followed on the first round");
  await minutes(2.5); assert.ok(asked.bad < ANSWERED_TRIES, "still asked about minutes into a busy start");
  await minutes(10); assert.deepEqual(asked, { bad: ANSWERED_TRIES, unlisted: ANSWERED_TRIES, good: 1 });
});

/** The two real classes on one clock, 50 ms a step: `reads` are start-up reads asking for a connection, `opens` agents opening. */
async function lateStart(t: TestContext, o: { reads: number[]; opens: number[]; listens: number; until: number }) {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 }); t.after(() => mock.timers.reset());
  const start = Date.now(), at = () => Date.now() - start, refused: number[] = [], asked: number[] = [], followed: number[] = [];
  const connect = sharedDaemon(async () => { if (at() < o.listens) { refused.push(at()); throw new DaemonConnectError("ws://127.0.0.1:1/ws", new Error("refused")); } return { close: async () => {}, connectionState: { status: "connected" } } as never; }, { log: () => {} });
  const missed = new MissedOpens(() => connect.heldFor()); t.after(() => missed.stop());
  while (at() < o.until) {
    if (o.reads.includes(at())) await connect(async () => 1).catch(() => undefined);
    for (const id of o.opens.filter(when => when === at())) missed.add(`ws-${id}`, async () => { asked.push(at()); await connect(async () => 1); followed.push(at()); return true; });
    mock.timers.tick(50); for (let i = 0; i < 20; i++) await Promise.resolve();
  }
  return { refused, asked, followed };
}

test("an agent opened while the connection is already held long is followed as soon as the hold ends", async t => {
  // 2026-12-25: the retry had a back-off of its own, asked just before the hold ended and waited a whole step more: 25,050 ms.
  const listens = 20_850, r = await lateStart(t, { reads: [1_100, 2_500, 3_250, 4_400, 6_450, 10_900, 19_100], opens: [16_150], listens, until: 60_000 });
  assert.equal(r.followed.length, 1);
  assert.ok(r.followed[0]! - listens <= REOPEN_GAP_MS, `followed ${r.followed[0]! - listens} ms after Paseo listens`);
  assert.equal(r.followed[0], r.refused.at(-1)! + REOPEN_GAP_MS, "when the last refused try's hold ends");
});

test("while Paseo stays away: one try each time the hold ends, however many workspaces wait", async t => {
  const opens = Array.from({ length: 12 }, (_, i) => i * 50), r = await lateStart(t, { reads: [0], opens, listens: Infinity, until: 300_000 });
  assert.deepEqual(r.refused.slice(0, 8), [0, 250, 750, 1_750, 3_750, 7_750, 15_750, 29_750], "twice as long after each, then the whole gap");
  assert.equal(r.asked.length, r.refused.length - 1, "no try the hold refuses, and one failure answers for the others");
  assert.ok(r.refused.slice(8).every((at, i) => at - r.refused[i + 7]! === REOPEN_GAP_MS), "one a gap for as long as it is away");
});
