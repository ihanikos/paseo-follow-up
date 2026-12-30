import { fileTempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { PaseoGateway, type Agent, type Daemon, type withDaemon } from "../server/daemon";
import { DaemonDirectory } from "../server/directory";
import { daemonDirectory } from "../server/inbox-directory";
import { HistoryCache } from "../server/history-cache";
import { SessionGuard } from "../server/session-guard";
import type { State } from "../shared/model";
import { clock, workspace } from "./fixtures";

/**
 * Invariant 111, an-ask-from-a-live-agent-reaches-the-developer, for a workspace another plugin made with
 * `background: true`. Paseo leaves such a workspace, and the agents in it, out of its plain lists. An agent in it that
 * the developer talks to can still be followed. 2026-12-30: Follow-up took "not listed" for "archived", so each tick
 * archived the workspace and closed the agent's open questions, minutes after they were asked.
 */

const iso = (ms: number) => new Date(ms).toISOString();
const agent = (id: string, workspaceId: string, patch: Partial<Agent> = {}): Agent => ({ id, workspaceId, provider: "claude", cwd: "/fixture", createdAt: iso(clock - 60_000), status: "idle", activeTurn: null, labels: {}, lastUserMessageAt: iso(clock - 60_000), pendingPermissions: [], ...patch });
type Row = { id: string; name: string; projectId: string | null; background?: boolean; archivingAt?: string | null };

type Ask = { includeBackground?: boolean; filter?: { includeBackground?: boolean; query?: string; workspaceId?: string }; page?: { limit: number; cursor?: string } };

/**
 * A Paseo that leaves background workspaces, the agents in them and background agents out of its plain lists, and shows
 * a background workspace to a query of its exact id. `old`: one that refuses `includeBackground`.
 */
function fake(workspaces: Row[], agents: Agent[], old = false) {
  const calls = { workspaces: [] as unknown[], agents: [] as unknown[], agent: 0 };
  const time = { now: clock };
  const fail = { workspaces: false, agents: false };
  const hidden = (id: string | null | undefined) => workspaces.some(w => w.id === id && w.background);
  const page = <T>(entries: T[], o: Ask) => {
    const from = Number(o.page?.cursor ?? 0), to = from + (o.page?.limit ?? 200);
    return { entries: structuredClone(entries.slice(from, to)), pageInfo: { hasMore: to < entries.length, nextCursor: to < entries.length ? String(to) : null } };
  };
  const client = {
    getLastServerInfoMessage: () => ({ features: old ? {} : { backgroundWorkspaces: true } }),
    fetchWorkspaces: async (o: Ask) => {
      calls.workspaces.push(o.filter ?? null);
      if (old && o.filter) throw new Error("Unrecognized key: includeBackground");
      if (fail.workspaces && o.filter) throw new Error("Paseo didn't answer");
      return page(workspaces.filter(w => (o.filter?.includeBackground || !w.background) && (!o.filter?.query || w.id === o.filter.query)), o);
    },
    fetchAgents: async (o: Ask) => {
      const all = !!(o.includeBackground || o.filter?.includeBackground);
      calls.agents.push(o.filter ?? (all ? "background" : null));
      if (old && all) throw new Error("Unrecognized key: includeBackground");
      if (fail.agents && all) throw new Error("Paseo didn't answer");
      return page(agents.filter(a => !a.archivedAt && (all || !hidden(a.workspaceId) && !a.background) && (!o.filter?.workspaceId || a.workspaceId === o.filter.workspaceId)).map(agent => ({ agent })), o);
    },
    fetchAgent: async (id: string) => { calls.agent++; const found = agents.find(a => a.id === id); return found ? { agent: structuredClone(found) } : null; },
    listProjects: async () => ({ projects: [] }),
    fetchAgentTimeline: async () => ({ entries: [], startCursor: null, endCursor: null, hasOlder: false, hasNewer: false }),
    listProviderSubagents: async () => ({ subagents: [] }),
  } as unknown as Daemon;
  const connect = (async work => work(client)) as typeof withDaemon;
  const directory = new DaemonDirectory(connect, () => time.now);
  const gateway = new PaseoGateway(connect, new SessionGuard(fileTempDir("follow-background-")), async () => false, new HistoryCache(null), () => clock, directory);
  const inbox = daemonDirectory(directory, connect);
  /** The requests `work` makes. */
  const cost = async (work: () => Promise<unknown>) => {
    const before = { w: calls.workspaces.length, a: calls.agents.length, one: calls.agent };
    await work();
    return { workspaces: calls.workspaces.length - before.w, agents: calls.agents.length - before.a, agent: calls.agent - before.one };
  };
  return { calls, fail, time, directory, gateway, inbox, cost };
}
const bot = { id: "w-bot", name: "Acme helper", projectId: null, background: true };
const plain = { id: "w-plain", name: "Billing retries", projectId: null };
const followed = workspace({ id: "w-bot", mainAgentId: "bot", enable_tracking: true });

test("a followed background workspace is live, on a plain read and on the fresh read a send waits for", async () => {
  const f = fake([plain, bot], [agent("main", "w-plain"), agent("bot", "w-bot")]);
  for (const fresh of [false, true]) {
    const runtime = await f.gateway.observe(followed, fresh);
    assert.equal(runtime.archived, false, `fresh ${fresh}: ${runtime.reason}`);
    assert.notEqual(runtime.reason, "Workspace is archived");
  }
});

test("archived in Paseo is still archived: gone from every list, or on its way out", async () => {
  const gone = fake([plain], [agent("bot", "w-bot", { archivedAt: iso(clock) })]);
  assert.equal((await gone.gateway.observe(followed)).archived, true);
  assert.deepEqual(await gone.gateway.reopenable([{ ...followed, archived: true }]), []);
  const leaving = fake([plain, { ...bot, archivingAt: iso(clock) }], [agent("bot", "w-bot")]);
  assert.equal((await leaving.gateway.observe(followed)).archived, true);
  assert.deepEqual(await leaving.gateway.reopenable([{ ...followed, archived: true }]), []);
  // workspace.archived arrives before the next list.
  const event = fake([plain, bot], [agent("bot", "w-bot")]);
  event.directory.follows = async () => [followed];
  await event.directory.read(); event.directory.workspaceArchived("w-bot");
  assert.equal((await event.gateway.observe(followed)).archived, true);
});

test("background-only-workspaces-never-list: it stays out of the list everybody reads, and nothing new is followed", async () => {
  const f = fake([plain, bot, { ...bot, id: "w-other" }], [agent("main", "w-plain"), agent("bot", "w-bot"), agent("other", "w-other")]);
  assert.deepEqual((await f.directory.read()).workspaces.map(w => w.id), ["w-plain"]);
  let told: string[] = [];
  f.directory.onWorkspacesRead = rows => { told = rows.map(w => w.id); };
  await f.directory.read({ fresh: true });
  assert.deepEqual(told, ["w-plain"]);
  const state: State = { version: 1, workspaces: [followed] };
  assert.ok(!(await f.gateway.discover(state)).some(w => w.id !== "w-plain"), "discovery places no background workspace");
});

test("it is asked by its id once per full read, and its agents with it", async () => {
  const f = fake([plain, bot], [agent("bot", "w-bot")]);
  for (let tick = 0; tick < 5; tick++) { f.directory.tickStarted(); await f.gateway.observe(followed); }
  assert.deepEqual(f.calls.workspaces, [null, { query: "w-bot", includeBackground: true }]);
  assert.deepEqual(f.calls.agents, [null, { workspaceId: "w-bot" }]);
  assert.equal(f.calls.agent, 0);
});

test("a Paseo without background workspaces is asked as before", async () => {
  const f = fake([plain], [agent("main", "w-plain")], true);
  assert.equal((await f.gateway.observe(workspace({ id: "w-plain", mainAgentId: "main" }))).archived, false);
  // One it doesn't list is archived, as before, and nothing more is asked about it.
  f.directory.follows = async () => [followed];
  assert.equal((await f.gateway.observe(followed)).archived, true);
  await f.directory.read({ fresh: true });
  assert.deepEqual(f.calls.workspaces, [null, null]);
  assert.deepEqual(f.calls.agents, [null, null]);
});

const running: Partial<Agent> = { status: "running", activeTurn: { id: "t1" } as Agent["activeTurn"] };
const ids = (rows: { agent: Agent }[]) => rows.map(r => r.agent.id).sort();

test("the first look says what its main agent does: a turn, a job, a question", async () => {
  for (const [name, patch, mainBusy] of [
    ["a turn", running, "turn"],
    ["a background job", { backgroundWork: { count: 1 } } as Partial<Agent>, "jobs"],
    ["a permission prompt", { pendingPermissions: [{ id: "p1" }] } as Partial<Agent>, "permission"],
  ] as const) for (const fresh of [false, true]) for (const background of [false, true]) {
    const f = fake([plain, bot], [agent("main", "w-plain"), agent("bot", "w-bot", { ...patch, ...(background ? { background: true } : {}) })]);
    f.directory.tickStarted();
    const runtime = await f.gateway.observe(followed, fresh);
    assert.equal(runtime.mainBusy, mainBusy, `${name}, fresh ${fresh}, the agent itself in the background ${background}: ${JSON.stringify(runtime)}`);
  }
});

test("another agent at work there keeps the workspace at work; another plugin's helper doesn't", async () => {
  for (const fresh of [false, true]) {
    const busy = fake([plain, bot], [agent("bot", "w-bot"), agent("mate", "w-bot", running)]);
    busy.directory.tickStarted();
    const runtime = await busy.gateway.observe(followed, fresh);
    assert.equal(runtime.busy, true, `fresh ${fresh}`);
    assert.equal(runtime.backgroundBusy, true);
    assert.equal(runtime.mainBusy, null, "its main agent is free");
    const helped = fake([plain, bot], [agent("bot", "w-bot"), agent("h1", "w-bot", { ...running, background: true }), agent("h2", "w-bot", { ...running, labels: { "acme.helper": "1" } })]);
    helped.directory.tickStarted();
    const quiet = await helped.gateway.observe(followed, fresh);
    assert.deepEqual([quiet.busy, quiet.backgroundBusy], [false, false], `fresh ${fresh}`);
  }
});

test("a fresh read asks about its agents again, also in a tick that listed every agent", async () => {
  const agents = [agent("bot", "w-bot"), agent("mate", "w-bot")];
  const f = fake([plain, bot], agents);
  f.directory.tickStarted();
  assert.equal((await f.gateway.observe(followed)).busy, false);
  Object.assign(agents[1]!, running);
  assert.equal((await f.gateway.observe(followed, true)).busy, true);
});

test("what an event says about its agent shows at once", async () => {
  const f = fake([plain, bot], [agent("bot", "w-bot")]);
  await f.gateway.observe(followed);
  f.directory.turnStarted({ id: "bot", workspaceId: "w-bot", provider: "claude", cwd: "/fixture", title: null }, "t1");
  assert.equal((await f.gateway.observe(followed)).mainBusy, "turn");
});

test("its Needs you row stays over full reads, from the first one", async () => {
  const f = fake([plain, bot], [agent("main", "w-plain"), agent("bot", "w-bot")]);
  f.directory.follows = async () => [followed];
  for (let read = 0; read < 4; read++) {
    await f.directory.read({ fresh: true });
    assert.deepEqual((await f.inbox.agents()).map(a => a.id).sort(), ["bot", "main"], `read ${read}`);
    assert.ok((await f.inbox.workspaces()).some(w => w.id === "w-bot" && w.name === "Acme helper"));
  }
  f.directory.tickStarted();
  await f.directory.read({ fresh: "agents" });
  assert.deepEqual((await f.inbox.agents()).map(a => a.id).sort(), ["bot", "main"], "after a list of the agents alone");
});

test("background-only-workspaces-never-list: no list holds its agents, whatever read them", async () => {
  const f = fake([plain, bot], [agent("main", "w-plain"), agent("bot", "w-bot"), agent("mate", "w-bot")]);
  f.directory.follows = async () => [followed];
  const check = async (after: string) => assert.deepEqual(ids((await f.directory.read()).agents), ["main"], after);
  await check("the full read");
  await f.gateway.observe(followed, true); await check("a fresh look");
  await f.directory.agentNow("bot"); await check("a look at one agent");
  f.directory.turnStarted({ id: "mate", workspaceId: "w-bot", provider: "claude", cwd: "/fixture", title: null }, "t1"); await check("a turn");
  await f.directory.agentCreated({ id: "mate", workspaceId: "w-bot", provider: "claude", cwd: "/fixture", title: null }); await check("a new agent");
  await f.directory.read({ fresh: "agents", force: true }); await check("a list of the agents");
  assert.ok(!(await f.gateway.discover({ version: 1, workspaces: [followed] })).some(w => w.id === "w-bot"));
  assert.equal((await f.gateway.observe(followed)).backgroundBusy, false);
});

test("a read that fails is not \"archived\": what is known stays, and an unknown one is asked again", async () => {
  for (const part of ["workspaces", "agents"] as const) {
    const first = fake([plain, bot], [agent("bot", "w-bot")]);
    first.directory.follows = async () => [followed];
    first.fail[part] = true;
    await first.directory.read();
    await assert.rejects(first.gateway.observe(followed), /didn't answer/, part);
    first.fail[part] = false;
    assert.equal((await first.gateway.observe(followed)).archived, false, part);
    first.fail[part] = true;
    await first.directory.read({ fresh: true });
    assert.deepEqual((await first.inbox.agents()).map(a => a.id), ["bot"], part);
  }
});

test("one that is archived or listed again leaves the followed background ones", async () => {
  const rows: Row[] = [plain, { ...bot }], f = fake(rows, [agent("main", "w-plain"), agent("bot", "w-bot")]);
  f.directory.follows = async () => [followed];
  await f.directory.read();
  rows[1]!.background = false;
  const listed = await f.directory.read({ fresh: true });
  assert.deepEqual(ids(listed.agents), ["bot", "main"]);
  assert.deepEqual((await f.inbox.agents()).map(a => a.id).sort(), ["bot", "main"], "once each");
  rows.splice(1, 1);
  const gone = await f.directory.read({ fresh: true });
  assert.equal(gone.background?.length ?? 0, 0);
});

test("what a full read costs: nothing more with no followed one, two requests for each of a few, whole lists past that", async () => {
  const many = Array.from({ length: 300 }, (_, i) => ({ ...bot, id: `w-${i}`, name: `Helper ${i}` }));
  const f = fake([plain, ...many], [agent("main", "w-plain"), ...many.map((w, i) => agent(`a-${i}`, w.id))]);
  const follow = (n: number) => { f.directory.follows = async () => many.slice(0, n).map((w, i) => ({ id: w.id, mainAgentId: `a-${i}` })); };
  const read = () => f.cost(() => f.directory.read({ fresh: true }));
  assert.deepEqual(await read(), { workspaces: 1, agents: 1, agent: 0 });
  follow(1); assert.deepEqual(await read(), { workspaces: 2, agents: 2, agent: 0 });
  follow(3); assert.deepEqual(await read(), { workspaces: 4, agents: 4, agent: 0 });
  follow(4); assert.deepEqual(await read(), { workspaces: 1 + 4, agents: 1 + 2, agent: 0 });
  follow(300); assert.deepEqual(await read(), { workspaces: 1 + 4, agents: 1 + 2, agent: 0 });
  assert.equal((await f.inbox.agents()).length, 301);
  assert.deepEqual(f.calls.agents.filter(a => a === null).length, 5, "the plain list keeps no filter");
});

/** Followed records whose workspace Paseo no longer has, their main agents not archived. */
const gone = (n: number) => Array.from({ length: n }, (_, i) => workspace({ id: `w-gone-${i}`, mainAgentId: `g-${i}`, enable_tracking: true }));
const goneAgents = (n: number) => gone(n).map(w => agent(w.mainAgentId, w.id));

test("followed ones that are gone from Paseo cost nothing from the second full read on, ticks included", async () => {
  const f = fake([plain], [agent("main", "w-plain"), ...goneAgents(10)]);
  f.directory.follows = async () => gone(10);
  const first = await f.cost(() => f.directory.read({ fresh: true }));
  assert.deepEqual(first, { workspaces: 2, agents: 1, agent: 0 }, "one list says of all ten that they are gone");
  for (let read = 0; read < 3; read++) {
    f.time.now += 60_000; f.directory.tickStarted();
    assert.deepEqual(await f.cost(async () => { await f.directory.read({ fresh: true }); for (const w of gone(10)) await f.gateway.observe(w); }), { workspaces: 1, agents: 1, agent: 0 }, `read ${read}`);
  }
});

test("gone ones don't tip a real one into the whole lists", async () => {
  const f = fake([plain, bot], [agent("bot", "w-bot"), ...goneAgents(4)]);
  f.directory.follows = async () => [...gone(4), followed];
  assert.deepEqual(await f.cost(() => f.directory.read({ fresh: true })), { workspaces: 2, agents: 2, agent: 0 });
  assert.ok(!f.calls.agents.includes("background"), "every background agent was never listed");
  for (let read = 0; read < 3; read++) {
    f.time.now += 60_000; f.calls.workspaces.length = 0;
    assert.deepEqual(await f.cost(() => f.directory.read({ fresh: true })).then(c => c.agents), 2);
    assert.deepEqual(f.calls.workspaces, [null, { query: "w-bot", includeBackground: true }], `read ${read}`);
    assert.deepEqual((await f.inbox.agents()).map(a => a.id).filter(id => id === "bot"), ["bot"]);
  }
});

test("one that comes back is seen: at once when it is heard of, else within ten minutes", async () => {
  const hook = { id: "bot", workspaceId: "w-bot", provider: "claude", cwd: "/fixture", title: null };
  for (const [how, tell] of [
    ["a turn", d => d.turnStarted(hook, "t1")],
    ["a new agent", d => d.agentCreated(hook)],
    ["its event", d => d.workspaceCreated({ id: "w-bot", projectId: null, name: "Acme helper" })],
    ["a tool call", d => d.heardOf("w-bot")],
    ["ten minutes", (_d, time) => { time.now += 10 * 60_000; }],
  ] as [string, (d: DaemonDirectory, time: { now: number }) => unknown][]) {
    const rows: Row[] = [plain], f = fake(rows, [agent("bot", "w-bot", { archivedAt: iso(clock) })]);
    f.directory.follows = async () => [followed];
    await f.directory.read();
    assert.equal((await f.gateway.observe(followed)).archived, true, how);
    rows.push(bot);
    await tell(f.directory, f.time);
    if (how === "its event") await f.directory.read({ fresh: true }); // its event lists it until Paseo's own list does
    const back = await f.directory.withFollowed(followed);
    assert.ok(back.background?.some(w => w.id === "w-bot"), how);
    await f.directory.read({ fresh: true });
    assert.ok(f.directory.snapshot()!.background?.some(w => w.id === "w-bot"), `${how}: and full reads ask about it again`);
  }
});
