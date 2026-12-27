import test from "node:test";
import assert from "node:assert/strict";
import { buildHome, homeCounts } from "../shared/home";
import { flagFate, nextAfter, OLDER_AFTER_MS, type InboxRow, type Reason } from "../shared/inbox";
import { homeGroupOpen } from "../shared/settings-nav";
import { listEntries, OLDER_NOTE } from "../shared/list-entries";
import { syncTaskQuestions } from "../server/questions";
import { updateObligation } from "../server/obligations";
import { closedFlagViolations } from "../shared/status-invariants";
import { AgentActions } from "../server/agent-actions";
import { clock, workspace } from "./fixtures";

/**
 * 2026-11-22, live: 49 agents flagged in Needs you, 42 of them closed. Closed agents' "No ask stated" and "finished"
 * flags asked nothing; two sat in workspaces archived 13 days before; a dozen asks were over a week old from agents
 * nobody would resume. Invariant briefs-from-closed-agents: such a flag leaves Needs you (drop) or folds into Older,
 * and never hides an ask that is still live.
 */
const NOW = clock;
const DAY = 86_400_000;
const at = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();
const row = (agentId: string, o: { status?: string; reasons?: Reason[]; days?: number; kind?: string; source?: string; questionIds?: string[]; workspaceTitle?: string | null; workspaceId?: string } = {}): InboxRow => {
  const days = o.days ?? 0.1;
  const reasons = (o.reasons ?? ["finished"]).map(reason => ({ reason, at: at(days), detail: reason, dedupeKey: `${agentId}:${reason}` }));
  return {
    agentId, workspaceId: o.workspaceId ?? `w-${agentId}`, title: "Main", workspaceTitle: o.workspaceTitle === undefined ? `Workspace ${agentId}` : o.workspaceTitle, multiRoot: false,
    status: o.status ?? "closed", delegatedFrom: null, resumesAt: null, lastActivityAt: at(days), needs: { reasons, since: at(days) }, snooze: null, signedOffAt: null,
    undoable: false, seq: 1, muteTurn: false, enable_finish_flags: true,
    brief: o.kind ? { kind: o.kind as never, source: (o.source ?? "agent") as never, state: "open", ask: `${o.kind} ask`, at: at(days), ...(o.questionIds ? { questionIds: o.questionIds } : {}) } : null,
  };
};
const groupOf = (model: ReturnType<typeof buildHome>, agentId: string) => model.groups.find(g => g.items.some(i => i.key === `agent:${agentId}`))?.id ?? null;

test("briefs-from-closed-agents: what each flag does, from the facts Follow-up holds", () => {
  const fate = (r: InboxRow, archived = false) => flagFate(r, NOW, archived);
  // drop: nobody can act on it.
  assert.equal(fate(row("a", { kind: "unknown", days: 5 })), "drop", "a closed agent's 'No ask stated' asks nothing");
  assert.equal(fate(row("a", { days: 9 })), "drop", "a closed agent's bare finish");
  assert.equal(fate(row("a", { reasons: ["pr_merged"], days: 6 })), "drop", "a PR-merged note from a closed agent");
  assert.equal(fate(row("a", { kind: "error", reasons: ["error"], days: 13 }), true), "drop", "an archived workspace");
  assert.equal(fate(row("a", { status: "idle", kind: "permission", reasons: ["permission"], days: 13, workspaceTitle: null })), "drop", "a workspace gone from Paseo's list");
  // older: a real ask from an agent closed for days.
  assert.equal(fate(row("a", { kind: "action", days: 5 })), "older");
  assert.equal(fate(row("a", { kind: "review", days: 12 })), "older");
  assert.equal(fate(row("a", { reasons: ["error"], days: 13 })), "older", "an error asks for a look, so it folds, never drops");
  assert.equal(fate(row("a", { kind: "unknown", questionIds: ["Q4"], days: 5 })), "older", "a brief pointing at a question asks, whatever its kind");
  // show: a live ask is never hidden.
  assert.equal(fate(row("a", { kind: "action", days: 1 })), "show", "a closed agent's fresh ask");
  assert.equal(fate(row("a", { kind: "action", days: 3 - 1 / 24 })), "show", "under three days");
  assert.equal(fate(row("a", { status: "idle", kind: "action", days: 30 })), "show", "an idle agent's ask, however old");
  assert.equal(fate(row("a", { status: "idle", kind: "unknown", days: 30 })), "show", "an idle agent can still read an answer");
  assert.equal(fate(row("a", { status: "running", kind: "action", days: 2, workspaceTitle: null })), "show", "a running agent, even outside the list");
  assert.equal(fate({ ...row("a", { kind: "action", days: 1 }), workspaceId: null, workspaceTitle: null }), "show", "an agent without a workspace");
  // A newer flag on an old brief keeps it in Needs you.
  const fresh = row("a", { kind: "action", days: 6 });
  fresh.needs!.reasons.push({ reason: "pr_merged", at: at(0.2), detail: "#5 merged", dedupeKey: "m" });
  assert.equal(fate(fresh), "show");
  assert.equal(OLDER_AFTER_MS, 3 * DAY);
});

test("briefs-from-closed-agents: Home drops what nobody can act on and folds old closed asks into Older, out of the count", () => {
  const rows = [
    row("unknown", { kind: "unknown", days: 5 }), row("bare", { days: 9 }), row("merged", { reasons: ["pr_merged"], days: 3.1 }),
    row("archived", { kind: "error", reasons: ["error"], days: 13 }), row("gone", { status: "idle", kind: "permission", reasons: ["permission"], days: 13, workspaceTitle: null }),
    row("old-action", { kind: "action", days: 5 }), row("old-review", { kind: "review", days: 12 }),
    row("new-action", { kind: "action", days: 0.3 }), row("idle-action", { status: "idle", kind: "action", days: 8 }),
  ];
  const model = buildHome({ rows, tracked: [workspace({ id: "w-archived", mainAgentId: "archived", archived: true })], paseo: [], now: NOW });
  for (const id of ["unknown", "bare", "merged", "archived", "gone"]) assert.equal(groupOf(model, id), null, `${id} leaves Needs you`);
  assert.equal(groupOf(model, "old-action"), "older");
  assert.equal(groupOf(model, "old-review"), "older");
  assert.equal(groupOf(model, "new-action"), "needs");
  assert.equal(groupOf(model, "idle-action"), "needs");
  const counts = homeCounts(model);
  assert.equal(counts.needs, 2, "the badge, the strip and the brief headline count only what's live");
  assert.equal(counts.older, 2);
  assert.equal(model.groups[1]?.title, "Older", "Older sits right under Needs you");
  assert.equal(homeGroupOpen("older", { get: () => null, set: () => undefined }), false, "Older starts folded");
  const tracked = [workspace({ id: "w-archived", mainAgentId: "archived", archived: true })];
  assert.deepEqual(closedFlagViolations(model, rows, tracked, NOW), []);
  // The checker catches a live ask filed under Older, and a dropped flag drawn anyway.
  const wrong = new Map(model.byKey);
  wrong.set("agent:idle-action", { ...wrong.get("agent:idle-action")!, group: "older" });
  wrong.set("agent:bare", { ...wrong.get("agent:old-action")!, key: "agent:bare", agentId: "bare" });
  assert.deepEqual(closedFlagViolations({ byKey: wrong }, rows, tracked, NOW).map(v => v.detail), ["bare asks nothing anyone can act on but shows in older", "idle-action is in Older but is idle with a flag from the last 3 days"]);
  // Open, Older says why its rows are there (their ages alone can't); folded, it's one header.
  const entries = (closed: Set<string>) => listEntries({ model, closed, openProjects: new Set(), pages: {}, results: null, hits: null, filter: null, overseer: false, touch: false, afterNeeds: false } as never);
  assert.deepEqual(entries(new Set()).filter(e => e.key === "l:older").map(e => (e as { text: string }).text), [OLDER_NOTE]);
  assert.equal(entries(new Set(["older"])).some(e => e.key === "l:older" || (e.type === "row" && e.s.group === "older")), false);
  // It comes back the moment the agent runs again.
  const back = buildHome({ rows: rows.map(r => r.agentId === "old-action" ? { ...r, status: "idle" } : r), tracked: [], paseo: [], now: NOW });
  assert.equal(groupOf(back, "old-action"), "needs");
});

test("briefs-from-closed-agents: an old closed ask stays in Needs you while its workspace has a live item", () => {
  const w = workspace({ id: "w-main", mainAgentId: "main", prs: [], obligations: [] });
  updateObligation(w, { title: "Pick the export layout", status: "blocked", evidence: "Both layouts are built.", ask: "Which export layout should ship?", caller: "main" });
  syncTaskQuestions(w, NOW);
  const model = buildHome({ rows: [row("main", { kind: "action", days: 5, workspaceId: "w-main" })], tracked: [w], paseo: [], now: NOW });
  assert.equal(groupOf(model, "main"), "needs", "an open question in the workspace keeps the row where it's seen");
  // Dropping a row never hides the workspace's own item: the workspace row carries it.
  const dropped = buildHome({ rows: [row("main", { kind: "unknown", days: 5, workspaceId: "w-main" })], tracked: [w], paseo: [], now: NOW });
  assert.equal(groupOf(dropped, "main"), null);
  assert.equal(dropped.groups.find(g => g.id === "needs")?.items.some(i => i.key === "ws:w-main"), true);
});

test("briefs-from-closed-agents: next flagged (/ok next, Command Center) only opens a row Home shows", () => {
  // Every reader of Needs you follows one rule. Before the fix, nextAfter read the raw needs section, so "/ok next"
  // opened a closed agent that asked nothing, or an ask Home had folded into Older.
  const rows = [
    row("bare", { days: 0.01 }), // a closed agent's bare finish: dropped
    row("gone", { status: "idle", kind: "action", days: 0.01, workspaceTitle: null }), // its workspace left Paseo's list
    row("arch", { status: "idle", kind: "action", days: 0.01, workspaceId: "w-arch" }), // an archived workspace
    row("old", { kind: "action", days: 5 }), // folded into Older
    row("live", { status: "idle", kind: "action", days: 0.5 }),
  ];
  const archived = new Set(["w-arch"]);
  assert.equal(nextAfter(rows, null, NOW, archived)?.agentId, "live");
  assert.equal(nextAfter(rows, "live", NOW, archived), null, "nothing Home shows is left, so there is no next");
  const shown = rows.filter(r => flagFate(r, NOW, archived.has(r.workspaceId ?? "")) === "show").map(r => r.agentId);
  assert.deepEqual(shown, ["live"], "next and Home agree on the rows");
});

test("agents-read-homes-own-list: inbox_list flags what Home's Needs you shows, and news or an old ask never", async () => {
  const rows = [
    row("ask", { status: "idle", kind: "action" }), row("failed", { status: "idle", reasons: ["error"] }),
    row("done", { status: "idle" }), row("merged", { status: "idle", reasons: ["pr_merged"], days: 20 }),
    row("old", { kind: "action", days: 5 }), row("gone", { days: 9 }), row("archived", { kind: "action", workspaceId: "w-off" }),
    // Its workspace asks too, so its finish stays in Needs you on Home (every-item-counts), and here.
    row("busy", { status: "idle", workspaceId: "w-busy" }),
  ];
  const off = { ...workspace(), id: "w-off", archived: true };
  const busy = { ...workspace(), id: "w-busy", mainAgentId: "busy", enable_tracking: true, questions: [{ ...workspace().questions[0], id: "Q1", title: "Pick a plan", question: "Which plan?", options: [], links: [], recommend: null, askedBy: "busy", askedAt: at(0.1), mode: "work-around", answer: null, closed: null }] } as never;
  const state = { version: 1, workspaces: [off, busy] };
  const before = structuredClone(rows);
  const actions = new AgentActions({ store: { snapshot: async () => state }, inbox: { list: async () => ({ enabled: true, rows }), noteAction: async () => { throw new Error("a read notes nothing"); } }, now: () => NOW } as never);
  const home = buildHome({ rows, tracked: state.workspaces as never, paseo: [], now: NOW });
  type Row = { agentId: string; flagged: boolean; group?: string };
  const all = await actions.run("reader", "inbox_list", {}) as { rows: Row[]; updates: number; older: number };
  for (const r of all.rows) assert.equal(r.flagged, groupOf(home, r.agentId) === "needs", `${r.agentId} on Home: ${groupOf(home, r.agentId)}`);
  assert.deepEqual(all.rows.filter(r => r.flagged).map(r => r.agentId).sort(), ["ask", "busy", "failed"]);
  assert.deepEqual(Object.fromEntries(all.rows.filter(r => r.group).map(r => [r.agentId, r.group])), { done: "updates", merged: "updates", old: "older" });
  assert.deepEqual([all.updates, all.older], [2, 1]);
  const only = await actions.run("reader", "inbox_list", { flagged_only: true }) as { rows: Row[]; updates: number; older: number };
  assert.deepEqual(only.rows.map(r => r.agentId).sort(), ["ask", "busy", "failed"]);
  assert.deepEqual([only.updates, only.older], [2, 1], "what it leaves out is counted");
  assert.deepEqual(rows, before, "reading marks nothing as read");
});

test("old-asks-join-still-needed: inbox_list leaves out an ask that moved to Still needed?, as Home does; another reason keeps the row", async () => {
  const moved = (id: string, reasons: Reason[]) => { const r = row(id, { kind: "action", reasons }); return { ...r, brief: { ...r.brief!, quiet: true as const } }; };
  const rows = [row("ask", { kind: "action" }), moved("moved", ["finished"]), moved("failed", ["finished", "error"])];
  const actions = new AgentActions({ store: { snapshot: async () => ({ version: 1, workspaces: [] }) }, inbox: { list: async () => ({ enabled: true, rows }) }, now: () => NOW } as never);
  const { rows: listed } = await actions.run("reader", "inbox_list", { flagged_only: true }) as { rows: { agentId: string; ask: string | null }[] };
  assert.deepEqual(listed.map(r => r.agentId).sort(), ["ask", "failed"]);
  assert.notEqual(listed.find(r => r.agentId === "failed")!.ask, "action ask", "the error speaks for it, not the moved ask");
});
