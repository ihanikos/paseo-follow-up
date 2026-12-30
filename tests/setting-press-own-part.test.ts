import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { AgentActions, type AgentActionDeps } from "../server/agent-actions";
import { CardActs } from "../server/card-runner";
import { ON_A_CARD, actsOf, type CardWorld } from "../server/card-acts";
import { gains, gainsSaid, StepGate, stepPlan, type StepArgs, type StepContext } from "../server/pr-steps-gate";
import { PrWorkflowStore } from "../server/pr-workflow";
import { developerAnswer } from "../server/questions";
import { rpcBridge } from "../server/rpc-bridge";
import { Store } from "../server/store";
import { ChangedSinceCard, ownPart, saveWorkflow, workflowShown, workflowWords } from "../server/workflow-words";
import { DEVELOPER } from "../shared/actor";
import { setPrWorkflowRpc } from "../shared/contracts";
import { stepAllowed, type PrStep } from "../shared/pr-steps";
import { isOpen, type Question } from "../shared/questions";
import { applyChange, emptyPrWorkflowConfig, workflowFor, type PrWorkflowConfig, type SetPrWorkflowInput } from "../shared/workflows";
import { clock, workspace } from "./fixtures";
import { tempDir, testStore } from "./support/store-temp-dir";

// a-press-changes-its-own-part: a press on a setting's card applies what the card names to the setting as it is now, and never lets agents do more than the card said. Invented data only.

const R = "example/app", L = ["dana"];
type Change = SetPrWorkflowInput;
const make = (...changes: Change[]) => { const c = emptyPrWorkflowConfig(); for (const x of changes) applyChange(c, x, L); return c; };
const cmd = (command: string) => ({ kind: "command", command }) as const;
const queue = (label: string) => ({ kind: "label", label }) as never;
/** What the press of a card made on `then` leaves of `now`, or why it did nothing. */
function press(change: Change, then: PrWorkflowConfig, now: PrWorkflowConfig, card = workflowShown(change, { config: then, logins: L })!): PrWorkflowConfig | string {
  assert.ok(card, "the card says something");
  const next = structuredClone(now), before = JSON.stringify(now);
  try { saveWorkflow(next, { ...change, shown: card }, L); return next; } catch (error) { assert.ok(error instanceof ChangedSinceCard, String(error)); assert.equal(JSON.stringify(next), before, "nothing is written"); return error.message; }
}
const of = (c: PrWorkflowConfig) => { const { id: _i, name: _n, answered: _a, ...w } = workflowFor(c, R, L).workflow, e = c.repos[R]; return { ...w, steps: undefined, ...Object.fromEntries(Object.entries(w.steps ?? {}).map(([k, v]) => [`steps.${k}`, v])), mergeQueue: e?.mergeQueue, deploy: e?.deploy } as Record<string, unknown>; };
const STEPS: PrStep[] = ["merge", "ready", "draft", "reviewers", "comment", "labels", "assignees", "retarget", "close", "reply"];
const may = (c: PrWorkflowConfig) => STEPS.filter(s => stepAllowed(workflowFor(c, R, L).workflow, s));
const differ = (a: PrWorkflowConfig, b: PrWorkflowConfig) => { const x = of(a), y = of(b); return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter(k => JSON.stringify(x[k]) !== JSON.stringify(y[k])).sort(); };
const saved = (r: PrWorkflowConfig | string) => { assert.notEqual(typeof r, "string", String(r)); return r as PrWorkflowConfig; };

test("another field of the same repository changed since: the press changes its own part, in both orders", () => {
  const review: Change = { repo: R, review: "none" }, comment: Change = { repo: R, steps: { comment: "agent" } }, base = make();
  const one = saved(press(comment, base, make(review))), two = saved(press(review, base, make(comment)));
  for (const c of [one, two]) assert.deepEqual([of(c).review, of(c)["steps.comment"]], ["none", "agent"]);
});

test("the same press twice, and a field that is so already, count as done", () => {
  const change: Change = { repo: R, review: "none", mergeMethod: "rebase" }, base = make(), once = saved(press(change, base, base));
  assert.deepEqual(saved(press(change, base, once)), once);
  assert.deepEqual(ownPart(change, workflowShown(change, { config: base, logins: L })!, { config: once, logins: L }), { done: true });
  const half = saved(press(change, base, make({ repo: R, review: "none" })));
  assert.deepEqual([of(half).review, of(half).mergeMethod], ["none", "rebase"], "one of two was so already");
});

test("a third value of any field it names holds all of it back, and the card says which", () => {
  const change: Change = { repo: R, review: "none", mergeMethod: "rebase" }, why = press(change, make({ repo: R, mergeMethod: "squash" }), make({ repo: R, mergeMethod: "merge" }));
  assert.equal(why, `Merge method for ${R} changed since this card: it is "merge" now, and the card was about "squash" becoming "rebase". Nothing was changed.`);
});

test("the same change means more by now: it asks again and says what", () => {
  const cases: [string, Change, PrWorkflowConfig, PrWorkflowConfig, RegExp][] = [
    ["No review brings a step that was set to ask first", { repo: R, review: "none" }, make({ repo: R, steps: { labels: "ask" } }), make({ repo: R, steps: { labels: "ask" } }, { repo: R, steps: { labels: null } }), /also let agents change labels by themselves/],
    ["replies were allowed, so \"reply\" sends them", { repo: R, reviewComments: "reply" }, make({ repo: R, reviewComments: "fix" }), make({ repo: R, reviewComments: "fix", steps: { reply: "agent" } }), /also let agents reply to and resolve review comments by themselves/],
    ["the other order: \"reply\" came, so allowing replies sends them", { repo: R, steps: { reply: "agent" } }, make({ repo: R, reviewComments: "fix" }), make({ repo: R, reviewComments: "reply" }), /also let agents reply to and resolve/],
    ["a rule that means another review", { repo: R, review: null }, make({ repo: R, review: "none" }, { rule: { other: "Agent merges" } }, { edit: { workflow: "Agent merges", review: "team" } }, { repo: R, review: "none" }), make({ repo: R, review: "none" }, { rule: { other: "Agent merges" } }, { edit: { workflow: "Agent merges", review: "team" } }, { repo: R, review: "none" }, { edit: { workflow: "Agent merges", mergeMethod: "rebase", review: "none" } }), /changed/],
    ["S1: a field the call names and the card left out", { repo: R, reviewFix: cmd("/fix-all"), mergeMethod: "squash" }, make({ repo: R, reviewFix: cmd("/fix-all") }), make({ repo: R, reviewFix: cmd("/fix-careful") }), /would now set Review fixes to "\/fix-all"/],
    ["S2: the queue's card after labels were allowed", { repo: R, mergeQueue: { kind: "none" } as never }, make({ repo: R, mergeQueue: queue("ship-it") }), make({ repo: R, mergeQueue: queue("ship-it") }, { repo: R, steps: { labels: "agent" } }), /which label merges/],
    ["S2: the labels' card after the queue changed", { repo: R, steps: { labels: "agent" } }, make({ repo: R, mergeQueue: queue("ship-it") }), make({ repo: R, mergeQueue: { kind: "none" } as never }), /which label merges/],
    ["S3: the rule's value of a field that is no step", { repo: R, reviewFix: null }, make({ repo: R, reviewFix: cmd("/own") }), make({ repo: R, reviewFix: cmd("/own") }, { reviewFix: cmd("/other") }), /would now set Review fixes to "\/other"/],
  ];
  for (const [name, change, then, now, says] of cases) { const r = press(change, then, now); assert.equal(typeof r, "string", name); assert.match(r as string, says, name); assert.match(r as string, /[Nn]othing was changed/, name); }
});

test("a card that lets agents merge doesn't ask again for a changed merge queue: a label that merges allows no more", () => {
  const next = saved(press({ repo: R, review: "none" }, make({ repo: R, mergeQueue: queue("ship-it") }), make({ repo: R, mergeQueue: queue("land-it") })));
  assert.deepEqual([of(next).review, of(next).mergeQueue], ["none", queue("land-it")]);
});

test("a repository that moved to another workflow: the same change goes through where it allows the same or less", () => {
  const change: Change = { repo: R, review: "none" }, moved = make({ define: { name: "Slow", mergeMethod: "merge", steps: { labels: "ask", ready: "ask" } } }, { repo: R, workflow: "Slow" });
  const next = saved(press(change, make(), moved));
  assert.deepEqual([of(next).review, of(next).mergeMethod, of(next)["steps.labels"]], ["none", "merge", "ask"], "less than the card said is fine");
  const wide = make({ repo: R, steps: { ready: "ask" } }), back = structuredClone(wide); applyChange(back, { define: { name: "Open" } }, L); applyChange(back, { repo: R, workflow: "Open" }, L);
  assert.match(press(change, wide, back) as string, /also let agents mark ready for review/);
});

test("a workflow by its name, the rule, define, edit, delete and a mix are held to all of it", () => {
  const base = make({ define: { name: "Fast", review: "none" } }), other: Change = { edit: { workflow: "Fast", mergeMethod: "rebase" } };
  for (const change of [{ repo: R, workflow: "Fast" }, { rule: { other: "Fast" } }, { edit: { workflow: "Fast", reviewComments: "off" } }, { repo: R, mergeMethod: "merge", rule: { own: "Fast" } }] as Change[]) {
    assert.equal(ownPart(change, workflowShown(change, { config: base, logins: L })!, { config: base, logins: L }), null, JSON.stringify(change));
    assert.notEqual(typeof press(change, base, base), "string");
    const now = structuredClone(base); applyChange(now, other, L);
    assert.match(press(change, base, now) as string, /^How pull requests ship changed since the card showed it/, JSON.stringify(change));
  }
  // An edit that reaches a repository the card didn't name.
  const wide = structuredClone(base); applyChange(wide, { repo: "example/web", workflow: "Fast" }, L);
  assert.equal(typeof press({ edit: { workflow: "Fast", reviewComments: "off" } }, base, wide), "string");
});

test("a card from beta 13 kept no steps: the same rules, never more than its settings gave; one that can't be read is held to all of it", () => {
  const old = (change: Change, then: PrWorkflowConfig) => { const { lets, ...rest } = JSON.parse(workflowShown(change, { config: then, logins: L })!); assert.ok(lets); return JSON.stringify(rest); };
  const change: Change = { repo: R, review: "none" }, base = make();
  assert.equal(of(saved(press(change, base, make({ repo: R, steps: { comment: "agent" } }), old(change, base)))).review, "none");
  const asked = make({ repo: R, steps: { labels: "ask" } });
  assert.match(press(change, asked, make({ repo: R, mergeMethod: "merge" }), old(change, asked)) as string, /also let agents change labels/);
  const use: Change = { rule: { other: "Agent merges" } }, ruled = make({ define: { name: "Agent merges", review: "none" } });
  assert.notEqual(typeof press(use, ruled, ruled, old(use, ruled)), "string", "a named workflow that is as it was");
  const strange = JSON.parse(old(change, base)); strange.places[0][1].fresh = "x";
  for (const card of ["", "{}", "null", "[]", JSON.stringify({ places: [] }), JSON.stringify(strange)]) assert.match(press(change, base, base, card || " ") as string, /changed since the card/, card);
});

test("every pair of changes: a card made, another pressed, then the first: exactly what it said, or nothing", () => {
  const changes: Change[] = [
    ...(["none", "team", null] as const).map(review => ({ repo: R, review })), ...(["reply", "fix", "off", null] as const).map(reviewComments => ({ repo: R, reviewComments })),
    ...(["squash", "rebase", null] as const).map(mergeMethod => ({ repo: R, mergeMethod })), { repo: R, setting: "github" }, { repo: R, setting: null }, { repo: R, reviewFix: cmd("/a") }, { repo: R, reviewFix: cmd("/b") }, { repo: R, reviewFix: null },
    ...(["ready", "reviewers", "comment", "labels", "retarget", "close"] as const).flatMap(s => (["agent", "ask", null] as const).map(v => ({ repo: R, steps: { [s]: v } }))), { repo: R, steps: { reply: "agent" } }, { repo: R, steps: { reply: "ask" } },
    { repo: R, mergeQueue: queue("ship-it") }, { repo: R, mergeQueue: { kind: "none" } as never }, { repo: R, mergeQueue: null }, { reviewFix: cmd("/rule") }, { reviewComments: "off" }, { rule: { other: "Agent merges" } }, { repo: R, workflow: "Agent merges" }, { repo: R, workflow: null }, { edit: { workflow: "Agent merges", mergeMethod: "merge", steps: { close: "agent" } } },
  ] as Change[];
  const solo = { define: { name: "Agent merges", review: "none" } } as Change, starts = [make(solo), make(solo, { repo: R, review: "none", steps: { labels: "ask" } }), make(solo, { repo: R, reviewComments: "fix", mergeQueue: queue("ship-it"), steps: { reply: "agent" } })];
  let went = 0, held = 0;
  for (const base of starts) for (const a of changes.filter(c => c.repo && c.workflow === undefined)) {
    if (!workflowShown(a, { config: base, logins: L })) continue;
    const asked = structuredClone(base); applyChange(asked, a, L);
    const rows = differ(base, asked), gave = may(asked).filter(s => !may(base).includes(s));
    for (const b of changes) {
      const now = structuredClone(base); applyChange(now, b, L);
      const what = `${JSON.stringify(a)} after ${JSON.stringify(b)}`, r = press(a, base, now);
      if (typeof r === "string") { held++; continue; }
      went++;
      for (const f of differ(now, r)) { assert.ok(rows.includes(f), `${what}: ${f} wasn't on the card`); assert.deepEqual(of(r)[f], of(asked)[f], `${what}: ${f}`); }
      for (const f of rows) assert.deepEqual(of(r)[f], of(asked)[f], `${what}: ${f} is as the card said`);
      assert.deepEqual(may(r).filter(s => !may(now).includes(s) && !gave.includes(s)), [], `${what}: more than the card said`);
      assert.deepEqual(gains(now, r, [], L).filter(g => g.place !== R), [], `${what}: another place`);
    }
  }
  assert.ok(went > 2_900 && held > 80, `${went} went, ${held} held`);
});

/** Two workspaces, each with its own cards, over the real tool, its contract and the store it saves to. */
async function shop(t: TestContext) {
  const dir = await tempDir(t, "setting-press-"), store = testStore(Store, dir), ships = testStore(PrWorkflowStore, dir, { gtInstalled: async () => false, signedIn: async () => false, initialised: async () => false });
  await store.mutate(s => { s.workspaces = [workspace({ id: "one", mainAgentId: "agent-1" }), workspace({ id: "two", mainAgentId: "agent-2" })]; });
  const between: (() => Promise<unknown>)[] = [], sent: string[] = [];
  const bridge = rpcBridge(new Map([[setPrWorkflowRpc.name, { input: setPrWorkflowRpc.input, run: async (input: unknown) => { await between.shift()?.(); await ships.mutate(c => saveWorkflow(c, input as Change, L)); return {}; } }], ["follow.pr-workflow", { input: { parseAsync: async (x: unknown) => x }, run: async () => ({}) }]] as never), () => ({}));
  const world = async (): Promise<CardWorld> => ({ state: await store.snapshot(), rows: [], now: clock, timeZone: null, workflows: { config: await ships.read(), logins: L } });
  const actions = new AgentActions({ store, rpc: bridge, now: () => clock, inbox: { noteAction: async () => undefined }, engine: {}, prActions: {} } as unknown as AgentActionDeps);
  const cards = (at: string) => new CardActs({ at, store, world, log: line => { throw new Error(line); }, reachable: async () => true, asked: () => undefined, send: async id => { sent.push(`${at} ${id}`); }, retryMs: 5,
    dry: (_tool, args, held) => stepPlan(args as StepArgs, { always: async () => { throw new Error("unused"); }, dry: (by, tool, given) => actions.dry(by, tool, given, held), context: {} as StepContext, heads: async () => new Map(),
      setting: async (_tool, given, reply) => {
        const w = await world(), said = ON_A_CARD.set_pr_workflow!.say(reply, given, w), { shown: _s, ...to } = reply.change; if (typeof said === "string") return said;
        const words = workflowWords(to, w.workflows!), next = structuredClone(w.workflows!.config); applyChange(next, to, L);
        const all = gains(w.workflows!.config, next, [], L);
        return !words || typeof words === "string" || !all.length ? said : gainsSaid(said, all, words);
      } }) });
  const runners = new Map([["one", cards("one")], ["two", cards("two")]]);
  const gate = (at: string) => new StepGate({ assistant: async () => false, holder: async () => (await store.snapshot()).workspaces.find(w => w.id === at)!, store, mode: async () => "work-around", asked: () => undefined, now: () => clock, mine: async () => true, workflow: async () => null, word: async () => undefined, answers: {} as never, freeze: (_w: string, args: StepArgs) => runners.get(at)!.freeze(crypto.randomUUID(), "pr_step", args as never) } as never);
  const ask = async (at: string, change: Change) => (await gate(at).loosen(`agent-${at === "one" ? 1 : 2}`, { tool: "set_pr_workflow", args: change as never }, async () => ["more"], async () => { throw new Error("it lets agents do more"); }) as { card: string }).card;
  const questions = async (at: string) => (await store.snapshot()).workspaces.find(w => w.id === at)!.questions as Question[];
  const pressed = async (at: string, id: string) => { await store.mutateWorkspace(at, w => { developerAnswer(w, id, "A", undefined, "send", clock, DEVELOPER, {}); }); await runners.get(at)!.run(id); await runners.get(at)!.settle(); };
  const declined = (at: string, id: string) => store.mutateWorkspace(at, w => { developerAnswer(w, id, "B", undefined, "send", clock, DEVELOPER, {}); });
  const outcome = async (at: string, id: string) => actsOf((await questions(at)).find(q => q.id === id)!)[0]!;
  return { ships, ask, pressed, declined, questions, outcome, between, sent, open: async (at: string) => (await questions(at)).filter(isOpen), save: (c: Change) => ships.mutate(x => applyChange(x, c, L)), now: async () => of(await ships.read()) };
}
const REVIEW: Change = { repo: R, review: "none" }, COMMENT: Change = { repo: R, steps: { comment: "agent" } };

test("two open cards for one repository, both pressed: both hold, in both orders and in the same moment", async t => {
  for (const how of ["one first", "two first", "together"]) {
    const f = await shop(t), a = await f.ask("one", REVIEW), b = await f.ask("two", COMMENT);
    const press = [() => f.pressed("one", a), () => f.pressed("two", b)];
    if (how === "together") await Promise.all(press.map(p => p())); else for (const p of how === "one first" ? press : press.reverse()) await p();
    const now = await f.now();
    assert.deepEqual([now.review, now["steps.comment"]], ["none", "agent"], `${how}: ${(await f.outcome("one", a)).outcome} / ${(await f.outcome("two", b)).outcome}`);
    assert.deepEqual([(await f.open("one")).length, (await f.open("two")).length], [0, 0], `${how}: no third card`);
    assert.ok((await f.outcome("one", a)).went && (await f.outcome("two", b)).went, how);
  }
});

test("two cards of one agent about two settings are two, and pressing one leaves the other", async t => {
  const f = await shop(t), a = await f.ask("one", REVIEW), b = await f.ask("one", COMMENT);
  assert.notEqual(a, b, "the second ask isn't the first card");
  assert.equal(await f.ask("one", { ...REVIEW, repo: "Example/App" }), a, "the same ask is");
  await f.pressed("one", a);
  assert.deepEqual((await f.open("one")).map(q => q.id), [b]);
  await f.pressed("one", b);
  const now = await f.now();
  assert.deepEqual([now.review, now["steps.comment"], (await f.open("one")).length], ["none", "agent", 0]);
});

test("another change comes in between the look and the save: the write itself holds the press to its card", async t => {
  const f = await shop(t), a = await f.ask("one", { repo: R, review: "none", mergeMethod: "rebase" });
  f.between.push(() => f.save({ repo: R, mergeMethod: "merge" }));
  await f.pressed("one", a);
  assert.deepEqual([(await f.now()).review, (await f.now()).mergeMethod], ["team", "merge"]);
  const out = await f.outcome("one", a), [next, ...more] = await f.open("one");
  assert.match(out.outcome!, /Merge method for example\/app changed since this card/); assert.doesNotMatch(out.outcome!, /pull request changed|Nobody knows/);
  assert.equal(more.length, 0, "one new card");
  assert.match(next!.background!, /it is "merge" now, and the card was about .* becoming "rebase"/); assert.match(next!.options[0]!.consequence!, /^Stays until you change it in Settings\./);
  // Unrelated: it goes through.
  f.between.push(() => f.save({ repo: R, steps: { close: "agent" } }));
  await f.pressed("one", next!.id);
  const now = await f.now();
  assert.deepEqual([now.review, now.mergeMethod, now["steps.close"], (await f.open("one")).length], ["none", "rebase", "agent", 0]);
});

test("the same press fails twice for the same reason: the card says so and points to Settings, and none follows", async t => {
  const f = await shop(t), a = await f.ask("one", { repo: R, review: "none", mergeMethod: "rebase" });
  await f.save({ repo: R, mergeMethod: "merge" });
  await f.pressed("one", a);
  const [again, ...more] = await f.open("one");
  assert.deepEqual([more.length, again!.options.map(o => o.letter)], [0, ["A", "B"]]);
  await f.save({ repo: R, mergeMethod: "squash" });
  await f.pressed("one", again!.id);
  const [last, ...rest] = await f.open("one");
  assert.deepEqual([rest.length, last!.options.map(o => o.label), last!.acts ?? []], [0, ["OK"], []], "nothing on it runs anything");
  assert.match(last!.background!, /^Merge method for example\/app changed since this card: it is "squash" now.*change it in Settings, under Pull requests, How they ship\./s);
  assert.equal((await f.now()).review, "team", "never written");
});

test("a second click of the same press answers nothing else: the new card has its own id and stays open", async t => {
  const f = await shop(t), a = await f.ask("one", { repo: R, review: "none", mergeMethod: "rebase" });
  await f.save({ repo: R, mergeMethod: "merge" });
  await f.pressed("one", a);
  await assert.rejects(f.pressed("one", a));
  const [again] = await f.open("one");
  assert.notEqual(again!.id, a); assert.deepEqual([again!.answer, again!.recommend], [null, "A"]); assert.equal((await f.now()).review, "team");
});

test("the same change in other words is the same step: one card while it is open, and a no holds after another setting moved", async t => {
  const f = await shop(t), a = await f.ask("one", REVIEW);
  assert.equal(await f.ask("one", { ...REVIEW, mergeMethod: null }), a, "a word that changes nothing makes no second card");
  await f.declined("one", a);
  assert.equal(await f.ask("one", { ...REVIEW, mergeMethod: null }), a, "the no holds");
  await f.save({ repo: R, mergeMethod: "merge" });
  assert.equal(await f.ask("one", { ...REVIEW, mergeMethod: "merge" }), a, "also when something else changed since");
  assert.equal(await f.ask("one", REVIEW), a);
  assert.equal((await f.open("one")).length, 0);
  const more = await f.ask("one", { ...REVIEW, mergeMethod: "rebase" });
  assert.notEqual(more, a, "a change of more is another question");
  // The very same call stays the same step, also when part of it is so already by now.
  await f.declined("one", more); await f.save({ repo: R, mergeMethod: "rebase" });
  assert.equal(await f.ask("one", { ...REVIEW, mergeMethod: "rebase" }), more);
});
