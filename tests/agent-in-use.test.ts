import test from "node:test";
import assert from "node:assert/strict";
import { PaseoGateway, type Agent, type Daemon, type withDaemon } from "../server/daemon";
import { HistoryCache } from "../server/history-cache";
import { SessionGuard } from "../server/session-guard";
import { markInUse, ownTurn, OWN_USE_CALLS, OWN_USE_KINDS, recentlyUsed, sentTurn, USE_MARK_MS, workspaceActive } from "../server/agent-load";
import { QUEUE_KINDS } from "../shared/queue";
import { BATCH_PREFIX } from "../shared/legacy";
import { TURN_END_PREFIX, turnEndItemId } from "../server/turn-end";
import type { Batch, State } from "../shared/model";
import { clock, workspace } from "./fixtures";
import { tempDir } from "./support/store-temp-dir";

/**
 * A working agent is in use (invariant 1, `a-working-agent-is-in-use`). `recentlyUsed` read only the developer's last
 * message, so a main agent busy with its own work (cards, tasks, turns it asked for) counted as unused past the active
 * window and its repairs waited for the developer's Send ("You haven't messaged this agent lately"). The class: a
 * liveness rule that reads one proxy (the developer's message) for what it means (is the agent in use). Its own work
 * counts too; Follow-up's repair turns never do, so a forgotten agent can't keep itself in use. Invented data only.
 */
const DAY = 86_400_000;
const WINDOW = 3 * DAY;
const iso = (ms: number) => new Date(ms).toISOString();

test("in use: the developer's message, or the main agent's own use, inside the window", () => {
  const old = { lastUserMessageAt: iso(clock - 5 * DAY) };
  assert.equal(recentlyUsed(old, WINDOW, clock), false, "no message lately and nothing else: unused");
  assert.equal(recentlyUsed(old, WINDOW, clock, iso(clock - DAY)), true, "its own work a day ago: in use");
  assert.equal(recentlyUsed(old, WINDOW, clock, iso(clock - 4 * DAY)), false, "its own work past the window: unused");
  assert.equal(recentlyUsed({ lastUserMessageAt: null }, WINDOW, clock, "not a date"), false, "unreadable is not in use");
  // The polling scope reads the same: a workspace whose main agent works on its own stays active.
  assert.equal(workspaceActive([{ status: "closed", lastUserMessageAt: old.lastUserMessageAt } as never], { prs: [], mainUseAt: iso(clock - DAY) }, WINDOW, clock), true);
});

test("a mark is the main agent's, hourly at most, and never in a tracked workspace it doesn't lead", () => {
  const state: State = { version: 1, workspaces: [workspace({ id: "w-kiln", mainAgentId: "a-kiln", enable_tracking: true }), workspace({ id: "w-glaze", mainAgentId: "a-glaze", enable_tracking: true })] };
  assert.equal(markInUse(state, "a-helper", clock), false, "a contributor's work isn't its main agent's use");
  assert.equal(markInUse(state, "a-kiln", clock), true);
  assert.equal(state.workspaces[0]!.mainUseAt, iso(clock));
  assert.equal(state.workspaces[1]!.mainUseAt, undefined);
  assert.equal(markInUse(state, "a-kiln", clock + USE_MARK_MS - 1), false, "inside the hour: no write");
  assert.equal(markInUse(state, "a-kiln", clock + USE_MARK_MS), true);
});

test("a turn is the agent's own unless Follow-up's repair, recovery or bookkeeping started it", () => {
  const user = (text: string) => [{ type: "user_message", text }, { type: "assistant_message", text: "On it." }];
  assert.equal(ownTurn([{ type: "tool_call", name: "agent_message", callId: "paseo-agent-message:1" }]), true, "another agent's message");
  assert.equal(ownTurn([{ type: "tool_call", name: "heartbeat", callId: "paseo-system:1" }]), true, "a schedule it set");
  assert.equal(ownTurn(user("Rotate the kiln sensor keys before Friday.")), true, "the developer");
  assert.equal(ownTurn(user(`${BATCH_PREFIX} b-ember\n\nFix the conflict on acme/kiln#31.`)), false, "Follow-up's repair");
  assert.equal(ownTurn(user(`${TURN_END_PREFIX} sync the sidebar.`)), false, "the turn-end check");
  assert.equal(ownTurn(user("Silently complete this workspace's sidebar bookkeeping.")), false, "the Stop hook's bookkeeping");
  assert.equal(ownTurn(null), false, "unread: nothing is marked");
});

test("requested messages count; repairs, recoveries and task wakes never do", () => {
  assert.deepEqual([...OWN_USE_KINDS].sort(), QUEUE_KINDS.filter(k => k !== "repair" && k !== "recovery" && k !== "wake" && k !== "updates" && k !== "pr-repair" && k !== "waited").sort());
  for (const name of ["follow.show", "follow.obligation", "follow.sync", "follow.register-pr", "follow.wait-for-checks"]) assert.ok(OWN_USE_CALLS.has(name), name);
  assert.ok(!OWN_USE_CALLS.has("follow.acknowledge"), "acknowledging a repair is the repair's work");
});

test("observe: a main agent at work on its own is recent, so its repairs go out on their own", async t => {
  const dir = await tempDir(t, "follow-in-use-");
  const a = { id: "a-kiln", workspaceId: "w-kiln", provider: "claude", cwd: "/fixture", createdAt: iso(clock - 10 * DAY), status: "closed", activeTurn: undefined, labels: {}, lastUserMessageAt: iso(clock - 5 * DAY), pendingPermissions: [] } as unknown as Agent;
  const client = {
    fetchAgents: async () => ({ entries: [{ agent: structuredClone(a) }], pageInfo: { hasMore: false, nextCursor: null } }),
    fetchWorkspaces: async () => ({ entries: [{ id: "w-kiln", name: "Kiln alerts", projectId: "p" }], pageInfo: { hasMore: false, nextCursor: null } }),
    listProjects: async () => ({ projects: [] }),
    fetchAgent: async () => ({ agent: structuredClone(a) }),
  } as unknown as Daemon;
  const gateway = new PaseoGateway((async work => work(client)) as typeof withDaemon, new SessionGuard(dir), async () => false, HistoryCache.at(dir), () => clock);
  const w = workspace({ id: "w-kiln", mainAgentId: "a-kiln", enable_tracking: true });
  assert.equal((await gateway.observe(w)).mainRecent, false, "unused: no message lately, nothing of its own");
  assert.equal((await gateway.observe({ ...w, mainUseAt: iso(clock - 2 * 3_600_000) })).mainRecent, true, "a card two hours ago: in use");
});

test("a repair turn's own calls never mark it: Follow-up's message out with it is the turn", () => {
  const sent: Batch = { id: "b-ember", messageId: "m", attempts: 1, result: "", recipientAgentId: "a-kiln", contextPath: null, activityAt: null, acknowledgmentError: null, recoveryHandoffs: [],
    tasks: [{ key: "conflict:acme/kiln#31", kind: "conflict", target: "acme/kiln#31", title: "Fix the conflict", fingerprint: "f" }], state: "sent", createdAt: iso(clock - 60_000), sentAt: iso(clock - 30_000), settledAt: null };
  const state: State = { version: 1, workspaces: [workspace({ id: "w-kiln", mainAgentId: "a-kiln", enable_tracking: true, batches: [sent] })] };
  assert.equal(markInUse(state, "a-kiln", clock, { call: true }), false, "a call while the repair is out is the repair's");
  assert.equal(markInUse(state, "a-kiln", clock, { call: true, repairTurn: true }), false);
  state.workspaces[0]!.batches = [{ ...sent, state: "completed", settledAt: iso(clock) }];
  assert.equal(markInUse(state, "a-kiln", clock, { call: true, repairTurn: true }), false, "the rest of the repair's turn, after its acknowledgment, is still the repair's");
  assert.equal(markInUse(state, "a-kiln", clock, { call: true }), true, "a later turn's call is its own");
});

test("a turn-end check is Follow-up's bookkeeping: its message and the calls in its turn are never the agent's own use", () => {
  const check = { id: turnEndItemId("a-kiln", "t-7", "m-1"), kind: "message" as const };
  const asked = { id: "message:a-kiln:m-2", kind: "message" as const };
  const repair = { id: "repair:w-kiln:b-1", kind: "repair" as const };
  assert.equal(sentTurn([check]), "follow-up", "a turn-end check marks Follow-up's turn, never use");
  assert.equal(sentTurn([asked]), "own", "a message the agent asked for is its own use");
  assert.equal(sentTurn([repair]), "follow-up");
  assert.equal(sentTurn([check, asked]), "own", "an envelope with the agent's own message is its own");
});

test("a delivery confirmed late counts like one confirmed at once, and marks Follow-up's turn only while a turn runs", () => {
  const asked = { id: "message:a-kiln:m-2", kind: "message" as const };
  const repair = { id: "repair:w-kiln:b-1", kind: "repair" as const };
  assert.equal(sentTurn([asked], { recovered: true }), "own", "a requested message found in the chat later is still use");
  assert.equal(sentTurn([repair], { recovered: true, running: true }), "follow-up", "the repair's turn runs: its calls are the repair's");
  assert.equal(sentTurn([repair], { recovered: true, running: false }), null, "the repair's turn is over: the agent's next turn is its own");
});
