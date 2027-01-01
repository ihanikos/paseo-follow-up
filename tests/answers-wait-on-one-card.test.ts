import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fsp, { readFile, stat, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { z } from "zod";
import { AgentActions, type AgentActionDeps, type AgentTool } from "../server/agent-actions";
import { actsOf, isStepCard, sendsOf } from "../server/card-acts";
import { CardActs } from "../server/card-runner";
import { recordSnapshot } from "../server/deployment-anchor";
import { startsOf } from "../server/held-plans";
import { ANSWERS_FILE, ANSWERS_WAIT_MS, cardOf, PrAnswers, superseded, UNDO_MS, type Tails } from "../server/pr-answers";
import { startAllows, StepGate, type StepContext } from "../server/pr-steps-gate";
import { developerAnswer, dismissQuestion, undoDismiss } from "../server/questions";
import { rpcBridge } from "../server/rpc-bridge";
import { Store } from "../server/store";
import { tasksFor } from "../server/tasks";
import { TheirWord, WORDS_FILE } from "../server/their-word-gate";
import { ASSISTANT_KEY, holderOf } from "../shared/model";
import { DEVELOPER } from "../shared/actor";
import { prWait } from "../shared/overview-waits";
import { stepAllowed } from "../shared/pr-steps";
import { reviewAsks, threadsToCount, threadsToFix, waitsOnReviewer } from "../shared/pr-ownership";
import { prTone } from "../shared/pr-tone";
import { isOpen, type Question } from "../shared/questions";
import { emptyPrWorkflowConfig, prWorkflowConfigSchema, workflowFor } from "../shared/workflows";
import { clock, pr, snapshot, workspace } from "./fixtures";
import { tempDir, testStore } from "./support/store-temp-dir";
import { until } from "./support/until";

// answers-wait-on-one-card: what an agent answers on review comments goes out by the setting, on the developer's word or on their press. Invented data only.

const KEY = "example/app#1", ME = "main-agent";
type Comment = { id: string; author: string; body: string; at: number; edited?: number };
type Thread = { resolved: boolean; comments: Comment[]; gone?: boolean; long?: boolean };

async function world(t: TestContext, o: { threads?: number; config?: ReturnType<typeof emptyPrWorkflowConfig>; mine?: boolean; assistant?: boolean } = {}) {
  const dir = await tempDir(t, "pr-answers-"), store = testStore(Store, dir);
  const w = {
    now: clock, open: true, down: false, /** Runs inside the next write, before it lands. */ during: null as null | (() => Promise<unknown>), lose: null as null | "posted" | "not", /** What the lost answer said, and which of the two it was. */ error: "socket hang up", on: null as null | "reply" | "resolve", refuse: null as string | null, mine: o.mine ?? true, chat: [] as { user: string; id: string; at: number; to?: string }[], above: [] as string[], sent: [] as string[], /** The next read of the threads ends with this. */ wait: null as Promise<void> | null, waits: 0, heard: [] as string[], asked: [] as string[], reads: 0, /** Reads of the threads that still work. */ downAfter: null as number | null,
    threads: new Map<string, Thread>(Array.from({ length: o.threads ?? 4 }, (_, i) => [`T${i + 1}`, { resolved: false, comments: [{ id: `c${i + 1}`, author: "dana", body: `Please rename value ${i + 1}`, at: clock - 60_000 }] }])),
    config: o.config ?? emptyPrWorkflowConfig(), allows: null as null | { id: string; threads: { id: string; last: string }[] },
  };
  const threadsNow = () => [...w.threads].filter(([, x]) => !x.resolved && !x.gone).map(([id, x]) => ({ id, updatedAt: new Date(x.comments.at(-1)!.edited ?? x.comments.at(-1)!.at).toISOString(), by: x.comments[0]!.author }));
  await store.mutate(s => { s.workspaces = [workspace({ prs: [pr({ snapshot: snapshot({ mine: true, threads: threadsNow() }) })] })]; if (o.assistant) s.assistant = workspace({ id: ASSISTANT_KEY, prs: [] }); });
  const observe = () => store.mutateWorkspace("workspace", x => { recordSnapshot(x.prs[0]!, snapshot({ mine: true, observedAt: new Date(w.now).toISOString(), state: w.open ? "OPEN" : "CLOSED", threads: threadsNow() }), w.now); });
  let ids = 0;
  const act = async (thread: string, what: "reply" | "resolve", body?: string) => {
    const during = w.during; if (during) { w.during = null; await during(); }
    if (w.refuse && w.lose !== "posted") throw Object.assign(new Error(w.refuse), { posted: false });
    const x = w.threads.get(thread)!, lose = w.on === null || w.on === what ? w.lose : null, gone = () => w.refuse ? Object.assign(new Error(w.refuse), { posted: false }) : new Error(w.error);
    if (lose === "not") throw gone();
    if (what === "resolve") x.resolved = true; else { x.comments.push({ id: `sent${++ids}`, author: "sam", body: body!, at: w.now }); if (!lose) seen.set(thread, `sent${ids}`); }
    w.sent.push(what === "reply" ? `${thread}: ${body}` : `${thread} resolved`);
    if (lose) throw gone();
    return { thread: { id: thread, comments: x.comments } };
  };
  const tails = async (_key: string, want: readonly string[]): Promise<Tails> => {
    const wait = w.wait; if (wait) { w.wait = null; w.waits++; await wait; }
    w.reads++; if (w.downAfter !== null && w.downAfter-- <= 0) { w.down = true; w.downAfter = null; } if (w.down) throw new Error("GitHub is down");
    return { open: w.open, threads: new Map(want.flatMap(id => { const x = w.threads.get(id); return x && !x.gone ? [[id, { resolved: x.resolved, canReply: true, canResolve: true, comments: x.comments.map(c => ({ ...c, own: c.author === "sam" })) }] as const] : []; })) };
  };
  const seen = new Map<string, string>([...w.threads].map(([id, x]) => [id, x.comments.at(-1)!.id]));
  const make = () => new PrAnswers({ directory: dir, store, now: () => w.now, mode: async () => "work-around", asked: (_c, _w, q) => { w.asked.push(q.id); }, log: l => { throw new Error(l); },
    read: async (_k, id) => { if (!w.threads.has(id)) throw new Error("That thread isn't on #1 any more."); return { where: `src/part${id.slice(1)}.ts:${id.slice(1)}`, last: w.threads.get(id)!.long ? null : seen.get(id)! }; }, tails,
    allowed: async () => stepAllowed(workflowFor(w.config, "example/app", ["sam"]).workflow, "reply"),
    reply: async (_k, id, body) => (await act(id, "reply", body)).thread, resolve: (_k, id) => act(id, "resolve") });
  let answers = make();
  const at = o.assistant ? ASSISTANT_KEY : "workspace";
  const runners = () => new CardActs({ at: o.assistant ? ASSISTANT_KEY : "workspace", store, reachable: async () => true, asked: () => undefined, send: async id => { w.heard.push(id); }, retryMs: 5, over: () => answers.answered(at), dry: (_tool, args) => answers.plan(args as never), world: async () => ({ state: await store.snapshot(), rows: [], now: w.now, timeZone: null, workflows: null }) });
  let runner = runners();
  const words = () => new TheirWord({ directory: dir, applies: async () => !!o.assistant, turn: () => ({ id: "t1", at: null }), sources: { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false }, known: async () => ({ workspaces: [], prs: [KEY] }), holder: async () => { if (!o.assistant) throw new Error("unused"); return (await store.snapshot()).assistant!; }, store, mode: async () => "work-around", over: async () => new Map(), now: () => w.now,
    read: async (agent: string) => ({ entries: w.chat.filter(l => (l.to ?? ME) === agent).map((l, i) => ({ seqStart: i, timestamp: new Date(l.at).toISOString(), turnId: "t1", item: { type: "user_message", text: l.user, messageId: l.id } })), start: true }) as never });
  let word = words();
  const any = z.any(), bridge = rpcBridge(new Map<string, any>([["follow.pr-thread-plan", { input: any, run: (i: any) => ({ where: `on ${i.thread}`, action: i.action, newest: w.threads.get(i.thread)?.long ? w.threads.get(i.thread)!.comments.at(-1)!.id : seen.get(i.thread), resolved: !!w.threads.get(i.thread)?.resolved }) }], ["follow.pr-thread", { input: any, run: (i: any) => act(i.thread, i.action, i.body) }]]), () => ({}));
  const gate = new StepGate({ assistant: async () => !!o.assistant, holder: async () => o.assistant ? (await store.snapshot()).assistant! : (await store.snapshot()).workspaces.find(x => x.enable_tracking) ?? null, workflow: async repo => workflowFor(w.config, repo, ["sam"]).workflow, mine: async () => w.mine, answers: { prepare: (...a) => answers.prepare(...a), use: (...a) => answers.use(...a), unused: (...a) => answers.unused(...a), direct: (...a) => answers.direct(...a), done: (...a) => answers.done(...a), newest: (...a) => answers.newest(...a) }, allows: async () => w.allows,
    family: async () => { const holder = (await store.snapshot()).workspaces[0]!; return w.above.map(agent => ({ agent, holder })); },
    saidNo: (...a) => word.saidNo(...a), word: (c, a, work, as) => word.run(c, a, work, as), freeze: async () => { throw new Error("unused"); }, store, mode: async () => "work-around", asked: () => undefined, now: () => w.now });
  const context: Pick<StepContext, "saved" | "into"> = { saved: () => [], into: async () => null };
  const agent = new AgentActions({ store, rpc: bridge, now: () => w.now, prActions: {} as never, engine: {} as never, inbox: { list: async () => ({ enabled: true, rows: [] }), act: async () => ({ results: [] }), noteAction: async () => undefined },
    ...(o.assistant ? { theirWord: { applies: async () => true, run: (...a: Parameters<TheirWord["run"]>) => word.run(...a), workspace: async (id: string) => ({ title: id, url: null }), mergeLabels: async () => null } } : {}),
    prSteps: { run: gate.run.bind(gate), loosen: gate.loosen.bind(gate), held: gate.held.bind(gate), ...context, more: async () => [] } } as unknown as AgentActionDeps);
  const tool = async (name: AgentTool, args: Record<string, unknown>, by = ME) => { const dry = await agent.run(by, name, args) as { planId: string }; assert.ok(dry.planId, JSON.stringify(dry)); return await agent.run(by, name, { ...args, confirm: true, planId: dry.planId }) as { ran?: boolean; prepared?: boolean; already?: boolean; why?: string; next?: string; newest?: string }; };
  /** The dry run alone, and its confirm for later. */
  const plans = async (name: AgentTool, args: Record<string, unknown>) => { const dry = await agent.run(ME, name, args) as { planId: string }; return () => agent.run(ME, name, { ...args, confirm: true, planId: dry.planId }) as Promise<{ ran?: boolean; already?: boolean; prepared?: boolean; why?: string; next?: string }>; };
  const reply = (id: string, body = `Renamed ${id}.`) => tool("pr_reply", { key: KEY, thread: id, body }), resolve = (id: string, resolved = true) => tool("pr_resolve", { key: KEY, thread: id, resolved });
  const questions = async () => holderOf(await store.snapshot(), at)!.questions as Question[], open = async () => (await questions()).filter(isOpen);
  const card = async () => { const all = await open(); assert.equal(all.length, 1, `one card, not ${all.map(q => q.title).join(" / ")}`); return all[0]!; };
  const press = async (id: string, choice = "A", more?: string, images = 0) => {
    const due = await store.mutateWorkspace(at, x => { developerAnswer(x, id, choice, more, "send", w.now, DEVELOPER, { ...(images ? { images } : {}), shown: { starts: startsOf(x.questions.find(q => q.id === id)!, choice), whole: true } }); if (images) x.questions.find(q => q.id === id)!.answer!.images = [{ id: "picture-1", mimeType: "image/png", bytes: 1, name: "a.png" }]; return actsOf(x.questions.find(q => q.id === id)!).some(a => a.state === "due"); });
    if (due) { await runner.run(id); await runner.settle(); }
    await answers.answered(at);
  };
  t.after(() => answers.stop());
  return { w, dir, store, plans, reply, resolve, questions, open, card, press, observe, seen, end: () => answers.turnEnded(ME), answers: () => answers, runner: () => runner,
    /** A worker that has read nothing yet. */ fresh: () => { answers.stop(); return answers = make(); },
    restart: async () => { answers.stop(); answers = make(); runner = runners(); word = words(); await runner.open(); await runner.settle(); await answers.open(); },
    /** `pressed`: when they pressed Send by their device's clock, for one that arrived later. `to`: another agent. */
    says: (user: string, o: { pressed?: number; to?: string } = {}) => { w.chat.push({ user, id: `msg_${o.pressed ?? w.now}_l${w.chat.length}`, at: w.now, ...(o.to ? { to: o.to } : {}) }); }, writes: (id: string, author = "dana") => { w.threads.get(id)!.comments.push({ id: `new-${id}-${w.threads.get(id)!.comments.length}`, author, body: "One more thing.", at: ++w.now }); },
    pull: async () => (await store.snapshot()).workspaces[0]!.prs[0]!, file: () => readFile(join(dir, ANSWERS_FILE), "utf8") };
}
const text = (q: Question) => sendsOf(q, "A")?.text ?? "";
const picked = (reply: "agent" | "ask") => { const c = emptyPrWorkflowConfig(); for (const x of c.workflows) (x as { steps?: object }).steps = { reply }; return c; };

test("four answers are one card with every one whole, and a press sends exactly those", async t => {
  const f = await world(t);
  const first = await f.reply("T1", "Renamed it to total.\n\nThe old name stays as an alias.");
  assert.deepEqual([first.ran, first.prepared], [false, true]);
  assert.match(first.next!, /^Prepared, and nothing was sent: when your turn ends the developer gets one card with all your answers on example\/app#1\. That card is the ask: don't ask for the press again, in needs_you or in the chat\./);
  await f.reply("T2"); await f.resolve("T2"); await f.reply("T3"); await f.resolve("T4");
  assert.deepEqual([(await f.open()).length, f.w.sent], [0, []], "nothing while the turn goes on");
  await f.end();
  const q = await f.card();
  assert.equal(q.title, "4 answers are ready on example/app#1");
  assert.deepEqual(q.options.map(o => o.label), ["Send them", "Not now"]);
  assert.equal(text(q).split("\n\n---\n\n").length, 4);
  for (const part of ["Renamed it to total.\n\nThe old name stays as an alias.", "src/part2.ts:2, on \"Please rename value 2\" (dana)\nRenamed T2.\n(Then the thread is resolved.)", "Resolve this thread, without an answer."]) assert.ok(text(q).includes(part), part);
  assert.ok(isStepCard(q), "no agent answers or closes it");
  assert.deepEqual(f.w.asked, [q.id]);
  await f.end(); assert.equal((await f.card()).id, q.id, "the next turn makes no second one");
  await f.press(q.id);
  assert.deepEqual(f.w.sent, ["T1: Renamed it to total.\n\nThe old name stays as an alias.", "T2: Renamed T2.", "T2 resolved", "T3: Renamed T3.", "T4 resolved"]);
  assert.deepEqual([await f.open(), f.w.heard], [[], [q.id]]);
  assert.match(actsOf((await f.questions())[0]!)[0]!.outcome!, /^done: the answer on src\/part1\.ts:1, /);
});

test("the texts are in a file only its owner reads, and gone from it and from the card once sent or turned down", async t => {
  const f = await world(t);
  await f.reply("T1", "A sentence nobody else has."); await f.end();
  assert.equal((await stat(join(f.dir, ANSWERS_FILE))).mode & 0o777, 0o600);
  assert.match(await f.file(), /A sentence nobody else has/);
  await f.press((await f.card()).id);
  await f.reply("T2", "Another such sentence."); await f.end(); await f.press((await f.card()).id, "B");
  for (const all of [await f.file(), JSON.stringify(await f.store.snapshot())]) assert.doesNotMatch(all, /sentence/);
});

test("one that no longer fits isn't sent: the others go, and the next card says which and why", async t => {
  const f = await world(t);
  for (const id of ["T1", "T2", "T3", "T4"]) await f.reply(id);
  await f.end();
  f.w.threads.get("T1")!.resolved = true; f.writes("T2"); f.writes("T3", "sam");
  const q = await f.card();
  await f.press(q.id);
  assert.deepEqual(f.w.sent, ["T4: Renamed T4."], "also not when the developer wrote there themselves");
  const next = await f.card();
  assert.equal(next.title, "3 answers didn't go through on example/app#1");
  assert.equal(next.background, "src/part1.ts:1: Not sent. The thread is resolved already.\nsrc/part2.ts:2: Not sent. Somebody wrote in the thread after it was prepared.\nsrc/part3.ts:3: Not sent. Somebody wrote in the thread after it was prepared.");
  assert.match(actsOf((await f.questions())[0]!)[0]!.outcome!, /done: the answer on src\/part4\.ts:4\. Don't do it again\. Not done: the answer on src\/part1\.ts:1\./);
});

test("a closed pull request: nothing is sent, and the card closes by itself", async t => {
  const f = await world(t);
  await f.reply("T1"); await f.end();
  f.w.open = false; await f.press((await f.card()).id);
  assert.deepEqual(f.w.sent, []);
  assert.match((await f.card()).background!, /The pull request isn't open any more\./);
  const g = await world(t);
  await g.reply("T1"); await g.end();
  g.w.open = false; await g.observe(); await g.answers().pass();
  assert.deepEqual(await g.open(), []);
  assert.equal((await g.questions())[0]!.closed?.reason, "The pull request isn't open any more.");
  assert.doesNotMatch(await g.file(), /Renamed/);
});

test("GitHub can't be read: nothing at all is sent, and the same answers are asked about again", async t => {
  const f = await world(t);
  await f.reply("T1"); await f.reply("T2"); await f.end();
  f.w.down = true; const q = await f.card(), reads = f.w.reads;
  await f.press(q.id);
  assert.equal(f.w.reads, reads + 1, "one read for the whole press");
  assert.deepEqual(f.w.sent, []);
  const next = await f.card();
  assert.match(next.background!, /^From the last card:\nThe threads couldn't be read, so nothing was sent: GitHub is down/);
  f.w.down = false; await f.press(next.id);
  assert.equal(f.w.sent.length, 2);
});

test("a lost answer is looked for in the thread, and never sent twice", async t => {
  const f = await world(t);
  await f.reply("T1"); await f.end();
  f.w.lose = "posted"; await f.press((await f.card()).id);
  assert.deepEqual([f.w.sent, await f.open()], [["T1: Renamed T1."], []], "it stands there, so it went");
  const g = await world(t);
  await g.reply("T1"); await g.end();
  g.w.lose = "not"; await g.press((await g.card()).id); g.w.lose = null;
  const news = await g.card();
  assert.match(news.background!, /Nobody knows whether it was sent: GitHub gave no clear answer\. Look there first\./);
  await g.press(news.id); await g.end(); await g.restart(); await g.end();
  assert.deepEqual([g.w.sent, await g.open()], [[], []]);
  assert.match((await g.reply("T1")).why!, /Nobody knows yet whether the last answer/, "GitHub may only be slow");
  const h = await world(t);
  await h.reply("T1"); await h.end(); h.w.refuse = "You are blocked."; await h.press((await h.card()).id);
  assert.match((await h.card()).background!, /src\/part1\.ts:1: Not sent\. You are blocked\./, "GitHub's own refusal is certain");
});

/** An answer on T1 that was pressed and whose fate nobody knows; two minutes later. */
async function lost(t: TestContext) {
  const f = await world(t, { threads: 1 });
  await f.reply("T1"); await f.end(); f.w.lose = "not"; await f.press((await f.card()).id); f.w.lose = null;
  await f.press((await f.card()).id); f.w.now += 2 * 60_000;
  return f;
}
test("an answer nobody knows the fate of never blocks its thread: two minutes later the thread itself says", async t => {
  const f = await lost(t);
  f.w.now -= 1000; assert.equal((await f.reply("T1", "Renamed it.")).prepared, undefined, "not before that"); f.w.now += 1000;
  assert.equal((await f.reply("T1", "Renamed it.")).prepared, true, "it isn't there, so the new one takes its place");
  await f.end(); await f.press((await f.card()).id);
  assert.deepEqual([f.w.sent, await f.open()], [["T1: Renamed it."], []]);
  // It went after all: said, and not answered twice.
  const g = await lost(t), there = () => { g.w.threads.get("T1")!.comments.push({ id: "late", author: "sam", body: "Renamed T1.", at: g.w.now }); g.seen.set("T1", "late"); };
  there();
  const again = await g.reply("T1", "Renamed it.");
  assert.deepEqual([again.prepared, again.why], [undefined, "The last answer on this thread went out after all, and nobody wrote there since."]);
  assert.equal((await g.resolve("T1")).prepared, true, "resolving it is still open");
  assert.doesNotMatch(await g.file(), /"body":"Renamed T1/, "it isn't kept as an answer any more");
  // Somebody wrote after it: the agent can answer that.
  const h = await lost(t); h.w.threads.get("T1")!.comments.push({ id: "late", author: "sam", body: "Renamed T1.", at: h.w.now }); h.writes("T1");
  assert.equal((await h.reply("T1", "That too.")).why, "The last answer on this thread went out after all. Somebody wrote in this thread since you read it.");
  h.seen.set("T1", h.w.threads.get("T1")!.comments.at(-1)!.id);
  assert.equal((await h.reply("T1", "That too.")).prepared, true);
  const o = await lost(t); o.w.threads.get("T1")!.comments.push({ id: "late", author: "sam", body: "Renamed T1.", at: o.w.now }); o.writes("T1"); o.seen.set("T1", o.w.threads.get("T1")!.comments.at(-1)!.id);
  const next = await o.reply("T1", "That too.");
  assert.equal(next.prepared, true); assert.match(next.next!, /^The last answer on this thread went out after all\. Prepared/);
  // Not there, and somebody wrote: the usual rule about the newest comment.
  const k = await lost(t); k.writes("T1");
  assert.match((await k.reply("T1", "That too.")).why!, /Somebody wrote in this thread since you read it/);
  k.seen.set("T1", k.w.threads.get("T1")!.comments.at(-1)!.id); assert.equal((await k.reply("T1", "That too.")).prepared, true);
  // Answered another way: that one goes too.
  const m = await lost(t); await m.answers().done(KEY, "T1", "reply"); assert.doesNotMatch(await m.file(), /Renamed T1/);
});

test("\"Not sent\" only when GitHub refused it and it isn't there: a timeout, or something that went wrong, isn't known", async t => {
  const WRONG = "Something went wrong while executing your query. This may be the result of a timeout, or it could be a GitHub bug.";
  const after = async (set: (w: Awaited<ReturnType<typeof world>>["w"]) => void, resolves = false) => {
    const f = await world(t, { threads: 1 }); await f.reply("T1"); if (resolves) await f.resolve("T1"); await f.end(); set(f.w); await f.press((await f.card()).id);
    return (await f.open())[0]?.background ?? null;
  };
  assert.match((await after(w => { w.lose = "not"; w.error = WRONG; }))!, /^src\/part1\.ts:1: Nobody knows whether it was sent: GitHub gave no clear answer\. Look there first\.$/);
  assert.equal(await after(w => { w.lose = "posted"; w.error = WRONG; }), null, "it is there");
  assert.equal(await after(w => { w.lose = "posted"; w.refuse = "You are blocked."; }), null, "it is there, whatever GitHub said");
  assert.match((await after(w => { w.refuse = "You are blocked."; }))!, /1: Not sent\. You are blocked\.$/);
  // The thread can't be read either: not even a refusal is taken for an answer.
  const down = await world(t, { threads: 1 }); await down.reply("T1"); await down.end(); down.w.refuse = "You are blocked."; down.w.downAfter = 1; const q = await down.card(); await down.press(q.id); down.w.down = false;
  assert.match((await down.card()).background!, /Nobody knows whether it was sent/);
  // The reply went, and the resolve after it is what nobody knows.
  assert.equal(await after(w => { w.on = "resolve"; w.lose = "posted"; }, true), null, "it is resolved");
  assert.match((await after(w => { w.on = "resolve"; w.lose = "not"; w.error = WRONG; }, true))!, /1: Sent, but nobody knows whether the thread was resolved: GitHub gave no clear answer\.$/);
});

test("pressed twice sends once, and a restart before, in the middle of and after a press loses and repeats nothing", async t => {
  const f = await world(t);
  await f.reply("T1"); await f.reply("T2");
  await f.restart(); assert.deepEqual(await f.open(), [], "still kept, for the turn's end");
  await f.end(); const q = await f.card();
  await f.restart(); assert.equal((await f.card()).id, q.id);
  await f.press(q.id);
  await f.runner().run(q.id); await assert.rejects(f.press(q.id)); await f.restart();
  assert.deepEqual([f.w.sent.length, await f.open()], [2, []]);
  // Cut off: the first one is in the thread already, the second one never began.
  const g = await world(t);
  await g.reply("T1"); await g.reply("T2"); await g.end();
  const cut = await g.card();
  await g.store.mutateWorkspace("workspace", x => { developerAnswer(x, cut.id, "A", undefined, "send", g.w.now, DEVELOPER, { shown: { starts: startsOf(cut, "A"), whole: true } }); const c = x.questions[0]!; c.acts = actsOf(c).map(a => ({ ...a, state: "begun" as const })); });
  const file = JSON.parse(await g.file()); file.groups[0].answers[0].state = "sending"; await writeFile(join(g.dir, ANSWERS_FILE), JSON.stringify(file));
  g.w.threads.get("T1")!.comments.push({ id: "sent0", author: "sam", body: "Renamed T1.", at: g.w.now });
  await g.restart(); await g.answers().answered("workspace");
  assert.deepEqual(g.w.sent, []);
  const rest = await g.card();
  assert.equal(rest.title, "1 answer is ready on example/app#1"); assert.match(text(rest), /Renamed T2/);
  // Cut off while a thread was only resolved: the thread says so itself.
  const h = await world(t);
  await h.resolve("T1"); await h.end(); h.w.lose = "posted"; await h.press((await h.card()).id);
  assert.deepEqual([h.w.sent, await h.open()], [["T1 resolved"], []]);
});

test("not now: nothing is sent, asked again or repaired until somebody writes in the thread, and it never looks finished", async t => {
  const f = await world(t, { threads: 1 });
  assert.equal(reviewAsks((await f.pull()).snapshot!), true);
  await f.reply("T1");
  const waits = async (when: string) => {
    const p = await f.pull(), s = p.snapshot!, x = (await f.store.snapshot()).workspaces[0]!;
    assert.deepEqual([reviewAsks(s), threadsToFix(s).length], [false, 0], `${when}: no repair`);
    assert.deepEqual([threadsToCount(s).length, prTone(p), waitsOnReviewer(s), prWait(p, x, f.w.now).why.words], [1, "warning", null, "its answers wait for you"], `${when}: not finished either`);
  };
  await waits("prepared"); f.w.now += 1000; await f.observe(); await waits("read again");
  await f.end(); await f.press((await f.card()).id, "B");
  await f.observe(); await waits("not now");
  await f.end(); await f.restart(); f.w.now += 20 * 86_400_000; await f.answers().pass(); await f.end(); await f.observe(); await waits("weeks later");
  assert.deepEqual([await f.open(), f.w.sent], [[], []]);
  assert.match((await f.reply("T1", "Another try.")).why!, /already said not now/);
  f.writes("T1"); await f.observe();
  assert.equal(reviewAsks((await f.pull()).snapshot!), true, "somebody wrote there, so it is the agent's again");
  f.seen.set("T1", f.w.threads.get("T1")!.comments.at(-1)!.id);
  assert.equal((await f.reply("T1", "Done too.")).prepared, true);
});

test("changes requested with only prepared answers left is no repair either", async t => {
  const f = await world(t, { threads: 1 });
  await f.reply("T1");
  const s = { ...(await f.pull()).snapshot!, reviewDecision: "CHANGES_REQUESTED", changesRequested: { at: "2026-01-01T00:00:00Z", commit: "h", by: "dana" }, head: "h" };
  assert.deepEqual([reviewAsks(s), waitsOnReviewer(s)], [false, null]);
});

test("an answer prepared for one reviewer doesn't hide what another one asked for", async t => {
  const f = await world(t, { threads: 2 });
  f.w.threads.get("T2")!.resolved = true; await f.observe(); await f.reply("T1");
  const asked = async (by: string | null, more: object[] = []) => {
    const p = await f.pull(), s = { ...p.snapshot!, reviewDecision: "CHANGES_REQUESTED", changesRequested: { at: "2026-01-01T00:00:00Z", commit: "h", by }, head: "h", threads: [...p.snapshot!.threads, ...more] } as typeof p.snapshot & {};
    return [reviewAsks(s), tasksFor(workspace({ prs: [pr({ snapshot: s })] })).some(t => t.kind === "review")];
  };
  assert.deepEqual(await asked("dana"), [false, false], "all that dana asked for waits on the card");
  assert.deepEqual(await asked("lee"), [true, true], "lee's request has no thread, and nothing was prepared for it");
  // Nobody knows who asked (an older snapshot): only when every open thread of somebody else waits on the card.
  assert.deepEqual(await asked(null), [false, false]);
  assert.deepEqual(await asked(null, [{ id: "T9", updatedAt: "2025-12-31T00:00:00Z", by: "lee", answered: true, answeredAt: "2025-12-31T00:00:00Z" }]), [true, true]);
});

test("more answers than a card holds: whole ones, how many of how many, and the rest on the next card after any press", async t => {
  const long = (id: string) => `${id} ${"word ".repeat(200)}end of ${id}`;
  for (const choice of ["A", "B"]) {
    const f = await world(t, { threads: 6 });
    for (const id of f.w.threads.keys()) await f.reply(id, long(id));
    await f.end();
    const q = await f.card(), on = text(q).split("\n\n---\n\n").length;
    assert.ok(on > 1 && on < 6);
    assert.equal(q.title, `${on} of 6 answers are ready on example/app#1`);
    assert.match(q.options[0]!.consequence!, new RegExp(`The other ${6 - on} come on the next card\\.`));
    for (let i = 1; i <= on; i++) assert.ok(text(q).includes(`end of T${i}`), "never cut");
    await f.press(q.id, choice);
    assert.equal(f.w.sent.length, choice === "A" ? on : 0);
    const next = await f.card();
    assert.ok(text(next).includes(`end of T${on + 1}`) && !text(next).includes(`end of T${on} `));
    for (let i = 0; i < 6 && (await f.open()).length; i++) await f.press((await f.card()).id);
    assert.equal(f.w.sent.length, choice === "A" ? 6 : 6 - on);
  }
  const f = await world(t), no = await f.reply("T1", "x".repeat(4100));
  assert.match(no.why!, /too long for the developer's card, by \d+ characters/); assert.match(no.next!, /Make it shorter/);
  await f.end(); assert.deepEqual(await f.open(), []);
});

test("an answer that comes or changes later replaces the open card, and a press on the old one sends nothing", async t => {
  const f = await world(t);
  await f.reply("T1", "First wording."); await f.end(); const old = await f.card();
  await f.reply("T1", "Second wording.");
  await f.press(old.id);
  assert.deepEqual(f.w.sent, []);
  const q = await f.card();
  assert.ok(text(q).includes("Second wording.") && !text(q).includes("First"));
  await f.reply("T2"); await f.end();
  assert.notEqual((await f.card()).id, q.id);
  await assert.rejects(f.press(q.id)); assert.deepEqual(f.w.sent, []);
  await f.press((await f.card()).id);
  assert.deepEqual(f.w.sent, ["T1: Second wording.", "T2: Renamed T2."]);
});

test("a long turn: the card comes ten minutes after the last answer", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await world(t), settled = async () => { for (let i = 0; i < 200 && !(await f.open()).length; i++) await new Promise(r => setImmediate(r)); };
  await f.reply("T1"); t.mock.timers.tick(ANSWERS_WAIT_MS - 1000);
  await f.reply("T2"); t.mock.timers.tick(ANSWERS_WAIT_MS - 1000); await new Promise(r => setImmediate(r));
  assert.deepEqual(await f.open(), []);
  t.mock.timers.tick(1000); await settled();
  assert.equal((await f.card()).title, "2 answers are ready on example/app#1");
});

test("words added to the press send nothing: the agent reads them and prepares anew; Dismiss is a not now", async t => {
  const f = await world(t);
  await f.reply("T1"); await f.end(); await f.press((await f.card()).id, "A", "Say it shorter");
  assert.deepEqual([f.w.sent, await f.open()], [[], []]);
  assert.match(actsOf((await f.questions())[0]!)[0]!.outcome!, /nothing was sent, because the developer added something/);
  assert.equal((await f.reply("T1", "Shorter.")).prepared, true);
  await f.end(); const q = await f.card();
  await f.store.mutateWorkspace("workspace", x => { dismissQuestion(x, q.id, DEVELOPER, f.w.now); }); f.w.now += UNDO_MS; await f.answers().pass(); await f.end();
  assert.deepEqual([f.w.sent, await f.open()], [[], []]);
  assert.match((await f.reply("T1", "Again.")).why!, /already said not now/);
});

test("the setting: nobody picked asks, also from an older file; Agents do it sends; Fix only and Off refuse as before", async t => {
  const old = prWorkflowConfigSchema.parse(JSON.parse(JSON.stringify(emptyPrWorkflowConfig())));
  assert.equal(workflowFor(old, "example/app", []).workflow.reviewComments, "reply");
  for (const config of [old, picked("ask")]) { const f = await world(t, { config }); assert.equal((await f.reply("T1")).prepared, true); assert.deepEqual(f.w.sent, []); }
  const f = await world(t, { config: picked("agent") });
  await f.reply("T1"); await f.resolve("T1");
  assert.deepEqual(f.w.sent, ["T1: Renamed T1.", "T1 resolved"]);
  for (const v of ["fix", "off"] as const) { const c = picked("agent"); for (const x of c.workflows) x.reviewComments = v; const g = await world(t, { config: c }); await g.reply("T1"); assert.equal(g.w.sent.length, 1, "left to the tool's own handler, which refuses"); await g.end(); assert.deepEqual(await g.open(), []); }
});

test("somebody else's pull request: no answer is prepared, whatever the setting", async t => {
  const f = await world(t, { config: picked("agent"), mine: false }), no = await f.reply("T1");
  assert.deepEqual([no.ran, no.prepared, f.w.sent], [false, undefined, []]);
  await f.end(); assert.deepEqual(await f.open(), []);
});

test("\"answer the comments\" from before the workspace's other pull request closed can be about that one, so the answer waits on the card", async t => {
  for (const [closed, sent] of [[-5_000, ["T1: Renamed T1."]], [5_000, []]] as const) {
    const f = await world(t), at = f.w.now; f.says("answer the comments"); f.w.now += 10_000;
    await f.store.mutate(s => { s.workspaces[0]!.prs.push(pr({ key: "example/app#2", number: 2, snapshot: snapshot({ state: "MERGED", closedAt: new Date(at + closed).toISOString() }) })); });
    await f.reply("T1");
    assert.deepEqual(f.w.sent, [...sent], `closed ${closed} ms after they wrote`);
  }
});

test("their own message asks for it: every thread once, not one somebody wrote in since, and fixing alone isn't it", async t => {
  for (const said of ["answer the comments", "Please answer the review comments", "Fix the tests and answer the comments", "reply to the open threads"]) {
    const f = await world(t); f.says(said);
    f.w.now += 1000; await f.reply("T1"); await f.resolve("T1"); await f.reply("T2");
    assert.deepEqual(f.w.sent, ["T1: Renamed T1.", "T1 resolved", "T2: Renamed T2."], said);
    f.writes("T3"); f.seen.set("T3", f.w.threads.get("T3")!.comments.at(-1)!.id);
    assert.equal((await f.reply("T3")).prepared, true, "written after they said it");
    assert.equal((f.seen.set("T2", f.w.threads.get("T2")!.comments.at(-1)!.id), await f.reply("T2", "And more.")).prepared, true, "said once, done once");
  }
  for (const said of ["Fix the comments", "Fix the review comments and push", "Should we answer the comments?", "Don't answer the comments", "Answer the comments once dana is back", "What do the comments say?"]) {
    const f = await world(t); f.says(said); f.w.now += 1000;
    assert.equal((await f.reply("T1")).prepared, true, said); assert.deepEqual(f.w.sent, [], said);
  }
});

test("a comment that came between their press on Send and the message's arrival isn't one they answered", async t => {
  for (const [pressed, sent] of [[-1, []], [1, ["T1: Renamed T1."]]] as const) {
    const f = await world(t); f.writes("T1"); f.seen.set("T1", f.w.threads.get("T1")!.comments.at(-1)!.id);
    const wrote = f.w.now; f.w.now += 5_000; f.says("answer the comments", { pressed: wrote + pressed }); f.w.now += 1_000;
    const out = await f.reply("T1");
    assert.deepEqual([f.w.sent, out.prepared], [[...sent], sent.length ? undefined : true], `pressed ${pressed} ms after the comment, arrived 5 s after it`);
    await f.reply("T2"); assert.ok(f.w.sent.includes("T2: Renamed T2."), "a thread nobody wrote in goes out either way");
  }
  // Their device's clock is wrong, so only the arrival is known: a comment may have come before it, and it waits for the press.
  const g = await world(t); g.w.now += 5_000; g.says("answer the comments", { pressed: g.w.now + 60_000 }); g.w.now += 1_000;
  assert.equal((await g.reply("T1")).prepared, true); assert.deepEqual(g.w.sent, []);
});

test("asked of the agent above: its helper answers each thread once on that word", async t => {
  const f = await world(t); f.w.above = ["lead-agent"]; f.says("answer the comments", { to: "lead-agent" }); f.w.now += 1_000;
  await f.reply("T1"); await f.resolve("T1");
  assert.deepEqual(f.w.sent, ["T1: Renamed T1.", "T1 resolved"]);
  f.seen.set("T1", f.w.threads.get("T1")!.comments.at(-1)!.id);
  assert.notEqual((await f.reply("T1", "Twice.")).ran, true); assert.equal(f.w.sent.length, 2);
});

test("what they allowed at the start covers the threads of then: one reply and one resolve each, also after a restart", async t => {
  const f = await world(t); f.w.allows = { id: "start-1", threads: [{ id: "T1", last: "c1" }, { id: "T2", last: "c2" }] };
  await f.reply("T1"); await f.restart(); await f.resolve("T1");
  assert.deepEqual(f.w.sent, ["T1: Renamed T1.", "T1 resolved"]);
  f.writes("T2"); f.seen.set("T2", f.w.threads.get("T2")!.comments.at(-1)!.id);
  assert.equal((await f.reply("T2")).prepared, true, "somebody wrote there since");
  assert.equal((await f.reply("T3")).prepared, true, "not open then");
  const g = await world(t); g.w.allows = { id: "start-1", threads: [{ id: "T1", last: "c1" }] };
  await g.reply("T1"); g.seen.set("T1", g.w.threads.get("T1")!.comments.at(-1)!.id);
  assert.equal((await g.reply("T1", "Twice.")).prepared, true);
  g.writes("T1", "sam"); assert.equal((await g.resolve("T1")).ran, false, "the developer's own later comment has the same author as the agent's");
  const h = await world(t); h.w.allows = g.w.allows; h.w.down = true;
  assert.equal((await h.reply("T1")).ran, false); assert.deepEqual(h.w.sent, [], "a read that fails sends nothing");
});

test("a permission for one thread isn't used up by an answer that wasn't sent", async t => {
  const f = await world(t, { threads: 1 }); f.w.allows = { id: "start-1", threads: [{ id: "T1", last: "c1" }] };
  f.w.downAfter = 1; const no = await f.reply("T1"); f.w.down = false; f.w.downAfter = null;
  assert.equal(no.ran, false); assert.match(no.why!, /couldn't be read/);
  await f.reply("T1"); assert.deepEqual([f.w.sent, await f.open()], [["T1: Renamed T1."], []], "the same permission still stands");
  assert.equal((await f.reply("T1", "Once more.")).prepared, true, "and is used once"); assert.equal(f.w.sent.length, 1);
  // Nobody knows whether this one went out, so it stays used.
  const g = await world(t, { threads: 1 }); g.w.allows = f.w.allows; g.w.lose = "not"; await assert.rejects(g.reply("T1"), /socket hang up/); g.w.lose = null;
  assert.deepEqual([(await g.reply("T1")).prepared, g.w.sent], [true, []]);
});

test("the tick in New is that agent's, on that pull request only, whatever the case of its name", () => {
  const ticked = { step: "reply" as const, pr: "Example/App#7", threads: [{ id: "T1", last: "c1" }] };
  assert.deepEqual(startAllows("agent-1", "example/app#7", ticked), { id: "start:agent-1", threads: ticked.threads });
  assert.equal(startAllows("agent-1", "example/app#8", ticked), null);
  for (const none of [null, undefined]) assert.equal(startAllows("agent-1", "example/app#7", none), null);
});

test("an agent answers what it read: a newer comment sends it back to read, a long thread shows it the newest one", async t => {
  const f = await world(t); f.writes("T1");
  const no = await f.reply("T1"); assert.match(no.why!, /Somebody wrote in this thread since you read it/); assert.equal(no.prepared, undefined);
  f.w.threads.get("T2")!.long = true;
  assert.equal((await f.reply("T2")).newest, "dana: Please rename value 2");
  assert.match((await f.resolve("T3", false)).why!, /Only the developer reopens/);
});

test("a file that can't be read is never an empty one", async t => {
  const f = await world(t); await f.reply("T1"); await writeFile(join(f.dir, ANSWERS_FILE), "{"); 
  const g = new PrAnswers({ directory: f.dir, store: f.store, read: async () => ({ where: "a", last: "c2" }), tails: async () => ({ open: true, threads: new Map() }), reply: async () => { throw new Error("unused"); }, resolve: async () => undefined, allowed: async () => false, mode: async () => "work-around", asked: () => undefined });
  await assert.rejects(g.open()); await assert.rejects(g.use("start-1", KEY, "T1", "reply", "c1"));
  assert.equal(await f.file(), "{");
});

test("a first read of the file that comes back late never undoes what was kept meanwhile", async t => {
  const f = await world(t); await f.reply("T1");
  // Two reads of the file at once; the slower one comes back after the other's change was saved.
  const real = fsp.readFile; let go = () => {}, reading = false; const held = new Promise<void>(r => { go = r; });
  fsp.readFile = (async (...a: Parameters<typeof real>) => { const out = await real(...a); if (!reading && String(a[0]).endsWith(ANSWERS_FILE)) { reading = true; await held; } return out; }) as typeof real;
  syncBuiltinESMExports(); t.after(() => { fsp.readFile = real; syncBuiltinESMExports(); });
  const late = f.fresh().newest(KEY, "T1"); while (!reading) await new Promise(r => setImmediate(r));
  await f.reply("T2"); go(); await late;
  await f.end();
  assert.equal((await f.card()).title, "2 answers are ready on example/app#1");
});

test("what they allowed at the start is held against the thread as it is when its turn comes, not as it was when it was asked", async t => {
  const f = await world(t); f.w.allows = { id: "start-1", threads: [{ id: "T1", last: "c1" }] };
  let go = () => {}; f.w.wait = new Promise<void>(r => { go = r; });
  const other = f.answers().prepare(ME, "workspace", { key: KEY, thread: "T2", body: "Renamed T2." }); while (!f.w.waits) await new Promise(r => setImmediate(r));
  const covered = f.answers().use("start-1", KEY, "T1", "reply", "c1");
  await new Promise(r => setImmediate(r)); f.writes("T1"); go();
  await other;
  assert.equal(await covered, false, "somebody wrote there before anything was sent");
});

test("a press that a restart cut off before it began says at once what didn't go, on the next card", async t => {
  const f = await world(t); await f.reply("T1"); await f.reply("T2"); await f.end(); const q = await f.card();
  await f.store.mutateWorkspace("workspace", x => { developerAnswer(x, q.id, "A", undefined, "send", f.w.now, DEVELOPER, { shown: { starts: startsOf(q, "A"), whole: true } }); });
  f.writes("T1"); await f.restart();
  await until(async () => (await f.open()).length > 0, "the next card");
  assert.deepEqual(f.w.sent, ["T2: Renamed T2."]);
  assert.match((await f.card()).background!, /src\/part1\.ts:1: Not sent\. Somebody wrote in the thread/);
});

test("a picture added to the press is something to say too: the agent may prepare another", async t => {
  const f = await world(t); await f.reply("T1"); await f.end(); await f.press((await f.card()).id, "A", undefined, 1);
  assert.deepEqual(f.w.sent, []);
  assert.equal((await f.reply("T1", "As in the picture.")).prepared, true);
});

test("Dismiss can be undone for a minute with its answers whole; after that they are gone, and it says so", async t => {
  const f = await world(t), remove = async (id: string) => { await f.store.mutateWorkspace("workspace", x => { dismissQuestion(x, id, DEVELOPER, f.w.now); }); }, undo = (id: string) => f.store.mutateWorkspace("workspace", x => { undoDismiss(x, id); });
  await f.reply("T1"); await f.end(); const q = await f.card();
  await remove(q.id); await f.answers().pass(); await f.end(); await f.restart();
  assert.deepEqual(await f.open(), [], "it isn't asked again meanwhile");
  assert.match((await f.reply("T1", "Again.")).why!, /already said not now/);
  await f.reply("T2"); await f.end(); assert.equal((await f.card()).title, "1 answer is ready on example/app#1", "the others come without it"); await f.press((await f.card()).id);
  f.w.now += UNDO_MS - 1; await undo(q.id); await f.press(q.id);
  assert.deepEqual(f.w.sent, ["T2: Renamed T2.", "T1: Renamed T1."]);
  await f.reply("T3"); await f.end(); const gone = await f.card(); await remove(gone.id); f.w.now += UNDO_MS; await f.answers().pass();
  assert.doesNotMatch(await f.file() + JSON.stringify(await f.store.snapshot()), /Renamed T3/);
  await assert.rejects(undo(gone.id), /answers on it are deleted/);
});

test("\"answer the comments and resolve them\" resolves a thread once, also when somebody reopened it", async t => {
  const f = await world(t); f.says("answer the comments and resolve them"); f.w.now += 5_000;
  await f.resolve("T1"); f.w.threads.get("T1")!.resolved = false;
  assert.equal((await f.resolve("T1")).prepared, true); assert.deepEqual(f.w.sent, ["T1 resolved"]);
});

test("a message that resolved a thread before the update isn't used for it again after it", async t => {
  for (const said of ["resolve the comments", "answer the comments and resolve them"]) {
    const f = await world(t); f.says(said); f.w.now += 5_000;
    await f.resolve("T1"); assert.deepEqual(f.w.sent, ["T1 resolved"], said);
    // As the version before wrote it: under the thread alone.
    const file = join(f.dir, WORDS_FILE), kept = JSON.parse(await readFile(file, "utf8")); kept.used[0].target = kept.used[0].target.replace(/ resolve$/, ""); assert.equal(kept.used[0].verb, "resolve"); await writeFile(file, JSON.stringify(kept));
    await f.restart(); f.w.threads.get("T1")!.resolved = false;
    assert.equal((await f.resolve("T1")).prepared, true, said); assert.deepEqual(f.w.sent, ["T1 resolved"], said);
  }
});

test("a Dismiss whose minute ends while the thread is read is a not now, not a new card", async t => {
  const f = await world(t); await f.reply("T1"); await f.end(); const q = await f.card();
  await f.store.mutateWorkspace("workspace", x => { dismissQuestion(x, q.id, DEVELOPER, f.w.now); }); f.w.now += UNDO_MS;
  assert.match((await f.reply("T1", "Again.")).why!, /already said not now/);
  await f.end(); assert.deepEqual(await f.open(), []);
});

test("after a not now, a comment that was edited asks again, as a new one does", async t => {
  const f = await world(t, { threads: 1 }); await f.reply("T1"); await f.end(); await f.press((await f.card()).id, "B");
  const c = f.w.threads.get("T1")!.comments[0]!; f.w.now += 5_000; c.edited = f.w.now; await f.observe();
  assert.equal(reviewAsks((await f.pull()).snapshot!), true, "it is the agent's again");
  assert.equal((await f.reply("T1", "That too.")).prepared, true, "so it may answer it");
});

test("after a Dismiss, a comment that was edited asks again at once, and Undo still brings the dismissed answer back whole", async t => {
  const start = async () => {
    const f = await world(t, { threads: 1 }); await f.reply("T1"); await f.end(); const q = await f.card();
    await f.store.mutateWorkspace("workspace", x => { dismissQuestion(x, q.id, DEVELOPER, f.w.now); });
    assert.match((await f.reply("T1", "Again.")).why!, /already said not now/, "nothing changed there yet");
    f.w.now += 5_000; f.w.threads.get("T1")!.comments[0]!.edited = f.w.now;
    assert.equal((await f.reply("T1", "That too.")).prepared, true); await f.end();
    const next = await f.card(); assert.match(text(next), /That too\./); assert.doesNotMatch(text(next), /Renamed T1/);
    return { f, q, next, undo: () => f.store.mutateWorkspace("workspace", x => { undoDismiss(x, q.id); }) };
  };
  const a = await start(); await a.undo();
  assert.match(text((await a.f.open()).find(x => x.id === a.q.id)!), /Renamed T1\./);
  await a.f.press(a.q.id); await a.f.press(a.next.id);
  assert.deepEqual(a.f.w.sent, ["T1: Renamed T1."], "one answer in the thread, whichever cards are pressed");
  const b = await start(); await b.undo(); await b.f.end();
  assert.equal((await b.f.card()).id, b.next.id, "one card again: the newer answer stands"); await b.f.press(b.next.id);
  assert.deepEqual(b.f.w.sent, ["T1: That too."]);
  const c = await start(); c.f.w.now += UNDO_MS; await c.f.answers().pass();
  assert.doesNotMatch(await c.f.file(), /Renamed T1/, "its minute is over"); assert.equal((await c.f.card()).id, c.next.id); await c.f.press(c.next.id);
  assert.deepEqual(c.f.w.sent, ["T1: That too."]);
  const d = await start(); await d.f.store.mutateWorkspace("workspace", x => { dismissQuestion(x, d.next.id, DEVELOPER, d.f.w.now); });
  assert.match((await d.f.reply("T1", "Once more.")).why!, /already said not now/); await d.f.end(); assert.deepEqual(await d.f.open(), []);
});

/** Three answers for one thread within the minute of Undo: the third took the first one's place in the list, and the second, brought back, stands after it. */
const threeInAMinute = async (t: TestContext) => {
  const f = await world(t, { threads: 1 }), dismiss = (id: string) => f.store.mutateWorkspace("workspace", x => { dismissQuestion(x, id, DEVELOPER, f.w.now); }), undo = (id: string) => f.store.mutateWorkspace("workspace", x => { undoDismiss(x, id); });
  const edited = () => { f.w.now += 5_000; f.w.threads.get("T1")!.comments[0]!.edited = f.w.now; };
  await f.reply("T1", "The first."); await f.end(); const a = await f.card(); await dismiss(a.id); edited();
  await f.reply("T1", "The second."); await f.end(); const b = await f.card(); await undo(a.id); await dismiss(b.id); edited();
  await f.reply("T1", "The third."); await undo(b.id);
  assert.deepEqual(JSON.parse(await f.file()).groups[0].answers.map((x: { body: string }) => x.body), ["The third.", "The second."], "the older one stands later in the list");
  const [third, second] = JSON.parse(await f.file()).groups[0].answers; assert.ok(third.at > second.at, "one that took another's place has a time of its own");
  return f;
};

test("the newer of two answers for a thread is the one that was prepared later, wherever it stands in the list", async t => {
  const f = await threeInAMinute(t); await f.end();
  const q = await f.card(); assert.match(text(q), /The third\./); await f.press(q.id); assert.deepEqual(f.w.sent, ["T1: The third."]);
  const at = "2026-03-01T10:00:00.000Z", one = { thread: "T1", at }, two = { thread: "T1", at }, other = { thread: "T2", at: "2026-03-01T11:00:00.000Z" };
  assert.deepEqual([one, two, other].map(x => superseded(x, [one, two, other])), [true, false, false], "at the same time, the later one in the list");
});

test("once agents may answer there, the newer of two answers for a thread goes out, and the older one isn't asked about after it", async t => {
  const g = await threeInAMinute(t); g.w.config = picked("agent"); await g.answers().pass();
  assert.deepEqual([g.w.sent, await g.open()], [["T1: The third."], []]);
});

test("a Not now counts also while an older answer for that thread, dismissed a moment ago, is still kept", async t => {
  const f = await world(t, { threads: 1 }); await f.reply("T1"); await f.end(); const q = await f.card();
  await f.store.mutateWorkspace("workspace", x => { dismissQuestion(x, q.id, DEVELOPER, f.w.now); });
  f.w.now += 5_000; f.w.threads.get("T1")!.comments[0]!.edited = f.w.now;
  await f.reply("T1", "That too."); await f.end(); await f.press((await f.card()).id, "B");
  assert.match((await f.reply("T1", "Once more.")).why!, /already said not now/);
  f.w.now += UNDO_MS; await f.answers().pass(); assert.match((await f.reply("T1", "Once more.")).why!, /already said not now/, "nor when its minute is over");
  await f.end(); assert.deepEqual([await f.open(), f.w.sent], [[], []]);
});

test("an answer the agent changed between the press and its turn isn't sent, and the new one comes on a card", async t => {
  const f = await world(t); await f.reply("T1", "First wording."); await f.reply("T2"); await f.end();
  const plan = await f.answers().plan(cardOf(await f.card())!);
  await f.reply("T1", "Second wording."); await plan.run(() => undefined); await f.answers().answered("workspace");
  assert.deepEqual(f.w.sent, ["T2: Renamed T2."]);
  const q = await f.card(); assert.match(text(q), /Second wording/);
  assert.match(q.background!, /src\/part1\.ts:1: Not sent\. The agent changed this answer after you pressed\./);
});

test("answered another way meanwhile: its answer goes from the card, and the card with it when it was the only one", async t => {
  const f = await world(t);
  await f.reply("T1"); await f.reply("T2"); await f.end(); const both = await f.card();
  f.w.now += 1000; f.says("answer the comments"); f.w.now += 1000;
  await f.reply("T1", "Sent on your word.");
  const one = await f.card();
  assert.notEqual(one.id, both.id); assert.ok(!text(one).includes("T1") && text(one).includes("Renamed T2."));
  await f.reply("T2", "This one too.");
  assert.deepEqual([await f.open(), f.w.sent], [[], ["T1: Sent on your word.", "T2: This one too."]]);
  assert.equal((await f.questions()).at(-1)!.closed?.reason, "Answered already.");
});

test("the Assistant's own reply waits on the same card; on somebody else's pull request its card only opens it", async t => {
  const f = await world(t, { assistant: true });
  assert.equal((await f.reply("T1")).prepared, true); await f.reply("T2");
  assert.deepEqual([await f.open(), f.w.sent], [[], []]);
  await f.end(); const q = await f.card();
  assert.equal(q.title, "2 answers are ready on example/app#1");
  await f.press(q.id);
  assert.deepEqual([f.w.sent, await f.open()], [["T1: Renamed T1.", "T2: Renamed T2."], []]);
  const g = await world(t, { assistant: true, mine: false });
  assert.equal((await g.reply("T1")).prepared, undefined);
  const only = await g.card();
  assert.ok(only.awaits && !isStepCard(only)); assert.deepEqual(g.w.sent, []);
});

// ---- an-answer-goes-out-once: the press and the agent's own call are one place that sends, one after another. ----

const held = () => { let go = () => {}, there = () => {}; const open = new Promise<void>(r => { go = r; }), reached = new Promise<void>(r => { there = r; }); return { go: () => go(), reached, wait: () => { there(); return open; } }; };

test("an agent sends the same answers again while the press on their card sends them: each is in its thread once", async t => {
  const f = await world(t, { threads: 3 });
  for (const id of ["T1", "T2", "T3"]) { await f.reply(id); await f.resolve(id); }
  await f.end(); const q = await f.card();
  const again = await Promise.all(["T1", "T2", "T3"].map(id => f.plans("pr_reply", { key: KEY, thread: id, body: `Renamed ${id}.` })));
  // Allowed by now, and the press is in the middle of its first answer.
  f.w.config = picked("agent"); const first = held(); f.w.during = first.wait;
  const press = f.press(q.id); await first.reached;
  const outs = Promise.all(again.map(confirm => confirm())); await new Promise(r => setImmediate(r)); first.go();
  await press;
  assert.deepEqual((await outs).map(o => [o.ran, o.already]), [[false, true], [false, true], [false, true]]);
  assert.match((await outs)[0]!.why!, /there already/);
  assert.deepEqual(f.w.sent, ["T1: Renamed T1.", "T1 resolved", "T2: Renamed T2.", "T2 resolved", "T3: Renamed T3.", "T3 resolved"]);
  assert.deepEqual(await f.open(), []);
});

test("the other way round: a press while the agent's own answer goes out writes nothing twice, and still resolves", async t => {
  const f = await world(t, { threads: 1 });
  await f.reply("T1"); await f.resolve("T1"); await f.end(); const q = await f.card(), again = await f.plans("pr_reply", { key: KEY, thread: "T1", body: "Renamed T1." });
  f.w.config = picked("agent"); const first = held(); f.w.during = first.wait;
  const out = again(); await first.reached; const press = f.press(q.id); await new Promise(r => setImmediate(r)); first.go();
  await out; await press;
  assert.equal(f.w.sent.filter(x => x.startsWith("T1: ")).length, 1, f.w.sent.join()); assert.deepEqual(await f.open(), []);
});

test("a press that comes while the agent's own answer goes out does what is left, whichever is written down first", async t => {
  for (const order of ["the press has read its answers", "the agent's is written down"] as const) {
    const f = await world(t, { threads: 1 });
    await f.reply("T1"); await f.resolve("T1"); await f.end(); const q = await f.card(), again = await f.plans("pr_reply", { key: KEY, thread: "T1", body: "Renamed T1." });
    f.w.config = picked("agent"); const first = held(), noted = held(), read = held(), answers = f.answers(), plan = answers.plan.bind(answers), done = answers.done.bind(answers);
    f.w.during = first.wait;
    answers.plan = async args => { if (order === "the agent's is written down") { read.go(); await noted.wait(); return plan(args); } const now = await plan(args); read.go(); await noted.wait(); return now; };
    answers.done = async (...a) => { await read.wait(); await done(...a); noted.go(); };
    const out = again(); await first.reached; const press = f.press(q.id); first.go();
    await out; await press;
    assert.deepEqual(f.w.sent, ["T1: Renamed T1.", "T1 resolved"], order); assert.deepEqual((await f.open()).map(x => x.title), [], order);
    assert.doesNotMatch(actsOf((await f.questions()).find(x => x.id === q.id)!)[0]!.outcome!, /Not done/, order);
  }
});

test("the agent's own answer closed the card before the press was saved: the press hears that the thread isn't resolved", async t => {
  for (const resolves of [true, false]) {
    const f = await world(t, { threads: 1 });
    await f.reply("T1"); if (resolves) await f.resolve("T1"); await f.end(); const q = await f.card(), again = await f.plans("pr_reply", { key: KEY, thread: "T1", body: "Renamed T1." });
    f.w.config = picked("agent"); await again();
    await assert.rejects(f.press(q.id), resolves ? /Answered already, without resolving the thread\./ : /Answered already\.$/);
    assert.deepEqual([f.w.sent, await f.open()], [["T1: Renamed T1."], []]);
  }
});

test("a press resolves only what it asked for, and the same words from somebody else are not its answer", async t => {
  // No resolve on the card: the answer is there already, and that is all.
  const f = await world(t, { threads: 1 });
  await f.reply("T1"); await f.end(); const q = await f.card();
  f.w.threads.get("T1")!.comments.push({ id: "own", author: "sam", body: "Renamed T1.", at: f.w.now });
  await f.press(q.id); assert.deepEqual([f.w.sent, await f.open()], [[], []]);
  const g = await world(t, { threads: 1 });
  await g.reply("T1"); await g.resolve("T1"); await g.end(); const card = await g.card();
  g.w.threads.get("T1")!.comments.push({ id: "theirs", author: "dana", body: "Renamed T1.", at: g.w.now });
  await g.press(card.id); assert.deepEqual([g.w.sent, g.w.threads.get("T1")!.resolved], [[], false]);
  assert.match((await g.card()).background!, /part1\.ts:1: Not sent\. Somebody wrote in the thread after it was prepared\./);
});

test("each answer of a press is held against its thread right before it goes, not as it was when the press began", async t => {
  const f = await world(t, { threads: 4 });
  for (const id of ["T1", "T2", "T3", "T4"]) await f.reply(id);
  await f.resolve("T2"); await f.end(); const q = await f.card();
  f.w.during = async () => { f.w.threads.get("T2")!.comments.push({ id: "other", author: "sam", body: "Renamed T2.\r\n", at: f.w.now }); f.writes("T3"); };
  await f.press(q.id);
  assert.deepEqual(f.w.sent, ["T1: Renamed T1.", "T2 resolved", "T4: Renamed T4."], "T2's was there from another worker; somebody wrote in T3");
  assert.match((await f.card()).background!, /part3\.ts:3: Not sent\. Somebody wrote in the thread/);
  // From where the threads can't be read any more, nothing goes out, and those answers are asked about again.
  const g = await world(t, { threads: 3 });
  for (const id of ["T1", "T2", "T3"]) await g.reply(id);
  await g.end(); const first = await g.card(); g.w.during = async () => { g.w.down = true; };
  await g.press(first.id); g.w.down = false;
  assert.deepEqual(g.w.sent, ["T1: Renamed T1."]);
  const next = await g.card(); assert.equal(next.title, "2 answers are ready on example/app#1"); assert.match(next.background!, /The other threads couldn't be read, so nothing was sent there/);
  await g.press(next.id); assert.deepEqual(g.w.sent, ["T1: Renamed T1.", "T2: Renamed T2.", "T3: Renamed T3."]);
});

test("a dry run from before something else went into the thread is out of date, and a read that fails sends nothing", async t => {
  const f = await world(t, { config: picked("agent") }), say = (thread: string, body: string) => f.plans("pr_reply", { key: KEY, thread, body });
  const one = await say("T1", "Renamed it."), other = await say("T1", "Renamed it, and the test too."), late = await say("T2", "Done."), closed = await say("T3", "Done."), unread = await say("T4", "Done.");
  await one(); f.writes("T2"); f.w.threads.get("T3")!.resolved = true;
  const sent = [...f.w.sent];
  for (const confirm of [other, late, closed]) { const out = await confirm(); assert.deepEqual([out.ran, out.already], [false, undefined]); assert.match(out.next!, /^Nothing was sent\. Read pr_detail again/); }
  f.w.down = true; const out = await unread(); f.w.down = false;
  assert.equal(out.ran, false); assert.match(out.why!, /couldn't be read just now/); assert.deepEqual(f.w.sent, sent);
  // A reply and its resolve planned together still both go: the only new comment is the agent's own.
  const both = [await say("T4", "Done."), await f.plans("pr_resolve", { key: KEY, thread: "T4" })];
  for (const confirm of both) await confirm();
  assert.deepEqual(f.w.sent.slice(sent.length), ["T4: Done.", "T4 resolved"]);
  // But not when somebody wrote between the two.
  const g = await world(t, { config: picked("agent") }), r = await g.plans("pr_reply", { key: KEY, thread: "T1", body: "Done." }), x = await g.plans("pr_resolve", { key: KEY, thread: "T1" });
  await r(); g.writes("T1"); assert.equal((await x()).ran, false); assert.deepEqual(g.w.sent, ["T1: Done."]);
});

test("their word isn't used up by an answer that couldn't go out", async t => {
  const f = await world(t, { threads: 1 }); f.w.now += 2_000; f.says("answer the comments"); f.w.now += 2_000;
  // Its first read says how new the thread is, the second is the one right before the write.
  f.w.downAfter = 1; const no = await f.reply("T1"); f.w.down = false; f.w.downAfter = null;
  assert.deepEqual([no.ran, no.prepared, f.w.sent], [false, undefined, []]);
  await f.reply("T1"); assert.deepEqual(f.w.sent, ["T1: Renamed T1."]);
});

test("an answer that a press sent isn't kept for another card", async t => {
  const f = await world(t, { threads: 1 });
  await f.reply("T1"); await f.end(); await f.press((await f.card()).id);
  const out = await f.reply("T1");
  assert.deepEqual([out.ran, out.already, out.prepared], [false, true, undefined]);
  await f.end(); assert.deepEqual([await f.open(), f.w.sent], [[], ["T1: Renamed T1."]]);
});

test("once agents may answer there, what waited goes out by itself and its card closes; only what still fits", async t => {
  const f = await world(t);
  for (const id of ["T1", "T2", "T3"]) await f.reply(id);
  await f.resolve("T1"); await f.end(); const q = await f.card();
  await f.answers().pass(); assert.deepEqual([f.w.sent, (await f.card()).id], [[], q.id], "not before they allow it");
  f.writes("T2"); f.w.config = picked("agent");
  f.w.down = true; await f.answers().pass(); f.w.down = false;
  assert.deepEqual([f.w.sent, (await f.card()).id], [[], q.id], "unread, the card stays");
  await Promise.all([f.answers().pass(), f.answers().pass()]);
  assert.deepEqual(f.w.sent, ["T1: Renamed T1.", "T1 resolved", "T3: Renamed T3."]);
  assert.deepEqual(await f.open(), [], "nothing to press, also not about T2");
  assert.match((await f.questions()).find(x => x.id === q.id)!.closed!.reason!, /Agents may answer review comments here by themselves now/);
  assert.equal((await f.pull()).answering?.T2, undefined, "T2 is the agent's again");
  assert.deepEqual(JSON.parse(await f.file()).groups, [], "and nothing of it is kept");
});

test("agents may no longer answer there while what waited goes out: the rest waits for a press, and an archived workspace sends nothing", async t => {
  const f = await world(t, { threads: 2 }); await f.reply("T1"); await f.reply("T2"); await f.end(); const q = await f.card();
  let go = () => {}; f.w.wait = new Promise<void>(r => { go = r; }); f.w.config = picked("agent");
  const pass = f.answers().pass(); await until(() => f.w.waits === 1, "the threads are being read"); f.w.config = picked("ask"); go(); await pass;
  assert.deepEqual([f.w.sent, (await f.card()).id], [[], q.id], "taken back before the first one: the card stays as it is");
  f.w.config = picked("agent"); f.w.during = async () => { f.w.config = picked("ask"); }; await f.answers().pass();
  assert.deepEqual(f.w.sent, ["T1: Renamed T1."]); assert.match(text(await f.card()), /Renamed T2/); assert.doesNotMatch(text(await f.card()), /Renamed T1/);
  // Their press on the rest doesn't go by the setting.
  await f.press((await f.card()).id); assert.deepEqual(f.w.sent, ["T1: Renamed T1.", "T2: Renamed T2."]);
  const u = await world(t, { threads: 1 }); await u.reply("T1"); await u.end(); const uq = await u.card();
  u.w.wait = new Promise<void>(r => { go = r; }); u.w.config = picked("agent");
  const unread = u.answers().pass(); await until(() => u.w.waits === 1, "the thread is being read"); u.w.config = null as never; go(); await unread;
  assert.deepEqual([u.w.sent, (await u.card()).id], [[], uq.id], "a setting that can't be read is off");
  const r = await world(t, { threads: 1 }); await r.reply("T1"); await r.resolve("T1"); await r.end();
  r.w.config = picked("agent"); r.w.during = async () => { r.w.config = picked("ask"); }; await r.answers().pass();
  assert.deepEqual(r.w.sent, ["T1: Renamed T1."], "the thread stays open"); assert.match((await r.card()).background ?? "", /Sent, but the thread isn't resolved/);
});

test("no answer goes out by itself for a workspace that is archived, before or in the middle", async t => {
  const archive = (f: Awaited<ReturnType<typeof world>>) => f.store.mutateWorkspace("workspace", x => { x.archived = true; });
  const a = await world(t, { threads: 1 }); await a.reply("T1"); await a.end(); await archive(a);
  a.w.config = picked("agent"); await a.answers().pass(); assert.deepEqual([a.w.sent, JSON.parse(await a.file()).groups], [[], []]);
  const b = await world(t, { threads: 1 }); await b.reply("T1"); await b.end();
  let go = () => {}; b.w.wait = new Promise<void>(r => { go = r; }); b.w.config = picked("agent");
  const pass = b.answers().pass(); await until(() => b.w.waits === 1, "the thread is being read"); await archive(b); go(); await pass;
  assert.deepEqual([b.w.sent, JSON.parse(await b.file()).groups], [[], []]);
  const c = await world(t, { threads: 2 }); await c.reply("T1"); await c.reply("T2"); await c.end(); const asked = c.w.asked.length;
  c.w.config = picked("agent"); c.w.during = () => archive(c); await c.answers().pass();
  assert.deepEqual([c.w.sent, await c.open(), c.w.asked.length], [["T1: Renamed T1."], [], asked], "and nobody is asked there");
});

test("an agent's own answer or resolve goes by the setting as it is right before it goes out", async t => {
  for (const later of [picked("ask"), null as never]) for (const what of ["pr_reply", "pr_resolve"] as const) {
    const f = await world(t, { threads: 1, config: picked("agent") }), confirm = await f.plans(what, { key: KEY, thread: "T1", ...(what === "pr_reply" ? { body: "Renamed T1." } : { resolved: true }) });
    let go = () => {}; f.w.wait = new Promise<void>(r => { go = r; });
    const sent = confirm(); await until(() => f.w.waits === 1, "the thread is being read"); f.w.config = later; go();
    const out = await sent; assert.deepEqual([out.ran, out.prepared, f.w.sent], [false, true, []], what);
    await f.end(); await f.press((await f.card()).id); assert.deepEqual(f.w.sent, [what === "pr_reply" ? "T1: Renamed T1." : "T1 resolved"]);
  }
});

test("the setting is turned on in the same moment as the press on Send them: each thread gets its answer once, whichever comes first", async t => {
  const all = ["T1: Renamed T1.", "T1 resolved", "T2: Renamed T2.", "T3: Renamed T3."];
  for (const first of ["press", "setting", "together"]) {
    const f = await world(t, { threads: 3 });
    for (const id of ["T1", "T2", "T3"]) await f.reply(id);
    await f.resolve("T1"); await f.end(); const q = await f.card(), begun = held();
    // The one that comes second finds the other in the middle of its first answer.
    if (first !== "together") f.w.during = begun.wait;
    // A press on a card that has closed by then is told so.
    const press = () => f.press(q.id).catch(() => undefined), setting = () => { f.w.config = picked("agent"); return f.answers().pass(); };
    const [one, two] = first === "setting" ? [setting, press] : [press, setting], a = one(); if (first !== "together") await begun.reached;
    const b = two(); await new Promise(r => setImmediate(r)); begun.go(); await Promise.all([a, b]); await f.answers().pass();
    assert.deepEqual([f.w.sent, await f.open(), JSON.parse(await f.file()).groups], [all, [], []], first);
    // A card that is over doesn't stand in the way of the next answers.
    f.w.config = picked("ask"); f.writes("T2"); f.seen.set("T2", f.w.threads.get("T2")!.comments.at(-1)!.id); await f.reply("T2", "The limit is there too."); await f.end(); await f.card();
    f.w.config = picked("agent"); await f.answers().pass();
    assert.deepEqual([f.w.sent.slice(all.length), await f.open()], [["T2: The limit is there too."], []], first);
  }
});

test("allowing agents to answer sends nothing the developer turned down, and never the Assistant's", async t => {
  const f = await world(t);
  await f.reply("T1"); await f.end(); await f.press((await f.card()).id, "B");
  await f.reply("T2"); await f.end(); const q = await f.card();
  await f.store.mutateWorkspace("workspace", x => { dismissQuestion(x, q.id, DEVELOPER, f.w.now); });
  f.w.config = picked("agent"); await f.answers().pass(); f.w.now += UNDO_MS + 1; await f.answers().pass();
  assert.deepEqual(f.w.sent, []);
  const a = await world(t, { assistant: true }); await a.reply("T1"); await a.end(); const its = await a.card();
  a.w.config = picked("agent"); await a.answers().pass();
  assert.deepEqual([a.w.sent, (await a.card()).id], [[], its.id], "its answers take their word for the very text");
});
