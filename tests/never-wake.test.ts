import { testStore, rm, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import { queueEngine } from "./support/queue";
import assert from "node:assert/strict";
import { join } from "node:path";
import { PaseoGateway, agentIndexStats, type Agent, type Daemon, type withDaemon } from "../server/daemon";
import { daemonDirectory } from "../server/inbox-directory";
import { DaemonDirectory } from "../server/directory";
import { AgentRecords } from "../server/agent-records";
import { chatFile, writeDigest } from "../server/archive-review-digest";
import { trackedTitleTranscripts } from "../server/transcript-titles";
import { HistoryCache } from "../server/history-cache";
import { SessionGuard } from "../server/session-guard";
import { Engine, type Gateway, type Runtime } from "../server/engine";
import { ConversationGone } from "../server/delivery";
import { Store } from "../server/store";
import { AboutService, confirmTogether, summaryHistory, type AboutDeps } from "../server/about";
import { TICK_MS } from "../shared/poll";
import { until } from "./support/until";
import { isLoaded, workspaceActive, conversationGone, DAY_MS } from "../server/agent-load";
import { ACTIVE_SCOPE_MIGRATION, migrateActiveScope } from "../shared/settings";
import type { Pr, State, Workspace } from "../shared/model";
import { clock, pr, snapshot, workspace } from "./fixtures";

// 1.3.0-beta.3: reading an unloaded agent's timeline loads its runtime for an hour (fetch_agent_timeline goes
// through ensureAgentLoaded). Every test here counts the reads a real daemon would turn into wake-ups.

const iso = (ms: number) => new Date(ms).toISOString();
/** A loaded agent's snapshot carries activeTurn; a stored (unloaded) one never does and reports its last status. */
const agent = (id: string, workspaceId: string, patch: Partial<Agent> & { loaded?: boolean } = {}): Agent => {
  const { loaded = false, ...rest } = patch;
  return { id, workspaceId, provider: "claude", cwd: "/fixture", createdAt: "2025-12-01T00:00:00Z", status: "idle", labels: {}, lastUserMessageAt: iso(clock - 30 * DAY_MS), pendingPermissions: [], ...(loaded ? { activeTurn: null } : {}), ...rest } as Agent;
};

function daemon(agents: Agent[], workspaces: { id: string; name: string; projectId: string }[]) {
  const reads: string[] = []; const subagents: string[] = [];
  const client = {
    fetchAgents: async () => ({ entries: agents.map(a => ({ agent: a })), pageInfo: { hasMore: false, nextCursor: null } }),
    fetchWorkspaces: async () => ({ entries: workspaces, pageInfo: { hasMore: false, nextCursor: null } }),
    listProjects: async () => ({ projects: [{ projectId: "project", projectKey: "remote:github.com/example/app", projectKind: "git", projectDisplayName: "app", projectRootPath: "/fixture" }] }),
    fetchAgent: async (id: string) => { const a = agents.find(a => a.id === id); return a ? { agent: a } : null; },
    fetchAgentTimeline: async (id: string) => { reads.push(id); return { entries: [{ seqStart: 0, item: { type: "user_message", text: "Ship https://github.com/example/app/pull/7" } }], startCursor: null, hasOlder: false, error: null, gap: false, staleCursor: false }; },
    listProviderSubagents: async (id: string) => { subagents.push(id); return { subagents: [] }; },
  } as unknown as Daemon;
  return { client, reads, subagents, connect: (async work => work(client)) as typeof withDaemon };
}

async function temp(t: any) { const dir = await tempDir(t, "follow-wake-"); return dir; }

test("isLoaded: only a live snapshot (activeTurn present) or a live status counts", () => {
  assert.equal(isLoaded({ status: "idle" }), false, "a stored projection reports idle without activeTurn");
  assert.equal(isLoaded({ status: "closed", activeTurn: null }), false);
  assert.equal(isLoaded({ status: "idle", activeTurn: null }), true);
  assert.equal(isLoaded({ status: "running" }), true);
  assert.equal(isLoaded({ status: "idle", pendingPermissions: [{}] }), true);
  assert.equal(isLoaded(null), false);
});

test("discovery never reads the timeline of an unloaded agent, even in an active workspace", async t => {
  const dir = await temp(t);
  const agents = [
    agent("recent-unloaded", "w-recent", { lastUserMessageAt: iso(clock - DAY_MS) }),
    agent("pr-unloaded", "w-pr"),
    agent("dormant", "w-dormant"),
    agent("live", "w-live", { loaded: true }),
  ];
  const d = daemon(agents, ["w-recent", "w-pr", "w-dormant", "w-live"].map(id => ({ id, name: id, projectId: "project" })));
  const gateway = new PaseoGateway(d.connect, new SessionGuard(dir), async () => false, new HistoryCache(null), () => clock);
  const state: State = { version: 1, workspaces: [workspace({ id: "w-pr", mainAgentId: "pr-unloaded", prs: [pr()] })] };
  for (let poll = 0; poll < 3; poll++) await gateway.discover(state);
  assert.deepEqual(d.reads, ["live"], "only the loaded agent was read, once");
  // Done asks for subagents (the whole workspace must be quiet); a repair's send never does (Q96 = A).
  const completion = { summary: "Shipped", declaredAt: new Date(clock).toISOString() };
  for (const w of ["w-recent", "w-pr", "w-dormant", "w-live"]) await gateway.observe(workspace({ id: w, mainAgentId: agents.find(a => a.workspaceId === w)!.id, completion }), true);
  assert.deepEqual(d.subagents, ["live"], "provider subagents are asked only of loaded agents");
});

test("active scope: a loaded agent, a recent user message or an open PR; anything else is dormant", async t => {
  const window = 3 * DAY_MS;
  assert.equal(workspaceActive([agent("a", "w", { loaded: true })], undefined, window, clock), true);
  assert.equal(workspaceActive([agent("a", "w", { lastUserMessageAt: iso(clock - 2 * DAY_MS) })], undefined, window, clock), true);
  assert.equal(workspaceActive([agent("a", "w", { lastUserMessageAt: iso(clock - 4 * DAY_MS) })], undefined, window, clock), false);
  assert.equal(workspaceActive([agent("a", "w")], { prs: [pr()] }, window, clock), true, "an open PR keeps it active");
  assert.equal(workspaceActive([agent("a", "w")], { prs: [pr({ snapshot: snapshot({ state: "MERGED" }) })] }, window, clock), false);
  assert.equal(workspaceActive([agent("a", "w", { lastUserMessageAt: iso(clock - 4 * DAY_MS) })], undefined, 7 * DAY_MS, clock), true, "the window is a setting");

  const dir = await temp(t);
  const agents = [agent("old", "w-old"), agent("new", "w-new", { lastUserMessageAt: iso(clock - DAY_MS) })];
  const d = daemon(agents, [{ id: "w-old", name: "old", projectId: "project" }, { id: "w-new", name: "new", projectId: "project" }]);
  const gateway = new PaseoGateway(d.connect, new SessionGuard(dir), async () => false, new HistoryCache(null), () => clock);
  const rows = await gateway.discover({ version: 1, workspaces: [] });
  assert.deepEqual(rows.map(r => [r.id, r.active]), [["w-old", false], ["w-new", true]], "dormant workspaces stay listed");
  const wide = await gateway.discover({ version: 1, workspaces: [], activeWindowDays: 60 });
  assert.deepEqual(wide.map(r => r.active), [true, true]);
});

test("the history cache survives a restart, so a new worker doesn't rescan", async t => {
  const dir = await temp(t);
  const live = agent("live", "w", { loaded: true, lastUserMessageAt: iso(clock - DAY_MS) });
  const d = daemon([live], [{ id: "w", name: "w", projectId: "project" }]);
  const first = new PaseoGateway(d.connect, new SessionGuard(dir), async () => false, HistoryCache.at(dir), () => clock);
  await first.discover({ version: 1, workspaces: [] });
  assert.deepEqual(d.reads, ["live"]);
  const second = new PaseoGateway(d.connect, new SessionGuard(dir), async () => false, HistoryCache.at(dir), () => clock + 60_000);
  const [row] = await second.discover({ version: 1, workspaces: [] });
  assert.deepEqual(d.reads, ["live"], "the restarted worker used the persisted history");
  assert.deepEqual(row.history?.candidates, ["example/app#7"]);
  live.lastUserMessageAt = iso(clock); await second.discover({ version: 1, workspaces: [] });
  assert.deepEqual(d.reads, ["live", "live"], "a new user message invalidates the entry");
});

test("the inbox tail never reads an unloaded agent", async () => {
  const sleeping = agent("sleeping", "w"); const awake = agent("awake", "w", { status: "running" });
  const d = daemon([sleeping, awake], [{ id: "w", name: "w", projectId: "project" }]);
  const directory = daemonDirectory(new DaemonDirectory(d.connect), d.connect);
  assert.deepEqual(await directory.tail("sleeping", 20), []);
  assert.equal((await directory.tail("awake", 20)).length, 1);
  assert.deepEqual(d.reads, ["awake"]);
});

test("a background tail read (EndedJobs) asks Paseo first: a cached row that still reads loaded never wakes an unloaded agent", async () => {
  const render = agent("render", "w", { status: "running" });
  const d = daemon([render], [{ id: "w", name: "w", projectId: "project" }]);
  const shared = new DaemonDirectory(d.connect);
  const directory = daemonDirectory(shared, d.connect);
  await shared.read();
  // The daemon unloads it; the directory's cached row still says running until its next re-read.
  Object.assign(render, { status: "idle", activeTurn: undefined });
  const cachedLoaded = { ...render, status: "running" };
  (shared as unknown as { cached: (id: string) => unknown }).cached = id => id === "render" ? cachedLoaded : null;
  assert.deepEqual(await directory.liveTail!("render", 8), []);
  assert.deepEqual(d.reads, []);
});

async function engineFixture(t: any, w: Workspace, runtime: Runtime) {
  const root = await temp(t);
  const store = testStore(Store, root); await store.mutate(s => { s.workspaces.push(w); s.migrations = [ACTIVE_SCOPE_MIGRATION]; });
  let now = clock; const sends: string[] = []; const observed: string[] = [];
  let send: (text: string) => Promise<void> = async text => { sends.push(text); };
  const gateway: Gateway = { prepareRecovery: async () => ({ agentId: "r", contextPath: "/r.json" }), observe: async x => { observed.push(x.id); return runtime; }, send: async (_w, _b, text) => send(text), label: async () => {} };
  const github = { observe: async (prs: any[]) => new Map(prs.map(p => [p.key, { snapshot: { ...p.snapshot, observedAt: iso(now) }, error: null }])) };
  const engine = new Engine(store, github, gateway, () => now);
  await queueEngine(engine, gateway, root);
  return { store, engine, sends, observed, advance: (ms: number) => { now += ms; }, get: async () => (await store.snapshot()).workspaces[0], failWith: (f: typeof send) => { send = f; } };
}

test("no auto-send to a main agent unused within the active window, loaded or not, and completion checks never go out on their own", async t => {
  const repair = () => workspace({ enable_auto_sends: true, prs: [pr({ snapshot: snapshot({ conflict: true }) })] });
  for (const runtime of [{ mainLoaded: true, mainRecent: false }, { mainLoaded: false, mainRecent: false }]) {
    const f = await engineFixture(t, repair(), { busy: false, reason: null, archived: false, ...runtime });
    await f.engine.tick(); f.advance(61_000); await f.engine.tick();
    assert.equal(f.sends.length, 0, JSON.stringify(runtime));
    assert.equal((await f.get()).batches[0].state, "pending", "the batch waits for the developer's Send");
  }
  // Q177: loaded or not never decides it; an unloaded, recently used agent gets its repair (the send resumes it).
  const unloaded = await engineFixture(t, repair(), { busy: false, reason: null, archived: false, mainLoaded: false, mainRecent: true });
  await unloaded.engine.tick(); unloaded.advance(61_000); await unloaded.engine.tick();
  assert.equal(unloaded.sends.length, 1);
  const live = await engineFixture(t, repair(), { busy: false, reason: null, archived: false, mainLoaded: true, mainRecent: true });
  await live.engine.tick(); live.advance(61_000); await live.engine.tick();
  assert.equal(live.sends.length, 1, "a loaded, recently used agent still gets its repairs");

  const done = await engineFixture(t, workspace({ enable_auto_sends: true, prs: [pr({ snapshot: snapshot({ state: "MERGED" }) })] }), { busy: false, reason: null, archived: false, mainLoaded: true, mainRecent: true });
  await done.engine.tick(); done.advance(61_000); await done.engine.tick();
  assert.equal((await done.get()).batches[0].tasks[0].kind, "completion");
  assert.equal(done.sends.length, 0, "completion batches are never auto-sent");

  const dormant = await engineFixture(t, workspace({ enable_auto_sends: true, dormant: true, prs: [pr({ snapshot: snapshot({ conflict: true }) })] }), { busy: false, reason: null, archived: false });
  await dormant.engine.tick(); dormant.advance(61_000); await dormant.engine.tick();
  assert.deepEqual(dormant.observed, [], "a dormant workspace isn't observed at all");
  assert.equal(dormant.sends.length, 0);
});

test("'No conversation found' marks the agent gone and stops retries", async t => {
  assert.equal(conversationGone("No conversation found with session ID 1234"), true);
  assert.equal(conversationGone(new Error("rate limited")), false);
  const f = await engineFixture(t, workspace({ enable_auto_sends: true, prs: [pr({ snapshot: snapshot({ conflict: true }) })] }), { busy: false, reason: null, archived: false, mainLoaded: true, mainRecent: true });
  let attempts = 0;
  f.failWith(async () => { attempts++; throw new ConversationGone("main-agent", "No conversation found with session ID 1234"); });
  await f.engine.tick(); f.advance(61_000); await f.engine.tick();
  assert.equal(attempts, 1);
  let w = await f.get();
  assert.equal(w.goneAgent?.agentId, "main-agent");
  assert.equal(w.batches[0].state, "pending", "nothing reached the agent; the batch waits for a new one");
  for (let i = 0; i < 5; i++) { f.advance(61_000); await f.engine.tick(); }
  assert.equal(attempts, 1, "no automatic retries");
  await assert.rejects(f.engine.sendPending(w.id, w.batches[0].id), /conversation no longer exists/);
  assert.equal(attempts, 1, "and no manual send to the gone agent");
  w = await f.get(); assert.match(w.runtimeReason ?? "", /conversation no longer exists/);
  assert.equal(w.archived, false, "nothing is archived");

  const observed = await engineFixture(t, workspace({ enable_auto_sends: true, prs: [pr({ snapshot: snapshot({ conflict: true }) })] }), { busy: false, reason: "No conversation found", archived: false, gone: "No conversation found with session ID 1234" });
  await observed.engine.tick(); observed.advance(61_000); await observed.engine.tick();
  assert.equal((await observed.get()).goneAgent?.agentId, "main-agent", "observation of the failed agent marks it too");
  assert.equal(observed.sends.length, 0);
});

test("upgrade parks auto-send outside the active scope once and restores it when the workspace becomes active", async t => {
  const state = { workspaces: [
    { id: "active", archived: false, enable_tracking: true, enable_auto_sends: true },
    { id: "dormant", archived: false, enable_tracking: true, enable_auto_sends: true },
    { id: "manual", archived: false, enable_tracking: true, enable_auto_sends: false },
  ], migrations: [] as string[], autoSendsParked: undefined as string[] | undefined };
  assert.equal(migrateActiveScope(state, new Set(["active"])), 1);
  assert.deepEqual(state.workspaces.map(w => w.enable_auto_sends), [true, false, false]);
  assert.deepEqual(state.autoSendsParked, ["dormant"]);
  assert.equal(migrateActiveScope(state, new Set()), null, "runs once");

  const dir = await temp(t);
  const sleeper = agent("sleeper", "dormant");
  const d = daemon([sleeper], [{ id: "dormant", name: "dormant", projectId: "project" }]);
  const store = testStore(Store, dir);
  await store.mutate(s => { s.workspaces.push(workspace({ id: "dormant", mainAgentId: "sleeper", enable_auto_sends: true, prs: [] })); });
  const gateway = new PaseoGateway(d.connect, new SessionGuard(dir), async () => false, new HistoryCache(null), () => clock);
  const github = { observe: async () => new Map() };
  const engine = new Engine(store, github, gateway, () => clock);
  await engine.tick();
  let s = await store.snapshot();
  assert.equal(s.workspaces[0].enable_auto_sends, false); assert.equal(s.workspaces[0].dormant, true); assert.deepEqual(s.autoSendsParked, ["dormant"]);
  assert.deepEqual(d.reads, []);
  sleeper.status = "running"; await engine.tick();
  s = await store.snapshot();
  assert.equal(s.workspaces[0].enable_auto_sends, true, "auto-send comes back once it's active");
  assert.equal(s.workspaces[0].dormant, undefined); assert.equal(s.autoSendsParked, undefined);
  assert.deepEqual(d.reads, ["sleeper"], "now loaded, its history is read once");
});

// A workspace with an open PR never rests: here the wait is for the deploy of a merged one.
test("a PR another agent waits on is read in a resting workspace, which goes on resting with its Auto-send parked", async t => {
  const dir = await temp(t), sleeper = agent("sleeper", "dormant");
  const d = daemon([sleeper], [{ id: "dormant", name: "dormant", projectId: "project" }]);
  const store = testStore(Store, dir), at = (n: number) => pr({ key: `example/app#${n}`, number: n, snapshot: snapshot({ state: "MERGED" }) });
  await store.mutate(s => { s.workspaces.push(workspace({ id: "dormant", mainAgentId: "sleeper", enable_auto_sends: true, prs: [at(1), at(2)] })); });
  const read: string[][] = [];
  const github = { observe: async (prs: Pr[]) => { read.push(prs.map(p => p.key)); return new Map(prs.map(p => [p.key, { snapshot: { ...p.snapshot!, failedChecks: ["build"] }, error: null }])); } };
  const engine = new Engine(store, github as never, new PaseoGateway(d.connect, new SessionGuard(dir), async () => false, new HistoryCache(null), () => clock), () => clock);
  await engine.tick(); assert.deepEqual(read, []);
  engine.checkWatches = { awaited: () => new Set(["example/app#1"]), watched: () => new Map([["example/app#1", clock]]), evaluate: async () => undefined };
  await engine.tick({ background: true }); await engine.nudge("dormant");
  const s = await store.snapshot(), w = s.workspaces[0]!;
  assert.deepEqual(read, [["example/app#1"], ["example/app#1"]], "only the PR it named, on the timer and when the wait begins");
  assert.deepEqual(w.prs.map(p => p.snapshot!.failedChecks), [["build"], []]);
  assert.deepEqual([w.dormant, w.enable_auto_sends, s.autoSendsParked, w.batches.length, d.reads], [true, false, ["dormant"], 0, []]);
});

test("a-tick-copies-the-state-at-most-once: observing 140 workspaces indexes the directory's agents once", async t => {
  // 2026-11-12: each workspace's observe mapped, filtered and Map-indexed all ~280 agent rows (52 MB of idle garbage).
  const dir = await temp(t);
  const ids = Array.from({ length: 140 }, (_, i) => `w${i}`);
  const agents = ids.flatMap(id => [agent(`${id}-main`, id), agent(`${id}-helper`, id, { status: "running" })]);
  const d = daemon(agents, ids.map(id => ({ id, name: id, projectId: "project" })));
  const gateway = new PaseoGateway(d.connect, new SessionGuard(dir), async () => false, new HistoryCache(null), () => clock);
  const before = agentIndexStats.builds;
  const runtimes = [];
  for (const id of ids) runtimes.push(await gateway.observe(workspace({ id, mainAgentId: `${id}-main`, prs: [] })));
  assert.equal(agentIndexStats.builds - before, 1, "one agent index for the directory snapshot");
  assert.ok(runtimes.every(r => r.busy && r.backgroundBusy && r.mainLoaded === false), "each workspace still sees only its own agents");
  assert.deepEqual(d.reads, [], "no timeline read");
});

// 2026-12-22: Summaries took its agents from the shared list, whose rows are up to ten minutes old, and read the live
// history of any agent the list called loaded. Once Paseo has unloaded one, that read can load it again.
type SummaryCase = { listed?: Partial<Agent>; saved: boolean; confirm(): Promise<{ agent: Agent } | null> };
async function summaryOf({ listed, saved, confirm }: SummaryCase) {
  let now = clock, asked = 0;
  const d = daemon([agent("root", "w", { loaded: true, ...listed })], [{ id: "w", name: "Synthetic", projectId: "project" }]);
  const directory = new DaemonDirectory(d.connect, () => now);
  await directory.read(); now += 5 * 60_000;
  (d.client as { fetchAgent: unknown }).fetchAgent = () => { asked++; return confirm(); };
  assert.equal(isLoaded(directory.cached("root")), true, "the list says loaded");
  const prompts: string[] = [];
  const file = { version: 1, entries: {}, failures: {}, daily: null };
  const about = new AboutService({
    store: { read: async () => file, mutate: async (change: (f: typeof file) => unknown) => change(file) }, now: () => now, usage: async () => ({ accounts: [] }),
    jobs: { run: async (spec: { prompt: string }) => { prompts.push(spec.prompt); return { ok: false, reason: "failed", error: "Synthetic", costUsd: null, durationMs: 1 }; } },
    workspace: async () => ({ id: "w", title: "Synthetic", goal: "", mainAgentId: "root", prs: [], spec: null }),
    context: () => ({
      history: (id: string) => summaryHistory(id, { directory, connect: d.connect,
        timeline: async () => (await d.client.fetchAgentTimeline(id, {})).entries.map(e => e.item),
        disk: async () => saved ? { first: ["Make the export button faster"], items: [] } : null }),
      subagents: async () => [],
    }),
  } as unknown as AboutDeps);
  await about.background(["w"]);
  return { reads: d.reads, asked, prompt: prompts[0] ?? "" };
}
// Paseo unloaded it and sent no event.
const unloaded = async () => ({ agent: agent("root", "w") });
test("a Summary of an idle agent with a transcript on disk asks Paseo nothing and reads no live history", async () => {
  const r = await summaryOf({ saved: true, confirm: async () => ({ agent: agent("root", "w", { loaded: true }) }) });
  assert.equal(r.asked, 0); assert.deepEqual(r.reads, []);
  assert.match(r.prompt, /Make the export button faster/);
});
test("a Summary never reads the live history of an agent Paseo has unloaded, whatever the list says", async () => {
  const saved = await summaryOf({ saved: true, confirm: unloaded });
  assert.deepEqual(saved.reads, [], "no timeline read: it could load the agent");
  assert.match(saved.prompt, /Make the export button faster/, "written from the transcript on disk");
  const none = await summaryOf({ saved: false, confirm: unloaded });
  assert.equal(none.asked, 1, "no transcript: Paseo is asked first"); assert.deepEqual(none.reads, []);
});
test("a Summary reads no live history when Paseo doesn't say whether the agent is loaded", async () => {
  const away = async () => { throw new Error("daemon away"); };
  assert.deepEqual((await summaryOf({ saved: false, confirm: away })).reads, []);
  const saved = await summaryOf({ saved: true, confirm: away });
  assert.deepEqual(saved.reads, []); assert.match(saved.prompt, /Make the export button faster/);
});
test("a Summary reads a running agent live without asking, and an idle one without a transcript once Paseo confirms it", async () => {
  const running = await summaryOf({ listed: { status: "running" }, saved: true, confirm: unloaded });
  assert.equal(running.asked, 0); assert.deepEqual(running.reads, ["root"]);
  const idle = await summaryOf({ saved: false, confirm: async () => ({ agent: agent("root", "w", { loaded: true }) }) });
  assert.equal(idle.asked, 1); assert.deepEqual(idle.reads, ["root"]);
});

// 2026-12-22, a review of the above: the agent list that spares each fetch_agent was stamped when it LANDED and trusted
// for the whole engine tick. An answer older than a close said "loaded" again, and a paused engine holds its tick.
async function listThenConfirm(during: (d: DaemonDirectory, at: { land(): void; unload(id: string): void; advance(ms: number): void }) => void, after?: typeof during) {
  let now = clock, land = () => {}, held: Promise<void> | null = null;
  const gone = new Set<string>(), asked: string[] = [], live: string[] = [];
  const d = daemon(["a", "b", "c"].map(id => agent(id, "w", { loaded: true })), [{ id: "w", name: "Synthetic", projectId: "project" }]);
  const list = d.client.fetchAgents.bind(d.client);
  Object.assign(d.client, {
    fetchAgents: async (o: never) => { const rows = structuredClone(await list(o)); await held; return rows; },
    fetchAgent: async (id: string) => { asked.push(id); return { agent: agent(id, "w", { loaded: !gone.has(id) }) }; },
  });
  const directory = new DaemonDirectory(d.connect, () => now);
  const at = { land: () => land(), unload: (id: string) => { gone.add(id); }, advance: (ms: number) => { now += ms; } };
  directory.tickStarted(); await directory.read();
  now += 5 * 60_000; directory.tickStarted();
  held = new Promise(res => { land = res; });
  const listing = confirmTogether(["a", "b", "c"], { directory, hasTranscript: async () => false });
  await until(() => (directory.requests.fetch_agents_request ?? 0) === 2, "the list is asked");
  during(directory, at); land(); await listing; held = null; after?.(directory, at);
  for (const id of ["a", "b", "c"]) await summaryHistory(id, { directory, connect: d.connect, timeline: async () => { live.push(id); return []; }, disk: async () => null });
  return { asked, live, directory };
}
test("an agent that closes while the agent list is in flight stays closed; the list still answers for the others", async () => {
  const r = await listThenConfirm((directory, at) => { at.unload("b"); directory.agentClosed("b"); });
  assert.deepEqual(r.live, ["a", "c"]); assert.deepEqual(r.asked, [], "one closed agent costs the others nothing");
  assert.equal(isLoaded(r.directory.cached("b")), false, "the next reader doesn't see it loaded either");
  const back = await listThenConfirm(directory => { directory.agentClosed("b"); directory.turnStarted({ id: "b", workspaceId: "w", provider: "claude", cwd: "/fixture", title: null }, "t"); });
  assert.deepEqual(back.live, ["a", "b", "c"], "closed and running again: loaded");
});
test("an agent archived while the agent list is in flight stays archived, until it runs again", async () => {
  const r = await listThenConfirm(directory => { directory.agentArchived("b", iso(clock)); });
  assert.deepEqual(["a", "b"].map(id => r.directory.cached(id)?.archivedAt ?? null), [null, iso(clock)]);
  const back = await listThenConfirm(directory => { directory.agentArchived("b", iso(clock)); directory.turnStarted({ id: "b", workspaceId: "w", provider: "claude", cwd: "/fixture", title: null }, "t"); });
  assert.equal(back.directory.cached("b")?.archivedAt ?? null, null);
});
test("an agent list answers for the tick it started in: once another starts, each agent is asked about", async () => {
  const r = await listThenConfirm((directory, at) => { for (const id of ["a", "b", "c"]) at.unload(id); directory.tickStarted(); });
  assert.deepEqual(r.live, []); assert.deepEqual(r.asked, ["a", "b", "c"]);
});
test("a paused engine never stretches an agent list past 15 s, counted from its start", async () => {
  const slow = await listThenConfirm((_, at) => { at.unload("a"); at.advance(TICK_MS); });
  assert.deepEqual(slow.live, ["b", "c"], "the list took 15 s to answer"); assert.deepEqual(slow.asked, ["a", "b", "c"]);
  const paused = await listThenConfirm(() => {}, (_, at) => { at.unload("a"); at.advance(TICK_MS); });
  assert.deepEqual(paused.live, ["b", "c"]); assert.deepEqual(paused.asked, ["a", "b", "c"]);
  const soon = await listThenConfirm(() => {}, (_, at) => { at.advance(TICK_MS - 1); });
  assert.deepEqual(soon.asked, [], "inside them it spares the asking");
});
test("discovery reads no timeline of an agent that closed while the full read was in flight", async t => {
  const dir = await temp(t);
  const d = daemon(["a", "b"].map(id => agent(id, `w-${id}`, { loaded: true, lastUserMessageAt: iso(clock - 60_000) })), ["a", "b"].map(id => ({ id: `w-${id}`, name: id, projectId: "project" })));
  const gateway = new PaseoGateway(d.connect, new SessionGuard(dir), async () => false, new HistoryCache(null), () => clock);
  // The agent pages are in; the project list is still on its way.
  const projects = d.client.listProjects.bind(d.client);
  d.client.listProjects = async () => { const rows = await projects(); await new Promise(res => setImmediate(res)); gateway.directory.agentClosed("b"); return rows; };
  gateway.tickStarted(); await gateway.discover({ version: 1, workspaces: [] });
  assert.deepEqual(d.reads, ["a"]);
});
test("a list that started before the newest one never replaces its rows", async () => {
  const answers: (() => void)[] = []; let n = 0;
  const d = daemon([], [{ id: "w", name: "Synthetic", projectId: "project" }]);
  d.client.fetchAgents = (async () => { const id = `list-${n++}`; if (n > 1) await new Promise<void>(res => answers.push(res)); return { entries: [{ agent: agent(id, "w", { loaded: true }) }], pageInfo: { hasMore: false, nextCursor: null } }; }) as never;
  const directory = new DaemonDirectory(d.connect, () => clock);
  directory.tickStarted(); await directory.read(); directory.tickStarted();
  const older = directory.read({ fresh: "agents" }), newer = directory.read({ fresh: "agents", force: true });
  await until(() => answers.length === 2, "both lists are asked");
  answers[1]!(); await newer; answers[0]!(); await older;
  assert.deepEqual((await directory.read()).agents.map(r => r.agent.id), ["list-2"]);
});

// 2026-12-28: a daemon answers a chat read of an agent that isn't loaded and never had a turn by resuming its provider,
// so even "is there any history?" wakes it.
test("a sweep over agents without history reads no timeline: discovery, records, titles, the archive review and every inbox reader", async t => {
  const dir = await temp(t);
  const agents = ["one", "two", "three"].map(n => ({ ...agent(`${n}-main`, `w-${n}`, { lastUserMessageAt: null }), persistence: { sessionId: `session-${n}` } }) as Agent);
  const d = daemon(agents, ["one", "two", "three"].map(n => ({ id: `w-${n}`, name: n, projectId: "project" })));
  const shared = new DaemonDirectory(d.connect), inbox = daemonDirectory(shared, d.connect), records = new AgentRecords({ connect: d.connect, directory: shared });
  const gateway = new PaseoGateway(d.connect, new SessionGuard(dir), async () => false, new HistoryCache(null), () => clock);
  const followed = agents.map(a => workspace({ id: a.workspaceId!, mainAgentId: a.id }));
  for (let pass = 0; pass < 2; pass++) await gateway.discover({ version: 1, workspaces: followed });
  await trackedTitleTranscripts(await records.all(), followed);
  const facts = { head: "h", branch: "main", commits: [], ignored: [], ignoredMore: 0, ignoredPrint: "", unlisted: [], mcp: null, failed: false };
  for (const [i, a] of agents.entries()) {
    const w = followed[i]!;
    await gateway.observe(w, true);
    assert.equal(await chatFile(records.known)(a.id), null);
    const digest = await writeDigest({ w, title: "T", agents: [a], git: { at: "", state: "clean", changed: 0, unpushed: 0, stash: 0 }, facts, locate: chatFile(records.known) });
    assert.ok(digest.gap, "a chat nobody could read is said, never taken for nothing left to do");
    await inbox.turnItems!(a.id, null); await inbox.turnStart!(a.id); await inbox.tail(a.id, 40); await inbox.tailToStart(a.id, 40); await inbox.liveTail!(a.id, 40);
    assert.equal(await inbox.lookBack!(a.id, { ids: ["q"], since: 0, turnId: null }), null, "unread, not unanswered");
    assert.equal(await gateway.arrivedMessage(a.id, "m", iso(clock), "marker"), null, "unknown, not lost");
  }
  assert.deepEqual(d.reads, []); assert.deepEqual(d.subagents, []);
});
