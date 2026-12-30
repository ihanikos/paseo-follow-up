import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AgentActions, type AgentActionDeps, type AgentTool } from "../server/agent-actions";
import { RPC_TOOLS } from "../server/agent-parity";
import { actsOf, ON_A_CARD, type CardAct, type CardTool, type CardWorld } from "../server/card-acts";
import type { CardActsDeps } from "../server/card-runner";
import { Overseer } from "../server/overseer";
import { PrWorkflowStore } from "../server/pr-workflow";
import { saveWorkflow } from "../server/workflow-words";
import { setPrWorkflowRpc } from "../shared/contracts";
import { workflowFor } from "../shared/workflows";
import { needsYou } from "../shared/attention";
import { ASSISTANT_KEY, type State } from "../shared/model";
import { pr, snapshot, workspace } from "./fixtures";
import { heldFixture, NOW } from "./support/held-plans";
import { tempDir, testStore } from "./support/store-temp-dir";

// a-press-runs-any-plan: whatever a card holds, making it, checking it again and looking at it after a restart do nothing,
// and the press does it once. Through the worker's real tools: everything they call is watched, and what isn't known
// here to only read counts as done. A new tool on the list needs its line in `CASES`, or this fails. Invented data only.

const KEY = "example/app#1", AGENT = "a-9", at = new Date(NOW - 3_600_000).toISOString();
/** What only reads. Anything else a tool calls did something. */
const READS = new Set(["store.snapshot", "inbox.list", "display.read", "pins.read", "prActions.rerunTarget", "reviewersFor", "agentTitle", "now", "rpc.validate", "mergeLabels", "workspaces", "fleet.hostOfAgent",
  ...RPC_TOOLS.flatMap(t => t.before ? [`rpc ${t.before.rpc}`] : [])]);
/** Said of what was done, beside it: it isn't the act. */
const SAYS = new Set(["inbox.noteAction", "inbox.noteDelivery"]);

const theState = (): State => ({ version: 1, workspaces: [workspace({
  id: "w1", title: "Refunds", prs: [pr({ snapshot: snapshot({ checks: { state: "failed", failed: ["lint"], running: 0, total: 1 }, reviewers: { author: "sam", requested: [], teams: [], reviewed: [], complete: true } } as never) })],
  batches: [{ id: "b1", state: "pending", createdAt: at, tasks: [{ key: "checks:1", target: KEY, title: "Fix the failing lint on #1", detail: "", kind: "checks" }] }],
  obligations: [{ id: "o1", title: "Rename the menu", status: "blocked", ask: "Which name?", detail: "", revision: 7, createdAt: at, updatedAt: at, source: "agent" }],
  questions: [{ id: "Q2", title: "Wide or tall?", question: "Which banner stays?", options: [{ letter: "A", label: "Wide" }, { letter: "B", label: "Tall" }], recommend: "A", askedBy: "main-agent", askedAt: at, answer: null, closed: null }],
} as never)] }) as unknown as State;
const flow = (id: string, name: string) => ({ id, name, ship: "auto", mergeMethod: "squash", review: "team", reviewComments: "fix", reviewFix: { kind: "builtin" } });
/** What the read beside a setting answers. */
const BEFORE: Record<string, unknown> = {
  "follow.pr-batch-plan": { runs: [{ key: KEY, head: "first-head", reviewers: ["dana"] }], refused: [] },
  "follow.brief-settings": { queue: { sweepAt: "07:00" }, clock: {} }, "follow.compass": { settings: { sources: [], instructions: "", glossary: [], routing: {}, expiry: {}, cadence: "2h" }, plan: null, brief: { queue: {} } },
  "follow.reviewer-settings": { config: { repos: {}, defaults: [] } }, "follow.features": { features: [{ id: "prs", label: "Pull requests", on: true, does: "Lists them.", off: "The page goes away." }] }, "follow.still-needed": {}, "follow.pr-workflow": {},
};
/** One real call of each tool a card can hold. */
const CASES: Record<string, (s: State) => Record<string, unknown>> = {
  send_to_agent: () => ({ agentId: AGENT, text: "Please fix the login page." }),
  answer_question: () => ({ workspaceId: "w1", questionId: "Q2", choice: "A" }),
  add_reviewers: () => ({ prs: [KEY], reviewers: ["dana"] }),
  rerun_checks: () => ({ prs: [KEY] }),
  send_repairs: () => ({ workspace: "w1", batchId: "b1", dry_run: true }),
  pr_batch: () => ({ action: "add_reviewers", keys: [KEY], reviewers: ["dana"] }),
  read: () => ({ agentIds: [AGENT] }), sign_off: () => ({ agentIds: [AGENT] }), snooze: () => ({ agentIds: [AGENT], until: "1h" }), set_finish_flags: () => ({ agentIds: [AGENT], value: false }),
  snooze_workspace: () => ({ workspace: "w1", until: "1h" }),
  dismiss_question: () => ({ workspaceId: "w1", questionId: "Q2" }),
  dismiss_item: s => ({ workspaceId: "w1", key: needsYou(s.workspaces[0]!, NOW)[0]!.key }),
  keep_or_drop_task: () => ({ workspaceId: "w1", obligationId: "o1", answer: "drop" }),
  waive_task: () => ({ workspaceId: "w1", obligationId: "o1", expectedRevision: 7, reason: "The menu goes away." }),
  mark_important: () => ({ workspace: "w1", important: true }),
  pin_workspace: () => ({ workspaceId: "w1", pinned: true }),
  set_display: () => ({ values: { home_sort: "recent" } }),
  set_brief_settings: () => ({ sweepAt: "08:30" }),
  set_compass: () => ({ instructions: "Only the newest." }),
  save_reviewers: () => ({ repo: "example/app", reviewers: [{ name: "Dana", login: "dana" }] }),
  set_pr_workflow: () => ({ repo: "example/app", mergeMethod: "rebase" }),
  set_feature: () => ({ id: "prs", on: false }),
};

/** The worker's own wiring (index.server.ts), over parts that are watched. */
function wired(did: string[], noted: string[] = [], more: { requestReviewers?: unknown; reviewersFor?: unknown } = {}) {
  const reads: string[] = [];
  const state = theState();
  const watch = <T extends object>(path: string, parts: T): T => Object.fromEntries(Object.entries(parts).map(([k, fn]) => [k, typeof fn !== "function" ? fn : (...a: unknown[]) => {
    const name = `${path ? `${path}.` : ""}${k}`, what = k === "call" && path === "rpc" ? `rpc ${String(a[0])}` : name;
    if (READS.has(what)) reads.push(what); else if (SAYS.has(what)) noted.push(what); else did.push(what);
    return (fn as (...a: unknown[]) => unknown)(...a);
  }])) as T;
  const rows = [{ agentId: AGENT, workspaceId: "w1", title: "Page agent", workspaceTitle: "Login page", status: "idle", seq: 3, enable_finish_flags: true, snooze: null, needs: { since: at, reasons: [{ reason: "finished", detail: "Finished", at }] } }] as never[];
  const inbox = watch("inbox", { list: async () => ({ enabled: true, rows }), act: async () => ({ results: [{ agentId: AGENT, ok: true }] }), noteAction: async () => undefined, noteDelivery: async () => undefined });
  const actions = new AgentActions({
    now: () => NOW, reviewersFor: more.reviewersFor ?? (() => []), agentTitle: async () => "Assistant", inbox,
    store: watch("store", { snapshot: async () => structuredClone(state), mutate: async (fn: (s: State) => unknown) => fn(state) }),
    engine: watch("engine", { sendPending: async () => { state.workspaces[0]!.batches[0]!.state = "sent"; return state.workspaces[0]!; }, activate: async () => undefined }),
    prActions: watch("prActions", { requestReviewers: more.requestReviewers ?? (async () => ({ state: "submitted", result: "Asked." })), rerunTarget: async () => ({ workspaceId: "w1", key: KEY, head: "first-head", failedNames: ["lint"], runs: [{ id: 1 }], state: "OPEN" }), rerunChecks: async () => ({ state: "submitted", result: "Asked." }) }),
    display: watch("display", { read: async () => ({ revision: "1", values: { home_sort: "priority" } }), write: async () => ({}) }),
    pins: watch("pins", { read: async () => ({ title: "Refunds", pinnedAt: null }), set: async () => ({ pinnedAt: at }) }),
    rpc: watch("rpc", { validate: async (_m: string, input: unknown) => input, call: async (method: string) => BEFORE[method] ?? {} }),
  } as unknown as AgentActionDeps);
  const overseer = Object.assign(Object.create(Overseer.prototype) as object, { known: async () => ({ agentId: "assistant" }), d: watch("", { inbox, workspaces: async () => [], enqueue: () => undefined, relay: async () => ({ id: "r1" }), fleet: watch("fleet", { hostOfAgent: () => null, queue: async () => undefined }) }) }) as unknown as Overseer;
  const paseo = { agents: { ref: () => ({ refresh: async () => ({ agent: { id: AGENT, title: "Page agent", status: "idle", workspaceId: "w2" } }), send: async () => { did.push("paseo.send"); } }) } } as never;
  const world = async () => ({ state: structuredClone(state), rows, now: NOW, timeZone: "Europe/Lisbon", workflows: { config: { version: 2, workflows: [flow("team", "Team")], rule: { own: "team", other: "team" }, repos: {} }, logins: ["dana"] } }) as unknown as CardWorld;
  const dry: CardActsDeps["dry"] = async (tool, args, carries) => tool === "send_to_agent" ? { reply: await overseer.sendPlan(paseo, args as never), run: began => overseer.sendPressed(paseo, args as never, began) } : actions.dry("assistant", tool as AgentTool, args, carries);
  return { state, dry, world, actions, reads };
}

// An agent's step on a pull request is only ever on the worker's own card, over its own gate: tests/pr-steps-gate.test.ts.
// Prepared answers to review comments too: tests/answers-wait-on-one-card.test.ts.
for (const tool of (Object.keys(ON_A_CARD) as CardTool[]).filter(x => x !== "pr_step" && x !== "pr_answers")) test(`${tool}: its card does nothing until the press, and the press does it once`, async t => {
  assert.ok(CASES[tool], `${tool} is new on a card: give it a real call in CASES, and what it calls that only reads in READS`);
  const did: string[] = [], noted: string[] = [], real = wired(did, noted), f = await heldFixture(t), d = (f.parts.acts as unknown as { d: object }).d;
  for (const [k, value] of Object.entries({ dry: real.dry, world: real.world })) Object.defineProperty(d, k, { value, configurable: true });
  const planId = randomUUID(); f.tools.plans.set(planId, { tool, args: CASES[tool]!(real.state) });
  const id = await f.card("Shall I?", [{ label: "Yes", approves: [planId] }, { label: "Leave it" }]);
  assert.deepEqual(did, [], "making the card");
  const [act] = actsOf(await f.question(id)); assert.equal(act!.tool, tool);
  const runner = f.parts.acts as unknown as { by: number; same(a: CardAct): Promise<unknown>; lookUp(a: CardAct, why: string, cause: string, since: number): Promise<unknown> };
  runner.by = Date.now() + 60_000;
  assert.equal(typeof await runner.same(act!), "function", `checking it again: ${String(await runner.same(act!))}`);
  assert.deepEqual(did, [], "checking it again");
  await runner.lookUp(act!, "Cut off.", "It restarted.", NOW);
  assert.deepEqual([did, noted], [[], []], "looking after a restart");
  await f.press(id, "A", undefined, undefined, [], { starts: `do:${act!.id.slice(0, 8)}`, whole: true } as never); await f.settle();
  assert.equal(did.length, 1, `the press: ${did.join(", ") || "nothing"}`);
  await f.press(id, "A").catch(() => undefined); await f.settle();
  assert.equal(did.length, 1, "a second press");
});

test("a tool that would act without a plan can't be on a card: it is refused before it is called", async () => {
  const did: string[] = [], { dry } = wired(did);
  for (const [tool, args] of [["track", { workspace: "w1" }], ["set_auto_send", { workspace: "w1", value: true }], ["clear_hold", { workspace: "w1" }]] as const) await assert.rejects(dry(tool as CardTool, args, {}), /can't be on a card/, tool);
  // Whatever the arguments say.
  await dry("send_repairs", { workspace: "w1", batchId: "b1", dry_run: false }, {}); await dry("mark_important", { workspace: "w1", important: true, confirm: true, planId: "p" }, {});
  assert.deepEqual(did, []);
});

test("what a card's press marks important is the developer's mark; an agent's own call is that agent's", async () => {
  const real = wired([]), by = () => real.state.workspaces[0]!.important?.by;
  await (await real.dry("mark_important", { workspace: "w1", important: true }, {})).run(() => undefined);
  assert.equal(by(), "developer");
  real.state.workspaces[0]!.important = null;
  const { planId } = await real.actions.run("a-2", "mark_important", { workspace: "w1", important: true }) as { planId: string };
  await real.actions.run("a-2", "mark_important", { confirm: true, planId });
  assert.equal(by(), "agent:a-2");
});

test("a press that was given up on while it still read writes no display setting and sends no repairs", async () => {
  for (const [tool, args] of [["set_display", { values: { home_sort: "recent" } }], ["send_repairs", { workspace: "w1", batchId: "b1" }]] as const) {
    const did: string[] = [], order: string[] = [], real = wired(did), { run } = await real.dry(tool as CardTool, args, {});
    await assert.rejects(run(() => { throw new Error("given up"); }), /given up/, tool); assert.deepEqual(did, [], tool);
    // It begins after the last read, right before the write.
    real.reads.length = 0; await run(() => { order.push(...real.reads, "began"); });
    assert.deepEqual([order, did.length], [tool === "set_display" ? ["display.read", "began"] : ["began"], 1], tool);
  }
});

test("a card's reviewers are the ones it showed, whoever is the default when it runs", async () => {
  const asked: unknown[][] = [], real = wired([], [], { requestReviewers: async (...a: unknown[]) => { asked.push(a); return { state: "submitted", result: "Asked." }; }, reviewersFor: () => [{ name: "Dana", login: "dana" }, { name: "Lee", login: "lee" }] });
  await (await real.dry("add_reviewers", { prs: [KEY] }, {})).run(() => undefined);
  assert.deepEqual(asked, [["w1", KEY, undefined, ["dana", "lee"]]]);
});

test("a rerun is compared by the commit it reruns, not by the one the list showed", async () => {
  const real = wired([]), { reply } = await real.dry("rerun_checks", { prs: [KEY] }, {}), said = ON_A_CARD.rerun_checks!.say(reply, {}, { state: { workspaces: [] } } as unknown as CardWorld);
  assert.equal(typeof said === "string" ? said : said.items[0]!.exact, JSON.stringify(["first-head", ["lint"]]));
});

/** The workflow tool with its real contract, over the store it really saves to. */
async function shipping(t: Parameters<typeof heldFixture>[0]) {
  const dir = await tempDir(t, "card-workflow-save-"), store = testStore(PrWorkflowStore, dir, { gtInstalled: async () => false, signedIn: async () => false, initialised: async () => false }), logins = ["dana"], at: { between: (() => Promise<unknown>) | null } = { between: null };
  const save = (input: unknown) => store.mutate(c => saveWorkflow(c, setPrWorkflowRpc.input.parse(input), logins));
  const rpc = { validate: async (_m: string, input: unknown) => setPrWorkflowRpc.input.parse(input), call: async (method: string, input: unknown) => { if (method !== setPrWorkflowRpc.name) return {}; await at.between?.(); at.between = null; return save(input); } };
  const actions = new AgentActions({ store: { snapshot: async () => theState() }, inbox: { noteAction: async () => undefined }, engine: {}, prActions: {}, rpc } as unknown as AgentActionDeps);
  const f = await heldFixture(t), d = (f.parts.acts as unknown as { d: object }).d;
  const dry: CardActsDeps["dry"] = (tool, args, carries) => actions.dry("assistant", tool as AgentTool, args, carries);
  const world = async () => ({ state: theState(), rows: [], now: NOW, timeZone: "Europe/Lisbon", workflows: { config: await store.read(), logins } }) as unknown as CardWorld;
  for (const [k, value] of Object.entries({ dry, world })) Object.defineProperty(d, k, { value, configurable: true });
  const card = (...changes: Record<string, unknown>[]) => f.card("Shall I?", [{ label: "Yes", approves: changes.map(args => { const id = randomUUID(); f.tools.plans.set(id, { tool: "set_pr_workflow", args }); return id; }) }, { label: "Leave it" }]);
  /** Whether agents merge in a repository without a person's review. */
  const alone = async (repo: string) => { const c = await store.read(); return workflowFor(c, repo, logins).workflow.review === "none"; };
  return { f, store, save, actions, at, card, alone };
}

test("a workflow edited after the press was checked isn't saved over: the real tool, its contract and the store it saves to", async t => {
  const { f, store, save, actions, at, card } = await shipping(t), press = async () => { await f.press(await card({ repo: "example/app", workflow: "Agent merges" })); await f.settle(); };
  at.between = () => save({ edit: { workflow: "Agent merges", mergeMethod: "rebase" } });
  await press();
  assert.equal((await store.read()).repos["example/app"], undefined, "nothing was saved");
  assert.match(f.told().at(-1)!, /Not done: .*changed since the card showed it, so nothing was changed/);
  assert.match(f.asked.at(-1)!.options[0]!.consequence!, /merge method rebase/, "the new card says what it is now");
  await press();
  assert.equal((await store.read()).repos["example/app"]!.workflow, "agent-merges");
  await assert.rejects(actions.run("a-2", "set_pr_workflow", { repo: "example/app", workflow: null, shown: "x" }), /shown/, "no agent gives it itself");
});

test("changes of how pull requests ship are never saved in part: an option holds one, and one call holds what belongs together", async t => {
  const { f, store, card, alone } = await shipping(t), use = { repo: "example/app", workflow: "Agent merges" }, person = { edit: { workflow: "Agent merges", review: "team" } };
  for (const pair of [[use, person], [person, use], [use, { repo: "example/app", mergeQueue: { kind: "label", label: "land-it" } }], [{ edit: { workflow: "Agent merges", mergeMethod: "rebase" } }, { edit: { workflow: "Agent merges", reviewComments: "fix" } }]])
    await assert.rejects(card(...pair), /Put both into one call/, JSON.stringify(pair));
  assert.deepEqual((await store.read()).repos, {});
  const id = await card({ ...use, ...person });
  // A card from before two were refused: nothing of it is saved, and its new card asks for one plan.
  const q = await f.question(id), other = await f.parts.acts.freeze(randomUUID(), "set_pr_workflow", { rule: { other: "Agent merges" } });
  await f.parts.store.mutateWorkspace(ASSISTANT_KEY, w => { const old = w.questions.find(x => x.id === q.id)!; old.acts = [...actsOf(old), { ...other, letter: "A", state: "held" }]; });
  await f.press(id, "A", undefined, undefined, [], { starts: actsOf(await f.question(id)).map(a => `do:${a.id.slice(0, 8)}`).join(","), whole: true }); await f.settle();
  assert.deepEqual([(await store.read()).repos, await alone("example/app")], [{}, false]);
  assert.match(f.told().at(-1)!, /Not done: .*Put both into one call/); assert.equal(f.asked.at(-1)!.options[0]!.label, "Plan it again");
  await f.press(await card({ ...use, ...person })); await f.settle();
  assert.equal((await store.read()).repos["example/app"]!.workflow, "agent-merges"); assert.equal(await alone("example/app"), false, "a person still reviews there");
});
