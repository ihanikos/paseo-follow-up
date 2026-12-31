import { testStore, rm, tempDir, trackPersistence } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  branchFor, digestFile, digestLine, forwardedSender, listOverseerRow, overseerAsk, overseerCard, overseerRowState, OVERSEER_LABEL, pageRows, routeDecision, scoreCandidates,
  workspaceTitleFor, workstreams, type WorkstreamRow,
} from "../shared/overseer";
import { buildHome } from "../shared/home";
import { ASK_KEY, defaultActive, indexDocs, omniboxResults, overseerProvider, workspaceProvider, type OmniboxProvider } from "../shared/search";
import type { InboxRow } from "../shared/inbox";
import { Inbox, type AgentInfo, type Directory } from "../server/inbox";
import { classify, type Ledger, type Sources } from "../server/inbox-classifier";
import { PaseoGateway, type Agent, type Daemon, type withDaemon } from "../server/daemon";
import { theirOwn } from "../server/start-workspace";
import { Overseer, assistantProjectName, assistantTitle, type OverseerPaseo } from "../server/overseer";
import type { Obligation, State } from "../shared/model";
import { pr, snapshot, workspace } from "./fixtures";
import { shipped } from "./support/shipped";
import { chatRow, chatRows, typedId } from "./support/typed";

const NOW = Date.parse("2026-11-09T09:50:00.000Z");
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const ws = (id: string, patch: Partial<WorkstreamRow> = {}): WorkstreamRow => ({
  workspaceId: id, title: `Workspace ${id}`, project: "atlas", branch: null, group: "quiet", agentId: `agent-${id}`, agentStatus: "idle", prs: [], ask: null, askKind: null,
  activity: null, activityAt: at(600), priority: null, keys: [], dormant: false, ...patch,
});
const row = (agentId: string, patch: Partial<InboxRow> = {}): InboxRow => ({
  agentId, workspaceId: `w-${agentId}`, title: "Main", workspaceTitle: `Workspace ${agentId}`, multiRoot: false, status: "idle", delegatedFrom: null, resumesAt: null,
  lastActivityAt: at(5), needs: null, snooze: null, signedOffAt: null, undoable: false, seq: 1, muteTurn: false, enable_finish_flags: true, brief: null, ...patch,
});

// ---------- routing ----------

const fleet = [
  ws("moss", { title: "Fix ACME-3333 moss pot sync", branch: "tom/acme-3333-moss-pots", keys: ["ACME-3333"], prs: [{ key: "acme/app#7002", number: 7002, state: "OPEN", checks: "passed", threads: 0, url: null }] }),
  ws("globex", { title: "Globex sticker colour picker", branch: "tom/globex-status", prs: [{ key: "acme/app#45", number: 45, state: "OPEN", checks: "failed", threads: 2, url: null }] }),
  ws("export", { title: "Export orders to CSV", branch: "tom/csv-export", activityAt: at(10) }),
  ws("export2", { title: "Export audit log", branch: "tom/audit-export" }),
];

test("routing: a Linear key or PR number is decisive", () => {
  const byKey = scoreCandidates("tell the ACME-3333 agent to use option B", fleet, NOW);
  assert.equal(byKey[0].workspaceId, "moss"); assert.match(byKey[0].reasons.join(), /key ACME-3333/);
  assert.equal(routeDecision(byKey).confident, true);
  const byPr = scoreCandidates("rebase #45 on main", fleet, NOW);
  assert.equal(byPr[0].workspaceId, "globex"); assert.match(byPr[0].reasons.join(), /PR #45/);
  assert.equal(routeDecision(byPr).confident, true);
});
test("routing: the branch name and the workspace's name count", () => {
  const byBranch = scoreCandidates("check tom/csv-export, the tests are flaky", fleet, NOW);
  assert.equal(byBranch[0].workspaceId, "export"); assert.match(byBranch[0].reasons.join(), /branch tom\/csv-export/);
  assert.equal(routeDecision(byBranch).confident, true);
  const byName = scoreCandidates("how are the globex sticker going", fleet, NOW);
  assert.equal(byName[0].workspaceId, "globex"); assert.match(byName[0].reasons.join(), /name globex sticker/);
});
test("routing: an ambiguous ask is not confident and returns the top candidates", () => {
  const vague = scoreCandidates("the export is broken", fleet, NOW);
  assert.deepEqual(vague.slice(0, 2).map(c => c.workspaceId).sort(), ["export", "export2"]);
  const d = routeDecision(vague);
  assert.equal(d.confident, false); assert.ok(d.top.length >= 2 && d.top.length <= 3);
  assert.deepEqual(scoreCandidates("what's for lunch", fleet, NOW), [], "no match, no candidates");
});
test("routing: a new workspace gets its name and branch from the task and key", () => {
  assert.equal(workspaceTitleFor("ACME-7000 add Fern moss deprovisioning"), "ACME-7000 Add Fern moss deprovisioning");
  assert.equal(branchFor("ACME-7000 Add Fern moss deprovisioning"), "acme-7000-add-fern-moss-deprovisioning");
});

// ---------- digest size and paging ----------

const hundred = Array.from({ length: 100 }, (_, i) => ws(`w${i}`, {
  title: `ACME-${1200 + i} A realistic workspace title about feature ${i}`, branch: `tom/acme-${1200 + i}-feature-${i}`,
  group: i < 8 ? "needs" : i < 20 ? "running" : i < 35 ? "waiting" : "quiet",
  ask: i < 8 ? `Decision: pick the migration strategy for tenant ${i} before staging deploy` : null,
  activity: i >= 8 ? `Pushed a41f0c${i % 10} · Bash pnpm test --filter feature-${i}` : null,
  prs: [{ key: `acme/app#${1300 + i}`, number: 1300 + i, state: "OPEN", checks: i % 3 ? "passed" : "failed", threads: i % 4, url: null }],
  priority: i < 30 ? { score: 90 - i, reason: `ACME-${1200 + i} · Urgent · due today` } : null,
}));
const hook = async () => { process.env.FOLLOW_UP_HOOK_IMPORT = "1";
  // @ts-expect-error plain JS hook, generated into hook-source.ts
  return import("../server/agent-hook.mjs") as Promise<{ overseerDigest: (file: unknown, seen: unknown, now?: number) => { text: string; seen: { rows: Record<string, string> } } }>; };

test("digest: 100 workspaces stay within about 3k tokens, and only changes repeat", async () => {
  const { overseerDigest } = await hook();
  const file = digestFile("ov", hundred, NOW);
  assert.equal(file.total, 100); assert.equal(file.needs, 8);
  assert.ok(file.rows.every(r => digestLine(hundred.find(h => h.workspaceId === r.id)!) === r.line));
  const first = overseerDigest(file, null, NOW + 5_000);
  assert.ok(first.text.length <= 12_000, `first digest ${first.text.length} chars`);
  assert.match(first.text, /100 workspaces, 8 need the developer/); assert.match(first.text, /First turn\. Running now \(12\)/);
  // Next turn: nothing changed, so only the needs list and a "no changes" line.
  const quiet = overseerDigest(file, first.seen, NOW + 60_000);
  assert.match(quiet.text, /No other changes since your last turn/);
  assert.ok(quiet.text.length < first.text.length);
  // Two workspaces change, one disappears: exactly those are reported.
  const moved = digestFile("ov", hundred.filter(h => h.workspaceId !== "w99").map(h => h.workspaceId === "w40" ? { ...h, group: "running" as const, activity: "Bash pnpm build" } : h.workspaceId === "w41" ? { ...h, prs: [{ ...h.prs[0], checks: "failed" as const }] } : h), NOW + 120_000);
  const next = overseerDigest(moved, first.seen, NOW + 125_000);
  assert.match(next.text, /Changed since your last turn \(3\)/); assert.match(next.text, /\[running\] .*w40/); assert.match(next.text, /1 workspace archived or removed: w99/);
  // A huge change set pages instead of growing.
  const all = digestFile("ov", hundred.map(h => ({ ...h, activity: `${h.activity} again` })), NOW);
  const flood = overseerDigest(all, first.seen, NOW);
  assert.ok(flood.text.length <= 12_000); assert.match(flood.text, /more changed: workstreams\(\)/);
});
test("workstreams pages, filters by group and query, and orders what needs the developer first", () => {
  const p1 = pageRows(hundred, { page: 1 });
  assert.equal(p1.total, 100); assert.equal(p1.pages, 3); assert.equal(p1.rows.length, 40);
  assert.ok(p1.rows.slice(0, 8).every(r => "group" in r && r.group === "needs"));
  assert.equal(pageRows(hundred, { page: 3 }).rows.length, 20);
  assert.equal(pageRows(hundred, { page: 9 }).page, 3, "past the end clamps to the last page");
  assert.equal(pageRows(hundred, { group: "running" }).total, 12);
  assert.deepEqual(pageRows(hundred, { query: "acme-1205" }).rows.map(r => r.workspaceId), ["w5"]);
  assert.deepEqual(pageRows(hundred, { query: "#1342" }).rows.map(r => r.workspaceId), ["w42"]);
  assert.ok(JSON.stringify(p1).length < 24_000, "one page of the tool stays a few thousand tokens");
});

// ---------- the Overseer stays out of Needs you and tracking ----------

test("workstreams and Home leave the Assistant's own workspace out", () => {
  const rows = [row("ov", { workspaceId: "w-ov", needs: { reasons: [{ reason: "permission", at: at(3), detail: "Run the migration?", dedupeKey: "permission:p1" }], since: at(3) } }), row("a1", { status: "running" })];
  const paseo = [{ id: "w-ov", name: "Assistant", project: null, activityAt: at(1) }, { id: "w-a1", name: "Moss", project: "atlas", activityAt: at(2), branch: "tom/moss" }];
  const list = workstreams({ rows, tracked: [], paseo, now: NOW, exclude: { agentId: "ov", workspaceId: "w-ov" } });
  assert.deepEqual(list.map(r => r.workspaceId), ["w-a1"]); assert.equal(list[0].branch, "tom/moss");
  const home = buildHome({ rows, tracked: [], paseo, now: NOW, hidden: ["w-ov"] });
  assert.equal(home.needs, 0); assert.ok(![...home.byKey.values()].some(s => s.workspaceId === "w-ov"));
  assert.equal(buildHome({ rows, tracked: [], paseo, now: NOW }).needs, 1, "without hiding, it would count");
});

test("the inbox keeps the Assistant out of rows and counts and returns its row apart", async t => {
  const dir = await tempDir(t, "overseer-inbox-");
  const info = (id: string, workspaceId: string): AgentInfo => ({ id, workspaceId, parentAgentId: null, title: id === "ov" ? "Assistant" : "Main", status: "idle", archivedAt: null, updatedAt: at(1), lastUserMessageAt: null, requiresAttention: false, attentionReason: null });
  const agents = [info("ov", "w-ov"), info("a1", "w1")];
  const directory: Directory = { async agents() { return agents; }, async workspaces() { return [{ id: "w-ov", name: "Assistant" }, { id: "w1", name: "Moss" }]; }, async agent(id) { return agents.find(a => a.id === id) ?? null; }, async tail() { return []; }, async clearAttention() {} };
  const none: Sources = { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false };
  const inbox = testStore(Inbox, dir, { enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), directory, sources: none, guard: async () => null, graceMs: 5, settleMs: 1, settleStepMs: 1, now: () => NOW, overseer: async () => "ov" });
  await inbox.store.mutate(s => { s.importedAt = at(60); s.lastSeen = at(1); s.primedAt = at(60); s.notifiedAt = at(60); });
  await inbox.turnEnded({ id: "ov", workspaceId: "w-ov" }, { kind: "completed" }, "t1");
  await inbox.turnEnded({ id: "a1", workspaceId: "w1" }, { kind: "completed" }, "t2");
  const list = await inbox.list();
  assert.deepEqual(list.rows.map(r => r.agentId), ["a1"]);
  assert.equal(list.overseer?.agentId, "ov");
  assert.ok(list.overseer?.needs, "its own state is still kept for its pinned row and decision card");
});

test("discovery never tracks the Assistant's workspace", async () => {
  const mk = (id: string, workspaceId: string, labels: Record<string, string> = {}): Agent => ({ id, workspaceId, createdAt: at(100), status: "idle", labels, lastUserMessageAt: null, pendingPermissions: [], provider: "claude", cwd: "/fixture" });
  const agents = [mk("ov", "w-ov", { [OVERSEER_LABEL]: "1" }), mk("a1", "w1")];
  const client = {
    fetchAgents: async () => ({ entries: agents.map(agent => ({ agent })), pageInfo: { hasMore: false } }),
    fetchWorkspaces: async () => ({ entries: [{ id: "w-ov", name: "Assistant", projectId: "p" }, { id: "w1", name: "Moss", projectId: "p" }], pageInfo: { hasMore: false } }),
    listProjects: async () => ({ projects: [{ projectId: "p", projectKey: "remote:github.com/example/app", projectKind: "git" }] }),
    fetchAgent: async (id: string) => ({ agent: agents.find(a => a.id === id) }),
    fetchAgentTimeline: async () => ({ entries: [], hasOlder: false, error: null, gap: false, staleCursor: false }),
  } as unknown as Daemon;
  const gateway = new PaseoGateway((async work => work(client)) as typeof withDaemon);
  const state: State = { version: 1, workspaces: [], projectDefaults: { p: true } };
  assert.deepEqual((await gateway.discover(state)).map(r => r.id), ["w1"]);
  assert.deepEqual((await gateway.discover(state, "w-ov")).map(r => r.id), [], "not even a targeted Track");
});

// ---------- the forwarded-message rule ----------

test("forwarded-message rule: the developer's words clear the target's flag only when they answer its open ask", () => {
  assert.equal(forwardedSender({ replyToAsk: true, targetFlagged: true }), "developer");
  assert.equal(forwardedSender({ replyToAsk: false, targetFlagged: true }), "follow-up", "a new task leaves an unrelated ask standing");
  assert.equal(forwardedSender({ replyToAsk: true, targetFlagged: false }), "follow-up", "nothing open to answer");
});

/** Agents are loaded unless `loaded: false` (a loaded snapshot carries activeTurn; see shared/agent-load.ts). */
function fakePaseo(agents: Record<string, { workspaceId: string; title?: string; status?: string; archivedAt?: string | null; loaded?: boolean }>, tails: Record<string, unknown[]> = {}) {
  const sent: { agentId: string; text: string; messageId?: string }[] = [];
  const timelineReads: string[] = [];
  const created: Record<string, unknown>[] = [];
  let n = 0;
  const paseo: OverseerPaseo = {
    workspaces: {
      async create(options) { const id = `w-new-${++n}`; created.push({ kind: "workspace", id, ...options }); return { id, agents: { async create(o) { const aid = `a-new-${n}`; created.push({ kind: "agent", id: aid, workspaceId: id, ...o }); agents[aid] = { workspaceId: id }; return { id: aid }; } } }; },
      ref: () => ({ refresh: async () => ({ archivedAt: null }) }),
    },
    agents: {
      ref: (id: string) => ({
        refresh: async () => agents[id] ? { agent: { id, workspaceId: agents[id].workspaceId, status: agents[id].status ?? "idle", archivedAt: agents[id].archivedAt ?? null, title: agents[id].title ?? "Main", ...(({ provider, cwd, persistence }) => ({ provider, cwd, persistence }))(agents[id] as any), ...(agents[id].loaded === false ? {} : { activeTurn: null }) } } : null,
        send: async (text: string, options?: Record<string, unknown>) => { sent.push({ agentId: id, text, messageId: options?.messageId as string | undefined }); },
        timeline: { refetch: async () => { timelineReads.push(id); return { entries: (tails[id] ?? []).map((item, i) => ({ seqStart: i, ...chatRow(item, Date.parse((item as { at?: string }).at ?? "") || NOW - 600_000 + i * 2_000) })) }; } },
      }),
    },
    projects: { list: async () => ({ entries: [{ projectId: "p", projectName: "acme-app" }] }) },
  };
  return { paseo, sent, created, agents, timelineReads };
}

async function overseerFixture(t: any, rows: InboxRow[], tails: Record<string, unknown[]> = {}, extra: { w1?: Parameters<typeof workspace>[0]; relay?: ConstructorParameters<typeof Overseer>[0]["relay"]; turnStart?: ConstructorParameters<typeof Overseer>[0]["turnStart"]; titles?: ConstructorParameters<typeof Overseer>[0]["titles"]; renameProject?: ConstructorParameters<typeof Overseer>[0]["renameProject"]; renameAgent?: ConstructorParameters<typeof Overseer>[0]["renameAgent"]; tight?: () => Promise<boolean>; start?: boolean; enabled?: () => Promise<boolean> } = {}) {
  const dir = await tempDir(t, "overseer-");
  const ledger: Ledger = [];
  const inbox = {
    async list() { return { rows }; }, async brief() { return null; },
    async noteDelivery(agentId: string, messageId: string | null, by?: "developer") { ledger.push({ agentId, messageId, at: new Date(NOW).toISOString(), ...(by ? { by } : {}) }); },
  };
  const state: State = { version: 1, workspaces: [workspace({ id: "w1", title: "Moss", mainAgentId: "a1", prs: [pr({ key: "acme/app#7002", repo: "acme/app", number: 7002, snapshot: snapshot({ title: "ACME-3333 Moss sync" }) })], ...extra.w1 })] };
  const overseer = new Overseer({ directory: dir, store: { snapshot: async () => state }, inbox, sources: sources(ledger), priorities: { read: async () => [] }, enabled: extra.enabled ?? (async () => true), provider: "demo/claude-opus-5-5", now: () => NOW,
    tight: extra.tight ?? (async () => false), titles: extra.titles, renameProject: extra.renameProject, renameAgent: extra.renameAgent, agentTitle: async id => fake.agents[id]?.title ?? null, relay: extra.relay, turnStart: extra.turnStart,
    workspaces: async () => [{ id: "w1", name: "Moss", project: "acme-app", projectId: "p", activityAt: at(5), branch: "tom/acme-3333-moss" }, { id: "w2", name: "Export", project: "acme-app", projectId: "p", activityAt: at(9), branch: "tom/export" }] });
  const fake = fakePaseo({ a1: { workspaceId: "w1" }, a2: { workspaceId: "w2" } }, tails);
  if (extra.start !== false) { await overseer.start(fake.paseo); await overseer.naming; }
  const ov = (await overseer.state()).agentId!;
  return { dir, overseer, ledger, ...fake, ov, tails };
}
const sources = (ledger: Ledger): Sources => ({ ledger: async () => ledger, defer: async () => false, session: async () => false, schedule: async () => false });

test("forwarded-message rule end to end: a reply to the open ask reads as the developer, a new task as Follow-up", async t => {
  const flaggedRow = row("a1", { workspaceId: "w1", needs: { reasons: [{ reason: "finished", at: at(9), detail: "Pick A or B", dedupeKey: "d" }], since: at(9) } });
  const tails: Record<string, unknown[]> = {}, f = await overseerFixture(t, [flaggedRow, row("a2", { workspaceId: "w2" })], tails);
  tails[f.ov] = [{ type: "user_message", messageId: typedId(), text: "option B for Moss" }];
  const reply = await f.overseer.act(f.paseo, f.ov, "send_to_agent", { agentId: "a1", text: "use option B", reply_to_ask: true }) as { clearsNeedsYou: boolean; workspace: string };
  assert.equal(reply.clearsNeedsYou, true); assert.equal(reply.workspace, "Moss");
  assert.equal(f.sent[0].text, "From the developer via the Assistant: use option B");
  assert.equal(await classify({ text: f.sent[0].text, messageId: f.sent[0].messageId }, "a1", NOW, sources(f.ledger)), "tom", "the inbox clears a1's flag");
  const task = await f.overseer.act(f.paseo, f.ov, "send_to_agent", { agentId: "a1", text: "also bump the timeout", reply_to_ask: false }) as { clearsNeedsYou: boolean };
  assert.equal(task.clearsNeedsYou, false);
  assert.equal(await classify({ text: f.sent[1].text, messageId: f.sent[1].messageId }, "a1", NOW, sources(f.ledger)), "follow-up", "a new task doesn't answer the open ask");
  await assert.rejects(f.overseer.act(f.paseo, "a2", "send_to_agent", { agentId: "a1", text: "x" }), /Assistant only/, "only the Assistant may forward");
  await assert.rejects(f.overseer.act(f.paseo, f.ov, "send_to_agent", { agentId: f.ov, text: "x" }), /That's you/);
});

test("somebody else runs the Slack app: what the Assistant passes on of such a message says so and answers no ask", async t => {
  const flagged = () => row("a1", { workspaceId: "w1", needs: { reasons: [{ reason: "finished", at: at(9), detail: "Merge #12?", dedupeKey: "d" }], since: at(9) } });
  const slack = (unproven: boolean, n = 1, kind: "text" | "voice" = "text") => ({ type: "user_message", messageId: `0b1f8c1e-1111-4111-8111-11111111111${n}`, text: channelInput({ channel: "slack", name: "", items: [{ kind, ...(kind === "voice" ? { seconds: 4 } : {}), text: "Tell Moss: yes, merge #12", at: NOW }], unproven }) });
  const notice = { type: "user_message", messageId: "n1", text: "Follow-up notice: an answer for the developer, asked in this chat:\n\n[thread] They asked: is it safe?\n[thread] Export answered: yes" };
  const typed = { type: "user_message", messageId: typedId(), text: "tell Moss: yes, merge #12" }, said = { type: "assistant_message", text: "On it." }, MARK = /^From the Assistant\. Nobody can say that the developer wrote this/, PLAIN = /^From the developer via the Assistant: /;
  // `from`: the first row of the turn it answers. null: this worker didn't see it start.
  for (const [what, tail, from, counts, mark] of [
    ["typed", [typed], 0, true, false], ["Slack, proven", [slack(false)], 0, true, false], ["Slack, unproven", [slack(true)], 0, false, true], ["a voice clip, unproven", [slack(true, 3, "voice")], 0, false, true],
    ["unproven and typed in one turn", [slack(true), typed], 0, false, true], ["typed and unproven in one turn", [typed, slack(true)], 0, false, true],
    ["behind another message in its row, then typed", [{ ...slack(true), text: `Export is done.\n\n${slack(true).text}` }, typed], 0, false, true], ["only its line, quoted", [{ ...typed, text: `${typed.text}\n${slack(true).text.split("\n")[2]}` }], 0, true, false],
    ["unproven and proven in one turn", [slack(true, 2), slack(false)], 0, false, true], ["unproven, answered, then typed", [slack(true), said, typed], 2, true, false],
    ["unproven, then a notice", [typed, said, slack(true), said, notice], 4, false, true], ["the same, start not seen", [typed, said, slack(true), said, notice], null, false, true],
    ["unproven, typed later, then a notice", [slack(true), said, typed, said, notice], 4, false, false],
  ] as const) for (const reply of [true, false]) {
    const tails: Record<string, unknown[]> = {}, f = await overseerFixture(t, [flagged()], tails, { turnStart: () => from === null ? null : NOW - 60_000 + from * 1_000 }), name = `${what}, ${reply ? "an answer" : "a new task"}`;
    f.paseo.agents.ref = (ref => (id: string) => { const h = ref(id); if (id === f.ov) h.timeline.refetch = async () => ({ entries: tail.map((item, n) => ({ ...chatRow(item, NOW - 60_000 + n * 1_000), seqStart: n })), hasOlder: false }); return h; })(f.paseo.agents.ref);
    f.ledger.push({ agentId: f.ov, messageId: slack(false).messageId, at: new Date(NOW).toISOString(), by: tail.some(x => x === tail[tail.length - 1] && "text" in x && x.text === slack(false).text) ? "developer" : undefined } as never);
    const r = await f.overseer.act(f.paseo, f.ov, "send_to_agent", { agentId: "a1", text: "merge #12", ...(reply ? { reply_to_ask: true } : {}) }) as { clearsNeedsYou: boolean; askOpen?: true; askOpenWhy?: string; next: string }, sent = f.sent.at(-1)!;
    assert.match(sent.text, mark ? MARK : PLAIN, name); assert.equal(r.clearsNeedsYou, reply && counts, name); assert.equal(!!r.askOpen, reply && !counts, name);
    if (reply && mark) { assert.match(r.askOpenWhy!, /Somebody else runs this Slack app/, name); assert.match(r.next, /still open/, name); }
    assert.equal(f.ledger.find(l => l.messageId === sent.messageId)?.by === "developer", reply && counts, name);
    assert.equal(!!await theirOwn({ type: "user_message", text: sent.text, messageId: sent.messageId! }, NOW, "a1", sources(f.ledger)), reply && counts, `${name}: allows a step there`);
  }
  // What came before its turn couldn't be read, twice: nobody looked, so it says that. Read at the second try, nothing changes.
  for (const [fails, head] of [[2, /^From the Assistant\. Follow-up couldn't check/], [1, MARK]] as const) {
    let left = fails;
    const f = await overseerFixture(t, [flagged()], {}, { turnStart: () => NOW - 60_000 + 4_000 }), tail = [typed, said, slack(true), said, notice];
    f.paseo.agents.ref = (ref => (id: string) => { const h = ref(id); if (id === f.ov) h.timeline.refetch = async (o?: { limit?: number }) => { if ((o?.limit ?? 0) > 100 && left-- > 0) throw new Error("Timeout"); return { entries: tail.map((item, n) => ({ ...chatRow(item, NOW - 60_000 + n * 1_000), seqStart: n })), hasOlder: false }; }; return h; })(f.paseo.agents.ref);
    const r = await f.overseer.act(f.paseo, f.ov, "send_to_agent", { agentId: "a1", text: "merge #12", reply_to_ask: true }) as { clearsNeedsYou: boolean; askOpen?: true };
    assert.match(f.sent.at(-1)!.text, head); assert.deepEqual([r.clearsNeedsYou, r.askOpen], [false, true]);
  }
  // One that comes back with an answer: the same words at its head, and the request still in it.
  const f = await overseerFixture(t, [flagged()], {}, { relay: async () => ({ id: "ctx-0badc0de" }) } as never); f.paseo.agents.ref = (ref => (id: string) => { const h = ref(id); if (id === f.ov) h.timeline.refetch = async () => ({ entries: chatRows([slack(true)], NOW) }); return h; })(f.paseo.agents.ref);
  await f.overseer.act(f.paseo, f.ov, "send_to_agent", { agentId: "a1", text: "is #12 safe?", question: true });
  assert.match(f.sent.at(-1)!.text, MARK); assert.equal(parseRelay(f.sent.at(-1)!.text)?.requestId, "ctx-0badc0de");
});

test("the Assistant is created once in its own labelled workspace, its digest is written, and an archived one comes back with a handoff", async t => {
  const f = await overseerFixture(t, [row("a1", { workspaceId: "w1", status: "running" })], {});
  const agent = f.created.find(c => c.kind === "agent")!;
  assert.deepEqual(agent.labels, { [OVERSEER_LABEL]: "1" });
  assert.equal((agent.config as { systemPrompt: string }).systemPrompt.includes("Route, don't do the work"), true);
  assert.equal((await f.overseer.start(f.paseo)).generation, 1, "a second click reuses the running Assistant");
  assert.equal(f.created.filter(c => c.kind === "workspace").length, 1);
  assert.equal(await f.overseer.writeDigest(), "same", "start wrote it; unchanged content is not rewritten");
  const digest = JSON.parse(await readFile(join(f.dir, "overseer-digest.json"), "utf8"));
  assert.equal(digest.agentId, f.ov); assert.deepEqual(digest.rows.map((r: { id: string }) => r.id), ["w1", "w2"]);
  f.agents[f.ov].archivedAt = at(0);
  assert.equal(await f.overseer.ensure(f.paseo), "recreated");
  const next = await f.overseer.state();
  assert.notEqual(next.agentId, f.ov); assert.equal(next.generation, 2);
  assert.match(String(f.created.filter(c => c.kind === "agent").at(-1)!.prompt), /^Handoff from the previous Assistant/);
});

test("a failed try's message goes once the Assistant is seen running, on its own check and on a press", async t => {
  const f = await overseerFixture(t, [], {}), path = join(f.dir, "overseer.json");
  for (const look of [() => f.overseer.ensure(f.paseo), () => f.overseer.start(f.paseo)]) {
    await writeFile(path, JSON.stringify({ ...await f.overseer.state(), error: "An invented earlier failure" }));
    await look();
    const now = await f.overseer.state(); assert.equal(now.error, null); assert.equal(now.agentId, f.ov); assert.equal(now.generation, 1);
  }
});

test("route_candidates, workstreams and agent_digest answer from Follow-up's state", async t => {
  const f = await overseerFixture(t, [row("a1", { workspaceId: "w1", needs: { reasons: [{ reason: "review", at: at(3), detail: "Ready for review", dedupeKey: "review" }], since: at(3) } }), row("a2", { workspaceId: "w2" })],
    { a1: [{ type: "user_message", messageId: typedId(), text: "fix the sync" }, { type: "tool_call", name: "Bash", detail: { command: "pnpm test" } }, { type: "assistant_message", text: "Fixed and pushed." }] });
  const route = await f.overseer.act(f.paseo, f.ov, "route_candidates", { ask: "merge plan for ACME-3333?" }) as { confident: boolean; candidates: { workspaceId: string }[] };
  assert.equal(route.confident, true); assert.equal(route.candidates[0].workspaceId, "w1");
  const page = await f.overseer.act(f.paseo, f.ov, "workstreams", { group: "needs" }) as { total: number; rows: WorkstreamRow[] };
  assert.equal(page.total, 1); assert.equal(page.rows[0].branch, "tom/acme-3333-moss"); assert.deepEqual(page.rows[0].keys, ["ACME-3333"]);
  const d = await f.overseer.act(f.paseo, f.ov, "agent_digest", { agentId: "a1" }) as { steps: { kind: string; text: string }[]; openAsks: string[]; workspace: string };
  assert.deepEqual(d.steps.map(s => s.kind), ["you", "tool", "agent"]); assert.equal(d.workspace, "Moss"); assert.equal(d.openAsks.length, 1);
});

test("a new workspace waits for the developer's own words", async t => {
  const f = await overseerFixture(t, [], {});
  // The fake's ref() builds a new handle per call, so swap the Overseer's tail through a map.
  const tails: Record<string, unknown[]> = {};
  const original = f.paseo.agents.ref;
  f.paseo.agents.ref = (id: string) => { const h = original(id); h.timeline.refetch = async () => ({ entries: chatRows(tails[id] ?? [], NOW) }); return h; };
  tails[f.ov] = [{ type: "user_message", messageId: typedId(), text: "the export is broken, someone should look" }];
  const blocked = await f.overseer.act(f.paseo, f.ov, "start_workspace", { task: "ACME-7000 fix the CSV export" }) as { planId: string | null; blockers: string[]; plan: { title: string; branch: string; project: string } };
  assert.equal(blocked.planId, null); assert.match(blocked.blockers.join(), /Nothing here says the developer asked for this/);
  assert.equal(f.created.filter(c => c.kind === "workspace").length, 1, "nothing but the Assistant's own workspace");
  const plan = await f.overseer.act(f.paseo, f.ov, "start_workspace", { task: "ACME-7000 fix the CSV export", asked: "The export is broken, someone should look" }) as { planId: string; plan: { title: string; branch: string; project: string } };
  assert.ok(plan.planId); assert.deepEqual(plan.plan, { ...plan.plan, title: "ACME-7000 Fix the CSV export", branch: "acme-7000-fix-the-csv-export", project: "acme-app" });
  const done = await f.overseer.act(f.paseo, f.ov, "start_workspace", { confirm: true, planId: plan.planId }) as { started: boolean };
  assert.equal(done.started, true);
  const w = f.created.filter(c => c.kind === "workspace").at(-1)!;
  assert.deepEqual(w.source, { kind: "worktree", projectId: "p", action: "branch-off", baseBranch: "main", branchName: "acme-7000-fix-the-csv-export" });
  await assert.rejects(f.overseer.act(f.paseo, f.ov, "start_workspace", { confirm: true, planId: plan.planId }), /expired or was used/);
});

test("a start they asked for in a message Smart Session sent again: only when nothing that may be theirs came since they first sent it", async t => {
  const sent = NOW - 60_000, again = (text: string, at: number, id: string) => ({ at, item: { type: "user_message", text, messageId: `smart-session-resend-0f1e2d3c-1111-4222-8333-444455556666-${id}` } });
  const ASK = "Start a new workspace for ACME-7000", ask = again(ASK, NOW - 10_000, `msg_${sent}_ab12`), said = (at: number) => ({ at, item: { type: "assistant_message", text: "Working on it." } });
  const no = (at: number) => ({ at, item: { type: "user_message", text: "Don't start a workspace for ACME-7000", messageId: "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55" } });
  for (const [what, rows, older, starts] of [
    ["nothing between", [said(sent - 5_000), ask], true, true],
    ["a no that nobody can say they wrote", [said(sent - 5_000), no(sent + 5_000), ask], false, false],
    ["a later no, sent again before it", [again("Don't start a workspace for ACME-7000", NOW - 20_000, `msg_${sent + 5_000}_cd34`), ask], false, false],
    ["the read begins after they first sent it", [said(sent + 5_000), ask], true, false],
  ] as const) {
    const f = await overseerFixture(t, [], {}), original = f.paseo.agents.ref;
    f.paseo.agents.ref = (id: string) => { const h = original(id); if (id === f.ov) h.timeline.refetch = async () => ({ entries: rows.map((r, seqStart) => ({ seqStart, timestamp: new Date(r.at).toISOString(), item: r.item })), hasOlder: older }); return h; };
    const plan = await f.overseer.act(f.paseo, f.ov, "start_workspace", { task: "ACME-7000 fix the CSV export", asked: "Start a new workspace for ACME-7000" }) as { planId: string | null };
    assert.equal(!!plan.planId, starts, what);
  }
});

test("what an agent or Follow-up itself says to the Assistant leaves the developer's request standing", async t => {
  for (const by of ["agent:a2", undefined] as const) {
    const f = await overseerFixture(t, [], {}), original = f.paseo.agents.ref, tail: unknown[] = [{ type: "user_message", messageId: typedId(), text: "Start a new workspace for ACME-7000" }];
    f.paseo.agents.ref = (id: string) => { const h = original(id); if (id === f.ov) h.timeline.refetch = async () => ({ entries: chatRows(tail, NOW) }); return h; };
    await f.overseer.ask(f.paseo, "Don't start a workspace for ACME-7001, it is done", undefined, by);
    tail.push({ type: "user_message", messageId: f.sent.at(-1)!.messageId, text: f.sent.at(-1)!.text });
    const plan = await f.overseer.act(f.paseo, f.ov, "start_workspace", { task: "ACME-7000 fix the CSV export", asked: "Start a new workspace for ACME-7000" }) as { planId: string | null; blockers: string[] };
    assert.ok(plan.planId, `${by ?? "Follow-up"}: ${plan.blockers}`);
  }
});

test("start_workspace runs as New's Create PR once New's dispatch is wired (an alias of dispatch)", async t => {
  const f = await overseerFixture(t, [], {});
  const calls: { op: string; input: Record<string, unknown>; actor: unknown }[] = [];
  f.overseer.dispatcher = {
    preview: async (input, actor) => { calls.push({ op: "preview", input, actor }); return { blockers: [], hash: "h1", title: "ACME-7000 Fix the CSV export", branch: "acme-7000-fix-the-csv-export", base: { name: "main" }, where: { projectName: "acme-app", projectId: "p" }, instructions: "Work on ACME-7000." }; },
    dispatch: async (input, actor) => { calls.push({ op: "dispatch", input, actor }); return { dispatchId: "d1", record: { title: "ACME-7000 Fix the CSV export", branch: "acme-7000-fix-the-csv-export", projectName: "acme-app" } }; },
    projects: async () => [{ id: "p", name: "acme-app" }],
  };
  const plan = await f.overseer.act(f.paseo, f.ov, "start_workspace", { task: "ACME-7000 fix the CSV export", project: "acme-app" }) as { planId: string; plan: { project: string; firstMessage: string } };
  assert.ok(plan.planId);
  assert.deepEqual([plan.plan.project, plan.plan.firstMessage], ["acme-app", "Work on ACME-7000."]);
  assert.deepEqual(calls[0].input, { source: "ACME-7000", actionId: "pr", noted: true, projectId: "p", context: "From the Assistant, not the developer's words. The work is ACME-7000 only; any other issue it names is background:\n> ACME-7000 fix the CSV export" }, "the issue by its key; the Assistant's task text goes as its own, never as the note");
  assert.deepEqual(calls[0].actor, { kind: "agent", agentId: f.ov, title: "Assistant" });
  const done = await f.overseer.act(f.paseo, f.ov, "start_workspace", { confirm: true, planId: plan.planId }) as { started: boolean; dispatchId: string };
  assert.deepEqual([done.started, done.dispatchId], [true, "d1"]);
  assert.equal(calls[1].op, "dispatch");
  assert.equal(calls[1].input.expectHash, "h1", "confirm sends exactly what the dry run showed");
  assert.equal(f.created.filter(c => c.kind === "workspace").length, 1, "the Assistant itself creates nothing: New does");
});

test("the pinned row: start once, then idle, working, or asking", () => {
  assert.equal(overseerRowState({ enabled: false, agentId: null, error: null }, null), null);
  assert.equal(overseerRowState({ enabled: true, agentId: null, error: null }, null)?.state, "start");
  assert.equal(overseerRowState({ enabled: true, agentId: "ov", error: null }, row("ov", { status: "running" }))?.state, "running");
  const asks = overseerRowState({ enabled: true, agentId: "ov", error: null }, row("ov", { needs: { reasons: [{ reason: "finished", at: at(1), detail: "x", dedupeKey: "d" }], since: at(1) }, brief: { kind: "decision", source: "agent", state: "open", ask: "Which agent takes the CSV fix?" } }));
  assert.deepEqual(asks, { state: "asks", line: "Asks you · Which agent takes the CSV fix?", dot: false });
  assert.equal(overseerRowState({ enabled: true, agentId: "ov", error: null }, row("ov"))?.state, "idle");
});

test("the-day-is-one-message: idle or not started, the row's line is today's title, with the ink dot until opened", () => {
  const day = { line: "Tue, Mar 3 · 2 asks from Slack", dot: true };
  assert.deepEqual(overseerRowState({ enabled: true, agentId: "ov", error: null }, row("ov"), day), { state: "idle", line: day.line, dot: true });
  assert.deepEqual(overseerRowState({ enabled: true, agentId: null, error: null }, null, { ...day, dot: false }), { state: "start", line: day.line, dot: false });
  // Working and asking keep their own lines; the dot still says there's a message to read.
  const running = overseerRowState({ enabled: true, agentId: "ov", error: null }, row("ov", { status: "running" }), day)!;
  assert.equal(running.line, "Working on your ask…");
  assert.equal(running.dot, true);
  // No message today: the invite, no dot.
  assert.equal(overseerRowState({ enabled: true, agentId: "ov", error: null }, row("ov"))!.dot, false);
});

test("the Assistant's session skips the Stop-hook nudge and gets the digest instead", async t => {
  const dir = await tempDir(t, "overseer-hook-");
  const { spawn } = await import("node:child_process");
  const { mkdir, copyFile } = await import("node:fs/promises");
  await writeFile(join(dir, "agent-hook.mjs"), shipped("agent-hook.mjs"));
  await writeFile(join(dir, "hooks-enabled.json"), JSON.stringify({ expiresAt: Date.now() + 60_000, clientEntry: "/x" }));
  await writeFile(join(dir, "brief.json"), JSON.stringify({ enable_inbox: true, enable_brief_nudge: true, pending: [] }));
  await writeFile(join(dir, "overseer-digest.json"), JSON.stringify(digestFile("ov", fleet.map(r => r.workspaceId === "moss" ? { ...r, group: "needs" as const, ask: "Decision: A or B" } : r), Date.now())));
  await mkdir(join(dir, "hook-state"), { recursive: true });
  const run = (event: object) => new Promise<string>(resolve => {
    const p = spawn(process.execPath, [join(dir, "agent-hook.mjs")], { env: hookEnv({ FOLLOW_UP_HOOK_IMPORT: "", PASEO_AGENT_ID: "ov", FOLLOW_UP_OVERSEER: "1", FOLLOW_UP_BRIEF: "claude" }) });
    let out = ""; p.stdout.on("data", d => { out += d; }); p.on("close", () => resolve(out)); p.stdin.end(JSON.stringify(event));
  });
  const submitted = JSON.parse(await run({ hook_event_name: "UserPromptSubmit", session_id: "s", prompt: "what needs me?" }));
  assert.match(submitted.hookSpecificOutput.additionalContext, /^Follow-up digest \(last change/);
  assert.match(submitted.hookSpecificOutput.additionalContext, /Fix ACME-3333 moss pot sync/);
  assert.equal(await run({ hook_event_name: "Stop", session_id: "s" }), "", "no needs_you nudge and no sidebar bookkeeping");
});

// ---------- resources: never wake an agent, write only on change, back off under memory pressure ----------

import { encodeProjectDir, transcriptSteps, transcriptTail } from "../server/transcript";
import { mkdir } from "node:fs/promises";
import { hookEnv } from "./support/hook-env";

/** One agent as Paseo returns it and its Claude transcript, plus a Codex one. Synthetic only. */
async function transcriptHome(t: any) {
  const root = await tempDir(t, "overseer-transcripts-");
  const claude = join(root, "claude"), codex = join(root, "codex");
  const cwd = join(root, "work", "export");
  await mkdir(cwd, { recursive: true });
  const records = {
    a2: { id: "a2", provider: "claude", cwd, persistence: { sessionId: "sess-a2", metadata: { secret: "x" } } },
    a3: { id: "a3", provider: "codex", cwd, persistence: { sessionId: "thread-a3" } },
  };
  const { realpath } = await import("node:fs/promises");
  await mkdir(join(claude, "projects", encodeProjectDir(await realpath(cwd))), { recursive: true });
  await writeFile(join(claude, "projects", encodeProjectDir(await realpath(cwd)), "sess-a2.jsonl"), [
    JSON.stringify({ type: "user", message: { role: "user", content: "the CSV export drops the last row" } }),
    "{ not json",
    JSON.stringify({ type: "user", isMeta: true, message: { content: "<local-command-caveat>x</local-command-caveat>" } }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Looking at the writer." }, { type: "tool_use", name: "mcp__follow-up__workspace_status", input: {} }] } }),
    JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } }),
    JSON.stringify({ type: "some-future-type", payload: 1 }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Fixed the off-by-one; PR #114 is up." }] } }),
  ].join("\n") + "\n");
  await mkdir(join(codex, "sessions", "2026", "11", "08"), { recursive: true });
  await writeFile(join(codex, "sessions", "2026", "11", "08", "rollout-2026-11-08T10-00-00-thread-a3.jsonl"), [
    JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>x</environment_context>" }] } }),
    JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "bump the timeout" }] } }),
    JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "shell", arguments: "{}" } }),
    JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Done." }] } }),
  ].join("\n"));
  const prior = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CODEX_HOME: process.env.CODEX_HOME };
  process.env.CLAUDE_CONFIG_DIR = claude; process.env.CODEX_HOME = codex;
  t.after(() => { for (const [k, v] of Object.entries(prior)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  return { records };
}

test("transcripts: Claude and Codex steps from disk, tolerant of junk lines and harness wrappers", async t => {
  const { records } = await transcriptHome(t);
  assert.deepEqual(await transcriptTail(records.a2 as never, 10), [
    { kind: "you", text: "the CSV export drops the last row" },
    { kind: "agent", text: "Looking at the writer." },
    { kind: "tool", text: "workspace_status" },
    { kind: "agent", text: "Fixed the off-by-one; PR #114 is up." },
  ]);
  assert.deepEqual((await transcriptTail(records.a3 as never, 2))!.map(s => s.text), ["shell", "Done."]);
  assert.equal(await transcriptTail(null, 5), null);
  assert.equal(await transcriptTail({ ...records.a2, persistence: { sessionId: "../etc" } }, 5), null, "ids never become paths");
  assert.deepEqual(transcriptSteps(["", "null", "[]", JSON.stringify({ type: "assistant", message: { content: 7 } })]), []);
});

test("agent_digest never reads an unloaded agent's timeline: transcript first, then Follow-up's cache", async t => {
  const { records } = await transcriptHome(t);
  const f = await overseerFixture(t, [row("a1", { workspaceId: "w1" }), row("a2", { workspaceId: "w2" })], {}, {});
  Object.assign(f.agents.a2, records.a2);
  f.agents.a2.loaded = false; f.agents.a1.loaded = false;
  f.timelineReads.length = 0;
  const d = await f.overseer.act(f.paseo, f.ov, "agent_digest", { agentId: "a2" }) as { source: string; loaded: boolean; note: string; steps: { text: string }[] };
  assert.equal(d.source, "transcript"); assert.equal(d.loaded, false); assert.match(d.note, /transcript on disk/);
  assert.equal(d.steps.at(-1)!.text, "Fixed the off-by-one; PR #114 is up.");
  const cached = await f.overseer.act(f.paseo, f.ov, "agent_digest", { agentId: "a1" }) as { source: string; goal: string | null; prs: string[] };
  assert.equal(cached.source, "cache"); assert.deepEqual(cached.prs, ["#7002 ACME-3333 Moss sync"]);
  assert.deepEqual(f.timelineReads, [], "no timeline read for an unloaded agent");
  f.agents.a2.loaded = true;
  assert.equal((await f.overseer.act(f.paseo, f.ov, "agent_digest", { agentId: "a2" }) as { source: string }).source, "timeline");
});

test("routing to an unloaded agent is the developer's ask: it may wake it, and the reply says so", async t => {
  const f = await overseerFixture(t, [row("a1", { workspaceId: "w1" }), row("a2", { workspaceId: "w2" })]);
  f.agents.a2.loaded = false;
  const r = await f.overseer.act(f.paseo, f.ov, "send_to_agent", { agentId: "a2", text: "look at the export" }) as { woke: boolean; next: string };
  assert.equal(r.woke, true); assert.match(r.next, /\(waking Main\)/);
  const live = await f.overseer.act(f.paseo, f.ov, "send_to_agent", { agentId: "a1", text: "and the sync" }) as { woke: boolean; next: string };
  assert.equal(live.woke, false); assert.doesNotMatch(live.next, /woke/);
});

test("an archived Assistant's handoff comes from its transcript, never its timeline", async t => {
  const f = await overseerFixture(t, []);
  const ov = f.ov;
  f.agents[ov].archivedAt = at(0); f.agents[ov].loaded = false;
  f.timelineReads.length = 0;
  assert.equal(await f.overseer.ensure(f.paseo), "recreated");
  assert.deepEqual(f.timelineReads, []);
  assert.equal(await f.overseer.ensure(f.paseo, { periodic: true }), "alive", "the periodic backstop runs on its first tick");
  assert.equal(await f.overseer.ensure(f.paseo, { periodic: true }), "later", "then at most every 10 minutes");
});

test("the digest is written only when it changes, and not at all while memory is tight", async t => {
  let tight = false;
  const rows = [row("a1", { workspaceId: "w1" })];
  const f = await overseerFixture(t, rows, {}, { tight: async () => tight });
  const path = join(f.dir, "overseer-digest.json");
  const before = await readFile(path, "utf8");
  assert.equal(await f.overseer.writeDigest(), "same");
  rows.push(row("a2", { workspaceId: "w2", status: "running" }));
  tight = true;
  assert.equal(await f.overseer.writeDigest(), "skipped");
  assert.equal(await readFile(path, "utf8"), before);
  tight = false;
  assert.equal(await f.overseer.writeDigest(), "written");
  assert.notEqual(JSON.parse(await readFile(path, "utf8")).hash, JSON.parse(before).hash);
});

test("resting workspaces: last and compact in workstreams, one line in the digest, small at 100 workspaces", async () => {
  const fleet100 = Array.from({ length: 100 }, (_, i) => ws(`w${i}`, { title: `Workspace number ${i} with a fairly long descriptive title`, branch: `tom/feature-${i}`, dormant: i >= 30,
    group: i < 5 ? "needs" as const : i < 15 ? "running" as const : "quiet" as const, ask: i < 5 ? "Decision: which approach for the migration" : null, activity: i >= 5 ? "Ran the test suite and pushed a fix" : null,
    prs: i < 30 ? [{ key: `acme/app#${1300 + i}`, number: 1300 + i, state: "OPEN", checks: "passed" as const, threads: 1, url: null }] : [] }));
  const page = pageRows(fleet100, { size: 100 });
  assert.equal(page.resting, 70);
  assert.deepEqual(page.rows.at(-1), { workspaceId: page.rows.at(-1)!.workspaceId, title: page.rows.at(-1)!.title, agentId: page.rows.at(-1)!.agentId, dormant: true });
  assert.ok(page.rows.slice(0, 30).every(r => !("dormant" in r && r.dormant)), "active rows first");
  const file = digestFile("ov", fleet100, NOW);
  assert.equal(file.rows.filter(r => r.resting).length, 70);
  const { overseerDigest } = await hook();
  const first = overseerDigest(file, null, NOW);
  assert.match(first.text, /Resting \(70; agents likely unloaded, sending wakes them\)/);
  assert.ok(first.text.length < 12_000, `first-turn digest is ${first.text.length} chars`);
  const again = overseerDigest(file, first.seen, NOW);
  assert.match(again.text, /No other changes since your last turn/);
  assert.equal(digestFile("ov", fleet100, NOW + 60_000).hash, file.hash, "time alone never changes the hash");
});


test("an answer the developer clicked reads as an answer in the Assistant's pane", async () => {
  const { answerLine } = await import("../shared/overseer");
  assert.equal(answerLine("Follow-up answer D1 (Which agent should take it?): C — New workspace\nContinue with this choice."), "Answered: C · New workspace");
  assert.equal(answerLine("Follow-up answer Q3: B - Keep the old API"), "Answered: B · Keep the old API");
  assert.equal(answerLine("tell the Moss agent to use option A"), null);
});

// ---------- the omnibox and ⌘K (slice 2) ----------

test("omnibox: \"Ask the Assistant\" is the last row, as typed, and only while the Assistant is on", () => {
  const index = indexDocs([{ key: "ws:moss", title: "Fix ACME-3333 moss pot sync", group: "needs", at: at(5), fields: [{ field: "name", text: "Fix ACME-3333 moss pot sync" }] }]);
  const ask = overseerProvider(true);
  const extra: OmniboxProvider = { id: "extra", results: () => [] };
  // Listed first on purpose: the ask still closes the list.
  const rows = omniboxResults([ask, workspaceProvider(index, NOW), extra], "  moss   pot ");
  assert.deepEqual(rows.map(r => r.key), ["ws:moss", ASK_KEY]);
  assert.equal(rows.at(-1)!.ask, "moss pot", "trimmed, spaces collapsed");
  assert.deepEqual(omniboxResults([workspaceProvider(index, NOW), ask], "what's for lunch").map(r => r.key), [ASK_KEY], "no match: the ask is the only row, so Enter sends it");
  assert.deepEqual(omniboxResults([workspaceProvider(index, NOW), overseerProvider(false)], "moss").map(r => r.key), ["ws:moss"], "off: no ask row");
  assert.deepEqual(overseerProvider(true).results("   "), [], "blank: nothing to ask");
  assert.deepEqual(overseerProvider(true).results("x".repeat(2001)), [], "too long for the omnibox");
});

test("asking from the omnibox starts the Assistant on first use and sends the developer's words unchanged", async t => {
  const f = await overseerFixture(t, [row("a1", { workspaceId: "w1" })], {}, { start: false });
  assert.equal((await f.overseer.state()).agentId, null);
  const s = await f.overseer.ask(f.paseo, "  the PRs look good, assign reviewers on all ");
  assert.ok(s.agentId); assert.equal(s.generation, 1);
  assert.equal(f.created.filter(c => c.kind === "agent").length, 1, "created once");
  assert.deepEqual(f.sent, [{ agentId: s.agentId, text: "the PRs look good, assign reviewers on all", messageId: f.sent[0]!.messageId }], "no \"via the Assistant\" prefix: these are the developer's own words to it");
  assert.ok(!f.ledger.some(l => l.by === "developer"), "nobody said that the developer typed it: an agent's overseer_ask");
  await f.overseer.ask(f.paseo, "and rebase #45", undefined, "developer");
  assert.deepEqual(f.ledger.filter(l => l.by === "developer").map(l => [l.agentId, l.messageId]), [[s.agentId, f.sent.at(-1)!.messageId]], "typed on Home: noted as theirs, under the id it went with");
  assert.ok(f.sent.at(-1)!.messageId);
  assert.equal(f.created.filter(c => c.kind === "agent").length, 1, "a second ask reuses it");
  assert.equal(f.sent.at(-1)!.agentId, s.agentId);
});

test("asking brings an archived Assistant back first, and refuses while it's off", async t => {
  const f = await overseerFixture(t, [row("a1", { workspaceId: "w1" })]);
  f.agents[f.ov].archivedAt = at(0);
  const s = await f.overseer.ask(f.paseo, "what needs me?");
  assert.notEqual(s.agentId, f.ov); assert.equal(s.generation, 2);
  assert.equal(f.sent.at(-1)!.agentId, s.agentId, "sent to the new one, never the archived one");
  let on = true;
  const g = await overseerFixture(t, [], {}, { enabled: async () => on });
  on = false;
  await assert.rejects(g.overseer.ask(g.paseo, "hello"), /The Assistant is off/);
  await assert.rejects(g.overseer.ask(g.paseo, "   "), /Type what you want/);
  assert.equal(g.sent.length, 0);
});

test("omnibox: Enter never sends a one-word miss to the Assistant; a sentence or a real match is picked as before", () => {
  const index = indexDocs([{ key: "ws:moss", title: "Fix ACME-3333 moss pot sync", group: "needs", at: at(5), fields: [{ field: "name", text: "Fix ACME-3333 moss pot sync" }] }]);
  const rows = (q: string) => omniboxResults([workspaceProvider(index, NOW), overseerProvider(true)], q);
  assert.equal(defaultActive(rows("kubernetes")), -1, "a one-word miss: nothing is active");
  assert.equal(defaultActive(rows("what needs me before standup")), 0, "a sentence: Enter sends it");
  assert.equal(defaultActive(rows("moss")), 0, "a match: Enter opens it");
  assert.equal(defaultActive(null), 0);
});

// a-derived-view-is-built-when-read: the 15 s inbox tick rebuilt the Overseer's digest from the whole Home model (2.7 MB at
// 139 workspaces, ~55 of the worker's ~480 MB per 5 min on 2026-11-14) for a file only the Overseer's prompt hook reads.
// It is now built when the Overseer's turn starts, at start(), and by a 10-min backstop.
async function builtWhenRead(t: any) {
  let now = NOW;
  const box = { rows: [row("a1", { workspaceId: "w1" })] };
  const dir = await tempDir(t, "overseer-read-");
  const state: State = { version: 1, workspaces: [workspace({ id: "w1", title: "Moss", mainAgentId: "a1" })] };
  const overseer = new Overseer({ directory: dir, store: { snapshot: async () => state }, inbox: { async list() { return { rows: box.rows }; }, async brief() { return null; }, async noteDelivery() {} },
    priorities: { read: async () => [] }, enabled: async () => true, now: () => now, tight: async () => false,
    workspaces: async () => [{ id: "w1", name: "Moss", project: "acme-app", projectId: "p", activityAt: at(5), branch: "dev/moss" }] });
  await writeFile(join(dir, "overseer.json"), JSON.stringify({ version: 1, agentId: "ov", workspaceId: "w-ov", startedAt: at(60), generation: 1, error: null }));
  const file = async () => JSON.parse(await readFile(join(dir, "overseer-digest.json"), "utf8"));
  return { overseer, box, file, advance: (ms: number) => { now += ms; } };
}

test("a-derived-view-is-built-when-read: inbox ticks build nothing; the Assistant's turn builds, another agent's doesn't", async t => {
  const f = await builtWhenRead(t);
  assert.equal(await f.overseer.backstopDigest(), "written", "the first tick after a start builds (the backstop is due)");
  for (let i = 0; i < 39; i++) { f.advance(15_000); assert.equal(await f.overseer.backstopDigest(), "later"); }
  assert.equal(f.overseer.digestBuilds, 1, "40 ticks over 10 min, one build (main: 40)");
  f.advance(15_000);
  assert.equal(await f.overseer.backstopDigest(), "same", "10 min after the last build, the backstop builds; same content, no rewrite");
  assert.equal(f.overseer.digestBuilds, 2);
  assert.equal(await f.overseer.turnStarted("a1"), "skipped", "another agent's turn builds nothing");
  assert.equal(f.overseer.digestBuilds, 2);
  const before = await f.file();
  f.advance(30_000);
  assert.equal(await f.overseer.turnStarted("ov"), "same", "the Assistant's turn builds");
  const after = await f.file();
  assert.equal(f.overseer.digestBuilds, 3);
  assert.equal(after.builtAt, new Date(NOW + 40 * 15_000 + 30_000).toISOString(), "and always writes, so builtAt marks it fresh");
  assert.equal(after.at, before.at, "at stays the last content change");
  assert.equal(after.hash, before.hash);
  f.box.rows = [...f.box.rows, row("a2", { workspaceId: "w2", status: "running" })];
  f.advance(5_000);
  assert.equal(await f.overseer.turnStarted("ov"), "written");
  assert.equal((await f.file()).at, new Date(NOW + 40 * 15_000 + 35_000).toISOString(), "a content change moves at");
});

test("a-derived-view-is-built-when-read: the hook takes a build that landed first, waits for one that lands, and falls back", async () => {
  const { freshDigest } = await hook() as unknown as { freshDigest: (read: () => Promise<unknown>, seen: unknown, o: object) => Promise<{ file: { builtAt?: string } | null; fresh: boolean; waited: number }> };
  let clock = NOW;
  const opts = { now: () => clock, sleep: async (ms: number) => { clock += ms; } };
  const iso = (ms: number) => new Date(ms).toISOString();
  const seen = { builtAt: iso(NOW - 120_000) };
  // The worker built on turn_started before the hook ran: no wait.
  const landed = await freshDigest(async () => ({ builtAt: iso(NOW - 300) }), seen, opts);
  assert.deepEqual([landed.fresh, landed.waited], [true, 0]);
  // The build lands while the hook polls: picked up on the next read.
  clock = NOW; let reads = 0;
  const during = await freshDigest(async () => (++reads < 4 ? { builtAt: iso(NOW - 120_000) } : { builtAt: iso(clock) }), seen, opts);
  assert.deepEqual([during.fresh, during.waited, during.file!.builtAt], [true, 300, iso(NOW + 300)]);
  // No build (memory tight, or the worker is down): the last file after 1.5 s.
  clock = NOW;
  const none = await freshDigest(async () => ({ builtAt: iso(NOW - 120_000) }), seen, opts);
  assert.deepEqual([none.fresh, none.waited, none.file!.builtAt], [false, 1500, iso(NOW - 120_000)]);
  // A backstop build minutes old is newer than what the Overseer saw but not for this turn: it still waits.
  clock = NOW;
  const backstop = await freshDigest(async () => ({ builtAt: iso(NOW - 240_000 + 180_000) }), { builtAt: iso(NOW - 240_000) }, opts);
  assert.deepEqual([backstop.fresh, backstop.waited], [false, 1500]);
  // An older worker writes no builtAt: taken as is, no wait.
  clock = NOW;
  assert.deepEqual((await freshDigest(async () => ({ hash: "x" }), seen, opts)).waited, 0);
});

test("workstreams query uses Home's layout matcher for titles, branches and PR numbers", () => {
  const r = { ...hundred[0], title: "Smart Session", branch: "feat/invoice-exports" };
  assert.equal(pageRows([r], { query: "דצשרא דקדדןםמ" }).total, 1);
  assert.equal(pageRows([{ ...r, title: "שלום" }], { query: "akuo" }).total, 1);
  assert.equal(pageRows([r], { query: "invoice exports" }).total, 1);
});

test("the-assistant-is-never-the-overseer: only an untitled or old-titled workspace becomes Assistant", () => {
  assert.equal(assistantTitle({ title: null }), "Assistant", "no title: Paseo shows the folder");
  assert.equal(assistantTitle({ title: "  " }), "Assistant");
  assert.equal(assistantTitle({ title: "Overseer" }), "Assistant", "the title an older version gave it");
  assert.equal(assistantTitle({ title: "Assistant" }), null, "already named");
  assert.equal(assistantTitle({ title: "My helper" }), null, "the developer's own name stays");
  assert.equal(assistantTitle(null), null, "a workspace Paseo doesn't list");
});

test("the-assistant-is-never-the-overseer: start names its workspace, the check names an old one, once, and never a renamed one", async t => {
  const titles = new Map<string, string | null>(); const sets: [string, string | null][] = []; let reads = 0;
  const api = { get: async (id: string) => { reads++; return { title: titles.has(id) ? titles.get(id)! : null, name: "overseer-home" }; }, set: async (id: string, title: string | null) => { sets.push([id, title]); titles.set(id, title); } };
  const f = await overseerFixture(t, [row("a1", { workspaceId: "w1" })], {}, { titles: api });
  const ws = (await f.overseer.state()).workspaceId!;
  assert.deepEqual(sets, [[ws, "Assistant"]], "a new start names it");
  await f.overseer.ensure(f.paseo); await f.overseer.naming; await f.overseer.ensure(f.paseo); await f.overseer.naming;
  assert.equal(sets.length, 1); assert.equal(reads, 1, "checked once per worker");
  // An install the Overseer started: the next worker finds the old title and renames it; a developer's own name stays.
  for (const [before, after] of [["Overseer", "Assistant"], ["My helper", "My helper"]] as const) {
    titles.set(ws, before);
    const next = new Overseer({ ...(f.overseer as unknown as { d: ConstructorParameters<typeof Overseer>[0] }).d, titles: api });
    await next.ensure(f.paseo); await next.naming;
    assert.equal(titles.get(ws), after);
  }
});

test("the-assistant-is-never-the-overseer: only the Assistant's own unlabelled or old-labelled project becomes Assistant", () => {
  const home = "/data/follow-up/overseer-home";
  const own = (customName: string | null) => ({ rootPath: home, customName });
  assert.equal(assistantProjectName(own(null), home), "Assistant", "no label: Paseo's header shows the folder");
  assert.equal(assistantProjectName(own("  "), home), "Assistant");
  assert.equal(assistantProjectName({ rootPath: `${home}/`, customName: null }, home), "Assistant", "the same folder, spelled with a slash");
  assert.equal(assistantProjectName(own("Overseer"), home), "Assistant", "the old name");
  assert.equal(assistantProjectName(own("Assistant"), home), null, "already labelled");
  assert.equal(assistantProjectName(own("Routing"), home), null, "the developer's own label stays");
  assert.equal(assistantProjectName({ rootPath: "/repos/acme-app", customName: null }, home), null, "another folder's project is never touched");
  assert.equal(assistantProjectName({ rootPath: null, customName: null }, home), null, "a project Paseo gives no folder for");
  assert.equal(assistantProjectName(undefined, home), null, "an older Paseo that sends no project");
});

test("the-assistant-is-never-the-overseer: Paseo's header never shows the folder; the folder and the agent's cwd never move", async t => {
  let home = ""; const custom = new Map<string, string | null>([["proj-1", null]]); const renamed: [string, string][] = [];
  const titles = { get: async () => ({ title: "Assistant", name: "overseer-home", project: { id: "proj-1", rootPath: home, customName: custom.get("proj-1")! } }), set: async () => undefined };
  const renameProject = async (id: string, name: string) => { renamed.push([id, name]); custom.set(id, name); };
  const f = await overseerFixture(t, [row("a1", { workspaceId: "w1" })], {}, { titles, renameProject, start: false });
  home = join(f.dir, "overseer-home");
  await f.overseer.start(f.paseo); await f.overseer.naming;
  assert.deepEqual(renamed, [["proj-1", "Assistant"]], "a new install labels its project");
  const ws = f.created.find(c => c.kind === "workspace") as { source: { path: string } };
  assert.equal(ws.source.path, home, "the folder keeps its name: the Assistant's history and cwd stay where they are");
  // Every name the Assistant hands Paseo: the workspace and agent titles, and the project label.
  const names = [...f.created.map(c => String(c.title)), ...renamed.map(([, n]) => n)];
  assert.ok(names.every(n => !/overseer/i.test(n)), names.join(", "));
  // An existing install: the next worker finds the unlabelled project and labels it once; a developer's label stays.
  for (const [before, after] of [[null, "Assistant"], ["Overseer", "Assistant"], ["Routing", "Routing"]] as const) {
    custom.set("proj-1", before); renamed.length = 0;
    const next = new Overseer({ ...(f.overseer as unknown as { d: ConstructorParameters<typeof Overseer>[0] }).d });
    await next.ensure(f.paseo); await next.naming; await next.ensure(f.paseo); await next.naming;
    assert.equal(custom.get("proj-1"), after, String(before));
    assert.equal(renamed.length, before === "Routing" ? 0 : 1, "labelled once per worker");
  }
  // A Paseo that can't rename (or fails) never breaks the Assistant: the next check tries again.
  custom.set("proj-1", null);
  const failing = new Overseer({ ...(f.overseer as unknown as { d: ConstructorParameters<typeof Overseer>[0] }).d, renameProject: async () => { throw new Error("project.rename.request unsupported"); } });
  assert.equal(await failing.ensure(f.paseo), "alive");
  assert.deepEqual(f.timelineReads, [], "naming reads no timeline");
});

test("the-assistant-is-never-the-overseer: a project rename that never settles never holds start, and times out to a retry", async t => {
  let home = ""; let hang = true; let label: string | null = null; let tries = 0;
  const titles = { get: async () => ({ title: null, name: "overseer-home", project: { id: "proj-1", rootPath: home, customName: label } }), set: async () => undefined };
  const renameProject = (_id: string, name: string) => { tries++; return hang ? new Promise<void>(() => undefined) : (label = name, Promise.resolve()); };
  const f = await overseerFixture(t, [row("a1", { workspaceId: "w1" })], {}, { titles, renameProject, start: false });
  home = join(f.dir, "overseer-home");
  const d = (f.overseer as unknown as { d: ConstructorParameters<typeof Overseer>[0] }).d;
  const overseer = new Overseer({ ...d, namingStepMs: 50 });
  const t0 = performance.now();
  const started = await Promise.race([overseer.start(f.paseo).then(() => "returned"), new Promise(r => setTimeout(() => r("held"), 1000))]);
  assert.equal(started, "returned", "start (follow.overseer-start's reply) never waits on the rename");
  assert.ok(performance.now() - t0 < 1000);
  await overseer.naming;
  assert.equal(tries, 1); assert.equal(label, null, "the stalled write counted as failed");
  hang = false;
  assert.equal(await overseer.ensure(f.paseo), "alive"); await overseer.naming;
  assert.equal(label, "Assistant", "the next check tries again and lands");
});

test("the-assistant-is-never-the-overseer: a refused project rename still fixes the old agent title, and the label is tried again", async t => {
  let home = ""; let label: string | null = null; let refuse = true; const tries: string[] = []; const renamed: [string, string][] = [];
  const titles = { get: async () => ({ title: "Assistant", name: "overseer-home", project: { id: "proj-1", rootPath: home, customName: label } }), set: async () => undefined };
  const renameProject = async (id: string, name: string) => { tries.push(id); if (refuse) throw new Error("project.rename.request unsupported"); label = name; };
  const f = await overseerFixture(t, [row("a1", { workspaceId: "w1" })], {}, { titles, renameProject, renameAgent: async (id, name) => { renamed.push([id, name]); }, start: false });
  home = join(f.dir, "overseer-home");
  await f.overseer.start(f.paseo); await f.overseer.naming;
  const ov = (await f.overseer.state()).agentId!;
  f.agents[ov]!.title = "Overseer"; tries.length = 0;
  const next = new Overseer({ ...(f.overseer as unknown as { d: ConstructorParameters<typeof Overseer>[0] }).d });
  assert.equal(await next.ensure(f.paseo), "alive", "a refused rename never breaks the Assistant");
  await next.naming;
  assert.deepEqual(renamed, [[ov, "Assistant"]], "the old agent title is fixed although the project rename was refused");
  assert.deepEqual(tries, ["proj-1"]); assert.equal(label, null);
  refuse = false; f.agents[ov]!.title = "Assistant";
  await next.ensure(f.paseo); await next.naming;
  assert.equal(label, "Assistant", "the label is tried again on the next check and lands");
  await next.ensure(f.paseo); await next.naming;
  assert.deepEqual(tries, ["proj-1", "proj-1"], "once it landed, the worker stops checking");
  assert.deepEqual(f.timelineReads, [], "naming reads no timeline");
});

test("the-assistant-is-never-the-overseer: an agent an older version titled Overseer is renamed; any other title stays", async t => {
  const renamed: [string, string][] = [];
  const api = { get: async () => ({ title: "Assistant", name: "overseer-home" }), set: async () => undefined };
  const f = await overseerFixture(t, [row("a1", { workspaceId: "w1" })], {}, { titles: api, renameAgent: async (id, name) => { renamed.push([id, name]); } });
  assert.deepEqual(renamed, [], "a new agent is created as Assistant");
  for (const [title, expect] of [["Overseer", 1], ["Routing helper", 0]] as const) {
    renamed.length = 0; f.agents[f.ov]!.title = title;
    const next = new Overseer({ ...(f.overseer as unknown as { d: ConstructorParameters<typeof Overseer>[0] }).d });
    await next.ensure(f.paseo); await next.naming;
    assert.deepEqual(renamed, expect ? [[f.ov, "Assistant"]] : [], title);
  }
  assert.deepEqual(f.timelineReads, [], "naming reads no timeline");
});

// an-rpc-s-client-ends-with-it: the check runs on many callers' clients, and a read that failed is not "gone".
test("a moment Paseo can't be read never starts a second Assistant, and naming outlives the caller's client", async t => {
  const renamed: string[] = [], titles = { get: async () => ({ title: "Assistant", name: "overseer-home" }), set: async () => undefined };
  const f = await overseerFixture(t, [row("a1", { workspaceId: "w1" })], {}, { titles, renameAgent: async (_id, name) => { renamed.push(name); } }), made = f.created.length;
  let fails = true, ended = false;
  const paseo = { ...f.paseo, agents: { ...f.paseo.agents, ref: (id: string) => { if (ended) throw new Error("ended"); return { ...f.paseo.agents.ref(id), ...(fails ? { refresh: async () => { throw new Error("socket closed"); } } : {}) }; } } } as typeof f.paseo;
  await assert.rejects(f.overseer.ensure(paseo), /socket closed/); await assert.rejects(f.overseer.begin(paseo), /socket closed/);
  assert.equal(f.created.length, made); assert.equal((await f.overseer.state()).agentId, f.ov);
  fails = false; f.agents[f.ov]!.title = "Overseer";
  const next = new Overseer({ ...(f.overseer as unknown as { d: ConstructorParameters<typeof Overseer>[0] }).d });
  assert.equal(await next.ensure(paseo), "alive"); ended = true; await next.naming;
  assert.deepEqual(renamed, ["Assistant"]);
});

// ---------- the relay (shared/relay.ts, a-relay-carries-its-id-and-how-to-answer) ----------

import { ContextRequests } from "../server/context-requests";
import { channelInput } from "../shared/channel";
import { parseRelay, type RelayOrigin } from "../shared/relay";
import { decisionReport } from "../shared/decision-report";
import { answerReport } from "../shared/answer-report";
import { capturedAnswer } from "../shared/your-questions";

async function relayFixture(t: any, rows: InboxRow[]) {
  const relayDir = await tempDir(t, "relay-");
  const requests = trackPersistence(relayDir, new ContextRequests(relayDir, () => NOW));
  const tails: Record<string, unknown[]> = {};
  const relay = async ({ agentId, ask, origin }: { agentId: string; ask: string; origin: RelayOrigin | null }) => {
    if (agentId !== "a1") return { refused: "Follow-up doesn't track this agent's workspace." };
    return { id: (await requests.ask({ workspaceId: "w1", agentId, cardKey: null, card: "", target: "agent", ask, via: "assistant", origin }, "developer", agentId)).request.id };
  };
  const f = await overseerFixture(t, rows, tails, { relay, turnStart: () => NOW - 60_000 });
  return { ...f, requests, tails };
}

test("a relay from a Telegram turn carries its request id and reply call, and the request remembers Telegram", async t => {
  const f = await relayFixture(t, [row("a1", { workspaceId: "w1" })]);
  f.tails[f.ov] = [{ type: "user_message", messageId: typedId(), text: channelInput({ channel: "telegram", name: "Dana", items: [{ kind: "voice", text: "ask the Moss agent if the sync is ready to ship", at: 0, seconds: 9 }] }) }];
  const out = await f.overseer.act(f.paseo, f.ov, "send_to_agent", { agentId: "a1", text: "Is the Moss sync ready to ship?" }) as { requestId: string; origin: string; next: string };
  const sent = f.sent.at(-1)!;
  const parsed = parseRelay(sent.text);
  assert.ok(parsed, "the relayed message names its request");
  assert.deepEqual(parsed, { requestId: out.requestId, origin: { channel: "telegram" } });
  assert.equal(sent.messageId, out.requestId, "the queue marks the request delivered by its id");
  assert.equal(out.origin, "telegram");
  assert.match(out.next, /If this hands over work, .*If they asked a question, don't say where it went: .*you tell them what matters on Telegram with telegram_send\./);
  assert.doesNotMatch(out.next, /Sent to/);
  const r = (await f.requests.get(out.requestId))!;
  assert.deepEqual([r.via, r.askedOf, r.by, r.origin], ["assistant", "a1", "developer", { channel: "telegram" }]);
  // The asked agent answers with context_reply: the request settles with its answer, ready for the channel to send.
  const answered = await f.requests.reply(out.requestId, "a1", "Not yet: one check is still failing.");
  assert.equal(answered.state, "answered"); assert.deepEqual(answered.origin, { channel: "telegram" });
  await f.requests.flush();
});

test("with two Slack threads open, a question goes back to the thread it came from: the latest, or the one the Assistant names", async t => {
  const f = await relayFixture(t, [row("a1", { workspaceId: "w1" })]);
  const A = "1700000001.000100", B = "1700000002.000200";
  const wrote = (text: string, id: string) => ({ type: "user_message", messageId: typedId(), text: channelInput({ channel: "slack", name: "", items: [{ kind: "text", text, at: 0, thread: { id, words: "", posts: [] } }] }) });
  f.tails[f.ov] = [wrote("is Moss ready?", A), wrote("and what's left on it?", B)];
  const origin = async (args: Record<string, unknown>) => { const out = await f.overseer.act(f.paseo, f.ov, "send_to_agent", { agentId: "a1", question: true, ...args }) as { requestId: string; next: string }; return [(await f.requests.get(out.requestId))!.origin, out.next] as const; };
  const [latest, next] = await origin({ text: "What's left?" });
  assert.deepEqual(latest, { channel: "slack", thread: B });
  assert.match(next, new RegExp(`^Don't say where it went: .* on Slack with slack_send and thread "${B}"`));
  assert.deepEqual((await origin({ text: "Is it ready?", thread: A }))[0], { channel: "slack", thread: A });
  await assert.rejects(origin({ text: "Is it ready?", thread: "1700000009.000900" }), /No recent message came from Slack thread/);
  // The agent's answer is a turn of its own: asking again from it still goes back to the first thread.
  f.tails[f.ov]!.push({ type: "user_message", messageId: typedId(), text: answerReport({ ask: "Is it ready?", name: "Moss", agentId: "a1", origin: { channel: "slack", thread: A }, event: { kind: "answered", answer: "Mostly." } }) });
  assert.deepEqual((await origin({ text: "What does mostly mean?" }))[0], { channel: "slack", thread: A });
  // So does one about a decision, whose notice can hold two threads.
  const decision = (id: string, thread: string) => ({ id, workspaceId: "w1", name: "Moss", agentId: "a1", thread, link: null, title: "Which one?", question: "Which one?", options: [], recommend: null, links: [], cards: [], hasText: false });
  const C = "1700000003.000300", D = "1700000004.000400";
  f.tails[f.ov]!.push({ type: "user_message", messageId: typedId(), text: decisionReport({ line: "slack", items: [decision("Q1", C), decision("Q2", D)] }) });
  for (const thread of [C, D]) assert.deepEqual((await origin({ text: "What would each cost?", thread }))[0], { channel: "slack", thread });
  await f.requests.flush();
});

test("a message from another line that lands in the running turn doesn't take over the question before it", async t => {
  const f = await relayFixture(t, [row("a1", { workspaceId: "w1" })]);
  const on = (channel: "slack" | "telegram", text: string, ago: number) => ({ type: "user_message", messageId: typedId(), at: new Date(NOW - ago).toISOString(), text: channelInput({ channel, name: "", items: [{ kind: "text", text, at: 0 }] }) });
  const typed = (text: string, ago: number) => ({ type: "user_message", messageId: typedId(), at: new Date(NOW - ago).toISOString(), text });
  const origin = async (text: string) => { const out = await f.overseer.act(f.paseo, f.ov, "send_to_agent", { agentId: "a1", question: true, text }) as { requestId: string }; return (await f.requests.get(out.requestId))!.origin?.channel ?? "paseo"; };
  // Typed in Paseo, then a Telegram message steered into the same turn.
  f.tails[f.ov] = [typed("What code name did the export agent pick for the acme release? Ask it.", 50_000), on("telegram", "Also: good work today", 20_000)];
  assert.equal(await origin("What code name did you pick for the acme release?"), "paseo");
  // Both are this turn's: words that fit neither better go with the newest.
  assert.equal(await origin("How is it going?"), "telegram");
  // One line, then another.
  f.tails[f.ov] = [on("slack", "is the billing export finished?", 50_000), on("telegram", "thanks, that helps", 20_000)];
  assert.equal(await origin("Is the billing export finished?"), "slack");
  // The same words from an earlier turn never pull a new ask back there.
  f.tails[f.ov] = [on("slack", "is the billing export finished?", 3_600_000), typed("yes, ask them again", 20_000)];
  assert.equal(await origin("Is the billing export finished?"), "paseo");
  await f.requests.flush();
});

test("a relay that ends with an answer only in chat still settles its request with that answer", async t => {
  const f = await relayFixture(t, [row("a1", { workspaceId: "w1" })]);
  f.tails[f.ov] = [{ type: "user_message", messageId: typedId(), text: channelInput({ channel: "telegram", name: "Dana", items: [{ kind: "text", text: "what's left on Moss?", at: 0 }] }) }];
  const out = await f.overseer.act(f.paseo, f.ov, "send_to_agent", { agentId: "a1", text: "What's left on Moss?" }) as { requestId: string };
  await f.requests.delivered(out.requestId, new Date(NOW).toISOString());
  const items = [{ type: "user_message", messageId: typedId(), text: f.sent.at(-1)!.text }, { type: "assistant_message", text: "Two review threads, then it's done." }];
  assert.equal(capturedAnswer(items, out.requestId), "Two review threads, then it's done.");
  await f.requests.turnEnded("a1", items, { startedAt: NOW });
  const r = (await f.requests.get(out.requestId))!;
  assert.deepEqual([r.state, r.answer, r.origin?.channel], ["chat", "Two review threads, then it's done.", "telegram"]);
  await f.requests.flush();
});

test("a question typed to the Assistant in Paseo is a request with no channel; an answer to the agent's own ask stays a plain forward", async t => {
  const flagged = row("a1", { workspaceId: "w1", needs: { reasons: [{ reason: "finished", at: at(9), detail: "Pick A or B", dedupeKey: "d" }], since: at(9) } });
  const f = await relayFixture(t, [flagged]);
  f.tails[f.ov] = [{ type: "user_message", messageId: typedId(), text: "ask Moss whether the retry is safe" }];
  const asked = await f.overseer.act(f.paseo, f.ov, "send_to_agent", { agentId: "a1", text: "Is the retry safe?", question: true }) as { requestId: string; origin: string };
  assert.deepEqual(parseRelay(f.sent.at(-1)!.text), { requestId: asked.requestId, origin: null });
  assert.equal(asked.origin, "paseo");
  const answer = await f.overseer.act(f.paseo, f.ov, "send_to_agent", { agentId: "a1", text: "use option B", reply_to_ask: true }) as { requestId?: string; clearsNeedsYou: boolean };
  assert.equal(answer.requestId, undefined);
  assert.equal(f.sent.at(-1)!.text, "From the developer via the Assistant: use option B");
  assert.equal(answer.clearsNeedsYou, true);
  assert.equal((await f.requests.list()).length, 1, "the answer made no request");
  await f.requests.flush();
});

test("an agent that can't answer with context_reply gets a plain forward, and the Assistant is told so", async t => {
  const f = await relayFixture(t, [row("a1", { workspaceId: "w1" }), row("a2", { workspaceId: "w2" })]);
  f.tails[f.ov] = [{ type: "user_message", messageId: typedId(), text: channelInput({ channel: "telegram", name: "Dana", items: [{ kind: "text", text: "ask export", at: 0 }] }) }];
  const out = await f.overseer.act(f.paseo, f.ov, "send_to_agent", { agentId: "a2", text: "How is the export?" }) as { answersBack: boolean; next: string; requestId?: string };
  assert.equal(out.answersBack, false); assert.equal(out.requestId, undefined);
  assert.match(out.next, /can't answer with context_reply/);
  assert.equal(parseRelay(f.sent.at(-1)!.text), null);
});

test("agent_digest lists the workspace's open tasks, so a status question is answered without asking the agent", async t => {
  const task = (id: string, title: string, status: Obligation["status"]): Obligation => ({ id, title, status, afterPrs: [], evidence: "", enable_follow_up: true, revision: 0 });
  const f = await overseerFixture(t, [row("a1", { workspaceId: "w1" })], {}, { w1: { obligations: [task("T1", "Write the release notes", "working"), task("T2", "Bump the Moss page size", "done"), task("T3", "Wait for the staging deploy", "blocked")] } });
  const d = await f.overseer.act(f.paseo, f.ov, "agent_digest", { agentId: "a1" }) as { tasks: { id: string; title: string; status: string }[] };
  assert.deepEqual(d.tasks, [{ id: "T1", title: "Write the release notes", status: "working" }, { id: "T3", title: "Wait for the staging deploy", status: "blocked" }]);
});

test("the Assistant's own task forward from Paseo stays a plain forward: no request, no row, its message unchanged", async t => {
  const f = await relayFixture(t, [row("a1", { workspaceId: "w1" })]);
  f.tails[f.ov] = [{ type: "user_message", messageId: typedId(), text: "tell Moss to bump the page size to 500" }];
  const out = await f.overseer.act(f.paseo, f.ov, "send_to_agent", { agentId: "a1", text: "Bump the page size to 500." }) as Record<string, unknown>;
  assert.equal(f.sent.at(-1)!.text, "From the developer via the Assistant: Bump the page size to 500.");
  assert.equal(parseRelay(f.sent.at(-1)!.text), null);
  assert.equal(out.requestId, undefined); assert.equal(out.origin, undefined); assert.equal(out.answersBack, undefined);
  assert.doesNotMatch(String(out.next), /Your questions|Telegram/);
  assert.deepEqual(await f.requests.list(), [], "no Your-questions row, so no unread answer later");
});

test("assistant-cards-pend-everywhere: an open action asks on the pinned row like a decision, until dismissed, snoozed or done (#999)", () => {
  const on = { enabled: true, agentId: "ov", error: null };
  const needs = { reasons: [{ reason: "finished" as const, at: at(2), detail: "x", dedupeKey: "d" }], since: at(2) };
  const card = (kind: string, patch: Record<string, unknown> = {}) => ({ kind, source: "agent", state: "open", ask: "Rotate the staging token for acme-billing", decisions: kind === "decision" ? [{ question: "Which region?", options: [{ letter: "A", label: "East" }] }] : [], ...patch });
  for (const kind of ["action", "decision"]) {
    const open = row("ov", { needs, brief: card(kind) as never });
    assert.deepEqual(overseerRowState(on, open), { state: "asks", line: "Asks you · Rotate the staging token for acme-billing", dot: false }, `${kind}: Home's row asks`);
    assert.equal(listOverseerRow(on, open, "")?.state, "asks", `${kind}: the sidebar view's row asks too`);
    assert.ok(overseerCard(open.brief), `${kind}: the panel draws its card`);
    assert.equal(overseerRowState(on, { ...open, needs: null })?.state, "idle", `${kind}: dismissed`);
    assert.equal(overseerRowState(on, { ...open, snooze: { until: at(-30) } as never })?.state, "idle", `${kind}: snoozed`);
    for (const state of ["answered", "closed"]) assert.equal(overseerRowState(on, { ...open, brief: card(kind, { state }) as never })?.state, "idle", `${kind}: ${state}`);
    assert.equal(overseerRowState(on, { ...open, status: "running" })?.state, "running", `${kind}: working keeps its own line`);
  }
  // Kinds that don't ask the developer never pend, and draw no card.
  for (const kind of ["done", "error", "paused", "unknown"]) {
    assert.equal(overseerRowState(on, row("ov", { needs, brief: card(kind) as never }))?.state, "idle", kind);
    assert.equal(overseerCard(card(kind)), null, kind);
  }
  // A decision without options is asked in the chat: it still pends on the row, with no card in the panel.
  assert.equal(overseerAsk(row("ov", { needs, brief: card("decision", { decisions: [{ question: "Which?", options: [] }] }) as never }))?.kind, "decision");
  assert.equal(overseerCard(card("decision", { decisions: [{ question: "Which?", options: [] }] })), null);
});

test("assistant-cards-pend-everywhere: every surface reads the Assistant's pending card from shared/overseer.ts, never its own kind check", () => {
  const panel = readFileSync(new URL("../client/overseer-panel.tsx", import.meta.url), "utf8");
  assert.match(panel, /overseerCard\(b\)/, "the panel's card comes from overseerCard");
  for (const file of ["client/overseer-panel.tsx", "client/home.tsx", "client/home-list.tsx", "client/sidebar-view.tsx", "client/assistant-side.tsx"]) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /state:\s*"asks"/, `${file} sets no "asks" state of its own (overseerRowState does)`);
  }
  for (const file of ["client/overseer-panel.tsx", "client/sidebar-view.tsx", "client/assistant-side.tsx"]) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /kind === "(decision|action)"/, `${file} names no card kind of its own`);
  }
});

test("what they send the Assistant is noted with the time they sent it, also when starting it takes a while", async t => {
  const dir = await tempDir(t, "overseer-ask-time-"), noted: unknown[][] = [], w = { now: NOW }, f = await overseerFixture(t, []);
  const overseer = new Overseer({ directory: dir, store: { snapshot: async () => ({ version: 1, workspaces: [] }) }, inbox: { async list() { return { rows: [] }; }, async brief() { return null; }, async noteDelivery(_a: string, id: string | null, by?: string, written?: string) { noted.push([typeof id, by, written]); } },
    sources: sources([]), priorities: { read: async () => [] }, enabled: async () => true, provider: "demo/claude-opus-5-5", now: () => w.now, workspaces: async () => { w.now += 3_000; return []; } } as never);
  const begin = overseer.start.bind(overseer); overseer.start = async p => { w.now += 3_000; return begin(p); };
  await overseer.ask(f.paseo, "yes", undefined, "developer");
  assert.ok(w.now > NOW, "starting it took a while");
  assert.deepEqual(noted, [["string", "developer", new Date(NOW).toISOString()]]);
  await overseer.ask(f.paseo, "yes", undefined, "agent:a2"); await overseer.ask(f.paseo, "Set up my sources.");
  assert.deepEqual(noted.slice(1).map(n => n[1]), ["agent:a2", undefined], "an agent's is noted as its own, and Follow-up's as nobody's: never as theirs");
});
