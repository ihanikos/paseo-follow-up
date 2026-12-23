import test from "node:test";
import assert from "node:assert/strict";
import { PaseoGateway, type Agent, type Daemon, type withDaemon } from "../server/daemon";
import { BACKSTOP_REFRESH_MS } from "../server/directory";
import { HistoryCache } from "../server/history-cache";
import { SessionGuard } from "../server/session-guard";
import { TURN_READ_KEEP_MS, TurnTimeline } from "../server/turn-timeline";
import { clock } from "./fixtures";
import { tempDir } from "./support/store-temp-dir";

// Invariant a-map-by-id-forgets-what-is-gone. 2026-12-22, heap snapshots of 2.10.0-beta.9 and 2.9.2: TurnTimeline kept
// every agent's last turn until the worker stopped. A thousand finished agents with 20 KB turns held 21 MB a day later.

const GONE = 1e3;
const agentRow = (id: string) => ({ id, workspaceId: "w", provider: "claude", cwd: "/fixture", createdAt: "2026-01-01T00:00:00Z", status: "idle", activeTurn: null, labels: {}, lastUserMessageAt: new Date(clock).toISOString(), pendingPermissions: [] }) as Agent;

async function setup(t: { after: (fn: () => Promise<void>) => void }) {
  const dir = await tempDir(t, "follow-turn-forgets-");
  const state = { now: clock, listed: [agentRow("active")], hold: null as Promise<void> | null, requests: 0 };
  const seqs = new Map<string, number>();
  /** One turn of two entries is added to the agent's timeline; the reads answer as Paseo does. */
  const addTurn = (id: string) => seqs.set(id, (seqs.get(id) ?? 0) + 2);
  const entry = (id: string, seqStart: number) => ({ seqStart, item: seqStart % 2 ? { type: "user_message", text: `Fixture prompt ${seqStart}` } : { type: "assistant_message", text: `${id} done ${seqStart}` } });
  const client = {
    fetchAgents: async () => ({ entries: state.listed.map(agent => ({ agent })), pageInfo: { hasMore: false, nextCursor: null } }),
    fetchWorkspaces: async () => ({ entries: [{ id: "w", name: "w", projectId: "project" }], pageInfo: { hasMore: false, nextCursor: null } }),
    listProjects: async () => ({ projects: [{ projectId: "project", projectKey: "remote:github.com/example/app", projectKind: "git" }] }),
    fetchAgent: async (id: string) => ({ agent: agentRow(id) }),
    fetchAgentTimeline: async (id: string, o: { direction: string; cursor?: { seq: number }; limit: number }) => {
      state.requests++;
      if (state.hold) await state.hold;
      const last = seqs.get(id) ?? 0; const from = o.direction === "after" ? o.cursor!.seq + 1 : Math.max(1, last - o.limit + 1);
      const entries = Array.from({ length: Math.max(0, last - from + 1) }, (_, i) => entry(id, from + i));
      return { entries, startCursor: entries.length ? { epoch: "e", seq: from } : null, endCursor: entries.length ? { epoch: "e", seq: last } : null, epoch: "e", reset: false, hasOlder: from > 1, hasNewer: false, error: null, gap: false, staleCursor: false };
    },
  } as unknown as Daemon;
  const connect = (async (work: (c: Daemon) => unknown) => work(client)) as typeof withDaemon;
  const gateway = new PaseoGateway(connect, new SessionGuard(dir), async () => false, new HistoryCache(null), () => state.now);
  const turns = gateway.turnTimeline = new TurnTimeline(() => state.now);
  const discover = () => gateway.discover({ version: 1, workspaces: [] });
  const turn = async (id: string) => { addTurn(id); return turns.ended(client, id); };
  return { state, turns, client, discover, turn, addTurn };
}

test("a-map-by-id-forgets-what-is-gone: a thousand agents come and go, the one still active keeps its cursor", async t => {
  const { state, turns, discover, turn } = await setup(t);
  for (let i = 0; i < GONE; i++) await turn(`gone-${i}`);
  await turn("active");
  await discover();
  assert.equal(turns.held().agents, GONE + 1, "an agent missing from a list that may predate it is kept");
  state.now += BACKSTOP_REFRESH_MS + 1;
  await discover();
  assert.deepEqual(turns.held(), { agents: 1, reads: 0 });
  const before = state.requests;
  assert.equal((await turn("active")).length, 2, "its next turn is read from its cursor");
  assert.equal(state.requests - before, 1, "in one request");
});

test("a-map-by-id-forgets-what-is-gone: a listed agent keeps its cursor however long it is idle", async t => {
  const { state, turns, discover, turn } = await setup(t);
  await turn("active");
  state.now += 24 * 60 * 60_000;
  await discover();
  assert.deepEqual(turns.held(), { agents: 1, reads: 0 });
});

test("a-map-by-id-forgets-what-is-gone: a turn's read goes once it is too old to use, though nobody reads that agent again", async t => {
  const { state, turns, discover, turn } = await setup(t);
  await turn("active");
  state.now += TURN_READ_KEEP_MS;
  await discover();
  assert.equal(turns.held().reads, 1, "still usable: kept");
  state.now += 1;
  await discover();
  assert.equal(turns.held().reads, 0, "discovery drops it");
  await turn("a"); state.now += TURN_READ_KEEP_MS + 1; await turn("b");
  assert.equal(turns.held().reads, 1, "and so does another agent's turn end, while the machine is too busy for discovery");
});

test("a-map-by-id-forgets-what-is-gone: an agent with a read under way is never dropped", async t => {
  const { state, turns, client, discover, turn, addTurn } = await setup(t);
  await turn("gone");
  let release!: () => void; state.hold = new Promise(resolve => { release = resolve; });
  addTurn("gone");
  const running = turns.ended(client, "gone");
  state.now += BACKSTOP_REFRESH_MS + 1;
  turns.forget(new Set());
  assert.equal(turns.held().agents, 1, "its read is still running");
  release(); state.hold = null;
  assert.equal((await running).length, 2);
  state.now += BACKSTOP_REFRESH_MS + 1;
  turns.forget(new Set());
  assert.deepEqual(turns.held(), { agents: 0, reads: 0 });
});
