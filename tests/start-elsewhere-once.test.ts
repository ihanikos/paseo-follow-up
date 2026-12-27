import test from "node:test";
import assert from "node:assert/strict";
import { resetAssistantHost, runCourier, settleAssistantHost, type AssistantCopy } from "../client/assistant-host";
import { DispatchService, DispatchStore, type DispatchDeps } from "../server/dispatch";
import { FleetStore } from "../server/fleet";
import { ASSISTANT_FLEET_CONTRACT, type FleetFacts, type FleetRecord } from "../shared/assistant-host";
import { dispatchRpc, fleetOutboxAckRpc } from "../shared/contracts";
import { handedOver, notStarted } from "../shared/errors";
import { heldFixture } from "./support/held-plans";
import { tempDir, testStore, trackPersistence } from "./support/store-temp-dir";

// a-start-elsewhere-is-on-its-way: a queued start goes to its host under its own id, so handing it over twice starts it
// once. Every id and label is invented (dev-box, laptop, acme/app).

const NOW = Date.parse("2026-12-15T09:00:00.000Z");
const HOSTS = [{ serverId: "srv-dev", label: "dev-box", status: "online" }, { serverId: "srv-lap", label: "laptop", status: "online" }];
const RECORD: FleetRecord = { assistantHost: "srv-dev", assistantLabel: "dev-box", here: "srv-dev", hosts: [{ id: "srv-dev", label: "dev-box" }, { id: "srv-lap", label: "laptop" }], at: NOW };

async function two(t: { after(fn: () => unknown): void }, o: { older?: boolean } = {}) {
  const [dev, lap] = [await tempDir(t, "dev-box-"), await tempDir(t, "laptop-")];
  const world = { losesAck: 0, now: NOW, handed: [] as Record<string, unknown>[] };
  const fleet = trackPersistence(dev, new FleetStore({ directory: dev, now: () => world.now })); await fleet.set(RECORD);
  const laptop = new DispatchService({ store: testStore(DispatchStore, lap), linear: { list: async () => ({ status: "ok", issues: [], more: false }), get: async () => null, search: async () => ({ status: "ok", issues: [], more: false }) }, projects: async () => [{ id: "l", name: "acme/app", repo: "acme/app", worktree: true, path: "/work/app" }],
    learned: async () => ({}), existing: async () => null, defaultBase: async () => "main", agent: async () => ({ config: { provider: "claude" }, label: "Claude" }), multiplicity: async () => true, paseo: async () => null, now: () => world.now } as unknown as DispatchDeps);
  t.after(() => laptop.stop());
  const facts = (tracked: number, more = {}): FleetFacts => ({ contract: ASSISTANT_FLEET_CONTRACT, assistant: null, sourcesSetUp: tracked > 5, tracked, fleet: null, retired: null, ...more });
  const copy = (hostId: string, label: string, answers: Record<string, (i: never) => unknown>): AssistantCopy => ({ hostId, label, online: true, key: hostId, rpc: (async (c: { name: string }, i: unknown) => {
    if (c.name === "follow.set-fleet") return { runsHere: (i as FleetRecord).assistantHost === hostId, retired: false };
    return answers[c.name]?.(i as never) ?? {};
  }) as unknown as AssistantCopy["rpc"] });
  const devBox = copy("srv-dev", "dev-box", { "follow.fleet-facts": () => facts(9), "follow.fleet-rows": async () => ({ outbox: await fleet.due() }),
    "follow.fleet-outbox-ack": async raw => { const i = fleetOutboxAckRpc.input.parse(raw) as { delivered: string[]; failed?: { id: string; error: string }[]; trying?: string[] }; if (i.delivered.length && world.losesAck-- > 0) throw new Error("Timeout waiting for message (60000ms)"); await fleet.ack(i.delivered, i.failed ?? [], i.trying); return { ok: true }; } });
  const lapTop = copy("srv-lap", "laptop", { "follow.fleet-facts": () => facts(2, o.older ? {} : { startsOnce: true }), "follow.fleet-rows-out": () => ({ rows: [], outbox: [] }),
    "follow.dispatch": async raw => { world.handed.push(raw); const { handed, ...input } = dispatchRpc.input.parse(raw) as { handed?: string; source: string }; return laptop.dispatch({ ...input, ...(handed ? { id: handedOver(handed) } : {}) }).catch(e => { throw notStarted(e); }); } });
  t.after(resetAssistantHost); resetAssistantHost();
  await settleAssistantHost(HOSTS, [devBox, lapTop], NOW);
  const item = await fleet.queueDispatch({ hostId: "srv-lap", label: "laptop" }, { source: "Fix the login", projectId: "acme/app" }, "Fix the login");
  let beat = NOW;
  return { world, fleet, laptop, item, courier: () => runCourier(beat += 120_000), started: async () => (await laptop.records()).length };
}

test("the word that it was delivered is lost: handing it over again starts nothing more, and then it is delivered", async t => {
  const f = await two(t); f.world.losesAck = 1;
  await f.courier();
  assert.deepEqual([await f.started(), f.fleet.outbox().length], [1, 1], "still queued here");
  await f.courier();
  assert.deepEqual([await f.started(), f.fleet.outbox().length], [1, 0]);
});

test("two devices hand it over at the same moment: it starts once", async t => {
  const f = await two(t);
  const due = await f.fleet.due(); f.fleet.due = async () => due;
  await Promise.all([f.courier(), f.courier()]);
  assert.equal(f.world.handed.length, 2);
  assert.equal(await f.started(), 1);
});

test("an older host gets what it got before: no field that it would refuse", async t => {
  const f = await two(t, { older: true });
  await f.courier();
  assert.deepEqual(f.world.handed, [{ source: "Fix the login", projectId: "acme/app" }]);
  assert.deepEqual([await f.started(), f.fleet.outbox().length], [1, 0]);
});

test("a second hand-over to a host where Dispatch was turned off since is no refusal: the first one started", async t => {
  const f = await two(t); f.world.losesAck = 1;
  await f.courier();
  (f.laptop as unknown as { requireOn: () => Promise<void> }).requireOn = async () => { const { Refused } = await import("../shared/errors"); throw new Refused("Dispatch is off."); };
  const ends: unknown[] = []; f.fleet.onEnd = async (_i, end) => { ends.push(end); };
  await f.courier();
  assert.equal(await f.started(), 1);
  assert.doesNotMatch(JSON.stringify(ends), /Nothing started/);
});

test("a day after a hand-over without an answer nobody knows; a day without any hand-over gives the press back", async t => {
  for (const tried of [true, false]) {
    const f = await heldFixture(t);
    f.typed("start ACME-12 on the laptop");
    await f.confirm((await f.plan({ linear_keys: ["ACME-12"], host: "laptop" })).planId!);
    const { fleet } = f.parts;
    if (tried) await fleet.ack([], [], [fleet.outbox()[0]!.id]);
    f.world.laterBy = 25 * 3600_000; await fleet.due();
    assert.match(f.noticed[0]!, tried ? /nobody knows whether ACME-12 started on laptop: it was handed over there and no answer came back\. Look for it on laptop/ : /waited a day for laptop and never got there/);
  }
});
