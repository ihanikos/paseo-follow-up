import test from "node:test";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { displayPreferences, DISPLAY_KEYS, newViewOn } from "../shared/display";
import { readFileSync } from "node:fs";
import { foundWords, indexSections, MACHINERY, resourceRows, startsOpen, keyIntent, needsCount, needsEntries, needsHeading, isUpdateRow, readerAsks, boardAsks, readerPlace, updateEntry, queuedWords, readerFor, rowSelect, sectionSummary, stackRows } from "../shared/view-r";
import { headline, needsYou } from "../shared/attention";
import { agentTree, childrenOf, descendants, subagentCounts, type AgentInfo } from "../server/inbox";
import { tasksFor } from "../server/tasks";
import { controlAndSend, controlWorkspace } from "../server/agent-actions";
import type { State } from "../shared/model";
import type { ContextRequest } from "../shared/catch-up";
import { pr, snapshot, workspace } from "./fixtures";

/**
 * The new workspace view: an index and a reader, client/view-r.tsx, an opt-in beta (Display
 * enable_workspace_view_beta). The previous view is the default.
 * Invariants 220 (new-view-is-an-opt-in-beta), 221 (agents-as-a-tree), 222 (an-added-check-is-repaired) and 223
 * (keys-reach-the-reader) and 224 (one-needs-you-count).
 */

test("220 new-view-is-an-opt-in-beta: off by default, on only by its own key; no key the 2.7 betas stored turns it on", () => {
  const read = (stored: unknown) => newViewOn(displayPreferences.schema.parse(stored));
  assert.equal(read({}), false, "fresh install: the previous view");
  assert.equal(read({ enable_new_workspace_view: true }), false, "an early 2.7 beta's opt-in on");
  assert.equal(read({ enable_new_workspace_view: false }), false);
  assert.equal(read({ use_previous_workspace_view: false }), false, "a later 2.7 beta's default (the new view then)");
  assert.equal(read({ use_previous_workspace_view: true }), false);
  assert.equal(read({ enable_new_workspace_view: true, use_previous_workspace_view: false }), false);
  assert.equal(read({ enable_workspace_view_beta: true }), true, "the beta switch on");
  assert.equal(read({ enable_workspace_view_beta: false }), false);
  assert.equal(newViewOn(null), false, "not read yet reads as the default, off (invariant 7)");
  assert.equal(newViewOn({ enable_workspace_view_beta: "yes" } as never), false, "unreadable reads off");
  for (const old of ["enable_new_workspace_view", "use_previous_workspace_view"]) {
    assert.equal(old in displayPreferences.schema.parse({ [old]: true }), false, `${old} is dropped on read`);
    assert.ok(!DISPLAY_KEYS.includes(old), `set_display doesn't take ${old}`);
  }
  assert.ok(DISPLAY_KEYS.includes("enable_workspace_view_beta"), "set_display takes enable_workspace_view_beta (agent parity)");
});

test("220 new-view-is-an-opt-in-beta: every client and agent surface reads the view through newViewOn, never an old key", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  for (const file of ["client/display.tsx", "index.client.tsx", "client/panel.tsx", "server/mcp.mjs", "server/mcp-source.ts", "shared/settings-index.mjs"]) {
    assert.doesNotMatch(readFileSync(join(root, file), "utf8"), /enable_new_workspace_view|use_previous_workspace_view/, `${file} names an old key`);
  }
  assert.match(readFileSync(join(root, "client/display-store.ts"), "utf8"), /newViewOn\(latest\), \(\) => false/, "useNewView reads newViewOn; unknown is off");
  assert.match(readFileSync(join(root, "index.client.tsx"), "utf8"), /newViewOn\(displayValues\(\)\)/, "a chat card's open reads newViewOn");
  assert.match(readFileSync(join(root, "client/display.tsx"), "utf8"), /label=\{tr\("settings\.display\.newWorkspaceViewBeta"\)\}[^\n]*\n[^\n]*enable_workspace_view_beta/);
});

test("220 new-view-is-an-opt-in-beta: the new view costs no more to open than the previous one, and off draws the previous one", { timeout: 240_000 }, async () => {
  const { measure } = await import("./support/view-r-cost");
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  for (const [width, place] of [[1440, "tab"], [440, "panel"]] as const) {
    const off = await measure(root, `view-r-test-off-${width}`, width, place, false, false);
    const on = await measure(root, `view-r-test-on-${width}`, width, place, false, true);
    for (const k of ["texts", "views", "rpcs"] as const) {
      assert.ok(on.opened[k] <= off.opened[k], `${place} ${width}: opening the new view draws ${on.opened[k]} ${k}, today's ${off.opened[k]}`);
      assert.ok(on.asked[k] <= off.asked[k], `${place} ${width}: a new question redraws ${on.asked[k]} ${k}, today's ${off.asked[k]}`);
    }
  }
});

const agent = (id: string, parent: string | null, patch: Partial<AgentInfo> = {}): AgentInfo => ({ id, workspaceId: "ws", parentAgentId: parent, title: id, status: "idle", archivedAt: null, updatedAt: "2026-12-01T10:00:00Z",
  lastUserMessageAt: null, requiresAttention: false, attentionReason: null, attentionTimestamp: null, createdAt: null, pendingPermissionIds: null, ...patch } as AgentInfo);

test("221 agents-as-a-tree: every live descendant by parentAgentId, nested to any depth, parents before children", () => {
  const agents = [agent("main", null), agent("a", "main"), agent("b", "main", { status: "running" }), agent("a1", "a"), agent("a1x", "a1"),
    agent("gone", "main", { archivedAt: "2026-12-01T00:00:00Z" }), agent("helper", "main", { background: true }), agent("other", null)];
  const tree = agentTree(agents, "main");
  assert.deepEqual(tree.map(n => [n.agentId, n.depth, n.parentAgentId]), [["a", 1, "main"], ["a1", 2, "a"], ["a1x", 3, "a1"], ["b", 1, "main"]]);
  assert.equal(descendants(childrenOf(agents), "main"), 4, "archived and background agents aren't subagents on screen");
  assert.equal(descendants(childrenOf(agents), "other"), 0);
  // A cycle in parent links never loops.
  assert.equal(descendants(childrenOf([agent("x", "y"), agent("y", "x")]), "x"), 1);
  assert.equal(agentTree(agents, "main", 2).length, 2, "capped");
  assert.deepEqual(subagentCounts(agents).main, { live: 4, all: 4, states: { working: 1 } }, "the list carries each agent's subagent counts (invariant 316)");
});

const failing = (patch = {}) => workspace({ prs: [pr({ snapshot: snapshot({ state: "OPEN", failedChecks: [], otherFailedChecks: ["lint (docs)"], ...patch }) })] });

test("222 an-added-check-is-repaired: a failing optional check joins the repairs only once the developer adds it", () => {
  const w = failing();
  assert.equal(tasksFor(w).filter(t => t.kind === "checks").length, 0, "an optional check alone isn't a repair");
  const state = { version: 1, workspaces: [w] } as State;
  const after = controlWorkspace(state, { workspaceId: w.id, repairCheck: { prKey: w.prs[0]!.key, check: "lint (docs)" } }, Date.now());
  assert.deepEqual(after.prs[0]!.repairChecks, ["lint (docs)"]);
  const task = tasksFor(after).find(t => t.kind === "checks");
  assert.ok(task, "Add to repairs puts it in the next message");
  assert.match(task.title, /lint \(docs\)/);
  // A required check is repaired already, and a check that passed can't be added.
  assert.throws(() => controlWorkspace({ version: 1, workspaces: [failing({ failedChecks: ["unit"] })] } as State, { workspaceId: "workspace", repairCheck: { prKey: w.prs[0]!.key, check: "unit" } }, Date.now()), /required check/);
  assert.throws(() => controlWorkspace({ version: 1, workspaces: [failing()] } as State, { workspaceId: "workspace", repairCheck: { prKey: w.prs[0]!.key, check: "build" } }, Date.now()), /isn't failing/);
});

test("222: an added check reaches the queued message in the click's own write, not on a tick the governor may hold", async () => {
  const state = { version: 1, workspaces: [failing()] } as State;
  let inWrite = false; const settled: string[] = [];
  const store = { mutate: async <T>(fn: (s: State) => T) => { inWrite = true; try { return fn(state); } finally { inWrite = false; } } };
  const engine = { sendPending: async () => state.workspaces[0]!, settleTasks: (w: { id: string; prs: { repairChecks?: string[] }[] }) => { assert.ok(inWrite, "inside the store write"); assert.deepEqual(w.prs[0]!.repairChecks, ["lint (docs)"]); settled.push(w.id); } };
  await controlAndSend(store, engine as never, { workspaceId: "workspace", repairCheck: { prKey: state.workspaces[0]!.prs[0]!.key, check: "lint (docs)" } });
  assert.deepEqual(settled, ["workspace"]);
});

test("222: a required-checks repair reads exactly as before when nothing was added", () => {
  const w = workspace({ prs: [pr({ snapshot: snapshot({ state: "OPEN", failedChecks: ["unit"], otherFailedChecks: ["lint (docs)"] }) })] });
  assert.equal(tasksFor(w).find(t => t.kind === "checks")?.title, "Fix required checks on example/app#1: unit");
});

test("223 keys-reach-the-reader: the index walks, Enter and → enter the reader, a-e pick, ⌘↵ sends, Esc and ← go back", () => {
  const k = (key: string, patch = {}) => keyIntent({ key, meta: false, ctrl: false, alt: false, shift: false, typing: false, inReader: false, narrowOpen: false, question: true, ...patch });
  assert.deepEqual(k("j"), { kind: "step", by: 1 });
  assert.deepEqual(k("ArrowUp"), { kind: "step", by: -1 });
  assert.deepEqual(k("Enter"), { kind: "enter" });
  assert.deepEqual(k("ArrowRight"), { kind: "enter" });
  assert.deepEqual(k("b"), { kind: "option", letter: "B" });
  assert.deepEqual(k("c", { inReader: true }), { kind: "option", letter: "C" });
  assert.equal(k("b", { question: false }), null, "no question, no pick");
  assert.deepEqual(k("Enter", { meta: true, inReader: true }), { kind: "send" });
  assert.deepEqual(k("Escape", { inReader: true }), { kind: "back" });
  assert.deepEqual(k("ArrowLeft", { inReader: true }), { kind: "back" });
  assert.equal(k("j", { inReader: true }), null, "inside the reader j is the reader's");
  assert.equal(k("j", { typing: true }), null, "never while typing");
  assert.equal(k("k", { ctrl: true }), null, "a modified key stays Paseo's");
});

test("272 what-you-reach-for-first: one order everywhere, Needs you on top and the machinery last, folded", () => {
  assert.deepEqual(indexSections(), ["needs", "goal", "resources", "cards", "agents", "prs", "tasks"]);
  assert.deepEqual(MACHINERY, ["agents", "prs", "tasks"], "Agents, PRs and Tasks are the deep dive");
  for (const s of indexSections()) assert.equal(startsOpen(s), !MACHINERY.includes(s), `${s} folds by default only when it is machinery`);
  assert.equal(indexSections.length, 0, "no surface picks its own order: the function takes no argument");
});

test("stackRows: a row per stack of two or more PRs and one per lone PR, the ones to fix first", () => {
  const s = (patch = {}) => snapshot({ state: "OPEN", ...patch });
  const prs = [pr({ key: "example/app#1", number: 1, stack: "Retries", snapshot: s({ state: "MERGED" }) }), pr({ key: "example/app#2", number: 2, stack: "Retries", parent: "example/app#1", snapshot: s({ failedChecks: ["unit"] }) }),
    pr({ key: "example/app#3", number: 3, stack: "Lone", snapshot: s() })];
  const rows = stackRows(prs);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.kind, "stack");
  assert.equal(rows[0]!.kind === "stack" && rows[0]!.words, "2 PRs · 1 to fix");
  assert.equal(rows[1]!.kind, "lone");
});

test("sectionSummary: a folded header keeps its count and its most urgent state in words", () => {
  const w = workspace({ prs: [pr({ snapshot: snapshot({ state: "OPEN", conflict: true }) })] });
  const ctx = { rows: [], needs: [], cards: [], resources: 0, permissions: 0, brief: false };
  assert.deepEqual(sectionSummary("prs", w, 0, ctx), { count: 1, state: "1 to fix", tone: "danger" });
  assert.deepEqual(sectionSummary("needs", w, 0, { ...ctx, permissions: 1 }), { count: 1, state: "a tool waits for your OK", tone: "warning" });
  assert.equal(sectionSummary("agents", w, 0, { ...ctx, rows: [{ agentId: w.mainAgentId, status: "running" }], subagents: { [w.mainAgentId]: { live: 8, all: 8 } } }).state, "1 working · 8 subagents");
});

test("224 one-needs-you-count: the section header, its folded summary, the header's words and the overview say one number", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  const w = workspace({ hold: "Paused while the release settles", prs: [pr({ snapshot: snapshot({ state: "OPEN", conflict: true }) })] });
  const items = needsYou(w, now);
  assert.ok(items.length >= 1, "the fixture has a Needs-you item");
  const extra = { permissions: 3, brief: true };
  const n = needsCount(items, extra);
  // One entry per index row: three tool asks are one row ("3 agents ask to run a tool").
  assert.equal(needsEntries(items, extra).length, n);
  assert.equal(n, items.length + 2);
  const ctx = { rows: [], cards: [], resources: 0, needs: items, ...extra };
  assert.equal(sectionSummary("needs", w, now, ctx).count, n, "section header and folded header");
  const words = headline(w, now, n).filter(p => p.tone === "warning").map(p => p.text);
  assert.deepEqual(words, [`${n} need${n === 1 ? "s" : ""} you`], "the header's status");
  // Without a count, the header reads as before (today's view is unchanged).
  assert.deepEqual(headline(w, now).filter(p => p.tone === "warning").map(p => p.text), [`${items.length} need${items.length === 1 ? "s" : ""} you`]);
});

test("queuedWords: a PR's queued repairs read in a few plain words, never the instruction the agent gets", () => {
  assert.equal(queuedWords([]), null);
  assert.equal(queuedWords([{ kind: "restack", sent: false }]), "Restack queued");
  assert.equal(queuedWords([{ kind: "conflict", sent: false }, { kind: "checks", sent: false }]), "Conflict fix and checks fix queued");
  assert.equal(queuedWords([{ kind: "review", sent: true }]), "Review fix with the agent");
  assert.equal(queuedWords([{ kind: "restack", sent: true }, { kind: "conflict", sent: false }]), "Restack with the agent · conflict fix queued");
  assert.equal(queuedWords([{ kind: "checks", sent: false }, { kind: "checks", sent: false }]), "Checks fix queued");
});

test("221 agents-as-a-tree: a \"N subagents\" row only folds; the reader keeps what it shows (the agent row above opens the chat)", () => {
  type O = { kind: string; id?: string };
  const same = (a: O, b: O) => a.kind === b.kind && a.id === b.id;
  const overview: O = { kind: "overview" }, q1: O = { kind: "need", id: "Q1" }, subs: O = { kind: "subagents", id: "main" };
  assert.deepEqual(readerFor(subs, q1, same, overview), q1, "folding the subagents keeps the open question in the reader");
  assert.deepEqual(readerFor(subs, null, same, overview), overview, "nothing open: the overview, never the main agent's chat");
  assert.deepEqual(readerFor({ kind: "agent", id: "main" }, q1, same, overview), { kind: "agent", id: "main" }, "the agent row opens the chat");
  assert.deepEqual(readerFor(q1, { kind: "need", id: "Q1", extra: 1 } as O, same, overview), { kind: "need", id: "Q1", extra: 1 }, "the row's own open page is kept");
  assert.deepEqual(readerFor(null, q1, same, overview), q1);
});

test("221 agents-as-a-tree: a click on the \"N subagents\" row leaves the highlight where it was; j/k can step onto it", () => {
  assert.deepEqual(rowSelect("subagents", "press"), { fold: true, select: false, read: false }, "a click (or Enter on it) only folds");
  assert.deepEqual(rowSelect("subagents", "step"), { fold: false, select: true, read: false }, "j/k lands on it without changing the reader");
  for (const how of ["press", "step"] as const) assert.deepEqual(rowSelect("agent", how), { fold: false, select: true, read: true }, "every other row selects and reads");
});

test("224 one-needs-you-count: a task counts as waiting on you only while Needs you lists its ask; answered, it is the agent's turn", async () => {
  const { askQuestion, developerAnswer, syncTaskQuestions } = await import("../server/questions");
  const { updateObligation } = await import("../server/obligations");
  const { summary } = await import("../shared/model");
  const { followUpObligations } = await import("../shared/follow-up");
  const { taskWaitsOnYou } = await import("../shared/view-r");
  const now = Date.parse("2026-12-01T12:00:00Z");
  const tasksSaid = (w: ReturnType<typeof workspace>) => {
    const items = needsYou(w, now);
    const extra = { permissions: 0, brief: null, questions: w.questions };
    const tasks = followUpObligations(w);
    const s = sectionSummary("tasks", w, now, { rows: [], cards: [], needs: items, ...extra, tasks });
    return { s, needs: needsCount(items, extra), waiting: tasks.filter(o => taskWaitsOnYou(o, needsEntries(items, extra), w.questions)).length };
  };
  const block = (w: ReturnType<typeof workspace>, ask: string) => updateObligation(w, { title: "Rename the export column", status: "blocked", evidence: "Migration drafted.", ask, caller: "main-agent" });
  // The server's own card for the task (no question asked first): open, then answered.
  const mirrored = workspace({ prs: [] });
  block(mirrored, "Keep the old column name for one release?");
  syncTaskQuestions(mirrored, now);
  assert.deepEqual(tasksSaid(mirrored), { s: { count: 1, state: "1 waiting on you", tone: "warning" }, needs: 1, waiting: 1 }, "open: the header and Needs you name the same one");
  developerAnswer(mirrored, mirrored.questions[0]!.id, "Yes, keep it one release.", undefined, "send", now);
  assert.deepEqual(tasksSaid(mirrored), { s: { count: 1, state: null, tone: "plain" }, needs: 0, waiting: 0 }, "answered: 0 waiting on you, nothing in Needs you");
  assert.notEqual(summary(mirrored, now).status, "needs-you", "the workspace's status agrees: the agent's move now");
  // A task covered by a question the agent asked first, then answered.
  const covered = workspace({ prs: [] });
  const q = askQuestion(covered, "main-agent", { title: "Export column name", question: "Keep the old export column name for one release?", options: [{ letter: "A", label: "Keep it" }, { letter: "B", label: "Rename now" }], recommend: "A" }, "work-around", now).question;
  block(covered, `${q.id}: keep the old column name?`);
  syncTaskQuestions(covered, now);
  assert.equal(tasksSaid(covered).waiting, 1);
  developerAnswer(covered, q.id, "A", undefined, "send", now);
  assert.deepEqual(tasksSaid(covered), { s: { count: 1, state: null, tone: "plain" }, needs: 0, waiting: 0 });
});

test("224 one-needs-you-count, 281: an unread answer to your own question is Home's update and the view's, from one selector, in no Needs-you count; read, in neither", async () => {
  const { buildHome } = await import("../shared/home");
  const { unreadAnswers } = await import("../shared/your-questions");
  const now = Date.parse("2026-12-05T10:00:00Z");
  const w = workspace({ id: "ws-quiet", prs: [] });
  const request = (readAt: string | null) => ({ id: "ctx-7f3e", workspaceId: w.id, agentId: null, cardKey: null, card: "", target: "agent", ask: "Why does the export batch at 500 rows?", via: "field",
    parentId: null, askedOf: w.mainAgentId, state: "answered", answer: "The warehouse API caps a page at 500.", error: null, askedAt: "2026-12-05T09:00:00Z", settledAt: "2026-12-05T09:03:00Z",
    deliveredAt: "2026-12-05T09:00:00Z", by: "developer", readAt, done: null, task: null }) as ContextRequest;
  const both = (requests: ContextRequest[]) => {
    const home = buildHome({ rows: [], tracked: [w], paseo: [], now, questions: requests }).groups.flatMap(g => g.items.map(s => ({ ...s, group: g.id }))).find(s => s.workspaceId === w.id);
    const entries = needsEntries(needsYou(w, now), { permissions: 0, brief: null, answers: requests });
    const u = updateEntry([], requests, now, entries);
    return { home: home?.group === "updates" ? home.word : null, view: u?.kind === "answer" ? [u.id] : [], count: needsCount(needsYou(w, now), { permissions: 0, brief: null, answers: requests }), selector: unreadAnswers(requests, w.id).map(r => r.id) };
  };
  assert.deepEqual(both([request(null)]), { home: "Answer", view: ["ctx-7f3e"], count: 0, selector: ["ctx-7f3e"] }, "unread: Home's Updates row and the view's update both have it; neither counts");
  assert.deepEqual(both([request("2026-12-05T09:30:00Z")]), { home: null, view: [], count: 0, selector: [] }, "read: in neither");
});

test("273 one-resources-section: pinned rows first, found ones behind one row, a detected spec only when nothing is pinned", () => {
  const at = (n: number) => `2026-01-0${n}T00:00:00.000Z`;
  const item = (key: string, origin: "registered" | "manual" | "spec" | "published" | "extracted", n: number, spec = false) => ({ key, origin, spec, firstSeen: at(n), lastSeen: at(n) });
  const doc = item("https://docs.example.com/plan", "registered", 2);
  const site = item("https://acme.example.com/", "manual", 3);
  const spec = item("https://claude.ai/artifact/spec-1", "spec", 4, true);
  const seen = item("ACME-12", "extracted", 5);
  const published = item("https://claude.ai/artifact/draft-2", "published", 6);
  // The spec an agent or the developer set is pinned, first; link_item and Add are pinned in the order they came.
  const set = resourceRows([seen, doc, published, site, spec], "agent");
  assert.deepEqual(set.pinned.map(i => i.key), [spec.key, doc.key, site.key]);
  assert.deepEqual(set.found.map(i => i.key), [published.key, seen.key], "found: newest first");
  assert.equal(set.detectedSpec, null);
  // A detected spec is found, not pinned, once anything is pinned.
  const detected = resourceRows([doc, spec, seen], "detected");
  assert.deepEqual(detected.pinned.map(i => i.key), [doc.key]);
  assert.ok(detected.found.includes(spec));
  // Nothing pinned: the detected spec is the one row, marked as detected.
  const alone = resourceRows([spec, seen, published], "detected");
  assert.deepEqual(alone.pinned, [spec]); assert.equal(alone.detectedSpec, spec);
  assert.deepEqual(alone.found.map(i => i.key), [published.key, seen.key]);
  // As many as there are: nothing caps the pinned list here (the tab's index folds past 5, capRows).
  const many = Array.from({ length: 9 }, (_, n) => item(`https://docs.example.com/${n}`, "registered", 1));
  assert.equal(resourceRows(many, null).pinned.length, 9);
  assert.deepEqual(resourceRows([], null), { pinned: [], found: [], detectedSpec: null });
  assert.equal(foundWords(3, 2), "3 more found"); assert.equal(foundWords(1, 0), "1 found");
});

test("281/282 the view's update: a root agent's news flag (newest), a declared Done in the agent's words; an ask flag is never an update", () => {
  const now = Date.parse("2026-12-05T10:00:00Z");
  const flag = (agentId: string, reason: "finished" | "pr_merged" | "permission", at: string, brief: unknown = null) => ({ agentId, workspaceId: "w", needs: { reasons: [{ reason, at, detail: reason === "pr_merged" ? "#4 merged" : "Done", dedupeKey: reason }], since: at }, snooze: null, brief }) as never;
  const done = { kind: "done", source: "agent", state: "open", ask: "Nothing needed. Moved the cron to 02:00" };
  const u = updateEntry([flag("a", "pr_merged", "2026-12-05T09:00:00Z"), flag("b", "finished", "2026-12-05T09:40:00Z", done)], [], now, []);
  assert.deepEqual(u, { kind: "agent", agentId: "b", key: "finished", line: "Moved the cron to 02:00", done: true, at: "2026-12-05T09:40:00Z" });
  assert.equal(updateEntry([flag("p", "permission", "2026-12-05T09:50:00Z")], [], now, []), null);
});

test("281 the view's heading: 'Needs you N' over asks; an update alone titles the block 'Updates', muted and uncounted, never 'Needs you 0'; both: an 'Updates' label under the asks", async () => {
  assert.deepEqual(needsHeading(0, 1), { title: "Updates", count: null, updatesLabel: false });
  assert.deepEqual(needsHeading(2, 1), { title: "Needs you", count: 2, updatesLabel: true });
  assert.deepEqual(needsHeading(2, 0), { title: "Needs you", count: 2, updatesLabel: false });
  assert.deepEqual(needsHeading(0, 0), { title: "Needs you", count: null, updatesLabel: false });
  assert.equal(isUpdateRow({ key: "update:agent:a1" }), true); assert.equal(isUpdateRow({ key: "need:q1" }), false);
  // Both places that head the block (the tab's index section and the side panel's fill) read the helper, and neither
  // counts the update row as an ask.
  const src = await readFile(new URL("../client/view-r.tsx", import.meta.url), "utf8");
  assert.equal(src.match(/needsHeading\(/g)?.length, 2);
  assert.match(src, /const asks = all\.filter\(r => !quietNeedsRow\(r\) && !isUpdateRow\(r\)\)/);
});

test("news-is-not-an-ask (281): the reader walks the asks and counts an update apart", () => {
  // 2026-12-06 render: the one ask left (already gone); the reader stepped onto the workspace's update and its bar
  // read "Needs you · 1 of 1" over a block titled Updates.
  const r = (key: string, kind = "need") => ({ key, section: "needs", open: { kind } });
  const ask = r("need:alert:a"), update = r("update:agent:main", "agent");
  assert.deepEqual(readerAsks([ask, update]).map(x => x.key), ["need:alert:a"]);
  assert.deepEqual(readerAsks([update]), [], "with no ask left, nothing takes the gone one's place");
  assert.deepEqual(readerPlace(update, [update]), { updates: true, at: 1, of: 1 }, "the update reads Updates · 1 of 1");
  assert.deepEqual(readerPlace(ask, [ask, update]), { updates: false, at: 1, of: 1 }, "the ask isn't counted with the update");
});

test("a-running-command-needs-nobody: the reader's place counts asks alone, and the Overview keeps the running card, last", () => {
  const runs = { key: "need:question:Q2", section: "needs", open: { kind: "need" }, quiet: true }, ask = { key: "need:question:Q1", section: "needs", open: { kind: "need" } };
  const folded = { key: "questions", section: "needs", open: { kind: "questions" } }, rows = [runs, ask, folded];
  assert.deepEqual(readerPlace(ask, rows), { updates: false, at: 1, of: 1 }, "never 1 of 2");
  assert.deepEqual(readerPlace(runs, rows), { updates: false, at: 0, of: 1 }, "a running card has no place among them");
  assert.deepEqual(readerAsks(rows).map(r => r.key), [ask.key]);
  assert.deepEqual(boardAsks(rows).map(r => r.key), [ask.key, runs.key]);
});
