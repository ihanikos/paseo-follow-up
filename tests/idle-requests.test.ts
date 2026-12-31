import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Daemon, withDaemon } from "../server/daemon";
import { AiJobs } from "../server/ai-jobs";
import { jobAgentRunner } from "../server/job-agent";
import { tempDir, testStore } from "./support/store-temp-dir";
import { AboutService, agentsMeta, confirmTogether, summaryHistory, type AboutDeps } from "../server/about";
import { BACKSTOP_REFRESH_MS, DaemonDirectory } from "../server/directory";
import { AgentRecords } from "../server/agent-records";
import { lineReader } from "../server/agent-tree-lines";
import { TITLE_PARK_RECHECK_MS, TranscriptTitleLookup, TranscriptTitleStore, trackedTitleTranscripts } from "../server/transcript-titles";
import { OutsideRuns } from "../server/outside-runs";
import { PluginList, PLUGIN_LIST_TTL_MS, type DaemonPluginRow } from "../server/plugin-list";
import { SendToPaseoSetup } from "../server/send-to-paseo";
import type { PluginRow } from "../shared/send-to-paseo";
import { TICK_MS } from "../shared/poll";
import { clock, workspace } from "./fixtures";

// Invariant 501, idle-daemon-reads-are-shared. 2026-12-15: test:scale's idle worker sat at its 2 requests/min budget
// (1.8, 2.0, then 2.4 on a client-only PR): plugin.list alone was ~1/min, because the Progress owner check read the
// plugin list itself once a minute and three more callers read it on their own.

/** Idle requests/min the worker may spend; test:scale's budget is 2, and idle must sit clearly under it. */
const IDLE_TARGET_PER_MIN = 1;
const WORKSPACES = 140;

function fakeDaemon(loaded: (id: string) => boolean = () => true) {
  const requests: Record<string, number> = {};
  const hit = (type: string) => { requests[type] = (requests[type] ?? 0) + 1; };
  const page = <T>(all: T[], o: { page?: { cursor?: string; limit?: number } }) => { const from = Number(o.page?.cursor ?? 0), to = from + (o.page?.limit ?? 200); const entries = all.slice(from, to); const next = to < all.length ? String(to) : null; return { entries, pageInfo: { hasMore: !!next, nextCursor: next } }; };
  const agents = Array.from({ length: WORKSPACES * 4 }, (_, i) => ({ agent: { id: `a${i}`, workspaceId: `w${i % WORKSPACES}`, status: "idle", labels: {}, persistence: { sessionId: `s${i}`, nativeHandle: null }, ...(loaded(`a${i}`) ? { activeTurn: null } : {}) } }));
  const workspaces = Array.from({ length: WORKSPACES }, (_, i) => ({ id: `w${i}`, name: `Synthetic ${i}`, projectId: i % 2 ? "project" : null }));
  const plugins: DaemonPluginRow[] = [{ id: "follow-up", enabled: true, status: "running", path: "/plugins/follow-up" }, { id: "progress", enabled: true, status: "running" }];
  const client = {
    fetchAgents: async (o: { page?: { cursor?: string; limit?: number } }) => { hit("fetch_agents_request"); return page(agents, o); },
    fetchAgent: async (id: string) => { hit("fetch_agent_request"); return agents.find(a => a.agent.id === id) ?? null; },
    fetchWorkspaces: async (o: { page?: { cursor?: string } }) => { hit("fetch_workspaces_request"); return page(workspaces, o); },
    listProjects: async () => { hit("project.list.request"); return { projects: [] }; },
    listPlugins: async () => { hit("plugin.list.request"); return plugins; },
  } as unknown as Daemon;
  return { requests, agents, connect: (async work => work(client)) as typeof withDaemon, client };
}

/** The worker's idle readers, wired as index.server.ts wires them. */
function idleWorker(connect: typeof withDaemon, now: () => number) {
  const directory = new DaemonDirectory(connect, now);
  const pluginList = new PluginList<DaemonPluginRow>(() => connect(async c => c.listPlugins ? await c.listPlugins() as DaemonPluginRow[] : null), now);
  const outsideRuns = new OutsideRuns("/nonexistent-home");
  outsideRuns.listPlugins = () => pluginList.read();
  const sendToPaseo = new SendToPaseoSetup({ listPlugins: fresh => pluginList.read(fresh ? { fresh: true } : { maxAgeMs: 10_000 }) as Promise<readonly PluginRow[] | null>, invoke: async () => null, install: null, enable: null, serverId: async () => null, now });
  return { directory, pluginList, outsideRuns, sendToPaseo };
}

test("idle-daemon-reads-are-shared: 30 idle minutes stay under 1 daemon request a minute, each kind read once per its window", async () => {
  const d = fakeDaemon(); let now = clock;
  const w = idleWorker(d.connect, () => now);
  // Start-up: the cold read every reader shares (the directory, Follow-up's own row).
  await w.directory.read(); await w.pluginList.read();
  for (const k of Object.keys(d.requests)) d.requests[k] = 0;
  const MINUTES = 30;
  for (let t = 0; t < MINUTES * 60_000; t += TICK_MS) {
    now += TICK_MS;
    // One engine tick: the directory read and, per workspace, the outside-run owner check (PaseoGateway.outsideRun).
    w.directory.tickStarted(); await w.directory.read();
    await Promise.all(Array.from({ length: WORKSPACES }, () => w.outsideRuns.refreshOwner(now)));
  }
  const perMin = Object.fromEntries(Object.entries(d.requests).map(([k, n]) => [k, n / MINUTES]));
  const total = Object.values(d.requests).reduce((a, b) => a + b, 0) / MINUTES;
  assert.ok(total <= IDLE_TARGET_PER_MIN, `idle requests/min ${total.toFixed(2)} over ${IDLE_TARGET_PER_MIN}: ${JSON.stringify(perMin)}`);
  assert.ok(d.requests["plugin.list.request"] <= Math.ceil(MINUTES * 60_000 / PLUGIN_LIST_TTL_MS), `plugin.list ${d.requests["plugin.list.request"]} in ${MINUTES} min`);
});

// 2026-12-22: 2.10.0's Summaries read the shared directory instead of a list of their own. Events landed in the middle
// of a pass, the pass's next summary took the re-read they owed, and the events after it owed the engine tick a second:
// 2.2 requests/min in test:scale, 14 in 6.7 minutes where 2.9 sent 8.
const PASS = ["w0", "w1", "w2", "w3", "w4", "w5"]; // half of them have no project (fakeDaemon)
/** The worker's directory with its engine tick, and one Summaries pass over PASS whose jobs run on `jobs`. */
async function summariesPass(jobs: (directory: DaemonDirectory, wait: (ms: number) => void, now: () => number) => unknown, provider = "claude", o: { loaded?: string[]; before?(d: ReturnType<typeof fakeDaemon>, directory: DaemonDirectory): void } = {}) {
  const d = fakeDaemon(o.loaded && (id => o.loaded!.includes(id))); let now = clock;
  const { directory } = idleWorker(d.connect, () => now);
  const fullReads = () => d.requests["project.list.request"] ?? 0; // one per full read, whatever its pages
  const ticks = async (minutes: number) => { for (let t = 0; t < minutes * 60_000; t += TICK_MS) { now += TICK_MS; directory.tickStarted(); await directory.read(); } };
  const live: string[] = []; // agents whose live history was read: found in the list, and confirmed loaded
  const file = { version: 1, entries: {}, failures: {} as Record<string, { error: string }>, daily: null };
  const about = new AboutService({
    store: { read: async () => file, mutate: async (change: (f: typeof file) => unknown) => change(file) }, now: () => now, usage: async () => ({ accounts: [] }),
    role: async () => ({ provider, model: null, thinking: null, dailyCap: null, maxPromptChars: null }),
    jobs: jobs(directory, ms => { now += ms; }, () => now),
    workspace: async (id: string) => ({ id, title: id, goal: "", mainAgentId: `a${id.slice(1)}`, prs: [], spec: null }),
    context: () => ({
      prepare: (ids: string[]) => confirmTogether(ids, { directory, hasTranscript: async () => false }),
      history: (id: string) => summaryHistory(id, { directory, connect: d.connect, timeline: async () => { live.push(id); return []; }, disk: async () => null }),
      subagents: async (id: string) => [...(await agentsMeta(directory)).values()].filter(a => a.parent === id).map(a => a.title ?? ""),
    }),
  } as unknown as AboutDeps);
  await directory.read(); await ticks(5);
  o.before?.(d, directory);
  const before = fullReads(), start = { ...d.requests };
  assert.equal((await about.background(PASS)).started, PASS.length);
  const spent = (type: string) => (d.requests[type] ?? 0) - (start[type] ?? 0);
  const pass = { confirms: spent("fetch_agent_request"), agentPages: spent("fetch_agents_request"), fullReads: fullReads() - before };
  await ticks(5);
  return { fullReads: fullReads() - before, pass, live, file };
}

test("idle-daemon-reads-are-shared: events in the middle of a Summaries pass cost one full read, the engine tick's", async () => {
  const r = await summariesPass((directory, wait) => ({ run: async (spec: { workspaceId: string }) => {
    directory.workspaceCreated({ id: `new-${spec.workspaceId}`, projectId: null, name: "Synthetic" }); wait(100);
    return { ok: false, reason: "failed", error: "Synthetic", costUsd: null, durationMs: 100 };
  } }));
  assert.equal(r.fullReads, 1, "one full read after the burst, never one inside it and another after");
  assert.deepEqual(r.pass, { confirms: 0, agentPages: 3, fullReads: 0 }, "six loaded agents to confirm, no transcript on disk: one agent list instead of six fetch_agent");
  assert.deepEqual(r.live, ["a0", "a1", "a2", "a3", "a4", "a5"], "every workspace's agent is found, with a project or without");
});

const failing = (ms: number) => (directory: DaemonDirectory, wait: (ms: number) => void) => ({ run: async () => { wait(ms); return { ok: false, reason: "failed", error: "Synthetic", costUsd: null, durationMs: ms }; } });
test("idle-daemon-reads-are-shared: a pass confirms its loaded agents with one agent list when that costs less than asking one by one", async () => {
  const five = await summariesPass(failing(100), "claude", { loaded: ["a0", "a1", "a2", "a3", "a4"] });
  assert.deepEqual(five.pass, { confirms: 0, agentPages: 3, fullReads: 0 });
  assert.deepEqual(five.live, ["a0", "a1", "a2", "a3", "a4"], "each loaded agent's live history, never the unloaded one's");
  for (const loaded of [["a0"], ["a0", "a1", "a2"]]) {
    const few = await summariesPass(failing(100), "claude", { loaded });
    assert.deepEqual(few.pass, { confirms: loaded.length, agentPages: 0, fullReads: 0 }, "the list costs as much or more: asked one by one");
  }
});
test("idle-daemon-reads-are-shared: the agent list's cost counts the helper agents Paseo lists and the directory leaves out", async () => {
  const d = fakeDaemon(); let now = clock;
  d.agents.forEach((row, i) => { if (i >= 2) row.agent.labels = { "synthetic.helper": "true" }; });
  const { directory } = idleWorker(d.connect, () => now);
  const rows = await directory.read(); now += TICK_MS; directory.tickStarted();
  assert.equal(rows.agents.length, 2); assert.equal(directory.agentPages(), 3);
  await confirmTogether(["a0", "a1"], { directory, hasTranscript: async () => false });
  assert.equal(d.requests["fetch_agents_request"], 3, "two agents to ask about cost less than three pages");
});
test("idle-daemon-reads-are-shared: the agent list a pass takes is never the full read a dirty mark owes", async () => {
  // Dirty, and the rows are over a minute old: read({ fresh: "agents" }) would re-read everything here.
  const r = await summariesPass(failing(100), "claude", { before: (_, directory) => directory.markDirty() });
  assert.deepEqual(r.pass, { confirms: 0, agentPages: 3, fullReads: 0 });
  assert.equal(r.fullReads, 1, "the engine tick's");
});
test("a Summaries pass that outlives its agent list asks again before each live read", async () => {
  // Paseo unloads every agent right after the list, with no event; the first job runs past the engine's next tick.
  let fake!: ReturnType<typeof fakeDaemon>;
  const r = await summariesPass((directory, wait) => ({ run: async () => {
    for (const row of fake.agents) delete (row.agent as { activeTurn?: null }).activeTurn;
    wait(TICK_MS); directory.tickStarted();
    return { ok: false, reason: "failed", error: "Synthetic", costUsd: null, durationMs: TICK_MS };
  } }), "claude", { before: d => {
    fake = d;
    const fetchAgents = d.client.fetchAgents.bind(d.client); // a list answers with copies, as a daemon does
    d.client.fetchAgents = (async (o: never) => structuredClone(await fetchAgents(o))) as never;
  } });
  assert.deepEqual(r.live, ["a0"], "only the first, read in the list's own tick");
  assert.equal(r.pass.confirms, PASS.length - 1);
});
test("a Summaries pass whose agent list fails reads no live history on the old rows", async () => {
  const r = await summariesPass(failing(100), "claude", { before: d => {
    const fetchAgents = d.client.fetchAgents.bind(d.client); let lists = 0;
    d.client.fetchAgents = (async (o: never) => { if (!lists++) throw new Error("daemon away"); return fetchAgents(o); }) as never;
    d.client.fetchAgent = async () => { throw new Error("daemon away"); };
  } });
  assert.deepEqual(r.live, []);
});

test("idle-daemon-reads-are-shared: Summaries jobs that can't start, each leaving a jobs workspace, cost one full read", async t => {
  let made = 0;
  const directoryPath = await tempDir(t, "follow-idle-jobs-");
  const r = await summariesPass((directory, wait, now) => {
    const agents = { create: async () => { wait(50); throw new Error('Expected config.provider in "provider/model" format'); } };
    const paseo = { workspaces: { ref: () => ({ refresh: async () => null, agents }), create: async (o: { title: string }) => { const id = `jobs-${made++}`; directory.workspaceCreated({ id, projectId: null, name: o.title }); return { id, agents }; } } };
    return new AiJobs({ now, generic: jobAgentRunner({ paseo: () => paseo as never, directory: directoryPath }) });
  }, "fixture-provider");
  assert.ok(made >= PASS.length, `each failed job makes a workspace (${made})`);
  assert.equal(Object.keys(r.file.failures).length, PASS.length);
  assert.equal(r.fullReads, 1, "one full read after the burst, never one inside it and another after");
});

test("idle-daemon-reads-are-shared: the rows a background pass reads are never past the backstop", async () => {
  const d = fakeDaemon(); let now = clock;
  const { directory } = idleWorker(d.connect, () => now);
  assert.equal((await directory.recent()).workspaces.length, WORKSPACES, "no rows yet: it reads");
  now += BACKSTOP_REFRESH_MS - 1; await directory.recent();
  assert.equal(d.requests["project.list.request"], 1);
  now += 1; await directory.recent();
  assert.equal(d.requests["project.list.request"], 2, "no tick read them for ten minutes: it reads");
});

test("idle-daemon-reads-are-shared: every plugin-list reader shares one read", async () => {
  const d = fakeDaemon(); let now = clock;
  const w = idleWorker(d.connect, () => now);
  await Promise.all([w.pluginList.read(), w.outsideRuns.refreshOwner(now), w.sendToPaseo.view()]);
  assert.equal(d.requests["plugin.list.request"], 1, "concurrent readers join one read");
  now += 60_000;
  await w.outsideRuns.refreshOwner(now); await w.pluginList.read();
  assert.equal(d.requests["plugin.list.request"], 1, "inside the TTL every reader hits the cache");
  await w.sendToPaseo.view(true);
  assert.equal(d.requests["plugin.list.request"], 2, "Check again reads Paseo");
  now += PLUGIN_LIST_TTL_MS;
  await w.outsideRuns.refreshOwner(now);
  assert.equal(d.requests["plugin.list.request"], 3, "past the TTL the next reader reads once");
  assert.equal(w.outsideRuns.owner, "on");
});

test("idle-daemon-reads-are-shared: a failed read isn't cached, a late read never replaces a newer one", async () => {
  let now = clock; let fail = true; let n = 0;
  const list = new PluginList<DaemonPluginRow>(async () => { n++; if (fail) throw new Error("daemon away"); return [{ id: `p${n}` }]; }, () => now);
  await assert.rejects(list.read());
  fail = false;
  assert.deepEqual(await list.read(), [{ id: "p2" }]);
  // A slow read started first, a fresh one after it lands first: the cache keeps the fresh one's rows.
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  const slow = new PluginList<DaemonPluginRow>(async () => { n++; const mine = n; if (mine === 3) await gate; return [{ id: `p${mine}` }]; }, () => now);
  const first = slow.read(); now += 1; const second = await slow.read({ fresh: true });
  release(); await first;
  assert.deepEqual(await slow.read(), second);
});

// 2026-12-28 (invariant 1540): where every agent's chat is, archived ones too, is a list of its own beside the directory's.
test("idle-daemon-reads-are-shared: an idle worker never lists the agents' records; a link nobody can name asks once in half an hour", async t => {
  /** `minutes` of the worker's own passes that may want a record, as index.server.ts wires them; the lists they cost. */
  const idle = async (minutes: number, o: { unnamed?: boolean; tree?: boolean; fails?: boolean } = {}) => {
    const d = fakeDaemon(); let now = clock;
    const { directory } = idleWorker(d.connect, () => now);
    await directory.read();
    const mine = fakeDaemon();
    if (o.fails) mine.client.fetchAgents = async () => { mine.requests.failed = (mine.requests.failed ?? 0) + 1; throw new Error("no answer"); };
    const records = new AgentRecords({ connect: mine.connect, directory, now: () => now }); // counted apart from the directory's
    const tracked = Array.from({ length: WORKSPACES }, (_, i) => workspace({ id: `w${i}`, mainAgentId: `a${i}`, enable_tracking: true }));
    const items = { w0: { items: [{ kind: "artifact", key: "art-1", url: "https://claude.ai/code/artifact/art-1", title: o.unnamed ? null : "Refund flow" }] } } as never;
    const titles = new TranscriptTitleLookup({ store: testStore(TranscriptTitleStore, await tempDir(t, "follow-idle-titles-")), now: () => now, paths: async (ws, first) => trackedTitleTranscripts(await records.all({ background: true }), ws, undefined, first) });
    const tree = lineReader({ record: records.known, workspaces: async () => [], now: () => now });
    const nodes = Array.from({ length: 12 }, (_, i) => ({ agentId: `a${i}`, workspaceId: `w${i}`, status: "idle", lastActivityAt: null })) as never;
    for (let at = 0; at < minutes * 60_000; at += TICK_MS) {
      now += TICK_MS; directory.tickStarted(); await directory.read();
      await titles.tick(tracked, items, async () => undefined).catch(() => undefined);
      // A Summaries pass over every main agent, and the agents tree when somebody has it open.
      for (const w of tracked) assert.equal((await records.known(w.mainAgentId!))?.persistence?.sessionId, `s${w.id.slice(1)}`);
      if (o.tree) await tree.lines(nodes);
    }
    return mine.requests;
  };
  assert.deepEqual(await idle(30), {}, "nobody asks: none");
  assert.deepEqual(await idle(30, { tree: true }), {}, "the agents tree open: the directory has its agents");
  // A list is the fake's three pages. One at first, one at each recheck, and nothing between them.
  const lists = 1 + Math.floor(119 * 60_000 / TITLE_PARK_RECHECK_MS), asked = await idle(119, { unnamed: true });
  assert.deepEqual(asked, { fetch_agents_request: lists * 3 }, "a published page whose title is in no chat");
  assert.ok(lists * 3 / 119 < 0.11, "a tenth of a request a minute, inside the idle target");
  // The list fails: the pass, which comes round every tick, asks every five minutes. A read somebody waits for asks at once.
  assert.deepEqual(await idle(30, { unnamed: true, fails: true }), { failed: 6 });
  let now = clock, asks = 0, up = false;
  const d = fakeDaemon(), list = d.client.fetchAgents.bind(d.client); d.client.fetchAgents = (async (q: never) => { asks++; if (!up) throw new Error("no answer"); return list(q); }) as never;
  const records = new AgentRecords({ connect: d.connect, directory: { cached: () => undefined }, now: () => now });
  await assert.rejects(records.all({ background: true }), /no answer/); await assert.rejects(records.all({ background: true }), /no answer/);
  assert.equal(asks, 1, "the second one waits its five minutes");
  up = true; now += 1_000;
  assert.equal((await records.known("a3"))?.id, "a3", "the developer's read goes out at once");
  assert.equal((await records.all({ background: true })).size, WORKSPACES * 4, "and its answer is everybody's");
});

// A new idle poll must go through the one owner of its kind: the plugin list through PluginList (wired once in
// index.server.ts), agents, workspaces and projects through DaemonDirectory. Scans the worker's sources.
const OWNERS: Record<string, string[]> = {
  // The worker reads it in one place; OutsideRuns, SendToPaseoSetup and WorksWell call the seam index.server.ts points at it.
  listPlugins: ["index.server.ts:new PluginList", "server/outside-runs/index.ts:this.listPlugins()", "server/send-to-paseo.ts:this.deps.listPlugins(", "server/works-well.ts:this.deps.listPlugins("],
  // agent-records: archived and background agents too, shared for a minute; what an idle worker asks of it is counted above (invariant 1540)
  // started-undo: who is in one workspace at the moment of an Undo, never idle; the shared list can miss an agent opened just before (invariant 1612).
  fetchAgents: ["server/directory.ts", "server/agent-records.ts", "server/started-undo.ts"],
  fetchWorkspaces: ["server/directory.ts", "server/rename.ts"], // rename: the developer's Rename, an id lookup (invariant 12), never idle
  listProjects: ["server/directory.ts"],
};
function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.(ts|mjs)$/.test(name) && !name.endsWith("-source.ts") && name !== "update-watchdog.mjs") out.push(p); // the watchdog is its own process
  }
  return out;
}
test("idle-daemon-reads-are-shared: daemon list reads live only in their one owner", () => {
  const strays: string[] = [];
  for (const file of ["index.server.ts", ...sources("server")]) {
    readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      for (const [call, owners] of Object.entries(OWNERS)) {
        if (!new RegExp(`\\.${call}(\\?\\.)?\\(`).test(line)) continue;
        if (owners.some(o => { const at = o.indexOf(":"); const [f, marker] = at < 0 ? [o, ""] : [o.slice(0, at), o.slice(at + 1)]; return f === file && (!marker || line.includes(marker)); })) continue;
        strays.push(`${file}:${i + 1} ${call}`);
      }
    });
  }
  assert.deepEqual(strays, [], "read it through its owner (PluginList, DaemonDirectory) so idle reads stay shared");
});
