import test from "node:test";
import assert from "node:assert/strict";
import { PaseoGateway, type Agent, type Daemon, type withDaemon } from "../server/daemon";
import { HistoryCache } from "../server/history-cache";
import { SessionGuard } from "../server/session-guard";
import { clock, workspace } from "./fixtures";
import { tempDir } from "./support/store-temp-dir";

/**
 * a-send-lists-agents-at-most-once-per-tick, a-part-read-never-replaces-the-whole-list, an-archive-outlives-a-read. A send is decided on its own
 * workspace's agents, asked with Paseo's workspace filter, and on its main agent; the rest of the rows stay as they were.
 */
const HELPER = { "synthetic.helper": "1" };
const iso = (ms: number) => new Date(ms).toISOString();
const agent = (id: string, workspaceId: string, patch: Partial<Agent> = {}): Agent => ({ id, workspaceId, provider: "claude", cwd: "/fixture", createdAt: iso(clock - 1e3), status: "idle", activeTurn: null, labels: {}, lastUserMessageAt: iso(clock - 1e3), pendingPermissions: [], ...patch } as Agent);

/** A daemon whose lists leave archived and `unlisted` agents out; `hold` stops the next answer of a kind after it was made. */
async function fixture(t: any, agents: Agent[], ids = ["w1", "w2"]) {
  const asked: string[] = [], holds = new Map<string, { made: Promise<void>; open: () => void; wait: () => Promise<void> }>();
  const unlisted = new Set<string>(), fails = new Set<string>();
  const answer = async <T>(kind: string, value: T): Promise<T> => {
    asked.push(kind);
    const copy = structuredClone(value), hold = holds.get(kind);
    if (hold) { holds.delete(kind); await hold.wait(); }
    if (fails.has(kind)) throw new Error("no answer");
    return copy;
  };
  const end = { hasMore: false, nextCursor: null };
  const client = {
    fetchAgents: async (o: { filter?: { workspaceId?: string } }) => {
      const only = o.filter?.workspaceId, listed = agents.filter(a => !a.archivedAt && !unlisted.has(a.id) && (!only || a.workspaceId === only));
      return answer(only ? `agents of ${only}` : "all agents", { entries: listed.map(agent => ({ agent })), pageInfo: only && fails.has("half") ? { hasMore: true, nextCursor: null } : end });
    },
    fetchWorkspaces: async () => ({ entries: ids.map(id => ({ id, name: id, projectId: "project" })), pageInfo: end }),
    listProjects: async () => answer("projects", { projects: [] }),
    fetchAgent: async (id: string) => { const a = agents.find(a => a.id === id); return answer(id, a ? { agent: a } : null); },
    listProviderSubagents: async () => ({ subagents: [] }),
    sendMessage: async () => { asked.push("sent"); },
  } as unknown as Daemon;
  const connect = (async work => work(client)) as typeof withDaemon;
  const dir = await tempDir(t, "follow-send-reads-");
  const gateway = new PaseoGateway(connect, new SessionGuard(dir), async () => false, HistoryCache.at(dir), () => clock);
  await gateway.directory.read(); gateway.tickStarted(); asked.length = 0;
  const hold = (kind: string) => {
    let made!: () => void, open!: () => void; const isMade = new Promise<void>(r => { made = r; }), opened = new Promise<void>(r => { open = r; });
    holds.set(kind, { made: isMade, open, wait: async () => { made(); await opened; } });
    return { made: isMade, open };
  };
  const row = (id: string) => gateway.directory.cached(id);
  const change = (id: string, patch: Partial<Agent>) => { Object.assign(agents.find(a => a.id === id)!, patch); };
  const w = workspace({ id: "w1", mainAgentId: "main", enable_tracking: true });
  const batch = { id: "b1", messageId: "m1", tasks: [{ key: "review:example/app#1", kind: "review", target: "example/app#1", title: "Address review comments", fingerprint: "f" }], recipientAgentId: null } as never;
  return { gateway, directory: gateway.directory, asked, hold, row, change, unlisted, fails, w, batch, agents };
}
const three = () => [agent("main", "w1"), agent("side", "w1"), agent("other", "w2")];

test("a-send-lists-agents-at-most-once-per-tick: one request for the workspace, the other rows stay as they were", async t => {
  const f = await fixture(t, three());
  f.change("side", { status: "running" }); f.change("other", { status: "running" });
  assert.equal((await f.gateway.observe(f.w, true)).backgroundBusy, true);
  await f.gateway.send(f.w, f.batch, "words");
  assert.deepEqual(f.asked, ["agents of w1", "sent"]);
  assert.equal(f.row("other")!.status, "idle", "an agent nobody asked about keeps its row");
  assert.equal((await f.directory.read()).agents.length, 3);
  // A list of this very tick answers instead; the next tick asks again.
  f.gateway.tickStarted(); await f.directory.read({ fresh: "agents" }); f.asked.length = 0;
  await f.gateway.observe(f.w, true); assert.deepEqual(f.asked, []);
  f.gateway.tickStarted(); await Promise.all([f.gateway.observe(f.w, true), f.gateway.observe(f.w, true)]);
  assert.deepEqual(f.asked, ["agents of w1"], "two at once share it");
  // A project list that is stale, or can't be read, holds no send.
  f.directory.workspaceCreated({ id: "w3", projectId: "new-project", name: "New" }); f.fails.add("projects"); f.gateway.tickStarted(); f.asked.length = 0;
  await f.gateway.send(f.w, f.batch, "words"); assert.deepEqual(f.asked, ["agents of w1", "sent"]);
});

test("a-part-read-never-replaces-the-whole-list: an older whole list that lands last keeps the newer rows, for the send too", async t => {
  const f = await fixture(t, [...three(), agent("moved", "w2")]);
  const list = f.hold("all agents"), whole = f.directory.read({ fresh: "agents", force: true }); await list.made;
  f.gateway.tickStarted(); // that list belongs to the tick before
  f.change("main", { status: "running", activeTurn: { id: "t2" } } as never); f.change("moved", { workspaceId: "w1", status: "running" }); f.agents.push(agent("late", "w1", { status: "running" }));
  assert.equal((await f.gateway.observe(f.w, true)).mainBusy, "turn");
  await f.directory.live({ fetchAgent: async () => ({ agent: agent("other", "w2", { status: "running" }) }) } as never, "other");
  list.open(); await whole;
  for (const id of ["main", "moved", "late", "other"]) assert.equal(f.row(id)?.status, "running", id);
  assert.equal(f.row("moved")!.workspaceId, "w1"); assert.equal((await f.directory.read()).agents.length, 5);
  f.asked.length = 0;
  await assert.rejects(f.gateway.send(f.w, f.batch, "words"), /./);
  assert.deepEqual(f.asked, [], "nothing asked again in this tick, and nothing sent");
  // A list asked for after them decides as ever.
  f.change("main", { status: "idle", activeTurn: null }); await f.directory.read({ fresh: "agents", force: true });
  assert.equal(f.row("main")!.status, "idle");
});

test("a-part-read-never-replaces-the-whole-list: a part read that lands after a newer whole list changes nothing", async t => {
  const f = await fixture(t, three());
  const part = f.hold("agents of w1"), runtime = f.gateway.observe(f.w, true); await part.made;
  f.change("main", { status: "running", activeTurn: { id: "t2" } } as never);
  await f.directory.read({ fresh: "agents", force: true }); part.open();
  assert.equal((await runtime).mainBusy, "turn"); assert.equal(f.row("main")!.status, "running");
});

test("an agent that closes, or whose turn starts, while its workspace is read keeps that", async t => {
  const hook = (id: string) => ({ id, workspaceId: "w1", provider: "claude", cwd: "/", title: null });
  for (const kind of ["agents of w1", "main"]) {
    const f = await fixture(t, three());
    if (kind === "main") f.unlisted.add("main");
    const read = f.hold(kind), runtime = f.gateway.observe(f.w, true); await read.made;
    f.directory.turnStarted(hook("main"), "t9"); f.directory.agentClosed("side"); read.open();
    assert.equal((await runtime).mainBusy, "turn", kind);
    assert.deepEqual(f.row("main")!.activeTurn, { id: "t9" });
    assert.equal(f.row("side")!.status, "closed");
  }
  // One that also ended meanwhile is what Paseo says.
  const f = await fixture(t, three()), read = f.hold("agents of w1"), runtime = f.gateway.observe(f.w, true); await read.made;
  f.directory.turnStarted(hook("main"), "t9"); f.directory.turnEnded(hook("main"), { kind: "completed" }); read.open();
  assert.equal((await runtime).busy, false);
});

test("an-archive-outlives-a-read: an agent archived while a read runs stays archived when the answer lands", async t => {
  const hook = (id: string) => ({ id, workspaceId: "w1", provider: "claude", cwd: "/", title: null });
  const reads: Record<string, (f: Awaited<ReturnType<typeof fixture>>) => Promise<unknown>> = {
    "all agents": f => f.directory.read({ fresh: "agents", force: true }),
    "agents of w1": f => f.gateway.observe(f.w, true),
    side: f => f.directory.agentNow("side"),
  };
  // Paseo archives a loaded agent and unloads it, and a turn it cut off ends: the archive holds in any order of these.
  const events: Record<string, (d: Awaited<ReturnType<typeof fixture>>["directory"]) => void> = {
    archived: d => d.agentArchived("side", iso(clock)),
    "archived, closed": d => { d.agentArchived("side", iso(clock)); d.agentClosed("side"); },
    "closed, archived": d => { d.agentClosed("side"); d.agentArchived("side", iso(clock)); },
    "started, archived, ended": d => { d.turnStarted(hook("side"), "t9"); d.agentArchived("side", iso(clock)); d.turnEnded(hook("side"), { kind: "canceled" }); },
  };
  for (const [kind, read] of Object.entries(reads)) for (const [name, happen] of Object.entries(events)) {
    const f = await fixture(t, three()); f.change("side", { status: "running" });
    const held = f.hold(kind), landed = read(f); await held.made;
    happen(f.directory); held.open(); await landed;
    assert.equal(f.row("side")?.archivedAt, iso(clock), `${kind}: ${name}`);
    if (name.includes("closed")) assert.equal(f.row("side")!.status, "closed", `${kind}: ${name}`);
  }
  // The workspace's own decisions: an archived agent holds no send, and an archived main agent gets none.
  const f = await fixture(t, three()); f.change("side", { status: "running" });
  let held = f.hold("agents of w1"), runtime = f.gateway.observe(f.w, true); await held.made;
  f.directory.agentArchived("side", iso(clock)); held.open();
  assert.equal((await runtime).backgroundBusy, false);
  f.gateway.tickStarted(); held = f.hold("agents of w1"); runtime = f.gateway.observe(f.w, true); await held.made;
  f.directory.agentArchived("main", iso(clock)); held.open();
  assert.match((await runtime).reason ?? "", /./);
  assert.ok((await f.directory.workspaceAgents("w1", "main")).absent.has("main"));
  // A turn unarchives it with no event of its own: an answer from before that doesn't archive it again, also once the turn ended.
  const g = await fixture(t, three()); g.change("side", { archivedAt: iso(clock) });
  const old = g.hold("side"), one = g.directory.agentNow("side"); await old.made;
  g.directory.turnStarted(hook("side"), "t9"); g.directory.turnEnded(hook("side"), { kind: "completed" }); old.open(); await one;
  assert.equal(g.row("side")!.archivedAt ?? null, null);
});

test("an-archive-outlives-a-read: an older answer brings no agent back that a newer whole list no longer has", async t => {
  for (const kind of ["agents of w1", "side"]) {
    const f = await fixture(t, three());
    const held = f.hold(kind), landed = kind === "side" ? f.directory.agentNow("side") : f.gateway.observe(f.w, true); await held.made;
    f.change("side", { archivedAt: iso(clock) }); await f.directory.read({ fresh: "agents", force: true });
    assert.equal(f.row("side"), undefined);
    held.open(); await landed;
    assert.equal(f.row("side"), undefined, kind);
  }
  // An answer asked for after that list does bring a new one.
  const f = await fixture(t, three()); f.agents.push(agent("new", "w2"));
  await f.directory.agentNow("new"); assert.equal(f.row("new")!.status, "idle");
});

test("the main agent is asked by its id when its workspace doesn't have it", async t => {
  const f = await fixture(t, three());
  f.change("main", { workspaceId: "w2" });
  assert.match((await f.gateway.observe(f.w, true)).reason ?? "", /./, "moved: no send"); assert.deepEqual(f.asked, ["agents of w1", "main"]);
  await f.gateway.observe(f.w, true); assert.equal(f.asked.length, 2, "once a tick");
  f.gateway.tickStarted(); f.change("main", { workspaceId: "w1", archivedAt: iso(clock) });
  assert.match((await f.gateway.observe(f.w, true)).reason ?? "", /./, "archived: no send");
  f.gateway.tickStarted(); f.agents.splice(0, 1);
  assert.match((await f.gateway.observe(f.w, true)).reason ?? "", /./, "gone: no send, whatever its old row says");
  await assert.rejects(f.gateway.send(f.w, f.batch, "words")); assert.ok(!f.asked.includes("sent"));
  // Paseo's lists can leave an agent out that is right there (a workspace with no project): then it goes on.
  const g = await fixture(t, three()); g.unlisted.add("main");
  assert.equal((await g.gateway.observe(g.w, true)).reason, null);
  await g.gateway.send(g.w, g.batch, "words"); assert.ok(g.asked.includes("sent"));
});

test("an empty or failed answer never says that nobody works", async t => {
  const f = await fixture(t, three());
  f.unlisted.add("main").add("side"); f.change("side", { status: "running" });
  assert.equal((await f.gateway.observe(f.w, true)).backgroundBusy, true, "an agent our rows have there is asked about by itself");
  assert.deepEqual(f.asked, ["agents of w1", "main", "side"]);
  for (const kind of ["agents of w1", "half", "side"]) {
    f.gateway.tickStarted(); f.fails.add(kind); f.asked.length = 0;
    await assert.rejects(f.gateway.observe(f.w, true), kind);
    await assert.rejects(f.gateway.send(f.w, f.batch, "words"), /retry/); assert.ok(!f.asked.includes("sent"), kind);
    f.fails.clear();
    assert.equal((await f.gateway.observe(f.w, true)).backgroundBusy, true, "and it is asked again");
  }
});

test("a workspace read leaves helpers out as the whole list does, and shows them to the helper memo", async t => {
  const f = await fixture(t, [...three(), agent("helper", "w1", { status: "running", labels: HELPER, background: true } as never)]);
  const seen: string[] = []; f.directory.onAgentsSeen = agents => { seen.push(...agents.map(a => a.id)); };
  assert.equal((await f.gateway.observe(f.w, true)).busy, false);
  assert.ok(seen.includes("helper")); assert.equal(f.row("helper"), undefined);
});

test("one agent by its id costs one request, never a list", async t => {
  const f = await fixture(t, three());
  f.agents.push(agent("new", "w2"), agent("old", "w2", { archivedAt: iso(clock) }));
  assert.equal((await f.directory.find("main"))!.id, "main"); assert.deepEqual(f.asked, []);
  assert.equal((await f.directory.find("new"))!.id, "new"); assert.equal(await f.directory.find("old"), null); assert.equal(await f.directory.find("nobody"), null);
  assert.equal(await f.directory.find("a title, not an id"), null);
  assert.deepEqual(f.asked, ["new", "old", "nobody"]);
  f.fails.add("lost"); await assert.rejects(f.directory.find("lost"));
  // A pull request's own agent, before a send to it.
  f.gateway.tickStarted(); f.asked.length = 0; f.change("other", { status: "running" });
  assert.equal((await f.gateway.repairAgent("other", { fresh: true }))!.busy, true); await f.gateway.repairAgent("other", { fresh: true });
  assert.deepEqual(f.asked, ["other"], "once a tick");
});
