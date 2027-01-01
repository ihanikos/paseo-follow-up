import { fileTempDir, testStore } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { PaseoGateway, type Agent, type Daemon, type withDaemon } from "../server/daemon";
import { DaemonDirectory } from "../server/directory";
import { Inbox, type GuardPause } from "../server/inbox";
import { daemonDirectory } from "../server/inbox-directory";
import { isRowless } from "../server/background-agents";
import { AgentCommands, CommandsStore } from "../server/agent-commands";
import { SETTLE_MS, WorkspaceStatePublisher } from "../server/workspace-state";
import { WORKSPACE_STATE_KEY, type WorkspaceState } from "../shared/workspace-state";
import { HistoryCache } from "../server/history-cache";
import { SessionGuard } from "../server/session-guard";
import type { State } from "../shared/model";
import { pickBrief } from "../shared/brief";
import { clock, workspace } from "./fixtures";

/**
 * Invariant 111, an-ask-from-a-live-agent-reaches-the-developer, for a workspace another plugin made with
 * `background: true`. Paseo leaves such a workspace, and the agents in it, out of its plain lists. An agent in it that
 * the developer talks to can still be followed. 2026-12-30: Follow-up took "not listed" for "archived", so each tick
 * archived the workspace and closed the agent's open questions, minutes after they were asked.
 */

const iso = (ms: number) => new Date(ms).toISOString();
const agent = (id: string, workspaceId: string, patch: Partial<Agent> = {}): Agent => ({ id, workspaceId, provider: "claude", cwd: "/fixture", createdAt: iso(clock - 60_000), status: "idle", activeTurn: null, labels: {}, lastUserMessageAt: iso(clock - 60_000), pendingPermissions: [], ...patch });
type Row = { id: string; name: string; projectId: string | null; background?: boolean; archivingAt?: string | null; metadata?: Record<string, unknown> };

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
  const live = (id: string) => directory.live(client, id);
  const confirm = async (id: string) => (await directory.confirmLoaded(client, directory.cached(id)!))?.id ?? null;
  /** A read of the agent "bot" that has its answer already and lands only when the returned function is called. */
  const held = () => {
    let land!: () => void;
    const wait = new Promise<void>(done => { land = done; });
    const late = directory.live({ ...client, fetchAgent: async (id: string) => { const answer = await client.fetchAgent(id); await wait; return answer; } } as Daemon, "bot");
    return async () => { land(); await late; };
  };
  return { calls, fail, time, directory, gateway, inbox, cost, live, confirm, held };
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

test("a plain list never says its agent is loaded: it is asked by itself before anything would wake it", async () => {
  const theirs = agent("bot", "w-bot"), f = fake([plain, bot], [agent("main", "w-plain"), theirs]);
  f.directory.follows = async () => [followed];
  await f.directory.read();
  // Paseo unloads it and sends no event; then this tick lists the plain agents.
  theirs.status = "closed";
  f.directory.tickStarted();
  await f.directory.read({ fresh: "agents" });
  assert.equal(f.directory.freshThisTick("bot"), undefined);
  assert.equal(f.directory.freshThisTick("main")?.id, "main");
  assert.deepEqual(await f.cost(async () => assert.equal(await f.confirm("bot"), null)), { workspaces: 0, agents: 0, agent: 1 });
  // The plain agent is answered by the list, and the background one by its own read, for the rest of the tick.
  assert.deepEqual(await f.cost(async () => { assert.equal(await f.confirm("main"), "main"); assert.equal(await f.confirm("bot"), null); }), { workspaces: 0, agents: 0, agent: 0 });
});

test("an older read of its agent never replaces a newer one, also with a plain list in between", async () => {
  const theirs = agent("bot", "w-bot", { title: "first" } as Partial<Agent>), f = fake([plain, bot], [agent("main", "w-plain"), theirs]);
  f.directory.follows = async () => [followed];
  await f.directory.read();
  f.directory.tickStarted();
  const older = f.held(); // asked now, answered last
  (theirs as { title?: string }).title = "second";
  await f.live("bot");
  await f.directory.read({ fresh: "agents" });
  await older();
  assert.equal((f.directory.cached("bot") as { title?: string }).title, "second");
});

test("a full read tells what each followed background workspace carries, and which it can't speak for", async () => {
  const f = fake([plain, bot], [agent("bot", "w-bot")]);
  let follows = [followed];
  f.directory.follows = async () => follows;
  const told: [string[], readonly string[]][] = [];
  f.directory.onWorkspacesRead = (rows, _at, unknown) => { told.push([rows.map(w => w.id), unknown]); };
  const read = () => f.directory.read({ fresh: true });
  await read();
  f.fail.workspaces = true; await read(); f.fail.workspaces = false;
  await read();
  follows = []; await read(); await read(); // unfollowed: one read's time to take its key off
  assert.deepEqual(told, [[["w-plain", "w-bot"], []], [["w-plain"], ["w-bot"]], [["w-plain", "w-bot"], []], [["w-plain"], ["w-bot"]], [["w-plain"], []]]);
  // Gone from Paseo: it carries nothing any more.
  const gone = fake([plain], []);
  gone.directory.follows = async () => [followed];
  gone.directory.onWorkspacesRead = (rows, _at, unknown) => { told.push([rows.map(w => w.id), unknown]); };
  await gone.directory.read(); await gone.directory.read({ fresh: true });
  assert.deepEqual(told.slice(5), [[["w-plain"], []], [["w-plain"], []]]);
});

test("the / list never starts its unloaded agent after a plain refresh", async () => {
  for (const background of [true, false]) {
    const theirs = agent("bot", "w-bot"), f = fake([plain, { ...bot, background }], [agent("main", "w-plain"), theirs]);
    f.directory.follows = async () => [followed];
    await f.directory.read();
    let asked = 0;
    const commands = new AgentCommands({
      store: testStore(CommandsStore, fileTempDir("follow-commands-")),
      loaded: async id => !!await f.directory.find(id) && !!await f.confirm(id), // as index.server.ts asks
      list: async () => { asked++; return { commands: [], error: null }; }, // Paseo loads the agent to answer this
    });
    theirs.status = "closed"; // unloaded, no event
    f.directory.tickStarted(); await f.directory.read({ fresh: "agents" });
    assert.equal((await commands.read("bot", { fresh: true })).source, "none", `background ${background}`);
    assert.equal(asked, 0, `background ${background}`);
  }
});

test("a Paseo without background workspaces: a plain list still answers for its agents, with no request more", async () => {
  const f = fake([plain], [agent("main", "w-plain")], true);
  f.directory.follows = async () => [followed];
  const told: unknown[] = [];
  f.directory.onWorkspacesRead = (rows, _at, unknown) => { told.push([rows.map(w => w.id), unknown]); };
  await f.directory.read();
  f.directory.tickStarted(); await f.directory.read({ fresh: "agents" });
  assert.deepEqual(await f.cost(async () => { assert.equal(await f.confirm("main"), "main"); assert.equal((await f.directory.agentNow("main"))?.id, "main"); }), { workspaces: 0, agents: 0, agent: 0 });
  await f.directory.read({ fresh: true });
  assert.deepEqual(told, [[["w-plain"], []], [["w-plain"], []]]);
  assert.equal(f.directory.unanswered(), false);
});

test("not answered is not \"gone\": it says so until Paseo answers", async () => {
  const f = fake([plain, bot], [agent("bot", "w-bot")]);
  f.directory.follows = async () => [followed];
  f.fail.agents = true; await f.directory.read();
  assert.equal(f.directory.unanswered(), true);
  f.fail.agents = false; await f.directory.withFollowed(followed);
  assert.equal(f.directory.unanswered(), false);
  f.fail.agents = true; await f.directory.read({ fresh: true }); // what was known stays, so nothing is missing
  assert.equal(f.directory.unanswered(), false);
  assert.ok(f.directory.cached("bot"));
});

test("its published word: written once, never again by an unchanged or a failed read, and taken off when it is unfollowed", async () => {
  const S = (label: string): WorkspaceState => ({ v: 1, label, tone: "attention" });
  const rows: Row[] = [plain, { ...bot, metadata: {} }], f = fake(rows, [agent("bot", "w-bot")]);
  let follows = [followed], wanted = new Map([["w-bot", S("Question")]]);
  f.directory.follows = async () => follows;
  const writes: [string, string | null][] = [];
  let timer: { fn: () => void; at: number } | null = null, landed = Promise.resolve();
  const states = new WorkspaceStatePublisher({
    enabled: async () => true, wanted: async () => wanted, now: () => f.time.now,
    write: async (id, value) => { writes.push([id, value?.label ?? null]); rows.find(w => w.id === id)!.metadata = value ? { [WORKSPACE_STATE_KEY]: value } : {}; },
    setTimer: (fn, ms) => timer = { fn, at: f.time.now + ms }, clearTimer: () => { timer = null; },
  });
  f.directory.onWorkspacesRead = (list, at, unknown) => { landed = states.reconcile(list, at, unknown); };
  const settled = async () => { for (let i = 0; i < 3; i++) { f.time.now += SETTLE_MS + 1; const due = timer; timer = null; due?.fn(); await states.settle(); } };
  const read = async () => { f.time.now += 60_000; await f.directory.read({ fresh: true }); await landed; };
  await read(); await settled();
  assert.deepEqual(writes, [["w-bot", "Question"]]);
  for (let i = 0; i < 3; i++) { await read(); await settled(); }
  assert.equal(writes.length, 1, "an unchanged full read writes nothing");
  // A new word is written; then a read of it fails, and the row kept from before still shows the old word.
  wanted = new Map([["w-bot", S("Permission")]]); states.changed(); await settled();
  f.fail.workspaces = true; await read(); await settled(); f.fail.workspaces = false;
  assert.deepEqual(writes.slice(1), [["w-bot", "Permission"]]);
  // Unfollowed: no read asks about it again, and its key still comes off, once.
  follows = []; wanted = new Map(); await read(); await read(); await settled(); await read(); await settled();
  assert.deepEqual(writes.slice(2), [["w-bot", null]]);
  assert.deepEqual(rows[1]!.metadata, {});
});

/** The inbox over that Paseo. `rows`: who has a row, and what flags it. */
async function inboxOf(agents: Agent[], workspaces: Row[] = [plain, bot], more: object = {}) {
  const f = fake(workspaces, agents), follows = { now: [followed] }, pauses: GuardPause[] = [];
  f.directory.follows = async () => follows.now;
  const inbox = testStore(Inbox, fileTempDir("followed-inbox-"), { enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), directory: { ...f.inbox, tail: async () => [], turnItems: async () => [], turnStart: async () => [] },
    sources: { ledger: () => [], guardHandoffs: () => [], paseo: async () => [] }, guard: async () => pauses, graceMs: 0, settleMs: 0, now: () => f.time.now, ...more } as unknown as ConstructorParameters<typeof Inbox>[1]);
  await inbox.store.mutate(s => { s.importedAt = s.lastSeen = s.primedAt = s.notifiedAt = iso(clock); });
  const rows = async () => {
    f.time.now += 1_000;
    await f.directory.read({ fresh: true }); await inbox.refreshDirectory();
    return (await inbox.list()).rows.filter(r => r.needs).map(r => [r.agentId, ...r.needs!.reasons.map(x => x.reason)]).sort();
  };
  await rows();
  return { ...f, inboxDirectory: f.inbox, inbox, rows, pauses, follow: (on: boolean) => { follows.now = on ? [followed] : []; } };
}
const child = { id: "child", workspaceId: "w-bot", parentAgentId: "bot" };
const childOf = (parent: string, patch: Partial<Agent> = {}) => agent("child", "w-bot", { labels: { "paseo.parent-agent-id": parent }, pendingPermissions: [], ...patch } as Partial<Agent>);
const failed = { kind: "failed", error: { message: "Compile failed" } } as const;

test("its main agent takes its child's alerts, also when it is a background agent itself, and the child's finish stays quiet", async t => {
  const alerts: Record<string, (i: Awaited<ReturnType<typeof inboxOf>>) => Promise<unknown>> = {
    error: i => i.inbox.turnEnded(child, failed, "t1"),
    crash: async i => { await i.inbox.turnStarted(child, "t1"); await i.inbox.closed(child); },
    paused: i => { i.pauses.push({ id: "p", agentId: "child", turnId: "t1", phase: "attention", dismissed: false } as unknown as GuardPause); return i.inbox.observeGuard(); },
    permission: i => i.inbox.permissionRequested(child, { id: "p", title: "Push?" }),
  };
  for (const background of [false, true]) for (const [name, raise] of Object.entries(alerts)) await t.test(`${name}, background ${background}`, async () => {
    const i = await inboxOf([agent("bot", "w-bot", background ? { background } as Partial<Agent> : {}), childOf("bot", name === "permission" ? { pendingPermissions: [{ id: "p" }] } as Partial<Agent> : {})]);
    await i.inbox.turnEnded(child, { kind: "completed" }, "t0");
    assert.deepEqual(await i.rows(), [], "a finish is its parent's to read");
    await raise(i);
    assert.deepEqual(await i.rows(), [["bot", name === "crash" ? "error" : name]]);
  });
});

test("a helper no list carries passes its child's alerts on to the main agent above it", async () => {
  const helper = agent("helper", "w-bot", { background: true, labels: { "paseo.parent-agent-id": "bot" } } as Partial<Agent>);
  for (const background of [false, true]) {
    const i = await inboxOf([agent("bot", "w-bot", background ? { background } as Partial<Agent> : {}), helper, childOf("helper")]);
    await i.inbox.turnEnded({ ...child, parentAgentId: "helper" }, failed, "t1");
    assert.deepEqual(await i.rows(), [["bot", "error"]], `background ${background}`);
  }
});

test("followed or not followed any more while its child's alert is open: the alert shows once, on the entry that holds it, and ends with its cause", async t => {
  const prompt = { pendingPermissions: [{ id: "p" }] } as Partial<Agent>;
  const start = async () => { const theirs = childOf("bot", prompt); return { theirs, i: await inboxOf([agent("bot", "w-bot", { background: true } as Partial<Agent>), theirs]) }; };
  const ask = (i: Awaited<ReturnType<typeof inboxOf>>) => i.inbox.permissionRequested(child, { id: "p", title: "Push?" });
  await t.test("followed after it was raised", async () => {
    const { i } = await start();
    i.follow(false); assert.deepEqual(await i.rows(), []);
    await i.inbox.refreshDirectory();
    await i.inbox.turnEnded(child, failed, "t1"); await ask(i);
    assert.deepEqual(await i.rows(), [], "nothing of a workspace nobody follows shows");
    i.follow(true);
    assert.deepEqual(await i.rows(), [["child", "error", "permission"]]);
    await i.inbox.permissionResolved(child, "p");
    assert.deepEqual(await i.rows(), [["child", "error"]]);
    await i.inbox.turnStarted(child, "t2");
    assert.deepEqual(await i.rows(), []);
    await i.inbox.turnEnded(child, failed, "t2");
    assert.deepEqual(await i.rows(), [["bot", "error"]], "handled: its parent reports for it from here on");
  });
  await t.test("not followed any more, then followed again", async () => {
    const { i } = await start();
    await ask(i);
    assert.deepEqual(await i.rows(), [["bot", "permission"]]);
    i.follow(false); assert.deepEqual(await i.rows(), []);
    i.follow(true); assert.deepEqual(await i.rows(), [["bot", "permission"]]);
  });
  await t.test("answered while it wasn't followed", async () => {
    const { i } = await start();
    await ask(i); i.follow(false); await i.rows();
    await i.inbox.permissionResolved(child, "p");
    i.follow(true); assert.deepEqual(await i.rows(), []);
  });
});

test("a background agent that just became its main agent takes its child's alert at the first look, and has no row once unfollowed", async () => {
  const agents = [agent("old", "w-bot"), agent("bot", "w-bot", { background: true } as Partial<Agent>)], i = await inboxOf(agents);
  i.directory.follows = async () => [{ ...followed, mainAgentId: "old" }]; await i.rows();
  agents.push(childOf("bot"));
  await i.directory.withFollowed(followed);
  assert.equal(i.directory.cached("bot"), undefined, "no list carries it yet");
  await i.inbox.turnEnded(child, failed, "t1");
  i.directory.follows = async () => [followed];
  assert.deepEqual(await i.rows(), [["bot", "error"]]);
  i.directory.follows = async () => []; await i.directory.read({ fresh: true });
  assert.equal((await i.inboxDirectory.agent("bot", "parent"))?.listed, undefined, "the answer from before isn't kept");
});

test("a followed main agent that is a helper elsewhere keeps its own turns, also when one ran before it was followed: its next turn clears what its child raised", async t => {
  const main = { id: "bot", workspaceId: "w-bot", parentAgentId: null } as unknown as Parameters<Inbox["turnEnded"]>[0];
  for (const [name, patch] of [["a background agent", { background: true }], ["a helper label", { labels: { "acme.helper": "1" } }]] as const) for (const before of [false, true]) await t.test(`${name}, ${before ? "a turn before it was followed" : "followed from the start"}`, async () => {
    const i = await inboxOf([agent("bot", "w-bot", patch as Partial<Agent>), childOf("bot")]);
    if (before) { i.follow(false); await i.rows(); await i.inbox.turnStarted(main, "t0"); await i.inbox.turnEnded(main, { kind: "completed" }, "t0"); i.follow(true); assert.deepEqual(await i.rows(), [], "a helper nobody follows finishes quietly"); }
    for (const raise of ["error", "crash", "paused"]) {
      if (raise === "error") await i.inbox.turnEnded(child, failed, "t1");
      if (raise === "crash") { await i.inbox.turnStarted(child, "t1"); await i.inbox.closed(child); }
      if (raise === "paused") { i.pauses.push({ id: "p", agentId: "child", turnId: "t1", phase: "attention", dismissed: false } as unknown as GuardPause); await i.inbox.observeGuard(); }
      assert.deepEqual(await i.rows(), [["bot", raise === "crash" ? "error" : raise]]);
      await i.inbox.turnStarted(main, "t2");
      assert.deepEqual(await i.rows(), [], raise);
    }
    await i.inbox.turnEnded(main, failed, "t2");
    assert.deepEqual(await i.rows(), [["bot", "error"]], "its own failure");
    await i.inbox.turnStarted(main, "t3"); i.follow(false); await i.rows();
    await i.inbox.turnEnded(main, { kind: "completed" }, "t3"); i.follow(true);
    assert.deepEqual(await i.rows(), [], "not followed any more: quiet again");
  });
});

test("a helper that becomes a followed main agent counts from its next turn, before any read lists it: its own failure and its child's are on its row", async t => {
  const main = { id: "bot", workspaceId: "w-bot", parentAgentId: null, provider: "claude", cwd: "/fixture", title: null };
  for (const [name, patch] of [["a background agent", { background: true }], ["a helper label", { labels: { "acme.helper": "1" } }]] as const) for (const how of ["followed while it was archived", "made the main agent"]) for (const whose of ["its own", "its child's"]) await t.test(`${name}, ${how}, ${whose}`, async () => {
    const archived = how !== "made the main agent", bot = agent("bot", "w-bot", { ...patch, ...(archived ? { archivedAt: iso(clock) } : {}) } as Partial<Agent>), agents = [agent("old", "w-bot"), bot], i = await inboxOf(agents);
    i.directory.follows = async () => archived ? [] : [{ ...followed, mainAgentId: "old" }]; await i.rows();
    agents.push(childOf("bot"));
    await i.inbox.turnStarted(main, "t0"); // a helper so far
    assert.equal(isRowless((await i.inboxDirectory.agent("bot", "parent"))!), true);
    await i.directory.withFollowed(followed);
    assert.equal(i.directory.cached("bot"), undefined, "no read lists it yet");
    bot.archivedAt = null; Object.assign(bot, running); i.directory.turnStarted(main, "t1");
    if (whose === "its own") { await i.inbox.turnStarted(main, "t1"); await i.inbox.turnEnded(main, failed, "t1"); } else await i.inbox.turnEnded(child, failed, "c1");
    i.directory.follows = async () => [followed];
    assert.deepEqual(await i.rows(), [["bot", "error"]]);
  });
});

test("a main agent counts as a followed background workspace's only once Paseo showed that workspace", async () => {
  const f = fake([plain, bot], [agent("bot", "w-bot", { background: true } as Partial<Agent>)]);
  await f.directory.read(); f.fail.workspaces = true;
  await assert.rejects(f.directory.withFollowed(followed), /didn't answer/);
  assert.equal(f.directory.followsMain("bot"), false);
  f.fail.workspaces = false; await f.directory.withFollowed(followed);
  assert.equal(f.directory.followsMain("bot"), true);
});

test("a followed main agent's old failure, its card or a quota stop ends with its next turn, also one that ran while nobody followed it", async t => {
  const main = { id: "bot", workspaceId: "w-bot", parentAgentId: null } as unknown as Parameters<Inbox["turnEnded"]>[0];
  for (const [name, patch] of [["a plain agent", {}], ["a background agent", { background: true }], ["a helper label", { labels: { "acme.helper": "1" } }]] as const) await t.test(name, async () => {
    const i = await inboxOf([agent("bot", "w-bot", patch as Partial<Agent>), childOf("bot")], undefined, { briefs: { sink: async () => {}, pr: async () => null, call: async () => null } });
    await i.inbox.turnEnded(main, failed, "t1"); assert.deepEqual(await i.rows(), [["bot", "error"]]);
    i.follow(false); await i.rows(); i.follow(true); assert.deepEqual(await i.rows(), [["bot", "error"]], "no turn since");
    i.follow(false); await i.rows();
    await i.inbox.turnStarted(main, "t2"); i.follow(true);
    assert.deepEqual(await i.rows(), []);
    const quota = async () => !!(await i.inbox.store.snapshot()).entries.bot?.quota;
    await i.inbox.turnEnded(main, { kind: "failed", error: { message: "You've hit your usage limit" } }, "t2"); assert.equal(await quota(), true, "a quota stop");
    i.follow(false); await i.rows();
    await i.inbox.turnStarted(main, "t3"); assert.equal(await quota(), false);
    // A card whose flag went before it: an archive kept past its time drops the flag alone.
    await i.inbox.apply([{ agentId: "bot", event: { type: "crash", detail: "Failed" }, brief: (_prev, next) => ({ type: "create", id: "b", turnId: "t3", content: pickBrief({ error: { message: "Failed" } }), flagged: true, seq: next.seq, questionIds: [], workspaceId: "w-bot" }) }]);
    await i.inbox.store.mutate(s => { s.entries.bot!.needs = null; });
    await i.inbox.turnStarted(main, "t4");
    assert.equal((await i.inbox.store.snapshot()).entries.bot?.brief?.state, "superseded");
  });
});

test("a followed main agent's turn is over once it ends, also when nobody follows it by then", async () => {
  const main = { id: "bot", workspaceId: "w-bot", parentAgentId: null } as unknown as Parameters<Inbox["turnEnded"]>[0];
  const i = await inboxOf([agent("bot", "w-bot", { background: true } as Partial<Agent>)]);
  await i.inbox.turnStarted(main, "t1"); assert.equal(i.inbox.currentTurn("bot")?.turnId, "t1");
  i.follow(false); await i.rows();
  await i.inbox.turnEnded(main, { kind: "completed" }, "t1");
  assert.equal(i.inbox.currentTurn("bot"), null);
});

test("a full conversation's card shows in a followed main agent's chat, also when it is a helper elsewhere, and in no helper's nobody follows", async () => {
  for (const patch of [{}, { background: true }, { labels: { "acme.helper": "1" } }]) {
    const helper = "background" in patch || "labels" in patch, i = await inboxOf([agent("bot", "w-bot", patch as Partial<Agent>)], undefined, { full: {} });
    assert.equal(await i.inbox.showsCard("bot"), true, JSON.stringify(patch));
    i.follow(false); await i.rows();
    assert.equal(await i.inbox.showsCard("bot"), !helper, `${JSON.stringify(patch)}, not followed any more`);
  }
});

test("a followed main agent looked up while archived is read again once it runs", async t => {
  for (const [name, patch] of [["a background agent", { background: true }], ["a helper label", { labels: { "acme.helper": "1" } }]] as const) for (const still of [true, false]) await t.test(`${name}, ${still ? "still followed" : "not followed any more"}`, async () => {
    const bot = agent("bot", "w-bot", { ...patch, archivedAt: iso(clock) } as Partial<Agent>), i = await inboxOf([agent("other", "w-bot"), bot, childOf("bot")]);
    const looked = () => i.inboxDirectory.agent("bot", "parent");
    assert.equal((await looked())?.archivedAt, iso(clock));
    i.follow(still); await i.directory.read({ fresh: true });
    assert.equal(i.directory.cached("bot"), undefined, "the list leaves an archived agent out");
    assert.equal((await i.cost(async () => { for (let n = 0; n < 3; n++) assert.equal((await looked())?.archivedAt, iso(clock)); })).agent, 0, "asked once while it stays archived");
    const failedOn = async () => { await i.inbox.turnEnded(child, failed, "c"); const { entries } = await i.inbox.store.snapshot(); return ["bot", "child"].filter(id => entries[id]?.needs); };
    assert.deepEqual(await failedOn(), ["child"], "an archived parent takes no alert");
    i.time.now += 1_000; await i.inbox.turnStarted(child, "c2");
    bot.archivedAt = null; i.directory.turnStarted({ id: "bot", workspaceId: "w-bot" } as never, "t1");
    const now = (await looked())!;
    assert.deepEqual([now.archivedAt, isRowless(now), !!i.directory.cached("bot")], [null, !still, still]);
    assert.deepEqual(await failedOn(), [still ? "bot" : "child"]);
  });
});
