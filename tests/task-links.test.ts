import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { updateObligation } from "../server/obligations";
import { ATTEMPTS_MAX, RETRY_ITEMS, TaskLinker, PENDING_MS } from "../server/task-links";
import { attachableTools, availableTools } from "../server/native-tools";
import { compact, ROLE_TOOLS } from "../server/mcp.mjs";
import { featureById, featureOn } from "../shared/features.mjs";
import { parseAgentSettings } from "../shared/agent-settings";
import { briefTask, firstPrompt, linkOf, linkPossible, linkTask, linkedUpdate, openLink, openTaskIds, TASK_LINK_KEY, type TaskRef } from "../shared/task-links";
import { handoffBrief, namesAnyTask, unlinkedHandoff } from "../shared/turn-checks.mjs";
import { unlinkedBriefLine } from "../shared/agent-text.mjs";
import type { Workspace } from "../shared/model";
import { clock, workspace } from "./fixtures";

/**
 * Invariant `a-hand-off-carries-its-task` (docs/coordination.md, Hand-offs link themselves). 2026-12-16: of the open
 * hand-offs checked by hand, the only link from a task to the agent building it was an agent id typed into evidence, so
 * nothing could tell a task whose builder had stopped from one still moving, and builders couldn't register their own
 * PRs (roots only). A new agent whose first prompt names an open task's id is now linked to it: the task lists it in
 * workspace_status, and the agent (not a root agent) may call register_pr and update_obligation for that task only.
 * A brief that names none of the caller's open tasks gets one line from the hook. The Hand-offs link their task
 * switch turns all of it off.
 */
const at = new Date(clock).toISOString();
const tracked = () => {
  const w = workspace({ id: "ws-main", obligations: [] });
  const a = updateObligation(w, { title: "Wire the export button", status: "working", workingAgentId: "coord-7", now: clock });
  const b = updateObligation(w, { title: "Recheck the import limits", status: "waiting", now: clock });
  return { w, a, b };
};
const short = (id: string) => id.slice(0, 8);

function linker(workspaces: Workspace[], prompt: string | null | unknown[], on = true, parents: Record<string, string> = {}) {
  const reads: string[] = []; const tags: Array<[string, TaskRef]> = [];
  let now = clock;
  const l = new TaskLinker({
    enabled: async () => on,
    state: async () => ({ workspaces }),
    tail: async (id, limit) => { reads.push(id); if (Array.isArray(prompt)) return { items: prompt.slice(-limit), start: prompt.length < limit }; return { items: prompt === null ? [] : [{ type: "assistant_message", text: "earlier" }, { type: "user_message", text: prompt }], start: true }; },
    workspaceOf: id => parents[id] ?? null,
    link: async (ref, agent) => linkTask(workspaces.find(w => w.id === ref.workspaceId)!, ref.taskId, agent, at),
    tag: async (id, ref) => { tags.push([id, ref]); },
    now: () => now,
  });
  return { l, reads, tags, later: (ms: number) => { now += ms; } };
}

test("a-hand-off-carries-its-task: a child whose first prompt names an open task's 8-character id is linked to it", async () => {
  const { w, a } = tracked();
  const f = linker([w], `Task ${short(a.id)}: build the export button. Report back when green.`);
  f.l.created({ id: "child-1", parentAgentId: "main-agent", workspaceId: "ws-main", title: "Export builder" });
  const ref = await f.l.firstTurn("child-1");
  assert.deepEqual(ref, { workspaceId: "ws-main", taskId: a.id });
  assert.deepEqual(a.linked, [{ agentId: "child-1", title: "Export builder", at }]);
  assert.deepEqual(f.tags, [["child-1", { workspaceId: "ws-main", taskId: a.id }]], "the agent's metadata says it too");
  assert.equal(TASK_LINK_KEY, "follow-up.task");
  assert.deepEqual(linkOf({ workspaces: [w] }, "child-1"), { workspaceId: "ws-main", taskId: a.id, at });
  // Only the first turn reads, once.
  assert.equal(await f.l.firstTurn("child-1"), null);
  assert.deepEqual(f.reads, ["child-1"]);
});

const note = (text: string, event = "message") => ({ type: "tool_call", name: "agent_message", callId: "paseo-agent-message:m1", status: "completed", agentMessage: { event, sender: { id: "main-agent", title: "Main" }, text } });

test("a-hand-off-carries-its-task: a brief written by another agent links like a typed one", async () => {
  // Paseo keeps create_agent's prompt as an agent note, not a user message: no such agent was ever linked (2026-12-22).
  assert.equal(firstPrompt([note("helper-2 finished", "finished"), note("Build it"), { type: "user_message", text: "later" }]), "Build it");
  assert.equal(firstPrompt([{ type: "user_message", text: "Typed" }, note("later")]), "Typed");
  assert.equal(firstPrompt([{ type: "tool_call", name: "shell", detail: { text: "no brief" } }]), null);
  const { w, a } = tracked();
  const f = linker([w], [note(`Task ${short(a.id)}: build the export button.`)]);
  f.l.created({ id: "child-1", parentAgentId: "main-agent", workspaceId: "ws-main", title: "Export builder" });
  assert.deepEqual(await f.l.firstTurn("child-1"), { workspaceId: "ws-main", taskId: a.id });
});

test("a-hand-off-carries-its-task: a brief that isn't in the timeline at the turn's start links later, and a helper agent never does", async () => {
  const { w, a } = tracked();
  const items: unknown[] = [];
  const f = linker([w], items);
  const child = { id: "child-1", parentAgentId: "main-agent", workspaceId: "ws-main", title: null };
  f.l.created(child);
  assert.equal(await f.l.firstTurn("child-1"), null, "nothing to read yet");
  items.push(note(`Task ${short(a.id)}`), ...Array.from({ length: 20 }, () => ({ type: "tool_call", name: "shell" })));
  assert.equal((await f.l.firstTurn("child-1"))?.taskId, a.id);
  assert.equal(await f.l.firstTurn("child-1"), null); assert.equal(f.reads.length, 2, "known: read no more");
  // A turn too long to reach back to its brief, and one that never shows it, are left unlinked after a bounded number of reads.
  const long = linker([w], Array.from({ length: RETRY_ITEMS }, () => ({ type: "tool_call", name: "shell" })));
  long.l.created({ ...child, id: "child-2" }); await long.l.firstTurn("child-2"); await long.l.firstTurn("child-2"); await long.l.firstTurn("child-2");
  assert.equal(long.reads.length, 2);
  const mute = linker([w], []); mute.l.created({ ...child, id: "child-3" });
  for (let i = 0; i < ATTEMPTS_MAX + 3; i++) await mute.l.firstTurn("child-3");
  assert.equal(mute.reads.length, ATTEMPTS_MAX); assert.equal(mute.l.waiting, 0);
  // The turn can start before Paseo says whether the agent is a helper: the answer is waited for.
  const helper = linker([w], [note(`Task ${short(a.id)}`)]);
  helper.l.created({ ...child, id: "child-4", background: Promise.resolve(true) });
  assert.equal(await helper.l.firstTurn("child-4"), null); assert.deepEqual(helper.reads, []);
});

test("a-hand-off-carries-its-task: full ids, a coordinator's own task elsewhere, and independent hand-offs", () => {
  const { w, a, b } = tracked();
  const other = workspace({ id: "ws-docs", mainAgentId: "coord-7", obligations: [] });
  const docs = updateObligation(other, { title: "Proofread the guide", status: "pending", now: clock });
  const all = [w, other];
  // The full id, anywhere in the brief; the first id named wins.
  assert.equal(briefTask(`Context: ${b.id}. Then ${short(a.id)}.`, all, { parentAgentId: "main-agent", workspaceIds: ["ws-main"] })?.taskId, b.id);
  // A coordinator in another workspace briefs a builder with a task it owns (workingAgentId) in the main workspace.
  assert.deepEqual(briefTask(`Build ${short(a.id)}`, all, { parentAgentId: "coord-7", workspaceIds: ["ws-docs"] }), { workspaceId: "ws-main", taskId: a.id });
  // A parent's brief never links a task of an unrelated workspace it doesn't own.
  assert.equal(briefTask(`Look at ${short(docs.id)}`, all, { parentAgentId: "main-agent", workspaceIds: ["ws-main"] }), null);
  // No parent (made independent on purpose): any tracked workspace's open task, when the id names exactly one.
  assert.deepEqual(briefTask(`Look at ${short(docs.id)}`, all, { parentAgentId: null, workspaceIds: ["ws-elsewhere"] }), { workspaceId: "ws-docs", taskId: docs.id });
  // Not an id: a longer hex word (a commit sha) or part of a word.
  assert.equal(briefTask(`at ${a.id.slice(0, 8)}ff9 and x${short(a.id)}`, all, { parentAgentId: "main-agent", workspaceIds: ["ws-main"] }), null);
});

test("a-hand-off-carries-its-task: no link without an open task named, with the switch off, or for a late first turn", async () => {
  const { w, a } = tracked();
  updateObligation(w, { id: a.id, status: "done", evidence: "Merged and verified", now: clock });
  const closed = linker([w], `Task ${short(a.id)}`);
  closed.l.created({ id: "c1", parentAgentId: "main-agent", workspaceId: "ws-main", title: null });
  assert.equal(await closed.l.firstTurn("c1"), null, "a finished task links nobody");
  const { w: w2, a: a2 } = tracked();
  const none = linker([w2], "Refactor the parser; no task here.");
  none.l.created({ id: "c2", parentAgentId: "main-agent", workspaceId: "ws-main", title: null });
  assert.equal(await none.l.firstTurn("c2"), null);
  const off = linker([w2], `Task ${short(a2.id)}`, false);
  off.l.created({ id: "c3", parentAgentId: "main-agent", workspaceId: "ws-main", title: null });
  assert.equal(await off.l.firstTurn("c3"), null);
  assert.deepEqual(off.reads, [], "off reads no timeline");
  const late = linker([w2], `Task ${short(a2.id)}`);
  late.l.created({ id: "c4", parentAgentId: "main-agent", workspaceId: "ws-main", title: null });
  late.later(PENDING_MS + 1);
  assert.equal(await late.l.firstTurn("c4"), null);
  assert.equal(a2.linked, undefined);
  // An agent Follow-up never saw created (a resumed one) reads nothing.
  assert.equal(await late.l.firstTurn("someone-else"), null);
  assert.deepEqual(late.reads, []);
});

test("a-hand-off-carries-its-task: workspace_status lists each task's linked agents", () => {
  const { w, a } = tracked();
  linkTask(w, a.id, { id: "child-1", title: "Export builder" }, at);
  assert.equal(linkTask(w, a.id, { id: "child-1", title: "Export builder" }, at), false, "linked once");
  const view = compact("workspace_status", {}, w) as { obligations: Array<{ id: string; linked?: unknown }> };
  assert.deepEqual(view.obligations.find(o => o.id === a.id)?.linked, [{ agentId: "child-1", title: "Export builder", at }]);
});

test("a-hand-off-carries-its-task: a linked non-root agent lists and may call only register_pr and update_obligation", () => {
  assert.deepEqual(ROLE_TOOLS.linked.tools, ["register_pr", "update_obligation"]);
  const flags = { recovery: false, brief: false, root: false, overseer: false, linked: true };
  assert.deepEqual(attachableTools(flags).map(t => t[0]), ["register_pr", "update_obligation"]);
  assert.deepEqual(availableTools(flags, { role: null, inbox: true, linked: true }).map(t => t[0]), ["register_pr", "update_obligation"]);
  assert.deepEqual(availableTools(flags, { role: null, inbox: true, linked: false }), [], "not linked (yet, or the switch is off): nothing callable");
  // Paseo opens the session before the first prompt: the tools come with the chance of a link.
  const { w, a } = tracked();
  assert.equal(linkPossible({ workspaces: [w] }, "new-child", "ws-main", "main-agent"), true);
  assert.equal(linkPossible({ workspaces: [w] }, "new-child", "ws-quiet", "coord-7"), true, "its parent owns an open task");
  assert.equal(linkPossible({ workspaces: [w] }, "new-child", "ws-quiet", "main-agent"), false);
  updateObligation(w, { id: a.id, status: "waived", evidence: "Dropped", now: clock });
  linkTask(w, w.obligations[1].id, { id: "child-2", title: null }, at);
  assert.deepEqual(openLink({ workspaces: [w] }, "child-2"), { workspaceId: "ws-main", taskId: w.obligations[1].id });
  updateObligation(w, { id: w.obligations[1].id, status: "done", evidence: "Checked the limits", now: clock });
  assert.equal(openLink({ workspaces: [w] }, "child-2"), null, "a closed task's link acts on nothing");
});

test("a-hand-off-carries-its-task: a linked update touches only its own task and keeps the recorded owner", () => {
  const { w, a, b } = tracked();
  const ok = linkedUpdate({ id: short(a.id), status: "working" as const, evidence: "Draft PR open" }, a, id => a.id.startsWith(id));
  assert.equal(ok.id, a.id);
  assert.equal(ok.workingAgentId, "coord-7", "the coordinator stays the owner; the link says who builds");
  updateObligation(w, { ...ok, caller: "child-1" });
  assert.equal(a.workingAgentId, "coord-7");
  assert.throws(() => linkedUpdate<{ id?: string; status: "working"; title: string }>({ status: "working", title: "Something new" }, a, () => false), new RegExp(`only the task your brief named: ${short(a.id)}`));
  assert.throws(() => linkedUpdate<{ id?: string; status: "done" }>({ id: b.id, status: "done" }, a, id => id === a.id), /update_obligation \{id:/);
});

test("a-hand-off-carries-its-task: the hook says one line for a brief that names none of the caller's open tasks", () => {
  const { w, a } = tracked();
  const tasks = openTaskIds([w]);
  assert.deepEqual(tasks, { "ws-main": w.obligations.map(o => short(o.id)) });
  const create = "mcp__paseo__create_agent";
  assert.equal(handoffBrief(create, { initialPrompt: "Do X" }), "Do X");
  assert.equal(handoffBrief("Bash", { command: "paseo run --mode bypassPermissions 'Do X'" }), "paseo run --mode bypassPermissions 'Do X'");
  assert.equal(handoffBrief("Bash", { command: "paseo ls" }), null);
  assert.equal(unlinkedHandoff(create, { initialPrompt: "Build the export button" }, tasks, "ws-main", []), true);
  assert.equal(unlinkedHandoff(create, { initialPrompt: `Build ${short(a.id)}` }, tasks, "ws-main", []), false);
  assert.equal(unlinkedHandoff(create, { initialPrompt: `Build ${a.id}` }, tasks, "ws-main", []), false);
  assert.equal(unlinkedHandoff("Bash", { command: "paseo run 'Build it'" }, tasks, "ws-main", []), true);
  // A coordinator outside the workspace: the tasks handed to it count.
  assert.equal(unlinkedHandoff(create, { initialPrompt: `Build ${short(a.id)}` }, tasks, null, [{ id: a.id }]), false);
  assert.equal(unlinkedHandoff(create, { initialPrompt: "Build it" }, tasks, null, []), false, "no open tasks of its own: nothing to name");
  assert.equal(unlinkedHandoff(create, { initialPrompt: "Build it" }, undefined, "ws-main", []), false, "switch off: scopes.json has no tasks");
  assert.equal(unlinkedHandoff("Read", { file_path: "x" }, tasks, "ws-main", []), false);
  assert.equal(namesAnyTask("nothing", []), false);
  assert.match(unlinkedBriefLine, /^No task id in this brief/);
});

test("a-hand-off-carries-its-task: one switch, on by default, covers the link, the tools and the line", () => {
  const f = featureById("task-links")!;
  assert.equal(f.store, "agents"); assert.equal(f.field, "enable_task_links"); assert.equal(f.default, true);
  assert.deepEqual(f.gates.map((g: { id: string }) => g.id).sort(), ["task-links:line", "task-links:link", "task-links:tools"]);
  assert.equal(featureOn("task-links", {}), true);
  assert.equal(featureOn("task-links", { enable_task_links: false }), false);
  assert.equal(parseAgentSettings({ version: 1, roles: {}, enable_task_links: false }).file.enable_task_links, false);
});

test("a-hand-off-carries-its-task: the worker wires the link, the tools and the linked calls", async () => {
  const source = await readFile(new URL("../index.server.ts", import.meta.url), "utf8");
  const handler = (rpcName: string) => source.slice(source.indexOf(`handle(rpc.${rpcName},`), source.indexOf("handle(rpc.", source.indexOf(`handle(rpc.${rpcName},`) + 10));
  // update_obligation goes through taskCaller (a-task-s-agent-updates-its-task, tests/task-owner-writes.test.ts).
  for (const [name, caller, recheck] of [["registerPrRpc", /const link = caller && registerTasks\([^\n]*\);/, /link \? registerWorkspace\(state, agentId, caller!, registered\)/], ["obligationRpc", /const link = await taskCaller\(agentId, input\.id, paseo\);/, /link \? taskWorkspace\(state, agentId, link\)/]] as const) {
    const body = handler(name);
    assert.match(body, new RegExp(`${caller.source}\\s*const workspaceId = link \\? link\\.workspaceId : await callerWorkspaceId\\(agentId, paseo\\);`), `${name}: a linked caller never takes the root path (no recovery hand-off, no contributor claim)`);
    assert.match(body, recheck, `${name}: the write re-checks the link inside the mutation`);
  }
  assert.match(handler("obligationRpc"), /linkedUpdate\(/);
  assert.match(source, /server\.on\("agent\.created", async \(event, \{ paseo \}\) => \{ const background = [^;\n]*; taskLinks\.created\(/, "remembered before anything is awaited");
  assert.match(source, /server\.on\("agent\.turn_ended"[^\n]*taskLinks\.firstTurn\(/);
  assert.match(source, /const live = async [^\n]*\{ await taskLinks\.firstTurn\(agentId\)/, "an agent's first tool call links it when the start couldn't");
  assert.match(source, /server\.on\("agent\.turn_started"[^\n]*taskLinks\.firstTurn\(/);
  assert.match(source, /if \(!root\) return [^\n]*linkPossible\([^\n]*withTools\(request, false, null, false, false, true\)/);
});
