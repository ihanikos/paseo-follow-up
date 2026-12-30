import test from "node:test";
import assert from "node:assert/strict";
import { chmod, readFile } from "node:fs/promises";
import { join } from "node:path";
import { resetAssistantHost, runCourier, settleAssistantHost, type AssistantCopy } from "../client/assistant-host";
import { DispatchService, DispatchStore, handedInput, type DispatchDeps } from "../server/dispatch";
import { FleetStore } from "../server/fleet";
import { ASSISTANT_FLEET_CONTRACT, type FleetFacts, type FleetRecord } from "../shared/assistant-host";
import { dispatchRpc, fleetOutboxAckRpc } from "../shared/contracts";
import { handedOver, notStarted, Refused } from "../shared/errors";
import { heldFixture } from "./support/held-plans";
import { tempDir, testStore, trackPersistence } from "./support/store-temp-dir";
import { until } from "./support/until";

// a-start-elsewhere-is-on-its-way: a queued start goes to its host under its own id, so handing it over twice starts it
// once. Every id and label is invented (dev-box, laptop, acme/app).

const NOW = Date.parse("2026-12-15T09:00:00.000Z");
const HOSTS = [{ serverId: "srv-dev", label: "dev-box", status: "online" }, { serverId: "srv-lap", label: "laptop", status: "online" }];
const RECORD: FleetRecord = { assistantHost: "srv-dev", assistantLabel: "dev-box", here: "srv-dev", hosts: [{ id: "srv-dev", label: "dev-box" }, { id: "srv-lap", label: "laptop" }], at: NOW };

async function two(t: { after(fn: () => unknown): void }, o: { older?: boolean; /** The laptop's facts can't be read. */ unread?: boolean } = {}) {
  const [dev, lap] = [await tempDir(t, "dev-box-"), await tempDir(t, "laptop-")];
  const world = { losesAck: 0, unread: !!o.unread, now: NOW, handed: [] as Record<string, unknown>[] };
  const fleet = trackPersistence(dev, new FleetStore({ directory: dev, now: () => world.now })); await fleet.set(RECORD);
  const start = () => { const d = new DispatchService({ store: testStore(DispatchStore, lap), linear: { list: async () => ({ status: "ok", issues: [], more: false }), get: async () => null, search: async () => ({ status: "ok", issues: [], more: false }) }, projects: async () => [{ id: "l", name: "acme/app", repo: "acme/app", worktree: true, path: "/work/app" }],
    learned: async () => ({}), existing: async () => null, defaultBase: async () => "main", agent: async () => ({ config: { provider: "claude" }, label: "Claude" }), multiplicity: async () => true, paseo: async () => null, now: () => world.now } as unknown as DispatchDeps); t.after(() => d.stop()); return d; };
  const laptop = start();
  const facts = (tracked: number, more = {}): FleetFacts => ({ contract: ASSISTANT_FLEET_CONTRACT, assistant: null, sourcesSetUp: tracked > 5, tracked, fleet: null, retired: null, ...more });
  const copy = (hostId: string, label: string, answers: Record<string, (i: never) => unknown>): AssistantCopy => ({ hostId, label, online: true, key: hostId, rpc: (async (c: { name: string }, i: unknown) => {
    if (c.name === "follow.set-fleet") return { runsHere: (i as FleetRecord).assistantHost === hostId, retired: false };
    return answers[c.name]?.(i as never) ?? {};
  }) as unknown as AssistantCopy["rpc"] });
  const devBox = copy("srv-dev", "dev-box", { "follow.fleet-facts": () => facts(9, { fleet: RECORD }), "follow.fleet-rows": async () => ({ outbox: await fleet.due() }),
    "follow.fleet-outbox-ack": async raw => { const i = fleetOutboxAckRpc.input.parse(raw) as { delivered: string[]; failed?: { id: string; error: string }[]; trying?: string[] }; if (i.delivered.length && world.losesAck-- > 0) throw new Error("Timeout waiting for message (60000ms)"); await fleet.ack(i.delivered, i.failed ?? [], i.trying); return { ok: true }; } });
  const lapTop = copy("srv-lap", "laptop", { "follow.fleet-facts": () => { if (world.unread) throw new Error("Timeout waiting for message (60000ms)"); return facts(2, o.older ? {} : { startsOnce: true }); }, "follow.fleet-rows-out": () => ({ rows: [], outbox: [] }),
    "follow.dispatch": async raw => { world.handed.push(raw); const { handed, ...input } = dispatchRpc.input.parse(raw) as { handed?: string; source: string }; return laptop.dispatch(handed ? handedInput(input, handed) : input).catch(e => { throw notStarted(e); }); } });
  t.after(resetAssistantHost); resetAssistantHost();
  await settleAssistantHost(HOSTS, [devBox, lapTop], NOW);
  const item = await fleet.queueDispatch({ hostId: "srv-lap", label: "laptop" }, { source: "Fix the login", projectId: "acme/app" }, "Fix the login");
  let beat = NOW;
  return { world, fleet, laptop, /** The laptop's worker, started again on the same files. */ restarted: start, lapTop, dev, lap, item, courier: () => runCourier(beat += 120_000), readFacts: (at: number) => settleAssistantHost(HOSTS, [devBox, lapTop], at), started: async () => (await laptop.records()).length };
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

test("a start the Assistant queued has the Assistant's Undo there, an hour with its checks; anybody else's has the usual one", async t => {
  for (const older of [false, true]) {
    const f = await two(t, { older });
    await f.fleet.queueDispatch({ hostId: "srv-lap", label: "laptop" }, { source: "Sort the refunds", projectId: "acme/app" }, "Sort the refunds", { id: "elsewhere:p1", keys: [], projectId: null, title: "Sort the refunds" });
    await f.courier();
    const undo = Object.fromEntries((await f.laptop.records()).map(r => [r.source.title, r.undoMs]));
    // An older copy takes the start as it always did: no field that it would refuse.
    assert.deepEqual(undo, { "Fix the login": undefined, "Sort the refunds": older ? undefined : 3_600_000 });
    if (older) assert.ok(f.world.handed.every(h => !("handed" in h) && !("undoMs" in h)));
  }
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
    f.asks("start ACME-12 on the laptop");
    await f.confirm((await f.plan({ linear_keys: ["ACME-12"], host: "laptop" })).planId!);
    const { fleet } = f.parts;
    if (tried) await fleet.ack([], [], [fleet.outbox()[0]!.id]);
    f.world.laterBy = 25 * 3600_000; await fleet.due();
    assert.match(f.noticed[0]!, tried ? /nobody knows whether ACME-12 started on laptop: it was handed over there and no answer came back\. Look for it on laptop/ : /waited a day for laptop and never got there/);
  }
});

const gate = () => { let open!: () => void; const wait = new Promise<void>(r => { open = r; }); return { wait, open }; };

test("a device still holds an item that waited its day out meanwhile: it starts nothing, and says nothing more about it", async t => {
  const f = await two(t), ends: unknown[] = []; f.fleet.onEnd = async (_i, end) => { ends.push(end); };
  const due = f.fleet.due.bind(f.fleet), ack = f.fleet.ack.bind(f.fleet), arrived = gate(), held = gate(), acks: unknown[] = [];
  f.world.now = NOW + 23 * 3600_000;
  // The late device read the queue just before the day was over, and its next word comes after.
  f.fleet.ack = async (...said) => { acks.push(said); arrived.open(); await held.wait; return ack(...said); };
  const late = f.courier();
  await arrived.wait;
  f.world.now = NOW + 25 * 3600_000;
  assert.deepEqual(await due(), []);
  assert.deepEqual(ends, [{ ok: false, error: null }], "its press counts again");
  held.open(); await late;
  assert.deepEqual([f.world.handed.length, await f.started()], [0, 0]);
  await f.courier();
  assert.deepEqual([acks.length, ends.length, f.fleet.expired().length], [1, 1, 1], "no second try and no second end");
});

test("two devices say at once that they hand it over: neither does before the file says so", async t => {
  const f = await two(t), due = await f.fleet.due(), disk = gate(); f.fleet.due = async () => due;
  const ack = f.fleet.ack.bind(f.fleet); let trying = 0; f.fleet.ack = async (...said) => { if (said[2]?.length) trying++; return ack(...said); };
  const saved: unknown[] = [], dispatch = f.laptop.dispatch.bind(f.laptop);
  f.laptop.dispatch = async (...given) => { saved.push(JSON.parse(await readFile(join(f.dev, "fleet.json"), "utf8")).outbox[0]?.tried); return dispatch(...given); };
  await f.fleet.flush();
  (f.fleet as unknown as { writing: Promise<void> }).writing = disk.wait;
  const both = Promise.all([f.courier(), f.courier()]);
  await until(() => trying === 2, "both said that they try");
  // Time for a hand-over that doesn't wait for the disk.
  await new Promise(resolve => setImmediate(resolve));
  disk.open(); await both;
  assert.deepEqual(saved, [true, true]);
  assert.equal(await f.started(), 1);
});

test("two hand-overs at once, and Dispatch is turned off between them: both hear what became of the first", async t => {
  const f = await two(t), due = await f.fleet.due(), checking = gate(), ends: unknown[] = []; f.fleet.due = async () => due; f.fleet.onEnd = async (_i, end) => { ends.push(end); };
  const inside = f.laptop as unknown as { d: DispatchDeps; requireOn: () => Promise<void> }, projects = inside.d.projects, answers: unknown[] = [];
  let first = false;
  inside.d.projects = async () => { first = true; await checking.wait; return projects(); };
  const rpc = f.lapTop.rpc as unknown as (c: { name: string }, i: unknown) => Promise<unknown>;
  f.lapTop.rpc = (async (c: { name: string }, i: unknown) => { const out = rpc(c, i); if (c.name === "follow.dispatch") out.then(o => answers.push((o as { dispatchId: string }).dispatchId), e => answers.push((e as Error).message)); return out; }) as unknown as AssistantCopy["rpc"];
  const one = f.courier();
  await until(() => first, "the first is being checked");
  inside.requireOn = async () => { throw new Refused("Dispatch is off."); };
  const two_ = f.courier();
  await until(() => f.world.handed.length === 2, "the second is handed over");
  await new Promise(resolve => setImmediate(resolve));
  checking.open(); await Promise.all([one, two_]);
  assert.deepEqual(answers, [handedOver(f.item.id), handedOver(f.item.id)]);
  assert.equal(await f.started(), 1);
  assert.deepEqual(ends, [{ ok: true }]);
});

test("what the first hand-over was refused for is the answer to a later one too: its press was given back", async t => {
  const f = await two(t), due = await f.fleet.due(); f.fleet.due = async () => due;
  const inside = f.laptop as unknown as { requireOn: () => Promise<void> }, on = inside.requireOn;
  inside.requireOn = async () => { throw new Refused("Dispatch is off."); };
  const refused = (e: unknown) => (e as Error).message, id = handedOver(f.item.id), input = { source: "Fix the login", projectId: "acme/app", id };
  assert.equal(await f.laptop.dispatch(input).catch(refused), "Dispatch is off.");
  inside.requireOn = on;
  assert.equal(await f.laptop.dispatch(input).catch(refused), "Dispatch is off.");
  const again = f.restarted();
  assert.equal(await again.dispatch(input).catch(refused), "Dispatch is off.", "after a restart too");
  assert.equal((await again.dispatch({ source: "Fix the login", projectId: "acme/app", id: handedOver("another-item") })).record.state, "queued");
  assert.equal((await again.records()).length, 1);
});

test("a host whose facts couldn't be read gets nothing yet: neither a lost word nor two devices start it twice", async t => {
  const f = await two(t, { unread: true }); f.world.losesAck = 1;
  await f.courier(); await f.courier();
  assert.deepEqual([f.world.handed.length, f.fleet.outbox().length, !!f.fleet.outbox()[0]!.tried], [0, 1, false], "it waits, and nobody said that they hand it over");
  f.world.unread = false; await f.readFacts(NOW + 60_000);
  const due = await f.fleet.due(); f.fleet.due = async () => due;
  await Promise.all([f.courier(), f.courier()]);
  assert.deepEqual([f.world.handed.map(h => h.handed), await f.started()], [[f.item.id, f.item.id], 1]);
});

test("facts read before and then not once: the same", async t => {
  const f = await two(t); f.world.losesAck = 1;
  f.world.unread = true; await f.readFacts(NOW + 11 * 60_000);
  await f.courier(); await f.courier();
  assert.equal(f.world.handed.length, 0);
  f.world.unread = false; await f.readFacts(NOW + 12 * 60_000);
  await f.courier(); await f.courier();
  assert.deepEqual([await f.started(), f.fleet.outbox().length], [1, 0]);
});

test("a host whose facts never come is one that isn't reached: after a day its press counts again", async t => {
  const f = await two(t, { unread: true }), ends: unknown[] = []; f.fleet.onEnd = async (i, end) => { ends.push([!!i.tried, end]); };
  await f.courier(); f.world.now = NOW + 25 * 3600_000; await f.courier();
  assert.deepEqual([ends, f.world.handed.length, f.fleet.outbox().length], [[[false, { ok: false, error: null }]], 0, 0]);
});

test("nothing is handed over while the file can't say so; it goes once it can", async t => {
  const f = await two(t); await f.fleet.flush();
  await chmod(f.dev, 0o500); t.after(() => chmod(f.dev, 0o700).catch(() => undefined));
  await f.courier(); await f.courier();
  assert.deepEqual([f.world.handed.length, f.fleet.outbox().length], [0, 1]);
  await chmod(f.dev, 0o700);
  await f.courier();
  assert.deepEqual([await f.started(), f.fleet.outbox().length], [1, 0]);
});

test("a press counts again only once the file says that its start ended: refused there, or a day old", async t => {
  for (const how of ["refused", "expired"] as const) {
    const f = await two(t), ends: unknown[] = []; f.fleet.onEnd = async (i, end) => { ends.push([i.id, end]); };
    await f.fleet.flush();
    await chmod(f.dev, 0o500); t.after(() => chmod(f.dev, 0o700).catch(() => undefined));
    if (how === "refused") await f.fleet.ack([], [{ id: f.item.id, error: "Dispatch is off." }]);
    else { f.world.now = NOW + 25 * 3600_000; await f.fleet.due(); }
    assert.deepEqual([ends, f.fleet.outbox().length], [[], 0], `${how}: a restart would hand it over again`);
    assert.deepEqual([await f.fleet.due(), ends], [[], []], `${how}: the disk still says no`);
    await chmod(f.dev, 0o700);
    await f.fleet.due(); await f.fleet.due();
    assert.deepEqual(ends, [[f.item.id, { ok: false, error: how === "refused" ? "Dispatch is off." : null }]], `${how}: said once`);
    assert.equal(JSON.parse(await readFile(join(f.dev, "fleet.json"), "utf8")).outbox.length, 0);
  }
});

test("a start that was delivered is told at once, whatever the disk says", async t => {
  const f = await two(t), ends: unknown[] = []; f.fleet.onEnd = async (_i, end) => { ends.push(end); };
  await f.fleet.flush();
  await chmod(f.dev, 0o500); t.after(() => chmod(f.dev, 0o700).catch(() => undefined));
  await f.fleet.ack([f.item.id]);
  await chmod(f.dev, 0o700);
  assert.deepEqual(ends, [{ ok: true }]);
});

test("a host that can't save what it refused says so without a path, and never that nothing started", async t => {
  const f = await two(t), id = handedOver(f.item.id);
  (f.laptop as unknown as { requireOn: () => Promise<void> }).requireOn = async () => { throw new Refused("Dispatch is off."); };
  await f.laptop.records();
  await chmod(f.lap, 0o500); t.after(() => chmod(f.lap, 0o700).catch(() => undefined));
  const error = await f.laptop.dispatch({ source: "Fix the login", projectId: "acme/app", id }).then(() => null, e => e as Error);
  await chmod(f.lap, 0o700);
  assert.ok(error && !(error instanceof Refused));
  assert.match(error.message, /couldn't read or save its own files there\.$/);
  assert.ok(!error.message.includes(f.lap) && !/dispatch\.json|EACCES/.test(error.message), error.message);
});
