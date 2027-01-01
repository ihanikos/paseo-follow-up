import { testStore, rm, tempDir, fileTempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { briefStep, pickBrief, type Brief } from "../shared/brief";
import { briefViolations } from "../shared/status-invariants";
import { wakeLabel, compareNeeds, displayReason, newEntry, nextAfter, quietFinish, reduce, replay, rowTitle, sectionRows, StaleSignOff, stateOf, type Entry, type InboxEvent, type InboxRow } from "../shared/inbox";
import { classify, fileSources, latestPrompt, type Sources } from "../server/inbox-classifier";
import { followUpEvents, Inbox, REVISION, type AgentInfo, type BriefHost, type Directory, type GuardPause } from "../server/inbox";
import { pr, snapshot, workspace } from "./fixtures";
import { daemonDirectory } from "../server/inbox-directory";
import { DaemonDirectory } from "../server/directory";
import type { Agent, Daemon, withDaemon } from "../server/daemon";
import { buildHome, homeCounts } from "../shared/home";

const T0 = "2026-11-08T10:00:00.000Z";
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString();
const run = (events: InboxEvent[], start: Entry = newEntry("a1")) => events.reduce((e, ev, i) => reduce(e, ev, at(i)), start);
const finished: InboxEvent = { type: "turn_end", outcome: "completed", detail: "Opened PR #815" };
const needs = (e: Entry) => e.needs?.reasons.map(r => r.reason).sort() ?? [];
const snoozed = (e: Entry) => reduce(reduce(e, finished, at(0)), { type: "snooze", until: at(600) }, at(1));

// Table 2.3, one test per row.
test("#1 a completed turn flags a quiet agent and adds to a flagged one", () => {
  const e = run([finished]);
  assert.equal(stateOf(e), "NEEDS"); assert.deepEqual(needs(e), ["finished"]);
  const more = run([{ type: "permission", requestId: "p1", detail: "Run migration?" }, finished]);
  assert.deepEqual(needs(more), ["finished", "permission"]);
  assert.equal(more.needs!.since, at(0), "since keeps the first unresolved event");
});
test("#1b a plain finish doesn't break a snooze", () => {
  const e = reduce(snoozed(newEntry("a1")), { ...finished, detail: "second" }, at(2));
  assert.equal(stateOf(e), "LATER");
  assert.equal(e.needs!.reasons[0].detail, "second", "the reason updates");
});
test("#2 a failed turn flags an error and breaks a snooze", () => {
  const e = reduce(snoozed(newEntry("a1")), { type: "turn_end", outcome: "failed", detail: "Provider overloaded (529)" }, at(2));
  assert.equal(stateOf(e), "NEEDS"); assert.deepEqual(needs(e), ["error", "finished"]);
  assert.equal(stateOf(reduce({ ...newEntry("a1"), goneAt: T0 }, { type: "turn_end", outcome: "failed", detail: "x" }, at(1))), "GONE");
});
test("#3 the developer's own interrupt changes nothing", () => {
  for (const start of [newEntry("a1"), run([finished])]) {
    const e = reduce(start, { type: "turn_end", outcome: "canceled", guard: null, detail: "" }, at(5));
    assert.deepEqual(e.needs, start.needs);
  }
});
test("#3b a cancel owned by Session Guard follows #7: attention flags, waiting doesn't", () => {
  assert.deepEqual(needs(run([{ type: "turn_end", outcome: "canceled", guard: "attention", detail: "Pick an account" }])), ["paused"]);
  assert.equal(stateOf(run([{ type: "turn_end", outcome: "canceled", guard: "waiting", detail: "" }])), "QUIET");
});
test("#4 a permission prompt flags and breaks a snooze", () => {
  const e = reduce(snoozed(newEntry("a1")), { type: "permission", requestId: "p1", detail: "Run migration 0042 on staging?" }, at(2));
  assert.equal(stateOf(e), "NEEDS");
  assert.equal(displayReason(e.needs)!.detail, "Run migration 0042 on staging?");
});
test("#5 answering the permission drops it; with nothing else left the agent is quiet (D1)", () => {
  const only = run([{ type: "permission", requestId: "p1", detail: "q" }, { type: "permission_resolved", requestId: "p1" }]);
  assert.equal(stateOf(only), "QUIET");
  const withFinish = run([finished, { type: "permission", requestId: "p1", detail: "q" }, { type: "permission_resolved", requestId: "p1" }]);
  assert.deepEqual(needs(withFinish), ["finished"]);
});
test("#6 a crash flags an error", () => assert.deepEqual(needs(run([{ type: "crash", detail: "Closed during a turn" }])), ["error"]));
test("#7 a Session Guard pause needing a decision flags once per pause", () => {
  const e = run([{ type: "paused", pauseId: "g1", detail: "Usage limit" }, { type: "sign_off" }, { type: "paused", pauseId: "g1", detail: "Usage limit" }]);
  assert.equal(stateOf(e), "QUIET", "the same pause never re-flags after sign-off");
  assert.deepEqual(needs(reduce(e, { type: "paused", pauseId: "g2", detail: "again" }, at(9))), ["paused"]);
});
test("#8 failed checks flag once per head SHA and stay quiet while a repair batch is out", () => {
  const ci = (sha: string, suppressed = false): InboxEvent => ({ type: "ci", dedupeKey: `r#1:${sha}:checks`, detail: "#1 lint", suppressed });
  const e = run([ci("a"), { type: "sign_off" }, ci("a")]);
  assert.equal(stateOf(e), "QUIET", "the same red CI never re-flags after sign-off");
  assert.deepEqual(needs(reduce(e, ci("b"), at(9))), ["ci"]);
  assert.equal(stateOf(run([ci("c", true)])), "QUIET");
});
test("#9 new review threads flag once per thread set", () => {
  const review: InboxEvent = { type: "review", dedupeKey: "r#1:threads:t1", detail: "1 thread on #1" };
  assert.equal(stateOf(run([review, { type: "sign_off" }, review])), "QUIET");
  assert.deepEqual(needs(run([review])), ["review"]);
});
test("#10 a merged PR flags at the lowest priority and wakes a 'until it merges' snooze", () => {
  const e = run([finished, { type: "pr_closed", dedupeKey: "r#1:MERGED", detail: "#1 merged", prKey: "r#1" }]);
  assert.equal(displayReason(e.needs)!.reason, "finished");
  const s = run([finished, { type: "snooze", until: "pr:r#1" }, { type: "pr_closed", dedupeKey: "r#1:MERGED", detail: "#1 merged", prKey: "r#1" }]);
  assert.equal(stateOf(s), "NEEDS");
});
test("#11 the developer's message clears flags and the snooze from any state", () => {
  for (const start of [run([finished]), snoozed(newEntry("a1"))]) {
    const e = reduce(start, { type: "message", from: "tom" }, at(30));
    assert.equal(stateOf(e), "QUIET"); assert.equal(e.lastTomMessageAt, at(30));
  }
});
test("#12 automation messages change nothing; their turn end flags as usual", () => {
  const e = run([finished, { type: "message", from: "automation" }]);
  assert.deepEqual(needs(e), ["finished"]);
  assert.equal(stateOf(run([{ type: "message", from: "automation" }, finished])), "NEEDS");
});
test("#13 sign-off clears what's flagged, records undo, and rejects a stale seq", () => {
  const flagged = run([finished]);
  const e = reduce(flagged, { type: "sign_off", seq: flagged.seq }, at(5));
  assert.equal(stateOf(e), "QUIET"); assert.ok(e.undo); assert.equal(e.signedOffAt, at(5));
  assert.throws(() => reduce(reduce(flagged, finished, at(6)), { type: "sign_off", seq: flagged.seq }, at(7)), StaleSignOff);
  assert.equal(stateOf(reduce(snoozed(newEntry("a1")), { type: "sign_off" }, at(5))), "QUIET", "from Later too");
});
test("#14 undo restores the exact record and its age; it expires after 24 h", () => {
  const flagged = run([finished, { type: "permission", requestId: "p", detail: "q" }]);
  const off = reduce(flagged, { type: "sign_off" }, at(10));
  const back = reduce(off, { type: "undo" }, at(11));
  assert.deepEqual(back.needs, flagged.needs);
  const late = reduce(off, { type: "undo" }, new Date(Date.parse(at(10)) + 25 * 3_600_000).toISOString());
  assert.equal(stateOf(late), "QUIET");
  const merged = reduce(reduce(off, { type: "crash", detail: "x" }, at(12)), { type: "undo" }, at(13));
  assert.deepEqual(needs(merged), ["error", "finished", "permission"], "undo after a newer flag keeps both");
  assert.equal(merged.needs!.since, flagged.needs!.since);
});
test("#15 snooze moves Needs you to Later; a quiet agent can't be snoozed", () => {
  assert.equal(stateOf(snoozed(newEntry("a1"))), "LATER");
  assert.equal(stateOf(reduce(newEntry("a1"), { type: "snooze", until: at(60) }, at(0))), "QUIET");
});
test("#15b Later records an undo that puts back the snooze it replaced (bug: Later had no Undo)", () => {
  const flagged = run([finished]);
  const later = reduce(flagged, { type: "snooze", until: at(600) }, at(5));
  assert.equal(later.undo?.kind, "snooze");
  const back = reduce(later, { type: "undo" }, at(6));
  assert.equal(stateOf(back), "NEEDS", "undo of a first Later brings the row back to Needs you");
  assert.deepEqual(back.needs, flagged.needs); assert.equal(back.signedOffAt, null); assert.equal(back.undo, null);
  const moved = reduce(reduce(later, { type: "snooze", until: at(900) }, at(7)), { type: "undo" }, at(8));
  assert.equal(moved.snooze?.until, at(600), "undo of a changed time restores the earlier time");
  const woke = reduce(reduce(later, { type: "crash", detail: "x" }, at(7)), { type: "undo" }, at(8));
  assert.equal(woke.snooze, null, "a flag that broke the snooze since stays broken: undo changes nothing");
  const off = reduce(reduce(later, { type: "sign_off" }, at(7)), { type: "undo" }, at(8));
  assert.equal(stateOf(off), "LATER", "sign-off after Later: undo restores the Later row");
  assert.equal(reduce(newEntry("a1"), { type: "snooze", until: at(60) }, at(0)).undo, null, "a quiet agent records nothing");
});
test("a Later reads back the way it was picked: tomorrow says tomorrow, not the weekday", () => {
  const now = new Date(2026, 10, 10, 15, 0).getTime();
  assert.equal(wakeLabel({ until: new Date(2026, 10, 11, 9, 0).toISOString(), at: T0 }, now), "tomorrow 09:00");
  assert.equal(wakeLabel({ until: new Date(2026, 10, 10, 18, 0).toISOString(), at: T0 }, now), "18:00");
  assert.match(wakeLabel({ until: new Date(2026, 10, 13, 9, 0).toISOString(), at: T0 }, now), /^\w{3} 09:00$/);
});
test("#15c Bring back now ends a Later early, with the flag's original age; a quiet or flagged row is unchanged", () => {
  const later = snoozed(newEntry("a1"));
  const back = reduce(later, { type: "unsnooze" }, at(5));
  assert.equal(stateOf(back), "NEEDS"); assert.equal(back.needs!.since, at(0)); assert.ok(back.seq > later.seq);
  const flagged = run([finished]);
  assert.deepEqual(reduce(flagged, { type: "unsnooze" }, at(5)), flagged, "not snoozed: nothing to do");
  assert.equal(stateOf(reduce(newEntry("a1"), { type: "unsnooze" }, at(5))), "QUIET");
});
test("Bring back now through the daemon: inbox_act unsnooze", async () => {
  const { inbox, done } = await service([agent({ id: "main" })]);
  await mark(inbox);
  await inbox.turnEnded({ id: "main", workspaceId: "w1", parentAgentId: null }, { kind: "completed" }, "t1");
  await inbox.act({ action: "snooze", agentIds: ["main"], until: "next-event" });
  assert.equal(stateOf((await inbox.store.snapshot()).entries.main), "LATER");
  await inbox.act({ action: "unsnooze", agentIds: ["main"] });
  assert.equal(stateOf((await inbox.store.snapshot()).entries.main), "NEEDS");
  await done();
});
test("#16 an expired snooze comes back with its original age; 'next event' wakes on any flag", () => {
  const e = snoozed(newEntry("a1"));
  assert.equal(stateOf(reduce(e, { type: "tick" }, at(599))), "LATER");
  const woke = reduce(e, { type: "tick" }, at(600));
  assert.equal(stateOf(woke), "NEEDS"); assert.equal(woke.needs!.since, at(0));
  const next = run([finished, { type: "snooze", until: "next-event" }, finished]);
  assert.equal(stateOf(next), "NEEDS");
});
test("#17 opening, reading and Paseo marking it read change nothing", () => {
  const flagged = run([finished]);
  const e = reduce(flagged, { type: "open" }, at(9));
  assert.deepEqual(e, flagged); assert.equal(e.seq, flagged.seq);
});
test("#18 archive hides the agent; unarchive within 7 days restores it", () => {
  const gone = reduce(run([finished]), { type: "archive" }, at(5));
  assert.equal(stateOf(gone), "GONE");
  assert.equal(stateOf(reduce(gone, { type: "unarchive" }, at(60))), "NEEDS");
  assert.equal(stateOf(reduce(gone, { type: "unarchive" }, new Date(Date.parse(at(5)) + 8 * 86_400_000).toISOString())), "GONE");
});

// Stubbed daemon for the service-level rows (#19, #20, D3, D4).
function fake(agents: AgentInfo[], tails: Record<string, unknown[]> = {}, pauses: GuardPause[] | null = null) {
  const cleared: string[][] = [];
  const directory: Directory = {
    async agents() { return agents; },
    async workspaces() { return [{ id: "w1", name: "TKT-2056 Export to CSV" }, { id: "w2", name: "Cleanup orchestrator" }]; },
    async agent(id) { return agents.find(a => a.id === id) ?? null; },
    async tail(id) { return tails[id] ?? []; },
    async clearAttention(ids) { cleared.push(ids); },
  };
  const none: Sources = { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false };
  return { directory, none, cleared, pauses };
}
const agent = (patch: Partial<AgentInfo> & { id: string }): AgentInfo => ({ workspaceId: "w1", parentAgentId: null, title: "Main", status: "idle", archivedAt: null, updatedAt: T0, lastUserMessageAt: null, requiresAttention: false, attentionReason: null, ...patch });
async function service(agents: AgentInfo[], options: { directory?: Partial<Directory>; briefs?: BriefHost; tails?: Record<string, unknown[]>; sources?: Partial<Sources>; pauses?: GuardPause[]; now?: () => number; enable_inbox?: boolean; dir?: string; commandPending?: () => Promise<boolean> } = {}) {
  const dir = options.dir ?? fileTempDir("inbox-");
  const f = fake(agents, options.tails, options.pauses ?? null);
  const inbox = testStore(Inbox, dir, { enabled: async () => ({ enable_inbox: options.enable_inbox ?? true, enable_inbox_pr_closed: true }), directory: { ...f.directory, ...options.directory }, briefs: options.briefs, commandPending: options.commandPending, sources: { ...f.none, ...options.sources }, guard: async () => options.pauses ?? null, graceMs: 5, now: options.now ?? (() => Date.parse(at(1))) });
  return { inbox, cleared: f.cleared, done: () => rm(dir, { recursive: true, force: true }) };
}
const mark = async (inbox: Inbox) => inbox.store.mutate(s => { s.importedAt = T0; s.lastSeen = at(1); s.primedAt = T0; s.notifiedAt = T0; });

test("#19 a subagent's permission and error flag its parent; its finish doesn't", async () => {
  const { inbox, done } = await service([agent({ id: "main" }), agent({ id: "sub", parentAgentId: "main", title: "Reviewer" })]);
  await mark(inbox);
  const sub = { id: "sub", workspaceId: "w1", parentAgentId: "main" };
  await inbox.turnEnded(sub, { kind: "completed" }, "t1");
  assert.equal((await inbox.store.snapshot()).entries.main, undefined);
  await inbox.permissionRequested(sub, { id: "p1", title: "Run migration?" });
  const s = await inbox.store.snapshot();
  assert.match(displayReason(s.entries.main.needs)!.detail, /^Subagent asks/);
  assert.equal(s.entries.sub, undefined, "a subagent never gets its own row");
  await done();
});
test("#20 a turn that ended while the worker was down flags on start", async () => {
  // Both agents' updatedAt moved when the daemon came back; only a1 finished (Paseo marked it unread) after lastSeen.
  const unread = { requiresAttention: true, attentionReason: "finished" };
  const { inbox, done } = await service([agent({ id: "a1", updatedAt: at(39), ...unread, attentionTimestamp: at(30) }), agent({ id: "a2", updatedAt: at(39), ...unread, attentionTimestamp: at(0) }), agent({ id: "a3", updatedAt: at(39) })], { now: () => Date.parse(at(40)) });
  await mark(inbox);
  await inbox.start();
  const s = await inbox.store.snapshot();
  assert.equal(stateOf(s.entries.a1), "NEEDS"); assert.match(displayReason(s.entries.a1.needs)!.detail, /offline/);
  assert.equal(s.entries.a1.needs!.since, at(30), "the flag dates from the finish, not the restart");
  assert.equal(s.entries.a2, undefined, "activity before the worker stopped isn't news");
  assert.equal(s.entries.a3, undefined, "a bumped updatedAt alone isn't a finish");
  await done();
});
test("D3: a delegated agent's finish doesn't flag until the developer writes to it", async () => {
  const agents = [agent({ id: "orch", workspaceId: "w2" }), agent({ id: "del", parentAgentId: "orch" })];
  const { inbox, done } = await service(agents, { tails: { del: [{ type: "user_message", text: "please also add tests" }] } });
  await mark(inbox);
  const del = { id: "del", workspaceId: "w1", parentAgentId: "orch" };
  await inbox.turnEnded(del, { kind: "completed" }, "t1");
  assert.equal(stateOf((await inbox.store.snapshot()).entries.del), "QUIET");
  await inbox.permissionRequested(del, { id: "p", title: "Push?" });
  assert.equal(stateOf((await inbox.store.snapshot()).entries.del), "NEEDS", "permissions still flag the developer");
  await inbox.turnStarted(del);
  await inbox.turnEnded(del, { kind: "completed" }, "t2");
  assert.deepEqual(needs((await inbox.store.snapshot()).entries.del), ["finished"], "once the developer writes, it's theirs");
  await done();
});
// The same local daemon API on each host. A missing id can be absent, unlisted but local, or a failed read.
const raw = (id: string, ws: string, labels: Record<string, string> = {}): Agent => ({
  id, workspaceId: ws, status: "idle", activeTurn: null, labels, pendingPermissions: [], lastUserMessageAt: null,
  createdAt: T0, updatedAt: T0, provider: "claude", cwd: "/fixture", title: id,
});
async function makeInbox(host: string | null, rows: { agent: Agent }[], lookup: (id: string) => Agent | null = () => null) {
  const reads: string[] = [];
  const client = {
    fetchAgents: async () => ({ entries: rows, pageInfo: { hasMore: false } }),
    fetchWorkspaces: async () => ({ entries: rows.map(({ agent }) => ({ id: agent.workspaceId, name: agent.workspaceId })), pageInfo: { hasMore: false } }),
    listProjects: async () => ({ projects: [] }),
    fetchAgent: async (id: string) => { reads.push(id); return { agent: lookup(id) }; },
  } as unknown as Daemon;
  const connect: typeof withDaemon = async work => work(client);
  const directory = daemonDirectory(new DaemonDirectory(connect), connect);
  const projected = await directory.agents();
  const result = await service(projected, { directory: { agents: directory.agents, agent: directory.agent, workspaces: directory.workspaces, serverId: async () => host } });
  await mark(result.inbox);
  return { ...result, projected, reads };
}
const childEvent = { id: "child", workspaceId: "workspace-b", parentAgentId: "parent" };
const remoteLabels = { "paseo.parent-agent-id": "parent", "paseo.parent-server-id": "host-a" };
const childNeeds = (rows: InboxRow[]) => {
  const w = workspace({ id: childEvent.workspaceId, mainAgentId: childEvent.id, prs: [] });
  return homeCounts(buildHome({ rows, tracked: [w], paseo: [{ id: w.id, name: w.title, project: "acme", activityAt: null }], now: Date.parse(at(1)) })).needs;
};
test("D3 sibling workspaces: an unmessaged child finish stays quiet with local or remote parent", async t => {
  for (const parent of ["local", "remote"] as const) await t.test(parent, async () => {
    const parentId = "orch";
    const childId = `child-${parent}`;
    const parentServerId = "foreign-host";
    const rows = [
      ...(parent === "local" ? [{ agent: raw(parentId, "parent-workspace") }] : []),
      { agent: raw(childId, "child-workspace", { "paseo.parent-agent-id": parentId,
        ...(parent === "remote" ? { "paseo.parent-server-id": parentServerId } : {}) }) },
    ];
    const { inbox, done, projected } = await makeInbox("child-host", rows);
    try {
      const child = projected.find(a => a.id === childId)!;
      await inbox.turnEnded(child, { kind: "completed" }, "routine");
      const saved = (await inbox.store.snapshot()).entries[childId] ?? newEntry(childId);
      await inbox.permissionRequested(child, { id: "permission", title: "Run migration?" });
      assert.ok(needs((await inbox.store.snapshot()).entries[childId]).includes("permission"));
      assert.deepEqual(needs(saved), [], "routine finish must stay quiet");
    } finally { await done(); }
  });
});
test("D3 separate hosts: each inbox projects only its own workspace agents", async t => {
  const finishAndNeedsRows = async (host: string, inbox: Inbox) => {
    const listing = await inbox.list();
    return sectionRows(listing.rows, "needs", Date.parse(at(1))).map(row => `${host}:${row.agentId}`);
  };
  await t.test("same host, separate workspaces", async () => {
    const { inbox, done, projected } = await makeInbox("host-a", [
      { agent: raw("parent", "workspace-a") },
      { agent: raw("child", "workspace-b", { "paseo.parent-agent-id": "parent" }) },
    ]);
    try {
      await inbox.turnEnded(projected.find(a => a.id === "child")!, { kind: "completed" }, "routine");
      assert.deepEqual(await finishAndNeedsRows("host-a", inbox), []);
      assert.equal(childNeeds((await inbox.list()).rows), 0);
    } finally { await done(); }
  });
  await t.test("parent host A and child host B", async () => {
    const a = await makeInbox("host-a", [{ agent: raw("parent", "workspace-a") }]);
    const b = await makeInbox("host-b", [{ agent: raw("child", "workspace-b", remoteLabels) }]);
    try {
      // The lifecycle hook has a parent id but no labels.
      await b.inbox.turnEnded(childEvent, { kind: "completed" }, "routine");
      const savedA = await finishAndNeedsRows("host-a", a.inbox);
      const savedB = await finishAndNeedsRows("host-b", b.inbox);
      const combined = [...savedA, ...savedB];
      assert.equal(childNeeds((await b.inbox.list()).rows), 0);
      await b.inbox.permissionRequested(childEvent, { id: "permission", title: "Run migration?" });
      assert.ok((await finishAndNeedsRows("host-b", b.inbox)).includes("host-b:child"), "permission is visible on B");
      const { rows } = await b.inbox.list();
      assert.equal(rows[0].delegatedFrom, "parent");
      assert.equal(childNeeds(rows), 1);
      await b.inbox.refreshDirectory();
      assert.deepEqual(b.reads, ["parent"], "only one local metadata lookup across refreshes");
      assert.deepEqual(a.reads, []);
      assert.deepEqual(await finishAndNeedsRows("host-a", a.inbox), [], "B attention does not leak to A");
      assert.deepEqual(savedA, [], "remote parent has no child record");
      assert.deepEqual(savedB, [], "routine child finish stays quiet");
      assert.deepEqual(combined, [], "combined Needs You rows preserve host identity");
    } finally { await a.done(); await b.done(); }
  });
});
test("D3: an unknown parent stays independent without confirmed foreign identity", async t => {
  for (const [name, host, labels, parentId, fails] of [
    ["lookup failed", "host-b", remoteLabels, "parent", true],
    ["unknown local host", null, remoteLabels, "parent", false],
    ["same host", "host-a", remoteLabels, "parent", false],
    ["no host label", "host-b", { "paseo.parent-agent-id": "parent" }, "parent", false],
    ["stale parent id", "host-b", remoteLabels, "new-parent", false],
    ["self parent", "host-b", { ...remoteLabels, "paseo.parent-agent-id": "child" }, "child", false],
  ] as const) await t.test(name, async () => {
    const child = { ...raw("child", "workspace-b", labels), parentAgentId: parentId };
    const { inbox, done } = await makeInbox(host, [{ agent: child }], () => { if (fails) throw new Error("Unavailable"); return null; });
    try {
      await inbox.turnEnded({ ...childEvent, parentAgentId: parentId }, { kind: "completed" }, "routine");
      const { rows } = await inbox.list();
      assert.equal(rows[0].delegatedFrom, null);
      assert.deepEqual(needs((await inbox.store.snapshot()).entries.child), ["finished"]);
    } finally { await done(); }
  });
});
test("D3: an unlisted local parent beats a stale foreign label on turns and in the list", async () => {
  const child = raw("child", "workspace-b", remoteLabels);
  const parent = raw("parent", "workspace-b");
  const { inbox, done } = await makeInbox("host-b", [{ agent: child }], () => parent);
  try {
    await inbox.turnEnded(childEvent, { kind: "failed", error: { message: "Compile failed" } }, "failed");
    const { entries } = await inbox.store.snapshot();
    assert.equal(entries.child, undefined);
    assert.deepEqual(needs(entries.parent), ["error"]);
    assert.deepEqual((await inbox.list()).rows.map(r => r.agentId), ["parent"]);
  } finally { await done(); }
});
// Paseo answers a parent lookup only when the test says so. The held timer stands in for the worker's own sockets.
async function slowParents(children: Agent[], answer: (id: string) => Promise<Agent | null>, parentMs = 40, options: { pauses?: GuardPause[]; now?: () => number; briefs?: BriefHost; shared?: (directory: DaemonDirectory) => void } = {}) {
  const reads: string[] = []; const running = { now: 0, most: 0 };
  const client = {
    fetchAgents: async () => ({ entries: children.map(agent => ({ agent })), pageInfo: { hasMore: false } }),
    fetchWorkspaces: async () => ({ entries: [], pageInfo: { hasMore: false } }), listProjects: async () => ({ projects: [] }),
    fetchAgent: async (id: string) => {
      reads.push(id); running.most = Math.max(running.most, ++running.now);
      try { const agent = await answer(id); return agent && { agent }; } finally { running.now--; }
    },
  } as unknown as Daemon;
  const connect: typeof withDaemon = async work => work(client);
  const shared = new DaemonDirectory(connect), directory = daemonDirectory(shared, connect, undefined, options.now, parentMs);
  options.shared?.(shared);
  const result = await service(await directory.agents(), { ...options, directory: { ...directory, serverId: async () => "host-b", tail: async () => [], turnItems: async () => [], turnStart: async () => [] } });
  await mark(result.inbox);
  const held = setInterval(() => {}, 1_000);
  return { ...result, reads, running, done: async () => { clearInterval(held); await result.done(); } };
}
const launched = (id: string, parentId: string): Agent => raw(id, `ws-${id}`, { "paseo.parent-agent-id": parentId, "paseo.parent-server-id": "host-a" });
const never = () => new Promise<null>(() => {});
test("D3: a helper parent is looked up once across refreshes and turns", async () => {
  const helper = { ...raw("parent", "helpers"), background: true };
  const { inbox, reads, done } = await slowParents([launched("child", "parent"), launched("other", "gone")], async id => id === "parent" ? helper : null);
  try {
    for (let i = 0; i < 3; i++) await inbox.refreshDirectory();
    await inbox.turnEnded({ id: "child", workspaceId: "ws-child", parentAgentId: "parent" }, { kind: "completed" }, "routine");
    assert.deepEqual(reads.toSorted(), ["gone", "parent"]);
    assert.equal((await inbox.store.snapshot()).entries.child?.needs ?? null, null, "its finish is the helper's to report");
  } finally { await done(); }
});
test("D3: an alert arrives while its parent's lookup hangs, and Paseo is asked once", async () => {
  const { inbox, reads, done } = await slowParents([launched("child", "parent")], never);
  try {
    const child = { id: "child", workspaceId: "ws-child", parentAgentId: "parent" };
    await inbox.turnEnded(child, { kind: "failed", error: { message: "Compile failed" } }, "failed");
    await inbox.permissionRequested(child, { id: "p", title: "Push?" });
    await inbox.refreshDirectory();
    const { rows } = await inbox.list();
    assert.deepEqual(rows.map(r => r.agentId), ["child"]);
    assert.deepEqual(needs((await inbox.store.snapshot()).entries.child), ["error", "permission"]);
    assert.deepEqual(reads, ["parent"]);
  } finally { await done(); }
});
test("D3: a parent whose lookup hangs is asked again once that request failed, and its late answer counts", async t => {
  for (const [name, end, asked] of [["failed", (_: (a: Agent) => void, no: (e: Error) => void) => no(new Error("Request timed out")), 2], ["answered late", (yes: (a: Agent) => void) => yes({ ...raw("parent", "helpers"), background: true }), 1]] as const) await t.test(name, async () => {
    let over = () => {}, reads = 0;
    const client = { fetchAgents: async () => ({ entries: [], pageInfo: { hasMore: false } }), fetchWorkspaces: async () => ({ entries: [], pageInfo: { hasMore: false } }), listProjects: async () => ({ projects: [] }),
      fetchAgent: () => ++reads > 1 ? Promise.resolve({ agent: { ...raw("parent", "helpers"), background: true } }) : new Promise((yes, no) => { over = () => end(agent => yes({ agent }), no); }) } as unknown as Daemon;
    const connect: typeof withDaemon = async work => work(client), held = setInterval(() => {}, 1_000);
    try {
      const directory = daemonDirectory(new DaemonDirectory(connect), connect, undefined, undefined, 20);
      for (let i = 0; i < 2; i++) await assert.rejects(directory.agent("parent", "parent"), /in time/);
      assert.equal(reads, 1, "no second request beside one that is still out");
      over(); await new Promise(resolve => setImmediate(resolve));
      assert.equal((await directory.agent("parent", "parent"))?.id, "parent");
      assert.equal(reads, asked);
    } finally { clearInterval(held); }
  });
});
test("D3: many hung parents are asked a few at a time, and every child keeps its row", async () => {
  const children = Array.from({ length: 20 }, (_, i) => launched(`child-${i}`, `parent-${i}`));
  const { inbox, reads, running, done } = await slowParents([...children, launched("quiet", "answers")], id => id === "answers" ? Promise.resolve(null) : never());
  try {
    await inbox.store.mutate(s => { for (const { id } of children) s.entries[id] = reduce(newEntry(id), { type: "crash", detail: "Failed" }, at(1)); s.entries.quiet = reduce(newEntry("quiet"), { type: "crash", detail: "Failed" }, at(1)); });
    await inbox.refreshDirectory();
    const { rows } = await inbox.list();
    assert.equal(rows.length, 21);
    assert.equal(rows.find(r => r.agentId === "quiet")!.delegatedFrom, "answers", "a hung parent never holds back one that answers");
    const asked = reads.length;
    await inbox.start();
    await inbox.refreshDirectory();
    assert.equal(asked, 21);
    assert.equal(reads.length, asked, "a hung lookup is shared, not asked again");
  } finally { await done(); }
  const slow = await slowParents(children, () => new Promise(r => setTimeout(r, 2, null)), 5_000);
  try {
    await slow.inbox.refreshDirectory();
    assert.equal(slow.reads.length, 20);
    assert.ok(slow.running.most > 1 && slow.running.most <= 8, `${slow.running.most} at once`);
  } finally { await slow.done(); }
});
test("D3: a refresh starts no parent work for agents without a parent", async () => {
  const started = async (count: number) => {
    const { inbox, reads, done } = await slowParents(Array.from({ length: count }, (_, i) => raw(`agent-${i}`, `ws-${i}`)), never);
    let promises = 0;
    const hook = createHook({ init: (_id, type) => { if (type === "PROMISE") promises++; } });
    try {
      await inbox.refreshDirectory(); // the first one also warms what later ones reuse
      hook.enable(); await inbox.refreshDirectory(); hook.disable();
      assert.equal(reads.length, 0, "no parent is looked up");
      return promises;
    } finally { hook.disable(); await done(); }
  };
  assert.equal(await started(200), await started(2), "the number of agents without a parent adds nothing");
});
test("D3: a refresh looks up no parent for an archived child", async () => {
  const { inbox, reads, done } = await slowParents([{ ...launched("old", "gone"), archivedAt: at(0) }, launched("child", "away")], async () => null);
  try {
    await inbox.refreshDirectory();
    assert.deepEqual(reads, ["away"], "only the live child's parent is looked up");
  } finally { await done(); }
});
test("D3: a refresh stops asking about parents that hang, keeps what it knew, and the next one asks about the rest", async () => {
  let hangs = false, now = Date.parse(T0), directory: DaemonDirectory | null = null;
  const children = Array.from({ length: 40 }, (_, i) => launched(`child-${i}`, `parent-${i}`));
  const { inbox, reads, done } = await slowParents(children, () => hangs ? never() : Promise.resolve(null), 200, { now: () => now, shared: d => { directory = d; } });
  try {
    await inbox.store.mutate(s => { for (const { id } of children) s.entries[id] = reduce(newEntry(id), { type: "crash", detail: "Failed" }, at(1)); });
    const from = async () => { await inbox.refreshDirectory(); return (await inbox.list()).rows.filter(r => r.delegatedFrom).length; };
    assert.equal(await from(), 40, "every parent answered: all on another host");
    hangs = true; reads.length = 0; inbox.parentsMs = 150;
    now += 600_000; // the answers are forgotten after ten minutes
    await directory!.read({ fresh: true });
    assert.equal(await from(), 32, "the eight it asked about stand on their own, the rest keep what the last refresh knew");
    assert.equal(reads.length, 8);
    await from();
    assert.deepEqual([reads.length, new Set(reads).size], [16, 16], "a hung parent is not asked again, and the next eight are");
  } finally { await done(); }
});
test("D3: an alert raised before its parent answered stays when the parent turns out to be local", async () => {
  const child = { ...launched("child", "parent"), workspaceId: "shared" };
  let answer!: (parent: Agent) => void;
  const parent = new Promise<Agent>(resolve => { answer = resolve; });
  const { inbox, done } = await slowParents([child], () => parent);
  try {
    await inbox.turnEnded({ id: "child", workspaceId: "shared", parentAgentId: "parent" }, { kind: "failed", error: { message: "Compile failed" } }, "failed");
    answer(raw("parent", "shared"));
    await parent;
    await inbox.refreshDirectory();
    const { rows } = await inbox.list();
    assert.deepEqual(rows.map(r => [r.agentId, r.delegatedFrom, r.needs?.reasons[0].reason]), [["child", "parent", "error"]]);
  } finally { await done(); }
});
/** A clock that moves with each read, as between two real turns. */
const ticking = () => { let now = Date.parse(at(1)); return () => now++; };
// The child's alert is recorded while its parent's lookup hangs; then the parent turns out to share its workspace.
async function lateParent(raise: (inbox: Inbox, child: { id: string; workspaceId: string; parentAgentId: string }) => Promise<void>, options: { child?: Partial<Agent>; pauses?: GuardPause[]; now?: () => number; briefs?: BriefHost } = {}) {
  const event = { id: "child", workspaceId: "shared", parentAgentId: "parent" };
  let answer!: (parent: Agent) => void;
  const parent = new Promise<Agent>(resolve => { answer = resolve; });
  const child = { ...launched("child", "parent"), workspaceId: "shared", ...options.child } as Agent;
  const result = await slowParents([child], () => parent, 40, options);
  await raise(result.inbox, event);
  answer(raw("parent", "shared"));
  await parent;
  await result.inbox.refreshDirectory();
  const rows = async () => (await result.inbox.list()).rows.map(r => [r.agentId, ...r.needs?.reasons.map(x => x.reason) ?? []]);
  return { ...result, event, child, rows };
}
const failure = { kind: "failed", error: { message: "Compile failed" } } as const;
// The start reads the chat and who wrote the prompt before its last write, so the end of a short turn can come first.
test("D3: a child that holds an alert of its own keeps what its next turn raises, whether that ends before or after its start is done", async t => {
  const ask = { at: 0, turnId: "t1", call: { kind: "action", ask: "Confirm the staging deployment" } };
  const limit = { kind: "failed", error: { message: "You've hit your session limit · resets 3pm" } } as const;
  for (const old of ["failure", "ask", "nothing"] as const) for (const parent of ["archived, then back", "archived still", "unknown, then back"] as const) for (const from of ["the developer", "another agent"]) for (const ends of ["before", "after"])
    if (old !== "nothing" || parent === "archived, then back") await t.test(`an old ${old}, its parent ${parent}, a turn from ${from} that ends ${ends} its start is done`, async () => {
      for (const outcome of [failure, limit, { kind: "completed" }] as const) {
        const main = agent({ id: "main" }), child = agent({ id: "child", parentAgentId: "main", provider: "claude" } as Partial<AgentInfo> & { id: string });
        let known = true, read = () => {}, asks = () => {}, says: unknown = null; const reading = new Promise<void>(resolve => { read = resolve; }), asked = new Promise<void>(resolve => { asks = resolve; });
        const { inbox, rows, done } = await unlisted([main, child], { now: ticking(), briefs: { sink: async () => {}, pr: async () => null, call: async () => says } as unknown as BriefHost,
          directory: { agent: async id => { if (id === "main" && !known) throw new Error("No answer"); return id === "main" ? main : child; },
            turnStart: async () => { asks(); await reading; return from === "the developer" ? [{ type: "user_message", text: "Try it again" }] : []; } } });
        try {
          if (parent.startsWith("archived")) main.archivedAt = at(1); else known = false;
          if (old !== "nothing") { says = old === "ask" ? ask : null; await inbox.turnEnded(child, old === "ask" ? { kind: "completed" } : failure, "t1"); says = null; assert.ok((await inbox.store.snapshot()).entries.child!.needs); }
          if (parent.endsWith("back")) { main.archivedAt = null; known = true; }
          const start = inbox.turnStarted(child, "t2"); await Promise.race([start, asked]);
          if (ends === "after") { read(); await start; }
          await inbox.turnEnded(child, outcome, "t2");
          read(); await start;
          const { entries } = await inbox.store.snapshot(), failed = ["child", "main"].filter(id => entries[id]?.needs?.reasons.some(r => r.reason === "error"));
          // Its parent takes the failure once the child holds nothing: from the start, or since its start cleared it.
          const own = parent === "archived still" || old === "ask" || old === "failure" && ends === "before";
          assert.deepEqual(failed, outcome.kind === "completed" || outcome === limit && own ? [] : [own ? "child" : "main"], `${outcome === limit ? "a usage limit" : outcome.kind}: ${JSON.stringify(await rows())}`);
          if (outcome === limit && own) assert.equal(entries.child!.quota?.provider, "claude");
          if (old === "ask" && outcome !== failure) assert.ok(needs(entries.child!).includes("finished"), "its ask stays"); // a failure's card replaces it
          if (outcome === failure && own) assert.equal(entries.child!.brief?.state, "open");
        } finally { await done(); }
      }
    });
});
test("D3: a child that holds an alert of its own keeps the ask of a turn that ends before its start is done, and its agent is told of no older one", async () => {
  const main = agent({ id: "main", archivedAt: at(1) }), child = agent({ id: "child", parentAgentId: "main" }), notes: string[][] = [];
  let now = Date.parse(at(1)), read = () => {}, asks = () => {}, says: unknown = null; const reading = new Promise<void>(resolve => { read = resolve; }), asked = new Promise<void>(resolve => { asks = resolve; });
  const { inbox, done } = await unlisted([main, child], { now: () => now, briefs: { sink: async () => {}, pr: async () => null, call: async () => says, replied: async (_id: string, ids: string[]) => { notes.push(ids); } } as unknown as BriefHost,
    directory: { turnStart: async () => { asks(); await reading; return [{ type: "user_message", text: "Try it again" }]; } } });
  try {
    await inbox.turnEnded(child, failure, "t1"); main.archivedAt = null; now++; // the whole next turn in one millisecond
    const start = inbox.turnStarted(child, "t2"); await asked;
    says = { at: 0, turnId: "t2", call: { kind: "action", ask: "Confirm the staging deployment" } };
    await inbox.turnEnded(child, { kind: "completed" }, "t2"); notes.length = 0;
    read(); await start;
    const e = (await inbox.store.snapshot()).entries.child!;
    assert.deepEqual([needs(e), e.brief?.ask, e.brief?.state, notes], [["finished"], "Confirm the staging deployment", "open", []]);
  } finally { await done(); }
});
test("D3: what a turn raised in the millisecond it started is its own", () => {
  const failed = reduce(newEntry("a1"), { type: "turn_end", outcome: "failed", detail: "Compile failed" }, at(2)), limited = reduce(newEntry("a1"), { type: "turn_end", outcome: "canceled", guard: "waiting", detail: "", quota: { provider: "claude", resetsAt: null } }, at(2));
  for (const from of ["tom", "automation"] as const) for (const [since, left] of [[at(2), true], [at(3), false]] as const) {
    assert.deepEqual(needs(reduce(failed, { type: "message", from, since }, at(4))), left ? ["error"] : []);
    assert.equal(!!reduce(limited, { type: "message", from, since }, at(4)).quota, left);
  }
});
test("D3: a developer's message keeps what its turn raised beside an open ask, and is done only with the facts from before it", () => {
  const ask = reduce(newEntry("a1"), { type: "crash", detail: "Compile failed" }, at(2)), brief = { state: "open", kind: "action", source: "follow-up" } as unknown as Brief;
  for (const [since, left] of [[at(2), ["error"]], [at(3), []]] as const) assert.deepEqual(needs(reduce({ ...ask, brief }, { type: "message", from: "tom", since }, at(4))), left);
  const red = reduce(newEntry("a1"), { type: "ci", dedupeKey: "acme/app#1:abc:checks", detail: "Lint" }, at(2));
  for (const [since, left, done] of [[at(2), ["ci"], false], [at(3), [], true]] as const) {
    const e = reduce(red, { type: "message", from: "tom", since }, at(4));
    assert.deepEqual([needs(e), Object.values(e.notified ?? {}).some(kinds => "checks:done" in kinds)], [left, done]);
  }
});
test("D3: a developer's message is done with another PR's older red checks when new ones come during the turn's start", () => {
  const red = (n: number) => `acme/app#${n}:abc:checks`, both = [1, 2].reduce((e, n) => reduce(e, { type: "ci", dedupeKey: red(n), detail: `Lint ${n}` }, at(n)), newEntry("a1"));
  const told = reduce(both, { type: "message", from: "tom", since: at(2) }, at(3));
  const left = (...prs: number[]) => needs(reduce(told, { type: "facts_live", live: ["ci"], still: prs.map(n => ({ reason: "ci", key: red(n), detail: `Lint ${n}` })) }, at(4)));
  assert.deepEqual([left(1, 2), left(2), left(1)], [["ci"], ["ci"], []]);
  const third = reduce(told, { type: "ci", dedupeKey: red(3), detail: "Lint 3" }, at(4)), still = [{ reason: "ci" as const, key: red(2), detail: "Lint 2" }];
  assert.equal(reduce(third, { type: "facts_live", live: ["ci"], still }, at(5)).needs?.reasons[0]?.key, red(2), "the one that came after the message is still news");
});
test("D3: a pause told to a parent archived meanwhile is flagged on its child", async () => {
  const main = agent({ id: "main" }), child = agent({ id: "child", parentAgentId: "main" }), pauses = [{ id: "x", agentId: "child", turnId: "t1", phase: "attention", dismissed: false } as unknown as GuardPause];
  let during: (() => Promise<void>) | null = () => archive("main");
  const { inbox, rows, archive, done } = await unlisted([main, child], { pauses, briefs: { sink: async () => {}, pr: async () => null, call: async () => null, workspaceId: async () => { const run = during; during = null; await run?.(); return "w1"; } } });
  try {
    await inbox.apply([{ agentId: "main", event: { type: "reconcile", detail: "Finished" } }]);
    await inbox.observeGuard();
    assert.deepEqual([during, needs((await inbox.store.snapshot()).entries.main)], [null, ["finished"]]);
    await inbox.observeGuard();
    assert.deepEqual(await rows(), [["child", "paused"]]);
  } finally { await done(); }
});
test("D3: a turn whose start was missed ends a usage limit from before the archive, only while its row is archived", () => {
  const limited = { ...newEntry("a1"), quota: { at: at(1), provider: "claude" as const, resetsAt: null } };
  for (const goneAt of [at(2), null]) assert.equal(!!reduce({ ...limited, goneAt }, { type: "reopen", outlived: true }, at(3)).quota, !goneAt);
  assert.ok(reduce({ ...limited, goneAt: at(2) }, { type: "reopen" }, at(3)).quota, "no turn ran: it still waits");
});
test("D3: an end whose start was missed clears nothing from a row that a newer turn opened meanwhile", async () => {
  const main = agent({ id: "main" }); let during: (() => Promise<void>) | null = null, looks = 0;
  const { inbox, rows, done } = await unlisted([main], { now: ticking(), briefs: { sink: async () => {}, pr: async () => null, call: async () => null },
    directory: { agent: async () => { if (during && ++looks > 1) { const run = during; during = null; await run(); } return main; } } }); // the second look is at the archived row
  try {
    await inbox.turnEnded(main, failure, "t1"); await inbox.archived(["main"]);
    during = async () => { await inbox.turnStarted(main, "t3"); await inbox.turnEnded(main, failure, "t3"); };
    await inbox.turnEnded(main, { kind: "canceled", reason: "Stopped" }, "t2");
    assert.equal(during, null);
    assert.deepEqual([await rows(), (await inbox.store.snapshot()).entries.main!.brief?.state], [[["main", "error"]], "open"]);
  } finally { await done(); }
});
test("D3: a child under an archived parent reports for itself as its own only in its parent's workspace", async () => {
  const children = ["w1", "w2"].map(workspaceId => agent({ id: `child-${workspaceId}`, workspaceId, parentAgentId: "main" }));
  const { inbox, done } = await unlisted([agent({ id: "main", archivedAt: at(1) }), ...children]);
  try { assert.deepEqual(await Promise.all(children.map(async c => !!(await inbox.root(c)).own)), [true, false]); } finally { await done(); }
});
test("D3: a failure told right after its turn's start stays, for an agent with a row of its own", async () => {
  const { inbox, rows, done } = await unlisted([agent({ id: "main" })], { briefs: { sink: async () => {}, pr: async () => null, call: async () => null } });
  try { await Promise.all([inbox.turnStarted(agent({ id: "main" }), "t1"), inbox.turnEnded(agent({ id: "main" }), failure, "t1")]); assert.deepEqual(await rows(), [["main", "error"]]); } finally { await done(); }
});
test("D3: a child's open permission stays until it is answered when its parent resolves late", async t => {
  for (const answered of ["by its event", "with no event"]) await t.test(answered, async () => {
    let now = Date.parse(at(1));
    const { inbox, event, child, rows, done } = await lateParent((inbox, c) => inbox.permissionRequested(c, { id: "p", title: "Push?" }),
      { now: () => now, child: { pendingPermissions: [{ id: "p" }] } });
    try {
      now += 31_000;
      await inbox.reconcilePermissions();
      assert.deepEqual(await rows(), [["child", "permission"]], "still open in Paseo");
      child.pendingPermissions = [];
      if (answered === "by its event") await inbox.permissionResolved(event, "p"); else await inbox.reconcilePermissions();
      assert.deepEqual(await rows(), []);
    } finally { await done(); }
  });
});
test("D3: a permission recorded on the parent stays until answered when the child later has its own row", async () => {
  let now = Date.parse(at(1));
  const { inbox, event, child, done } = await lateParent(async () => {}, { now: () => now, child: { pendingPermissions: [{ id: "p" }] } });
  try {
    await inbox.permissionRequested(event, { id: "p", title: "Push?" });
    await inbox.store.mutate(s => { s.entries.child = reduce(newEntry("child"), { type: "crash", detail: "Failed" }, at(1)); });
    now += 31_000;
    await inbox.reconcilePermissions();
    assert.deepEqual(needs((await inbox.store.snapshot()).entries.parent), ["permission"], "still open in Paseo");
    child.pendingPermissions = [];
    await inbox.permissionResolved(event, "p");
    const { entries } = await inbox.store.snapshot();
    assert.deepEqual(needs(entries.parent), []);
    assert.deepEqual(needs(entries.child), ["error"]);
  } finally { await done(); }
});
test("D3: a child's failure leaves when it runs again after its parent resolves late, and its parent reports the next one", async () => {
  const { inbox, event, rows, done } = await lateParent((inbox, c) => inbox.turnEnded(c, failure, "t1"), { now: ticking() });
  try {
    assert.deepEqual(await rows(), [["child", "error"]]);
    await inbox.turnStarted(event, "t2");
    assert.deepEqual(await rows(), []);
    await inbox.turnEnded(event, { kind: "completed" }, "t2");
    assert.deepEqual(await rows(), []);
    assert.equal(inbox.currentTurn("child"), null);
    await inbox.turnEnded(event, failure, "t3");
    assert.deepEqual(await rows(), [["parent", "error"]]);
  } finally { await done(); }
});
test("D3: a finish recorded before the parent resolved leaves later failures to the parent", async () => {
  const { inbox, event, rows, done } = await lateParent((inbox, c) => inbox.turnEnded(c, { kind: "completed" }, "t1"));
  try {
    assert.deepEqual(await rows(), []);
    await inbox.turnEnded(event, failure, "t2");
    assert.deepEqual(await rows(), [["parent", "error"]]);
  } finally { await done(); }
});
test("D3: a pause the developer dismissed on the child stays dismissed when its parent resolves late", async () => {
  const pauses = [{ id: "pause", agentId: "child", turnId: "t1", phase: "attention" } as GuardPause];
  const { inbox, rows, done } = await lateParent(inbox => inbox.observeGuard(), { pauses });
  try {
    assert.deepEqual(await rows(), [["child", "paused"]]);
    await inbox.act({ action: "sign_off", agentIds: ["child"] });
    await inbox.observeGuard();
    assert.deepEqual((await rows()).filter(r => r.length > 1), []);
  } finally { await done(); }
});
// A subagent in its parent's workspace, known from the start, whose own PR flagged it.
async function flaggedSub(event: InboxEvent) {
  const sub = { id: "sub", workspaceId: "w1", parentAgentId: "main" };
  const result = await service([agent({ id: "main" }), agent({ ...sub, title: "Reviewer" })]);
  await mark(result.inbox);
  await result.inbox.apply([{ agentId: "sub", event }]);
  const rows = async () => { await result.inbox.refreshDirectory(); return Object.fromEntries((await result.inbox.list()).rows.map(r => [r.agentId, r.needs?.reasons.map(x => x.reason) ?? []])); };
  return { ...result, sub, rows };
}
const PR_FLAGS: Record<string, InboxEvent> = {
  ci: { type: "ci", detail: "CI failed", dedupeKey: "acme/app#1:checks:a" },
  review: { type: "review", detail: "2 threads", dedupeKey: "acme/app#1:threads:a" },
  reviewers: { type: "reviewers", detail: "No reviewers", dedupeKey: "acme/app#1:reviewers", prKey: "acme/app#1", url: null, names: [] },
  pr_closed: { type: "pr_closed", detail: "#1 closed", dedupeKey: "acme/app#1:closed", prKey: "acme/app#1", merged: false },
  pr_merged: { type: "pr_closed", detail: "#1 merged", dedupeKey: "acme/app#1:merged", prKey: "acme/app#1", merged: true },
};
test("D3: a subagent's own PR flag draws no row, and its parent still reports its failure and permission", async t => {
  for (const [reason, event] of Object.entries(PR_FLAGS)) await t.test(reason, async () => {
    const { inbox, sub, rows, done } = await flaggedSub(event);
    try {
      assert.deepEqual(await rows(), {});
      await inbox.turnEnded(sub, failure, "t1");
      await inbox.permissionRequested(sub, { id: "p", title: "Push?" });
      assert.deepEqual(await rows(), { main: ["error", "permission"] });
      await inbox.permissionResolved(sub, "p");
      assert.deepEqual(await rows(), { main: ["error"] });
    } finally { await done(); }
  });
});
test("D3: a child's own failure and a PR flag together: only the failure draws a row, it leaves on its next turn, and its parent reports the next failure", async () => {
  const { inbox, event, rows, done } = await lateParent((inbox, c) => inbox.turnEnded(c, failure, "t1"), { now: ticking() });
  try {
    await inbox.apply([{ agentId: "child", event: PR_FLAGS.ci }]);
    assert.deepEqual(await rows(), [["child", "error"]]);
    await inbox.turnStarted(event, "t2");
    assert.deepEqual(await rows(), []);
    await inbox.turnEnded(event, failure, "t3");
    assert.deepEqual(await rows(), [["parent", "error"]]);
  } finally { await done(); }
});
test("D3: a child's own ask is updated by its next turn when its parent resolves late", async () => {
  let turn = { turnId: "t1", ask: "Confirm the staging deployment" };
  const briefs: BriefHost = { sink: async () => {}, pr: async () => null, call: async () => ({ at: Date.parse(at(1)), turnId: turn.turnId, call: { kind: "action", ask: turn.ask } }) };
  const { inbox, event, done } = await lateParent((inbox, c) => inbox.turnEnded(c, { kind: "completed" }, "t1"), { briefs });
  const asks = async () => (await inbox.list()).rows.map(r => [r.agentId, r.brief?.ask]);
  try {
    assert.deepEqual(await asks(), [["child", "Confirm the staging deployment"]]);
    turn = { turnId: "t2", ask: "Confirm the production deployment" };
    await inbox.turnStarted(event, "t2");
    await inbox.turnEnded(event, { kind: "completed" }, "t2");
    assert.deepEqual(await asks(), [["child", "Confirm the production deployment"]]);
  } finally { await done(); }
});
// Paseo archives an agent's children with it, but a prompt brings back only the child it is sent to, still labelled
// with its archived parent. Paseo's agent list leaves archived agents and helpers out; a lookup still finds them.
async function unlisted(agents: AgentInfo[], options: Parameters<typeof service>[1] = {}) {
  const result = await service(agents, { ...options, directory: { agents: async () => agents.filter(a => !a.archivedAt && !a.background), ...options.directory } });
  await mark(result.inbox);
  const rows = async () => { await result.inbox.refreshDirectory(); return (await result.inbox.list()).rows.map(r => [r.agentId, ...r.needs?.reasons.map(x => x.reason) ?? []]); };
  const archive = async (id: string) => { agents.find(a => a.id === id)!.archivedAt = at(1); await result.inbox.archived([id]); };
  return { ...result, rows, archive };
}
test("D3: a running agent whose parent is archived reports for itself", async t => {
  for (const above of ["with a live agent above it", "with none"]) await t.test(above, async () => {
    let now = Date.parse(at(1));
    const leaf = agent({ id: "leaf", parentAgentId: "parent", pendingPermissionIds: ["p"] });
    const parent = agent({ id: "parent", parentAgentId: above === "with none" ? null : "main", pendingPermissionIds: [] });
    const { inbox, rows, archive, done } = await unlisted([agent({ id: "main", pendingPermissionIds: [] }), parent, leaf], { now: () => now });
    try {
      await inbox.apply([{ agentId: "parent", event: { type: "crash", detail: "Failed" } }]);
      await archive("parent");
      await inbox.turnEnded(leaf, failure, "t1");
      await inbox.permissionRequested(leaf, { id: "p", title: "Push?" });
      now += 31_000;
      await inbox.reconcilePermissions();
      assert.deepEqual(await rows(), [["leaf", "error", "permission"]]);
      leaf.pendingPermissionIds = [];
      await inbox.reconcilePermissions();
      await inbox.turnStarted(leaf, "t2");
      assert.deepEqual(await rows(), []);
    } finally { await done(); }
  });
});
test("D3: a running agent whose parent is archived shows the Done of a turn the developer started", async () => {
  const leaf = agent({ id: "leaf", parentAgentId: "main" });
  const { inbox, rows, archive, done } = await unlisted([agent({ id: "main" }), leaf], { briefs: { sink: async () => {}, pr: async () => null, call: async () => ({ at: Date.parse(at(1)), turnId: "t1", call: { kind: "done", ask: "The export works" } }) }, tails: { leaf: [{ type: "user_message", text: "Fix the export" }] } });
  try {
    await archive("main");
    await inbox.turnStarted(leaf, "t1");
    await inbox.turnEnded(leaf, { kind: "completed" }, "t1");
    assert.deepEqual(await rows(), [["leaf", "finished"]]);
    assert.equal((await inbox.list()).rows[0].delegatedFrom, null);
  } finally { await done(); }
});
test("D3: a finish under an archived parent keeps its row before and after the parent is looked up", async () => {
  const child = raw("child", "shared", { "paseo.parent-agent-id": "parent" });
  const { inbox, reads, done } = await slowParents([child], async () => ({ ...raw("parent", "shared"), archivedAt: at(1) }));
  const rows = async () => { await inbox.refreshDirectory(); return (await inbox.list()).rows.map(r => [r.agentId, r.delegatedFrom]); };
  try {
    await inbox.apply([{ agentId: "child", event: { type: "reconcile", detail: "Finished" } }]);
    assert.deepEqual(await rows(), [["child", null]]);
    assert.deepEqual(await inbox.root({ id: "child", workspaceId: "shared", parentAgentId: "parent" }), { rootId: "child", subagent: null, delegated: false, own: true });
    assert.deepEqual(reads, ["parent"]);
    assert.deepEqual(await rows(), [["child", null]]);
  } finally { await done(); }
});
test("D3: a child's failure reaches a parent that was unarchived but not prompted", async () => {
  const main = agent({ id: "main" }), child = agent({ id: "child", parentAgentId: "main" });
  const { inbox, rows, archive, done } = await unlisted([main, child]);
  try {
    await inbox.apply([{ agentId: "main", event: { type: "ci", detail: "CI failed", dedupeKey: "acme/app#1:checks:a" } }]);
    await archive("main");
    main.archivedAt = null;
    await inbox.turnEnded(child, failure, "t1");
    assert.deepEqual(await rows(), [["main", "ci", "error"]]);
  } finally { await done(); }
});
test("D3: a permission stays while Paseo shows it, even when a parent between can't be looked up", async () => {
  let now = Date.parse(at(1)), answers = true;
  const leaf = agent({ id: "leaf", parentAgentId: "helper", pendingPermissionIds: ["p"] });
  const agents = [agent({ id: "main", pendingPermissionIds: [] }), agent({ id: "helper", parentAgentId: "main", background: true }), leaf];
  const { inbox, rows, done } = await unlisted(agents, { now: () => now, directory: { agent: async id => { if (!answers && id === "helper") throw new Error("Unavailable"); return agents.find(a => a.id === id) ?? null; } } });
  try {
    await inbox.permissionRequested(leaf, { id: "p", title: "Push?" });
    assert.deepEqual(await rows(), [["main", "permission"]]);
    answers = false; now += 31_000;
    await inbox.reconcilePermissions();
    assert.deepEqual(await rows(), [["main", "permission"]]);
    leaf.pendingPermissionIds = [];
    await inbox.reconcilePermissions();
    assert.deepEqual(await rows(), []);
  } finally { await done(); }
});
test("D3: the list reads an unlisted local helper parent as turns do, without a host label", async t => {
  for (const [name, workspaceId] of [["another workspace", "helpers"], ["the same workspace", "workspace-b"]] as const) await t.test(name, async () => {
    const child = raw("child", "workspace-b", { "paseo.parent-agent-id": "parent" });
    const { inbox, done } = await makeInbox("host-b", [{ agent: child }], () => ({ ...raw("parent", workspaceId), background: true }));
    try {
      await inbox.store.mutate(s => { s.entries.child = { ...newEntry("child"), lastTomMessageAt: T0 }; });
      const root = await inbox.root(childEvent);
      await inbox.turnEnded(childEvent, { kind: "completed" }, "routine");
      const { rows } = await inbox.list();
      assert.deepEqual([root.rootId, root.delegated, rows.map(r => r.delegatedFrom)], ["child", true, ["parent"]]);
      assert.equal(childNeeds(rows), 0);
    } finally { await done(); }
  });
});
test("D3: a parent lookup answers in time when Paseo's agent list fails or hangs", async t => {
  for (const list of ["fails", "hangs"]) await t.test(list, async () => {
    const client = { fetchAgents: () => list === "fails" ? Promise.reject(new Error("Unavailable")) : never(), fetchWorkspaces: async () => ({ entries: [], pageInfo: { hasMore: false } }), listProjects: async () => ({ projects: [] }), fetchAgent: never } as unknown as Daemon;
    const connect: typeof withDaemon = async work => work(client);
    const directory = daemonDirectory(new DaemonDirectory(connect), connect, undefined, undefined, 40);
    const late = new Promise(resolve => setTimeout(resolve, 1_000, "late"));
    assert.equal(await Promise.race([directory.agent("parent", "parent").catch(() => "unanswered"), late]), "unanswered");
  });
});
test("D3: a listed parent takes its subagent's permission while Paseo's agent list is slow", async () => {
  const slow = { now: false };
  const agents = [raw("parent", "shared"), raw("child", "shared", { "paseo.parent-agent-id": "parent" })];
  const client = { fetchAgents: () => slow.now ? never() : Promise.resolve({ entries: agents.map(agent => ({ agent })), pageInfo: { hasMore: false } }), fetchWorkspaces: async () => ({ entries: [], pageInfo: { hasMore: false } }), listProjects: async () => ({ projects: [] }), fetchAgent: never } as unknown as Daemon;
  const connect: typeof withDaemon = async work => work(client);
  const shared = new DaemonDirectory(connect);
  const directory = daemonDirectory(shared, connect, undefined, undefined, 40);
  await directory.agents();
  slow.now = true; void shared.read({ fresh: true }).catch(() => undefined);
  const late = new Promise(resolve => setTimeout(resolve, 1_000, null));
  const parent = await Promise.race([directory.agent("parent", "parent").catch(() => undefined), late]) as AgentInfo | null | undefined;
  assert.equal(parent?.id, "parent");
  shared.agentArchived("parent", at(1));
  assert.equal((await directory.agent("parent", "parent"))?.archivedAt, at(1), "an archive is known without the list");
});
test("D3: a subagent's permission and crash reach its parent while Paseo's agent list hangs", async t => {
  for (const row of ["open", "archived"]) await t.test(`the parent's row is ${row}`, async () => {
    let hangs = false;
    const agents = [raw("parent", "shared"), raw("child", "shared", { "paseo.parent-agent-id": "parent" })];
    const client = { fetchAgents: () => hangs ? never() : Promise.resolve({ entries: agents.map(agent => ({ agent })), pageInfo: { hasMore: false } }), fetchWorkspaces: async () => ({ entries: [], pageInfo: { hasMore: false } }), listProjects: async () => ({ projects: [] }), fetchAgent: never } as unknown as Daemon;
    const connect: typeof withDaemon = async work => work(client);
    const shared = new DaemonDirectory(connect);
    const directory = daemonDirectory(shared, connect, undefined, undefined, 40);
    const { inbox, done } = await service(await directory.agents(), { directory: { ...directory, serverId: async () => "host-b", tail: async () => [], turnItems: async () => [], turnStart: async () => [] } });
    try {
      await mark(inbox);
      const child = { id: "child", workspaceId: "shared", parentAgentId: "parent" };
      await inbox.turnStarted(child, "t1");
      if (row === "archived") { // Paseo has unarchived it since
        await inbox.apply([{ agentId: "parent", event: { type: "crash", detail: "Failed" } }]);
        await inbox.archived(["parent"]);
        assert.equal(!!(await inbox.store.snapshot()).entries.parent.goneAt, true);
      }
      hangs = true; void shared.read({ fresh: true }).catch(() => undefined);
      const late = new Promise(resolve => setTimeout(resolve, 1_000, "late"));
      assert.notEqual(await Promise.race([inbox.permissionRequested(child, { id: "p", title: "Push?" }), late]), "late");
      assert.notEqual(await Promise.race([inbox.closed(child), late]), "late");
      const { parent } = (await inbox.store.snapshot()).entries;
      assert.deepEqual([needs(parent), !!parent.goneAt], [["error", "permission"], false]);
      assert.match(JSON.stringify(parent), /Subagent closed during a turn/);
    } finally { await done(); }
  });
});
test("D3: a subagent Paseo can't describe still raises its alert on its parent", async t => {
  for (const answer of ["an error", "nothing"]) await t.test(answer, async () => {
    const { inbox, done } = await service([], { directory: { agent: async id => { if (id === "main") return agent({ id }); if (answer === "an error") throw new Error("Unavailable"); return null; } } });
    try {
      await mark(inbox);
      await inbox.permissionRequested({ id: "sub", workspaceId: "w1", parentAgentId: "main" }, { id: "p", title: "Push?" });
      const { entries } = await inbox.store.snapshot();
      assert.deepEqual([entries.main?.needs?.reasons.map(r => r.detail), entries.sub], [["Subagent asks · Push?"], undefined]);
    } finally { await done(); }
  });
});
test("D3: a parent the last list had answers from the new list when that is in time", async () => {
  const parent = raw("parent", "shared");
  const client = { fetchAgents: async () => ({ entries: [{ agent: { ...parent } }], pageInfo: { hasMore: false } }), fetchWorkspaces: async () => ({ entries: [], pageInfo: { hasMore: false } }), listProjects: async () => ({ projects: [] }), fetchAgent: never } as unknown as Daemon;
  const connect: typeof withDaemon = async work => work(client);
  const shared = new DaemonDirectory(connect);
  const directory = daemonDirectory(shared, connect);
  await directory.agents();
  parent.workspaceId = "other"; // moved, with no event
  void shared.read({ fresh: true });
  assert.equal((await directory.agent("parent", "parent"))?.workspaceId, "other");
});
test("D3: a repair in flight stays in Sending beside a subagent's red CI", async () => {
  const { inbox, done } = await unlisted([agent({ id: "main" }), agent({ id: "sub", parentAgentId: "main" })]);
  try {
    await inbox.apply([{ agentId: "sub", event: PR_FLAGS.ci }]);
    const w = workspace({ id: "w1", mainAgentId: "main", runtimeBusy: true, batches: [{ id: "b1", messageId: "m", attempts: 1, result: "", recipientAgentId: "main", contextPath: null, activityAt: null, acknowledgmentError: null, recoveryHandoffs: [], state: "sent", createdAt: at(0), sentAt: at(0), settledAt: null,
      tasks: [{ key: "checks:example/app#1", kind: "checks", target: "example/app#1", title: "Fix checks", fingerprint: "f" }] }] });
    const items = buildHome({ rows: (await inbox.list()).rows, tracked: [w], paseo: [{ id: "w1", name: w.title, project: "acme", activityAt: null }], now: Date.parse(at(1)) }).groups.flatMap(g => g.items);
    assert.deepEqual(items.map(i => [i.group, i.key]), [["sending", "ws:w1"]]);
  } finally { await done(); }
});
test("D3: a subagent's row shows the failure it holds without Follow-up's card about its PR", async () => {
  const { inbox, done } = await unlisted([agent({ id: "main" }), agent({ id: "sub", parentAgentId: "main" })], { briefs: { sink: async () => {}, pr: async () => null, call: async () => null } });
  try {
    await inbox.apply([{ agentId: "sub", event: PR_FLAGS.ci, brief: (_prev, next) => ({ type: "create", id: "b", turnId: null, content: { ...pickBrief({ error: { message: "CI failed" } }), source: "followup", kind: "review" }, flagged: true, seq: next.seq, questionIds: [], workspaceId: "w1" }) },
      { agentId: "sub", event: { type: "crash", detail: "Failed" } }]);
    assert.equal((await inbox.store.snapshot()).entries.sub.brief?.source, "followup");
    assert.deepEqual((await inbox.list()).rows.map(r => [r.agentId, r.needs?.reasons.map(x => x.reason), r.brief]), [["sub", ["error"], null]]);
  } finally { await done(); }
});
// A helper between the two: Paseo's list leaves it out, so the list alone can't tell whom the leaf reports to.
async function behindHelper(leaf: Partial<AgentInfo>) {
  const clock = { now: Date.parse(at(1)) };
  const child = agent({ id: "leaf", parentAgentId: "helper", ...leaf });
  const result = await unlisted([agent({ id: "main", pendingPermissionIds: [] }), agent({ id: "helper", parentAgentId: "main", background: true }), child], { now: () => clock.now });
  return { ...result, leaf: child, later: () => { clock.now += 31_000; } };
}
test("D3: an answered permission leaves the main agent at once when its agent behind a helper has its own row", async t => {
  for (const answered of ["by its event", "with no event"]) await t.test(answered, async () => {
    const { inbox, leaf, rows, later, done } = await behindHelper({ pendingPermissionIds: ["p"] });
    try {
      await inbox.permissionRequested(leaf, { id: "p", title: "Push?" });
      await inbox.apply([{ agentId: "leaf", event: { type: "crash", detail: "Failed" } }]);
      leaf.pendingPermissionIds = [];
      if (answered === "by its event") await inbox.permissionResolved(leaf, "p"); else { later(); await inbox.reconcilePermissions(); }
      assert.deepEqual(await rows(), [["leaf", "error"]]);
      assert.deepEqual(inbox.pendingPermissions(), []);
    } finally { await done(); }
  });
});
test("D3: a helper's own prompt holds its parent's row until Paseo shows it no longer", async t => {
  for (const [name, over, left] of [["answered", { pendingPermissionIds: [] }, false], ["archived", { archivedAt: at(2) }, false], ["deleted", null, false], ["its prompts unknown", { pendingPermissionIds: null }, true], ["no answer from Paseo", new Error("Paseo didn't answer"), true], ["Paseo hangs", "hangs", true]] as const) await t.test(name, async () => {
    const clock = { now: Date.parse(at(1)) }, helper = agent({ id: "helper", parentAgentId: "main", background: true, pendingPermissionIds: ["p"] });
    const agents = [agent({ id: "main", pendingPermissionIds: [] }), helper];
    let ask = async (id: string) => agents.find(a => a.id === id) ?? null;
    const { inbox, rows, done } = await unlisted(agents, { now: () => clock.now, directory: { agent: id => ask(id) } });
    try {
      await inbox.permissionRequested(helper, { id: "p", title: "Push?" });
      for (let pass = 0; pass < 2; pass++) { clock.now += 31_000; await inbox.reconcilePermissions(); assert.deepEqual(await rows(), [["main", "permission"]], "Paseo still shows it"); }
      inbox.parentMs = 20;
      if (over instanceof Error) ask = async () => { throw over; }; else if (over === "hangs") ask = () => new Promise(() => {}); else if (over) Object.assign(helper, over); else agents.pop();
      clock.now += 31_000; await inbox.reconcilePermissions();
      assert.deepEqual(await rows(), left ? [["main", "permission"]] : [["main"]].slice(1));
    } finally { await done(); }
  });
});
test("D3: a prompt whose flag was signed off is remembered until Paseo shows it no longer, a helper's too, asked about once per settle time", async t => {
  for (const [name, background, over] of [["a listed child, answered", false, { pendingPermissionIds: [] }], ["a helper, answered", true, { pendingPermissionIds: [] }], ["a helper, archived", true, { archivedAt: at(2) }], ["a helper, deleted", true, null]] as const) await t.test(name, async () => {
    const clock = { now: Date.parse(at(1)) }, asker = agent({ id: "asker", parentAgentId: "main", ...(background ? { background } : {}), pendingPermissionIds: ["p", "q"] }), agents = [agent({ id: "main", pendingPermissionIds: [] }), asker];
    let reads = 0;
    const { inbox, rows, done } = await unlisted(agents, { now: () => clock.now, directory: { agent: async (id, purpose) => { if (id === "asker" && !purpose) reads++; return agents.find(a => a.id === id) ?? null; } } });
    try {
      for (const id of ["p", "q"]) await inbox.permissionRequested(asker, { id, title: "Push?" });
      await inbox.apply([{ agentId: "main", event: { type: "sign_off" } }]);
      assert.deepEqual(await rows(), [["main"]], "no flag");
      reads = 0;
      for (let tick = 0; tick < 6; tick++) { clock.now += 15_000; await inbox.reconcilePermissions(); assert.deepEqual(inbox.pendingPermissions(), ["main"], `tick ${tick}`); }
      assert.equal(reads, background ? 3 : 0);
      if (over) Object.assign(asker, over); else agents.pop();
      clock.now += 31_000; await inbox.reconcilePermissions();
      assert.deepEqual(inbox.pendingPermissions(), []);
    } finally { await done(); }
  });
});
test("D3: of two subagents' prompts with one request id, answering either leaves the other's flag until it is answered too", async t => {
  for (const [first, last] of [["one", "two"], ["two", "one"]]) for (const by of ["its event", "no event"]) await t.test(`${first}, then ${last} by ${by}`, async () => {
    const clock = { now: Date.parse(at(1)) }, subs = Object.fromEntries(["one", "two"].map(id => [id, agent({ id, parentAgentId: "main", pendingPermissionIds: ["p"] })]));
    const { inbox, rows, done } = await unlisted([agent({ id: "main", pendingPermissionIds: [] }), ...Object.values(subs)], { now: () => clock.now });
    try {
      for (const sub of Object.values(subs)) await inbox.permissionRequested(sub, { id: "p", title: `Push ${sub.id}?` });
      subs[first]!.pendingPermissionIds = []; await inbox.permissionResolved(subs[first]!, "p");
      clock.now += 31_000; await inbox.reconcilePermissions();
      assert.deepEqual([await rows(), inbox.pendingPermissions()], [[["main", "permission"]], ["main"]]);
      subs[last]!.pendingPermissionIds = [];
      if (by === "its event") await inbox.permissionResolved(subs[last]!, "p"); else await inbox.reconcilePermissions();
      assert.deepEqual([(await rows()).flatMap(r => r.slice(1)), inbox.pendingPermissions()], [[], []]);
    } finally { await done(); }
  });
});
test("D3: of two prompts with one request id, one over with no event no longer counts once the other's answer arrives", async t => {
  for (const gone of ["a listed subagent", "a helper", "the earlier one while the other is asked"]) await t.test(gone, async () => {
    const clock = { now: Date.parse(at(1)) };
    const first = agent({ id: "first", parentAgentId: "main", ...(gone === "a helper" ? { background: true } : {}), pendingPermissionIds: ["p"] }), second = agent({ id: "second", parentAgentId: "main", pendingPermissionIds: ["p"] });
    const { inbox, rows, done } = await unlisted([agent({ id: "main", pendingPermissionIds: [] }), first, second], { now: () => clock.now });
    try {
      await inbox.permissionRequested(first, { id: "p", title: "Push?" });
      if (gone === "the earlier one while the other is asked") {
        const snapshot = inbox.store.snapshot.bind(inbox.store); let cleared = false;
        inbox.store.snapshot = async () => { const state = await snapshot(); if (!cleared && !state.entries.main?.needs) { cleared = true; await inbox.permissionRequested(second, { id: "p", title: "Push?" }); return snapshot(); } return state; };
        first.pendingPermissionIds = []; await inbox.permissionResolved(first, "p");
        inbox.store.snapshot = snapshot;
      } else {
        await inbox.permissionRequested(second, { id: "p", title: "Push?" });
        first.pendingPermissionIds = []; clock.now += 31_000;
        await inbox.reconcilePermissions();
      }
      assert.deepEqual([await rows(), inbox.pendingPermissions()], [[["main", "permission"]], ["main"]], "the other is still open");
      second.pendingPermissionIds = []; await inbox.permissionResolved(second, "p");
      assert.deepEqual([(await rows()).flatMap(r => r.slice(1)), inbox.pendingPermissions()], [[], []]);
    } finally { await done(); }
  });
});
test("D3: a child's quota stop from while its parent was archived ends with its next turn under that parent", async () => {
  const main = agent({ id: "main", archivedAt: at(1) }), sub = agent({ id: "sub", parentAgentId: "main" });
  const { inbox, done } = await unlisted([main, sub]);
  const quota = async () => !!(await inbox.store.snapshot()).entries.sub?.quota;
  try {
    await inbox.turnEnded({ ...sub, provider: "claude" } as typeof sub, { kind: "failed", error: { message: "You've hit your usage limit" } }, "t1");
    assert.equal(await quota(), true);
    main.archivedAt = null;
    await inbox.turnStarted(sub, "t2");
    assert.equal(await quota(), false);
  } finally { await done(); }
});
test("D3: a subagent's turn that started on its own row is over once it ends on a stopped prompt", async () => {
  const sub = agent({ id: "sub", parentAgentId: "main" });
  const { inbox, done } = await unlisted([agent({ id: "main" }), sub]);
  try {
    await inbox.apply([{ agentId: "sub", event: { type: "crash", detail: "Failed" } }]);
    await inbox.turnStarted(sub, "t1");
    assert.equal(inbox.currentTurn("sub")?.turnId, "t1");
    await inbox.turnEnded(sub, { kind: "failed", error: { message: "prompt_check: the turn was stopped before its prompt was checked" } }, "t1");
    assert.equal(inbox.currentTurn("sub"), null);
  } finally { await done(); }
});
test("D3: a prompt asked while Follow-up checks another with the same id is still remembered", async () => {
  let now = Date.parse(at(1)), during: (() => Promise<void>) | null = null;
  const main = agent({ id: "main", pendingPermissionIds: [] }), [first, second] = ["first", "second"].map(id => agent({ id, parentAgentId: "main", pendingPermissionIds: id === "first" ? ["p"] : [] })) as [AgentInfo, AgentInfo];
  const { inbox, rows, done } = await unlisted([main, first, second], { now: () => now, directory: { agents: async () => { const list = structuredClone([main, first, second]), work = during; during = null; await work?.(); return list; } } });
  try {
    await inbox.permissionRequested(first, { id: "p", title: "Push?" });
    now += 31_000;
    during = async () => { second.pendingPermissionIds = ["p"]; await inbox.permissionRequested(second, { id: "p", title: "Push?" }); };
    await inbox.reconcilePermissions();
    first.pendingPermissionIds = []; await inbox.permissionResolved(first, "p");
    assert.deepEqual([await rows(), inbox.pendingPermissions()], [[["main", "permission"]], ["main"]], "the second is open");
    second.pendingPermissionIds = []; await inbox.permissionResolved(second, "p");
    assert.deepEqual([(await rows()).flatMap(r => r.slice(1)), inbox.pendingPermissions()], [[], []]);
  } finally { await done(); }
});
test("D3: a running turn counts only for an agent with a row of its own, not for a subagent or a helper", async () => {
  const agents = [agent({ id: "main" }), agent({ id: "sub", parentAgentId: "main" }), agent({ id: "helper", background: true })];
  const { inbox, done } = await unlisted(agents);
  try {
    for (const a of agents) await inbox.turnStarted(a, "t1");
    assert.deepEqual(agents.map(a => inbox.currentTurn(a.id)?.turnId ?? null), ["t1", null, null]);
  } finally { await done(); }
});
test("D3: two parents' subagents with one request id: answering one clears its own parent's flag", async t => { for (const by of ["its event", "no event"]) await t.test(`by ${by}`, async () => {
  let now = Date.parse(at(1));
  const [one, two] = ["one", "two"].map(id => agent({ id, parentAgentId: `main-${id}`, pendingPermissionIds: ["p"] })) as [AgentInfo, AgentInfo];
  const { inbox, rows, done } = await unlisted([...["main-one", "main-two"].map(id => agent({ id, pendingPermissionIds: [] })), one, two], { now: () => now });
  try {
    for (const sub of [one, two]) await inbox.permissionRequested(sub, { id: "p", title: "Push?" });
    one.pendingPermissionIds = []; now += 31_000;
    if (by === "its event") await inbox.permissionResolved(one, "p"); else await inbox.reconcilePermissions();
    assert.deepEqual([(await rows()).filter(r => r.length > 1), inbox.pendingPermissions()], [[["main-two", "permission"]], ["main-two"]]);
  } finally { await done(); }
}); });
test("D3: a helper's prompt is asked about only while the row it is on can clear: not once that agent is archived, and again when it is back", async () => {
  const clock = { now: Date.parse(at(1)) }, main = agent({ id: "main", pendingPermissionIds: [] }), helper = agent({ id: "helper", parentAgentId: "main", background: true, pendingPermissionIds: ["p"] });
  let reads = 0;
  const { inbox, rows, done } = await unlisted([main, helper], { now: () => clock.now, directory: { agent: async (id, purpose) => { if (id === "helper" && !purpose) reads++; return [main, helper].find(a => a.id === id) ?? null; } } });
  try {
    await inbox.permissionRequested(helper, { id: "p", title: "Push?" });
    main.archivedAt = at(1); helper.pendingPermissionIds = []; reads = 0;
    for (let tick = 0; tick < 6; tick++) { clock.now += 15_000; await inbox.reconcilePermissions(); }
    assert.equal(reads, 0);
    main.archivedAt = null; await inbox.reconcilePermissions();
    assert.equal(reads, 1); assert.deepEqual((await rows()).flatMap(r => r.slice(1)), []);
  } finally { await done(); }
});
test("D3: a prompt holds the row it is on wherever its agent moved, until Paseo shows it no longer", async t => {
  for (const moved of ["under another parent", "to another workspace"]) for (const prompts of [["p"], null]) await t.test(`${moved}, ${prompts ? "still open" : "unknown"}`, async () => {
    const clock = { now: Date.parse(at(1)) }, child = agent({ id: "child", parentAgentId: "main", pendingPermissionIds: ["p"] });
    const { inbox, rows, done } = await unlisted([agent({ id: "main", pendingPermissionIds: [] }), agent({ id: "other", pendingPermissionIds: [] }), child], { now: () => clock.now });
    try {
      await inbox.permissionRequested(child, { id: "p", title: "Push?" });
      Object.assign(child, moved === "under another parent" ? { parentAgentId: "other" } : { workspaceId: "w2" }, { pendingPermissionIds: prompts });
      clock.now += 31_000; await inbox.reconcilePermissions();
      assert.deepEqual((await rows()).find(r => r[0] === "main"), ["main", "permission"]);
      child.pendingPermissionIds = [];
      clock.now += 31_000; await inbox.reconcilePermissions();
      assert.equal((await rows()).find(r => r[0] === "main"), undefined);
    } finally { await done(); }
  });
});
// The table above Inbox.reconcilePermissions. As in the daemon, the list keeps an archived agent, with the prompts it
// had, until its next full read (DaemonDirectory.agentArchived), and never has a helper or a deleted agent.
test("D3: a permission row holds or clears by who asked, what Paseo shows of them, and its own agent", async t => {
  type Case = { asked: "listed" | "helper" | "restart" | "import"; now?: Partial<AgentInfo> | "gone" | "fails"; also?: Partial<AgentInfo>; root?: Partial<AgentInfo> | "gone"; left: boolean; reads?: number };
  const open = { pendingPermissionIds: ["p"] }, answered = { pendingPermissionIds: [] }, unknown = { pendingPermissionIds: null }, archived = { archivedAt: at(2) }; // still with its old prompts
  const known = (asked: "listed" | "helper"): Record<string, Case> => { const reads = asked === "helper" ? 1 : 0; return {
    [`a ${asked} asker, open`]: { asked, now: open, left: true, reads }, [`a ${asked} asker, answered`]: { asked, now: answered, left: false, reads },
    [`a ${asked} asker, prompts unknown`]: { asked, now: unknown, left: true, reads }, [`a ${asked} asker, archived`]: { asked, now: archived, left: false, reads },
    [`a ${asked} asker, deleted`]: { asked, now: "gone", left: false, reads: 1 }, [`a ${asked} asker, open, its row's agent archived`]: { asked, now: open, root: archived, left: true, reads: 0 },
    [`a ${asked} asker, answered, its row's agent archived`]: { asked, now: answered, root: archived, left: true, reads: 0 }, [`a ${asked} asker, answered, its row's agent not listed`]: { asked, now: answered, root: "gone", left: true, reads: 0 },
    [`a ${asked} asker, answered, another subagent's from before a restart open`]: { asked, now: answered, also: { parentAgentId: "main", ...open }, left: true, reads },
    [`a ${asked} asker, answered, an unrelated agent open`]: { asked, now: answered, also: open, left: false, reads },
    [`a ${asked} asker, answered, another subagent's prompts unknown`]: { asked, now: answered, also: { parentAgentId: "main", ...unknown }, left: false, reads },
    [`a ${asked} asker, answered, an agent behind a lost parent with unknown prompts`]: { asked, now: answered, also: { parentAgentId: "lost", ...unknown }, left: false, reads },
  }; };
  const unseen = (asked: "restart" | "import"): Record<string, Case> => ({
    [`${asked}, a subagent open`]: { asked, now: open, left: true }, [`${asked}, a subagent answered`]: { asked, now: answered, left: false },
    [`${asked}, a subagent's prompts unknown`]: { asked, now: unknown, left: true }, [`${asked}, a subagent archived`]: { asked, now: archived, left: false },
    [`${asked}, another agent of the workspace open`]: { asked, now: answered, also: open, left: false }, [`${asked}, another agent's prompts unknown`]: { asked, now: answered, also: unknown, left: false },
    [`${asked}, an agent whose parent is deleted, prompts unknown`]: { asked, now: answered, also: { parentAgentId: "lost", ...unknown }, left: false },
    [`${asked}, an agent open whose parent can't be looked up`]: { asked, now: answered, also: { parentAgentId: "unreachable", ...open }, left: true },
    [`${asked}, one in another workspace open whose parent can't be looked up`]: { asked, now: answered, also: { parentAgentId: "unreachable", workspaceId: "w2", ...open }, left: false },
    [`${asked}, answered, its row's agent archived`]: { asked, now: answered, root: archived, left: true },
  });
  const cases = { ...known("listed"), ...known("helper"), "a helper asker, no answer from Paseo": { asked: "helper", now: "fails", left: true, reads: 1 } as Case, ...unseen("restart"), ...unseen("import") };
  for (const [name, { asked, now, also, root, left, reads: expected = 0 }] of Object.entries(cases)) await t.test(name, async () => {
    const clock = { now: Date.parse(at(1)) }, main = agent({ id: "main", pendingPermissionIds: [] }), sub = agent({ id: "sub", parentAgentId: "main", ...(asked === "helper" ? { background: true } : {}), ...open });
    let agents = [main, sub, ...also ? [agent({ id: "also", pendingPermissionIds: [], ...also })] : []], reads = 0, fails = false;
    const { inbox, done } = await unlisted(agents, { now: () => clock.now, directory: { agents: async () => agents.filter(a => !a.background),
      agent: async (id, purpose) => { if (!purpose) reads++; if (fails || id === "unreachable") throw new Error("Unavailable"); return agents.find(a => a.id === id) ?? null; } } });
    const flagged = async () => needs((await inbox.store.snapshot()).entries.main).includes("permission");
    try {
      if (asked === "restart" || asked === "import") await inbox.apply([{ agentId: "main", event: { type: "permission", requestId: asked === "import" ? "import" : "p", detail: "Push?" } }]);
      else await inbox.permissionRequested(sub, { id: "p", title: "Push?" });
      assert.equal(await flagged(), true);
      if (now === "gone") agents = agents.filter(a => a !== sub); else if (now === "fails") fails = true; else Object.assign(sub, now);
      if (root === "gone") agents = agents.filter(a => a !== main); else Object.assign(main, root);
      clock.now += 31_000; reads = 0;
      await inbox.reconcilePermissions();
      assert.deepEqual([await flagged(), reads], [left, expected]);
    } finally { await done(); }
  });
});
test("D3: an answer keeps another subagent's flag with the same request id, also for a prompt this worker didn't record", async t => {
  await t.test("asked before a restart", async () => {
    const [one, two] = ["one", "two"].map(id => agent({ id, parentAgentId: "main", pendingPermissionIds: ["p"] })) as [AgentInfo, AgentInfo];
    const { inbox, rows, done } = await unlisted([agent({ id: "main", pendingPermissionIds: [] }), one, two]);
    try {
      await inbox.apply([{ agentId: "main", event: { type: "permission", requestId: "p", detail: "Push?" } }]); // one's, by the last worker
      await inbox.permissionRequested(two, { id: "p", title: "Push?" });
      await inbox.permissionResolved(one, "p");
      assert.deepEqual([await rows(), inbox.pendingPermissions()], [[["main", "permission"]], ["main"]]);
      await inbox.permissionResolved(two, "p");
      assert.deepEqual([(await rows()).flatMap(r => r.slice(1)), inbox.pendingPermissions()], [[], []]);
    } finally { await done(); }
  });
  await t.test("answered while its card is still being made", async () => {
    let release!: () => void, making!: () => void, first = true;
    const gate = new Promise<void>(resolve => { release = resolve; }), made = new Promise<void>(resolve => { making = resolve; });
    const [one, two] = ["one", "two"].map(id => agent({ id, parentAgentId: "main", pendingPermissionIds: ["p"] })) as [AgentInfo, AgentInfo], agents = [agent({ id: "main", pendingPermissionIds: [] }), one, two];
    const { inbox, rows, done } = await unlisted(agents, { directory: { agent: async id => { if (id === "main" && first) { first = false; making(); await gate; } return agents.find(a => a.id === id) ?? null; } } });
    try {
      const asking = inbox.permissionRequested(one, { id: "p", title: "Push?" });
      await made;
      await inbox.permissionRequested(two, { id: "p", title: "Push?" });
      await inbox.permissionResolved(one, "p");
      release(); await asking;
      assert.deepEqual([await rows(), inbox.pendingPermissions()], [[["main", "permission"]], ["main"]]);
    } finally { await done(); }
  });
});
test("D3: a permission stays while the prompts of an agent behind a helper are unknown or open", async t => {
  await t.test("unknown", async () => {
    const { inbox, leaf, rows, later, done } = await behindHelper({ pendingPermissionIds: null });
    try {
      await inbox.permissionRequested(leaf, { id: "p", title: "Push?" });
      later(); await inbox.reconcilePermissions();
      assert.deepEqual(await rows(), [["main", "permission"]]);
    } finally { await done(); }
  });
  await t.test("up when the worker started", async () => {
    const { inbox, leaf, rows, later, done } = await behindHelper({ pendingPermissionIds: ["p"] });
    try {
      await inbox.apply([{ agentId: "main", event: { type: "permission", requestId: "import", detail: "Waiting for your answer" } }]);
      later(); await inbox.reconcilePermissions();
      assert.deepEqual(await rows(), [["main", "permission"]]);
      leaf.pendingPermissionIds = [];
      await inbox.reconcilePermissions();
      assert.deepEqual(await rows(), []);
    } finally { await done(); }
  });
  for (const answered of ["by its event", "with no event"]) await t.test(`one of two answered ${answered}`, async () => {
    const { inbox, leaf, rows, later, done } = await behindHelper({ pendingPermissionIds: ["p", "q"] });
    try {
      for (const id of ["p", "q"]) await inbox.permissionRequested(leaf, { id, title: id });
      leaf.pendingPermissionIds = ["q"];
      if (answered === "by its event") await inbox.permissionResolved(leaf, "p"); else { later(); await inbox.reconcilePermissions(); }
      assert.deepEqual(await rows(), [["main", "permission"]]);
      assert.deepEqual(inbox.pendingPermissions(), ["main"]);
    } finally { await done(); }
  });
});
test("D3: a subagent has a row exactly when its own entry holds an alert, and its next turn leaves nothing of a dropped one", async () => {
  const sub = agent({ id: "sub", parentAgentId: "main" });
  const { inbox, rows, done } = await unlisted([agent({ id: "main" }), sub], { briefs: { sink: async () => {}, pr: async () => null, call: async () => null } });
  try {
    // A finish, then a failure, recorded before its parent answered; a restart while it runs drops the failure's flag.
    await inbox.apply([{ agentId: "sub", event: { type: "reconcile", detail: "Finished" } },
      { agentId: "sub", event: { type: "crash", detail: "Failed" }, brief: (_prev, next, now) => ({ type: "create", id: "b", turnId: null, content: pickBrief({ error: { message: "Failed" } }), flagged: true, seq: next.seq, questionIds: [], workspaceId: "w1" }) }]);
    assert.deepEqual(await rows(), [["sub", "finished", "error"]]);
    await inbox.store.mutate(s => { s.entries.sub.needs = { ...s.entries.sub.needs!, reasons: s.entries.sub.needs!.reasons.filter(r => r.reason !== "error") }; });
    assert.equal((await inbox.root(sub)).rootId, "main");
    assert.deepEqual(await rows(), []);
    await inbox.apply([{ agentId: "sub", event: PR_FLAGS.ci }]);
    assert.deepEqual(await rows(), []);
    await inbox.turnStarted(sub, "t3");
    const { needs: left, brief } = (await inbox.store.snapshot()).entries.sub;
    assert.deepEqual([left?.reasons.map(r => r.reason), brief?.state], [["ci"], "superseded"]);
  } finally { await done(); }
});
test("D3: an ask the developer answered leaves nothing on the child when its next turn starts", async () => {
  const briefs: BriefHost = { sink: async () => {}, pr: async () => null, call: async () => ({ at: Date.parse(at(1)), turnId: "t1", call: { kind: "action", ask: "Confirm the staging deployment" } }) };
  const { inbox, event, rows, done } = await lateParent((inbox, c) => inbox.turnEnded(c, { kind: "completed" }, "t1"), { briefs });
  try {
    await inbox.apply([{ agentId: "child", event: PR_FLAGS.pr_merged }]);
    await inbox.briefAction("child", { briefId: (await inbox.store.snapshot()).entries.child.brief!.id, move: "done" });
    await inbox.turnStarted(event, "t2");
    assert.deepEqual(needs((await inbox.store.snapshot()).entries.child), ["pr_merged"]);
  } finally { await done(); }
});
test("D3: a child brought back from the archive loses its old failure when it runs, and its parent reports the next one", async () => {
  const child = agent({ id: "child", parentAgentId: "main" });
  const { inbox, rows, archive, done } = await unlisted([agent({ id: "main" }), child]);
  try {
    await inbox.apply([{ agentId: "child", event: { type: "crash", detail: "Failed" } }]);
    await archive("child");
    child.archivedAt = null;
    await inbox.turnStarted(child, "t2");
    assert.equal((await inbox.store.snapshot()).entries.child.goneAt, null);
    assert.deepEqual(await rows(), []);
    await inbox.turnEnded(child, failure, "t2");
    assert.deepEqual(await rows(), [["main", "error"]]);
  } finally { await done(); }
});
test("D3: a helper's child reports to the first agent with a row above it, or for itself", async t => {
  const above: Record<string, [Partial<AgentInfo>, AgentInfo[], string]> = {
    "none": [{}, [], "leaf"],
    "an archived agent": [{ parentAgentId: "old" }, [agent({ id: "old", archivedAt: at(0) })], "leaf"],
    "an agent in another workspace": [{ parentAgentId: "boss" }, [agent({ id: "boss", workspaceId: "w2" })], "leaf"],
    "another helper": [{ parentAgentId: "helper2" }, [agent({ id: "helper2", background: true })], "leaf"],
    "the main agent": [{ parentAgentId: "main" }, [agent({ id: "main" })], "main"],
  };
  for (const [name, [patch, others, holder]] of Object.entries(above)) await t.test(name, async () => {
    const leaf = agent({ id: "leaf", parentAgentId: "helper", pendingPermissionIds: ["p"] });
    const { inbox, rows, done } = await unlisted([...others, agent({ id: "helper", background: true, ...patch }), leaf]);
    try {
      await inbox.turnEnded(leaf, { kind: "completed" }, "t0");
      assert.deepEqual(await rows(), [], "its routine finish is the helper's to read");
      await inbox.turnEnded(leaf, failure, "t1");
      await inbox.permissionRequested(leaf, { id: "p", title: "Push?" });
      assert.deepEqual(await rows(), [[holder, "error", "permission"]]);
      await inbox.permissionResolved(leaf, "p");
      assert.deepEqual([await rows(), inbox.pendingPermissions()], [[[holder, "error"]], []]);
    } finally { await done(); }
  });
});
test("D3: an agent with a plugin's helper label is a helper to the inbox", async () => {
  const client = { fetchAgents: async () => ({ entries: [], pageInfo: { hasMore: false } }), fetchWorkspaces: async () => ({ entries: [], pageInfo: { hasMore: false } }), listProjects: async () => ({ projects: [] }), fetchAgent: async (id: string) => ({ agent: raw(id, "w1", { "acme.helper": "1" }) }) } as unknown as Daemon;
  const connect: typeof withDaemon = async work => work(client);
  assert.equal((await daemonDirectory(new DaemonDirectory(connect), connect).agent("helper", "parent"))?.background, true);
});
test("D3: a delegated child's ask from a turn that ended while the worker was down shows on start", async t => {
  for (const host of ["local", "remote"]) for (const kind of ["action", "done"] as const) await t.test(`${host}, ${kind}`, async () => {
    const child = agent({ ...childEvent, parentServerId: "host-a", requiresAttention: true, attentionReason: "finished", attentionTimestamp: at(2) });
    const briefs: BriefHost = { sink: async () => {}, pr: async () => null, call: async id => id === "child" ? { at: Date.parse(at(1)), turnId: "t1", call: { kind, ask: "Confirm the staging deployment" } } : null };
    const { inbox, done } = await service([child, ...host === "local" ? [agent({ id: "parent" })] : []], { briefs, directory: { serverId: async () => "host-b", workspaces: async () => [{ id: childEvent.workspaceId, name: "B" }] }, now: () => Date.parse(at(3)) });
    try {
      await mark(inbox);
      await inbox.start();
      await inbox.refreshDirectory();
      const { rows } = await inbox.list();
      assert.deepEqual(rows.map(r => [r.agentId, r.brief?.ask]), kind === "action" ? [["child", "Confirm the staging deployment"]] : []);
      assert.equal(childNeeds(rows), kind === "action" ? 1 : 0);
    } finally { await done(); }
  });
});
test("D3: after a restart a delegated child's older ask stays, its new ask shows, and a routine finish shows nothing", async t => {
  const edit = [{ type: "tool_call", name: "Edit", status: "completed", detail: { type: "edit", filePath: "a.ts" } }], ask = "Confirm the staging deployment";
  const cases: { name: string; older: boolean; call?: { kind: string; ask: string }; left: string | null }[] = [
    { name: "an older ask, then a changing turn", older: true, left: ask },
    { name: "an older ask, then done (F7)", older: true, call: { kind: "done", ask: "Nothing needed" }, left: ask },
    { name: "an older ask, then a new one", older: true, call: { kind: "action", ask: "Rotate the key" }, left: "Rotate the key" },
    { name: "a routine finish", older: false, left: null },
  ];
  for (const parent of ["local", "remote"]) for (const c of cases) await t.test(`${parent}: ${c.name}`, async () => {
    let now = Date.parse(at(1)), record = c.older ? { at: now, turnId: "t1", call: { kind: "action", ask } } : null;
    const child = agent({ ...childEvent, parentServerId: "host-a" });
    const briefs: BriefHost = { sink: async () => {}, pr: async () => null, call: async id => id === "child" ? record as never : null };
    const { inbox, done } = await service([child, ...parent === "local" ? [agent({ id: "parent" })] : []], { briefs, now: () => now,
      directory: { serverId: async () => "host-b", workspaces: async () => [{ id: childEvent.workspaceId, name: "B" }], turnItems: async () => edit } });
    try {
      await mark(inbox);
      if (c.older) await inbox.turnEnded(child, { kind: "completed" }, "t1");
      record = c.call ? { at: Date.parse(at(3)), turnId: "t2", call: c.call } : null;
      Object.assign(child, { requiresAttention: true, attentionReason: "finished", attentionTimestamp: at(3) });
      for (const minute of [4, 6]) {
        now = Date.parse(at(minute));
        await inbox.start();
        await inbox.refreshDirectory();
        const { rows } = await inbox.list();
        const row = rows.find(r => r.agentId === "child");
        assert.deepEqual([childNeeds(rows), row?.needs ? row.brief?.ask : null], [c.left ? 1 : 0, c.left], `start ${minute}`);
      }
    } finally { await done(); }
  });
});
test("D3: a finish left on a subagent goes at its next turn, whatever else its entry holds", async t => {
  for (const beside of ["Follow-up's PR card", "a mute"]) await t.test(beside, async () => {
    const sub = agent({ id: "sub", parentAgentId: "main" });
    const { inbox, done } = await unlisted([agent({ id: "main" }), sub], { briefs: { sink: async () => {}, pr: async () => null, call: async () => null } });
    try {
      await inbox.apply([{ agentId: "sub", event: { type: "reconcile", detail: "Finished" } }, { agentId: "sub", event: PR_FLAGS.ci,
        brief: (_prev, next) => ({ type: "create", id: "b", turnId: null, content: { ...pickBrief({ error: { message: "CI failed" } }), source: "followup", kind: "review" }, flagged: true, seq: next.seq, questionIds: [], workspaceId: "w1" }) }]);
      if (beside === "a mute") await inbox.store.mutate(s => { s.entries.sub.muteTurn = true; s.entries.sub.brief = null; });
      await inbox.turnStarted(sub, "t1");
      const once = (await inbox.store.snapshot()).entries.sub;
      assert.deepEqual([needs(once), once.muteTurn, once.brief?.state], [["ci"], beside === "a mute", beside === "a mute" ? undefined : "open"]);
      await inbox.turnStarted(sub, "t2");
      assert.equal((await inbox.store.snapshot()).entries.sub, once, "a later turn writes nothing");
    } finally { await done(); }
  });
});
test("D3: an answer clears the permission from the entry it was recorded on", async t => {
  const others = { archived: "its parent was archived since", held: "the list fails while the child holds its own failure", nowhere: "agents have no workspace" };
  for (const [when, name] of Object.entries(others)) await t.test(name, async () => {
    const workspaceId = when === "nowhere" ? null : "w1";
    const sub = agent({ id: "sub", workspaceId, parentAgentId: when === "nowhere" ? null : "main" });
    let fails = false;
    const agents = [agent({ id: "main", workspaceId }), sub];
    const { inbox, archive, done } = await unlisted(agents, { directory: { agents: async () => { if (fails) throw new Error("Unavailable"); return agents.filter(a => !a.archivedAt); } } });
    try {
      await inbox.permissionRequested(sub, { id: "p", title: "Push?" });
      if (when === "nowhere") await inbox.permissionRequested(agents[0], { id: "p", title: "Another agent's own prompt" });
      if (when === "archived") await archive("main");
      if (when === "held") { await inbox.apply([{ agentId: "sub", event: { type: "crash", detail: "Failed" } }]); fails = true; }
      await inbox.permissionResolved(sub, "p");
      const { main } = (await inbox.store.snapshot()).entries;
      assert.deepEqual([main ? needs(main) : [], inbox.pendingPermissions()], when === "nowhere" ? [["permission"], ["main"]] : [[], []]);
    } finally { await done(); }
  });
});
test("D3: a delegated child's ask gives way to its later turns exactly as a plain agent's does", async t => {
  const edit = [{ type: "tool_call", name: "Edit", status: "completed", detail: { type: "edit", filePath: "a.ts" } }], talk = [{ type: "assistant_message", text: "Noted" }];
  const flows: Record<string, [("done" | null), unknown[], string | null][]> = {
    "a changing turn, then done": [[null, edit, null], ["done", talk, null]],
    "one changing turn that ends in done (F7)": [["done", edit, "Confirm the staging deployment"]],
    "turns that change nothing": [[null, talk, "Confirm the staging deployment"], ["done", talk, "Confirm the staging deployment"]],
  };
  for (const kind of ["plain", "local", "remote"]) for (const [name, turns] of Object.entries(flows)) await t.test(`${kind}: ${name}`, async () => {
    let now = Date.parse(at(1)), call: { kind: string; ask: string } | null = { kind: "action", ask: "Confirm the staging deployment" }, items: unknown[] = edit, turnId = "t0";
    const child = agent({ ...childEvent, ...kind === "plain" ? { parentAgentId: null } : { parentServerId: "host-a" } });
    const briefs: BriefHost = { sink: async () => {}, pr: async () => null, call: async () => call && { at: now, turnId, call } as never };
    const { inbox, done } = await service([child, ...kind === "local" ? [agent({ id: "parent" })] : []], { briefs, now: () => now,
      directory: { serverId: async () => "host-b", workspaces: async () => [{ id: childEvent.workspaceId, name: "B" }], turnItems: async () => items } });
    const asks = async () => { await inbox.refreshDirectory(); const { rows } = await inbox.list(); return [childNeeds(rows), rows.find(r => r.brief?.state === "open" && r.brief.source === "agent" && r.brief.kind !== "done")?.brief?.ask ?? null]; };
    try {
      await mark(inbox);
      await inbox.turnEnded(child, { kind: "completed" }, turnId);
      assert.deepEqual(await asks(), [1, "Confirm the staging deployment"]);
      for (const [i, [stated, work, left]] of turns.entries()) {
        now += 60_000; turnId = `t${i + 1}`; call = stated && { kind: stated, ask: "Nothing needed" }; items = work;
        await inbox.turnStarted(child, turnId);
        await inbox.turnEnded(child, { kind: "completed" }, turnId);
        assert.deepEqual(await asks(), [left ? 1 : 0, left], `after ${turnId}`);
      }
      if (!turns.at(-1)![2]) assert.deepEqual(needs((await inbox.store.snapshot()).entries.child), [], "nothing is left on the entry");
    } finally { await done(); }
  });
});
test("D3: a delegated child that moved on drops only the finish of its older ask", () => {
  const finish = (patch: object): InboxEvent => ({ type: "turn_end", outcome: "completed", detail: "", delegated: true, ...patch });
  for (const other of [{ type: "permission", requestId: "p", detail: "Push?" }, PR_FLAGS.ci!] as InboxEvent[]) {
    const flagged = reduce(newEntry("child"), other, at(1)), reason = needs(flagged)[0]!;
    assert.deepEqual(needs(reduce(flagged, finish({ moved: true }), at(3))), [reason], `${reason} alone`);
    const both = reduce(flagged, finish({ hasAsk: true }), at(2));
    assert.deepEqual(needs(reduce(both, finish({}), at(3))), ["finished", reason].sort(), "a turn that changed nothing keeps both");
    assert.deepEqual(reduce(both, finish({ moved: true }), at(3)).needs, { reasons: flagged.needs!.reasons, since: at(1) }, `${reason} beside the ask`);
  }
});
test("D3: only an open card that links a question holds its place when a delegated child moves on", () => {
  const card = (questionIds: string[]) => briefStep(null, { type: "create", id: "b", turnId: "t1", content: pickBrief({ agent: { kind: "action", ask: "Confirm the staging deployment" } }), flagged: true, seq: 1, questionIds }, at(1)).brief!;
  const moved = (questionIds: string[]) => briefStep(card(questionIds), { type: "moved_on" }, at(2)).brief!.state;
  assert.deepEqual([moved([]), moved(["Q1"])], ["superseded", "open"]);
  const asked = reduce(newEntry("child"), { type: "turn_end", outcome: "completed", detail: "", delegated: true, hasAsk: true }, at(1));
  const left = (state: "open" | "answered") => needs(reduce({ ...asked, brief: { ...card(["Q1"]), state } }, { type: "turn_end", outcome: "completed", detail: "", delegated: true, moved: true }, at(2)));
  assert.deepEqual([left("open"), left("answered")], [["finished"], []]);
});
test("D3: a delegated child that moved on leaves no finish and closes its card, unless the card links an open question", async t => {
  const edit = [{ type: "tool_call", name: "Edit", status: "completed", detail: { type: "edit", filePath: "a.ts" } }];
  for (const parent of ["local", "remote"]) for (const [questionIds, wrote] of [[[], false], [["Q1"], false], [["Q1"], true]] as [string[], boolean][]) await t.test(`${parent}, ${questionIds.length} questions${wrote ? ", the developer wrote to it" : ""}`, async () => {
    let now = Date.parse(at(1));
    const child = agent({ ...childEvent, parentServerId: "host-a" });
    const briefs: BriefHost = { sink: async () => {}, pr: async () => null, call: async () => ({ at: Date.parse(at(1)), turnId: "t1", call: { kind: "action", ask: "Confirm the staging deployment" }, questionIds }) };
    const { inbox, done } = await service([child, ...parent === "local" ? [agent({ id: "parent" })] : []], { briefs, now: () => now, directory: { serverId: async () => "host-b", turnItems: async () => edit } });
    try {
      await mark(inbox);
      for (const turn of ["t1", "t2", "t3"]) {
        await inbox.turnEnded(child, { kind: "completed" }, turn); now += 60_000;
        if (wrote) await inbox.apply([{ agentId: "child", event: { type: "message", from: "tom" }, brief: () => ({ type: "message", text: "How far along is it?" }) }]);
      }
      const e = (await inbox.store.snapshot()).entries.child;
      assert.deepEqual([needs(e), e.brief!.state, e.brief!.outcome], questionIds.length ? [["finished"], "open", null] : [[], "superseded", "The agent kept going"]);
      assert.deepEqual(briefViolations(e.brief!, new Set(questionIds)), []);
    } finally { await done(); }
  });
});
test("D3: a delegated child's card stays while its command runs, so the child hears how it ended", async t => {
  const edit = [{ type: "tool_call", name: "Edit", status: "completed", detail: { type: "edit", filePath: "a.ts" } }];
  for (const wrote of [false, true]) for (const asks of [false, true]) await t.test(`${asks ? "the command waits for the developer" : "it runs"}${wrote ? ", the developer wrote to the child" : ""}`, async () => {
    let now = Date.parse(at(1)), stated = true, pending = true;
    const child = agent({ ...childEvent });
    const briefs: BriefHost = { sink: async () => {}, pr: async () => null, workspaceId: async () => childEvent.workspaceId, call: async () => stated ? { at: now, turnId: "t1", call: { kind: "action", ask: "Rotate the staging API key", command: "make rotate" }, questionIds: [] } : null };
    const { inbox, done } = await service([agent({ id: "parent" }), child], { briefs, now: () => now, commandPending: async () => pending, directory: { turnItems: async () => edit } });
    const hears = async () => (await inbox.commandBriefs(childEvent.workspaceId, "make rotate")).map(b => b.agentId);
    const flagged = async () => { await inbox.refreshDirectory(); return (await inbox.list()).rows.filter(r => r.needs).map(r => r.agentId); };
    try {
      await mark(inbox);
      await inbox.turnEnded(child, { kind: "completed" }, "t1");
      const { id } = (await inbox.store.snapshot()).entries.child.brief!;
      await inbox.commandIs("child", id, { running: { at: at(2), terminal: "term", ...(asks ? { asks } : {}) } });
      if (wrote) await inbox.apply([{ agentId: "child", event: { type: "message", from: "tom" }, brief: () => ({ type: "message", text: "How far along is it?" }) }]);
      now += 60_000; stated = false;
      await inbox.turnEnded(child, { kind: "completed" }, "t2");
      const during = (await inbox.store.snapshot()).entries.child.brief!;
      assert.deepEqual([during.id, during.state, await hears()], [id, "open", ["child"]]);
      // It failed: the ask is back, and the next turn that changes something ends it as any other.
      await inbox.commandIs("child", id, { ran: { code: 2, ms: 900, at: at(3) } }); pending = false;
      if (!wrote) assert.deepEqual(await flagged(), ["child"]);
      now += 60_000;
      await inbox.turnEnded(child, { kind: "completed" }, "t3");
      assert.deepEqual(await hears(), []);
    } finally { await done(); }
  });
});
test("D3: a turn that only took in what Paseo wrote keeps an ask, for a delegated child and a plain agent", async t => {
  const call = (name: string, callId: string, more: object = {}) => ({ type: "tool_call", name, callId, status: "completed", error: null, detail: { type: "plain_text", text: "Text" }, ...more });
  const edit = { type: "tool_call", name: "Edit", callId: "e1", status: "completed", detail: { type: "edit", filePath: "a.ts" } };
  const written = {
    "a background job's end": call("task_notification", "task_notification_1", { metadata: { synthetic: true, source: "claude_task_notification", taskId: "1" } }),
    "a failed job's end": call("task_notification", "task_notification_2", { status: "failed", error: { message: "Exit 1" }, metadata: { synthetic: true, source: "claude_task_notification" } }),
    "a Codex reconnect": call("codex_retry", "retry-1", { metadata: { synthetic: true, source: "codex_stream_retry" } }),
    "its parent's message": call("agent_message", "paseo-agent-message:m1", { agentMessage: { event: "message", sender: { id: "parent" }, text: "Status?" } }),
    "another agent's finish": call("agent_finished", "paseo-agent-message:m2"),
    "a schedule": call("heartbeat", "paseo-system:m3"),
    "a PR update": call("change_request_update", "paseo-change-request:m4"),
  };
  const ask = "Confirm the staging deployment";
  for (const kind of ["plain", "local", "remote"]) for (const [name, item] of Object.entries(written)) for (const worked of [false, true]) await t.test(`${kind}: ${name}${worked ? " and an edit" : ""}`, async () => {
    let now = Date.parse(at(1)), stated = true, items: unknown[] = [edit];
    const child = agent({ ...childEvent, ...kind === "plain" ? { parentAgentId: null } : { parentServerId: "host-a" } });
    const briefs: BriefHost = { sink: async () => {}, pr: async () => null, call: async () => stated ? { at: now, turnId: "t1", call: { kind: "action", ask } } as never : null };
    const { inbox, done } = await service([child, ...kind === "local" ? [agent({ id: "parent" })] : []], { briefs, now: () => now, directory: { serverId: async () => "host-b", turnItems: async () => items } });
    try {
      await mark(inbox);
      await inbox.turnEnded(child, { kind: "completed" }, "t1");
      now += 60_000; stated = false; items = [item, ...worked ? [edit] : [], { type: "assistant_message", text: "Still waiting for your answer." }];
      await inbox.turnEnded(child, { kind: "completed" }, "t2");
      const e = (await inbox.store.snapshot()).entries.child;
      assert.deepEqual([needs(e), e.brief!.state, e.brief!.source], !worked ? [["finished"], "open", "agent"] : kind === "plain" ? [["finished"], "open", "none"] : [[], "superseded", "agent"]);
    } finally { await done(); }
  });
});
test("D3: a delegated child that moved on closes only its own standing ask, and clears a Later nothing is left for", async t => {
  const edit = [{ type: "tool_call", name: "Edit", status: "completed", detail: { type: "edit", filePath: "a.ts" } }];
  const cards = { "its ask": ["agent", "action", true, "superseded"], "Follow-up's PR card": ["followup", "review", true, "open"],
    "a done card": ["agent", "done", true, "open"], "an ask with no finish": ["agent", "action", false, "open"] } as const;
  for (const [name, [source, kind, finished, state]] of Object.entries(cards)) await t.test(name, async () => {
    const child = agent({ ...childEvent });
    let now = Date.parse(at(1));
    const { inbox, done } = await service([agent({ id: "parent" }), child], { now: () => now, briefs: { sink: async () => {}, pr: async () => null, call: async () => null }, directory: { turnItems: async () => edit } });
    try {
      await mark(inbox);
      await inbox.apply([{ agentId: "child", event: finished ? { type: "reconcile", detail: "Finished" } : PR_FLAGS.ci!,
        brief: (_prev, next) => ({ type: "create", id: "b", turnId: null, content: { ...pickBrief({ error: { message: "Look at this" } }), source, kind }, flagged: true, seq: next.seq, questionIds: [], workspaceId: childEvent.workspaceId }) },
        { agentId: "child", event: { type: "snooze", until: at(50) } }]);
      now += 60_000;
      await inbox.turnEnded(child, { kind: "completed" }, "t2");
      const e = (await inbox.store.snapshot()).entries.child;
      assert.deepEqual([e.brief!.id, e.brief!.state, needs(e), !!e.snooze], ["b", state, finished ? [] : ["ci"], !finished]);
    } finally { await done(); }
  });
});
test("R2: a card that closes after a later turn began ends the hooks' notes about it, and an open card keeps them", async t => {
  const edit = [{ type: "tool_call", name: "Edit", status: "completed", detail: { type: "edit", filePath: "a.ts" } }];
  for (const [name, delegated, questionIds] of [["a child moved on", true, []], ["a child's stored question answered", true, ["Q1"]], ["an answer recorded", false, []]] as const) await t.test(name, async () => {
    const notes: Record<string, string[]> = {}, chat: string[] = [], settled: string[] = [];
    let now = Date.parse(at(1)), stated = true;
    const child = agent({ ...childEvent, ...delegated ? {} : { parentAgentId: null } });
    const briefs: BriefHost = { sink: async (_id, b) => { chat.push(b.state); }, pr: async () => null, workspaceId: async () => childEvent.workspaceId, asks: async (id, ids) => { notes[id] = [...ids]; }, settled: async (_id, b) => { settled.push(b.id); },
      call: async () => stated ? { at: now, turnId: "t1", call: { kind: "action", ask: "Confirm the staging deployment" }, questionIds: [...questionIds] } : null };
    const { inbox, done } = await service([agent({ id: "parent" }), child], { briefs, now: () => now, directory: { turnItems: async () => edit } });
    try {
      await mark(inbox);
      await inbox.turnStarted(child, "t1");
      await inbox.turnEnded(child, { kind: "completed" }, "t1");
      now += 60_000; stated = false;
      await inbox.turnStarted(child, "t2");
      const asks = questionIds.length ? ["Q1"] : ["card"];
      assert.deepEqual([notes.child, chat], [asks, ["open"]], "its ask is still open");
      if (delegated) await inbox.turnEnded(child, { kind: "completed" }, "t2");
      if (questionIds.length) {
        assert.deepEqual(notes.child, asks, "its question is still open");
        await inbox.questionsChanged([{ id: childEvent.workspaceId, questions: [{ id: "Q1", answer: { choice: "A", at: at(2) } } as never] }]);
        assert.deepEqual(needs((await inbox.store.snapshot()).entries.child), []);
      }
      if (!delegated) await inbox.recordReply("child");
      const { brief } = (await inbox.store.snapshot()).entries.child;
      assert.notEqual(brief!.state, "open");
      assert.deepEqual([notes.child, chat, settled], [[], ["open"], []], "no chat row after the later turn, and its questions stay");
    } finally { await done(); }
  });
});
test("R2: Undo after Read or Dismiss brings an open ask back to the hooks' note, also when a later turn began", async t => {
  for (const dismissed of [false, true]) for (const later of [false, true]) await t.test(`${dismissed ? "Dismiss" : "Read"}${later ? " after a later turn began" : ""}`, async () => {
    const notes: Record<string, string[]> = {}, chat: string[] = [];
    const a = agent({ id: "a" });
    const { inbox, done } = await service([a], { briefs: { sink: async (_id, b) => { chat.push(b.state); }, pr: async () => null, asks: async (id, ids) => { notes[id] = [...ids]; },
      call: async () => ({ at: Date.parse(at(1)), turnId: "t1", call: { kind: "action", ask: "Confirm the staging deployment" } }) } });
    try {
      await mark(inbox);
      await inbox.turnStarted(a, "t1");
      await inbox.turnEnded(a, { kind: "completed" }, "t1");
      if (later) await inbox.turnStarted(a, "t2");
      await inbox.act({ action: "sign_off", agentIds: ["a"], ...(dismissed ? { dismissed: true } : {}) });
      assert.deepEqual([(await inbox.store.snapshot()).entries.a.brief!.state, notes.a], ["signed", []]);
      await inbox.act({ action: "undo", agentIds: ["a"] });
      const e = (await inbox.store.snapshot()).entries.a;
      assert.deepEqual([e.brief!.state, needs(e), notes.a, chat], ["open", ["finished"], ["card"], later ? ["open"] : ["open", "signed", "open"]]);
    } finally { await done(); }
  });
});
test("D3: a parent's archived row opens again only when its child raises something on it", async t => {
  const quiet: Record<string, (inbox: Inbox, child: AgentInfo) => Promise<unknown>> = {
    "a worker start": inbox => inbox.start(), "an answered prompt": (inbox, c) => inbox.permissionResolved(c, "p"), "a turn's start": (inbox, c) => inbox.turnStarted(c, "t1"),
    "a routine finish": (inbox, c) => inbox.turnEnded(c, { kind: "completed" }, "t1"), "a cancel": (inbox, c) => inbox.turnEnded(c, { kind: "canceled", reason: "Stopped" }, "t1") };
  const raised: Record<string, [string, (inbox: Inbox, child: AgentInfo, pauses: GuardPause[]) => Promise<unknown>]> = {
    "a failed turn": ["error", (inbox, c) => inbox.turnEnded(c, failure, "t1")], "a quota stop": ["error", (inbox, c) => inbox.turnEnded(c, { kind: "failed", error: { message: "You've hit your usage limit" } }, "t1")],
    "a crash": ["error", (inbox, c) => inbox.closed(c)], "a permission": ["permission", (inbox, c) => inbox.permissionRequested(c, { id: "q", title: "Push?" })],
    "a pause": ["paused", (inbox, _c, pauses) => { pauses.push({ id: "x", agentId: "child", turnId: "t1", phase: "attention", dismissed: false } as unknown as GuardPause); return inbox.observeGuard(); }] };
  const parent = async () => {
    const child = agent({ id: "child", parentAgentId: "main" }), pauses: GuardPause[] = [];
    const result = await unlisted([agent({ id: "main" }), child], { pauses });
    await result.inbox.apply([{ agentId: "main", event: { type: "reconcile", detail: "Finished" } }, { agentId: "main", event: { type: "permission", requestId: "p", detail: "Push?" } }]);
    await result.inbox.workspaceArchived("w1");
    return { ...result, child, pauses };
  };
  for (const [name, run] of Object.entries(quiet)) await t.test(`${name} leaves it archived`, async () => {
    const { inbox, child, done } = await parent();
    try {
      await run(inbox, child);
      const e = (await inbox.store.snapshot()).entries.main;
      assert.deepEqual([!!e.goneAt, needs(e)], [true, name === "an answered prompt" ? ["finished"] : ["finished", "permission"]]);
    } finally { await done(); }
  });
  for (const [name, [reason, run]] of Object.entries(raised)) await t.test(`${name} opens it, after a start that did not`, async () => {
    const { inbox, child, pauses, rows, done } = await parent();
    try {
      await inbox.turnStarted(child, "t1");
      await run(inbox, child, pauses);
      const shown = await rows();
      assert.deepEqual([shown.length, shown[0]![0], shown[0]!.includes(reason)], [1, "main", true]);
    } finally { await done(); }
  });
});
test("D3: a subagent's alert goes past an archived row between it and its root, and opens only the root's", async t => {
  const reasons = { failure: "error", crash: "error", permission: "permission", pause: "paused" } as const;
  for (const [kind, reason] of Object.entries(reasons)) await t.test(kind, async () => {
    const agents = [agent({ id: "main" }), agent({ id: "mid", parentAgentId: "main" }), agent({ id: "leaf", parentAgentId: "mid" })], leaf = agents[2], pauses: GuardPause[] = [];
    const { inbox, rows, done } = await unlisted(agents, { pauses });
    try {
      await inbox.apply(["main", "mid"].map(agentId => ({ agentId, event: { type: "crash", detail: "Old failure" } as const })));
      await inbox.workspaceArchived("w1");
      await inbox.turnStarted(leaf, "t1");
      if (kind === "failure") await inbox.turnEnded(leaf, failure, "t1");
      else if (kind === "crash") await inbox.closed(leaf);
      else if (kind === "permission") await inbox.permissionRequested(leaf, { id: "q", title: "Push?" });
      else { pauses.push({ id: "x", agentId: "leaf", turnId: "t1", phase: "attention", dismissed: false } as unknown as GuardPause); await inbox.observeGuard(); }
      const { entries } = await inbox.store.snapshot();
      assert.deepEqual([!!entries.main.goneAt, needs(entries.main).includes(reason), !!entries.mid.goneAt], [false, true, true]);
      assert.deepEqual((await rows()).map(r => r[0]), ["main"]);
    } finally { await done(); }
  });
});
test("D3: a parent's archived row stays archived when its child's prompt was answered while its card was built, or Paseo archives the parent meanwhile", async t => {
  for (const [name, archives] of [["answered", false], ["archived during a crash", true], ["archived while a crash looks up the child", true]] as const) await t.test(name, async () => {
    const main = agent({ id: "main" }), child = agent({ id: "child", parentAgentId: "main" });
    let during: (() => Promise<void>) | null = null;
    const now = async () => { const run = during; during = null; await run?.(); };
    const { inbox, archive, done } = await unlisted([main, child], { briefs: { sink: async () => {}, pr: async () => null, call: async () => null, workspaceId: async () => { await now(); return "w1"; } },
      directory: { agent: async (id, purpose) => { if (name.endsWith("the child") && id === "child" && purpose === "parent") await now(); return [main, child].find(a => a.id === id) ?? null; } } });
    try {
      await inbox.apply([{ agentId: "main", event: { type: "reconcile", detail: "Finished" } }]);
      if (!archives) await inbox.workspaceArchived("w1");
      await inbox.turnStarted(child, "t1");
      during = archives ? () => archive("main") : () => inbox.permissionResolved(child, "p");
      if (archives) await inbox.closed(child); else await inbox.permissionRequested(child, { id: "p", title: "Push?" });
      const e = (await inbox.store.snapshot()).entries.main;
      assert.deepEqual([during, !!e.goneAt, needs(e)], [null, true, ["finished"]]);
    } finally { await done(); }
  });
});
test("D3: a parent archived while its child's crash is raised keeps its archived row", async () => {
  const main = agent({ id: "main" }), child = agent({ id: "child", parentAgentId: "main" });
  let built = false, during: (() => Promise<void>) | null = null;
  const now = async () => { const run = during; during = null; await run?.(); };
  const { inbox, archive, done } = await unlisted([main, child], { briefs: { sink: async () => {}, pr: async () => null, call: async () => null, workspaceId: async () => { built = true; return "w1"; } },
    directory: { agent: async id => { const read = { ...id === "main" ? main : child }; if (built && id === "main") await now(); return read; } } });
  try {
    await inbox.turnStarted(child, "t1");
    built = false; during = () => archive("main");
    await inbox.closed(child);
    assert.equal(built, true);
    await now(); // no read of the parent after its card was built: archived right after the alert
    assert.equal(!!(await inbox.store.snapshot()).entries.main.goneAt, true);
  } finally { await done(); }
});
test("D3: a subagent's end clears what its missed start would have, and keeps an open ask", async t => {
  const cards = { "an error card without its flag": [{ error: { message: "Failed" } }, false, "superseded"], "a pause card without its flag": [{ paused: { note: null, resetsAt: null } }, false, "superseded"],
    "a finish that stated no ask": [{}, true, "superseded"], "an open ask": [{ agent: { kind: "action", ask: "Confirm the staging deployment" } }, true, "open"] } as const;
  for (const [name, [sources, flagged, state]] of Object.entries(cards)) for (const outcome of [{ kind: "completed" } as const, failure]) await t.test(`${name}, ${outcome.kind}`, async () => {
    const sub = agent({ id: "sub", parentAgentId: "main" });
    const { inbox, done } = await unlisted([agent({ id: "main" }), sub], { briefs: { sink: async () => {}, pr: async () => null, call: async () => null } });
    try {
      await inbox.apply([{ agentId: "sub", event: { type: "reconcile", detail: "Finished" }, brief: (_prev, next) => ({ type: "create", id: "b", turnId: null, content: pickBrief(sources as never), flagged: true, seq: next.seq, questionIds: [], workspaceId: "w1" }) }]);
      if (!flagged) await inbox.store.mutate(s => { s.entries.sub.needs = null; });
      await inbox.turnEnded(sub, outcome, "t1");
      const { sub: e, main } = (await inbox.store.snapshot()).entries;
      if (state === "open") { assert.equal(needs(e).includes("finished"), true); if (outcome.kind === "completed") assert.deepEqual([e.brief!.id, e.brief!.state], ["b", "open"]); }
      else assert.deepEqual([needs(e), e.brief!.state, main ? needs(main) : []], [[], state, outcome.kind === "failed" ? ["error"] : []]);
    } finally { await done(); }
  });
});
test("D3: a finish that stated no ask leaves no open card once its child reports elsewhere, and an ask stays", async t => {
  const edit = [{ type: "tool_call", name: "Edit", status: "completed", detail: { type: "edit", filePath: "a.ts" } }];
  for (const [workspaceId, asks, restarted] of [["w1", false, false], ["w1", true, false], ["w2", false, false], ["w2", true, false], ["w2", false, true]] as const) await t.test(`${workspaceId === "w1" ? "a subagent" : "a delegated child"}, ${asks ? "an ask" : "no ask"}${restarted ? ", its turn start missed" : ""}`, async () => {
    let now = Date.parse(at(1)), stated = asks, known = false;
    const chat: string[] = [];
    const parent = agent({ id: "main", workspaceId }), child = agent({ id: "child", parentAgentId: "main" });
    const { inbox, done } = await unlisted([parent, child], { now: () => now,
      briefs: { sink: async (_id, b) => { chat.push(b.state); }, pr: async () => null, call: async () => stated ? { at: now, turnId: "t1", call: { kind: "action", ask: "Confirm the staging deployment" } } : null },
      directory: { turnItems: async () => edit, agent: async id => { if (id === "child") return child; if (!known) throw new Error("Timed out"); return parent; } } });
    try {
      await inbox.turnEnded(child, { kind: "completed" }, "t1");
      const first = (await inbox.store.snapshot()).entries.child;
      assert.deepEqual([needs(first), first.brief?.source, first.brief?.state], [["finished"], asks ? "agent" : "none", "open"]);
      known = true; stated = false; now += 60_000;
      if (!restarted) await inbox.turnStarted(child, "t2");
      if (asks) assert.equal((await inbox.store.snapshot()).entries.child.brief!.state, "open", "its ask is still the developer's");
      else {
        await inbox.turnEnded(child, { kind: "completed" }, "t2");
        const e = (await inbox.store.snapshot()).entries.child;
        assert.deepEqual([needs(e), e.brief!.state, chat], [[], "superseded", ["open"]], "its chat row stays in its own turn");
      }
    } finally { await done(); }
  });
});
test("D3: a child's ask recorded before its parent was known gives way at its next changing turn, flagged, put off or sealed; one never flagged draws nowhere", async t => {
  const edit = [{ type: "tool_call", name: "Edit", status: "completed", detail: { type: "edit", filePath: "a.ts" } }];
  for (const how of ["flagged", "put off with Later", "sealed by a later turn", "never flagged"]) await t.test(how, async () => {
    let now = Date.parse(at(1)), stated = true, known = false;
    const parent = agent({ id: "main" }), child = agent({ id: "child", parentAgentId: "main" });
    const { inbox, rows, done } = await unlisted([parent, child], { now: () => now,
      briefs: { sink: async () => {}, pr: async () => null, call: async () => stated ? { at: now, turnId: "t1", call: { kind: "action", ask: "Confirm the staging deployment" } } : null },
      directory: { turnItems: async () => edit, agent: async id => { if (id === "child") return child; if (!known) throw new Error("Timed out"); return parent; } } });
    try {
      if (how === "never flagged") await inbox.apply([{ agentId: "child", event: { type: "set_finish_flags", value: false } }]);
      await inbox.turnEnded(child, { kind: "completed" }, "t1");
      if (how.startsWith("put off")) await inbox.apply([{ agentId: "child", event: { type: "snooze", until: at(50) } }]);
      known = true; stated = false; now += 60_000;
      if (how.startsWith("sealed")) await inbox.turnStarted(child, "t2");
      await inbox.turnEnded(child, { kind: "completed" }, "t2");
      const e = (await inbox.store.snapshot()).entries.child;
      assert.deepEqual([needs(e), e.brief!.state], [[], how === "never flagged" ? "open" : "superseded"]);
      assert.deepEqual((await rows()).filter(([id]) => id === "child"), []);
    } finally { await done(); }
  });
});
test("D3: a delegated child's offline ask settles with its stored question", async () => {
  const child = agent({ ...childEvent, requiresAttention: true, attentionReason: "finished", attentionTimestamp: at(2) });
  const briefs: BriefHost = { sink: async () => {}, pr: async () => null, workspaceId: async () => childEvent.workspaceId, call: async () => ({ at: Date.parse(at(1)), turnId: "t1", call: { kind: "action", ask: "Confirm the staging deployment" }, questionIds: ["Q1"] }) };
  const { inbox, done } = await service([agent({ id: "parent" }), child], { briefs, now: () => Date.parse(at(3)) });
  try {
    await mark(inbox);
    await inbox.start();
    const { brief } = (await inbox.store.snapshot()).entries.child;
    assert.deepEqual([brief!.questionIds, brief!.workspaceId], [["Q1"], childEvent.workspaceId]);
    await inbox.questionsChanged([{ id: childEvent.workspaceId, questions: [{ id: "Q1", closed: { at: at(3) } } as never] }]);
    const e = (await inbox.store.snapshot()).entries.child;
    assert.deepEqual([e.brief!.state, needs(e)], ["superseded", []]);
  } finally { await done(); }
});
test("D3: a subagent's outlived failure or pause card closes at its next turn, even when its flag is gone", async t => {
  for (const reason of ["error", "paused"] as const) await t.test(reason, async () => {
    const sub = agent({ id: "sub", parentAgentId: "main" });
    const { inbox, done } = await unlisted([agent({ id: "main" }), sub], { briefs: { sink: async () => {}, pr: async () => null, call: async () => null } });
    try {
      const content = pickBrief(reason === "error" ? { error: { message: "Compile failed" } } : { paused: { note: null, resetsAt: null } });
      await inbox.apply([{ agentId: "sub", event: { type: "crash", detail: "Failed" }, brief: (_prev, next) => ({ type: "create", id: "b", turnId: null, content, flagged: true, seq: next.seq, questionIds: [], workspaceId: "w1" }) }]);
      await inbox.store.mutate(s => { s.entries.sub.needs = null; });
      const { seq } = (await inbox.store.snapshot()).entries.sub;
      await inbox.turnStarted(sub, "t1");
      const once = (await inbox.store.snapshot()).entries.sub;
      assert.deepEqual([once.brief!.state, once.seq], ["superseded", seq], "no flag changed");
      await inbox.turnStarted(sub, "t2");
      assert.equal((await inbox.store.snapshot()).entries.sub, once, "a later turn writes nothing");
    } finally { await done(); }
  });
});
test("D3: an archived subagent's turn is its parent's from the start, and what the developer must still answer stays", async t => {
  const ask = { agent: { kind: "action", ask: "Confirm the staging deployment" } } as const, failed = { error: { message: "Compile failed" } };
  const cases: Record<string, [InboxEvent[], Parameters<typeof pickBrief>[0], string[], string[], boolean]> = {
    "an old failure": [[{ type: "crash", detail: "Failed" }], failed, [], [], true],
    "an old pause": [[{ type: "paused", pauseId: "x", detail: "Paused" }], { paused: { note: null, resetsAt: null } }, [], [], true],
    "an open prompt beside a failure": [[{ type: "permission", requestId: "p", detail: "Push?" }, { type: "crash", detail: "Failed" }], failed, [], ["permission"], false],
    "an open ask beside a failure": [[{ type: "reconcile", detail: "Finished" }, { type: "crash", detail: "Failed" }], ask, [], ["finished"], false],
    "an open question beside a failure": [[{ type: "reconcile", detail: "Finished" }, { type: "crash", detail: "Failed" }], ask, ["Q1"], ["finished"], false],
  };
  for (const [name, [events, sources, questionIds, left, parents]] of Object.entries(cases)) await t.test(name, async () => {
    const sub = agent({ id: "sub", parentAgentId: "main" }); let own = 0;
    const { inbox, done } = await unlisted([agent({ id: "main" }), sub], { briefs: { sink: async () => {}, pr: async () => null, call: async () => null }, directory: { turnStart: async () => { own++; return []; } } });
    try {
      await inbox.apply(events.map(event => ({ agentId: "sub", event })));
      await inbox.apply([{ agentId: "sub", event: events.at(-1)!, brief: (_prev, next) => ({ type: "create", id: "b", turnId: null, content: pickBrief(sources), flagged: true, seq: next.seq, questionIds, workspaceId: "w1" }) }]);
      await inbox.archived(["sub"]);
      await inbox.turnStarted(sub, "t2");
      const e = (await inbox.store.snapshot()).entries.sub;
      assert.deepEqual([own, !!e.goneAt, needs(e), e.brief!.state], [parents ? 0 : 1, false, left, "agent" in sources ? "open" : "superseded"]);
    } finally { await done(); }
  });
});
test("D3: an archived child's ask is kept through the end of its turn, and is open again when the child is back", async t => {
  const edit = [{ type: "tool_call", name: "Edit", status: "completed", detail: { type: "edit", filePath: "a.ts" } }];
  const ends = { completed: { kind: "completed" }, failed: failure, canceled: { kind: "canceled", reason: "archived" } } as const;
  for (const [kind, patch] of Object.entries({ "a subagent": {}, "a delegated child": { workspaceId: "w2" }, "a plain agent": { parentAgentId: null } })) for (const [end, outcome] of Object.entries(ends)) await t.test(`${kind}, ${end}`, async () => {
    const child = agent({ id: "child", parentAgentId: "main", ...patch });
    const { inbox, rows, archive, done } = await unlisted([agent({ id: "main" }), child], { briefs: { sink: async () => {}, pr: async () => null, call: async () => null }, directory: { turnItems: async () => edit } });
    try {
      await inbox.apply([{ agentId: "child", event: { type: "reconcile", detail: "Finished" }, brief: (_prev, next) => ({ type: "create", id: "b", turnId: null, content: pickBrief({ agent: { kind: "action", ask: "Confirm the staging deployment" } }), flagged: true, seq: next.seq, questionIds: [], workspaceId: child.workspaceId! }) }]);
      await archive("child");
      await inbox.turnEnded(child, outcome, "t1");
      const gone = (await inbox.store.snapshot()).entries.child;
      assert.deepEqual([!!gone.goneAt, needs(gone), gone.brief!.state], [true, ["finished"], "open"]);
      child.archivedAt = null;
      await inbox.turnStarted(child, "t2");
      const back = (await inbox.store.snapshot()).entries.child;
      assert.deepEqual([back.goneAt, back.brief!.state], [null, "open"]);
      assert.deepEqual((await rows()).filter(([id]) => id === "child"), [["child", "finished"]]);
    } finally { await done(); }
  });
});
test("D3: a subagent's leftover finish is cleared only from the entry as it is at the write", async t => {
  const ask = pickBrief({ agent: { kind: "action", ask: "Confirm the staging deployment" } });
  for (const meanwhile of ["archived", "asked"]) await t.test(meanwhile, async () => {
    const sub = agent({ id: "sub", parentAgentId: "main" });
    const { inbox, done } = await unlisted([agent({ id: "main" }), sub], { briefs: { sink: async () => {}, pr: async () => null, call: async () => null } });
    const finish = (id: string, content: ReturnType<typeof pickBrief>) => inbox.apply([{ agentId: "sub", event: { type: "reconcile", detail: "Finished" }, brief: (_prev, next) => ({ type: "create", id, turnId: null, content, flagged: true, seq: next.seq, questionIds: [], workspaceId: "w1" }) }]);
    try {
      await finish("b", pickBrief({}));
      const mutate = inbox.store.mutate.bind(inbox.store); let first = true, before: Entry | undefined;
      inbox.store.mutate = (async (change: never) => {
        if (first) { first = false; await (meanwhile === "archived" ? inbox.archived(["sub"]) : finish("b2", ask)); before = (await inbox.store.snapshot()).entries.sub; }
        return mutate(change);
      }) as typeof inbox.store.mutate;
      await inbox.turnEnded(sub, { kind: "completed" }, "t1");
      assert.ok(before, "the clear reached its write");
      assert.deepEqual((await inbox.store.snapshot()).entries.sub, before);
    } finally { await done(); }
  });
});
test("D3: a helper archived or run after its lookup is read as it is now, and Paseo is asked about it once", async t => {
  const helper = (archivedAt: string | null) => ({ ...raw("helper", "helpers"), background: true, archivedAt });
  const run = (d: DaemonDirectory) => d.turnStarted({ id: "helper" } as Parameters<typeof d.turnStarted>[0], "t1"), archive = (d: DaemonDirectory) => d.agentArchived("helper", at(2));
  const cases: Record<string, [string | null, ((d: DaemonDirectory) => void)[], string[]]> = {
    "archived": [null, [archive], ["finished"]],
    "run again": [at(1), [run], []],
    "run again, then archived again": [at(1), [run, archive], ["finished"]],
  };
  for (const [name, [was, events, left]] of Object.entries(cases)) for (const inFlight of [false, true]) await t.test(`${name}${inFlight ? ", its lookup in flight" : ""}`, async () => {
    let shared!: DaemonDirectory, answer = () => {}, hold = false;
    const { inbox, reads, done } = await slowParents([launched("child", "helper")], async () => { if (hold) await new Promise<void>(resolve => { answer = resolve; }); return helper(was); }, 5_000, { shared: d => { shared = d; } });
    try {
      hold = inFlight;
      const looked = inbox.refreshDirectory();
      if (inFlight) while (!reads.length) await new Promise(resolve => setImmediate(resolve)); else await looked;
      for (const event of events) event(shared);
      answer(); await looked;
      await inbox.turnEnded({ id: "child", workspaceId: "ws-child", parentAgentId: "helper" }, { kind: "completed" }, "t1");
      const e = (await inbox.store.snapshot()).entries.child;
      assert.deepEqual([e ? needs(e) : [], reads], [left, ["helper"]]);
    } finally { await done(); }
  });
});
test("D3: a parent looked up as archived reads live once it runs, and an archived helper is still asked about once", async () => {
  const child = raw("child", "shared", { "paseo.parent-agent-id": "parent" }), parent = { ...raw("parent", "shared"), archivedAt: at(1) }, helper = { ...raw("helper", "helpers"), background: true, archivedAt: at(1) };
  const reads: string[] = [];
  const client = { fetchAgents: async () => ({ entries: [{ agent: { ...child } }], pageInfo: { hasMore: false } }), fetchWorkspaces: async () => ({ entries: [], pageInfo: { hasMore: false } }), listProjects: async () => ({ projects: [] }),
    fetchAgent: async (id: string) => { reads.push(id); return { agent: { ...id === "parent" ? parent : helper } }; } } as unknown as Daemon;
  const connect: typeof withDaemon = async work => work(client);
  const shared = new DaemonDirectory(connect), directory = daemonDirectory(shared, connect);
  const archivedAt = async (id: string) => (await directory.agent(id, "parent"))!.archivedAt;
  await directory.agents();
  assert.deepEqual([await archivedAt("parent"), await archivedAt("helper")], [at(1), at(1)]);
  await shared.read({ fresh: "agents" }); // the new list leaves archived agents out
  assert.deepEqual([await archivedAt("parent"), await archivedAt("helper"), reads], [at(1), at(1), ["parent", "helper"]]);
  Object.assign(parent, { archivedAt: null, status: "running" });
  shared.turnStarted({ id: "parent" } as Parameters<typeof shared.turnStarted>[0], "t1");
  assert.deepEqual(await Promise.all([archivedAt("parent"), archivedAt("parent")]), [null, null]);
  assert.deepEqual(reads, ["parent", "helper", "parent"]);
});
test("D3: a parent that runs while its lookup is in flight reads live, and one archived after that reads archived", async t => {
  for (const archivedAgain of [false, true]) await t.test(archivedAgain ? "archived again" : "running", async () => {
    let answer = () => {}, reads = 0;
    const client = { fetchAgents: async () => ({ entries: [], pageInfo: { hasMore: false } }), fetchWorkspaces: async () => ({ entries: [], pageInfo: { hasMore: false } }), listProjects: async () => ({ projects: [] }),
      fetchAgent: async () => { reads++; await new Promise<void>(resolve => { answer = resolve; }); return { agent: { ...raw("parent", "shared"), archivedAt: at(1) } }; } } as unknown as Daemon;
    const connect: typeof withDaemon = async work => work(client);
    const shared = new DaemonDirectory(connect), directory = daemonDirectory(shared, connect);
    await directory.agents();
    const asked = directory.agent("parent", "parent");
    while (!reads) await new Promise(resolve => setImmediate(resolve));
    shared.turnStarted({ id: "parent" } as Parameters<typeof shared.turnStarted>[0], "t1");
    if (archivedAgain) shared.agentArchived("parent", at(2));
    answer();
    const { archivedAt } = (await asked)!;
    assert.deepEqual([!!archivedAt, !!(await directory.agent("parent", "parent"))!.archivedAt, !!shared.withArchived(["parent"], []).length, reads], [archivedAgain, archivedAgain, archivedAgain, 1]);
  });
});
test("D3: a parent archived while the next pause is looked up keeps its archived row", async () => {
  const agents = ["a", "b"].flatMap(x => [agent({ id: `main-${x}` }), agent({ id: `sub-${x}`, parentAgentId: `main-${x}` })]);
  const pauses = ["a", "b"].map(x => ({ id: x, agentId: `sub-${x}`, turnId: "t1", phase: "attention", dismissed: false }) as unknown as GuardPause);
  let archives = false;
  const { inbox, archive, done } = await unlisted(agents, { pauses, directory: { agent: async id => { if (archives && id === "sub-b") { archives = false; await archive("main-a"); } return agents.find(a => a.id === id) ?? null; } } });
  try {
    await inbox.apply(["main-a", "main-b"].map(agentId => ({ agentId, event: { type: "reconcile", detail: "Finished" } as const })));
    await inbox.archived(["main-a", "main-b"]); // Paseo has unarchived both since
    archives = true;
    await inbox.observeGuard();
    const { entries } = await inbox.store.snapshot();
    assert.deepEqual([archives, !!entries["main-a"].goneAt, !!entries["main-b"].goneAt, needs(entries["main-b"]).includes("paused")], [false, true, false, true]);
  } finally { await done(); }
});
test("D3: a prompt asked under an answered one's id while that is cleared goes with its own answer", async () => {
  let now = Date.parse(at(1)), during: (() => Promise<void>) | null = null;
  const main = agent({ id: "main", pendingPermissionIds: [] }), a = agent({ id: "a", parentAgentId: "main", pendingPermissionIds: [] }), b = agent({ id: "b", parentAgentId: "main", pendingPermissionIds: [] });
  const other = agent({ id: "other", parentAgentId: "gone", pendingPermissionIds: ["p"] }), all = [main, a, b, other]; // asks whether `other` reports to main, which takes a lookup
  const { inbox, done } = await unlisted(all, { now: () => now, directory: { agent: async id => { if (id === "gone") { const run = during; during = null; await run?.(); } return all.find(x => x.id === id) ?? null; } } });
  const shown = async () => needs((await inbox.store.snapshot()).entries.main!);
  try {
    await inbox.permissionRequested(a, { id: "p", title: "Push?" }); now += 31_000;
    during = async () => { now++; await inbox.permissionRequested(b, { id: "p", title: "Deploy?" }); };
    await inbox.reconcilePermissions();
    assert.deepEqual([during, await shown()], [null, ["permission"]]);
    await inbox.permissionResolved(b, "p");
    assert.deepEqual(await shown(), []);
  } finally { await done(); }
});
test("D3: a child's own row and its parent's each name their agent", async () => {
  const { inbox, done } = await unlisted([agent({ id: "main" }), agent({ id: "child", parentAgentId: "main" })]);
  const named = async () => { await inbox.refreshDirectory(); return (await inbox.list()).rows.map(r => [r.agentId, r.multiRoot]); };
  try {
    await inbox.apply([{ agentId: "main", event: { type: "reconcile", detail: "Finished" } }]);
    assert.deepEqual(await named(), [["main", false]]);
    await inbox.apply([{ agentId: "child", event: { type: "crash", detail: "Failed" } }]);
    assert.deepEqual((await named()).sort(), [["child", true], ["main", true]]);
  } finally { await done(); }
});
test("R2: an answer forgets only its own prompt, not one whose request id ends the same way", async () => {
  const main = agent({ id: "main" });
  const { inbox, done } = await service([main]);
  try {
    await mark(inbox);
    for (const id of ["1", "tool:1"]) await inbox.permissionRequested(main, { id, title: "Push?" });
    await inbox.permissionResolved(main, "1");
    assert.deepEqual(inbox.pendingPermissions(), ["main"], "the other prompt still shows");
    await inbox.permissionResolved(main, "tool:1");
    assert.deepEqual(inbox.pendingPermissions(), []);
  } finally { await done(); }
});
test("D3: a prompt from before Follow-up started clears once answered, whatever a child that reports elsewhere shows", async t => {
  const parents: Record<string, { parent: AgentInfo | null; above?: AgentInfo[]; host?: string; fails?: boolean; stays: boolean }> = {
    "its parent is on another host": { parent: null, host: "host-a", stays: false },
    "its parent is archived": { parent: agent({ id: "parent", parentAgentId: "main", archivedAt: at(0) }), stays: false },
    "its parent is a helper that reports to nobody": { parent: agent({ id: "parent", background: true }), stays: false },
    "its parent is a helper of the main agent": { parent: agent({ id: "parent", parentAgentId: "main", background: true }), stays: true },
    "its parent can't be looked up": { parent: null, fails: true, stays: true },
    "it is ten levels below the main agent": { parent: agent({ id: "parent", parentAgentId: "up-1", pendingPermissionIds: [] }), stays: true,
      above: Array.from({ length: 8 }, (_, i) => agent({ id: `up-${i + 1}`, parentAgentId: i === 7 ? "main" : `up-${i + 2}`, pendingPermissionIds: [] })) },
    "a helper's own parent can't be looked up": { parent: agent({ id: "parent", parentAgentId: "gone", background: true }), stays: true },
  };
  for (const [name, { parent, above = [], host, fails, stays }] of Object.entries(parents)) await t.test(name, async () => {
    let now = Date.parse(at(1));
    const main = agent({ id: "main", pendingPermissionIds: ["own"] }), child = agent({ id: "child", parentAgentId: "parent", parentServerId: host ?? null, pendingPermissionIds: ["p"] });
    const agents = [main, child, ...parent ? [parent] : [], ...above];
    const { inbox, rows, done } = await unlisted(agents, { now: () => now, directory: { serverId: async () => "host-b",
      agent: async id => { if (id === "gone" || fails && id === "parent") throw new Error("Unavailable"); return agents.find(a => a.id === id) ?? null; } } });
    try {
      await inbox.apply([{ agentId: "main", event: { type: "permission", requestId: "import", detail: "Waiting for your answer" } }]);
      now += 31_000;
      await inbox.reconcilePermissions();
      assert.deepEqual(await rows(), [["main", "permission"]], "still open in Paseo");
      main.pendingPermissionIds = [];
      await inbox.reconcilePermissions();
      assert.deepEqual(await rows(), stays ? [["main", "permission"]] : []);
      child.pendingPermissionIds = [];
      await inbox.reconcilePermissions();
      assert.deepEqual(await rows(), []);
    } finally { await done(); }
  });
});
test("D3: an answered permission clears though an unrelated agent's prompt has the same id", async t => {
  for (const holder of ["an unrelated agent", "the agent that asked", "another subagent that asked", "an agent that left the family since", "an unrelated agent, after a restart", "a subagent, after a restart"]) await t.test(holder, async () => {
    let now = Date.parse(at(1));
    const main = agent({ id: "main", pendingPermissionIds: [] }), other = agent({ id: "other", pendingPermissionIds: [] });
    const mid = agent({ id: "mid", parentAgentId: "main", pendingPermissionIds: [] });
    const sub = agent({ id: "sub", parentAgentId: "mid", pendingPermissionIds: ["p"] }), second = agent({ id: "second", parentAgentId: "main", pendingPermissionIds: [] });
    const { inbox, rows, done } = await unlisted([main, other, mid, sub, second], { now: () => now });
    try {
      if (holder.endsWith("after a restart")) await inbox.apply([{ agentId: "main", event: { type: "permission", requestId: "p", detail: "Push?" } }]);
      else await inbox.permissionRequested(sub, { id: "p", title: "Push?" });
      if (holder === "another subagent that asked") await inbox.permissionRequested(second, { id: "p", title: "Push?" });
      const shows = holder.startsWith("an unrelated agent") ? other : holder === "another subagent that asked" ? second : sub;
      if (holder === "an agent that left the family since") mid.workspaceId = "w2";
      sub.pendingPermissionIds = []; shows.pendingPermissionIds = ["p"];
      now += 31_000;
      await inbox.reconcilePermissions();
      assert.deepEqual(await rows(), holder.startsWith("an unrelated agent") ? [] : [["main", "permission"]]);
      shows.pendingPermissionIds = [];
      await inbox.reconcilePermissions();
      assert.deepEqual(await rows(), []);
    } finally { await done(); }
  });
});
test("D3: a prompt asked again under the same id while Follow-up checks for its answer stays", async () => {
  let now = Date.parse(at(1)), release!: () => void, looking!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), waits = new Promise<void>(resolve => { looking = resolve; });
  const main = agent({ id: "main", pendingPermissionIds: [] }), asks = agent({ id: "asks", workspaceId: "w2", pendingPermissionIds: [] });
  const agents = [asks, main, agent({ id: "child", parentAgentId: "far", pendingPermissionIds: ["q"] })];
  const { inbox, rows, done } = await unlisted(agents, { now: () => now, briefs: { sink: async () => {}, pr: async () => null, call: async () => null },
    directory: { agent: async id => { if (id !== "far") return agents.find(a => a.id === id) ?? null; looking(); await gate; return null; } } });
  try {
    await inbox.permissionRequested(asks, { id: "p", title: "Push?" });
    await inbox.apply([{ agentId: "main", event: { type: "permission", requestId: "import", detail: "Waiting for your answer" } }]);
    now += 31_000;
    const check = inbox.reconcilePermissions();
    await waits;
    asks.pendingPermissionIds = ["p"];
    await inbox.permissionRequested(asks, { id: "p", title: "Push again?" });
    release();
    await check;
    const { entries } = await inbox.store.snapshot();
    assert.deepEqual([needs(entries.asks), entries.asks.brief?.state, needs(entries.main), inbox.pendingPermissions()], [["permission"], "open", [], ["asks"]]);
    asks.pendingPermissionIds = []; now += 31_000;
    await inbox.reconcilePermissions();
    assert.deepEqual([await rows(), inbox.pendingPermissions()], [[], []], "answered now");
  } finally { await done(); }
});
test("D3: a prompt asked again while its earlier answer is cleared is still remembered", async () => {
  const sub = agent({ id: "sub", parentAgentId: "main", pendingPermissionIds: [] });
  const { inbox, done } = await unlisted([agent({ id: "main" }), sub]);
  try {
    await inbox.permissionRequested(sub, { id: "p", title: "Push?" });
    const snapshot = inbox.store.snapshot.bind(inbox.store);
    let cleared = false;
    inbox.store.snapshot = async () => {
      const state = await snapshot();
      if (!cleared && !state.entries.main?.needs) { cleared = true; await inbox.permissionRequested(sub, { id: "p", title: "Push again?" }); }
      return state;
    };
    await inbox.permissionResolved(sub, "p");
    inbox.store.snapshot = snapshot;
    assert.deepEqual([cleared, needs((await snapshot()).entries.main), inbox.pendingPermissions()], [true, ["permission"], ["main"]]);
  } finally { await done(); }
});
test("D3: the list rolls a helper's child up as its turns do, also when Paseo's list has the helper", async () => {
  const { inbox, done } = await service([agent({ id: "helper", background: true }), agent({ id: "leaf", parentAgentId: "helper", status: "running" })]);
  try {
    await mark(inbox); await inbox.refreshDirectory();
    assert.deepEqual([(await inbox.list()).rows.some(r => r.agentId === "leaf"), (await inbox.root({ id: "leaf", workspaceId: "w1", parentAgentId: "helper" })).rootId], [true, "leaf"]);
  } finally { await done(); }
});
test("D3: a prompt asked again while Follow-up reads Paseo's list is still remembered", async () => {
  let release!: () => void, reading: (() => void) | null = null;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const main = agent({ id: "main" }), sub = agent({ id: "sub", parentAgentId: "main", pendingPermissionIds: [] as string[] });
  const { inbox, done } = await unlisted([main, sub], { directory: { agents: async () => { const list = structuredClone([main, sub]); if (reading) { reading(); await gate; } return list; } } });
  try {
    await inbox.permissionRequested(sub, { id: "p", title: "Push?" });
    await inbox.store.mutate(s => { s.entries.main.needs = null; });
    const read = new Promise<void>(resolve => { reading = resolve; });
    const check = inbox.reconcilePermissions();
    await read;
    await inbox.permissionRequested(sub, { id: "p", title: "Push again?" });
    release();
    await check;
    assert.deepEqual([needs((await inbox.store.snapshot()).entries.main), inbox.pendingPermissions()], [["permission"], ["main"]]);
    await inbox.store.mutate(s => { s.entries.main.needs = null; });
    await inbox.reconcilePermissions();
    assert.deepEqual(inbox.pendingPermissions(), [], "forgotten once Paseo no longer shows it");
  } finally { await done(); }
});
test("D3: a subagent brought back unseen reports to its parent, and only what still needs the developer is its own", async t => {
  const content = pickBrief({ error: { message: "Failed" } });
  for (const asked of [false, true]) for (const [before, outcome] of [["error", "completed"], ["paused", "completed"], ["error", "failed"], ["permission", "completed"]] as const) await t.test(`${before}, then ${outcome}${asked ? " after a needs_you" : ""}`, async () => {
    const sub = agent({ id: "sub", parentAgentId: "main", pendingPermissionIds: ["p"] });
    const { inbox, rows, archive, done } = await unlisted([agent({ id: "main" }), sub], { briefs: { sink: async () => {}, pr: async () => null, call: async () => null } });
    try {
      await inbox.apply([{ agentId: "sub", event: before === "error" ? { type: "crash", detail: "Failed" } : before === "paused" ? { type: "paused", pauseId: "x", detail: "Limit" } : { type: "permission", requestId: "p", detail: "Push?" },
        ...before === "error" ? { brief: (_prev, next) => ({ type: "create", id: "b", turnId: null, content, flagged: true, seq: next.seq, questionIds: [], workspaceId: "w1" }) } : {} }]);
      await archive("sub");
      sub.archivedAt = null; // its turn started while no worker ran
      if (asked) await inbox.reopen("sub", true);
      await inbox.turnEnded(sub, outcome === "failed" ? failure : { kind: "completed" }, "t1");
      const shown = await rows();
      if (before === "permission") assert.deepEqual(shown.map(r => [r[0], r.includes("permission")]), [["sub", true]]);
      else assert.deepEqual(shown, outcome === "failed" ? [["main", "error"]] : []);
      if (before === "error") assert.equal((await inbox.store.snapshot()).entries.sub.brief?.state, "superseded", "its old card closes");
    } finally { await done(); }
  });
});
test("R2: a prompt whose answer never arrived stops counting once Paseo no longer shows it", async t => {
  for (const how of ["the developer's message", "a sign-off"]) await t.test(how, async () => {
    const main = agent({ id: "main", pendingPermissionIds: ["p"] });
    const { inbox, done } = await service([main]);
    try {
      await mark(inbox);
      await inbox.permissionRequested(main, { id: "p", title: "Push?" });
      if (how === "a sign-off") await inbox.act({ action: "sign_off", agentIds: ["main"] });
      else await inbox.apply([{ agentId: "main", event: { type: "message", from: "tom" } }]);
      await inbox.reconcilePermissions();
      assert.deepEqual(inbox.pendingPermissions(), ["main"], "the prompt still shows");
      main.pendingPermissionIds = [];
      await inbox.reconcilePermissions();
      assert.deepEqual(inbox.pendingPermissions(), []);
    } finally { await done(); }
  });
});
test("R2: a prompt whose flag went stays while Paseo shows it or can't say, and goes with its agent", async t => {
  const lists: Record<string, [AgentInfo[], string[]]> = {
    "still shown": [[agent({ id: "main", pendingPermissionIds: ["other", "p"] })], ["main"]],
    "unknown": [[agent({ id: "main", pendingPermissionIds: null })], ["main"]],
    "agent gone": [[agent({ id: "other" })], []],
  };
  for (const [name, [listed, left]] of Object.entries(lists)) await t.test(name, async () => {
    let agents = [agent({ id: "main", pendingPermissionIds: ["p"] })];
    const { inbox, done } = await service(agents, { directory: { agents: async () => agents, agent: async id => agents.find(a => a.id === id) ?? null } });
    try {
      await mark(inbox);
      await inbox.permissionRequested(agents[0]!, { id: "p", title: "Push?" });
      await inbox.act({ action: "sign_off", agentIds: ["main"] });
      agents = listed;
      await inbox.reconcilePermissions();
      assert.deepEqual(inbox.pendingPermissions(), left);
    } finally { await done(); }
  });
});
test("D3: a parent archived after its lookup reports for nobody once the agent list is read again", async () => {
  const child = { ...launched("child", "parent"), workspaceId: "shared" }, parent = raw("parent", "shared");
  const client = { fetchAgents: async () => ({ entries: [{ agent: child }], pageInfo: { hasMore: false } }), fetchWorkspaces: async () => ({ entries: [], pageInfo: { hasMore: false } }), listProjects: async () => ({ projects: [] }),
    fetchAgent: async () => ({ agent: { ...parent } }) } as unknown as Daemon;
  const connect: typeof withDaemon = async work => work(client);
  const shared = new DaemonDirectory(connect), directory = daemonDirectory(shared, connect);
  await directory.agents();
  assert.equal((await directory.agent("parent", "parent"))?.archivedAt ?? null, null);
  parent.archivedAt = at(2);
  shared.agentArchived("parent", at(2));
  await shared.read({ fresh: "agents" });
  assert.equal((await directory.agent("parent", "parent"))?.archivedAt, at(2));
});
test("D3: an ask from before a delegated child's last brief stays settled when the worker starts", async () => {
  const child = agent({ ...childEvent, requiresAttention: true, attentionReason: "finished", attentionTimestamp: at(5) });
  const briefs: BriefHost = { sink: async () => {}, pr: async () => null, call: async () => ({ at: Date.parse(at(1)), turnId: "t1", call: { kind: "action", ask: "Confirm the staging deployment" } }) };
  let now = Date.parse(at(2));
  const { inbox, done } = await service([agent({ id: "parent" }), child], { briefs, now: () => now });
  try {
    await mark(inbox);
    await inbox.turnEnded(child, { kind: "completed" }, "t1");
    await inbox.act({ action: "sign_off", agentIds: ["child"] });
    now = Date.parse(at(6));
    await inbox.start();
    assert.deepEqual(needs((await inbox.store.snapshot()).entries.child), []);
  } finally { await done(); }
});
test("D3: an answer after a worker restart clears the permission from its parent or from the agent itself", async t => {
  for (const [on, parentAgentId] of [["main", "main"], ["sub", null]] as const) await t.test(on, async () => {
    const dir = fileTempDir("inbox-");
    const agents = [agent({ id: "main" }), agent({ id: "sub", parentAgentId })];
    const first = await service(agents, { dir }), next = await service(agents, { dir });
    try {
      await mark(first.inbox);
      await first.inbox.permissionRequested(agents[1], { id: "p", title: "Push?" });
      assert.deepEqual(needs((await next.inbox.store.snapshot()).entries[on]), ["permission"]);
      await next.inbox.permissionResolved(agents[1], "p");
      assert.deepEqual(needs((await next.inbox.store.snapshot()).entries[on]), []);
    } finally { await first.done(); }
  });
});
test("D3: a delegated main agent's ask and failure each count, even before a direct message", async t => {
  for (const host of ["local", "remote"]) await t.test(host, async () => {
    const child = agent({ ...childEvent, parentServerId: "host-a" });
    const agents = host === "local" ? [agent({ id: "parent" }), child] : [child];
    const { inbox, done } = await service(agents, {
      directory: { serverId: async () => "host-b", workspaces: async () => [{ id: "workspace-b", name: "Child" }] },
      briefs: { sink: async () => {}, pr: async () => null, call: async () => ({
        at: Date.parse(at(1)), turnId: "ask", call: { kind: "action", ask: "Confirm the staging deployment" },
      }) },
    });
    try {
      await inbox.turnEnded(childEvent, { kind: "completed" }, "ask");
      const { rows } = await inbox.list();
      assert.equal(rows[0].brief?.kind, "action");
      assert.equal(rows[0].delegatedFrom, "parent");
      assert.equal(childNeeds(rows), 1);
      await inbox.act({ action: "sign_off", agentIds: ["child"] });
      await inbox.turnEnded(childEvent, { kind: "failed", error: { message: "Compile failed" } }, "failed");
      assert.deepEqual(needs((await inbox.store.snapshot()).entries.child), ["error"]);
      assert.equal(childNeeds((await inbox.list()).rows), 1);
    } finally { await done(); }
  });
});
test("D3: a remote launch's finish asks nothing even after a direct message, and the list still knows the parent", async () => {
  const child = agent({ ...childEvent, parentServerId: "host-a" });
  const { inbox, done } = await service([child], {
    tails: { child: [{ type: "user_message", text: "Please also add tests" }] },
    directory: { serverId: async () => "host-b", workspaces: async () => [{ id: "workspace-b", name: "Child" }] },
  });
  try {
    await inbox.turnStarted(childEvent, "direct");
    await inbox.turnEnded(childEvent, { kind: "completed" }, "direct");
    assert.deepEqual(needs((await inbox.store.snapshot()).entries.child), ["finished"]);
    const { rows } = await inbox.list();
    assert.equal(rows[0].delegatedFrom, "parent");
    assert.ok(quietFinish(rows[0], "child"), "inbox_list doesn't flag it");
    assert.equal(childNeeds(rows), 0, "the finish asks nothing");
  } finally { await done(); }
});
test("D3: permission reconciliation stops at the delegated workspace on either host", async t => {
  for (const host of ["local", "remote"]) await t.test(host, async () => {
    const child = agent({ ...childEvent, parentServerId: "host-a", pendingPermissionIds: ["p"] });
    const agents = host === "local" ? [agent({ id: "parent", pendingPermissionIds: [] }), child] : [child];
    let now = Date.parse(at(1));
    const { inbox, done } = await service(agents, { now: () => now, directory: { serverId: async () => "host-b" } });
    try {
      await inbox.permissionRequested(childEvent, { id: "p", title: "Push?" });
      now += 31_000;
      await inbox.reconcilePermissions();
      assert.deepEqual(needs((await inbox.store.snapshot()).entries.child), ["permission"]);
      child.pendingPermissionIds = [];
      await inbox.reconcilePermissions();
      assert.deepEqual(needs((await inbox.store.snapshot()).entries.child), []);
    } finally { await done(); }
  });
});
test("D3: initial import and offline reconciliation skip delegated finishes", async t => {
  for (const start of ["first", "offline"]) await t.test(start, async () => {
    const unread = { requiresAttention: true, attentionReason: "finished", attentionTimestamp: at(2) };
    const child = agent({ ...childEvent, parentServerId: "host-a", ...unread });
    const { inbox, done } = await service([child, { ...child, id: "error", attentionReason: "error" }, agent({ id: "alone", ...unread })],
      { directory: { serverId: async () => "host-b" }, now: () => Date.parse(at(3)) });
    try {
      if (start === "offline") await mark(inbox);
      await inbox.start();
      const { entries } = await inbox.store.snapshot();
      assert.equal(entries.child, undefined);
      assert.deepEqual(needs(entries.alone), ["finished"]);
      if (start === "first") assert.deepEqual(needs(entries.error), ["error"]);
    } finally { await done(); }
  });
});
test("D3: a slow parent lookup neither holds up the list nor hides a finish", async () => {
  const child = (id: string) => agent({ ...childEvent, id, parentAgentId: `parent-${id}`, parentServerId: "host-a" });
  const asked: string[] = [];
  const { inbox, done } = await service([child("a"), child("b"), child("c")], { directory: {
    serverId: async () => "host-b", workspaces: async () => [{ id: "workspace-b", name: "Child" }],
    agent: (id, purpose) => { if (purpose !== "parent") return Promise.resolve(null); asked.push(id); return id === "parent-a" ? new Promise(() => {}) : Promise.resolve(null); },
  } });
  try {
    inbox.parentMs = 20;
    await inbox.refreshDirectory();
    assert.deepEqual(asked.sort(), ["parent-a", "parent-b", "parent-c"]);
    for (const id of ["a", "b"]) await inbox.turnEnded(child(id), { kind: "completed" }, `turn-${id}`);
    const { entries } = await inbox.store.snapshot();
    assert.deepEqual(needs(entries.a), ["finished"], "no answer about the parent: the finish shows");
    assert.deepEqual(needs(entries.b), []);
  } finally { await done(); }
});
test("D3: a parent that isn't here is asked about once in ten minutes, a failed lookup again at once", async () => {
  let now = Date.parse(T0), lists = 0, fails = true;
  const reads: string[] = [];
  const client = {
    fetchAgents: async () => { lists++; return { entries: [{ agent: raw("child", "workspace-b", remoteLabels) }], pageInfo: { hasMore: false } }; },
    fetchWorkspaces: async () => ({ entries: [], pageInfo: { hasMore: false } }), listProjects: async () => ({ projects: [] }),
    fetchAgent: async (id: string) => { reads.push(id); if (fails) throw new Error("Unavailable"); return { agent: null }; },
  } as unknown as Daemon;
  const connect: typeof withDaemon = async work => work(client);
  const shared = new DaemonDirectory(connect, () => now);
  const directory = daemonDirectory(shared, connect, undefined, () => now);
  await directory.agents();
  await assert.rejects(directory.agent("parent", "parent"));
  fails = false;
  assert.equal(await directory.agent("parent", "parent"), null);
  assert.equal(reads.length, 2, "the failure was not kept");
  for (let i = 0; i < 3; i++) { now += 61_000; shared.markDirty(); await directory.agents(); assert.equal(await directory.agent("parent", "parent"), null); }
  assert.equal(lists, 4);
  assert.equal(reads.length, 2, "a new agent list asks nothing again");
  now += 600_000;
  await directory.agent("parent", "parent");
  assert.equal(reads.length, 3);
});
test("D3: what a delegated agent asked before a restart still shows after it", async t => {
  for (const host of ["local", "remote"]) for (const kind of ["decision", "done"] as const) await t.test(`${host} ${kind}`, async () => {
    const child = agent({ ...childEvent, parentServerId: "host-a", requiresAttention: true, attentionReason: "finished", attentionTimestamp: at(2) });
    const { inbox, done } = await service(host === "local" ? [agent({ id: "parent" }), child] : [child], {
      now: () => Date.parse(at(3)), directory: { serverId: async () => "host-b", workspaces: async () => [{ id: "workspace-b", name: "Child" }] },
      briefs: { sink: async () => {}, pr: async () => null, call: async () => ({ at: Date.parse(at(1.5)), turnId: "t", call: { kind, ask: "Pick the staging region" } }) },
    });
    try {
      await mark(inbox);
      await inbox.start();
      const { rows } = await inbox.list();
      assert.equal(childNeeds(rows), kind === "decision" ? 1 : 0);
      if (kind === "decision") assert.equal(rows.find(r => r.agentId === "child")?.brief?.ask, "Pick the staging region");
    } finally { await done(); }
  });
});
test("D3: on the first run a delegated agent's ask shows on Home, a finish without one stays quiet", async t => {
  for (const host of ["local", "remote"]) for (const kind of ["action", "decision", "done", null] as const) await t.test(`${host} ${kind ?? "nothing stated"}`, async () => {
    const child = agent({ ...childEvent, parentServerId: "host-a", requiresAttention: true, attentionReason: "finished", attentionTimestamp: at(2) });
    const { inbox, done } = await service(host === "local" ? [agent({ id: "parent" }), child] : [child], {
      now: () => Date.parse(at(3)), directory: { serverId: async () => "host-b", workspaces: async () => [{ id: "workspace-b", name: "Child" }] },
      briefs: { sink: async () => {}, pr: async () => null, call: async () => kind && { at: Date.parse(at(1.5)), turnId: "t", call: { kind, ask: "Pick the staging region" } } },
    });
    try {
      await inbox.start();
      const asks = kind === "action" || kind === "decision";
      const { rows } = await inbox.list();
      assert.equal(childNeeds(rows), asks ? 1 : 0);
      const { entries } = await inbox.store.snapshot();
      assert.deepEqual(needs(entries.child ?? newEntry("child")), asks ? ["finished"] : []);
      assert.equal(entries.child?.brief?.ask, asks ? "Pick the staging region" : undefined);
    } finally { await done(); }
  });
});
test("D3: a card made at startup is tied to its question: an answer on either side settles the other", async t => {
  const options = [{ label: "North" }, { label: "South" }];
  for (const start of ["first", "offline"]) await t.test(start, async () => {
    const child = agent({ ...childEvent, parentServerId: "host-a", requiresAttention: true, attentionReason: "finished", attentionTimestamp: at(2) });
    let settled = new Map<string, "answered" | "removed" | "closed">();
    const { inbox, done } = await service([child], {
      now: () => Date.parse(at(3)), directory: { serverId: async () => "host-b" },
      briefs: { sink: async () => {}, pr: async () => null, workspaceId: async () => "workspace-b", settledQuestions: async () => settled,
        call: async () => ({ at: Date.parse(at(1.5)), turnId: "t", questionIds: ["Q1"], call: { kind: "decision", ask: "Pick the staging region", decisions: [{ question: "Which region?", options }] } as never }) },
    });
    try {
      if (start === "offline") await mark(inbox);
      await inbox.start();
      const brief = async () => (await inbox.store.snapshot()).entries.child!.brief!;
      const card = await brief();
      assert.equal(card.state, "open");
      assert.deepEqual([card.questionIds, card.workspaceId, card.decisions.map(d => d.id)], [["Q1"], "workspace-b", ["Q1"]]);
      settled = new Map([["Q1", "answered"]]);
      await assert.rejects(inbox.briefAction("child", { briefId: card.id, decisionId: "Q1", choice: "North" }), /already answered/);
      await inbox.questionsChanged([{ id: "workspace-b", questions: [{ id: "Q1", title: "Which region?", options, answer: { choice: "North", words: null }, closed: null } as never] }]);
      assert.notEqual((await brief()).state, "open", "answered elsewhere: the card closes");
      assert.equal(childNeeds((await inbox.list()).rows), 0);
    } finally { await done(); }
  });
});
test("D3: an ask whose questions were all settled gets no card at startup, one with an open question does", async t => {
  const decisions = ["Which region?", "Which size?"].map(question => ({ question, options: [{ label: "North" }, { label: "South" }] }));
  for (const start of ["first", "offline"]) for (const closed of [["Q1", "Q2"], ["Q1"], []]) await t.test(`${start}, settled: ${closed.join(" ") || "none"}`, async () => {
    const child = agent({ ...childEvent, parentServerId: "host-a", requiresAttention: true, attentionReason: "finished", attentionTimestamp: at(2) });
    const { inbox, done } = await service([child], {
      now: () => Date.parse(at(3)), directory: { serverId: async () => "host-b", workspaces: async () => [{ id: "workspace-b", name: "Child" }] },
      briefs: { sink: async () => {}, pr: async () => null, workspaceId: async () => "workspace-b",
        settledQuestions: async (_w, ids) => new Map(ids.filter(id => closed.includes(id)).map(id => [id, "answered" as const])),
        call: async () => ({ at: Date.parse(at(1.5)), turnId: "t", questionIds: ["Q1", "Q2"], call: { kind: "decision", ask: "Pick the staging setup", decisions } } as never) },
    });
    try {
      if (start === "offline") await mark(inbox);
      await inbox.start();
      const open = closed.length < 2;
      const entry = (await inbox.store.snapshot()).entries.child;
      assert.equal(entry?.brief?.state, open ? "open" : undefined);
      assert.deepEqual(needs(entry ?? newEntry("child")), open ? ["finished"] : []);
    } finally { await done(); }
  });
});
test("D3: one agent's unreadable needs_you record doesn't stop the first run", async () => {
  const unread = { parentServerId: "host-a", requiresAttention: true, attentionReason: "finished", attentionTimestamp: at(2) };
  const { inbox, done } = await service([agent({ ...childEvent, ...unread }), agent({ ...childEvent, ...unread, id: "other" })], {
    now: () => Date.parse(at(3)), directory: { serverId: async () => "host-b" },
    briefs: { sink: async () => {}, pr: async () => null, call: async id => ({ at: Date.parse(at(1.5)), turnId: "t", call: id === "child" ? { kind: "nonsense", ask: 7 } : { kind: "action", ask: "Confirm the staging deployment" } } as never) },
  });
  try {
    await inbox.start();
    const { entries, importedAt } = await inbox.store.snapshot();
    assert.ok(importedAt);
    assert.deepEqual([needs(entries.child ?? newEntry("child")), needs(entries.other)], [[], ["finished"]]);
    assert.equal(entries.other.brief?.ask, "Confirm the staging deployment");
  } finally { await done(); }
});
test("startup writes a flag and its card together, so a stop between writes can't leave one without the other", async t => {
  const unread = { requiresAttention: true, attentionReason: "finished", attentionTimestamp: at(2) };
  for (const [name, start, row] of [
    ["first run, delegated ask", "first", agent({ ...childEvent, parentServerId: "host-a", ...unread })],
    ["restart, delegated ask", "offline", agent({ ...childEvent, parentServerId: "host-a", ...unread })],
    ["restart, the developer's own agent", "offline", agent({ id: "child", ...unread })],
  ] as const) await t.test(name, async () => {
    const { inbox, done } = await service([row], {
      now: () => Date.parse(at(3)), directory: { serverId: async () => "host-b" },
      briefs: { sink: async () => {}, pr: async () => null, call: async () => ({ at: Date.parse(at(1.5)), turnId: "t", call: { kind: "action", ask: "Confirm the staging deployment" } }) },
    });
    try {
      if (start === "offline") await mark(inbox);
      const writes: string[] = [];
      const mutate = inbox.store.mutate.bind(inbox.store);
      inbox.store.mutate = (async (fn: Parameters<typeof mutate>[0]) => {
        const result = await mutate(fn);
        const e = (await inbox.store.snapshot()).entries.child;
        writes.push(`${e?.needs ? "flag" : "no flag"}, ${e?.brief ? "card" : "no card"}`);
        return result;
      }) as typeof inbox.store.mutate;
      await inbox.start();
      assert.deepEqual(writes, ["flag, card"]);
    } finally { await done(); }
  });
});
test("D4 first run imports Paseo's unread and recent unanswered agents; older ones go to Unsorted", async () => {
  const now = Date.parse("2026-11-08T12:00:00.000Z");
  const bumped = "2026-11-08T11:59:00.000Z"; // Paseo's updatedAt after a daemon restart: not activity.
  const agents = [
    agent({ id: "unread", requiresAttention: true, attentionReason: "finished", attentionTimestamp: "2026-11-07T08:00:00.000Z", updatedAt: bumped }),
    agent({ id: "perm", requiresAttention: true, attentionReason: "permission", attentionTimestamp: "2026-11-08T11:00:00.000Z", updatedAt: bumped }),
    agent({ id: "recent", updatedAt: bumped, lastUserMessageAt: "2026-11-06T09:00:00.000Z" }),
    agent({ id: "never-asked", updatedAt: bumped, createdAt: "2026-11-06T10:00:00.000Z" }), // nothing from the developer to answer
    agent({ id: "old", updatedAt: bumped, lastUserMessageAt: "2026-10-01T10:00:00.000Z" }),
    agent({ id: "busy", status: "running" }),
    agent({ id: "child", parentAgentId: "unread" }),
  ];
  const { inbox, done } = await service(agents, { now: () => now });
  await inbox.start();
  const s = await inbox.store.snapshot();
  assert.deepEqual(Object.keys(s.entries).filter(id => stateOf(s.entries[id]) === "NEEDS").sort(), ["perm", "recent", "unread"]);
  assert.deepEqual([...(s.unsorted ?? [])].sort(), ["never-asked", "old"]);
  assert.ok(s.importedAt);
  assert.equal(s.revision, REVISION, "a fresh import needs no migration");
  // A confirmed "Sign off all" empties Unsorted; one Undo restores the whole batch.
  await inbox.act({ action: "unsorted_sign_off" });
  assert.equal((await inbox.store.snapshot()).unsorted, null);
  await inbox.act({ action: "batch_undo" });
  assert.deepEqual([...((await inbox.store.snapshot()).unsorted ?? [])].sort(), ["never-asked", "old"]);
  await inbox.start();
  assert.deepEqual([...((await inbox.store.snapshot()).unsorted ?? [])].sort(), ["never-asked", "old"], "import runs once");
  await done();
});

test("first run: closed and archived agents are not imported, and a closed agent without a flag stays hidden (§2.5)", async () => {
  const now = Date.parse("2026-11-08T12:00:00.000Z");
  const recentAt = "2026-11-08T09:00:00.000Z";
  const agents = [
    agent({ id: "closed", status: "closed", lastUserMessageAt: recentAt }),
    agent({ id: "closed-unread", status: "closed", requiresAttention: true, attentionReason: "finished", attentionTimestamp: recentAt }),
    agent({ id: "archived", archivedAt: "2026-11-07T10:00:00.000Z", lastUserMessageAt: recentAt }),
    agent({ id: "open", lastUserMessageAt: recentAt }),
  ];
  const { inbox, done } = await service(agents, { now: () => now });
  await inbox.start();
  const s = await inbox.store.snapshot();
  assert.deepEqual(Object.keys(s.entries).filter(id => stateOf(s.entries[id]) === "NEEDS"), ["open"]);
  assert.equal(s.unsorted, null, "closed agents aren't parked in Unsorted either");
  const list = await inbox.list();
  assert.deepEqual(list.rows.map(r => r.agentId), ["open"]);
  await done();
});

test("first run: the 7-day rule reads the agent's real last activity, not Paseo's updatedAt", async () => {
  const now = Date.parse("2026-11-08T12:00:00.000Z");
  const bumped = "2026-11-08T11:58:00.000Z"; // every agent's updatedAt after a daemon restart
  const agents = [
    agent({ id: "stale", updatedAt: bumped, lastUserMessageAt: "2026-09-20T10:00:00.000Z" }),
    agent({ id: "stale-created", updatedAt: bumped, createdAt: "2026-09-20T10:00:00.000Z" }),
    agent({ id: "fresh", updatedAt: bumped, lastUserMessageAt: "2026-11-05T10:00:00.000Z" }),
  ];
  const { inbox, done } = await service(agents, { now: () => now });
  await inbox.start();
  const s = await inbox.store.snapshot();
  assert.equal(stateOf(s.entries.fresh), "NEEDS");
  assert.equal(s.entries.stale?.needs ?? null, null);
  assert.equal(s.entries["stale-created"]?.needs ?? null, null);
  assert.deepEqual([...(s.unsorted ?? [])].sort(), ["stale", "stale-created"]);
  await done();
});

test("first run: imported flags date from the agent's last activity, so D9 orders oldest first", async () => {
  const now = Date.parse("2026-11-08T12:00:00.000Z");
  const agents = [agent({ id: "newer", updatedAt: "2026-11-08T11:59:00.000Z", lastUserMessageAt: "2026-11-08T08:00:00.000Z" }), agent({ id: "older", updatedAt: "2026-11-08T11:59:00.000Z", lastUserMessageAt: "2026-11-04T08:00:00.000Z" })];
  const { inbox, done } = await service(agents, { now: () => now });
  await inbox.start();
  const s = await inbox.store.snapshot();
  assert.equal(s.entries.older.needs!.since, "2026-11-04T08:00:00.000Z");
  assert.equal(s.entries.newer.needs!.since, "2026-11-08T08:00:00.000Z");
  assert.deepEqual(sectionRows((await inbox.list()).rows, "needs", now).map(r => r.agentId), ["older", "newer"]);
  await done();
});

test("migration: a store imported by 1.1.0-beta.0 is repaired once, and only entries the import wrote change", async () => {
  const now = Date.parse("2026-11-08T12:00:00.000Z");
  const importAt = "2026-11-08T10:46:52.000Z";
  const dir = fileTempDir("inbox-");
  const imported = (id: string, detail = "You haven't replied") => ({ ...newEntry(id), seq: 1, lastEventAt: importAt, needs: { since: importAt, reasons: [{ reason: "finished" as const, at: importAt, detail, dedupeKey: "finished" }] } });
  // What beta.0 left on disk: no revision field, every imported flag dated at import time.
  const beta0 = {
    version: 1, importedAt: importAt, lastSeen: importAt, primedAt: importAt, notifiedAt: importAt, signOffs: 0, unsorted: ["already-unsorted"],
    entries: {
      closed: imported("closed"), archived: imported("archived"), old: imported("old"), recent: imported("recent"), unread: imported("unread", "Unread in Paseo"),
      "signed-off": { ...imported("signed-off"), needs: null, signedOffAt: "2026-11-08T11:00:00.000Z", seq: 2 },
      snoozed: { ...imported("snoozed"), snooze: { until: "2026-11-09T09:00:00.000Z", at: "2026-11-08T11:00:00.000Z" }, seq: 2 },
      "real-finish": { ...imported("real-finish"), seq: 2, needs: { since: "2026-11-08T11:30:00.000Z", reasons: [{ reason: "finished" as const, at: "2026-11-08T11:30:00.000Z", detail: "Opened PR #815.", dedupeKey: "finished" }] } },
      "real-crash": { ...imported("real-crash", "Closed during a turn"), needs: { since: "2026-11-08T11:00:00.000Z", reasons: [{ reason: "error" as const, at: "2026-11-08T11:00:00.000Z", detail: "Closed during a turn", dedupeKey: "error" }] } },
    },
  };
  await writeFile(join(dir, "inbox.json"), JSON.stringify(beta0));
  const bumped = "2026-11-08T10:46:00.000Z";
  const agents = [
    agent({ id: "closed", status: "closed", updatedAt: bumped, lastUserMessageAt: "2026-11-08T09:00:00.000Z" }), agent({ id: "archived", archivedAt: "2026-11-07T10:00:00.000Z" }),
    agent({ id: "old", updatedAt: bumped, lastUserMessageAt: "2026-09-30T10:00:00.000Z" }), agent({ id: "recent", updatedAt: bumped, lastUserMessageAt: "2026-11-06T10:00:00.000Z" }),
    agent({ id: "unread", updatedAt: bumped, requiresAttention: true, attentionReason: "finished", attentionTimestamp: "2026-10-01T10:00:00.000Z" }),
    agent({ id: "signed-off", updatedAt: bumped, lastUserMessageAt: "2026-09-01T10:00:00.000Z" }), agent({ id: "snoozed", updatedAt: bumped, lastUserMessageAt: "2026-09-01T10:00:00.000Z" }), agent({ id: "real-finish" }),
    agent({ id: "real-crash", status: "closed" }), agent({ id: "already-unsorted", updatedAt: bumped }),
  ];
  const { inbox, done } = await service(agents, { now: () => now, dir });
  await inbox.start();
  const s = await inbox.store.snapshot();
  assert.equal(s.revision, REVISION);
  assert.equal(s.entries.closed.needs, null, "a closed agent's imported flag is dropped");
  assert.equal(s.entries.archived.needs, null, "an archived agent's imported flag is dropped");
  assert.equal(s.entries.old.needs, null, "really idle for 7+ days: moved to Unsorted");
  assert.deepEqual([...(s.unsorted ?? [])].sort(), ["already-unsorted", "old"]);
  assert.equal(s.entries.recent.needs!.since, "2026-11-06T10:00:00.000Z", "a kept flag dates from real activity");
  assert.equal(s.entries.unread.needs!.since, "2026-10-01T10:00:00.000Z", "Paseo's unread stays, re-dated");
  assert.equal(s.entries["signed-off"].needs, null); assert.equal(s.entries["signed-off"].seq, 2, "the developer's sign-off is untouched");
  assert.ok(s.entries.snoozed.snooze && s.entries.snoozed.needs?.since === importAt, "a snoozed entry is untouched");
  assert.equal(s.entries["real-finish"].needs!.reasons[0].detail, "Opened PR #815.", "a newer real event is untouched");
  assert.equal(s.entries["real-crash"].needs!.reasons[0].reason, "error", "a closed agent's real flag keeps (§2.5)");
  // Runs once: a later start with different activity changes nothing.
  const after = JSON.stringify(s.entries);
  await inbox.start();
  assert.equal(JSON.stringify((await inbox.store.snapshot()).entries), after);
  await done();
});

test("a permission answered within the grace period never flags", async () => {
  const { inbox, done } = await service([agent({ id: "a1" })]);
  await mark(inbox);
  const a = { id: "a1", workspaceId: "w1" };
  const pending = inbox.permissionRequested(a, { id: "p1", title: "Allow?" });
  await inbox.permissionResolved(a, "p1");
  await pending;
  assert.equal((await inbox.store.snapshot()).entries.a1, undefined);
  await done();
});
test("the grace period on a mock clock: answered at 2.999 s never flags, unanswered at 3 s flags, a late answer clears it", async t => {
  const dir = await tempDir(t, "inbox-");
  const f = fake([agent({ id: "a1" }), agent({ id: "a2" })]);
  // The production default grace (no graceMs); only setTimeout is mocked, so store I/O stays real.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const inbox = testStore(Inbox, dir, { enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), directory: f.directory, sources: f.none, guard: async () => null, now: () => Date.parse(at(1)) });
  await mark(inbox);
  const a1 = { id: "a1", workspaceId: "w1" }; const a2 = { id: "a2", workspaceId: "w1" };
  const answered = inbox.permissionRequested(a1, { id: "p1", title: "Allow?" });
  const unanswered = inbox.permissionRequested(a2, { id: "p2", title: "Allow?" });
  t.mock.timers.tick(2_999);
  await inbox.permissionResolved(a1, "p1");
  await answered;
  t.mock.timers.tick(1);
  await unanswered;
  const s = await inbox.store.snapshot();
  assert.equal(s.entries.a1, undefined, "answered inside the grace period: never flagged");
  assert.deepEqual(needs(s.entries.a2), ["permission"], "unanswered at the end of the grace period: flagged");
  await inbox.permissionResolved(a2, "p2");
  assert.deepEqual(needs((await inbox.store.snapshot()).entries.a2), [], "answered after flagging: cleared");
});
test("sign-off clears Paseo's unread dot too (D8), and a batch sign-off has one undo", async () => {
  const { inbox, cleared, done } = await service([agent({ id: "a1" }), agent({ id: "a2" })]);
  await mark(inbox);
  await inbox.apply([{ agentId: "a1", event: finished }, { agentId: "a2", event: finished }]);
  await inbox.act({ action: "sign_off", agentIds: ["a1", "a2"] });
  assert.deepEqual(cleared, [["a1", "a2"]]);
  await inbox.act({ action: "batch_undo" });
  const s = await inbox.store.snapshot();
  assert.equal(stateOf(s.entries.a1), "NEEDS"); assert.equal(stateOf(s.entries.a2), "NEEDS");
  await done();
});
test("the mute switch: 'Don't flag finishes' keeps permissions and errors, and 'mute this turn' absorbs one finish", () => {
  const off = run([{ type: "set_finish_flags", value: false }, finished]);
  assert.equal(stateOf(off), "QUIET");
  assert.deepEqual(needs(run([{ type: "permission", requestId: "p", detail: "q" }, { type: "turn_end", outcome: "failed", detail: "boom" }], off)), ["error", "permission"]);
  assert.equal(stateOf(run([{ type: "reconcile", detail: "offline" }], off)), "QUIET");
  const muted = run([finished, { type: "sign_off", muteTurn: true }, finished]);
  assert.equal(stateOf(muted), "QUIET");
  assert.equal(stateOf(reduce(muted, finished, at(9))), "NEEDS", "only the one turn");
});
test("the inbox switch off: nothing flags and the list is empty", async () => {
  const { inbox, done } = await service([agent({ id: "a1", status: "running" })], { enable_inbox: false });
  await mark(inbox);
  await inbox.turnEnded({ id: "a1", workspaceId: "w1" }, { kind: "completed" }, "t");
  assert.equal((await inbox.store.snapshot()).entries.a1, undefined);
  assert.deepEqual((await inbox.list()).rows, []);
  await done();
});
test("offline replay applies sign-offs whose entry didn't move and reports the ones that came back", () => {
  const a = run([finished]); const b = run([finished]);
  const moved = reduce(b, { type: "permission", requestId: "p", detail: "q" }, at(5));
  const result = replay([{ agentId: "a1", seq: a.seq, action: "sign_off" }, { agentId: "b1", seq: b.seq, action: "sign_off" }], { a1: a, b1: { ...moved, agentId: "b1" } }, at(9));
  assert.deepEqual(result.applied, ["a1"]); assert.deepEqual(result.cameBack, ["b1"]);
  assert.equal(stateOf(result.entries.a1), "QUIET"); assert.equal(stateOf(result.entries.b1), "NEEDS");
});

test("D9 ordering: urgency group first, then the longest wait", () => {
  const row = (agentId: string, reason: InboxEvent, start: number) => ({ agentId, needs: reduce(newEntry(agentId), reason, at(start)).needs });
  const rows = [row("fin-old", finished, 0), row("perm-new", { type: "permission", requestId: "p", detail: "q" }, 50), row("err", { type: "crash", detail: "x" }, 10), row("perm-old", { type: "permission", requestId: "p", detail: "q" }, 5)];
  assert.deepEqual(rows.sort(compareNeeds).map(r => r.agentId), ["perm-old", "perm-new", "err", "fin-old"]);
});
test("'Sign off & next' opens the top of Needs you, skipping the current agent", () => {
  const base = { workspaceId: "w1", workspaceTitle: "Web", multiRoot: false, status: "idle", delegatedFrom: null, resumesAt: null, lastActivityAt: null, snooze: null, signedOffAt: null, undoable: false, seq: 1, muteTurn: false, enable_finish_flags: true };
  const rows: InboxRow[] = [
    { ...base, agentId: "cur", title: "Current", needs: { reasons: [{ reason: "finished", at: at(0), detail: "", dedupeKey: "finished" }], since: at(0) } },
    { ...base, agentId: "perm", title: "Asks", needs: { reasons: [{ reason: "permission", at: at(9), detail: "", dedupeKey: "p" }], since: at(9) } },
    { ...base, agentId: "fin", title: "Other", needs: { reasons: [{ reason: "finished", at: at(1), detail: "", dedupeKey: "finished" }], since: at(1) } },
  ];
  assert.equal(nextAfter(rows, "cur", Date.parse(at(10)))?.agentId, "perm");
  assert.deepEqual(sectionRows(rows, "needs", Date.parse(at(10))).map(r => r.agentId), ["perm", "cur", "fin"]);
});
test("titles read 'Workspace › Agent' only with several root agents", () => {
  assert.deepEqual(rowTitle({ title: "Main", workspaceTitle: "TKT-1", multiRoot: false }), { primary: "TKT-1", agent: null });
  assert.deepEqual(rowTitle({ title: "Reviewer", workspaceTitle: "TKT-1", multiRoot: true }), { primary: "TKT-1", agent: "Reviewer" });
});

test("rowTitle: an agent named like its workspace adds no › name", () => {
  // 2026-12-04 phone render: a helper row read "Retry failed card payments at checkout › Retry failed card payments at checkout".
  assert.deepEqual(rowTitle({ title: "Fix the invoice export", workspaceTitle: "Fix the invoice export", multiRoot: true }), { primary: "Fix the invoice export", agent: null });
  assert.deepEqual(rowTitle({ title: " fix the Invoice export ", workspaceTitle: "Fix the invoice export", multiRoot: true }), { primary: "Fix the invoice export", agent: null });
  assert.deepEqual(rowTitle({ title: "Reviewer", workspaceTitle: "Fix the invoice export", multiRoot: true }), { primary: "Fix the invoice export", agent: "Reviewer" });
});

test("Follow-up events: red CI per head SHA, threads, conflicts and merges, suppressed while repairing", () => {
  const w = workspace({ mainAgentId: "main", prs: [
    pr({ key: "acme/app#1", number: 1, snapshot: snapshot({ head: "s1", failedChecks: ["lint"] }) }),
    pr({ key: "acme/app#2", number: 2, snapshot: snapshot({ threads: [{ id: "t2", updatedAt: T0 }, { id: "t1", updatedAt: T0 }] }) }),
    pr({ key: "acme/app#3", number: 3, snapshot: snapshot({ state: "MERGED" }) }),
  ] });
  const events = followUpEvents({ version: 1, workspaces: [w] } as never, true);
  assert.deepEqual(events.map(e => [e.event.type, "dedupeKey" in e.event ? e.event.dedupeKey : ""]), [["ci", "acme/app#1:s1:checks"], ["review", "acme/app#2:threads:t1,t2"], ["pr_closed", "acme/app#3:MERGED"]]);
  assert.equal(followUpEvents({ version: 1, workspaces: [w] } as never, false).length, 2, "D6 switch");
  const repairing = workspace({ ...w, batches: [{ id: "b", tasks: [], state: "sent", createdAt: T0, sentAt: T0, settledAt: null, messageId: "m", attempts: 1, result: "", recipientAgentId: null, contextPath: null, activityAt: null, acknowledgmentError: null, recoveryHandoffs: [] }] as never });
  assert.equal((followUpEvents({ version: 1, workspaces: [repairing] } as never, true)[0].event as { suppressed?: boolean }).suppressed, true);
});

// Sender classification (§2.4): one fixture per sender.
const NOW = Date.parse(T0);
const sources = (patch: Partial<Sources> = {}): Sources => ({ ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false, ...patch });
test("classifier: a message typed in the app is the developer's", async () => {
  assert.equal(await classify({ text: "Looks good, also handle empty filters", messageId: "u1" }, "a1", NOW, sources()), "tom");
});
test("classifier: an agent envelope is the orchestrator, not the developer", async () => {
  assert.equal(await classify({ text: '<paseo-system version="1" kind="agent-message" source-agent-id="x" message-id="m">\nDo the thing\n</paseo-system>' }, "a1", NOW, sources()), "agent");
  assert.equal(await classify({ text: '<paseo-system version="1" kind="agent-notification" message-id="m">\nChild finished\n</paseo-system>' }, "a1", NOW, sources()), "agent");
});
test("classifier: Follow-up's own delivery is automation, by message id or time", async () => {
  assert.equal(await classify({ text: "Fix CI", messageId: "batch-1" }, "a1", NOW, sources({ ledger: async () => [{ agentId: "a1", messageId: "batch-1", at: "2026-01-01T00:00:00.000Z" }] })), "follow-up");
  assert.equal(await classify({ text: "Fix CI" }, "a1", NOW, sources({ ledger: async () => [{ agentId: "a1", messageId: null, at: new Date(NOW - 3_000).toISOString() }] })), "follow-up");
  assert.equal(await classify({ text: "Fix CI" }, "a1", NOW, sources({ ledger: async () => [{ agentId: "a2", messageId: null, at: T0 }] })), "tom", "another agent's delivery doesn't count");
});
test("classifier: reads Defer, Smart Session, Session Guard and schedule files", async () => {
  const home = fileTempDir("inbox-home-");
  const write = async (path: string, value: unknown) => { await mkdir(join(home, path, ".."), { recursive: true }); await writeFile(join(home, path), JSON.stringify(value)); };
  const near = new Date(NOW - 2_000).toISOString(); const far = new Date(NOW - 600_000).toISOString();
  const s = fileSources(home, async () => []);
  const who = (id: string) => classify({ text: "continue" }, id, NOW, s);
  assert.equal(await who("defer"), "tom", "no files: fail open");
  await write("plugin-data/defer/queue.json", { version: 1, items: [{ agentId: "defer", state: "sent", settledAt: near }, { agentId: "stale", state: "sent", settledAt: far }] });
  await write("plugin-data/smart-session/compactions.json", { version: 1, items: [{ agentId: "smart", state: "sent", settledAt: far, resumedAt: near }] });
  await write("plugin-data/session-guard/state.json", { version: 1, pauses: [{ agentId: "guard", phase: "resumed", settledAt: near }] });
  await write("schedules/abc.json", { id: "abc", target: { type: "agent", agentId: "sched" }, runs: [{ startedAt: near, agentId: null }] });
  assert.equal(await who("defer"), "defer");
  assert.equal(await who("smart"), "session");
  assert.equal(await who("guard"), "session");
  assert.equal(await who("sched"), "schedule");
  assert.equal(await who("stale"), "tom", "an old Defer send isn't this message");
  await write("plugin-data/defer/queue.json", { version: 2, rows: [{ agentId: "defer", at: near }] });
  assert.equal(await who("defer"), "tom", "an unknown Defer format fails open");
  await write("plugin-data/defer/queue.json", "{not json");
  assert.equal(await who("defer"), "tom", "a corrupt file fails open");
  await rm(home, { recursive: true, force: true });
});
test("classifier: the latest prompt is read from the tail, past harness text, stopping at another sender", () => {
  assert.deepEqual(latestPrompt([{ type: "user_message", text: "old" }, { type: "assistant_message", text: "a" }, { type: "user_message", text: "new", messageId: "m2" }, { type: "user_message", text: "<system-reminder>x</system-reminder>" }, { type: "assistant_message", text: "b" }]), { message: { text: "new", messageId: "m2", clientMessageId: null }, sender: { kind: "developer", text: "new" } });
  assert.deepEqual(latestPrompt([{ type: "user_message", text: "yes" }, { type: "tool_call", name: "agent_message", agentMessage: { text: "go" } }]), { message: null, sender: "agent" });
  assert.equal(latestPrompt([{ type: "assistant_message", text: "a" }]), null);
});
test("the developer's message clears the flag end to end; automation doesn't", async () => {
  const { inbox, done } = await service([agent({ id: "a1" })], { tails: { a1: [{ type: "user_message", text: "Thanks, ship it" }] } });
  await mark(inbox);
  const a = { id: "a1", workspaceId: "w1" };
  await inbox.turnEnded(a, { kind: "completed" }, "t1");
  assert.equal(stateOf((await inbox.store.snapshot()).entries.a1), "NEEDS");
  await inbox.turnStarted(a);
  assert.equal(stateOf((await inbox.store.snapshot()).entries.a1), "QUIET");
  const auto = await service([agent({ id: "a1" })], { tails: { a1: [{ type: "user_message", text: '<paseo-system version="1" kind="agent-message" message-id="m">\nx\n</paseo-system>' }] } });
  await mark(auto.inbox);
  await auto.inbox.turnEnded(a, { kind: "completed" }, "t1");
  await auto.inbox.turnStarted(a);
  assert.equal(stateOf((await auto.inbox.store.snapshot()).entries.a1), "NEEDS");
  await done(); await auto.done();
});

// Stale run state (2026-11-10, Tom): a failed turn's Error flag outlived every later turn of an agent that kept running.
test("a newer turn from anyone supersedes the last turn's failure or pause; outside facts stay", () => {
  const failed = run([{ type: "turn_end", outcome: "failed", detail: "The turn failed: Subagent closed during a turn" }, { type: "ci", dedupeKey: "ci:1", detail: "Checks failing" }]);
  const next = reduce(failed, { type: "message", from: "automation" }, at(5));
  assert.deepEqual(next.needs?.reasons.map(r => r.reason), ["ci"], "the error is history; CI still needs you");
  const paused = run([{ type: "turn_end", outcome: "canceled", guard: "attention", detail: "Paused" }]);
  assert.equal(stateOf(reduce(paused, { type: "message", from: "automation" }, at(5))), "QUIET");
  const again = reduce(next, { type: "turn_end", outcome: "failed", detail: "Failed again" }, at(6));
  assert.equal(displayReason(again.needs)?.reason, "error", "a new failure flags again");
  const perm = run([{ type: "permission", requestId: "r1", detail: "Allow?" }]);
  assert.equal(stateOf(reduce(perm, { type: "message", from: "automation" }, at(5))), "NEEDS", "a permission is by request, not by turn");
});

test("a running agent's row never headlines a stale error; on 0.15 a stopped agent keeps it", async () => {
  const running = await service([agent({ id: "a1", status: "running" })]);
  await mark(running.inbox);
  await running.inbox.turnEnded({ id: "a1", workspaceId: "w1" }, { kind: "failed", error: { message: "Subagent closed during a turn" } }, "t1");
  // Paseo (and the directory) can still read "running" right after the failure: that turn's Error is real news.
  assert.equal(displayReason((await running.inbox.list()).rows.find(r => r.agentId === "a1")?.needs ?? null)?.reason, "error", "just failed: Error shows");
  await running.inbox.turnStarted({ id: "a1", workspaceId: "w1" }, "t2");
  assert.equal((await running.inbox.list()).rows.find(r => r.agentId === "a1")?.needs, null, "a newer turn: no Error headline");
  const stopped = await service([agent({ id: "a1", status: "idle" })]);
  await mark(stopped.inbox);
  await stopped.inbox.turnEnded({ id: "a1", workspaceId: "w1" }, { kind: "failed", error: { message: "Subagent closed during a turn" } }, "t1");
  assert.equal(displayReason((await stopped.inbox.list()).rows.find(r => r.agentId === "a1")?.needs ?? null)?.reason, "error", "stopped: the failure still needs you");
  await running.done(); await stopped.done();
});

test("load repair: an error from before a restart clears for an agent that is running now (0.16 resumes it)", async () => {
  const dir = fileTempDir("inbox-");
  const before = await service([agent({ id: "a1", status: "idle" })], { dir });
  await mark(before.inbox);
  await before.inbox.turnEnded({ id: "a1", workspaceId: "w1" }, { kind: "failed", error: { message: "Daemon restarted" } }, "t1");
  assert.equal(stateOf((await before.inbox.store.snapshot()).entries.a1), "NEEDS");
  const after = await service([agent({ id: "a1", status: "running" })], { dir });
  await after.inbox.start();
  assert.equal(stateOf((await after.inbox.store.snapshot()).entries.a1), "QUIET", "persisted, not only hidden");
  await after.done();
});

test("a-tick-copies-the-state-at-most-once: a tick that only moves lastSeen copies nothing; a due snooze still runs", async t => {
  // 2026-11-12: Inbox.tick ran a full mutate every worker tick for lastSeen alone (copy, validate, stringify the inbox).
  const dir = await tempDir(t, "follow-inbox-tick-");
  let now = Date.parse(at(1));
  const f = fake([agent({ id: "a1" })]);
  const inbox = testStore(Inbox, dir, { enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), directory: f.directory, sources: f.none, guard: async () => null, now: () => now });
  await inbox.store.mutate(s => { s.importedAt = at(1); s.entries.a1 = newEntry("a1"); });
  let copies = 0; const mutate = inbox.store.mutate.bind(inbox.store);
  inbox.store.mutate = (work => { copies++; return mutate(work); }) as typeof inbox.store.mutate;
  for (let i = 0; i < 10; i++) { now += 5_000; await inbox.tick(); }
  assert.equal(copies, 0, "ten quiet ticks copy the inbox zero times");
  assert.equal((await inbox.store.snapshot()).lastSeen, new Date(now).toISOString(), "lastSeen still moves");
  // A snooze that ends is a real change: that tick takes the full path.
  await mutate(s => { s.entries.a1 = { ...s.entries.a1!, snooze: { until: new Date(now + 1_000).toISOString(), at: new Date(now).toISOString() } }; });
  now += 2_000; await inbox.tick();
  assert.equal(copies, 1, "the due snooze runs through mutate");
});

test("a-tick-copies-the-state-at-most-once: the seen-event drop never swallows a PR's first merge; repeats copy nothing", async t => {
  // #144 added pr_merged ('Merged'); the per-tick drop of already-seen PR events must let its first sighting through.
  const dir = await tempDir(t, "follow-inbox-merged-");
  const f = fake([agent({ id: "a1" }), agent({ id: "a2" })]);
  const inbox = testStore(Inbox, dir, { enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), directory: f.directory, sources: f.none, guard: async () => null, now: () => Date.parse(at(1)) });
  await inbox.store.mutate(s => { s.importedAt = at(0); s.primedAt = at(0); s.notifiedAt = at(0); });
  const follow = { version: 1 as const, workspaces: [
    workspace({ id: "w1", mainAgentId: "a1", prs: [pr({ key: "example/app#7", number: 7, snapshot: snapshot({ state: "MERGED" }) })] }),
    workspace({ id: "w2", mainAgentId: "a2", prs: [pr({ key: "example/app#8", number: 8, agentMerges: true, snapshot: snapshot({ state: "MERGED" }) } as never)] }),
  ] };
  await inbox.observeFollowUp(follow as never);
  const first = await inbox.store.snapshot();
  assert.deepEqual(first.entries.a1?.needs?.reasons.map(r => r.reason), ["pr_merged"], "the developer's merge flags Merged on first sight");
  assert.equal(first.entries.a2?.needs ?? null, null, "a merge the agent made flags nothing (a-merge-the-agent-made-never-flags-the-developer)");
  assert.equal(first.entries.a2?.notified?.["example/app#8"]?.end, "MERGED", "but it is recorded as notified");
  let copies = 0; const mutate = inbox.store.mutate.bind(inbox.store);
  inbox.store.mutate = (work => { copies++; return mutate(work); }) as typeof inbox.store.mutate;
  await inbox.observeFollowUp(follow as never); await inbox.observeFollowUp(follow as never);
  assert.equal(copies, 0, "the same merges on later ticks copy the inbox zero times");
  assert.deepEqual((await inbox.store.snapshot()).entries.a1?.needs?.reasons.map(r => r.reason), ["pr_merged"]);
});

test("news-is-not-an-ask (281): a turn the developer started that ends in needs_you kind=done keeps a finished flag; the agent's own turn stays quiet", () => {
  const done: InboxEvent = { type: "turn_end", outcome: "completed", detail: "Shipped the sitemap", quiet: true, done: true };
  const asked = run([{ type: "message", from: "tom" }, { ...done, asked: true }]);
  assert.deepEqual(needs(asked), ["finished"], "the developer's own ask, declared done, is an update for them");
  assert.deepEqual(needs(run([{ type: "message", from: "automation" }, done])), [], "an agent's own follow-up turn stays quiet");
  assert.deepEqual(needs(run([{ ...done, asked: true, delegated: true }])), [], "a delegated agent reports through its parent");
  assert.deepEqual(needs(run([{ type: "turn_end", outcome: "failed", detail: "Boom" }])), ["error"], "a failed turn stays an error");
  const off = { ...newEntry("a1"), enable_finish_flags: false };
  assert.deepEqual(needs(run([{ ...done, asked: true }], off)), [], "Don't flag finishes covers it too");
  // An older finish that asked nothing is replaced by the new one, never doubled.
  const twice = run([finished, { type: "message", from: "tom" }, { ...done, asked: true }]);
  assert.equal(twice.needs!.reasons.filter(r => r.reason === "finished").length, 1);
});
