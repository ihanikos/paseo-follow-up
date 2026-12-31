import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { testQueue } from "./support/queue";
import { CheckWatches, WATCH_FILE, type WatchAgent } from "../server/check-watches";
import { ConversationGone } from "../server/delivery";
import { tellMeWhenAnswer } from "../server/tell-me-when";
import { approvalOf, judgePr, tellLimitMs, type TellablePr } from "../shared/tell-me";
import { dueForRead } from "../shared/poll";
import { callableTools, resolveAction, toolList, withOverseer } from "../server/mcp.mjs";
import { attachableTools, availableTools } from "../server/native-tools";
import { nativeRecord, openedWithOldNames } from "../server/session-tools";
import { pollNudge } from "../shared/agent-text.mjs";
import { parsePr } from "../server/github";

process.env.FOLLOW_UP_HOOK_IMPORT = "1";
// @ts-expect-error plain JS hook, generated into hook-source.ts
const hook = await import("../server/agent-hook.mjs") as { pollsGithub: (tool: string, input: unknown) => boolean; pollFor: (input: unknown) => Parameters<typeof pollNudge>[0] };

const T0 = Date.parse("2027-02-03T10:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();
type Snap = NonNullable<TellablePr["snapshot"]>;
const HEAD = "a1b2c3d400";
const pr = (number: number, s: Partial<Snap> = {}): TellablePr => ({ key: `example/app#${number}`, repo: "example/app", number, error: null,
  snapshot: { url: `https://github.com/example/app/pull/${number}`, state: "OPEN", head: HEAD, conflict: false, complete: true, observedAt: iso(T0 + MIN), failedChecks: [], otherFailedChecks: [], checksPending: false, checksRunning: false, reviewDecision: "REVIEW_REQUIRED", ...s } });
const space = (id: string, main: string, prs: TellablePr[], over: Record<string, unknown> = {}) => ({ id, title: `The ${id} work`, mainAgentId: main, contributorAgentIds: [], enable_tracking: true, archived: false, enable_auto_sends: false, batches: [], prs, ...over });

/** The store, the real queue and the tool, over a state the test moves by hand. */
async function rig(t: Parameters<typeof tempDir>[0], workspaces: ReturnType<typeof space>[], o: { agent?: (id: string) => WatchAgent; readAt?: (key: string) => number | null } = {}) {
  const directory = await tempDir(t, "tell-");
  const clock = { now: T0 }; const state = { workspaces };
  const agents: Record<string, WatchAgent> = {};
  const make = () => trackPersistence(directory, new CheckWatches(directory, { snapshot: async () => state as never, agent: async id => agents[id] ?? o.agent?.(id) ?? { status: "idle", archived: false, workspaceId: "own" }, quietSince: () => T0 - HOUR, readAt: o.readAt, outside: { pr: key => ({ ...pr(Number(key.split("#")[1])), key, snapshot: null }) as never, branch: () => ({ prs: null, unread: false }), look: async () => {}, read: async () => {} }, now: () => clock.now }));
  const store = make();
  const q = await testQueue(directory); store.attachQueue(q.queue); q.queue.start();
  (t as { after(f: () => void): void }).after(() => q.queue.stop());
  const nudged: string[] = [];
  const ask = (agentId: string, input: Omit<Parameters<typeof tellMeWhenAnswer>[0], "agentId">, watches = store) => tellMeWhenAnswer({ agentId, ...input }, { state: async () => state as never, watches, nudge: async id => { nudged.push(id); }, hostVersion: async () => "0.21.5", readMs: 1_000 });
  /** A pass at this time: what the agents were sent since the last one. */
  const pass = async (at: number, ids?: string[]) => {
    clock.now = at; const before = q.delivered.length;
    for (let i = 0; i < 3; i++) { await store.evaluate(ids && new Set(ids)); await q.queue.idle(); }
    return q.delivered.slice(before).map(d => ({ to: d.target.recipients[0], text: d.text }));
  };
  return { directory, clock, state, agents, store, make, q, ask, pass, nudged };
}
const snap = (p: TellablePr) => p.snapshot!;

test("two approvals make one message with who, which commit and the note", async t => {
  const a = pr(41), b = pr(42);
  const r = await rig(t, [space("own", "docs", [a, b])]);
  const reply = await r.ask("docs", { about: ["#41", "example/app#42"], events: ["approved"], minutes: 240, note: "merge both, then tell Dana" });
  assert.deepEqual(reply.waiting, ["example/app#41", "example/app#42"]);
  assert.match(reply.text, /one message when all of them are approved, at once if something goes wrong, or after 4 hours/);
  Object.assign(snap(a), { reviewDecision: "APPROVED", approvedBy: [{ by: "dana", commit: HEAD }], observedAt: iso(T0 + 2 * MIN) });
  assert.deepEqual(await r.pass(T0 + 2 * MIN), [], "one of two: nothing yet");
  Object.assign(snap(b), { reviewDecision: "APPROVED", approvedBy: [{ by: "lee", commit: "0ld0ld0ld" }], observedAt: iso(T0 + 3 * MIN) });
  const sent = await r.pass(T0 + 3 * MIN);
  assert.deepEqual(sent, [{ to: "docs", text: ["Follow-up: all of it happened.", "- example/app#41: approved by dana on a1b2c3d, its current commit.", "- example/app#42: approved by lee on 0ld0ld0, an earlier commit (it is at a1b2c3d now).", "You wanted to: merge both, then tell Dana"].join("\n") }]);
  assert.deepEqual(await r.pass(T0 + 4 * MIN), [], "once");
  assert.deepEqual(await r.store.listTells(), []);
});

test("what is already so is answered in the reply, and nothing is watched", async t => {
  const r = await rig(t, [space("own", "docs", [pr(41, { state: "MERGED" })])]);
  const reply = await r.ask("docs", { about: ["41"], events: ["approved", "merged"], note: "close the task" });
  assert.equal(reply.text, "Follow-up: example/app#41: merged.\nYou wanted to: close the task");
  assert.deepEqual([reply.waiting, reply.done.map(d => d.result), await r.store.listTells()], [[], ["merged"], []]);
});

test("the wait, its note and its limit survive a restart, and the limit says where each PR stands", async t => {
  const a = pr(41, { reviewDecision: "APPROVED", approvedBy: [{ by: "dana" }] });
  const r = await rig(t, [space("own", "docs", [a, pr(42)])]);
  await r.ask("docs", { about: ["41", "42"], events: ["approved"], minutes: 60, note: "merge both" });
  await r.store.flush();
  const again = r.make(); again.attachQueue(r.q.queue);
  r.clock.now = T0 + HOUR; await again.evaluate(new Set(["another"])); await r.q.queue.idle();
  assert.deepEqual(r.q.delivered.map(d => d.text), [["Follow-up: 1 hour passed, so the wait is over.", "- example/app#41: approved by dana.", "- example/app#42: not approved yet.", "You wanted to: merge both", "Nothing is watched any more; call tell_me_when again to keep waiting."].join("\n")], "never silence, also when no pass reads that workspace");
});

test("a problem ends the wait at once, unless it was there when the agent asked", async t => {
  const a = pr(41, { conflict: true });
  const r = await rig(t, [space("own", "docs", [a])]);
  const reply = await r.ask("docs", { about: ["41"], events: ["merged"] });
  assert.match(reply.text, /There already, so it doesn't end the wait: example\/app#41: it has a merge conflict/);
  assert.deepEqual(await r.pass(T0 + 2 * MIN), []);
  Object.assign(snap(a), { conflict: false, failedChecks: ["build"], observedAt: iso(T0 + 3 * MIN) });
  const [sent] = await r.pass(T0 + 3 * MIN);
  assert.match(sent!.text, /^Follow-up: example\/app#41: 1 check failed on a1b2c3d: build\. Details: https:\S+\/checks\.\nNothing is watched any more; call tell_me_when again/);
});

test("a failure that was there may lose checks, on a new commit too; another one ends the wait", async t => {
  const a = pr(41, { failedChecks: ["docs", "lint, all"] });
  const r = await rig(t, [space("own", "docs", [a])]);
  assert.match((await r.ask("docs", { about: ["41"], events: ["merged"] })).text, /There already, so it doesn't end the wait: example\/app#41: 2 checks failed/);
  Object.assign(snap(a), { failedChecks: ["lint, all"], observedAt: iso(T0 + 2 * MIN) });
  assert.deepEqual(await r.pass(T0 + 2 * MIN), [], "docs passes now");
  Object.assign(snap(a), { head: "b2b2b2b200", observedAt: iso(T0 + 3 * MIN) });
  assert.deepEqual(await r.pass(T0 + 3 * MIN), [], "still that one, on the next commit");
  Object.assign(snap(a), { failedChecks: ["build", "lint, all"], observedAt: iso(T0 + 4 * MIN) });
  assert.match((await r.pass(T0 + 4 * MIN))[0]!.text, /2 checks failed on b2b2b2b: build, lint, all/);
});

test("a queue that got going again and is stuck once more is news, a repair for the first time or not", () => {
  const queue = { kind: "label", label: "merge", check: "acme-queue", needsYou: "merge-blocked", from: "setting" };
  const at = (labels: string[], min: number) => ({ ...pr(41, { reviewDecision: "APPROVED", observedAt: iso(T0 + min * MIN) }), snapshot: { ...snap(pr(41, { reviewDecision: "APPROVED", observedAt: iso(T0 + min * MIN) })), queue, labels } }) as unknown as TellablePr;
  const tell = { events: ["merged" as const], createdAt: iso(T0) };
  let p: Parameters<typeof judgePr>[1] = { prKey: "example/app#41", workspaceId: "own", url: "", runningHead: null, known: [] };
  const look = (labels: string[], min: number, repair = false) => { const j = judgePr(tell, p, at(labels, min), { now: T0 + min * MIN, covered: () => repair }); p = j.next; return j.answer.kind; };
  assert.equal(look(["merge"], 1), "waiting"); assert.equal(look(["merge", "merge-blocked"], 2, true), "waiting", "its repair says it");
  assert.equal(look(["merge", "merge-blocked"], 3), "waiting", "the same blockage");
  assert.equal(look(["merge"], 4), "waiting"); assert.equal(look(["merge", "merge-blocked"], 5), "queue-stuck");
});

test("changes requested end a wait for an approval, never one for checks", async t => {
  const a = pr(41, { checksRunning: true, checksPending: true });
  const r = await rig(t, [space("own", "docs", [a])]);
  await r.ask("docs", { about: ["41"], events: ["approved"] }); await r.ask("docs", { about: ["41"] });
  Object.assign(snap(a), { reviewDecision: "CHANGES_REQUESTED", changesRequested: { at: iso(T0 + MIN), commit: HEAD, by: "lee" } });
  const sent = await r.pass(T0 + 2 * MIN);
  assert.equal(sent.length, 1); assert.match(sent[0]!.text, /changes requested by lee on a1b2c3d\./);
  assert.deepEqual((await r.store.listTells()).map(x => x.events), [["checks"]], "both waits stood side by side");
});

test("another workspace's PR: the agent that asked is told, and that its fix is theirs", async t => {
  const a = pr(41);
  const r = await rig(t, [space("own", "docs", []), space("theirs", "builder", [a])]);
  for (const who of ["docs", "assistant"]) assert.deepEqual((await r.ask(who, { about: ["https://github.com/example/app/pull/41"], events: ["merged"] })).waiting, ["example/app#41"]);
  assert.deepEqual([...new Set(r.nudged)], ["theirs"]);
  assert.deepEqual([...r.store.awaited()], ["example/app#41"], "read even while nothing runs there");
  Object.assign(snap(a), { failedChecks: ["build"] });
  const sent = await r.pass(T0 + 2 * MIN, ["theirs"]);
  assert.deepEqual(sent.map(s => s.to).sort(), ["assistant", "docs"], "each agent that asked");
  for (const s of sent) assert.match(s.text, /It is the workspace "The theirs work"'s PR, so its fix is theirs\./);
});

test("a repair the agent gets anyway isn't said twice, and the wait goes on", async t => {
  const a = pr(41, { checksRunning: true, checksPending: true });
  const own = space("own", "docs", [a], { enable_auto_sends: true, batches: [{ state: "pending", tasks: [{ kind: "checks", target: "example/app#41" }] }] });
  const r = await rig(t, [own]);
  await r.ask("docs", { about: ["41"], note: "merge it" });
  Object.assign(snap(a), { failedChecks: ["build"], checksRunning: false, checksPending: false });
  assert.deepEqual(await r.pass(T0 + 2 * MIN), []);
  Object.assign(own, { batches: [] });
  assert.deepEqual(await r.pass(T0 + 3 * MIN), [], "still the failure it knows");
  Object.assign(snap(a), { failedChecks: [], head: "b2b2b2b2", checksRunning: true, checksPending: true, observedAt: iso(T0 + 4 * MIN) });
  await r.pass(T0 + 4 * MIN);
  Object.assign(snap(a), { checksRunning: false, checksPending: false, observedAt: iso(T0 + 5 * MIN) });
  assert.deepEqual((await r.pass(T0 + 5 * MIN)).map(s => s.text), ["Follow-up: example/app#41: all checks passed on b2b2b2b.\nYou wanted to: merge it"]);
});

const STACK = "Graphite / mergeability_check";
/** Checks as a read names them: what runs, what failed, and the stack's own check while the PR below is open. */
const checks = (running: string[], failed: string[] = [], stack = false): Partial<Snap> => ({ checksRunning: running.length > 0 || stack, checksPending: running.length > 0, failedChecks: failed, runningChecks: running, ...(stack ? { stackChecks: [STACK] } : { stackChecks: undefined }) });

test("a stacked PR with only the stack's own check left is done with its checks, and never said to have passed them all", async t => {
  const a = pr(41, checks(["build"], [], true));
  const r = await rig(t, [space("own", "docs", [a])]);
  await r.ask("docs", { about: ["41"], note: "ask for a review" });
  assert.deepEqual(await r.pass(T0 + 2 * MIN), [], "its build still runs");
  Object.assign(snap(a), checks([], [], true), { observedAt: iso(T0 + 3 * MIN) });
  const [sent, more] = await r.pass(T0 + 3 * MIN);
  assert.equal(more, undefined);
  assert.match(sent!.text, /^Follow-up: example\/app#41: no check failed on a1b2c3d and all but Graphite \/ mergeability_check have finished; that one waits until the PR below it merges/);
  assert.doesNotMatch(sent!.text, /all checks passed|call tell_me_when again/);
  const now = await r.ask("docs", { about: ["41"] });
  assert.deepEqual([now.waiting, now.done.map(d => d.result)], [[], ["stack-waits"]], "asked again: said in the reply");
  // An approval or a merge of it still waits, and its failure doesn't claim that others run.
  const both = await r.ask("docs", { about: ["41"], events: ["checks", "merged"] });
  assert.deepEqual(both.waiting, ["example/app#41"]);
  Object.assign(snap(a), checks([], ["build"], true), { observedAt: iso(T0 + 4 * MIN) });
  const [failed] = await r.pass(T0 + 4 * MIN);
  assert.match(failed!.text, /1 check failed on a1b2c3d: build\. Details/);
});

// The same as for wait_for_checks (an older result hides no failure): what one wait saw run again, the next must tell.
test("a check that ran again after a failure the agent knew is news when it fails again, also to a wait asked later", async t => {
  const a = pr(41, checks(["build"], ["lint"]));
  const r = await rig(t, [space("own", "docs", [a])]);
  assert.deepEqual((await r.ask("docs", { about: ["41"] })).done.map(d => d.result), ["failed"]);
  assert.deepEqual((await r.ask("docs", { about: ["41"] })).waiting, ["example/app#41"], "it knows");
  Object.assign(snap(a), checks(["lint", "build"]), { observedAt: iso(T0 + 2 * MIN) });
  assert.deepEqual(await r.pass(T0 + 2 * MIN), []);
  await r.ask("docs", { about: ["41"], cancel: true });
  Object.assign(snap(a), checks(["build"], ["lint"]), { observedAt: iso(T0 + 4 * MIN) });
  await r.pass(T0 + 4 * MIN);
  const again = await r.ask("docs", { about: ["41"] });
  assert.deepEqual([again.waiting, again.done.map(d => d.result)], [[], ["failed"]], "it failed again");
  assert.match(again.text, /1 check failed on a1b2c3d: lint/);
});

test("a failure is told at once with what still runs; asked again, only another one or the end of the rest is news", async t => {
  for (const restart of [false, true]) for (const other of [false, true]) {
    const a = pr(41, checks(["lint", "build", "docs"]));
    const r = await rig(t, [space("own", "docs", [a])]);
    let store = r.store;
    const pass = async (at: number) => { r.clock.now = at; const n = r.q.delivered.length; for (let i = 0; i < 3; i++) { await store.evaluate(); await r.q.queue.idle(); } return r.q.delivered.slice(n).map(d => d.text); };
    await r.ask("docs", { about: ["41"] });
    Object.assign(snap(a), checks(["build", "docs"], ["lint"]), { observedAt: iso(T0 + 2 * MIN) });
    const [first] = await pass(T0 + 2 * MIN);
    assert.match(first!, /1 check failed on a1b2c3d: lint\. Still running: build, docs\. Wait again to hear how the rest ends/);
    if (restart) { await store.flush(); store = r.make(); store.attachQueue(r.q.queue); }
    const again = await r.ask("docs", { about: ["41"] }, store);
    assert.deepEqual([again.waiting, again.done], [["example/app#41"], []], "not the same failure once more");
    assert.match(again.text, /example\/app#41: lint failed on this commit, as you know/);
    assert.deepEqual(await pass(T0 + 3 * MIN), []);
    if (other) Object.assign(snap(a), checks(["build"], ["lint", "docs"]), { observedAt: iso(T0 + 4 * MIN) });
    else Object.assign(snap(a), checks([], ["lint"]), { observedAt: iso(T0 + 4 * MIN) });
    const end = await pass(T0 + 4 * MIN);
    assert.equal(end.length, 1);
    assert.match(end[0]!, other ? /2 checks failed on a1b2c3d: lint, docs\. Still running: build/ : /1 check failed on a1b2c3d: lint\. The others have finished/);
    // A new commit owes it nothing: the same check failing there is told at once.
    Object.assign(snap(a), checks(["build"], ["lint"]), { head: "f0e1d2c3b4", observedAt: iso(T0 + 5 * MIN) });
    await r.ask("docs", { about: ["41"] }, store).then(x => assert.deepEqual(x.done.map(d => d.result), ["failed"]));
  }
});

test("a failure its repair carries isn't said while the rest runs or ends; another one the repair doesn't name is", async t => {
  for (const other of [false, true]) {
    const a = pr(41, checks(["lint", "build", "docs"]));
    const w = space("own", "docs", [a], { enable_auto_sends: true });
    const r = await rig(t, [w]);
    await r.ask("docs", { about: ["41"] });
    Object.assign(snap(a), checks(["build", "docs"], ["lint"]), { observedAt: iso(T0 + 2 * MIN) });
    (w as unknown as { batches: unknown[] }).batches = [{ state: "sent", sentAt: iso(T0 + 2 * MIN), tasks: [{ kind: "checks", target: "example/app#41", title: "Fix failing checks on example/app#41: lint" }] }];
    assert.deepEqual(await r.pass(T0 + 2 * MIN), [], "the repair says it");
    assert.deepEqual(await r.pass(T0 + 3 * MIN), []);
    Object.assign(snap(a), other ? checks(["build"], ["lint", "docs"]) : checks([], ["lint"]), { observedAt: iso(T0 + 4 * MIN) });
    const sent = await r.pass(T0 + 4 * MIN);
    if (!other) { assert.deepEqual(sent, []); assert.equal((await r.store.listTells()).length, 1, "it goes on for what comes after"); }
    else assert.match(sent[0]!.text, /2 checks failed on a1b2c3d: lint, docs/);
  }
  // Two failures it carries, one passes on a rerun: still nothing new.
  const a = pr(42, checks(["build"], ["lint", "docs"]));
  const w = space("own", "docs", [a], { enable_auto_sends: true, batches: [{ state: "sent", sentAt: iso(T0 + 2 * MIN), tasks: [{ kind: "checks", target: "example/app#42", title: "Fix failing checks on example/app#42: lint, docs" }] }] });
  const r = await rig(t, [w]);
  await r.ask("docs", { about: ["42"] }); await r.pass(T0 + 2 * MIN);
  for (const [at, c] of [[3, checks(["build", "docs"], ["lint"])], [4, checks([], ["lint"])]] as const) {
    Object.assign(snap(a), c, { observedAt: iso(T0 + at * MIN) });
    assert.deepEqual(await r.pass(T0 + at * MIN), [], `${at}`);
  }
});

test("a message held for a busy turn is judged again right before it goes", async t => {
  const a = pr(41);
  const r = await rig(t, [space("own", "docs", [a])]);
  await r.ask("docs", { about: ["41"], events: ["approved"] });
  r.agents.docs = { status: "running", archived: false, workspaceId: "own" };
  Object.assign(snap(a), { reviewDecision: "APPROVED", approvedBy: [{ by: "dana", commit: HEAD }] });
  assert.deepEqual(await r.pass(T0 + 2 * MIN), []);
  const held = r.q.queue.list().items; assert.equal(held.length, 1);
  Object.assign(snap(a), { reviewDecision: "REVIEW_REQUIRED", approvedBy: undefined, head: "b2b2b2b2" });
  r.agents.docs = { status: "idle", archived: false, workspaceId: "own" };
  await r.q.queue.retry(held[0]!.id); await r.q.queue.idle();
  assert.equal(r.q.delivered.length, 0, "the approval was taken back");
  assert.equal((await r.store.listTells())[0]!.sending, false, "and the wait goes on");
  Object.assign(snap(a), { reviewDecision: "APPROVED", approvedBy: [{ by: "dana", commit: "b2b2b2b2" }] });
  assert.match((await r.pass(T0 + 3 * MIN))[0]!.text, /approved by dana on b2b2b2b, its current commit/);
});

test("a wait whose message was lost waits again and says it, also after a restart; at the limit too", async t => {
  const a = pr(41), r = await rig(t, [space("own", "docs", [a])]);
  await r.ask("docs", { about: ["41"], events: ["approved"], minutes: 60 });
  r.agents.docs = { status: "running", archived: false, workspaceId: "own" };
  Object.assign(snap(a), { reviewDecision: "APPROVED", approvedBy: [{ by: "dana", commit: HEAD }] });
  assert.deepEqual(await r.pass(T0 + 2 * MIN), []);
  assert.equal((await r.store.listTells())[0]!.sending, true); await r.store.flush();
  // The queue starts empty: its file couldn't be read.
  r.agents.docs = { status: "idle", archived: false, workspaceId: "own" };
  const empty = await testQueue(await tempDir(t, "tell-lost-")), again = r.make(); again.attachQueue(empty.queue); empty.queue.start(); t.after(() => empty.queue.stop());
  r.clock.now = T0 + 3 * MIN; await again.evaluate(); await empty.queue.idle();
  assert.deepEqual(empty.delivered.map(d => d.text.includes("approved by dana")), [true]); assert.deepEqual(await again.listTells(), []);
  // Taken back meanwhile: it goes on, and its limit is said.
  await again.tell({ agentId: "docs", events: ["merged"], note: null, ms: HOUR, prs: [{ prKey: "example/app#41", workspaceId: "own", url: "" }] });
  await again.answerTell((await again.listTells())[0]!.id);
  Object.assign((await again.listTells())[0]!, { sending: true, tries: 1 });
  r.clock.now += 2 * HOUR; await again.evaluate(); await empty.queue.idle();
  assert.match(empty.delivered.at(-1)!.text, /1 hour passed, so the wait is over/); assert.deepEqual(await again.listTells(), []);
});

test("a wait whose message failed isn't tried every pass: the developer's Resend has it, its limit tries once more, then it is over", async t => {
  const a = pr(41), r = await rig(t, [space("own", "docs", [a])]);
  let tries = 0; const gone = await testQueue(await tempDir(t, "tell-failed-"), { deliver: async () => { tries++; throw new ConversationGone("docs", "gone"); } });
  r.store.attachQueue(gone.queue); gone.queue.start(); t.after(() => gone.queue.stop());
  await r.ask("docs", { about: ["41"], events: ["approved"], minutes: 60 });
  Object.assign(snap(a), { reviewDecision: "APPROVED", approvedBy: [{ by: "dana", commit: HEAD }] });
  const pass = async (at: number) => { r.clock.now = at; gone.timers.now = at - Date.parse("2026-11-16T09:00:00.000Z"); await r.store.evaluate(); await gone.queue.idle(); };
  for (let i = 2; i < 6; i++) await pass(T0 + i * MIN);
  assert.deepEqual([tries, gone.queue.list().items.map(i => i.state)], [1, ["failed"]]);
  await pass(T0 + HOUR); await pass(T0 + HOUR + MIN); await pass(T0 + HOUR + 2 * MIN);
  assert.equal(tries, 2); assert.deepEqual(await r.store.listTells(), []); assert.equal(r.store.awaited().size, 0);
});

test("asked again it replaces; cancel stops it, a message on its way too; an archived agent is never written to", async t => {
  const a = pr(41);
  const r = await rig(t, [space("own", "docs", [a])]);
  await r.ask("docs", { about: ["41"], events: ["approved"], note: "one" });
  const second = await r.ask("docs", { about: ["41"], events: ["approved"], note: "two" });
  assert.deepEqual((await r.store.listTells()).map(x => x.note), ["two"]); assert.doesNotMatch(second.text, /You also wait/);
  assert.match((await r.ask("docs", { about: ["41"], events: ["merged"] })).text, /You also wait for: example\/app#41 \(approved; two\)\./, "after a compaction the reply says what else is open");
  assert.equal((await r.ask("docs", { about: ["41"], cancel: true })).text, "Stopped waiting on 1 PR.");
  assert.deepEqual(await r.store.listTells(), []);
  await r.ask("docs", { about: ["41"], events: ["approved"] });
  r.agents.docs = { status: "idle", archived: true, workspaceId: "own" };
  Object.assign(snap(a), { reviewDecision: "APPROVED" });
  assert.deepEqual(await r.pass(T0 + 2 * MIN), []); assert.deepEqual(await r.store.listTells(), []);
});

test("a wait of days adds no GitHub read: the PR is due once, then keeps its own cadence", async t => {
  let readAt = T0 - MIN;
  const a = pr(41); const r = await rig(t, [space("own", "docs", [a])], { readAt: () => readAt });
  await r.ask("docs", { about: ["41"], events: ["approved", "merged"] });
  const due = (now: number) => dueForRead({ snapshot: snap(a) as never, error: null, changedAt: null, readAt, now, tier: "normal", repoUrgent: false, watchedSince: r.store.watched().get("example/app#41") ?? null });
  assert.equal(due(T0 + 1_000), true, "one read after it asked");
  readAt = T0 + 5_000;
  assert.equal(due(T0 + 40_000), false, "then no more often than without it");
  assert.deepEqual(await r.store.forChecks(), [], "and it keeps no task's reminder quiet");
  Object.assign(snap(a), { checksRunning: true, checksPending: true });
  await r.ask("docs", { about: ["41"] });
  Object.assign(snap(a), { checksRunning: false, checksPending: false });
  assert.equal(due(T0 + 40_000), true, "a wait for checks keeps the running-checks cadence");
  assert.equal((await r.store.forChecks()).length, 1);
});

test("only a wait for checks registers a PR nobody follows; on a forge nobody reads it is said at once", async t => {
  const r = await rig(t, [space("own", "docs", [])]);
  const registered: number[] = [];
  const ask = (about: string, events?: ("checks" | "merged")[]) => tellMeWhenAnswer({ agentId: "docs", about: [about], events }, { state: async () => r.state as never, watches: r.store, nudge: async () => {}, hostVersion: async () => "0.21.5", register: async (_, n) => { registered.push(n); } });
  assert.deepEqual([(await ask("example/lib#7", ["merged"])).waiting, registered], [["example/lib#7"], []]);
  const elsewhere = await ask("https://git.example.com/example/lib/pull/7", ["merged"]);
  assert.match(elsewhere.text, /^Follow-up can't watch https:\S+, so nothing is watched there\. Paseo can watch it instead: call subscribe_change_request/);
  assert.deepEqual(elsewhere.notFollowed, ["https://git.example.com/example/lib/pull/7"]);
  await ask("example/lib#7"); assert.deepEqual(registered, [7]);
  assert.match((await r.ask("assistant", {})).text, /^Say what about/);
});

test("approved: the forge's word, a stack's rule, or one approval where no rule asks", () => {
  const of = (s: Partial<Snap>) => approvalOf(snap(pr(1, s)));
  const by = [{ by: "dana", commit: HEAD }];
  assert.equal(of({ reviewDecision: "APPROVED" }), "approved", "nobody named: still approved");
  assert.equal(of({ reviewDecision: "REVIEW_REQUIRED", approvedBy: by }), null, "one of two asked for");
  assert.equal(of({ reviewDecision: "", approvedBy: by }), "approved by dana on a1b2c3d, its current commit");
  assert.equal(of({ reviewDecision: "" }), null, "no rule and no approval isn't an approval");
  assert.equal(of({ reviewDecision: "", approvedBy: by, stackReview: "REVIEW_REQUIRED" }), null);
  assert.match(of({ reviewDecision: "", approvedBy: by, stackReview: "UNKNOWN" })!, /whether that is enough for its stack isn't known$/);
  assert.equal(of({ reviewDecision: "", approvedBy: by, changesRequested: { at: iso(T0), commit: null } }), null);
  assert.deepEqual([tellLimitMs(["checks"]), tellLimitMs(["checks", "merged"])], [3 * HOUR, 24 * HOUR]);
});

test("the full read keeps whose approval stands, never the author's or a passer-by's", () => {
  const review = (login: string, state: string, at: string, can = true) => ({ state, authorCanPushToRepository: can, submittedAt: at, commit: { oid: HEAD }, author: { __typename: "User", login } });
  const node = { number: 1, title: "t", url: "u", state: "OPEN", headRefOid: HEAD, baseRefName: "main", author: { login: "me" }, latestReviews: { pageInfo: { hasNextPage: false }, nodes: [review("dana", "APPROVED", iso(T0)), review("lee", "APPROVED", iso(T0 + 1)), review("sam", "COMMENTED", iso(T0)), review("guest", "APPROVED", iso(T0), false), review("me", "APPROVED", iso(T0))] },
    reviewThreads: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] }, reviewRequests: { pageInfo: { hasNextPage: false }, nodes: [] }, commits: { nodes: [] } };
  assert.deepEqual(parsePr(node as never, "main", iso(T0), []).approvedBy, [{ by: "lee", commit: HEAD }, { by: "dana", commit: HEAD }]);
  assert.equal(parsePr({ ...node, latestReviews: { ...node.latestReviews, nodes: [] } } as never, "main", iso(T0), []).approvedBy, undefined);
  // One review page of several: another one may ask for changes, so nobody hears "approved" from it.
  const part = parsePr({ ...node, reviewDecision: "", latestReviews: { ...node.latestReviews, pageInfo: { hasNextPage: true } } } as never, "main", iso(T0), []);
  assert.deepEqual([part.approvedBy, approvalOf({ ...part, stackReview: "UNKNOWN" })], [undefined, null]);
});

test("an-old-tool-name-still-works: callable everywhere, listed nowhere, attached only where it was", async t => {
  const names = (l: readonly (readonly unknown[])[]) => l.map(x => x[0]);
  for (const args of [[false, false, true, false, true], [false, true, true, false, true], [false, false, true, true, true]] as const) {
    assert.ok(names(toolList(...args)).includes("tell_me_when") && !names(toolList(...args)).includes("wait_for_checks"));
    const callable = callableTools(...args);
    assert.ok(names(callable).includes("wait_for_checks"), "the bridge and the CLI");
    assert.equal(resolveAction({ action: "wait_for_checks", args: { prs: ["41"] } } as never, callable).tool[2], "follow.wait-for-checks", "a brief that names it");
  }
  const flags = { recovery: false, brief: true, root: true, overseer: false };
  assert.ok(!names(attachableTools(flags)).includes("wait_for_checks"), "a new session pays for one tool");
  assert.ok(names(attachableTools({ ...flags, renamed: true })).includes("wait_for_checks"));
  assert.ok(names(availableTools(flags, { role: "main", inbox: true })).includes("wait_for_checks"), "and its call runs");
  assert.ok(names(withOverseer(toolList(false, false, true, true, true), true, true)).includes("tell_me_when"), "the Assistant has it");
  const line = (name: string) => withOverseer(toolList(false, false, true, true, true), true, true).find(t => t[0] === name)![1];
  for (const name of ["telegram_send", "slack_send"]) assert.ok(line(name).includes("Their reply comes to you.") && !line(name).includes("the Assistant"), `${name} speaks to the Assistant as "you"`);
  const file = join(await tempDir(t, "native-"), "native-a.json");
  assert.equal(await openedWithOldNames(file), false, "an agent's first session");
  await writeFile(file, JSON.stringify({ instance: "before" })); assert.equal(await openedWithOldNames(file), true);
  await writeFile(file, JSON.stringify(nativeRecord("i", true))); assert.equal(await openedWithOldNames(file), true, "for as long as that agent lives");
  await writeFile(file, JSON.stringify(nativeRecord("i", false))); assert.equal(await openedWithOldNames(file), false);
});

test("an older check-watches.json still loads, and one broken wait doesn't lose the rest", async t => {
  const r = await rig(t, []); await mkdir(r.directory, { recursive: true });
  await writeFile(join(r.directory, WATCH_FILE), JSON.stringify({ version: 1, watches: [{ id: "w", agentId: "a", workspaceId: "own", prKey: "example/app#1", url: "", createdAt: iso(T0), until: iso(T0 + HOUR) }], tells: "gone" }));
  assert.deepEqual([(await r.make().list()).length, JSON.parse(await readFile(join(r.directory, WATCH_FILE), "utf8")).version], [1, 1]);
});

// an-agent-is-told-the-call-it-needs. Shapes of real loops, invented repositories.
const LOOPS: [string, RegExp][] = [
  ['until [ "$(gh pr view 41 -R example/app --json reviewDecision -q .reviewDecision)" = APPROVED ]; do sleep 60; done', /tell_me_when\(\{"about":\["example\/app#41"\],"events":\["approved"\]\}\)/],
  ['while [ "$(gh pr view https://github.com/example/app/pull/41 --json state -q .state)" != MERGED ]; do sleep 60; done', /tell_me_when\(\{"about":\["example\/app#41"\],"events":\["merged"\]\}\)/],
  ['until gh api repos/example/app/pulls/41 --jq .merged | grep -q true; do sleep 30; done', /"about":\["example\/app#41"\],"events":\["merged"\]/],
  ['while true; do gh pr view $PR --json mergedAt; sleep 30; done', /"about":\["<the PR>"\],"events":\["merged"\]/],
  ["while true; do gh pr checks 12; sleep 30; done", /tell_me_when\(\{"about":\["12"\]\}\)/],
  ['gh pr checks "$PR" --watch', /tell_me_when\(\{"about":\["<the PR>"\]\}\) and end your turn(?!.*every open PR)/],
  ["while sleep 30; do gh pr checks --repo example/app $n --json state; done", /tell_me_when\(\{"about":\["<the PR>"\]\}\)/],
  ['until gh api "repos/example/app/pulls/$N/commits" --jq .[].sha | grep -q x; do sleep 30; done', /"about":\["<the PR>"\]/],
  ["gh pr checks --watch -i 20 2>&1 | tail -3", /tell_me_when\(\{\}\).*no about: every open PR/],
  ["gh pr checks -R example/app --watch > out.txt", /tell_me_when\(\{\}\).*no about: every open PR/],
  ["gh run watch 9", /tell_me_when\(\{\}\).*no about: every open PR/],
  ["until gh api repos/example/app/deployments --jq '.[0].id' | grep -q .; do sleep 30; done", /tell_me_when\(\{"about":\["<the PR>"\],"events":\["live"\]\}\)/],
  ["while true; do gh pr view 41 -R example/app --json mergeCommit; gh api repos/example/app/deployments; sleep 30; done", /"about":\["example\/app#41"\],"events":\["live"\]/],
  ["until gh pr list -R example/app --head fix/login --json number | grep -q number; do sleep 30; done", /tell_me_when\(\{"about":\["example\/app:fix\/login"\]\}\)/],
  ["until gh api 'repos/example/app/pulls?state=open&head=example:fix/login' --jq '.[0].number' | grep -q .; do sleep 30; done", /tell_me_when\(\{"about":\["example\/app:fix\/login"\]\}\)/],
  ['while [ -z "$(gh pr list --head "$BRANCH" --json url)" ]; do sleep 30; done', /tell_me_when\(\{"about":\["<owner\/repo>:<branch>"\]\}\)/],
];
test("a polling loop is told the exact call for what it looks for", () => {
  for (const [command, call] of LOOPS) {
    assert.equal(hook.pollsGithub("Bash", { command }), true, command);
    assert.match(pollNudge(hook.pollFor({ command })), call, command);
  }
  for (const command of ["gh pr list --head fix/login", "gh pr list && npm test", "gh api repos/example/app/deployments"]) assert.equal(hook.pollsGithub("Bash", { command }), false, `one look: ${command}`);
});
