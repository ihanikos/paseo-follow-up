import { fileTempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { PaseoGateway, type Agent, type Daemon, type withDaemon } from "../server/daemon";
import { DaemonDirectory } from "../server/directory";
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

/** A Paseo that leaves background workspaces and their agents out of its plain lists. `old`: one that refuses `includeBackground`. */
function fake(workspaces: Row[], agents: Agent[], old = false) {
  const calls = { workspaces: [] as unknown[], agent: 0 };
  const hidden = (id: string | null | undefined) => workspaces.some(w => w.id === id && w.background);
  const page = <T>(entries: T[]) => ({ entries: structuredClone(entries), pageInfo: { hasMore: false, nextCursor: null } });
  const client = {
    getLastServerInfoMessage: () => ({ features: old ? {} : { backgroundWorkspaces: true } }),
    fetchWorkspaces: async (o: { filter?: { includeBackground?: boolean } }) => {
      calls.workspaces.push(o.filter ?? null);
      if (old && o.filter) throw new Error("Unrecognized key: includeBackground");
      return page(workspaces.filter(w => o.filter?.includeBackground || !w.background));
    },
    fetchAgents: async () => page(agents.filter(a => !a.archivedAt && !hidden(a.workspaceId)).map(agent => ({ agent }))),
    fetchAgent: async (id: string) => { calls.agent++; const found = agents.find(a => a.id === id); return found ? { agent: structuredClone(found) } : null; },
    listProjects: async () => ({ projects: [] }),
    fetchAgentTimeline: async () => ({ entries: [], startCursor: null, endCursor: null, hasOlder: false, hasNewer: false }),
    listProviderSubagents: async () => ({ subagents: [] }),
  } as unknown as Daemon;
  const connect = (async work => work(client)) as typeof withDaemon;
  const directory = new DaemonDirectory(connect, () => clock);
  const gateway = new PaseoGateway(connect, new SessionGuard(fileTempDir("follow-background-")), async () => false, new HistoryCache(null), () => clock, directory);
  return { calls, directory, gateway };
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

test("one Follow-up archived by mistake opens again on the next pass", async () => {
  const f = fake([plain, bot], [agent("bot", "w-bot")]);
  assert.deepEqual(await f.gateway.reopenable([{ ...followed, archived: true }]), ["w-bot"]);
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

test("it costs no second list, and one agent read until the directory reads again", async () => {
  const f = fake([plain, bot], [agent("bot", "w-bot")]);
  for (let tick = 0; tick < 5; tick++) { f.directory.tickStarted(); await f.gateway.observe(followed); }
  assert.deepEqual(f.calls.workspaces, [{ includeBackground: true }]);
  assert.equal(f.calls.agent, 1);
});

test("a Paseo without background workspaces is asked as before", async () => {
  const f = fake([plain], [agent("main", "w-plain")], true);
  assert.equal((await f.gateway.observe(workspace({ id: "w-plain", mainAgentId: "main" }))).archived, false);
  assert.deepEqual(f.calls.workspaces, [null]);
});
