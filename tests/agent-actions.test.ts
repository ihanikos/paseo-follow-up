import { callableTools, findActions } from "../server/mcp.mjs";
import { testStore, rm, tempDir } from "./support/store-temp-dir";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Store } from "../server/store";
import { PrActions } from "../server/pr-actions";
import { BrowserBridge } from "../server/browser-bridge";
import { AgentActions, controlWorkspace, type AgentActionDeps } from "../server/agent-actions";
import { classify, type Ledger } from "../server/inbox-classifier";
import type { InboxAction } from "../server/inbox";
import { pillState, withoutBriefQuestions } from "../shared/headline";
import type { NeedItem } from "../shared/attention";
import type { InboxRow } from "../shared/inbox";
import { snapshot, pr, workspace, clock } from "./fixtures";
import type { Snapshot, State } from "../shared/model";
import { interruptionHold } from "../shared/status";
import { hookEnv } from "./support/hook-env";

const reviewers = (patch = {}) => ({ author: "author", requested: [] as string[], teams: [] as string[], reviewed: [] as string[], complete: true, ...patch });
const row = (patch: Partial<InboxRow> & { agentId: string }): InboxRow => ({ workspaceId: "workspace", title: "Agent", workspaceTitle: "Migration rollout", multiRoot: false, status: "idle", delegatedFrom: null, resumesAt: null, lastActivityAt: null, needs: null, snooze: null, signedOffAt: null, ...patch } as InboxRow);
const READY = "READY_TO_MERGE";
const needs = { since: new Date(clock).toISOString(), reasons: [{ reason: "finished", detail: "Finished", at: new Date(clock).toISOString() }] } as any;

/** A real store and the real PrActions, with GitHub stubbed at its boundary. */
async function fixture(t: TestContext, prs = [pr({ snapshot: snapshot({ reviewers: reviewers() }) })], observedError: string | null = null) {
  const directory = await tempDir(t, "follow-agent-actions-");
  const store = testStore(Store, directory);
  await store.mutate(s => { s.workspaces = [workspace({ prs })]; });
  const current = new Map(prs.map(p => [p.key, structuredClone(p.snapshot!)]));
  const writes: { key: string; logins: string[] }[] = [];
  const github = {
    observe: async (list: { key: string }[]) => new Map(list.map(p => [p.key, { snapshot: structuredClone(current.get(p.key)!), error: observedError }])),
    requestReviewers: async (p: { key: string }, logins: string[]) => { writes.push({ key: p.key, logins }); current.get(p.key)!.reviewers!.requested = logins; },
  };
  const prActions = new PrActions(store, github as any, { merge: async () => { throw Error("Unexpected merge"); }, invalidate() {} }, new BrowserBridge(), () => clock, () => [{ name: "First", login: "reviewer-a" }, { name: "Second", login: "reviewer-b" }]);
  t.after(() => prActions.close());
  const notes: { by: string; agentId: string; action: string }[] = [];
  const acts: InboxAction[] = [];
  let rows: InboxRow[] = [];
  const deps: AgentActionDeps = {
    store, prActions,
    engine: { sendPending: async () => { throw Error("unused"); }, activate: async () => { throw Error("unused"); } },
    inbox: { list: async () => ({ enabled: true, rows }), act: async input => { acts.push(input); return { results: (input.agentIds ?? []).map(agentId => ({ agentId, ok: true, cameBack: false })) }; }, noteAction: async (by, agentId, action) => { notes.push({ by, agentId, action }); } },
    reviewersFor: () => [{ name: "First", login: "reviewer-a" }, { name: "Second", login: "reviewer-b" }], now: () => clock,
  };
  return { store, prActions, writes, notes, acts, agent: new AgentActions(deps), setRows: (next: InboxRow[]) => { rows = next; }, get: async () => (await store.snapshot()).workspaces[0] };
}
const strip = (state: State) => state.workspaces.map(w => ({ ...w, updatedAt: null, prActions: w.prActions.map(({ id: _id, createdAt: _at, ...a }) => a) }));

test("list_prs reads every tracked workspace and filters what needs reviewers or is ready to merge", async t => {
  const f = await fixture(t, [
    pr({ snapshot: snapshot({ reviewers: reviewers() }) }),
    pr({ key: "example/app#2", number: 2, snapshot: snapshot({ reviewers: reviewers({ requested: ["someone"] }), reviewDecision: "APPROVED", graphiteMergeStatus: READY }) }),
    pr({ key: "example/app#3", number: 3, snapshot: snapshot({ draft: true, reviewers: reviewers() }) }),
  ]);
  await f.store.mutate(s => { s.workspaces.push(workspace({ id: "other", title: "Other", mainAgentId: "other-agent", prs: [pr({ key: "example/web#9", repo: "example/web", number: 9, snapshot: snapshot({ reviewers: reviewers() }) })] }), workspace({ id: "off", enable_tracking: false, prs: [pr({ key: "example/off#1", repo: "example/off" })] })); });
  const all = await f.agent.run("orchestrator", "list_prs", {}) as any;
  assert.deepEqual(all.prs.map((p: any) => p.key), ["example/app#1", "example/app#2", "example/app#3", "example/web#9"], "untracked workspaces stay out");
  assert.deepEqual((await f.agent.run("orchestrator", "list_prs", { needs_reviewers: true }) as any).prs.map((p: any) => p.key), ["example/app#1", "example/web#9"], "drafts and PRs with reviewers are skipped");
  assert.deepEqual((await f.agent.run("orchestrator", "list_prs", { ready_to_merge: true }) as any).prs.map((p: any) => p.key), ["example/app#2"]);
  assert.deepEqual((await f.agent.run("orchestrator", "list_prs", { workspace: "Other" }) as any).prs.map((p: any) => p.key), ["example/web#9"]);
});

test("\"assign reviewers on all\": the dry run writes nothing; confirm runs the Add reviewers button's path and state", async t => {
  const f = await fixture(t);
  const plan = await f.agent.run("orchestrator", "add_reviewers", { prs: ["example/app#1"] }) as any;
  assert.equal(plan.dryRun, true); assert.deepEqual(plan.rows[0].reviewers, ["reviewer-a", "reviewer-b"]); assert.deepEqual(plan.rows[0].blockers, []);
  assert.equal(f.writes.length, 0, "a dry run never writes to GitHub");
  const done = await f.agent.run("orchestrator", "add_reviewers", { confirm: true, planId: plan.planId }) as any;
  assert.equal(done.results[0].state, "submitted");
  assert.deepEqual(f.writes, [{ key: "example/app#1", logins: ["reviewer-a", "reviewer-b"] }]);
  assert.deepEqual(f.notes, [{ by: "agent:orchestrator", agentId: "main-agent", action: "add_reviewers" }]);
  // The developer's button on an identical workspace ends in the same state.
  const ui = await fixture(t); await ui.prActions.requestReviewers("workspace", "example/app#1");
  assert.deepEqual(strip(await f.store.snapshot()), strip(await ui.store.snapshot()));
  await assert.rejects(f.agent.run("orchestrator", "add_reviewers", { confirm: true, planId: plan.planId }), /expired or was already used/);
});

test("add_reviewers takes explicit logins, drops the author, and blocks PRs that can't take reviewers", async t => {
  const f = await fixture(t, [pr({ snapshot: snapshot({ reviewers: reviewers() }) }), pr({ key: "example/app#2", number: 2, snapshot: snapshot({ draft: true, reviewers: reviewers() }) })]);
  const plan = await f.agent.run("orchestrator", "add_reviewers", { prs: ["example/app#1", "example/app#2", "example/none#4"], reviewers: ["author", "carol"] }) as any;
  assert.deepEqual(plan.rows.map((r: any) => [r.pr, r.reviewers, r.blockers.length > 0]), [["example/app#1", ["carol"], false], ["example/app#2", ["carol"], true], ["example/none#4", [], true]]);
  await f.agent.run("orchestrator", "add_reviewers", { confirm: true, planId: plan.planId });
  assert.deepEqual(f.writes, [{ key: "example/app#1", logins: ["carol"] }], "blocked rows are skipped");
});

test("a press that is given up on halfway asks nobody on the pull requests that are left", async t => {
  const f = await fixture(t, [pr({ snapshot: snapshot({ reviewers: reviewers() }) }), pr({ key: "example/app#2", number: 2, snapshot: snapshot({ reviewers: reviewers() }) })]);
  const { reply, run } = await f.agent.dry("orchestrator", "add_reviewers", { prs: ["example/app#1", "example/app#2"] });
  assert.deepEqual((reply as any).rows.map((r: any) => r.blockers), [[], []]);
  await assert.rejects(run(() => { if (f.writes.length) throw new Error("given up"); }), /given up/);
  assert.deepEqual(f.writes.map(w => w.key), ["example/app#1"]);
});

test("confirm is refused without the plan id, for another agent's plan or another tool's plan", async t => {
  const f = await fixture(t);
  const plan = await f.agent.run("orchestrator", "add_reviewers", { prs: ["example/app#1"] }) as any;
  await assert.rejects(f.agent.run("orchestrator", "add_reviewers", { confirm: true }), /needs the planId/);
  await assert.rejects(f.agent.run("someone-else", "add_reviewers", { confirm: true, planId: plan.planId }), /different tool or agent/);
  await assert.rejects(f.agent.run("orchestrator", "add_reviewers", { prs: ["not a key"] }), /owner\/repo#number/);
  assert.equal(f.writes.length, 0);
});

test("merge uses Follow-up's merge plan: blockers mean no plan id; confirm runs the confirmed plan", async t => {
  const f = await fixture(t);
  const blocked = await f.agent.run("orchestrator", "merge", { pr: "example/app#1" }) as any;
  assert.equal(blocked.planId, null); assert.ok(blocked.prs[0].blockers.includes("A missing approval"));
  const calls: unknown[][] = [];
  const agent = new AgentActions({ store: f.store, prActions: { prepare: async (w, key, kind) => { calls.push(["prepare", w, key, kind]); return { id: "pr-plan", workspaceId: w, target: key, kind, expiresAt: new Date(clock + 60_000).toISOString(), blockers: [], prs: [{ key, blockers: [] }] } as any; }, confirm: async (id, scope) => { calls.push(["confirm", id, scope]); return { state: "submitted", result: "Merge submitted" }; }, requestReviewers: async () => { throw Error("unused"); } },
    engine: { sendPending: async () => { throw Error(); }, activate: async () => { throw Error(); } }, inbox: { list: async () => ({ enabled: true, rows: [] }), act: async () => ({ results: [] }), noteAction: async () => {} }, now: () => clock });
  const plan = await agent.run("orchestrator", "merge", { pr: "example/app#1" }) as any;
  assert.ok(plan.planId); assert.deepEqual(calls, [["prepare", "workspace", "example/app#1", "merge"]], "the dry run only prepares");
  await assert.rejects(agent.run("orchestrator", "enable_merge_when_ready", { confirm: true, planId: plan.planId }), /different tool/);
  assert.equal((await agent.run("orchestrator", "merge", { confirm: true, planId: plan.planId }) as any).state, "submitted");
  assert.deepEqual(calls.at(-1), ["confirm", "pr-plan", "target"]);
});

test("read (sign_off its alias): an agent can't mark itself read; other agents go through the inbox's sign-off with the shown seq", async t => {
  const f = await fixture(t);
  f.setRows([row({ agentId: "a1", needs, seq: 4 } as any), row({ agentId: "a2" }), row({ agentId: "orchestrator", needs })]);
  await assert.rejects(f.agent.run("orchestrator", "sign_off", { agentIds: ["a1", "orchestrator"] }), /can't mark its own flag read/);
  await assert.rejects(f.agent.run("orchestrator", "snooze", { agentIds: ["orchestrator"], until: "1h" }), /other agents/);
  await assert.rejects(f.agent.run("orchestrator", "read", { agentIds: ["orchestrator"] }), /can't mark its own flag read/);
  const plan = await f.agent.run("orchestrator", "read", { agentIds: ["a1", "a2"] }) as any;
  assert.deepEqual(plan.rows.map((r: any) => r.blockers), [[], ["Nothing to mark read."]]);
  assert.match(plan.next, /call read with confirm=true/);
  assert.equal(f.acts.length, 0, "the dry run doesn't sign anyone off");
  await f.agent.run("orchestrator", "read", { confirm: true, planId: plan.planId });
  // The same input the pill's Sign off sends (client/inbox-store.ts).
  assert.deepEqual(f.acts, [{ action: "sign_off", agentIds: ["a1"], seqs: { a1: 4 } }]);
  assert.deepEqual(f.notes, [{ by: "agent:orchestrator", agentId: "a1", action: "sign_off" }]);
});

test("the main agent can resume its own workspace from Follow-up's Stop hold, like the Resume button, audited", async t => {
  const f = await fixture(t);
  await f.store.mutate(s => { Object.assign(s.workspaces[0], { hold: interruptionHold("canceled"), interruption: { turnId: "t1", at: "2026-01-01T09:00:00Z", kind: "canceled", agentId: "main-agent", cause: "stop" } }); });
  await f.agent.run("main-agent", "clear_hold", { workspace: "workspace" });
  assert.equal((await f.get()).hold, null);
  assert.deepEqual(f.notes.map(n => [n.by, n.action]), [["agent:main-agent", "clear_hold"]]);
});

test("workspace controls share the panel's mutator and its guards", async t => {
  const f = await fixture(t);
  await f.store.mutate(s => { s.workspaces[0].hold = "Paused"; s.workspaces[0].batches = [{ id: "b1", tasks: [{ key: "k", kind: "conflict", target: "example/app#1", title: "Resolve merge conflicts on example/app#1", fingerprint: "f" }], state: "blocked", createdAt: "2026-01-01T09:00:00Z", sentAt: "2026-01-01T09:05:00Z", settledAt: null, messageId: "m", attempts: 1, result: "", recipientAgentId: "main-agent", contextPath: null, activityAt: null } as any]; });
  await f.agent.run("orchestrator", "set_auto_send", { workspace: "workspace", value: true });
  await f.agent.run("orchestrator", "clear_hold", { workspace: "workspace" });
  await f.agent.run("orchestrator", "retry_batch", { workspace: "workspace", batchId: "b1" });
  const w = await f.get();
  assert.equal(w.enable_auto_sends, true); assert.equal(w.hold, null); // An answered batch keeps its answer and is set aside (invariant 104), never rewritten as cancelled.
  assert.deepEqual(w.batches.map(b => [b.state, b.attempts, b.movedOn?.why ?? null]), [["blocked", 1, "retried"], ["pending", 2, null]]);
  assert.deepEqual(f.notes.map(n => n.action), ["set_auto_send", "clear_hold", "retry_batch"]);
  await f.store.mutate(s => { s.workspaces[0].enable_tracking = false; });
  await assert.rejects(f.agent.run("orchestrator", "set_auto_send", { workspace: "workspace", value: false }), /Activate this workspace/);
  assert.throws(() => controlWorkspace({ version: 1, workspaces: [] } as State, { workspaceId: "missing" }));
});

test("an agent's action in the ledger never counts as the developer writing, nor hides the developer's next message", async () => {
  const at = Date.parse("2026-01-01T10:00:00Z");
  const ledger: Ledger = [{ agentId: "a1", messageId: null, at: new Date(at).toISOString(), by: "agent:orchestrator", action: "sign_off" }];
  const sources = { ledger: async () => ledger, defer: async () => false, session: async () => false, schedule: async () => false };
  assert.equal(await classify({ text: "Looks good, ship it", messageId: "m1" } as any, "a1", at + 1_000, sources), "tom", "a nearby agent action isn't mistaken for Follow-up's message");
});

test("decision 3: the brief's own decision isn't repeated as Q1 in the popover's count", () => {
  const q1: NeedItem = { kind: "question", key: "question:Q1", questionId: "Q1", title: "Q1 · Retry policy", detail: "Which policy?", state: "waiting", big: null } as NeedItem;
  const q2: NeedItem = { ...q1, key: "question:Q2", questionId: "Q2", title: "Q2 · Other" } as NeedItem;
  const flagged = { agentId: "main-agent", needs, snooze: null, brief: { kind: "decision", source: "agent", state: "open", ask: "Pick the retry policy", questionIds: ["Q1"] } } as any;
  assert.deepEqual(withoutBriefQuestions([q1, q2], flagged).map(i => i.key), ["question:Q2"]);
  const state = pillState({ row: flagged, items: [q1], recent: null, now: clock });
  assert.equal(state?.mode, "flag"); assert.equal(state && "todo" in state ? state.todo : -1, 0, "only the brief's decision: nothing else to do");
  assert.equal(withoutBriefQuestions([q1], { ...flagged, brief: { ...flagged.brief, state: "answered" } }).length, 1, "once answered, the question is its own item again");
});

test("the bridge offers action tools to Paseo-launched root agents only, honestly annotated, through follow.agent-act", async t => {
  const root = await tempDir(t, "follow-agent-mcp-");
  const directory = join(root, "plugin-data/follow-up"); await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "state.json"), JSON.stringify({ workspaces: [] }));
  await writeFile(join(directory, "hooks-enabled.json"), JSON.stringify({ expiresAt: Date.now() + 60_000 }));
  await writeFile(join(root, "config.json"), JSON.stringify({ daemon: { listen: "127.0.0.1:1" } }));
  const calls = join(root, "calls.jsonl"), client = join(root, "client.mjs");
  await writeFile(client, `import{appendFileSync}from'node:fs';export class DaemonClient{async connect(){}async close(){}async invokePluginRpc(plugin,method,input){appendFileSync(${JSON.stringify(calls)},JSON.stringify({method,input})+'\\n');return{prs:[],workspaces:[]};}}`);
  const ask = (env: Record<string, string>) => new Promise<any[]>((ok, bad) => {
    const child = spawn(process.execPath, [resolve("server/mcp.mjs")], { env: hookEnv({ PASEO_HOME: root, PASEO_AGENT_ID: "orchestrator", FOLLOW_UP_CLIENT_ENTRY: client, FOLLOW_UP_RECOVERY: "", FOLLOW_UP_BRIEF: "", FOLLOW_UP_ROOT: "", ...env }), stdio: ["pipe", "pipe", "pipe"] });
    let out = ""; child.stdout.on("data", c => out += c); child.once("error", bad); child.once("exit", () => ok(out.trim().split("\n").map(l => JSON.parse(l))));
    child.stdin.end([{ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { jsonrpc: "2.0", id: 2, method: "tools/list" }, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_prs", arguments: { needs_reviewers: true } } }].map(r => JSON.stringify(r)).join("\n") + "\n");
  });
  const on = await ask({ FOLLOW_UP_ROOT: "1" });
  const tools = on[1].result.tools;
  // agent-tools-by-role: the actions are behind the lookup, not listed; find_action carries their hints and text.
  assert.ok(["find_action", "run_action"].every(n => tools.some((x: any) => x.name === n)));
  assert.ok(!tools.some((x: any) => ["list_prs", "add_reviewers", "merge", "sign_off"].includes(x.name)), "the long tail isn't listed");
  assert.deepEqual(tools.find((x: any) => x.name === "find_action").annotations, { readOnlyHint: true, destructiveHint: false });
  const found = findActions({ names: ["list_prs", "add_reviewers", "merge", "sign_off", "inbox_list", "send_repairs", "track"] }, callableTools(false, false, false, true, true));
  assert.equal(found.actions.length, 7);
  const hint = (n: string) => found.actions.find(x => x.name === n)!;
  assert.equal(hint("merge").destructive, true); assert.equal(hint("list_prs").readOnly, true);
  assert.equal(hint("add_reviewers").readOnly, undefined); assert.equal(hint("add_reviewers").destructive, undefined);
  assert.match(String(hint("add_reviewers").description), /Runs when the PR workflow allows it or the developer asked you/);
  assert.match(on[0].result.instructions, /assign reviewers on all/);
  assert.deepEqual(JSON.parse((await readFile(calls, "utf8")).trim()), { method: "follow.agent-act", input: { tool: "list_prs", args: { needs_reviewers: true }, agentId: "orchestrator" } });
  for (const env of [{}, { FOLLOW_UP_ROOT: "1", FOLLOW_UP_RECOVERY: "1" }] as Record<string, string>[]) assert.deepEqual((await ask(env))[1].result.tools, [], "no tools for a subagent, an outside session or recovery");
});

test("list_prs workspace filter finds either keyboard layout and keeps exact ids", async t => {
  const f = await fixture(t);
  await f.store.mutate(s => { s.workspaces[0].title = "Smart Session"; });
  const result = await f.agent.run("orchestrator", "list_prs", { workspace: "דצשרא דקדדןםמ" }) as any;
  assert.equal(result.workspaces[0].title, "Smart Session");
  const id = result.workspaces[0].id;
  assert.equal((await f.agent.run("orchestrator", "list_prs", { workspace: id }) as any).workspaces[0].id, id);
  await f.store.mutate(s => { s.workspaces[0].title = "שלום"; });
  assert.equal((await f.agent.run("orchestrator", "list_prs", { workspace: "akuo" }) as any).workspaces[0].title, "שלום");
});

test("pause-gates-read-the-real-error: during a GitLab pause the Add reviewers button, list_prs and add_reviewers take the known status as read; a real error still blocks", async t => {
  const repo = "gitlab.acme.dev/platform/web/app", key = `${repo}#1`;
  const line = "GitLab is rate-limiting requests; status as of 10:00 UTC";
  const lab = () => [pr({ key, repo, number: 1, error: line, snapshot: snapshot({ prWorkflow: "gitlab", mergeStateStatus: "CLEAN", reviewers: reviewers() }) })];
  const f = await fixture(t, lab(), line);
  const listed = (await f.agent.run("orchestrator", "list_prs", { needs_reviewers: true }) as any).prs;
  assert.deepEqual(listed.map((p: any) => [p.key, p.state, p.needsReviewers, p.error]), [[key, "OPEN", true, line]], "known status, the line kept for the agent");
  const plan = await f.agent.run("orchestrator", "add_reviewers", { prs: [key] }) as any;
  assert.deepEqual(plan.rows[0].blockers, [], "no 'Reviewer status is unavailable' during a pause");
  const reply = await f.prActions.requestReviewers("workspace", key, ["reviewer-a"]);
  // Asked, never "already assigned"; the confirm read during a pause is the last status, so it stays to be checked.
  assert.equal(reply.state, "uncertain", reply.result);
  assert.notEqual(reply.result, "Reviewers already assigned.");
  assert.deepEqual(f.writes, [{ key, logins: ["reviewer-a"] }], "someone is asked");
  const broken = await fixture(t, lab().map(p => ({ ...p, error: "Merge request unavailable" })), "Merge request unavailable");
  const refused = await broken.agent.run("orchestrator", "add_reviewers", { prs: [key] }) as any;
  assert.deepEqual(refused.rows[0].blockers, ["Reviewer status is unavailable. Refresh first."], "a real error still blocks");
  assert.deepEqual((await broken.agent.run("orchestrator", "list_prs", {}) as any).prs.map((p: any) => p.state), ["unknown"]);
});
