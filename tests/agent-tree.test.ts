/**
 * The agents pill and its tree (invariant `the-agents-pill-counts-the-whole-tree`): counts every level, never wakes an
 * agent, and the label stays within Paseo's cap.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agentsPillOfferShown, capRows, countStates, firstSentence, leadState, LIVE_STATES, PILL_LABEL_MAX, pillLabel, pillSegments, pillShown, pillTitle, stateOf, treeForAgent, treeHeading, treeRows, withAsk, type TreeAgent, type TreeCounts } from "../shared/agent-tree";
import { agentTree, subagentCounts, type AgentInfo } from "../server/inbox";
import { treeCountsOf } from "../shared/inbox";
import { lineReader } from "../server/agent-tree-lines";
import { encodeProjectDir } from "../server/transcript";
import { RPC_TOOLS } from "../server/agent-parity";
import { translator, type Tr } from "../shared/i18n";
import { fileTempDir } from "./support/store-temp-dir";

const at = (m: number) => new Date(Date.UTC(2026, 0, 5, 12, m)).toISOString();
const a = (agentId: string, parentAgentId: string, status: string, extra: Partial<TreeAgent> = {}): TreeAgent => ({ agentId, parentAgentId, title: agentId, status, lastActivityAt: at(0), ...extra });
const info = (id: string, parentAgentId: string | null, status: string, extra: Partial<AgentInfo> = {}): AgentInfo => ({ id, workspaceId: "ws-acme", parentAgentId, title: id, status, archivedAt: null, updatedAt: at(0), lastUserMessageAt: null, requiresAttention: false, attentionReason: null, ...extra });

const tree = [
  a("coord", "root", "running"),
  a("w1", "coord", "running"), a("w2", "coord", "idle", { asking: "Lock the table?" }), a("w3", "coord", "idle"),
  a("docs", "root", "idle"), a("d1", "docs", "idle"), a("d2", "docs", "idle"),
  a("x1", "root", "idle"), a("x2", "root", "idle"), a("x3", "root", "idle"), a("x4", "root", "idle"), a("x5", "root", "idle", { backgroundWork: 1 }),
];

test("the pill counts every level in Paseo's order", () => {
  assert.deepEqual(pillSegments(countStates(tree)).map(s => s.text), ["1 needs input", "2 working", "1 waiting"]);
  assert.deepEqual(pillSegments(countStates(tree.map(t => ({ ...t, status: "idle", asking: null, backgroundWork: 0 })))).map(s => s.text), ["12 subagents"]);
  assert.deepEqual(pillSegments({ all: 0 }), []);
});

test("the worker's counts reach every depth: a permission two levels down is counted (Paseo's pill shows direct children only)", () => {
  // The design's "before": two direct children working; four working and one asking under them.
  const agents = [
    info("chat", null, "idle"),
    info("pay", "chat", "running"), info("docs", "chat", "running"),
    info("retry", "pay", "running"), info("backfill", "pay", "idle", { pendingPermissionIds: ["perm-1"] }), info("index", "pay", "closed"),
    info("pages", "docs", "running"), info("deep", "pages", "running"),
    info("gone", "chat", "idle", { archivedAt: at(1) }),
  ];
  const counts = treeCountsOf(subagentCounts(agents), "chat");
  assert.deepEqual(counts, { needs_input: 1, working: 5, all: 7 });
  assert.equal(pillLabel(withAsk(counts, false)), "1 needs input");
  // Under a child, its own subtree only.
  assert.deepEqual(treeCountsOf(subagentCounts(agents), "pay"), { needs_input: 1, working: 1, all: 3 });
  // follow.agent-tree carries what the tree's state rule needs.
  const nodes = agentTree(agents, "chat");
  assert.equal(nodes.find(n => n.agentId === "backfill")?.permission, true);
  assert.equal(nodes.find(n => n.agentId === "deep")?.depth, 3);
});

test("this chat's own ask counts as one more needs input, and leads", () => {
  const counts = countStates([a("x", "root", "idle", { asking: "Lock it?" }), a("y", "root", "running"), a("z", "root", "running")]);
  assert.equal(pillLabel(withAsk(counts, true)), "2 need input");
  assert.equal(pillLabel(withAsk(counts, false)), "1 needs input");
  assert.equal(pillLabel(withAsk({ working: 1, all: 1 }, true)), "1 needs input");
  assert.equal(pillLabel(withAsk({ working: 4, all: 4 }, false)), "4 working");
  assert.equal(leadState(withAsk({ working: 4, all: 4 }, true)), "needs_input");
  assert.equal(pillTitle(counts, "Decision 4m"), "Decision 4m · Agents: 1 needs input, 2 working");
  // The phone sheet's title stays one line at 390 for the usual two states (the design's case).
  assert.ok(pillTitle({ needs_input: 1, working: 4, all: 9 }, "Decision 4m").length <= 52);
});

test("the label stays within Paseo's cap for every state and count, in any language", () => {
  for (const s of LIVE_STATES) for (const n of [1, 2, 9, 99, 999, 4999]) {
    const label = pillLabel({ [s]: n, all: n } as TreeCounts);
    assert.ok(label.length <= PILL_LABEL_MAX, `${s} ${n}: "${label}"`);
  }
  for (const n of [1, 12, 999]) assert.ok(pillLabel({ all: n }).length <= PILL_LABEL_MAX);
  // A translation longer than the cap keeps the number (the tooltip and popover say the rest).
  const long: Tr = translator("en", { en: { app: { agentTree: { count: { working_other: "{{count}} agents are working right now" } } } } });
  assert.equal(pillLabel({ working: 4, all: 4 }, long), "4");
});

test("the pill shows on its own only where Paseo's pill can't say it (replace off), always in the slot (replace on)", () => {
  assert.equal(pillShown({ replaced: false, counts: { working: 4, all: 4 }, ask: false }), false, "never counts twice beside Paseo's pill");
  assert.equal(pillShown({ replaced: false, counts: { needs_input: 1, all: 4 }, ask: false }), true);
  assert.equal(pillShown({ replaced: false, counts: { all: 0 }, ask: true }), true);
  assert.equal(pillShown({ replaced: true, counts: { all: 3 }, ask: false }), true);
  assert.equal(pillShown({ replaced: true, counts: { all: 0 }, ask: false }), false);
  assert.equal(agentsPillOfferShown({ offered: true, picked: false, dismissed: false }), true);
  assert.equal(agentsPillOfferShown({ offered: true, picked: false, dismissed: true }), false, "offered once");
  assert.equal(agentsPillOfferShown({ offered: false, picked: false, dismissed: false }), false);
  assert.equal(agentsPillOfferShown({ offered: true, picked: true, dismissed: false }), false);
});

test("live branches open, done branches fold, done leaves past three fold", () => {
  const rows = treeRows(tree, "root");
  const keys = rows.map(r => r.key);
  assert.deepEqual(keys.slice(0, 4), ["coord", "w2", "w1", "w3"]);
  const docs = rows.find(r => r.key === "docs");
  assert.equal(docs?.kind === "agent" && docs.folded, 2);
  assert.ok(!keys.includes("d1"));
  const more = rows.find(r => r.kind === "more-done");
  assert.equal(more?.kind === "more-done" && more.count, 1);
  assert.ok(treeRows(tree, "root", new Set(["docs", "more:root"])).some(r => r.key === "d1"));
  // A branch holding a blocked agent leads its idle-but-working siblings.
  const blocked = treeRows([a("hook", "root", "running", { lastActivityAt: at(9) }), a("pay", "root", "running", { lastActivityAt: at(1) }), a("deep", "pay", "idle", { asking: true })], "root");
  assert.deepEqual(blocked.map(r => r.key), ["pay", "deep", "hook"]);
  // A parent cycle never loops.
  assert.ok(treeRows([a("p", "q", "running"), a("q", "p", "running"), a("r", "root", "running")], "root").length === 1);
});

test("above the ask's moves the tree shows its urgent rows first and counts every agent it holds back", () => {
  const rows = treeRows(tree, "root");
  const { shown, hidden, held } = capRows(rows, 4);
  assert.deepEqual(shown.map(r => r.key), ["coord", "w2", "w1", "w3"]);
  // docs (1 + 2 folded), x1..x5 (four rows: three leaves plus x5 with background work, and one folded "more done").
  const total = tree.length - 4;
  assert.equal(hidden, total);
  // x5 still has background work: the "Show more" row names it rather than hiding it.
  assert.deepEqual(held.map(a => a.agentId), ["x5"]);
  assert.deepEqual(capRows(rows, null).shown, rows);
  // One row past the cap shows instead of a "Show 1 more" row of the same height.
  assert.equal(capRows(rows.slice(0, 5), 4).hidden, 0);
});

test("the counts show once: a phone sheet titled with them leaves the tree's heading plain", async () => {
  const counts = countStates(tree);
  const segs = pillSegments(counts).map(x => x.text);
  // Desktop, and the stand-in pill's sheet (titled "Follow-up"): the heading carries every count.
  assert.equal(treeHeading(counts), `Agents · ${segs.join(" · ")}`);
  // Follow-up's own pill on a phone: Paseo titles the sheet with pillTitle, which already says them.
  assert.ok(segs.every(x => pillTitle(counts, "Decision now").includes(x)));
  assert.equal(treeHeading(counts, undefined, true), "Agents");
  // The wiring: only Follow-up's own pill (whose title is pillTitle) says its sheet is titled; the stand-in item never does.
  const { readFile } = await import("node:fs/promises");
  const pill = await readFile(new URL("../client/pill.tsx", import.meta.url), "utf8");
  assert.match(pill, /<PillPopover sheetTitled \{\.\.\.props\}/);
  assert.match(pill, /context="agent" sheetTitled=\{false\}/);
  const section = await readFile(new URL("../client/agent-tree.tsx", import.meta.url), "utf8");
  assert.match(section, /treeHeading\(countStates\(agents\), tr, compact && sheetTitled\)/);
});

test("a line is the reply's first sentence without a lead-in", () => {
  assert.equal(firstSentence("Let me run the 10x load test now. Then I'll report."), "Run the 10x load test now");
  assert.equal(firstSentence("**Done**: opened #212 and it's green."), "Done: opened #212 and it's green");
  assert.ok(firstSentence("x ".repeat(100))!.endsWith("…"));
  assert.ok(firstSentence("x ".repeat(100))!.length <= 80);
  assert.equal(firstSentence("The index on next_retry_at adds _about_ 1.8 GB."), "The index on next_retry_at adds about 1.8 GB");
  assert.equal(firstSentence("```\ncode\n```"), null);
});

test("lines never wake an agent: the store first, else the transcript tail on disk, re-read only when it changed", async () => {
  const home = fileTempDir("fu-tree-");
  const claude = join(home, "claude");
  const cwd = join(home, "acme-app");
  await mkdir(join(claude, "projects", encodeProjectDir(cwd)), { recursive: true });
  const file = join(claude, "projects", encodeProjectDir(cwd), "sess-retry.jsonl");
  const retry = { id: "retry", provider: "claude", cwd, persistence: { sessionId: "sess-retry" } };
  let down = true;
  const reply = (text: string) => `${JSON.stringify({ type: "assistant", timestamp: at(2), message: { content: [{ type: "text", text }] } })}\n`;
  await writeFile(file, reply("Let me run the 10x load test. It takes a minute."));
  const reads: string[] = [];
  const workspace = { id: "ws-acme", mainAgentId: "chat", milestones: { coord: { now: "3 of 5 pages done", done: [], next: [], at: at(0) } }, batches: [], obligations: [], prs: [] };
  const reader = lineReader({ record: async id => { if (down) throw new Error("Paseo is not answering"); return id === "retry" ? retry : null; }, roots: { claude }, workspaces: async () => [workspace], onRead: id => reads.push(id) });
  const node = (agentId: string) => ({ agentId, parentAgentId: "chat", depth: 1, title: agentId, status: "idle", workspaceId: "ws-acme", lastActivityAt: null });
  let lines = await reader.lines([node("retry")]);
  assert.equal(lines.get("retry"), null);
  // Paseo not answering is not "no transcript": the next look asks again.
  down = false;
  lines = await reader.lines([node("retry"), node("coord"), node("nothing")]);
  assert.equal(lines.get("retry"), "Run the 10x load test");
  assert.equal(lines.get("coord"), "3 of 5 pages done", "the stated milestone wins, no transcript read");
  assert.equal(lines.get("nothing"), null);
  assert.deepEqual(reads, ["retry"]);
  lines = await reader.lines([node("retry")]);
  assert.deepEqual(reads, ["retry"], "unchanged transcript: a stat, no read");
  await appendFile(file, reply("Load test passed at 10x."));
  lines = await reader.lines([node("retry")]);
  assert.equal(lines.get("retry"), "Load test passed at 10x");
  assert.deepEqual(reads, ["retry", "retry"]);
});

test("an agent with no transcript on disk reads its loaded timeline, again only when it moved; an unloaded one reads nothing", async () => {
  const asked: string[] = [];
  const reader = lineReader({ record: async () => null, workspaces: async () => [],
    loadedTail: async id => { asked.push(id); return id === "live" ? [{ type: "assistant_message", text: "Now I'll replay the failed webhooks in batches." }] : []; } });
  const node = (agentId: string, lastActivityAt: string) => ({ agentId, parentAgentId: "chat", depth: 1, title: agentId, status: "running", workspaceId: null, lastActivityAt });
  assert.equal((await reader.lines([node("live", at(1)), node("cold", at(1))])).get("live"), "Replay the failed webhooks in batches");
  await reader.lines([node("live", at(1))]);
  assert.deepEqual(asked.sort(), ["cold", "live"], "unchanged activity: no second read");
  await reader.lines([node("live", at(2))]);
  assert.equal(asked.length, 3);
});

test("agent_tree gives an agent what the tree shows, its own tree by default", () => {
  const tool = RPC_TOOLS.find(t => t.name === "agent_tree")!;
  assert.equal(tool.kind, "read");
  assert.deepEqual(tool.toRpc!({}, "caller-1"), { agentId: "caller-1", lines: true });
  assert.deepEqual(tool.toRpc!({ agentId: "other", all: true }, "caller-1"), { agentId: "other", lines: true, all: true });
  const view = treeForAgent({ more: 0, nodes: [
    { agentId: "pay", parentAgentId: "chat", depth: 1, title: "Payments coordinator", status: "running", workspaceId: "ws-acme", lastActivityAt: at(0), line: "Rebasing #212 onto the new retry table" },
    { agentId: "backfill", parentAgentId: "pay", depth: 2, title: "Backfill dry run", status: "idle", workspaceId: "ws-other", lastActivityAt: at(0), permission: true },
  ] }, Date.parse(at(6)));
  assert.equal(view.counts, "1 needs input, 1 working");
  assert.equal(view.depth, 2);
  assert.deepEqual(view.agents.map(x => [x.id, x.state, x.age]), [["pay", "working", "6m"], ["backfill", "needs_input", "6m"]]);
  assert.equal(view.agents[1].workspaceId, "ws-other");
  assert.equal(stateOf({ status: "idle", backgroundWork: 2 }), "waiting");
});
