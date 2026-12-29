import test from "node:test";
import assert from "node:assert/strict";
import { emptyStopBook, stopClock } from "../shared/stop-clock";
import { nothingMovingList, type ListWatch } from "../shared/task-nudges";
import { dueByAgent } from "../shared/task-due";
import { quietHandoffs } from "../shared/coordination";
import { NOTHING_MOVING_EVERY_MS, nothingMovingBlock, pickNothingMoving, turnEndDecision } from "../shared/turn-checks.mjs";
import { scopes } from "../server/scopes";
import { featureById, featureOn } from "../shared/features.mjs";
import { parseAgentSettings } from "../shared/agent-settings";
import { importShipped } from "./support/shipped";
import type { Obligation, State, Workspace } from "../shared/model";
import { pr, snapshot, workspace } from "./fixtures";

/**
 * One nudge list (a-nudge-checks-the-leaf-first, a-recheck-holds-a-nudge-once). The shape is 2026-12-16's, every string
 * and number invented: a coordinator owns a task, a builder it started is linked to it, and the "Hand-off quiet" line
 * fired many times a day for tasks whose builder was at work, whose CI was watched or whose PRs were still open, rode
 * every sync reply, and came back after each re-check write.
 */
const t0 = Date.parse("2026-12-16T09:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
type Agents = NonNullable<Workspace["taskAgents"]>;
const iso = (ms: number) => new Date(ms).toISOString();
const task = (patch: Partial<Obligation> = {}): Obligation => ({ id: "task-ee55ff66", title: "Move the gauge exports", status: "working", afterPrs: [], evidence: "", enable_follow_up: false, revision: 1, workingAgentId: "coord-7", linked: [{ agentId: "build-7", title: "Builder Oak", at: iso(t0 - 2 * HOUR) }], updatedAt: iso(t0 - HOUR), ...patch });
function shape(o: Partial<Obligation> = {}, agents: Agents = {}, prs: Workspace["prs"] = []): Workspace {
  const w = workspace({ id: "ws-heron", mainAgentId: "main-7", prs, obligations: [task(o)] });
  w.taskAgents = {
    "main-7": { title: "Main", state: "idle" },
    "coord-7": { title: "Coordinator Ash", state: "idle", parentAgentId: "main-7" },
    "build-7": { title: "Builder Oak", state: "idle", parentAgentId: "coord-7" },
    ...agents,
  };
  return w;
}
/** Runs the stop clock every minute and returns the list at each minute the caller asks about. */
function run(ws: (at: number) => Workspace, minutes: number, opts: { watches?: (at: number) => ListWatch[] } = {}) {
  let book = emptyStopBook();
  const lists: { at: number; keys: string[]; lines: string[] }[] = [];
  for (let m = 0; m <= minutes; m++) {
    const at = t0 + m * MIN;
    const w = ws(at);
    book = stopClock([w], book, at);
    const list = nothingMovingList(w, { book, watches: opts.watches?.(at) ?? [] }, at);
    lists.push({ at, keys: list.map(e => e.key), lines: list.map(e => e.line) });
  }
  return { book, lists, at: (min: number) => lists[min]! };
}
/** What the main agent hears at its turn ends, one every 10 minutes: the Stop hook's pick, with its receipt. */
function heard(lists: ReturnType<typeof run>["lists"]) {
  let receipt = {};
  const said: { at: number; lines: string[] }[] = [];
  for (const l of lists.filter((_, i) => i % 10 === 0)) {
    const d = turnEndDecision({ trigger: "hook", role: "main", root: true, nudgeOn: false, changed: false, synced: true, needsYouCalled: false, askedElsewhere: false, now: l.at, nothingMoving: l.keys.map((key, i) => ({ id: key.split("@")[0]!, key, line: l.lines[i]! })), nothingMovingSaid: receipt });
    if (d.moving?.receipt) { receipt = d.moving.receipt; said.push({ at: l.at, lines: d.moving.lines }); }
  }
  return said;
}

test("a-nudge-checks-the-leaf-first: nothing moving for 30 min puts the task on the main agent's list once, with its evidence", () => {
  const { at, lists } = run(() => shape(), 120);
  assert.deepEqual(at(29).keys, [], "not before the stop clock is 30 min old");
  assert.deepEqual(at(30).keys, [`task-ee55ff66@${iso(t0)}`], "key = task + the moment nothing started moving it");
  assert.equal(at(30).lines[0], `task-ee5 "Move the gauge exports": nothing has moved it since 09:00 UTC; Builder Oak is idle.`);
  const said = heard(lists);
  assert.equal(said.length, 1, "one list, and later idle turns never say it again");
  assert.equal(said[0]!.at, t0 + 30 * MIN);
});

test("a-nudge-checks-the-leaf-first: a live leaf produces no line (was: the owner's idle state alone fired it)", () => {
  // Before F4: the coordinator is idle while its builder works, and the hand-off line fired anyway.
  const before = shape({ status: "pending", updatedAt: iso(t0 - 2 * HOUR) }, { "build-7": { title: "Builder Oak", state: "working", parentAgentId: "coord-7" } });
  assert.equal(quietHandoffs(before, t0).length, 1, "the old line checked only the owner");
  const { lists } = run(() => shape({}, { "build-7": { title: "Builder Oak", state: "working", parentAgentId: "coord-7" } }), 180);
  assert.ok(lists.every(l => !l.keys.length), "the builder at work below the owner backs the task");
  // A grandchild at work two levels down counts the same.
  const deep = run(() => shape({}, { "test-7": { title: "Tester Elm", state: "working", parentAgentId: "build-7" } }), 120);
  assert.ok(deep.lists.every(l => !l.keys.length));
});

test("a-nudge-checks-the-leaf-first: a live CI watch produces no line; it ends, the line comes", () => {
  const prs = [pr({ key: "acme/gauges#88", repo: "acme/gauges", number: 88, snapshot: snapshot({ failedChecks: ["lint"] }) })];
  const watch = (until: number) => (at: number): ListWatch[] => at < until ? [{ agentId: "build-7", prKey: "acme/gauges#8812", until: iso(until) }] : [];
  // The builder watches its own PR (another PR than the task names): the watch is the backing.
  const { lists } = run(() => shape({ afterPrs: ["acme/gauges#88"] }, {}, prs), 120, { watches: watch(t0 + 100 * MIN) });
  assert.ok(lists.slice(0, 100).every(l => !l.keys.length), "quiet while the watch lives");
  assert.equal(lists[100]!.keys.length, 1, "the watch ended: the stop is said");
  assert.match(lists[100]!.lines[0]!, /PR acme\/gauges#88 has failing checks\.$/, "with the PR's news as evidence");
  // A watch on the task's own PR by anybody counts too.
  const onPr = run(() => shape({ afterPrs: ["acme/gauges#88"] }, {}, prs), 60, { watches: () => [{ agentId: "someone-else", prKey: "acme/gauges#88", until: iso(t0 + 5 * HOUR) }] });
  assert.ok(onPr.lists.every(l => !l.keys.length));
});

test("a-nudge-checks-the-leaf-first: an open PR still running or unread is the wait; its news ends it", () => {
  const open = (s: Partial<Parameters<typeof snapshot>[0]>) => [pr({ key: "acme/gauges#90", repo: "acme/gauges", number: 90, snapshot: snapshot(s) })];
  assert.ok(run(() => shape({ afterPrs: ["acme/gauges#90"] }, {}, open({ checksPending: true })), 90).lists.every(l => !l.keys.length), "checks running");
  assert.ok(run(() => shape({ afterPrs: ["acme/gauges#90"] }, {}, open({ complete: false })), 90).lists.every(l => !l.keys.length), "not read yet");
  const merged = run(() => shape({ afterPrs: ["acme/gauges#90"] }, {}, open({ state: "MERGED" })), 40);
  assert.match(merged.at(30).lines[0]!, /PR acme\/gauges#90 merged\.$/);
  const green = run(() => shape({ afterPrs: ["acme/gauges#90"] }, {}, open({})), 40);
  assert.match(green.at(30).lines[0]!, /PR acme\/gauges#90 is green and nobody is on it\.$/);
});

test("a-nudge-checks-the-leaf-first: a task waiting only on a queued PR, its owner idle, gets no line (was: Hand-off quiet)", () => {
  // The owner queued its PR to merge and went idle: the queue is the wait, in both paths, past any re-check date.
  const queued = (s: Partial<Parameters<typeof snapshot>[0]>) => [pr({ key: "acme/gauges#93", repo: "acme/gauges", number: 93, registeredAgentId: "coord-7", snapshot: snapshot(s) })];
  const ways = { "GitHub merge queue": { prWorkflow: "github", inMergeQueue: true }, "Graphite queue": { graphiteMergeStatus: "QUEUED_TO_MERGE" }, "merge when ready": { mergeWhenReady: "on" } } as const;
  for (const [how, s] of Object.entries(ways)) {
    const at = (m: number) => shape({ status: "waiting", afterPrs: ["acme/gauges#93"], recheckAt: iso(t0 + 20 * MIN), updatedAt: iso(t0 - 2 * HOUR) }, {}, queued(s));
    assert.ok(run(at, 120).lists.every(l => !l.keys.length), `${how}: the list says nothing`);
    // The old path (the list switched off): the passed re-check date no longer unparks a queued PR.
    assert.equal(quietHandoffs(at(0), t0 + 2 * HOUR).length, 0, `${how}: no Hand-off quiet`);
  }
  // Out of the queue with a conflict, it is news again.
  const kicked = run(() => shape({ status: "waiting", afterPrs: ["acme/gauges#93"] }, {}, queued({ mergeWhenReady: "on", conflict: true })), 40);
  assert.match(kicked.at(30).lines[0]!, /PR acme\/gauges#93 has a merge conflict\.$/);
});

test("a-recheck-holds-a-nudge-once: a second recheck write does not extend the hold", () => {
  // A waiting task: at +5 min the owner sets a re-check at +3 h; at +60 min it writes a later one (+1 day).
  const recheck = (at: number) => at < t0 + 5 * MIN ? undefined : at < t0 + 60 * MIN ? iso(t0 + 3 * HOUR) : iso(t0 + 24 * HOUR);
  const { lists, book } = run(at => shape({ status: "waiting", recheckAt: recheck(at), revision: at < t0 + 60 * MIN ? 2 : 3 }), 200);
  assert.ok(lists.slice(0, 180).every(l => !l.keys.length), "held until the first date");
  assert.equal(lists[180]!.keys.length, 1, "at the first date the line comes: the second write bought nothing");
  assert.equal(Object.values(book.tasks)[0]!.recheckHold, iso(t0 + 3 * HOUR), "the hold is the first date, kept");
  assert.equal(heard(lists).length, 1, "and it is said once");
  // Before F4 the moved date re-parked it (invariant 964's parkedHandoff): no line at the first date.
  const old = shape({ status: "waiting", recheckAt: iso(t0 + 24 * HOUR), updatedAt: iso(t0 + 60 * MIN) });
  assert.equal(quietHandoffs(old, t0 + 3 * HOUR + MIN).length, 0);
  // A new stop (something moved for a while in between) gets its own hold.
  const moved = (at: number) => at >= t0 + 200 * MIN && at < t0 + 240 * MIN;
  const again = run(at => shape({ status: "waiting", recheckAt: iso(t0 + 24 * HOUR) }, moved(at) ? { "build-7": { title: "Builder Oak", state: "working", parentAgentId: "coord-7" } } : {}), 260);
  assert.equal(Object.values(again.book.tasks)[0]!.recheckHold, iso(t0 + 24 * HOUR));
});

test("a-recheck-holds-a-nudge-once: PR news (merge, failure) breaks a hold; a write never re-arms a said key", () => {
  const prs = [pr({ key: "acme/gauges#91", repo: "acme/gauges", number: 91, snapshot: snapshot({ state: "MERGED" }) })];
  const { at } = run(() => shape({ status: "waiting", afterPrs: ["acme/gauges#91"], recheckAt: iso(t0 + 24 * HOUR) }, {}, prs), 40);
  assert.equal(at(30).keys.length, 1, "a merge is news");
  // Writes (new revision, new updatedAt) leave the key alone.
  const writes = run(at => shape({ revision: Math.floor((at - t0) / (7 * MIN)), updatedAt: iso(at - MIN) }), 240);
  assert.equal(new Set(writes.lists.flatMap(l => l.keys)).size, 1, "one key across every write");
  assert.equal(heard(writes.lists).length, 1);
});

test("a-nudge-checks-the-leaf-first: lines don't arrive per sync reply; one list an hour at the Stop hook", () => {
  const w = shape({ status: "pending", updatedAt: iso(t0 - 2 * HOUR) });
  // Before F4: the quiet hand-off sat in the due list, which every sync_workspace and needs_you reply carries.
  assert.ok(dueByAgent(w, t0)["main-7"]?.some(e => e.key.startsWith("handoff:")), "the old path");
  assert.ok(!dueByAgent(w, t0, 5, { handoffs: false })["main-7"]?.some(e => e.key.startsWith("handoff:")));
  // scopes.json: with the list on, the hand-off leaves `due` and the list rides `nothingMoving`.
  const entry = { id: "task-ee55ff66", key: `task-ee55ff66@${iso(t0)}`, line: "task-ee5 \"Move the gauge exports\": nothing has moved it since 09:00 UTC; Builder Oak is idle." };
  const on = scopes({ version: 1, workspaces: [w] } as unknown as State, undefined, t0, undefined, undefined, () => [entry])["main-7"]!;
  assert.ok(!on.due?.some(e => e.key.startsWith("handoff:")));
  assert.deepEqual(on.nothingMoving, [entry]);
  const off = scopes({ version: 1, workspaces: [w] } as unknown as State, undefined, t0, undefined, undefined, () => null)["main-7"]!;
  assert.ok(off.due?.some(e => e.key.startsWith("handoff:")), "the switch off: as before");
  assert.equal(off.nothingMoving, undefined);
  // The pick: at most once an hour; a key said once is never said again; new keys wait for the hour.
  const a = { id: "a", key: "a@1", line: "a" }, b = { id: "b", key: "b@1", line: "b" };
  const first = pickNothingMoving([a], {}, t0);
  assert.deepEqual(first.lines, ["a"]);
  assert.deepEqual(pickNothingMoving([a, b], first.receipt, t0 + 20 * MIN).lines, [], "inside the hour: nothing, even with a new task");
  const next = pickNothingMoving([a, b], first.receipt, t0 + NOTHING_MOVING_EVERY_MS);
  assert.deepEqual(next.lines, ["b"], "the next hour: only what wasn't said");
  assert.deepEqual(pickNothingMoving([a, b], next.receipt, t0 + 5 * HOUR).lines, []);
  // Only the main agent hears it.
  assert.equal(turnEndDecision({ trigger: "hook", role: "contributor", root: false, nudgeOn: false, changed: false, synced: true, needsYouCalled: false, askedElsewhere: false, now: t0, nothingMoving: [a] }).moving?.lines.length ?? 0, 0);
});

test("a-nudge-checks-the-leaf-first: the text names each task and asks for a move, never a halt", () => {
  const block = nothingMovingBlock(["task-ee5 \"Move the gauge exports\": nothing has moved it since 09:00 UTC; Builder Oak is idle."], true);
  assert.match(block, /^Follow-up: 1 open task has nothing moving them/);
  assert.match(block, /follow_update_obligation/, "named for native tools");
  assert.doesNotMatch(block, /\b(stop|stops|stopped|halt|halted|pause|paused|wait for me)\b/i);
  for (const l of run(() => shape({ afterPrs: ["acme/gauges#90"] }, { "build-7": { title: "Builder Oak", state: "closed", parentAgentId: "coord-7" } }, [pr({ key: "acme/gauges#90", repo: "acme/gauges", number: 90, snapshot: snapshot({ conflict: true }) })]), 40).at(30).lines)
    assert.doesNotMatch(l, /\b(stop|stopped|halt|pause|paused)\b/i);
});

test("task-nudges: one switch, on by default, kept in agents.json; the shipped hook says the list", async () => {
  const f = featureById("task-nudges")!;
  assert.equal(f.field, "enable_task_nudges"); assert.equal(f.store, "agents");
  assert.equal(featureOn("task-nudges", {}), true);
  assert.equal(featureOn("task-nudges", { enable_task_nudges: false }), false);
  assert.equal(parseAgentSettings({ version: 1, roles: {}, enable_task_nudges: false }).file.enable_task_nudges, false);
  const hook = await importShipped<{ stopDecision: (f: Record<string, unknown>) => { moving?: { lines: string[] } } }>("agent-hook.mjs");
  const d = hook.stopDecision({ workspace: { id: "ws-heron" }, contributor: false, root: true, agentId: "main-7", turn: { startedAt: t0 - MIN }, now: t0, due: [], receipt: {}, nothingMoving: [{ id: "a", key: "a@1", line: "a line" }], nothingMovingSaid: null });
  assert.deepEqual(d.moving?.lines, ["a line"]);
});
