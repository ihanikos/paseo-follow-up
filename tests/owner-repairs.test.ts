import { testStore, tempDir, trackPersistence } from "./support/store-temp-dir";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CheckWatches, WATCH_FILE } from "../server/check-watches";
import test from "node:test";
import assert from "node:assert/strict";
import { queueEngine } from "./support/queue";
import type { Courier } from "../server/message-queue";
import { markerInFile, messageInFile } from "../server/transcript";
import { Engine, type Gateway, type Runtime } from "../server/engine";
import { ConversationGone } from "../server/delivery";
import { setMainAgent } from "../server/discovery";
import { Store } from "../server/store";
import { tasksFor } from "../server/tasks";
import { ACTIVE_SCOPE_MIGRATION } from "../shared/settings";
import { autoSentLastHour, conditionId, IN_PROGRESS_MAX_MS, noProgressSends } from "../shared/send-decision";
import { dueOwnerRepairs, OWNER_QUIET_MS, OWNER_READ_MAX_MS, OWNER_REPAIRS_KEPT, ownerMoved, planOwnerRepairs, prAgents, type RepairAgent } from "../shared/owner-repairs";
import { messageStrip, ownerStrips, repairRows } from "../shared/task-rows";
import { needsYou, queueFixing } from "../shared/attention";
import { sendingOf } from "../shared/sending";
import { overviewWaits } from "../shared/overview-waits";
import { waitForChecksAnswer } from "../server/wait-for-checks";
import { coveredByRepair } from "../shared/check-watch";
import { liteHistory } from "../shared/lite-list";
import type { Obligation, OwnerRepair, Snapshot, Workspace } from "../shared/model";
import { clock, pr, snapshot, workspace } from "./fixtures";
import { repairState } from "../shared/owner-line";

/**
 * a-repair-goes-to-the-prs-agent: what Auto-send would send the main agent about a PR goes to the agent of the open
 * task that registered it, wherever it runs, once per condition. Everything else stays with the main agent.
 */
const iso = (ms: number) => new Date(ms).toISOString();
const KEY = "example/app#40", MINE = "example/app#41";
const task = (patch: Partial<Obligation> = {}): Obligation => ({ id: "a1b2c3d4-docs", title: "Rewrite the setup guide", status: "working", afterPrs: [], evidence: "", enable_follow_up: false, revision: 0, workingAgentId: "docs-agent", updatedAt: iso(clock), ...patch });
const failing = (patch: Partial<Snapshot> = {}) => snapshot({ failedChecks: ["lint"], ...patch });
const lead = (patch: Partial<Workspace> = {}) => workspace({ id: "lead", mainAgentId: "lead-agent", enable_auto_sends: true, obligations: [task()],
  prs: [pr({ key: KEY, number: 40, registeredAgentId: "docs-agent", snapshot: failing() })], ...patch });

async function fixture(t: { after: (f: () => Promise<void>) => void }, ws: Workspace[], max?: number, deliver?: () => void, arrived?: (...asked: Parameters<Courier["arrived"]>) => boolean | null | Promise<boolean | null>) {
  const root = await tempDir(t, "follow-owner-repairs-");
  const store = testStore(Store, root);
  await store.mutate(s => { s.workspaces.push(...ws); s.migrations = [ACTIVE_SCOPE_MIGRATION]; if (max) s.maxAutoSends = max; });
  let now = clock, reads = true, mainBusy = false;
  const main: string[] = [], sent: { to: string; workspaceId: string | null; text: string }[] = [];
  const agents = new Map<string, RepairAgent | null | Error>([["docs-agent", { title: "Docs agent", busy: false }], ["api-agent", { title: "API agent", busy: false }]]);
  const gateway: Gateway = {
    prepareRecovery: async () => ({ agentId: "r", contextPath: "/r.json" }),
    observe: async (): Promise<Runtime> => ({ busy: mainBusy, mainBusy: mainBusy ? "turn" : null, reason: null, archived: false, mainRecent: true }),
    send: async (_w, _b, text) => { main.push(text); },
    label: async () => {},
    repairAgent: async id => { const a = agents.get(id) ?? null; if (a instanceof Error) throw a; return a; },
  };
  const github = { observe: async (prs: { key: string; snapshot: Snapshot }[]) => new Map(prs.map(p => [p.key, { snapshot: { ...p.snapshot, observedAt: reads ? iso(now) : p.snapshot.observedAt }, error: null }])) };
  const parents = new Map<string, string>();
  gateway.parentOf = async id => parents.get(id) ?? null;
  const engine = new Engine(store, github as never, gateway, () => now);
  const q = await queueEngine(engine, gateway, root, { deliver: async (target, text) => { deliver?.(); sent.push({ to: target.recipients[0]!, workspaceId: target.workspaceId, text }); return target.recipients[0]!; }, ...(arrived ? { arrived: async (...a) => arrived(...a) } : {}) });
  const get = async (id = "lead") => (await store.snapshot()).workspaces.find(w => w.id === id)!;
  const tick = async (ms = 61_000) => { now += ms; await engine.tick(); await engine.idle(); await engine.idle(); };
  /** Its turn ended and an hour passed in which nothing moved, then the next message's settle minute. */
  const hour = async () => { await tick(130_000); await tick(OWNER_QUIET_MS); await tick(); };
  return { engine, q, main, sent, agents, parents, hour, get, tick, now: () => now, reading: (on: boolean) => { reads = on; }, mainWorks: (on: boolean) => { mainBusy = on; }, edit: (work: (w: Workspace) => void, id = "lead") => store.mutateWorkspace(id, w => { work(w); }),
    show: (patch: Partial<Snapshot>, key = KEY) => store.mutateWorkspace("lead", w => { const p = w.prs.find(p => p.key === key)!; p.snapshot = { ...p.snapshot!, ...patch }; }) };
}

test("a PR's own agent is the one that opened it, with or without a task, whoever registered it", () => {
  const of = (patch: Partial<Workspace>) => prAgents(lead(patch)).get(KEY);
  const by = (registeredAgentId?: string, openedBy?: string) => [pr({ key: KEY, number: 40, registeredAgentId, openedBy, snapshot: failing() })];
  for (const obligations of [[], [task()], [task({ status: "done" })]]) for (const who of ["lead-agent", "docs-agent", undefined])
    assert.equal(of({ prs: by(who, "api-agent"), obligations }), "api-agent", `registered by ${who}`);
  assert.equal(of({ prs: by("docs-agent", "lead-agent") }), undefined, "the main agent opened it");
  // Nobody saw it opened: the agent that registered it, unless that is the main agent.
  assert.equal(of({ obligations: [] }), "docs-agent");
  assert.equal(of({ prs: by("lead-agent"), obligations: [task({ afterPrs: [KEY] })] }), undefined, "a task may only wait for that PR");
  assert.equal(of({ prs: by(undefined) }), undefined);
  // From before a PR kept its opener: the task says who.
  for (const who of ["lead-agent", undefined]) assert.equal(of({ prs: by(who), obligations: [task({ opened: ["Example/App#40"] })] }), "docs-agent");
  assert.equal(of({ prs: by("lead-agent"), obligations: [task({ opened: [KEY] }), task({ id: "t2", workingAgentId: "api-agent", opened: [KEY] })] }), undefined, "two agents: ambiguous");
  assert.equal(of({ prRoutes: { [KEY]: { agentId: "docs-agent", workspaceId: "docs", title: null } } }), undefined, "its own workspace repairs it");
  assert.equal(of({ prs: [pr({ key: KEY, number: 40, registeredAgentId: "docs-agent", snapshot: snapshot({ state: "MERGED" }) })] }), undefined);
});

test("the repair goes to the PR's own agent, in whatever workspace it runs, and the main agent hears nothing", async t => {
  const f = await fixture(t, [lead({ prs: [...lead().prs, pr({ key: MINE, number: 41, registeredAgentId: "lead-agent", snapshot: failing() })] })]);
  await f.tick();
  let w = await f.get();
  assert.deepEqual(w.ownerRepairs!.map(r => [r.agentId, r.state, r.tasks.map(x => x.target)]), [["docs-agent", "queued", [KEY]]]);
  assert.deepEqual(w.batches[0]!.tasks.map(x => x.target), [MINE], "the main agent's own PR stays with it");
  assert.equal(coveredByRepair(w, "docs-agent", KEY), true, "its own wait for the checks doesn't say it a second time");
  assert.equal(ownerStrips(w)[0]!.what, "1 repair on #40");
  await f.tick();
  assert.equal(f.sent.length, 1);
  assert.deepEqual([f.sent[0]!.to, f.sent[0]!.workspaceId], ["docs-agent", null]);
  assert.match(f.sent[0]!.text, /Fix required checks on example\/app#40: lint/);
  assert.match(f.sent[0]!.text, /task a1b2c3d4 with update_obligation/);
  assert.doesNotMatch(f.sent[0]!.text, /acknowledge_batch|#41/);
  assert.equal(f.main.length, 1, "the main agent's own repair still goes out, at the same time");
  w = await f.get();
  assert.equal(w.ownerRepairs![0]!.state, "sent");
  assert.equal(ownerStrips(w)[0]!.to, "Docs agent");
  assert.equal(messageStrip(w, clock)!.to, w.mainAgentTitle ?? "the main agent");
});

test("a PR the main agent registered goes to the agent that opened it, which needs no task", async t => {
  const f = await fixture(t, [lead({ prs: [pr({ key: KEY, number: 40, registeredAgentId: "lead-agent", openedBy: "docs-agent", snapshot: failing() })], obligations: [] })]);
  await f.tick(); await f.tick();
  assert.deepEqual([f.sent.map(s => s.to), f.main.length], [["docs-agent"], 0]);
  assert.doesNotMatch(f.sent[0]!.text, /update_obligation/);
});

test("nothing moved for an hour: the agent above the opener hears once, who had it and since when; then the main agent", async t => {
  const f = await fixture(t, [lead({ obligations: [] })]);
  f.parents.set("docs-agent", "api-agent"); f.parents.set("api-agent", "lead-agent");
  await f.tick(); await f.tick();
  assert.deepEqual(f.sent.map(s => s.to), ["docs-agent"]);
  await f.tick(130_000); await f.tick(OWNER_QUIET_MS - 200_000);
  assert.deepEqual([(await f.get()).ownerRepairs!.map(r => r.state), f.sent.length, f.main.length], [["sent"], 1, 0], "not before the hour");
  await f.tick(200_000); await f.tick();
  assert.deepEqual([f.sent.map(s => s.to), f.main.length], [["docs-agent", "api-agent"], 0]);
  assert.match(f.sent[1]!.text, /nothing moved for an hour[\s\S]*with Docs agent \(agent docs-age\) since \d{4}-\d\d-\d\d \d\d:\d\d UTC, still open/);
  for (let i = 0; i < 5; i++) await f.tick();
  assert.deepEqual([f.sent.length, f.main.length], [2, 0], "once");
  // A new problem on that PR is the opener's again, though the first one is still open.
  await f.show({ conflict: true }); await f.tick(); await f.tick();
  assert.deepEqual(f.sent.map(s => s.to), ["docs-agent", "api-agent", "docs-agent"]);
  assert.match(f.sent[2]!.text, /Resolve merge conflicts/); assert.doesNotMatch(f.sent[2]!.text, /lint/);
  await f.show({ conflict: false }); await f.tick(130_000); await f.hour(); await f.tick();
  assert.equal(f.sent.length, 3); assert.equal(f.main.length, 1, "the agent above it didn't help either");
  assert.match(f.main[0]!, /with API agent \(agent api-agen\) since/);
});

test("the hour starts again with every turn or job of the agent, and with every change on the PR", async t => {
  const moves: [string, (f: Awaited<ReturnType<typeof fixture>>) => Promise<unknown>][] = [
    ["a turn or job", async f => { f.agents.set("docs-agent", { title: null, busy: true, moving: true }); await f.tick(1_000); f.agents.set("docs-agent", { title: null, busy: false }); }],
    ["a review", f => f.show({ reviewDecision: "REVIEW_REQUIRED" })], ["its checks", f => f.show({ checksRunning: true })],
  ];
  for (const [name, move] of moves) {
    const f = await fixture(t, [lead()]);
    await f.tick(); await f.tick(); await f.tick(130_000); await f.tick(OWNER_QUIET_MS - 300_000);
    await move(f); await f.tick(130_000); await f.tick(OWNER_QUIET_MS - 300_000);
    assert.deepEqual([(await f.get()).ownerRepairs![0]!.state, f.main.length], ["sent", 0], name);
    await f.tick(300_000); await f.tick(); await f.tick();
    assert.deepEqual([(await f.get()).ownerRepairs![0]!.state, f.main.length], ["returned", 1], name);
  }
});

test("an opener that is archived is stood in for by the nearest live agent above it that has the task, else the main agent", async t => {
  const prs = [pr({ key: KEY, number: 40, registeredAgentId: "lead-agent", openedBy: "helper", snapshot: failing() })];
  for (const [name, patch, to] of [
    ["the agent above has the task", {}, "docs-agent"], ["it has none", { obligations: [] }, null], ["its task is over", { obligations: [task({ status: "done" })] }, null],
  ] as const) {
    const f = await fixture(t, [lead({ prs, ...patch } as Partial<Workspace>)]);
    // The one in between lives, but isn't on the task.
    f.parents.set("helper", "api-agent"); f.parents.set("api-agent", "docs-agent"); f.parents.set("docs-agent", "lead-agent");
    await f.tick(); await f.tick();
    assert.deepEqual([f.sent.map(s => s.to), f.main.length], to ? [[to], 0] : [[], 1], name);
  }
  const linked = await fixture(t, [lead({ prs, obligations: [task({ linked: [{ agentId: "helper", title: null, at: iso(clock) }] })] })]);
  await linked.tick(); await linked.tick();
  assert.deepEqual(linked.sent.map(s => s.to), ["docs-agent"], "linked to its task");
});

test("an opener whose own followed workspace repairs the PR doesn't get it a second time from here", async t => {
  const own = workspace({ id: "docs", mainAgentId: "docs-agent", enable_auto_sends: true, prs: [pr({ key: KEY, number: 40, registeredAgentId: "docs-agent", snapshot: failing() })] });
  const f = await fixture(t, [lead(), own], 5);
  await f.tick(); await f.tick();
  assert.deepEqual([(await f.get()).ownerRepairs, f.sent.length], [undefined, 0]);
});

test("fixed on GitHub: done, and nobody else hears of it", async t => {
  const f = await fixture(t, [lead()]);
  await f.tick(); await f.tick();
  await f.show({ failedChecks: [], head: "fixed" });
  await f.tick(130_000);
  assert.equal((await f.get()).ownerRepairs![0]!.state, "done");
  await f.tick();
  assert.deepEqual([f.sent.length, f.main.length], [1, 0]);
  assert.equal(liteHistory(await f.get()).ownerRepairs!.length, 0, "lists carry only the open ones");
});

test("still open an hour after its one try, with no agent above it: the main agent gets it, and the agent never twice", async t => {
  const f = await fixture(t, [lead()]);
  await f.tick(); await f.tick();
  f.agents.set("docs-agent", { title: "Docs agent", busy: true, moving: true });
  for (let i = 0; i < 5; i++) await f.tick(130_000);
  assert.equal((await f.get()).ownerRepairs![0]!.state, "sent", "its turn runs: it still has it");
  f.agents.set("docs-agent", { title: "Docs agent", busy: false });
  await f.hour();
  assert.equal((await f.get()).ownerRepairs![0]!.state, "returned");
  await f.tick();
  assert.deepEqual([f.sent.length, f.main.length], [1, 1]);
  // Another push, another failure: new work, so its own agent's again once the main agent is off that PR.
  await f.edit(w => { for (const b of w.batches) { b.state = "completed"; b.settledAt = iso(clock); } });
  await f.show({ head: "next", failedChecks: ["types"] });
  await f.tick(); await f.tick();
  assert.equal(f.sent.length, 2);
});

test("a try is judged on a GitHub read from after it, not the one before its push", async t => {
  const f = await fixture(t, [lead()]);
  await f.tick(); await f.tick();
  f.reading(false);
  await f.tick(130_000); await f.tick(130_000);
  assert.equal((await f.get()).ownerRepairs![0]!.triedAt, undefined, "GitHub wasn't read since");
  await f.tick(OWNER_READ_MAX_MS);
  assert.ok((await f.get()).ownerRepairs![0]!.triedAt, "but never forever");
});

test("no agent to take it: the main agent gets it at once, also when that happens later", async t => {
  for (const [name, a] of [["archived, gone or unused", null], ["unknown", new Error("unreachable")]] as const) {
    const f = await fixture(t, [lead()]);
    f.agents.set("docs-agent", a);
    await f.tick(); await f.tick();
    assert.deepEqual([f.sent.length, f.main.length], [0, 1], name);
  }
  const queued = await fixture(t, [lead()]);
  await queued.tick(); queued.agents.set("docs-agent", null); await queued.tick(); await queued.tick();
  assert.deepEqual([queued.sent.length, queued.main.length], [0, 1], "archived before it went");
  const sent = await fixture(t, [lead()]);
  await sent.tick(); await sent.tick();
  sent.agents.set("docs-agent", { title: null, busy: true }); await sent.tick(1000);
  sent.agents.set("docs-agent", new Error("unreachable")); await sent.tick(1000);
  assert.equal((await sent.get()).ownerRepairs![0]!.state, "sent", "unknown is not gone");
  sent.agents.set("docs-agent", null); await sent.tick(1000);
  assert.equal((await sent.get()).ownerRepairs![0]!.state, "returned", "archived: at once, no idle wait");
  await sent.tick(); await sent.tick();
  assert.deepEqual([sent.sent.length, sent.main.length], [1, 1], "archived with it");
});

test("a busy agent's repair waits for it however long its turn takes, and the main agent isn't told meanwhile", async t => {
  const f = await fixture(t, [lead()]);
  f.agents.set("docs-agent", { title: null, busy: true, turn: true, moving: true });
  for (let i = 0; i < 6; i++) await f.tick(i % 2 ? IN_PROGRESS_MAX_MS : undefined);
  assert.deepEqual([f.sent.length, f.main.length], [0, 0]);
  f.agents.set("docs-agent", { title: null, busy: false });
  await f.tick();
  assert.equal(f.sent.length, 1);
});

test("only Auto-send's own sends move: off, held, backlog, set aside or sent by the developer stays with the main agent", async t => {
  const condition = tasksFor(lead(), clock)[0]!;
  for (const [name, patch] of Object.entries<Partial<Workspace>>({
    off: { enable_auto_sends: false }, held: { hold: "Paused by you" }, manual: { manualTasks: [condition.key] },
    backlog: { autoSendsBaseline: { at: iso(clock - 9e6), keys: [`${condition.key}:${condition.fingerprint}`] } },
  })) {
    const f = await fixture(t, [lead(patch)]);
    await f.tick(); await f.tick();
    assert.deepEqual([(await f.get()).ownerRepairs, f.sent.length], [undefined, 0], name);
  }
  // Auto-send goes off while its message waits: the main agent's, for the developer's Send.
  const f = await fixture(t, [lead()]);
  await f.tick(); await f.edit(w => { w.enable_auto_sends = false; }); await f.tick();
  const w = await f.get();
  assert.deepEqual([w.ownerRepairs, w.batches.filter(b => b.state === "pending").length, f.sent.length], [undefined, 1, 0]);
  // The main agent already has a message about this PR.
  const main = await fixture(t, [lead({ batches: [{ ...w.batches.at(-1)!, state: "sent", sentAt: iso(clock), activityAt: iso(clock + 1e9), tasks: [{ ...condition, fingerprint: "older" }] }] })]);
  await main.tick(1000);
  assert.equal((await main.get()).ownerRepairs, undefined);
});

test("a send that fails for good, or finds the agent gone, passes to the main agent", async t => {
  const f = await fixture(t, [lead()], undefined, () => { throw new ConversationGone("docs-agent", "Conversation not found"); });
  await f.tick(); await f.tick();
  assert.equal((await f.get()).ownerRepairs![0]!.state, "returned");
  await f.tick(); await f.tick();
  assert.deepEqual([f.sent.length, f.main.length], [0, 1]);
});

test("a message the queue sent a moment before the record says so isn't lost, and one that vanished is", async () => {
  const { OwnerRepairs } = await import("../server/owner-repairs");
  const o = new OwnerRepairs({ snapshot: async () => ({ version: 1, workspaces: [] }) as never, mutate: async () => {}, agent: async () => null, held: () => false, wording: () => ({}), now: () => clock });
  let state: string | null = "sent";
  o.attachQueue({ register: () => {}, get: () => state ? { state } : undefined } as never);
  assert.equal(o.onQueue("lead", "r"), true);
  state = null;
  assert.equal(o.onQueue("lead", "r"), false);
});

test("a repair whose message is missing from the queue after a start: the chat says whether it went out, and the opener keeps its one try", async t => {
  // What a worker leaves that stopped before queue.json had the message, or whose file was lost.
  const before = await fixture(t, [lead()]); await before.tick(1000);
  const planned = (await before.get()).ownerRepairs![0]!, lost = () => lead({ ownerRepairs: [{ ...structuredClone(planned), state: "sending" as const }] });
  for (const there of [true, false]) {
    const asked: string[][] = [], f = await fixture(t, [lost()], undefined, undefined, (...a) => { asked.push(a.slice(0, 2) as string[]); return there; });
    await f.tick(); await f.tick(1000);
    assert.deepEqual(asked[0], ["docs-agent", `pr-repair-${planned.id}`]);
    assert.deepEqual([f.sent.map(s => s.to), f.main.length], [there ? [] : ["docs-agent"], 0]);
    const all = (await f.get()).ownerRepairs!;
    assert.deepEqual(all.map(r => [r.agentId, r.state]), [["docs-agent", "sent"]]);
    await f.tick(); assert.equal(f.sent.length + f.main.length, there ? 0 : 1, "and once only");
  }
  // The chat can't be read now: it isn't given to anyone else meanwhile, and nobody hears that nothing moved.
  let reads: boolean | null = null;
  const f = await fixture(t, [lost()], undefined, undefined, () => reads);
  await f.tick(); await f.tick(); assert.deepEqual([f.sent.length, f.main.length, (await f.get()).ownerRepairs![0]!.state], [0, 0, "sending"]);
});

test("its agent isn't loaded and the message is missing: only this repair's own words in the chat say it arrived", async t => {
  const before = await fixture(t, [lead()]); await before.tick(1000);
  const planned = (await before.get()).ownerRepairs![0]!, root = await tempDir(t, "follow-repair-chat-"), chat = join(root, "chat.jsonl");
  const text = `Follow-up: your PR needs work.\n\n1. Fix required checks on example/app#40: lint\n\nFix it, push, and end your turn.`, other = text.replace("lint", "docs");
  const said = (ms: number, content: string) => JSON.stringify({ type: "user", timestamp: iso(clock + ms), message: { role: "user", content } });
  for (const [name, line, arrived] of [["an earlier repair about something else", said(5_000, other), false], ["the same words, two hours before", said(-7_200_000, text), false], ["its own", said(5_000, text), true]] as const) {
    await writeFile(chat, `${said(-9_000_000, "Rewrite the setup guide")}\n${line}\n${said(9_000, "later work")}\n`);
    const f = await fixture(t, [lead({ ownerRepairs: [{ ...structuredClone(planned), state: "sending", text }] })], undefined, undefined,
      (_agent, _id, since, marker, whole) => (whole ? messageInFile : markerInFile)(chat, Date.parse(since) - 60_000, marker));
    await f.tick(); await f.tick(1000);
    assert.deepEqual([f.sent.length, f.main.length, (await f.get()).ownerRepairs!.map(r => [r.state, r.text])], [arrived ? 0 : 1, 0, [["sent", undefined]]], name);
  }
});

test("a repair on its way keeps the words it goes with, as they are when it goes", async t => {
  const f = await fixture(t, [lead()], undefined, () => { throw new Error("socket closed"); }, () => null);
  await f.tick(); await f.show({ failedChecks: ["lint", "docs"] }); await f.tick(); await f.tick();
  const [r] = (await f.get()).ownerRepairs!;
  assert.equal(r!.state, "sending"); assert.match(r!.text!, /^Follow-up: your PR needs work\.[\s\S]*example\/app#40: lint, docs/);
});

test("nobody can say whether it arrived and its agent is gone for good: the next agent gets it, and its place is free", async t => {
  const before = await fixture(t, [lead()]); await before.tick(1000);
  const planned = (await before.get()).ownerRepairs![0]!;
  for (const [name, agent, next] of [["gone", null, 1], ["Paseo can't be asked", new Error("unreachable"), 0]] as const) {
    const f = await fixture(t, [lead({ ownerRepairs: [{ ...structuredClone(planned), state: "sending" }] })], undefined, undefined, () => null);
    f.agents.set("docs-agent", agent);
    // The queue asks again on its own ladder.
    await f.q.timers.fire(); await f.tick(); await f.tick(); await f.tick();
    assert.deepEqual([f.sent.length, f.main.length], [0, next], name);
    assert.deepEqual((await f.get()).ownerRepairs?.map(r => r.state), next ? undefined : ["sending"], name);
  }
});

test("it counts like every Auto-send: turns at once", async t => {
  const other = (id: string, agent: string) => lead({ id, mainAgentId: `${id}-main`, obligations: [task({ id: `${id}-task`, workingAgentId: agent })], prs: [pr({ key: `example/${id}#1`, repo: `example/${id}`, number: 1, registeredAgentId: agent, snapshot: failing() })] });
  const f = await fixture(t, [other("one", "docs-agent"), other("two", "api-agent")], 1);
  await f.tick(); await f.tick(); await f.tick(1000);
  assert.deepEqual(f.sent.map(s => s.to), ["docs-agent"]);
  // Its turn is over: the repair stays with it, and the next one may go.
  await f.tick(130_000); await f.tick(1000);
  assert.equal((await f.get("one")).ownerRepairs![0]!.state, "sent");
  assert.deepEqual(f.sent.map(s => s.to), ["docs-agent", "api-agent"]);
});

test("one agent per PR: while the main agent is on it, what is new there is the main agent's", async t => {
  const f = await fixture(t, [lead()]);
  await f.tick(); await f.tick(); await f.hour(); await f.tick();
  assert.deepEqual([f.sent.length, f.main.length], [1, 1]);
  await f.show({ conflict: true }); f.mainWorks(true); for (let i = 0; i < 3; i++) await f.tick();
  assert.deepEqual([f.sent.length, (await f.get()).ownerRepairs!.length], [1, 1]);
  const w = await f.get();
  // The main agent said it is on that PR: a new condition there is its too, while that work runs.
  const main = await fixture(t, [lead({ prs: [pr({ key: KEY, number: 40, registeredAgentId: "docs-agent", snapshot: snapshot({ conflict: true }) })], batches: [{ ...w.batches[0]!, state: "completed", inProgress: true, sentAt: iso(clock - 60_000), settledAt: iso(clock), tasks: [{ ...w.batches[0]!.tasks[0]!, fingerprint: "older" }] }] })]);
  main.mainWorks(true); await main.tick(1000);
  assert.equal((await main.get()).ownerRepairs, undefined);
});

test("one agent per PR: the main agent's message leaves out a PR its own agent is on, and another agent waits too", async t => {
  const f = await fixture(t, [lead()]);
  await f.tick(); await f.tick();
  f.agents.set("docs-agent", { title: "Docs agent", busy: true, turn: true, moving: true });
  // A backlog conflict is the main agent's (the developer's Send): not while the agent is on that PR.
  await f.show({ conflict: true });
  const conflict = tasksFor(await f.get(), clock).find(x => x.kind === "conflict")!;
  await f.edit(w => { w.autoSendsBaseline = { at: iso(clock - 9e6), keys: [`${conflict.key}:${conflict.fingerprint}`] }; });
  await f.tick();
  assert.equal((await f.get()).batches.filter(b => b.state === "pending").length, 0);
  // Another agent turns out to have opened it: that one gets nothing about it yet.
  await f.edit(w => { delete w.autoSendsBaseline; w.prs[0]!.openedBy = "api-agent"; });
  await f.tick(); await f.tick();
  assert.deepEqual([f.sent.length, (await f.get()).ownerRepairs!.map(r => r.agentId)], [1, ["docs-agent"]]);
  // A repair the developer keeps stays listed as theirs.
  await f.edit(w => { w.manualTasks = [conflict.key]; }); await f.tick(1000);
  assert.deepEqual((await f.get()).heldTasks!.map(h => h.held), ["manual"]);
});

const BLOCKED: Partial<Snapshot> = { queue: { kind: "label", label: "merge", check: "acme-queue", needsYou: "merge-blocked", from: "setting" }, labels: ["merge", "merge-blocked"], queueCheck: { title: "Failed in batch 7", url: null } };
const QUEUE = `queue:${KEY}`;
const relabelled = (ms: number) => [{ kind: "labeled" as const, at: iso(ms), label: "merge-blocked", bot: true }];
const queueItems = (w: Workspace, now: number) => needsYou(w, now).filter(i => i.kind === "capped").map(i => i.title);

test("a PR its merge queue can't land goes to the agent that opened it, with the PR's other repairs, and nobody gets it twice", async t => {
  const f = await fixture(t, [lead({ obligations: [task({ opened: [KEY] })], prs: [pr({ key: KEY, number: 40, registeredAgentId: "lead-agent", snapshot: failing({ ...BLOCKED, conflict: true }) })] })]);
  await f.tick(); await f.tick();
  assert.deepEqual([f.sent.map(s => s.to), f.main.length], [["docs-agent"], 0]);
  assert.match(f.sent[0]!.text, /merge queue says "Failed in batch 7"/); assert.match(f.sent[0]!.text, /Resolve merge conflicts/);
  assert.equal(queueFixing(await f.get(), KEY, f.now()), true, "in Merging while it works");
  // It pushed: the rest is fixed, the label is still on, and the queue's line moves by itself. The queue gets its time.
  await f.show({ failedChecks: [], conflict: false, head: "h2", queueCheck: { title: "Testing in batch 8", url: null } });
  for (let i = 0; i < 5; i++) await f.tick();
  let w = await f.get();
  assert.equal(w.ownerRepairs![0]!.state, "returned"); assert.deepEqual(w.heldTasks ?? [], []); assert.equal(queueFixing(w, KEY, f.now()), true);
  assert.equal(queueFixing(liteHistory(w), KEY, f.now()), true, "the lists say the same");
  // Its time is over: the developer's, once, and no second message to anyone.
  for (let i = 0; i < 12; i++) await f.tick();
  w = await f.get();
  assert.deepEqual([f.sent.length, f.main.length], [1, 0]); assert.deepEqual(w.heldTasks!.map(h => [h.task.key, h.held]), [[QUEUE, "capped"]]);
  assert.deepEqual(queueItems(w, f.now()), ["The merge queue still can't merge #40"]); assert.equal(queueFixing(w, KEY, f.now()), false);
  assert.deepEqual(needsYou(liteHistory(w), f.now()).filter(i => i.kind === "capped"), needsYou(w, f.now()).filter(i => i.kind === "capped"), "the lists' item has the same words");
  // The developer's Retry sends it once more, to the main agent.
  await f.edit(w => { const h = w.heldTasks![0]!; w.taskRetries = { [conditionId(h.task)]: noProgressSends(w, h.task) }; });
  await f.tick(); await f.tick();
  assert.deepEqual([f.sent.length, f.main.length], [1, 1]);
});

test("a PR's queue puts its label on again after its own agent's try: the same line is the developer's at once, another one is new work for that agent", async t => {
  for (const [line, again] of [["Failed in batch 9", false], ["Needs a rebase", true]] as const) {
    const f = await fixture(t, [lead({ prs: [pr({ key: KEY, number: 40, registeredAgentId: "docs-agent", snapshot: snapshot(BLOCKED) })] })]);
    await f.tick(); await f.tick(); assert.equal(f.sent.length, 1);
    for (let i = 0; i < 4; i++) await f.tick();
    await f.show({ queueCheck: { title: line, url: null }, queueEvents: relabelled(f.now()) });
    await f.tick(); await f.tick(); await f.tick();
    assert.deepEqual([f.sent.length, f.main.length], [again ? 2 : 1, 0], line);
    assert.deepEqual(queueItems(await f.get(), f.now()).length, again ? 0 : 1, line);
  }
});

test("the main agent keeps what its queue says while it is on that PR, or its agent is gone", async t => {
  const f = await fixture(t, [lead()]);
  await f.tick(); await f.tick(); await f.hour(); await f.tick();
  assert.deepEqual([f.sent.length, f.main.length], [1, 1], "the checks went to its agent, then to the main agent");
  // The main agent is still on it: what the queue says is its too.
  f.mainWorks(true); await f.show(BLOCKED); for (let i = 0; i < 3; i++) await f.tick();
  assert.equal(f.sent.length, 1); assert.ok((await f.get()).batches.some(b => b.tasks.some(x => x.key === QUEUE)));
  // Its agent is gone before the message went: never a try, so the main agent gets the one there is.
  const gone = await fixture(t, [lead({ prs: [pr({ key: KEY, number: 40, registeredAgentId: "docs-agent", snapshot: snapshot(BLOCKED) })] })]);
  await gone.tick(); gone.agents.set("docs-agent", null); await gone.tick(); await gone.tick();
  assert.deepEqual([gone.sent.length, gone.main.length], [0, 1]);
});

/** What an agent that waits on the PR hears once the PR's merge queue can't land it: by message, and as the tool's own answer. */
async function heard(t: { after: (f: () => Promise<void>) => void }, workspaces: Workspace[], agentId: string, now = clock) {
  const dir = await tempDir(t, "follow-stuck-wait-"), texts: string[] = [];
  const watches = trackPersistence(dir, new CheckWatches(dir, { snapshot: async () => ({ workspaces }) as never, agent: async () => ({ status: "idle", archived: false, workspaceId: "lead" }), now: () => now }));
  watches.attachQueue({ enqueue: (i: { text: string }) => { texts.push(i.text); return i; }, register: () => undefined } as never);
  const watch = { id: "w1", agentId, workspaceId: "lead", prKey: KEY, url: "", createdAt: iso(now - 60_000), until: iso(now + 3_600_000), answering: false, runningHead: null, queued: "in" as const };
  const answer = (await watches.check(watch)).fire!; assert.equal(answer.kind, "queue-stuck");
  await writeFile(join(dir, WATCH_FILE), JSON.stringify({ version: 1, watches: [watch] }));
  await watches.evaluate();
  return { answer: answer.text, message: texts[0] ?? null };
}
const STUCK: Partial<Snapshot> = { ...BLOCKED, observedAt: iso(clock) };

test("a PR its merge queue can't land: an agent that waits on it is told who has the repair, and starts nothing", async t => {
  const FIX = /Fix what it says and push/, THEIRS = /main agent gets this repair, so don't start on it/;
  const prs = [pr({ key: KEY, number: 40, registeredAgentId: "docs-agent", snapshot: snapshot(STUCK) })];
  const task = tasksFor(lead({ prs }), clock).find(x => x.key === `queue:${KEY}`)!;
  const batch = (patch: Partial<Workspace["batches"][number]>) => ({ id: "b1", messageId: "m1", state: "pending", tasks: [task], createdAt: iso(clock - 5_000), sentAt: null, settledAt: null, recipientAgentId: null, attempts: 0, result: null, error: null, ...patch }) as Workspace["batches"][number];
  const cases: [string, Partial<Workspace>, RegExp][] = [
    ["it is queued for it", { batches: [batch({})] }, THEIRS],
    ["not queued yet, and it is this agent's own: it still has another repair", { ownerRepairs: [{ id: "r1", agentId: "docs-agent", title: "Docs agent", tasks: [{ ...task, key: `conflict:${KEY}`, kind: "conflict" }], state: "sent", createdAt: iso(clock - 9e4), sentAt: iso(clock - 8e4), activityAt: null, settledAt: null }] }, FIX],
    ["the main agent is on it", { batches: [batch({ state: "sent", sentAt: iso(clock - 5_000) })] }, THEIRS],
    ["the developer sent it with Auto-send off", { enable_auto_sends: false, batches: [batch({ state: "sent", sentAt: iso(clock - 5_000) })] }, THEIRS],
    ["Auto-send is off", { enable_auto_sends: false, batches: [batch({})] }, FIX],
    ["a hold", { hold: "Paused", batches: [batch({})] }, FIX],
    ["it was there when Auto-send went on", { autoSendsBaseline: { at: iso(clock), keys: [`${task.key}:${task.fingerprint}`] }, batches: [batch({})] }, FIX],
    ["the developer keeps it", { manualTasks: [task.key] }, FIX],
    ["the main agent just answered, and the queue tries again", { batches: [batch({ state: "completed", sentAt: iso(clock - 9e4), settledAt: iso(clock - 6e4) })] }, THEIRS],
    ["the main agent tried once: the developer is asked", { batches: [batch({ state: "completed", sentAt: iso(clock - 4e6), settledAt: iso(clock - 3e6) })] }, FIX],
  ];
  for (const [name, patch, says] of cases) {
    const h = await heard(t, [lead({ prs, ...patch })], "docs-agent");
    for (const text of [h.answer, h.message!]) { assert.match(text, says, name); assert.doesNotMatch(text, says === FIX ? THEIRS : FIX, name); assert.match(text, /leave its labels alone/); }
  }
  // The PR's own agent has it: said by name to everyone else, the main agent too, and its own wait says nothing more.
  const theirs = (patch: Partial<OwnerRepair> = {}) => ({ ownerRepairs: [{ id: "r1", agentId: "docs-agent", title: "Docs agent", tasks: [task], state: "queued" as const, createdAt: iso(clock), sentAt: null, activityAt: null, settledAt: null, ...patch }] });
  const DOCS = /Docs agent gets this repair, so don't start on it/, tried = theirs({ state: "returned", sentAt: iso(clock - 3e5), activityAt: iso(clock - 2e5), settledAt: iso(clock - 6e4) });
  for (const who of ["lead-agent", "api-agent"]) for (const patch of [theirs(), tried]) { const h = await heard(t, [lead({ prs, ...patch })], who); assert.match(h.answer, DOCS); assert.match(h.message!, DOCS); }
  assert.equal((await heard(t, [lead({ prs, ...theirs() })], "docs-agent")).message, null);
  assert.match((await heard(t, [lead({ prs })], "api-agent")).answer, /The PR's own agent gets this repair/);
  // The main agent itself, waiting: its own answer keeps the fix, and the repair is its one message.
  const own = await heard(t, [lead({ prs, batches: [batch({})] })], "lead-agent");
  assert.match(own.answer, FIX); assert.equal(own.message, null);
  // A coordinator's workspace repairs its PR: the main agent that waits on it leaves it alone too.
  const routed = { prRoutes: { [KEY]: { agentId: "pier-agent", workspaceId: "pier", title: "Pier" } } };
  const pier = (patch: Partial<Workspace>) => workspace({ id: "pier", mainAgentId: "pier-agent", enable_auto_sends: true, prs: [{ ...prs[0]!, registeredAgentId: "pier-agent" }], ...patch });
  assert.match((await heard(t, [lead({ prs, ...routed }), pier({})], "lead-agent")).message!, /Pier gets this repair, so don't start on it/);
  assert.match((await heard(t, [lead({ prs, ...routed }), pier({ enable_auto_sends: false })], "lead-agent")).message!, FIX);
});

test("a wait that nothing moves ends after an hour, one Paseo can't speak for after two; the agent's own turn never does", async t => {
  const f = await fixture(t, [lead()]);
  await f.tick(); await f.tick();
  f.agents.set("docs-agent", { title: null, busy: true, turn: true, moving: true });
  await f.tick(IN_PROGRESS_MAX_MS + 1_000); await f.tick();
  assert.deepEqual([(await f.get()).ownerRepairs![0]!.state, f.main.length], ["sent", 0], "its own turn still runs");
  f.agents.set("docs-agent", { title: null, busy: true, turn: true });
  await f.tick(OWNER_QUIET_MS + 1_000); await f.tick();
  assert.deepEqual([(await f.get()).ownerRepairs![0]!.state, f.main.length], ["returned", 1], "it waits for a permission");
  for (const [name, a, ms] of [["a permission prompt", { title: null, busy: true }, OWNER_QUIET_MS], ["Paseo can't say", new Error("unreachable"), IN_PROGRESS_MAX_MS]] as const) {
    const q = await fixture(t, [lead()]);
    await q.tick(); q.agents.set("docs-agent", { title: null, busy: true }); await q.tick(1000);
    if (a instanceof Error) { await q.edit(w => { w.ownerRepairs![0]!.state = "sent"; w.ownerRepairs![0]!.sentAt = iso(clock); }); q.agents.set("docs-agent", a); }
    await q.tick(ms - 200_000); assert.notEqual((await q.get()).ownerRepairs![0]!.state, "returned", name);
    await q.tick(400_000); await q.tick(); await q.tick();
    assert.deepEqual([(await q.get()).ownerRepairs![0]!.state, q.sent.length, q.main.length], ["returned", 0, 1], name);
  }
});

test("a job its turn left running is movement for two hours: then others hear, and Auto-send's turn is free", async t => {
  for (const busy of [false, true]) {
    const other = lead({ id: "two", mainAgentId: "two-main", obligations: [], prs: [pr({ key: "example/two#1", repo: "example/two", number: 1, registeredAgentId: "api-agent", snapshot: failing() })] });
    const f = await fixture(t, [lead(), other], 1);
    await f.tick(); await f.tick();
    assert.deepEqual(f.sent.map(s => s.to), ["docs-agent"]);
    f.agents.set("docs-agent", { title: null, busy: true, turn: true, moving: true }); await f.tick(3 * IN_PROGRESS_MAX_MS);
    f.agents.set("docs-agent", { title: null, busy, moving: true });
    await f.tick(1_000); await f.tick(IN_PROGRESS_MAX_MS - 60_000);
    assert.deepEqual([f.sent.length, (await f.get()).ownerRepairs![0]!.triedAt], [1, undefined], "a job may be the fix");
    await f.tick(200_000); await f.tick();
    assert.deepEqual(f.sent.map(s => s.to), ["docs-agent", "api-agent"]);
    await f.tick(OWNER_QUIET_MS); await f.tick(); await f.tick();
    assert.equal((await f.get()).ownerRepairs![0]!.state, "returned"); assert.equal((await f.get()).batches.length, 1);
  }
});

test("after a change of main agent the new one gets the repairs of the PRs the old one opened or registered", async t => {
  for (const by of [{ openedBy: "old-lead" }, { registeredAgentId: "old-lead" }]) {
    const f = await fixture(t, [lead({ mainAgentId: "old-lead", obligations: [], prs: [pr({ key: KEY, number: 40, snapshot: failing(), ...by })] })]);
    f.agents.set("old-lead", { title: "Old lead", busy: false });
    await f.edit(w => setMainAgent(w, "new-lead", "developer", f.now()));
    for (let i = 0; i < 3; i++) await f.tick();
    const w = await f.get();
    assert.deepEqual([f.sent.length, f.main.length, w.batches.map(b => b.recipientAgentId ?? w.mainAgentId)], [0, 1, ["new-lead"]]);
  }
});

test("two agents that get free before the same pass: only one gets a repair of one PR", async t => {
  const f = await fixture(t, [lead({ obligations: [] })]);
  f.parents.set("docs-agent", "api-agent"); f.parents.set("api-agent", "lead-agent");
  await f.tick(); await f.tick();
  f.agents.set("api-agent", { title: null, busy: true });
  await f.tick(130_000); await f.tick(OWNER_QUIET_MS); await f.tick(1_000);
  f.agents.set("docs-agent", { title: null, busy: true });
  await f.show({ conflict: true }); await f.tick(); await f.tick();
  assert.deepEqual((await f.get()).ownerRepairs!.filter(r => r.state === "queued").map(r => r.agentId), ["api-agent", "docs-agent"]);
  for (const id of ["api-agent", "docs-agent"]) f.agents.set(id, { title: null, busy: false });
  await f.tick(5_000);
  assert.deepEqual(f.sent.map(s => s.to), ["docs-agent", "api-agent"]);
});

test("a queued repair keeps its place, and since when it waits, while its agent can't be read", async t => {
  const f = await fixture(t, [lead({ obligations: [] })]), busy = { title: null, busy: true, turn: true, moving: true };
  f.agents.set("docs-agent", busy); await f.tick(); await f.tick();
  const [before] = (await f.get()).ownerRepairs!;
  f.agents.set("docs-agent", new Error("no answer")); await f.tick(); await f.tick();
  f.agents.set("docs-agent", busy); await f.tick();
  const now = (await f.get()).ownerRepairs!;
  assert.deepEqual([now.length, now[0]!.id, now[0]!.createdAt, f.main.length], [1, before!.id, before!.createdAt, 0]);
  // Fixed meanwhile: nothing left to wait for.
  f.agents.set("docs-agent", new Error("no answer")); await f.show({ failedChecks: [] }); await f.tick();
  assert.equal((await f.get()).ownerRepairs, undefined);
});

test("a message still waiting on the queue is taken back at that end, and never goes later", async t => {
  const f = await fixture(t, [lead()]);
  await f.tick();
  // Free on the pass, busy when the message goes: it waits on the queue.
  let reads = 0; const get = f.agents.get.bind(f.agents);
  f.agents.get = ((id: string) => id === "docs-agent" && ++reads === 1 ? { title: null, busy: false } : { title: null, busy: true }) as never;
  await f.tick();
  assert.deepEqual([(await f.get()).ownerRepairs![0]!.state, f.sent.length], ["sending", 0]);
  await f.tick(OWNER_QUIET_MS + 1_000);
  assert.equal((await f.get()).ownerRepairs![0]!.state, "returned");
  f.agents.get = get;
  const { queue } = f.q, id = `pr-repair:lead:${(await f.get()).ownerRepairs![0]!.id}`;
  assert.equal(queue.get(id)!.state, "queued");
  await queue.retry(id);
  for (let i = 0; i < 4; i++) await f.tick(400_000);
  assert.equal(queue.get(id)!.state, "cancelled");
  assert.deepEqual([f.sent.length, (await f.get()).ownerRepairs![0]!.state], [0, "returned"]);
  assert.ok(f.main.length >= 1);
});

test("once its repair is out, an agent that waits for a rerun hears that it failed again", async t => {
  const f = await fixture(t, [lead()]);
  await f.tick(); const before = iso(clock + 1_000); await f.tick();
  const w = await f.get();
  assert.equal(w.ownerRepairs![0]!.state, "sent");
  assert.equal(coveredByRepair(w, "docs-agent", KEY, before), true, "it waited before the repair told it");
  assert.equal(coveredByRepair(w, "docs-agent", KEY, iso(Date.parse(w.ownerRepairs![0]!.sentAt!) + 1_000)), false);
  assert.match(f.sent[0]!.text, /What stays open with nothing moving for an hour goes to the agent above you, or the main agent/);
});

test("a-repair-goes-to-the-prs-agent: the PR's page names the agent a repair is with, and the main agent's stays short", () => {
  assert.deepEqual([false, true].map(sent => repairState(sent, { title: "Billing fix" })), ["Queued for Billing fix", "Sent to Billing fix"]);
  assert.equal(repairState(false, { title: " " }), "Queued for the PR's own agent");
  assert.deepEqual([false, true].map(sent => repairState(sent, null)), ["Queued", "Sent"]);
});

// ---------- found in review, 2026-12-24 ----------
const repair = (patch: Partial<OwnerRepair> = {}): OwnerRepair => ({ id: "r1", agentId: "docs-agent", title: "Docs agent", tasks: [tasksFor(lead(), clock)[0]!], state: "queued", createdAt: iso(clock), sentAt: null, activityAt: null, settledAt: null, ...patch });
const plan = (w: Workspace, o: Partial<Parameters<typeof planOwnerRepairs>[3]> = {}) => {
  let n = 0;
  planOwnerRepairs(w, tasksFor({ ...w, ownerRepairs: undefined }, clock), { "docs-agent": { title: "Docs agent", busy: false } }, { now: clock, held: false, onQueue: () => true, unsent: () => false, delivered: () => null, mainQueued: () => false, id: () => `new${++n}`, ...o });
  return w.ownerRepairs ?? [];
};

test("a condition the agent said only a person can move is never given to the PR's agent, also when that send was never confirmed", () => {
  const batch = { id: "b1", messageId: "m1", state: "completed", humanOnly: true, tasks: repair().tasks, createdAt: iso(clock), sentAt: null, settledAt: iso(clock), recipientAgentId: null, attempts: 1, result: "" } as unknown as Workspace["batches"][number];
  assert.deepEqual(plan(lead({ batches: [batch] })), []);
  assert.equal(plan(lead()).length, 1);
});

test("two archived openers with one agent above them: each PR's repair goes, one after the other, and none is taken back", async t => {
  const prs = [[40, "helper"], [41, "carver"]].map(([n, by]) => pr({ key: `example/app#${n}`, number: n as number, registeredAgentId: "lead-agent", openedBy: by as string, snapshot: failing() }));
  const f = await fixture(t, [lead({ prs })], 5);
  for (const id of ["helper", "carver"]) { f.agents.set(id, null); f.parents.set(id, "docs-agent"); }
  f.parents.set("docs-agent", "lead-agent");
  await f.tick(); await f.tick();
  assert.deepEqual((await f.get()).ownerRepairs!.map(r => [r.agentId, r.opener, r.tasks.map(t => t.target)]), [["docs-agent", "helper", [KEY]], ["docs-agent", "carver", [MINE]]]);
  assert.equal(f.sent.length, 1);
  await f.show({ failedChecks: [] }); await f.tick(130_000); await f.tick();
  assert.deepEqual([f.sent.map(s => s.to), f.main.length], [["docs-agent", "docs-agent"], 0]);
  assert.match(f.sent[1]!.text, /#41/);
});

test("an update takes back no repair that was on its way: the older version gave a helper's PR to the agent of its task", () => {
  const w = () => lead({ prs: [pr({ key: KEY, number: 40, registeredAgentId: "helper", snapshot: failing() })], obligations: [task({ linked: [{ agentId: "helper", title: null, at: iso(clock) }] })] });
  const before = lead({ ...w(), ownerRepairs: [repair({ state: "sending" })] });
  assert.equal(ownerMoved(before, before.ownerRepairs![0]!), false, "before the first pass");
  const [r, ...more] = plan(before, { unsent: () => true });
  assert.deepEqual([r!.id, r!.state, more], ["r1", "sending", []]); assert.equal(ownerMoved(before, r!), false, "and after it");
  before.prs[0]!.openedBy = "stranger"; assert.equal(ownerMoved(before, r!), true, "a PR of somebody else's still moves on");
  const now = lead({ ...w(), ownerRepairs: [repair({ state: "sending", print: "x" })] });
  assert.equal(ownerMoved(now, now.ownerRepairs![0]!), true, "this version's own say who opened it");
});

test("an agent that works on its repair again has the PR to itself again", () => {
  const w = lead({ ownerRepairs: [repair({ state: "sent", sentAt: iso(clock - 30 * 60_000), triedAt: iso(clock - 10 * 60_000) })] });
  planOwnerRepairs(w, tasksFor({ ...w, ownerRepairs: undefined }, clock), { "docs-agent": { title: null, busy: true, turn: true, moving: true } }, { now: clock, held: false, onQueue: () => true, unsent: () => false, delivered: () => null, mainQueued: () => false, id: () => "new" });
  assert.equal(w.ownerRepairs![0]!.triedAt, undefined);
  w.ownerRepairs!.push(repair({ id: "r2", agentId: "api-agent", createdAt: iso(clock - 60 * 60_000) }));
  assert.deepEqual(dueOwnerRepairs(w, { "api-agent": { title: null, busy: false } }, clock), []);
});

test("a try stays on record while what it tried is still open, however many came after it", () => {
  const later = Array.from({ length: OWNER_REPAIRS_KEPT + 5 }, (_, i) => repair({ id: `later${i}`, state: "done", settledAt: iso(clock), tasks: [{ ...repair().tasks[0]!, fingerprint: `old${i}` }] }));
  const kept = plan(lead({ ownerRepairs: [repair({ state: "returned", sentAt: iso(clock - 9e6), settledAt: iso(clock - 8e6) }), ...later] }));
  assert.equal(kept[0]!.id, "r1"); assert.equal(kept.some(r => r.state === "queued"), false, "never a second try");
  assert.equal(kept.length, OWNER_REPAIRS_KEPT + 1, "the rest are still capped");
});

test("a repair the queue delivered before a crash saved its record is out, not stuck on its way", () => {
  const [r] = plan(lead({ ownerRepairs: [repair({ state: "sending" })] }), { delivered: () => iso(clock - 30_000) });
  assert.deepEqual([r!.state, r!.sentAt], ["sent", iso(clock - 30_000)]);
});

test("a repair on its way holds its place in the hour's pace, once", () => {
  assert.equal(autoSentLastHour([lead({ ownerRepairs: [repair({ state: "sending" })] })], clock), 1);
  assert.equal(autoSentLastHour([lead({ ownerRepairs: [repair({ state: "sent", sentAt: iso(clock) })] })], clock), 1);
  assert.equal(autoSentLastHour([lead({ ownerRepairs: [repair()] })], clock), 0);
});

/** The queue's own next try at the first repair's message, now. */
const nextTry = async (f: Awaited<ReturnType<typeof fixture>>) => { await f.q.queue.retry(`pr-repair:lead:${(await f.get()).ownerRepairs![0]!.id}`); await f.q.queue.idle(); };

test("a send that never arrived goes again only once the agent's own turn is over", async t => {
  let fail = true;
  const f = await fixture(t, [lead()], undefined, () => { if (fail) throw new Error("socket closed"); });
  f.q.courier.arrived = async () => false;
  await f.tick(); await f.tick();
  assert.equal((await f.get()).ownerRepairs![0]!.state, "sending");
  fail = false; f.agents.set("docs-agent", { title: null, busy: true, turn: true });
  await nextTry(f); await nextTry(f);
  assert.equal(f.sent.length, 0, "never into its running turn");
  f.agents.set("docs-agent", { title: null, busy: false });
  await nextTry(f);
  assert.equal(f.sent.length, 1);
});

test("the agent is read anew right before its repair goes: a job that started since the last list holds it", async t => {
  const f = await fixture(t, [lead()]), asked: (boolean | undefined)[] = [];
  const read = f.engine["gateway"].repairAgent!;
  f.engine["gateway"].repairAgent = async (id, o) => { asked.push(o?.fresh); return o?.fresh ? { title: null, busy: true } : read(id); };
  await f.tick(); await f.tick(); await f.tick();
  assert.ok(asked.includes(true)); assert.equal(f.sent.length, 0);
});

test("a queued repair of the PR's agent has a row with its Auto-send switch, and switching it off keeps it from going", async t => {
  const f = await fixture(t, [lead()]);
  await f.tick();
  const [row] = repairRows(await f.get()).open;
  assert.deepEqual([row!.state, row!.text, row!.to], ["queued", "Queued", "Docs agent"]);
  // Free on the pass, busy when the message goes: it waits on the queue, and the switch still counts.
  f.agents.set("docs-agent", { title: "Docs agent", busy: false });
  let reads = 0; const get = f.agents.get.bind(f.agents);
  f.agents.get = ((id: string) => ++reads === 1 ? get(id) : { title: null, busy: true }) as never;
  await f.tick(); assert.equal((await f.get()).ownerRepairs![0]!.state, "sending");
  await f.edit(w => { w.manualTasks = [row!.task.key]; }); f.agents.get = get;
  await nextTry(f); await f.tick(); await f.tick();
  assert.deepEqual([f.sent.length, f.main.length], [0, 0]);
  assert.deepEqual(repairRows(await f.get()).open.map(r => r.state), ["manual"]);
  await f.edit(w => { w.manualTasks = []; });
  for (let i = 0; i < 3; i++) await f.tick();
  assert.equal(f.sent.length, 1, "switched on again: its agent's");
});

test("a queued repair of the PR's agent says since when it waits and what holds it; one that is out says when it went", () => {
  const at = (ownerRepairs: OwnerRepair[], now: number, held = false) => sendingOf(lead({ ownerRepairs }), now, { held })!;
  const fresh = at([repair()], clock + 1_000), waits = at([repair()], clock + 600_000), held = at([repair()], clock + 600_000, true);
  assert.equal(fresh.since ?? null, null); assert.equal(waits.since, iso(clock)); assert.match(waits.line, /queued for Docs agent, waiting since/);
  assert.match(held.why, /auto-sends resume/);
  assert.equal(at([repair({ state: "sent", sentAt: iso(clock), activityAt: iso(clock + 900_000) })], clock + 960_000).when, iso(clock));
  const words = (now: number, hold: string | null) => JSON.stringify(overviewWaits(lead({ ownerRepairs: [repair()] }), now, { hold }));
  assert.match(words(clock + 1_000, null), /repair queued for Docs agent, goes when it is free/);
  assert.match(words(clock + 600_000, "Auto-sends are paused"), /repair queued for Docs agent, waiting since [^,]+, next when auto-sends resume/);
});

test("wait_for_checks names the agent that has the repair now, not the one from before it looked", async () => {
  const w = lead(); const watch = { id: "w1", prKey: KEY };
  const deps = { state: async () => ({ workspaces: [w] }) as never, nudge: async () => { workspaces = [lead({ ownerRepairs: [repair({ state: "sent", sentAt: iso(clock) })] })]; }, hostVersion: async () => "0.17.1", readMs: 50,
    watches: { add: async () => watch, answered: async () => undefined, check: async () => ({ fire: { kind: "failed", text: "Checks failed." }, next: null }) } as never };
  let workspaces = [w]; deps.state = async () => ({ workspaces }) as never;
  assert.match((await waitForChecksAnswer({ agentId: "lead-agent", prs: ["#40"] }, deps)).text, /Docs agent/);
});
