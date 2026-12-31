import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { updateObligation } from "../server/obligations";
import * as links from "../shared/task-links";
import { linkPossible, linkTask, linkedUpdate } from "../shared/task-links";
import { workspace, clock } from "./fixtures";

/**
 * Invariant `a-task-s-agent-updates-its-task` (docs/coordination.md). 2026-12-17: agents named on a task couldn't update
 * it, so every status change went through the root agent (12 of its 14 turns in one hour). The task's working agent, or
 * any agent it started (at any depth), may now update that one task's status, evidence, recheck, afterPrs, dependencyStage, trigger and waitsFor, and
 * nothing else: never create, reassign or waive. Each such write is audited on the task with the caller.
 */
const tracked = () => {
  const w = workspace({ id: "ws-alpha", mainAgentId: "main-alpha", obligations: [] });
  const owned = updateObligation(w, { title: "Ship the export button", status: "working", workingAgentId: "builder-9", now: clock });
  const other = updateObligation(w, { title: "Check the import limits", status: "pending", now: clock });
  return { w, owned, other };
};
const short = (id: string) => id.slice(0, 8);
type Writer = (state: { workspaces: unknown[] }, agentId: string, owners: readonly string[], id: string | undefined) => { workspaceId: string; taskId: string; via: string } | null;
const writerTask = () => (links as unknown as { writerTask?: Writer }).writerTask;

test("a-task-s-agent-updates-its-task: the working agent and its descendants find their task by id; nobody else does", () => {
  const { w, owned, other } = tracked();
  const find = writerTask();
  assert.ok(find, "shared/task-links.ts exports writerTask");
  const state = { workspaces: [w] };
  assert.deepEqual(find(state, "builder-9", ["builder-9"], short(owned.id)), { workspaceId: "ws-alpha", taskId: owned.id, via: "owner" });
  assert.deepEqual(find(state, "helper-3", ["helper-3", "sub-2", "builder-9"], owned.id), { workspaceId: "ws-alpha", taskId: owned.id, via: "owner" }, "a grandchild of the owner");
  assert.equal(find(state, "builder-9", ["builder-9"], short(other.id)), null, "a task it doesn't own");
  assert.equal(find(state, "stranger-1", ["stranger-1"], short(owned.id)), null, "an unrelated agent");
  assert.equal(find(state, "builder-9", ["builder-9"], undefined), null, "no id: no task (never a create)");
  // A linked agent (#977) keeps its link through the same lookup.
  linkTask(w, other.id, { id: "child-4", title: null }, new Date(clock).toISOString());
  assert.deepEqual(find(state, "child-4", [], short(other.id)), { workspaceId: "ws-alpha", taskId: other.id, via: "linked" });
  updateObligation(w, { id: owned.id, status: "done", evidence: "Merged", now: clock });
  assert.equal(find(state, "builder-9", ["builder-9"], short(owned.id)), null, "a finished task takes no more writes");
});

test("a-task-s-agent-updates-its-task: such a write may set status, evidence, recheck, afterPrs, dependencyStage, trigger and waitsFor only; never create, reassign or waive", () => {
  const { owned } = tracked();
  const match = (id: string) => owned.id.startsWith(id);
  const ok = linkedUpdate({ id: short(owned.id), status: "waiting" as const, evidence: "Waits on review", recheck: "2026-01-05", afterPrs: [] as string[] }, owned, match, "owner");
  assert.equal(ok.id, owned.id);
  assert.equal(ok.workingAgentId, "builder-9", "the owner stays");
  // working-means-something-is-moving: the outside wait the task's agent names is part of the narrow write.
  assert.equal(linkedUpdate({ id: short(owned.id), status: "waiting" as const, evidence: "Waits on upstream", waitsFor: "https://github.com/acme/engine/issues/41" }, owned, match, "owner").waitsFor, "https://github.com/acme/engine/issues/41");
  assert.throws(() => linkedUpdate({ id: short(owned.id), status: "waived" as const, evidence: "Not needed" }, owned, match, "owner"), /can't waive/);
  assert.throws(() => linkedUpdate({ id: short(owned.id), status: "working" as const, workingAgentId: "someone-else" }, owned, match, "owner"), /can't reassign/);
  assert.throws(() => linkedUpdate({ id: short(owned.id), status: "working" as const, title: "A new title" }, owned, match, "owner"), /only status, evidence, recheck, afterPrs, dependencyStage, trigger and waitsFor/);
  assert.throws(() => linkedUpdate({ status: "working" as const, title: "Something new" }, owned, () => false, "owner"), /update_obligation \{id:/);
});

test("a-task-s-agent-updates-its-task: the working agent's session gets update_obligation", () => {
  const { w } = tracked();
  // An agent outside the workspace with no parent, named as a task's working agent.
  assert.equal(linkPossible({ workspaces: [w] }, "builder-9", "ws-elsewhere", null, ["builder-9"]), true);
  assert.equal(linkPossible({ workspaces: [w] }, "helper-3", "ws-elsewhere", "sub-2", ["helper-3", "sub-2", "builder-9"]), true, "a grandchild of the owner");
  assert.equal(linkPossible({ workspaces: [w] }, "stranger-1", "ws-elsewhere", null, ["stranger-1"]), false);
});

test("a-task-s-agent-updates-its-task: the worker writes through writerTask, re-checks it inside the write and audits the caller", async () => {
  const source = await readFile(new URL("../index.server.ts", import.meta.url), "utf8");
  const start = source.indexOf("handle(rpc.obligationRpc,");
  const body = source.slice(start, source.indexOf("handle(rpc.", start + 10));
  assert.match(body, /const link = await taskCaller\(agentId, input\.id, paseo\);/);
  assert.match(body, /link \? taskWorkspace\(state, agentId, link\)/);
  assert.match(body, /auditTask\(/);
  // The root guard elsewhere is untouched: agent_act still refuses non-root agents, through the one guard it calls.
  const act = source.indexOf("handle(rpc.agentActRpc,");
  assert.ok(act > 0, "index.server.ts handles agent_act");
  assert.match(source.slice(act, source.indexOf("handle(rpc.", act + 10)), /await mayAct\(tool, agent,/);
  assert.match(source, /import \{ mayAct \} from "\.\/server\/may-act";/);
  const guard = await readFile(new URL("../server/may-act.ts", import.meta.url), "utf8");
  assert.match(guard, /if \(!await isWorkspaceRoot\(agent, find\)\) throw new Error\("Follow-up's action tools are for root agents\. Ask your parent agent\."\);/);
});

test("a-task-s-agent-updates-its-task: the audit keeps the caller, how it may write, the status and when", () => {
  const { owned } = tracked();
  const audit = (links as unknown as { auditTask?: (o: typeof owned, e: { agentId: string; via: "owner" | "linked"; at: string }) => void }).auditTask;
  assert.ok(audit, "shared/task-links.ts exports auditTask");
  for (let i = 0; i < 30; i++) audit(owned, { agentId: `helper-${i}`, via: "owner", at: new Date(clock + i).toISOString() });
  assert.equal(owned.audit?.length, links.TASK_AUDIT_MAX, "bounded");
  assert.deepEqual(owned.audit?.at(-1), { agentId: "helper-29", via: "owner", status: "working", at: new Date(clock + 29).toISOString() });
});

/**
 * Coordinator review of #1041: the ancestry ran up through the root agent, which is often a task's working agent, so
 * nearly every agent matched the root's tasks. The chain now stops below the first root agent and leaves it out: only a
 * non-root working agent and its descendants qualify, and a root's task stays the root's.
 */
type OwnerChain = (agentId: string, lookup: (id: string) => Promise<{ parent: string | null; root: boolean } | null>) => Promise<string[]>;
const ownerChain = () => (links as unknown as { ownerChain?: OwnerChain }).ownerChain;
type Refusal = (state: { workspaces: unknown[] }, agentId: string, owners: readonly string[], id: string) => string | null;
const writerRefusal = () => (links as unknown as { writerRefusal?: Refusal }).writerRefusal;
const tree = (): Record<string, { parent: string | null; root: boolean }> => ({
  "main-alpha": { parent: null, root: true },
  "sub-2": { parent: "main-alpha", root: false },
  "builder-5": { parent: "sub-2", root: false },
  "coord-2": { parent: "main-alpha", root: false },
  "builder-6": { parent: "coord-2", root: false },
});
const rooted = () => {
  const w = workspace({ id: "ws-alpha", mainAgentId: "main-alpha", obligations: [] });
  const rootTask = updateObligation(w, { title: "Plan the release", status: "working", workingAgentId: "main-alpha", now: clock });
  const coordTask = updateObligation(w, { title: "Polish the settings page", status: "working", workingAgentId: "coord-2", now: clock });
  const mine = updateObligation(w, { title: "Fix the date picker", status: "pending", now: clock });
  return { w, rootTask, coordTask, mine };
};

test("a-task-s-agent-updates-its-task: a builder under the root can't update the root's task, and the refusal names the call that works", async () => {
  const chainOf = ownerChain(); const refuse = writerRefusal();
  assert.ok(chainOf && refuse, "shared/task-links.ts exports ownerChain and writerRefusal");
  const { w, rootTask, mine } = rooted();
  const t = tree();
  const owners = await chainOf("builder-5", async id => t[id] ?? null);
  assert.deepEqual(owners, ["builder-5", "sub-2"], "the chain stops below the root and leaves it out");
  assert.equal(await chainOf("main-alpha", async id => t[id] ?? null).then(c => c.length), 0, "a root has no owner chain");
  assert.equal(await chainOf("ghost-1", async () => null).then(c => c.length), 0, "an unknown agent has none");
  const state = { workspaces: [w] };
  assert.equal(writerTask()!(state, "builder-5", owners, short(rootTask.id)), null);
  // Linked to its own task: the refusal names that call.
  linkTask(w, mine.id, { id: "builder-5", title: null }, new Date(clock).toISOString());
  assert.match(refuse(state, "builder-5", owners, short(rootTask.id)) ?? "", new RegExp(`update_obligation \\{id: "${short(mine.id)}"`));
  // Nothing of its own: report to the agent that started it.
  assert.match(refuse(state, "builder-9", ["builder-9", "sub-2"], short(rootTask.id)) ?? "", /agent that started you \(sub-2\)/);
  assert.equal(refuse(state, "builder-5", owners, "deadbeef"), null, "an id that names no open task takes the usual path");
});

test("a-task-s-agent-updates-its-task: a builder gets no linked tools from the root's tasks alone", async () => {
  const { w } = rooted();
  w.obligations = w.obligations.filter(o => o.workingAgentId === "main-alpha");
  const t = tree();
  const owners = await ownerChain()!("builder-5", async id => t[id] ?? null);
  assert.equal(links.ownsOpenTask({ workspaces: [w] }, owners), false);
  assert.equal(linkPossible({ workspaces: [w] }, "builder-5", "ws-elsewhere", "sub-2", owners), false);
});

test("a-task-s-agent-updates-its-task: a coordinator below the root keeps its task writable by its builder", async () => {
  const { w, coordTask } = rooted();
  const t = tree();
  const owners = await ownerChain()!("builder-6", async id => t[id] ?? null);
  assert.deepEqual(owners, ["builder-6", "coord-2"]);
  assert.deepEqual(writerTask()!({ workspaces: [w] }, "builder-6", owners, short(coordTask.id)), { workspaceId: "ws-alpha", taskId: coordTask.id, via: "owner" });
  assert.equal(links.ownsOpenTask({ workspaces: [w] }, owners), true);
  assert.equal(linkPossible({ workspaces: [w] }, "builder-6", "ws-elsewhere", "coord-2", owners), true);
});

test("a-task-s-agent-updates-its-task: a non-root writer never blocks a task (only the root puts things in Needs you), and a refusal points at waiting", () => {
  const { w, owned, other } = tracked();
  linkTask(w, other.id, { id: "child-4", title: null }, new Date(clock).toISOString());
  for (const [task, via] of [[owned, "owner"], [other, "linked"]] as const) {
    const match = (id: string) => task.id.startsWith(id);
    assert.throws(() => linkedUpdate({ id: short(task.id), status: "blocked" as const, evidence: "Needs a call" }, task, match, via), /can't set status "blocked".*status "waiting" with evidence.*agent that started you/, via);
    assert.throws(() => linkedUpdate({ id: short(task.id), status: "waived" as const, evidence: "Not needed" }, task, match, via), (e: Error) => /status "waiting"/.test(e.message) && !/blocked/.test(e.message), via);
  }
});

/**
 * 2026-12-22: agents kept asking a main agent to register their PRs, because register_pr took only a linked
 * agent while update_obligation took the task's agent and those below it. Both now take the same agents; a PR another
 * task has stays that task's.
 */
const pr = (key: string, registeredAgentId?: string) => { const [repo, n] = key.split("#"); return { key, repo: repo!, number: Number(n), stack: "s", parent: null, disposition: null, snapshot: null, error: null, ...(registeredAgentId ? { registeredAgentId } : {}) }; };
test("a-task-s-agent-updates-its-task: a task's agent and those below it register its PRs, in the task's workspace", () => {
  const { w, owned, other } = tracked();
  const elsewhere = workspace({ id: "ws-beta", mainAgentId: "main-beta", obligations: [], prs: [] });
  const state = { workspaces: [elsewhere, w] };
  const at = { workspaceId: "ws-alpha", taskIds: [owned.id] };
  assert.deepEqual(links.registerTasks(state, "builder-9", ["builder-9"], "acme/app#7"), at);
  assert.deepEqual(links.registerTasks(state, "helper-3", ["helper-3", "sub-2", "builder-9"], "acme/app#7"), at, "a grandchild");
  assert.equal(links.registerTasks(state, "stranger-1", ["stranger-1"], "acme/app#7"), null);
  // Its own task before the coordinator's above it.
  linkTask(w, other.id, { id: "helper-3", title: null }, new Date(clock).toISOString());
  assert.deepEqual(links.registerTasks(state, "helper-3", ["helper-3", "builder-9"], "acme/app#7"), { workspaceId: "ws-alpha", taskIds: [other.id] });
  // Tasks in two workspaces: where the PR is, else the agent's own.
  const second = updateObligation(elsewhere, { title: "Ship the import button", status: "working", workingAgentId: "builder-9", now: clock });
  assert.equal(links.registerTasks(state, "builder-9", ["builder-9"], "acme/app#7", "ws-alpha")?.workspaceId, "ws-alpha");
  elsewhere.prs.push(pr("acme/app#7", "builder-9"));
  assert.deepEqual(links.registerTasks(state, "builder-9", ["builder-9"], "Acme/App#7", "ws-alpha"), { workspaceId: "ws-beta", taskIds: [second.id] });
  updateObligation(w, { id: owned.id, status: "done", evidence: "Merged", now: clock });
  updateObligation(elsewhere, { id: second.id, status: "done", evidence: "Merged", now: clock });
  assert.equal(links.registerTasks(state, "builder-9", ["builder-9"], "acme/app#7"), null, "a finished task registers nothing");
});

test("a-task-s-agent-updates-its-task: a task's agent never registers a PR another task has", () => {
  const { w, owned, other } = tracked();
  other.workingAgentId = "builder-4";
  w.prs = [];
  const state = { workspaces: [w] };
  const refusal = (key: string, agent = "builder-9", owners = [agent]) => links.prRefusal(state, agent, owners, { workspaceId: "ws-alpha", taskIds: [owned.id] }, key);
  assert.equal(refusal("acme/app#1"), null, "a PR nobody follows yet");
  w.prs.push(pr("acme/app#1", "builder-9"), pr("acme/app#2", "builder-4"), pr("acme/app#3"), pr("acme/app#4"), pr("acme/app#5", "helper-1"), pr("acme/app#6", "gone-1"));
  assert.equal(refusal("Acme/app#1"), null, "its own, again after a restack");
  assert.match(refusal("acme/app#2") ?? "", new RegExp(`belongs to task ${short(other.id)} "Check the import limits".*tell the agent that started you`), "registered by the other task's agent");
  // The main agent registered it: the task that lists it decides.
  owned.afterPrs = ["acme/app#3"]; other.afterPrs = ["acme/app#4"];
  assert.equal(refusal("acme/app#3"), null);
  assert.match(refusal("acme/app#4") ?? "", new RegExp(`belongs to task ${short(other.id)}`));
  owned.afterPrs = ["acme/app#2", "acme/app#4"];
  assert.match(refusal("acme/app#2") ?? "", /belongs to task/, "waiting on another task's PR doesn't make it yours");
  assert.match(refusal("acme/app#4") ?? "", /belongs to task/, "two tasks list it: the main agent's call");
  // An agent of the same task registered it: a replacement carries on.
  linkTask(w, owned.id, { id: "helper-1", title: null }, new Date(clock).toISOString());
  assert.equal(refusal("acme/app#5"), null);
  assert.match(refusal("acme/app#6", "builder-9", ["builder-9", "sub-2"]) ?? "", /registered by another agent \(gone-1\).*started you \(sub-2\)/);
  // The same PR in another followed workspace is still somebody's.
  const elsewhere = workspace({ id: "ws-beta", mainAgentId: "main-beta", obligations: [], prs: [pr("acme/app#9")] });
  assert.match(links.prRefusal({ workspaces: [w, elsewhere] }, "builder-9", ["builder-9"], { workspaceId: "ws-alpha", taskIds: [owned.id] }, "acme/app#9") ?? "", /another agent \(main-beta\)/);
});
