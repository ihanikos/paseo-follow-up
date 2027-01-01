import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { until } from "./support/until";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CardActs } from "../server/card-runner";
import { allowSaid, PrShellGuard, shellAct, ShellFacts, type FactDeps, type PrFact } from "../server/pr-shell-guard";
import { SHELL_STEP, stepAct, StepGate, stepSaid, type StepArgs, type StepContext } from "../server/pr-steps-gate";
import { pressedLine, withoutPlans } from "../server/held-plans";
import { developerAnswer, dismissQuestion, undoDismiss } from "../server/questions";
import { dismissItem } from "../server/dismiss";
import { GONE_MS, LostCards, lostCards } from "../server/step-cards-together";
import { PERMISSIONS_FILE, StepPermissions } from "../server/step-permissions";
import type { Verb } from "../server/their-word";
import { Store } from "../server/store";
import { TheirWord } from "../server/their-word-gate";
import { DEVELOPER } from "../shared/actor";
import { answerMessage, closeAsk, OTHER, type Question, questionSchema } from "../shared/questions";
import { ENVELOPE_SEPARATOR } from "../shared/queue";
import { applyChange, emptyPrWorkflowConfig, workflowFor } from "../shared/workflows";
import { clock, pr, workspace } from "./fixtures";
import { tempDir, testStore } from "./support/store-temp-dir";

// a-pr-step-needs-permission, for the shell: a command with a step on a pull request passes the same gate as the tools. Invented data only.

const REPO = "example/app", ME = "main-agent", CWD = "/work/app";
const key = (n: number) => `${REPO}#${n}`;
type Config = ReturnType<typeof emptyPrWorkflowConfig>;
const config = (change: Record<string, unknown> = {}): Config => { const c = emptyPrWorkflowConfig(); applyChange(c, { repo: REPO, ...change } as never, ["sam"]); return c; };
type Steps = Record<string, "agent" | "ask">;

async function world(t: TestContext, o: { people?: { login: string; name: string }[]; config?: Config; steps?: Steps; mine?: (key: string) => boolean | null; followed?: boolean; git?: FactDeps["git"]; mergeLabels?: string[] } = {}) {
  const dir = await tempDir(t, "pr-shell-guard-"), store = testStore(Store, dir);
  await store.mutate(s => { s.workspaces = [workspace({ prs: [pr()], ...(o.followed === false ? { enable_tracking: false } : {}) })]; });
  const w = { now: clock, chat: [] as { text: string; id: string; at?: number; agent?: string }[], unread: false, /** What Follow-up sent, and for whom. */ ledger: [] as { agentId: string; messageId: string; by: string; at: string }[], family: [] as string[], config: o.config ?? config(), steps: o.steps, prs: [] as PrFact[], reads: [] as string[], branch: "login" as string | null, down: false, issues: [] as number[], pressed: [] as string[], sent: [] as string[], logs: [] as string[], saved: [] as unknown[], /** While a press is at it, once it began. */ during: null as null | (() => Promise<void>) };
  const add = (n: number, more: Partial<PrFact> = {}) => { w.prs.push({ key: key(n), open: true, draft: true, headBranch: `branch-${n}`, ...more }); };
  add(1, { headBranch: "login" });
  const word = new TheirWord({
    directory: dir, applies: async () => false, turn: () => ({ id: "t1", at: null }), sources: { ledger: async () => w.ledger, defer: async () => false, session: async () => false, schedule: async () => false } as never,
    read: async (id, limit) => { if (w.unread) throw new Error("Timeout"); const all = w.chat.filter(l => (l.agent ?? ME) === id); return { entries: all.map((l, i) => ({ seqStart: i, timestamp: new Date(l.at ?? clock - 60_000 + i).toISOString(), turnId: "t1", item: { type: "user_message", text: l.text, messageId: l.id } })).slice(-limit), start: all.length <= limit } as never; },
    known: async () => ({ workspaces: [], prs: w.prs.map(p => p.key) }), holder: async () => { throw new Error("unused"); }, store, mode: async () => "work-around", over: async () => new Map(), now: () => w.now,
  });
  const context: StepContext = { call: async (_m, i: any) => ({ runs: i.keys.map((k: string) => ({ key: k })) }), workspace: async id => ({ title: id, url: null }), mergeLabels: async () => ({ merge: o.mergeLabels ?? ["land-it"], fast: [] }), saved: () => o.people ?? [{ login: "dana-k", name: "Dana Kim" }], into: async () => "main" };
  const facts = new ShellFacts({ known: async () => w.prs, origin: async f => f.startsWith(CWD) ? REPO : null, now: () => w.now,
    rest: async (_repo, path) => { w.reads.push(path); if (w.down) throw new Error("HTTP 502"); const n = Number(/issues\/(\d+)$/.exec(path)?.[1]); return n ? w.issues.includes(n) ? { state: "open" } : { state: "open", draft: true, pull_request: {} } : []; },
    git: o.git ?? (async (f, args) => args[0] === "symbolic-ref" ? w.branch : args[0] === "rev-parse" && args[1] === "--show-toplevel" && f.startsWith(CWD) ? `${CWD}\n` : null) });
  const workflow = async (repo: string) => ({ ...workflowFor(w.config, repo, ["sam"]).workflow, ...(w.steps ? { steps: w.steps } : {}) }), mine = async (k: string) => o.mine ? o.mine(k) : true;
  const gate: StepGate = new StepGate({ answers: { prepare: async () => { throw new Error("No answers here"); }, use: async () => false, sent: async () => undefined, done: async () => undefined, newest: async () => null } as never, assistant: async () => false, holder: async () => (await store.snapshot()).workspaces.find(x => x.enable_tracking) ?? null, store, mode: async () => "work-around", asked: () => undefined, now: () => w.now, mine, workflow, word: (c, act, work, as) => word.run(c, act, work, as), saidNo: (...a) => word.saidNo(...a), family: async () => w.family.map(agent => ({ agent, holder: null })), freeze: (_w, args) => cards.freeze(crypto.randomUUID(), "pr_step", args) });
  const made = () => new PrShellGuard({ always: async change => { w.saved.push(change); w.steps = { ...w.steps, ...change.steps }; }, facts, gate, workflow, mine, context, permissions: new StepPermissions(dir, () => w.now), log: l => w.logs.push(l), now: () => w.now });
  let guard = made();
  const cards: CardActs = new CardActs({ at: "workspace", store, reachable: async () => true, asked: () => undefined, send: async id => { w.sent.push(id); }, retryMs: 5,
    dry: async (_tool, a) => {
      const args = a as StepArgs;
      if (args.tool === SHELL_STEP) { const plan = await guard.plan(args); return { ...plan, run: async (began: () => void) => { const out = await plan.run(began); await w.during?.(); return out; } } as never; }
      const built = await stepAct("pr_batch", args.args, context) as { act: any };
      return { reply: { said: stepSaid(built.act, new Map()) }, run: async (began: () => void) => { began(); w.pressed.push(JSON.stringify(args.args)); await w.during?.(); return { results: (args.args.keys as string[]).map(k => ({ key: k, state: "submitted" })) }; } };
    },
    world: async () => ({ state: await store.snapshot(), rows: [], now: clock, timeZone: null, workflows: null }) });
  const run = async (command: string, agent = ME, cwd = CWD, more: { id?: string; repo?: string } = {}, gone?: () => boolean) => { const a = await guard.check({ agent, command, cwd, ...more }, gone); return a.allow ? null : a.reason; };
  const questions = async () => (await store.snapshot()).workspaces[0]!.questions as Question[];
  const press = async (id: string, choice = "A") => { await store.mutateWorkspace("workspace", x => { developerAnswer(x, id, choice, undefined, "send", clock); }); await cards.run(id); await cards.settle(); };
  /** Carries out an answer that is there already. */ const redo = async (id: string) => { await cards.run(id); await cards.settle(); };
  return { redo, dir, w, store, workspace: async () => (await store.snapshot()).workspaces[0]!, facts, add, run, questions, press, say: (text: string, more: { at?: number; agent?: string } = {}) => { w.chat.push({ text, id: `msg_${more.at ?? 1766000000000}_line${w.chat.length}`, ...more }); }, restart: () => { guard = made(); }, outcome: async (id: string) => ((await questions()).find(q => q.id === id)!.acts as { outcome?: string }[])[0]!.outcome };
}

test("what is no step on a pull request always runs, whatever is down", async t => {
  const f = await world(t);
  f.w.down = true; f.w.config = null as never;
  for (const c of ["gh pr view 12 --json state", "gt log", "gh run list", "git push", "gh pr create --draft --fill", "gh pr merge 1 --disable-auto", "echo 'gh pr merge 1'", "gt submit --no-interactive", "gh issue create -t x -b y"]) assert.equal(await f.run(c), null, c);
  assert.deepEqual([f.w.reads, await f.questions()], [[], []]);
});

test("a step the workflow doesn't allow stops before it runs, with the page's own card", async t => {
  const f = await world(t);
  const why = await f.run("cd /work/app && gh pr ready 1");
  assert.equal(why, "Follow-up stopped this command before it ran, so nothing in it ran.\nMark example/app#1 ready for review: The PR workflow doesn't let agents do this by themselves, and the developer hasn't asked for it. Prepared, and nothing ran: the developer has the card (Q1). That card is the ask: don't ask for the press again, in needs_you or in the chat. Go on with your other work; you hear in this chat when they press. Another command (gh, gt, glab, the API) isn't allowed to do it either.");
  const [q] = await f.questions();
  assert.deepEqual([q!.title, q!.options.map(o => o.label)], ["Mark example/app#1 ready for review?", ["Do it", "Not now", "Always in this repository"]]);
  await f.press("Q1");
  assert.deepEqual(f.w.pressed, ['{"action":"ready","keys":["example/app#1"]}'], "the press does it, so the command isn't needed any more");
});

test("the current branch, a branch's name and a number in a variable", async t => {
  const f = await world(t);
  for (const c of ["gh pr ready", "gh pr ready login", "N=1; gh pr ready $N", "for n in 1; do gh pr ready $n; done", 'gh pr ready "$(gh pr view --json number -q .number)"']) assert.match((await f.run(c))!, /^Mark example\/app#1 ready/m, c);
  assert.equal((await f.questions()).length, 1, "one card for all of them");
  assert.match((await f.run("gh pr ready $PR"))!, /marks a pull request ready for review, but not which one can be told from the text\. Write it with the plain number instead of a variable, and run it again\./);
  assert.match((await f.run("gh pr ready $PR", ME, "/elsewhere"))!, /plain number and the repository \(-R owner\/repo\)/);
});

test("a comment by its own id: the agent hears that nobody can tell where it is, and isn't asked for a number it wrote already", async t => {
  const f = await world(t, { config: config({ review: "none" }) });
  for (const c of ["gh api -X DELETE repos/example/app/pulls/comments/99", "gh api -X PATCH repos/example/app/issues/comments/99 -f body=Done", "gh api -X DELETE repos/example/app/pulls/comments/$ID", "gh api -X DELETE repos/{owner}/{repo}/pulls/comments/99"]) {
    const said = (await f.run(c))!;
    assert.match(said, /by the comment's own id\. That id doesn't say which pull request the comment is on/, c);
    assert.match(said, /tell the developer at the end of your turn which comment it is \(its link\)/, c);
    assert.doesNotMatch(said, /plain number|variable|run it again/, c);
  }
  assert.deepEqual(await f.questions(), []);
  assert.match((await f.run("gh pr comment $PR -b Done"))!, /Write it with the plain number instead of a variable/, "a variable is still asked for");
});

test("a setting holds for the developer's own pull requests, so one that can't be told stops there too", async t => {
  const f = await world(t, { config: config({ review: "none" }), mine: k => k !== key(2) });
  f.w.issues = [30];
  for (const c of ["gh pr ready $PR", "read -r N; gh pr merge \"$N\"", "gh pr edit $PR --add-label docs"]) assert.match((await f.run(c))!, /not which one can be told from the text\. Write it with the plain number instead of a variable/, c);
  f.w.branch = "nobody-knows";
  assert.match((await f.run("gh pr merge"))!, /finds no pull request for this branch\. Write it with the plain number/);
  f.w.branch = "login";
  assert.equal(await f.run("gh pr merge"), null);
  f.w.down = true;
  assert.match((await f.run("gh pr merge other-branch"))!, /couldn't read just now which pull request/);
  f.w.down = false;
  for (const c of ["gh pr view $PR", "gh pr merge 1 --disable-auto", "gh issue close 30", "gh issue edit 30 --add-label docs", "gh pr create --draft --fill && gh pr edit --add-label docs"]) assert.equal(await f.run(c), null, c);
  assert.deepEqual(await f.questions(), []);
});

test("a check nobody waits for any more uses nothing up", async t => {
  const f = await world(t);
  await f.run("gh pr close 1"); await f.press("Q1");
  let gone = false;
  const left = await f.run("gh pr close 1", ME, CWD, { id: "call-1" }, () => gone = true);
  assert.ok(left, "it says no to nobody");
  assert.equal(await f.run("gh pr close 1", ME, CWD, { id: "call-1" }), null, "asked again, the permission is there");
  assert.ok(await f.run("gh pr close 1"), "once");
  f.say("Mark #1 ready");
  assert.ok(await f.run("gh pr ready 1", ME, CWD, {}, () => true));
  assert.equal(await f.run("gh pr ready 1"), null, "and so are their words");
});

test("one call asked about twice counts while one of the two still waits", async t => {
  const f = await world(t);
  await f.run("gh pr close 1"); await f.press("Q1");
  const [a, b] = await Promise.all([f.run("gh pr close 1", ME, CWD, { id: "call-1" }, () => true), f.run("gh pr close 1", ME, CWD, { id: "call-1" })]);
  assert.deepEqual([a, b], [null, null]);
});

test("No review: its own pull requests go through, somebody else's never", async t => {
  const f = await world(t, { config: config({ review: "none" }), mine: k => k !== key(2) });
  f.add(2);
  for (const c of ["gh pr merge 1 --squash", "gh pr ready 1", "gh pr edit 1 --base main", "gh pr edit 1 --add-label docs", "gh pr create --fill", "gt submit --publish --stack"]) assert.equal(await f.run(c), null, c);
  for (const c of ["gh pr merge 2", "gh pr comment 1 -b hi", "gh pr edit 1 --add-reviewer dana-k", "gh pr edit 2 -t 'New title'", "gh pr review 1 --approve"]) assert.ok(await f.run(c), c);
});

test("their own word allows it once, and one call asked about twice is one", async t => {
  const f = await world(t);
  f.say("Mark #1 ready");
  assert.equal(await f.run("gh pr ready 1", ME, CWD, { id: "call-1" }), null);
  assert.equal(await f.run("gh pr ready 1", ME, CWD, { id: "call-1" }), null, "the same call");
  assert.ok(await f.run("gh pr ready 1", ME, CWD, { id: "call-2" }), "another call is another time");
  assert.ok(await f.run("gh pr ready 1 && echo done", ME, CWD, { id: "call-1" }), "and so is another command");
});

test("Allow once: one press is one run, and the same command again has a card by itself", async t => {
  // The pull request is as it was before each time: the developer took the step back, or it failed.
  for (const c of ["gh pr close 1", "gh pr reopen 1", "gh pr edit 1 --base release", "gh pr edit 1 --add-assignee @me"]) {
    const f = await world(t);
    for (const time of [1, 2]) {
      assert.match((await f.run(c))!, new RegExp(`the developer has the card \\(Q${time}\\)`), c);
      assert.equal((await f.questions()).length, time, c);
      await f.press(`Q${time}`);
      assert.equal(await f.run(c), null, `a press is all it takes: ${c}`);
    }
    assert.ok(await f.run(c), c);
  }
});

test("a step the page can do is done by the press, so its command never runs on it", async t => {
  for (const [c, action] of [["gh pr ready 1", "ready"], ["gh pr ready 1 --undo", "draft"], ["gh pr edit 1 --base main", "retarget"], ["gh pr merge 1 --squash", "merge"], ["gh pr merge 1 --auto", "auto_merge"], ["gh pr edit 1 --add-label land-it", "add_labels"], ["gh pr edit 1 --add-label @land", "add_labels"]] as const) {
    const f = await world(t, { mergeLabels: ["land-it", "@land"] });
    assert.ok(await f.run(c), c); await f.press("Q1");
    assert.deepEqual(f.w.pressed.map(p => (JSON.parse(p) as { action: string }).action), [action], c);
    assert.match((await f.run(c))!, /the developer has the card \(Q2\)/, c);
  }
});

test("Allow once: a comment is one run, also when one call is asked about twice", async t => {
  const f = await world(t);
  await f.run("gh pr comment 1 -b x"); await f.press((await f.questions()).at(-1)!.id);
  assert.equal(await f.run("gh pr comment 1 -b x", ME, CWD, { id: "call-1" }), null);
  assert.equal(await f.run("gh pr comment 1 -b x", ME, CWD, { id: "call-1" }), null, "one call, asked about twice");
  assert.ok(await f.run("gh pr comment 1 -b x", ME, CWD, { id: "call-2" }));
  assert.ok(await f.run("gh pr comment 1 -b x"));
});

test("a name counts when it fits one person: with two saved Danas, Dana gets a card", async t => {
  const kim = { login: "dana-k", name: "Dana Kim" }, lee = { login: "dana-l", name: "Dana Lee" };
  for (const [people, runs] of [[[kim], true], [[kim, lee], false]] as const) {
    const f = await world(t, { people: [...people] });
    f.say("Ask Dana to review #1");
    assert.equal(await f.run("gh pr edit 1 --add-reviewer dana-k") === null, runs, `${people.length} saved`);
    assert.deepEqual((await f.questions()).map(q => q.title), runs ? [] : ["Ask Dana Kim (dana-k) to review example/app#1?"]);
  }
});

test("the people saved for reviews are nobody's assignees by themselves", async t => {
  const f = await world(t);
  f.say("Assign somebody to example/app#1");
  assert.ok(await f.run("gh pr edit 1 --add-assignee dana-k"));
  f.say("Assign Dana to example/app#1");
  assert.equal(await f.run("gh pr edit 1 --add-assignee dana-k"), null);
});

test("Allow once: steps in one command that undo each other are one run, in either order", async t => {
  for (const c of ["gh pr close 1 && gh pr reopen 1", "gh pr reopen 1; gh pr close 1", "gh pr close 1\ngh pr reopen 1", "gh pr edit 1 --base release && gh pr edit 1 --base next", "gh pr edit 1 --add-assignee @me; gh pr edit 1 --remove-assignee @me"]) {
    const f = await world(t);
    assert.ok(await f.run(c), c);
    for (const q of await f.questions()) await f.press(q.id);
    assert.equal(await f.run(c), null, c);
    assert.ok(await f.run(c), `once: ${c}`);
  }
  const f = await world(t);
  f.add(2);
  const both = "gh pr close 1 && gh pr close 2";
  await f.run(both);
  for (const q of await f.questions()) await f.press(q.id);
  assert.equal(await f.run(both), null);
  assert.ok(await f.run(both), "one press for each is one run");
});

test("Allow once: a permission that wasn't used ends after 7 days", async t => {
  for (const [ms, runs] of [[-60_000, true], [60_000, false]] as const) {
    const f = await world(t);
    await f.run("gh pr close 1"); await f.press("Q1");
    f.w.now += 7 * 86_400_000 + ms;
    assert.equal(await f.run("gh pr close 1") === null, runs);
  }
});

const BOTH = "gh pr close 1 && gh pr reopen 1", NOW = "Nothing ran yet: run your command again now. This allows it once.";
const cant = (why: string) => `Your command can't run whole: ${why}. Run a part of it only if that is right without the rest.${/^the developer/.test(why) ? " Don't ask for it again." : ""}`;
const told = async (f: Awaited<ReturnType<typeof world>>, id: string) => pressedLine((await f.questions()).find(q => q.id === id)!);

test("two cards of one command: the first press says to wait for the other, the second that it runs", async t => {
  const f = await world(t);
  await f.run(BOTH); await f.press("Q1");
  assert.equal(await told(f, "Q1"), "Still waiting for Q2. Run your command again when that is allowed too.");
  assert.ok(await f.run(BOTH), "tried too early: only the other one is asked about");
  assert.equal((await f.questions()).length, 2);
  await f.press("Q2");
  assert.equal(await told(f, "Q2"), NOW);
  assert.equal(await f.run(BOTH), null);
});

test("cards of two commands don't wait for each other, and the last command counts", async t => {
  const f = await world(t);
  await f.run("gh pr close 1"); await f.run("gh pr comment 1 -b x"); await f.press("Q1");
  assert.equal(await told(f, "Q1"), NOW);
  const g = await world(t);
  await g.run(BOTH); await g.run("gh pr close 1"); await g.press("Q1");
  assert.equal(await told(g, "Q1"), NOW, "it runs the close alone now");
});

test("a card that is refused: the command can't run whole, whichever press comes first", async t => {
  const f = await world(t);
  await f.run(BOTH); await f.press("Q2", "B"); await f.press("Q1");
  assert.equal(await told(f, "Q1"), cant("the developer said no to Q2"));
  const g = await world(t);
  await g.run(BOTH); await g.press("Q1"); await g.run(BOTH); await g.press("Q2", "B");
  assert.equal(await told(g, "Q2"), cant("the developer said no to Q2"));
  assert.deepEqual(lostCards(await g.workspace(), clock + GONE_MS).lost, [], "that answer said it");
  await g.run("gh pr comment 1 -b x"); await g.press("Q3", "B");
  assert.equal(await told(g, "Q3"), null, "a command with one card needs no word more");
});

test("a card answered in the developer's own words: the other one says to read them, never that the command may run", async t => {
  const READ = "The developer answered Q2 in their own words: read that first, and run your command again only if it says so.";
  const own = (f: Awaited<ReturnType<typeof world>>, id: string) => f.store.mutateWorkspace("workspace", x => { developerAnswer(x, id, OTHER, "Do not run that step", "send", clock); });
  const f = await world(t);
  await f.run(BOTH); await own(f, "Q2"); await f.press("Q1");
  assert.equal(await told(f, "Q1"), READ);
  const g = await world(t);
  await g.run(`${BOTH} && gh pr comment 1 -b x`); await own(g, "Q2"); await g.press("Q1");
  assert.equal(await told(g, "Q1"), `Still waiting for Q3. ${READ}`);
  await g.press("Q3");
  assert.equal(await told(g, "Q3"), READ);
});

/** What tells the waiting agents, with a queue that takes a key once, and its clock. `start` is a worker that starts again. */
function telling(f: Awaited<ReturnType<typeof world>>) {
  const sent: { key: string; agent: string; text: string }[] = [], taken = new Set<string>(), at = { now: clock }, logs: string[] = [];
  let due: { fn: () => void; at: number } | null = null, breaks = false, looking: Promise<void> = Promise.resolve(), cards: LostCards;
  const store = { snapshot: () => f.store.snapshot(), mutateWorkspace: (async (id: string, work: never) => { if (breaks) { breaks = false; throw new Error("stopped"); } return f.store.mutateWorkspace(id, work); }) as typeof f.store.mutateWorkspace };
  const make = () => new LostCards({ store, holders: s => s.workspaces, log: l => { logs.push(l); }, now: () => at.now,
    send: async ({ key, agent, text }) => { if (!taken.has(key)) { taken.add(key); sent.push({ key, agent, text }); } },
    timers: { set: (fn, ms) => due = { fn, at: at.now + ms }, clear: () => { due = null; } } });
  const start = async () => { due = null; cards = make(); await cards.start(); };
  f.store.onChanged = async state => { looking = Promise.all([looking, cards.look(state)]).then(() => undefined); };
  return { sent, logs, start, breakOnce: () => { breaks = true; }, armed: () => due !== null,
    pass: async (ms: number) => { at.now += ms; if (due && due.at <= at.now) { const { fn } = due; due = null; fn(); } for (let i = 0; i < 3; i++) { await looking; await f.store.snapshot(); await new Promise(done => setImmediate(done)); } } };
}
const remove = (f: Awaited<ReturnType<typeof world>>, id: string) => f.store.mutateWorkspace("workspace", w => dismissItem(w, `question:${id}`, DEVELOPER, clock));

test("a card that is dismissed or closes while the agent waits for it: one message once Undo is over, and none when nobody waits", async t => {
  for (const [how, why] of [["dismissed", "the developer dismissed Q2"], ["closed", "Q2 is closed"]] as const) {
    const f = await world(t), tell = telling(f);
    await tell.start();
    await f.run(BOTH); await f.press("Q1"); await tell.pass(GONE_MS);
    assert.equal(tell.sent.length, 0, "it is still open");
    await f.store.mutateWorkspace("workspace", w => { closeAsk(w.questions[1]!, how === "dismissed" ? { at: clock + GONE_MS, reason: "x", by: "developer", dismissed: true } : { at: clock + GONE_MS, reason: "example/app#1 is closed.", by: null, auto: "step" }); });
    await tell.pass(GONE_MS - 1);
    assert.equal(tell.sent.length, 0, "Undo may still bring it back");
    await tell.pass(1); await tell.pass(GONE_MS); await tell.start();
    assert.deepEqual(tell.sent, [{ key: "cards:workspace:Q1", agent: ME, text: cant(why) }]);
    assert.equal(tell.armed(), false);
  }
  const g = await world(t), quiet = telling(g);
  await quiet.start(); await g.run(BOTH);
  assert.deepEqual(await remove(g, "Q2"), { name: "Q2" });
  await quiet.pass(GONE_MS);
  assert.equal(quiet.sent.length, 0, "nobody was told to wait");
  await g.press("Q1");
  assert.equal(await told(g, "Q1"), cant("the developer dismissed Q2"));
});

test("Remove and Undo: no message, and the agent still waits for that card", async t => {
  const f = await world(t), tell = telling(f);
  await tell.start(); await f.run(BOTH); await f.press("Q1");
  assert.deepEqual(await remove(f, "Q2"), { name: "Q2", told: true }, "the toast doesn't say that the agent wasn't messaged");
  assert.equal((await f.questions())[1]!.closed!.told, true);
  await tell.pass(GONE_MS / 2);
  await f.store.mutateWorkspace("workspace", w => { undoDismiss(w, "Q2"); });
  await tell.pass(GONE_MS); await tell.pass(GONE_MS);
  assert.equal(tell.sent.length, 0);
  assert.equal((await f.questions())[0]!.together!.waits, true);
  await f.press("Q2");
  assert.equal(await told(f, "Q2"), NOW);
  assert.equal(await f.run(BOTH), null);
});

test("Remove and a worker that starts again: one message, also when it stopped between the message and its note", async t => {
  const f = await world(t), tell = telling(f);
  await tell.start(); await f.run(BOTH); await f.press("Q1"); await remove(f, "Q2");
  await tell.pass(1); await tell.start(); await tell.pass(GONE_MS);
  assert.equal(tell.sent.length, 1);
  const g = await world(t), late = telling(g);
  await late.start(); await g.run(BOTH); await g.press("Q1"); await remove(g, "Q2");
  late.breakOnce(); await late.pass(GONE_MS);
  assert.equal((await g.questions())[0]!.together!.waits, true, "the note isn't written");
  assert.equal(late.logs.length, 1);
  await late.start();
  assert.equal((await g.questions())[0]!.together!.waits, undefined);
  assert.equal(late.sent.length, 1);
});

test("two cards that wait for the same third one: the agent hears once that it is gone", async t => {
  const f = await world(t), tell = telling(f), three = `${BOTH} && gh pr comment 1 -b x`;
  await tell.start(); await f.run(three); await f.press("Q1"); await f.press("Q2"); await remove(f, "Q3");
  await tell.pass(GONE_MS); await tell.pass(GONE_MS);
  assert.deepEqual(tell.sent.map(m => m.text), [cant("the developer dismissed Q3")]);
});

test("an Undo while another message is on its way counts: that agent isn't told, and still waits", async t => {
  const f = await world(t), at = { now: clock }, sent: string[] = [];
  f.add(2); await f.run(BOTH); await f.run(BOTH.replaceAll("1", "2"), "helper-agent");
  for (const [one, two] of [["Q1", "Q2"], ["Q3", "Q4"]] as const) { await f.press(one); await remove(f, two); }
  const undo = (id: string) => f.store.mutateWorkspace("workspace", w => { undoDismiss(w, id); });
  const cards = new LostCards({ store: f.store, holders: s => s.workspaces, log: l => assert.fail(l), now: () => at.now, timers: { set: () => 0, clear: () => {} },
    send: async m => { if (sent.push(m.agent) === 1) { await undo("Q2"); await undo("Q4"); } } });
  at.now += GONE_MS; await cards.start(); cards.stop();
  assert.deepEqual(sent, [ME]);
  assert.deepEqual((await f.questions()).filter(q => q.together?.waits).map(q => q.id), ["Q1", "Q3"], "both cards are back, and both agents wait for them");
});

/** The next press on it comes to nothing, once; `again`: a new card offers it again. */
const fails = (f: Awaited<ReturnType<typeof world>>, again: boolean) => {
  const real = f.facts.number.bind(f.facts); let first = true;
  f.facts.number = async (repo, n) => { const pr = await real(repo, n); if (!pr || (again && !first)) return pr; first = false; return { ...pr, open: false }; };
};
const TWO = "gh pr close 1 && gh pr comment 1 -b x";

test("a press that came to nothing: its new card takes its place in the command", async t => {
  const f = await world(t);
  await f.run(TWO); fails(f, true); await f.press("Q1");
  assert.match((await told(f, "Q1"))!, /The developer has a new card about it, Q3\.$/);
  assert.deepEqual((await f.questions()).map(q => q.together?.cards), [undefined, ["Q3", "Q2"], ["Q3", "Q2"]]);
  await f.press("Q3");
  assert.equal(await told(f, "Q3"), "Still waiting for Q2. Run your command again when that is allowed too.");
  await f.press("Q2");
  assert.equal(await told(f, "Q2"), NOW);
  assert.equal(await f.run(TWO), null);
});

const open = async (f: Awaited<ReturnType<typeof world>>) => (await f.questions()).filter(q => !q.answer && !q.closed);
test("the command runs again while a press fails: one card for that step, and it says why", async t => {
  const f = await world(t), real = f.facts.number.bind(f.facts); let first = true;
  await f.run(TWO);
  f.facts.number = async (repo, n) => { const pr = await real(repo, n); if (!pr || !first) return pr; first = false; await f.run(TWO); return { ...pr, open: false }; };
  await f.press("Q1");
  assert.deepEqual((await open(f)).map(q => [q.id, q.title, q.background, q.together?.cards]), [["Q2", "Comment on example/app#1?", (await open(f))[0]!.background, ["Q4", "Q2"]], ["Q4", "Close example/app#1 didn't happen", "example/app#1 isn't open any more.", ["Q4", "Q2"]]]);
  assert.match((await told(f, "Q1"))!, /The developer has a new card about it, Q4\.$/);
  await f.press("Q4");
  assert.equal(await told(f, "Q4"), "Still waiting for Q2. Run your command again when that is allowed too.");
  await f.press("Q2");
  assert.equal(await told(f, "Q2"), NOW);
  assert.equal(await f.run(TWO), null);
});

test("the command runs again while a press breaks off: one card, and it says that nobody knows and to look first", async t => {
  // The shell's Allow once, and a tool's Do it.
  for (const c of [TWO, "gh pr ready 1 && gh pr comment 1 -b x"]) {
    const f = await world(t), tell = telling(f);
    await tell.start(); await f.run(c); await f.press("Q2");
    f.w.during = async () => { f.w.during = null; await f.run(c); throw new Error("The line dropped."); };
    await f.press("Q1");
    const cards = await open(f), card = cards.at(-1)!;
    assert.equal(cards.length, 1, c);
    assert.match(card.title, /^Nobody knows whether this was done: /, c);
    assert.match(card.background!, /The line dropped\..* Look there first\./, c);
    assert.equal(card.recommend, "B"); assert.match(card.options[0]!.label, /^Again: /);
    await tell.pass(GONE_MS); await tell.pass(GONE_MS);
    assert.equal(tell.sent.length, 0, "the card that went tells nobody anything");
    await f.press(card.id, "B");
    assert.equal(await told(f, card.id), cant(`the developer said no to ${card.id}`));
  }
});

test("the command runs again while a press fails for good: only that news stays", async t => {
  const f = await world(t), real = f.facts.number.bind(f.facts), tell = telling(f); let first = true;
  await tell.start(); await f.run(TWO); await f.press("Q2");
  f.facts.number = async (repo, n) => { const pr = await real(repo, n); if (!pr) return pr; if (first) { first = false; await f.run(TWO); } return { ...pr, open: false }; };
  await f.press("Q1");
  assert.deepEqual((await open(f)).map(q => [q.title, q.background, q.options.map(o => o.label)]), [["Close example/app#1 didn't happen", "example/app#1 isn't open any more.", ["OK"]]]);
  assert.ok((await told(f, "Q1"))!.endsWith(cant("Q1 came to nothing")));
  await tell.pass(GONE_MS); await tell.pass(GONE_MS);
  assert.equal(tell.sent.length, 0);
});

test("a press that fails leaves another agent's card for the same step alone", async t => {
  const f = await world(t), real = f.facts.number.bind(f.facts); let first = true;
  await f.run("gh pr close 1");
  f.facts.number = async (repo, n) => { const pr = await real(repo, n); if (!pr || !first) return pr; first = false; await f.run("gh pr close 1", "helper-agent"); return { ...pr, open: false }; };
  await f.press("Q1");
  assert.deepEqual((await open(f)).map(q => [q.id, q.askedBy]), [["Q2", "helper-agent"], ["Q3", ME]]);
});

test("the command runs again while a press does its step: nothing asks for that step a second time", async t => {
  const c = "gh pr ready 1 && gh pr comment 1 -b x", f = await world(t);
  await f.run(c);
  f.w.during = async () => { f.w.during = null; await f.run(c); };
  await f.press("Q1");
  assert.deepEqual((await open(f)).map(q => q.id), ["Q2"]);
  assert.match((await told(f, "Q1"))!, /Don't do it again\. Still waiting for Q2\./);
  await f.press("Q2");
  assert.equal(await told(f, "Q2"), "Run your command again now, without what Q1 did. This allows it once.");
});

test("a no to the new card says that the command can't run whole, and nothing says it twice", async t => {
  const f = await world(t);
  await f.run(TWO); await f.press("Q2"); fails(f, true); await f.press("Q1"); await f.press("Q3", "B");
  assert.equal(await told(f, "Q3"), cant("the developer said no to Q3"));
  assert.deepEqual(lostCards(await f.workspace(), clock + GONE_MS).lost, []);
});

test("a press that came to nothing without a new way to do it: that answer says that the command can't run whole", async t => {
  const f = await world(t);
  await f.run(TWO); await f.press("Q2"); fails(f, false); await f.press("Q1");
  assert.ok((await told(f, "Q1"))!.endsWith(cant("Q1 came to nothing")));
  assert.deepEqual(lostCards(await f.workspace(), clock + GONE_MS).lost, []);
});

test("a step the press does itself is left out of the command, in either order", async t => {
  const c = "gh pr ready 1 && gh pr comment 1 -b x";
  const f = await world(t);
  await f.run(c); await f.press("Q1");
  assert.match((await told(f, "Q1"))!, /Don't do it again\. Still waiting for Q2\. Run your command again when that is allowed too, without this step\.$/);
  await f.press("Q2");
  assert.equal(await told(f, "Q2"), "Run your command again now, without what Q1 did. This allows it once.");
  assert.equal(await f.run("gh pr comment 1 -b x"), null);
  const g = await world(t);
  await g.run(c); await g.press("Q2"); await g.press("Q1");
  assert.match((await told(g, "Q1"))!, /Don't do it again\. Run your command again now, without what Q1 did\. This allows it once\.$/);
  const h = await world(t);
  await h.run("gh pr ready 1 && gh pr merge 1"); await h.press("Q1"); await h.press("Q2");
  assert.match((await told(h, "Q2"))!, /Don't do it again\.$/, "the presses did all of it");
});

test("a step that gets no card stops the whole command for good, and what the cards hold stays in the worker", async t => {
  const f = await world(t);
  await f.run("gh pr comment 1 -b x && gh pr review 1 --approve"); await f.press("Q1");
  assert.equal(await told(f, "Q1"), cant("another step in it isn't allowed"));
  assert.equal("together" in withoutPlans((await f.questions())[0]!), false);
});

test("a base branch counts letter for letter, a login doesn't", async t => {
  const f = await world(t);
  f.add(2);
  await f.run("gh pr edit 1 --base release"); await f.press("Q1");
  assert.ok(await f.run("gh pr edit 1 --base Release"), "another branch");
  assert.equal(await f.run("gh pr edit 1 --base release"), null);
  const was = (await f.questions()).length;
  await f.run("gh pr edit 1 --base next && gh pr edit 2 --base Next");
  assert.equal((await f.questions()).length, was + 2, "a card for each branch");
  const exact = (verb: Verb, name: string) => (allowSaid(shellAct(verb, [key(1)], [name])).items as { exact: string }[])[0]!.exact;
  assert.notEqual(exact("retarget", "release"), exact("retarget", "Release"));
  assert.equal(exact("assign", "dana-k"), exact("assign", "Dana-K"));
});

test("Always in this repository on a command's card saves the setting, and the command may run", async t => {
  const f = await world(t);
  await f.run("gh pr comment 1 -b x");
  const q = (await f.questions()).at(-1)!;
  assert.deepEqual(q.options.map(o => o.label), ["Allow once", "Not now", "Always in this repository"]);
  await f.press(q.id, "C");
  assert.deepEqual(f.w.saved, [{ repo: REPO, steps: { comment: "agent" }, answered: true }]);
  assert.equal(await f.run("gh pr comment 1 -b x"), null);
  assert.equal(await f.run("gh pr comment 1 -b y"), null);
});

test("a later Stop takes back a word that was read for a stopped command", async t => {
  const f = await world(t);
  f.say("Mark #1 ready");
  assert.ok(await f.run("gh pr ready 1 && gh pr merge 1"));
  f.say("Stop");
  assert.ok(await f.run("gh pr ready 1"));
  assert.equal(existsSync(join(f.dir, PERMISSIONS_FILE)), false, "a word is never saved as a permission");
});

test("each step of a stopped command has its card, and an Allow once in it is given back", async t => {
  const f = await world(t);
  f.add(2);
  await f.run("gh pr close 1"); await f.press("Q1");
  const why = (await f.run("gh pr merge 1 && gh pr close 1 && gh pr reopen 2"))!;
  assert.match(why, /Merge example\/app#1/); assert.match(why, /Reopen example\/app#2/); assert.doesNotMatch(why, /Close/);
  assert.equal((await f.questions()).length, 3);
  assert.equal(await f.run("gh pr close 1"), null);
});

test("what couldn't be read says how to write it", async t => {
  const f = await world(t);
  assert.match((await f.run(`gh pr merge 1; echo ${"x".repeat(80_000)}`))!, /too long to read here.*Split it: run the gh, gt, glab or hub part by itself\./);
  assert.match((await f.run("gh pr $DO 1"))!, /in a variable\. Write it out, and run it again\./);
  assert.equal(await f.run(`echo ${"x".repeat(80_000)}`), null);
  assert.deepEqual(await f.questions(), []);
});

test("the top of the repository is asked of git, and the way goes on from there", async t => {
  const f = await world(t), seen: string[] = [], origin = f.facts.origin.bind(f.facts), sub = `${CWD}/web/src`;
  f.facts.repo = f.facts.origin = async folder => { seen.push(folder); return origin(folder); };
  assert.match((await f.run('cd "$(git rev-parse --show-toplevel)" && gh pr merge 1', ME, sub))!, /^Merge example\/app#1: /m);
  await f.run('cd "$(git rev-parse --show-toplevel)"; cd ../other; gh pr merge 1', ME, sub);
  await f.run('ROOT=$(git rev-parse --show-toplevel); cd /tmp; cd "$ROOT/docs" && gh pr merge 1', ME, sub);
  assert.deepEqual(seen, [CWD, "/work/other", `${CWD}/docs`]);
  assert.match((await f.run('cd "$(git rev-parse --show-toplevel)" && gh pr merge 1', ME, "/elsewhere"))!, /plain number and the repository/, "git can't say");
});

test("GH_REPO of the agent's shell is where gh works", async t => {
  const f = await world(t);
  assert.match((await f.run("gh pr merge 1", ME, "/elsewhere", { repo: REPO }))!, /^Merge example\/app#1: /m);
  assert.match((await f.run("gh pr merge 1", ME, CWD, { repo: "example/other" }))!, /^Merge example\/other#1: /m);
});

test("a stopped step stops the whole command, names itself, and doesn't use their word up", async t => {
  const f = await world(t);
  f.say("Mark #1 ready");
  const why = (await f.run("gh pr ready 1 && gh pr merge 1"))!;
  assert.match(why, /Merge example\/app#1/); assert.doesNotMatch(why, /Mark example/);
  f.restart();
  assert.equal(await f.run("gh pr ready 1"), null, "still theirs after a restart");
  f.say("Merge #1");
  assert.match((await f.run("gh pr ready $X; gh pr merge 1"))!, /plain number/);
  assert.equal(await f.run("gh pr merge 1"), null, "what can't be told is said before any word is used");
});

test("Allow once: the step, the pull request and the names it showed, for this agent, never the text", async t => {
  const f = await world(t);
  const why = (await f.run("gh pr comment 1 -b 'A long private thought'"))!;
  assert.match(why, /you hear in this chat when they press, and then you run the command again/);
  const [q] = await f.questions();
  assert.deepEqual([q!.title, q!.options.map(o => o.label)], ["Comment on example/app#1?", ["Allow once", "Not now", "Always in this repository"]]);
  assert.match(q!.background ?? "", /The agent writes the text itself, and it isn't shown here\./);
  assert.doesNotMatch(JSON.stringify(q), /private thought/);
  await f.press("Q1");
  assert.equal(await f.outcome("Q1"), "Nothing ran yet: run your command again now. This allows it once.");
  f.restart();
  assert.ok(await f.run("gh pr comment 1 -b hi", "another-agent"));
  assert.ok(await f.run("gh pr close 1"));
  assert.equal(await f.run("gh pr comment 1 --body-file /tmp/other.md"), null, "another text is fine");
  assert.ok(await f.run("gh pr comment 1 -b 'and one more'"), "once");
  const path = join(f.dir, PERMISSIONS_FILE);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.doesNotMatch(await readFile(path, "utf8"), /private|other\.md/);
});

test("a permission ends after 7 days, and a file nobody can read allows nothing", async t => {
  const f = await world(t);
  await f.run("gh pr close 1"); await f.press("Q1");
  f.w.now += 7 * 86_400_000 + 1;
  assert.ok(await f.run("gh pr close 1"));
  await writeFile(join(f.dir, PERMISSIONS_FILE), "{broken");
  f.restart();
  assert.ok(await f.run("gh pr close 1"));
});

test("Not now holds for the shell too, and Allow once says when the pull request is over", async t => {
  const f = await world(t);
  await f.run("gh pr close 1"); await f.press("Q1", "B");
  assert.match((await f.run("gh pr close 1"))!, /already said not now/);
  await f.run("gh pr comment 1 -b x");
  f.w.prs[0]!.open = false;
  await f.press("Q2");
  assert.match((await f.outcome("Q2"))!, /isn't open any more/);
  assert.ok(await f.run("gh pr comment 1 -b x"));
});

const answer = (f: Awaited<ReturnType<typeof world>>, id: string, choice: string, ms: number) => f.store.mutateWorkspace("workspace", w => { developerAnswer(w, id, choice, undefined, "send", clock + ms); });
/** Closing #1 is allowed, and not used yet. */
const pressed = async (t: TestContext, more: number[] = []) => { const f = await world(t); for (const n of more) f.add(n); await f.run("gh pr close 1"); await f.press("Q1"); return f; };
const CLOSE = "gh pr close 1", CLOSE_TWO = "gh pr close 1 && gh pr close 2";

test("a no after the press ends it: on another agent's card, in any workspace, and on a card for several pull requests", async t => {
  const f = await pressed(t);
  await f.run(CLOSE, "helper-agent"); await answer(f, "Q2", "B", 1_000);
  assert.match((await f.run(CLOSE))!, /already said not now to this \(Q2\)/);
  const g = await pressed(t, [2]);
  await g.run(CLOSE_TWO); await answer(g, "Q2", "B", 1_000);
  assert.match((await g.run(CLOSE))!, /the developer has the card \(Q3\)/);
  const h = await pressed(t);
  await h.run(CLOSE, "helper-agent"); await answer(h, "Q2", "B", 1_000);
  const [, no] = await h.questions();
  await h.store.mutate(s => { s.workspaces[0]!.questions.pop(); s.workspaces.push(workspace({ id: "elsewhere", questions: [no!] })); });
  assert.match((await h.run(CLOSE))!, /the developer has the card/, "the no is in another workspace");
});

test("a no after the press ends it: in the developer's own words, to this agent or one above it, for good", async t => {
  for (const [text, agent] of [["Don't close #1", ME], ["don't do that yet", ME], ["Don't close #1", "lead"]] as const) {
    const f = await pressed(t); f.w.family = ["lead"];
    f.say(text, { at: clock + 1_000, agent });
    assert.match((await f.run(CLOSE))!, /the developer has the card \(Q2\)/, text);
    f.w.chat = [];
    assert.ok(await f.run(CLOSE), "also once that message is too far back to be read");
  }
});

test("what is no such no leaves the press: one from before it, about another pull request, or words about the work", async t => {
  for (const [text, at] of [["Don't close #1", -1_000], ["Don't close #2", 1_000], ["Fix the login test too", 1_000], ["thanks!", 1_000], ["Is the login page done?", 1_000]] as const) {
    const f = await pressed(t, [2]); f.say(text, { at: clock + at });
    assert.equal(await f.run(CLOSE), null, text);
  }
  const f = await pressed(t); await f.run("gh pr reopen 1"); await answer(f, "Q2", "B", 1_000);
  assert.equal(await f.run(CLOSE), null, "a no to another step");
});

test("a sentence that can't be read ends a press where it names the pull request, as it ends an order", async t => {
  for (const text of ["Keep #1 open", "#1 should stay open", "I'll close #1 myself", "closing #1 was a mistake", "I changed my mind about #1", "\u05d0\u05dc \u05ea\u05e1\u05d2\u05d5\u05e8 \u05d0\u05ea #1", "Should #1 really be closed?", "#1?", "yes, #1 was a mistake", "#1, that was a mistake", "Yes, #1. Keep #1 open", "yes, #1 when the checks are green", "#1 when it's ready", "#1 once ci passes", "yes #1 after the tests pass", "ok #1 if green", "#1 as soon as it's approved"]) {
    const f = await pressed(t); f.say(text, { at: clock + 1_000 });
    assert.match((await f.run(CLOSE))!, /\(Q2\)/, text);
    const g = await world(t); g.say("Close #1", { at: clock - 2_000 }); g.say(text, { at: clock + 1_000 });
    assert.ok(await g.run(CLOSE), `${text}, after an order`);
  }
  const f = await pressed(t, [2]); f.say("Keep #2 open", { at: clock + 1_000 });
  assert.equal(await f.run(CLOSE), null, "it is about another one");
});

test("a yes, thanks or the order again leaves the press, also where it names the pull request", async t => {
  for (const text of ["yes", "yes, #1", "ok #1", "#1", "yes for #1", "go ahead with #1", "do it for #1", "thanks for #1", "thank you for closing #1", "thanks, #1 looks good", "close #1", "Close #1 please", "yes, close #1", "please close #1, thanks", "can you close #1?", "close #1 and #2"]) {
    const f = await pressed(t, [2]); f.say(text, { at: clock + 1_000 });
    assert.equal(await f.run(CLOSE), null, text);
  }
  // On its own such a name still takes an order back, as before.
  const f = await world(t); f.say("Close #1", { at: clock - 2_000 }); f.say("yes, #1", { at: clock + 1_000 });
  assert.ok(await f.run(CLOSE));
});

test("a no that names one pull request leaves the press on the other alone", async t => {
  for (const no of ["words", "card"]) {
    const f = await world(t); f.add(2); await f.run(CLOSE_TWO); await f.press("Q1");
    if (no === "words") f.say("Don't close #1", { at: clock + 1_000 });
    else { await f.run(CLOSE, "helper-agent"); await answer(f, "Q2", "B", 1_000); }
    assert.ok(await f.run(CLOSE_TWO), "not both");
    assert.ok(await f.run(CLOSE), "not the one they named");
    assert.equal(await f.run("gh pr close 2"), null, no);
    assert.ok(await f.run("gh pr close 2"), "once");
  }
});

test("a press that a no ended stays over after a later yes on another card, and Undo of a removed card brings it back", async t => {
  const f = await pressed(t);
  await f.run(CLOSE, "helper-agent"); await answer(f, "Q2", "B", 1_000);
  await f.store.mutateWorkspace("workspace", w => { const q = structuredClone(w.questions[1]!); w.questions.push({ ...q, id: "Q3", answer: { ...q.answer!, choice: "A", at: new Date(clock + 2_000).toISOString() } }); });
  assert.ok(await f.run(CLOSE), "that yes was for the other agent");
  const g = await pressed(t);
  await g.run(CLOSE, "helper-agent"); await g.store.mutateWorkspace("workspace", w => { dismissQuestion(w, "Q2", DEVELOPER, clock + 1_000); });
  assert.match((await g.run(CLOSE))!, /The developer removed the card for this \(Q2\)/);
  await g.store.mutateWorkspace("workspace", w => { undoDismiss(w, "Q2"); });
  assert.equal(await g.run(CLOSE), null);
});

test("a no counts from the press on, also one that comes before the press is carried out", async t => {
  const f = await world(t); await f.run(CLOSE); await f.run("gh pr comment 1 -b x");
  f.w.now = clock + 3_000; f.say("don't close #1", { at: clock + 1_000 }); await f.press("Q1");
  assert.ok(await f.run(CLOSE));
  await f.press("Q2"); f.w.chat = [];
  assert.equal(await f.run("gh pr comment 1 -b x"), null);
});

test("Follow-up's own message about a press, or about a no to another step, ends no press", async t => {
  for (const recorded of [false, true]) for (const which of [["press"], ["no"], ["note"], ["press", "no"], ["no", "press"]]) {
    const f = await pressed(t); await f.run("gh pr reopen 1"); await answer(f, "Q2", "B", 500);
    const said = async (id: string, words?: string) => { const q = (await f.questions()).find(q => q.id === id)!; return answerMessage({ ...q, pressed: pressedLine(q) }, q.answer!.choice, words); };
    const texts: Record<string, string> = { press: await said("Q1"), no: await said("Q2"), note: await said("Q1", "Don't ask me again for this one") };
    f.say(which.map(w => texts[w]!).join(ENVELOPE_SEPARATOR), { at: clock + 1_000 });
    if (recorded) f.w.ledger.push({ agentId: ME, messageId: f.w.chat.at(-1)!.id, by: "developer", at: new Date(clock + 1_000).toISOString() });
    assert.equal(await f.run(CLOSE), null, `${which.join()}, ${recorded}`);
  }
});

test("a no typed on a question without options ends a press, and a yes there doesn't", async t => {
  const typedOn = async (text: string, agent = ME) => {
    const f = await pressed(t); f.w.family = ["lead"];
    const q = questionSchema.parse({ id: "Q7", title: "Anything left", question: "Is anything left to do?", askedBy: agent, askedAt: new Date(clock).toISOString(), mode: "work-around", options: [] });
    await f.store.mutateWorkspace("workspace", w => { w.questions.push(q); developerAnswer(w, "Q7", text, undefined, "send", clock + 1_000); });
    const a = (await f.questions()).at(-1)!.answer!;
    f.w.chat.push({ text: answerMessage(q, a.choice, a.words), id: "sent-7", at: clock + 1_000, agent });
    f.w.ledger.push({ agentId: agent, messageId: "sent-7", by: "developer", at: new Date(clock + 1_000).toISOString() });
    return f.run(CLOSE);
  };
  const more = " Somebody has to read the numbers in the second table again.".repeat(4);
  for (const no of ["Don't close #1", "Don't close #1 \u2014 not yet", "B \u2014 don't close #1", "Keep #1 open", `Don't close #1.${more}`]) {
    assert.match((await typedOn(no))!, /the developer has the card/, no);
    assert.ok(await typedOn(no, "lead"), `${no}, to the one above`);
  }
  for (const other of ["yes", "yes, close #1", "Don't close #2", "The docs are still open"]) assert.equal(await typedOn(other), null, other);
});

test("a new press after the no counts", async t => {
  const f = await pressed(t); f.say("Don't close #1", { at: clock + 1_000 });
  assert.match((await f.run(CLOSE))!, /\(Q2\)/);
  f.w.now = clock + 2_000; await answer(f, "Q2", "A", 2_000); await f.redo("Q2");
  assert.equal(await f.run(CLOSE), null);
});

test("a chat that can't be read uses nothing up, and one not kept back to the press is asked about again", async t => {
  const f = await pressed(t);
  f.w.unread = true; assert.match((await f.run(CLOSE))!, /couldn't check just now whether it may\. Try again in a minute/);
  assert.equal((await f.questions()).length, 1, "and there is no second card for it");
  f.w.unread = false; assert.equal(await f.run(CLOSE), null);
  const g = await pressed(t); for (let i = 0; i < 1_300; i++) g.say("thanks", { at: clock + 1_000 + i });
  assert.match((await g.run(CLOSE))!, /\(Q2\)/);
});

test("a removed card holds for the shell too, until Undo", async t => {
  const f = await world(t);
  await f.run("gh pr close 1");
  await f.store.mutateWorkspace("workspace", w => { dismissQuestion(w, "Q1", DEVELOPER, f.w.now); });
  assert.match((await f.run("gh pr close 1"))!, /The developer removed the card for this \(Q1\)/);
  await f.store.mutateWorkspace("workspace", w => { undoDismiss(w, "Q1"); });
  assert.ok(await f.run("gh pr close 1"));
  assert.equal((await f.questions()).length, 1);
  await f.press("Q1");
  assert.equal(await f.run("gh pr close 1"), null);
});

test("opening: a draft is free, one that is ready says how", async t => {
  const f = await world(t);
  f.w.branch = "new-branch";
  assert.match((await f.run("gh pr create --fill"))!, /Open it as a draft \(--draft\), and then mark it ready with pr_batch/);
  assert.match((await f.run("gt submit --publish"))!, /Leave out --publish/);
  assert.match((await f.run("gh pr create --draft --fill --reviewer dana-k"))!, /together with opening it\. Open the draft first, without that, and then do it with add_reviewers/);
  assert.match((await f.run("gh pr create --draft --fill && gh pr ready"))!, /together with opening it/);
  assert.match((await f.run("gh pr ready"))!, /finds no pull request for this branch/);
  assert.deepEqual(await f.questions(), []);
  f.w.steps = { ready: "agent", reviewers: "agent" };
  assert.equal(await f.run("gh pr create --fill --reviewer dana-k"), null);
  assert.ok(await f.run("gh pr create --fill --reviewer lee"), "only people they saved");
});

test("gt submit --publish on a draft marks it ready; --stack counts every branch of the stack", async t => {
  const parents: Record<string, string> = { "branch-2": "login", login: "main", "branch-3": "branch-2", "branch-4": "login", old: "main" };
  const f = await world(t, { git: async (_f, a) => a[0] === "symbolic-ref" ? "branch-2" : a[0] === "for-each-ref" ? Object.keys(parents).join("\n") : a[0] === "cat-file" ? JSON.stringify({ parentBranchName: parents[a[2]!.replace("refs/branch-metadata/", "")] }) : null });
  f.add(2); f.add(3); f.add(4);
  assert.match((await f.run("gt submit --publish"))!, /^Mark 2 pull requests ready for review/m);
  assert.equal(((await f.questions()).at(-1)!.acts as { items: { key: string }[] }[])[0]!.items.map(i => i.key).join(), [key(2), key(1)].join());
  assert.match((await f.run("gt submit --stack --publish"))!, /^Mark 3 pull requests ready for review/m, "not branch-4, which is beside it");
  f.w.prs = f.w.prs.filter(p => p.key !== key(3));
  assert.match((await f.run("gt submit --stack --publish"))!, /Leave out --publish/, "one of them would open");
  assert.equal(await f.run("gt submit --stack"), null);
});

/** Graphite's own file, as its 1.8 writes it. */
async function graphite(t: TestContext, rows: Record<string, string | null>, more = "") {
  const dir = await tempDir(t, "graphite-"), db = new DatabaseSync(join(dir, ".graphite_metadata.db"));
  db.exec(`CREATE TABLE branch_metadata (branch_name text not null primary key, parent_branch_name text, validation_result text); ${more}`);
  for (const [b, p] of Object.entries(rows)) db.prepare("INSERT INTO branch_metadata VALUES (?, ?, ?)").run(b, p, b === "main" ? "TRUNK" : p ? "VALID" : "BAD_PARENT_NAME");
  db.close();
  return (current: string): FactDeps["git"] => async (_f, a) => a[0] === "symbolic-ref" ? current : a[0] === "rev-parse" ? `${dir}\n` : null;
}
const STACK = { main: null, login: "main", "branch-2": "login", "branch-3": "branch-2", "branch-4": "login", lost: null };

test("gt merge is every pull request from trunk up to this branch", async t => {
  const at = await graphite(t, STACK), f = await world(t, { git: at("branch-3") });
  f.add(2); f.add(3); f.add(4);
  assert.match((await f.run("gt merge"))!, /^Merge 3 pull requests: /m);
  const items = async () => ((await f.questions()).at(-1)!.acts as { items: { key: string }[] }[])[0]!.items.map(i => i.key);
  assert.deepEqual(await items(), [key(3), key(2), key(1)], "not branch-4, which is beside it");
  f.say("Merge #3");
  assert.match((await f.run("gt merge"))!, /^Merge 3 pull requests: /m, "a word for one of them is no word for all");
  f.w.prs[1]!.open = false;
  assert.match((await f.run("gt merge"))!, /^Merge 2 pull requests: /m, "one that is merged already is left behind");
  f.w.prs = f.w.prs.filter(p => p.key !== key(2)); f.w.now += 61_000;
  assert.match((await f.run("gt merge"))!, /finds no pull request for branch-2\. Merge with pr_batch and the plain numbers instead/);
  f.w.config = config({ review: "none" });
  assert.match((await f.run("gt merge"))!, /finds no pull request for branch-2/, "also where merging is allowed");
});

test("what goes along with gt submit is for every pull request it submits", async t => {
  const at = await graphite(t, STACK), f = await world(t, { git: at("branch-2") });
  f.add(2); f.add(3); f.add(4);
  assert.match((await f.run("gt submit -m"))!, /^Merge 2 pull requests by itself|^Merge 2 pull requests .*once/m);
  assert.match((await f.run("gt submit --stack -m"))!, /^Merge 3 pull requests/m);
  assert.match((await f.run("gt submit --reviewers dana-k"))!, /^Ask Dana Kim \(dana-k\) to review 2 pull requests/m);
  assert.match((await f.run("gt submit --stack --comment hi"))!, /^Comment on 3 pull requests/m);
  assert.match((await f.run("gt submit --rerequest-review"))!, /Write the reviewer in plain words/);
  assert.equal(await f.run("gt submit --stack"), null);
  f.w.prs = f.w.prs.filter(p => p.key !== key(3));
  assert.match((await f.run("gt submit --stack --comment hi"))!, /together with opening it/);
  assert.match((await f.run("gt submit --stack --update-only --comment hi"))!, /^Comment on 2 pull requests/m);
});

test("a stack nobody can read is never taken for one pull request", async t => {
  const at = await graphite(t, STACK);
  for (const git of [undefined, at("lost"), at("never-tracked"), await graphite(t, { main: null, login: "branch-2", "branch-2": "login" }).then(g => g("login"))]) {
    const f = await world(t, git ? { git } : {});
    f.add(2);
    assert.match((await f.run("gt merge"))!, /can't tell from Graphite's records here which ones those are\. Merge with pr_batch/);
    assert.match((await f.run("gt submit -m"))!, /can't tell from Graphite's records/);
    assert.deepEqual(await f.questions(), []);
  }
});

test("a branch the command changes first is the one it is about", async t => {
  const f = await world(t);
  f.add(2, { headBranch: "other" });
  for (const c of ["git switch other && gh pr merge", "gh pr checkout 2 && gh pr merge", "(cd /elsewhere && ls); git switch other; gh pr merge", "X=$(cd /elsewhere && pwd); git checkout other; gh pr merge"]) assert.match((await f.run(c))!, /^Merge example\/app#2: /m, c);
  assert.match((await f.run("(cd /elsewhere && ls); gh pr merge"))!, /^Merge example\/app#1: /m);
  assert.match((await f.run("gt down && gh pr ready"))!, /not which one can be told from the text\. Write it with the plain number/);
  assert.match((await f.run("cd /work/app && cd - && gh pr ready"))!, /plain number and the repository/);
});

test("whose it is can't be read: an update of a pull request runs", async t => {
  const f = await world(t, { mine: () => { throw new Error("HTTP 502"); } });
  assert.equal(await f.run("gh pr edit 1 --title x"), null);
  assert.ok(await f.run("gh pr merge 1"));
});

test("two commands at the same time never run on one Allow once, and a stopped one gives it back", async t => {
  const f = await world(t);
  await f.run("gh pr comment 1 -b x"); await f.press("Q1");
  assert.ok(await f.run("gh pr comment 1 -b x && gh pr merge 1"), "stopped for its merge");
  assert.ok(await f.run("gh pr comment 1 -b x && gh pr merge $N"));
  const both = await Promise.all([f.run("gh pr comment 1 -b one"), f.run("gh pr comment 1 -b two")]);
  assert.equal(both.filter(a => a === null).length, 1);
});

test("labels: one that merges is a merge; people: the card names them", async t => {
  const f = await world(t, { steps: { labels: "agent" } });
  assert.equal(await f.run("gh pr edit 1 --add-label docs"), null);
  assert.match((await f.run("gh pr edit 1 --add-label land-it"))!, /^Merge example\/app#1/m);
  assert.match((await f.run("gh pr edit 1 --add-label $L"))!, /Write the label in plain words/);
  assert.match((await f.run("gh pr edit 1 --add-reviewer dana-k,lee"))!, /^Ask Dana Kim \(dana-k\) and lee to review example\/app#1/m);
  f.say("Ask Dana to review #1");
  assert.equal(await f.run("gh pr edit 1 --add-reviewer dana-k"), null);
});

test("several pull requests in one command are one card", async t => {
  const f = await world(t);
  f.add(2);
  assert.match((await f.run("for n in 1 2; do gh pr ready $n; done"))!, /^Mark 2 pull requests ready/m);
  assert.equal((await f.questions()).length, 1);
});

test("a number that is an issue's is free; when nobody can tell just now, it says so", async t => {
  const f = await world(t);
  f.w.issues = [40];
  assert.equal(await f.run("gh api repos/example/app/issues/40/comments -f body=hi"), null);
  assert.ok(await f.run("gh api repos/example/app/issues/41/comments -f body=hi"), "that one is a pull request");
  f.w.down = true;
  assert.match((await f.run("gh issue close 42"))!, /couldn't read whether #42 is a pull request just now\. Run it again\./);
  assert.deepEqual([f.w.logs, await f.questions()].map(x => x.length), [0, 1]);
});

test("reviews: never by a setting; their word covers a plain approval, not a text they haven't seen", async t => {
  const f = await world(t);
  f.say("Approve #1");
  assert.match((await f.run("gh pr review 1 --approve -b 'Nice'"))!, /Only the developer reviews a pull request/);
  assert.equal(await f.run("gh pr review 1 --approve"), null);
  assert.deepEqual(await f.questions(), []);
});

test("replies and threads: only where the developer picked that agents do it, on their own pull request; else the tools take them", async t => {
  const f = await world(t, { config: config({ reviewComments: "reply" }), mine: k => k !== key(2) }), reply = "gh api repos/example/app/pulls/1/comments/9/replies -f body=Done";
  const thread = "gh api graphql -f query='mutation { resolveReviewThread(input: {threadId: \"T1\"}) { thread { id } } }'";
  for (const line of [reply, thread]) assert.match((await f.run(line))!, /Use pr_reply and pr_resolve/, "nobody picked, so it waits for their press");
  f.w.steps = { reply: "agent" };
  assert.equal(await f.run(reply), null);
  assert.match((await f.run(reply.replace("pulls/1", "pulls/2")))!, /Use pr_reply and pr_resolve/, "somebody else's");
  assert.match((await f.run(thread))!, /Use pr_reply and pr_resolve/, "nobody can tell whose it is");
  f.w.config = config({ reviewComments: "fix" });
  assert.match((await f.run(reply))!, /PR workflow doesn't let agents do that here/);
});

test("their close and reopen, in their own words", async t => {
  const f = await world(t);
  f.say("Close #1");
  assert.equal(await f.run("gh pr close 1"), null);
  f.say("Reopen #1");
  assert.equal(await f.run("gh pr reopen 1"), null);
  assert.ok(await f.run("gh pr reopen 1 --comment 'Back'"), "the comment is a step of its own");
});

test("a workspace Follow-up doesn't follow gets a plain no, and a check that breaks says try again", async t => {
  const f = await world(t, { followed: false });
  assert.match((await f.run("gh pr close 1"))!, /doesn't follow this workspace, so there is no card/);
  f.w.config = null as never;
  assert.match((await f.run("gh pr close 1"))!, /couldn't check just now whether it may\. Try again in a minute\./);
});

test("the repository gh picked for a fork is the one a command is about", async t => {
  const dir = await tempDir(t, "pr-shell-repo-"), git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a]);
  git("init", "-q", "-b", "topic"); git("remote", "add", "origin", "https://github.com/me/app.git"); git("remote", "add", "upstream", "https://github.com/example/app.git");
  const facts = new ShellFacts({ known: async () => [], origin: async () => "me/app", rest: async () => [] });
  assert.deepEqual([await facts.repo(dir), await facts.origin(dir), await facts.branch(dir)], ["example/app", "me/app", "topic"], "without a mark it takes upstream first");
  git("config", "remote.origin.gh-resolved", "base");
  assert.equal(await facts.repo(dir), "me/app");
  git("config", "remote.origin.gh-resolved", "example/parent");
  assert.equal(await facts.repo(dir), "example/parent");
  git("config", "--unset", "remote.origin.gh-resolved"); git("config", "remote.upstream.gh-resolved", "base");
  assert.equal(await facts.repo(dir), "example/app");
  git("config", "url.https://github.com/.insteadOf", "hub:"); git("remote", "set-url", "upstream", "hub:example/short");
  assert.equal(await facts.repo(dir), "example/short");
  assert.equal(await facts.top(join(dir, ".git", "..")), realpathSync(dir));
  git("remote", "remove", "upstream"); git("remote", "remove", "origin");
  assert.equal(await facts.repo(dir), "me/app", "another forge");
});

test("a branch of somebody's fork is asked of GitHub, never taken for the known one", async () => {
  const known: PrFact[] = [{ key: key(1), open: true, draft: true, headBranch: "topic" }], asked: string[] = [];
  const facts = new ShellFacts({ known: async () => known, origin: async () => REPO, rest: async (_r, path) => { asked.push(path); return path.includes("head=other%3Atopic") ? [{ number: 7, state: "open" }] : []; } });
  assert.equal((await facts.ofBranch(REPO, "topic"))!.key, key(1));
  assert.equal((await facts.ofBranch(REPO, "other:topic"))!.key, key(7));
  known.push({ ...known[0]!, key: key(3) });
  assert.equal((await facts.ofBranch(REPO, "topic"))!.key, key(3), "the newest of two");
  assert.equal(await facts.ofBranch(REPO, "third:topic"), null);
  assert.equal(asked.length, 2);
});

test("what is over leaves the permissions file by itself", async t => {
  const dir = await tempDir(t, "step-permissions-"), act = { verb: "close" as const, targets: [{ kind: "pr" as const, key: key(1), name: key(1) }] };
  let now = clock;
  const one = new StepPermissions(dir, () => now);
  await one.give(ME, act); one.stop();
  now += 7 * 86_400_000 + 1;
  const rows = async () => (JSON.parse(await readFile(join(dir, PERMISSIONS_FILE), "utf8")) as { once: unknown[] }).once.length;
  assert.equal(await rows(), 1);
  const next = new StepPermissions(dir, () => now); t.after(() => next.stop());
  await next.start();
  assert.equal(await rows(), 0, "at the start");
  await next.give(ME, act);
  now += 7 * 86_400_000 - 1_000;
  await next.start(); assert.equal(await rows(), 1);
  now += 1_001;
  await until(async () => await rows() === 0);
});

test("a chat that can't be read back to an older press ends that one, and leaves a newer one", async t => {
  const f = await pressed(t, [2]);
  f.w.now = clock + 60_000; await f.run("gh pr close 2"); await answer(f, "Q2", "A", 60_000); await f.redo("Q2");
  for (let i = 0; i < 1_300; i++) f.say("thanks", { at: clock + 1_000 + i });
  assert.ok(await f.run(CLOSE_TWO), "there may be a no to the older one");
  f.w.chat = [];
  assert.equal(await f.run("gh pr close 2"), null, "the newer press stands");
  assert.ok(await f.run(CLOSE), "the older one is over");
});
