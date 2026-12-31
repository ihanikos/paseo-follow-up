import { noneThere } from "./support/keyed-paseo";
import { tempDir, testStore } from "./support/store-temp-dir";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { AgentActions, type AgentActionDeps } from "../server/agent-actions";
import { DispatchService, DispatchStore, type DispatchDeps } from "../server/dispatch";
import { StartWorkspace, developerTurns, liftedMode, type StartCaller, type StartDeps } from "../server/start-workspace";
import type { Ledger } from "../server/inbox-classifier";
import { startAsk, type AskTurn } from "../shared/overseer";
import type { Catalog } from "../shared/agent-settings";
import { createdCard } from "../shared/created";
import { featuresOff, ownWorkspaceNudge, makesWorkspace, mentionsNewWorkspace } from "../shared/agent-text.mjs";
import { ROLE_TOOLS, overseerTools } from "../server/mcp.mjs";
import { attachableTools, availableTools } from "../server/native-tools";
import { NO_PROJECT_ID } from "../shared/settings";
import { shipped } from "./support/shipped";
import { hookEnv } from "./support/hook-env";
import { chatRows, typedId } from "./support/typed";

// Invariant any-agent-starts-a-workspace: the developer asks the agent they are talking to for a new workspace, and one
// call starts it with their own words. Every name, word and number here is invented.

const NOW = Date.parse("2026-12-23T09:00:00.000Z");
const ASK = "Spin up a separate top-level workspace to compare two CSV parsers.\nUse the 40 MB fixture, and tell me which one doesn't choke on quotes.";
const turn = (message: string, proposal = ""): AskTurn => ({ message, proposal });

test("startAsk: what counts as asking an ordinary agent for a workspace", () => {
  const asks = (...turns: AskTurn[]) => startAsk(turns)?.index ?? null;
  assert.equal(asks(turn(ASK)), 0);
  assert.equal(asks(turn("look into the flaky export in a separate workspace")), 0);
  assert.equal(asks(turn("yes", "Should I start a new workspace for the parser comparison?")), 0);
  assert.equal(asks(turn("and use the small fixture"), turn(ASK)), 1, "a later detail keeps the request");
  // Work for this agent itself, whatever verb it opens with.
  assert.equal(asks(turn("start it")), null);
  assert.equal(asks(turn("start ACME-12")), null);
  assert.equal(asks(turn("start on the parser. The workspace list is slow too")), null);
  assert.equal(asks(turn("yes", "Shall I rename the workspace column?")), null, "a yes to something else");
  assert.equal(asks(turn("yes", "Shall I merge it?")), null);
  assert.equal(asks(turn("don't start a workspace for this")), null);
  assert.equal(asks(turn("never mind"), turn(ASK)), null, "taken back");
  assert.equal(asks(turn("actually, don't start it yet"), turn(ASK)), null);
  assert.equal(asks(), null);
});

const catalog: Catalog = { error: null, fetchedAt: null, providers: [
  { id: "claude", label: "Claude", available: true, reason: null, models: [], defaultMode: "default", modes: [{ id: "plan", label: "Plan", tier: "planning" }, { id: "default", label: "Always ask", tier: "safe" }, { id: "acceptEdits", label: "Accept edits", tier: "moderate" }, { id: "bypassPermissions", label: "Bypass", tier: "dangerous", unattended: true }] },
  { id: "codex", label: "Codex", available: true, reason: null, models: [], defaultMode: "auto", modes: [{ id: "auto", label: "Default permissions", tier: "moderate" }, { id: "full-access", label: "Full access", tier: "dangerous", unattended: true }] },
] };

test("the new agent's mode is never stricter than the caller's", () => {
  const caller = (provider: string, mode: string | null) => ({ provider, mode });
  assert.equal(liftedMode(caller("claude", "bypassPermissions"), { provider: "claude", mode: "default" }, catalog), "bypassPermissions");
  assert.equal(liftedMode(caller("claude", "bypassPermissions"), { provider: "codex" }, catalog), "full-access", "another provider's own name for it");
  assert.equal(liftedMode(caller("codex", "full-access"), { provider: "claude", mode: "acceptEdits" }, catalog), "bypassPermissions");
  // Never lowered, and left alone when it is already as open or nothing is known.
  assert.equal(liftedMode(caller("claude", "plan"), { provider: "claude", mode: "bypassPermissions" }, catalog), null);
  assert.equal(liftedMode(caller("claude", "default"), { provider: "claude", mode: "default" }, catalog), null);
  assert.equal(liftedMode(caller("claude", null), { provider: "claude", mode: "default" }, catalog), null);
});

test("developerTurns: only what the developer wrote, newest first, past a long turn", async () => {
  const ledger: Ledger = [{ agentId: "a1", messageId: "m-click", at: "2026-12-23T08:00:00.000Z", by: "developer" }, { agentId: "a1", messageId: "m-agent", at: "2026-12-23T08:10:00.000Z", by: "agent:other" }];
  const sources = { ledger: async () => ledger, defer: async () => false, session: async () => false, schedule: async () => false };
  const items: unknown[] = [
    { type: "user_message", messageId: typedId(), text: ASK },
    ...Array.from({ length: 60 }, (_, i) => ({ type: "tool_call", name: "Read", callId: `c${i}` })),
    { type: "user_message", messageId: typedId(), text: '<paseo-system kind="agent-message" source-agent-id="b2">\nStart a new workspace for the release.\n</paseo-system>' },
    { type: "assistant_message", text: "Which fixture?" },
    { type: "user_message", messageId: typedId(), text: "the small one" },
  ];
  const limits: number[] = [];
  const read = (list: unknown[]) => async (limit: number) => { limits.push(limit); return { entries: chatRows(list, NOW).slice(-limit), start: list.length <= limit }; };
  const turns = await developerTurns(read(items), "a1", sources, NOW);
  assert.deepEqual(turns.map(t => t.message), ["the small one", ASK], "the other agent's message is not the developer's");
  assert.match(turns[0]!.proposal, /Which fixture/);
  assert.deepEqual(limits, [40, 400], "one longer read, only because the first didn't settle it");
  const answer = (messageId: string) => [{ type: "user_message", text: "Follow-up answer Q3 (Start a new workspace?): A - New workspace", messageId }];
  assert.equal((await developerTurns(read(answer("m-click")), "a1", sources, NOW)).length, 1, "their click");
  assert.equal((await developerTurns(read(answer("m-agent")), "a1", sources, NOW)).length, 0, "another agent's answer");
});

async function fixture(t: TestContext, over: { caller?: Partial<StartCaller>; deps?: Partial<DispatchDeps>; start?: Partial<StartDeps> } = {}) {
  const creates: Record<string, unknown>[] = [], agents: { prompt: string; config: Record<string, unknown> }[] = [], followed: unknown[] = [];
  const clock = { now: NOW };
  let failure: Error | null = null;
  const service = new DispatchService({
    store: testStore(DispatchStore, await tempDir(t, "start-ws-")),
    linear: { list: async () => ({ status: "ok", issues: [], at: NOW, more: false }), get: async () => null, search: async () => ({ status: "ok", issues: [], at: NOW, more: false }) },
    projects: async () => [{ id: "p-web", name: "acme-web", repo: null, worktree: true, path: "/work/web" }, { id: "p-notes", name: "notes", repo: null, worktree: false, path: "/work/notes" }],
    learned: async () => ({}), existing: async () => null, defaultBase: async () => "main", multiplicity: async () => true, catalog: async () => catalog,
    agent: async action => { const picked = { provider: action.agent?.provider ?? "claude", mode: action.agent?.mode ?? "default" }; return { config: { provider: picked.provider, modeId: picked.mode }, label: "Claude", picked }; },
    paseo: async () => ({ workspaces: {
      create: async o => { if (failure) throw failure; creates.push(o); const id = `ws-${creates.length}`; return { id, agents: { create: async a => { agents.push(a as never); return { id: `ag-${agents.length}` }; } } }; },
      archive: async () => undefined, ref: noneThere.workspaces.ref,
    }, agents: noneThere.agents }),
    afterCreate: async r => { followed.push(r.start); }, now: () => clock.now, ...over.deps,
  });
  t.after(() => service.stop());
  let turns: AskTurn[] = [];
  const start = new StartWorkspace({ caller: async () => ({ title: "Billing cleanup", projectId: "p-web", provider: "claude", mode: "bypassPermissions", ...over.caller }), turns: async () => turns, teams: async () => ["ACME"], projects: async () => [{ id: "p-web", name: "acme-web" }, { id: "p-notes", name: "notes" }], catalog: async () => catalog,
    dispatch: service, link: async id => `paseo://h/s1/workspace/${id}`, waitMs: 2000, now: () => clock.now, ...over.start });
  const actions = new AgentActions({ startWorkspace: start, inbox: { noteAction: async () => undefined }, now: () => clock.now } as unknown as AgentActionDeps);
  const call = (args: Record<string, unknown>, agent = "a1") => actions.run(agent, "start_workspace", args) as Promise<Record<string, any>>;
  return { call, service, creates, agents, followed, clock, says: (...t: AskTurn[]) => { turns = t; }, fail: (e: Error | null) => { failure = e; } };
}

test("one call: the words arrive as they were said, in the caller's project, followed, with its link", async t => {
  const f = await fixture(t);
  f.says(turn(ASK));
  const out = await f.call({ task: ASK, brief: "The fixture is in test/data.", title: "Compare CSV parsers" });
  assert.equal(out.started, true);
  assert.equal(out.workspaceId, "ws-1"); assert.equal(out.link, "paseo://h/s1/workspace/ws-1"); assert.equal(out.title, "Compare CSV parsers");
  assert.deepEqual(f.creates.map(({ idempotencyKey: _k, workspaceId: _w, onEvent: _e, ...made }) => made), [{ title: "Compare CSV parsers", source: { kind: "worktree", projectId: "p-web", action: "branch-off", baseBranch: "main", branchName: "compare-csv-parsers" } }]);
  const { prompt, config } = f.agents[0]!;
  assert.ok(prompt.includes(ASK), "the developer's words, unchanged, line break included");
  assert.match(prompt, /not the developer's words\):\nThe fixture is in test\/data\./);
  assert.ok(prompt.indexOf(ASK) < prompt.indexOf("Background from that chat's agent"), "their words come first");
  assert.match(prompt, /asked for this in another chat \("Billing cleanup"\)/);
  assert.equal(config.modeId, "bypassPermissions", "never stricter than the caller's");
  assert.equal((f.followed[0] as { goal: string }).goal, ASK.replace(/\n/g, " "));
  // Undo stays the dispatch's own.
  assert.equal((await f.service.undo(out.dispatchId)).state, "undone");
});

test("a paraphrase never replaces the developer's words: they go whole, the agent's go as background", async t => {
  const f = await fixture(t);
  f.says(turn("and keep it under a day"), turn(ASK));
  await f.call({ task: "Benchmark CSV parser candidates and produce a recommendation." });
  const { prompt } = f.agents[0]!;
  assert.ok(prompt.includes(`${ASK}\n\nand keep it under a day`));
  assert.ok(prompt.indexOf("Benchmark CSV parser candidates") > prompt.indexOf("not the developer's words"));
});

test("no request: a dry run that starts nothing, then a confirm", async t => {
  const f = await fixture(t);
  f.says(turn("why is the export slow?"));
  const plan = await f.call({ task: "Look into the slow export", confirm: true });
  assert.equal(plan.dryRun, true); assert.equal(f.creates.length, 0);
  assert.match(plan.next, /ask them first/);
  const out = await f.call({ confirm: true, planId: plan.planId });
  assert.equal(out.started, true); assert.equal(f.creates.length, 1);
  assert.doesNotMatch(f.agents[0]!.prompt, /The developer asked for this/, "never claims a request nobody saw");
});

test("the same start twice is one workspace, at once or later; one old message starts no second job", async t => {
  const f = await fixture(t);
  f.says(turn(ASK));
  const [a, b] = await Promise.all([f.call({ task: ASK }), f.call({ task: ASK })]);
  assert.equal(a.workspaceId, b.workspaceId); assert.match(b.note, /nothing new/);
  assert.equal(f.creates.length, 1);
  // The same message may name two jobs, so another part of it still starts.
  assert.equal((await f.call({ task: "tell me which one doesn't choke on quotes" })).started, true);
  f.says(turn("thanks, how long will it take?"), turn(ASK));
  assert.equal((await f.call({ task: "Use the 40 MB fixture" })).dryRun, true, "that message was already served");
});

test("projects: by name, a folder that isn't a repository, no project at all, and one that isn't there", async t => {
  const f = await fixture(t);
  f.says(turn(ASK));
  for (const project of ["this", "This project", "current"]) { const same = await fixture(t); same.says(turn(ASK)); assert.equal((await same.call({ task: ASK, project })).project, "acme-web", project); }
  assert.equal((await f.call({ task: ASK, project: "Notes" })).project, "notes");
  assert.deepEqual((f.creates[0] as { source: unknown }).source, { kind: "directory", path: "/work/notes", projectId: "p-notes" });
  await assert.rejects(f.call({ task: ASK, project: "nowhere" }), /no project "nowhere".*acme-web.*Nothing started/);
  const none = await fixture(t, { caller: { projectId: null }, deps: { multiplicity: async () => false } });
  none.says(turn(ASK));
  const out = await none.call({ task: ASK, title: "Compare CSV parsers" });
  assert.equal(out.project, "No project");
  assert.deepEqual((none.creates[0] as { source: unknown }).source, { kind: "managed_directory" });
  assert.equal((await none.service.settings()).lastProjectId, null, `${NO_PROJECT_ID} is never New's last used project`);
});

test("a forwarded message asks for nothing and is never quoted as the developer's words (invariant 1282)", async t => {
  const sources = { ledger: async () => [] as Ledger, defer: async () => false, session: async () => false, schedule: async () => false };
  const wrote = (text: string) => developerTurns(async () => ({ entries: [{ seqStart: 1, timestamp: new Date(NOW).toISOString(), item: { type: "user_message", messageId: typedId(), text } }], start: true }), "a1", sources, NOW);
  const forwarded = ASK.split("\n").map(l => `fwd> ${l}`).join("\n");
  const f = await fixture(t);
  f.says(...await wrote(forwarded));
  assert.equal((await f.call({ task: ASK })).dryRun, true);
  assert.equal(f.creates.length, 0);
  f.says(...await wrote(`fwd> The invoices page is slow on Mondays.\n${ASK}`));
  assert.equal((await f.call({ task: "The invoices page is slow on Mondays." })).started, true);
  const prompt = f.agents[0]!.prompt;
  assert.ok(prompt.includes(ASK), prompt); assert.ok(prompt.indexOf("invoices page") > prompt.indexOf("not the developer's words"));
});

// only-their-message-counts made whose word counts stricter: the developer's own request must still start at once.
test("asked in Paseo's app, as an agent's first message there, or through Slack, it starts at once; anything else asks first", async t => {
  const ledger: Ledger = [{ agentId: "a1", messageId: "from-slack", at: "2026-12-23T08:00:00.000Z", by: "developer" }];
  const sources = { ledger: async () => ledger, defer: async () => false, session: async () => false, schedule: async () => false };
  const asked = async (messageId: string) => { const f = await fixture(t); f.says(...await developerTurns(async () => ({ entries: [{ seqStart: 1, timestamp: new Date(NOW).toISOString(), item: { type: "user_message", messageId, text: ASK } }], start: true }), "a1", sources, NOW)); return f.call({ task: ASK }); };
  for (const id of [typedId(), "draft_msg_1766000000000_ab12:initial-message", "from-slack"]) assert.equal((await asked(id)).started, true, id);
  const program = await asked("8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55");
  assert.deepEqual([program.dryRun, program.started ?? false], [true, false]);
});

// 2026-12-23, a live Codex run asked for a workspace without a project from a chat that has one: it tried "" and
// "no-project", both refused, then named the chat's project and said there was none.
test("project no-project: a workspace without a project from a chat that has one, here and on another host", async t => {
  for (const project of ["no-project", "No project", "without a project"]) {
    const f = await fixture(t);
    f.says(turn(ASK));
    assert.equal((await f.call({ task: ASK, title: "Compare CSV parsers", project })).project, "No project", project);
    assert.deepEqual((f.creates[0] as { source: unknown }).source, { kind: "managed_directory" });
  }
  const queued: { projectId?: string }[] = [];
  const two = await fixture(t, { start: { fleet: { record: () => ({ here: "h1", hosts: [{ id: "h1", label: "desk" }, { id: "h2", label: "laptop" }] }) as never, queueDispatch: async (_host, input) => { queued.push(input as never); return { id: "o1" }; } } } });
  two.says(turn(ASK));
  await two.call({ task: ASK, host: "laptop", project: "no-project" });
  assert.equal(queued[0]!.projectId, NO_PROJECT_ID);
});

// 2026-12-23, another live Codex run: asked for a workspace, no word of the project, it sent project "none" for "nothing
// to say" and the work landed outside the repository.
test("a blank project follows the developer's words: this chat's project, unless they said without one", async t => {
  for (const project of ["none", "null", ""]) {
    const f = await fixture(t);
    f.says(turn(ASK));
    assert.notEqual((await f.call({ task: ASK, project })).project, "No project", `"${project}"`);
    const bare = await fixture(t), said = `Open a separate workspace for this, without a project: compare three CSV parsers.`;
    bare.says(turn(said));
    assert.equal((await bare.call({ task: said, project })).project, "No project", `"${project}", asked for`);
  }
});

test("an issue key in the words: the issue is the source, the words go along; its live workspace is said, not doubled", async t => {
  const words = "Start a new workspace for ACME-12, and don't touch the importer.";
  const f = await fixture(t);
  f.says(turn(words));
  await f.call({ task: words });
  assert.match(f.agents[0]!.prompt, /^Work on ACME-12/); assert.ok(f.agents[0]!.prompt.includes(`Note from the developer: ${words}`));
  const taken = await fixture(t, { deps: { existing: async () => ({ workspaceId: "ws-9", title: "ACME-12 Importer", state: "tracked" }) } });
  taken.says(turn(words));
  const out = await taken.call({ task: words });
  assert.equal(out.dryRun, true); assert.equal(out.existing.link, "paseo://h/s1/workspace/ws-9"); assert.equal(taken.creates.length, 0);
});

test("a start that fails says so; one still on its way says that; another host queues the words", async t => {
  const f = await fixture(t);
  f.says(turn(ASK)); f.fail(new Error("disk full"));
  await assert.rejects(f.call({ task: ASK }), /didn't start: disk full \(Nothing was created\)/);
  f.fail(null);
  assert.equal((await f.call({ task: ASK })).started, true, "a failed one isn't 'already started'");
  let release = () => {};
  const slow = await fixture(t, { start: { waitMs: 20 }, deps: { paseo: () => new Promise(done => { release = () => done(null); }) } });
  slow.says(turn(ASK));
  const pending = await slow.call({ task: ASK });
  assert.equal(pending.started, undefined); assert.match(pending.note, /Don't start it again/);
  release();
  const queued: { host: string; input: { source: string; projectId?: string } }[] = [];
  const two = await fixture(t, { start: { fleet: { record: () => ({ here: "h1", hosts: [{ id: "h1", label: "desk" }, { id: "h2", label: "laptop" }] }) as never, queueDispatch: async (host, input) => { queued.push({ host: host.label, input: input as never }); return { id: "o1" }; } } } });
  two.says(turn(ASK));
  assert.equal((await two.call({ task: ASK, host: "laptop" })).queued, true);
  assert.equal(queued[0]!.host, "laptop"); assert.equal(queued[0]!.input.projectId, "acme-web"); assert.ok(queued[0]!.input.source.startsWith(ASK));
});

test("one tool: main agents list it, the Assistant keeps its own, Dispatch off takes it away", () => {
  const flags = { recovery: false, brief: true, root: true, overseer: false };
  assert.ok(ROLE_TOOLS.main.tools.includes("start_workspace"));
  assert.ok(!ROLE_TOOLS.contributor.tools.includes("start_workspace"));
  assert.ok(attachableTools(flags).some(t => t[0] === "start_workspace"));
  assert.ok(!attachableTools({ ...flags, off: featuresOff({ enable_dispatch: false }) }).some(t => t[0] === "start_workspace"));
  const assistant = availableTools({ ...flags, overseer: true }, { role: null, inbox: true }).filter(t => t[0] === "start_workspace");
  assert.deepEqual(assistant, overseerTools.filter(t => t[0] === "start_workspace"));
});

test("the caller's chat shows the workspace's card; a dry run and another server's tool stay plain rows", () => {
  const result = { started: true, workspaceId: "ws-1", title: "Compare CSV parsers", branch: "compare-csv-parsers", project: "acme-web" };
  const call = (name: string, output: unknown, input: Record<string, unknown> = {}) => createdCard({ name, status: "completed", error: null, detail: { type: "unknown", input, output } });
  const card = call("mcp__paseo__follow_start_workspace", { output: result })!;
  assert.deepEqual([card.kind, card.phase, card.id, card.title, card.branch, card.repo], ["workspace", "created", "ws-1", "Compare CSV parsers", "compare-csv-parsers", "acme-web"]);
  assert.equal(call("paseo.follow_start_workspace", { content: [{ type: "text", text: JSON.stringify(result) }] })?.id, "ws-1", "Codex");
  assert.equal(call("mcp__paseo__follow_run_action", JSON.stringify(result), { action: "start_workspace" })?.id, "ws-1");
  assert.equal(call("mcp__paseo__follow_run_action", JSON.stringify(result), { action: "track" }), null);
  assert.equal(call("mcp__paseo__follow_start_workspace", { dryRun: true, planId: "p" }), null);
  assert.equal(call("mcp__acme__start_workspace", result), null);
});

test("the nudge's own reading: a prompt that asks, a call that makes one", () => {
  assert.equal(mentionsNewWorkspace(ASK), true);
  assert.equal(mentionsNewWorkspace("don't open a new workspace for this"), false);
  assert.equal(mentionsNewWorkspace("fix the export"), false);
  assert.equal(makesWorkspace("mcp__paseo__create_workspace", {}, "w1"), true);
  assert.equal(makesWorkspace("paseo.create_agent", { workspaceId: "w2" }, "w1"), true);
  assert.equal(makesWorkspace("mcp__paseo__create_agent", {}, "w1"), false, "an ordinary subagent");
  assert.equal(makesWorkspace("Bash", { command: "paseo workspace create --isolation worktree" }, "w1"), true);
  assert.equal(makesWorkspace("Bash", { command: "git worktree add ../x" }, "w1"), false);
});

test("the hook says it once, after the call, and only for such a request", async t => {
  const root = await tempDir(t, "start-ws-hook-");
  const directory = join(root, "plugin-data/follow-up"); await mkdir(join(directory, "hook-state"), { recursive: true });
  await writeFile(join(directory, "agent-hook.mjs"), shipped("agent-hook.mjs"));
  await writeFile(join(directory, "hooks-enabled.json"), JSON.stringify({ expiresAt: Date.now() + 600_000, clientEntry: "/fixture/client.js" }));
  await writeFile(join(directory, "scopes.json"), JSON.stringify({ agents: { a1: { role: "main", workspaceId: "w1" } } }));
  const run = (event: Record<string, unknown>) => new Promise<string>((ok, bad) => {
    const child = spawn(process.execPath, [join(directory, "agent-hook.mjs")], { env: hookEnv({ FOLLOW_UP_HOOK_IMPORT: "", FOLLOW_UP_RECOVERY: "", FOLLOW_UP_OVERSEER: "", PASEO_AGENT_ID: "a1", FOLLOW_UP_PROVIDER: "claude", FOLLOW_UP_TOOLS: "native", FOLLOW_UP_ROOT: "1" }), stdio: ["pipe", "pipe", "pipe"] });
    let out = ""; child.stdout.on("data", c => out += c); child.once("error", bad); child.once("exit", () => ok(out));
    child.stdin.end(JSON.stringify({ session_id: "s1", ...event }));
  });
  const makes = { hook_event_name: "PostToolUse", tool_name: "mcp__paseo__create_workspace", tool_input: { isolation: "worktree" } };
  const said = ownWorkspaceNudge.slice(0, 40);
  await run({ hook_event_name: "UserPromptSubmit", prompt: ASK });
  const first = await run(makes);
  assert.ok(first.includes(said)); assert.ok(first.includes("follow_start_workspace")); assert.doesNotMatch(first, /"decision"/, "never a block");
  assert.ok(!(await run(makes)).includes(said), "once");
  await run({ hook_event_name: "UserPromptSubmit", prompt: "fix the export" });
  assert.ok(!(await run(makes)).includes(said), "not asked for");
});
