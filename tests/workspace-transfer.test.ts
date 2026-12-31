import { testStore, rm, fileTempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { Store } from "../server/store";
import { ScheduledTasks } from "../server/scheduled-tasks";
import { emptyLinkedFile, type LinkedItem } from "../shared/linked";
import { finishedTask } from "../shared/finished";
import { taskStatus } from "../shared/task-status";
import { bundleCounts, exportBundle, importLinks, importWorkspace, markMoved, parseBundle, WORKSPACE_BUNDLE_VERSION } from "../shared/workspace-transfer";
import { workspaceExportRpc, workspaceImportRpc, workspaceMovedRpc } from "../shared/contracts";
import { stateSchema, type Obligation, type State, type Workspace } from "../shared/model";
import { clock, pr, workspace } from "./fixtures";

// a-moved-workspace-keeps-its-follow-up-state. 2026-12-05 (harness, two daemons): Transfer's Move archived the source
// workspace and its timed task read "Didn't go out · the workspace was archived", while the destination host's
// Follow-up started with no tasks, linked items or PRs. The bundle moves them; a copy carries only the links.

const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const task = (id: string, patch: Partial<Obligation> = {}): Obligation => ({ id, title: `Task ${id}`, status: "pending", afterPrs: [], evidence: "", enable_follow_up: false, revision: 0, ...patch });
const link = (key: string): LinkedItem => ({ kind: "linear", key, url: `https://linear.app/acme/issue/${key}`, title: `Issue ${key}`, origin: "manual", by: "agent:main-agent", why: null, state: null, firstSeen: iso(clock), lastSeen: iso(clock), checkedAt: null } as never);
const source = (): Workspace => workspace({
  id: "ws-source", mainAgentId: "main-agent", contributorAgentIds: ["helper-agent", "gone-agent"], enable_auto_sends: true,
  prs: [{ ...pr(), registeredAgentId: "main-agent" }],
  obligations: [
    task("timed", { enable_follow_up: true, createdBy: "main-agent", workingAgentId: "helper-agent", trigger: { event: "at", delayDays: 0, at: iso(clock + 30 * MIN) } }),
    task("queued", { enable_follow_up: true, trigger: { event: "at", delayDays: 0, at: iso(clock - MIN), queuedAt: iso(clock - MIN) } }),
    task("plain", { createdBy: "gone-agent", note: "Tell support once it ships." }),
    task("done", { status: "done" }),
  ],
});
const links = () => ({ items: [link("ABC-123"), link("ABC-124")], excluded: [], candidates: [] });
const map = { "main-agent": "main-2", "helper-agent": "helper-2" };
const empty = (): State => stateSchema.parse({ version: 1, workspaces: [] });

test("a moved workspace's bundle round-trips: tasks, PRs, spec, links and tracking arrive, agent ids remapped", () => {
  const bundle = parseBundle(JSON.parse(JSON.stringify(exportBundle(source(), links(), "move", "acme"))));
  assert.deepEqual(bundleCounts(bundle), { tasks: 3, timed: 2, prs: 1, links: 2 });
  assert.equal(bundle.prs[0] && "snapshot" in bundle.prs[0], false, "the GitHub snapshot stays behind; the destination reads its own");
  const state = empty(), file = emptyLinkedFile();
  const result = importWorkspace(state, { workspaceId: "ws-dest", title: "Acme checkout", bundle, agentMap: map, now: clock });
  assert.deepEqual(result, { tasks: 4, prs: 1, tracked: true });
  assert.equal(importLinks(file, "ws-dest", bundle), 2);
  const w = stateSchema.parse(state).workspaces[0];
  assert.equal(w.id, "ws-dest"); assert.equal(w.mainAgentId, "main-2"); assert.equal(w.goal, source().goal);
  assert.deepEqual(w.contributorAgentIds, ["helper-2"], "an agent the map doesn't name is dropped");
  assert.equal(w.enable_tracking, true); assert.equal(w.enable_auto_sends, true);
  const byId = Object.fromEntries(w.obligations.map(o => [o.id, o]));
  assert.equal(byId.timed.workingAgentId, "helper-2"); assert.equal(byId.timed.createdBy, "main-2");
  assert.equal(byId.timed.trigger?.at, iso(clock + 30 * MIN), "a timed task keeps its time");
  assert.equal(byId.plain.createdBy, undefined); assert.equal(byId.plain.note, "Tell support once it ships.");
  assert.equal(byId.queued.trigger?.queuedAt, undefined, "queued but never sent on the source: it goes out here");
  assert.equal(w.prs[0].registeredAgentId, "main-2"); assert.equal(w.prs[0].snapshot, null);
  for (const [by, here] of [["helper-agent", "helper-2"], ["gone-agent", undefined]] as const) {
    const moved = empty(), from = source(); from.prs[0]!.openedBy = by;
    importWorkspace(moved, { workspaceId: "ws-dest", title: "Acme checkout", bundle: parseBundle(JSON.parse(JSON.stringify(exportBundle(from, links(), "move", "acme")))), agentMap: map, now: clock });
    assert.equal(moved.workspaces[0]!.prs[0]!.openedBy, here, "the agent that opened it moves along, when it is there");
  }
  assert.deepEqual(file.workspaces["ws-dest"].items.map(i => i.key), ["ABC-123", "ABC-124"]);
});

test("a copy carries the linked items only, so no task fires twice and no PR has two owners", () => {
  const bundle = exportBundle(source(), links(), "copy", "acme");
  assert.deepEqual(bundleCounts(bundle), { tasks: 0, timed: 0, prs: 0, links: 2 });
  const state = empty(), file = emptyLinkedFile();
  assert.deepEqual(importWorkspace(state, { workspaceId: "ws-dest", title: "Acme", bundle, agentMap: {}, now: clock }), { tasks: 0, prs: 0, tracked: false });
  assert.equal(state.workspaces.length, 0);
  assert.equal(importLinks(file, "ws-dest", bundle), 2);
});

test("an untracked workspace still carries its links; an import never merges into work the destination has", () => {
  const bundle = exportBundle(undefined, links(), "move", "acme");
  assert.equal(bundle.tasks.length, 0);
  assert.throws(() => importWorkspace(empty(), { workspaceId: "ws-dest", title: "Acme", bundle, agentMap: {}, now: clock }), /main agent didn't arrive/);
  const moved = exportBundle(source(), links(), "move", "acme");
  const state = empty();
  importWorkspace(state, { workspaceId: "ws-dest", title: "Acme", bundle: moved, agentMap: map, now: clock });
  assert.throws(() => importWorkspace(state, { workspaceId: "ws-dest", title: "Acme", bundle: moved, agentMap: map, now: clock }), /already has Follow-up tasks/, "twice adds nothing twice");
  const file = emptyLinkedFile();
  importLinks(file, "ws-dest", moved);
  assert.equal(importLinks(file, "ws-dest", moved), 0, "links it already has are skipped");
});

test("a bundle of another version is refused in words", () => {
  assert.throws(() => parseBundle({ version: WORKSPACE_BUNDLE_VERSION + 1 }), /reads workspace bundles of version 1, not 2/);
  assert.throws(() => parseBundle(null), /not undefined/);
});

test("a move marks the source's open tasks moved: finished here, named on the row, and the archive never says Didn't go out", async t => {
  const root = fileTempDir("follow-transfer-");
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = testStore(Store, root);
  await store.mutate(s => { s.workspaces.push(source()); });
  await store.mutateWorkspace("ws-source", w => { assert.equal(markMoved(w, "dev-box", clock), 3); });
  await store.mutateWorkspace("ws-source", w => { w.archived = true; });
  let now = clock + 60 * MIN;
  const scheduled = new ScheduledTasks({ snapshot: () => store.snapshot(), mutateWorkspace: (id, work) => store.mutateWorkspace(id, work), agent: async () => ({ status: "idle", archived: false, workspaceId: "ws-source" }), now: () => now });
  await scheduled.evaluate();
  assert.deepEqual(scheduled.fired, [], "a moved timed task doesn't fire on the source, even past its time");
  const w = (await store.snapshot()).workspaces[0];
  for (const o of w.obligations.filter(o => o.id !== "done")) {
    assert.equal(finishedTask(o), true);
    assert.equal(o.trigger?.notSent, undefined);
    assert.equal(taskStatus(o, w).text, "Moved to dev-box");
  }
  assert.equal(w.obligations.find(o => o.id === "done")!.movedTo, undefined, "a finished task stays as it was");
  assert.equal(exportBundle(w, links(), "move", "acme").tasks.length, 1, "a moved task isn't this host's to carry again");
});

test("the transfer RPCs are server-to-server contracts with versioned shapes", () => {
  assert.equal(workspaceExportRpc.name, "follow.workspace-export");
  assert.equal(workspaceImportRpc.name, "follow.workspace-import");
  assert.equal(workspaceMovedRpc.name, "follow.workspace-moved");
  assert.equal(workspaceExportRpc.output.parse({ bundle: exportBundle(source(), links(), "move", "acme"), counts: { tasks: 3, timed: 2, prs: 1, links: 2 } }).bundle.version, 1);
});
