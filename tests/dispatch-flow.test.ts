import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { rm, testStore, tempDir } from "./support/store-temp-dir";
import { DispatchService, DispatchStore, type DispatchDeps, type DispatchPaseo, type DispatchProject } from "../server/dispatch";
import { RETRY_MS, UNDO_WINDOW_MS, builtinAction, learnedTeams, resolveWhere, teamOrgs, type TeamOrgs } from "../shared/dispatch";
import { ambiguousNote } from "../shared/new-view";
import { isEdited } from "../shared/new-settings";
import type { LinearIssue } from "../shared/linear-issues";
import { AgentActions } from "../server/agent-actions";

// New's dispatch against a fake Paseo (never the live daemon): a-failed-dispatch-leaves-nothing-behind,
// dispatch-needs-a-click-or-a-confirmed-plan, a queued dispatch waits for Paseo, a restart never re-runs a create blind.
// Fixtures are fictional (ACME, acme/web, example/app).

const T0 = Date.parse("2026-11-20T10:00:00.000Z");
const issue: LinearIssue = {
  id: "u-142", key: "ACME-142", title: "Retry failed charges", state: "In Progress", stateType: "started", priority: { value: 2, name: "High" },
  updatedAt: "2026-11-20T09:00:00.000Z", team: "ACME", teamName: "Acme Web", url: "https://linear.app/acme/issue/ACME-142", assigneeIsMe: true,
  branchName: "alice/acme-142-retry-failed-charges", description: "Charges that fail are never retried.", due: null, project: null, milestone: null, assignee: null, assigneeId: null,
  createdAt: null, creator: null, creatorId: null,
};
const projects: DispatchProject[] = [
  { id: "web", name: "web", repo: "acme/web", worktree: true, path: "/work/web" },
  { id: "app", name: "app", repo: "example/app", worktree: true, path: "/work/app" },
];

type Fake = {
  paseo: DispatchPaseo; creates: Record<string, unknown>[]; agents: Record<string, unknown>[]; archived: string[];
  failCreate: Error | null; failAgent: Error | null; failArchive: boolean;
};
function fakePaseo(): Fake {
  const f: Fake = {
    creates: [], agents: [], archived: [], failCreate: null, failAgent: null, failArchive: false,
    paseo: {
      workspaces: {
        create: async o => {
          if (f.failCreate) throw f.failCreate;
          f.creates.push(o);
          const id = `ws-${f.creates.length}`;
          return { id, agents: { create: async a => { if (f.failAgent) throw f.failAgent; f.agents.push(a); return { id: `agent-${f.agents.length}` }; } } };
        },
        archive: async id => { if (f.failArchive) throw new Error("refused"); f.archived.push(id); },
      },
    },
  };
  return f;
}

async function setup(t: TestContext, over: Partial<DispatchDeps> = {}) {
  const directory = await tempDir(t, "dispatch-flow-");
  const fake = fakePaseo();
  const clock = { now: T0 };
  let up = true;
  const linearCalls: string[] = [];
  const deps: DispatchDeps = {
    store: testStore(DispatchStore, directory),
    linear: {
      list: async () => { linearCalls.push("list"); return { status: "ok", issues: [issue], at: clock.now, more: false }; },
      get: async key => { linearCalls.push(`get ${key}`); return key === issue.key ? issue : null; },
      search: async () => { linearCalls.push("search"); return { status: "ok", issues: [], at: clock.now, more: false }; },
    },
    projects: async () => projects,
    learned: async () => ({}),
    existing: async () => null,
    defaultBase: async () => "main",
    agent: async () => ({ config: { provider: "claude" }, label: "Claude" }),
    multiplicity: async () => true,
    paseo: async () => (up ? fake.paseo : null),
    now: () => clock.now,
    ...over,
  };
  const service = new DispatchService(deps);
  t.after(() => service.stop());
  return { service, fake, clock, deps, linearCalls, down: () => { up = false; }, upAgain: () => { up = true; } };
}

test("a dispatch records, replies, then creates the worktree and starts the agent with the rendered instructions", async t => {
  const { service, fake, clock } = await setup(t);
  const { record } = await service.dispatch({ source: "ACME-142", projectId: "web" });
  assert.equal(record.state, "queued");
  assert.equal(record.prompt, null, "a reply never carries the prompt");
  await service.settle();
  assert.equal(fake.creates.length, 1);
  assert.deepEqual(fake.creates[0], {
    title: "ACME-142 Retry failed charges",
    source: { kind: "worktree", projectId: "web", action: "branch-off", baseBranch: "main", branchName: "alice/acme-142-retry-failed-charges" },
  });
  assert.match(String(fake.agents[0].prompt), /ACME-142/);
  // The built-in references the issue and the agent reads it; the description is never pasted.
  assert.doesNotMatch(String(fake.agents[0].prompt), /Charges that fail are never retried/);
  const [done] = await service.records();
  assert.deepEqual([done.state, done.workspaceId, done.agentId, done.prompt], ["created", "ws-1", "agent-1", null]);
  assert.equal(done.undoUntil, new Date(clock.now + UNDO_WINDOW_MS).toISOString());
  // The pick for a team with no rule is saved: asked once per team.
  assert.deepEqual((await service.settings()).rules, [{ team: "ACME", projectId: "web", project: "web" }]);
});

test("an agent that can't start archives the workspace just created, and the record says nothing is left", async t => {
  const { service, fake } = await setup(t);
  fake.failAgent = new Error("Provider claude isn't available.");
  await service.dispatch({ source: "ACME-142", projectId: "web" });
  await service.settle();
  assert.deepEqual(fake.archived, ["ws-1"]);
  const [r] = await service.records();
  assert.deepEqual([r.state, r.error, r.workspaceId], ["failed", "Provider claude isn't available.", null]);
  assert.match(r.leftBehind!, /archived again; nothing is left behind/);
});

test("an archive that fails too says where the workspace is", async t => {
  const { service, fake } = await setup(t);
  fake.failAgent = new Error("no agent");
  fake.failArchive = true;
  await service.dispatch({ source: "ACME-142", projectId: "web" });
  await service.settle();
  const [r] = await service.records();
  assert.equal(r.workspaceId, "ws-1");
  assert.match(r.leftBehind!, /archive it from Paseo's sidebar/);
});

test("a workspace Paseo refuses leaves nothing and isn't retried", async t => {
  const { service, fake } = await setup(t);
  fake.failCreate = new Error("Branch name is invalid.");
  await service.dispatch({ source: "ACME-142", projectId: "web" });
  await service.settle();
  const [r] = await service.records();
  assert.deepEqual([r.state, r.leftBehind, r.nextTryAt], ["failed", "Nothing was created.", null]);
  assert.equal(fake.agents.length, 0);
});

test("Paseo down: the dispatch waits, retries on its schedule, and starts once Paseo is back", async t => {
  const { service, fake, clock, down, upAgain } = await setup(t);
  down();
  await service.dispatch({ source: "ACME-142", projectId: "web" });
  await service.settle();
  let [r] = await service.records();
  assert.deepEqual([r.state, r.step, r.attempts], ["queued", "Waiting for Paseo", 1]);
  assert.equal(r.nextTryAt, new Date(T0 + RETRY_MS[0]).toISOString());
  // Not due yet: nothing runs.
  await service.retryDue();
  await service.settle();
  assert.equal(fake.creates.length, 0);
  // Due, still down, then a create that can't connect: it stays queued with a longer wait.
  clock.now += RETRY_MS[0];
  upAgain();
  fake.failCreate = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:6767"), { code: "ECONNREFUSED" });
  await service.retryDue();
  await service.settle();
  [r] = await service.records();
  assert.deepEqual([r.state, r.attempts], ["queued", 2]);
  assert.equal(r.nextTryAt, new Date(clock.now + RETRY_MS[1]).toISOString());
  clock.now += RETRY_MS[1];
  fake.failCreate = null;
  await service.retryDue();
  await service.settle();
  [r] = await service.records();
  assert.equal(r.state, "created");
  assert.equal(fake.creates.length, 1);
  assert.match(String(fake.agents[0].prompt), /ACME-142/, "the prompt survives the wait");
});

test("a queued dispatch can be cancelled; a created one can't", async t => {
  const { service, fake, down } = await setup(t);
  down();
  const { dispatchId } = await service.dispatch({ source: "ACME-142", projectId: "web" });
  await service.settle();
  assert.equal((await service.cancel(dispatchId)).state, "cancelled");
  await service.retryDue();
  await service.settle();
  assert.equal(fake.creates.length, 0);
  await assert.rejects(service.cancel(dispatchId), /Only a dispatch waiting for Paseo/);
});

test("Undo archives within 10 minutes, and not after", async t => {
  const { service, fake, clock } = await setup(t);
  const first = await service.dispatch({ source: "ACME-142", projectId: "web" });
  await service.settle();
  assert.equal((await service.undo(first.dispatchId)).state, "undone");
  assert.deepEqual(fake.archived, ["ws-1"]);
  await assert.rejects(service.undo(first.dispatchId), /Already undone/);
  const second = await service.dispatch({ source: "Export invoices as CSV", projectId: "app" });
  await service.settle();
  clock.now += UNDO_WINDOW_MS + 1;
  await assert.rejects(service.undo(second.dispatchId), /10 minutes/);
  assert.deepEqual(fake.archived, ["ws-1"]);
});

test("a restart mid-create fails the dispatch with what to check, and never creates again", async t => {
  const { service, fake, deps } = await setup(t);
  const one = await service.dispatch({ source: "ACME-142", projectId: "web" });
  await service.settle();
  await deps.store.mutate(f => { f.records[one.dispatchId] = { ...f.records[one.dispatchId], state: "starting", workspaceId: "ws-1", prompt: "x" }; });
  const restarted = new DispatchService(deps);
  t.after(() => restarted.stop());
  await restarted.start();
  await restarted.settle();
  const [r] = await restarted.records();
  assert.equal(r.state, "failed");
  assert.match(r.error!, /restarted/);
  assert.match(r.leftBehind!, /Paseo's sidebar/);
  assert.equal(fake.creates.length, 1);
});

test("a PR link checks out the PR, as Send to Paseo does", async t => {
  const { service, fake } = await setup(t, { github: async () => ({ title: "Add CSV export", body: "Adds it.", state: "open" }) });
  const plan = await service.preview({ source: "https://github.com/example/app/pull/318" });
  assert.deepEqual([plan.action?.id, plan.where.projectId, plan.where.how, plan.branch, plan.base], ["checkout", "app", "link", null, null]);
  await service.dispatch({ source: "https://github.com/example/app/pull/318" });
  await service.settle();
  assert.deepEqual(fake.creates[0].source, { kind: "worktree", projectId: "app", action: "checkout", githubPrNumber: 318, checkoutSource: { kind: "change_request", forge: "github", number: 318 } });
  assert.equal(fake.creates[0].title, "#318 Add CSV export");
});

test("Just open uses the project folder", async t => {
  const { service, fake } = await setup(t);
  await service.dispatch({ source: "ACME-142", projectId: "web", actionId: "open" });
  await service.settle();
  assert.deepEqual(fake.creates[0].source, { kind: "directory", path: "/work/web", projectId: "web" });
});

test("nothing is created without a dispatch: preview and sources read only, and a blocked or changed dispatch creates nothing", async t => {
  const { service, fake, linearCalls } = await setup(t);
  const sources = await service.sources();
  assert.equal(sources.linear.status, "ok");
  const plan = await service.preview({ source: "ACME-142" });
  assert.equal(plan.where.how, "ambiguous");
  assert.ok(plan.blockers.some(b => /web \(web\)/.test(b)), "a blocker names the projects to pick from");
  await assert.rejects(service.dispatch({ source: "ACME-142" }), /Projects:/);
  const picked = await service.preview({ source: "ACME-142", projectId: "web" });
  assert.deepEqual(picked.blockers, []);
  await assert.rejects(service.dispatch({ source: "ACME-142", projectId: "web", note: "changed since", expectHash: picked.hash }), /changed since the dry run/);
  await service.settle();
  assert.deepEqual([fake.creates.length, (await service.records()).length], [0, 0]);
  assert.deepEqual(linearCalls, ["list", "list", "list", "list", "list"], "no get_issue: no action renders {body}, the list row has the title");
});

test("a project that isn't a Git repository defaults to its folder, so the plan never blocks itself", async t => {
  const notes = { id: "notes", name: "notes", repo: null, worktree: false, path: "/work/notes" };
  const { service } = await setup(t, { projects: async () => [...projects, notes] });
  // The developer's click and the agent's dry run share this one default (both go through preview).
  const plan = await service.preview({ source: "Write the release checklist.", projectId: "notes" });
  assert.equal(plan.workspace, "local");
  assert.equal(plan.base, null);
  assert.equal(plan.takesWorktree, false, "the dialog doesn't offer a worktree here");
  assert.deepEqual(plan.blockers, []);
  // Asking for a worktree there is still refused, with the reason.
  const forced = await service.preview({ source: "Write the release checklist.", projectId: "notes", workspace: "worktree" });
  assert.ok(forced.blockers.some(b => /isn't a Git repository/.test(b)));
  // A Git project keeps the action's own default.
  const git = await service.preview({ source: "Write the release checklist.", projectId: "web" });
  assert.equal(git.workspace, "worktree");
  assert.equal(git.takesWorktree, true);
});

test("the Assistant's gate blocks its dispatch with the gate's reason", async t => {
  const { service, fake } = await setup(t, { gate: async actor => actor.kind === "agent" ? "Ask the developer first." : null });
  await assert.rejects(service.dispatch({ source: "ACME-142", projectId: "web" }, { kind: "agent", agentId: "overseer-1", title: null }), /Ask the developer first/);
  await service.settle();
  assert.equal(fake.creates.length, 0);
});

test("the agent reads the source itself: no issue body in the first message, a typed task keeps its words, {body} still works", async t => {
  const { service, linearCalls } = await setup(t);
  const issue = await service.preview({ source: "ACME-142", projectId: "web" });
  assert.match(issue.instructions, /^Work on ACME-142 “Retry failed charges” \(https:/);
  assert.doesNotMatch(issue.instructions, /never retried/);
  const typed = await service.preview({ source: "Retry failed charges. Use exponential backoff, at most 5 tries.", projectId: "web" });
  assert.match(typed.instructions, /Use exponential backoff, at most 5 tries\./, "a typed task has no other home: its words stay");
  assert.doesNotMatch(typed.instructions, /\bRead\b/, "no issue to read");
  assert.ok(!linearCalls.some(c => c.startsWith("get")), "no extra get_issue");
  // A developer's own action can still paste the description, for an agent without a tracker tool.
  await service.setActions({ op: "upsert", action: { id: "paste", name: "Paste it", icon: "search", description: "", instructions: "Fix {key}.\n\n{body}", agent: null, workspace: "worktree", branch: "title", follow: { goalFromSource: true, specFromArtifact: false, askWhenPlanReady: false }, appliesTo: ["issue"], hidden: false } });
  const pasted = await service.preview({ source: "ACME-142", projectId: "web", actionId: "paste" });
  assert.match(pasted.instructions, /Charges that fail are never retried\./);
  assert.ok(linearCalls.includes("get ACME-142"), "{body} in use: the description is read");
});

test("a saved built-in with the old pasted-body text reads as the current built-in; an edited one keeps its text", async t => {
  const { service, deps } = await setup(t);
  // Create PR as 2.4.0-beta.4 shipped it, saved by a move or a hide.
  const old = { ...builtinAction("pr"), instructions: "Work on {key} “{title}” ({url}).\nRead the issue and its comments first. Plan the change, build it, run the tests and open a PR from {branch} against {base} in {repo}; register it with Follow-up. Don't stop to ask unless something blocks you; record decisions as tasks.\n\n{body}" };
  const edited = { ...builtinAction("plan"), instructions: "My own plan for {key}.\n\n{body}" };
  await deps.store.mutate(f => { f.actions = [old, edited]; });
  const { actions } = await service.actions();
  assert.equal(actions.find(a => a.id === "pr")!.instructions, builtinAction("pr").instructions);
  assert.equal(actions.find(a => a.id === "plan")!.instructions, edited.instructions);
  assert.equal(isEdited(actions.find(a => a.id === "pr")!), false, "never edited: no Edited badge, no Reset");
});

test("the gate sees the source's Linear key, so the Assistant's dispatch is scoped to what the developer approved", async t => {
  const seen: (string | null)[] = [];
  const { service } = await setup(t, { gate: async (actor, key) => { seen.push(key); return actor.kind === "agent" && key !== "ACME-142" ? `The developer approved ACME-142, not ${key ?? "this"}.` : null; } });
  const overseer = { kind: "agent" as const, agentId: "overseer-1", title: null };
  assert.deepEqual((await service.preview({ source: "ACME-142", projectId: "web" }, overseer)).blockers, []);
  assert.match((await service.preview({ source: "fix the flaky login test", projectId: "web" }, overseer)).blockers.join(), /not this/);
  assert.deepEqual(seen, ["ACME-142", null]);
});

test("417: the gate sees a GitHub issue's owner/repo#N, so the Assistant can start an issue the developer approved", async t => {
  const seen: (string | null)[] = [];
  const { service } = await setup(t, { gate: async (actor, key) => { seen.push(key); return actor.kind === "agent" && key?.toLowerCase() !== "example/app#12" ? `Not approved: ${key ?? "this"}.` : null; } });
  const overseer = { kind: "agent" as const, agentId: "overseer-1", title: null };
  assert.deepEqual((await service.preview({ source: "https://github.com/example/app/issues/12", projectId: "web" }, overseer)).blockers.filter(b => /approved/.test(b)), []);
  assert.deepEqual(seen.map(k => k?.toLowerCase() ?? null), ["example/app#12"]);
});

test("actions: a written action is validated; a built-in hides but isn't deleted; reset-all restores", async t => {
  const { service } = await setup(t);
  await assert.rejects(service.setActions({ op: "upsert", action: { id: "triage", name: "Triage", icon: "search", description: "", instructions: "Triage {assignee}", agent: null, workspace: "worktree", branch: "title", follow: { goalFromSource: true, specFromArtifact: false, askWhenPlanReady: false }, appliesTo: ["issue"], hidden: false } }), /\{assignee\}/);
  const { actions } = await service.setActions({ op: "upsert", action: { id: "triage", name: "Triage", icon: "search", description: "", instructions: "Triage {key}", agent: null, workspace: "worktree", branch: "title", follow: { goalFromSource: true, specFromArtifact: false, askWhenPlanReady: false }, appliesTo: ["issue"], hidden: false } });
  assert.equal(actions.at(-1)?.id, "triage");
  await assert.rejects(service.setActions({ op: "delete", id: "pr" }), /hidden, not deleted/);
  await service.setActions({ op: "move", id: "triage", to: 0 });
  assert.equal((await service.preview({ source: "ACME-142", projectId: "web" })).action?.id, "triage");
  await service.setActions({ op: "reset-all" });
  assert.equal((await service.actions()).edited, false);
});

test("the dispatch tool: the dry run creates nothing, confirm starts exactly that, and a changed action refuses the plan", async t => {
  const { service, fake } = await setup(t);
  const rpc = {
    validate: async (_m: string, i: unknown) => i,
    call: async (method: string, input: any, actor?: any) => {
      if (method === "follow.dispatch-preview") return service.preview(input, actor);
      if (method === "follow.dispatch") return service.dispatch(input, actor);
      throw new Error(`unexpected ${method}`);
    },
  };
  const agent = new AgentActions({ store: { snapshot: async () => ({ version: 1, workspaces: [] }), mutate: async () => undefined }, inbox: { noteAction: async () => undefined }, rpc } as never);
  const ambiguous = await agent.run("a1", "dispatch", { source: "ACME-142" }) as { planId: string | null; candidates: unknown[] };
  assert.equal(ambiguous.planId, null);
  assert.equal(ambiguous.candidates.length, 2);
  const plan = await agent.run("a1", "dispatch", { source: "ACME-142", projectId: "web" }) as { planId: string; instructions: string; project: string };
  assert.ok(plan.planId);
  assert.equal(plan.project, "web");
  await service.settle();
  assert.equal(fake.creates.length, 0, "the dry run creates nothing");
  const out = await agent.run("a1", "dispatch", { confirm: true, planId: plan.planId }) as { record: { by: string } };
  assert.equal(out.record.by, "agent:a1");
  await service.settle();
  assert.equal(fake.creates.length, 1);
  await assert.rejects(agent.run("a1", "dispatch", { confirm: true, planId: plan.planId }), /expired|used|plan/i);
  // The action changes between the dry run and the confirm: the confirm is refused.
  const second = await agent.run("a1", "dispatch", { source: "ACME-142", projectId: "web" }) as { planId: string };
  const pr = (await service.actions()).actions.find(a => a.id === "pr")!;
  await service.setActions({ op: "upsert", action: { ...pr, instructions: `${pr.instructions}\nAlso add tests.` } });
  await assert.rejects(agent.run("a1", "dispatch", { confirm: true, planId: second.planId }), /changed since the dry run/);
  await service.settle();
  assert.equal(fake.creates.length, 1);
});

test("the Agent chip's pick overrides the action's agent, is kept on the record and starts that agent after a retry", async t => {
  const asked: unknown[] = [];
  const { service, fake, clock, down, upAgain } = await setup(t, {
    agent: async action => { asked.push(action.agent); return { config: { provider: action.agent?.provider ?? "claude" }, label: action.agent?.provider ?? "Claude", picked: { provider: action.agent?.provider ?? "claude" }, isDefault: !action.agent }; },
  });
  const plain = await service.preview({ source: "ACME-142", projectId: "web" });
  assert.deepEqual(plain.agentPick, { picked: { provider: "claude" }, isDefault: true });
  const picked = await service.preview({ source: "ACME-142", projectId: "web", agent: { provider: "codex", mode: "full-access" } });
  assert.deepEqual([picked.agent, picked.agentPick.isDefault], ["codex", false]);
  down();
  const { record } = await service.dispatch({ source: "ACME-142", projectId: "web", agent: { provider: "codex", mode: "full-access" } });
  assert.deepEqual(record.agent, { provider: "codex", mode: "full-access" });
  await service.settle();
  upAgain();
  clock.now += RETRY_MS[0] + 1;
  await service.retryDue();
  await service.settle();
  assert.deepEqual(fake.agents[0].config, { provider: "codex" });
});

test("the list says where each issue would go and which already has a workspace", async t => {
  const { service } = await setup(t, {
    existing: async source => source.key === "ACME-142" ? { workspaceId: "ws-9", title: "Retry charges", state: "tracked" } : null,
  });
  await service.setSettings({ rules: { ACME: "web" } });
  const out = await service.sources();
  assert.deepEqual(out.routes["ACME-142"], { project: "web", guess: false, existing: { workspaceId: "ws-9", title: "Retry charges", state: "tracked" } });
});

// a-source-names-its-own-repo-and-holder: the dry run of a GitHub issue no project has can't be confirmed as is, and one a
// live workspace links reports it as `existing`.
test("a GitHub issue no project has asks for a project, never the last one used, and a linked one reports its workspace", async t => {
  const { service } = await setup(t, {
    existing: async source => source.key === "example/app#77" ? { workspaceId: "ws-7", title: "Fix the export", state: "tracked", projectId: "app" } : null,
  });
  await service.dispatch({ source: "ACME-142", projectId: "web" });
  await service.settle();
  const plan = await service.preview({ source: "https://github.com/alice/tools/issues/5" });
  assert.deepEqual([plan.where.how, plan.where.projectId, plan.where.guess], ["ambiguous", null, false]);
  assert.ok(plan.blockers.some(b => /No Paseo project has alice\/tools as its origin/.test(b)), plan.blockers.join(" | "));
  const linked = await service.preview({ source: "https://github.com/example/app/issues/77" });
  assert.deepEqual(linked.existing, { workspaceId: "ws-7", title: "Fix the export", state: "tracked" });
  assert.equal(linked.where.projectId, "app");
});

// a-source-names-its-own-repo-and-holder: Paseo keeps the key it derived when the project was added, so a project
// added before its checkout had an origin has a path key; its repository is read from the checkout's origin.
test("a project's repository is its remote key, else its checkout's origin", async t => {
  const { execFileSync } = await import("node:child_process");
  const { gitProjectRepo, checkoutRepo } = await import("../server/daemon");
  const dir = await tempDir(t, "dispatch-origin-");
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["-C", dir, "remote", "add", "origin", "git@github.com:Example/App.git"]);
  assert.equal(await gitProjectRepo({ kind: "git", key: "remote:github.com/acme/web", path: dir }), "acme/web", "the remote key first");
  assert.equal(await gitProjectRepo({ kind: "git", key: dir, path: dir }), "example/app", "a path key reads the checkout's origin");
  // Only a git project is read (#386 spawned `git` for every directory project): these have a GitHub origin and still read null.
  assert.equal(await gitProjectRepo({ kind: "non_git", key: dir, path: dir }), null);
  assert.equal(await gitProjectRepo({ kind: "directory", key: dir, path: dir }), null);
  assert.equal(await checkoutRepo(join(dir, "missing"), 0), null, "no checkout, no repository");
});

// a-source-names-its-own-repo-and-holder: one reader for a project's repository. 2026-11-28: discovery parsed the remote
// key inline, a second copy with the same gap (a project added before its origin had no repository).
test("only gitProjectRepo reads a project's repository: no other production module parses the remote key", async () => {
  const { readdir, readFile } = await import("node:fs/promises");
  const root = join(import.meta.dirname, "..");
  const files = ["index.server.ts", "index.client.tsx", ...(await Promise.all(["server", "shared", "client"].map(async dir => (await readdir(join(root, dir))).map(f => `${dir}/${f}`)))).flat()]
    .filter(f => /\.(?:ts|tsx|mjs)$/.test(f) && !f.endsWith("-source.ts"));
  for (const file of files) {
    const text = await readFile(join(root, file), "utf8");
    if (file === "server/daemon.ts") {
      assert.equal(text.match(/startsWith\("remote:"\)/g)?.length, 1, "server/daemon.ts reads the remote key once, in projectRepo (shared/forge.ts parses it)");
      assert.doesNotMatch(text, /export const projectRepo/, "projectRepo stays private: callers use gitProjectRepo");
      assert.match(text, /const repo = project \? await gitProjectRepo\(/, "discovery's workspace repository");
    } else assert.doesNotMatch(text, file === "shared/forge.ts" ? /remote:github/ : /remote:github|repoOfRemote\(/, `${file} parses a project key itself`);
  }
  const worker = await readFile(join(root, "index.server.ts"), "utf8");
  assert.equal(worker.match(/await gitProjectRepo\(/g)?.length, 3, "Dispatch's projects, the PR workflow's paths and its repositories");
  // Every caller passes Paseo's projectKind: Settings' project rows carry none (2026-11-28, a git spawn per project).
  assert.equal(worker.match(/await gitProjectRepo\(\{ kind: p\.projectKind,/g)?.length, 3, "each call names the project's kind");
});

test("invariant 369: a dispatch's own pick is checked against Paseo's catalog, kept as ids, refused with a reason", async t => {
  const asked: unknown[] = [];
  const catalog = { error: null, fetchedAt: null, providers: [{ id: "codex", label: "Codex", available: true, reason: null, modes: [], defaultMode: null, models: [
    { id: "lumen-9-pro", label: "Lumen 9 Pro", isDefault: true, thinking: [{ id: "xhigh", label: "Extra high", isDefault: false }] }] }] };
  const { service } = await setup(t, {
    catalog: async () => catalog,
    agent: async action => { asked.push(action.agent); return { config: {}, label: "x", picked: action.agent ?? undefined }; },
  });
  const bad = await service.preview({ source: "ACME-142", projectId: "web", agent: { provider: "codex", model: "lumen-12" } });
  assert.match(bad.blockers.join(" "), /Codex has no model "lumen-12"/);
  const pick = { provider: "Codex", model: "Lumen 9 Pro", thinking: "extra high" };
  const good = await service.preview({ source: "ACME-142", projectId: "web", agent: pick });
  assert.deepEqual(good.blockers, []);
  assert.deepEqual(asked.at(-1), { provider: "codex", model: "lumen-9-pro", thinking: "xhigh" });
  const { record } = await service.dispatch({ source: "ACME-142", projectId: "web", agent: pick });
  assert.deepEqual(record.agent, { provider: "codex", model: "lumen-9-pro", thinking: "xhigh" });
  await assert.rejects(service.dispatch({ source: "ACME-142", projectId: "web", agent: { provider: "nimbus" } }), /No agent provider "nimbus"/);
});

test("invariant 369: a partial pick keeps the configured agent's rest, on the preview and the record", async t => {
  const configured = { provider: "codex", model: "lumen-9-pro", mode: "full-access", thinking: "medium" };
  const asked: unknown[] = [];
  const catalog = { error: null, fetchedAt: null, providers: [{ id: "codex", label: "Codex", available: true, reason: null, modes: [], defaultMode: null, models: [
    { id: "lumen-9-pro", label: "Lumen 9 Pro", isDefault: true, thinking: [{ id: "medium", label: "Medium", isDefault: true }, { id: "xhigh", label: "Extra high", isDefault: false }] },
    { id: "lumen-9-mini", label: "Lumen 9 Mini", isDefault: false, thinking: [] }] }] };
  const { service } = await setup(t, {
    catalog: async () => catalog,
    // The configured agent when the action has none of its own, as index.server.ts resolves it.
    agent: async action => { asked.push(action.agent); return { config: {}, label: "x", picked: action.agent ?? configured, isDefault: !action.agent }; },
  });
  const thinking = await service.preview({ source: "ACME-142", projectId: "web", agent: { thinking: "extra high" } });
  assert.deepEqual(thinking.blockers, []);
  assert.deepEqual(asked.at(-1), { ...configured, thinking: "xhigh" });
  await service.preview({ source: "ACME-142", projectId: "web", agent: { model: "Lumen 9 Mini" } });
  assert.deepEqual(asked.at(-1), { provider: "codex", model: "lumen-9-mini", mode: "full-access" }, "mode kept; thinking the model lacks dropped");
  const { record } = await service.dispatch({ source: "ACME-142", projectId: "web", agent: { thinking: "Extra high" } });
  assert.deepEqual(record.agent, { ...configured, thinking: "xhigh" });
});

test("every-linear-server-feeds-the-queue: a team's rule and history are its own organization's, and an issue of another one's team with that key asks which project", async t => {
  const of = (org: string, key: string) => `https://linear.app/${org}/issue/${key}`;
  const items: Record<string, { key: string; url: string | null; byLink?: boolean }[]> = {}, where: Record<string, string> = {};
  const { service } = await setup(t, {
    linear: { list: async () => ({ status: "ok", issues: [], at: T0, more: false }), get: async (key, url) => ({ ...issue, id: `${url}`, key, team: "ACME", url: url ?? of("acme", key) }), search: async () => ({ status: "ok", issues: [], at: T0, more: false }) },
    learned: async () => learnedTeams({ linked: Object.entries(items).map(([id, l]) => [id, l.map(i => i.key)] as const), records: [], projectOf: id => where[id] }),
    teamOrgs: async started => teamOrgs({ linked: Object.entries(items), started, projectOf: id => where[id] }),
  });
  let n = 0;
  const start = async (org: string, key: string, projectId?: string) => { const r = await service.dispatch({ source: of(org, key), ...(projectId ? { projectId } : {}) }); const id = `ws-${++n}`; items[id] = [{ key, url: of(org, key), byLink: true }]; where[id] = r.record.projectId; await service.settle(); return r; };
  const plan = async (org: string, key: string) => (await service.preview({ source: of(org, key) })).where;
  assert.equal((await start("acme", "ACME-1", "web")).plan.where.saved, true);
  assert.deepEqual([(await plan("acme", "ACME-2")).how, (await plan("acme", "ACME-2")).reason], ["rule", "Your rule for ACME"], "one organization: its rule, as before");
  const asks = await plan("other", "ACME-1");
  assert.deepEqual([asks.how, asks.projectId], ["ambiguous", null]);
  assert.match(ambiguousNote("ACME", asks.reason).note, /^Another Linear organization has a team ACME too, .* so your pick isn't saved for ACME\. Change it in/);
  await assert.rejects(service.dispatch({ source: of("other", "ACME-1") }), /Which project for ACME\?/);
  assert.equal((await start("other", "ACME-1", "app")).plan.where.saved, undefined);
  assert.deepEqual([(await plan("acme", "ACME-2")).how, (await plan("acme", "ACME-2")).projectId], ["rule", "web"], "the rule stays the first organization's");
  await start("other", "ACME-2", "app");
  assert.deepEqual([(await plan("other", "ACME-3")).how, (await plan("other", "ACME-3")).projectId, (await plan("other", "ACME-3")).reason], ["learned", "app", "2 ACME workspaces started here"], "its own history sends it on");
  assert.deepEqual((await service.settings()).rules, [{ team: "ACME", projectId: "web", project: "web" }]);
  // Without the rule each goes by its own history: one workspace isn't enough, another organization's never count.
  await service.setSettings({ rules: { ACME: null } });
  assert.deepEqual([(await plan("acme", "ACME-2")).how, (await plan("other", "ACME-3")).projectId], ["ambiguous", "app"]);
});

test("every-linear-server-feeds-the-queue: a rule nobody's work shows the owner of asks only once two organizations have that team", () => {
  const url = (org: string) => `https://linear.app/${org}/issue/ACME-1`, web = { id: "web", name: "web", repo: null, worktree: true }, app = { ...web, id: "app", name: "app" };
  const at = (org: string | null, orgs: TeamOrgs, over: object = {}) => { const w = resolveWhere({ source: { kind: "linear", team: "ACME", repo: null, url: org && url(org) }, projects: [web, app], rules: { ACME: "web" }, learned: { ACME: { app: 3 } }, orgs, lastProjectId: null, noTeam: "last", ...over }); return `${w.how} ${w.projectId}`; };
  // Known with one organization, or none: as before, also for a key with no link.
  for (const orgs of [{}, { ACME: { a: {} } }, { ACME: { a: { app: 3 } } }, { OPS: { b: { web: 1 } } }] as TeamOrgs[]) assert.deepEqual([at("a", orgs), at(null, orgs)], ["rule web", "rule web"]);
  const two = teamOrgs({ issues: [{ key: "ACME-9", url: url("a").replace("-1", "-9") }], linked: [["w1", [{ key: "ACME-1", url: url("b") }]]], projectOf: () => "web" });
  assert.deepEqual(two, { ACME: { a: {}, b: {} } }, "an item found by its key alone says who has the team, not whose the work is");
  assert.deepEqual([at("a", two), at("b", two), at("c", { ACME: { a: {} } }), at(null, two)], ["ambiguous null", "ambiguous null", "ambiguous null", "ambiguous null"]);
  assert.equal(at("a", two, { projects: [web] }), "only web", "one project never asks");
  assert.deepEqual([at("a", { ACME: { a: { web: 1 }, b: {} } }), at("b", { ACME: { a: { web: 1 }, b: { app: 2 } } }), at("b", { ACME: { a: { web: 1 }, b: { web: 1 } } })], ["rule web", "learned app", "rule web"]);
  assert.equal(at("b", { ACME: { a: { app: 3 }, b: {} } }, { rules: {} }), "ambiguous null", "another organization's history teaches it nothing");
});

test("every-linear-server-feeds-the-queue: a dispatch counts as its organization's work after its workspace is archived, also when Linear's address changed", async t => {
  const of = (org: string, key: string) => `https://linear.app/${org}/issue/${key}`, items = [{ key: "ACME-1", url: of("old", "ACME-1"), byLink: true }], projectOf = (id: string) => id === "w" ? "web" : null;
  const { service } = await setup(t, { linear: { list: async () => ({ status: "ok", issues: [], at: T0, more: false }), get: async (key, url) => ({ ...issue, key, url: url! }), search: async () => ({ status: "ok", issues: [], at: T0, more: false }) }, teamOrgs: async started => teamOrgs({ linked: [["w", items]], started, projectOf }) });
  await service.setSettings({ rules: { ACME: "web" } });
  const plan = async () => (await service.preview({ source: of("new", "ACME-2") })).where;
  assert.equal((await plan()).how, "ambiguous");
  await service.dispatch({ source: of("new", "ACME-3"), projectId: "web" }); await service.settle();
  // Paseo lists no archived workspace, so only the dispatch's record says where it was.
  assert.deepEqual([(await plan()).how, (await plan()).projectId], ["rule", "web"]);
});

test("every-linear-server-feeds-the-queue: a workspace is one organization's work: its dispatch's, else its first issue's by a given link", () => {
  const i = (org: string, byLink = true, key = "ACME-1") => ({ key, url: `https://linear.app/${org}/issue/${key}`, byLink });
  const work = (items: ReturnType<typeof i>[], started: [string, string] | null = null) => teamOrgs({ linked: [["w", items]], projectOf: () => "web", started: started ? [{ state: "created", workspaceId: started[0], projectId: "web", source: { kind: "linear", key: "ACME-1", title: "", url: i(started[1]).url } }] : [] }).ACME;
  assert.deepEqual([work([i("a")]), work([i("a", false)]), work([i("a"), i("b", true, "ACME-2")]), work([i("a", false), i("b", true, "ACME-2")]), work([i("a", false), i("a", true, "ACME-2")])], [{ a: { web: 1 } }, { a: {} }, { a: { web: 1 }, b: {} }, { a: {}, b: {} }, { a: { web: 1 } }]);
  assert.deepEqual([work([i("a"), i("b", true, "ACME-2")], ["w", "a"]), work([i("b", true, "ACME-2")], ["gone", "a"])], [{ a: { web: 1 }, b: {} }, { a: { web: 1 }, b: { web: 1 } }], "counted once, and also when archived");
});

test("every-linear-server-feeds-the-queue: over every split of two organizations' work, a rule goes to who works in its project, and where that can't be told Dispatch asks", () => {
  const P = (id: string) => ({ id, name: id, repo: null, worktree: true }), n = [0, 1, 2, 3, 7];
  for (const aw of n) for (const aa of n) for (const bw of n) for (const ba of n) {
    const learned = { ACME: { web: aw + bw, app: aa + ba } }, at = (orgs: TeamOrgs, rules: Record<string, string>, projects = [P("web"), P("app")]) => resolveWhere({ source: { kind: "linear", team: "ACME", repo: null, url: "https://linear.app/a/issue/ACME-1" }, projects, rules, learned, orgs, lastProjectId: null, noTeam: "last" });
    const both: TeamOrgs = { ACME: { a: { web: aw, app: aa }, b: { web: bw, app: ba } } }, says = `a ${aw}/${aa}, b ${bw}/${ba}`;
    const own = aw + aa >= 2 && aw / (aw + aa) >= 0.7 ? "web" : aw + aa >= 2 && aa / (aw + aa) >= 0.7 ? "app" : null;
    const w = at(both, { ACME: "web" }), unsure = aw > 0 && own === "app" && bw >= aw, expect = (!aw && !bw) || unsure ? null : aw ? "web" : own;
    assert.deepEqual([w.projectId, w.saved], [expect, undefined], says);
    if (!expect) assert.match(w.reason, unsure ? /^Which project for ACME\? Your rule for ACME says web, but most of this Linear organization's ACME work is in app\. Your pick isn't saved for ACME\.$/ : /Another Linear organization has a team ACME too/, says);
    assert.deepEqual([at(both, {}).projectId, at(both, {}).how === "ambiguous" ? at(both, {}).saved : undefined], [own, own ? undefined : true], says);
    // The rule's project is gone: it says so, whatever the history.
    const gone = at(both, { ACME: "web" }, [P("app"), P("ops")]); assert.equal(gone.projectId, null, says); assert.match(gone.reason, /^The project saved for ACME isn't in Paseo any more\. Pick one for this start\.$/, says);
    // One organization: its rule, whatever its work, and without one everything counts.
    const one = { ACME: { a: { web: aw } } };
    assert.deepEqual([at(one, { ACME: "web" }).how, at(one, {}).projectId, at({}, {}).projectId], ["rule", at({}, {}).projectId, resolveWhere({ source: { kind: "linear", team: "ACME", repo: null }, projects: [P("web"), P("app")], rules: {}, learned, lastProjectId: null, noTeam: "last" }).projectId], says);
  }
});

test("a pick is said to be saved only when the team has no rule", () => {
  const P = (id: string) => ({ id, name: id, repo: null, worktree: true }), note = (rules: Record<string, string>, picked?: string) => { const w = resolveWhere({ source: { kind: "linear", team: "ACME", repo: null }, projects: [P("web"), P("app")], picked, rules, learned: {}, lastProjectId: null, noTeam: "last" }); return [!!w.saved, ambiguousNote("ACME", w.reason, w.saved).note]; };
  assert.deepEqual([note({}), note({ ACME: "old" }), note({ ACME: "web" }, "old"), note({}, "old")], [
    [true, "Your pick is saved for ACME. Change it in Settings → Dispatch."], [false, "The project saved for ACME isn't in Paseo any more. Pick one for this start. Change it in Settings → Dispatch."],
    [false, "That project isn't in Paseo any more. Pick another. Change it in Settings → Dispatch."], [true, "That project isn't in Paseo any more. Pick another. Your pick is saved for ACME. Change it in Settings → Dispatch."]]);
});
