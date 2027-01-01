import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { AGENT_TOOLS, AgentActions, READ_ONLY_TOOLS, type AgentActionDeps, type AgentTool } from "../server/agent-actions";
import { PrAnswers } from "../server/pr-answers";
import { CardActs, CardWorkers } from "../server/card-runner";
import { actOption, isStepCard } from "../server/card-acts";
import { FREE, HELD } from "../server/held-acts";
import { gainLines, gains, gainsSaid, gainsTitle, LOOSENS, noteStopped, type Gain, PR_WRITES, stepAct, StepGate, stepPlan, stepSaid, TOOL_STEP, type StepArgs, type StepContext } from "../server/pr-steps-gate";
import { RPC_TOOLS } from "../server/agent-parity";
import { developerAnswer, dismissQuestion, recordAnswer, replacedBy, undoDismiss, withdrawQuestion } from "../server/questions";
import { rpcBridge } from "../server/rpc-bridge";
import { Store } from "../server/store";
import { coveredBy, type Act } from "../server/their-word";
import { TheirWord, type TurnNow } from "../server/their-word-gate";
import { leaving, startsOf } from "../server/held-plans";
import { ListCache } from "../server/list-cache";
import { agentActor, DEVELOPER } from "../shared/actor";
import { listRpc } from "../shared/contracts";
import { chipActs, rowChips } from "../shared/row-chips";
import { BATCH_ACTIONS } from "../shared/pr-inbox";
import { BATCH_STEP, SETTABLE_STEPS, stepAllowed } from "../shared/pr-steps";
import { closeAsk, isOpen, QUESTION_ASK_TITLE_MAX, underTitle, type Question } from "../shared/questions";
import { textsOf, workflowSaid } from "../server/workflow-gains";
import { workflowWords } from "../server/workflow-words";
import { needsYou } from "../shared/attention";
import { deckCards } from "../shared/catch-up";
import { rowLine, workspaceHeadline } from "../shared/headline";
import { ASSISTANT_KEY, assistantAsks, assistantRecord, type State, type Workspace } from "../shared/model";
import { activity, BY_AGENT } from "../shared/activity";
import { ChannelDecisions } from "../server/telegram-decisions";
import { applyChange, emptyPrWorkflowConfig, prWorkflowConfigSchema, workflowFor } from "../shared/workflows";
import { clock, pr, snapshot, workspace } from "./fixtures";
import { until } from "./support/until";
import { tempDir, testStore } from "./support/store-temp-dir";
import { z } from "zod";

// a-pr-step-needs-permission: an agent's step on a pull request runs on the PR workflow, on the developer's own word, or on their press, and else nothing runs. Invented data only.

const KEY = "example/app#1", ME = "main-agent";
/** Each line of the chat two seconds after the one before it. */
const rowAt = (i: number) => clock - 60_000 + i * 2_000;

async function world(t: TestContext, o: { config?: ReturnType<typeof emptyPrWorkflowConfig>; mine?: boolean | null; tracked?: boolean; assistant?: string } = {}) {
  const dir = await tempDir(t, "pr-steps-"), store = testStore(Store, dir);
  const people = { author: "sam", requested: [] as string[], teams: [] as string[], reviewed: [] as string[], complete: true };
  await store.mutate(s => { s.workspaces = [workspace({ prs: [pr({ snapshot: snapshot({ reviewers: people }) })], ...(o.tracked === false ? { enable_tracking: false } : {}) })]; });
  const w = { chat: [] as { user?: string; assistant?: string; id?: string }[], unread: false, settingDown: false, saveFails: false, mine: o.mine === undefined ? true : o.mine, head: "h1", closed: false, ran: [] as string[], stopped: [] as string[], refuses: false, config: o.config ?? emptyPrWorkflowConfig(), sent: [] as string[], saved: [{ login: "dana-k", name: "Dana Kim" }] };
  const say = (user: string, id = `msg_${rowAt(w.chat.length)}_line${w.chat.length}`) => w.chat.push({ user, id });
  const theirWord = () => new TheirWord({
    directory: dir, applies: async c => c === o.assistant, turn: (): TurnNow => ({ id: "t1", at: null }),
    read: async (_id, limit) => { if (w.unread) throw new Error("Timeout"); return { entries: w.chat.map((l, i) => ({ seqStart: i, timestamp: new Date(rowAt(i)).toISOString(), turnId: "t1", item: l.user !== undefined ? { type: "user_message", text: l.user, messageId: l.id } : { type: "assistant_message", text: l.assistant } })).slice(-limit), start: true } as never; },
    sources: { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false }, known: async () => ({ workspaces: [], prs: [KEY] }),
    holder: async () => { throw new Error("unused"); }, store, mode: async () => "work-around", over: async () => new Map(), now: () => clock,
  });
  let word = theirWord();
  // The forge: what a batch would do and what it did.
  const plan = (i: { action: string; keys: string[]; reviewers?: string[] }) => ({ action: i.action, first: [], runs: w.closed ? [] : i.keys.map(key => ({ key, head: w.head, ...(i.reviewers ? { reviewers: i.reviewers } : {}) })), refused: w.closed ? i.keys.map(key => ({ key, why: "it was closed" })) : [] });
  const any = z.any(), does = (what: string) => ({ input: any, run: (i: any) => { w.ran.push([what, i.action, ...(i.reviewers ?? [])].join(" ")); return { results: (i.keys ?? [i.key]).map((key: string) => ({ key, state: "submitted", result: "Done." })), refused: [] }; } });
  const bridge = rpcBridge(new Map<string, any>([["follow.pr-batch-plan", { input: any, run: plan }], ["follow.pr-batch", does("batch")], ["follow.set-pr-workflow", { input: any, run: () => ({}) }], ["follow.settings-use-host", { input: any, run: () => ({}) }], ["follow.pr-thread", does("thread")], ["follow.pr-thread-plan", { input: any, run: () => ({ where: "src/app.ts, line 4", newest: "c1", resolved: false }) }], ["follow.pr-review-act", does("review")], ["follow.pr-review-plan", { input: any, run: (i: any) => ({ refused: null, event: i.event, body: "Nice.", threads: [] }) }]]), () => ({}));
  const context: StepContext = { call: (m, i) => bridge.call(m, i), workspace: async id => ({ title: id, url: null }), mergeLabels: async () => ({ merge: ["land-it"], fast: [] }), saved: () => w.saved, into: async () => "main" };
  const deps: AgentActionDeps = {
    store, rpc: bridge, stoppedMerge: async (keys, why) => { w.stopped.push(`${keys.join(",")} ${why}`); }, now: () => clock, reviewersFor: () => w.saved,
    prActions: { prepare: async (wid, key, kind) => ({ id: "p1", workspaceId: wid, target: key, kind, expiresAt: new Date(clock + 60_000).toISOString(), blockers: w.closed ? ["It was closed."] : [], prs: [{ key, title: null, blockers: [] }] }) as never, confirm: async (_id, scope) => { w.ran.push(`merge ${scope}`); return { state: "submitted", result: "Merge submitted" }; }, requestReviewers: async (_w, key, logins, defaults) => { if (w.refuses) throw new Error("GitHub said no"); w.ran.push(`ask ${[...(logins ?? defaults ?? [])].join(" ")} on ${key}`); return { state: "submitted", result: "Asked." }; } },
    engine: { sendPending: async () => { throw Error("unused"); }, activate: async () => { throw Error("unused"); } }, inbox: { list: async () => ({ enabled: true, rows: [] }), act: async () => ({ results: [] }), noteAction: async () => undefined },
  };
  const press = new AgentActions(deps);
  // One thread that waits for an answer: it is as open as its pull request.
  const answers = new PrAnswers({ directory: dir, store, now: () => clock, mode: async () => "work-around", asked: () => undefined, allowed: async () => false, reply: async () => undefined, resolve: async () => undefined, read: async () => ({ where: "src/app.ts:4", last: "c1" }),
    tails: async (_key, want) => ({ open: !w.closed, threads: new Map(want.map(id => [id, { resolved: false, canReply: true, canResolve: true, comments: [{ id: "c1", author: "dana", body: "Please rename this", at: clock - 60_000 }] }])) }) });
  t.after(() => answers.stop());
  const cards = (at: string | undefined = "workspace") => new CardActs({ ...(at === ASSISTANT_KEY ? {} : { at }), store, reachable: async () => true, asked: () => undefined, send: async id => { w.sent.push(id); }, retryMs: 5,
    dry: (tool, args) => tool === "pr_answers" ? answers.plan(args as never) : stepPlan(args as StepArgs, { always: async change => { if (w.saveFails) throw new Error("The disk is full"); const { answered, ...input } = change; applyChange(w.config, input, ["sam"], answered); }, dry: (by, tool, given) => press.dry(by, tool, given), context, heads: async () => new Map([[KEY, w.head]]), setting: async tool => ({ label: "Change it", ...(tool === "set_pr_workflow" ? { detail: "In example/app, agents then do this without asking you:\n- Merge" } : {}), items: [{ key: "workflow", name: "changing it", exact: "x" }] }) }),
    world: async () => ({ state: await store.snapshot(), rows: [], now: clock, timeZone: null, workflows: null }) });
  let runner = cards();
  const gate = new StepGate({ assistant: async c => c === o.assistant, holder: async () => (await store.snapshot()).workspaces.find(x => x.enable_tracking) ?? null, store, mode: async () => "work-around", asked: () => undefined, now: () => clock, mine: async () => w.mine,
    workflow: async repo => { if (w.settingDown) throw new Error("Can't read"); return workflowFor(w.config, repo, ["sam"]).workflow; }, saidNo: (...a) => word.saidNo(...a), word: (c, act, work, as) => word.run(c, act, work, as), answers, freeze: (_w, args) => runner.freeze(crypto.randomUUID(), "pr_step", args) });
  const agent = new AgentActions({ ...deps, theirWord: { applies: async c => c === o.assistant, run: (c, a, work) => word.run(c, a, work), workspace: context.workspace, mergeLabels: context.mergeLabels },
    prSteps: { run: (...a) => gate.run(...a), loosen: (...a) => gate.loosen(...a), held: (...a) => gate.held(...a), saved: context.saved, into: context.into, more: async () => ["In example/app, agents may then merge by themselves."] } });
  const act = async (tool: AgentTool, args: Record<string, unknown>, by = ME) => {
    const dry = await agent.run(by, tool, args) as { planId: string };
    assert.ok(dry.planId, JSON.stringify(dry));
    return await agent.run(by, tool, { ...(tool.startsWith("pr_") || tool === "use_host_settings" ? args : {}), confirm: true, planId: dry.planId }) as { ran?: boolean; card?: string; why?: string; next?: string };
  };
  const questions = async () => (await store.snapshot()).workspaces[0]!.questions as Question[];
  const answer = async (id: string, choice: string, runs = true, shown?: { starts?: string; whole?: boolean }) => { await store.mutateWorkspace("workspace", x => { developerAnswer(x, id, choice, undefined, "send", clock, DEVELOPER, shown && { shown }); }); if (runs) { await runner.run(id); await runner.settle(); await answers.answered("workspace"); } };
  return { w, turnEnded: () => answers.turnEnded(ME), say, act, questions, answer, store, bridge, restart: () => { word = theirWord(); runner = cards(); }, runner: () => runner, cards };
}
const batch = (action: string, more: Record<string, unknown> = {}) => ({ action, keys: [KEY], ...more });
const noReview = () => { const c = emptyPrWorkflowConfig(); applyChange(c, { repo: "example/app", review: "none" }, ["sam"]); return c; };

test("what works by a setting today keeps working, on the settings as they are saved today", async t => {
  // A file from 2.11, without `steps`.
  const saved = prWorkflowConfigSchema.parse(JSON.parse(JSON.stringify(noReview())));
  const f = await world(t, { config: saved });
  assert.equal(((await f.act("merge", { pr: KEY })) as { state?: string }).state, "submitted");
  for (const a of ["merge", "auto_merge", "ready", "retarget"]) await f.act("pr_batch", batch(a));
  await f.act("pr_batch", batch("add_labels", { labels: ["land-it"] }));
  assert.deepEqual(f.w.ran, ["merge target", "batch merge", "batch auto_merge", "batch ready", "batch retarget", "batch add_labels land-it"]);
  for (const a of ["auto_merge_off", "dequeue", "rerun_checks"]) await f.act("pr_batch", batch(a, a === "rerun_checks" ? {} : { reason: "The base moved, so it would merge the wrong thing." }));
  assert.equal(f.w.ran.length, 9, "stopping a merge and rerunning checks never wait");
  assert.deepEqual(await f.questions(), []);
  const thread = await f.act("pr_reply", { key: KEY, thread: "T1", body: "Fixed." });
  assert.equal(thread.ran, false, "nobody picked that agents reply by themselves (answers-wait-on-one-card)");
  assert.equal(f.w.ran.length, 9);
});

test("No review allows nothing else, and nothing on somebody else's pull request", async t => {
  const f = await world(t, { config: noReview() });
  for (const [a, more] of [["add_reviewers", { reviewers: ["dana-k"] }], ["draft", {}], ["add_assignees", { assignees: ["lee"] }]] as const) assert.equal((await f.act("pr_batch", batch(a, more))).ran, false, a);
  await f.act("pr_batch", batch("add_labels", { labels: ["docs"] }));
  assert.deepEqual(f.w.ran, ["batch add_labels docs"]);
  f.w.mine = false; f.w.ran = [];
  assert.equal((await f.act("merge", { pr: KEY })).ran, false);
  f.w.mine = null;
  assert.equal((await f.act("pr_batch", batch("ready"))).ran, false, "nobody knows whose it is");
  assert.deepEqual(f.w.ran, []);
});

test("without a setting or their word nothing runs: the agent hears it at once, and one card asks exactly that", async t => {
  const f = await world(t);
  f.say("Fix the login test");
  const no = await f.act("add_reviewers", { prs: [KEY], reviewers: ["dana-k", "lee"] });
  assert.deepEqual([no.ran, no.card, f.w.ran], [false, "Q1", []]);
  assert.equal(no.next, "Prepared, and nothing ran: the developer has the card (Q1). That card is the ask: don't ask for the press again, in needs_you or in the chat. Go on with your other work; you hear in this chat when they press. Another command (gh, gt, glab, the API) isn't allowed to do it either.");
  assert.equal((await f.act("add_reviewers", { prs: [KEY], reviewers: ["dana-k", "lee"] })).card, "Q1", "asked twice is one card");
  const [q] = await f.questions();
  assert.equal(q!.title, "Ask Dana Kim (dana-k) and lee to review example/app#1?");
  assert.deepEqual(q!.options.map(o => o.label), ["Do it", "Not now"], "lee isn't saved, so no setting could allow it");
  await f.answer("Q1", "A");
  assert.deepEqual([f.w.ran, f.w.sent], [["ask dana-k lee on example/app#1"], ["Q1"]], "the press runs it, and then the agent hears of it");
  f.restart(); await f.runner().open(); await f.runner().settle();
  assert.equal(f.w.ran.length, 1, "once, also after a restart");
});

test("Always in this repository does the step, and from then on agents take it alone there and nowhere else", async t => {
  const f = await world(t), ask = () => f.act("add_reviewers", { prs: [KEY], reviewers: ["dana-k"] });
  await ask();
  const [q] = await f.questions(), always = q!.options[2]!;
  assert.deepEqual([q!.options.map(o => o.label), always.always], [["Do it", "Not now", "Always in this repository"], "Saving it: agents ask people you saved for reviews by themselves in example/app from now on."]);
  assert.equal(always.consequence, "Does it now. From then on agents ask people you saved for reviews by themselves in example/app, on your own pull requests.");
  await f.answer("Q1", "C");
  assert.deepEqual(f.w.ran, ["ask dana-k on example/app#1"], "once");
  const of = (repo: string) => workflowFor(f.w.config, repo, ["sam"]).workflow;
  assert.deepEqual([of("example/app").steps, of("example/app").answered, of("example/web").steps], [{ reviewers: "agent" }, ["example/app"], undefined]);
  await ask();
  assert.equal(f.w.ran.length, 2, "the next one runs without a card"); assert.equal((await f.questions()).length, 1);
  // Another step there changes the workflow the first answer made, and leaves no second one behind.
  const made = f.w.config.workflows.length, ready = await f.act("pr_batch", batch("ready"));
  await f.answer(ready.card!, "C");
  assert.deepEqual([of("example/app").steps, f.w.config.workflows.length], [{ ready: "agent", reviewers: "agent" }, made]);
});

test("Always is taken as the app presses it: from the list, from the workspace's page and from a row, once each", async t => {
  type Sent = { workspaces: { questions: Question[] }[] };
  const from = {
    list: async (s: State) => (listRpc.output!.parse({ ...new ListCache(x => x.workspaces).answer(s), error: null }) as unknown as Sent).workspaces[0]!.questions[0]!,
    page: async (s: State) => leaving({ workspace: s.workspaces[0]!, error: null }).workspace.questions[0]! as Question,
  };
  for (const [name, read, whole] of [["the card, from the list", from.list, true], ["the card, on the workspace's page", from.page, true], ["Catch up, from the list", from.list, undefined]] as const) {
    const f = await world(t);
    await f.act("add_reviewers", { prs: [KEY], reviewers: ["dana-k"] });
    const sent = await read(await f.store.snapshot()), always = sent.options[2]! as Question["options"][number] & { starts?: string };
    assert.match(always.always!, /by themselves in example\/app from now on\.$/, name); assert.match(always.starts!, /^do:/, name); assert.ok(!("acts" in sent), name);
    const doIt = (sent.options[0] as { starts?: string }).starts;
    assert.notEqual(always.starts, doIt, "each option says its own");
    await assert.rejects(f.answer(sent.id, "C", false, { starts: doIt, whole: true }), /changed since you saw it/, "another option's press isn't this one's");
    await f.answer(sent.id, "C", true, { starts: always.starts, ...(whole ? { whole } : {}) });
    assert.deepEqual([f.w.ran, workflowFor(f.w.config, "example/app", ["sam"]).workflow.steps], [["ask dana-k on example/app#1"], { reviewers: "agent" }], name);
    // A chip opens the card, which says what Always does; the row never grants it.
    const chip = rowChips({ key: "decision", agentId: ME, workspaceId: "workspace", brief: null, questions: [sent] } as never)!.chips.find(c => c.kind === "pick" && c.letter === "C")!;
    assert.equal(chipActs({ chip, whole: true }), false, name);
  }
});

test("Always is offered only where a setting could allow the step", async t => {
  const f = await world(t), labels = async (tool: AgentTool, args: Record<string, unknown>) => { const { card } = await f.act(tool, args); return (await f.questions()).find(q => q.id === card)!.options.length; };
  assert.equal(await labels("merge", { pr: KEY }), 2, "a merge");
  assert.equal(await labels("pr_batch", batch("add_labels", { labels: ["land-it"] })), 2, "a label that merges");
  assert.equal(await labels("add_reviewers", { prs: [KEY] }), 2, "reviewers the agent didn't name");
  assert.equal(await labels("pr_batch", batch("add_labels", { labels: ["docs"] })), 3);
  f.w.mine = false;
  assert.equal(await labels("pr_batch", batch("draft")), 2, "somebody else's pull request");
});

test("an Always that can't be saved, or whose pull request changed, does neither half", async t => {
  const f = await world(t), before = structuredClone(f.w.config), ready = await f.act("pr_batch", batch("ready"));
  f.w.saveFails = true;
  await f.answer(ready.card!, "C");
  assert.deepEqual([f.w.ran, f.w.config], [[], before]);
  f.w.saveFails = false; f.w.closed = true;
  const draft = (await f.questions()).find(q => q.follows === ready.card)!;
  await f.answer(draft.id, "A");
  assert.deepEqual([f.w.ran, f.w.config], [[], before]);
});

test("merges, ready, base branch, labels and assignees ask too", async t => {
  const f = await world(t), titles: string[] = [];
  for (const [tool, args] of [["merge", { pr: KEY }], ["enable_merge_when_ready", { pr: KEY }], ["pr_batch", batch("ready")], ["pr_batch", batch("retarget")], ["pr_batch", batch("add_labels", { labels: ["docs"] })], ["pr_batch", batch("add_labels", { labels: ["land-it"] })], ["pr_batch", batch("remove_reviewers", { reviewers: ["lee"] })], ["pr_batch", batch("add_assignees", { assignees: ["lee"] })]] as [AgentTool, Record<string, unknown>][]) {
    const out = await f.act(tool, args);
    assert.equal(out.ran, false, tool); titles.push((await f.questions()).find(q => q.id === out.card)!.title);
  }
  assert.deepEqual(titles, ["Merge example/app#1?", "Merge example/app#1 by itself once it is ready?", "Mark example/app#1 ready for review?", "Change the base branch of example/app#1 to main?", "Add the label docs to example/app#1?", "Merge example/app#1?", "Take back the review request to lee on example/app#1?", "Assign example/app#1 to lee?"]);
  assert.deepEqual(f.w.ran, []);
});

test("a call that names no reviewers is a card with a suggestion, whatever the setting; one that names saved ones runs by it", async t => {
  const config = emptyPrWorkflowConfig(); for (const x of config.workflows) (x as { steps?: object }).steps = { reviewers: "agent" };
  const f = await world(t, { config });
  for (const [tool, args] of [["add_reviewers", { prs: [KEY] }]] as [AgentTool, Record<string, unknown>][]) assert.equal((await f.act(tool, args)).ran, false, tool);
  const [q] = await f.questions();
  assert.equal(q!.title, "Ask Dana Kim (dana-k) to review example/app#1?");
  assert.match(q!.background!, /The agent named nobody\. A suggestion: the reviewers you saved\./);
  assert.deepEqual(f.w.ran, []);
  await f.act("add_reviewers", { prs: [KEY], reviewers: ["dana-k"] });
  assert.deepEqual(f.w.ran, ["ask dana-k on example/app#1"]);
});

test("a label that merges is a merge: the labels switch and a word about labels don't cover it, a merge word does", async t => {
  const config = emptyPrWorkflowConfig(); for (const x of config.workflows) (x as { steps?: object }).steps = { labels: "agent" };
  const f = await world(t, { config }), label = (...labels: string[]) => f.act("pr_batch", batch("add_labels", { labels }));
  await label("docs");
  assert.equal(f.w.ran.length, 1, "any other label goes by the switch");
  for (const labels of [["land-it"], ["docs", "land-it"]]) assert.equal((await label(...labels)).ran, false, labels.join(" "));
  f.say("Add the labels you need to it");
  assert.equal((await label("land-it")).ran, false);
  f.say("Merge example/app#1");
  await label("land-it");
  assert.equal(f.w.ran.length, 2);
  assert.equal((await label("land-it")).ran, false, "once");
});

test("their own word allows that step once, on that pull request, also after a restart", async t => {
  const f = await world(t);
  f.say("Fix the login test, open a PR and add Dana");
  await f.act("add_reviewers", { prs: [KEY] });
  assert.deepEqual(f.w.ran, ["ask dana-k on example/app#1"]);
  f.restart();
  assert.equal((await f.act("add_reviewers", { prs: [KEY] })).ran, false);
  assert.equal((await f.act("merge", { pr: KEY })).ran, false, "and no other step");
  assert.equal(f.w.ran.length, 1);
});

test("a chat or a setting that can't be read is a no", async t => {
  const f = await world(t, { config: noReview() });
  f.w.settingDown = true; f.w.unread = true; f.say("merge it");
  assert.equal((await f.act("merge", { pr: KEY })).ran, false);
  f.w.unread = false; f.w.chat = [];
  assert.equal((await f.act("merge", { pr: KEY })).ran, false, "agentMerges on the pull request is no permission either");
  await f.store.mutate(s => { s.workspaces[0]!.prs[0]!.agentMerges = true; }); f.w.settingDown = false; f.w.config = emptyPrWorkflowConfig();
  assert.equal((await f.act("merge", { pr: KEY })).ran, false);
  assert.deepEqual(f.w.ran, []);
});

test("a pull request that changed, or was closed, since the card: it says so and does nothing", async t => {
  const f = await world(t);
  const merge = await f.act("merge", { pr: KEY }), ready = await f.act("pr_batch", batch("ready"));
  f.w.head = "h2";
  await f.answer(merge.card!, "A");
  assert.deepEqual(f.w.ran, []);
  const again = (await f.questions()).find(q => q.follows === merge.card)!;
  assert.match(again.background!, /The pull request changed since this card, so nothing was done\./);
  assert.ok(isStepCard(again), "with the same again, for what it is now");
  f.w.closed = true;
  await f.answer(ready.card!, "A");
  const news = (await f.questions()).find(q => q.follows === ready.card)!;
  assert.match(news.background!, /it was closed/);
  assert.deepEqual([news.options.map(o => o.label), isStepCard(news), f.w.ran], [["OK"], false, []]);
});

test("Not now isn't asked again by itself, and their word afterwards still counts", async t => {
  const f = await world(t);
  await f.act("pr_batch", batch("ready"));
  await f.answer("Q1", "B");
  const again = await f.act("pr_batch", batch("ready"));
  assert.match(again.why!, /already said not now to this \(Q1\)/);
  assert.equal((await f.questions()).length, 1);
  f.say("Ok, mark it ready now");
  await f.act("pr_batch", batch("ready"));
  assert.deepEqual(f.w.ran, ["batch ready"]);
});

test("a card the developer removed isn't asked again by itself: Undo brings it back, and their word afterwards still counts", async t => {
  const f = await world(t), ready = () => f.act("pr_batch", batch("ready"));
  const change = (work: (w: Workspace) => unknown) => f.store.mutateWorkspace("workspace", w => { work(w); });
  await ready();
  await change(w => dismissQuestion(w, "Q1", DEVELOPER, clock));
  const again = await ready();
  assert.deepEqual([again.ran, again.card, again.why], [false, "Q1", "The developer removed the card for this (Q1)."]);
  assert.match(again.next!, /It isn't asked again by itself: it takes their own words to you/);
  assert.equal((await f.act("merge", { pr: KEY })).card, "Q2", "another step has its own card");
  await change(w => undoDismiss(w, "Q1"));
  assert.equal((await ready()).card, "Q1");
  assert.deepEqual((await f.questions()).map(q => isOpen(q)), [true, true], "the same card, open again");
  await change(w => dismissQuestion(w, "Q1", DEVELOPER, clock));
  f.say("Ok, mark it ready now");
  await ready();
  assert.deepEqual(f.w.ran, ["batch ready"]);
});

test("the newest thing the developer decided about a step counts, and a card that closed by itself decided nothing", async t => {
  const f = await world(t), ready = async () => (await f.act("pr_batch", batch("ready")));
  const change = (work: (w: Workspace) => unknown) => f.store.mutateWorkspace("workspace", w => { work(w); });
  await ready();
  await change(w => closeAsk(w.questions[0]!, { at: clock, reason: "The pull request was closed.", by: null }));
  assert.equal((await ready()).card, "Q2", "closed by itself: a new card");
  await f.answer("Q2", "A");
  assert.equal((await ready()).card, "Q3", "a yes was for once");
  await change(w => dismissQuestion(w, "Q3", DEVELOPER, clock + 1_000));
  assert.match((await ready()).why!, /removed the card for this \(Q3\)/, "removed after the yes");
  await change(w => { w.questions[2]!.closed!.at = new Date(clock - 1_000).toISOString(); });
  assert.equal((await ready()).card, "Q4", "the yes came later");
});

test("only the developer's press counts on the card: no agent answers, records, closes, dismisses or replaces it", async t => {
  const f = await world(t); await f.act("pr_batch", batch("ready"));
  const w = (await f.store.snapshot()).workspaces[0]!, only = /only the developer's press counts on it/;
  assert.throws(() => recordAnswer(structuredClone(w), ME, "Q1", "A", undefined, clock), only);
  assert.throws(() => withdrawQuestion(structuredClone(w), ME, "Q1", "Not needed", clock), only);
  assert.throws(() => dismissQuestion(structuredClone(w), "Q1", agentActor("other", null), clock), only);
  assert.throws(() => developerAnswer(structuredClone(w), "Q1", "A", undefined, "send", clock, agentActor("other", null)), only);
  assert.throws(() => replacedBy(w, ["Q1"]), only);
  assert.ok(isOpen((await f.questions())[0]!));
});

test("a restart in the middle of a press never runs it twice, and says so", async t => {
  const f = await world(t); await f.act("pr_batch", batch("ready"));
  await f.answer("Q1", "A", false);
  await f.store.mutateWorkspace("workspace", x => { x.questions[0]!.acts = (x.questions[0]!.acts as object[]).map(a => ({ ...a, state: "begun" })); });
  f.restart(); await f.runner().open(); await f.runner().settle();
  assert.deepEqual(f.w.ran, []);
  assert.match((await f.questions()).at(-1)!.title, /Nobody knows whether this was done/);
});

test("a workspace's card worker goes when the workspace is archived or gone, and never while a press runs", async t => {
  const f = await world(t); await f.act("pr_batch", batch("ready"));
  await f.answer("Q1", "A", false);
  const held: { back?: (ok: boolean) => void } = {};
  const made: string[] = [], workers = new CardWorkers(id => { made.push(id); return new CardActs({ at: id, store: f.store, reachable: () => new Promise<boolean>(yes => { held.back = yes; }), asked: () => undefined, send: async () => undefined, retryMs: 60_000,
    dry: async () => { throw new Error("It was archived"); }, world: async () => ({ state: await f.store.snapshot(), rows: [], now: clock, timeZone: null, workflows: null }) }); });
  const busy = workers.of("workspace"), idle = workers.of("other"), pressed = busy.run("Q1");
  workers.forget(new Set(["workspace", "other"]));
  assert.equal(workers.of("other"), idle, "a live workspace keeps its own");
  await until(() => !!held.back, "the press");
  workers.forget(new Set());
  assert.equal(workers.of("workspace"), busy, "its press still runs");
  held.back!(true); await pressed;
  assert.equal(busy.idle, true);
  workers.forget(new Set());
  assert.notEqual(workers.of("workspace"), busy);
  assert.deepEqual(made, ["workspace", "other", "workspace"]);
  workers.stop();
});

test("a workspace Follow-up doesn't follow has no card: a clear no", async t => {
  const f = await world(t, { tracked: false });
  const out = await f.act("pr_batch", batch("ready"));
  assert.deepEqual([out.ran, out.card, f.w.ran], [false, undefined, []]);
  assert.match(out.next!, /Tell the developer once/);
});

test("somebody else's pull request is reviewed on their word alone", async t => {
  const f = await world(t, { config: noReview() });
  const out = await f.act("pr_review", { key: KEY, op: "submit", event: "approve" });
  assert.deepEqual([out.ran, out.card, f.w.ran], [false, undefined, []]);
  assert.match(out.why!, /Only the developer reviews/);
});

test("a workflow that lets agents do more takes the press; one that takes away runs", () => {
  const now = emptyPrWorkflowConfig(), more = (from: typeof now, input: Parameters<typeof applyChange>[1]) => { const next = structuredClone(from); applyChange(next, input, ["sam"]); return gainLines(gains(from, next, ["example/app"], ["sam"])); };
  assert.deepEqual(more(now, { repo: "example/app", review: "none" }), ["In example/app, agents may then merge, mark ready for review, change labels and change the base branch by themselves."]);
  assert.deepEqual(more(noReview(), { repo: "example/app", review: "team" }), []);
  assert.deepEqual(more(now, { repo: "example/app", reviewComments: "off" }), []);
  // Taking a step's "ask" back can allow it too, where No review brings it.
  const asks = structuredClone(noReview()); applyChange(asks, { repo: "example/app", steps: { labels: "ask" } }, ["sam"]);
  assert.deepEqual(more(asks, { repo: "example/app", steps: { labels: null } }), ["In example/app, agents may then change labels by themselves."]);
});

test("the title of a card that lets agents do more is short and whole for every combination of steps, and its text has them in full", () => {
  const steps = [...SETTABLE_STEPS, "merge", "draft", "assignees"] as Gain["steps"], title = (of: Gain[], other = false) => `${gainsTitle(of, other)}?`;
  assert.equal(title([{ place: "example/app", steps: ["comment", "close", "reply"] }]), "Let agents comment, close and answer reviews in example/app?");
  assert.equal(title([{ place: "example/app", steps: ["ready", "draft"] }]), "Let agents mark ready in example/app?", "one switch, one name");
  const places = ["example/app", "your own repositories", "every other repository", "example-organisation/the-mobile-application", `example/${"long-name-".repeat(12)}`];
  for (let bits = 1; bits < 1 << steps.length; bits++) {
    const on = steps.filter((_, i) => bits & 1 << i);
    for (const where of [...places.map(p => [p]), places.slice(0, 2), places]) for (const other of [false, true]) {
      const all = where.map(place => ({ place, steps: on })), said = title(all, other);
      assert.ok(said.length <= QUESTION_ASK_TITLE_MAX && /^Let agents .+ in .+\?$/.test(said), said);
      if (where.length > 1 || where[0] !== places[4]) assert.doesNotMatch(said, /…/, said);
      if (on.includes("merge")) assert.match(said, /^Let agents (?:handle and )?merge/, "merging is always said by name");
    }
  }
  const every = title([{ place: "example/app", steps }]); assert.equal(every, "Let agents handle and merge your pull requests in example/app?");
  const now = emptyPrWorkflowConfig(), change = { repo: "example/app", review: "none", steps: { comment: "agent", close: "agent" } } as const, next = structuredClone(now); applyChange(next, change, ["sam"]);
  const words = workflowWords(change, { config: now, logins: ["sam"] }); assert.ok(words && typeof words !== "string");
  const all = gains(now, next, ["example/app"], ["sam"]), card = gainsSaid({ label: words.label, detail: words.detail, items: [] }, all, words);
  assert.equal(card.label, "Let agents handle and merge your pull requests in example/app");
  assert.ok(card.detail!.startsWith("In example/app, agents then do this without asking you:\n- Merge\n- Mark ready for review\n- Comment\n"), card.detail);
  assert.ok(`${words.label}?`.length > QUESTION_ASK_TITLE_MAX, "the whole sentences were too long for a title");
});

test("a card for a setting says that it stays; only a single step's says once", async t => {
  for (const [tool, args] of [["set_pr_workflow", { repo: "example/app", review: "none" }], ["use_host_settings", { host: "laptop" }], ["pr_batch", batch("ready")]] as const) {
    const f = await world(t), out = await f.act(tool, args), says = (await f.questions()).find(q => q.id === out.card)!.options[0]!.consequence!;
    if (tool === "pr_batch") assert.match(says, /Only this, once\.$/); else { const q = (await f.questions()).find(q => q.id === out.card)!; assert.equal(says, "Stays until you change it in Settings.", "the title says the rest"); assert.equal(q.background, tool === "set_pr_workflow" ? "In example/app, agents then do this without asking you:\n- Merge" : "An agent would like to do this. The PR workflow doesn't let agents do this by themselves, and you haven't asked for it.", "the reason only where the card has no text of its own"); }
  }
});

test("an RPC that writes on a pull request refuses an agent that didn't come through the gate", async t => {
  const f = await world(t);
  await assert.rejects(f.bridge.call("follow.pr-batch", batch("ready"), agentActor(ME, null)), /only through its own Follow-up tool/);
  await f.bridge.call("follow.pr-batch", batch("ready"));
  assert.deepEqual(f.w.ran, ["batch ready"], "the developer's own click is never held");
});

test("every tool that writes on a pull request is in the table", () => {
  const writers = RPC_TOOLS.filter(x => x.kind !== "read" && (PR_WRITES.has(x.rpc) || x.name.startsWith("pr_"))).map(x => x.name as AgentTool);
  assert.deepEqual(writers.filter(x => !TOOL_STEP[x]), [], "put it in TOOL_STEP (server/pr-steps-gate.ts): the step it takes, or why it is free");
  // Anything with a pull request in its name that isn't an RPC tool.
  const named = AGENT_TOOLS.filter(x => !(READ_ONLY_TOOLS as readonly string[]).includes(x) && /(^|_)(pr|prs|merge|reviewers?|checks)(_|$)/.test(x) && !["save_reviewers", "set_pr_sections", "set_pr_stats", ...LOOSENS].includes(x));
  assert.deepEqual(named.filter(x => !TOOL_STEP[x]), []);
  assert.deepEqual(Object.keys(TOOL_STEP).filter(x => !(AGENT_TOOLS as readonly string[]).includes(x) || !(x in HELD || (FREE as readonly string[]).includes(x))), []);
  assert.deepEqual(Object.keys(BATCH_STEP).sort(), [...BATCH_ACTIONS].sort());
});

test("a step the gate has no act for never runs: a new pr_batch action, and a new tool", async () => {
  const called: string[] = [], at: StepContext = { call: async (m, i: any) => { called.push(m); return { runs: i.keys.map((key: string) => ({ key })) }; }, workspace: async id => ({ title: id, url: null }), mergeLabels: async () => ({ merge: [], fast: [] }), saved: () => [], into: async () => null };
  const steps = BATCH_STEP as Record<string, unknown>, tools = TOOL_STEP as Record<string, unknown>;
  assert.match((await stepAct("pr_batch", batch("lock"), at) as { stop: string }).stop, /pr_batch lock, so nothing ran/, "not in the table at all");
  try {
    steps.lock = "merge"; tools.link_item = "ready";
    assert.match((await stepAct("pr_batch", batch("lock"), at) as { stop: string }).stop, /nothing ran/, "in the table, and the gate has no act for it");
    assert.match((await stepAct("link_item" as AgentTool, {}, at) as { stop: string }).stop, /link_item, so nothing ran/);
  } finally { delete steps.lock; delete tools.link_item; }
  assert.deepEqual(called, []);
  for (const action of BATCH_ACTIONS) { const built = await stepAct("pr_batch", batch(action, { reviewers: ["dana-k"] }), at) as { stop?: string; act?: unknown }; assert.deepEqual([built.stop, !!built.act], [undefined, typeof BATCH_STEP[action] === "string"], action); }
  const none = { ...at, call: async () => ({ runs: [] }) };
  for (const action of ["merge", "approve", "ready"]) assert.equal((await stepAct("pr_batch", batch(action), none) as { act: unknown }).act, null, "nothing left to do is no unknown step");
});

test("the table's answers: nothing set is no, and a value nobody knows is no", () => {
  for (const s of [...SETTABLE_STEPS, "draft", "assignees", "merge", "review"] as const) {
    assert.equal(stepAllowed(null, s), false); assert.equal(stepAllowed({ review: "team", reviewComments: "fix" }, s), false, s);
    assert.equal(stepAllowed({ review: "none", reviewComments: "fix" }, s), ["merge", "ready", "retarget", "labels"].includes(s), s);
  }
  assert.equal(stepAllowed({ review: "team", steps: { reviewers: "agent" } }, "reviewers"), true);
  assert.deepEqual(["draft", "assignees"].map(s => stepAllowed({ review: "team", steps: { ready: "agent", labels: "agent" } }, s as "draft")), [true, true], "each with its switch");
  assert.deepEqual([stepAllowed({ review: "team" }, "update"), stepAllowed(null, "update")], [true, false], "an own pull request's branch, title and description are free");
  assert.equal(stepAllowed({ review: "none", steps: { ready: "ask" } }, "ready"), false);
  assert.equal(stepAllowed({ review: "none", steps: { ready: "sometimes" } }, "ready"), false);
  assert.equal(stepAllowed({ review: "team", steps: { merge: "agent", review: "agent" } }, "merge"), false);
  assert.equal(stepAllowed({ review: "none", steps: { review: "agent" } }, "review"), false);
});

test("each pull request's own reviewers stand on its card, and swapping two lists is another step", async () => {
  const people: Record<string, { login: string; name: string }[]> = { "example/app": [{ login: "dana-k", name: "Dana Kim" }], "example/web": [{ login: "sam-r", name: "Sam Roe" }] };
  const at = (lists: typeof people): StepContext => ({ call: async (_m, i: any) => ({ runs: i.keys.map((key: string) => ({ key, reviewers: lists[key.split("#")[0]!]!.map(p => p.login) })) }), workspace: async id => ({ title: id, url: null }), mergeLabels: async () => null, saved: repo => lists[repo] ?? [], into: async () => null });
  const keys = ["example/app#1", "example/web#2"], saidOf = async (lists: typeof people, tool: AgentTool, args: unknown) => stepSaid((await stepAct(tool, args, at(lists)) as { act: Act }).act, new Map());
  const swapped = { "example/app": people["example/web"]!, "example/web": people["example/app"]! };
  for (const [tool, args, other] of [["pr_batch", { action: "add_reviewers", keys }, null], ["add_reviewers", { rows: [{ pr: keys[0], reviewers: ["dana-k"], source: "defaults" }, { pr: keys[1], reviewers: ["sam-r"], source: "defaults" }] }, { rows: [{ pr: keys[0], reviewers: ["sam-r"], source: "defaults" }, { pr: keys[1], reviewers: ["dana-k"], source: "defaults" }] }]] as [AgentTool, unknown, unknown][]) {
    const card = await saidOf(people, tool, args), later = await saidOf(swapped, tool, other ?? args);
    assert.equal(card.label, "Ask 2 people to review 2 pull requests");
    assert.equal(card.detail, "Dana Kim (dana-k): example/app#1. Sam Roe (sam-r): example/web#2.");
    assert.deepEqual(card.items.map(i => i.name), ["ask Dana Kim (dana-k) to review example/app#1", "ask Sam Roe (sam-r) to review example/web#2"]);
    for (const [i, item] of card.items.entries()) assert.notEqual(item.exact, later.items[i]!.exact, tool);
  }
  const same = await saidOf({ "example/app": people["example/app"]!, "example/web": people["example/app"]! }, "pr_batch", { action: "add_reviewers", keys });
  assert.deepEqual([same.label, same.detail], ["Ask Dana Kim (dana-k) to review 2 pull requests", "example/app#1, example/web#2."]);
});

test("a big batch from a card says what became of each pull request", async t => {
  const f = await world(t), keys = Array.from({ length: 28 }, (_, i) => `example/app#${i + 1}`);
  const { card, why } = await f.act("pr_batch", { action: "ready", keys }); assert.ok(card, why);
  await f.answer(card!, "A");
  assert.deepEqual(f.w.ran, ["batch ready"]);
  assert.deepEqual((await f.questions()).map(q => q.title).filter(x => /Nobody knows/.test(x)), []);
  assert.match(String((await f.questions())[0]!.acts?.map(a => (a as { outcome?: string }).outcome)), /^done: /);
});

test("a request for reviewers that failed gives their words back, so trying again needs no new one", async t => {
  const f = await world(t); f.say("Add Dana as a reviewer"); f.w.refuses = true;
  await f.act("add_reviewers", { prs: [KEY], reviewers: ["dana-k"] });
  assert.deepEqual(f.w.ran, []);
  f.w.refuses = false;
  await f.act("add_reviewers", { prs: [KEY], reviewers: ["dana-k"] });
  assert.deepEqual(f.w.ran, ["ask dana-k on example/app#1"]);
  assert.equal((await f.act("add_reviewers", { prs: [KEY], reviewers: ["dana-k"] })).ran, false, "it went, so they are used");
});

test("a reason is noted as a stopped merge only when a merge was stopped", async t => {
  const f = await world(t, { config: noReview() });
  await f.act("pr_batch", batch("ready", { reason: "It is done." }));
  assert.deepEqual(f.w.stopped, []);
  for (const a of ["auto_merge_off", "dequeue"]) await f.act("pr_batch", batch(a, { reason: "The base moved." }));
  assert.deepEqual(f.w.stopped, [`${KEY} The base moved.`, `${KEY} The base moved.`]);
});

test("a push since: a card that merges runs nothing, any other step still runs", async t => {
  const f = await world(t), ready = await f.act("pr_batch", batch("ready"));
  f.w.head = "h2";
  await f.answer(ready.card!, "A");
  assert.deepEqual(f.w.ran, ["batch ready"]);
});

test("\"it\" after the workspace's other pull request closed, or was taken out, is a card", async t => {
  const other = (more: object) => pr({ key: "example/app#2", number: 2, snapshot: snapshot({ state: "MERGED", ...more } as never) });
  const run = async (change: (w: any) => void) => { const f = await world(t); await f.store.mutate(s => { change(s.workspaces[0]); }); f.say("mark it ready"); return (await f.act("pr_batch", batch("ready"))).ran !== false; };
  const at = (ms: number) => new Date(clock - 60_000 + ms).toISOString();
  assert.ok(await run(() => undefined));
  assert.ok(await run(w => w.prs.push(other({ closedAt: at(-5_000) }))), "closed before they wrote");
  assert.ok(!await run(w => w.prs.push(other({ closedAt: at(5_000) }))));
  assert.ok(!await run(w => w.prs.push(other({ closedAt: null, mergedAt: null }))), "nobody knows when");
  assert.ok(!await run(w => w.excludedStacks.push({ name: "x", reason: "Wrong one", excludedAt: at(5_000), prs: [other({ state: "OPEN" })], obligations: [] })));
  assert.ok(await run(w => w.excludedStacks.push({ name: "x", reason: "Wrong one", excludedAt: at(-5_000), prs: [other({ state: "OPEN" })], obligations: [] })));
});

/** What every place that shows a card's buttons says beside them, for a card alone in its workspace. */
async function places(t: TestContext, w: Workspace, q: Question): Promise<Record<string, string>> {
  const alone = { ...w, questions: [q] } as Workspace, items = needsYou(alone, clock), row = workspaceHeadline(items)!, sent: string[] = [];
  const s = { key: `ws:${w.id}`, agentId: null, workspaceId: w.id, title: w.id, line: "" }, dealt = deckCards({ model: { groups: [{ id: "needs", items: [s] }] }, rows: [], items: () => items } as never).find(c => c.questionId === q.id);
  const channel = new ChannelDecisions({ directory: await tempDir(t, "places-"), cards: async () => [], bot: async () => "4242", send: async (_r, text) => { sent.push(text); return 1; }, edit: async () => undefined, answer: async () => undefined, name: async () => "acme app", token: () => "tok" });
  assert.equal(await channel.forward({ chatId: 5150, bot: "4242" }, ME, w.id, q as never), true);
  const asked = assistantAsks({ assistant: alone }, clock)[0]!;
  return { "Home and the sidebar": rowLine(row, { label: row.label, chip: "#1" }), "Catch up": dealt ? q.title : "", "Telegram and Slack": sent.join("\n").replace(/<[^>]+>/g, ""), "the Assistant's list": `${asked.title}\n${asked.question}`, "several at once": workspaceHeadline(needsYou({ ...w, questions: [q, { ...q, id: "Q99" }] } as Workspace, clock))!.line };
}

test("every place that shows a step card's buttons says what the press does, and on what: every step, one pull request or several, and the card after it", async t => {
  const NAMED: Record<string, object> = { reviewers: { reviewers: ["dana-k"] }, labels: { labels: ["docs"] }, assignees: { assignees: ["lee"] } }, seen: string[] = [];
  const calls: [AgentTool, Record<string, unknown>, boolean?][] = []; let thirds = 0;
  for (const [action, step] of Object.entries(BATCH_STEP)) if (typeof step === "string" && step !== "review") for (const keys of [[KEY], [KEY, "example/app#2"]]) calls.push(["pr_batch", { action, keys, ...NAMED[action.split("_").at(-1)!] }]);
  for (const [tool, step] of Object.entries(TOOL_STEP) as [AgentTool, unknown][]) if (typeof step === "string" && !["batch", "review"].includes(step)) calls.push([tool, step === "reply" ? { key: KEY, thread: "T1", ...(tool === "pr_reply" ? { body: "Renamed it." } : { resolved: true }) } : step === "reviewers" ? { prs: [KEY], reviewers: ["dana-k"] } : { pr: KEY }]);
  for (const tool of LOOSENS) calls.push([tool, tool === "set_pr_workflow" ? { repo: "example/app", review: "none" } : { host: "laptop" }, true]);
  for (const [tool, args, setting] of calls) {
    const what = `${tool} ${JSON.stringify(args)}`, f = await world(t), answers = TOOL_STEP[tool] === "reply"; // those wait for the turn's end, on one card
    await f.store.mutate(s => { s.workspaces[0]!.prs.push(pr({ key: "example/app#2", number: 2, snapshot: snapshot({ title: "Another change" }) })); });
    const out = await f.act(tool, args), w = async () => (await f.store.snapshot()).workspaces[0]!;
    if (answers) await f.turnEnded();
    const q = (await f.questions()).find(x => answers ? isOpen(x) : x.id === out.card)!;
    assert.ok(q, `${what}: ${out.why}`);
    if (!setting) assert.ok(q.title.includes((args.keys as string[] | undefined)?.length === 2 ? "2 pull requests" : KEY), `${what}: ${q.title}`);
    for (const [place, says] of Object.entries(await places(t, await w(), q))) assert.ok(says.includes(q.title), `${what}, ${place}: ${says}`);
    assert.equal(underTitle(q.question, q.title), "", `${what}: the opened card says it once`);
    assert.match(q.background!, answers ? /An agent answered a review comment\. Nothing is sent before you press\./ : /An agent would like to do this\.|agents then do this without asking you:/);
    // A third button allows more than this once, so a message that has it says that too.
    const always = q.options.find(o => o.always);
    if (always) { thirds++; assert.ok((await places(t, await w(), q))["Telegram and Slack"]!.includes(always.consequence!.replace("Does it now. ", "")), `${what}: ${always.consequence}`); }
    if ((args.keys as string[] | undefined)?.length === 2) assert.match(q.background!, /example\/app#1.*example\/app#2/);
    seen.push(q.title);
    if (setting) continue;
    f.w.closed = f.w.refuses = true;
    await f.answer(q.id, "A", true, answers ? { starts: startsOf(q, "A"), whole: true } : undefined);
    const after = (await f.questions()).find(x => answers ? isOpen(x) : x.follows === q.id)!;
    assert.ok(after, `${what}: a card after it`);
    if (answers) assert.equal(after.title, `1 answer didn't go through on ${KEY}`);
    for (const [place, says] of Object.entries(await places(t, await w(), after))) assert.ok(says.includes(after.title), `${what}, after, ${place}: ${says}`);
  }
  assert.ok(seen.length > 20, seen.join("\n")); assert.ok(thirds > 10, String(thirds));
});

test("a long list of people or labels never pushes the pull request out of the card's title", async t => {
  const many = Array.from({ length: 9 }, (_, i) => `a-rather-long-name-${i}`);
  for (const [action, more, title] of [["add_reviewers", { reviewers: many }, `Ask 9 people to review ${KEY}?`], ["remove_reviewers", { reviewers: many }, `Take back the review request to 9 people on ${KEY}?`], ["add_labels", { labels: many }, `Add 9 labels to ${KEY}?`], ["remove_labels", { labels: many }, `Remove 9 labels from ${KEY}?`], ["add_assignees", { assignees: many }, `Assign ${KEY} to 9 people?`]] as const) {
    const f = await world(t), out = await f.act("pr_batch", batch(action, more)), q = (await f.questions()).find(x => x.id === out.card)!;
    assert.equal(q.title, title);
    for (const name of many) assert.ok(q.background!.includes(name), `${action}: ${name} is on the card`);
  }
});

test("a name that fits two of the people they saved names neither of them", async () => {
  type Person = { login: string; name: string | null };
  const allows = async (said: string, lists: Record<string, Person[]>, reviewers: string[], before = "") => {
    const at: StepContext = { call: async (_m, i: any) => ({ runs: i.keys.map((key: string) => ({ key, reviewers })) }), workspace: async id => ({ title: id, url: null }), mergeLabels: async () => null, saved: repo => lists[repo] ?? [], into: async () => "main" };
    const { act } = await stepAct("pr_batch", { action: "add_reviewers", keys: [KEY], reviewers }, at) as { act: Act };
    return coveredBy([{ id: "m1", text: said, before }], act, { workspaces: [], prs: [KEY], own: [KEY] }).every(c => c.by);
  };
  const app = (...people: Person[]) => ({ "example/app": people }), kim = { login: "dana-k", name: "Dana Kim" }, lee = { login: "dana-l", name: "Dana Lee" }, add = (who: string) => `Add ${who} as a reviewer to example/app#1`;
  assert.equal(await allows(add("Dana"), app(kim), ["dana-k"]), true, "one Dana");
  for (const asked of [["dana-k"], ["dana-l"], ["dana-k", "dana-l"]]) assert.equal(await allows(add("Dana"), app(kim, lee), asked), false, `two Danas, ${asked}`);
  assert.equal(await allows("yes", app(kim, lee), ["dana-k"], "Shall I add Dana as a reviewer to example/app#1?"), false, "nor in a question they said yes to");
  assert.equal(await allows(add("dana-k"), app(kim, lee), ["dana-k"]), true, "a login is one person");
  assert.equal(await allows(add("Dana Kim"), app(kim, lee), ["dana-k"]), true, "so is a whole name");
  for (const [who, a, b] of [["Dana", "Dana", "d\u00e1na"], ["Dana", "Dana", "Dana Lee"], ["Dana", "DANA", "Dana"], ["Dana Lee", "Dana Lee", "Dana Lee Park"]] as const)
    for (const asked of ["p-1", "p-2"]) assert.equal(await allows(add(who), app({ login: "p-1", name: a }, { login: "p-2", name: b }), [asked]), false, `${who}: ${a} or ${b}, ${asked}`);
  assert.equal(await allows(add("dana"), app({ login: "dana", name: null }, lee), ["dana"]), false, "a login that is another one's first name");
  assert.equal(await allows(add("Dana"), app(kim, { login: "DANA-K", name: "Dana Kim" }), ["dana-k"]), true, "the same person twice is one");
});

test("assignees are named by the same rule as reviewers, and the saved people are nobody's assignees by themselves", async () => {
  const kim = { login: "dana-k", name: "Dana Kim" }, lee = { login: "dana-l", name: "Dana Lee" }, dana = { login: "dana", name: null };
  const allows = async (action: "add_assignees" | "remove_assignees", said: string, saved: { login: string; name: string | null }[], who: string) => {
    const at: StepContext = { call: async (_m, i: any) => ({ runs: i.keys.map((key: string) => ({ key })) }), workspace: async id => ({ title: id, url: null }), mergeLabels: async () => null, saved: () => saved, into: async () => "main" };
    const { act } = await stepAct("pr_batch", { action, keys: [KEY], reviewers: [who] }, at) as { act: Act };
    return coveredBy([{ id: "m1", text: said, before: "" }], act, { workspaces: [], prs: [KEY], own: [KEY] }).every(c => c.by);
  };
  for (const [action, to] of [["add_assignees", (n: string) => `Assign ${n} to example/app#1`], ["remove_assignees", (n: string) => `Unassign ${n} from example/app#1`]] as const) {
    assert.equal(await allows(action, to("Dana"), [kim], "dana-k"), true, `${action}: one Dana`);
    assert.equal(await allows(action, to("Dana"), [kim, lee], "dana-k"), false, `${action}: two of them`);
    assert.equal(await allows(action, to("dana"), [dana, lee], "dana"), false, `${action}: a login that is another one's first name`);
    assert.equal(await allows(action, to("dana-l"), [kim, lee], "dana-l"), true, `${action}: a login`);
    assert.equal(await allows(action, to("somebody"), [kim], "dana-k"), false, `${action}: nobody named`);
  }
});

test("a card for one branch is another step than the same name in other letters", async () => {
  const on = async (branch: string) => stepSaid((await stepAct("pr_batch", { action: "retarget", keys: [KEY] }, { call: async (_m, i: any) => ({ runs: i.keys.map((key: string) => ({ key })) }), workspace: async id => ({ title: id, url: null }), mergeLabels: async () => null, saved: () => [], into: async () => branch }) as { act: Act }).act, new Map()).items[0]!;
  assert.notEqual((await on("Release")).exact, (await on("release")).exact);
  assert.equal((await on("Release")).exact, (await on("Release")).exact);
  assert.match((await on("Release")).name, /to Release$/);
});

test("the undo of a base branch change names the branch it goes back to, and another one is another step", async () => {
  const on = async (back: string | null) => stepSaid((await stepAct("pr_batch", { action: "unretarget", keys: [KEY] }, { call: async (_m, i: any) => ({ runs: i.keys.map((key: string) => ({ key })) }), workspace: async id => ({ title: id, url: null }), mergeLabels: async () => null, saved: () => [], into: async () => "main", back: async () => back }) as { act: Act }).act, new Map());
  const one = await on("feat-a"), other = await on("feat-b");
  assert.equal(one.label, "Change the base branch of example/app#1 to feat-a");
  assert.notEqual(one.items[0]!.exact, other.items[0]!.exact);
  assert.equal((await on(null)).label, "Change the base branch of example/app#1");
});

for (const action of ["unretarget", "retarget"] as const) test(`each pull request keeps its own branch (${action})`, async () => {
  const A = "example/app#1", B = "example/app#2", C = "example/app#3";
  const step = async (to: Record<string, string>) => { const into = async (key: string) => to[key] ?? null; return (await stepAct("pr_batch", { action, keys: Object.keys(to) }, { call: async (_m, i: any) => ({ runs: i.keys.map((key: string) => ({ key })) }), workspace: async id => ({ title: id, url: null }), mergeLabels: async () => null, saved: () => [], into: action === "retarget" ? into : async () => "main", back: action === "retarget" ? async () => "main" : into }) as { act: Act }).act; };
  const by = (act: Act, text: string) => coveredBy([{ id: "m1", text, before: "" }], act, { workspaces: [], prs: [A, B, C] }).map(c => !!c.by);
  const two = await step({ [A]: "feat-a", [B]: "feat-b" }), card = stepSaid(two, new Map());
  assert.deepEqual(card.items.map(i => i.name), [`change the base branch of ${A} to feat-a`, `change the base branch of ${B} to feat-b`]);
  assert.equal(card.label, "Change the base branch of 2 pull requests"); assert.equal(card.detail, `feat-a: ${A}. feat-b: ${B}.`);
  assert.deepEqual(by(two, `Retarget ${A} to feat-a. Retarget ${B} to feat-b.`), [true, true]);
  assert.deepEqual(by(two, `Retarget ${A} to feat-b. Retarget ${B} to feat-a.`), [false, false], "the other one's branch");
  assert.deepEqual(by(two, `Retarget ${A} to feat-a.`), [true, false], "only the one they named");
  assert.deepEqual(by(two, `Retarget ${A} and ${B} to feat-b and feat-a.`), [false, false], "nobody can tell which goes where");
  // Letters count in a branch's name, and one branch for all of them is still named once.
  const letters = await step({ [A]: "Release", [B]: "release" });
  assert.deepEqual(stepSaid(letters, new Map()).items.map(i => i.name), [`change the base branch of ${A} to Release`, `change the base branch of ${B} to release`]);
  assert.deepEqual(by(letters, `Retarget ${A} to release. Retarget ${B} to Release.`), [false, false]);
  assert.equal(stepSaid(await step({ [A]: "feat-a", [B]: "feat-a" }), new Map()).label, "Change the base branch of 2 pull requests to feat-a");
  assert.equal((await step({ [A]: "feat-a", [B]: "feat-b", [C]: "feat-a" })).names!.length, 2);
});

test("an agent that stops several merges at once says why on each one's own record", () => {
  const keys = [1, 2, 3].map(n => `example/app#${n}`), w = workspace({ prs: keys.map((_, i) => pr({ key: keys[i]!, number: i + 1 })) }), at = new Date(clock - 5_000).toISOString(), why = `${BY_AGENT}the base moved.`;
  const stop = (id: string, prs: string[], more: object = {}) => ({ id, kind: "disable_mwr", prs, heads: {}, createdAt: at, state: "submitted", result: "Auto-merge off.", ...more }) as never;
  w.prActions.push(stop("a1", [keys[0]!]), stop("a2", [keys[1]!]), stop("old", [keys[2]!], { createdAt: new Date(clock - 3_600_000).toISOString() }));
  noteStopped(w, keys, why, clock, "a4");
  assert.deepEqual(w.prActions.map(a => [a.id, a.prs, a.result]), [["a1", [keys[0]], why], ["a2", [keys[1]], why], ["old", [keys[2]], "Auto-merge off."], ["a4", [keys[2]], why]], "a new record only for the one without");
  const lines = () => activity(w).filter(r => r.key.startsWith("action:") && r.detail === why).map(r => r.key).sort();
  assert.deepEqual(lines(), ["action:a1", "action:a2", "action:a4"], "one line for each stop, with the reason");
  // One that didn't go through isn't among the ones it stopped, and gets no reason.
  const half = workspace({ prs: keys.slice(0, 2).map((key, i) => pr({ key, number: i + 1 })) }); half.prActions.push(stop("c1", [keys[0]!]), stop("c2", [keys[1]!], { state: "failed", result: "GitHub said no." }));
  noteStopped(half, [keys[0]!], why, clock, "c3");
  assert.deepEqual(half.prActions.map(a => [a.id, a.result]), [["c1", why], ["c2", "GitHub said no."]]);
  const both = workspace({ prs: keys.map((_, i) => pr({ key: keys[i]!, number: i + 1 })) }); both.prActions.push(stop("b1", keys.slice(0, 2)));
  noteStopped(both, keys.slice(0, 1), why, clock, "b2");
  assert.deepEqual(both.prActions.map(a => [a.id, a.prs, a.result]), [["b1", keys.slice(0, 2), "Auto-merge off."], ["b2", [keys[0]], why]], "a stop of others too keeps its own words");
});

test("a sentence for each pull request names only its own people", async () => {
  const lists: Record<string, { login: string; name: string }[]> = { "example/app": [{ login: "dana-k", name: "Dana Kim" }], "example/web": [{ login: "sam-r", name: "Sam Roe" }] };
  const { act } = await stepAct("pr_batch", { action: "add_reviewers", keys: ["example/app#1", "example/web#2"] }, { call: async (_m, i: any) => ({ runs: i.keys.map((key: string) => ({ key, reviewers: lists[key.split("#")[0]!]!.map(p => p.login) })) }), workspace: async id => ({ title: id, url: null }), mergeLabels: async () => null, saved: repo => lists[repo] ?? [], into: async () => null }) as { act: Act };
  const by = (text: string) => coveredBy([{ id: "m1", text, before: "" }], act, { workspaces: [], prs: ["example/app#1", "example/web#2"] }).map(c => !!c.by);
  assert.deepEqual(by("Add Dana as a reviewer to example/app#1. Add Sam as a reviewer to example/web#2."), [true, true]);
  assert.deepEqual(by("Add Sam as a reviewer to example/app#1. Add Dana as a reviewer to example/web#2."), [false, false]);
});

test("a step the Assistant asked for that can't be done any more leaves only the news on its card too", async t => {
  const f = await world(t), ready = await f.act("pr_batch", batch("ready"));
  const q = (await f.questions()).find(q => q.id === ready.card)!, runner = f.cards(ASSISTANT_KEY);
  await f.store.ensureAssistant("assistant-1", () => assistantRecord("assistant-1", clock));
  await f.store.mutateWorkspace(ASSISTANT_KEY, w => { w.questions.push({ ...structuredClone(q), askedBy: "assistant-1" }); developerAnswer(w, q.id, "A", undefined, "send", clock); });
  f.w.closed = true; await runner.run(q.id); await runner.settle();
  const news = (await f.store.snapshot()).assistant!.questions.find(x => x.follows === q.id)!;
  assert.deepEqual([news.options.map(o => o.label), f.w.ran], [["OK"], []]);
});

test("a stop with a reason never takes over the record of one that failed; its words read as the agent's", () => {
  const w = workspace({ prs: [pr()] }), key = w.prs[0]!.key, at = new Date(clock - 5_000).toISOString(), why = `${BY_AGENT}the base moved.`;
  w.prActions.push({ id: "a1", kind: "disable_mwr", prs: [key], heads: {}, createdAt: at, state: "failed", result: "GitHub said no." } as never);
  noteStopped(w, [key], why, clock, "a2");
  assert.deepEqual(w.prActions.map(a => [a.id, a.state, a.result]), [["a1", "failed", "GitHub said no."], ["a2", "submitted", why]]);
  noteStopped(w, [key], `${BY_AGENT}Dana asked.`, clock, "a3");
  assert.deepEqual(w.prActions.map(a => a.id), ["a1", "a2"], "a stop just made gets its words");
  const rows = activity(w).filter(r => r.key.startsWith("action:"));
  assert.deepEqual(rows.map(r => [r.key, r.detailBy ?? null]).sort(), [["action:a1", null], ["action:a2", "agent"]]);
});

test("one workflow for all their own repositories fits its card in every form: a short label, the steps as a list, repositories as a count", () => {
  const LOGINS = ["sam"], repos = Array.from({ length: 19 }, (_, i) => `sam/${["harbour", "lantern", "meadow", "orchard", "pebble"][i % 5]}-service-with-a-long-name-${i}`);
  const steps = { ready: "agent", reviewers: "agent", comment: "agent", labels: "agent", retarget: "agent", close: "agent", reply: "agent" } as const;
  const all = { review: "none", steps, mergeMethod: "rebase", ship: "github", reviewFix: { kind: "command", command: "/tidy-the-review" } } as const;
  const start = emptyPrWorkflowConfig(), picked = structuredClone(start), made = structuredClone(start);
  for (const c of [picked, made]) applyChange(c, { define: { name: "Agents run it", ...(c === made ? all : {}) } }, LOGINS);
  for (const repo of repos) applyChange(picked, { repo, workflow: "Agents run it" }, LOGINS);
  const forms: [string, typeof start, Parameters<typeof applyChange>[1]][] = [["the rule", made, { rule: { own: "Agents run it" } }], ["both rules", made, { rule: { own: "Agents run it", other: "Agents run it" } }],
    ["the workflow 19 of them use", picked, { edit: { workflow: "Agents run it", ...all } }], ["the rule's own workflow", start, { edit: { workflow: start.rule.own, ...all } }], ["one repository", made, { repo: repos[0]!, workflow: "Agents run it" }], ["a new one, for all at once", start, { define: { name: "Agents run it", ...all }, rule: { own: "Agents run it" } }]];
  for (const [what, config, change] of forms) {
    const next = structuredClone(config), words = workflowSaid(change, { config, logins: LOGINS }), plain = workflowWords(change, { config, logins: LOGINS });
    try { applyChange(next, change, LOGINS); } catch { continue; }
    assert.ok(words && typeof words !== "string" && plain && typeof plain !== "string", what);
    const step = gainsSaid({ label: plain.label, detail: plain.detail, items: [] }, gains(config, next, repos, LOGINS), plain);
    for (const [card, said] of [["the Assistant's", words], ["an agent's", step]] as const) {
      const option = actOption([{ label: said.label, detail: said.detail! }]);
      assert.ok(typeof option !== "string", `${what}, ${card}: ${option}`);
      assert.ok(said.label.length < QUESTION_ASK_TITLE_MAX, said.label);
      if (!said.label.startsWith("Let agents")) continue;
      for (const l of ["- Merge", "- Mark ready for review and back to draft", "- Change labels and assignees", "- Reply to and resolve review comments"]) assert.ok(said.detail!.includes(l), `${what}, ${card}: ${l} in ${said.detail}`);
      const shown = textsOf([said.detail, "An agent would like to do this."], "\n");
      assert.doesNotMatch(shown, /(?:^|\n)- [^\n]*\n(?!- |\n)/, `${what}, ${card}: what follows the list isn't part of its last line`); assert.doesNotMatch(shown, /(?:^|\n)- [^\n]*An agent/);
      assert.ok(repos.filter(r => said.detail!.includes(r)).length <= 2 || what === "one repository", said.detail);
    }
    if (what === "the rule") { assert.equal(step.label, "Let agents handle and merge your pull requests in your own repositories, and change other settings"); assert.match(step.detail!, /^In your own repositories \(19 now\), agents then do this without asking you:/); assert.match(step.detail!, /\n\nThis sets the workflow "Agents run it" for your own repositories\./); }
    assert.equal((JSON.stringify(plain.exact).match(/service-with-a-long-name-/g) ?? []).length > 18, config === picked && what.startsWith("the workflow"), "what the press is held to keeps every one that was picked");
  }
});
