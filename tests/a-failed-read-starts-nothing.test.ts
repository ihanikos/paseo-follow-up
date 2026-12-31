// a-failed-read-is-not-nothing, for who the Assistant is (overseer.json), the presses on its cards, and which host it lives
// on (fleet.json): a read that failed for a moment never starts a second Assistant, and nothing is saved over the file.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { link, lstat, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Overseer, type OverseerPaseo } from "../server/overseer";
import type { CardClick } from "../shared/card-prs";
import { AgentActions } from "../server/agent-actions";
import { FleetStore } from "../server/fleet";
import { rm, tempDir, trackPersistence } from "./support/store-temp-dir";
import { unreadable } from "./support/unreadable";
import { until } from "./support/until";

const NOW = Date.parse("2026-12-30T09:00:00.000Z");
const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));

/** An Assistant that runs already, in a Paseo that counts what is made. */
async function assistant(t: test.TestContext, more: object = {}) {
  const dir = await tempDir(t, "read-assistant-"), path = join(dir, "overseer.json"), made: string[] = [], archived = new Set<string>(), closed: string[] = [];
  const saved = { version: 1, agentId: "ov-1", workspaceId: "ws-1", startedAt: "2026-12-30T08:00:00.000Z", generation: 1, error: null };
  await writeFile(path, JSON.stringify(saved));
  const paseo = {
    agents: { ref: (id: string) => ({ refresh: async () => ({ agent: { id, title: "Assistant", archivedAt: archived.has(id) ? "2026-12-30T08:30:00.000Z" : null } }), timeline: { refetch: async () => ({ entries: [] }) } }) },
    workspaces: { ref: (id: string) => ({ refresh: async () => ({ id, archivedAt: null }) }), archive: async (id: string) => { closed.push(id); },
      create: async () => { made.push("workspace"); return { id: "ws-2", agents: { create: async () => { made.push("agent"); return { id: "ov-2" }; } } }; } },
  } as unknown as OverseerPaseo;
  const make = () => new Overseer({ directory: dir, store: { snapshot: async () => ({ version: 1, workspaces: [] }) }, inbox: { async list() { return { rows: [] }; }, async brief() { return null; }, async noteDelivery() {} },
    priorities: { read: async () => [] }, enabled: async () => true, provider: "demo/claude", now: () => NOW, tight: async () => false, workspaces: async () => [], ...more } as never);
  return { dir, path, saved, made, archived, closed, paseo, make, overseer: make() };
}

test("while who the Assistant is can't be read, nothing starts, restarts or brings back another one, and nothing is saved over it", async t => {
  const f = await assistant(t), back = await unreadable(f.path);
  for (const [what, run] of Object.entries({ start: () => f.overseer.start(f.paseo), begin: () => f.overseer.begin(f.paseo), restart: () => f.overseer.restart(f.paseo), ensure: () => f.overseer.ensure(f.paseo), "step aside": () => f.overseer.stepAside(f.paseo) }))
    await assert.rejects(run(), /couldn't read overseer\.json \(EISDIR\)/, what);
  assert.deepEqual([f.made, f.closed], [[], []]);
  await back();
  assert.deepEqual(await json(f.path), f.saved);
  assert.equal((await f.overseer.begin(f.paseo)).agentId, "ov-1"); assert.deepEqual(f.made, []);
});

test("what shows the Assistant keeps the last one known, and one never known is said as an error, not as none", async t => {
  const f = await assistant(t); assert.equal((await f.overseer.state()).agentId, "ov-1");
  const back = await unreadable(f.path);
  assert.equal((await f.overseer.state()).agentId, "ov-1", "known from before");
  await assert.rejects(f.make().state(), /couldn't read overseer\.json/, "a new worker doesn't know it yet");
  // Known from before is no reason to act: a start fails here for its own reason, and its error isn't saved over the file.
  await assert.rejects(f.overseer.start(f.paseo, "handoff"), /couldn't read overseer\.json/);
  await back(); assert.deepEqual(await json(f.path), f.saved);
  const none = await assistant(t); await rm(none.path);
  assert.equal((await none.overseer.state()).agentId, null, "no file is no Assistant yet"); assert.equal((await none.overseer.begin(none.paseo)).agentId, "ov-2");
});

test("the Assistant just started or brought back is the last one known, also when the very next read fails", async t => {
  const first = await assistant(t); await rm(first.path); assert.equal((await first.overseer.state()).agentId, null);
  const again = await assistant(t); again.archived.add("ov-1"); assert.equal((await again.overseer.state()).agentId, "ov-1");
  for (const [f, run] of [[first, () => first.overseer.start(first.paseo)], [again, () => again.overseer.ensure(again.paseo)]] as const) {
    let back: (() => Promise<void>) | null = null;
    // What start() does first after its save, and the first to read the file again.
    f.overseer.writeAsks = async () => { if (!back && f.made.length) back = await unreadable(f.path); };
    await run(); assert.ok(back, "the file went away right after the save");
    assert.equal((await f.overseer.state()).agentId, "ov-2"); await (back as () => Promise<void>)();
    assert.equal((await json(f.path)).agentId, "ov-2");
  }
});

test("an archived Assistant whose file can't be read comes back on the next check, not ten minutes later", async t => {
  const f = await assistant(t); f.archived.add("ov-1");
  const back = await unreadable(f.path);
  await assert.rejects(f.overseer.ensure(f.paseo, { periodic: true })); await back();
  assert.equal(await f.overseer.ensure(f.paseo, { periodic: true }), "recreated"); assert.deepEqual(f.made, ["workspace", "agent"]);
  assert.equal(await f.overseer.ensure(f.paseo, { periodic: true }), "later");
});

test("an earlier try's message stays while the file can't be read, and the running Assistant is no failure for it", async t => {
  for (const look of ["ensure", "start"] as const) {
    const f = await assistant(t), saved = { ...f.saved, error: "An invented earlier failure" }; await writeFile(f.path, JSON.stringify(saved));
    let back: (() => Promise<void>) | null = null;
    // The file goes away while Paseo is asked whether it runs.
    const paseo = { ...f.paseo, agents: { ref: (id: string) => ({ ...f.paseo.agents.ref(id), refresh: async () => { back ??= await unreadable(f.path); return f.paseo.agents.ref(id).refresh(); } }) } } as unknown as OverseerPaseo;
    const got = await f.overseer[look](paseo); assert.equal(typeof got === "string" ? got : got.agentId, look === "ensure" ? "alive" : "ov-1");
    await back!(); assert.deepEqual([await json(f.path), f.made], [saved, []]);
    await f.overseer[look](f.paseo); assert.equal((await json(f.path)).error, null, "the next look clears it");
  }
});

test("a press on a card while the presses can't be read keeps the earlier ones and reaches the next turn", async t => {
  const f = await assistant(t), press = (card: string): CardClick => ({ card, at: "2026-12-30T08:59:00.000Z", action: "merge", keys: ["acme/api#1"], results: [{ key: "acme/api#1", state: "done", result: "done" }] }) as CardClick;
  const cards = async () => (await json(f.overseer.digestPath) as { cards?: string[] }).cards?.length ?? 0;
  await f.overseer.recordCardClick(press("one"));
  const path = join(f.dir, "overseer-card-clicks.json"), back = await unreadable(path);
  await f.overseer.recordCardClick(press("two"));
  assert.deepEqual((await f.overseer.cardClicks()).map(c => c.card), ["two"], "known here, though not saved yet");
  await f.overseer.turnStarted("ov-1"); // nothing is used up by a turn that couldn't read them
  await back();
  assert.deepEqual((await f.overseer.cardClicks()).map(c => c.card), ["one", "two"]);
  await f.overseer.turnStarted("ov-1"); assert.equal(await cards(), 2);
  assert.deepEqual((await json(path)).clicks.map((c: CardClick) => c.card), ["one", "two"]);
  await f.overseer.turnStarted("ov-1"); assert.equal(await cards(), 0, "each once");
});

/** Gives whatever reads or saves meanwhile the time to get as far as it can. `done`: it can't get any further. */
async function asFarAsItGets(f: { path: string }, done: () => boolean) { for (let i = 0; i < 500 && !done(); i++) await lstat(f.path); }

test("a read of the Assistant from before it was replaced never makes the old one the last known", async t => {
  const f = await assistant(t); f.archived.add("ov-1"); let replaced = false, old: Promise<unknown> | null = null, letGo: Promise<void> | null = null;
  const create = f.paseo.workspaces.create.bind(f.paseo.workspaces);
  f.paseo.workspaces.create = (async (...args: Parameters<typeof create>) => {
    // A pipe in the file's place: this read holds until something is written into it.
    const text = await readFile(f.path, "utf8"), pipe = `${f.path}.pipe`; execFileSync("mkfifo", [pipe]); await link(pipe, `${pipe}.link`); await rename(`${pipe}.link`, f.path);
    old = f.overseer.state(); letGo = asFarAsItGets(f, () => replaced).then(() => writeFile(pipe, text));
    return create(...args);
  }) as typeof create;
  await f.overseer.ensure(f.paseo); replaced = true; await Promise.all([old, letGo]);
  assert.equal((await json(f.path)).agentId, "ov-2"); await unreadable(f.path);
  assert.equal((await f.overseer.state()).agentId, "ov-2");
});

test("an earlier try's message that goes while the Assistant is replaced doesn't bring the old one back", async t => {
  const f = await assistant(t); await writeFile(f.path, JSON.stringify({ ...f.saved, error: "An invented earlier failure" }));
  let replaced = false, restart: Promise<unknown> | null = null;
  const save = (f.overseer as unknown as { save(s: unknown): Promise<void> }).save.bind(f.overseer);
  (f.overseer as unknown as { save(s: { agentId: string }): Promise<void> }).save = async s => {
    // Between the read that cleared the message and its save, the developer replaces the Assistant.
    if (s.agentId === "ov-1" && !restart) { restart = f.overseer.restart(f.paseo).then(() => { replaced = true; }); await asFarAsItGets(f, () => replaced); }
    await save(s);
  };
  assert.equal(await f.overseer.ensure(f.paseo), "alive"); assert.ok(restart, "the message was cleared"); await restart;
  assert.deepEqual([(await json(f.path)).agentId, (await f.overseer.state()).agentId, f.made], ["ov-2", "ov-2", ["workspace", "agent"]]);
});

// ---------- which host the Assistant lives on (server/fleet.ts) ----------

const record = (assistantHost: string) => ({ assistantHost, assistantLabel: assistantHost === "srv-lap" ? "laptop" : "dev-box", here: "srv-dev", hosts: [{ id: "srv-dev", label: "dev-box" }, { id: "srv-lap", label: "laptop" }], at: NOW });
const waits = { id: "send-1", hostId: "srv-lap", hostLabel: "laptop", agentId: "agent-l1", text: "Use option B", at: NOW - 60_000 };
async function hosts(t: test.TestContext, assistantHost: string) {
  const dir = await tempDir(t, "read-fleet-"), path = join(dir, "fleet.json"), saved = { version: 1, record: record(assistantHost), retired: null, outbox: [waits], expired: [] };
  await writeFile(path, JSON.stringify(saved));
  return { dir, path, saved, fleet: trackPersistence(dir, new FleetStore({ directory: dir, now: () => NOW, retryMs: 20 })) };
}

test("while the Assistant's host can't be read, this one isn't it, nothing that waits is handed out or dropped, and it reads again by itself", async t => {
  for (const lives of ["srv-lap", "srv-dev"]) {
    const f = await hosts(t, lives), back = await unreadable(f.path), ended: string[] = [];
    f.fleet.onEnd = async i => { ended.push(i.id); };
    await f.fleet.load(); // the worker starts all the same
    assert.equal(f.fleet.runsHere(), false);
    const host = { hostId: "srv-lap", label: "laptop" };
    for (const [what, run] of Object.entries({ elsewhere: async () => f.fleet.elsewhere(), due: () => f.fleet.due(), ack: () => f.fleet.ack(["send-1"]), queue: () => f.fleet.queue(host, "agent-l1", "Rebase it"), dispatch: () => f.fleet.queueDispatch(host, {} as never, "Start it"), set: () => f.fleet.set(record("srv-dev")), retired: () => f.fleet.noteRetired(record("srv-lap")), rows: () => f.fleet.setRows([]), known: () => f.fleet.known() }))
      await assert.rejects(run(), /couldn't read fleet\.json \(EISDIR\)/, what);
    await f.fleet.flush(); await back();
    assert.deepEqual([await json(f.path), ended], [f.saved, []]);
    await until(() => f.fleet.record() !== null, "read again by itself");
    assert.equal(f.fleet.runsHere(), lives === "srv-dev"); assert.equal(f.fleet.elsewhere(), lives === "srv-dev" ? null : "laptop");
    assert.deepEqual((await f.fleet.due()).map(i => i.id), ["send-1"]);
  }
});

test("a host that doesn't know yet where the Assistant lives starts none and tells nobody that it is elsewhere", async t => {
  const h = await hosts(t, "srv-lap"), back = await unreadable(h.path); await h.fleet.load();
  const f = await assistant(t, { fleet: { elsewhere: () => h.fleet.elsewhere() } }); f.archived.add("ov-1");
  for (const run of [() => f.overseer.start(f.paseo), () => f.overseer.begin(f.paseo), () => f.overseer.away("slack"), () => f.overseer.ensure(f.paseo, { periodic: true })]) await assert.rejects(run(), /couldn't read fleet\.json/);
  await back(); await h.fleet.known();
  assert.match(await f.overseer.away() ?? "", /runs on laptop/); assert.equal(await f.overseer.ensure(f.paseo, { periodic: true }), "off", "looked at again on the next tick"); assert.deepEqual(f.made, []);
});

test("rows from the other hosts that can't be read are no reason to stop: the app hands them over again", async t => {
  const f = await hosts(t, "srv-dev"), path = join(f.dir, "fleet-rows.json"); await writeFile(path, JSON.stringify({ version: 1, hosts: [] })); await unreadable(path);
  await f.fleet.known(); assert.equal(f.fleet.runsHere(), true);
});

test("a start that names its host is refused while the hosts can't be read, and never runs here instead", async t => {
  const f = await hosts(t, "srv-dev"), back = await unreadable(f.path); await f.fleet.load();
  for (const host of ["laptop", "srv-lap", "dev-box", "nowhere"]) assert.throws(() => f.fleet.recordFor(host), /couldn't read fleet\.json/, host);
  for (const host of [undefined, "", " "]) assert.equal(f.fleet.recordFor(host), null, "no host named: here, as before");
  // The three tools that take a host, each with nothing it could start.
  const never = new Proxy({}, { get: (_t, name) => { throw new Error(`went on to ${String(name)}`); } }), fleet = { record: (host?: string) => f.fleet.recordFor(host), queueDispatch: () => { throw new Error("queued"); } };
  const agent = new AgentActions({ rpc: never, fleet } as never);
  await assert.rejects(agent.run("a1", "dispatch", { source: "Descale the kettle", host: "laptop" }), /couldn't read fleet\.json/);
  await back(); await f.fleet.known();
  assert.equal(f.fleet.recordFor("laptop")?.hosts.length, 2);
  const none = trackPersistence(f.dir, new FleetStore({ directory: join(f.dir, "none"), now: () => NOW })); await none.load();
  assert.equal(none.recordFor("laptop"), null, "no file is one host: here");
  assert.doesNotMatch(readFileSync(new URL("../index.server.ts", import.meta.url), "utf8"), /record: \(\) => fleet\.record\(\)/, "every tool that takes a host asks with it");
});
